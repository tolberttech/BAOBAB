import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, file, test } from './fixture.ts';

test('connects a provider from the interface, and the key never comes back to the browser', async ({ page, studio }) => {
  const ai = await studio.ai([]);
  await studio.start();
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('tab', { name: 'AI providers' }).click();
  await page.getByRole('button', { name: 'Other OpenAI-compatible service' }).click();
  await page.getByLabel('Name', { exact: true }).fill('My service');
  await page.getByLabel('Address').fill(ai.url);
  await page.getByLabel('API key').fill('sk-very-secret');
  await page.getByRole('button', { name: 'Save and list models' }).click();
  await expect(page.getByText('2 models found. Pick one in the box.')).toBeVisible();
  await page.getByLabel('Model', { exact: true }).fill('model-b');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('radio', { name: /My service/ }).click();
  await expect(page.getByRole('radio', { name: /My service/ })).toBeChecked();
  const state = await studio.ok('GET', '/api/state');
  expect(state.providers[1]).toMatchObject({ label: 'My service', model: 'model-b', hasKey: true });
  expect(JSON.stringify(state)).not.toContain('sk-very-secret');
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain('sk-very-secret');
});

test('an idea becomes a project: plan, files, an approved command, a diff and undo', async ({ page, studio }) => {
  await studio.ai([
    { text: 'I will start with the plan.', tools: [{ name: 'set_plan', input: { steps: [{ title: 'Write the page', status: 'in_progress' }, { title: 'Check it', status: 'pending' }] } }] },
    { tools: [{ name: 'write_file', input: { path: 'index.html', content: '<h1>Shop</h1>\n' } }] },
    { tools: [{ name: 'run_command', input: { command: 'node -e "console.log(6*7)"', reason: 'Check that it works' } }] },
    { tools: [{ name: 'set_plan', input: { steps: [{ title: 'Write the page', status: 'done' }, { title: 'Check it', status: 'done' }] } }] },
    { text: 'The page is **ready**.\n\n```html\n<h1>Shop</h1>\n```\n\n![x](https://evil.example/leak.png) <img src=x onerror=alert(1)>' },
  ]);
  await studio.start();
  await page.getByLabel('Your idea').fill('A page for my shop');
  await page.getByLabel('Project name').fill('shop');
  await page.getByRole('button', { name: 'Build it with Grandpa' }).click();

  const ask = page.getByRole('alertdialog', { name: 'Grandpa asks for permission' });
  await expect(ask).toContainText('node -e "console.log(6*7)"');
  const { sandbox } = await studio.ok('GET', '/api/state');
  await expect(ask).toContainText(sandbox.on ? 'In the sandbox: only this project, no internet' : 'No sandbox'); // it must say which
  await ask.getByRole('button', { name: 'Yes, allow it' }).click();
  await expect(page.getByText('The page is ready.')).toBeVisible();
  await expect(page.locator('.plan li[data-state=done]')).toHaveCount(2);
  await expect(page.locator('.markdown img')).toHaveCount(0);
  await page.getByText('Run node -e').click();
  await expect(page.locator('.trace details[open] pre')).toHaveText('Exit code 0.\n42');

  const root = (await studio.ok('GET', '/api/state')).workspaces[0].path;
  expect(await fs.readFile(path.join(root, 'index.html'), 'utf8')).toBe('<h1>Shop</h1>\n');
  await page.locator('.made').getByRole('button', { name: 'index.html', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'index.html: before Grandpa and now' })).toBeVisible();
  await page.getByRole('button', { name: 'Undo index.html' }).click();
  await expect(page.locator('.made').getByText('undone')).toBeVisible();
  await expect(fs.access(path.join(root, 'index.html'))).rejects.toThrow();

  await page.getByRole('button', { name: 'Activity and usage' }).click();
  await expect(page.getByText('you allowed it').first()).toBeVisible();
  await expect(page.getByText(/^600 today/)).toBeVisible();
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Conversation' })).toHaveValue(/.+/);
  await expect(page.getByText('The page is ready.')).toBeVisible();
});

test('reviewing every edit shows the change first, and No means no', async ({ page, studio }) => {
  const p = await studio.open({ 'a.js': 'let a = 1;\n' });
  await studio.ai([{ tools: [{ name: 'edit_file', input: { path: 'a.js', find: 'let a = 1;', replace: 'let a = 2;' } }] }, { text: 'I left it alone.' }]);
  await page.reload();
  const chat = page.getByRole('region', { name: 'Grandpa' });
  await chat.getByRole('radio', { name: 'Agent' }).click();
  await chat.getByLabel('Review every edit').check();
  await chat.getByLabel('Message to Grandpa').fill('Make it two');
  await page.keyboard.press('Enter');
  const ask = page.getByRole('alertdialog');
  await expect(ask).toContainText('let a = 2;');
  // The question comes back after a reload, even when it is there before the editor has loaded.
  await page.route(/monaco-.*\.js$/, async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
  await page.reload();
  await expect(ask).toBeVisible();
  await expect(ask).toContainText('let a = 2;');
  await ask.getByRole('button', { name: 'No' }).click();
  await expect(chat.getByText('I left it alone.')).toBeVisible();
  expect(await fs.readFile(path.join(p.path, 'a.js'), 'utf8')).toBe('let a = 1;\n');
});

test('works on a phone', async ({ page, studio }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await studio.ai([{ text: 'Hello from Grandpa.' }]);
  await studio.open({ 'a.js': 'let a = 1;\n' });
  const nav = page.getByRole('navigation', { name: 'Views' });
  await nav.getByRole('button', { name: /^Files/ }).click();
  await file(page, 'a.js').click();
  await expect(page.locator('.code')).toBeVisible();
  await nav.getByRole('button', { name: 'Grandpa' }).click();
  await page.getByLabel('Message to Grandpa').fill('Hi');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Hello from Grandpa.')).toBeVisible();
  await nav.getByRole('button', { name: 'Terminal' }).click();
  await expect(page.locator('.xterm')).toBeVisible();
  await nav.getByRole('button', { name: 'Editor' }).click();
  await expect(page.locator('.code')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scrolling').toBe(true);
});

test('harmless commands can run without asking, and what they changed can be undone', async ({ page, studio }) => {
  const { sandbox } = await studio.ok('GET', '/api/state');
  test.skip(!sandbox.on, 'only offered where there is a sandbox');
  const p = await studio.open({ 'a.txt': 'before\n' });
  await studio.ai([{ tools: [{ name: 'run_command', input: { command: 'echo after > a.txt', reason: 'Change it' } }] }, { text: 'Changed.' }]);
  await page.reload();
  const chat = page.getByRole('region', { name: 'Grandpa' });
  await chat.getByRole('radio', { name: 'Agent' }).click();
  const box = chat.getByLabel('Run harmless commands in the sandbox without asking');
  await expect(box).not.toBeChecked();
  await box.check();
  await chat.getByLabel('Message to Grandpa').fill('Change it');
  await page.keyboard.press('Enter');
  await expect(chat.getByText('Changed.')).toBeVisible();
  expect(await fs.readFile(path.join(p.path, 'a.txt'), 'utf8')).toBe('after\n');
  await chat.getByRole('button', { name: 'Undo a.txt' }).click();
  await expect(chat.locator('.made').getByText('undone')).toBeVisible();
  expect(await fs.readFile(path.join(p.path, 'a.txt'), 'utf8')).toBe('before\n');
});
