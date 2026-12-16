import { test, expect, type Browser, type Page } from '@playwright/test';
import { incoming, login } from './helpers.ts';
import { PULL, at, drag, expectKept, expectReload, fakeDrag, finger, mark, note, phone, recordBadge } from './pwa-kit.ts';

const HEAD = '.topbar h1';
const unread = async (page: Page) => ((await (await page.request.get('/chats/unread')).json()) as { n: number }).n;
async function chatWith(page: Page, chat: string, title: string): Promise<string> {
  await incoming(page, { channel: 'telegram', chat, title, text: 'Olá, bom dia' });
  await page.goto('/chats');
  return new URL((await page.locator('a.chatrow', { hasText: title }).first().getAttribute('href'))!, 'http://x').pathname;
}
const pullPage = async (browser: Browser, url: string) => { const p = await phone(browser, { installed: true }); await p.page.goto(url); await p.page.evaluate(() => scrollTo(0, 0)); await mark(p.page); return p; };

// ---------- splash
test('splash art', async ({ page }) => {
  await page.goto('/');
  const px = await page.evaluate(async () => {
    const out: { href: string; corners: number[][]; middleDiffers: boolean }[] = [];
    for (const l of document.querySelectorAll<HTMLLinkElement>('link[rel=apple-touch-startup-image]')) {
      const i = new Image(); i.src = l.href; await i.decode();
      const c = document.createElement('canvas'); c.width = i.width; c.height = i.height;
      const g = c.getContext('2d')!; g.drawImage(i, 0, 0);
      const p = (x: number, y: number) => [...g.getImageData(x, y, 1, 1).data.slice(0, 3)];
      const mid = g.getImageData(i.width / 2 - 100, i.height / 2 - 100, 200, 200).data;
      let other = 0; for (let k = 0; k < mid.length; k += 4) if (Math.abs(mid[k] - 0xfb) + Math.abs(mid[k + 1] - 0xf6) + Math.abs(mid[k + 2] - 0xec) > 60) other++;
      out.push({ href: l.href, corners: [p(0, 0), p(i.width - 1, 0), p(0, i.height - 1), p(i.width - 1, i.height - 1)], middleDiffers: other > 500 });
    }
    return out;
  });
  expect(px.length).toBe(14);
  for (const s of px) { for (const c of s.corners) expect(c, s.href).toEqual([0xfb, 0xf6, 0xec]); expect(s.middleDiffers, `${s.href} has the logo`).toBe(true); }
});

// ---------- badge
test('badge follows unread chats', async ({ browser }) => {
  const { ctx, page } = await phone(browser, { installed: true });
  const url = await chatWith(page, 'pwa-a', 'Pwa Ana');
  await incoming(page, { channel: 'telegram', chat: 'pwa-b', title: 'Pwa Bea', text: 'Olá' });
  const badge = await recordBadge(ctx);
  const before = await unread(page);
  expect(before).toBeGreaterThanOrEqual(2);
  await page.goto('/orders');
  await expect.poll(() => badge.at(-1)).toBe(before);
  await expect(page.locator('.tabbar a[href="/chats"] .badge')).toHaveText(String(before));
  // opening the chat reads it: the icon and «Чати» both go down by one, without another visit
  await page.goto(url);
  await expect.poll(() => badge.at(-1)).toBe(before - 1);
  expect(await unread(page)).toBe(before - 1);
  if (before - 1) await expect(page.locator('.tabbar a[href="/chats"] .badge')).toHaveText(String(before - 1));
  // read everything: cleared at 0
  await page.goto('/chats');
  for (const href of await page.locator('a.chatrow').evaluateAll((as) => as.map((a) => a.getAttribute('href')))) await page.request.post(`${href}/read`, { headers: { origin: 'http://localhost:3999' } });
  await page.goto('/orders');
  await expect.poll(() => badge.at(-1)).toBe(0);
  await expect(page.locator('.tabbar a[href="/chats"] .badge')).toHaveCount(0);
  await ctx.close();
});

test('badge syncs on return', async ({ browser }) => {
  const { ctx, page } = await phone(browser, { installed: true });
  const badge = await recordBadge(ctx);
  await page.goto('/orders');
  await expect.poll(() => badge.length).toBeGreaterThan(0);
  const n = badge.at(-1)!;
  await incoming(page, { channel: 'telegram', chat: `pwa-ret-${Date.now()}`, title: 'Pwa Return', text: 'Olá' });
  await mark(page);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => badge.at(-1)).toBe(n + 1);
  await expect(page.locator('.tabbar a[href="/chats"] .badge')).toHaveText(String(n + 1));
  await expectKept(page, 0);
  await ctx.close();
});

test('badge refusal is silent', async ({ browser }) => {
  const { ctx, page } = await phone(browser, { installed: true });
  const errs: string[] = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  const badge = await recordBadge(ctx, 'refuse');
  await page.goto('/orders');
  await expect.poll(() => badge.length).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  expect(errs).toEqual([]);
  await ctx.close();
});

test('offline page leaves the badge alone', async ({ browser }) => {
  const { ctx, page } = await phone(browser, { installed: true });
  const badge = await recordBadge(ctx);
  await page.goto('/orders');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect.poll(() => page.evaluate(async () => !!(await caches.match('/orders', { cacheName: 'abelinha-pages' })))).toBe(true);
  await expect.poll(() => badge.length).toBeGreaterThan(1);
  const calls = badge.length;
  await ctx.setOffline(true);
  await page.reload();
  await expect(page.locator('#offline')).toBeVisible();
  await page.waitForTimeout(500);
  expect(badge.length).toBe(calls);
  // the phone thinks it is online but the server does not answer
  await ctx.setOffline(false);
  await page.route('**/chats/unread', (r) => r.abort());
  await page.reload();
  await page.waitForTimeout(500);
  expect(badge.length).toBe(calls);
  await ctx.close();
});

test('logout and expiry clear the badge', async ({ browser }) => {
  const { ctx, page } = await phone(browser, { installed: true, signedIn: false });
  await login(page);
  await incoming(page, { channel: 'telegram', chat: `pwa-out-${Date.now()}`, title: 'Pwa Out', text: 'Olá' });
  const badge = await recordBadge(ctx);
  await page.goto('/more');
  await expect.poll(() => badge.at(-1) ?? 0).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Вийти' }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect.poll(() => badge.at(-1)).toBe(0);
  // the session ends while the app is in the background
  await login(page);
  await expect.poll(() => badge.at(-1) ?? 0).toBeGreaterThan(0);
  await ctx.clearCookies();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => badge.at(-1)).toBe(0);
  await ctx.close();
});

// ---------- pull to refresh
test('pull reloads', async ({ browser }) => {
  const { ctx, page } = await pullPage(browser, '/orders?t=saved');
  const from = await at(page, HEAD);
  await drag(page, from, [[0, 15], [0, 60]], 'hold');
  await expect(note(page)).toHaveText('Потягніть, щоб оновити');
  await expect(page.locator('.ptr')).toBeVisible();
  await finger(page, 'touchEnd');
  await expect(page.locator('.ptr')).toBeHidden();
  await expectKept(page);
  await drag(page, from, PULL, 'hold');
  await expect(note(page)).toHaveText('Відпустіть, щоб оновити');
  await finger(page, 'touchEnd');
  await expectReload(page);
  // the old «Збережено» is not said again
  await expect(page).toHaveURL(/\/orders$/);
  await expect(page.locator('.toast')).toHaveCount(0);
  await expect(page.locator('.ptr')).toBeHidden();
  await ctx.close();
});

test('pull threshold', async ({ browser }) => {
  const { ctx, page } = await pullPage(browser, '/orders');
  await fakeDrag(page, HEAD, [[0, 20], [0, 119]]);
  await expectKept(page);
  for (const d of [120, 121]) { await mark(page); await fakeDrag(page, HEAD, [[0, 20], [0, d]]); await expectReload(page); }
  await ctx.close();
});

test('pull is off in a browser tab', async ({ browser }) => {
  const { ctx, page } = await phone(browser);
  await page.goto('/orders'); await mark(page);
  await expect(page.locator('.ptr')).toHaveCount(0);
  await fakeDrag(page, HEAD, PULL);
  await expectKept(page);
  await ctx.close();
});

test('pull ignores other gestures', async ({ browser }) => {
  const { ctx, page } = await pullPage(browser, '/more/settings');
  await fakeDrag(page, HEAD, [[40, 10], [60, 160]]); // sideways first
  await fakeDrag(page, HEAD, [[0, -20], [0, 160]]); // a normal scroll first
  await fakeDrag(page, HEAD, [...PULL, [0, 30]]); // changed her mind
  await expect(page.locator('.ptr')).toBeHidden();
  const from = await at(page, HEAD);
  await drag(page, from, PULL, 'touchCancel');
  const two = [{ x: 60, y: from.y, id: 0 }, { x: 160, y: from.y, id: 1 }];
  await finger(page, 'touchStart', [two[0]]);
  await finger(page, 'touchStart', two);
  await finger(page, 'touchMove', two.map((p) => ({ ...p, y: p.y + 160 })));
  await finger(page, 'touchEnd');
  await page.evaluate(() => scrollTo(0, 40));
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
  await fakeDrag(page, HEAD, PULL); // not at the top
  await expectKept(page);
  // and the same page does refresh from the top
  await page.evaluate(() => scrollTo(0, 0));
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  await fakeDrag(page, HEAD, PULL);
  await expectReload(page);
  await ctx.close();
});

test('pull excluded areas', async ({ browser }) => {
  const { ctx, page } = await pullPage(browser, '/orders/new');
  expect(await page.locator('.cakepick').evaluate((e) => e.scrollWidth > e.clientWidth), 'the cake row does scroll sideways').toBe(true);
  for (const s of ['.cakepick', '.cakepick img', 'input[name=weight]', 'button[type=submit]', '.field label']) await fakeDrag(page, s, PULL);
  // a scrollable box inside the page
  await page.evaluate(() => { const d = document.createElement('div'); d.id = 'box'; d.style.cssText = 'height:100px;overflow:auto'; d.innerHTML = '<p style="height:400px">x</p>'; document.querySelector('main')!.prepend(d); });
  await fakeDrag(page, '#box p', PULL);
  await expect(page.locator('.ptr')).toBeHidden();
  await expectKept(page);
  // a confirm window
  await page.goto('/more/devices'); await mark(page);
  await page.getByRole('button', { name: 'Відʼєднати' }).first().click();
  await expect(page.locator('dialog[open]')).toBeVisible();
  await fakeDrag(page, HEAD, PULL); await fakeDrag(page, 'dialog[open] p', PULL);
  await expectKept(page);
  await page.getByRole('button', { name: 'Скасувати' }).click();
  // an open menu
  const url = await chatWith(page, 'pwa-menu', 'Pwa Menu');
  await page.goto(url); await page.evaluate(() => scrollTo(0, 0)); await mark(page);
  await page.locator('button[popovertarget]').first().click();
  await expect(page.locator('.menu:popover-open')).toBeVisible();
  await fakeDrag(page, HEAD, PULL); await fakeDrag(page, '.menu:popover-open', PULL);
  await expectKept(page);
  await ctx.close();
});

test('pull keeps unsaved text', async ({ browser }) => {
  const { ctx, page } = await phone(browser, { installed: true });
  const url = await chatWith(page, 'pwa-text', 'Pwa Text');
  await page.goto(url);
  await page.locator('#f-text').fill('Bom dia! Já lhe respondo');
  await page.evaluate(() => scrollTo(0, 0)); await mark(page);
  await fakeDrag(page, HEAD, PULL);
  await expect(note(page)).toHaveText(/Не оновлено: є незбережені зміни/);
  await expectKept(page);
  await expect(page.locator('#f-text')).toHaveValue('Bom dia! Já lhe respondo');
  await page.locator('#f-text').fill('');
  await page.evaluate(() => scrollTo(0, 0));
  await fakeDrag(page, HEAD, PULL);
  await expectReload(page);
  // a setting: a typed field and a tick
  await page.goto('/more/settings'); await mark(page);
  const tick = page.locator('input[name=remindToday]'); const was = await tick.isChecked();
  await tick.setChecked(!was);
  await page.evaluate(() => scrollTo(0, 0));
  await fakeDrag(page, HEAD, PULL);
  await expect(note(page)).toHaveText(/незбережені зміни/);
  await expectKept(page);
  expect(await tick.isChecked()).toBe(!was);
  // typed while the refresh is asking the server
  await tick.setChecked(was);
  await page.route('**/chats/unread', async (r) => { await new Promise((ok) => setTimeout(ok, 600)); await r.continue(); });
  await page.evaluate(() => scrollTo(0, 0));
  await fakeDrag(page, HEAD, PULL);
  await expect(note(page)).toHaveText('Оновлюю…');
  await page.locator('#f-prepayPct').fill('77');
  await expect(note(page)).toHaveText(/незбережені зміни/);
  await expectKept(page);
  await expect(page.locator('#f-prepayPct')).toHaveValue('77');
  await ctx.close();
});

test('pull on the recipe form', async ({ browser }) => {
  const { ctx, page } = await phone(browser, { installed: true });
  await page.goto('/recipes');
  await page.goto(`${await page.locator('a.card').first().getAttribute('href')}/edit`);
  await expect(page.locator('ol.ings input[role=combobox]').first()).toBeVisible();
  await page.evaluate(() => scrollTo(0, 0)); await mark(page);
  await fakeDrag(page, HEAD, PULL);
  await expectReload(page); // nothing was changed
  await page.getByRole('button', { name: 'Додати інгредієнт' }).click();
  await page.evaluate(() => { (document.activeElement as HTMLElement).blur(); scrollTo(0, 0); }); await page.waitForTimeout(200); await mark(page);
  await fakeDrag(page, HEAD, PULL);
  await expect(note(page)).toHaveText(/незбережені зміни/);
  await expectKept(page);
  await ctx.close();
});

test('pull never resends a form', async ({ browser }) => {
  const { ctx, page } = await phone(browser, { installed: true });
  let posts = 0;
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/more/settings')) posts++; });
  await page.goto('/more/settings');
  await page.locator('#f-prepayPct').fill('500');
  await page.getByRole('button', { name: 'Зберегти налаштування' }).click();
  await expect(page.locator('.errsum')).toBeVisible();
  await page.evaluate(() => scrollTo(0, 0)); await mark(page);
  await fakeDrag(page, HEAD, PULL);
  await expect(note(page)).toHaveText(/відповідь на надіслану форму/);
  await expectKept(page);
  expect(posts).toBe(1);
  await expect(page.locator('#f-prepayPct')).toHaveValue('500');
  await ctx.close();
});

test('pull waits for a form on its way', async ({ browser }) => {
  const { ctx, page } = await phone(browser, { installed: true });
  // a request sent by the page itself
  await page.goto('/prices/new'); await mark(page);
  await page.route('**/prices/web-find', () => { /* never answers */ });
  await page.locator('[data-lidl-search]').fill('Açúcar mascavado');
  await page.locator('[data-web-text]').click();
  await page.evaluate(() => scrollTo(0, 0));
  await fakeDrag(page, HEAD, PULL);
  await expect(note(page)).toHaveText(/дані ще надсилаються/);
  await expectKept(page);
  // a form that takes the page elsewhere, past the 4 s double-click guard
  await page.goto('/more/settings'); await mark(page);
  await page.route('**/more/settings', async (r) => { if (r.request().method() !== 'POST') return r.continue(); await new Promise((ok) => setTimeout(ok, 8000)); await r.abort().catch(() => {}); });
  // in one script: Playwright's own locators wait for the navigation that never comes
  const said = await page.evaluate(async () => {
    const b = [...document.querySelectorAll<HTMLButtonElement>('button[type=submit]')].find((x) => x.textContent!.includes('Зберегти налаштування'))!;
    b.click(); scrollTo(0, 0);
    await new Promise((ok) => setTimeout(ok, 4500));
    const h = document.querySelector('.topbar h1')!;
    for (const [type, y] of [['touchstart', 0], ['touchmove', 20], ['touchmove', 160], ['touchend', 0]] as const) {
      const e = new Event(type, { bubbles: true }); Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : [{ clientX: 50, clientY: 30 + y }] }); h.dispatchEvent(e);
    }
    await new Promise((ok) => setTimeout(ok, 600));
    return { text: document.querySelector('.ptr [role=status]')!.textContent, kept: (window as unknown as { __mark?: boolean }).__mark };
  });
  expect(said).toEqual({ text: 'Не оновлено: дані ще надсилаються.', kept: true });
  await ctx.close();
});

test('pull offline', async ({ browser }) => {
  const { ctx, page } = await pullPage(browser, '/orders');
  await ctx.setOffline(true);
  await fakeDrag(page, HEAD, PULL);
  await expect(note(page)).toHaveText('Не оновлено: немає інтернету.');
  await expectKept(page);
  await ctx.setOffline(false);
  await page.route('**/chats/unread', (r) => r.abort());
  await fakeDrag(page, HEAD, PULL);
  await expect(note(page)).toHaveText(/немає звʼязку з сервером/);
  await page.unroute('**/chats/unread');
  await page.route('**/chats/unread', (r) => r.fulfill({ status: 502, body: '' }));
  await fakeDrag(page, HEAD, PULL);
  await expect(note(page)).toHaveText(/сервер не відповідає/);
  await expectKept(page);
  await ctx.close();
});

test('chat reload waits for the pull', async ({ browser }) => {
  test.setTimeout(45_000);
  const { ctx, page } = await phone(browser, { installed: true });
  const url = await chatWith(page, 'pwa-live', 'Pwa Live');
  await page.goto(url); await page.waitForTimeout(500);
  await page.goto(url); await page.evaluate(() => scrollTo(0, 0)); await mark(page); // read by now: its stamp is settled
  await drag(page, await at(page, HEAD), [[0, 15], [0, 60]], 'hold');
  await expect(note(page)).toHaveText('Потягніть, щоб оновити');
  await incoming(page, { channel: 'telegram', chat: 'pwa-live', title: 'Pwa Live', text: 'Mais uma mensagem' });
  await expectKept(page, 6500);
  await finger(page, 'touchCancel');
  await expectReload(page);
  await expect(page.locator('.msgs')).toContainText('Mais uma mensagem');
  await ctx.close();
});

test('pull with reduced motion', async ({ browser }) => {
  const { ctx, page } = await phone(browser, { installed: true, reducedMotion: 'reduce' });
  await page.goto('/orders');
  const from = await at(page, HEAD);
  const top = async () => (await page.locator('.ptr').boundingBox())!.y;
  await drag(page, from, [[0, 15], [0, 40]], 'hold');
  await expect(page.locator('.ptr')).toBeVisible();
  const y = await top(); expect(y).toBeGreaterThanOrEqual(0);
  await finger(page, 'touchMove', [{ x: from.x, y: from.y + 140 }]);
  await expect(note(page)).toHaveText('Відпустіть, щоб оновити');
  expect(await top()).toBe(y);
  await page.route('**/chats/unread', () => { /* keep it busy */ });
  await finger(page, 'touchEnd');
  await expect(note(page)).toHaveText('Оновлюю…');
  expect(await page.locator('.ptr svg').evaluate((e) => getComputedStyle(e).animationName)).toBe('none');
  await ctx.close();
});

test('tab bar tap reloads', async ({ browser }) => {
  const { ctx, page } = await pullPage(browser, '/orders');
  await page.locator('.tabbar a[aria-current=page]').tap();
  await expectReload(page);
  await expect(page).toHaveURL(/\/orders$/);
  await ctx.close();
});

// ---------- install hint
test('install hint', async ({ browser }) => {
  const { ctx, page } = await phone(browser, { signedIn: false });
  await login(page);
  const card = page.locator('[data-install-hint]');
  await expect(card).toBeVisible();
  // compact until asked: the day's orders stay on the first screen
  await page.evaluate(() => document.fonts.ready);
  await expect(card.locator('li').first()).toBeHidden();
  expect((await card.boundingBox())!.height).toBeLessThanOrEqual(160);
  const how = card.locator('summary');
  expect((await how.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // the heading's word space is Lora's own (about .26em), not the double one that tabular figures bring
  expect(await card.locator('h2').evaluate((h) => { const t = h.firstChild!; const r = document.createRange(); const i = t.textContent!.indexOf(' '); r.setStart(t, i); r.setEnd(t, i + 1); return r.getBoundingClientRect().width / parseFloat(getComputedStyle(h).fontSize); })).toBeLessThan(0.35);
  await how.tap();
  await expect(card.locator('li')).toHaveCount(3);
  for (const li of await card.locator('li').all()) await expect(li).toBeVisible();
  await expect(card).toContainText('«На Початковий екран»');
  await card.getByRole('button', { name: 'Закрити підказку' }).tap();
  await expect(card).toHaveCount(0);
  await page.reload();
  await expect(page.locator('main h1').first()).toBeVisible();
  await expect(card).toBeHidden();
  // logout clears the browser's storage, the choice stays
  await page.goto('/more');
  await page.getByRole('button', { name: 'Вийти' }).click();
  await expect(page).toHaveURL(/\/login/);
  await login(page);
  await expect(page.locator('main h1').first()).toBeVisible();
  await expect(card).toBeHidden();
  await ctx.close();
});

test('open install steps do not stop a pull', async ({ browser }) => {
  const { ctx, page } = await pullPage(browser, '/');
  // the card is never shown in the installed app; forced open here so that a rule on any open details would be caught
  await page.evaluate(() => { const c = document.querySelector<HTMLElement>('[data-install-hint]')!; c.hidden = false; c.querySelector('details')!.open = true; });
  await fakeDrag(page, HEAD, PULL);
  await expectReload(page);
  await page.goto('/more/settings');
  await page.evaluate(() => { document.querySelector<HTMLDetailsElement>('#install-iphone')!.open = true; scrollTo(0, 0); });
  await mark(page);
  await fakeDrag(page, HEAD, PULL);
  await expectReload(page);
  await ctx.close();
});

test('install hint stays away', async ({ browser, page: desktop }) => {
  const card = '[data-install-hint]';
  await desktop.goto('/');
  await expect(desktop.locator(card)).toBeHidden();
  for (const o of [{ ua: 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36' }, { installed: true }, { js: false }]) {
    const { ctx, page } = await phone(browser, o);
    await page.goto('/');
    await expect(page.locator('main h1').first()).toBeVisible();
    await expect(page.locator(card), JSON.stringify(o)).toBeHidden();
    // the same steps are in the settings, except inside the app itself
    await page.goto('/more/settings');
    const how = page.locator('#install-iphone');
    if (o.installed) { await expect(how).toBeHidden(); await ctx.close(); continue; }
    if (!(await how.evaluate((d) => (d as HTMLDetailsElement).open))) await how.locator('summary').click();
    await expect(how.locator('li').first()).toBeVisible();
    await ctx.close();
  }
});

// owner 2026-12-16: «Почему я установил как PWA на Айфоне и мне все еще предлагает установить?»
test('the installed app hides the hint in Safari too', async ({ browser }) => {
  const card = '[data-install-hint]';
  const safari = await phone(browser, { signedIn: false }); await login(safari.page);
  await expect(safari.page.locator(card)).toBeVisible();
  // its own cookies, as on a real iPhone: another sign-in
  const app = await phone(browser, { installed: true, signedIn: false, tells: true });
  await app.page.goto('/login'); const told = app.page.waitForResponse('**/installed'); await login(app.page);
  expect((await told).status()).toBe(204);
  await safari.page.goto('/');
  await expect(safari.page.locator('main h1').first()).toBeVisible();
  await expect(safari.page.locator(card)).toHaveCount(0);
  const { default: Database } = await import('better-sqlite3');
  const db = new Database('.tmp/e2e/abelinha.sqlite'); db.prepare('UPDATE devices SET installed_at = NULL').run(); db.close();
  await safari.page.reload(); await expect(safari.page.locator(card)).toBeVisible();
  await app.ctx.close(); await safari.ctx.close();
});

test('install hint without storage', async ({ browser }) => {
  const { ctx, page } = await phone(browser);
  const errs: string[] = []; page.on('pageerror', (e) => errs.push(String(e)));
  await ctx.addInitScript(() => { Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('no', 'SecurityError'); } }); });
  await page.goto('/');
  const card = page.locator('[data-install-hint]');
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Закрити підказку' }).tap();
  await expect(card).toHaveCount(0);
  expect(errs).toEqual([]);
  await ctx.close();
});

// ---------- compound-v:design screenshots
test('pwa screens', async ({ browser }) => {
  for (const width of [390, 320]) {
    const { ctx, page } = await phone(browser, { width });
    await page.goto('/'); await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width}: no sideways scroll`).toBe(true);
    const x = (await page.getByRole('button', { name: 'Закрити підказку' }).boundingBox())!;
    expect(Math.min(x.width, x.height)).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: `test-results/design/pwa-hint-${width}.png` });
    await page.locator('[data-install-hint] summary').tap();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width}: no sideways scroll, steps open`).toBe(true);
    await page.waitForTimeout(500); // the tap flash and the chevron's turn
    await page.screenshot({ path: `test-results/design/pwa-hint-open-${width}.png` });
    await ctx.close();
  }
  const { ctx: web, page: inSafari } = await phone(browser); // the steps are for Safari only
  await inSafari.goto('/more/settings'); await inSafari.evaluate(() => document.fonts.ready);
  const how = inSafari.locator('#install-iphone');
  if (!(await how.evaluate((d) => (d as HTMLDetailsElement).open))) await how.locator('summary').click();
  await how.scrollIntoViewIfNeeded();
  await inSafari.screenshot({ path: 'test-results/design/pwa-settings.png' });
  await web.close();
  const { ctx, page } = await phone(browser, { installed: true });
  await page.goto('/'); await page.evaluate(() => document.fonts.ready);
  await drag(page, await at(page, HEAD), [[0, 15], [0, 80]], 'hold');
  await page.screenshot({ path: 'test-results/design/pwa-pull.png' });
  await page.goto('/more/settings'); await page.locator('#f-prepayPct').fill('51'); await page.evaluate(() => scrollTo(0, 0));
  await fakeDrag(page, HEAD, PULL); await page.waitForTimeout(400);
  expect(await page.evaluate(() => { const r = document.querySelector('.ptr')!.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0; })).toBe(true);
  await page.screenshot({ path: 'test-results/design/pwa-pull-refused.png' });
  await ctx.close();
  const out = await phone(browser, { signedIn: false });
  await out.page.goto('/login'); await out.page.screenshot({ path: 'test-results/design/pwa-login.png' });
  await out.ctx.close();
});

// owner's screenshot 2026-12-16: «CSV» filled the installed app with the file and left no way back
test('a file goes to the share sheet, the app stays on its page', async ({ browser }) => {
  for (const mode of ['ok', 'late', 'none'] as const) {
    const { ctx, page } = await phone(browser, { installed: true });
    await ctx.addInitScript((m) => {
      const w = window as unknown as { shared: string[] }; w.shared = []; let first = true;
      Object.defineProperty(navigator, 'canShare', { value: () => m !== 'none', configurable: true });
      Object.defineProperty(navigator, 'share', { configurable: true, value: async (d: { files: File[] }) => {
        if (m === 'late' && first) { first = false; throw new DOMException('no', 'NotAllowedError'); }
        w.shared.push(`${d.files[0].name} ${d.files[0].type} ${(await d.files[0].text()).replace("\uFEFF", "").slice(0, 10)}`);
      } });
    }, mode);
    await page.goto('/analytics');
    const b = page.getByRole('link', { name: /Таблиця замовлень/ });
    const saved = mode === 'none' ? page.waitForEvent('download') : null;
    await b.tap();
    if (saved) expect((await saved).suggestedFilename()).toMatch(/^abelinha-\d{4}-\d\d\.csv$/);
    else {
      if (mode === 'late') { await expect(page.getByText('Файл готовий — торкніться ще раз.')).toBeVisible(); await b.tap(); }
      await expect.poll(() => page.evaluate(() => (window as unknown as { shared: string[] }).shared)).toEqual([expect.stringMatching(/^abelinha-\d{4}-\d\d\.csv text\/csv Замовлення/)]);
      await expect(page.getByText('Файл готовий')).toHaveCount(0);
    }
    await expect(page).toHaveURL(/\/analytics$/);
    await expect(page.locator('.topbar a.back')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    if (mode === 'ok') await page.screenshot({ path: 'test-results/design/pwa-file.png' });
    await ctx.close();
  }
});
