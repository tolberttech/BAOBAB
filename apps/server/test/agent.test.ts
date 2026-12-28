import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { AgentEvent, ApprovalRequest } from '@baobab/protocol';
import { fakeOpenAi, liveSocket, providerFor, startApp } from './helpers.ts';

type Script = Parameters<typeof fakeOpenAi>[1];
async function setup(t: TestContext, replies: Script, files: Record<string, string> = {}, provider: object = {}) {
  const a = await startApp(t), ai = await fakeOpenAi(t, replies), live = await liveSocket(t, a), p = await a.project(files);
  await a.ok('POST', '/api/providers', providerFor(ai.url, provider));
  const w = `/api/workspaces/${p.id}`, { id } = await a.ok('POST', `${w}/conversations`), c = `${w}/conversations/${id}`;
  let ends = 0;
  return {
    a, ai, live, p, w, c,
    say: (text: string, extra: object = {}) => a.ok('POST', `${c}/messages`, { text, mode: 'agent', autoApproveEdits: true, ...extra }),
    ended: async () => { ends += 1; const n = ends; return live.until(() => live.events().filter((e) => e.type === 'run-end')[n - 1] as Extract<AgentEvent, { type: 'run-end' }> | undefined); },
    approval: (n = 0) => live.until(() => (live.events().filter((e) => e.type === 'approval')[n] as { request: ApprovalRequest } | undefined)?.request),
    answer: (r: ApprovalRequest, approved: boolean, remember = false) => a.ok('POST', `${c}/approvals/${r.id}`, { approved, remember }),
    file: (f: string) => fs.readFile(path.join(p.path, f), 'utf8'),
  };
}

test('Grandpa plans, edits, runs an approved command, finishes, and everything can be undone', async (t) => {
  const s = await setup(t, [
    { text: 'I will fix it.', tools: [{ name: 'set_plan', input: { steps: [{ title: 'Fix', status: 'in_progress' }] } }, { name: 'read_file', input: { path: 'sum.js' } }] },
    { tools: [{ name: 'edit_file', input: { path: 'sum.js', find: 'a - b', replace: 'a + b' } }, { name: 'write_file', input: { path: 'docs/n.md', content: 'new' } }] },
    { tools: [{ name: 'run_command', input: { command: 'node -e "console.log(6*7, process.env.MY_API_KEY)"', reason: 'Check' } }] },
    { text: 'Done.' },
  ], { 'sum.js': 'export const sum = (a, b) => a - b;\n' });
  process.env.MY_API_KEY = 'leak';
  t.after(() => { delete process.env.MY_API_KEY; });
  await s.say('Fix the sum');
  const request = await s.approval();
  assert.equal(request.command, 'node -e "console.log(6*7, process.env.MY_API_KEY)"');
  await s.answer(request, true);
  assert.equal((await s.ended()).status, 'done');

  assert.equal(await s.file('sum.js'), 'export const sum = (a, b) => a + b;\n');
  const last = s.ai.requests[3]!.body.messages.at(-1);
  assert.equal(last.role, 'tool');
  assert.match(last.content, /Exit code 0\.\n42 undefined/, 'the command ran, without the person’s keys');
  assert.equal(s.ai.requests[0]!.headers.authorization, 'Bearer sk-test-secret');

  const view = await s.a.ok('GET', s.c);
  assert.equal(view.conversation.title, 'Fix the sum');
  assert.deepEqual(view.plan, [{ title: 'Fix', status: 'in_progress' }]);
  assert.deepEqual(view.changes.map((x: any) => [x.path, x.kind]), [['sum.js', 'modified'], ['docs/n.md', 'created']]);
  await s.a.ok('POST', `${s.c}/undo`, { changes: view.changes });
  assert.match(await s.file('sum.js'), /a - b/);
  await assert.rejects(s.file('docs/n.md'));

  const audit = await s.a.ok('GET', `${s.w}/audit`);
  assert.ok(audit.some((e: any) => e.action === 'run_command' && e.outcome === 'approved by person'));
  assert.ok(audit.some((e: any) => e.action === 'run_command' && /^done \((in the|without a) sandbox\)$/.test(e.outcome)), 'the list says where it ran');
  const usage = await s.a.ok('GET', '/api/usage');
  assert.deepEqual([usage.rows[0].requests, usage.todayTokens], [4, 480]);
  assert.ok(Math.abs(usage.rows[0].costUsd - (400 * 1 + 80 * 10) / 1e6) < 1e-9);
});

test('a refused command does not run, and Grandpa is told', async (t) => {
  const s = await setup(t, [{ tools: [{ name: 'run_command', input: { command: 'touch made.txt', reason: 'x' } }] }, { text: 'Understood.' }]);
  await s.say('go');
  await s.answer(await s.approval(), false);
  await s.ended();
  await assert.rejects(s.file('made.txt'));
  assert.match(s.ai.requests[1]!.body.messages.at(-1).content, /refused/);
});

const script = "const f=require('fs');f.writeFileSync('a.txt','B');f.rmSync('run.sh');f.mkdirSync('d');f.writeFileSync('d/n.txt','n')";
test('what a command changed can be undone, also when it is stopped half way', async (t) => {
  const s = await setup(t, [{ tools: [{ name: 'run_command', input: { command: `node -e "${script};setTimeout(()=>{},60000)"`, reason: 'x' } }] }], { 'a.txt': 'A', 'run.sh': '#!/bin/sh\n' });
  await fs.chmod(path.join(s.p.path, 'run.sh'), 0o755);
  await s.say('go');
  await s.answer(await s.approval(), true);
  for (let i = 0; i < 100 && !(await s.file('d/n.txt').catch(() => '')); i++) await new Promise((r) => { setTimeout(r, 50); });
  await s.a.ok('POST', `${s.c}/stop`);
  assert.equal((await s.ended()).status, 'stopped');
  const { changes } = await s.a.ok('GET', s.c);
  assert.deepEqual(changes.map((x: any) => `${x.kind} ${x.path}`).sort(), ['created d/n.txt', 'deleted run.sh', 'modified a.txt']);
  await s.a.ok('POST', `${s.c}/undo`, { changes });
  assert.equal(await s.file('a.txt'), 'A');
  assert.equal(await s.file('run.sh'), '#!/bin/sh\n');
  if (process.platform !== 'win32') assert.equal((await fs.stat(path.join(s.p.path, 'run.sh'))).mode & 0o777, 0o755, 'it can still be run');
  await assert.rejects(s.file('d/n.txt'));
});

test('harmless commands run unasked only when the person chose that, and the sandbox is on', async (t) => {
  const call = (command: string, access?: string) => ({ tools: [{ name: 'run_command', input: { command, reason: 'x', ...(access ? { access } : {}) } }] });
  const s = await setup(t, [call('echo quiet > made.txt'), call('echo x', 'computer'), { text: 'ok' }], { 'a.txt': 'A' });
  const { sandbox } = await s.a.ok('GET', '/api/state');
  await s.say('go', { autoRun: true });
  const first = await s.approval();
  if (sandbox.on) {
    assert.equal(first.access, 'computer', 'the first command did not ask, leaving the sandbox does');
    assert.match(await s.file('made.txt'), /quiet/);
  } else assert.equal(first.command, 'echo quiet > made.txt');
  await s.answer(first, false);
  if (!sandbox.on) await s.answer(await s.approval(1), false);
  await s.ended();
});

test('ask mode only reads, whatever the model tries', async (t) => {
  const s = await setup(t, [{ tools: [{ name: 'write_file', input: { path: 'a', content: 'x' } }] }, { text: 'I may not.' }]);
  await s.say('explain', { mode: 'ask' });
  await s.ended();
  await assert.rejects(s.file('a'));
});

test('broken tool input is sent back to the model instead of being run', async (t) => {
  const s = await setup(t, [
    { tools: [{ name: 'write_file', input: '{"path":"a","content":"half' }, { name: 'write_file', input: { path: 'b' } }, { name: 'format_disk', input: {} }, { name: 'read_file', input: { path: '../../etc/passwd' } }] },
    { text: 'ok' },
  ]);
  await s.say('go');
  assert.equal((await s.ended()).status, 'done');
  const results = s.ai.requests[1]!.body.messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
  assert.match(results[0], /not right/); assert.match(results[1], /content/); assert.match(results[2], /no tool "format_disk"/); assert.match(results[3], /outside the project/);
  assert.deepEqual(await fs.readdir(s.p.path), []);
});

test('an answer cut off by its length runs nothing and is retried smaller', async (t) => {
  const s = await setup(t, [{ tools: [{ name: 'write_file', input: { path: 'a', content: 'cut' } }], finish: 'length' }, { text: 'ok' }]);
  await s.say('go');
  assert.equal((await s.ended()).status, 'done');
  await assert.rejects(s.file('a'));
  assert.match(s.ai.requests[1]!.body.messages.at(-1).content, /cut off/);
});

test('stop ends a run that is waiting, and the conversation can go on', async (t) => {
  const s = await setup(t, [{ tools: [{ name: 'run_command', input: { command: 'ls', reason: 'x' } }] }, { text: 'Back.' }]);
  await s.say('go');
  await s.approval();
  assert.equal((await s.a.call('POST', `${s.c}/messages`, { text: 'x', mode: 'ask', autoApproveEdits: true })).status, 409);
  await s.a.ok('POST', `${s.c}/stop`);
  assert.equal((await s.ended()).status, 'stopped');
  await s.say('continue');
  assert.equal((await s.ended()).status, 'done');
  const sent = s.ai.requests[1]!.body.messages, call = sent.find((m: any) => m.tool_calls);
  assert.ok(sent.some((m: any) => m.role === 'tool' && m.tool_call_id === call.tool_calls[0].id), 'every call has a result');
});

test('undo refuses to throw away a newer change', async (t) => {
  const s = await setup(t, [{ tools: [{ name: 'write_file', input: { path: 'a', content: 'grandpa' } }] }, { text: 'ok' }], { a: 'old' });
  await s.say('go');
  await s.ended();
  await fs.writeFile(path.join(s.p.path, 'a'), 'mine');
  const { changes } = await s.a.ok('GET', s.c);
  assert.equal((await s.a.call('POST', `${s.c}/undo`, { changes })).status, 409);
  assert.equal(await s.file('a'), 'mine');
  await s.a.ok('POST', `${s.c}/undo`, { changes, force: true });
  assert.equal(await s.file('a'), 'old');
});

test('a specialist works with fewer tools and reports back', async (t) => {
  const s = await setup(t, [
    { tools: [{ name: 'delegate', input: { role: 'security', task: 'Review a.js' } }] },
    (body) => { assert.ok(!body.tools.some((x: any) => x.function.name === 'write_file')); return { tools: [{ name: 'write_file', input: { path: 'a.js', content: 'x' } }] }; },
    { text: 'Report: line 1 is unsafe.' },
    { text: 'The reviewer found one problem.' },
  ], { 'a.js': 'eval(x)' });
  await s.say('review');
  assert.equal((await s.ended()).status, 'done');
  assert.equal(await s.file('a.js'), 'eval(x)');
  assert.match(s.ai.requests[3]!.body.messages.at(-1).content, /line 1 is unsafe/);
  assert.equal((await s.a.ok('GET', s.c)).messages.length, 4, 'the specialist’s own steps stay out of the main conversation');
});

test('the daily token limit and the step limit stop a run', async (t) => {
  const again = { tools: [{ name: 'list_files', input: {} }] };
  const s = await setup(t, Array.from({ length: 30 }, () => again));
  await s.a.ok('POST', '/api/ai', { maxSteps: 3 });
  await s.say('go');
  assert.equal((await s.ended()).status, 'step-limit');
  await s.a.ok('POST', '/api/ai', { maxSteps: 30, dailyTokenLimit: 1000 });
  await s.say('go');
  assert.equal((await s.ended()).status, 'token-limit');
});

test('a used-up allowance is reported at once; a passing failure is tried again', async (t) => {
  const s = await setup(t, [{ status: 429, error: { message: 'No credit left', type: 'insufficient_quota' } }, { status: 503, error: { message: 'busy' } }, { text: 'ok' }]);
  await s.say('go');
  const end = await s.ended();
  assert.match(end.error!, /No credit left/);
  assert.equal(s.ai.requests.length, 1);
  await s.say('go');
  assert.equal((await s.ended()).status, 'done');
});

test('the Grandpa AI preset: tools as text, code mode, and the service’s limits', async (t) => {
  const s = await setup(t, [
    { text: 'Writing it.\n<tool name="write_file">\n<arg name="path">hello.py</arg>\n<arg name="content">\nprint("hi")\n</arg>\n</tool>' },
    (body) => {
      assert.deepEqual(body.messages.map((m: any) => m.role), ['system', 'user', 'assistant', 'user']);
      assert.ok(body.messages.every((m: any) => typeof m.content === 'string' && m.content.length <= 32_000));
      return { text: 'Done.' };
    },
  ], {}, { preset: 'grandpa', toolStyle: 'text', model: 'grandpa-ai', maxOutputTokens: 8192, contextChars: 88_000 });
  await s.say('hello');
  assert.equal((await s.ended()).status, 'done');
  assert.equal(await s.file('hello.py'), 'print("hi")\n');
  const { body } = s.ai.requests[0]!;
  assert.deepEqual([body.grandpa, body.model, body.max_tokens, body.tools], [{ mode: 'code' }, 'grandpa-ai', 8192, undefined]);
  const streamed = s.live.events().filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).join('');
  assert.ok(!streamed.includes('<tool'));
});

test('Claude: the Messages API, with its own blocks returned unchanged', async (t) => {
  const thinking = { type: 'thinking', thinking: '', signature: 'sig-123' };
  const turns = [
    { blocks: [thinking, { type: 'tool_use', id: 'toolu_1', name: 'write_file', input: { path: 'c.txt', content: 'from claude' } }], stop: 'tool_use' },
    { blocks: [{ type: 'text', text: 'Done.' }], stop: 'end_turn' },
  ];
  const bodies: any[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    assert.equal(req.url, '/v1/messages'); assert.equal(req.headers.authorization, 'Bearer sk-test-secret');
    bodies.push(JSON.parse(raw));
    const { blocks, stop } = turns[bodies.length - 1]!;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, cache_read_input_tokens: 90, cache_creation_input_tokens: 5, output_tokens: 1 } } });
    blocks.forEach((b: any, index) => {
      send('content_block_start', { index, content_block: b.type === 'tool_use' ? { ...b, input: {} } : b.type === 'text' ? { type: 'text', text: '' } : { ...b, signature: '' } });
      send('content_block_delta', { index, delta: b.type === 'tool_use' ? { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } : b.type === 'text' ? { type: 'text_delta', text: b.text } : { type: 'signature_delta', signature: b.signature } });
      send('content_block_stop', { index });
    });
    send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 20 } });
    send('message_stop', {});
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const s = await setup(t, [], {}, { preset: 'anthropic', baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}` });
  await s.say('go');
  const end = await s.ended();
  assert.equal(end.status, 'done', end.error);
  assert.equal(await s.file('c.txt'), 'from claude');
  assert.deepEqual(bodies[1].messages[1].content, turns[0]!.blocks);
  assert.deepEqual(bodies[1].messages[2].content[0].tool_use_id, 'toolu_1');
  assert.deepEqual([bodies[0].system, bodies[0].tools], [bodies[1].system, bodies[1].tools], 'prompt and tools stay the same, so caching works');
  assert.equal((await s.a.ok('GET', '/api/usage')).todayTokens, 240);
});
