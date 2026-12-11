import { test, expect } from '@playwright/test';

test('offline read only', async ({ page, context }) => {
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.goto('/orders');
  await page.goto('/');
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('main')).toBeVisible();
  await expect(page.locator('#offline')).toContainText('Немає інтернету');
  const enabled = await page.locator('form[method=post] button:not([disabled])').count();
  expect(enabled).toBe(0);
  await context.setOffline(false);
});
