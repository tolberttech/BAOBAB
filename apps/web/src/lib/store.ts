import type { GitStatus, Attachment } from '@baobab/protocol';
import { create } from 'zustand';
import type { AppState } from './api.ts';

export type Tab =
  | { id: string; kind: 'file'; path: string }
  | { id: string; kind: 'diff'; path: string; title: string; before: string; after: string }
  | { id: string; kind: 'preview'; path: string };
export interface Group { tabs: Tab[]; active: string | null }
/** What the store knows about an open file. Its text lives in the Monaco model. */
export interface Doc { hash: string | null; dirty: boolean; conflict: boolean; language: string; unreadable?: 'binary' | 'too-large' }
export interface Problem { path: string; line: number; column: number; severity: 'error' | 'warning' | 'info'; message: string; source: string }
export type SidePanel = 'files' | 'search' | 'git';
export type BottomPanel = 'terminal' | 'problems' | 'tasks';
export type Dialog =
  | { kind: 'settings'; section?: 'general' | 'ai' | 'github' } | { kind: 'open-folder' } | { kind: 'new-project' } | { kind: 'clone' } | { kind: 'palette'; mode: 'files' | 'commands' }
  | { kind: 'prompt'; title: string; label: string; value: string; action: string; submit: (value: string) => Promise<unknown> }
  | { kind: 'confirm'; title: string; text: string; action: string; danger?: boolean; submit: () => Promise<unknown> };
export interface Toast { id: number; text: string; error: boolean }

const saved = <T,>(key: string, fallback: T): T => { try { return JSON.parse(localStorage.getItem(`baobab-${key}`) ?? '') as T; } catch { return fallback; } };
export const remember = (key: string, value: unknown) => localStorage.setItem(`baobab-${key}`, JSON.stringify(value));

interface Studio {
  app: AppState | null; problem: string | null; signedOut: boolean; online: boolean;
  workspace: { id: string; name: string; path: string } | null;
  theme: 'dark' | 'light'; fontSize: number;
  side: SidePanel | null; bottom: BottomPanel | null; grandpa: boolean;
  /** On a phone one part fills the screen at a time. */
  phoneView: 'editor' | 'side' | 'grandpa' | 'bottom';
  groups: Group[]; focus: number; docs: Record<string, Doc>;
  problems: Problem[]; git: GitStatus | null; cursor: { line: number; column: number } | null;
  treeVersion: number; fsVersion: number;
  dialog: Dialog | null; toasts: Toast[]; attached: Attachment[]; draft: string;
}
export const useStudio = create<Studio>(() => ({
  app: null, problem: null, signedOut: false, online: false, workspace: null,
  theme: saved('theme', 'dark'), fontSize: saved('font-size', 14),
  side: innerWidth < 800 ? 'files' : saved('side', 'files'), bottom: saved('bottom', null), grandpa: saved('grandpa', innerWidth > 1100), phoneView: 'editor',
  groups: [{ tabs: [], active: null }], focus: 0, docs: {}, problems: [], git: null, cursor: null, treeVersion: 0, fsVersion: 0,
  dialog: null, toasts: [], attached: [], draft: '',
}));
export const set = useStudio.setState, state = useStudio.getState;

let toastId = 0;
export function toast(text: string, error = false) {
  const id = ++toastId;
  set((s) => ({ toasts: [...s.toasts.slice(-3), { id, text, error }] }));
  setTimeout(() => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })), error ? 9000 : 4000);
}
/** Runs an action from a button and shows its failure in plain words. */
export async function attempt<T>(work: () => Promise<T>): Promise<T | undefined> {
  try { return await work(); } catch (error) { toast(error instanceof Error ? error.message : String(error), true); return undefined; }
}
export const openDialog = (dialog: Dialog | null) => set({ dialog });
const narrow = () => innerWidth < 800;
export function showSide(side: SidePanel) { set((s) => (narrow() ? { side, phoneView: 'side' } : { side: s.side === side ? null : side })); remember('side', state().side); }
export function showBottom(bottom: BottomPanel | null) { set({ bottom, ...(narrow() ? { phoneView: bottom ? 'bottom' as const : 'editor' as const } : {}) }); remember('bottom', bottom); }
export function showGrandpa(open?: boolean) { set((s) => (narrow() ? { grandpa: true, phoneView: 'grandpa' } : { grandpa: open ?? !s.grandpa })); remember('grandpa', state().grandpa); }
export const currentTab = (s = state()): Tab | null => { const g = s.groups[s.focus]; return g?.tabs.find((x) => x.id === g.active) ?? null; };
