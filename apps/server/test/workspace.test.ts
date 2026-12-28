import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { Files } from '../src/workspace/files.ts';
import { cleanRelative, isSensitive } from '../src/workspace/paths.ts';
import { searchFiles } from '../src/workspace/search.ts';
import { tempDir } from './helpers.ts';

async function setup(t: Parameters<typeof tempDir>[0]) {
  const dir = await tempDir(t), root = path.join(dir, 'project');
  await fs.mkdir(root);
  await fs.writeFile(path.join(dir, 'secret.txt'), 'outside');
  return { dir, root, files: new Files(root, path.join(dir, 'trash')) };
}

test('paths that leave the project are refused', () => {
  for (const bad of ['../x', '/etc/passwd', 'a/../../x', 'C:\\x', '..', 'a\\..\\..\\x', 'a\0b']) assert.throws(() => cleanRelative(bad), bad);
  assert.equal(cleanRelative('./a//b/../c.txt'), 'a/c.txt');
  assert.equal(cleanRelative('..config'), '..config');
});

test('a link inside the project cannot reach outside, for reading or for writing', async (t) => {
  const { dir, root, files } = await setup(t);
  await fs.symlink(dir, path.join(root, 'out'));
  await fs.symlink(path.join(dir, 'new.txt'), path.join(root, 'dangling'));
  await assert.rejects(files.read('out/secret.txt'), /outside/);
  await assert.rejects(files.write('out/created.txt', 'x'), /outside/);
  await assert.rejects(files.write('dangling', 'x'), /outside/);
  assert.deepEqual(await files.list(''), []);
  // Deleting the link removes the link and leaves its target alone.
  await files.trash('out');
  assert.equal(await fs.readFile(path.join(dir, 'secret.txt'), 'utf8'), 'outside');
});

test('saving refuses to overwrite a change made by another program', async (t) => {
  const { root, files } = await setup(t);
  await fs.writeFile(path.join(root, 'a.txt'), 'one', { mode: 0o755 });
  const opened = await files.read('a.txt');
  assert.equal(opened.binary, false);
  const hash = await files.write('a.txt', 'two', (opened as { hash: string }).hash);
  await fs.writeFile(path.join(root, 'a.txt'), 'three');
  await assert.rejects(files.write('a.txt', 'four', hash), { code: 'conflict' });
  await assert.rejects(files.write('a.txt', 'four', null), { code: 'conflict' });
  assert.equal(await fs.readFile(path.join(root, 'a.txt'), 'utf8'), 'three');
  if (process.platform !== 'win32') assert.equal((await fs.stat(path.join(root, 'a.txt'))).mode & 0o777, 0o755);
  assert.deepEqual(await fs.readdir(root), ['a.txt'], 'no temporary files are left');
});

test('files that are not UTF-8 text are not opened as text', async (t) => {
  const { root, files } = await setup(t);
  await fs.writeFile(path.join(root, 'latin1.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
  assert.deepEqual(await files.read('latin1.txt'), { path: 'latin1.txt', binary: true, reason: 'binary', size: 4 });
});

test('git’s own files cannot be written', async (t) => {
  const { files } = await setup(t);
  await assert.rejects(files.write('.git/hooks/pre-commit', 'x'), { code: 'git_internal' });
  await assert.rejects(files.rename('a', 'sub/.GIT/config'), { code: 'git_internal' });
});

test('delete keeps a copy in the trash folder', async (t) => {
  const { files } = await setup(t);
  await files.write('src/a.txt', 'keep me');
  const where = await files.trash('src');
  assert.equal(await fs.readFile(path.join(where, 'a.txt'), 'utf8'), 'keep me');
  assert.equal(await files.exists('src'), false);
});

test('search follows .gitignore, filters by file and gives positions', async (t) => {
  const { root, files } = await setup(t);
  await files.write('.gitignore', '*.log\n');
  await files.write('a.ts', 'let total = 1;\nconst Total = total;\n');
  await files.write('b.md', 'total');
  await files.write('c.log', 'total');
  await files.write('node_modules/x/i.ts', 'total');
  await files.write('.env', 'total=secret');
  const all = await searchFiles(root, { query: 'total', include: '*.ts' });
  assert.deepEqual(all.matches.map((m) => [m.path, m.line, m.column]), [['a.ts', 1, 5], ['a.ts', 2, 7], ['a.ts', 2, 15]]);
  assert.equal((await searchFiles(root, { query: 'Total', caseSensitive: true, wholeWord: true })).matches.length, 1);
  assert.equal((await searchFiles(root, { query: 'total' }, { skipSensitive: true })).matches.some((m) => m.path === '.env'), false);
  await assert.rejects(searchFiles(root, { query: '(', regex: true }), /not valid/);
});

test('a runaway regular expression is stopped', async (t) => {
  const { root, files } = await setup(t);
  await files.write('a.txt', `${'a'.repeat(40)}!`);
  await assert.rejects(searchFiles(root, { query: '^(a+)+$', regex: true }, { timeoutMs: 500 }), { code: 'timeout' });
});

test('files that hold credentials are recognised', () => {
  for (const f of ['.env', 'api/.env.local', 'key.pem', '.ssh/config', 'id_ed25519', '.npmrc']) assert.equal(isSensitive(f), true, f);
  for (const f of ['.env.example', 'src/env.ts', 'keyboard.ts', 'README.md']) assert.equal(isSensitive(f), false, f);
});
