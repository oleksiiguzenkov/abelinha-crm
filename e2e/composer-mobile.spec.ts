import { test, expect } from '@playwright/test';
import { incoming } from './helpers.ts';

// owner 2026-12-14: «оставь только PT EN FR» and «сделай нормальную мобильную верстку в этом месте»
test('reply language chips: auto + PT EN FR, all visible on a phone', async ({ page }) => {
  await incoming(page, { channel: 'whatsapp', chat: 'wa-chips', title: 'Chips Rita', text: 'Olá! Queria um bolo para sábado' });
  for (const width of [320, 360, 390, 430, 767, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/chats');
    await page.locator('a.chatrow', { hasText: 'Chips Rita' }).first().click();
    const radios = page.locator('#f-lang input[type=radio]');
    await expect(radios).toHaveCount(4);
    expect(await radios.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).toEqual(['auto', 'pt', 'en', 'fr']);
    await expect(page.getByRole('radio', { name: /Як у клієнта \(авто\)/ })).toBeChecked();
    const box = (await page.locator('#composer').boundingBox())!;
    for (const chip of await page.locator('#f-lang label > span').all()) {
      const b = (await chip.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(box.x); expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
    }
    for (const btn of await page.locator('#composer .tones .btn:visible').all()) {
      const b = (await btn.boundingBox())!;
      expect(b.x + b.width, `${width}px: a button leaves the card`).toBeLessThanOrEqual(box.x + box.width + 0.5);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

// owner 2026-12-14 (iPhone screenshot): after a draft, «Згенерувати відповідь» was cut off by «Тепліше» and «Коротше»
test('after a draft every composer button fits and reads in full', async ({ page }) => {
  await incoming(page, { channel: 'whatsapp', chat: 'wa-tones', title: 'Tones Rita', text: 'Queria um Napoleão de 1 kg para dia 24' });
  await page.goto('/chats');
  await page.locator('a.chatrow', { hasText: 'Tones Rita' }).first().click();
  await page.getByRole('button', { name: /Згенерувати відповідь/ }).click();
  await expect(page.getByRole('button', { name: 'Тепліше' })).toBeVisible();
  for (const width of [320, 390, 430, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const box = (await page.locator('#composer').boundingBox())!;
    for (const btn of await page.locator('#composer .tones .btn:visible').all()) {
      const b = (await btn.boundingBox())!;
      expect(b.x, `${width}px`).toBeGreaterThanOrEqual(box.x - 0.5);
      expect(b.x + b.width, `${width}px`).toBeLessThanOrEqual(box.x + box.width + 0.5);
      // the label is not clipped
      expect(await btn.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), `${width}px: ${await btn.textContent()}`).toBe(true);
    }
    if (width === 390) await page.locator('#composer').screenshot({ path: '.tmp/composer-draft-390.png' });
  }
});

// owner 2026-12-14: «как жена поймет, что здесь написано? и почему инпут такой узкий?»
test('reply field full width on a phone; Ukrainian under it goes stale on edit and updates', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await incoming(page, { channel: 'whatsapp', chat: 'wa-uk', title: 'Uk Rita', text: 'Queria um Napoleão de 1 kg' });
  await page.goto('/chats');
  await page.locator('a.chatrow', { hasText: 'Uk Rita' }).first().click();
  await page.getByRole('button', { name: /Згенерувати відповідь/ }).click();
  const field = page.locator('#f-text');
  const form = (await page.locator('#composer').boundingBox())!;
  const f = (await field.boundingBox())!;
  expect(f.width, 'the reply field takes the composer width').toBeGreaterThan(form.width - 40);
  const uk = page.locator('.draftuk');
  expect((await uk.boundingBox())!.y).toBeGreaterThan(f.y + f.height - 1);
  // right under the field: above the send button
  expect((await uk.boundingBox())!.y).toBeLessThan((await page.locator('#composer .send').boundingBox())!.y);
  await page.setViewportSize({ width: 1280, height: 900 });
  expect((await uk.boundingBox())!.y, 'desktop: under the field too').toBeGreaterThan((await field.boundingBox())!.y + (await field.boundingBox())!.height - 1);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: 'Оновити переклад' })).toBeHidden();
  await field.fill('Fica 35 €');
  await expect(page.getByRole('button', { name: 'Оновити переклад' })).toBeVisible();
  await page.getByRole('button', { name: 'Оновити переклад' }).click();
  await expect(uk.locator('[data-uk-text]')).toHaveText('Fica 35 €');
  await expect(page.getByRole('button', { name: 'Оновити переклад' })).toBeHidden();
  // typing on while the translation is on its way: it is for the older text, so it stays marked stale (review F1)
  await page.route('**/uk', async (r) => { await new Promise((ok) => setTimeout(ok, 600)); await r.continue(); });
  await field.fill('Fica 40 €');
  await page.getByRole('button', { name: 'Оновити переклад' }).click();
  await field.fill('Fica 45 €');
  await expect(uk.locator('[data-uk-text]')).toHaveText('Fica 40 €');
  await expect(uk).toHaveClass(/stale/);
  await expect(page.getByRole('button', { name: 'Оновити переклад' })).toBeVisible();
  await page.unroute('**/uk');
  await page.getByRole('button', { name: 'Оновити переклад' }).click();
  await expect(uk.locator('[data-uk-text]')).toHaveText('Fica 45 €');
  await expect(uk).not.toHaveClass(/stale/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator('#composer').screenshot({ path: '.tmp/composer-uk-390.png' });
});

// owner 2026-12-14: «при нажатии кнопки генерации ответа нет никакого лоадера»
// (the service worker would answer around page.route, so it is off for these)
test.describe(() => {
test.use({ serviceWorkers: 'block' });
test('generating a reply shows a loader and the live refresh never cuts it off', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await incoming(page, { channel: 'whatsapp', chat: 'wa-load', title: 'Load Rita', text: 'Queria um bolo' });
  await page.goto('/chats');
  await page.locator('a.chatrow', { hasText: 'Load Rita' }).first().click();
  // a long chat, scrolled to the top: the loader must still show (review F1)
  for (let i = 0; i < 12; i++) await incoming(page, { channel: 'whatsapp', chat: 'wa-load', title: 'Load Rita', text: `Mensagem ${i} — queria um bolo de chocolate para o fim de semana` });
  await page.reload();
  await page.evaluate(() => scrollTo(0, 0));
  // the reload that a new message would cause is what must not happen while the draft is on its way
  await page.evaluate(() => { (window as any).__reloads = 0; });
  // the AI takes seconds in real life: hold the draft response 8 s
  await page.route('**/draft', async (r) => { await new Promise((ok) => setTimeout(ok, 8000)); await r.continue(); });
  // click and look in one go, before the next page arrives
  const seen = await page.evaluate(async () => {
    const b = [...document.querySelectorAll<HTMLButtonElement>('#composer .tones .btn')].find((x) => /Згенерувати відповідь/.test(x.textContent || ''))!;
    b.click();
    await new Promise((ok) => setTimeout(ok, 50));
    const st = document.querySelector('#composer .genstatus');
    const r = st?.getBoundingClientRect();
    return { onScreen: !!r && r.top >= 0 && r.bottom <= innerHeight, text: st?.textContent, role: st?.getAttribute('role'), nav: document.documentElement.dataset.navigating, busy: b.classList.contains('is-busy'),
      others: [...document.querySelectorAll<HTMLButtonElement>('#composer .tones .btn')].filter((x) => x !== b).every((x) => x.getAttribute('aria-disabled') === 'true' && x.disabled) };
  });
  // onScreen: scrolled up in the chat, the loader is still in view (review F1)
  expect(seen).toEqual({ onScreen: true, text: 'ШІ пише відповідь…', role: 'status', nav: '1', busy: true, others: true });
  await expect(page.locator('.draftuk')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.genstatus')).toHaveCount(0);
});
});

// owner 2026-12-14: «после генерации этот блок не скроллится и я не вижу, на какое сообщение мы отвечаем»
test('after a draft the client message is on screen and the page scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 430, height: 800 });
  const long = 'Oi Eugenia, sim vou querer então 2 fatias deste bolo para experimentar. Pego na segunda com você? Quais são os sabores de bolo que fará no tamanho de meio quilo? De qualquer forma vou querer encomendar o Napoleão para o Natal, para pegar no dia 24 pela manhã.';
  await incoming(page, { channel: 'whatsapp', chat: 'wa-scroll', title: 'Scroll Rita', text: long });
  await page.goto('/chats');
  await page.locator('a.chatrow', { hasText: 'Scroll Rita' }).first().click();
  await page.getByRole('button', { name: /Згенерувати відповідь/ }).click();
  await expect(page.locator('.draftuk')).toBeVisible();
  // the client's message is visible, not hidden under the composer
  const msg = page.locator('.msg.in', { hasText: 'Pego na segunda' }).last();
  const m = (await msg.boundingBox())!; const c = (await page.locator('#composer').boundingBox())!;
  expect(m.y).toBeGreaterThanOrEqual(-1);
  expect(m.y, 'the message starts above the composer').toBeLessThan(c.y);
  expect(await page.locator('#composer').evaluate((e) => getComputedStyle(e).position)).toBe('static');
  // and the page scrolls down to the send button
  await page.locator('#composer .send').scrollIntoViewIfNeeded();
  await expect(page.locator('#composer .send')).toBeInViewport();
  await page.evaluate(() => scrollTo(0, 0));
  await page.locator('.msg.in', { hasText: 'Pego na segunda' }).last().scrollIntoViewIfNeeded();
  await page.screenshot({ path: '.tmp/composer-scroll-430.png' });
});
