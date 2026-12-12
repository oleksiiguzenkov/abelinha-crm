import { test, expect } from '@playwright/test';

// Screenshots for the design review against DESIGN.md (kept under .tmp, gitignored).
const SHOTS: [string, string][] = [['today', '/'], ['orders', '/orders'], ['new-order', '/orders/new'], ['chats', '/chats']];

test('screenshots', async ({ page }) => {
  for (const [w, h, tag] of [[390, 844, 'phone'], [1180, 820, 'tablet']] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const [name, url] of SHOTS) {
      await page.goto(url);
      await page.evaluate(() => document.fonts.ready);
      const buf = await page.screenshot({ path: `.tmp/shots/${tag}-${name}.png`, fullPage: false });
      expect(buf.length).toBeGreaterThan(5000);
    }
  }
});

// compound-v:design check for the no-slice change: the hint card, the list mark, the one-mode merge screen and the no-JS weight error.
test('no-slice screens', async ({ page, browser }) => {
  test.setTimeout(90_000); // 6 full-page shots and 2 no-JS contexts
  const { isoIn } = await import('./helpers.ts');
  const day = isoIn(13);
  for (const [who, kg] of [['Design Big', '2'], ['Design Small', '0,5']] as const) {
    await page.goto('/orders/new');
    await page.locator('label.cakeopt', { hasText: 'Наполеон класичний' }).click();
    await page.getByLabel('Вага, кг').fill(kg);
    await page.getByLabel('Дата видачі').fill(day);
    await page.getByLabel('Клієнт').fill(who);
    await page.getByRole('button', { name: 'Створити замовлення' }).click();
    await expect(page).toHaveURL(/t=created/);
  }
  const small = Number(/\/orders\/(\d+)/.exec(page.url())![1]);
  for (const [dir, text] of [['in', `Olá! Queria um mil-folhas de 0,6 kg para ${day} às 15:00`], ['out', 'Combinado!']] as const) {
    await page.request.post('/__test/ingest', { headers: { origin: 'http://localhost:3999' }, data: { channel: 'telegram', chat: 'tg-design', title: 'Design Client', text, dir } });
  }
  const shots: [string, string][] = [['today', '/'], ['orders', '/orders'], ['merge', `/bakes/merge?ids=${small}`]];
  for (const [w, h, tag] of [[1280, 800, 'laptop'], [390, 844, 'phone']] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const [name, url] of shots) {
      await page.goto(url);
      await page.evaluate(() => document.fonts.ready);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${tag} ${name}: no sideways scroll`).toBe(true);
      await page.screenshot({ path: `test-results/design/${tag}-${name}.png`, fullPage: true });
    }
    const ctx = await browser.newContext({ javaScriptEnabled: false, storageState: '.tmp/e2e-state.json', baseURL: 'http://localhost:3999', viewport: { width: w, height: h } });
    const p = await ctx.newPage();
    await p.goto('/orders/new');
    await p.locator('label.cakeopt', { hasText: 'Наполеон класичний' }).click();
    await p.getByLabel('Вага, кг').fill('0,1');
    await p.getByRole('button', { name: 'Порахувати' }).click();
    await expect(p.locator('#e-weight')).toBeVisible();
    await p.screenshot({ path: `test-results/design/${tag}-nojs-weight-error.png`, fullPage: true });
    await ctx.close();
  }
  await expect(page.locator('main')).not.toContainText(/шматоч/i);
});

// compound-v:design check for the Jev gate / reply language run: chat (translation, confidence, AI details, dictation),
// the order's conversation and ingredients, and the Jev row in Підключення.
test('jev and language screens', async ({ page }) => {
  test.setTimeout(90_000);
  const { isoIn } = await import('./helpers.ts');
  for (const [dir, text] of [['in', `Olá! Queria um napoleão de 1,5 kg para ${isoIn(12)} às 16:00, com uma vela`], ['out', 'Combinado! Fica 52 €']] as const) {
    await page.request.post('/__test/ingest', { headers: { origin: 'http://localhost:3999' }, data: { channel: 'instagram', chat: 'ig-design-jev', title: 'Beatriz Design', text, dir } });
  }
  await page.goto('/chats');
  await page.locator('a.chatrow', { hasText: 'Beatriz Design' }).click();
  const chatUrl = new URL(page.url()).pathname;
  await page.getByRole('link', { name: 'Створити замовлення' }).first().click();
  await page.getByRole('button', { name: 'Створити замовлення' }).click();
  await expect(page).toHaveURL(/t=created/);
  const orderUrl = new URL(page.url()).pathname;
  await page.request.post('/__test/ingest', { headers: { origin: 'http://localhost:3999' }, data: { channel: 'instagram', chat: 'ig-design-jev', title: 'Beatriz Design', text: 'Posso pagar amanhã por MB Way?' } });
  for (const [w, h, tag] of [[1280, 800, 'laptop'], [390, 844, 'phone']] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const [name, url] of [['chat-jev', chatUrl], ['order-convo', orderUrl], ['connections-jev', '/more/connections#jev']] as const) {
      await page.goto(url);
      await page.evaluate(() => document.fonts.ready);
      if (name === 'chat-jev') { await page.locator('#ai-details summary').click(); }
      const wide = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1 ? ''
        : [...document.querySelectorAll('main *')].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1 && !e.closest('.tones, .seg, .sr-only')).slice(0, 4).map((e) => `${e.tagName}.${e.className}#${e.closest("[id]")?.id}`).join(' | '));
      expect(wide, `${tag} ${name}: no sideways scroll`).toBe('');
      await page.screenshot({ path: `test-results/design/${tag}-${name}.png`, fullPage: name !== 'chat-jev' });
    }
  }
});
