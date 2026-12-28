import { stripVTControlCharacters } from 'node:util';
import type { ApprovalRequest, PlanStep, SpecialistRole } from '@baobab/protocol';
import { z } from 'zod';
import type { ToolSpec } from '../ai/types.ts';
import { UserError } from '../errors.ts';
import type { Git } from '../git.ts';
import { agentEnv, runCommand } from '../process.ts';
import type { Sandbox } from '../sandbox.ts';
import type { Files } from '../workspace/files.ts';
import { cleanRelative } from '../workspace/paths.ts';
import { searchFiles } from '../workspace/search.ts';

export interface ToolContext {
  files: Files; git: Git; signal: AbortSignal; maxOutputChars: number;
  /** The sandbox, when this project can use it. */
  sandbox: Sandbox | null;
  /** Runs a file change with a checkpoint on both sides. */
  change: (path: string, work: () => Promise<unknown>) => Promise<void>;
  /** Runs a command and records which files it changed. */
  observe: <T>(work: () => Promise<T>) => Promise<T>;
  setPlan: (steps: PlanStep[]) => void;
  delegate: (role: SpecialistRole, task: string) => Promise<string>;
}
interface Tool<S extends z.ZodType = z.ZodType> {
  description: string; schema: S;
  run: (input: z.infer<S>, context: ToolContext) => Promise<string>;
  /** What to show the person who is asked to approve this call. */
  preview?: (input: z.infer<S>, files: Files) => Promise<Partial<ApprovalRequest> & { title: string }>;
}
const tool = <S extends z.ZodType>(t: Tool<S>) => t as unknown as Tool;

const text = async (files: Files, path: string) => {
  const file = await files.read(path);
  if (file.binary) throw new UserError(`"${file.path}" is ${file.reason === 'binary' ? 'not a text file' : 'too large to read'}.`);
  return file;
};

/** Replaces one exact piece of a file. It must be found exactly once, so an edit can never land in the wrong place. */
export function applyEdit(content: string, find: string, replace: string): string {
  if (!find.trim()) throw new UserError('"find" is empty. Copy the lines to change from the file.');
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const same = (s: string) => s.replace(/\r?\n/g, eol);
  const candidates: [string, string][] = [[same(find), same(replace)]];
  if (find.endsWith('\n')) candidates.push([same(find.replace(/\r?\n$/, '')), same(replace.replace(/\r?\n$/, ''))]);
  for (const [from, to] of candidates) {
    const count = content.split(from).length - 1;
    if (count === 1) return content.replace(from, () => to);
    if (count > 1) throw new UserError(`"find" appears ${count} times. Include more of the lines around it so it is found once.`);
  }
  throw new UserError('"find" is not in the file. Read the file again and copy the lines exactly, spaces included.');
}

const path = z.string().min(1).describe('Path from the project folder, such as src/app.js');

export const TOOLS = {
  list_files: tool({
    description: 'List the project’s files, leaving out ignored ones.',
    schema: z.object({ path: z.string().optional().describe('Folder to list. Leave out for the whole project.') }),
    async run({ path: dir }, { files }) {
      const prefix = dir ? cleanRelative(dir) : '';
      const { files: all, truncated } = await files.all(5000);
      const list = all.filter((f) => !prefix || f.startsWith(`${prefix}/`));
      return list.length ? list.slice(0, 1000).join('\n') + (truncated || list.length > 1000 ? '\n… more files: list a subfolder' : '') : 'No files.';
    },
  }),
  read_file: tool({
    description: 'Read a text file, or some of its lines.',
    schema: z.object({ path, start_line: z.number().int().min(1).optional(), end_line: z.number().int().min(1).optional() }),
    async run({ path: file, start_line = 1, end_line }, { files, maxOutputChars }) {
      const { content } = await text(files, file);
      const lines = content.split('\n');
      let last = Math.min(end_line ?? lines.length, lines.length);
      let body = lines.slice(start_line - 1, last).join('\n');
      if (body.length > maxOutputChars) {
        body = body.slice(0, maxOutputChars).replace(/\n[^\n]*$/, '');
        last = start_line + body.split('\n').length - 1;
      }
      return `${file} (lines ${start_line} to ${last} of ${lines.length})\n${body}`;
    },
    preview: async ({ path: file }) => ({ title: `Read ${file}`, path: file }),
  }),
  search: tool({
    description: 'Find text in the project’s files.',
    schema: z.object({ query: z.string().min(1), regex: z.boolean().optional().describe('true when query is a regular expression'), include: z.string().optional().describe('Only these files, such as *.ts') }),
    async run(input, { files }) {
      const { matches, truncated } = await searchFiles(files.root, input, { skipSensitive: true });
      return matches.length ? matches.slice(0, 200).map((m) => `${m.path}:${m.line}: ${m.preview.trim()}`).join('\n') + (truncated || matches.length > 200 ? '\n… more matches: narrow the search' : '') : 'Nothing found.';
    },
  }),
  write_file: tool({
    description: 'Create a file, or replace all of one. Give the complete text. To change part of a file, use edit_file.',
    schema: z.object({ path, content: z.string() }),
    async run({ path: file, content }, { files, change }) {
      await change(file, () => files.write(file, content));
      return `Wrote ${file} (${content.split('\n').length} lines).`;
    },
    preview: async ({ path: file, content }, files) => ({ title: `Write ${file}`, path: file, before: (await files.readRaw(file))?.toString('utf8') ?? '', after: content }),
  }),
  edit_file: tool({
    description: 'Change one part of a file. "find" must be copied exactly from the file and appear in it only once.',
    schema: z.object({ path, find: z.string(), replace: z.string() }),
    async run({ path: file, find, replace }, { files, change }) {
      const { content, hash } = await text(files, file);
      const next = applyEdit(content, find, replace);
      await change(file, () => files.write(file, next, hash));
      return `Edited ${file}.`;
    },
    async preview({ path: file, find, replace }, files) {
      const { content } = await text(files, file);
      return { title: `Edit ${file}`, path: file, before: content, after: applyEdit(content, find, replace) };
    },
  }),
  delete_file: tool({
    description: 'Delete one file.',
    schema: z.object({ path }),
    async run({ path: file }, { files, change }) {
      await text(files, file);
      await change(file, () => files.trash(file));
      return `Deleted ${file}.`;
    },
    preview: async ({ path: file }, files) => ({ title: `Delete ${file}`, path: file, before: (await files.readRaw(file))?.toString('utf8') ?? '', after: '' }),
  }),
  run_command: tool({
    description: 'Run a shell command in the project folder and wait for it to end: install, build, test. Not for servers that keep running. Commands usually run in a sandbox: only the project can be changed, .git is read only, files that may hold keys look empty or cannot be read, and there is no internet.',
    schema: z.object({ command: z.string().min(1), reason: z.string().describe('Why, in a few words for the person who approves it'),
      access: z.enum(['network', 'computer']).optional().describe('Leave out for the sandbox. network: also needs the internet, such as installing packages. computer: cannot work in the sandbox at all, such as git commit. The person is asked each time, so use the least that works'),
      timeout_seconds: z.number().int().min(1).max(900).optional() }),
    async run({ command, access, timeout_seconds = 180 }, { files, sandbox, signal, maxOutputChars, observe }) {
      const options = { cwd: files.root, timeoutMs: timeout_seconds * 1000, signal, maxChars: Math.min(maxOutputChars, 24_000) };
      const boxed = sandbox && access !== 'computer' ? await observe(() => sandbox.run(command, options, access === 'network')) : null;
      const result = boxed ?? await observe(() => runCommand(command, { ...options, env: agentEnv() }));
      const note = boxed && boxed.exitCode !== 0 ? `\n(This ran in the sandbox${access === 'network' ? ' with the internet' : ', without the internet'}${boxed.hidden.length ? `. Hidden from it: ${boxed.hidden.slice(0, 10).join(', ')}` : ''}. If that is why it failed, call again with "access".)` : '';
      return `${result.timedOut ? `Stopped after ${timeout_seconds} seconds.` : `Exit code ${result.exitCode}.`}\n${stripVTControlCharacters(result.output).trim() || '(no output)'}${note}`;
    },
    preview: async ({ command, reason }) => ({ title: reason, command }),
  }),
  git_diff: tool({
    description: 'Show the changes in the project that are not committed yet.',
    schema: z.object({}),
    run: async (_input, { git, maxOutputChars }) => (await git.diff()).slice(0, maxOutputChars) || 'No changes in tracked files.',
  }),
  set_plan: tool({
    description: 'Show the person your plan, and keep it up to date as you finish each step. Use it for work with three or more steps.',
    schema: z.object({ steps: z.array(z.object({ title: z.string(), status: z.enum(['pending', 'in_progress', 'done', 'failed']) })).min(1).max(20).describe('Every step, as a JSON list') }),
    async run({ steps }, { setPlan }) { setPlan(steps); return 'Plan shown.'; },
  }),
  delegate: tool({
    description: 'Give one self-contained piece of work to a specialist, who starts without this conversation and reports back. architect and security only read. Do small things yourself.',
    schema: z.object({ role: z.enum(['architect', 'developer', 'debugger', 'tester', 'security', 'documentation']), task: z.string().min(1).describe('Everything the specialist needs to know') }),
    run: ({ role, task }, { delegate }) => delegate(role, task),
  }),
};
export type ToolName = keyof typeof TOOLS;

export const specs = (names: readonly ToolName[]): ToolSpec[] => names.map((name) => {
  const { $schema: _, ...parameters } = z.toJSONSchema(TOOLS[name].schema) as Record<string, unknown>;
  return { name, description: TOOLS[name].description, parameters: parameters as ToolSpec['parameters'] };
});

const READ: ToolName[] = ['list_files', 'read_file', 'search', 'git_diff'];
const EDIT: ToolName[] = [...READ, 'write_file', 'edit_file'];
const FULL: ToolName[] = [...EDIT, 'delete_file', 'run_command'];
export const GRANDPA_TOOLS: ToolName[] = [...FULL, 'set_plan', 'delegate'];
export const SPECIALISTS: Record<SpecialistRole, { tools: ToolName[]; brief: string }> = {
  architect: { tools: READ, brief: 'You are the architect. Study the project and design the change: which files, what each does, how data moves, what can go wrong. Name real files. Choose the simplest design that does the whole job.' },
  developer: { tools: FULL, brief: 'You are the developer. Write complete, working code in the project’s own style, then check that it runs.' },
  debugger: { tools: FULL, brief: 'You are the debugger. Reproduce the problem, find its cause from evidence, fix the cause and not the symptom, and show that it is fixed.' },
  tester: { tools: FULL, brief: 'You are the tester. Write tests for behaviour that matters, with the project’s own test tools, and run them. If a test shows a real bug, report it. Never weaken a test to make it pass.' },
  security: { tools: READ, brief: 'You are the security reviewer. Look for real, reachable weaknesses: injection, missing access checks, leaked secrets, unsafe file or command use, weak session handling. For each: file and line, how it is attacked, how to fix it. Do not pad the list.' },
  documentation: { tools: EDIT, brief: 'You are the documentation writer. Read the code first and describe what it does now. Keep it short, exact and useful to a newcomer.' },
};
