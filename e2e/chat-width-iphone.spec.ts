import { test, expect } from '@playwright/test';
import { incoming, isoIn } from './helpers.ts';

// Owner 2026-12-17 (screenshot): the chat stood shifted sideways on an iPhone. Nothing may be wider than the screen,
// and no field may be under 16px: iOS zooms the page in on such a field and leaves it zoomed.
test.use({ viewport: { width: 430, height: 932 } });

const LINK = 'https://example.com/' + 'a1b2c3d4'.repeat(12);

test('iphone: a chat with a long link is exactly as wide as the screen', async ({ page }) => {
  await incoming(page, { channel: 'whatsapp', chat: 'wide-1', title: 'Klient Wide', text: `Olá ${LINK}` });
  await incoming(page, { channel: 'whatsapp', chat: 'wide-1', title: 'Klient Wide', text: `Вітаю ${LINK} чекаю`, dir: 'out' });
  await page.goto('/chats');
  await page.getByRole('link', { name: /Klient Wide/ }).first().click();
  await expect(page.locator('#composer')).toBeVisible();
  const wide = await page.evaluate(() => {
    const w = innerWidth;
    return { page: document.documentElement.scrollWidth - w, els: [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > w + 1 || r.left < -1) && !e.closest('.sr-only, .skip, .tabs, .scroll-x'); }).map((e) => `${e.tagName}.${e.className}`).slice(0, 10) };
  });
  expect(wide).toEqual({ page: 0, els: [] });
});

test('iphone: no field is small enough for iOS to zoom in on it', async ({ page }) => {
  const recipe = async () => { await page.goto('/recipes'); return page.locator('a.card').first().getAttribute('href'); };
  const r = await recipe();
  await page.goto('/chats');
  const chat = await page.locator('a[href^="/chats/"]').first().getAttribute('href');
  const bad: string[] = [];
  for (const url of ['/', '/chats', chat!, '/orders', '/orders/new', '/shopping', '/recipes', r!, `${r}/edit`, '/prices', '/prices/new', '/more', '/more/connections', '/clients']) {
    await page.goto(url);
    bad.push(...await page.evaluate((u) => [...document.querySelectorAll('input, select, textarea')]
      .filter((e) => !['hidden', 'checkbox', 'radio', 'file', 'submit', 'button', 'range'].includes((e as HTMLInputElement).type) && parseFloat(getComputedStyle(e).fontSize) < 16)
      .map((e) => `${u} ${e.tagName} ${e.getAttribute('name')} ${getComputedStyle(e).fontSize}`), url));
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (over > 0) bad.push(`${url} wider by ${over}`);
  }
  expect(bad).toEqual([]);
});

test('iphone: the installed app keeps its scale', async ({ page }) => {
  // the engine here is never display-mode: standalone, so the rule itself is checked
  await page.goto('/chats');
  const rule = await page.evaluate(() => [...document.styleSheets].flatMap((s) => [...s.cssRules])
    .filter((r): r is CSSMediaRule => r instanceof CSSMediaRule && r.conditionText.includes('standalone')).map((r) => r.cssText).join(' '));
  expect(rule).toMatch(/html\s*{\s*touch-action: pan-x pan-y/);
});

test('iphone: a link in order notes or in a notification does not widen the page (review 212839 F1, F2)', async ({ page }) => {
  const ua = (iso: string) => iso.split('-').reverse().join('.');
  await page.goto('/orders/new');
  await page.locator('.cakeopt').first().click();
  await page.locator('#f-weight').fill('1,5'); await page.getByLabel('Дата видачі').fill(ua(isoIn(9))); await page.getByLabel('Клієнт').fill('Klient Notes');
  await page.getByLabel(/Нотатки/).fill(`Фото-зразок: ${LINK}`);
  await page.locator('form button[type=submit].primary').last().click();
  await expect(page).toHaveURL(/\/orders\/\d+\?t=created/);
  const order = new URL(page.url()).pathname;
  await incoming(page, { channel: 'whatsapp', chat: 'wide-2', title: 'Klient Note', text: `Ось приклад ${LINK}` });
  const over: string[] = [];
  for (const w of [375, 430]) {
    await page.setViewportSize({ width: w, height: 900 });
    for (const url of [order, `${order}/close`, '/notifications']) {
      await page.goto(url);
      const x = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (x > 0) over.push(`${w} ${url} wider by ${x}`);
    }
  }
  expect(over).toEqual([]);
});
