import { defineConfig } from '@playwright/test';

/** Run `npm run build` first. Each test starts its own server, on free ports, with its own empty data folder. */
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: process.env.CI ? 1 : 2,
  forbidOnly: Boolean(process.env.CI),
  reporter: [['list']],
  use: { viewport: { width: 1360, height: 850 }, locale: 'en-US', trace: 'retain-on-failure', permissions: ['clipboard-read', 'clipboard-write'] },
});
