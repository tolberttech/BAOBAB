import type { AgentEvent, AgentMode, ApprovalRequest, ChatMessage, Conversation, FileChange, PlanStep, RunStatus, SpecialistRole, ToolCall, ToolResult } from '@baobab/protocol';
import { create } from 'zustand';
import { api, get, post } from './api.ts';
import { t } from './i18n.ts';
import { on } from './live.ts';
import { attempt, remember, set as setStudio, showGrandpa, state as studio } from './store.ts';
import { saveAll, wsPath } from './workspace.ts';

/** One line in the conversation as it is shown. */
export type Item =
  | { kind: 'person'; text: string; attachments: string[] }
  | { kind: 'answer'; text: string; agent?: SpecialistRole }
  | { kind: 'tool'; call: ToolCall; result?: ToolResult; agent?: SpecialistRole }
  | { kind: 'notice'; text: string; tone: 'info' | 'error' };

interface View { conversation: Conversation; messages: ChatMessage[]; plan: PlanStep[]; changes: FileChange[]; running: string | null; streaming: string; approvals: ApprovalRequest[] }
interface Grandpa {
  conversations: Conversation[]; current: string | null; items: Item[]; plan: PlanStep[]; changes: FileChange[]; approvals: ApprovalRequest[];
  running: boolean; streaming: string; streamingAgent?: SpecialistRole; tokens: number; cost: number | null; mode: AgentMode; reviewEdits: boolean; autoRun: boolean;
}
export const useGrandpa = create<Grandpa>(() => ({
  conversations: [], current: null, items: [], plan: [], changes: [], approvals: [], running: false, streaming: '', tokens: 0, cost: null,
  mode: localStorage.getItem('baobab-mode') === '"agent"' ? 'agent' : 'ask', reviewEdits: localStorage.getItem('baobab-review') === 'true', autoRun: localStorage.getItem('baobab-autorun') === 'true',
}));
const set = useGrandpa.setState, state = useGrandpa.getState;
export const setMode = (mode: AgentMode) => { set({ mode }); remember('mode', mode); };
export const setAutoRun = (autoRun: boolean) => { set({ autoRun }); remember('autorun', autoRun); };
export const setReview = (reviewEdits: boolean) => { set({ reviewEdits }); remember('review', reviewEdits); };

function toItems(messages: ChatMessage[]): Item[] {
  const items: Item[] = [];
  for (const m of messages) {
    if (m.role === 'user') { if (m.display !== '') items.push({ kind: 'person', text: m.display ?? m.content, attachments: m.attachments ?? [] }); } else if (m.role === 'assistant') {
      if (m.content) items.push({ kind: 'answer', text: m.content });
      for (const call of m.toolCalls) items.push({ kind: 'tool', call });
    } else for (const result of m.results) {
      const item = items.findLast((i) => i.kind === 'tool' && i.call.id === result.id && !i.result);
      if (item?.kind === 'tool') item.result = result;
    }
  }
  return items;
}

const path = (id: string, rest = '') => wsPath(`/conversations/${id}${rest}`);
export async function loadConversations() { set({ conversations: await get<Conversation[]>(wsPath('/conversations')) }); }

export async function openConversation(id: string) {
  const view = await get<View>(path(id));
  set({ current: id, items: toItems(view.messages), plan: view.plan, changes: view.changes, approvals: view.approvals, running: view.running !== null, streaming: view.streaming, tokens: 0, cost: null });
}
export const newConversation = () => set({ current: null, items: [], plan: [], changes: [], approvals: [], running: false, streaming: '', tokens: 0, cost: null });
export async function deleteConversation(id: string) {
  await attempt(async () => { await api('DELETE', path(id)); if (state().current === id) newConversation(); await loadConversations(); });
}

export async function ask(text: string, mode = state().mode): Promise<boolean> {
  showGrandpa(true);
  const done = await attempt(async () => {
    // Grandpa works with what is on the disk, so what is typed but not saved goes there first.
    if (!(await saveAll())) throw new Error(t('Some files could not be saved, so Grandpa was not asked. Sort those out first.'));
    let id = state().current;
    if (!id) { ({ id } = await post<Conversation>(wsPath('/conversations'))); set({ current: id }); }
    await post(path(id, '/messages'), { text, mode, autoApproveEdits: !state().reviewEdits, autoRun: state().autoRun, attachments: studio().attached });
    setStudio({ attached: [], draft: '' });
    return true;
  });
  void loadConversations().catch(() => {});
  return done ?? false;
}
export const stop = () => attempt(() => post(path(state().current!, '/stop')));
export const answer = (id: string, approved: boolean, remember = false) => attempt(() => post(path(state().current!, `/approvals/${id}`), { approved, remember }));
export async function undo(changes: FileChange[], force = false) {
  set({ changes: await post<FileChange[]>(path(state().current!, '/undo'), { changes: changes.map(({ runId, path: p }) => ({ runId, path: p })), force }) });
}
export const originalOf = (change: FileChange) => get<{ content: string }>(path(state().current!, `/original?${new URLSearchParams({ run: change.runId, path: change.path })}`));

const ENDINGS: Record<RunStatus, string> = {
  done: '', error: '', 'token-limit': '', stopped: 'Stopped. Nothing else will be changed.',
  'step-limit': 'Grandpa reached the step limit you set. Send “continue” to let him go on.',
};
function handle(event: AgentEvent) {
  const add = (item: Item) => set((s) => ({ items: [...s.items, item] }));
  switch (event.type) {
    case 'run-start': set({ running: true, streaming: '', tokens: 0, cost: null }); break;
    case 'text': set((s) => ({ streaming: (s.streamingAgent === event.agent ? s.streaming : '') + event.text, streamingAgent: event.agent })); break;
    case 'message':
      set({ streaming: '' });
      if (event.message.role === 'user') add({ kind: 'person', text: event.message.display ?? event.message.content, attachments: event.message.attachments ?? [] });
      if (event.message.role === 'assistant' && event.message.content) add({ kind: 'answer', text: event.message.content, agent: event.agent });
      break;
    case 'tool-start': add({ kind: 'tool', call: event.call, agent: event.agent }); break;
    case 'tool-end': set((s) => ({ items: s.items.map((i) => (i.kind === 'tool' && i.call.id === event.result.id && !i.result ? { ...i, result: event.result } : i)) })); break;
    case 'approval': set((s) => ({ approvals: [...s.approvals, event.request] })); showGrandpa(true); break;
    case 'approval-resolved': set((s) => ({ approvals: s.approvals.filter((a) => a.id !== event.id) })); break;
    case 'plan': set({ plan: event.steps }); break;
    case 'changes': set({ changes: event.changes }); break;
    case 'usage': set((s) => ({ tokens: s.tokens + event.inputTokens + event.outputTokens, cost: event.costUsd === null ? s.cost : (s.cost ?? 0) + event.costUsd })); break;
    case 'notice': add({ kind: 'notice', text: t(event.text), tone: 'info' }); break;
    case 'run-end':
      set({ running: false, streaming: '', approvals: [] });
      if (event.error || ENDINGS[event.status]) add({ kind: 'notice', text: event.error ?? t(ENDINGS[event.status]), tone: event.error ? 'error' : 'info' });
      break;
  }
}
export function startGrandpa() {
  on('agent', (m) => { if (m.conversationId === state().current) handle(m.event); });
  // After a lost connection the server has the whole story.
  on('ready', () => { const { current } = state(); if (current) void attempt(() => openConversation(current)); });
  // The conversation that was open comes back with the project.
  const key = `conversation:${studio().workspace!.id}`;
  let last: string | null = null;
  try { last = JSON.parse(localStorage.getItem(`baobab-${key}`) ?? 'null') as string | null; } catch { /* nothing to restore */ }
  useGrandpa.subscribe((s, before) => { if (s.current !== before.current) remember(key, s.current); });
  void attempt(async () => { await loadConversations(); if (last && !state().current && state().conversations.some((c) => c.id === last)) await openConversation(last); });
}
