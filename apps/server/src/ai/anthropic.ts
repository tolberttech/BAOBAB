import Anthropic from '@anthropic-ai/sdk';
import type { ChatMessage, ProviderConfig } from '@baobab/protocol';
import { UserError } from '../errors.ts';
import type { Adapter, Completion } from './types.ts';

const client = (config: ProviderConfig, apiKey: string | null) => new Anthropic({ apiKey: apiKey ?? '', authToken: null, baseURL: config.baseUrl });

function toWire(messages: ChatMessage[]): Anthropic.MessageParam[] {
  return messages.map((m): Anthropic.MessageParam => {
    if (m.role === 'user') return { role: 'user', content: m.content };
    if (m.role === 'tool') return { role: 'user', content: m.results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.content || '(no output)', is_error: r.isError ?? false })) };
    // Claude's own blocks (thinking included) go back exactly as they came.
    if (m.raw?.kind === 'anthropic') return { role: 'assistant', content: m.raw.content as Anthropic.ContentBlockParam[] };
    const content: Anthropic.ContentBlockParam[] = [
      ...(m.content ? [{ type: 'text' as const, text: m.content }] : []),
      ...m.toolCalls.map((c) => ({ type: 'tool_use' as const, id: c.id, name: c.name, input: c.input })),
    ];
    return { role: 'assistant', content: content.length ? content : [{ type: 'text', text: '(no reply)' }] };
  });
}

function explain(error: unknown, label: string): unknown {
  if (error instanceof Anthropic.APIUserAbortError) return error;
  if (error instanceof Anthropic.AuthenticationError) return new UserError(`${label} did not accept the API key. Check it in Settings.`, 502, 'provider_error');
  if (error instanceof Anthropic.RateLimitError) return new UserError(`${label} is limiting requests just now. Wait a little and send “continue”.`, 502, 'provider_error');
  if (error instanceof Anthropic.APIConnectionError) return new UserError(`${label} could not be reached. Check your connection. Your files and editor keep working offline.`, 502, 'offline');
  if (error instanceof Anthropic.APIError) return new UserError(`${label} answered with an error (${error.status ?? 'stream'}). It said: ${error.message.slice(0, 500)}`, 502, 'provider_error');
  return error;
}

export const anthropicAdapter: Adapter = {
  async complete({ config, apiKey, system, messages, tools, signal, onText }): Promise<Completion> {
    // Tool input streams as it is written. The API then leaves validation to us: the agent checks every input.
    const official = new URL(config.baseUrl).hostname === 'api.anthropic.com';
    const params: Anthropic.MessageStreamParams = {
      model: config.model, max_tokens: config.maxOutputTokens, system, messages: toWire(messages),
      tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters, ...(official ? { eager_input_streaming: true } : {}) })),
      cache_control: { type: 'ephemeral' },
    };
    let message: Anthropic.Message;
    for (let attempt = 1; ; attempt++) {
      try {
        const stream = client(config, apiKey).messages.stream(params, { signal });
        stream.on('text', onText);
        message = await stream.finalMessage();
        break;
      } catch (error) {
        signal.throwIfAborted();
        // The SDK retries API errors itself. What is left is tool input it could not parse, or a dropped stream.
        if (error instanceof Anthropic.APIError || attempt >= 3) throw explain(error, config.label);
      }
    }
    const text = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    const toolCalls = message.content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: b.input as Record<string, unknown> }));
    const { usage } = message;
    return {
      message: { role: 'assistant', content: text, toolCalls, raw: { kind: 'anthropic', content: message.content } },
      stop: message.stop_reason === 'tool_use' ? 'tools' : message.stop_reason === 'refusal' ? 'refusal' : message.stop_reason === 'end_turn' || message.stop_reason === 'stop_sequence' ? 'end' : 'length',
      usage: { inputTokens: usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0), outputTokens: usage.output_tokens, estimated: false },
    };
  },
  async models(config, apiKey) {
    const ids: string[] = [];
    try { for await (const model of client(config, apiKey).models.list({ limit: 100 })) ids.push(model.id); } catch (error) { throw explain(error, config.label); }
    return ids;
  },
};
