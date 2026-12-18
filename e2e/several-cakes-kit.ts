// Two cakes agreed in one conversation (spec 2026-12-16-several-cakes): the same walk on the laptop and on the iPhone engine.
import { expect, type Page } from '@playwright/test';
import { incoming, isoIn } from './helpers.ts';

/** What the fake AI finds at its next look: one entry per cake. */
export async function finds(page: Page, next: Record<string, unknown>[]) {
  expect((await page.request.post('/__test/agreements', { data: { next }, headers: { origin: 'http://localhost:3999' } })).ok()).toBeTruthy();
}
export const twoCakes = () => [
  { cakeName: 'Червоний оксамит', weightKg: 1.5, dueDate: isoIn(6), wishes: 'з вишнею', agreedPriceEur: 45, quote: 'Можете сделать красный бархат с вишней?' },
  { cakeName: 'Медовик', weightKg: 1.5, dueDate: isoIn(6), quote: 'Ещё и медовик. Можно по 1.5 кг?' },
];
export async function talkAndFind(page: Page, chat: string, title: string): Promise<string> {
  const say = (dir: 'in' | 'out', text: string) => incoming(page, { channel: 'whatsapp', chat, title, text, dir });
  await say('in', 'Можете сделать красный бархат с вишней?');
  await say('out', 'С вишней стоимость будет 45€/кг');
  await say('in', 'Ещё и медовик. Можно по 1.5 кг?');
  await say('out', 'Смогу подготовить тортики к этому дню');
  await page.goto('/chats');
  await page.locator('a.chatrow', { hasText: title }).click();
  await recheck(page, twoCakes());
  return new URL(page.url()).pathname;
}
export async function recheck(page: Page, next: Record<string, unknown>[]) {
  await finds(page, next);
  await page.getByRole('button', { name: 'Дії з чатом' }).click();
  await page.getByRole('button', { name: 'Знайти замовлення в чаті' }).click();
  await expect(page).toHaveURL(/t=rechecked_/);
}
async function noSideScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

export async function twoCakesTwoOrders(page: Page, size: '390' | '1280') {
  const shot = (name: string) => page.screenshot({ path: `.tmp/shots/several-cakes-${name}-${size}.png`, fullPage: true });
  const title = `Клієнтка ${size}`;
  const chat = await talkAndFind(page, `wa-two-${size}`, title);
  const card = (name: string) => page.locator('.ai', { hasText: name });
  await expect(page.locator('.ai')).toHaveCount(2);
  await expect(card('Червоний оксамит · 1,5 кг')).toContainText('Побажання: з вишнею');
  await expect(card('Медовик · 1,5 кг')).not.toContainText('Побажання');
  await noSideScroll(page); await shot('chat');
  await page.goto('/');
  await expect(page.locator('.ai', { hasText: title })).toHaveCount(2);
  await noSideScroll(page); await shot('home');

  // the first cake: its agreed price, its wish, and no time passed off as agreed
  await page.locator('.ai', { hasText: title }).filter({ hasText: 'Червоний оксамит' }).getByRole('link', { name: 'Створити замовлення' }).click();
  await expect(page.locator('input[name=cakeId]:checked + *').locator('xpath=..')).toContainText('Червоний оксамит');
  await expect(page.getByLabel('Вага, кг')).toHaveValue('1,5');
  await expect(page.getByLabel('Домовлена ціна за 1 кг, €')).toHaveValue('45');
  await expect(page.getByText(/У чаті ви назвали 45,00\s€ за кг, а в каталозі 40,00\s€/)).toBeVisible();
  await expect(page.getByText(/про час не домовлялись/)).toHaveCount(0); // orders have a date only (2026-12-18)
  await expect(page.getByLabel('Час', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Нотатки')).toHaveValue('Побажання: з вишнею');
  await expect(page.locator('[data-quote-out]')).toContainText('67,50');
  // the dark banner: the hint can be read (4.5:1), the client is on a line of her own
  const banner = page.locator('form .ai').first();
  expect(await banner.getByText('Перевірте поля').evaluate((el) => {
    const lum = (c: string) => { const [r, g, b] = c.match(/[\d.]+/g)!.slice(0, 3).map((v) => { const x = Number(v) / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const [x, y] = [lum(getComputedStyle(el).color), lum(getComputedStyle(el.closest('.ai')!).backgroundColor)];
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  })).toBeGreaterThanOrEqual(4.5);
  const [head, who] = [await banner.locator('.label').boundingBox(), await banner.locator('.aiwho').boundingBox()];
  expect(who!.y).toBeGreaterThanOrEqual(head!.y + head!.height); expect(head!.height).toBeLessThan(30);
  await noSideScroll(page); await shot('form');
  await page.getByRole('button', { name: 'Створити замовлення' }).click();
  await expect(page).toHaveURL(/t=created/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Червоний оксамит');
  await expect(page.locator('.ordermsgs')).toContainText('красный бархат');

  // the second card is still right, also after one more look at the chat
  await page.goto(chat);
  await incoming(page, { channel: 'whatsapp', chat: `wa-two-${size}`, title, text: 'Спасибо, жду!' });
  await page.reload();
  await recheck(page, []);
  await expect(page.locator('.ai')).toHaveCount(1);
  await expect(page.locator('.ai')).toContainText('Медовик · 1,5 кг');
  await page.locator('.ai').getByRole('link', { name: 'Створити замовлення' }).click();
  await expect(page.getByLabel('Вага, кг')).toHaveValue('1,5');
  await expect(page.getByLabel('Домовлена ціна за 1 кг, €')).toHaveCount(0);
  await expect(page.locator('[data-quote-out]')).toContainText('49,50');
  await page.getByRole('button', { name: 'Створити замовлення' }).click();
  await expect(page).toHaveURL(/t=created/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Медовик');
  await expect(page.getByText('«Ещё и медовик. Можно по 1.5 кг?»')).toBeVisible();
  await noSideScroll(page); await shot('second-order');
  await page.goto(chat);
  await expect(page.locator('.ai')).toHaveCount(0);
  await expect(page.locator('a.ocard')).toHaveCount(2);
}
