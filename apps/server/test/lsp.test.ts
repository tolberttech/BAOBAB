import assert from 'node:assert/strict';
import { test } from 'node:test';
import WebSocket from 'ws';
import { languageSupport, messageReader } from '../src/lsp.ts';
import { startApp } from './helpers.ts';

test('messages are read whole, however the output is split', () => {
  const seen: string[] = [], read = messageReader((m) => seen.push(m));
  const body = '{"a":"é"}', wire = Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`.repeat(3));
  for (let i = 0; i < wire.length; i += 5) read(wire.subarray(i, i + 5));
  assert.deepEqual(seen, [body, body, body]);
});

const { server } = await languageSupport('python');
test('a Python language server reports a real error', { skip: server ? false : 'no Python language server is installed' }, async (t) => {
  const a = await startApp(t), p = await a.project({ 'm.py': '' });
  const socket = new WebSocket(`${a.url.replace('http', 'ws')}/api/workspaces/${p.id}/lsp/python`);
  t.after(() => socket.terminate());
  await new Promise((r) => socket.once('open', r));
  const send = (m: object) => socket.send(JSON.stringify({ jsonrpc: '2.0', ...m }));
  socket.send(JSON.stringify({ type: 'auth', token: a.config.token }));
  const uri = `file://${p.path}/m.py`;
  const found = new Promise<string>((resolve) => socket.on('message', (d) => {
    const m = JSON.parse(String(d));
    if (m.id === 1) { send({ method: 'initialized', params: {} }); send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'python', version: 1, text: 'x: int = "no"\n' } } }); }
    if (m.method === 'textDocument/publishDiagnostics' && m.params.diagnostics.length) resolve(m.params.diagnostics[0].message);
  }));
  send({ id: 1, method: 'initialize', params: { processId: null, rootUri: null, capabilities: {} } });
  assert.match(await found, /not assignable|incompatible/i);
});
