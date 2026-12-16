import { test, expect } from '@playwright/test';
import { talkAndFind, twoCakesTwoOrders } from './several-cakes-kit.ts';

test('two cakes, two orders', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await twoCakesTwoOrders(page, '1280');
});

test('agreed price belongs to its cake', async ({ page }) => {
  await talkAndFind(page, 'wa-two-price', 'Клієнтка Ціна');
  await page.locator('.ai', { hasText: 'Червоний оксамит' }).getByRole('link', { name: 'Створити замовлення' }).click();
  const price = page.getByLabel('Домовлена ціна за 1 кг, €'); const sum = page.locator('[data-quote-out]');
  await price.fill('50'); await expect(sum).toContainText('75,00');
  await page.locator('label.cakeopt', { hasText: 'Медовик' }).click();
  await expect(price).toBeHidden(); await expect(sum).toContainText('49,50');
  await page.locator('label.cakeopt', { hasText: 'Червоний оксамит' }).click();
  await expect(price).toBeVisible(); await expect(price).toHaveValue('50'); await expect(sum).toContainText('75,00');
});
