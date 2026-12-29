import crypto from 'node:crypto';
import type { AgentEvent, AgentMode, ApprovalRequest, Attachment, ChatMessage, Conversation, FileChange, PlanStep, ProviderConfig, RunStatus, SpecialistRole, ToolCall, ToolResult, WorkspaceInfo } from '@baobab/protocol';
import { presetOf } from '../ai/presets.ts';
import type { Providers } from '../ai/providers.ts';
import type { Audit } from '../audit.ts';
import { transaction, type Db } from '../db.ts';
import { UserError, messageOf } from '../errors.ts';
import type { Git } from '../git.ts';
import type { Sandbox } from '../sandbox.ts';
import type { Files } from '../workspace/files.ts';
import { cleanRelative, isGitInternal, isSensitive } from '../workspace/paths.ts';
import { Checkpoints } from './checkpoints.ts';
import { compact, repair, sizeOf } from './history.ts';
import { accessOf, decide } from './policy.ts';
import { GRANDPA_PROMPT, projectContext, specialistPrompt } from './prompts.ts';
import type { Snapshots } from './snapshots.ts';
import { GRANDPA_TOOLS, SPECIALISTS, TOOLS, specs, type ToolContext, type ToolName } from './tools.ts';

export interface Project { info: WorkspaceInfo; files: Files; git: Git }
export interface StartOptions { text: string; mode: AgentMode; autoApproveEdits: boolean; autoRun?: boolean; attachments?: Attachment[] }

interface Pending { request: ApprovalRequest; agent?: SpecialistRole; resolve: (approved: boolean) => void }
interface Run {
  id: string; conversationId: string; project: Project; config: ProviderConfig; options: StartOptions;
  controller: AbortController; steps: number; pending: Map<string, Pending>; streaming: string;
}
export interface ConversationView {
  conversation: Conversation; messages: ChatMessage[]; plan: PlanStep[]; changes: FileChange[];
  running: string | null; streaming: string; approvals: ApprovalRequest[];
}
class StepLimit extends Error {}
const SPECIALIST_STEPS = 15;

export class AgentRunner {
  private readonly db: Db;
  private readonly providers: Providers;
  private readonly audit: Audit;
  private readonly sandbox: Sandbox;
  private readonly snapshots: Snapshots;
  private readonly working = new Set<Promise<void>>();
  private readonly emit: (conversationId: string, event: AgentEvent) => void;
  readonly checkpoints: Checkpoints;
  private readonly runs = new Map<string, Run>(); // by conversation
  private readonly remembered = new Map<string, Set<string>>(); // commands allowed for the rest of a conversation

  constructor(db: Db, providers: Providers, audit: Audit, sandbox: Sandbox, snapshots: Snapshots, emit: (conversationId: string, event: AgentEvent) => void) {
    this.db = db; this.providers = providers; this.audit = audit; this.sandbox = sandbox; this.snapshots = snapshots; this.emit = emit; this.checkpoints = new Checkpoints(db);
  }

  // ---- Conversations ------------------------------------------------------------------------------------------------
  list(workspaceId: string): Conversation[] {
    return this.db.prepare('SELECT id, workspace_id AS workspaceId, title, updated FROM conversations WHERE workspace_id = ? ORDER BY updated DESC LIMIT 100').all(workspaceId) as unknown as Conversation[];
  }
  create(workspaceId: string): Conversation {
    const c: Conversation = { id: crypto.randomUUID(), workspaceId, title: '', updated: Date.now() };
    // The prompt is kept with the conversation, so an update to Baobab Studio does not change one that is under way.
    this.db.prepare('INSERT INTO conversations (id, workspace_id, title, system, updated) VALUES (?, ?, ?, ?, ?)').run(c.id, workspaceId, c.title, GRANDPA_PROMPT, c.updated);
    return c;
  }
  private row(id: string, workspaceId: string) {
    const row = this.db.prepare('SELECT id, workspace_id AS workspaceId, title, updated, system, plan, context FROM conversations WHERE id = ? AND workspace_id = ?').get(id, workspaceId) as (Conversation & { system: string; plan: string; context: string | null }) | undefined;
    if (!row) throw new UserError('That conversation does not exist.', 404, 'not_found');
    return row;
  }
  private stored(id: string, after = -1): ChatMessage[] {
    return (this.db.prepare('SELECT json FROM messages WHERE conversation_id = ? AND seq > ? ORDER BY seq').all(id, after) as { json: string }[]).map((r) => JSON.parse(r.json) as ChatMessage);
  }
  view(id: string, workspaceId: string): ConversationView {
    const { system: _s, context: _c, plan, ...conversation } = this.row(id, workspaceId);
    const run = this.runs.get(id);
    return {
      conversation, plan: JSON.parse(plan), changes: this.checkpoints.list(id), running: run?.id ?? null, streaming: run?.streaming ?? '',
      approvals: run ? [...run.pending.values()].map((p) => p.request) : [],
      messages: this.stored(id).map((m) => { if (m.role !== 'assistant') return m; const { raw: _raw, ...rest } = m; return rest; }),
    };
  }
  remove(id: string, workspaceId: string) {
    this.row(id, workspaceId);
    if (this.runs.has(id)) throw new UserError('Stop Grandpa before you delete this conversation.', 409, 'running');
    this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
    this.remembered.delete(id);
  }
  private append(id: string, message: ChatMessage) {
    transaction(this.db, () => {
      this.db.prepare('INSERT INTO messages (conversation_id, seq, json) SELECT ?, COALESCE(MAX(seq), -1) + 1, ? FROM messages WHERE conversation_id = ?').run(id, JSON.stringify(message), id);
      this.db.prepare('UPDATE conversations SET updated = ? WHERE id = ?').run(Date.now(), id);
    });
  }
  /** What is sent to the AI: the whole conversation, or the shortened one plus everything after it. */
  private context(id: string, workspaceId: string): ChatMessage[] {
    const saved = this.row(id, workspaceId).context;
    if (!saved) return this.stored(id);
    const { messages, upTo } = JSON.parse(saved) as { messages: ChatMessage[]; upTo: number };
    return [...messages, ...this.stored(id, upTo)];
  }

  // ---- Runs ---------------------------------------------------------------------------------------------------------
  /** Starts work and returns at once. Progress arrives as events. */
  async start(project: Project, conversationId: string, options: StartOptions): Promise<{ runId: string }> {
    const conversation = this.row(conversationId, project.info.id);
    if (this.runs.has(conversationId)) throw new UserError('Grandpa is still working. Stop him first, or wait.', 409, 'running');
    if (!options.text.trim()) throw new UserError('Write a message first.');
    const config = this.providers.active();
    const run: Run = { id: crypto.randomUUID(), conversationId, project, config, options, controller: new AbortController(), steps: 0, pending: new Map(), streaming: '' };
    this.runs.set(conversationId, run);
    try {
      const history = this.stored(conversationId);
      const fixed = repair(history);
      if (fixed.length > history.length) this.append(conversationId, fixed.at(-1)!);
      const message = await this.userMessage(run, history.length === 0);
      this.append(conversationId, message);
      if (!conversation.title) this.db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run(options.text.trim().split('\n')[0]!.slice(0, 80), conversationId);
      this.audit.record({ workspaceId: project.info.id, actor: 'person', action: 'message', target: options.text.slice(0, 200), outcome: options.mode });
      this.emit(conversationId, { type: 'run-start', runId: run.id });
      this.emit(conversationId, { type: 'message', message });
    } catch (error) { this.runs.delete(conversationId); throw error; }
    const work = this.execute(run).finally(() => this.working.delete(work));
    this.working.add(work);
    return { runId: run.id };
  }

  private async userMessage(run: Run, first: boolean): Promise<ChatMessage> {
    const { files, info } = run.project, { text, mode, attachments = [] } = run.options;
    const room = Math.min(12_000, run.config.contextChars * 0.25);
    const parts: string[] = [];
    if (first) parts.push(await projectContext(info.name, files, room));
    for (const a of attachments) {
      const path = cleanRelative(a.path);
      if (isGitInternal(path)) continue;
      if (isSensitive(path)) throw new UserError(`"${path}" may hold passwords or keys, so it is not attached. Copy only the part that is safe to share.`, 403, 'sensitive');
      const file = await files.read(path);
      if (file.binary) throw new UserError(`"${path}" is not a text file that can be attached.`);
      const lines = file.content.split('\n').slice((a.startLine ?? 1) - 1, a.endLine).join('\n');
      parts.push(`ATTACHED ${path}${a.startLine ? ` (lines ${a.startLine} to ${a.endLine})` : ''}\n${lines.slice(0, room)}${a.problems?.length ? `\nProblems the editor reports:\n${a.problems.slice(0, 30).join('\n')}` : ''}`);
    }
    parts.push(`REQUEST (${mode} mode)\n${text}`);
    return { role: 'user', content: parts.join('\n\n'), display: text, ...(attachments.length ? { attachments: attachments.map((a) => a.path) } : {}) };
  }

  private async execute(run: Run) {
    let status: RunStatus = 'done', error: string | undefined;
    const system = this.row(run.conversationId, run.project.info.id).system;
    try {
      const limits = presetOf(run.config.preset).limits;
      await this.loop(run, {
        system, tools: GRANDPA_TOOLS, maxSteps: this.providers.ai.maxSteps,
        read: () => {
          const messages = this.context(run.conversationId, run.project.info.id);
          const maxMessages = limits?.messages ?? Infinity;
          if (sizeOf(messages) <= run.config.contextChars && messages.length <= maxMessages) return messages;
          const shorter = compact(messages, run.config.contextChars / 2, maxMessages);
          const { n } = this.db.prepare('SELECT MAX(seq) AS n FROM messages WHERE conversation_id = ?').get(run.conversationId) as { n: number };
          this.db.prepare('UPDATE conversations SET context = ? WHERE id = ?').run(JSON.stringify({ messages: shorter, upTo: n }), run.conversationId);
          this.emit(run.conversationId, { type: 'notice', text: 'Older parts of this conversation were shortened for the AI, to save data and cost.' });
          return shorter;
        },
        add: (message) => this.append(run.conversationId, message),
      });
    } catch (failure) {
      if (run.controller.signal.aborted) status = 'stopped';
      else if (failure instanceof StepLimit) status = 'step-limit';
      else {
        status = failure instanceof UserError && failure.code === 'token_limit' ? 'token-limit' : 'error';
        error = failure instanceof UserError ? failure.message : 'Something went wrong inside Baobab Studio. The details are in the terminal where it was started, or in baobab.log in its data folder.';
        if (!(failure instanceof UserError)) console.error('[agent]', failure);
      }
    }
    this.runs.delete(run.conversationId);
    this.audit.record({ workspaceId: run.project.info.id, actor: 'grandpa', action: 'run', target: `${run.steps} steps, ${run.config.label} ${run.config.model}`, outcome: error ? `${status}: ${error}` : status });
    this.emit(run.conversationId, { type: 'run-end', runId: run.id, status, ...(error ? { error } : {}) });
  }

  private async loop(run: Run, job: { system: string; tools: readonly ToolName[]; maxSteps: number; agent?: SpecialistRole; read: () => ChatMessage[]; add: (m: ChatMessage) => void }): Promise<string> {
    const { signal } = run.controller, send = (event: AgentEvent) => this.emit(run.conversationId, event), tag = job.agent ? { agent: job.agent } : {};
    const tools = specs(job.tools);
    let cutOffs = 0;
    for (let step = 1; ; step++) {
      if (step > job.maxSteps) throw new StepLimit();
      signal.throwIfAborted();
      run.steps += 1; run.streaming = '';
      const reply = await this.providers.complete(run.config, {
        system: job.system, messages: job.read(), tools, signal,
        onText: (text) => { if (!job.agent) run.streaming += text; send({ type: 'text', text, ...tag }); },
      });
      signal.throwIfAborted();
      run.streaming = '';
      send({ type: 'usage', inputTokens: reply.usage.inputTokens, outputTokens: reply.usage.outputTokens, costUsd: reply.costUsd });
      const { raw: _raw, ...visible } = reply.message;

      if (reply.stop === 'refusal') throw new UserError('The AI service declined this request. Try asking in a different way.', 422, 'refused');
      if (reply.stop === 'length') {
        // A call that was cut off must not run. The half answer is not kept either: the model is asked to go smaller.
        if (++cutOffs > 2) throw new UserError('The answers are longer than this model may write at once. Ask for a smaller piece, or raise “Longest answer” in Settings.', 422, 'too_long');
        job.add({ role: 'assistant', content: reply.message.content || '(cut off)', toolCalls: [] });
        job.add({ role: 'user', content: 'Your last reply was cut off because it was too long, and none of its tools ran. Go on in smaller steps: write one file at a time, and split long files.', display: '' });
        continue;
      }
      cutOffs = 0;
      job.add(reply.message);
      send({ type: 'message', message: visible, ...tag });
      if (reply.stop === 'end' || !reply.message.toolCalls.length) return reply.message.content;

      const results: ToolResult[] = [];
      for (const call of reply.message.toolCalls) {
        send({ type: 'tool-start', call, ...tag });
        const result = signal.aborted ? { id: call.id, name: call.name, content: 'Not run: the person stopped the work.', isError: true } : await this.runTool(run, call, job.tools, job.agent);
        results.push(result);
        send({ type: 'tool-end', result, ...tag });
      }
      job.add({ role: 'tool', results });
    }
  }

  private async runTool(run: Run, call: ToolCall, allowed: readonly ToolName[], agent?: SpecialistRole): Promise<ToolResult> {
    const { project, options, controller } = run, actor = agent ?? 'grandpa';
    const answer = (content: string, isError = false): ToolResult => ({ id: call.id, name: call.name, content, ...(isError ? { isError } : {}) });
    const { files } = project;
    const target = String(call.input.command ?? call.input.path ?? call.input.query ?? call.input.role ?? '');
    const record = (outcome: string) => this.audit.record({ workspaceId: project.info.id, actor, action: call.name, target, outcome });

    if (!allowed.includes(call.name as ToolName)) return answer(`There is no tool "${call.name}" here. Use: ${allowed.join(', ')}.`, true);
    const tool = TOOLS[call.name as ToolName];
    const parsed = tool.schema.safeParse(call.input);
    if (!parsed.success) return answer(`That input is not right: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}. Send the call again.`, true);
    const input = parsed.data as Record<string, unknown>;

    try {
      const memory = this.remembered.get(run.conversationId) ?? new Set<string>();
      const sandbox = call.name === 'run_command' && await this.sandbox.covers(project.files.root) ? this.sandbox : null;
      const access = call.name === 'run_command' ? accessOf(input, Boolean(sandbox)) : undefined;
      const autoRun = Boolean(sandbox && options.autoRun && access === 'sandbox' && await this.undoCovers(files));
      const decision = decide(call.name, input, { mode: options.mode, autoApproveEdits: options.autoApproveEdits, rememberedCommands: memory, sandbox: Boolean(sandbox), autoRun });
      if (decision.kind === 'deny') { record('denied by policy'); return answer(decision.reason, true); }
      if (decision.kind === 'ask') {
        const shown = (await tool.preview?.(input, project.files)) ?? { title: `${call.name} ${target}` };
        const approved = await this.ask(run, { ...shown, ...(access ? { access } : {}), id: crypto.randomUUID(), tool: call.name, reason: decision.reason, danger: decision.danger, canRemember: decision.canRemember }, agent);
        if (!approved) { record('refused by person'); return answer('The person refused this. Do not try to do it another way.', true); }
        record('approved by person');
      }
      const content = await tool.run(input, this.toolContext(run, controller.signal, sandbox));
      record(access ? `done (${{ sandbox: 'in the sandbox', network: 'in the sandbox, with the internet', computer: 'without a sandbox' }[access]})` : 'done');
      return answer(content);
    } catch (error) {
      if (controller.signal.aborted) return answer('Stopped by the person.', true);
      if (error instanceof StepLimit) return answer('The specialist ran out of steps before finishing.', true);
      if (error instanceof UserError && ['token_limit', 'offline'].includes(error.code)) throw error;
      record(`failed: ${messageOf(error)}`);
      return answer(messageOf(error), true);
    }
  }

  private async undoCovers(files: Files): Promise<boolean> {
    const snapshot = await this.snapshots.take(files.root);
    if (snapshot) this.snapshots.close(snapshot);
    return snapshot?.complete ?? false;
  }
  private async observe<T>(run: Run, work: () => Promise<T>): Promise<T> {
    const { files } = run.project, snapshot = await this.snapshots.take(files.root);
    if (!snapshot) { this.emit(run.conversationId, { type: 'notice', text: 'This project has too many files for undo to cover what commands change.' }); return work(); }
    try { return await work(); } finally {
      const { missed } = await this.snapshots.differences(snapshot, (d) => this.checkpoints.changed(files, run.conversationId, run.id, d)).finally(() => this.snapshots.close(snapshot));
      this.emit(run.conversationId, { type: 'changes', changes: this.checkpoints.list(run.conversationId) });
      if (missed) this.emit(run.conversationId, { type: 'notice', text: 'Undo does not cover everything the last command changed: some files were too large or too many.' });
    }
  }
  private toolContext(run: Run, signal: AbortSignal, sandbox: Sandbox | null): ToolContext {
    const { files, git } = run.project;
    return {
      files, git, signal, sandbox,
      maxOutputChars: Math.floor(Math.min(30_000, run.config.contextChars / 4)),
      change: async (input, work) => {
        const path = cleanRelative(input);
        await this.checkpoints.before(files, run.conversationId, run.id, path);
        try { await work(); } finally { await this.checkpoints.after(files, run.id, path); }
        this.emit(run.conversationId, { type: 'changes', changes: this.checkpoints.list(run.conversationId) });
      },
      observe: (work) => this.observe(run, work),
      setPlan: (steps) => {
        this.db.prepare('UPDATE conversations SET plan = ? WHERE id = ?').run(JSON.stringify(steps), run.conversationId);
        this.emit(run.conversationId, { type: 'plan', steps });
      },
      delegate: async (role, task) => {
        const { tools, brief } = SPECIALISTS[role];
        const room = Math.min(8000, run.config.contextChars * 0.2);
        let messages: ChatMessage[] = [{ role: 'user', content: `${await projectContext(run.project.info.name, files, room)}\n\nTASK (${run.options.mode} mode)\n${task}` }];
        const max = presetOf(run.config.preset).limits?.messages ?? Infinity;
        return this.loop(run, {
          system: specialistPrompt(brief), tools, maxSteps: SPECIALIST_STEPS, agent: role,
          read: () => { if (sizeOf(messages) > run.config.contextChars || messages.length > max) messages = compact(messages, run.config.contextChars / 2, max); return messages; },
          add: (m) => { messages.push(m); },
        });
      },
    };
  }

  // ---- Approvals ----------------------------------------------------------------------------------------------------
  private ask(run: Run, request: ApprovalRequest, agent?: SpecialistRole): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const { signal } = run.controller;
      const stop = () => { run.pending.delete(request.id); reject(signal.reason); };
      signal.addEventListener('abort', stop, { once: true });
      run.pending.set(request.id, { request, agent, resolve: (approved) => { signal.removeEventListener('abort', stop); run.pending.delete(request.id); resolve(approved); } });
      this.emit(run.conversationId, { type: 'approval', request, ...(agent ? { agent } : {}) });
    });
  }
  answer(conversationId: string, workspaceId: string, approvalId: string, approved: boolean, remember: boolean) {
    this.row(conversationId, workspaceId);
    const pending = this.runs.get(conversationId)?.pending.get(approvalId);
    if (!pending) throw new UserError('That question was already answered, or the work has stopped.', 404, 'not_found');
    if (approved && remember && pending.request.canRemember && pending.request.command) {
      const set = this.remembered.get(conversationId) ?? new Set<string>();
      set.add(pending.request.command.trim());
      this.remembered.set(conversationId, set);
    }
    pending.resolve(approved);
    this.emit(conversationId, { type: 'approval-resolved', id: approvalId, approved });
  }
  stop(conversationId: string, workspaceId: string) { this.row(conversationId, workspaceId); this.runs.get(conversationId)?.controller.abort(new Error('Stopped by the person.')); }
  /** Stops everything and waits, for a moment, until it is written down. */
  async stopAll() {
    for (const run of this.runs.values()) run.controller.abort(new Error('Baobab Studio is closing.'));
    await Promise.race([Promise.allSettled(this.working), new Promise((resolve) => { setTimeout(resolve, 5000).unref(); })]);
  }

  async undo(project: Project, conversationId: string, changes: { runId: string; path: string }[], force: boolean) {
    this.row(conversationId, project.info.id);
    if (this.runs.has(conversationId)) throw new UserError('Stop Grandpa before you undo his changes.', 409, 'running');
    // Newest first, so a file changed in several runs goes back step by step.
    for (const { runId, path } of [...changes].reverse()) {
      await this.checkpoints.undo(project.files, conversationId, runId, path, force);
      this.audit.record({ workspaceId: project.info.id, actor: 'person', action: 'undo', target: path, outcome: 'done' });
    }
    return this.checkpoints.list(conversationId);
  }
}
