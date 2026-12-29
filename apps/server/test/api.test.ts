import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import type { TaskDef } from '@baobab/protocol';
import { liveSocket, providerFor, startApp } from './helpers.ts';
import { proofOf } from '../src/sign-in.ts';

test('the API is closed without the token, to other websites and to other host names', async (t) => {
  const a = await startApp(t);
  assert.equal((await fetch(`${a.url}/api/state`)).status, 401);
  assert.equal((await a.call('GET', '/api/state', undefined, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await a.call('GET', '/api/state', undefined, { Origin: a.url })).status, 200);
  const status = await new Promise((resolve) => http.get(`${a.url}/api/state`, { headers: { Host: 'evil.example', Authorization: `Bearer ${a.config.token}` } }, (r) => { r.resume(); resolve(r.statusCode); }));
  assert.equal(status, 403);
  for (let i = 0; i < 20; i++) await fetch(`${a.url}/api/state`, { headers: { Authorization: 'Bearer guess' } });
  assert.equal((await fetch(`${a.url}/api/state`, { headers: { Authorization: 'Bearer guess' } })).status, 429);
});

test('files: create, save, conflict, rename and delete', async (t) => {
  const a = await startApp(t), w = `/api/workspaces/${(await a.project({ 'a.txt': 'one' })).id}`;
  const { hash } = await a.ok('GET', `${w}/file?path=a.txt`);
  await a.ok('POST', `${w}/file`, { path: 'a.txt', content: 'two', expectedHash: hash });
  assert.equal((await a.call('POST', `${w}/file`, { path: 'a.txt', content: 'x', expectedHash: hash })).status, 409);
  await a.ok('POST', `${w}/rename`, { from: 'a.txt', to: 'docs/b.txt' });
  assert.deepEqual((await a.ok('GET', `${w}/files`)).map((f: { path: string }) => f.path), ['docs']);
  await a.ok('POST', `${w}/delete`, { path: 'docs' });
  assert.equal((await a.call('GET', `${w}/file?path=${encodeURIComponent('../../data/token')}`)).status, 403);
  assert.equal((await a.call('POST', '/api/workspaces/open', { path: a.config.dataDir })).status, 403);
});

test('every template is created, and its own tests pass', async (t) => {
  const a = await startApp(t);
  const { templates } = await a.ok('GET', '/api/state');
  for (const { id } of templates) {
    const w = await a.ok('POST', '/api/workspaces/create', { name: `Demo "${id}"`.replaceAll('"', ''), template: id });
    const { tasks } = (await a.ok('GET', `/api/workspaces/${w.id}/tasks`)) as { tasks: TaskDef[] };
    const tests = tasks.filter((x) => x.kind === 'test');
    if (id === 'node-api' || id === 'python') assert.equal(tests.length, 1, id);
    for (const x of tests) execFileSync(x.command, { cwd: w.path, shell: true, stdio: 'pipe' });
  }
  assert.equal((await a.call('POST', '/api/workspaces/create', { name: '../x', template: 'empty' })).status, 400);
  assert.equal((await a.call('POST', '/api/workspaces/create', { name: 'Demo empty', template: 'empty' })).status, 409);
});

test('git: stage, commit, discard, branch, push and pull', async (t) => {
  const a = await startApp(t), p = await a.project({ 'a.txt': 'one\n', 'b.txt': 'b\n' }), g = `/api/workspaces/${p.id}/git`;
  assert.equal((await a.ok('GET', g)).repo, false);
  await a.ok('POST', `${g}/init`);
  await a.ok('POST', `${g}/identity`, { name: 'Ama', email: 'ama@example.com' });
  let s = await a.ok('POST', `${g}/stage`, { paths: ['a.txt', 'b.txt'] });
  assert.equal(s.staged.length, 2);
  s = await a.ok('POST', `${g}/unstage`, { paths: ['b.txt'] });
  assert.deepEqual(s.unstaged, [{ path: 'b.txt', state: '?' }]);
  await a.ok('POST', `${g}/commit`, { message: 'First' });
  assert.equal((await a.call('POST', `${g}/commit`, { message: 'Nothing' })).status, 400);
  await fs.writeFile(path.join(p.path, 'a.txt'), 'two\n');
  assert.equal((await a.ok('GET', `${g}/original?path=a.txt&from=head`)).content, 'one\n');
  assert.equal((await a.ok('GET', `${g}/original?path=b.txt&from=head`)).content, '');
  s = await a.ok('POST', `${g}/discard`, { paths: ['a.txt', 'b.txt'] });
  assert.equal(s.unstaged.length, 0);
  // Git for Windows writes files with Windows line endings unless told otherwise.
  assert.equal((await fs.readFile(path.join(p.path, 'a.txt'), 'utf8')).replace('\r\n', '\n'), 'one\n');
  await a.ok('POST', `${g}/checkout`, { name: 'feature/x', create: true });
  assert.deepEqual(await a.ok('GET', `${g}/branches`), ['feature/x', 'main']);
  assert.equal((await a.call('POST', `${g}/push`)).body.error.code, 'no_remote');
  const bare = path.join(a.dir, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', bare]);
  execFileSync('git', ['remote', 'add', 'origin', bare], { cwd: p.path });
  s = await a.ok('POST', `${g}/push`);
  assert.deepEqual([s.upstream, s.ahead], ['origin/feature/x', 0]);
  await a.ok('POST', `${g}/pull`);
  assert.equal((await a.ok('GET', `${g}/log`))[0].subject, 'First');
});

test('a terminal runs commands and keeps its screen for a window that reconnects', async (t) => {
  const a = await startApp(t), p = await a.project(), live = await liveSocket(t, a);
  const { id } = await a.ok('POST', `/api/workspaces/${p.id}/terminals`, { cols: 80, rows: 24 });
  live.socket.send(JSON.stringify({ type: 'terminal-input', id, data: 'echo sum-$((40+2)); echo "[$BAOBAB_X]"\r' }));
  await live.until((m) => m.filter((x) => x.type === 'terminal-data').map((x) => x.data).join('').includes('sum-42'));
  assert.match((await a.ok('GET', `/api/workspaces/${p.id}/terminals`))[0].buffer, /sum-42/);
  await a.ok('DELETE', `/api/terminals/${id}`);
  await live.until((m) => m.some((x) => x.type === 'terminal-exit' && x.id === id));
});

test('the live connection refuses a wrong token', async (t) => {
  const a = await startApp(t);
  await assert.rejects(liveSocket(t, { ...a, config: { ...a.config, token: 'wrong' } }).then((l) => l.until(() => false, 300)), /Timed out/);
});

test('file changes made outside are announced', async (t) => {
  const a = await startApp(t), p = await a.project(), live = await liveSocket(t, a);
  live.socket.send(JSON.stringify({ type: 'watch', workspaceId: p.id }));
  await new Promise((r) => setTimeout(r, 400));
  await fs.writeFile(path.join(p.path, 'new.txt'), 'x');
  await live.until((m) => m.some((x) => x.type === 'fs' && x.paths.includes('new.txt')));
});

test('tasks report output, failure and stop', async (t) => {
  const a = await startApp(t), live = await liveSocket(t, a);
  const p = await a.project({ 'package.json': JSON.stringify({ scripts: { test: 'echo broken && exit 3', dev: 'sleep 60', 'bad;name': 'x' } }) });
  const w = `/api/workspaces/${p.id}/tasks`;
  const { tasks } = (await a.ok('GET', w)) as { tasks: TaskDef[] };
  assert.deepEqual(tasks.map((x) => x.command), ['npm install', 'npm run test', 'npm run dev']);
  await a.ok('POST', w, { taskId: tasks[1]!.id });
  await live.until((m) => m.some((x) => x.type === 'task' && x.run.status === 'failed'));
  const { runId } = await a.ok('POST', w, { taskId: tasks[2]!.id });
  await a.ok('DELETE', `/api/tasks/${runId}`);
  await live.until((m) => m.some((x) => x.type === 'task' && x.run.runId === runId && x.run.status === 'stopped'));
  const { runs } = await a.ok('GET', w);
  assert.match(runs[0].output, /broken/);
});

test('the preview serves the website and hides private files', async (t) => {
  const a = await startApp(t), p = await a.project({ 'index.html': '<h1>Hi</h1>', '.env': 'KEY=1', 'css/a.css': 'a{}' });
  const { port } = await a.ok('POST', `/api/workspaces/${p.id}/preview`);
  const get = (u: string) => fetch(`http://127.0.0.1:${port}${u}`);
  assert.equal(await (await get('/')).text(), '<h1>Hi</h1>');
  assert.equal((await get('/css/a.css')).headers.get('content-type'), 'text/css; charset=utf-8');
  for (const u of ['/.env', '/%2e%2e/x', '/..%2f..%2fdata%2ftoken', '/.git/config']) assert.equal((await get(u)).status, 404, u);
});

test('API keys are encrypted, never returned, and dropped when the address changes', async (t) => {
  const a = await startApp(t);
  const saved = await a.ok('POST', '/api/providers', providerFor('https://one.example/v1'));
  assert.equal(saved.hasKey, true);
  assert.ok(!JSON.stringify(await a.ok('GET', '/api/state')).includes('sk-test-secret'));
  const disk = Buffer.concat(await Promise.all((await fs.readdir(a.config.dataDir)).filter((f) => f.startsWith('baobab.db')).map((f) => fs.readFile(path.join(a.config.dataDir, f)))));
  assert.ok(!disk.includes('sk-test-secret'));
  const { apiKey: _, ...noKey } = providerFor('https://two.example/v1');
  assert.equal((await a.ok('POST', '/api/providers', { ...noKey, id: saved.id })).hasKey, false);
});

test('a sign-in code works once, and the server proves itself before it is given the token', async (t) => {
  const a = await startApp(t);
  assert.equal((await a.call('POST', '/api/sign-in-code', undefined, { Authorization: 'none' })).status, 401);
  const { code } = await a.ok('POST', '/api/sign-in-code'), use = (c: string) => a.call('POST', '/api/sign-in', undefined, { Authorization: '', 'X-Code': c });
  assert.equal((await use('wrong')).status, 401);
  assert.deepEqual(await use(code), { status: 200, body: { token: a.config.token } });
  assert.equal((await use(code)).status, 401);
  const { body } = await a.call('GET', '/api/hello?nonce=abc', undefined, { Authorization: '' });
  assert.equal(body.proof, proofOf(a.config.token, 'abc'));
  assert.equal((await a.call('POST', '/api/quit')).status, 409, 'started in a terminal, it is stopped there');
});
