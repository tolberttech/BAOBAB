import type { ProviderConfig } from '@baobab/protocol';
import { Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, get, post } from '../lib/api.ts';
import { quit, setTheme } from '../lib/commands.ts';
import { LOCALES, locale, setLocale, t } from '../lib/i18n.ts';
import { attempt, openDialog, remember, set, toast, useStudio } from '../lib/store.ts';
import { loadApp } from '../lib/workspace.ts';
import { useSubmit } from './Dialogs.tsx';
import { IconButton, Modal } from './ui.tsx';

type Section = 'general' | 'ai' | 'github';
export function Settings({ section }: { section: Section }) {
  const [shown, setShown] = useState<Section>(section);
  const tab = (id: Section, label: string) => <button type="button" role="tab" aria-selected={shown === id} onClick={() => setShown(id)}>{label}</button>;
  return (
    <Modal title={t('Settings')} onClose={() => openDialog(null)} wide>
      <div className="settings">
        <div role="tablist" aria-orientation="vertical">{tab('general', t('General'))}{tab('ai', t('AI providers'))}{tab('github', 'GitHub')}</div>
        <div>{shown === 'general' ? <General /> : shown === 'ai' ? <Ai /> : <GitHub />}</div>
      </div>
      <div className="actions"><button type="button" onClick={() => openDialog(null)}>{t('Close')}</button></div>
    </Modal>
  );
}

function General() {
  const { theme, fontSize, docs, app } = useStudio(), box = app!.sandbox;
  const language = (id: string) => { if (Object.values(docs).some((d) => d.dirty)) toast(t('Save your files first. Changing the language reloads the page.'), true); else setLocale(id); };
  return (
    <div className="stack">
      <label className="field">{t('Language')}<select value={locale} onChange={(e) => language(e.target.value)}>{LOCALES.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
      <label className="field">{t('Colours')}<select value={theme} onChange={(e) => setTheme(e.target.value as 'dark' | 'light')}><option value="dark">{t('Dark')}</option><option value="light">{t('Light')}</option></select></label>
      <label className="field">{t('Size of code')}<input type="number" min={10} max={28} value={fontSize} onChange={(e) => { const v = Number(e.target.value); if (v >= 10 && v <= 28) { set({ fontSize: v }); remember('font-size', v); } }} /></label>
      <section className="stack"><h3>{t('Sandbox for Grandpa’s commands')}</h3>
        <p>{box.on ? t('On. Commands can change only the project they run in. They cannot see your other files, and use the internet only when you allow it.')
          : box.problem === 'unsupported' ? t('This system has none that Baobab Studio can use. Commands run with your permissions, after you allow them. On Windows, running Baobab Studio inside WSL gives you one.')
          : box.problem === 'missing' ? t('Off, because bubblewrap is not installed. Install it with your system’s package manager and start Baobab Studio again. Until then, commands run with your permissions, after you allow them.')
          : box.problem === 'off' ? t('Switched off by BAOBAB_SANDBOX. Commands run with your permissions, after you allow them.')
          : t('Off, because this system refused to start it. The security guide says what to do. Until then, commands run with your permissions, after you allow them.')}</p>
        {box.detail && <pre>{box.detail}</pre>}
      </section>
      {app!.canQuit && <section className="stack"><p>{t('Closing this page leaves Baobab Studio running, so that long work can finish.')}</p><div className="row"><button type="button" onClick={() => void quit()}>{t('Quit Baobab Studio')}</button></div></section>}
    </div>
  );
}

type Draft = Omit<ProviderConfig, 'id' | 'kind' | 'hasKey'> & { id?: string; hasKey: boolean };
function Ai() {
  const app = useStudio((s) => s.app)!, [draft, setDraft] = useState<Draft | null>(null);
  const limit = (body: object) => attempt(async () => { await post('/ai', body); await loadApp(); });
  if (draft) return <Provider key={draft.id ?? draft.preset} start={draft} done={() => setDraft(null)} />;
  return (
    <div className="stack">
      {app.providers.length > 0 && <fieldset className="choices"><legend>{t('Grandpa thinks with')}</legend>{app.providers.map((p) => (
        <div key={p.id} className="provider"><label><input type="radio" name="provider" checked={app.ai.activeProvider === p.id} onChange={() => void limit({ activeProvider: p.id })} /><span><b>{p.label}</b>{p.model || t('No model chosen yet')}</span></label>
          <button type="button" onClick={() => setDraft(p)}>{t('Change')}</button>
          <IconButton icon={Trash2} size={16} label={t('Remove {name}', { name: p.label })} onClick={() => openDialog({ kind: 'confirm', title: t('Remove {name}', { name: p.label }), text: t('Its key is deleted from this computer.'), action: t('Remove'), danger: true, submit: async () => { await api('DELETE', `/providers/${p.id}`); await loadApp(); } })} /></div>))}</fieldset>}
      <section><h3>{app.providers.length ? t('Add another') : t('Choose an AI provider')}</h3>
        <ul className="presets">{app.presets.map((p) => <li key={p.id}><button type="button" onClick={() => setDraft({ preset: p.id, label: p.label, baseUrl: p.baseUrl, model: p.defaultModel ?? '', toolStyle: p.toolStyle, maxOutputTokens: p.maxOutputTokens, contextChars: p.contextChars, priceInput: null, priceOutput: null, hasKey: false })}><b>{p.label}</b>{p.note && <span>{t(p.note)}</span>}</button></li>)}</ul></section>
      <section className="stack"><h3>{t('Limits')}</h3>
        <NumberField label={t('Most tokens a day (empty for no limit)')} value={app.ai.dailyTokenLimit} min={1000} save={(v) => limit({ dailyTokenLimit: v })} />
        <NumberField label={t('Most steps Grandpa takes on one request')} value={app.ai.maxSteps} min={1} max={200} required save={(v) => limit({ maxSteps: v })} /></section>
    </div>
  );
}
function NumberField({ label, value, min, max, required, save }: { label: string; value: number | null; min: number; max?: number; required?: boolean; save: (v: number | null) => Promise<unknown> }) {
  const [text, setText] = useState(value === null ? '' : String(value));
  const done = () => { const v = text.trim() === '' ? null : Math.round(Number(text)); if (v === value) return; if ((v === null && required) || (v !== null && !(v >= min && v <= (max ?? Infinity)))) { setText(value === null ? '' : String(value)); toast(t('That number is not in the allowed range.'), true); } else void save(v); };
  return <label className="field">{label}<input type="number" min={min} max={max} value={text} onChange={(e) => setText(e.target.value)} onBlur={done} onKeyDown={(e) => { if (e.key === 'Enter') done(); }} /></label>;
}

function Provider({ start, done }: { start: Draft; done: () => void }) {
  const presets = useStudio((s) => s.app!.presets), preset = presets.find((p) => p.id === start.preset)!;
  const [d, setD] = useState(start), [key, setKey] = useState(''), [models, setModels] = useState<string[]>([]), { busy, error, run } = useSubmit();
  const change = (x: Partial<Draft>) => setD((y) => ({ ...y, ...x }));
  const save = async () => {
    const { hasKey: _, kind: _k, ...body } = d as Draft & { kind?: string };
    const saved = await post<ProviderConfig>('/providers', { ...body, ...(key ? { apiKey: key } : {}) });
    setD(saved); setKey(''); await loadApp();
    return saved;
  };
  const list = () => run(async () => { const saved = await save(), all = await get<string[]>(`/providers/${saved.id}/models`); setModels(all); if (!saved.model && all.length === 1) change({ model: all[0]! }); });
  useEffect(() => { if (start.id && (start.hasKey || !preset.needsKey)) void run(async () => setModels(await get<string[]>(`/providers/${start.id}/models`))); }, []);
  const price = (label: string, k: 'priceInput' | 'priceOutput') => <label className="field">{label}<input type="number" min={0} step="any" value={d[k] ?? ''} onChange={(e) => change({ [k]: e.target.value === '' ? null : Number(e.target.value) })} /></label>;
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void run(save).then((ok) => { if (ok) { toast(t('Saved')); done(); } }); }}>
      <h3>{preset.label}</h3>
      {preset.note && <p>{t(preset.note)}</p>}
      {preset.id === 'custom' && <><label className="field">{t('Name')}<input value={d.label} onChange={(e) => change({ label: e.target.value })} /></label><label className="field">{t('Address')}<input value={d.baseUrl} placeholder="https://api.example.com/v1" onChange={(e) => change({ baseUrl: e.target.value })} spellCheck={false} /></label></>}
      {(preset.needsKey || preset.id === 'custom') && <label className="field">{d.hasKey ? t('API key (one is saved; type a new one to replace it)') : t('API key')}<input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" /></label>}
      <p className="quiet">{(preset.needsKey || preset.id === 'custom') && t('The key is encrypted on this computer and is sent only to this service.')} {preset.keyUrl && <a href={preset.keyUrl} target="_blank" rel="noreferrer">{preset.needsKey ? t('Get a key') : t('Install it')}</a>}</p>
      <div className="row"><label className="field">{t('Model')}<input list="models" value={d.model} onChange={(e) => change({ model: e.target.value })} spellCheck={false} /><datalist id="models">{models.map((m) => <option key={m} value={m} />)}</datalist></label>
        <button type="button" disabled={busy || (preset.needsKey && !key && !d.hasKey) || !d.baseUrl} onClick={() => void list()}>{t('Save and list models')}</button></div>
      {models.length > 0 && <p className="quiet" role="status">{t('{count} models found. Pick one in the box.', { count: models.length })}</p>}
      <details><summary>{t('Cost and advanced')}</summary><div className="stack">
        <p className="quiet">{t('Type the service’s prices per million tokens to see what your work costs. Baobab Studio does not guess them.')}</p>
        <div className="row">{price(t('Input, US dollars'), 'priceInput')}{price(t('Output, US dollars'), 'priceOutput')}</div>
        <label className="field">{t('Conversation sent each time, in characters. Less saves data and money.')}<input type="number" min={8000} max={3_000_000} value={d.contextChars} onChange={(e) => change({ contextChars: Number(e.target.value) })} /></label>
        <label className="field">{t('Longest answer, in tokens')}<input type="number" min={256} max={200_000} value={d.maxOutputTokens} onChange={(e) => change({ maxOutputTokens: Number(e.target.value) })} /></label>
        <label className="field">{t('How Grandpa uses tools')}<select value={d.toolStyle} onChange={(e) => change({ toolStyle: e.target.value as Draft['toolStyle'] })}><option value="native">{t('The service’s own tool calls')}</option><option value="text">{t('Written in the answer, for services without tool calls')}</option></select></label>
      </div></details>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions"><button type="button" onClick={done}>{t('Back')}</button><button className="primary" disabled={busy || !d.model.trim() || !d.label.trim() || !d.baseUrl.trim() || (preset.needsKey && !key && !d.hasKey)}>{t('Save')}</button></div>
    </form>
  );
}

function GitHub() {
  const connected = useStudio((s) => s.app!.github), [token, setToken] = useState(''), { busy, error, run } = useSubmit();
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void run(async () => { await post('/github', { token }); setToken(''); await loadApp(); toast(t('GitHub is connected')); }); }}>
      <p>{connected ? t('GitHub is connected. You can import your private repositories, pull and push.') : t('A token lets Baobab Studio import your private repositories, pull and push.')}</p>
      <label className="field">{connected ? t('New access token') : t('Access token')}<input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" /></label>
      <p className="quiet">{t('Give it only “Contents: read and write” for the repositories you need. It is encrypted on this computer and sent only to GitHub.')} <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">{t('Make a token')}</a></p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">{connected && <button type="button" onClick={() => void run(async () => { await api('DELETE', '/github'); await loadApp(); })}>{t('Disconnect')}</button>}<button className="primary" disabled={busy || !token.trim()}>{t('Connect')}</button></div>
    </form>
  );
}
