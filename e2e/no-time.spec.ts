// Orders have a date only (owner 2026-12-18: «Убери время совсем, нужна только дата… не забудь про верстку»). A1, A22.
import { test, expect, type Page } from '@playwright/test';
import { isoIn } from './helpers.ts';

const ORIGIN = { origin: 'http://localhost:3999' };
const SHOTS = 'test-results/design';
const CLOCK = /\b\d{1,2}:\d{2}\b/;
const ua = (iso: string) => iso.split('-').reverse().join('.');

async function newOrder(page: Page, who: string, kg: string, days: number): Promise<number> {
  await page.goto('/orders/new');
  await page.locator('label.cakeopt', { hasText: 'Наполеон класичний' }).click();
  await page.getByLabel('Вага, кг').fill(kg);
  await page.getByLabel('Дата видачі').fill(ua(isoIn(days)));
  await page.getByLabel('Клієнт').fill(who);
  await page.getByRole('button', { name: 'Створити замовлення' }).click();
  await expect(page).toHaveURL(/t=created/);
  return Number(/\/orders\/(\d+)/.exec(page.url())![1]);
}
async function noSideScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}
/** the visible text of <main>, without the times of chat messages and history rows (when something happened, not a pickup time) and the client's own quoted words */
async function mainText(page: Page) {
  return page.locator('main').evaluate((m) => { const c = m.cloneNode(true) as HTMLElement; c.querySelectorAll('.ordermsgs, .list.small .muted, .tm, blockquote').forEach((x) => x.remove()); return c.innerText; });
}

test('the order form holds the date alone', async ({ page }) => {
  for (const [w, h] of [[390, 844], [1280, 800]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto('/orders/new');
    await expect(page.getByLabel('Час', { exact: true })).toHaveCount(0);
    await expect(page.locator('input[type=time], [name=dueTime]')).toHaveCount(0);
    const weight = (await page.locator('.grid2 > :has(#f-weight)').boundingBox())!;
    const date = (await page.locator('.grid2 > :has([name=dueDate])').boundingBox())!;
    const client = (await page.locator('.grid2 > :has(#f-clientName)').boundingBox())!;
    const row = (await page.locator('.grid2', { has: page.locator('#f-clientName') }).boundingBox())!;
    await page.screenshot({ path: `${SHOTS}/order-form-${w}.png`, fullPage: true });
    // the weight stepper takes the whole row; under it date | client on a laptop, date / client on a phone: no empty cell
    expect(Math.abs(weight.width - row.width)).toBeLessThan(2);
    expect(date.y).toBeGreaterThan(weight.y + weight.height - 1);
    if (w >= 641) {
      expect(Math.abs(date.y - client.y), 'date and client share a row').toBeLessThan(2);
      expect(Math.abs(date.x - row.x)).toBeLessThan(2); expect(Math.abs(client.x + client.width - (row.x + row.width))).toBeLessThan(2);
    } else {
      expect(client.y, 'the client is under the date').toBeGreaterThan(date.y + date.height - 1);
      for (const f of [date, client]) expect(Math.abs(f.width - row.width), 'full width').toBeLessThan(2);
    }
    await noSideScroll(page);
  }
});

test('layout at 390 and 1280', async ({ page }) => {
  const a = await newOrder(page, 'Ana Sem Hora', '1', 11);
  const b = await newOrder(page, 'Bea Sem Hora', '1,2', 11);
  // the order page: «Видача» is the date alone, the two tiles side by side
  for (const [w, h] of [[390, 844], [1280, 800]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`/orders/${a}`);
    const tile = page.locator('.tile', { hasText: 'Видача' });
    await expect(tile.locator('.v')).toHaveText(/^[А-ЯҐЄІЇ][а-яґєії’ʼ]{1,2}, \d{1,2} [а-яґєії]+$/);
    const t1 = (await tile.boundingBox())!; const t2 = (await page.locator('.tiles .tile').nth(1).boundingBox())!;
    expect(Math.abs(t1.y - t2.y)).toBeLessThan(2);
    expect(await mainText(page)).not.toMatch(CLOCK);
    await noSideScroll(page);
    if (w === 390) await page.screenshot({ path: `${SHOTS}/order-page-390.png`, fullPage: true });
  }
  // lists: no time, no dangling « · »
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/orders');
  const sub = page.locator('a.ocard', { hasText: 'Ana Sem Hora' }).locator('.sub');
  await expect(sub).toHaveText(/^1\sкг · Ana Sem Hora$/);
  expect(await mainText(page)).not.toMatch(CLOCK);
  await noSideScroll(page);
  await page.screenshot({ path: `${SHOTS}/orders-list-390.png`, fullPage: true });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/orders?view=calendar&month=${isoIn(11).slice(0, 7)}`);
  const ev = page.locator('a.cal-ev', { hasText: 'Наполеон' }).first();
  await expect(ev).toHaveText(/^Наполеон класичний$/);
  expect(await mainText(page)).not.toMatch(CLOCK);
  await page.screenshot({ path: `${SHOTS}/calendar-1280.png`, fullPage: true });
  await page.goto('/');
  expect(await mainText(page)).not.toMatch(CLOCK);
  await page.screenshot({ path: `${SHOTS}/today-1280.png`, fullPage: true });
  // a shared cake: merge screen and bake page show the date alone
  await page.goto(`/orders/${b}`);
  await page.getByRole('link', { name: 'Обʼєднати' }).first().click();
  await page.locator('label.row', { hasText: 'Ana Sem Hora' }).locator('input').check();
  await page.locator('label.row', { hasText: 'Bea Sem Hora' }).locator('input').check();
  await page.getByRole('button', { name: 'Порахувати' }).click();
  expect(await mainText(page)).not.toMatch(CLOCK);
  await page.getByRole('button', { name: 'Обʼєднати', exact: true }).click();
  await expect(page).toHaveURL(/\/bakes\/\d+/);
  expect(await mainText(page)).not.toMatch(CLOCK);
  await noSideScroll(page);
  await page.screenshot({ path: `${SHOTS}/bake-1280.png`, fullPage: true });
});

test('the voice card has the date alone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.request.post('/__test/voice', { data: { reset: true, intents: [{ action: 'order_create', cake: 'Медовик', weightKg: 1.5, relDays: 5, hour: 15, client: 'Clara Sem Hora' }] }, headers: ORIGIN });
  await page.goto('/');
  await page.getByRole('button', { name: 'Абелінья — голосовий помічник' }).click();
  const panel = page.getByRole('dialog', { name: 'Абелінья' });
  await panel.getByRole('textbox', { name: 'Написати Абеліньї' }).fill('новий медовик для Клари на третю');
  await panel.getByRole('button', { name: 'Надіслати' }).click();
  const card = panel.getByRole('group', { name: 'Нове замовлення' });
  await expect(card).toContainText('Медовик · 1,5 кг');
  await expect(card).not.toContainText(CLOCK);
  await expect(panel).not.toContainText('На котру годину?');
  await page.screenshot({ path: `${SHOTS}/voice-card-390.png` });
  await card.getByRole('button', { name: 'Підтвердити' }).click();
  await expect(panel.getByText('Замовлення створено.')).toBeVisible();
});
