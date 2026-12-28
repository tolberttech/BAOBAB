import { Bot, Code, Files, GitBranch, House, Search as SearchIcon, Settings as Gear, SquareTerminal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { LanguageSupport } from '@baobab/protocol';
import { commands, keysOf } from '../lib/commands.ts';
import { ask } from '../lib/grandpa.ts';
import { t } from '../lib/i18n.ts';
import { currentTab, openDialog, set, showBottom, showGrandpa, showSide, useStudio } from '../lib/store.ts';
import { hasBuiltIn, isServerRunning, languageSupport, startLanguageServer } from '../lib/workspace.ts';
import { BottomPanel } from './BottomPanel.tsx';
import { EditorArea } from './EditorArea.tsx';
import { Explorer } from './Explorer.tsx';
import { GitPanel } from './GitPanel.tsx';
import { GrandpaPanel } from './GrandpaPanel.tsx';
import { SearchPanel } from './SearchPanel.tsx';
import { Splitter } from './ui.tsx';

export function Workbench() {
  const { side, bottom, grandpa, phoneView, git } = useStudio();
  const changes = git?.repo ? git.staged.length + git.unstaged.length + git.conflicts.length : 0;
  const sent = useRef(false);
  useEffect(() => {
    // The idea typed on the start page becomes the first message.
    const first = JSON.parse(localStorage.getItem('baobab-first-message') ?? 'null') as { id: string; text: string } | null;
    if (!first || sent.current || first.id !== useStudio.getState().workspace?.id) return;
    sent.current = true;
    localStorage.removeItem('baobab-first-message');
    void ask(first.text, 'agent').then((ok) => { if (!ok) set({ draft: first.text }); });
  }, []);
  const item = (I: typeof Files, label: string, id: string, active: boolean, run: () => void, badge = 0, here = false) => (
    <button type="button" title={`${label} ${keysOf(id)}`} aria-label={badge ? `${label} (${badge})` : label} aria-pressed={active} data-here={here} onClick={run}><I size={22} aria-hidden />{badge > 0 && <i>{badge > 99 ? '99+' : badge}</i>}</button>
  );
  return (
    <div className="workbench" data-phone={phoneView} data-side={side !== null} data-grandpa={grandpa} data-bottom={bottom !== null}>
      <nav className="activity" aria-label={t('Views')}>
        {item(House, t('Close project'), 'home', false, () => commands().find((c) => c.id === 'home')!.run())}
        {item(Files, t('Files'), 'explorer', side === 'files', () => showSide('files'), 0, phoneView === 'side' && side === 'files')}
        {item(SearchIcon, t('Search in files'), 'search', side === 'search', () => showSide('search'), 0, phoneView === 'side' && side === 'search')}
        {item(GitBranch, t('Source control'), 'git', side === 'git', () => showSide('git'), changes, phoneView === 'side' && side === 'git')}
        <span className="phone-only">{item(Code, t('Editor'), 'editor', phoneView === 'editor', () => set({ phoneView: 'editor' }), 0, phoneView === 'editor')}</span>
        {item(SquareTerminal, t('Terminal'), 'terminal', bottom === 'terminal', () => showBottom(bottom === 'terminal' && (innerWidth >= 800 || phoneView === 'bottom') ? null : 'terminal'), 0, phoneView === 'bottom')}
        {item(Bot, t('Grandpa'), 'grandpa', grandpa, () => showGrandpa(), 0, phoneView === 'grandpa')}
        <span className="grow" />
        {item(Gear, t('Settings'), 'settings', false, () => openDialog({ kind: 'settings' }))}
      </nav>
      {side && <aside className="side">{side === 'files' ? <Explorer /> : side === 'search' ? <SearchPanel /> : <GitPanel />}<Splitter name="side-width" edge="right" min={180} max={600} label={t('Side panel width')} /></aside>}
      <div className="centre"><EditorArea />{bottom && <BottomPanel />}</div>
      {grandpa && <aside className="grandpa"><Splitter name="grandpa-width" edge="left" min={280} max={800} label={t('Grandpa panel width')} /><GrandpaPanel /></aside>}
      <StatusBar />
    </div>
  );
}

function StatusBar() {
  const { problems, git, cursor, online, docs, groups, focus } = useStudio();
  const tab = currentTab({ groups, focus } as Parameters<typeof currentTab>[0]);
  const language = tab?.kind === 'file' ? docs[tab.path]?.language : undefined;
  const errors = problems.filter((p) => p.severity === 'error').length, warnings = problems.filter((p) => p.severity === 'warning').length;
  return (
    <footer className="status">
      {!online && <b role="alert">{t('Reconnecting…')}</b>}
      {git?.repo && <button type="button" onClick={() => showSide('git')}><GitBranch size={13} aria-hidden />{git.branch ?? t('no branch')}{git.ahead > 0 && ` ↑${git.ahead}`}{git.behind > 0 && ` ↓${git.behind}`}</button>}
      <button type="button" onClick={() => showBottom('problems')}>{t('{errors} errors, {warnings} warnings', { errors, warnings })}</button>
      <span className="grow" />
      {tab?.kind === 'file' && cursor && <span>{t('Line {line}, column {column}', cursor)}</span>}
      {language && language !== 'binary' && <LanguageStatus key={language} language={language} />}
    </footer>
  );
}

/** Says exactly how much help this language gets, and how to get more. */
function LanguageStatus({ language }: { language: string }) {
  const [support, setSupport] = useState<LanguageSupport | null>(null);
  useStudio((s) => s.fsVersion); // moves when a language server starts or stops
  useEffect(() => { if (!hasBuiltIn(language) && language !== 'plaintext') void languageSupport(language).then(setSupport, () => {}); }, [language]);
  if (language === 'plaintext') return <span>{t('Plain text')}</span>;
  if (hasBuiltIn(language)) return <span title={t('Errors, completion and go to definition work.')}>{language}</span>;
  if (support?.server && isServerRunning(support.server)) return <span title={t('Errors, completion and go to definition work.')}>{language} · {support.server}</span>;
  if (support?.server) return <button type="button" title={t('It runs build scripts from this project, so start it only for code you trust.')} onClick={() => void startLanguageServer(language, true)}>{language} · {t('Start {server}', { server: support.server })}</button>;
  if (support?.install) return <span title={support.install}>{language} · {t('colours only. For errors and completion: {install}', { install: support.install })}</span>;
  return <span>{language} · {t('colours only')}</span>;
}
