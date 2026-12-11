import { test, expect } from '@playwright/test';
import { isoIn } from './helpers.ts';

// «Нове замовлення» (plan 2026-12-11-new-order-form): live price block, no oven / recipient / «Порахувати»,
// one packaging price, full-width client field on phone, and the form still works without JS.

const OUT = '.tmp/test-results/design';

test('live price', async ({ page }) => {
  let quotes = 0;
  page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === '/orders/quote') quotes++; });
  await page.goto('/orders/new');
  await expect(page.getByRole('button', { name: 'Порахувати' })).toHaveCount(0);
  await expect(page.getByLabel(/Духовка/)).toHaveCount(0);
  await expect(page.getByLabel(/Хто забере/)).toHaveCount(0);
  await expect(page.locator('.sumcol')).toHaveAttribute('aria-live', 'polite');
  await page.locator('label.cakeopt', { hasText: 'Наполеон класичний' }).click();
  const weight = page.getByLabel('Вага, кг');
  await weight.fill('');
  quotes = 0;
  await weight.pressSequentially('2,000', { delay: 40 });
  const quote = page.locator('.sumcol .quote');
  await expect(quote).toContainText('70,00');
  await page.waitForTimeout(500);
  expect(quotes, 'debounced: five keystrokes, at most two requests').toBeLessThanOrEqual(2);
  await expect(quote).not.toContainText('Електрика духовки');
  await expect(quote.locator('.lines').first()).not.toContainText('Духовка');
  // packaging adds to the price and to the cost
  await page.getByLabel('Упаковка, €').fill('4,50');
  await expect(quote).toContainText('74,50');
  await expect(quote.locator('.lines').nth(1)).toContainText('Упаковка');
  // the stepper changes the weight and the price follows
  await page.getByRole('button', { name: /Більше на 0,5/ }).click();
  await expect(weight).toHaveValue('2,5');
  await expect(quote).toContainText('92,00');
  // the page was never reloaded and saving stores what was shown
  await page.getByLabel('Дата видачі').fill(isoIn(5));
  await page.getByLabel('Клієнт').fill('Live Preço');
  await page.getByRole('button', { name: 'Створити замовлення' }).click();
  await expect(page).toHaveURL(/\/orders\/\d+\?t=created/);
  await expect(page.locator('.sumcol .quote')).toContainText('92,00');
});

test('weight below 200 g is refused in the browser', async ({ page }) => {
  await page.goto('/orders/new');
  await page.locator('label.cakeopt', { hasText: 'Наполеон класичний' }).click();
  await page.getByLabel('Вага, кг').fill('0,199');
  await page.getByLabel('Дата видачі').fill(isoIn(5));
  await page.getByRole('button', { name: 'Створити замовлення' }).click();
  await expect(page.locator('#e-weight')).toContainText('Вага від 200 г');
  await expect(page.getByLabel('Вага, кг')).toHaveValue('0,199');
  await page.getByLabel('Вага, кг').fill('0,2');
  await page.getByRole('button', { name: 'Створити замовлення' }).click();
  await expect(page).toHaveURL(/\/orders\/\d+\?t=(created|updated)/);
});

test('client field full width on phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/orders/new');
  const row = await page.locator('main form .grid2').first().boundingBox();
  const client = await page.locator('#f-clientName').boundingBox();
  expect(Math.abs(client!.width - row!.width)).toBeLessThanOrEqual(2);
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/orders/new');
  const row2 = await page.locator('main form .grid2').first().boundingBox();
  const client2 = await page.locator('#f-clientName').boundingBox();
  expect(client2!.width).toBeLessThan(row2!.width * 0.6);
});

test('works without JS', async ({ browser }) => {
  const ctx = await browser.newContext({ javaScriptEnabled: false, storageState: '.tmp/e2e-state.json', baseURL: 'http://localhost:3999' });
  const page = await ctx.newPage();
  await page.goto('/orders/new');
  await page.locator('label.cakeopt', { hasText: 'Наполеон класичний' }).click();
  await page.getByLabel('Вага, кг').fill('1');
  await page.getByLabel('Дата видачі').fill(isoIn(6));
  await page.getByLabel('Клієнт').fill('Sem JS');
  await page.getByRole('button', { name: 'Створити замовлення' }).click();
  await expect(page).toHaveURL(/\/orders\/\d+\?t=created/);
  await expect(page.locator('main')).toContainText('Sem JS');
  await ctx.close();
});

test('screenshots', async ({ page }) => {
  for (const [w, h, tag] of [[390, 844, 'phone'], [1280, 800, 'laptop']] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto('/orders/new');
    await page.locator('label.cakeopt', { hasText: 'Наполеон класичний' }).click();
    await page.getByLabel('Вага, кг').fill('1,5');
    await page.getByLabel('Упаковка, €').fill('4');
    await expect(page.locator('.sumcol .quote')).toContainText('Упаковка');
    await page.screenshot({ path: `${OUT}/${tag}-new-order.png`, fullPage: true });
    await page.getByLabel('Вага, кг').fill('0,1');
    await page.getByRole('button', { name: 'Створити замовлення' }).click();
    await expect(page.locator('.errsum')).toBeVisible();
    await page.screenshot({ path: `${OUT}/${tag}-new-order-error.png`, fullPage: true });
  }
});
