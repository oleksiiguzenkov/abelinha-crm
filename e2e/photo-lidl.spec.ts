import { test, expect, type Page } from '@playwright/test';
import { ORIGIN, SMALL, cards, form, keyOff, keyOn, lidlCards, pickStore, reads } from './photo-kit.ts';

// «Схоже в Lidl» (owner 2026-12-16): free cards by themselves, nothing is filled in without a tap.
const YOGURT = { namePt: 'Milbona Iogurte Grego de Morango', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' };
async function shoot(page: Page, nameUk: string, read: Record<string, unknown> = {}) { await reads(page, { ...YOGURT, nameUk, ...read }); await page.goto('/prices/new'); await page.locator('form[data-shot=new] input[type=file]').setInputFiles(SMALL); await expect(page).toHaveURL(/shot=/); }
test.beforeEach(async ({ page }) => { const r = await page.request.post('/more/connections/lidl', { headers: { origin: ORIGIN }, form: { refreshToken: 'e2e-refresh-token-0001' } }); expect(r.ok()).toBe(true); });

test.afterEach(async ({ page }) => { await keyOff(page); });

test('card fills the form and links the product', async ({ page }) => {
  const errs: string[] = []; page.on('pageerror', (e) => errs.push(String(e))); await keyOn(page);
  await page.route('**/prices/shot/lidl', async (r) => { await new Promise((ok) => setTimeout(ok, 500)); await r.continue(); });
  await shoot(page, 'Йогурт грецький'); const f = form(page); await f.name.click(); await expect(lidlCards(page).first()).toBeVisible(); await expect(f.name).toBeFocused(); await expect(f.name).toBeInViewport();
  await expect(lidlCards(page).first()).toContainText('Milbona Iogurte Grego de Morango'); await expect(lidlCards(page).first()).toContainText('500 г · 1,65 €'); await expect(f.pack).toHaveValue('');
  await lidlCards(page).first().click(); await expect(f.unit).toHaveValue('g'); await expect(f.pack).toHaveValue('500'); await expect(f.price).toHaveValue('1,65'); await expect(f.store).toHaveValue('Lidl'); await expect(lidlCards(page).first()).toHaveAttribute('aria-pressed', 'true'); await expect(page.locator('.pics')).toBeVisible();
  for (const w of [390, 1280]) { await page.setViewportSize({ width: w, height: w < 500 ? 844 : 800 }); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); await page.screenshot({ path: `test-results/design/lidl-cards-${w}.png`, fullPage: true }); }
  // a picture from the internet instead: the values stay
  await page.getByRole('button', { name: 'Знайти фото в інтернеті' }).click(); await cards(page).nth(0).click(); await expect(cards(page).nth(0)).toHaveAttribute('aria-pressed', 'true'); await expect(f.price).toHaveValue('1,65');
  await f.save.click(); await expect(page).toHaveURL(/t=added/); await expect(page.locator('#photo')).toContainText('Своє фото'); await expect(page.locator('#photo')).toContainText('Lidl Plus'); await expect(f.price).toHaveValue('1,65'); expect(errs).toEqual([]);
});

test('typed values, the tag and another pack', async ({ page }) => {
  await shoot(page, 'Йогурт другий', { namePt: 'Milbona Iogurte Morango Grego' }); const f = form(page); await expect(lidlCards(page).first()).toBeVisible(); await lidlCards(page).first().click(); await expect(f.price).toHaveValue('1,65');
  await reads(page, { kind: 'price_tag', nameUk: '', namePt: '', unit: null, packQty: null, packPriceEur: 1.29, unitPriceEur: null, store: '' }); await page.locator('[data-shot=tag] input').setInputFiles(SMALL); await expect(f.price).toHaveValue('1,29'); await expect(f.pack).toHaveValue('500');
  await f.save.click(); await expect(page).toHaveURL(/t=added/);
  await shoot(page, 'Йогурт третій', { namePt: 'Milbona Iogurte Grego Morango' }); await expect(lidlCards(page).first()).toBeVisible(); await lidlCards(page).first().click(); await expect(f.price).toHaveValue('1,65'); await f.pack.fill('400');
  await expect(f.price).toHaveValue(''); await expect(page.locator('[data-card-src]')).toContainText(/ціна там 1,65 € лише за 500/); await expect(f.pack).toHaveValue('400'); await f.price.fill('1,40'); await f.save.click(); await expect(page).toHaveURL(/t=added/); await expect(f.price).toHaveValue('1,4');
});

test('a deleted price stays deleted after a dark tag', async ({ page }) => {
  await shoot(page, 'Йогурт без ціни', { namePt: 'Milbona Grego Iogurte Morango' }); const f = form(page); await lidlCards(page).first().click(); await expect(f.price).toHaveValue('1,65'); await f.price.fill('');
  await reads(page, { kind: 'price_tag', nameUk: '', namePt: '', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' }); await page.locator('[data-shot=tag] input').setInputFiles(SMALL);
  await expect(page.locator('main')).toContainText('Ціну на знімку не видно'); await expect(f.price).toHaveValue(''); await expect(f.pack).toHaveValue('500'); await lidlCards(page).first().click(); await expect(f.price).toHaveValue('1,65');
});

test('another brand shows nothing', async ({ page }) => {
  await shoot(page, 'Розпушувач без карток', { namePt: 'Royal Fermento em Pó' }); await page.waitForLoadState('networkidle'); await expect(lidlCards(page)).toHaveCount(0); await expect(page.locator('main')).not.toContainText('Схоже в Lidl');
});

test('what she types while the tag is being read stays', async ({ page }) => {
  await shoot(page, 'Йогурт під час читання', { namePt: 'Milbona Morango Iogurte Grego' });
  const f = form(page); const DARK = { kind: 'price_tag', nameUk: '', namePt: '', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' };
  // the answer is held in the page: WebKit loses a file upload that goes through page.route
  await page.evaluate(() => {
    const w = window as unknown as { held: number; open: () => void }; const real = window.fetch; w.held = 0;
    window.fetch = async (...a) => { const got = await real(...a); if (String(a[0]).endsWith('/prices/tag')) await new Promise<void>((ok) => { w.open = ok; w.held += 1; }); return got; };
  });
  const held = () => page.evaluate(() => (window as unknown as { held: number }).held);
  /** the card is in the form; she does `what` while the tag is being read */
  const during = async (what: () => Promise<unknown>, read: Record<string, unknown> = {}) => {
    await lidlCards(page).first().click(); await reads(page, { ...DARK, ...read });
    const was = await held(); await page.locator('[data-shot=tag] input').setInputFiles(SMALL); await expect.poll(held).toBe(was + 1); await what();
    await page.evaluate(() => (window as unknown as { open: () => void }).open()); await expect(page.locator('[data-shot=tag]')).toHaveAttribute('aria-busy', 'false');
  };
  await expect(lidlCards(page).first()).toBeVisible();
  await during(() => f.price.fill('9')); await expect(page.locator('main')).toContainText('Ціну на знімку не видно'); await expect(f.price).toHaveValue('9'); await expect(f.pack).toHaveValue('500'); await expect(f.store).toHaveValue('Lidl');
  await f.price.fill(''); await during(() => f.price.fill('')); await expect(f.price).toHaveValue(''); await expect(f.pack).toHaveValue('500');
  // the pack she typed stays, and the tag's own pack does not replace the price's
  await during(() => f.pack.fill('450')); await expect(f.pack).toHaveValue('450'); await f.pack.fill('');
  await during(() => f.store.selectOption('Auchan'), { store: 'Continente' }); await expect(f.store).toHaveValue('Auchan'); await f.store.selectOption('Lidl');
  await f.unit.selectOption('g'); await f.price.fill('9'); await f.save.click(); await expect(page).toHaveURL(/t=added/); await expect(f.price).toHaveValue('9');
});

test('another shop on the tag takes the Lidl price away', async ({ page }) => {
  await shoot(page, 'Йогурт іншої крамниці', { namePt: 'Milbona Morango Grego Iogurte' });
  const f = form(page); await lidlCards(page).first().click(); await expect(f.price).toHaveValue('1,65'); await reads(page, { kind: 'price_tag', nameUk: '', namePt: '', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: 'Continente' });
  await page.locator('[data-shot=tag] input').setInputFiles(SMALL); await expect(page.locator('[data-card-src]')).toHaveText('На ціннику магазин Continente, тому ціну з Lidl прибрано.'); await expect(f.store).toHaveValue('Continente'); await expect(f.price).toHaveValue(''); await expect(f.pack).toHaveValue('500');
});

test('she picks another shop: the Lidl price goes', async ({ page }) => {
  await shoot(page, 'Йогурт іншої полиці', { namePt: 'Milbona Grego Iogurte Morango' }); const f = form(page); const src = page.locator('[data-card-src]');
  await lidlCards(page).first().click(); await expect(f.price).toHaveValue('1,65'); await f.store.selectOption('Continente'); await expect(f.price).toHaveValue(''); await expect(src).toHaveText('Обрано магазин Continente, тому ціну з Lidl прибрано.'); await expect(f.pack).toHaveValue('500');
  // the shop before the card
  await lidlCards(page).first().click(); await expect(src).toHaveText('Обрано магазин Continente, тому ціну з Lidl прибрано.'); await expect(f.price).toHaveValue(''); await expect(f.store).toHaveValue('Continente');
  // a name that is not in the list
  await f.store.selectOption('Lidl'); await lidlCards(page).first().click(); await expect(f.price).toHaveValue('1,65'); await pickStore(page, 'Mercado Azul'); await page.locator('#f-store-new').blur(); await expect(f.price).toHaveValue(''); await expect(src).toHaveText('Обрано магазин Mercado Azul, тому ціну з Lidl прибрано.');
  // typed by her, even the same number: it stays
  await f.store.selectOption('Lidl'); await lidlCards(page).first().click(); await expect(page.locator('.pcard.is-busy')).toHaveCount(0); await f.price.fill(''); await f.price.fill('1,65'); await f.store.selectOption('Continente'); await expect(f.price).toHaveValue('1,65');
  await f.save.click(); await expect(page).toHaveURL(/t=added/); await expect(f.price).toHaveValue('1,65'); await expect(f.store).toHaveValue('Continente');
});

test('another shop after the Lidl search of a new product', async ({ page }) => {
  await page.goto('/prices/new'); const name = page.locator('[data-lidl-search]'); await name.fill('кориця'); await name.press('Space'); const tile = page.locator('[data-lidl-find] .lidl-it').first();
  await tile.click(); const price = page.locator('#f-price'); await expect(price).not.toHaveValue(''); const was = await price.inputValue();
  await pickStore(page, 'Continente'); await expect(price).toHaveValue(''); await expect(page.locator('[data-lidl-find]')).toHaveText('Обрано магазин Continente, тому ціну з Lidl прибрано.'); await expect(page.locator('input[name=plus_id]')).toHaveValue('');
  await price.fill(was); await pickStore(page, 'Auchan'); await expect(price).toHaveValue(was);
  // typed before the pick: her price and pack come back
  await page.goto('/prices/new'); await page.locator('#f-price').fill('3,10'); await page.locator('#f-pack').fill('77'); await name.fill('кориця'); await name.press('Space'); await tile.click(); await expect(price).not.toHaveValue('3,10');
  await pickStore(page, 'Continente'); await expect(price).toHaveValue('3,10'); await expect(page.locator('#f-pack')).toHaveValue('77'); await expect(page.locator('[data-lidl-find]')).toHaveText('Обрано магазин Continente, тому повернуто вашу ціну: 3,10 €.');
});

test('back to the own shop: its own price returns', async ({ page }) => {
  await page.goto('/prices/new'); let f = form(page); await f.name.fill('Йогурт свого магазину'); await f.unit.selectOption('g'); await f.pack.fill('250'); await f.price.fill('2'); await pickStore(page, 'Continente'); await f.save.click(); await expect(page).toHaveURL(/t=added/); const id = new URL(page.url()).pathname.split('/').pop()!;
  await reads(page, { nameUk: 'Йогурт свого магазину', namePt: 'Milbona Iogurte Grego Morango Natural', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' }); await page.goto('/prices/new'); await page.locator('form[data-shot=new] input[type=file]').setInputFiles(SMALL); await expect(page).toHaveURL(/shot=/);
  const shot = new URL(page.url()).searchParams.get('shot')!; await page.goto(`/prices/${id}?shot=${shot}`); f = form(page); const src = page.locator('[data-card-src]'); const card = async () => { await lidlCards(page).first().click(); await expect(f.price).toHaveValue('1,65'); await expect(f.store).toHaveValue('Lidl'); await expect(f.pack).toHaveValue('500'); };
  await card(); await f.store.selectOption('Continente'); await expect(f.price).toHaveValue('2'); await expect(f.pack).toHaveValue('250'); await expect(src).toHaveText(/^Обрано магазин Continente, тому повернуто його ціну: 2 € за 250\sг\.$/);
  // through another shop: nothing there, the own price at home
  await card(); await f.store.selectOption('Auchan'); await expect(f.price).toHaveValue(''); await expect(src).toHaveText('Обрано магазин Auchan, тому ціну з Lidl прибрано.'); await f.store.selectOption('Continente'); await expect(f.price).toHaveValue('2'); await expect(f.pack).toHaveValue('250');
  // typed after the card, or emptied by her in another shop: it stays so
  await card(); await f.price.fill('9'); await f.store.selectOption('Continente'); await expect(f.price).toHaveValue('9');
  await f.price.fill(''); await card(); await f.store.selectOption('Auchan'); await f.price.fill('3'); await f.price.fill(''); await f.store.selectOption('Continente'); await expect(f.price).toHaveValue('');
  await card(); await f.store.selectOption('Continente'); await expect(f.price).toHaveValue(''); // she emptied it before this card
  await page.goto(`/prices/${id}?shot=${shot}`); await card(); await f.store.selectOption('Continente'); await expect(f.price).toHaveValue('2'); await f.save.click(); await expect(page).toHaveURL(/t=saved/); await page.goto(`/prices/${id}`); await expect(form(page).price).toHaveValue('2'); await expect(form(page).pack).toHaveValue('250'); await expect(form(page).store).toHaveValue('Continente');
});

test('the price follows the shop', async ({ page }) => {
  await page.goto('/prices/new'); let f = form(page); await f.name.fill('Йогурт із Lidl'); await f.unit.selectOption('g'); await f.pack.fill('250'); await f.price.fill('1,50'); await pickStore(page, 'Lidl'); await f.save.click(); await expect(page).toHaveURL(/t=added/); const id = new URL(page.url()).pathname.split('/').pop()!;
  await reads(page, { nameUk: 'Йогурт із Lidl', namePt: 'Milbona Iogurte Grego Morango Fresco', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' }); await page.goto('/prices/new'); await page.locator('form[data-shot=new] input[type=file]').setInputFiles(SMALL); await expect(page).toHaveURL(/shot=/);
  const shot = new URL(page.url()).searchParams.get('shot')!; await page.goto(`/prices/${id}?shot=${shot}`); f = form(page); const src = page.locator('[data-card-src]'); const card = async () => { await lidlCards(page).first().click(); await expect(f.price).toHaveValue('1,65'); await expect(f.pack).toHaveValue('500'); await expect(f.store).toHaveValue('Lidl'); };
  // its own shop is Lidl: its own price comes back there, and leaves again with the shop
  await card(); await f.store.selectOption('Auchan'); await expect(f.price).toHaveValue(''); await f.store.selectOption('Lidl'); await expect(f.price).toHaveValue('1,5'); await expect(f.pack).toHaveValue('250'); await expect(src).toHaveText(/^Обрано магазин Lidl, тому повернуто його ціну: 1,5 € за 250\sг\.$/);
  await f.store.selectOption('Auchan'); await expect(f.price).toHaveValue(''); await expect(src).toHaveText('Обрано магазин Auchan, тому попередню ціну прибрано.');
  // another pack: no price beside it, and the line says what the price is for; the right pack again: the price too
  await f.store.selectOption('Lidl'); await card(); await f.pack.fill('300'); await expect(f.price).toHaveValue(''); await expect(src).toHaveText(/^Обрано магазин Lidl, ціна там 1,65 € лише за 500\sг, тому ціну не вписано\.$/); await f.pack.fill('500'); await expect(f.price).toHaveValue('1,65'); await expect(src).toHaveText('Ціна з Lidl.');
  await f.pack.fill('300'); await f.store.selectOption('Auchan'); await f.store.selectOption('Lidl'); await expect(f.price).toHaveValue(''); await expect(f.pack).toHaveValue('300');
  await f.save.click(); await expect(page).toHaveURL(/t=saved/); await page.goto(`/prices/${id}`); await expect(form(page).price).toHaveValue(''); await expect(form(page).pack).toHaveValue('300');
});

test('first click on save after a new shop', async ({ page }) => {
  await reads(page, { nameUk: 'Йогурт нової крамниці', namePt: 'Milbona Iogurte Morango Grego Batido', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' }); await page.goto('/prices/new'); await page.locator('form[data-shot=new] input[type=file]').setInputFiles(SMALL); await expect(page).toHaveURL(/shot=/);
  const f = form(page); await lidlCards(page).first().click(); await expect(f.price).toHaveValue('1,65'); await f.store.selectOption('+'); await page.locator('#f-store-new').pressSequentially('Loja Nova');
  // already before she leaves the field, so the button stays where it is
  await expect(f.price).toHaveValue(''); await expect(page.locator('[data-card-src]')).toHaveText('Обрано магазин Loja Nova, тому ціну з Lidl прибрано.');
  const place = () => f.save.evaluate((x) => (x as HTMLElement).offsetTop); const top = await place(); const b = (await f.save.boundingBox())!; await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down(); expect(await place()).toBe(top); await page.mouse.up(); // offsetTop: the pressed button shrinks a little, the page must not move
  await expect(page).toHaveURL(/t=added/); await expect(f.store).toHaveValue('Loja Nova'); await expect(f.price).toHaveValue('');
});

test('a second Lidl product without a price', async ({ page }) => {
  let first = true; // the second answer shows the same products without prices
  await page.route('**/prices/lidl-search?*', async (route) => { const r = await route.fetch(); const d = await r.json(); if (!first) for (const it of d.items) { it.priceCents = null; it.pack = '1kg'; } first = false; await route.fulfill({ response: r, json: d }); });
  const name = page.locator('[data-lidl-search]'); const tile = page.locator('[data-lidl-find] .lidl-it').first(); const price = page.locator('#f-price'); const pack = page.locator('#f-pack');
  for (const typed of [false, true]) {
    first = true; await page.goto('/prices/new'); if (typed) { await price.fill('3,10'); await pack.fill('77'); }
    await name.fill('кориця'); await name.press('Space'); await tile.click(); await expect(price).toHaveValue(/\d/); await expect(price).not.toHaveValue('3,10');
    await page.getByRole('button', { name: 'Інший' }).click(); await tile.click(); await expect(price).toHaveValue(typed ? '3,10' : ''); await expect(pack).toHaveValue(typed ? '77' : '1000');
    await pickStore(page, 'Auchan'); await expect(price).toHaveValue(typed ? '3,10' : '');
  }
  // the line under the name follows the shop too
  first = true; await page.goto('/prices/new'); await name.fill('кориця'); await name.press('Space'); await tile.click(); await expect(price).toHaveValue(/\d/); await pickStore(page, 'Continente'); await expect(page.locator('[data-lidl-find]')).toContainText('Обрано магазин Continente'); await pickStore(page, 'Auchan'); await expect(page.locator('[data-lidl-find]')).not.toContainText('Continente');
});

const DARK_TAG = { kind: 'price_tag', nameUk: '', namePt: '', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' } as const;
test('an unreadable tag changes nothing', async ({ page }) => {
  await page.goto('/prices/new'); let f = form(page); await f.name.fill('Йогурт із темним цінником'); await f.unit.selectOption('g'); await f.pack.fill('250'); await f.price.fill('2'); await pickStore(page, 'Continente'); await f.save.click(); await expect(page).toHaveURL(/t=added/); const id = new URL(page.url()).pathname.split('/').pop()!;
  await reads(page, { nameUk: 'Йогурт із темним цінником', namePt: 'Milbona Iogurte Grego Morango Escuro', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' }); await page.goto('/prices/new'); await page.locator('form[data-shot=new] input[type=file]').setInputFiles(SMALL); await expect(page).toHaveURL(/shot=/);
  const shot = new URL(page.url()).searchParams.get('shot')!; await page.goto(`/prices/${id}?shot=${shot}`); f = form(page); const src = page.locator('[data-card-src]'); const status = page.locator('[data-shot=tag] [data-shot-status]');
  const snap = async (read: Record<string, unknown>, said: RegExp) => { await reads(page, { ...DARK_TAG, ...read }); await page.locator('[data-shot=tag] input').setInputFiles(SMALL); await expect(status).toHaveText(said); };
  await lidlCards(page).first().click(); await expect(f.price).toHaveValue('1,65'); await f.store.selectOption('Auchan'); await expect(f.price).toHaveValue(''); const line = await src.textContent();
  await snap({}, /Ціну на знімку не видно/); await expect(src).toHaveText(line!); await expect(f.price).toHaveValue('');
  await f.store.selectOption('Continente'); await expect(f.price).toHaveValue('2'); await expect(f.pack).toHaveValue('250');
  await snap({}, /Ціну на знімку не видно/); await expect(f.price).toHaveValue('2'); await f.store.selectOption('Auchan'); await expect(f.price).toHaveValue('');
  // a readable one: its price with its pack and shop; they leave and come back together
  await snap({ unit: 'g', packQty: 500, packPriceEur: 2, store: 'Auchan' }, /Ціна 2,00/); await expect(f.price).toHaveValue('2'); await expect(f.pack).toHaveValue('500'); await expect(src).toHaveText('Ціна з цінника.');
  await f.store.selectOption('Continente'); await expect(f.price).toHaveValue('2'); await expect(f.pack).toHaveValue('250'); await f.store.selectOption('Auchan'); await expect(f.pack).toHaveValue('500'); await expect(src).toHaveText(/^Обрано магазин Auchan, тому повернуто ціну з цінника: 2 €\.$/);
  await f.save.click(); await expect(page).toHaveURL(/t=saved/); await page.goto(`/prices/${id}`); await expect(form(page).price).toHaveValue('2'); await expect(form(page).pack).toHaveValue('500'); await expect(form(page).store).toHaveValue('Auchan');
});

test('Lidl search: the price follows pack and shop', async ({ page }) => {
  await page.goto('/prices/new'); const f = form(page); const name = page.locator('[data-lidl-search]'); const box = page.locator('[data-lidl-find]'); const id = page.locator('input[name=plus_id]');
  await name.fill('кориця'); await name.press('Space'); await page.locator('[data-lidl-find] .lidl-it').first().click(); await expect(f.price).toHaveValue(/\d/); const price = await f.price.inputValue(); const pack = await f.pack.inputValue();
  await f.pack.fill('333'); await expect(f.price).toHaveValue(''); await expect(box).toContainText(`ціна там ${price} € лише за`); await expect(box.locator('.lidl-chosen')).toBeVisible(); await expect(id).not.toHaveValue('');
  await f.pack.fill(pack); await expect(f.price).toHaveValue(price); await expect(box).not.toContainText('лише за');
  await f.store.selectOption('Auchan'); await expect(f.price).toHaveValue(''); await expect(id).toHaveValue(''); await f.store.selectOption('Lidl'); await expect(f.price).toHaveValue(price); await expect(id).not.toHaveValue(''); await expect(box.locator('.lidl-chosen')).toBeVisible();
  // typed: hers beside any pack
  await f.price.fill('5'); await f.pack.fill('333'); await expect(f.price).toHaveValue('5'); await f.price.fill(''); await f.store.selectOption('Auchan'); await f.store.selectOption('Lidl'); await expect(f.price).toHaveValue('');
});

test('own shop in another spelling', async ({ page }) => {
  await page.goto('/prices/new'); let f = form(page); await f.name.fill('Йогурт іншого напису'); await f.unit.selectOption('g'); await f.pack.fill('250'); await f.price.fill('2'); await pickStore(page, 'Continente'); await f.save.click(); await expect(page).toHaveURL(/t=added/); const id = new URL(page.url()).pathname.split('/').pop()!;
  await shoot(page, 'Йогурт іншого напису', { namePt: 'Milbona Iogurte Grego Morango Outro' }); const shot = new URL(page.url()).searchParams.get('shot')!; await page.goto(`/prices/${id}?shot=${shot}`); f = form(page); await lidlCards(page).first().click(); await expect(f.price).toHaveValue('1,65');
  await f.store.selectOption('+'); await page.locator('#f-store-new').pressSequentially('континенте'); await f.save.click(); await expect(page.locator('main')).toContainText('Ще не збережено'); await expect(f.price).toHaveValue('2'); await expect(f.pack).toHaveValue('250'); await expect(f.store).toHaveValue('Continente');
  await f.save.click(); await expect(page).toHaveURL(/t=saved/);
});
