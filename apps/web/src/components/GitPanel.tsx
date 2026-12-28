import type { GitChange, GitCommit, GitStatus } from '@baobab/protocol';
import { ArrowDown, ArrowUp, Minus, Plus, RefreshCw, Undo2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { get, post, query } from '../lib/api.ts';
import { dateTime, t } from '../lib/i18n.ts';
import { attempt, openDialog, set, toast, useStudio } from '../lib/store.ts';
import { openDiff, openFile, refreshGit, saveAll, wsPath } from '../lib/workspace.ts';
import { IconButton } from './ui.tsx';

export function GitPanel() {
  const git = useStudio((s) => s.git), [message, setMessage] = useState(''), [log, setLog] = useState<GitCommit[]>([]), [branches, setBranches] = useState<string[]>([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => { void refreshGit(); }, []);
  useEffect(() => { if (git?.repo) { void get<GitCommit[]>(wsPath('/git/log')).then(setLog, () => {}); void get<string[]>(wsPath('/git/branches')).then(setBranches, () => {}); } }, [git]);

  const run = async (name: string, body?: unknown, done?: string) => {
    setBusy(true); setError('');
    try { set({ git: await post<GitStatus>(wsPath(`/git/${name}`), body) }); if (done) toast(done); return true; } catch (e) { setError((e as Error).message); return false; } finally { setBusy(false); }
  };
  if (!git) return <section className="panel"><header><h2>{t('Source control')}</h2></header><p className="quiet pad">{t('Git did not answer. It may not be installed.')}</p></section>;
  if (!git.repo) return <section className="panel"><header><h2>{t('Source control')}</h2></header><div className="pad stack"><p>{t('This project does not keep a history yet. Git remembers every version, so you can always go back.')}</p><button type="button" className="primary" disabled={busy} onClick={() => void run('init')}>{t('Start keeping history')}</button>{error && <p className="error" role="alert">{error}</p>}</div></section>;

  const show = async (c: GitChange, staged: boolean) => attempt(async () => {
    const before = (await get<{ content: string }>(wsPath(`/git/original${query({ path: c.from ?? c.path, from: staged ? 'head' : 'index' })}`))).content;
    const after = staged ? (await get<{ content: string }>(wsPath(`/git/original${query({ path: c.path, from: 'index' })}`))).content
      : c.state === 'D' ? '' : (await get<{ content?: string }>(wsPath(`/file${query({ path: c.path })}`))).content;
    if (after === undefined) { await openFile(c.path); return; }
    openDiff(c.path, `${c.path} (${staged ? t('staged') : t('not staged')})`, before, after);
  });
  const discard = (paths: string[]) => openDialog({ kind: 'confirm', title: t('Throw away changes?'), text: t('{files} go back to the staged version. A copy is kept in Baobab Studio’s trash folder.', { files: paths.slice(0, 5).join(', ') }), action: t('Throw away changes'), danger: true, submit: () => run('discard', { paths }) });
  const list = (title: string, changes: GitChange[], staged: boolean) => changes.length > 0 && (
    <section className="changes"><h3>{title} <i>{changes.length}</i>
      {staged ? <IconButton icon={Minus} size={14} label={t('Unstage all')} disabled={busy} onClick={() => void run('unstage', { paths: changes.map((c) => c.path) })} /> : <IconButton icon={Plus} size={14} label={t('Stage all')} disabled={busy} onClick={() => void saveAll().then(() => run('stage', { paths: changes.map((c) => c.path) }))} />}</h3>
      <ul>{changes.map((c) => (
        <li key={c.path}><button type="button" title={c.path} onClick={() => void show(c, staged)}><span>{c.path}</span></button><em>{c.state === '?' ? 'N' : c.state}</em>
          {!staged && <IconButton icon={Undo2} size={14} label={t('Throw away changes in {file}', { file: c.path })} disabled={busy} onClick={() => discard([c.path])} />}
          <IconButton icon={staged ? Minus : Plus} size={14} label={staged ? t('Unstage {file}', { file: c.path }) : t('Stage {file}', { file: c.path })} disabled={busy} onClick={() => void run(staged ? 'unstage' : 'stage', { paths: [c.path] })} /></li>))}
      </ul></section>);
  const newBranch = () => openDialog({ kind: 'prompt', title: t('New branch'), label: t('Branch name'), value: '', action: t('Create'), submit: async (name) => { set({ git: await post<GitStatus>(wsPath('/git/checkout'), { name, create: true }) }); } });
  return (
    <section className="panel" aria-label={t('Source control')}>
      <header><h2>{t('Source control')}</h2>
        <IconButton icon={RefreshCw} size={16} label={t('Refresh')} onClick={() => void refreshGit()} />
        <IconButton icon={ArrowDown} size={16} label={t('Pull')} disabled={busy || !git.upstream} onClick={() => void run('pull', {}, t('Up to date'))} />
        <IconButton icon={ArrowUp} size={16} label={t('Push')} disabled={busy || !git.hasCommits} onClick={() => (git.remotes.length ? void run('push', {}, t('Pushed')) : openDialog({ kind: 'prompt', title: t('Where should it go?'), label: t('Address of an empty GitHub repository'), value: 'https://github.com/', action: t('Save and push'), submit: async (url) => { await post(wsPath('/git/remote'), { url }); set({ git: await post<GitStatus>(wsPath('/git/push')) }); toast(t('Pushed')); } }))} />
      </header>
      <div className="pad stack">
        <label className="field">{t('Branch')}<select value={git.branch ?? ''} disabled={busy || !git.hasCommits} onChange={(e) => (e.target.value === '+' ? newBranch() : void run('checkout', { name: e.target.value }))}>
          {!branches.includes(git.branch ?? '') && <option value={git.branch ?? ''}>{git.branch ?? t('no branch')}</option>}{branches.map((b) => <option key={b}>{b}</option>)}<option value="+">{t('New branch…')}</option></select></label>
        <textarea rows={2} aria-label={t('What changed?')} placeholder={t('What changed?')} value={message} onChange={(e) => setMessage(e.target.value)} />
        <button type="button" className="primary" disabled={busy || !git.staged.length || !message.trim()} onClick={() => void run('commit', { message }, t('Committed')).then((ok) => { if (ok) setMessage(''); })}>{git.staged.length ? t('Commit {count} files', { count: git.staged.length }) : t('Stage files with + to commit them')}</button>
        {error && <p className="error" role="alert">{error}</p>}
        {/name and email/.test(error) && <Identity save={(b) => run('identity', b, t('Saved'))} />}
      </div>
      <div className="results">
        {list(t('Conflicts'), git.conflicts, false)}{list(t('Staged'), git.staged, true)}{list(t('Changes'), git.unstaged, false)}
        {!git.staged.length && !git.unstaged.length && !git.conflicts.length && <p className="quiet pad">{t('Nothing has changed since the last commit.')}</p>}
        {log.length > 0 && <details className="log"><summary>{t('History')}</summary><ol>{log.map((c) => <li key={c.hash}><b>{c.subject}</b><small>{c.author} · {dateTime(c.date)} · {c.hash.slice(0, 7)}</small></li>)}</ol></details>}
      </div>
    </section>
  );
}

function Identity({ save }: { save: (body: { name: string; email: string }) => void }) {
  const [name, setName] = useState(''), [email, setEmail] = useState('');
  return <form className="stack" onSubmit={(e) => { e.preventDefault(); save({ name, email }); }}><label className="field">{t('Your name')}<input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></label><label className="field">{t('Your email')}<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" /></label><button disabled={!name || !email}>{t('Save for this project')}</button></form>;
}
