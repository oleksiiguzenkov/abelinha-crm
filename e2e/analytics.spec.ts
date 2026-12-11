import { test, expect } from '@playwright/test';

test('tabs render', async ({ page }) => {
  await page.goto('/analytics');
  for (const tab of ['Огляд', 'Гроші', 'Торти', 'Клієнти', 'Навантаження']) {
    await page.getByRole('tab', { name: tab }).click();
    await expect(page.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('main')).not.toContainText('NaN');
  }
  for (const p of ['Цей місяць', 'Минулий', '12 місяців']) {
    await page.locator('.seg a', { hasText: p }).click();
    await expect(page.locator('.seg a.on')).toHaveText(p);
  }
  await page.getByRole('tab', { name: 'Огляд' }).click();
  await expect(page.locator('main')).toContainText('Податки не враховано');
  await page.getByRole('tab', { name: 'Гроші' }).click();
  await expect(page.locator('main table').first()).toBeVisible();
});
