/** Everything that opens, saves and follows files in the current project. */
import type { FileContent, GitStatus, LanguageSupport, UnreadableFile } from '@baobab/protocol';
import { ApiError, get, post, query, token, type AppState } from './api.ts';
import { t } from './i18n.ts';
import { on, send, socketUrl } from './live.ts';
import type * as Monaco from 'monaco-editor';
import { attempt, currentTab, openDialog, set, state, toast, type Doc, type Problem, type Tab } from './store.ts';

let monaco: typeof Monaco;
export const getMonaco = () => monaco;
export const wsPath = (path = '') => `/workspaces/${state().workspace!.id}${path}`;

const base = () => state().workspace!.path.replace(/\\/g, '/');
export const uriOf = (path: string) => monaco.Uri.file(`${base()}/${path}`);
export const pathOf = (uri: Monaco.Uri): string | null => { const root = `${monaco.Uri.file(base()).path}/`; return uri.scheme === 'file' && uri.path.startsWith(root) ? uri.path.slice(root.length) : null; };
export const modelOf = (path: string) => monaco.editor.getModel(uriOf(path));

export async function loadApp() { set({ app: await get<AppState>('/state') }); }

// ---- Unsaved text is kept in the browser, so a power cut or a closed tab loses nothing ---------------------------------
const draftKey = (path: string) => `baobab-draft:${state().workspace!.id}:${path}`;
const draftTimers = new Map<string, number>();
function keepDraft(path: string) {
  clearTimeout(draftTimers.get(path));
  draftTimers.set(path, window.setTimeout(() => {
    const doc = state().docs[path], model = modelOf(path);
    if (!doc?.dirty || !model) { localStorage.removeItem(draftKey(path)); return; }
    try { localStorage.setItem(draftKey(path), JSON.stringify({ text: model.getValue(), hash: doc.hash })); } catch { /* the browser's storage is full: saving still works */ }
  }, 400));
}
const dropDraft = (path: string) => { clearTimeout(draftTimers.get(path)); localStorage.removeItem(draftKey(path)); };

// ---- Documents ---------------------------------------------------------------------------------------------------------
const setDoc = (path: string, change: Partial<Doc>) => set((s) => (s.docs[path] ? { docs: { ...s.docs, [path]: { ...s.docs[path]!, ...change } } } : {}));
const savedVersion = new Map<string, number>();

function openModel(path: string, file: FileContent) {
  const draft = JSON.parse(localStorage.getItem(draftKey(path)) ?? 'null') as { text: string; hash: string | null } | null;
  let model = modelOf(path);
  if (!model) model = monaco.editor.createModel(file.content, undefined, uriOf(path));
  savedVersion.set(path, model.getAlternativeVersionId());
  set((s) => ({ docs: { ...s.docs, [path]: { hash: file.hash, dirty: false, conflict: false, language: model.getLanguageId() } } }));
  model.onDidChangeContent(() => {
    const dirty = model.getAlternativeVersionId() !== savedVersion.get(path);
    if (dirty !== state().docs[path]?.dirty) setDoc(path, { dirty });
    keepDraft(path);
  });
  if (draft && draft.text !== file.content) {
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text: draft.text }], () => null);
    if (draft.hash !== file.hash) setDoc(path, { conflict: true });
    toast(t('Your unsaved changes to {file} were restored.', { file: path }));
  }
  void startLanguageServer(model.getLanguageId());
}

/** Puts new disk text into an open file without losing the cursor or the undo history. */
function replaceText(path: string, content: string, hash: string) {
  const model = modelOf(path);
  if (!model) return;
  if (model.getValue() !== content) model.pushEditOperations([], [{ range: model.getFullModelRange(), text: content }], () => null);
  savedVersion.set(path, model.getAlternativeVersionId());
  setDoc(path, { hash, dirty: false, conflict: false });
  dropDraft(path);
}

let reveal: { path: string; line: number; column: number } | null = null;
const revealListeners = new Set<() => void>();
export const onReveal = (listener: () => void) => { revealListeners.add(listener); return () => { revealListeners.delete(listener); }; };
export const takeReveal = (path: string) => { if (reveal?.path !== path) return null; const r = reveal; reveal = null; return r; };

const loading = new Map<string, Promise<void>>();
export async function openFile(path: string, at?: { line: number; column: number }) {
  await monacoReady;
  if (!state().docs[path]) {
    let job = loading.get(path);
    if (!job) {
      job = get<FileContent | UnreadableFile>(wsPath(`/file${query({ path })}`)).then((file) => {
        if (file.binary) set((s) => ({ docs: { ...s.docs, [path]: { hash: null, dirty: false, conflict: false, language: 'binary', unreadable: file.reason } } }));
        else openModel(path, file);
      }).finally(() => loading.delete(path));
      loading.set(path, job);
    }
    if (!(await attempt(() => job.then(() => true)))) return;
  }
  if (at) reveal = { path, ...at };
  openTab({ id: `file:${path}`, kind: 'file', path });
  for (const l of revealListeners) l();
}

export async function saveFile(path: string, overwrite = false): Promise<boolean> {
  const doc = state().docs[path], model = modelOf(path);
  if (!doc || !model || (!doc.dirty && !overwrite)) return true;
  const version = model.getAlternativeVersionId();
  try {
    const { hash } = await post<{ hash: string }>(wsPath('/file'), { path, content: model.getValue(), ...(overwrite ? {} : { expectedHash: doc.hash }) });
    savedVersion.set(path, version);
    setDoc(path, { hash, dirty: model.getAlternativeVersionId() !== version, conflict: false });
    dropDraft(path);
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.code === 'conflict') setDoc(path, { conflict: true });
    toast(`${error instanceof Error ? error.message : error} ${t('Your text is kept in this browser.')}`, true);
    return false;
  }
}
export async function saveAll() {
  const results = [];
  for (const [path, doc] of Object.entries(state().docs)) if (doc.dirty) results.push(await saveFile(path));
  return results.every(Boolean);
}
export async function useDiskVersion(path: string) {
  await attempt(async () => { const file = await get<FileContent | UnreadableFile>(wsPath(`/file${query({ path })}`)); if (!file.binary) replaceText(path, file.content, file.hash); });
}
export async function compareWithDisk(path: string) {
  await attempt(async () => { const file = await get<FileContent | UnreadableFile>(wsPath(`/file${query({ path })}`)); openDiff(path, t('{file}: on disk and yours', { file: path }), file.binary ? '' : file.content, modelOf(path)?.getValue() ?? ''); });
}

// ---- Tabs --------------------------------------------------------------------------------------------------------------
export function openTab(tab: Tab, group = state().focus) {
  set((s) => ({
    focus: group, phoneView: 'editor',
    groups: s.groups.map((g, i) => (i !== group ? g : { active: tab.id, tabs: g.tabs.some((x) => x.id === tab.id) ? g.tabs.map((x) => (x.id === tab.id ? tab : x)) : [...g.tabs, tab] })),
  }));
}
export const openDiff = (path: string, title: string, before: string, after: string) => openTab({ id: `diff:${title}`, kind: 'diff', path, title, before, after });
export const openPreview = () => openTab({ id: 'preview', kind: 'preview', path: '' }, state().groups.length - 1);

function removeTab(id: string, group: number) {
  set((s) => {
    let groups = s.groups.map((g, i) => {
      if (i !== group) return g;
      const at = g.tabs.findIndex((x) => x.id === id), tabs = g.tabs.filter((x) => x.id !== id);
      return { tabs, active: g.active === id ? (tabs[Math.min(at, tabs.length - 1)]?.id ?? null) : g.active };
    });
    if (groups.length > 1) groups = groups.filter((g) => g.tabs.length > 0);
    if (!groups.length) groups = [{ tabs: [], active: null }];
    return { groups, focus: Math.min(s.focus, groups.length - 1) };
  });
  const path = id.startsWith('file:') ? id.slice(5) : null;
  if (path && !state().groups.some((g) => g.tabs.some((x) => x.id === id))) forget(path);
}
function forget(path: string) {
  modelOf(path)?.dispose();
  dropDraft(path);
  set((s) => { const { [path]: _, ...docs } = s.docs; return { docs }; });
}
export function closeTab(id: string, group = state().focus) {
  const path = id.startsWith('file:') ? id.slice(5) : null;
  const elsewhere = state().groups.some((g, i) => i !== group && g.tabs.some((x) => x.id === id));
  if (path && state().docs[path]?.dirty && !elsewhere) {
    openDialog({ kind: 'confirm', title: t('Close without saving?'), text: t('{file} has changes that are not saved. Closing it throws them away.', { file: path }), action: t('Throw away changes'), danger: true, submit: async () => removeTab(id, group) });
    return;
  }
  removeTab(id, group);
}
export function splitEditor() {
  const tab = currentTab();
  if (!tab) return;
  if (state().groups.length === 1) set((s) => ({ groups: [...s.groups, { tabs: [], active: null }] }));
  openTab(tab, state().focus === 0 ? 1 : 0);
}

// ---- File operations -----------------------------------------------------------------------------------------------------
const treeChanged = () => set((s) => ({ treeVersion: s.treeVersion + 1 }));
/** Closes the tabs of a file or folder that no longer exists. */
function closeUnder(path: string) {
  const under = (tab: Tab) => tab.kind === 'file' && (tab.path === path || tab.path.startsWith(`${path}/`));
  for (;;) {
    const group = state().groups.findIndex((g) => g.tabs.some(under));
    if (group < 0) return;
    removeTab(state().groups[group]!.tabs.find(under)!.id, group);
  }
}
export function askNew(type: 'file' | 'dir', folder = '') {
  openDialog({
    kind: 'prompt', title: type === 'file' ? t('New file') : t('New folder'), label: t('Name, with folders if you like'), value: folder ? `${folder}/` : '', action: t('Create'),
    submit: async (path) => { await post(wsPath('/entry'), { path, type }); treeChanged(); if (type === 'file') await openFile(path); },
  });
}
export function askRename(path: string) {
  openDialog({
    kind: 'prompt', title: t('Rename or move'), label: t('New name'), value: path, action: t('Rename'),
    submit: async (to) => {
      if (!(await saveAll())) throw new Error(t('Save or close your changed files first.'));
      const open = state().groups.flatMap((g) => g.tabs).filter((x) => x.kind === 'file' && (x.path === path || x.path.startsWith(`${path}/`))).map((x) => x.path);
      await post(wsPath('/rename'), { from: path, to });
      closeUnder(path); treeChanged();
      for (const p of new Set(open)) await openFile(to + p.slice(path.length));
    },
  });
}
export function askDelete(path: string) {
  openDialog({
    kind: 'confirm', title: t('Delete {file}?', { file: path }), text: t('It moves to Baobab Studio’s trash folder, where you can still find it.'), action: t('Delete'), danger: true,
    submit: async () => { const { trashedTo } = await post<{ trashedTo: string }>(wsPath('/delete'), { path }); closeUnder(path); treeChanged(); toast(t('Moved to {path}', { path: trashedTo })); },
  });
}

// ---- Git -------------------------------------------------------------------------------------------------------------------
export async function refreshGit() { const git = await get<GitStatus>(wsPath('/git')).catch(() => null); set({ git }); }
let gitTimer = 0;
const refreshGitSoon = () => { clearTimeout(gitTimer); gitTimer = window.setTimeout(() => void refreshGit(), 400); };

// ---- Language servers ------------------------------------------------------------------------------------------------------
const support = new Map<string, Promise<LanguageSupport>>();
export const languageSupport = (language: string) => { let s = support.get(language); if (!s) support.set(language, (s = get<LanguageSupport>(`/languages/${encodeURIComponent(language)}`))); return s; };
const running = new Set<string>();
export const isServerRunning = (server: string) => running.has(server);
const BUILT_IN = new Set(['typescript', 'javascript', 'json', 'css', 'scss', 'less', 'html']);
export const hasBuiltIn = (language: string) => BUILT_IN.has(language);

export async function startLanguageServer(language: string, byHand = false) {
  if (hasBuiltIn(language) || language === 'plaintext' || language === 'binary') return;
  const { server, startByHand } = await languageSupport(language).catch(() => ({ server: null, startByHand: false }));
  if (!server || running.has(server) || (startByHand && !byHand)) return;
  running.add(server);
  const socket = new WebSocket(socketUrl(wsPath(`/lsp/${language}`)));
  socket.onopen = () => {
    socket.send(JSON.stringify({ type: 'auth', token: token() }));
    new monaco.lsp.MonacoLspClient(monaco.lsp.WebSocketTransport.fromWebSocket(socket));
    set((s) => ({ fsVersion: s.fsVersion + 1 }));
  };
  socket.addEventListener('close', () => { if (running.delete(server)) set((s) => ({ fsVersion: s.fsVersion + 1 })); });
}

// ---- Start ----------------------------------------------------------------------------------------------------------------
let markReady: () => void;
export const monacoReady = new Promise<void>((resolve) => { markReady = resolve; });

export async function openWorkspace(info: { id: string; name: string; path: string }) {
  set({ workspace: info });
  document.title = `${info.name} · Baobab Studio`;
  const watch = () => { send({ type: 'watch', workspaceId: info.id }); treeChanged(); refreshGitSoon(); };
  on('ready', watch); watch();
  on('fs', (m) => { if (m.workspaceId === info.id) void filesChanged(m.paths); });

  ({ monaco } = await import('./monaco.ts'));
  monaco.editor.onDidChangeMarkers(() => {
    const levels = { [monaco.MarkerSeverity.Error]: 'error', [monaco.MarkerSeverity.Warning]: 'warning' } as Record<number, Problem['severity']>;
    set({
      problems: monaco.editor.getModelMarkers({}).flatMap((m): Problem[] => {
        const path = pathOf(m.resource);
        return path && m.severity !== monaco.MarkerSeverity.Hint ? [{ path, line: m.startLineNumber, column: m.startColumn, severity: levels[m.severity] ?? 'info', message: m.message, source: m.source ?? m.owner }] : [];
      }),
    });
  });
  // “Go to definition” opens the other file in a tab.
  monaco.editor.registerEditorOpener({
    openCodeEditor(_source, resource, at) {
      const path = pathOf(resource);
      if (!path) return false;
      const p = at && ('startLineNumber' in at ? { line: at.startLineNumber, column: at.startColumn } : { line: at.lineNumber, column: at.column });
      void openFile(path, p);
      return true;
    },
  });
  markReady();
  void loadProjectTypes();
  addEventListener('beforeunload', (e) => { if (Object.values(state().docs).some((d) => d.dirty)) e.preventDefault(); });
}

/** Gives the TypeScript service the project's other source files, so imports between them are understood. */
async function loadProjectTypes() {
  const { files } = await get<{ files: string[] }>(wsPath('/all-files'));
  const sources = files.filter((f) => /\.([cm]?[jt]sx?)$/.test(f) && !/\.min\.js$/.test(f)).slice(0, 300);
  let size = 0;
  const libs: { filePath: string; content: string }[] = [];
  for (const path of sources) {
    if (size > 3_000_000) break;
    const file = await get<FileContent | UnreadableFile>(wsPath(`/file${query({ path })}`)).catch(() => null);
    if (!file || file.binary || file.content.length > 300_000) continue;
    size += file.content.length;
    libs.push({ filePath: uriOf(path).toString(), content: file.content });
  }
  if (!libs.length) return;
  monaco.typescript.typescriptDefaults.setExtraLibs(libs);
  monaco.typescript.javascriptDefaults.setExtraLibs(libs);
}

async function filesChanged(paths: string[]) {
  set((s) => ({ treeVersion: s.treeVersion + 1, fsVersion: s.fsVersion + 1 }));
  refreshGitSoon();
  for (const path of paths) {
    const doc = state().docs[path];
    if (!doc || doc.unreadable) continue;
    const file = await get<FileContent | UnreadableFile>(wsPath(`/file${query({ path })}`)).catch((e: unknown) => (e instanceof ApiError && e.status === 404 ? null : undefined));
    if (file === undefined) continue;
    const now = state().docs[path];
    if (!now) continue;
    if (file === null) { if (now.dirty) setDoc(path, { conflict: true }); else closeUnder(path); continue; }
    if (file.binary || file.hash === now.hash) continue;
    if (now.dirty) setDoc(path, { conflict: true }); else replaceText(path, file.content, file.hash);
  }
}
