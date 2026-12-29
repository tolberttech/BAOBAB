/**
 * Uses an installed Baobab Studio as a person would, to see that the package has everything.
 *   node scripts/try-installed.mjs <starter> [command that starts it, with {ENV} where the settings go...]
 */
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [starter, ...custom] = process.argv.slice(2);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baobab-try-')), settings = { BAOBAB_DATA_DIR: path.join(dir, 'data'), BAOBAB_PROJECTS_DIR: path.join(dir, 'projects'), BAOBAB_PORT: '4970', BAOBAB_NO_BROWSER: '1' };
const env = { ...process.env, ...settings }, running = path.join(settings.BAOBAB_DATA_DIR, 'running.json');
const command = custom.length ? custom.flatMap((a) => (a === '{ENV}' ? Object.entries(settings).flatMap(([k, v]) => ['--env', `${k}=${v}`]) : [a])) : [starter];
const start = () => { const r = spawnSync(command[0], command.slice(1), { env, stdio: 'ignore', timeout: 30_000 }); if (r.error && r.error.code !== 'ETIMEDOUT') throw r.error; };
const until = async (what, check, seconds = 40) => { for (let i = 0; i < seconds * 5; i++) { const x = await check(); if (x) return x; await new Promise((r) => { setTimeout(r, 200); }); } throw new Error(`Waited too long: ${what}`); };
const read = () => { try { return JSON.parse(fs.readFileSync(running, 'utf8')); } catch { return null; } };

try {
  // On Linux the starter stays until the program ends, so it is put in the background.
  if (process.platform === 'linux') command.splice(0, command.length, 'sh', '-c', `"${starter}" >/dev/null 2>&1 &`);
  start();
  const { port, pid } = await until('start', read), url = `http://localhost:${port}`, token = fs.readFileSync(path.join(settings.BAOBAB_DATA_DIR, 'token'), 'utf8');
  const call = async (method, route, body) => { const r = await fetch(url + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }); const x = await r.json(); assert.equal(r.status, 200, `${route}: ${JSON.stringify(x)}`); return x; };
  assert.match(await (await fetch(url)).text(), /<div id="root">/, 'the interface is there');
  const state = await call('GET', '/api/state');
  assert.equal(state.canQuit, true);
  console.log('sandbox:', JSON.stringify(state.sandbox));
  const project = await call('POST', '/api/workspaces/create', { name: 'try', template: 'react' }), w = `/api/workspaces/${project.id}`;
  const { files } = await call('GET', `${w}/all-files`);
  assert.ok(files.length, 'a template makes files');
  assert.ok((await call('POST', `${w}/search`, { query: 'try' })).matches.length, 'search works');

  // A terminal, with the Node and npm that come along.
  const terminal = await call('POST', `${w}/terminals`, { cols: 200, rows: 30 }), marker = path.join(project.path, 'from-terminal.txt');
  const socket = new WebSocket(`${url.replace('http', 'ws')}/api/live`);
  let seen = '';
  socket.onmessage = (m) => { const x = JSON.parse(m.data); if (x.type === 'terminal-data') seen += x.data; if (x.type === 'ready') socket.send(JSON.stringify({ type: 'terminal-input', id: terminal.id, data: 'npm --version > from-terminal.txt\r' })); };
  socket.onopen = () => socket.send(JSON.stringify({ type: 'auth', token }));
  await until(`the terminal answers. It showed: ${seen}`, () => fs.existsSync(marker) && fs.statSync(marker).size > 3).catch((e) => { throw new Error(`${e.message}\n${seen}`); });
  socket.close();

  start(); // a second click must not start a second copy
  await new Promise((r) => { setTimeout(r, 2500); });
  assert.deepEqual(read(), { port, pid }, 'still one copy');
  await assert.rejects(fetch(`http://localhost:${port + 10}`), 'nothing on the next port');

  const quit = spawnSync(starter, ['--quit'], { env, timeout: 30_000 });
  assert.equal(quit.status, 0);
  assert.equal(read(), null);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, 'the program is really gone');
  await assert.rejects(fetch(url), 'it has stopped');
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  console.log('The installed program works.');
} catch (error) {
  for (const f of ['baobab.log', 'problem.txt']) { const file = path.join(settings.BAOBAB_DATA_DIR, f); if (fs.existsSync(file)) console.error(`--- ${f}\n${fs.readFileSync(file, 'utf8')}`); }
  spawnSync(starter, ['--quit'], { env, timeout: 30_000 });
  throw error;
}
