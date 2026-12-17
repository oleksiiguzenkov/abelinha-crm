// The ChatGPT import is gone (spec 2026-12-17): no item, no button, no empty place where they were.
import { test, expect } from '@playwright/test';

test('no import on More and Recipes', async ({ page }) => {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const [url, name] of [['/more', 'more'], ['/recipes', 'recipes']]) {
      await page.goto(url); await expect(page.locator('h1')).toBeVisible();
      await expect(page.locator('main')).not.toContainText(/ChatGPT|імпорт/i); await expect(page.locator('a[href*="import"]')).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: `test-results/design/no-import-${name}-${width}.png`, fullPage: true });
    }
  }
  const r = await page.goto('/more/import'); expect(r!.status()).toBe(404); await expect(page.locator('main')).toBeVisible();
});
