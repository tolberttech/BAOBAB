import { languageSupport } from '../apps/server/src/lsp.ts';
import { editor, expect, file, test } from './fixture.ts';

test('Python mistakes come from a real language server, in the real editor', async ({ page, studio }) => {
  test.skip(!(await languageSupport('python')).server, 'no Python language server is installed');
  await studio.open({ 'main.py': 'def price(visits: int) -> int:\n    return visits * 250\n\nprice("three")\n' });
  await file(page, 'main.py').click();
  await expect(page.getByText(/python · .*pyright/)).toBeVisible();
  await expect(page.getByRole('button', { name: '1 errors, 0 warnings' })).toBeVisible({ timeout: 45_000 });
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('pri');
  await page.keyboard.press('Control+Space');
  await expect(page.locator('.suggest-widget')).toContainText('price');
});
