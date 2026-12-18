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
  // an order always has a client (owner 2026-12-18)
  await page.getByLabel('Клієнт').fill('Вага Мінімум');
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

test('recalculate without JS', async ({ browser }) => {
  const ctx = await browser.newContext({ javaScriptEnabled: false, storageState: '.tmp/e2e-state.json', baseURL: 'http://localhost:3999' });
  const page = await ctx.newPage();
  await page.goto('/orders/new');
  await page.locator('label.cakeopt', { hasText: 'Наполеон класичний' }).click();
  await page.getByLabel('Вага, кг').fill('2');
  await page.getByLabel('Упаковка, €').fill('3');
  await page.getByRole('button', { name: 'Порахувати' }).click();
  await expect(page.locator('.sumcol .quote')).toContainText('73,00');
  await expect(page.getByLabel('Вага, кг')).toHaveValue('2');
  await ctx.close();
});

test('field rows keep their inputs aligned', async ({ page }) => {
  const misaligned: string[] = [];
  for (const w of [430, 390, 360]) {
    await page.setViewportSize({ width: w, height: 844 });
    for (const url of ['/bakes/merge', '/orders/new', '/more/settings', '/orders?view=calendar']) {
      await page.goto(url);
      const bad = await page.evaluate(() => {
        const out: string[] = [];
        for (const g of document.querySelectorAll('.grid2, .grid3')) {
          const rows = new Map<number, { name: string; top: number }[]>();
          for (const f of g.querySelectorAll(':scope > .field')) {
            const el = f as HTMLElement; if (el.offsetParent === null) continue;
            const ctl = el.querySelector(':scope > :is(input, select, textarea, .stepper)') as HTMLElement | null; if (!ctl) continue;
            const key = Math.round(el.getBoundingClientRect().top);
            rows.set(key, [...(rows.get(key) ?? []), { name: ctl.getAttribute('name') ?? ctl.className, top: ctl.getBoundingClientRect().top }]);
          }
          for (const r of rows.values()) if (r.length > 1 && Math.max(...r.map((x) => x.top)) - Math.min(...r.map((x) => x.top)) > 1) out.push(r.map((x) => `${x.name}@${Math.round(x.top)}`).join(' '));
        }
        return out;
      });
      misaligned.push(...bad.map((b) => `${w} ${url}: ${b}`));
    }
  }
  expect(misaligned).toEqual([]);
});

test('chat reply placeholder fits on a phone', async ({ page }) => {
  await page.goto('/chats');
  const href = await page.locator('a.chatrow').first().getAttribute('href');
  for (const w of [390, 360, 1280, 1440]) {
    await page.setViewportSize({ width: w, height: 844 });
    await page.goto(href!);
    const r = await page.locator('#f-text').evaluate(async (el: HTMLTextAreaElement) => {
      await document.fonts.ready;
      const cs = getComputedStyle(el); const c = document.createElement('canvas').getContext('2d')!;
      c.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      return { text: el.placeholder, need: c.measureText(el.placeholder).width, room: el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) };
    });
    expect(r.need, `${w}: «${r.text}» fits`).toBeLessThanOrEqual(r.room);
    if (w === 1440) expect(r.text).toBe('Напишіть відповідь або попросіть ШІ');
    if (w === 1280) expect(r.text).toBe('Напишіть відповідь або попросіть ШІ'); // the mic moved beside «Згенерувати відповідь»: the field is wider
    if (w === 390) await page.screenshot({ path: `${OUT}/phone-chat-placeholder.png` });
  }
});

test('no-JS preview shows weight error', async ({ browser }) => {
  const ctx = await browser.newContext({ javaScriptEnabled: false, storageState: '.tmp/e2e-state.json', baseURL: 'http://localhost:3999' });
  const page = await ctx.newPage();
  await page.goto('/orders/new');
  await page.locator('label.cakeopt', { hasText: 'Наполеон класичний' }).click();
  for (const [w, msg] of [['abc', 'Перевірте вагу'], ['0,199', 'Вага від 200 г'], ['1000,001', 'не більше 1000 кг']] as const) {
    await page.getByLabel('Вага, кг').fill(w);
    await page.getByRole('button', { name: 'Порахувати' }).click();
    await expect(page).toHaveTitle(/^Помилка:/);
    await expect(page.locator('#e-weight')).toContainText(msg);
    await expect(page.locator('.errsum, [data-autofocus]').first()).toContainText(msg);
    await expect(page.getByLabel('Вага, кг')).toHaveValue(w);
  }
  await page.getByLabel('Вага, кг').fill('1000');
  await page.getByRole('button', { name: 'Порахувати' }).click();
  await expect(page).not.toHaveTitle(/^Помилка:/);
  await expect(page.locator('#e-weight')).toHaveCount(0);
  await ctx.close();
});

test('no markup text in the action bar; packaging and decor share a row', async ({ page }) => {
  // regression (owner screenshot 2026-12-13): noscript content showed as raw «<button …>Порахувати</button>» text
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/orders/new');
  const bar = page.locator('.sticky-actions');
  await expect(bar).toBeVisible();
  expect(await bar.innerText()).not.toMatch(/<button|Порахувати/);
  const pack = await page.getByLabel('Упаковка, €').boundingBox();
  const decor = await page.getByLabel('Декор, €').boundingBox();
  expect(Math.abs(decor!.y - pack!.y), 'same row on desktop').toBeLessThan(4);
  expect(decor!.x).toBeGreaterThan(pack!.x + pack!.width - 1);
});

test('no «Від 15,00 €» under decor', async ({ page }) => {
  // owner 2026-12-13: no decor minimum by default, so no hint
  await page.goto('/orders/new');
  await expect(page.locator('main')).not.toContainText('Від 15,00');
});
