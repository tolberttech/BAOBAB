import { ChevronUp, Folder } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type { GithubRepo, WorkspaceInfo } from '@baobab/protocol';
import { get, post, query } from '../lib/api.ts';
import { t } from '../lib/i18n.ts';
import { openDialog, useStudio } from '../lib/store.ts';
import { Palette } from './Palette.tsx';
import { Settings } from './Settings.tsx';
import { Modal } from './ui.tsx';

const close = () => openDialog(null);
/** Each project has its own address, so it can be bookmarked and opened in its own window. */
export const goTo = (w: WorkspaceInfo) => { location.hash = `project=${w.id}`; location.reload(); };

export function Dialogs() {
  const dialog = useStudio((s) => s.dialog);
  if (!dialog) return null;
  switch (dialog.kind) {
    case 'palette': return <Palette mode={dialog.mode} />;
    case 'settings': return <Settings section={dialog.section ?? 'general'} />;
    case 'open-folder': return <OpenFolder />;
    case 'new-project': return <NewProject />;
    case 'clone': return <Clone />;
    case 'prompt': return <Ask key={dialog.title} {...dialog} />;
    case 'confirm': return <Confirm key={dialog.title} {...dialog} />;
  }
}

/** Runs a form's action, showing that it is busy and what went wrong. */
export function useSubmit() {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true); setError('');
    try { await work(); return true; } catch (e) { setError(e instanceof Error ? e.message : String(e)); return false; } finally { setBusy(false); }
  };
  return { busy, error, run };
}

function Ask({ title, label, value, action, submit }: { title: string; label: string; value: string; action: string; submit: (value: string) => Promise<unknown> }) {
  const [text, setText] = useState(value), { busy, error, run } = useSubmit();
  const send = async (e: FormEvent) => { e.preventDefault(); if (await run(() => submit(text.trim()))) close(); };
  return (
    <Modal title={title} onClose={close}>
      <form onSubmit={send}>
        <label className="field">{label}<input autoFocus value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions"><button type="button" onClick={close}>{t('Cancel')}</button><button className="primary" disabled={busy || !text.trim()}>{action}</button></div>
      </form>
    </Modal>
  );
}

function Confirm({ title, text, action, danger, submit }: { title: string; text: string; action: string; danger?: boolean; submit: () => Promise<unknown> }) {
  const { busy, error, run } = useSubmit();
  return (
    <Modal title={title} onClose={close}>
      <p>{text}</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions"><button type="button" autoFocus onClick={close}>{t('Cancel')}</button><button type="button" className={danger ? 'danger' : 'primary'} disabled={busy} onClick={() => void run(submit).then((ok) => { if (ok) close(); })}>{action}</button></div>
    </Modal>
  );
}

function OpenFolder() {
  const [here, setHere] = useState<{ path: string; parent: string | null; folders: string[]; separator: string } | null>(null), [typed, setTyped] = useState('');
  const { busy, error, run } = useSubmit();
  const visit = (path?: string) => run(async () => { const f = await get<NonNullable<typeof here>>(`/folders${path ? query({ path }) : ''}`); setHere(f); setTyped(f.path); });
  useEffect(() => { void visit(); }, []);
  return (
    <Modal title={t('Open a folder')} onClose={close}>
      <form onSubmit={(e) => { e.preventDefault(); void visit(typed); }}>
        <label className="field">{t('Folder on this computer')}<input value={typed} onChange={(e) => setTyped(e.target.value)} spellCheck={false} /></label>
      </form>
      <ul className="folders">
        {here?.parent && <li><button type="button" onClick={() => void visit(here.parent!)}><ChevronUp size={16} aria-hidden />{t('Up one folder')}</button></li>}
        {here?.folders.map((f) => <li key={f}><button type="button" onClick={() => void visit(here.path + (here.path.endsWith(here.separator) ? '' : here.separator) + f)}><Folder size={16} aria-hidden />{f}</button></li>)}
        {here && !here.folders.length && <li className="quiet">{t('There are no folders in here.')}</li>}
      </ul>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions"><button type="button" onClick={close}>{t('Cancel')}</button><button type="button" className="primary" disabled={busy || !typed} onClick={() => void run(async () => goTo(await post<WorkspaceInfo>('/workspaces/open', { path: typed })))}>{t('Open this folder')}</button></div>
    </Modal>
  );
}

function NewProject() {
  const app = useStudio((s) => s.app)!, [name, setName] = useState(''), [template, setTemplate] = useState('website'), { busy, error, run } = useSubmit();
  return (
    <Modal title={t('New project')} onClose={close}>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => goTo(await post<WorkspaceInfo>('/workspaces/create', { name, template }))); }}>
        <label className="field">{t('Project name')}<input autoFocus value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} /></label>
        <fieldset className="choices"><legend>{t('Start from')}</legend>
          {app.templates.map((x) => <label key={x.id}><input type="radio" name="template" checked={template === x.id} onChange={() => setTemplate(x.id)} /><span><b>{t(x.label)}</b>{t(x.description)}</span></label>)}
        </fieldset>
        <p className="quiet">{t('It is saved in {folder}.', { folder: app.projectsDir })}</p>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions"><button type="button" onClick={close}>{t('Cancel')}</button><button className="primary" disabled={busy || !name.trim()}>{t('Create project')}</button></div>
      </form>
    </Modal>
  );
}

function Clone() {
  const connected = useStudio((s) => s.app!.github), [url, setUrl] = useState(''), [repos, setRepos] = useState<GithubRepo[]>([]), { busy, error, run } = useSubmit();
  useEffect(() => { if (connected) void run(async () => setRepos(await get<GithubRepo[]>('/github/repos'))); }, []);
  const shown = repos.filter((r) => r.fullName.toLowerCase().includes(url.toLowerCase()) || r.url === url);
  return (
    <Modal title={t('Import from GitHub')} onClose={close}>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => goTo(await post<WorkspaceInfo>('/workspaces/clone', { url }))); }}>
        <label className="field">{t('Repository address, or owner/name')}<input autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.com/…" spellCheck={false} /></label>
        {connected ? <ul className="folders">{shown.slice(0, 100).map((r) => <li key={r.url}><button type="button" aria-pressed={url === r.url} onClick={() => setUrl(r.url)}><span><b>{r.fullName}</b>{r.private ? ` · ${t('private')}` : ''}<br /><small>{r.description}</small></span></button></li>)}</ul>
          : <p className="quiet">{t('Public repositories need nothing else.')} <button type="button" className="link" onClick={() => openDialog({ kind: 'settings', section: 'github' })}>{t('Connect GitHub to see your own')}</button></p>}
        {error && <p className="error" role="alert">{error}</p>}
        {busy && url && <p className="quiet" role="status">{t('Downloading. This can take a while on a slow connection.')}</p>}
        <div className="actions"><button type="button" onClick={close}>{t('Cancel')}</button><button className="primary" disabled={busy || !url.trim()}>{t('Import')}</button></div>
      </form>
    </Modal>
  );
}
