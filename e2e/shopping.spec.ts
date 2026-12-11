import { test, expect } from '@playwright/test';

test('tick and have at home', async ({ page }) => {
  await page.goto('/shopping?period=week');
  const item = page.locator('.shop li', { hasText: 'Яйця L' });
  await expect(item).toBeVisible();
  await item.getByRole('button', { name: /Куплено/ }).click();
  await expect(page.locator('.shop li', { hasText: 'Яйця L' })).toHaveClass(/done/);
  await page.reload();
  await expect(page.locator('.shop li', { hasText: 'Яйця L' })).toHaveClass(/done/);
  const before = await page.locator('main p.muted').first().textContent();
  await page.locator('.shop li', { hasText: 'Масло 82%' }).getByRole('button', { name: 'Є вдома' }).click();
  await expect(page.locator('.shop li', { hasText: 'Масло 82%' }).getByRole('button', { name: 'Купити' })).toBeVisible();
  expect(await page.locator('main p.muted').first().textContent()).not.toBe(before);
});
