import { test, expect, type Page } from '@playwright/test';
import { isoIn } from './helpers.ts';

// Close modal (plan 2026-12-13-close-modal): one native <dialog> for closing, real weight + «Непередбачені витрати, €».
const ORIGIN = 'http://localhost:3999';

async function newOrder(page: Page, who: string, kg: string, days = 5) {
  await page.goto('/orders/new');
  await page.locator('label.cakeopt', { hasText: 'Наполеон класичний' }).click();
  await page.getByLabel('Вага, кг').fill(kg);
  await page.getByLabel('Дата видачі').fill(isoIn(days));
  await page.getByLabel('Клієнт').fill(who);
  await page.getByRole('button', { name: 'Створити замовлення' }).click();
  await expect(page).toHaveURL(/t=created/);
  return Number(/\/orders\/(\d+)/.exec(page.url())![1]);
}
const isModal = (page: Page) => page.locator('#close-dlg').evaluate((d) => d.matches(':modal'));
const focusInside = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('#close-dlg'));

async function merged(page: Page, who: string) {
  const a = await newOrder(page, `${who} A`, '1', 6); const b = await newOrder(page, `${who} B`, '1,5', 6);
  const r = await page.request.post('/bakes/merge', { headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, data: `ids=${a}&ids=${b}&op=confirm`, maxRedirects: 0 });
  expect(r.status()).toBe(303);
  return Number(/\/bakes\/(\d+)/.exec(r.headers().location)![1]);
}

test('order close modal', async ({ page }) => {
  const id = await newOrder(page, 'Modal Close', '1,5');
  const url = page.url();
  await page.locator('a[data-dialog="close-dlg"]').first().click();
  await expect(page.locator('#close-dlg')).toBeVisible();
  expect(await isModal(page)).toBe(true);
  expect(await focusInside(page)).toBe(true);
  expect(page.url()).toBe(url);
  await expect(page.getByLabel('Реальна вага, кг')).toHaveValue('1,5');
  await expect(page.locator('#close-dlg')).toContainText('напр. коржі не вдалися й довелося переробити');
  // Esc cancels: nothing saved
  await page.keyboard.press('Escape');
  await expect(page.locator('#close-dlg')).toBeHidden();
  await page.reload();
  await expect(page.locator('main')).not.toContainText('Остаточна ціна');
  // «Скасувати» cancels too
  await page.locator('a[data-dialog="close-dlg"]').first().click();
  await page.locator('#close-dlg').getByRole('link', { name: 'Скасувати' }).click();
  await expect(page.locator('#close-dlg')).toBeHidden();
  await expect.poll(() => new URL(page.url()).pathname).toBe(`/orders/${id}`);
  // close with a real weight and unexpected costs
  await page.locator('a[data-dialog="close-dlg"]').first().click();
  await page.getByLabel('Реальна вага, кг').fill('1,6');
  await page.getByLabel(/Непередбачені витрати, €/).fill('12,50');
  await page.getByRole('radio', { name: /Готівка/ }).check();
  await page.locator('#close-dlg').getByRole('button', { name: 'Закрити', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/orders/${id}\\?t=closed`));
  await expect(page.locator('main')).toContainText('Остаточна ціна');
  await expect(page.locator('main')).toContainText(/Непередбачені витрати[\s\S]*12,50/);
  await expect(page.locator('#close-dlg')).toHaveCount(0);
});

test('no-JS close', async ({ page, browser }) => {
  const id = await newOrder(page, 'NoJS Close', '2');
  const ctx = await browser.newContext({ javaScriptEnabled: false, storageState: '.tmp/e2e-state.json', baseURL: ORIGIN });
  const p = await ctx.newPage();
  await p.goto(`/orders/${id}`);
  await expect(p.locator('#close-dlg')).toBeHidden();
  await p.locator('a[data-dialog="close-dlg"]').first().click();
  await expect(p).toHaveURL(new RegExp(`/orders/${id}/close$`));
  await expect(p.getByLabel('Реальна вага, кг')).toBeVisible();
  await p.getByLabel('Реальна вага, кг').fill('2,1');
  await p.getByLabel(/Непередбачені витрати, €/).fill('abc');
  await p.locator('#close-dlg').getByRole('button', { name: 'Закрити', exact: true }).click();
  await expect(p).toHaveTitle(/^Помилка/);
  await expect(p.locator('.errsum')).toBeVisible();
  await expect(p.getByLabel('Реальна вага, кг')).toHaveValue('2,1');
  await p.getByLabel(/Непередбачені витрати, €/).fill('5');
  await p.locator('#close-dlg').getByRole('button', { name: 'Закрити', exact: true }).click();
  await expect(p).toHaveURL(/t=closed/);
  await expect(p.locator('main')).toContainText(/Непередбачені витрати[\s\S]*5,00/);
  await ctx.close();
});

test('push link opens modal', async ({ page }) => {
  const id = await newOrder(page, 'Push Link', '1');
  await page.goto(`/orders/${id}/close`);
  await expect(page.locator('#close-dlg')).toBeVisible();
  expect(await isModal(page)).toBe(true);
  expect(await focusInside(page)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.locator('#close-dlg')).toBeHidden();
  await expect.poll(() => new URL(page.url()).pathname).toBe(`/orders/${id}`);
});

test('merged cake modal', async ({ page }) => {
  const bakeId = await merged(page, 'Merged Modal');
  await page.goto(`/bakes/${bakeId}`);
  await page.getByRole('link', { name: 'Зважити й закрити' }).click();
  expect(await isModal(page)).toBe(true);
  await page.getByLabel('Реальна вага, кг').fill('2,6');
  await page.getByLabel(/Непередбачені витрати, €/).fill('10');
  await page.locator('#close-dlg').getByRole('button', { name: 'Закрити', exact: true }).click();
  await expect(page.locator('main')).toContainText('2,6 кг (зважено)');
  await expect(page.locator('main')).toContainText(/Непередбачені витрати[\s\S]*10,00/);
});

test('close modal screens', async ({ page }) => {
  test.setTimeout(90_000);
  const id = await newOrder(page, 'Design Close', '1,5');
  const bakeId = await merged(page, 'Design Bake');
  for (const [w, h, tag] of [[430, 932, 'p430'], [390, 844, 'p390'], [360, 780, 'p360'], [1280, 800, 'laptop']] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const [name, url] of [['order-close', `/orders/${id}/close`], ['bake-close', `/bakes/${bakeId}/close`]] as const) {
      await page.goto(url);
      await page.evaluate(() => document.fonts.ready);
      expect(await isModal(page), `${tag} ${name}: modal`).toBe(true);
      const box = await page.locator('#close-dlg').boundingBox();
      expect(box!.x >= 0 && box!.x + box!.width <= w + 1, `${tag} ${name}: dialog inside the viewport`).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${tag} ${name}: no sideways scroll`).toBe(true);
      await page.screenshot({ path: `test-results/design/${tag}-${name}.png` });
    }
  }
});
