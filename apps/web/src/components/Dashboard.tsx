import { Download, FolderOpen, Plus, Settings as Gear, X } from 'lucide-react';
import { useState } from 'react';
import type { WorkspaceInfo } from '@baobab/protocol';
import { api, post } from '../lib/api.ts';
import { dateTime, t } from '../lib/i18n.ts';
import { attempt, openDialog, remember, useStudio } from '../lib/store.ts';
import { loadApp } from '../lib/workspace.ts';
import { goTo, useSubmit } from './Dialogs.tsx';
import { IconButton } from './ui.tsx';

export function Dashboard() {
  const app = useStudio((s) => s.app)!;
  return (
    <main className="home">
      <header>
        <h1><img src="/brand/icon-192.png" alt="" width="44" height="44" /><span>Baobab <b>Studio</b></span></h1>
        <IconButton icon={Gear} label={t('Settings')} onClick={() => openDialog({ kind: 'settings' })} />
      </header>
      <Builder ready={app.ai.activeProvider !== null} />
      <section className="start" aria-label={t('Start')}>
        <button type="button" onClick={() => openDialog({ kind: 'new-project' })}><Plus aria-hidden /><b>{t('New project')}</b><span>{t('From a working starter')}</span></button>
        <button type="button" onClick={() => openDialog({ kind: 'open-folder' })}><FolderOpen aria-hidden /><b>{t('Open a folder')}</b><span>{t('Already on this computer')}</span></button>
        <button type="button" onClick={() => openDialog({ kind: 'clone' })}><Download aria-hidden /><b>{t('Import from GitHub')}</b><span>{t('Yours, or any public one')}</span></button>
      </section>
      <section className="recent">
        <h2>{t('Recent projects')}</h2>
        {app.workspaces.length ? (
          <ul>{app.workspaces.map((w) => (
            <li key={w.id}>
              <button type="button" disabled={w.missing} onClick={() => void attempt(async () => goTo(await post<WorkspaceInfo>('/workspaces/open', { path: w.path })))}><b>{w.name}</b><span>{w.missing ? t('This folder is not there any more') : w.path}</span><time>{dateTime(w.lastOpened)}</time></button>
              <IconButton icon={X} size={16} label={t('Remove {name} from this list', { name: w.name })} onClick={() => openDialog({ kind: 'confirm', title: t('Remove {name} from this list', { name: w.name }), text: t('The folder and its files stay where they are. Your conversations with Grandpa about it are deleted.'), action: t('Remove'), submit: async () => { await api('DELETE', `/workspaces/${w.id}`); await loadApp(); } })} />
            </li>))}
          </ul>) : <p className="quiet">{t('Projects you open appear here.')}</p>}
      </section>
    </main>
  );
}

/** Describe an app, and Grandpa builds it in a new project. */
function Builder({ ready }: { ready: boolean }) {
  const [text, setText] = useState(''), [name, setName] = useState(''), { busy, error, run } = useSubmit();
  const build = () => run(async () => {
    const w = await post<WorkspaceInfo>('/workspaces/create', { name, template: 'empty' });
    remember('first-message', { id: w.id, text });
    goTo(w);
  });
  return (
    <section className="builder">
      <div>
        <h2>{t('What do you want to build?')}</h2>
        <p>{t('Describe it in your own words. Grandpa plans it, writes it and checks it, and asks you before he runs anything.')}</p>
        <form onSubmit={(e) => { e.preventDefault(); void build(); }}>
          <label className="field">{t('Your idea')}<textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder={t('A website for my tailoring shop, with prices, photos and a WhatsApp button')} /></label>
          <div className="row">
            <label className="field">{t('Project name')}<input value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} /></label>
            {ready ? <button className="primary" disabled={busy || !text.trim() || !name.trim()}>{t('Build it with Grandpa')}</button>
              : <button type="button" className="primary" onClick={() => openDialog({ kind: 'settings', section: 'ai' })}>{t('Connect an AI provider first')}</button>}
          </div>
          {error && <p className="error" role="alert">{error}</p>}
        </form>
      </div>
      <img src="/brand/tree.webp" alt="" width="1240" height="536" />
    </section>
  );
}
