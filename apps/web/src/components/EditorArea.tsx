import type { editor } from 'monaco-editor';
import { Columns2, Eye, FileDiff, RotateCw, Save, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { post } from '../lib/api.ts';
import { ask } from '../lib/grandpa.ts';
import { t } from '../lib/i18n.ts';
import { attempt, currentTab, openDialog, set, showGrandpa, state, useStudio, type Group, type Tab } from '../lib/store.ts';
import { closeTab, compareWithDisk, getMonaco, modelOf, monacoReady, onReveal, openTab, saveFile, splitEditor, takeReveal, useDiskVersion, wsPath } from '../lib/workspace.ts';
import { keysOf } from '../lib/commands.ts';
import { IconButton } from './ui.tsx';

export function EditorArea() {
  const groups = useStudio((s) => s.groups);
  return <div className="editors">{groups.map((g, i) => <EditorGroup key={i} group={g} index={i} />)}</div>;
}

function EditorGroup({ group, index }: { group: Group; index: number }) {
  const { docs, focus, groups } = useStudio();
  const tab = group.tabs.find((x) => x.id === group.active);
  const titleOf = (x: Tab) => (x.kind === 'preview' ? t('Preview') : x.kind === 'diff' ? x.title : x.path.split('/').pop()!);
  const doc = tab?.kind === 'file' ? docs[tab.path] : undefined;
  return (
    <section className="group" data-focus={groups.length > 1 && focus === index} onPointerDownCapture={() => { if (state().focus !== index) set({ focus: index }); }} aria-label={t('Editor')}>
      {group.tabs.length > 0 && (
        <div className="tabs">
          <div role="tablist" onKeyDown={(e) => {
            const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key], at = group.tabs.findIndex((x) => x.id === group.active), next = step && group.tabs[at + step];
            if (next) { openTab(next, index); (e.currentTarget.children[at + step] as HTMLElement).querySelector<HTMLElement>('[role=tab]')!.focus(); }
          }}>
            {group.tabs.map((x) => { const dirty = x.kind === 'file' && docs[x.path]?.dirty; return (
              <div key={x.id} className={`tab${x.id === group.active ? ' on' : ''}`} onAuxClick={(e) => { if (e.button === 1) closeTab(x.id, index); }}>
                <button type="button" role="tab" aria-selected={x.id === group.active} tabIndex={x.id === group.active ? 0 : -1} title={x.path || undefined} onClick={() => openTab(x, index)}>{x.kind === 'diff' && <FileDiff size={14} aria-hidden />}{x.kind === 'preview' && <Eye size={14} aria-hidden />}<span>{titleOf(x)}</span></button>
                <button type="button" className={dirty ? 'dirty' : ''} tabIndex={-1} aria-label={dirty ? t('Close {file}, which has unsaved changes', { file: titleOf(x) }) : t('Close {file}', { file: titleOf(x) })} onClick={() => closeTab(x.id, index)}><X size={14} aria-hidden /></button>
              </div>); })}
          </div>
          {doc?.dirty && <IconButton icon={Save} size={16} label={`${t('Save')} ${keysOf('save')}`} onClick={() => { if (tab?.kind === 'file') void saveFile(tab.path); }} />}
          {groups.length === 1 && <IconButton icon={Columns2} size={16} label={`${t('Split editor')} ${keysOf('split')}`} onClick={splitEditor} />}
        </div>)}
      {tab?.kind === 'file' && doc?.conflict && (
        <div className="banner" role="alert"><p>{t('This file changed on the disk while you were editing it.')}</p>
          <button type="button" onClick={() => void compareWithDisk(tab.path)}>{t('Compare')}</button>
          <button type="button" onClick={() => void saveFile(tab.path, true)}>{t('Keep mine')}</button>
          <button type="button" onClick={() => void useDiskVersion(tab.path)}>{t('Use the one on disk')}</button></div>)}
      <div className="surface">
        {!tab ? <Nothing /> : tab.kind === 'preview' ? <PreviewPane /> : tab.kind === 'diff' ? <Diff key={tab.id} before={tab.before} after={tab.after} path={tab.path} />
          : doc?.unreadable ? <p className="empty">{doc.unreadable === 'binary' ? t('This is not a text file, so it cannot be shown here.') : t('This file is too large to edit here.')}</p>
          : doc && <Code path={tab.path} active={focus === index} />}
      </div>
    </section>
  );
}

function Nothing() {
  return (
    <div className="empty">
      <dl>{(['files', 'commands', 'search', 'terminal', 'grandpa'] as const).map((id) => <Shortcut key={id} id={id} />)}</dl>
    </div>
  );
}
function Shortcut({ id }: { id: 'files' | 'commands' | 'search' | 'terminal' | 'grandpa' }) {
  const label = { files: t('Go to file'), commands: t('Show all commands'), search: t('Search in files'), terminal: t('Terminal'), grandpa: t('Ask Grandpa') }[id];
  return <><dt>{id === 'files' || id === 'commands' ? <button type="button" className="link" onClick={() => openDialog({ kind: 'palette', mode: id })}>{label}</button> : label}</dt><dd><kbd>{keysOf(id)}</kbd></dd></>;
}

/** Where each file was scrolled to, and its cursor, while its tab is hidden. */
const views = new Map<string, editor.ICodeEditorViewState | null>();

function Code({ path, active }: { path: string; active: boolean }) {
  const holder = useRef<HTMLDivElement>(null), ed = useRef<editor.IStandaloneCodeEditor | null>(null), shown = useRef<string | null>(null);
  const { theme, fontSize } = useStudio();
  const problemsHere = (line: number, end: number) => state().problems.filter((p) => p.path === shown.current && p.line >= line && p.line <= end);

  useEffect(() => {
    const monaco = getMonaco();
    const e = monaco.editor.create(holder.current!, {
      model: null, theme: `baobab-${theme}`, fontSize, fontFamily: '"JetBrains Mono Variable", monospace', automaticLayout: true, minimap: { enabled: innerWidth > 1300 }, scrollBeyondLastLine: false,
      smoothScrolling: true, padding: { top: 10 }, fixedOverflowWidgets: true, bracketPairColorization: { enabled: true }, tabSize: 2, wordWrap: innerWidth < 800 ? 'on' : 'off', lineNumbersMinChars: innerWidth < 800 ? 3 : 4,
      ariaLabel: t('Editor'),
    });
    ed.current = e;
    e.onDidChangeCursorPosition(({ position }) => set({ cursor: { line: position.lineNumber, column: position.column } }));
    e.onDidFocusEditorText(() => { const p = e.getPosition(); if (p) set({ cursor: { line: p.lineNumber, column: p.column } }); });
    const attach = () => {
      const s = e.getSelection(), file = shown.current!;
      const lines = s && !s.isEmpty() ? { startLine: s.startLineNumber, endLine: s.endLineNumber } : {};
      const problems = problemsHere(lines.startLine ?? 1, lines.endLine ?? Infinity).slice(0, 20).map((p) => `${p.line}: ${p.message}`);
      return { path: file, ...lines, ...(problems.length ? { problems } : {}) };
    };
    e.addAction({ id: 'grandpa.attach', label: t('Show to Grandpa'), contextMenuGroupId: '0_grandpa', contextMenuOrder: 1, run: () => { const a = attach(); set((x) => ({ attached: [...x.attached.filter((y) => y.path !== a.path), a] })); showGrandpa(true); } });
    e.addAction({ id: 'grandpa.explain', label: t('Grandpa: explain this'), contextMenuGroupId: '0_grandpa', contextMenuOrder: 2, run: () => { set({ attached: [attach()] }); void ask(t('Explain what this code does.'), 'ask'); } });
    e.addAction({ id: 'grandpa.fix', label: t('Grandpa: fix the problems here'), contextMenuGroupId: '0_grandpa', contextMenuOrder: 3, run: () => { set({ attached: [attach()] }); void ask(t('Find and fix the problems in this code.'), 'agent'); } });
    return () => { if (shown.current) views.set(shown.current, e.saveViewState()); e.dispose(); ed.current = null; shown.current = null; };
  }, []);

  useEffect(() => {
    const e = ed.current!;
    if (shown.current && shown.current !== path) views.set(shown.current, e.saveViewState());
    e.setModel(modelOf(path));
    shown.current = path;
    const view = views.get(path);
    if (view) e.restoreViewState(view);
    const go = () => { const r = takeReveal(path); if (r) { e.setPosition({ lineNumber: r.line, column: r.column }); e.revealLineInCenter(r.line); } e.focus(); };
    if (active) go();
    return onReveal(() => { if (state().groups[state().focus]?.active === `file:${path}` && currentTab()?.kind === 'file' && e.getModel() === modelOf(path)) go(); });
  }, [path]);
  useEffect(() => { getMonaco().editor.setTheme(`baobab-${theme}`); ed.current!.updateOptions({ fontSize }); }, [theme, fontSize]);
  return <div className="code" ref={holder} />;
}

export function Diff({ before, after, path, inline }: { before: string; after: string; path: string; inline?: boolean }) {
  const holder = useRef<HTMLDivElement>(null), { theme, fontSize } = useStudio(), [ready, setReady] = useState(false);
  // Grandpa can ask about a change before the editor has loaded.
  useEffect(() => { let here = true; void monacoReady.then(() => { if (here) setReady(true); }); return () => { here = false; }; }, []);
  useEffect(() => {
    if (!ready) return;
    const monaco = getMonaco();
    // The file's name on a scheme of its own gives the right colours without being checked as a second copy of the file.
    const made = [before, after].map((text, i) => monaco.editor.createModel(text, undefined, monaco.Uri.from({ scheme: 'baobab-diff', path: `/${crypto.randomUUID()}/${i}/${path}` })));
    const e = monaco.editor.createDiffEditor(holder.current!, { theme: `baobab-${theme}`, readOnly: true, originalEditable: false, automaticLayout: true, fontSize: inline ? 12 : fontSize, fontFamily: '"JetBrains Mono Variable", monospace', renderSideBySide: !inline, useInlineViewWhenSpaceIsLimited: true, minimap: { enabled: false }, scrollBeyondLastLine: false, hideUnchangedRegions: { enabled: true }, renderOverviewRuler: false, ...(inline ? { lineNumbers: 'off' as const, folding: false, lineDecorationsWidth: 12 } : {}) });
    e.setModel({ original: made[0]!, modified: made[1]! });
    return () => { e.dispose(); for (const m of made) m.dispose(); };
  }, [before, after, ready]);
  useEffect(() => { if (ready) getMonaco().editor.setTheme(`baobab-${theme}`); }, [theme]);
  return <div className={inline ? 'diff inline' : 'diff'} ref={holder} />;
}

/** Shows the project's own web pages, or a development server running on this computer. */
function PreviewPane() {
  const [url, setUrl] = useState(''), [typed, setTyped] = useState(''), [size, setSize] = useState<'full' | 'tablet' | 'phone'>('full'), [round, setRound] = useState(0), [own, setOwn] = useState('');
  const fsVersion = useStudio((s) => s.fsVersion), first = useRef(true);
  useEffect(() => { void attempt(async () => { const { port } = await post<{ port: number }>(wsPath('/preview')); const u = `${location.protocol}//${location.hostname}:${port}/`; setOwn(u); setUrl(u); setTyped(u); }); }, []);
  // Development servers reload their own pages; the project's plain pages are reloaded here.
  useEffect(() => { if (first.current) { first.current = false; return; } if (!own || !url.startsWith(own)) return; const timer = setTimeout(() => setRound((r) => r + 1), 300); return () => clearTimeout(timer); }, [fsVersion]);
  const go = () => {
    let u: URL;
    try { u = new URL(/^\d+$/.test(typed) ? `http://localhost:${typed}` : /^https?:/.test(typed) ? typed : `http://${typed}`); } catch { return; }
    if (!['localhost', '127.0.0.1', location.hostname].includes(u.hostname)) { void attempt(async () => { throw new Error(t('The preview only opens pages from this computer.')); }); return; }
    setUrl(u.href); setTyped(u.href); setRound((r) => r + 1);
  };
  return (
    <div className="preview">
      <form onSubmit={(e) => { e.preventDefault(); go(); }}>
        <IconButton icon={RotateCw} size={16} label={t('Reload')} onClick={() => setRound((r) => r + 1)} />
        <input value={typed} onChange={(e) => setTyped(e.target.value)} aria-label={t('Address, or the port of your development server')} title={t('Address, or the port of your development server')} spellCheck={false} />
        <select value={size} onChange={(e) => setSize(e.target.value as typeof size)} aria-label={t('Screen size')}><option value="full">{t('Full width')}</option><option value="tablet">{t('Tablet')}</option><option value="phone">{t('Phone')}</option></select>
        <a href={url || undefined} target="_blank" rel="noreferrer">{t('Open in browser')}</a>
      </form>
      {url && <div className={`stage ${size}`}><iframe key={round} src={url} title={t('Preview')} sandbox="allow-scripts allow-forms allow-same-origin allow-modals allow-popups" /></div>}
    </div>
  );
}
