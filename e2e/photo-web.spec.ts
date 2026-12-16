import { test, expect, type Page } from '@playwright/test';
import { ORIGIN, SMALL, TIN, ROYAL, file, finds, form, found, jpegOf, offers, reads, row, searches } from './photo-kit.ts';

// The photographed product is found in online shops (owner 2026-12-16): the form fills, one tap settles the size.
const shot = (page: Page) => page.locator('form[data-shot=new] input[type=file]');
const say = (page: Page) => page.locator('[data-web-say]');
const pics = (page: Page) => page.locator('[data-pics]');
let shots = 0;
/** Each photographed product has a name of its own: a name already in the list opens «Схоже, це вже є» instead of the form. */
const fresh = () => ({ ...TIN, nameUk: `Розпушувач знімок ${++shots}`, namePt: '' });
async function take(page: Page, found: Parameters<typeof finds>[1], read: Record<string, unknown> = {}) {
  await reads(page, { ...fresh(), ...read }); await finds(page, found); await page.goto('/prices/new'); await shot(page).setInputFiles(SMALL); await expect(page).toHaveURL(/shot=/);
}
const has = async (page: Page, v: Partial<Record<'name' | 'unit' | 'pack' | 'price' | 'store', string>>) => { const f = form(page); for (const [k, x] of Object.entries(v)) await expect(f[k as 'name']).toHaveValue(x); };

test('size unknown, one tap, saved', async ({ page }) => {
  const errs: string[] = []; page.on('pageerror', (e) => errs.push(String(e)));
  await take(page, { ...offers(ROYAL), delayMs: 800 });
  await expect(say(page)).toContainText('Шукаю цей товар в інтернеті…');
  await expect(page.locator('[data-web-offers] legend')).toHaveText('Яка упаковка у вас?'); await expect(page.locator('[data-web-offers] label')).toHaveCount(6);
  await has(page, { name: 'Розпушувач тіста Royal', unit: '', pack: '', price: '', store: '' });
  await row(page, '113 г · 2,34 € · Continente').click(); await has(page, { unit: 'g', pack: '113', price: '2,34', store: 'Continente' });
  const src = page.locator('[data-web-src]'); await expect(src).toContainText('Ціна з сайту Continente, у магазині може бути інша.');
  const [shop] = await Promise.all([page.waitForEvent('popup'), src.getByRole('link', { name: 'Сторінка товару' }).click()]); expect(page.url()).toContain('shot='); await shop.close();
  await row(page, '80 г · 1,29 € · Auchan').click(); await has(page, { pack: '80', price: '1,29', store: 'Auchan' }); await expect(page.getByText('Сфотографувати цінник')).toBeVisible();
  // the tag in the shop is surer than the internet
  await reads(page, { kind: 'price_tag', nameUk: '', namePt: '', unit: null, packQty: null, packPriceEur: 1.19, unitPriceEur: null, store: '' });
  await page.locator('[data-shot=tag] input').setInputFiles(SMALL); await has(page, { pack: '80', price: '1,19', store: 'Auchan' }); await expect(src).not.toContainText('Ціна з сайту');
  await form(page).save.click(); await expect(page).toHaveURL(/t=added/); await has(page, { name: 'Розпушувач тіста Royal', unit: 'g', pack: '80', price: '1,19', store: 'Auchan' }); await expect(page.locator('main')).toContainText('Fermento em Pó Royal');
  expect(errs).toEqual([]);
});

test('tap and save at once', async ({ page }) => {
  await take(page, offers(ROYAL)); await expect(found(page)).toBeVisible();
  await page.route('**/prices/shot/web', async (r) => { await new Promise((ok) => setTimeout(ok, 600)); await r.continue(); });
  await row(page, '226 г · 2,99 €').click(); await form(page).save.click(); await expect(page).toHaveURL(/t=added/); await has(page, { pack: '226', price: '2,99', store: 'Auchan' });
  // «Зберегти» pressed twice while the tapped row is still on its way: one product, with that row's size
  await page.unroute('**/prices/shot/web'); await take(page, offers(ROYAL), { nameUk: 'Розпушувач двічі' }); await row(page, '80 г · 1,29 €').click(); await has(page, { pack: '80' });
  await page.route('**/prices/shot/web', async (r) => { await new Promise((ok) => setTimeout(ok, 600)); await r.continue(); });
  await row(page, '113 г · 2,34 €').click(); await page.evaluate(() => { const f = document.querySelector<HTMLFormElement>('form[data-web-form]')!; f.requestSubmit(); f.requestSubmit(); });
  await expect(page).toHaveURL(/t=added/); await has(page, { pack: '113', price: '2,34', store: 'Continente' });
});

test('tap without an answer saves nothing', async ({ page }) => {
  await take(page, offers(ROYAL)); await row(page, '80 г · 1,29 €').click(); await has(page, { pack: '80', price: '1,29' });
  await page.route('**/prices/shot/web', (r) => r.abort()); await row(page, '113 г · 2,34 €').click(); await form(page).save.click();
  await expect(say(page)).toContainText('Не вдалося отримати відповідь', { timeout: 15_000 }); await expect(page).toHaveURL(/shot=/);
  await expect(row(page, '80 г · 1,29 €').locator('input')).toBeChecked(); await has(page, { pack: '80', price: '1,29' });
  await form(page).save.click(); await expect(page).toHaveURL(/t=added/); await has(page, { pack: '80', price: '1,29', store: 'Auchan' });
});

test('size known', async ({ page }) => {
  await take(page, offers(ROYAL), { unit: 'g', packQty: 113, store: 'Auchan' });
  await has(page, { name: 'Розпушувач тіста Royal', unit: 'g', pack: '113', price: '1,59', store: 'Auchan' }); await expect(say(page)).toContainText('Перевірте й натисніть «Зберегти»');
  await form(page).save.click(); await expect(page).toHaveURL(/t=added/);
});

test('save without waiting', async ({ page }) => {
  await take(page, { ...offers(ROYAL), delayMs: 1500 }, { nameUk: 'Розпушувач без чекання' }); await expect(say(page)).toContainText('Шукаю'); const f = form(page);
  await f.unit.selectOption('g'); await f.pack.fill('100'); await f.price.fill('1,00'); await f.save.click(); await expect(page).toHaveURL(/t=added/);
  await page.waitForTimeout(1700); await page.reload(); await has(page, { name: 'Розпушувач без чекання', pack: '100', price: '1' });
});

test('not found, failure, again', async ({ page }) => {
  await take(page, { found: false }, { nameUk: 'Розпушувач рідкісний' }); await expect(say(page)).toContainText('В інтернеті цей товар не знайшовся'); await has(page, { name: 'Розпушувач рідкісний', unit: '', price: '' });
  await finds(page, 'fail'); await say(page).getByRole('button', { name: 'Шукати ще раз' }).click(); await expect(say(page)).toContainText('Пошук в інтернеті не вдався');
  await form(page).price.fill('5,00'); await finds(page, offers(ROYAL)); await say(page).getByRole('button', { name: 'Шукати ще раз' }).click();
  await row(page, '113 г · 1,59 €').click(); await has(page, { pack: '113', price: '5,00', store: 'Auchan' }); await expect(say(page)).toContainText('Вашу ціну залишено');
});

test('typed values survive', async ({ page }) => {
  await take(page, { ...offers(ROYAL), delayMs: 1200 }); const f = form(page);
  await f.name.fill('Моя назва'); await f.store.click(); await page.keyboard.type('Ринок', { delay: 60 });
  await expect(found(page)).toBeVisible({ timeout: 10_000 }); await has(page, { name: 'Моя назва', store: 'Ринок' }); await expect(f.store).toBeFocused();
  await row(page, '113 г · 2,34 €').click(); await has(page, { name: 'Моя назва', pack: '113', price: '2,34', store: 'Ринок' });
  // another size typed over: its own price, or none
  await f.pack.fill('226'); await f.pack.blur(); await expect(f.price).not.toHaveValue('2,34'); await has(page, { pack: '226' });
  // keyboard: the focus stays on the row that was chosen
  await f.pack.fill(''); const radio = row(page, '226 г · 4,39 €').locator('input'); await radio.focus(); await page.keyboard.press('Space');
  await expect(page.locator('[data-web-offers] label')).toHaveCount(6); await expect(radio).toBeChecked(); await expect(radio).toBeFocused(); await has(page, { pack: '226', price: '4,39' });
});

test('reload does not search again', async ({ page }) => {
  await take(page, offers(ROYAL)); await expect(found(page)).toBeVisible(); const n = await searches(page);
  await page.reload(); await expect(page.locator('[data-web-offers] label')).toHaveCount(6); await page.goto('/prices'); await page.goBack(); await expect(page.locator('[data-web-offers] label')).toHaveCount(6); expect(await searches(page)).toBe(n);
  // a reload in the middle of a search joins it
  await take(page, { ...offers(ROYAL), delayMs: 1200 }); await expect(say(page)).toContainText('Шукаю'); await page.reload(); await expect(found(page)).toBeVisible(); expect(await searches(page)).toBe(n + 1);
});

test('request cut off', async ({ page, context }) => {
  let cut = 0; await page.route('**/prices/shot/web', async (r) => { if (cut++) return r.continue(); await new Promise((ok) => setTimeout(ok, 300)); await r.abort(); });
  const n = await searches(page);
  await page.route('**/__x', (r) => r.abort()); await take(page, offers(ROYAL)); await expect(found(page)).toBeVisible({ timeout: 12_000 }); expect(await searches(page)).toBe(n + 1); expect(cut).toBeGreaterThan(1);
  // no connection at the moment of a tap
  await context.setOffline(true); await row(page, '80 г · 1,89 €').click(); await page.waitForTimeout(300); await context.setOffline(false); await has(page, { pack: '80', price: '1,89' });
});

test('shop photo offered, taken, given back', async ({ page }) => {
  await take(page, offers(ROYAL)); await expect(found(page)).toBeVisible(); await expect(pics(page)).toHaveCount(0);
  await row(page, '113 г · 2,34 €').click(); await expect(pics(page).locator('img')).toHaveCount(2); await expect(pics(page).locator('figure.on')).toContainText('Ваше фото');
  await page.getByRole('button', { name: 'Взяти фото з магазину' }).click(); await expect(pics(page).locator('figure.on')).toContainText('Фото з магазину');
  await page.getByRole('button', { name: 'Повернути моє фото' }).click(); await expect(pics(page).locator('figure.on')).toContainText('Ваше фото');
  await form(page).save.click(); await expect(page).toHaveURL(/t=added/); expect(await page.locator('#photo img.thumb.prod').evaluate((e: HTMLImageElement) => e.decode().then(() => e.naturalWidth))).toBe(120);
  await take(page, offers([[113, 2.34, 'Continente']]), { unit: 'g', packQty: 113 }); await page.getByRole('button', { name: 'Взяти фото з магазину' }).click();
  await form(page).save.click(); await expect(page).toHaveURL(/t=added/); expect(await page.locator('#photo img.thumb.prod').evaluate((e: HTMLImageElement) => e.decode().then(() => e.naturalWidth))).toBe(1);
  // no picture, no offer
  await take(page, offers([[113, 2.34, 'Continente', 'none']]), { unit: 'g', packQty: 113 }); await has(page, { price: '2,34' }); await page.waitForTimeout(500); await expect(pics(page)).toHaveCount(0);
});

test('taken photo follows the size', async ({ page }) => {
  await take(page, offers([[80, 1.29, 'Auchan'], [113, 2.34, 'Continente', 'slow/113'], [226, 4.39, 'Continente', 'none']])); const src = () => pics(page).locator('img').nth(1).getAttribute('src'); const pick = page.locator('input[name=photo_pick]');
  await row(page, '80 г').click(); await page.getByRole('button', { name: 'Взяти фото з магазину' }).click(); const a = await src(); await expect(pick).toHaveValue('0');
  await row(page, '113 г').click(); await has(page, { pack: '113' }); expect(await src(), 'the size did not wait').toBe(a); await expect(pick).toHaveValue('0');
  await expect(pick).toHaveValue('1'); expect(await src()).not.toBe(a); await expect(pics(page).locator('figure.on')).toContainText('Фото з магазину'); const b = await src();
  await row(page, '226 г').click(); await has(page, { pack: '226' }); await page.waitForTimeout(500); expect(await src()).toBe(b); await expect(pick).toHaveValue('1'); await expect(page.getByRole('button', { name: 'Повернути моє фото' })).toBeVisible();
  await form(page).save.click(); await expect(page).toHaveURL(/t=added/); await expect(page.locator('#photo')).toContainText('Своє фото');
});

test('taken photo survives an error', async ({ page }) => {
  await take(page, offers(ROYAL)); await row(page, '113 г · 2,34 €').click(); await page.getByRole('button', { name: 'Взяти фото з магазину' }).click(); const src = await pics(page).locator('img').nth(1).getAttribute('src');
  await form(page).name.fill(''); await form(page).save.click(); await expect(page.locator('.errsum')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Повернути моє фото' })).toBeVisible(); expect(await pics(page).locator('img').nth(1).getAttribute('src')).toBe(src); await expect(row(page, '113 г · 2,34 €').locator('input')).toBeChecked(); await has(page, { pack: '113', price: '2,34' });
  await form(page).name.fill('Розпушувач після помилки'); await form(page).save.click(); await expect(page).toHaveURL(/t=added/); expect(await page.locator('#photo img.thumb.prod').evaluate((e: HTMLImageElement) => e.decode().then(() => e.naturalWidth))).toBe(1);
});

test('product already there', async ({ page }) => {
  await page.goto('/prices/new'); const f = form(page); await f.name.fill('Розпушувач відомий'); await f.pack.fill('113'); await f.price.fill('2,19'); await f.store.fill('Continente'); await f.save.click(); await expect(page).toHaveURL(/t=added/); const url = new URL(page.url()).pathname;
  await take(page, offers(ROYAL), { nameUk: 'Розпушувач відомий' }); await page.getByRole('link', { name: 'Так, відкрити його' }).click();
  await has(page, { name: 'Розпушувач відомий', pack: '113', price: '2,34' }); await expect(say(page)).toContainText('Було 2,19 €, стане 2,34 €'); await expect(page.locator('[data-web-offers] label')).toHaveCount(2);
  await page.getByRole('button', { name: 'Взяти фото з магазину' }).click(); await f.save.click(); await expect(page).toHaveURL(/t=saved/); await page.goto(url); await has(page, { price: '2,34' }); await expect(page.locator('#photo')).toContainText('Своє фото');
});

test('another size typed, then save at once', async ({ page }) => {
  await take(page, offers(ROYAL)); await row(page, '113 г · 2,34 €').click(); await has(page, { price: '2,34', store: 'Continente' });
  await form(page).pack.fill('226'); await form(page).save.click();
  await expect(say(page)).toContainText('Ще не збережено: ціна була за іншу упаковку'); await expect(page).toHaveURL(/shot=/); await has(page, { pack: '226', price: '', store: '' });
  await expect(page.locator('[data-web-offers] label')).toHaveCount(2); await expect(page.locator('[data-web-offers] legend')).toBeInViewport(); await expect(say(page)).toBeInViewport();
  await row(page, '226 г · 4,39 €').click(); await form(page).save.click(); await expect(page).toHaveURL(/t=added/); await has(page, { pack: '226', price: '4,39', store: 'Continente' });
  // a size with one offer: nothing is emptied, one press saves
  await take(page, offers([[80, 1.89, 'Continente'], [113, 2.34, 'Continente']]), { nameUk: 'Розпушувач один дотик' }); await row(page, '113 г').click(); await has(page, { price: '2,34' });
  await form(page).pack.fill('80'); await form(page).save.click(); await expect(page).toHaveURL(/t=added/); await has(page, { pack: '80', price: '1,89', store: 'Continente' });
});

test('deleted price stays deleted after an error', async ({ page }) => {
  await take(page, offers(ROYAL)); await row(page, '113 г · 2,34 €').click(); await has(page, { price: '2,34' }); const f = form(page);
  await f.price.fill(''); await f.name.fill(''); await f.save.click(); await expect(page.locator('.errsum')).toBeVisible(); await expect(found(page)).toBeVisible(); await page.waitForTimeout(700); await has(page, { name: '', price: '', pack: '113' });
  await row(page, '113 г · 1,59 €').click(); await has(page, { price: '1,59', store: 'Auchan' });
});

test('found name is in the list already', async ({ page }) => {
  await page.goto('/prices/new'); const f = form(page); await f.name.fill('Розпушувач знайдений'); await f.pack.fill('113'); await f.price.fill('2,19'); await f.store.fill('Continente'); await f.save.click(); await expect(page).toHaveURL(/t=added/); const path = new URL(page.url()).pathname;
  const n = await searches(page); await take(page, offers(ROYAL, { nameUk: 'Розпушувач знайдений', namePt: '' })); await expect(say(page)).toContainText('Схоже, це вже є: Розпушувач знайдений');
  await f.price.fill('2,05'); await say(page).getByRole('button', { name: 'Так, відкрити його' }).click(); await expect(page).toHaveURL(new RegExp(`${path}\\?shot=`)); await has(page, { name: 'Розпушувач знайдений', pack: '113', price: '2,05' });
  await expect(found(page)).toBeVisible(); await has(page, { price: '2,05' }); expect(await searches(page)).toBe(n + 1); await f.save.click(); await expect(page).toHaveURL(/t=saved/);
});

test('without JavaScript', async ({ page, browser }) => {
  await reads(page, fresh()); await finds(page, offers(ROYAL));
  const ctx = await browser.newContext({ javaScriptEnabled: false, storageState: '.tmp/e2e-state.json', baseURL: ORIGIN }); const p = await ctx.newPage();
  await p.goto('/prices'); await shot(p).setInputFiles(SMALL); await p.getByRole('button', { name: 'Надіслати фото' }).click(); await p.getByRole('button', { name: 'Знайти в інтернеті' }).click();
  await row(p, '113 г · 2,34 €').click(); await p.getByRole('button', { name: 'Вписати обрану упаковку' }).click(); await has(p, { unit: 'g', pack: '113', price: '2,34', store: 'Continente' });
  await p.getByRole('button', { name: 'Взяти фото з магазину' }).click(); await expect(p.locator('figure.on')).toContainText('Фото з магазину'); await form(p).save.click(); await expect(p).toHaveURL(/t=added/); await ctx.close();
});

test('design shots', async ({ page, browser }) => {
  test.setTimeout(60_000);
  const art = await browser.newPage({ viewport: { width: 900, height: 1200 } });
  await art.setContent('<body style="margin:0;background:linear-gradient(#d8d2c8,#b9b1a4);font-family:sans-serif"><div style="margin:220px auto 0;width:420px;height:640px;border-radius:40px;background:#c8102e;color:#fff;display:grid;place-items:center;align-content:center;font-size:104px;font-weight:800">Royal<small style="font-size:40px">Fermento em Pó</small></div></body>');
  const PACK = file(await art.screenshot({ type: 'jpeg' }));
  await art.setContent('<body style="margin:0;background:#fff;font-family:sans-serif"><div style="margin:160px auto 0;width:520px;height:800px;border-radius:40px;background:#c8102e;color:#fff;display:grid;place-items:center;align-content:center;font-size:120px;font-weight:800">Royal<small style="font-size:44px">Fermento em Pó 113 g</small></div></body>'); const SHOP = await art.screenshot(); await art.close();
  await page.route('**/prices/web-pick/web-*', (r) => r.fulfill({ contentType: 'image/png', body: SHOP }));
  for (const [w, h, tag] of [[390, 844, 'phone'], [1280, 800, 'laptop']] as const) {
    await page.setViewportSize({ width: w, height: h });
    const snap = async (name: string) => {
      await page.evaluate(() => document.fonts.ready); expect(await page.evaluate(() => document.documentElement.scrollWidth), name).toBeLessThanOrEqual(w);
      expect(await page.locator('main').innerText(), name).not.toMatch(/shot-|web_|undefined|null|NaN|OpenAI|JSON|\bAI\b|HTTP/); await page.evaluate(() => scrollTo(0, 0)); await page.screenshot({ path: `test-results/design/web-${tag}-${name}.png`, fullPage: true });
    };
    await reads(page, fresh()); await finds(page, { ...offers(ROYAL), delayMs: 2000 }); await page.goto('/prices/new'); await shot(page).setInputFiles(PACK); await expect(say(page)).toContainText('Шукаю'); if (tag === 'phone') await snap('searching');
    await expect(found(page)).toBeVisible(); await snap('offers'); for (const b of await page.locator('[data-web-offers] label').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(48);
    await row(page, '113 г · 2,34 €').click(); await expect(pics(page)).toBeVisible(); await snap('chosen'); await page.getByRole('button', { name: 'Взяти фото з магазину' }).click(); await snap('photo-taken');
  }
  // a product in the list whose price is in the photo: its price stays, only the photo is offered
  await page.goto('/prices/new'); const f = form(page); await f.name.fill('Розпушувач із ціною'); await f.pack.fill('113'); await f.price.fill('2,19'); await f.store.fill('Continente'); await f.save.click(); await expect(page).toHaveURL(/t=added/);
  for (const [w, h, tag] of [[390, 844, 'phone'], [1280, 800, 'laptop']] as const) {
    await page.setViewportSize({ width: w, height: h }); await reads(page, { ...TIN, nameUk: 'Розпушувач із ціною', packPriceEur: 2.49 }); await finds(page, { ...offers(ROYAL), delayMs: 700 }); await page.goto('/prices/new'); await shot(page).setInputFiles(PACK);
    await page.getByRole('link', { name: 'Так, оновити ціну' }).click(); await expect(say(page)).toContainText('Шукаю фото цього товару в інтернеті…'); await expect(say(page)).toContainText('стане 2,49 €'); await expect(pics(page)).toBeVisible(); await expect(say(page)).toContainText('Було 2,19 €, стане 2,49 €'); await expect(page.locator('[data-web-offers] label')).toHaveCount(0); await has(page, { price: '2,49', store: 'Continente' });
    expect(await page.locator('main').innerText()).not.toMatch(/2,34|1,59|Вашу ціну/); expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(w); await page.evaluate(() => scrollTo(0, 0)); await page.screenshot({ path: `test-results/design/web-${tag}-listed-price.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 390, height: 844 }); await reads(page, fresh()); await finds(page, offers(ROYAL, { nameUk: 'Розпушувач із ціною', namePt: '' })); await page.goto('/prices/new'); await shot(page).setInputFiles(PACK); await expect(say(page)).toContainText('Схоже, це вже є'); await page.screenshot({ path: 'test-results/design/web-phone-already.png', fullPage: true });
  await take(page, offers(ROYAL)); await row(page, '113 г · 2,34 €').click(); await has(page, { price: '2,34' }); await f.pack.fill('226'); await f.save.click(); await expect(say(page)).toContainText('Ще не збережено'); await page.screenshot({ path: 'test-results/design/web-phone-not-saved.png' });
  await take(page, { found: false }); await expect(say(page)).toContainText('не знайшовся'); await page.screenshot({ path: 'test-results/design/web-phone-none.png', fullPage: true });
});
void jpegOf;
