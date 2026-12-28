import type { TestContext } from 'node:test';
import { expect, test as base, type Page } from '@playwright/test';
import { fakeOpenAi, providerFor, startApp, type TestApp } from '../apps/server/test/helpers.ts';

type Replies = Parameters<typeof fakeOpenAi>[1];
interface Fixtures {
  studio: TestApp & {
    /** Makes a project with these files and opens it. */
    open: (files?: Record<string, string>) => Promise<{ path: string; id: string }>;
    /** Connects a stand-in AI service that answers with these replies, in order. */
    ai: (replies: Replies, extra?: object) => Promise<Awaited<ReturnType<typeof fakeOpenAi>>>;
    start: () => Promise<void>;
  };
}
export const test = base.extend<Fixtures>({
  studio: async ({ page }, use) => {
    const cleanups: (() => unknown)[] = [], t = { after: (f: () => unknown) => { cleanups.unshift(f); } } as unknown as TestContext;
    const app = await startApp(t), problems: string[] = [];
    page.on('pageerror', (e) => problems.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) problems.push(m.text()); });
    // The program must work without the internet, so nothing may be loaded from outside this computer.
    page.on('request', (r) => { if (!/^(https?:\/\/(127\.0\.0\.1|localhost)[:/]|data:|blob:)/.test(r.url())) problems.push(`outside request: ${r.url()}`); });
    const start = async () => { await page.goto(`${app.url}/#token=${app.config.token}`); await expect(page.getByRole('heading', { name: 'Recent projects' })).toBeVisible(); };
    await use({
      ...app, start,
      open: async (files = {}) => {
        const p = await app.project(files);
        await start();
        await page.goto(`${app.url}/#project=${p.id}`);
        await expect(page.getByRole('navigation', { name: 'Views' })).toBeVisible();
        return p;
      },
      ai: async (replies, extra) => { const ai = await fakeOpenAi(t, replies); await app.ok('POST', '/api/providers', providerFor(ai.url, extra)); return ai; },
    });
    await page.close();
    for (const f of cleanups) await f();
    expect(problems, 'errors in the browser').toEqual([]);
  },
});
export { expect };
export const file = (page: Page, name: string) => page.getByRole('treeitem', { name: new RegExp(`(^|\\s)${name.replace('.', '\\.')}`) });
export const editor = (page: Page) => page.locator('.code .monaco-editor').first();
export async function command(page: Page, name: string) { await page.keyboard.press('F1'); await page.getByRole('combobox', { name: 'Go to file or command' }).fill(`>${name}`); await page.keyboard.press('Enter'); }
