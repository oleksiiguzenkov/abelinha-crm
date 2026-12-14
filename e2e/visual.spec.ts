import fs from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { incoming, isoIn } from './helpers.ts';

// Design polish (plan 2026-12-11-design-polish): no browser-default controls, 44 px targets, visible focus,
// nothing under the tab bar, and the per-page layout rules. Screenshots go to .tmp/shots-after (gitignored).

const SIZES = [[390, 844, 'phone'], [820, 1180, 'tablet'], [1440, 900, 'laptop'], [1750, 1000, 'wide'], [1920, 1080, 'desktop']] as const;
const OUT = '.tmp/shots-after';

async function newOrder(page: Page, client: string, days: number): Promise<string> {
  await page.goto('/orders/new');
  await page.locator('label.cakeopt', { hasText: 'Наполеон класичний' }).click();
  await page.getByLabel('Вага, кг').fill('1,5');
  await page.getByLabel('Дата видачі').fill(isoIn(days));
  await page.getByLabel('Клієнт').fill(client);
  await page.getByRole('button', { name: 'Створити замовлення' }).click();
  await expect(page).toHaveURL(/t=created|t=updated/);
  return new URL(page.url()).pathname;
}

let ids: { chat: string; order: string; recipe: string; picked: string } | null = null;
async function seed(page: Page) {
  if (ids) return ids;
  await page.goto('/chats');
  if (!(await page.locator('a.chatrow', { hasText: 'Inês Visual' }).count())) {
  await incoming(page, { channel: 'whatsapp', chat: 'wa-visual', title: 'Inês Visual', text: 'Olá! Queria um bolo de mel para sábado, 2 kg.' });
  await incoming(page, { channel: 'whatsapp', chat: 'wa-visual', title: 'Inês Visual', text: 'Claro! 2 kg ficam 70 €.', dir: 'out' });
  await incoming(page, { channel: 'whatsapp', chat: 'wa-visual', title: 'Inês Visual', text: 'Perfeito,\nobrigada!' });
  await newOrder(page, 'Visual Uma', 9);
  await newOrder(page, 'Visual Duas', 10);
  }
  await page.goto('/chats');
  const chat = (await page.locator('a.chatrow', { hasText: 'Inês Visual' }).first().getAttribute('href'))!;
  await page.goto('/orders');
  const order = (await page.locator('a.ocard', { hasText: 'Visual Uma' }).first().getAttribute('href'))!;
  await page.goto('/recipes');
  const recipe = (await page.locator('a.card', { hasText: 'Наполеон класичний' }).first().getAttribute('href'))!;
  await page.goto('/bakes/merge');
  const hint = page.locator('a', { hasText: /Обрати ці/ });
  const picked = (await hint.count()) ? (await hint.first().getAttribute('href'))! : '/bakes/merge';
  ids = { chat, order, recipe, picked };
  return ids;
}

const pages = (i: { chat: string; order: string; recipe: string; picked: string }): [string, string][] => [
  ['today', '/'], ['chats', '/chats'], ['chat', i.chat], ['clients', '/clients'], ['merge', '/bakes/merge'], ['merge-picked', i.picked], ['more', '/more'],
  ['neworder', '/orders/new'], ['order', i.order], ['orders', '/orders'], ['prices', '/prices'], ['receiptnew', '/receipts/new'],
  ['recipe', i.recipe], ['recipes', '/recipes'], ['settings', '/more/settings'], ['shopping', '/shopping'], ['analytics', '/analytics'],
];

async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready);
}

test('no native controls', async ({ page }) => {
  const i = await seed(page);
  const bad: string[] = [];
  for (const [name, url] of pages(i)) {
    await page.goto(url);
    const found = await page.evaluate(() => [...document.querySelectorAll('input[type=file], input[type=checkbox], input[type=radio], input[type=date], input[type=time], select')].filter((el) => {
      const s = getComputedStyle(el); const r = el.getBoundingClientRect();
      const hidden = s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0' || r.width <= 1 || r.height <= 1;
      return !hidden && s.appearance !== 'none' && s.appearance !== 'base-select';
    }).map((el) => `${el.tagName.toLowerCase()}[${(el as HTMLInputElement).type}] ${(el as HTMLInputElement).name}`));
    bad.push(...found.map((f) => `${name}: ${f}`));
  }
  expect(bad).toEqual([]);
});

test('targets 44', async ({ page }) => {
  const i = await seed(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const bad: string[] = [];
  for (const [name, url] of pages(i)) {
    await page.goto(url);
    const small = await page.evaluate(() => {
      const sel = 'main button, main .btn, main input:not([type=hidden]):not([type=checkbox]):not([type=radio]), main select, main textarea, main .seg > label > span, main .seg > a, main .tabs a, main a.chip, main label.pick, main label.check, nav.tabbar a';
      return [...document.querySelectorAll(sel)].filter((el) => {
        if (el.closest('.cal-day, [hidden], .menu:not(:popover-open), .seg span .chan')) return false; // calendar cells: 24 px (WCAG 2.5.8, plan O1)
        const s = getComputedStyle(el); const r = el.getBoundingClientRect();
        if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0' || r.width <= 1 || r.height <= 1) return false;
        return r.height < 44 || r.width < 44;
      }).map((el) => `${el.tagName.toLowerCase()}.${el.className} "${(el.textContent ?? '').trim().slice(0, 24)}" ${Math.round(el.getBoundingClientRect().width)}×${Math.round(el.getBoundingClientRect().height)}`);
    });
    bad.push(...small.map((s) => `${name}: ${s}`));
  }
  expect(bad).toEqual([]);
});

test('focus visible', async ({ page }) => {
  const i = await seed(page);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const url of ['/orders/new', i.chat, '/receipts/new']) {
    await page.goto(url);
    await page.locator('main').focus();
    const bad: string[] = [];
    for (let n = 0; n < 45; n++) {
      await page.keyboard.press('Tab');
      const r = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || !el.closest('main')) return null;
        const ring = (x: Element | null) => { if (!x) return false; const s = getComputedStyle(x); return (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== 'none'; };
        const s = getComputedStyle(el); const rect = el.getBoundingClientRect();
        const hidden = s.opacity === '0' || rect.width <= 1;
        const shown = hidden ? (el.nextElementSibling && ring(el.nextElementSibling)) || ring(el.closest('label')) || ring(el.id ? document.querySelector(`label[for="${el.id}"]:not([hidden])`) : null) || ring(el.closest('.filedrop')?.querySelector('.drop') ?? null) : ring(el);
        return shown ? '' : `${el.tagName.toLowerCase()}#${el.id}[${(el as HTMLInputElement).type}] ${s.outlineStyle}/${s.outlineWidth}/${s.boxShadow} ${(el.textContent ?? '').trim().slice(0, 20)}`;
      });
      if (r) bad.push(`${url}: ${r}`);
    }
    expect(bad).toEqual([]);
  }
});

test('tab bar never covers content', async ({ page }) => {
  const i = await seed(page);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [name, url] of pages(i)) {
    await page.goto(url);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const m = await page.evaluate(() => {
      const bar = document.querySelector('nav.tabbar')!.getBoundingClientRect();
      const main = document.querySelector('main')!;
      const last = [...main.children].filter((c) => getComputedStyle(c).display !== 'none' && c.getBoundingClientRect().height > 0).pop()!;
      const pad = parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) || 0;
      return { lastBottom: last.getBoundingClientRect().bottom, barTop: bar.top, barH: bar.height, pad };
    });
    expect(m.lastBottom, `${name}: last content ends under the tab bar`).toBeLessThanOrEqual(m.barTop);
    expect(m.pad, `${name}: scroll-padding-bottom`).toBeGreaterThanOrEqual(m.barH);
  }
});

test('tab focus never hides under the sticky action bar', async ({ page }) => {
  // WCAG 2.4.11: every field reached with Tab on /orders/new sits above the sticky bar and the tab bar
  for (const [w, h] of [[390, 844], [390, 664], [820, 1180]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto('/orders/new');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator('main form input:not([type=hidden])').first().focus();
    const covered: string[] = [];
    let seen = 0;
    for (let n = 0; n < 60; n++) {
      await page.keyboard.press('Tab');
      const r = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return null;
        const bar = document.querySelector('.sticky-actions');
        if (!bar || bar.contains(el) || el.closest('nav.tabbar, nav.rail, header.topbar')) return { skip: true, out: !document.querySelector('main')!.contains(el) };
        // a visually hidden radio or file input is drawn by its label
        let box = el.getBoundingClientRect();
        if (box.width <= 2 || box.height <= 2) { const lab = el.closest('label') || (el.id && document.querySelector(`label[for="${el.id}"]`)) || el.nextElementSibling; if (lab) box = (lab as HTMLElement).getBoundingClientRect(); }
        const b = bar.getBoundingClientRect();
        const tab = document.querySelector('nav.tabbar');
        const tabTop = tab && getComputedStyle(tab).display !== 'none' ? tab.getBoundingClientRect().top : innerHeight;
        // covered = the field's box overlaps the sticky bar or the tab bar
        const overBar = box.top < b.bottom && box.bottom > b.top;
        const overTab = box.bottom > tabTop;
        return { skip: false, out: false, name: `${el.tagName.toLowerCase()}[name=${el.getAttribute('name') ?? ''}] ${Math.round(box.top)}-${Math.round(box.bottom)} vs bar ${Math.round(b.top)}-${Math.round(b.bottom)}, tab ${Math.round(tabTop)}`, hit: overBar || overTab };
      });
      if (!r) continue;
      if (r.out) { if (seen) break; continue; }
      if (r.skip) continue;
      seen++;
      if (r.hit) covered.push(`${w}x${h} ${r.name}`);
    }
    expect(seen, `${w}x${h}: fields reached`).toBeGreaterThan(8);
    expect(covered).toEqual([]);
  }
});

test('chat composer', async ({ page }) => {
  const i = await seed(page);
  for (const [w, h] of [[390, 844], [1440, 900]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(i.chat);
    await expect(page.locator('main')).not.toContainText('No file chosen');
    const file = await page.locator('#f-voice').evaluate((el) => { const r = el.getBoundingClientRect(); return { w: r.width, appearance: getComputedStyle(el).appearance }; });
    expect(file.w).toBeLessThanOrEqual(1);
    expect(await page.locator('.msgs').evaluate((el) => getComputedStyle(el).listStyleType)).toBe('none');
    const gap = await page.locator('.msg', { hasText: 'Perfeito' }).last().evaluate((el) => el.querySelector('.tx')!.getBoundingClientRect().top - el.getBoundingClientRect().top);
    expect(gap).toBeLessThanOrEqual(16);
    await expect(page.locator('.msg', { hasText: 'Perfeito' }).last().locator('.tm')).toHaveText(/\d\d:\d\d/);
    // language is a chip group of radios, not a select; one row of AI tone actions
    await expect(page.locator('#composer select')).toHaveCount(0);
    // «Як у клієнта (авто)» + PT EN FR (owner 2026-12-14: «оставь только PT EN FR»)
    await expect(page.locator('#composer input[type=radio][name=lang]')).toHaveCount(4);
    // the dictation mic sits beside «Згенерувати відповідь» (spec 2026-12-12 §4)
    await expect(page.locator('#composer .tones .btn:visible')).toHaveCount(2);
    await expect(page.locator('#composer .tones .btn.mic:visible')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Надіслати' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Надиктувати відповідь/ })).toBeVisible();
    // exactly one mic (in the tones row), one attach, one send; no leftover voice controls
    const write = page.locator('#composer .write');
    await expect(write.locator('.iconbtn:visible')).toHaveCount(2);
    await expect(page.locator('#composer .mic:visible')).toHaveCount(1);
    await expect(write.locator('label.attach:visible')).toHaveCount(1);
    await expect(page.locator('#composer').getByText('Перекласти аудіо')).toBeHidden();
    await expect(page.locator('#composer').getByText('No file chosen')).toHaveCount(0);
  }
  // after a draft on a phone (owner 2026-12-14: the 4-in-a-row cut «Згенерувати відповідь»): generate + mic, then «Тепліше» | «Коротше»
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(i.chat);
  await page.getByRole('button', { name: /Згенерувати відповідь/ }).click();
  await expect(page.locator('.draftuk')).toBeVisible();
  const tops = await page.locator('#composer .tones .btn').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  expect(tops.length).toBe(4);
  expect(tops[0]).toBe(tops[1]);
  expect(tops[2]).toBe(tops[3]);
  expect(tops[2]).toBeGreaterThan(tops[0]);
});

test('chat menu', async ({ page }) => {
  const i = await seed(page);
  for (const w of [390, 1440]) {
    await page.setViewportSize({ width: w, height: 900 });
    await page.goto(i.chat);
    const trigger = page.getByRole('button', { name: 'Дії з чатом' });
    await expect(page.locator('main').getByRole('button', { name: /Позначити прочитаним/ })).toBeHidden();
    await trigger.click();
    const m = page.locator('#chat-menu');
    await expect(m).toBeVisible();
    await expect(m.getByRole('button', { name: /Позначити прочитаним/ })).toBeVisible();
    await expect(m.getByRole('button', { name: /Приховати чат/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(m).toBeHidden();
    await expect(trigger).toBeFocused();
    // erase still asks for confirmation and the menu closes behind the dialog
    await trigger.click();
    await m.getByRole('button', { name: /Стерти чат/ }).click();
    await expect(page.locator('dialog[open]')).toBeVisible();
    await expect(m).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(page.locator('dialog[open]')).toHaveCount(0);
  }
});

test('chat split', async ({ page }) => {
  const i = await seed(page);
  for (const w of [767, 768, 769]) {
    await page.setViewportSize({ width: w, height: 900 });
    await page.goto(i.chat);
    const list = page.locator('nav.chatlist');
    if (w < 768) { await expect(list).toBeHidden(); continue; }
    await expect(list).toBeVisible();
    const [l, c] = await Promise.all([list.boundingBox(), page.locator('.convo').boundingBox()]);
    expect(l!.x + l!.width).toBeLessThanOrEqual(c!.x);
    expect(Math.abs(l!.y - c!.y)).toBeLessThanOrEqual(40);
  }
});

test('order actions', async ({ page }) => {
  const i = await seed(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(i.order);
  const boxes = await page.locator('.actbar .btn').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { t: Math.round(r.top), h: Math.round(r.height) }; }));
  expect(boxes.length).toBeGreaterThanOrEqual(3);
  expect(new Set(boxes.map((b) => b.t)).size, 'secondary actions on one row').toBe(1);
  expect(Math.max(...boxes.map((b) => b.h)) - Math.min(...boxes.map((b) => b.h))).toBeLessThanOrEqual(1);
  const [inp, btn] = await Promise.all([page.locator('.inlineform input[name=amount]').boundingBox(), page.getByRole('button', { name: 'Записати передоплату' }).boundingBox()]);
  expect(Math.abs((inp!.y + inp!.height) - (btn!.y + btn!.height))).toBeLessThanOrEqual(8);
  expect(btn!.x).toBeGreaterThan(inp!.x);
  // one honey primary; delete sits apart, below the actions
  await expect(page.locator('main .btn.primary:visible')).toHaveCount(1);
  const del = await page.getByRole('button', { name: 'Видалити' }).boundingBox();
  expect(del!.y).toBeGreaterThan(boxes[0].t + boxes[0].h);
});

test('new order layout', async ({ page }) => {
  await seed(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/orders/new');
  const cards = await page.locator('label.cakeopt').evaluateAll((els) => els.map((e) => ({ h: Math.round(e.getBoundingClientRect().height), pr: Math.round(e.querySelector('.pr')!.getBoundingClientRect().height) })));
  expect(Math.max(...cards.map((c) => c.h)) - Math.min(...cards.map((c) => c.h))).toBeLessThanOrEqual(1);
  for (const c of cards) expect(c.pr, 'price on one line').toBeLessThan(24);
  await expect(page.getByLabel('Упаковка, €')).toBeVisible();
  const f = await page.locator('main form').first().boundingBox(); const s = await page.locator('.sumcol').boundingBox();
  expect(s!.y).toBeGreaterThanOrEqual(f!.y + f!.height - 1);
  for (const w of [820, 1440]) {
    await page.setViewportSize({ width: w, height: 1000 });
    await page.goto('/orders/new');
    const f2 = await page.locator('main form').first().boundingBox(); const s2 = await page.locator('.sumcol').boundingBox();
    expect(s2!.x).toBeGreaterThanOrEqual(f2!.x + f2!.width);
  }
});

test('receipt drop zone', async ({ page }) => {
  await page.goto('/receipts/new');
  await expect(page.locator('input[name=file]')).toHaveClass(/vh/);
  await expect(page.locator('label.btn', { hasText: 'Сфотографувати чек' })).toBeVisible();
  await expect(page.locator('label.btn', { hasText: 'Обрати файл' })).toBeVisible();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await page.setInputFiles('input[name=file]', { name: 'chek-lidl.png', mimeType: 'image/png', buffer: png });
  await expect(page.locator('[data-file-name]')).toContainText('chek-lidl.png');
  await expect(page.locator('[data-file-preview]')).toBeVisible();
  await expect(page.locator('.filedrop')).toHaveClass(/has-file/);
});

test('merge rows', async ({ page }) => {
  await seed(page);
  await page.goto('/bakes/merge');
  await page.locator('a.chip', { hasText: 'Наполеон класичний' }).click();
  const rows = page.locator('label.pick');
  expect(await rows.count()).toBeGreaterThanOrEqual(2);
  const look = (n: number) => rows.nth(n).evaluate((el) => { const s = getComputedStyle(el); return `${s.backgroundColor}|${s.borderTopColor}`; });
  for (let n = 0; n < 2; n++) if (await rows.nth(n).locator('input').isChecked()) await rows.nth(n).locator('input').uncheck();
  await page.waitForTimeout(300); // let the row colour transition settle
  const before = await look(0);
  // tapping the row text (not the box) toggles it
  await rows.nth(0).locator('strong').first().click();
  await expect(rows.nth(0).locator('input')).toBeChecked();
  // selected row: honey tint background and honey border (#FCEFC9 / #E9A825); the other row keeps its look
  await expect.poll(() => look(0)).toBe('rgb(252, 239, 201)|rgb(233, 168, 37)');
  expect(await look(1)).toBe(before);
  // the box itself: drawn, honey filled when checked
  const box = await rows.nth(0).locator('input').evaluate((el) => { const s = getComputedStyle(el); return `${s.appearance}|${s.backgroundColor}`; });
  expect(box).toBe('none|rgb(233, 168, 37)');
  await rows.nth(0).click();
  await expect(rows.nth(0).locator('input')).not.toBeChecked();
});

test('shopping row tick', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page); // the seeded Napoleon orders (+9, +10 days) put items on a two-week list
  await page.goto(`/shopping?period=custom&from=${isoIn(0)}&to=${isoIn(14)}`);
  const row = page.locator('ul.shop > li').filter({ has: page.locator('button.check') }).first();
  const name = (await row.locator('.grow strong').innerText()).trim();
  const tick = (n: string) => page.locator('ul.shop > li').filter({ hasText: n }).first();
  const was = await tick(name).locator('button.check').getAttribute('aria-pressed');
  // tapping the item name (not the box) toggles the tick; "Є вдома" stays its own button
  const nb = (await tick(name).locator('.grow strong').boundingBox())!;
  await page.mouse.click(nb.x + nb.width / 2, nb.y + nb.height / 2);
  if (was === 'true') await expect(tick(name).locator('button.check')).not.toHaveAttribute('aria-pressed', 'true');
  else await expect(tick(name).locator('button.check')).toHaveAttribute('aria-pressed', 'true');
  const box = await tick(name).locator('button.check').evaluate((el) => { const s = getComputedStyle(el, '::before'); return `${s.width}|${s.borderTopColor}`; });
  expect(box).toBe('26px|rgb(233, 168, 37)');
  if (was !== 'true') expect(await tick(name).evaluate((el) => getComputedStyle(el).borderTopColor)).toBe('rgb(233, 168, 37)');
  // put it back
  await tick(name).locator('button.check').click();
  if (was === 'true') await expect(tick(name).locator('button.check')).toHaveAttribute('aria-pressed', 'true');
  else await expect(tick(name).locator('button.check')).not.toHaveAttribute('aria-pressed', 'true');
});

test('analytics legend', async ({ page }) => {
  for (const w of [390, 1440]) {
    await page.setViewportSize({ width: w, height: 900 });
    await page.goto('/analytics');
    await expect(page.locator('.period')).not.toContainText(/\d{4}-\d{2}/);
    const items = await page.locator('figcaption.legend span').evaluateAll((els) => els.map((el) => {
      const r = document.createRange(); r.selectNodeContents(el); const tl = r.getClientRects()[0]?.left ?? 0;
      const box = el.getBoundingClientRect(); const before = getComputedStyle(el, '::before');
      return { bg: getComputedStyle(el).backgroundColor, sw: parseFloat(before.width), swatchRight: box.left + parseFloat(before.width), textLeft: tl };
    }));
    expect(items.length).toBe(2);
    for (const it of items) {
      expect(it.bg, 'legend text has no series fill behind it').toBe('rgba(0, 0, 0, 0)');
      expect(it.sw).toBeGreaterThanOrEqual(10);
      expect(it.swatchRight).toBeLessThanOrEqual(it.textLeft);
    }
  }
});

test('screenshots', async ({ page }) => {
  test.setTimeout(480_000);
  const i = await seed(page);
  fs.mkdirSync(OUT, { recursive: true });
  for (const [w, h, tag] of SIZES) {
    for (const [name, url] of pages(i)) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(url);
      await settle(page);
      // a viewport as tall as the page draws fixed bars at their real place (a full-page capture would paint them mid-page)
      const full = await page.evaluate(() => document.documentElement.scrollHeight);
      await page.setViewportSize({ width: w, height: Math.min(Math.max(h, full), 6000) });
      await page.evaluate(async () => { window.scrollTo(0, 0); await Promise.all([...document.images].map((im) => { im.loading = 'eager'; return im.complete ? null : new Promise((r) => { im.onload = im.onerror = r; setTimeout(r, 3000); }); })); });
      const buf = await page.screenshot({ path: `${OUT}/${tag}-${name}.png` });
      expect(buf.length).toBeGreaterThan(5000);
    }
  }
});
