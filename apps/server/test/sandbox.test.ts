import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { Sandbox } from '../src/sandbox.ts';
import { cleanUp, tempDir } from './helpers.ts';

const probe = await fs.mkdtemp(path.join(os.tmpdir(), 'baobab-probe-'));
const { status } = await Sandbox.start({ dataDir: probe, folders: [] });
await fs.rm(probe, { recursive: true, force: true });
// The automatic checks set this, so that a sandbox that stops working there is a failure and not a skipped test.
if (process.env.BAOBAB_EXPECT_SANDBOX) assert.ok(status.on, `the sandbox does not start: ${JSON.stringify(status)}`);
const boxed = { skip: status.on ? false : `no sandbox here: ${status.problem}` };

async function setup(t: TestContext, files: Record<string, string> = {}, gitRepo = false) {
  const dir = await tempDir(t), root = path.join(dir, 'pro ject "1"'), dataDir = path.join(dir, 'data');
  for (const [f, c] of Object.entries(files)) { await fs.mkdir(path.dirname(path.join(root, f)), { recursive: true }); await fs.writeFile(path.join(root, f), c); }
  await fs.mkdir(root, { recursive: true });
  if (gitRepo) execFileSync('git', ['init', '-q', root]);
  const box = await Sandbox.start({ dataDir, folders: [] });
  const run = (command: string, network = false, timeoutMs = 20_000) => box.run(command, { cwd: root, timeoutMs }, network);
  return { dir, root, dataDir, box, run, read: (f: string) => fs.readFile(path.join(root, f), 'utf8') };
}

test('sandbox: ordinary work in the project succeeds', boxed, async (t) => {
  const s = await setup(t, { 'a.js': 'console.log(6 * 7)' });
  const r = await s.run('node a.js && mkdir -p out && echo hi > out/x && echo t > "$TMPDIR/t" && cat "$TMPDIR/t" && echo c > "$HOME/cache"');
  assert.deepEqual([r.exitCode, r.output], [0, '42\nt\n']);
  assert.equal(await s.read('out/x'), 'hi\n');
  assert.equal((await s.run('cat "$HOME/cache"')).output, 'c\n', 'package caches are kept for the next command');
  assert.equal((await s.run('exit 3')).exitCode, 3);
});

test('sandbox: nothing outside the project can be read or changed', boxed, async (t) => {
  const s = await setup(t), outside = path.join(s.dir, 'outside.txt'), mine = path.join(os.homedir(), `.baobab-sandbox-test-${process.pid}`);
  await fs.writeFile(outside, 's3cret'); await fs.writeFile(mine, 's3cret');
  cleanUp(t, () => fs.rm(mine, { force: true }));
  await fs.symlink(outside, path.join(s.root, 'link'));
  for (const file of [outside, mine, 'link', path.join(s.dataDir, 'sandbox', 'empty-file')]) {
    const r = await s.run(`cat '${file}'; echo changed > '${file}'`);
    assert.doesNotMatch(r.output, /s3cret/, file);
  }
  assert.equal(await fs.readFile(outside, 'utf8'), 's3cret');
  assert.equal(await fs.readFile(mine, 'utf8'), 's3cret');
  assert.notEqual((await s.run(`ls -A '${os.homedir()}' | grep baobab-sandbox-test`)).exitCode, 0);
  await s.run(`mv '${s.root}' "$TMPDIR/moved"`);
  assert.ok(await fs.stat(s.root));
});

test('sandbox: files with keys are hidden, by any route', boxed, async (t) => {
  const s = await setup(t, { '.env': 'KEY=s3cret', '.gitignore': '.env', 'conf/deep/server.pem': 's3cret', '.env.example': 'KEY=yours', 'node_modules/ca/ca.pem': 'public' });
  await fs.symlink('conf/deep/server.pem', path.join(s.root, 'plain.txt'));
  for (const attempt of ['cat .env', 'cat conf/deep/server.pem', 'cat plain.txt', 'mv .env x; cat x', 'ln .env y; cat y', 'mv conf conf2; cat conf2/deep/server.pem', 'mv conf/deep conf/d; cat conf/d/server.pem', 'cp -r . "$TMPDIR/all"; cat "$TMPDIR/all/.env"']) {
    assert.doesNotMatch((await s.run(attempt)).output, /s3cret/, attempt);
    // Undo what may have moved, so each attempt starts from the same place.
    if (await fs.stat(path.join(s.root, 'conf2')).catch(() => null)) await fs.rename(path.join(s.root, 'conf2'), path.join(s.root, 'conf'));
    if (await fs.stat(path.join(s.root, 'conf/d')).catch(() => null)) await fs.rename(path.join(s.root, 'conf/d'), path.join(s.root, 'conf/deep'));
  }
  await s.run('echo broken > .env; rm -f .env');
  assert.equal(await s.read('.env'), 'KEY=s3cret');
  assert.deepEqual((await s.run('true')).hidden.sort(), ['.env', 'conf/deep/server.pem']);
  assert.equal((await s.run('cat .env.example node_modules/ca/ca.pem')).output, 'KEY=yourspublic');
});

test('sandbox: git can be read but not changed, and cannot be planted', boxed, async (t) => {
  const s = await setup(t, { 'a.txt': 'a' }, true), config = await s.read('.git/config');
  assert.match((await s.run('git status --short')).output, /\?\? a\.txt/);
  for (const attempt of ['echo x > .git/hooks/post-checkout', 'git config core.fsmonitor evil', 'mv .git g', 'rm -rf .git', 'echo /tmp > .git/commondir']) await s.run(attempt);
  assert.equal(await s.read('.git/config'), config);
  await assert.rejects(s.read('.git/hooks/post-checkout')); await assert.rejects(s.read('.git/commondir'));

  const fresh = await setup(t);
  await Promise.all([fresh.run('sleep 0.3; git init; mkdir -p .git/hooks .GIT/hooks; rm -rf .git; mkdir .git'), fresh.run('true')]);
  assert.deepEqual((await fs.readdir(fresh.root)).filter((f) => f === '.git'), []);
  if (process.platform === 'darwin') assert.deepEqual(await fs.readdir(fresh.root), [], 'a name in capitals is the same folder on a Mac');
});

test('sandbox: the network is closed unless it is allowed', boxed, async (t) => {
  const s = await setup(t);
  const server = http.createServer((_req, res) => res.end('reached'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanUp(t, () => { server.closeAllConnections(); server.close(); });
  const go = `node -e "fetch('http://127.0.0.1:${(server.address() as { port: number }).port}').then(r=>r.text()).then(console.log,()=>console.log('closed'))"`;
  assert.equal((await s.run(go)).output.trim(), 'closed');
  assert.equal((await s.run(go, true)).output.trim(), 'reached');
});

// Needs the internet, so it runs only in the automatic checks.
test('sandbox: packages can be installed when the internet is allowed', { skip: !process.env.BAOBAB_EXPECT_SANDBOX }, async (t) => {
  const s = await setup(t, { 'package.json': '{"private":true}' });
  const closed = await s.run('npm install is-number@7.0.0');
  assert.notEqual(closed.exitCode, 0);
  const r = await s.run('npm install is-number@7.0.0 && node -p "require(\'is-number\')(5)"', true, 60_000);
  assert.ok(r.exitCode === 0 && r.output.trim().endsWith('true'), r.output);
});

test('sandbox: a command that runs too long is stopped, with what it started', boxed, async (t) => {
  const s = await setup(t);
  const r = await s.run('(while true; do date +%N >> beat; sleep 0.1; done) & sleep 60', false, 800);
  assert.ok(r.timedOut);
  await new Promise((x) => { setTimeout(x, 300); });
  const before = await s.read('beat');
  await new Promise((x) => { setTimeout(x, 500); });
  assert.equal(await s.read('beat'), before);
});

test('sandbox: a Mac cannot start programs outside through system services', { skip: process.platform !== 'darwin' || !status.on }, async (t) => {
  const s = await setup(t), made = path.join(s.dir, 'escaped');
  await fs.writeFile(path.join(s.root, 'x.command'), `#!/bin/sh\ntouch '${made}'\n`, { mode: 0o755 });
  for (const attempt of ['open x.command', `launchctl submit -l baobab.test -- /usr/bin/touch '${made}'`, `osascript -e 'do shell script "touch ${made}"'`]) await s.run(attempt);
  await new Promise((x) => { setTimeout(x, 1500); });
  await assert.rejects(fs.stat(made));
});

test('sandbox: a project that holds the home folder or our own data is not boxed in, and never runs as if it were', boxed, async (t) => {
  const s = await setup(t);
  assert.equal(await s.box.covers(s.root), true);
  assert.equal(await s.box.covers(os.homedir()), false);
  assert.equal(await s.box.covers(s.dir), false);
  await assert.rejects(s.box.run('true', { cwd: s.dir, timeoutMs: 1000 }, false));
  assert.equal((await Sandbox.start({ dataDir: s.dataDir, folders: [], off: true })).status.problem, 'off');
});
