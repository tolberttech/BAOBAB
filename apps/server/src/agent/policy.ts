/**
 * What the AI may do. This is code, not a prompt: text in a file or a web page can talk a model into trying something,
 * but it cannot change the answer here.
 */
import type { AgentMode } from '@baobab/protocol';
import type { Access } from '../sandbox.ts';
import { cleanRelative, isGitInternal, isSensitive } from '../workspace/paths.ts';

export type Decision =
  | { kind: 'allow' }
  | { kind: 'ask'; reason: string; danger: boolean; canRemember: boolean }
  | { kind: 'deny'; reason: string };

export interface PolicyContext { mode: AgentMode; autoApproveEdits: boolean; rememberedCommands: ReadonlySet<string>; sandbox: boolean;
  /** The person let harmless commands run in the sandbox unasked, and undo covers this whole project. */
  autoRun: boolean }

/** Where a command would run. Without a sandbox there is only one answer. */
export const accessOf = (input: Record<string, unknown>, sandbox: boolean): Access => (sandbox ? (input.access as Access | undefined) ?? 'sandbox' : 'computer');

const DANGEROUS: [RegExp, string][] = [
  [/\brm\s+(-\w*\s+)*-\w*[rf]|\brmdir\b|\bdel\s+\/|\bshred\b|\bfind\b.*-delete/i, 'It deletes files.'],
  [/\b(sudo|doas|su)\b/i, 'It runs with administrator rights.'],
  [/\b(curl|wget|iwr|invoke-webrequest)\b/i, 'It sends or downloads data over the internet.'],
  [/\bgit\s+(\S+\s+)*(push|reset|clean|rebase|filter-branch|checkout|restore|remote|config)\b/i, 'It publishes, rewrites or discards work in git.'],
  [/\b(npm|pnpm|yarn|cargo|gem|twine|poetry)\s+(\S+\s+)*(publish|unpublish|login|yank|upload)\b/i, 'It publishes a package.'],
  [/\b(vercel|netlify|firebase|heroku|fly|flyctl|render|wrangler|kubectl|terraform|helm|ansible|gcloud|aws|az|ssh|scp|rsync|docker\s+push)\b/i, 'It can reach a server or change a deployment.'],
  [/\b(drop|truncate)\s+(table|database|schema)\b|\bdelete\s+from\b|\bdropdb\b|migrate:(fresh|reset)/i, 'It can delete data in a database.'],
  [/\b(mkfs|dd|fdisk|shutdown|reboot|chmod\s+-R|chown|crontab|systemctl|kill(all)?|pkill)\b/i, 'It changes this computer, not only the project.'],
  [/(^|[\s'"=/])(~|\$HOME|\.\.)(\/|$|\s)|\/(etc|usr|var|home|root|Users)\//i, 'It touches files outside the project.'],
  [/\.env\b|\bprintenv\b|id_rsa|\.ssh|\.aws|\.npmrc/i, 'It may read passwords or keys.'],
  [/\|\s*(ba|z|da|fi)?sh\b|\beval\b|base64\s+(-d|--decode)/i, 'It runs code that is not shown here.'],
];
export const dangerOf = (command: string) => DANGEROUS.find(([pattern]) => pattern.test(command))?.[1] ?? null;

const WRITES = new Set(['write_file', 'edit_file', 'delete_file', 'run_command']);

export function decide(tool: string, input: Record<string, unknown>, context: PolicyContext): Decision {
  if (context.mode === 'ask' && WRITES.has(tool)) return { kind: 'deny', reason: 'Ask mode only reads. The person can switch to Agent mode to let you change files or run commands. Describe the change instead.' };

  if (tool === 'run_command') {
    const command = String(input.command).trim(), danger = dangerOf(command);
    const access = accessOf(input, context.sandbox);
    // Leaving the sandbox, in part or whole, is asked every time: a command allowed inside it is not allowed outside.
    const leaves = context.sandbox && access !== 'sandbox';
    if (!danger && !leaves && context.rememberedCommands.has(command)) return { kind: 'allow' };
    if (danger) return { kind: 'ask', reason: danger, danger: true, canRemember: false };
    if (access === 'sandbox' && context.autoRun) return { kind: 'allow' };
    if (access === 'sandbox') return { kind: 'ask', reason: 'It can change any file in this project. You can undo that, except in files git ignores.', danger: false, canRemember: true };
    if (access === 'network') return { kind: 'ask', reason: 'It can download and send data, including this project’s files.', danger: false, canRemember: false };
    return { kind: 'ask', reason: 'Commands run on your computer with your permissions.', danger: leaves, canRemember: !leaves };
  }
  if (typeof input.path === 'string') {
    const path = cleanRelative(input.path);
    if (isGitInternal(path)) return { kind: 'deny', reason: 'Git’s own files are off limits.' };
    if (isSensitive(path) && tool !== 'list_files') return { kind: 'ask', reason: 'This file may hold passwords or keys, and its text would be sent to your AI provider.', danger: true, canRemember: false };
  }
  if (tool === 'delete_file') return { kind: 'ask', reason: 'It deletes a file. You can undo it from the changes list.', danger: true, canRemember: false };
  if ((tool === 'write_file' || tool === 'edit_file') && !context.autoApproveEdits) return { kind: 'ask', reason: 'You chose to review every change first.', danger: false, canRemember: false };
  return { kind: 'allow' };
}
