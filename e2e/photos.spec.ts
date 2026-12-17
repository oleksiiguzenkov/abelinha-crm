import { test, expect, type Page } from '@playwright/test';
import { pickStore } from './photo-kit.ts';

// Product photos from lidl.pt (fakes mode answers from tests/fixtures/lidl), own photo, «Без фото»; design shots (A29–A32, A36, A51).
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function newProduct(page: Page, name: string, store: string): Promise<string> {
  await page.goto('/prices/new');
  await page.getByLabel('Назва українською').fill(name);
  await page.getByLabel('Упаковка').fill('250');
  await pickStore(page, store);
  await page.getByRole('button', { name: 'Зберегти' }).click();
  await expect(page).toHaveURL(/\/prices\/\d+\?t=added/);
  return new URL(page.url()).pathname;
}

test('find, wrong item, no photo, own photo', async ({ page }) => {
  // a Continente product is never searched by the worker: only the button finds its photo
  const url = await newProduct(page, 'Manteiga caseira', 'Continente');
  const photo = page.locator('#photo');
  await expect(photo).toContainText('Фото ще немає');
  await photo.getByRole('button', { name: 'Знайти фото', exact: true }).click();
  await expect(page.locator('.toast, [role=status]').first()).toContainText('Фото знайдено на lidl.pt');
  await expect(photo).toContainText('NOVA AÇORES Manteiga');
  const img = photo.locator('img.thumb.prod');
  await expect(img).toHaveAttribute('src', /^\/media\/products\//);
  await expect.poll(() => img.evaluate((e: HTMLImageElement) => e.complete && e.naturalWidth)).toBeGreaterThan(0);
  const first = await img.getAttribute('src');

  // «Це не той товар»: pick another of the listed products
  await photo.getByText(/Це не той товар/).click();
  await photo.locator('label.pick', { hasText: 'MIMOSA Manteiga Magra' }).click();
  await photo.getByRole('button', { name: 'Взяти фото цього товару' }).click();
  await expect(page.locator('#photo')).toContainText('lidl.pt: MIMOSA Manteiga Magra');
  await expect(page.locator('#photo img.thumb.prod')).not.toHaveAttribute('src', first!);

  // «Без фото» removes it and it stays off
  await page.locator('#photo').getByRole('button', { name: 'Без фото' }).click();
  await expect(page.locator('#photo')).toContainText('Без фото');
  await expect(page.locator('#photo img.thumb.prod')).toHaveCount(0);
  await page.waitForTimeout(3500); // one fakes-mode photo pass
  await page.goto(url);
  await expect(page.locator('#photo img.thumb.prod')).toHaveCount(0);

  // a wrong file is refused with a field error, then her own photo wins over lidl.pt
  await page.locator('#pf').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await expect(page.locator('#e-photo')).toContainText('Підходять фото JPG, PNG або WebP');
  await page.locator('#pf').setInputFiles({ name: 'own.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.locator('#photo')).toContainText('Своє фото');
  const own = await page.locator('#photo img.thumb.prod').getAttribute('src');
  await page.locator('#photo').getByRole('button', { name: 'Знайти фото', exact: true }).click();
  await expect(page.locator('.toast, [role=status]').first()).toContainText('ваше фото залишилось');
  await expect(page.locator('#photo img.thumb.prod')).toHaveAttribute('src', own!);
});

test('heic photo from an iPhone', async ({ page }) => {
  const fs = await import('node:fs');
  const heic = fs.readFileSync('tests/fixtures/heic/small.heic');
  await newProduct(page, 'Natas iPhone', 'Continente');
  await page.locator('#pf').setInputFiles({ name: 'IMG_0001.HEIC', mimeType: 'image/heic', buffer: heic });
  await expect(page.locator('#photo')).toContainText('Своє фото');
  const img = page.locator('#photo img.thumb.prod');
  await expect(img).toHaveAttribute('src', /^\/media\/products\/.+\.jpg$/);
  await expect.poll(() => img.evaluate((e: HTMLImageElement) => e.complete && e.naturalWidth)).toBe(64);
  // a receipt photo in HEIC is read like any photo
  await page.goto('/receipts/new');
  await page.locator('#rf').setInputFiles({ name: 'IMG_0002.HEIC', mimeType: 'image/heic', buffer: heic });
  await page.getByRole('button', { name: 'Розпізнати' }).click();
  await expect(page).toHaveURL(/\/receipts\/\d+\?t=draft/);
});

test('photo on prices and shopping', async ({ page }) => {
  // the demo Lidl products get their photos from the background pass
  await expect.poll(async () => { await page.goto('/prices?store=Lidl'); return page.locator('img.thumb.prod').count(); }, { timeout: 20_000 }).toBeGreaterThan(0);
  for (const [w, h] of [[1280, 800], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto('/prices?store=Lidl');
    await expect(page.locator('.list img.thumb.prod').first()).toBeVisible();
    await page.goto('/shopping?period=week');
    const shop = page.locator('ul.shop img.thumb.prod').first();
    await expect(shop).toBeVisible();
    const box = (await shop.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(40);
    // no row overflows the phone width
    const over = await page.evaluate(() => [...document.querySelectorAll('ul.shop > li')].some((li) => li.getBoundingClientRect().right > window.innerWidth + 1));
    expect(over).toBe(false);
    expect(await page.evaluate(() => [...document.images].filter((i) => /^https?:/.test(i.getAttribute('src') ?? '') && !i.src.startsWith(location.origin)).length)).toBe(0);
  }
});

test('design shots', async ({ page }) => {
  const url = await newProduct(page, 'Manteiga design', 'Lidl');
  await page.locator('#photo').getByRole('button', { name: 'Знайти фото', exact: true }).click();
  await expect(page.locator('#photo img.thumb.prod')).toBeVisible();
  const shots: [string, string, (p: Page) => Promise<void>][] = [
    ['product', url, async (p) => { await p.locator('#photo').getByText(/Це не той товар/).click(); }],
    ['merge', '/bakes/merge', async () => {}],
    ['settings', '/more/settings', async (p) => { await p.locator('#f-modelFast').scrollIntoViewIfNeeded(); }],
    ['connections', '/more/connections', async () => {}],
  ];
  for (const [w, h, tag] of [[1280, 800, 'laptop'], [390, 844, 'phone']] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const [name, u, prep] of shots) {
      if (tag === 'phone' && name === 'connections') continue; // 7 shots in all
      await page.goto(u);
      await prep(page);
      await page.evaluate(() => document.fonts.ready);
      const scrollW = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(scrollW, `${tag}-${name}: no sideways scroll`).toBeLessThanOrEqual(w);
      const buf = await page.screenshot({ path: `test-results/design/${tag}-${name}.png`, fullPage: name !== 'settings' && !(tag === 'phone' && name === 'product') });
      expect(buf.length).toBeGreaterThan(5000);
    }
  }
});

test('photo zoom: hover peek and lightbox without leaving the list', async ({ page }) => {
  // owner 2026-12-13: «При наведении на картинку показывай ее крупно в лайтбоксике»
  await page.goto('/prices/new');
  await page.getByLabel('Назва українською').fill('Кориця зум');
  await page.getByLabel('Упаковка').fill('30');
  await pickStore(page, 'Lidl');
  await page.locator('form button[type=submit]').last().click();
  await page.setInputFiles('#photo input[type=file]', { name: 'p.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.locator('#photo')).toContainText('Своє фото');
  await page.goto('/prices?q=' + encodeURIComponent('Кориця зум'));
  const img = page.locator('a.row img[data-zoom]').first();
  await expect(img).toHaveAttribute('src', /\?small$/);
  // the second time the list opens, the picture comes from the device (owner 2026-12-17: «каждый раз долго грузятся»)
  const loaded = () => img.evaluate(async (i: HTMLImageElement) => { await i.decode(); return (performance.getEntriesByName(i.src)[0] as PerformanceResourceTiming).transferSize; });
  await loaded(); await page.goto('/prices'); await page.goto('/prices?q=' + encodeURIComponent('Кориця зум')); expect(await loaded()).toBe(0);
  await img.hover();
  await expect(page.locator('.zoom-peek')).toBeVisible();
  await img.click();
  const dlg = page.getByRole('dialog', { name: 'Кориця зум' });
  await expect(dlg).toBeVisible(); await expect(dlg.locator('img')).toHaveAttribute('src', /\/media\/products\/[^?]+$/); // the full one
  await expect(page).toHaveURL(/\/prices\?q=/);
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
  await img.click();
  await page.getByRole('button', { name: 'Закрити' }).click();
  await expect(dlg).toBeHidden();
});

test('new product: Ukrainian name + space lists Lidl products; a pick fills the form and brings the photo', async ({ page }) => {
  // owner 2026-12-13: «пишет название на украинском или русском и ставит пробел… вываливается список подходящих товаров»
  await page.goto('/more/connections');
  const card = page.locator('#lidl');
  await card.getByText('Для налаштування').click();
  if (await card.getByLabel('Refresh token Lidl Plus').isVisible()) {
    await card.getByLabel('Refresh token Lidl Plus').fill('e2e-refresh-token-0001');
    await card.getByRole('button', { name: /Зберегти/ }).first().click();
  }
  await page.goto('/prices/new');
  const name = page.getByLabel('Назва українською');
  await name.pressSequentially('Кориця ');
  const item = page.getByRole('button', { name: /Kania Canela em Pau/ });
  await expect(item).toBeVisible();
  await expect(page.getByText('Lidl: «canela» — оберіть товар')).toBeVisible();
  await page.screenshot({ path: '.tmp/shots/lidl-search.png' });
  await item.click();
  await expect(page.getByLabel('Упаковка')).toHaveValue('30');
  await expect(page.getByLabel('Ціна упаковки, €')).toHaveValue('0,78');
  await expect(page.getByLabel('Магазин', { exact: true })).toHaveValue('Lidl');
  await page.screenshot({ path: '.tmp/shots/lidl-picked.png' });
  await page.locator('form button[type=submit]').last().click();
  await expect(page).toHaveURL(/\/prices\/\d+\?t=added/);
  await expect(page.locator('#photo')).toContainText('Фото з Lidl Plus');
  await expect(page.getByText('Kania Canela em Pau').first()).toBeVisible();
});

test('new product search: a picture Lidl never delivers shows a «Lidl» tile; «12Stk.» fills 12 pieces', async ({ page }) => {
  // owner 2026-12-14 «где изображения?» (Desktop/1.png): no broken frames; eggs come as «12Stk.»
  await page.goto('/prices/new');
  await page.getByLabel('Назва українською').pressSequentially('яйця ');
  const item = page.getByRole('button', { name: /Ovos L de Galinhas/ });
  await expect(item).toBeVisible();
  await expect(item.locator('.lidl-pic.none')).toHaveText('Lidl');
  await item.click();
  await expect(page.getByLabel('Одиниця')).toHaveValue('pcs');
  await expect(page.getByLabel('Упаковка')).toHaveValue('12');
  await expect(page.getByLabel('Ціна упаковки, €')).toHaveValue('3,19');
});

test('recipe: a typed name + space lists Lidl products; a pick creates the product with photo, pack and price', async ({ page }) => {
  // owner 2026-12-14: «какого хуя в рецепте нет такого?»
  await page.goto('/more/connections');
  const card = page.locator('#lidl');
  await card.getByText('Для налаштування').click();
  if (await card.getByLabel('Refresh token Lidl Plus').isVisible()) {
    await card.getByLabel('Refresh token Lidl Plus').fill('e2e-refresh-token-0001');
    await card.getByRole('button', { name: /Зберегти/ }).first().click();
  }
  await page.goto('/recipes');
  await page.goto(`${await page.locator('a.card').first().getAttribute('href')}/edit`);
  await page.getByRole('button', { name: 'Додати інгредієнт' }).click();
  const row = page.locator('ol.ings > li.ing').last();
  await row.locator('input[role=combobox]').pressSequentially('дріжджі ');
  const opt = page.getByRole('option', { name: /Fermento/ }).first();
  await expect(opt).toBeVisible();
  await expect(page.locator('.pk-head')).toContainText('У Lidl: «fermento»');
  await page.screenshot({ path: '.tmp/shots/recipe-lidl.png' });
  await opt.click();
  await expect(row.locator('input[role=combobox]')).toHaveValue('Дріжджі');
  await expect(row.locator('.pk-face')).toHaveJSProperty('tagName', 'IMG');
  await expect(row.locator('input[name=qty]')).toBeFocused();
});

test('new product: editing the name after a pick keeps the pick; an empty name takes the searched word', async ({ page }) => {
  // owner 2026-12-14 Desktop/6.png: «название уже найденного товара нужно вводить руками?»
  await page.goto('/prices/new');
  const name = page.getByLabel('Назва українською');
  await name.pressSequentially('Кориця ');
  await page.getByRole('button', { name: /Kania Canela em Pau/ }).click();
  await name.fill('');
  await page.locator('form button[type=submit]').last().click();
  await expect(page).toHaveURL(/\/prices\/\d+\?t=added/);
  await expect(page.locator('main')).toContainText('Кориця');
  await expect(page.locator('#photo')).toContainText('Фото з Lidl Plus');
});

test('recipe: a Lidl product whose pack cannot be read opens the panel carrying the pick; closing the panel drops it', async ({ page }) => {
  // review 094453 F1/F2
  await page.goto('/recipes');
  await page.goto(`${await page.locator('a.card').nth(1).getAttribute('href')}/edit`);
  await page.getByRole('button', { name: 'Додати інгредієнт' }).click();
  const row = page.locator('ol.ings > li.ing').last();
  const cb = row.locator('input[role=combobox]');
  await cb.pressSequentially('желатин ');
  await page.getByRole('option', { name: /Gelatina em Folhas/ }).click();
  const panel = page.locator('#f-new');
  await expect(panel).toHaveAttribute('open', '');
  await expect(page.getByLabel('Назва нового продукту')).toHaveValue('Желатин');
  await expect(page.locator('#f-new_price')).toHaveValue('2,29');
  await panel.getByRole('radio', { name: 'грами' }).check();
  await page.locator('#f-new_pack').fill('250');
  await page.getByRole('button', { name: 'Створити продукт' }).click();
  await expect(cb).toHaveValue('Желатин');
  await expect(row.locator('.pk-face')).toHaveJSProperty('tagName', 'IMG');
  // another pick left in the panel, then the panel closed by hand: the next product made there is plain
  await page.getByRole('button', { name: 'Додати інгредієнт' }).click();
  const row2 = page.locator('ol.ings > li.ing').last();
  await row2.locator('input[role=combobox]').pressSequentially('желатин ');
  await row2.locator('li.pk-lidl', { hasText: 'Gelatina em Folhas' }).click();
  await expect(panel).toHaveAttribute('open', '');
  await panel.locator('summary').click();
  await expect(panel).not.toHaveAttribute('open', '');
  await panel.locator('summary').click();
  await page.getByLabel('Назва нового продукту').fill('Сіль кухонна');
  await panel.getByRole('radio', { name: 'грами' }).check();
  await page.locator('#f-new_pack').fill('1000');
  await page.locator('#f-new_price').fill('');
  await page.getByRole('button', { name: 'Створити продукт' }).click();
  await expect(row2.locator('input[role=combobox]')).toHaveValue('Сіль кухонна');
  await expect(row2.locator('.pk-face')).not.toHaveJSProperty('tagName', 'IMG');
});

test('«Ціни продуктів» search: filters as you type, a space lists Lidl products, a pick creates and opens the product', async ({ page }) => {
  // owner 2026-12-14 Desktop/3.png: «нигде блядь оно не работает!» — typed into the list's own search field
  await page.goto('/prices');
  const q = page.getByRole('searchbox').or(page.locator('#pq'));
  const all = await page.locator('.list > .pickrow:visible').count();
  await page.locator('#pq').pressSequentially('кориця ');
  await expect(page.locator('[data-lidl-list-find]')).toContainText('У Lidl: «canela»');
  expect(await page.locator('.list > .pickrow:visible').count()).toBeLessThan(all);
  await expect(page.locator('.list > .pickrow:visible').first()).toContainText(/Кориця/i);
  await page.screenshot({ path: '.tmp/shots/prices-lidl.png' });
  await page.locator('[data-lidl-list-find] .lidl-it', { hasText: 'Kania Canela em Pau' }).click();
  await expect(page).toHaveURL(/\/prices\/\d+\?t=(added|saved)/);
  await expect(page.locator('#photo')).toContainText('Фото з Lidl Plus');
  void q;
  // a pack the app cannot read: the new-product form opens with the name and the Lidl list already there
  await page.goto('/prices');
  await page.locator('#pq').pressSequentially('желатин ');
  await page.locator('[data-lidl-list-find] .lidl-it', { hasText: 'Gelatina em Folhas' }).click();
  await expect(page).toHaveURL(/\/prices\/new\?name=/);
  await expect(page.getByLabel('Назва українською')).toHaveValue('Желатин');
  await expect(page.getByRole('button', { name: /Gelatina em Folhas/ })).toBeVisible();
});

test('«Ціни продуктів»: no match among your products leaves no empty frame (owner 2026-12-14: «что это за пустой блок?»)', async ({ page }) => {
  await page.goto('/prices');
  await page.locator('#pq').fill('qzxw');
  await expect(page.locator('form[data-bulk]')).toBeHidden();
  await expect(page.locator('.mine-none')).toHaveText('Серед ваших продуктів «qzxw» немає');
  await page.locator('#pq').fill('');
  await expect(page.locator('form[data-bulk]')).toBeVisible();
  await expect(page.locator('.mine-none')).toBeHidden();
});

test('«Знайти в інтернеті»: a product not in Lidl fills the form from a shop, with its photo (owner 2026-12-14)', async ({ page }) => {
  await page.goto('/prices/new');
  await expect(page.locator('[data-web-find]')).toBeVisible();
  await page.locator('#f-name').fill('білий шоколад callebaut 2,5 кг');
  await page.getByRole('button', { name: 'Знайти в інтернеті' }).click();
  await expect(page.locator('[data-web-status]')).toContainText('Перевірте форму');
  await expect(page.locator('#f-name')).toHaveValue('Білий шоколад Callebaut W2');
  await expect(page.locator('#f-unit')).toHaveValue('g');
  await expect(page.locator('#f-pack')).toHaveValue('2500');
  await expect(page.locator('#f-price')).toHaveValue('51,95');
  await expect(page.locator('#f-store')).toHaveValue('Partyval');
  await expect(page.locator('.web-chosen img')).toBeVisible();
  await expect(page.locator('.web-chosen .meta')).toContainText('Partyval · 2,5 кг · 51,95 €');
  await page.screenshot({ path: '.tmp/shots/web-find.png' });
  await page.getByRole('button', { name: 'Зберегти' }).click();
  await expect(page).toHaveURL(/\/prices\/\d+\?t=added/);
  await expect(page.locator('#photo')).toContainText('Своє фото');
});
