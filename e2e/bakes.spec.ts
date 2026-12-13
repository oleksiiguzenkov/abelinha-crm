import { test, expect, type Page } from '@playwright/test';
import { isoIn } from './helpers.ts';

const ORIGIN = 'http://localhost:3999';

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

test('merge into one cake', async ({ page }) => {
  await newOrder(page, 'Joana Merge', '1', 3);
  await page.goto('/orders');
  await expect(page.getByRole('link', { name: 'Шматочками' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Обʼєднати' }).first().click();
  await page.locator('a.chip', { hasText: 'Наполеон класичний' }).click();
  // manual first: every active order of the cake is listed, nothing pre-ticked; one mode only
  await expect(page.locator('label.row', { hasText: 'Joana Merge' }).locator('input')).not.toBeChecked();
  await expect(page.locator('input[name=mode], input[name=reserve]')).toHaveCount(0);
  await page.locator('label.row', { hasText: 'Joana Merge' }).locator('input').check();
  await page.locator('label.row', { hasText: 'Maria Santos' }).locator('input').check();
  await page.getByRole('button', { name: 'Порахувати' }).click();
  await expect(page.locator('main')).toContainText(/Загальна вага\s*2,2\sкг/);
  await page.getByRole('button', { name: 'Обʼєднати', exact: true }).click();
  await expect(page).toHaveURL(/\/bakes\/\d+/);
  await expect(page.locator('main')).toContainText('Joana Merge');
  await expect(page.locator('main')).toContainText('Maria Santos');
  await expect(page.locator('main')).toContainText('Один торт');
  await expect(page.locator('main')).not.toContainText(/шматоч/i);
  // the weigh-in keeps the prices and reshares the cost
  await page.getByRole('link', { name: 'Зважити й закрити' }).click();
  await page.getByLabel('Реальна вага, кг').fill('2,3');
  await page.locator('#close-dlg').getByRole('button', { name: 'Закрити', exact: true }).click();
  await expect(page.locator('main')).toContainText('2,3 кг (зважено)');
});

test('merge marked orders', async ({ page }) => {
  const big = await newOrder(page, 'Big Mark', '2', 9);
  const small = await newOrder(page, 'Small Mark', '0,5', 9);
  await page.goto('/orders');
  const row = page.locator('a.ocard', { hasText: 'Small Mark' });
  await expect(row.locator('.chip', { hasText: 'можна обʼєднати' })).toBeVisible();
  await expect(page.locator('a.ocard', { hasText: 'Big Mark' }).locator('.chip', { hasText: 'можна обʼєднати' })).toHaveCount(0);
  await row.click();
  await expect(page).toHaveURL(new RegExp(`/orders/${small}`));
  await page.getByRole('link', { name: 'Обʼєднати' }).first().click();
  await expect(page.locator('label.row', { hasText: 'Small Mark' }).locator('input')).toBeChecked();
  await expect(page.locator('label.row', { hasText: 'Big Mark' }).locator('input')).toBeChecked();
  await expect(page.locator('main')).toContainText(/Загальна вага\s*2,5\sкг/);
  await page.getByRole('button', { name: 'Обʼєднати', exact: true }).click();
  await expect(page).toHaveURL(/\/bakes\/\d+/);
  await page.goto('/orders');
  await expect(page.locator('a.ocard', { hasText: 'Small Mark' }).locator('.chip', { hasText: 'можна обʼєднати' })).toHaveCount(0);
  void big;
});

test('proposal merge hint', async ({ page }) => {
  const day = isoIn(11);
  await newOrder(page, 'Hint Partner', '2', 11);
  for (const [dir, text] of [['in', `Olá! Queria um mil-folhas de 0,5 kg para ${day} às 15:00`], ['out', 'Combinado!']] as const) {
    const r = await page.request.post('/__test/ingest', { headers: { origin: ORIGIN }, data: { channel: 'whatsapp', chat: 'wa-hint', title: 'Hint Client', text, dir } });
    expect(r.ok()).toBe(true);
  }
  await page.goto('/');
  const card = page.locator('article.card.ai', { hasText: 'Hint Client' });
  const hint = card.getByRole('link', { name: /Обʼєднати з #\d+/ });
  await expect(hint).toBeVisible();
  await expect(card.getByRole('link', { name: 'Створити замовлення' })).toBeVisible();
  await hint.click();
  await expect(page.locator('main')).toContainText('обʼєднається лише після вашого підтвердження');
  await page.getByRole('button', { name: /Обʼєднати з #\d+/ }).click();
  await expect(page).toHaveURL(/\/bakes\/merge\?/);
  await expect(page.locator('main')).toContainText('Один торт:');
  await expect(page.locator('label.row', { hasText: 'Hint Partner' }).locator('input')).toBeChecked();
  // nothing merged yet: the owner confirms here
  await page.getByRole('button', { name: 'Обʼєднати', exact: true }).click();
  await expect(page).toHaveURL(/\/bakes\/\d+/);
  await expect(page.locator('main')).toContainText('Hint Partner');
});
