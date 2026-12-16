import { test, expect } from '@playwright/test';
import { form } from './photo-kit.ts';

test('shop picker on an iPhone', async ({ page }) => {
  await page.goto('/prices/new'); const f = form(page); const other = page.getByLabel('Назва нового магазину'); await expect(other).toBeHidden(); await f.name.fill('Товар айфон'); await f.pack.fill('1');
  await f.store.selectOption('+'); await expect(other).toBeVisible(); await f.store.selectOption('Auchan'); await expect(other).toBeHidden(); await f.store.selectOption('+'); await other.fill('pingo doce'); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/design/shop-picker-390.png' }); await f.save.tap(); await expect(page).toHaveURL(/t=added/); await expect(f.store).toHaveValue('Pingo Doce');
});
