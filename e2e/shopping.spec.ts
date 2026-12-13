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

test('a new order far ahead is in Закупи straight away (default «Усі замовлення»)', async ({ page }) => {
  // owner 2026-12-13: «Как только сформирован заказ, его ингредиенты должны сразу появиться в закупках»
  const d = new Date(Date.now() + 45 * 86400_000).toISOString().slice(0, 10);
  await page.goto('/orders/new');
  await page.locator('label.cakeopt', { hasText: 'Наполеон класичний' }).click();
  await page.getByLabel('Вага, кг').fill('9');
  await page.getByLabel('Дата видачі').fill(d);
  await page.getByLabel('Клієнт').fill('Далеко');
  await page.getByRole('button', { name: 'Створити замовлення' }).click();
  await expect(page).toHaveURL(/\/orders\/\d+\?t=created/);
  await page.goto('/shopping');
  await expect(page.locator('.seg a.on')).toHaveText('Усі замовлення');
  await expect(page.locator('main p.muted').first()).toContainText('Усі замовлення з');
  const all = await page.locator('.shop li', { hasText: 'Масло 82%' }).locator('.sub').textContent();
  await page.goto('/shopping?period=week');
  const week = await page.locator('.shop li', { hasText: 'Масло 82%' }).locator('.sub').textContent().catch(() => '');
  expect(all).not.toBe(week); // the 9 kg order counts only in «Усі замовлення»
  // exact need and the orders it is for, each with its own amount and a link to the order
  await page.goto('/shopping');
  const butter = page.locator('.shop > li', { hasText: 'Масло 82%' });
  await expect(butter.locator('.need')).toContainText('Потрібно');
  const mine = butter.locator('ul.for li', { hasText: 'Далеко' });
  await expect(mine).toContainText('2,7 кг'); // 300 g per kg × 9 kg
  await page.goto((await mine.getByRole('link').getAttribute('href'))!);
  await expect(page.locator('main')).toContainText('Далеко');
});
