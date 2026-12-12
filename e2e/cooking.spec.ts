import { test, expect, type Page } from '@playwright/test';
import { isoIn } from './helpers.ts';

// Owner, 2026-12-12: no separate «Приготування» page — the ingredients live inside the order and the merged cake.
async function newOrder(page: Page, who: string, kg: string, days: number) {
  await page.goto('/orders/new');
  await page.locator('label.cakeopt', { hasText: 'Наполеон класичний' }).click();
  await page.getByLabel('Вага, кг').fill(kg);
  await page.getByLabel('Дата видачі').fill(isoIn(days));
  await page.getByLabel('Клієнт').fill(who);
  await page.getByRole('button', { name: 'Створити замовлення' }).click();
  await expect(page).toHaveURL(/t=created/);
  return Number(/\/orders\/(\d+)/.exec(page.url())![1]);
}

test('ingredients inside the order', async ({ page }) => {
  test.setTimeout(60_000);
  const day = 17;
  const a = await newOrder(page, 'Ing One', '1,5', day);
  await page.goto(`/orders/${a}`);
  const block = page.locator('#ingredients');
  await expect(block).toContainText('Інгредієнти на 1,5 кг');
  await expect(block.locator('li', { hasText: 'Масло 82%' }).locator('.amt')).toHaveText('450 г');
  await expect(page.getByRole('link', { name: /Приготування/ })).toHaveCount(0);
  await page.goto('/more');
  await expect(page.locator('main')).not.toContainText('Приготування');
  expect((await page.request.get('/cooking')).status()).toBe(404);
  // merged: each order shows the whole cake with a link to it
  const b = await newOrder(page, 'Ing Two', '1', day);
  await page.goto('/bakes/merge');
  await page.locator('a.chip', { hasText: 'Наполеон класичний' }).click();
  await page.locator('label.row', { hasText: 'Ing One' }).locator('input').check();
  await page.locator('label.row', { hasText: 'Ing Two' }).locator('input').check();
  await page.getByRole('button', { name: 'Порахувати' }).click();
  await page.getByRole('button', { name: 'Обʼєднати', exact: true }).click();
  await expect(page).toHaveURL(/\/bakes\/\d+/);
  const bakeUrl = new URL(page.url()).pathname;
  await expect(page.locator('#ingredients')).toContainText('Інгредієнти на 2,5 кг');
  await expect(page.locator('#ingredients li', { hasText: 'Масло 82%' }).locator('.amt')).toHaveText('750 г');
  await page.goto(`/orders/${b}`);
  await expect(page.locator('#ingredients')).toContainText('Інгредієнти на 2,5 кг');
  await expect(page.locator('#ingredients')).toContainText('Спільний торт');
  await page.locator('#ingredients').getByRole('link', { name: /2,5 кг/ }).click();
  await expect(page).toHaveURL(new RegExp(`${bakeUrl}$`));
  for (const [w, h, tag] of [[390, 844, 'phone'], [1280, 800, 'laptop']] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`/orders/${b}`);
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${tag}: no sideways scroll`).toBe(true);
    await page.locator('#ingredients').screenshot({ path: `test-results/design/${tag}-order-ingredients.png` });
  }
});
