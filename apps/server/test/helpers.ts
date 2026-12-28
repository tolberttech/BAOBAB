import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import type { AgentEvent, ServerMessage, WorkspaceInfo } from '@baobab/protocol';
import WebSocket from 'ws';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';

const stacks = new WeakMap<TestContext, (() => unknown)[]>();
/** Cleans up in reverse order, so a folder is deleted after the server that uses it has stopped. */
export function cleanUp(t: TestContext, work: () => unknown) {
  const stack = stacks.get(t);
  if (stack) { stack.push(work); return; }
  const mine = [work];
  stacks.set(t, mine);
  t.after(async () => { for (const f of mine.reverse()) await f(); });
}
export async function tempDir(t: TestContext) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'baobab-test-')));
  cleanUp(t, () => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  return dir;
}

export async function startApp(t: TestContext) {
  const dir = await tempDir(t);
  const config = loadConfig({}, { dataDir: path.join(dir, 'data'), projectsDir: path.join(dir, 'projects'), port: 0, previewPort: 0 });
  const app = await createApp(config);
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  cleanUp(t, () => app.close());
  const call = async (method: string, route: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(url + route, { method, headers: { Authorization: `Bearer ${config.token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: (await res.json()) as any };
  };
  const ok = async (method: string, route: string, body?: unknown) => {
    const r = await call(method, route, body);
    if (r.status !== 200) throw new Error(`${method} ${route}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const project = async (files: Record<string, string> = {}): Promise<WorkspaceInfo> => {
    const root = path.join(dir, `p${Math.random().toString(36).slice(2)}`);
    await fs.mkdir(root);
    for (const [f, c] of Object.entries(files)) { await fs.mkdir(path.dirname(path.join(root, f)), { recursive: true }); await fs.writeFile(path.join(root, f), c); }
    return ok('POST', '/api/workspaces/open', { path: root });
  };
  return { dir, config, app, url, call, ok, project };
}
export type TestApp = Awaited<ReturnType<typeof startApp>>;

export async function liveSocket(t: TestContext, { url, config }: TestApp) {
  const socket = new WebSocket(`${url.replace('http', 'ws')}/api/live`);
  cleanUp(t, () => socket.terminate());
  const seen: ServerMessage[] = [];
  let wake = () => {};
  socket.on('message', (d) => { seen.push(JSON.parse(String(d))); wake(); });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  socket.send(JSON.stringify({ type: 'auth', token: config.token }));
  const until = async <T>(find: (messages: ServerMessage[]) => T | undefined | false, ms = 10_000): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) {
      const hit = find(seen);
      if (hit) return hit;
      if (Date.now() > end) throw new Error(`Timed out. Last messages: ${JSON.stringify(seen.slice(-5))}`);
      await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, 100); });
    }
  };
  await until((m) => m.some((x) => x.type === 'ready'));
  return { socket, seen, until, events: () => seen.filter((m) => m.type === 'agent').map((m) => m.event as AgentEvent) };
}

type Reply = { text?: string; tools?: { name: string; input: unknown }[]; finish?: string; status?: number; error?: unknown };
/** A stand-in for an OpenAI-style service. It streams each scripted reply in small pieces, as the real ones do. */
export async function fakeOpenAi(t: TestContext, replies: (Reply | ((body: any) => Reply))[]) {
  const requests: { body: any; headers: http.IncomingHttpHeaders }[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    if (req.url?.endsWith('/models')) { res.end(JSON.stringify({ data: [{ id: 'model-b' }, { id: 'model-a' }] })); return; }
    const body = JSON.parse(raw);
    requests.push({ body, headers: req.headers });
    const next = replies.shift();
    const reply = typeof next === 'function' ? next(body) : next ?? { status: 500, error: { message: 'no more scripted replies' } };
    if (reply.status) { res.writeHead(reply.status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: reply.error })); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    for (const piece of (reply.text ?? '').match(/[\s\S]{1,7}/g) ?? []) send({ choices: [{ delta: { content: piece } }] });
    for (const [index, tool] of (reply.tools ?? []).entries()) {
      const args = typeof tool.input === 'string' ? tool.input : JSON.stringify(tool.input);
      send({ choices: [{ delta: { tool_calls: [{ index, id: `call_${requests.length}_${index}`, function: { name: tool.name, arguments: '' } }] } }] });
      for (const piece of args.match(/[\s\S]{1,9}/g) ?? []) send({ choices: [{ delta: { tool_calls: [{ index, function: { arguments: piece } }] } }] });
    }
    send({ choices: [{ delta: {}, finish_reason: reply.finish ?? (reply.tools ? 'tool_calls' : 'stop') }] });
    send({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } });
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanUp(t, () => { server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, requests };
}

export const providerFor = (baseUrl: string, extra: object = {}) => ({ preset: 'custom', label: 'Test AI', baseUrl, model: 'model-a', toolStyle: 'native', maxOutputTokens: 4096, contextChars: 100_000, priceInput: 1, priceOutput: 10, apiKey: 'sk-test-secret', ...extra });
