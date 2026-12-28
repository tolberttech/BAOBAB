import type { FileEntry } from '@baobab/protocol';
import { ChevronDown, ChevronRight, Ellipsis, FilePlus, FolderPlus, Globe } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { get, query } from '../lib/api.ts';
import { t } from '../lib/i18n.ts';
import { attempt, currentTab, set, showGrandpa, toast, useStudio } from '../lib/store.ts';
import { askDelete, askNew, askRename, openFile, openPreview, wsPath } from '../lib/workspace.ts';
import { IconButton } from './ui.tsx';

interface Menu { x: number; y: number; entry: FileEntry }
interface Row { entry: FileEntry; depth: number; open: boolean }

export function Explorer() {
  const { workspace, treeVersion, git, groups, focus } = useStudio();
  const [folders, setFolders] = useState<Record<string, FileEntry[]>>({}), [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [menu, setMenu] = useState<Menu | null>(null), [at, setAt] = useState(0);
  const tree = useRef<HTMLUListElement>(null);
  const tab = currentTab({ groups, focus } as Parameters<typeof currentTab>[0]), active = tab?.kind === 'file' ? tab.path : null;

  const load = (path: string) => get<FileEntry[]>(wsPath(`/files${query({ path })}`)).then((list) => setFolders((f) => ({ ...f, [path]: list })), () => setOpen((o) => new Set([...o].filter((p) => p !== path))));
  useEffect(() => { void load(''); for (const path of open) void load(path); }, [treeVersion]);
  // The folders around the file being edited are opened, so it can be seen.
  useEffect(() => {
    if (!active) return;
    const parents = active.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/')).filter((p) => !open.has(p));
    if (parents.length) { for (const p of parents) void load(p); setOpen((o) => new Set([...o, ...parents])); }
  }, [active]);

  const rows: Row[] = [];
  const add = (path: string, depth: number) => { for (const entry of folders[path] ?? []) { const isOpen = open.has(entry.path); rows.push({ entry, depth, open: isOpen }); if (entry.type === 'dir' && isOpen) add(entry.path, depth + 1); } };
  add('', 0);
  const marks = new Map([...(git?.staged ?? []), ...(git?.unstaged ?? []), ...(git?.conflicts ?? [])].map((c) => [c.path, c.state]));

  const toggle = (path: string, to = !open.has(path)) => { if (to) void load(path); setOpen((o) => { const n = new Set(o); if (to) n.add(path); else n.delete(path); return n; }); };
  const choose = (e: FileEntry) => (e.type === 'dir' ? toggle(e.path) : void openFile(e.path));
  const go = (i: number) => { const n = Math.max(0, Math.min(rows.length - 1, i)); setAt(n); (tree.current?.children[n] as HTMLElement | undefined)?.focus(); };
  const showMenu = (entry: FileEntry, x: number, y: number) => setMenu({ entry, x: Math.min(x, innerWidth - 220), y: Math.min(y, innerHeight - 260) });

  return (
    <section className="panel" aria-label={t('Files')}>
      <header><h2 title={workspace!.path}>{workspace!.name}</h2>
        <IconButton icon={FilePlus} size={16} label={t('New file')} onClick={() => askNew('file')} />
        <IconButton icon={FolderPlus} size={16} label={t('New folder')} onClick={() => askNew('dir')} />
        <IconButton icon={Globe} size={16} label={t('Preview website')} onClick={openPreview} />
      </header>
      <ul className="tree" role="tree" aria-label={t('Files')} ref={tree}>
        {rows.map(({ entry, depth, open: isOpen }, i) => (
          <li key={entry.path} role="treeitem" aria-level={depth + 1} aria-expanded={entry.type === 'dir' ? isOpen : undefined} aria-selected={entry.path === active} tabIndex={i === Math.min(at, rows.length - 1) ? 0 : -1}
            className={`${entry.ignored ? 'ignored ' : ''}${marks.has(entry.path) ? `git-${marks.get(entry.path) === '?' ? 'new' : 'changed'}` : ''}`} style={{ paddingLeft: 8 + depth * 14 }}
            onClick={() => { setAt(i); choose(entry); }} onContextMenu={(e) => { e.preventDefault(); showMenu(entry, e.clientX, e.clientY); }}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              const run = { ArrowDown: () => go(i + 1), ArrowUp: () => go(i - 1), Enter: () => choose(entry), F2: () => askRename(entry.path), Delete: () => askDelete(entry.path), ArrowRight: () => (entry.type === 'dir' && !isOpen ? toggle(entry.path, true) : go(i + 1)), ArrowLeft: () => (isOpen ? toggle(entry.path, false) : go(rows.findLastIndex((r, k) => k < i && r.depth < depth))) }[e.key];
              if (run) { e.preventDefault(); run(); }
            }}>
            {entry.type === 'dir' ? (isOpen ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />) : <i className="file-type" aria-hidden>{entry.name.split('.').pop()!.slice(0, 3)}</i>}
            <span>{entry.name}</span>
            {marks.has(entry.path) && <em title={t('Changed since the last commit')}>{marks.get(entry.path) === '?' ? 'N' : marks.get(entry.path)}</em>}
            <button type="button" tabIndex={-1} aria-label={t('More for {file}', { file: entry.name })} onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); showMenu(entry, r.left, r.bottom); }}><Ellipsis size={14} aria-hidden /></button>
          </li>))}
      </ul>
      {folders[''] && !rows.length && <p className="quiet pad">{t('This project is empty. Make a file, or ask Grandpa to start it.')}</p>}
      {menu && <ContextMenu {...menu} close={() => setMenu(null)} />}
    </section>
  );
}

function ContextMenu({ x, y, entry, close }: Menu & { close: () => void }) {
  const ref = useRef<HTMLUListElement>(null);
  useEffect(() => {
    ref.current?.querySelector('button')?.focus();
    const away = (e: Event) => { if (!ref.current?.contains(e.target as Node)) close(); };
    addEventListener('pointerdown', away, true);
    return () => removeEventListener('pointerdown', away, true);
  }, []);
  const folder = entry.type === 'dir' ? entry.path : entry.path.split('/').slice(0, -1).join('/');
  const item = (label: string, run: () => void) => <li role="none"><button type="button" role="menuitem" onClick={() => { close(); run(); }}>{label}</button></li>;
  return (
    <ul className="menu" role="menu" ref={ref} style={{ left: x, top: y }} onKeyDown={(e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const all = [...ref.current!.querySelectorAll('button')]; all[(all.indexOf(document.activeElement as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]!.focus(); }
    }}>
      {item(t('New file'), () => askNew('file', folder))}
      {item(t('New folder'), () => askNew('dir', folder))}
      {entry.type === 'file' && item(t('Show to Grandpa'), () => { set((s) => ({ attached: [...s.attached.filter((a) => a.path !== entry.path), { path: entry.path }] })); showGrandpa(true); })}
      {item(t('Copy path'), () => void attempt(async () => { await navigator.clipboard.writeText(entry.path); toast(t('Copied')); }))}
      {item(t('Rename or move'), () => askRename(entry.path))}
      {item(t('Delete'), () => askDelete(entry.path))}
    </ul>
  );
}
