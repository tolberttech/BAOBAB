import type { ChatMessage } from '@baobab/protocol';

export const sizeOf = (messages: ChatMessage[]) => messages.reduce((n, m) => n + (m.role === 'user' ? m.content.length : m.role === 'assistant' ? Math.max(m.content.length + JSON.stringify(m.toolCalls).length, m.raw ? JSON.stringify(m.raw.content).length : 0) : m.results.reduce((k, r) => k + r.content.length, 0)), 0);

const GONE = '[Left out to save data. Read it again if you need it.]';

/**
 * Shortens a long conversation to about `target` characters. Old tool output and file texts go first, then the oldest
 * turns; the first request and the latest work stay. Provider wire data is dropped, because it is only valid with an
 * unedited history. It is done rarely and in one large step, so prompt caches stay useful in between.
 */
export function compact(messages: ChatMessage[], target: number, maxMessages: number): ChatMessage[] {
  const recent = messages.length - 6;
  let out = messages.map((m, i): ChatMessage => {
    if (m.role === 'user') return m;
    if (m.role === 'assistant') {
      const calls = i >= recent ? m.toolCalls : m.toolCalls.map((c) => ({ ...c, input: Object.fromEntries(Object.entries(c.input).map(([k, v]) => [k, typeof v === 'string' && v.length > 400 ? GONE : v])) }));
      return { role: 'assistant', content: m.content, toolCalls: calls };
    }
    return i >= recent ? m : { ...m, results: m.results.map((r) => ({ ...r, content: r.content.length > 400 ? GONE : r.content })) };
  });
  // A tool result must follow its call, so turns are cut only where an assistant message begins.
  while ((sizeOf(out) > target || out.length > maxMessages / 2) && out.length > 4) {
    const next = out.findIndex((m, i) => i > 1 && (m.role === 'assistant' || m.role === 'user'));
    if (next < 0 || next > out.length - 3) break;
    out = [out[0]!, ...out.slice(next)];
  }
  return out;
}

/** Gives a result to every tool call left without one by a crash or a stop, because providers refuse the history otherwise. */
export function repair(messages: ChatMessage[]): ChatMessage[] {
  const last = messages.at(-1);
  if (last?.role !== 'assistant' || !last.toolCalls.length) return messages;
  return [...messages, { role: 'tool', results: last.toolCalls.map((c) => ({ id: c.id, name: c.name, content: 'Interrupted. It may have been partly done: check before repeating it.', isError: true })) }];
}
