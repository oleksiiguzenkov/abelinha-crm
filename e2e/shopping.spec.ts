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
  const butter = () => page.locator('.shop > li', { hasText: 'Масло 82%' });
  // part at home (owner 2026-12-13: «А что если есть только часть?»)
  await butter().locator('summary', { hasText: 'Є вдома' }).click();
  await butter().getByLabel('Скільки є вдома, г').fill('300');
  await butter().getByRole('button', { name: 'Зберегти' }).click();
  await expect(butter().locator('summary')).toHaveText('Вдома: 300 г');
  await expect(butter().locator('.sub').first()).toContainText('вдома 300 г');
  expect(await page.locator('main p.muted').first().textContent()).not.toBe(before);
  // everything at home, then nothing again
  await butter().locator('summary').click();
  await butter().getByRole('button', { name: 'Усе є' }).click();
  await expect(butter().locator('summary')).toHaveText('Вдома: усе');
  await butter().locator('summary').click();
  await butter().getByRole('button', { name: 'Нічого' }).click();
  await expect(butter().locator('summary')).toHaveText('Є вдома');
  expect(await page.locator('main p.muted').first().textContent()).toBe(before);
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

test('one «Є вдома» panel at a time; a click elsewhere or Esc closes it (owner 2026-12-14: «что за верстка?»)', async ({ page }) => {
  await page.goto('/shopping?period=week');
  const a = page.locator('.shop > li', { hasText: 'Масло 82%' }).locator('details.home');
  const b = page.locator('.shop > li', { hasText: 'Яйця L' }).locator('details.home');
  await a.locator('summary').click();
  await expect(a).toHaveAttribute('open', '');
  await expect(a.locator('input[name=qty]')).toBeFocused();
  await b.locator('summary').click();
  await expect(b).toHaveAttribute('open', '');
  await expect(a).not.toHaveAttribute('open', '');
  await page.locator('main h1, main .topbar').first().click();
  await expect(b).not.toHaveAttribute('open', '');
  await a.locator('summary').click();
  await page.keyboard.press('Escape');
  await expect(a).not.toHaveAttribute('open', '');
  await expect(a.locator('summary')).toBeFocused();
});

test('a tick saves in place and the page does not jump (owner 2026-12-14: «страница прыгает вверх»)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto('/shopping?period=week');
  const row = () => page.locator('.shop > li', { hasText: 'Яйця L' });
  await page.waitForFunction(() => [...document.images].every((i) => i.complete));
  await row().scrollIntoViewIfNeeded();
  // the row 120 px below the top, its tick fully on screen (Playwright would scroll a half-hidden button itself)
  const rowTop = (await row().boundingBox())!.y;
  await page.evaluate((d) => scrollBy(0, d), rowTop - 120);
  const y = await page.evaluate(() => scrollY);
  expect(y).toBeGreaterThan(100);
  const top = async () => (await row().boundingBox())!.y;
  const top0 = await top();
  const was = (await row().getAttribute('class'))!.includes('done');
  let navigated = false; page.on('framenavigated', () => { navigated = true; });
  const saved = page.waitForResponse((r) => r.url().includes('/shopping/'));
  await row().locator('button.check').click();
  await expect(row()).toHaveClass(was ? /^(?!.*done)/ : /done/);
  await saved;
  expect(navigated).toBe(false);
  expect(Math.abs((await top()) - top0)).toBeLessThanOrEqual(2); // the row stays where it was on screen
  await page.reload();
  await expect(row()).toHaveClass(was ? /^(?!.*done)/ : /done/);
  // back as it was; «Є вдома» saves with a reload and comes back to the same place
  const saved2 = page.waitForResponse((r) => r.url().includes('/shopping/'));
  await row().locator('button.check').click();
  await expect(row()).toHaveClass(was ? /done/ : /^(?!.*done)/);
  await saved2;
  await row().locator('summary').click();
  const y2 = await page.evaluate(() => scrollY);
  await row().getByRole('button', { name: 'Нічого' }).or(row().getByRole('button', { name: 'Зберегти' })).first().click();
  await page.waitForLoadState('load');
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(Math.max(0, y2 - 400));
});
