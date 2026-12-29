import '@fontsource-variable/archivo/wdth.css';
import '@fontsource-variable/jetbrains-mono';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { App, SafetyNet } from './App.tsx';
import { ApiError, signIn } from './lib/api.ts';
import { listenForShortcuts } from './lib/commands.ts';
import { t } from './lib/i18n.ts';
import { startGrandpa } from './lib/grandpa.ts';
import { connect, on } from './lib/live.ts';
import { set, state, toast, useStudio } from './lib/store.ts';
import { loadApp, openWorkspace } from './lib/workspace.ts';

const root = document.documentElement;
root.dataset.theme = state().theme;
useStudio.subscribe((s, before) => { if (s.theme !== before.theme) root.dataset.theme = s.theme; });
for (const name of ['side-width', 'grandpa-width', 'bottom-height']) { const v = Number(localStorage.getItem(`baobab-${name}`)); if (v) root.style.setProperty(`--${name}`, `${v}px`); }

createRoot(document.getElementById('root')!).render(<SafetyNet><App /></SafetyNet>);
listenForShortcuts();
// A link to another project, or a sign-in link, opened in a window that is already here.
addEventListener('hashchange', () => location.reload());

async function start() {
  try {
    await signIn();
    await loadApp();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) set({ signedOut: true }); else set({ problem: error instanceof Error ? error.message : String(error) });
    return;
  }
  on('ready', () => set({ online: true }));
  on('offline', () => set({ online: false }));
  connect();
  const id = /project=([\w-]+)/.exec(location.hash)?.[1], info = state().app!.workspaces.find((w) => w.id === id);
  if (!info) return;
  if (info.missing) { toast(`${info.path}: ${t('This folder is not there any more')}`, true); return; }
  const opened = openWorkspace(info);
  startGrandpa();
  await opened;
}
void start();
