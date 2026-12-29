import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { Snapshots, type Difference } from '../src/agent/snapshots.ts';
import { tempDir } from './helpers.ts';

async function setup(t: TestContext, files: Record<string, string>, limits: object = {}) {
  const dir = await tempDir(t), root = path.join(dir, 'p'), copies = path.join(dir, 'copies'), at = (f: string) => path.join(root, f);
  const put = async (f: string, c: string) => { await fs.mkdir(path.dirname(at(f)), { recursive: true }); await fs.writeFile(at(f), c); };
  await fs.mkdir(root);
  for (const [f, c] of Object.entries(files)) await put(f, c);
  const snapshots = new Snapshots(copies, limits);
  const during = async (work: () => Promise<unknown>) => {
    const s = (await snapshots.take(root))!, found: Record<string, string | null> = {};
    await work();
    const { missed } = await snapshots.differences(s, async (d: Difference) => { found[d.path] = d.before && d.before.toString(); });
    snapshots.close(s);
    return { found, missed, complete: s.complete };
  };
  return { root, copies, at, put, snapshots, during };
}

test('snapshots find what was changed, made and deleted, and only that', async (t) => {
  const s = await setup(t, { 'a.txt': 'a', 'b/c.txt': 'c', 'same.txt': 's', 'touched.txt': 't', '.gitignore': 'out\n', 'out/x': 'x', 'node_modules/m/i.js': 'm' });
  const first = await s.during(async () => { await s.put('a.txt', 'A'); await fs.rm(s.at('b'), { recursive: true }); await s.put('new/n.txt', 'n'); await s.put('touched.txt', 't'); await s.put('out/x', 'y'); await s.put('node_modules/m/i.js', 'n'); });
  assert.deepEqual(first, { found: { 'a.txt': 'a', 'b/c.txt': 'c', 'new/n.txt': null }, missed: false, complete: true });
  assert.deepEqual((await s.during(async () => {})).found, {}, 'the next one starts from here');
  assert.deepEqual((await s.during(async () => { await s.put('a.txt', 'z'); })).found, { 'a.txt': 'A' });
  await s.during(async () => {});
  assert.equal((await fs.readdir(path.join(s.copies, String(process.pid)))).length, 5, 'old copies are removed');
});

test('snapshots are not fooled by dates, or by a changed .gitignore', async (t) => {
  const s = await setup(t, { 'a.txt': 'one', '.gitignore': 'data\n', 'data/db': 'rows', 'src/x.js': 'x' });
  const old = new Date(1e12);
  await fs.utimes(s.at('a.txt'), old, old);
  const r = await s.during(async () => { await s.put('a.txt', 'two'); await fs.utimes(s.at('a.txt'), old, old); await s.put('.gitignore', 'src\n'); });
  assert.deepEqual(r.found, { 'a.txt': 'one', '.gitignore': 'data\n' }, 'data/db is not new, and src/x.js is not deleted');
});

test('snapshots leave out what the person changes meanwhile', async (t) => {
  const s = await setup(t, { 'mine.txt': '1', 'his.txt': '1', 'dir/a': '1' });
  const r = await s.during(async () => { s.snapshots.changedByPerson(s.root, 'mine.txt'); s.snapshots.changedByPerson(s.root, 'dir'); await s.put('mine.txt', '2'); await s.put('dir/a', '2'); await s.put('his.txt', '2'); });
  assert.deepEqual(r.found, { 'his.txt': '1' });
});

test('snapshots say so when they cannot cover everything', async (t) => {
  const s = await setup(t, { 'big.bin': 'x'.repeat(100), 'a.txt': 'a' }, { fileBytes: 50 });
  const quiet = await s.during(async () => { await s.put('a.txt', 'b'); });
  assert.deepEqual(quiet, { found: { 'a.txt': 'a' }, missed: false, complete: false });
  const changed = await s.during(async () => { await s.put('big.bin', 'y'); });
  assert.deepEqual([changed.found, changed.missed], [{}, true]);
  const many = await setup(t, { a: '', b: '', c: '' }, { files: 2 });
  assert.equal(await many.snapshots.take(many.root), null);
});

test('copies left by a program that is gone are deleted, and those of a running one are not', async (t) => {
  const dir = await tempDir(t), gone = spawnSync(process.execPath, ['-e', '']).pid;
  for (const pid of [gone, process.pid]) await fs.mkdir(path.join(dir, String(pid)));
  await Snapshots.clean(dir);
  assert.deepEqual(await fs.readdir(dir), [String(process.pid)]);
});

test('two snapshots at once keep the copies each needs', async (t) => {
  const s = await setup(t, { 'a.txt': '1' });
  const long = s.during(async () => { await new Promise((r) => { setTimeout(r, 150); }); });
  await new Promise((r) => { setTimeout(r, 50); });
  await s.during(async () => { await s.put('a.txt', '2'); });
  await s.during(async () => { await s.put('a.txt', '3'); });
  assert.deepEqual((await long).found, { 'a.txt': '1' });
});

test('a link put in place of a file counts as the file being gone', { skip: process.platform === 'win32' }, async (t) => {
  const s = await setup(t, { 'a.txt': 'a' });
  assert.deepEqual((await s.during(async () => { execFileSync('ln', ['-sf', '/etc/hosts', s.at('a.txt')]); })).found, { 'a.txt': 'a' });
});
