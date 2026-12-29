import { t } from './i18n.ts';
import type { AiSettings, ProviderConfig, ProviderPreset, SandboxStatus, WorkspaceInfo } from '@baobab/protocol';

const TOKEN = 'baobab-token';
// The token arrives after the #, which browsers never send to a server, and is taken out of the address at once.
const fromLink = /[#&]token=([\w-]+)/.exec(location.hash)?.[1];
if (fromLink) { localStorage.setItem(TOKEN, fromLink); history.replaceState(null, '', location.pathname); }
// Started from an icon, the link holds a code that works once, because other programs can see the address a browser is opened with.
const code = /[#&]code=([\w-]+)/.exec(location.hash)?.[1];
if (code) history.replaceState(null, '', location.pathname);
export const signIn = async () => {
  if (!code) return;
  const answer = await fetch('/api/sign-in', { method: 'POST', headers: { 'X-Code': code } }).catch(() => null);
  if (answer?.ok) localStorage.setItem(TOKEN, ((await answer.json()) as { token: string }).token);
};
export const token = () => localStorage.getItem(TOKEN) ?? '';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(message: string, status: number, code: string) { super(message); this.status = status; this.code = code; }
}

export async function api<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { method, headers: { Authorization: `Bearer ${token()}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  } catch { throw new ApiError(t('Baobab Studio is not answering. Start it again from your applications, or check the terminal where you started it.'), 0, 'unreachable'); }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(data?.error?.message ?? `Error ${response.status}`, response.status, data?.error?.code ?? 'unknown');
  return data as T;
}
export const get = <T,>(path: string) => api<T>('GET', path);
export const post = <T,>(path: string, body: unknown = {}) => api<T>('POST', path, body);
export const query = (params: Record<string, string>) => `?${new URLSearchParams(params)}`;

export interface AppState {
  workspaces: (WorkspaceInfo & { missing: boolean })[]; projectsDir: string; github: boolean;
  templates: { id: string; label: string; description: string }[]; presets: (ProviderPreset & { maxOutputTokens: number; contextChars: number })[];
  providers: ProviderConfig[]; ai: AiSettings; sandbox: SandboxStatus; canQuit: boolean;
}
