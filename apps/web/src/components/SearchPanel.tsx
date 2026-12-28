import type { SearchMatch, SearchResult } from '@baobab/protocol';
import { CaseSensitive, Regex, WholeWord } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { post } from '../lib/api.ts';
import { t } from '../lib/i18n.ts';
import { openFile, wsPath } from '../lib/workspace.ts';
import { IconButton } from './ui.tsx';

export function SearchPanel() {
  const [query, setQuery] = useState(''), [include, setInclude] = useState(''), [opts, setOpts] = useState({ caseSensitive: false, wholeWord: false, regex: false });
  const [result, setResult] = useState<SearchResult | null>(null), [error, setError] = useState(''), latest = useRef(0);
  useEffect(() => {
    const run = ++latest.current;
    if (!query) { setResult(null); setError(''); return; }
    const timer = setTimeout(() => void post<SearchResult>(wsPath('/search'), { query, include, ...opts }).then(
      (r) => { if (run === latest.current) { setResult(r); setError(''); } },
      (e: Error) => { if (run === latest.current) { setResult(null); setError(e.message); } }), 250);
    return () => clearTimeout(timer);
  }, [query, include, opts]);
  const files = new Map<string, SearchMatch[]>();
  for (const m of result?.matches ?? []) files.set(m.path, [...(files.get(m.path) ?? []), m]);
  const toggle = (k: keyof typeof opts) => setOpts((o) => ({ ...o, [k]: !o[k] }));
  return (
    <section className="panel" aria-label={t('Search in files')}>
      <header><h2>{t('Search')}</h2>
        <IconButton icon={CaseSensitive} label={t('Match capital letters')} active={opts.caseSensitive} onClick={() => toggle('caseSensitive')} />
        <IconButton icon={WholeWord} label={t('Whole words')} active={opts.wholeWord} onClick={() => toggle('wholeWord')} />
        <IconButton icon={Regex} label={t('Regular expression')} active={opts.regex} onClick={() => toggle('regex')} />
      </header>
      <div className="pad stack">
        <input autoFocus type="search" aria-label={t('Search for')} placeholder={t('Search for')} value={query} onChange={(e) => setQuery(e.target.value)} spellCheck={false} />
        <input aria-label={t('Only in these files')} placeholder={t('Only in these files: *.js, src/')} value={include} onChange={(e) => setInclude(e.target.value)} spellCheck={false} />
        {error && <p className="error" role="alert">{error}</p>}
        {result && <p className="quiet" role="status">{result.matches.length ? t('{matches} results in {files} files', { matches: result.matches.length, files: result.files }) : t('Nothing found.')}{result.truncated && ` ${t('Only the first are shown.')}`}</p>}
      </div>
      <div className="results">
        {[...files].map(([path, matches]) => (
          <details key={path} open><summary>{path} <i>{matches.length}</i></summary>
            {matches.map((m) => { const from = Math.min(60, m.column - 1); return <button type="button" key={`${m.line}:${m.column}`} onClick={() => void openFile(path, m)}><small>{m.line}</small><code>{m.preview.slice(0, from).trimStart()}<mark>{m.preview.slice(from, from + m.length)}</mark>{m.preview.slice(from + m.length)}</code></button>; })}
          </details>))}
      </div>
    </section>
  );
}
