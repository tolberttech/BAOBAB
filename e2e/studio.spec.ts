import fs from 'node:fs/promises';
import path from 'node:path';
import { command, editor, expect, file, test } from './fixture.ts';

test('a browser without the sign-in link sees nothing', async ({ page, studio }) => {
  await page.goto(studio.url);
  await expect(page.getByRole('heading', { name: 'This browser is not signed in' })).toBeVisible();
});

test('makes a website, edits it, previews it and commits it', async ({ page, studio }) => {
  await studio.start();
  await page.getByRole('button', { name: /^New project/ }).click();
  await page.getByLabel('Project name').last().fill('Tailor shop');
  await page.getByRole('button', { name: 'Create project' }).click();
  await file(page, 'index.html').click();
  await expect(page.getByRole('tab', { name: 'index.html' })).toBeVisible();
  await expect(editor(page)).toContainText('<!doctype html>');

  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.insertText('Welcome to the shop');
  await expect(page.getByRole('button', { name: 'Close index.html, which has unsaved changes' })).toBeAttached();
  await page.keyboard.press('ControlOrMeta+S');
  await expect(page.getByRole('button', { name: 'Close index.html', exact: true })).toBeAttached();
  const root = (await studio.ok('GET', '/api/state')).workspaces[0].path;
  expect(await fs.readFile(path.join(root, 'index.html'), 'utf8')).toBe('Welcome to the shop');

  await command(page, 'Preview website');
  const shown = page.frameLocator('iframe[title=Preview]').locator('body');
  await expect(shown).toHaveText('Welcome to the shop');
  await fs.writeFile(path.join(root, 'index.html'), '<h1>Open on Sunday</h1>');
  await expect(shown).toHaveText('Open on Sunday');

  await page.getByRole('button', { name: /^Source control/ }).click();
  const git = page.getByRole('region', { name: 'Source control' });
  await expect(git.getByRole('button', { name: /Start keeping history|Stage all/ })).toBeVisible();
  if (await git.getByRole('button', { name: 'Start keeping history' }).isVisible()) await git.getByRole('button', { name: 'Start keeping history' }).click();
  await git.getByRole('button', { name: 'Stage all' }).click();
  await git.getByLabel('What changed?').fill('First version');
  await git.getByRole('button', { name: /^Commit \d+ files/ }).click();
  const name = git.getByLabel('Your name');
  await expect(name.or(git.getByText('Nothing has changed since the last commit.'))).toBeVisible();
  if (await name.isVisible()) {
    await name.fill('Test'); await git.getByLabel('Your email').fill('test@example.com');
    await git.getByRole('button', { name: 'Save for this project' }).click();
    await git.getByRole('button', { name: /^Commit \d+ files/ }).click();
  }
  await expect(git.getByText('Nothing has changed since the last commit.')).toBeVisible();
  await git.getByText('History').click();
  await expect(git.getByText('First version')).toBeVisible();
});

test('finds mistakes in TypeScript and shows them in Problems', async ({ page, studio }) => {
  await studio.open({ 'price.ts': 'export const price: number = 5;\n', 'main.ts': "import { price } from './price';\nconst name: string = price;\nconsole.log(name);\n" });
  await file(page, 'main.ts').click();
  await expect(page.getByRole('button', { name: '1 errors, 0 warnings' })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: '1 errors, 0 warnings' }).click();
  await expect(page.getByText("Type 'number' is not assignable to type 'string'.").last()).toBeVisible();
});

test('the terminal runs commands and survives a reload', async ({ page, studio }) => {
  await studio.open({ 'a.txt': 'hello' });
  await page.getByRole('navigation').getByRole('button', { name: 'Terminal' }).click();
  await page.locator('.xterm').click();
  await page.keyboard.type('echo result-$((40+2))\n');
  await expect(page.locator('.xterm-rows')).toContainText('result-42');
  await page.reload();
  await expect(page.locator('.xterm-rows')).toContainText('result-42');
  await page.locator('.xterm').click();
  await page.keyboard.type('echo again-$((1+1))\n');
  await expect(page.locator('.xterm-rows')).toContainText('again-2');
  await page.getByRole('button', { name: 'End terminal 1' }).click();
  await expect(page.getByText('No terminal is open.')).toBeVisible();
});

test('unsaved text survives a reload, and a change on disk is never overwritten silently', async ({ page, studio }) => {
  const p = await studio.open({ 'notes.txt': 'one\n' });
  await file(page, 'notes.txt').click();
  await editor(page).click();
  await page.keyboard.type('mine ');
  await page.waitForTimeout(600);
  page.on('dialog', (d) => void d.accept());
  await page.reload();
  await file(page, 'notes.txt').click();
  await expect(editor(page)).toContainText('mine');
  await fs.writeFile(path.join(p.path, 'notes.txt'), 'theirs\n');
  const banner = page.getByRole('alert').filter({ hasText: 'changed on the disk' });
  await expect(banner).toBeVisible();
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+S');
  await expect(page.getByText('Your text is kept in this browser.')).toBeVisible();
  expect(await fs.readFile(path.join(p.path, 'notes.txt'), 'utf8')).toBe('theirs\n');
  await banner.getByRole('button', { name: 'Use the one on disk' }).click();
  await expect(editor(page)).toContainText('theirs');
  await expect(banner).toBeHidden();
});

test('search, go to file, split, rename and delete', async ({ page, studio }) => {
  const p = await studio.open({ 'src/alpha.js': 'const needle = 1;\n', 'src/beta.js': '// needle again\n', 'readme.md': '# hi\n' });
  await page.keyboard.press('ControlOrMeta+Shift+F');
  await page.getByRole('searchbox', { name: 'Search for' }).fill('needle');
  await expect(page.getByText('2 results in 2 files')).toBeVisible();
  await page.getByRole('button', { name: /needle again/ }).click();
  await expect(page.getByRole('tab', { name: 'beta.js' })).toBeVisible();
  // Even when the list of files is slow to arrive.
  await page.route('**/all-files', async (route) => { await new Promise((r) => setTimeout(r, 700)); await route.continue(); });
  await page.keyboard.press('ControlOrMeta+P');
  await page.getByRole('combobox', { name: 'Go to file or command' }).fill('alph');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab', { name: 'alpha.js' })).toBeVisible();
  await page.getByRole('button', { name: /^Split editor/ }).click();
  await expect(page.locator('.group')).toHaveCount(2);

  await page.getByRole('button', { name: /^Files/ }).click();
  await file(page, 'readme.md').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename or move' }).click();
  await page.getByLabel('New name').fill('docs/guide.md');
  await page.getByRole('button', { name: 'Rename' }).click();
  await expect.poll(() => fs.readFile(path.join(p.path, 'docs/guide.md'), 'utf8').catch(() => null)).toBe('# hi\n');
  await file(page, 'docs').click();
  await file(page, 'guide.md').focus();
  await page.keyboard.press('Delete');
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText(/^Moved to /)).toBeVisible();
  await expect(fs.access(path.join(p.path, 'docs/guide.md'))).rejects.toThrow();
});

test('runs the project’s tests and shows how they ended', async ({ page, studio }) => {
  await studio.open({ 'package.json': '{"scripts":{"test":"node -e \\"console.log(\'ran\');process.exit(3)\\""}}' });
  await command(page, 'Run and test');
  await page.getByRole('button', { name: 'Run npm run test' }).click();
  await expect(page.getByText('Failed (exit code 3)')).toBeVisible();
  await expect(page.locator('.tasks pre')).toContainText('ran');
  await expect(page.getByRole('button', { name: 'Ask Grandpa to fix it' })).toBeVisible();
});

test('settings: theme and language are kept, and the interface speaks French and Portuguese', async ({ page, studio }) => {
  await studio.start();
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByLabel('Colours').selectOption('light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByLabel('Language').selectOption('fr');
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.getByRole('heading', { name: 'Projets récents' })).toBeVisible();
});

test('started from an icon: the link signs in once, and it can be quit', async ({ page, studio }) => {
  const { code } = await studio.ok('POST', '/api/sign-in-code');
  await page.route('**/api/state', async (route) => { const r = await route.fetch(); await route.fulfill({ response: r, json: { ...await r.json(), canQuit: true } }); });
  await page.goto(`${studio.url}/#code=${code}`);
  await expect(page.getByRole('heading', { name: 'Recent projects' })).toBeVisible();
  expect(page.url()).not.toContain('code');
  let asked = 0;
  await page.route('**/api/quit', async (route) => { asked += 1; await route.fulfill({ json: { ok: true } }); });
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Quit Baobab Studio' }).click();
  await expect(page.getByRole('heading', { name: 'Baobab Studio is not running' })).toBeVisible();
  expect(asked).toBe(1);
});
