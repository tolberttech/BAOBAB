import type { ApprovalRequest, AuditEntry, FileChange, ToolCall, UsageSummary } from '@baobab/protocol';
import { ArrowUp, Check, FileDiff, History, Paperclip, Plus, Shield, ShieldOff, Square, Trash2, Undo2, X } from 'lucide-react';
import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, get } from '../lib/api.ts';
import { answer, ask, deleteConversation, newConversation, openConversation, originalOf, setMode, setAutoRun, setReview, stop, undo, useGrandpa, type Item } from '../lib/grandpa.ts';
import { dateTime, number, t } from '../lib/i18n.ts';
import { toHtml } from '../lib/markdown.ts';
import { attempt, currentTab, openDialog, set, toast, useStudio } from '../lib/store.ts';
import { openDiff, openFile, wsPath } from '../lib/workspace.ts';
import { Diff } from './EditorArea.tsx';
import { IconButton } from './ui.tsx';

export function GrandpaPanel() {
  const { conversations, current, running } = useGrandpa(), [activity, setActivity] = useState(false);
  return (
    <section className="panel chat" aria-label={t('Grandpa')}>
      <header>
        <img src="/brand/icon-64.png" alt="" width="22" height="22" />
        <h2>{t('Grandpa')}</h2>
        <select aria-label={t('Conversation')} value={current ?? ''} disabled={running} onChange={(e) => { setActivity(false); if (e.target.value) void attempt(() => openConversation(e.target.value)); else newConversation(); }}>
          <option value="">{t('New conversation')}</option>{conversations.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
        </select>
        <IconButton icon={Plus} size={16} label={t('New conversation with Grandpa')} disabled={running} onClick={() => { setActivity(false); newConversation(); }} />
        {current && <IconButton icon={Trash2} size={16} label={t('Delete this conversation')} disabled={running} onClick={() => openDialog({ kind: 'confirm', title: t('Delete this conversation?'), text: t('You will no longer be able to undo the changes Grandpa made in it.'), action: t('Delete'), danger: true, submit: () => deleteConversation(current) })} />}
        <IconButton icon={History} size={16} label={t('Activity and usage')} active={activity} onClick={() => setActivity(!activity)} />
      </header>
      {activity ? <Activity /> : <><Conversation /><Composer /></>}
    </section>
  );
}

function Conversation() {
  const { items, plan, approvals, changes, streaming, streamingAgent, running, tokens, cost } = useGrandpa();
  const box = useRef<HTMLDivElement>(null), stuck = useRef(true);
  useEffect(() => { if (stuck.current) box.current?.scrollTo(0, box.current.scrollHeight); }, [items, streaming, approvals, changes, plan]);
  // Neighbouring steps are drawn as one trace.
  const blocks: (Item | { kind: 'trace'; steps: Extract<Item, { kind: 'tool' }>[] })[] = [];
  for (const item of items) { const last = blocks.at(-1); if (item.kind !== 'tool') blocks.push(item); else if (last?.kind === 'trace') last.steps.push(item); else blocks.push({ kind: 'trace', steps: [item] }); }
  return (
    <div className="talk" ref={box} onScroll={(e) => { const b = e.currentTarget; stuck.current = b.scrollHeight - b.scrollTop - b.clientHeight < 60; }}>
      {!items.length && !running && <Hello />}
      {blocks.map((b, i) => b.kind === 'person' ? <div key={i} className="person"><p>{b.text}</p>{b.attachments.length > 0 && <small>{b.attachments.join(', ')}</small>}</div>
        : b.kind === 'answer' ? <div key={i} className="answer">{b.agent && <h3>{roleName(b.agent)}</h3>}<Markdown text={b.text} /></div>
        : b.kind === 'notice' ? <p key={i} className={`notice ${b.tone}`} role={b.tone === 'error' ? 'alert' : undefined}>{b.text}{b.tone === 'error' && /Settings/.test(b.text) && <> <button type="button" className="link" onClick={() => openDialog({ kind: 'settings', section: 'ai' })}>{t('Open settings')}</button></>}</p>
        : b.kind === 'trace' ? <ol key={i} className="trace">{b.steps.map((s) => <Step key={s.call.id} step={s} running={running} />)}</ol> : null)}
      {streaming && <div className="answer">{streamingAgent && <h3>{roleName(streamingAgent)}</h3>}<Streaming text={streaming} /></div>}
      {running && !streaming && !approvals.length && <p className="working" role="status">{t('Grandpa is working…')}</p>}
      {approvals.map((a) => <Approval key={a.id} request={a} />)}
      {plan.length > 0 && <section className="plan" aria-label={t('Plan')}><h3>{t('Plan')}</h3><ol className="trace">{plan.map((s, i) => <li key={i} data-state={s.status}>{s.title}<span className="sr">{{ pending: t('to do'), in_progress: t('in progress'), done: t('done'), failed: t('failed') }[s.status]}</span></li>)}</ol></section>}
      {changes.length > 0 && <Changes changes={changes} running={running} />}
      {tokens > 0 && <p className="quiet meter">{t('{count} tokens', { count: number(tokens) })}{cost !== null && ` · $${cost.toFixed(cost < 0.01 ? 4 : 2)}`}</p>}
    </div>
  );
}
const roleName = (r: string) => ({ architect: t('Architect'), developer: t('Developer'), debugger: t('Debugger'), tester: t('Tester'), security: t('Security reviewer'), documentation: t('Documentation writer'), grandpa: t('Grandpa'), person: t('You') })[r] ?? r;

function Hello() {
  const ready = useStudio((s) => s.app!.ai.activeProvider !== null);
  if (!ready) return <div className="hello"><p>{t('Grandpa needs an AI provider to think with. You can use Grandpa AI, another service you have a key for, or a free model on this computer.')}</p><button type="button" className="primary" onClick={() => openDialog({ kind: 'settings', section: 'ai' })}>{t('Connect an AI provider')}</button></div>;
  const tips = [t('Explain how this project works.'), t('Find bugs in this project and tell me the most serious one.'), t('Write tests for the most important code here.')];
  return <div className="hello"><p>{t('Ask anything about this project. In Agent mode Grandpa can also change files and run commands, and asks you first when it matters.')}</p><ul>{tips.map((x) => <li key={x}><button type="button" onClick={() => set({ draft: x })}>{x}</button></li>)}</ul></div>;
}

const Markdown = memo(function Markdown({ text }: { text: string }) {
  const html = useMemo(() => toHtml(text), [text]), ref = useRef<HTMLDivElement>(null);
  useEffect(() => { for (const b of ref.current!.querySelectorAll('[data-copy]')) b.textContent = t('Copy'); }, [html]);
  return <div className="markdown" ref={ref} dangerouslySetInnerHTML={{ __html: html }} onClick={(e) => {
    const button = (e.target as Element).closest('[data-copy]');
    if (button) void attempt(async () => { await navigator.clipboard.writeText(button.closest('figure')!.querySelector('code')!.textContent ?? ''); toast(t('Copied')); });
  }} />;
});
/** Slow devices skip steps of the text while it arrives, instead of falling behind. */
function Streaming({ text }: { text: string }) { return <Markdown text={useDeferredValue(text)} />; }

function describe({ name, input }: ToolCall) {
  const path = String(input.path ?? '');
  switch (name) {
    case 'read_file': return t('Read {file}', { file: path });
    case 'write_file': return t('Write {file}', { file: path });
    case 'edit_file': return t('Edit {file}', { file: path });
    case 'delete_file': return t('Delete {file}', { file: path });
    case 'list_files': return t('Look through the files');
    case 'search': return t('Search for “{text}”', { text: String(input.query ?? '') });
    case 'run_command': return t('Run {command}', { command: String(input.command ?? '') });
    case 'git_diff': return t('Look at uncommitted changes');
    case 'set_plan': return t('Update the plan');
    case 'delegate': return t('Hand work to: {role}', { role: roleName(String(input.role)) });
    default: return name;
  }
}
function Step({ step: { call, result, agent }, running }: { step: Extract<Item, { kind: 'tool' }>; running: boolean }) {
  const detail = result?.content ?? (call.name === 'delegate' ? String(call.input.task ?? '') : '');
  const label = <>{agent && <b>{roleName(agent)}: </b>}{describe(call)}</>;
  return <li data-state={result ? (result.isError ? 'failed' : 'done') : running ? 'in_progress' : 'pending'}>{detail ? <details><summary>{label}</summary><pre tabIndex={0}>{detail.slice(0, 20_000)}</pre></details> : label}</li>;
}

function Approval({ request: r }: { request: ApprovalRequest }) {
  const [remember, setRemember] = useState(false), [busy, setBusy] = useState(false);
  const reply = (yes: boolean) => { setBusy(true); void answer(r.id, yes, remember).then(() => setBusy(false)); };
  return (
    <section className={`approval${r.danger ? ' danger' : ''}`} role="alertdialog" aria-label={t('Grandpa asks for permission')}>
      <h3>{r.command ? t('May Grandpa run this?') : t('May Grandpa do this?')}</h3>
      <p>{r.title}</p>
      {r.command && <pre tabIndex={0}>{r.command}</pre>}
      {r.before !== undefined && r.after !== undefined && <Diff before={r.before} after={r.after} path={r.path ?? 'file'} inline />}
      {r.access && <p className="where">{r.access === 'computer' ? <ShieldOff size={16} aria-hidden /> : <Shield size={16} aria-hidden />}{{ sandbox: t('In the sandbox: only this project, no internet'), network: t('In the sandbox, with the internet: only this project’s files'), computer: t('No sandbox: it can reach everything your account can') }[r.access]}</p>}
      <p className="reason">{t(r.reason)}</p>
      {r.canRemember && <label className="check"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />{t('Do not ask again for exactly this command in this conversation')}</label>}
      <div className="actions"><button type="button" disabled={busy} onClick={() => reply(false)}>{t('No')}</button><button type="button" className={r.danger ? 'danger' : 'primary'} disabled={busy} onClick={() => reply(true)}>{t('Yes, allow it')}</button></div>
    </section>
  );
}

function Changes({ changes, running }: { changes: FileChange[]; running: boolean }) {
  const open = changes.filter((c) => !c.undone);
  const show = (c: FileChange) => attempt(async () => {
    const before = (await originalOf(c)).content, now = c.kind === 'deleted' ? '' : (await get<{ content?: string }>(wsPath(`/file?${new URLSearchParams({ path: c.path })}`))).content;
    if (now === undefined) await openFile(c.path); else openDiff(c.path, t('{file}: before Grandpa and now', { file: c.path }), before, now);
  });
  const back = (list: FileChange[]) => attempt(async () => {
    try { await undo(list); } catch (e) {
      if (!(e instanceof ApiError) || e.code !== 'conflict') throw e;
      openDialog({ kind: 'confirm', title: t('Undo anyway?'), text: e.message, action: t('Undo anyway'), danger: true, submit: () => undo(list, true) });
    }
  });
  return (
    <section className="made"><h3>{t('Changed files')}{open.length > 1 && <button type="button" className="link" disabled={running} onClick={() => void back(open)}>{t('Undo all')}</button>}</h3>
      <ul>{changes.map((c) => (
        <li key={`${c.runId}:${c.path}`} data-undone={c.undone}><button type="button" title={c.path} onClick={() => void show(c)}><FileDiff size={14} aria-hidden /><span>{c.path}</span></button>
          <small>{c.undone ? t('undone') : { created: t('new'), modified: t('changed'), deleted: t('deleted') }[c.kind]}</small>
          {!c.undone && <IconButton icon={Undo2} size={14} label={t('Undo {file}', { file: c.path })} disabled={running} onClick={() => void back([c])} />}</li>))}</ul></section>
  );
}

function Composer() {
  const { mode, reviewEdits, autoRun, running, current } = useGrandpa(), { attached, draft, app } = useStudio(), [sending, setSending] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null), provider = app!.providers.find((p) => p.id === app!.ai.activeProvider);
  const send = async () => { if (!draft.trim() || running || sending) return; setSending(true); await ask(draft); setSending(false); };
  useEffect(() => { const i = input.current!; i.style.height = 'auto'; i.style.height = `${Math.min(i.scrollHeight + 2, 220)}px`; }, [draft]);
  useEffect(() => { input.current?.focus(); }, [current]);
  const attachOpen = () => { const tab = currentTab(); if (tab?.kind === 'file') set((s) => ({ attached: [...s.attached.filter((a) => a.path !== tab.path), { path: tab.path }] })); else toast(t('Open a file first, then attach it.')); };
  return (
    <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      {attached.length > 0 && <ul className="chips">{attached.map((a) => <li key={a.path}>{a.path}{a.startLine ? `:${a.startLine}-${a.endLine}` : ''}<button type="button" aria-label={t('Remove {name}', { name: a.path })} onClick={() => set((s) => ({ attached: s.attached.filter((x) => x !== a) }))}><X size={12} aria-hidden /></button></li>)}</ul>}
      <textarea ref={input} rows={2} value={draft} aria-label={t('Message to Grandpa')} placeholder={mode === 'agent' ? t('What should Grandpa do?') : t('Ask Grandpa about this project')} onChange={(e) => set({ draft: e.target.value })}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && innerWidth >= 800) { e.preventDefault(); void send(); } }} />
      <div className="row">
        <div className="switch" role="radiogroup" aria-label={t('What Grandpa may do')}>
          {(['ask', 'agent'] as const).map((m) => <button key={m} type="button" role="radio" aria-checked={mode === m} title={m === 'ask' ? t('Grandpa reads and answers. He changes nothing.') : t('Grandpa changes files and runs commands.')} onClick={() => setMode(m)}>{m === 'ask' ? t('Ask') : t('Agent')}</button>)}
        </div>
        <IconButton icon={Paperclip} size={16} label={t('Attach the open file')} onClick={attachOpen} />
        {mode === 'agent' && <label className="check" title={t('Shows each edit before it is made.')}><input type="checkbox" checked={reviewEdits} onChange={(e) => setReview(e.target.checked)} />{t('Review every edit')}</label>}
        <span className="grow" />
        {running ? <button type="button" className="send stop" aria-label={t('Stop')} title={t('Stop')} onClick={() => void stop()}><Square size={14} aria-hidden /></button> : <button className="send" aria-label={t('Send')} title={t('Send')} disabled={!draft.trim() || sending}><ArrowUp size={18} aria-hidden /></button>}
      </div>
      {mode === 'agent' && app!.sandbox.on && <label className="check" title={t('Commands that delete, publish, need the internet or leave the sandbox still ask. So does every command in a project too large for undo.')}><input type="checkbox" checked={autoRun} onChange={(e) => setAutoRun(e.target.checked)} />{t('Run harmless commands in the sandbox without asking')}</label>}
      <button type="button" className="link model" onClick={() => openDialog({ kind: 'settings', section: 'ai' })}>{provider ? `${provider.label}${provider.model ? ` · ${provider.model}` : ''}` : t('No AI provider yet')}</button>
    </form>
  );
}

function Activity() {
  const [log, setLog] = useState<AuditEntry[]>([]), [usage, setUsage] = useState<UsageSummary | null>(null), running = useGrandpa((s) => s.running);
  useEffect(() => { void attempt(async () => { setLog(await get<AuditEntry[]>(wsPath('/audit'))); setUsage(await get<UsageSummary>('/usage')); }); }, [running]);
  const verbs: Record<string, string> = { message: t('Asked'), run: t('Finished work'), undo: t('Undid'), delete: t('Deleted'), read_file: t('Read'), write_file: t('Wrote'), edit_file: t('Edited'), delete_file: t('Deleted'), run_command: t('Ran'), search: t('Searched'), list_files: t('Listed files'), git_diff: t('Looked at changes'), set_plan: t('Planned'), delegate: t('Handed over to') };
  const outcome = (o: string) => ({ done: '', 'approved by person': t('you allowed it'), 'refused by person': t('you refused'), 'denied by policy': t('blocked by the rules') })[o] ?? o;
  return (
    <div className="talk">
      <h3>{t('Tokens used')}</h3>
      {usage && <p>{usage.dailyTokenLimit === null ? t('{count} today. You have not set a daily limit.', { count: number(usage.todayTokens) }) : t('{count} today, of the {limit} you allow each day.', { count: number(usage.todayTokens), limit: number(usage.dailyTokenLimit) })} <button type="button" className="link" onClick={() => openDialog({ kind: 'settings', section: 'ai' })}>{t('Change the limit')}</button></p>}
      {usage && usage.rows.length > 0 && <div className="scroll"><table><thead><tr><th>{t('Day')}</th><th>{t('Model')}</th><th>{t('In')}</th><th>{t('Out')}</th><th>{t('Cost')}</th></tr></thead><tbody>{usage.rows.map((r) => <tr key={`${r.day}${r.provider}${r.model}`}><td>{r.day}</td><td>{r.model}</td><td>{r.estimated && '~'}{number(r.inputTokens)}</td><td>{r.estimated && '~'}{number(r.outputTokens)}</td><td>{r.costUsd === null ? '–' : `$${r.costUsd.toFixed(4)}`}</td></tr>)}</tbody></table></div>}
      <h3>{t('Everything that was done')}</h3>
      {!log.length && <p className="quiet">{t('Nothing yet. Every step Grandpa takes is written here and cannot be changed.')}</p>}
      <ol className="audit">{log.map((a) => <li key={a.id}><time>{dateTime(a.time)}</time><span><b>{roleName(a.actor)}</b> {verbs[a.action] ?? a.action} {a.target && <code>{a.target}</code>}</span>{outcome(a.outcome) && <small>{outcome(a.outcome) === t('you allowed it') && <Check size={12} aria-hidden />}{outcome(a.outcome)}</small>}</li>)}</ol>
    </div>
  );
}
