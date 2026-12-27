/**
 * Tool use for models whose API has no tool calling (the Grandpa AI API, small local models). Tools are described in
 * the prompt, and calls are read from the reply. Values are plain text between tags rather than JSON, because models
 * write whole files far more reliably that way.
 */
import crypto from 'node:crypto';
import type { ChatMessage, ToolCall } from '@baobab/protocol';
import type { ToolSpec } from './types.ts';

export function describeTools(tools: ToolSpec[]): string {
  if (!tools.length) return '';
  const list = tools.map((t) => {
    const args = Object.entries(t.parameters.properties ?? {}).map(([name, p]) => `  - ${name} (${p.type ?? 'json'}${t.parameters.required?.includes(name) ? ', required' : ''})${(p as { description?: string }).description ? `: ${(p as { description?: string }).description}` : ''}`);
    return `${t.name}: ${t.description}\n${args.join('\n')}`;
  }).join('\n\n');
  return `TOOLS
You act on the project only through these tools. To use one, write it exactly like this, outside any code fence:

<tool name="write_file">
<arg name="path">src/hello.js</arg>
<arg name="content">
console.log('hello');
</arg>
</tool>

Rules: write values as they are, with no escaping. Values that are not text are written as JSON. You may use several tools in one reply; then stop, and their results arrive in the next message. Never write a result yourself. When the work is finished, reply without any tool.

${list}`;
}

const OPEN = /<tool name="([\w-]+)">/g;

/** Reads the tool calls out of a reply. `cutOff` means the last call never ended, so it must not run. */
export function parseToolText(reply: string, tools: ToolSpec[]): { text: string; calls: ToolCall[]; cutOff: boolean } {
  const calls: ToolCall[] = [];
  let text = '', at = 0, cutOff = false;
  for (;;) {
    OPEN.lastIndex = at;
    const open = OPEN.exec(reply);
    if (!open) { text += reply.slice(at); break; }
    text += reply.slice(at, open.index);
    const spec = tools.find((t) => t.name === open[1]);
    const input: Record<string, unknown> = {};
    let pos = OPEN.lastIndex, closed = false;
    for (;;) {
      const rest = reply.slice(pos);
      const end = /^\s*<\/tool>/.exec(rest);
      if (end) { pos += end[0].length; closed = true; break; }
      const arg = /^\s*<arg name="([\w-]+)">/.exec(rest);
      if (!arg) break;
      // The value ends at a </arg> that is followed by another argument or by the end of the call. A </arg> inside a
      // file's own text is therefore kept.
      const body = rest.slice(arg[0].length);
      const stop = /<\/arg>(?=\s*(?:<arg name="|<\/tool>))/.exec(body);
      if (!stop) break;
      input[arg[1]!] = coerce(body.slice(0, stop.index), spec?.parameters.properties?.[arg[1]!]?.type);
      pos += arg[0].length + stop.index + stop[0].length;
    }
    if (!closed) { cutOff = true; break; }
    calls.push({ id: `call_${crypto.randomUUID()}`, name: open[1]!, input });
    at = pos;
  }
  return { text: text.trim(), calls, cutOff };
}

function coerce(raw: string, type: string | undefined): unknown {
  if (type === 'string') return raw.startsWith('\n') ? raw.replace(/^\n/, '').replace(/\n[ \t]*$/, '\n') : raw;
  try { return JSON.parse(raw); } catch { return raw; }
}

export function renderCall(call: ToolCall): string {
  const args = Object.entries(call.input).map(([name, value]) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return `<arg name="${name}">${text.includes('\n') ? `\n${text}${text.endsWith('\n') ? '' : '\n'}` : text}</arg>`;
  });
  return `<tool name="${call.name}">\n${args.join('\n')}\n</tool>`;
}

const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, Math.floor(max * 0.7))}\n… shortened …\n${text.slice(-Math.floor(max * 0.25))}`);

/** The conversation as plain system, user and assistant text, within a per-message size limit. */
export function toPlainMessages(system: string, messages: ChatMessage[], tools: ToolSpec[], maxChars = Infinity): { role: 'system' | 'user' | 'assistant'; content: string }[] {
  const out: { role: 'system' | 'user' | 'assistant'; content: string }[] = [{ role: 'system', content: [system, describeTools(tools)].filter(Boolean).join('\n\n') }];
  for (const m of messages) {
    const role = m.role === 'assistant' ? 'assistant' as const : 'user' as const;
    const content = m.role === 'user' ? m.content
      : m.role === 'assistant' ? [m.content, ...m.toolCalls.map(renderCall)].filter(Boolean).join('\n\n') || '(no reply)'
        : m.results.map((r) => `RESULT of ${r.name}${r.isError ? ' (it failed)' : ''}:\n${clip(r.content, (maxChars - 500) / m.results.length - 60)}`).join('\n\n');
    const last = out[out.length - 1]!;
    if (last.role === role) last.content += `\n\n${content}`; else out.push({ role, content });
  }
  return out.map((m) => ({ ...m, content: clip(m.content, maxChars) }));
}

/** Passes streamed text on, but holds back tool markup so people never see it. */
export function hideToolMarkup(emit: (text: string) => void) {
  const marker = '<tool name="';
  let pending = '', hidden = false;
  return {
    push(chunk: string) {
      if (hidden) return;
      pending += chunk;
      const at = pending.indexOf(marker);
      if (at >= 0) { if (at) emit(pending.slice(0, at)); hidden = true; return; }
      let keep = 0;
      for (let n = Math.min(marker.length - 1, pending.length); n > 0; n--) if (marker.startsWith(pending.slice(-n))) { keep = n; break; }
      const ready = pending.slice(0, pending.length - keep);
      pending = pending.slice(pending.length - keep);
      if (ready) emit(ready);
    },
    end() { if (!hidden && pending) emit(pending); },
  };
}
