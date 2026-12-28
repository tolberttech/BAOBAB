import type { TaskDef, TaskRun } from '@baobab/protocol';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal as XTerm } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { Play, Plus, Square, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, get, post } from '../lib/api.ts';
import { ask } from '../lib/grandpa.ts';
import { t } from '../lib/i18n.ts';
import { on, send } from '../lib/live.ts';
import { terminalTheme } from '../lib/colors.ts';
import { attempt, showBottom, useStudio, type BottomPanel as Name } from '../lib/store.ts';
import { openFile, saveAll, wsPath } from '../lib/workspace.ts';
import { IconButton, Splitter } from './ui.tsx';

export function BottomPanel() {
  const { bottom, problems } = useStudio();
  const tab = (id: Name, label: string) => <button type="button" role="tab" aria-selected={bottom === id} onClick={() => showBottom(id)}>{label}</button>;
  return (
    <section className="bottom" aria-label={t('Bottom panel')}>
      <Splitter name="bottom-height" edge="top" min={100} max={700} label={t('Bottom panel height')} />
      <header><div role="tablist">{tab('terminal', t('Terminal'))}{tab('problems', problems.length ? t('Problems ({count})', { count: problems.length }) : t('Problems'))}{tab('tasks', t('Run and test'))}</div>
        <IconButton icon={X} size={16} label={t('Close panel')} onClick={() => showBottom(null)} /></header>
      {/* Terminals stay alive, and keep their size, behind the other tabs. */}
      <div className="terminals" hidden={bottom !== 'terminal'}><Terminals /></div>
      {bottom === 'problems' && <Problems />}
      {bottom === 'tasks' && <Tasks />}
    </section>
  );
}

interface Term { id: string; title: string; buffer: string; end: number }
function Terminals() {
  const [list, setList] = useState<Term[] | null>(null), [active, setActive] = useState('');
  const create = () => attempt(async () => { const made = await post<Term>(wsPath('/terminals'), { cols: 80, rows: 24 }); setList((l) => [...(l ?? []), made]); setActive(made.id); });
  const starting = useRef(false);
  useEffect(() => {
    if (starting.current) return;
    starting.current = true;
    void attempt(async () => { const now = await get<Term[]>(wsPath('/terminals')); setList(now); if (now.length) setActive(now.at(-1)!.id); else await create(); });
  }, []);
  useEffect(() => on('terminal-exit', ({ id }) => setList((l) => { const rest = (l ?? []).filter((x) => x.id !== id); setActive((a) => (a === id ? (rest.at(-1)?.id ?? '') : a)); return rest; })), []);
  return (
    <>
      <div className="terminal-area">{list?.map((x) => <Term key={x.id} term={x} shown={x.id === active} />)}{list?.length === 0 && <p className="quiet pad">{t('No terminal is open.')}</p>}</div>
      <div className="terminal-list">
        <IconButton icon={Plus} size={16} label={t('New terminal')} onClick={() => void create()} />
        {list && list.length > 0 && list.map((x, i) => <div key={x.id}><button type="button" aria-pressed={x.id === active} onClick={() => setActive(x.id)}>{x.title} {i + 1}</button><IconButton icon={X} size={13} label={t('End terminal {n}', { n: i + 1 })} onClick={() => void attempt(() => api('DELETE', `/terminals/${x.id}`))} /></div>)}
      </div>
    </>
  );
}

function Term({ term, shown }: { term: Term; shown: boolean }) {
  const holder = useRef<HTMLDivElement>(null), x = useRef<{ term: XTerm; fit: FitAddon } | null>(null), { theme, fontSize } = useStudio();
  useEffect(() => {
    const xterm = new XTerm({ fontFamily: '"JetBrains Mono Variable", monospace', fontSize: fontSize - 1, theme: terminalTheme(theme), cursorBlink: true, scrollback: 5000 }), fit = new FitAddon();
    xterm.loadAddon(fit);
    xterm.open(holder.current!);
    // Without WebGL the terminal draws with the page's own elements, which every phone and old laptop can do.
    // What was printed before this moment is fetched; what arrives meanwhile waits. A replay must not answer the
    // questions that programs once asked the terminal, so typing is held back until it is over.
    let replaying = true, end = 0, waiting: { data: string; end: number }[] = [];
    const print = (m: { data: string; end: number }) => { if (m.end > end) { end = m.end; xterm.write(m.data); } };
    const load = () => {
      replaying = true;
      void get<Term[]>(wsPath('/terminals')).then((all) => {
        const now = all.find((y) => y.id === term.id);
        if (!now) return;
        xterm.reset(); end = now.end;
        const rest = waiting; waiting = [];
        xterm.write(now.buffer, () => { replaying = false; for (const m of [...rest, ...waiting]) print(m); waiting = []; });
        send({ type: 'terminal-resize', id: term.id, cols: xterm.cols, rows: xterm.rows });
      }, () => {});
    };
    load();
    xterm.onData((data) => { if (!replaying) send({ type: 'terminal-input', id: term.id, data }); });
    xterm.onResize(({ cols, rows }) => send({ type: 'terminal-resize', id: term.id, cols, rows }));
    x.current = { term: xterm, fit };
    const fitNow = () => { if (holder.current?.offsetWidth) fit.fit(); };
    const size = new ResizeObserver(fitNow);
    size.observe(holder.current!);
    void document.fonts.ready.then(() => { xterm.options.fontFamily = '"JetBrains Mono Variable", monospace '; fitNow(); });
    const off = [
      on('terminal-data', (m) => { if (m.id === term.id) { if (replaying) waiting.push(m); else print(m); } }),
      on('ready', load),
    ];
    return () => { size.disconnect(); for (const f of off) f(); xterm.dispose(); x.current = null; };
  }, []);
  useEffect(() => { if (x.current) { x.current.term.options.theme = terminalTheme(theme); x.current.term.options.fontSize = fontSize - 1; x.current.fit.fit(); } }, [theme, fontSize]);
  useEffect(() => { if (shown) x.current?.term.focus(); }, [shown]);
  return <div className="term" ref={holder} hidden={!shown} />;
}

function Problems() {
  const problems = useStudio((s) => s.problems);
  if (!problems.length) return <p className="quiet pad">{t('No problems found in the files that are open.')}</p>;
  const order = { error: 0, warning: 1, info: 2 };
  return (
    <ul className="problems">{[...problems].sort((a, b) => order[a.severity] - order[b.severity]).slice(0, 500).map((p, i) => (
      <li key={i}><button type="button" onClick={() => void openFile(p.path, p)}><b className={p.severity}>{{ error: t('Error'), warning: t('Warning'), info: t('Info') }[p.severity]}</b><span>{p.message}</span><small>{p.path}:{p.line} · {p.source}</small></button></li>))}
    </ul>
  );
}

function Tasks() {
  const [tasks, setTasks] = useState<TaskDef[]>([]), [runs, setRuns] = useState<TaskRun[]>([]), [picked, setPicked] = useState(''), workspace = useStudio((s) => s.workspace!), treeVersion = useStudio((s) => s.treeVersion);
  const out = useRef<HTMLPreElement>(null);
  const load = () => attempt(async () => { const all = await get<{ tasks: TaskDef[]; runs: TaskRun[] }>(wsPath('/tasks')); setTasks(all.tasks); setRuns(all.runs); setPicked((p) => p || (all.runs.at(-1)?.taskId ?? '')); });
  useEffect(() => { void load(); return on('ready', () => void load()); }, []);
  // The project's files decide what can be run, so the list follows them.
  useEffect(() => { void get<{ tasks: TaskDef[] }>(wsPath('/tasks')).then((all) => setTasks(all.tasks), () => {}); }, [treeVersion]);
  useEffect(() => on('task', (m) => {
    if (m.workspaceId !== workspace.id) return;
    setRuns((rs) => { const old = rs.find((r) => r.runId === m.run.runId), next = { ...m.run, output: ((old?.output ?? '') + (m.chunk ?? '')).slice(-200_000) }; return old ? rs.map((r) => (r === old ? next : r)) : [...rs.filter((r) => r.taskId !== m.run.taskId), next]; });
  }), []);
  const run = runs.find((r) => r.taskId === picked);
  useEffect(() => { out.current?.scrollTo(0, out.current.scrollHeight); }, [run?.output]);
  const start = (id: string) => attempt(async () => { setPicked(id); await saveAll(); const r = await post<TaskRun>(wsPath('/tasks'), { taskId: id }); setRuns((rs) => (rs.some((y) => y.runId === r.runId) ? rs : [...rs.filter((y) => y.taskId !== id), r])); });
  const status = (r: TaskRun) => ({ running: t('Running'), passed: t('Passed'), failed: t('Failed (exit code {code})', { code: r.exitCode ?? '?' }), stopped: t('Stopped') })[r.status];
  if (!tasks.length) return <p className="quiet pad">{t('This project has nothing to run yet. Scripts in package.json, Python tests, Go, Rust, Java, PHP, .NET and Flutter projects are found by themselves.')}</p>;
  return (
    <div className="tasks">
      <ul>{tasks.map((x) => { const r = runs.find((y) => y.taskId === x.id), live = r?.status === 'running'; return (
        <li key={x.id} data-on={picked === x.id}><button type="button" title={x.command} onClick={() => setPicked(x.id)}><i className={r?.status ?? ''} aria-hidden />{x.label}</button>
          {live ? <IconButton icon={Square} size={14} label={t('Stop {name}', { name: x.label })} onClick={() => void attempt(() => api('DELETE', `/tasks/${r.runId}`))} /> : <IconButton icon={Play} size={14} label={t('Run {name}', { name: x.label })} onClick={() => void start(x.id)} />}</li>); })}</ul>
      <div>{run ? <><p role="status" className={run.status}><b>{status(run)}</b> <code>{run.command}</code>
        {run.status === 'failed' && <button type="button" onClick={() => void ask(`${t('This command failed. Find the cause and fix it.')}\n\n\`${run.command}\`\n\n\`\`\`\n${run.output.slice(-6000)}\n\`\`\``, 'agent')}>{t('Ask Grandpa to fix it')}</button>}</p><pre ref={out} tabIndex={0}>{run.output}</pre></> : <p className="quiet pad">{t('Pick something to run.')}</p>}</div>
    </div>
  );
}
