import crypto from 'node:crypto';
import type { AiSettings, ChatMessage, ProviderConfig, UsageSummary } from '@baobab/protocol';
import type { Db, Settings } from '../db.ts';
import { UserError } from '../errors.ts';
import type { Secrets } from '../secrets.ts';
import { anthropicAdapter } from './anthropic.ts';
import { openaiAdapter } from './openai.ts';
import { presetOf } from './presets.ts';
import type { Completion, TokenUsage, ToolSpec } from './types.ts';

type Stored = Omit<ProviderConfig, 'hasKey'>;
export type ProviderInput = Omit<Stored, 'id' | 'kind'> & { id?: string; apiKey?: string };
export const DEFAULT_AI: AiSettings = { activeProvider: null, dailyTokenLimit: null, maxSteps: 30 };

const adapterFor = (config: ProviderConfig) => (config.kind === 'anthropic' ? anthropicAdapter : openaiAdapter);
const secretName = (id: string) => `provider:${id}`;
const today = () => new Date().toLocaleDateString('en-CA'); // the person's own day, as YYYY-MM-DD

/** A key must not travel in the clear, so plain http is only for this computer. */
export function checkBaseUrl(input: string): string {
  let url: URL;
  try { url = new URL(input.trim()); } catch { throw new UserError('Enter the full address of the AI service, such as https://api.example.com/v1.'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new UserError('The address must start with https:// (http:// is only for this computer).');
  if (url.username || url.password || url.search || url.hash) throw new UserError('The address must not contain a password or query.');
  return url.href.replace(/\/+$/, '');
}

export class Providers {
  private readonly db: Db;
  private readonly settings: Settings;
  private readonly secrets: Secrets;
  constructor(db: Db, settings: Settings, secrets: Secrets) { this.db = db; this.settings = settings; this.secrets = secrets; }

  private stored() { return this.settings.get<Stored[]>('providers', []); }
  list(): ProviderConfig[] { return this.stored().map((p) => ({ ...p, hasKey: this.secrets.has(secretName(p.id)) })); }
  get ai(): AiSettings { return { ...DEFAULT_AI, ...this.settings.get<Partial<AiSettings>>('ai', {}) }; }
  setAi(change: Partial<AiSettings>) {
    if (change.activeProvider && !this.stored().some((p) => p.id === change.activeProvider)) throw new UserError('That AI provider is not set up.', 404, 'not_found');
    this.settings.set('ai', { ...this.ai, ...change });
  }

  save(input: ProviderInput): ProviderConfig {
    const { apiKey, ...rest } = input;
    const all = this.stored(), previous = all.find((p) => p.id === input.id);
    const id = previous?.id ?? crypto.randomUUID();
    const next: Stored = { ...rest, id, kind: presetOf(input.preset).kind, baseUrl: checkBaseUrl(input.baseUrl) };
    // A saved key belongs to the service it was typed for. It is never sent to a different address.
    if (previous && new URL(previous.baseUrl).origin !== new URL(next.baseUrl).origin) this.secrets.delete(secretName(id));
    if (apiKey?.trim()) this.secrets.set(secretName(id), apiKey.trim());
    this.settings.set('providers', previous ? all.map((p) => (p.id === id ? next : p)) : [...all, next]);
    if (!this.ai.activeProvider) this.setAi({ activeProvider: id });
    return { ...next, hasKey: this.secrets.has(secretName(id)) };
  }
  remove(id: string) {
    this.secrets.delete(secretName(id));
    this.settings.set('providers', this.stored().filter((p) => p.id !== id));
    if (this.ai.activeProvider === id) this.setAi({ activeProvider: this.stored()[0]?.id ?? null });
  }
  find(id: string): ProviderConfig {
    const config = this.list().find((p) => p.id === id);
    if (!config) throw new UserError('That AI provider is not set up.', 404, 'not_found');
    return config;
  }
  models(id: string) { const config = this.find(id); return adapterFor(config).models(config, this.secrets.get(secretName(id))); }

  active(): ProviderConfig {
    const id = this.ai.activeProvider;
    if (!id) throw new UserError('Connect an AI provider in Settings first.', 409, 'no_provider');
    const config = this.find(id);
    if (presetOf(config.preset).needsKey && !config.hasKey) throw new UserError(`Add your ${config.label} API key in Settings first.`, 409, 'no_provider');
    if (!config.model) throw new UserError(`Choose a model for ${config.label} in Settings first.`, 409, 'no_provider');
    return config;
  }

  /** The one door to every AI service: checks the daily limit, sends the request and records what it used. */
  async complete(config: ProviderConfig, request: { system: string; messages: ChatMessage[]; tools: ToolSpec[]; signal: AbortSignal; onText: (text: string) => void }): Promise<Completion & { costUsd: number | null }> {
    const limit = this.ai.dailyTokenLimit;
    if (limit !== null && this.todayTokens() >= limit) throw new UserError(`You reached the daily limit you set (${limit.toLocaleString('en')} tokens). Raise it in Settings, or continue tomorrow.`, 429, 'token_limit');
    const result = await adapterFor(config).complete({ ...request, config, apiKey: this.secrets.get(secretName(config.id)) });
    return { ...result, costUsd: this.record(config, result.usage) };
  }

  private record(config: ProviderConfig, usage: TokenUsage): number | null {
    const priced = config.priceInput !== null && config.priceOutput !== null;
    const cost = usage.costUsd ?? (priced ? (usage.inputTokens * config.priceInput! + usage.outputTokens * config.priceOutput!) / 1e6 : null);
    this.db.prepare('INSERT INTO usage (time, day, provider, model, input_tokens, output_tokens, cost_usd, estimated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(Date.now(), today(), config.label, config.model, usage.inputTokens, usage.outputTokens, cost, usage.estimated ? 1 : 0);
    return cost;
  }
  private todayTokens(): number {
    return (this.db.prepare('SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS n FROM usage WHERE day = ?').get(today()) as { n: number }).n;
  }
  usage(): UsageSummary {
    const rows = this.db.prepare(`SELECT day, provider, model, COUNT(*) AS requests, SUM(input_tokens) AS inputTokens, SUM(output_tokens) AS outputTokens,
      SUM(cost_usd) AS costUsd, MAX(estimated) AS estimated FROM usage GROUP BY day, provider, model ORDER BY day DESC LIMIT 60`).all() as unknown as (Omit<UsageSummary['rows'][number], 'estimated'> & { estimated: number })[];
    return { rows: rows.map((r) => ({ ...r, estimated: Boolean(r.estimated) })), todayTokens: this.todayTokens(), dailyTokenLimit: this.ai.dailyTokenLimit };
  }
}
