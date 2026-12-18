// Абелінья in a real browser (spec 2026-12-18): the bee, the panel, cards, choices, questions, settings, «Інше».
// The microphone is Chrome's fake device fed with a silent file; the words come from the fake brain (/__test/voice).
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';

const SILENT = path.resolve('.tmp/e2e-silence.wav');
function silentWav(seconds: number) {
  const n = 8000 * seconds; const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  return b;
}
fs.mkdirSync(path.dirname(SILENT), { recursive: true });
fs.writeFileSync(SILENT, silentWav(30));
test.use({ permissions: ['microphone'], launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${SILENT}`, '--autoplay-policy=no-user-gesture-required'] } });

const ORIGIN = { origin: 'http://localhost:3999' };
async function hear(page: Page, ...intents: Record<string, unknown>[]) {
  const r = await page.request.post('/__test/voice', { data: { reset: true, intents }, headers: ORIGIN });
  expect(r.ok()).toBeTruthy();
}
async function more(page: Page, ...intents: Record<string, unknown>[]) {
  await page.request.post('/__test/voice', { data: { intents }, headers: ORIGIN });
}
const bee = (page: Page) => page.getByRole('button', { name: 'Абелінья — голосовий помічник' });
const panel = (page: Page) => page.getByRole('dialog', { name: 'Абелінья' });
async function say(page: Page, text: string) {
  await panel(page).getByRole('textbox', { name: 'Написати Абеліньї' }).fill(text);
  await panel(page).getByRole('button', { name: 'Надіслати' }).click();
}
/** a new order by voice, confirmed: returns its id */
async function newOrder(page: Page, client: string, days: number, kg = 1.5): Promise<number> {
  await hear(page, { action: 'order_create', cake: 'Медовик', weightKg: kg, relDays: days, hour: 6, client });
  await page.goto('/');
  await bee(page).click();
  await say(page, `новий заказ, медовик, для ${client}`);
  const card = panel(page).getByRole('group', { name: 'Нове замовлення' });
  await card.getByRole('button', { name: 'Підтвердити' }).click();
  const link = panel(page).getByRole('link', { name: 'Відкрити замовлення' });
  await expect(link).toBeVisible();
  return Number((await link.getAttribute('href'))!.split('/').pop());
}

test('bee on every page', async ({ page }) => {
  for (const url of ['/', '/orders', '/shopping', '/chats', '/more/settings']) {
    await page.goto(url);
    await expect(bee(page)).toBeVisible();
  }
  await bee(page).click();
  await expect(panel(page)).toBeVisible();
  const ctx = await page.context().browser()!.newContext({ baseURL: 'http://localhost:3999', storageState: { cookies: [], origins: [] } });
  const anon = await ctx.newPage();
  await anon.goto('/login');
  await expect(bee(anon)).toHaveCount(0);
  await ctx.close();
});

test('new order by voice', async ({ page }) => {
  await hear(page, { action: 'order_create', cake: 'медовик', weightKg: 1.5, relDays: 4, hour: 6, client: 'Міра Е2Е' });
  await page.goto('/orders');
  await bee(page).click();
  await say(page, 'новий заказ, медовик, півтора кіло, для Міри, на шосту');
  await expect(panel(page).getByText(/немає серед клієнтів\. Створити нову клієнтку/)).toBeVisible();
  const card = panel(page).getByRole('group', { name: 'Нове замовлення' });
  await expect(card).toContainText('Медовик · 1,5 кг');
  await expect(card).not.toContainText('18:00'); // a time said is ignored (2026-12-18)
  await expect(card).toContainText('Новий клієнт: Міра Е2Е');
  await card.getByRole('button', { name: 'Підтвердити' }).click();
  await expect(panel(page).getByText('Замовлення створено.')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Підтвердити' })).toBeDisabled();
  await panel(page).getByRole('link', { name: 'Відкрити замовлення' }).click();
  await expect(page.locator('main')).toContainText('Міра Е2Е');
  await expect(page.locator('main')).toContainText('через Абелінью');
});

test('prepayment by voice', async ({ page }) => {
  const id = await newOrder(page, 'Ліна Передоплата', 5);
  await hear(page, { action: 'order_prepay', client: 'Ліна Передоплата', amountEur: 20 });
  await page.goto(`/orders/${id}`);
  await bee(page).click();
  await say(page, 'Ліна закинула 20 євро передоплати');
  const card = panel(page).getByRole('group', { name: /^Передоплата 20,00/ });
  await expect(card).toContainText('Медовик · 1,5 кг');
  await card.getByRole('button', { name: 'Підтвердити' }).click();
  await expect(panel(page).getByText('Передоплату записано.')).toBeVisible();
  await page.goto(`/orders/${id}`);
  await expect(page.locator('main')).toContainText(/передоплату отримано: 20,00.€ — через Абелінью/);
});

test('asks which order', async ({ page }) => {
  await newOrder(page, 'Оля Двічі', 6);
  await newOrder(page, 'Оля Двічі', 8, 2);
  await hear(page, { action: 'order_prepay', client: 'Оля Двічі', amountEur: 10 });
  await page.goto('/');
  await bee(page).click();
  await say(page, 'Оля дала 10 євро');
  await expect(panel(page).getByText(/2 замовлення\. Яке саме\?/)).toBeVisible();
  const choices = panel(page).locator('.bee-choices button');
  await expect(choices).toHaveCount(2);
  await choices.filter({ hasText: '2 кг' }).click();
  const card = panel(page).getByRole('group', { name: /^Передоплата 10,00/ });
  await expect(card).toContainText('Медовик · 2 кг');
});

test('close button', async ({ page }) => {
  await hear(page, { action: 'order_prepay', client: 'Нікого Немає', amountEur: 10 });
  await page.goto('/');
  await bee(page).click();
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
  await expect(bee(page)).toBeFocused();
  await bee(page).click();
  await panel(page).getByRole('button', { name: 'Закрити Абелінью' }).click();
  await expect(panel(page)).toBeHidden();
  // «стоп» closes too
  await hear(page);
  await bee(page).click();
  await say(page, 'стоп');
  await expect(panel(page).getByText('Добре, скасувала.')).toBeVisible();
});

test('question', async ({ page }) => {
  await newOrder(page, 'Віка Питання', 9);
  await hear(page, { action: 'q_order', client: 'Віка Питання' });
  await page.goto('/');
  await bee(page).click();
  await say(page, 'що з замовленням Віки');
  await expect(panel(page).getByText(/^Медовик 1,5 кг для .*статус «Нове», без передоплати\./)).toBeVisible();
  await expect(panel(page).locator('.bee-card')).toHaveCount(0);
});

test('free item by hand', async ({ page }) => {
  await page.goto('/shopping');
  const free = page.locator('#free');
  await free.getByLabel('Що ще купити').fill('Харчова плівка');
  await free.getByLabel(/^Скільки/).fill('1 рулон');
  await free.getByRole('button', { name: 'Додати' }).click();
  await expect(page.locator('#free')).toContainText('Харчова плівка');
  for (const p of ['/shopping?period=sunday', '/shopping?period=week']) { await page.goto(p); await expect(page.locator('#free')).toContainText('Харчова плівка'); }
});

test('settings voice', async ({ page }) => {
  await page.goto('/more/settings#voice');
  const box = page.locator('#voice');
  await box.getByRole('button', { name: 'Підібрати голос' }).click();
  await expect(page.locator('#voice')).toContainText('Софія');
  await page.locator('#voice li', { hasText: 'Софія' }).getByRole('button', { name: 'Обрати' }).click();
  await expect(page.locator('.toast')).toBeVisible();
  await expect(page.locator('#voice li', { hasText: 'Софія' }).getByRole('button', { name: 'Обрано' })).toBeVisible();
  const sample = page.locator('#voice li', { hasText: 'Олена' }).getByRole('button', { name: 'Прослухати' });
  const r = page.waitForResponse('**/more/voice/sample');
  await sample.click();
  expect((await r).status()).toBe(200);
});

test('silence stops listening', async ({ page }) => {
  test.setTimeout(45_000);
  await hear(page);
  await page.goto('/');
  await bee(page).click();
  await expect(bee(page)).toHaveAttribute('data-state', 'listening');
  await expect(panel(page).locator('[data-bee-state]')).toContainText('Не чую', { timeout: 12_000 });
  await expect(bee(page)).toHaveAttribute('data-state', 'idle');
  await expect(panel(page)).toBeVisible();
  // a tap on the bee continues; a second tap sends what was recorded
  await more(page, { kind: 'outside' });
  await bee(page).click();
  await expect(bee(page)).toHaveAttribute('data-state', 'listening');
  await say(page, 'яка погода');
  await expect(panel(page).getByText('Я допомагаю лише з CRM: замовлення, закупи, клієнти й рецепти.')).toBeVisible();
  await expect(panel(page).getByText('яка погода')).toBeVisible();
});

test('reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await hear(page);
  await page.goto('/');
  await bee(page).click();
  await expect(bee(page)).toHaveAttribute('data-state', 'listening');
  const anim = await bee(page).evaluate((b) => [getComputedStyle(b, '::after').animationName, getComputedStyle(b.querySelector('img')!).animationName]);
  expect(anim).toEqual(['none', 'none']);
});

test('accessible bee', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/orders');
  const b = await bee(page).boundingBox(); const fab = await page.locator('.fab').boundingBox(); const tab = await page.locator('.tabbar').boundingBox();
  expect([Math.round(b!.width), Math.round(b!.height)]).toEqual([56, 56]);
  expect(b!.y + b!.height).toBeLessThanOrEqual(tab!.y);
  expect(b!.y + b!.height).toBeLessThanOrEqual(fab!.y); // clear of «+»
  await bee(page).focus();
  await page.keyboard.press('Enter');
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).getByRole('button', { name: 'Закрити Абелінью' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
  await page.setViewportSize({ width: 320, height: 700 });
  for (const url of ['/', '/shopping']) {
    await page.goto(url); await bee(page).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test('screenshots', async ({ page }) => {
  const id = await newOrder(page, 'Рита Екран', 7);
  for (const [w, h] of [[1280, 860], [390, 844]]) {
    await page.setViewportSize({ width: w, height: h });
    await hear(page, { action: 'order_prepay', client: 'Рита Екран', amountEur: 20 });
    await page.goto(`/orders/${id}`);
    await page.screenshot({ path: `.tmp/voice-bee-${w}.png` });
    await bee(page).click();
    await say(page, 'Рита дала 20 євро');
    await expect(panel(page).locator('.bee-card')).toBeVisible();
    await page.screenshot({ path: `.tmp/voice-card-${w}.png` });
    await more(page, { action: 'order_delete', client: 'Рита Екран' });
    await say(page, 'видали замовлення Рити');
    await expect(panel(page).getByRole('button', { name: 'Так, видалити' })).toBeVisible();
    await page.screenshot({ path: `.tmp/voice-danger-${w}.png` });
    await page.goto('/shopping'); await page.screenshot({ path: `.tmp/voice-shopping-${w}.png` });
    await page.goto('/more/settings#voice'); await page.screenshot({ path: `.tmp/voice-settings-${w}.png` });
  }
});

test('payments question shows lines', async ({ page }) => {
  const id = await newOrder(page, 'Ніна Оплата', 7);
  await hear(page, { action: 'order_prepay', client: 'Ніна Оплата', amountEur: 15 });
  await page.goto(`/orders/${id}`);
  await bee(page).click();
  await say(page, 'Ніна дала 15 євро');
  await panel(page).getByRole('group', { name: /^Передоплата 15,00/ }).getByRole('button', { name: 'Підтвердити' }).click();
  await expect(panel(page).getByText('Передоплату записано.')).toBeVisible();
  await hear(page, { action: 'q_paid', client: 'Ніна Оплата', relDays: 0 });
  await say(page, 'Сьогодні отримала передоплату від Ніни. Скільки вона складала?');
  await expect(panel(page).getByText(/^Сьогодні від Ніни Оплата отримано 15,00.€: 1 передоплата\./)).toBeVisible();
  const info = panel(page).getByRole('group', { name: 'Оплати' });
  await expect(info).toContainText(/Ніна Оплата — Медовик 1,5 кг, на \d+ \S+: передоплата 15,00.€/);
  await expect(info.getByRole('button')).toHaveCount(0);
  // an understood request she cannot do: the honest reply with the quote, never «Не розчула»
  await more(page, { kind: 'cant' });
  await say(page, 'надрукуй мені чек');
  await expect(panel(page).getByText(/^Почула: «надрукуй мені чек»\. Такого я поки не вмію\./)).toBeVisible();
  await expect(panel(page).getByText('Не розчула, повторіть, будь ласка.')).toHaveCount(0);
});

test('design screenshots questions', async ({ page }) => {
  for (const [w, h] of [[1280, 800], [390, 844]]) {
    await page.setViewportSize({ width: w, height: h });
    await hear(page, { action: 'q_paid', period: 'week' });
    await page.goto('/orders');
    await bee(page).click();
    await say(page, 'скільки оплат за тиждень');
    await expect(panel(page).getByText(/^З \d+ /)).toBeVisible();
    await page.screenshot({ path: `.tmp/design/voice-paid-${w}.png` });
    await page.goto('/orders');
    await page.screenshot({ path: `.tmp/design/orders-bee-${w}.png` });
  }
});
