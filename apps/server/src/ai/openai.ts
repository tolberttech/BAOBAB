/** Any service with an OpenAI-style /chat/completions endpoint: OpenAI, Grandpa AI, OpenRouter, Ollama and others. */
import type { ChatMessage, ToolCall } from '@baobab/protocol';
import { UserError } from '../errors.ts';
import { presetOf } from './presets.ts';
import { hideToolMarkup, parseToolText, toPlainMessages } from './text-tools.ts';
import { estimateTokens, invalidInput, type Adapter, type Completion, type CompletionRequest } from './types.ts';

interface WireToolCall { id: string; type: 'function'; function: { name: string; arguments: string } }
interface Chunk {
  choices?: { delta?: { content?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  error?: { message?: string };
}

const headers = (key: string | null) => ({ 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) });

async function providerError(response: Response, label: string): Promise<UserError & { retry?: boolean }> {
  const body = await response.text().catch(() => '');
  let detail = '', type = '';
  try { const e = JSON.parse(body).error; detail = typeof e === 'string' ? e : e?.message ?? ''; type = `${e?.type ?? ''} ${e?.code ?? ''}`; } catch { /* not JSON */ }
  const text = response.status === 401 ? `${label} did not accept the API key. Check it in Settings.` : `${label} answered with an error (${response.status}).`;
  const error: UserError & { retry?: boolean } = new UserError(detail ? `${text} It said: ${detail.slice(0, 500)}` : text, 502, 'provider_error');
  // A used-up allowance is not a passing problem, so asking again only wastes data.
  error.retry = (response.status === 429 && !/quota/i.test(type)) || response.status >= 500;
  return error;
}

/** Tries again after passing failures, but only before any of the answer has arrived. */
async function open(url: string, init: RequestInit, label: string, signal: AbortSignal): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    let failure: (UserError & { retry?: boolean }) | undefined, wait = attempt * attempt * 1000;
    try {
      const response = await fetch(url, { ...init, signal, redirect: 'error' });
      if (response.ok) return response;
      failure = await providerError(response, label);
      const after = Number(response.headers.get('retry-after'));
      if (after > 0) wait = Math.min(after, 30) * 1000;
    } catch (error) {
      signal.throwIfAborted();
      failure = Object.assign(new UserError(`${label} could not be reached. Check your connection${/localhost|127\.0\.0\.1/.test(url) ? ' and that the local AI server is running' : ''}. Your files and editor keep working offline.`, 502, 'offline'), { retry: true, cause: error });
    }
    if (!failure.retry || attempt >= 3) throw failure;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, wait);
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
    });
  }
}

async function* serverEvents(response: Response): AsyncGenerator<Chunk> {
  let buffer = '';
  const decoder = new TextDecoder();
  for await (const bytes of response.body!) {
    buffer += decoder.decode(bytes as Uint8Array, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop()!;
    for (const line of lines) {
      const data = /^data:\s?(.*)$/.exec(line)?.[1];
      if (!data || data === '[DONE]') continue;
      let chunk: Chunk;
      try { chunk = JSON.parse(data) as Chunk; } catch { continue; } // keep-alives and comments
      yield chunk;
    }
  }
}

function toWire(system: string, messages: ChatMessage[]): unknown[] {
  return [{ role: 'system', content: system }, ...messages.flatMap((m): unknown[] => {
    if (m.role === 'user') return [{ role: 'user', content: m.content }];
    if (m.role === 'tool') return m.results.map((r) => ({ role: 'tool', tool_call_id: r.id, content: r.content || '(no output)' }));
    if (m.raw?.kind === 'openai') return [m.raw.content];
    return [{ role: 'assistant', content: m.content || null, ...(m.toolCalls.length ? { tool_calls: m.toolCalls.map((c): WireToolCall => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input) } })) } : {}) }];
  })];
}

export const openaiAdapter: Adapter = {
  async complete({ config, apiKey, system, messages, tools, signal, onText }: CompletionRequest): Promise<Completion> {
    const preset = presetOf(config.preset);
    const native = config.toolStyle === 'native';
    const wire = native ? toWire(system, messages) : toPlainMessages(system, messages, tools, preset.limits?.messageChars);
    const body = JSON.stringify({
      model: config.model, messages: wire, stream: true,
      [preset.maxTokensField ?? 'max_tokens']: config.maxOutputTokens,
      ...(preset.streamUsage ? { stream_options: { include_usage: true } } : {}),
      ...(native && tools.length ? { tools: tools.map((t) => ({ type: 'function', function: t })) } : {}),
      ...preset.extraBody,
    });
    const response = await open(`${config.baseUrl}/chat/completions`, { method: 'POST', headers: headers(apiKey), body }, config.label, signal);

    const shown = native ? { push: onText, end() {} } : hideToolMarkup(onText);
    let text = '', finish: string | null = null, usage: Chunk['usage'];
    const partial: { id: string; name: string; args: string }[] = [];
    try {
      for await (const chunk of serverEvents(response)) {
        if (chunk.error) throw new UserError(`${config.label} stopped with an error: ${chunk.error.message ?? 'unknown'}`, 502, 'provider_error');
        usage = chunk.usage ?? usage;
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        if (choice.delta?.content) { text += choice.delta.content; shown.push(choice.delta.content); }
        for (const [i, part] of (choice.delta?.tool_calls ?? []).entries()) {
          const call = (partial[part.index ?? i] ??= { id: '', name: '', args: '' });
          call.id ||= part.id ?? '';
          call.name += part.function?.name ?? '';
          call.args += part.function?.arguments ?? '';
        }
        finish = choice.finish_reason ?? finish;
      }
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof UserError) throw error;
      throw new UserError(`The connection to ${config.label} dropped in the middle of an answer. Nothing half-finished was applied: send “continue” to go on.`, 502, 'offline');
    }
    if (!finish) throw new UserError(`${config.label} ended its answer early. Send “continue” to go on.`, 502, 'provider_error');
    shown.end();

    const cost = Number(response.headers.get('x-grandpa-request-cost-usd'));
    const counted = {
      inputTokens: usage?.prompt_tokens ?? estimateTokens(body),
      outputTokens: usage?.completion_tokens ?? estimateTokens(text + partial.map((p) => p?.args).join('')),
      estimated: usage?.prompt_tokens === undefined,
      ...(response.headers.has('x-grandpa-request-cost-usd') && Number.isFinite(cost) ? { costUsd: cost } : {}),
    };
    const refused = finish === 'content_filter';
    if (!native) {
      const read = parseToolText(text, tools);
      return {
        message: { role: 'assistant', content: read.text, toolCalls: read.calls },
        stop: refused ? 'refusal' : read.cutOff || finish === 'length' ? 'length' : read.calls.length ? 'tools' : 'end', usage: counted,
      };
    }
    const calls = partial.filter(Boolean).map((p, i) => ({ id: p.id || `call_${i}_${Date.now()}`, name: p.name, args: p.args || '{}' }));
    const toolCalls = calls.map(({ id, name, args }): ToolCall => {
      try { const input = JSON.parse(args); return { id, name, input: input && typeof input === 'object' ? input : invalidInput(args) }; } catch { return { id, name, input: invalidInput(args) }; }
    });
    const raw = { role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls.map((c): WireToolCall => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args } })) } : {}) };
    return {
      message: { role: 'assistant', content: text, toolCalls, raw: { kind: 'openai', content: raw } },
      stop: refused ? 'refusal' : finish === 'length' ? 'length' : calls.length ? 'tools' : 'end', usage: counted,
    };
  },

  async models(config, apiKey) {
    const response = await open(`${config.baseUrl}/models`, { headers: headers(apiKey) }, config.label, AbortSignal.timeout(20_000));
    const body = (await response.json()) as { data?: { id: string }[] };
    return (body.data ?? []).map((m) => m.id).sort();
  },
};
