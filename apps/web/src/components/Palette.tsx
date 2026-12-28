import { useEffect, useMemo, useRef, useState } from 'react';
import { get } from '../lib/api.ts';
import { commands } from '../lib/commands.ts';
import { t } from '../lib/i18n.ts';
import { score } from '../lib/score.ts';
import { attempt, openDialog, useStudio } from '../lib/store.ts';
import { openFile, wsPath } from '../lib/workspace.ts';
import { Modal } from './ui.tsx';

export function Palette({ mode }: { mode: 'files' | 'commands' }) {
  const [text, setText] = useState(mode === 'commands' ? '>' : ''), [files, setFiles] = useState<string[]>([]), [picked, setPicked] = useState(0);
  const list = useRef<HTMLUListElement>(null), hasWorkspace = useStudio((s) => s.workspace !== null);
  useEffect(() => { if (hasWorkspace) void attempt(async () => setFiles((await get<{ files: string[] }>(wsPath('/all-files'))).files)); }, [hasWorkspace]);
  const close = () => openDialog(null);
  const rows = useMemo(() => {
    const isCommand = text.startsWith('>') || !hasWorkspace, search = text.replace(/^>/, '').trim();
    const all = isCommand ? commands().map((c) => ({ key: c.id, label: c.label, hint: c.keys ?? '', run: c.run })) : files.map((f) => ({ key: f, label: f, hint: '', run: () => void openFile(f) }));
    return all.map((r) => ({ ...r, n: score(r.label, search) })).filter((r) => r.n > 0).sort((a, b) => b.n - a.n).slice(0, 60);
  }, [text, files, hasWorkspace]);
  const choose = (i: number) => { const row = rows[i]; if (!row) return; close(); row.run(); };
  const move = (i: number) => { setPicked(i); list.current?.children[i]?.scrollIntoView({ block: 'nearest' }); };
  return (
    <Modal title={t('Go to file or command')} onClose={close} bare>
      <input className="palette-input" autoFocus role="combobox" aria-expanded aria-controls="palette-list" aria-activedescendant={rows[picked] ? `palette-${picked}` : undefined} value={text} placeholder={t('Type a file name, or > for commands')} aria-label={t('Go to file or command')} spellCheck={false}
        onChange={(e) => { setText(e.target.value); setPicked(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); move(Math.min(rows.length - 1, picked + 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); move(Math.max(0, picked - 1)); }
          if (e.key === 'Enter') { e.preventDefault(); choose(picked); }
        }} />
      <ul id="palette-list" className="palette" role="listbox" ref={list}>
        {rows.map((r, i) => <li key={r.key} id={`palette-${i}`} role="option" aria-selected={i === picked} onClick={() => choose(i)} onMouseMove={() => setPicked(i)}><span>{r.label}</span><kbd>{r.hint}</kbd></li>)}
        {!rows.length && <li className="quiet">{t('Nothing matches.')}</li>}
      </ul>
    </Modal>
  );
}
