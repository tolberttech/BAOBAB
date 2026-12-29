import { post } from './api.ts';
import { newConversation } from './grandpa.ts';
import { t } from './i18n.ts';
import { attempt, currentTab, openDialog, remember, set, showBottom, showGrandpa, showSide, state, toast } from './store.ts';
import { askNew, closeTab, openPreview, saveAll, saveFile, splitEditor } from './workspace.ts';

export interface Command { id: string; label: string; keys?: string; match?: (e: KeyboardEvent, ctrl: boolean) => boolean; needsProject?: boolean; hidden?: boolean; run: () => void }
const mac = /mac|iphone|ipad/i.test(navigator.platform);
const key = (e: KeyboardEvent, name: string) => e.key.toLowerCase() === name;

const save = () => {
  const tab = currentTab();
  if (tab?.kind === 'file') void saveFile(tab.path).then((ok) => { if (ok) toast(t('Saved')); });
};
const ALL = (): Command[] => [
  { id: 'save', label: t('Save'), keys: 'Ctrl+S', match: (e, c) => c && !e.shiftKey && key(e, 's'), needsProject: true, run: save },
  { id: 'save-all', label: t('Save all'), keys: 'Ctrl+Shift+S', match: (e, c) => c && e.shiftKey && key(e, 's'), needsProject: true, run: () => void saveAll() },
  { id: 'files', label: t('Go to file'), keys: 'Ctrl+P', match: (e, c) => c && !e.shiftKey && key(e, 'p'), needsProject: true, run: () => openDialog({ kind: 'palette', mode: 'files' }) },
  { id: 'commands', label: t('Show all commands'), keys: 'Ctrl+Shift+P', match: (e, c) => (c && e.shiftKey && key(e, 'p')) || e.key === 'F1', run: () => openDialog({ kind: 'palette', mode: 'commands' }) },
  { id: 'new-file', label: t('New file'), needsProject: true, run: () => askNew('file') },
  { id: 'new-folder', label: t('New folder'), needsProject: true, run: () => askNew('dir') },
  { id: 'close', label: t('Close tab'), keys: 'Alt+W', match: (e) => e.altKey && key(e, 'w'), needsProject: true, run: () => { const tab = currentTab(); if (tab) closeTab(tab.id); } },
  { id: 'split', label: t('Split editor'), keys: 'Ctrl+\\', match: (e, c) => c && key(e, '\\'), needsProject: true, run: splitEditor },
  { id: 'explorer', label: t('Files'), keys: 'Ctrl+Shift+E', match: (e, c) => c && e.shiftKey && key(e, 'e'), needsProject: true, run: () => showSide('files') },
  { id: 'search', label: t('Search in files'), keys: 'Ctrl+Shift+F', match: (e, c) => c && e.shiftKey && key(e, 'f'), needsProject: true, run: () => showSide('search') },
  { id: 'git', label: t('Source control'), keys: 'Ctrl+Shift+G', match: (e, c) => c && e.shiftKey && key(e, 'g'), needsProject: true, run: () => showSide('git') },
  { id: 'terminal', label: t('Terminal'), keys: 'Ctrl+`', match: (e, c) => c && (key(e, '`') || e.code === 'Backquote'), needsProject: true, run: () => showBottom(state().bottom === 'terminal' ? null : 'terminal') },
  { id: 'problems', label: t('Problems'), keys: 'Ctrl+Shift+M', match: (e, c) => c && e.shiftKey && key(e, 'm'), needsProject: true, run: () => showBottom('problems') },
  { id: 'tasks', label: t('Run and test'), needsProject: true, run: () => showBottom('tasks') },
  { id: 'preview', label: t('Preview website'), needsProject: true, run: openPreview },
  { id: 'grandpa', label: t('Show or hide Grandpa'), keys: 'Ctrl+Shift+A', match: (e, c) => c && e.shiftKey && key(e, 'a'), needsProject: true, run: () => showGrandpa() },
  { id: 'grandpa-new', label: t('New conversation with Grandpa'), needsProject: true, run: () => { newConversation(); showGrandpa(true); } },
  { id: 'new-project', label: t('New project'), run: () => openDialog({ kind: 'new-project' }) },
  { id: 'open-folder', label: t('Open a folder'), run: () => openDialog({ kind: 'open-folder' }) },
  { id: 'clone', label: t('Import from GitHub'), run: () => openDialog({ kind: 'clone' }) },
  { id: 'theme', label: t('Switch between dark and light'), run: () => setTheme(state().theme === 'dark' ? 'light' : 'dark') },
  { id: 'settings', label: t('Settings'), keys: 'Ctrl+,', match: (e, c) => c && key(e, ','), run: () => openDialog({ kind: 'settings' }) },
  { id: 'home', label: t('Close project'), needsProject: true, run: () => void attempt(async () => { if (await saveAll()) { location.hash = ''; location.reload(); } }) },
  { id: 'quit', label: t('Quit Baobab Studio'), hidden: !state().app?.canQuit, run: () => void quit() },
];
export const commands = () => ALL().filter((c) => !c.hidden).filter((c) => !c.needsProject || state().workspace).map((c) => ({ ...c, keys: mac ? c.keys?.replace('Ctrl', '⌘') : c.keys }));
export const keysOf = (id: string) => commands().find((c) => c.id === id)?.keys ?? '';

export const quit = () => attempt(async () => {
  if (!(await saveAll())) return;
  await post('/quit');
  set({ dialog: null, problem: t('It has stopped, and so have its terminals and commands. You can close this page.') });
});
export function setTheme(theme: 'dark' | 'light') { set({ theme }); remember('theme', theme); }

/** Listens before the editor does, so a shortcut works wherever the keyboard is. */
export function listenForShortcuts() {
  addEventListener('keydown', (e) => {
    const ctrl = mac ? e.metaKey : e.ctrlKey;
    if (state().dialog) return;
    const command = commands().find((c) => c.match?.(e, ctrl));
    if (!command) return;
    e.preventDefault(); e.stopPropagation();
    command.run();
  }, { capture: true });
}
