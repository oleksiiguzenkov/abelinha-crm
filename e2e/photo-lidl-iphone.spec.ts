import { test, expect } from '@playwright/test';
import { ORIGIN, SMALL, form, lidlCards, reads, pickStore } from './photo-kit.ts';

test('lidl card on an iPhone', async ({ page }) => {
  const errs: string[] = []; page.on('pageerror', (e) => errs.push(String(e))); await page.request.post('/more/connections/lidl', { headers: { origin: ORIGIN }, form: { refreshToken: 'e2e-refresh-token-0001' } });
  await reads(page, { nameUk: 'Йогурт айфон', namePt: 'Milbona Iogurte Grego de Morango', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' }); await page.goto('/prices/new'); await page.locator('form[data-shot=new] input[type=file]').setInputFiles(SMALL); await expect(page).toHaveURL(/shot=/);
  const f = form(page); await expect(lidlCards(page).first()).toBeVisible(); await lidlCards(page).first().tap(); await expect(f.store).toHaveValue('Lidl'); await expect(f.price).toHaveValue('1,65'); await expect(f.pack).toHaveValue('500');
  // a price she deleted stays deleted after a dark tag; a tap on the card brings it back
  await f.price.fill(''); await reads(page, { kind: 'price_tag', nameUk: '', namePt: '', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' }); await page.locator('[data-shot=tag] input').setInputFiles(SMALL);
  await expect(page.locator('main')).toContainText('Ціну на знімку не видно'); await expect(f.price).toHaveValue(''); await lidlCards(page).first().tap(); await expect(f.price).toHaveValue('1,65');
  await page.getByRole('button', { name: 'Повернути моє фото' }).tap(); await expect(page.locator('.pics')).toHaveCount(0); await expect(f.price).toHaveValue('1,65'); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await f.save.tap(); await expect(page).toHaveURL(/t=added/); await expect(page.locator('#photo')).toContainText('Lidl Plus'); expect(errs).toEqual([]);
});

test('what she types while the tag is being read stays', async ({ page }) => {
  await page.request.post('/more/connections/lidl', { headers: { origin: ORIGIN }, form: { refreshToken: 'e2e-refresh-token-0001' } }); await reads(page, { nameUk: 'Йогурт під час читання', namePt: 'Milbona Morango Iogurte Grego', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' });
  await page.goto('/prices/new'); await page.locator('form[data-shot=new] input[type=file]').setInputFiles(SMALL); await expect(page).toHaveURL(/shot=/);
  const f = form(page); const DARK = { kind: 'price_tag', nameUk: '', namePt: '', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' };
  // the answer is held in the page: WebKit loses a file upload that goes through page.route
  await page.evaluate(() => {
    const w = window as unknown as { held: number; open: () => void }; const real = window.fetch; w.held = 0;
    window.fetch = async (...a) => { const got = await real(...a); if (String(a[0]).endsWith('/prices/tag')) await new Promise<void>((ok) => { w.open = ok; w.held += 1; }); return got; };
  });
  const held = () => page.evaluate(() => (window as unknown as { held: number }).held);
  /** the card is in the form; she does `what` while the tag is being read */
  const during = async (what: () => Promise<unknown>, read: Record<string, unknown> = {}) => {
    await lidlCards(page).first().tap(); await reads(page, { ...DARK, ...read });
    const was = await held(); await page.locator('[data-shot=tag] input').setInputFiles(SMALL); await expect.poll(held).toBe(was + 1); await what();
    await page.evaluate(() => (window as unknown as { open: () => void }).open()); await expect(page.locator('[data-shot=tag]')).toHaveAttribute('aria-busy', 'false');
  };
  await expect(lidlCards(page).first()).toBeVisible();
  await during(() => f.price.fill('9')); await expect(page.locator('main')).toContainText('Ціну на знімку не видно'); await expect(f.price).toHaveValue('9'); await expect(f.pack).toHaveValue('500'); await expect(f.store).toHaveValue('Lidl');
  await f.price.fill(''); await during(() => f.price.fill('')); await expect(f.price).toHaveValue(''); await expect(f.pack).toHaveValue('500');
  // the pack she typed stays, and the tag's own pack does not replace the price's
  await during(() => f.pack.fill('450')); await expect(f.pack).toHaveValue('450'); await f.pack.fill('');
  await during(() => f.store.selectOption('Auchan'), { store: 'Continente' }); await expect(f.store).toHaveValue('Auchan'); await f.store.selectOption('Lidl');
  await f.unit.selectOption('g'); await f.price.fill('9'); await f.save.tap(); await expect(page).toHaveURL(/t=added/); await expect(f.price).toHaveValue('9');
});

test('another shop on the tag takes the Lidl price away', async ({ page }) => {
  await page.request.post('/more/connections/lidl', { headers: { origin: ORIGIN }, form: { refreshToken: 'e2e-refresh-token-0001' } }); await reads(page, { nameUk: 'Йогурт іншої крамниці', namePt: 'Milbona Morango Grego Iogurte', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' });
  await page.goto('/prices/new'); await page.locator('form[data-shot=new] input[type=file]').setInputFiles(SMALL); await expect(page).toHaveURL(/shot=/);
  const f = form(page); await lidlCards(page).first().tap(); await expect(f.price).toHaveValue('1,65'); await reads(page, { kind: 'price_tag', nameUk: '', namePt: '', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: 'Continente' });
  await page.locator('[data-shot=tag] input').setInputFiles(SMALL); await expect(page.locator('[data-card-src]')).toHaveText('На ціннику магазин Continente, тому ціну з Lidl прибрано.'); await expect(f.store).toHaveValue('Continente'); await expect(f.price).toHaveValue(''); await expect(f.pack).toHaveValue('500');
});

test('she picks another shop: the Lidl price goes', async ({ page }) => {
  await page.request.post('/more/connections/lidl', { headers: { origin: ORIGIN }, form: { refreshToken: 'e2e-refresh-token-0001' } }); await reads(page, { nameUk: 'Йогурт іншої полиці', namePt: 'Milbona Grego Iogurte Morango', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' });
  await page.goto('/prices/new'); await page.locator('form[data-shot=new] input[type=file]').setInputFiles(SMALL); await expect(page).toHaveURL(/shot=/);
  const f = form(page); await lidlCards(page).first().tap(); await expect(f.price).toHaveValue('1,65'); await f.store.selectOption('Continente'); await expect(f.price).toHaveValue(''); await expect(page.locator('[data-card-src]')).toHaveText('Обрано магазин Continente, тому ціну з Lidl прибрано.');
  await lidlCards(page).first().tap(); await expect(f.store).toHaveValue('Continente'); await expect(f.price).toHaveValue('');
});

test('back to the own shop: its own price returns', async ({ page }) => {
  await page.request.post('/more/connections/lidl', { headers: { origin: ORIGIN }, form: { refreshToken: 'e2e-refresh-token-0001' } });
  await page.goto('/prices/new'); let f = form(page); await f.name.fill('Йогурт свого магазину'); await f.unit.selectOption('g'); await f.pack.fill('250'); await f.price.fill('2'); await pickStore(page, 'Continente'); await f.save.tap(); await expect(page).toHaveURL(/t=added/); const id = new URL(page.url()).pathname.split('/').pop()!;
  await reads(page, { nameUk: 'Йогурт свого магазину', namePt: 'Milbona Iogurte Grego Morango Natural', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' }); await page.goto('/prices/new'); await page.locator('form[data-shot=new] input[type=file]').setInputFiles(SMALL); await expect(page).toHaveURL(/shot=/);
  const shot = new URL(page.url()).searchParams.get('shot')!; await page.goto(`/prices/${id}?shot=${shot}`); f = form(page); const src = page.locator('[data-card-src]'); const card = async () => { await lidlCards(page).first().tap(); await expect(f.price).toHaveValue('1,65'); await expect(f.store).toHaveValue('Lidl'); await expect(f.pack).toHaveValue('500'); };
  await card(); await f.store.selectOption('Continente'); await expect(f.price).toHaveValue('2'); await expect(f.pack).toHaveValue('250'); await expect(src).toHaveText(/^Обрано магазин Continente, тому повернуто його ціну: 2 € за 250\sг\.$/);
  // through another shop: nothing there, the own price at home
  await card(); await f.store.selectOption('Auchan'); await expect(f.price).toHaveValue(''); await expect(src).toHaveText('Обрано магазин Auchan, тому ціну з Lidl прибрано.'); await f.store.selectOption('Continente'); await expect(f.price).toHaveValue('2'); await expect(f.pack).toHaveValue('250');
  // typed after the card, or emptied by her in another shop: it stays so
  await card(); await f.price.fill('9'); await f.store.selectOption('Continente'); await expect(f.price).toHaveValue('9');
  await f.price.fill(''); await card(); await f.store.selectOption('Auchan'); await f.price.fill('3'); await f.price.fill(''); await f.store.selectOption('Continente'); await expect(f.price).toHaveValue('');
  await card(); await f.store.selectOption('Continente'); await expect(f.price).toHaveValue(''); // she emptied it before this card
  await page.goto(`/prices/${id}?shot=${shot}`); await card(); await f.store.selectOption('Continente'); await expect(f.price).toHaveValue('2'); await f.save.tap(); await expect(page).toHaveURL(/t=saved/); await page.goto(`/prices/${id}`); await expect(form(page).price).toHaveValue('2'); await expect(form(page).pack).toHaveValue('250'); await expect(form(page).store).toHaveValue('Continente');
});

test('the price follows the shop', async ({ page }) => {
  await page.request.post('/more/connections/lidl', { headers: { origin: ORIGIN }, form: { refreshToken: 'e2e-refresh-token-0001' } });
  await page.goto('/prices/new'); let f = form(page); await f.name.fill('Йогурт із Lidl на телефоні'); await f.unit.selectOption('g'); await f.pack.fill('250'); await f.price.fill('1,50'); await pickStore(page, 'Lidl'); await f.save.tap(); await expect(page).toHaveURL(/t=added/); const id = new URL(page.url()).pathname.split('/').pop()!;
  await reads(page, { nameUk: 'Йогурт із Lidl на телефоні', namePt: 'Milbona Iogurte Grego Morango Fresco', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' }); await page.goto('/prices/new'); await page.locator('form[data-shot=new] input[type=file]').setInputFiles(SMALL); await expect(page).toHaveURL(/shot=/);
  const shot = new URL(page.url()).searchParams.get('shot')!; await page.goto(`/prices/${id}?shot=${shot}`); f = form(page); const src = page.locator('[data-card-src]'); const card = async () => { await lidlCards(page).first().tap(); await expect(f.price).toHaveValue('1,65'); await expect(f.pack).toHaveValue('500'); await expect(f.store).toHaveValue('Lidl'); };
  // its own shop is Lidl: its own price comes back there, and leaves again with the shop
  await card(); await f.store.selectOption('Auchan'); await expect(f.price).toHaveValue(''); await f.store.selectOption('Lidl'); await expect(f.price).toHaveValue('1,5'); await expect(f.pack).toHaveValue('250'); await expect(src).toHaveText(/^Обрано магазин Lidl, тому повернуто його ціну: 1,5 € за 250\sг\.$/);
  await f.store.selectOption('Auchan'); await expect(f.price).toHaveValue(''); await expect(src).toHaveText('Обрано магазин Auchan, тому попередню ціну прибрано.');
  // another pack: no price beside it, and the line says what the price is for; the right pack again: the price too
  await f.store.selectOption('Lidl'); await card(); await f.pack.fill('300'); await expect(f.price).toHaveValue(''); await expect(src).toHaveText(/^Обрано магазин Lidl, ціна там 1,65 € лише за 500\sг, тому ціну не вписано\.$/); await f.pack.fill('500'); await expect(f.price).toHaveValue('1,65'); await expect(src).toHaveText('Ціна з Lidl.');
  await f.pack.fill('300'); await f.store.selectOption('Auchan'); await f.store.selectOption('Lidl'); await expect(f.price).toHaveValue(''); await expect(f.pack).toHaveValue('300');
  await f.save.tap(); await expect(page).toHaveURL(/t=saved/); await page.goto(`/prices/${id}`); await expect(form(page).price).toHaveValue(''); await expect(form(page).pack).toHaveValue('300');
});

test('first click on save after a new shop', async ({ page }) => {
  await page.request.post('/more/connections/lidl', { headers: { origin: ORIGIN }, form: { refreshToken: 'e2e-refresh-token-0001' } });
  await reads(page, { nameUk: 'Йогурт нової крамниці на телефоні', namePt: 'Milbona Iogurte Morango Grego Batido', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' }); await page.goto('/prices/new'); await page.locator('form[data-shot=new] input[type=file]').setInputFiles(SMALL); await expect(page).toHaveURL(/shot=/);
  const f = form(page); await lidlCards(page).first().tap(); await expect(f.price).toHaveValue('1,65'); await f.store.selectOption('+'); await page.locator('#f-store-new').pressSequentially('Loja Nova Dois');
  // already before she leaves the field, so the button stays where it is
  await expect(f.price).toHaveValue(''); await expect(page.locator('[data-card-src]')).toHaveText('Обрано магазин Loja Nova Dois, тому ціну з Lidl прибрано.');
  const top = (await f.save.boundingBox())!.y; await page.locator('#f-store-new').blur(); expect((await f.save.boundingBox())!.y).toBe(top); await f.save.tap();
  await expect(page).toHaveURL(/t=added/); await expect(f.store).toHaveValue('Loja Nova Dois'); await expect(f.price).toHaveValue('');
});

const DARK_TAG = { kind: 'price_tag', nameUk: '', namePt: '', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' } as const;
test('an unreadable tag changes nothing', async ({ page }) => {
  await page.request.post('/more/connections/lidl', { headers: { origin: ORIGIN }, form: { refreshToken: 'e2e-refresh-token-0001' } });
  await page.goto('/prices/new'); let f = form(page); await f.name.fill('Йогурт із темним цінником на телефоні'); await f.unit.selectOption('g'); await f.pack.fill('250'); await f.price.fill('2'); await pickStore(page, 'Continente'); await f.save.tap(); await expect(page).toHaveURL(/t=added/); const id = new URL(page.url()).pathname.split('/').pop()!;
  await reads(page, { nameUk: 'Йогурт із темним цінником на телефоні', namePt: 'Milbona Iogurte Grego Morango Escuro', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' }); await page.goto('/prices/new'); await page.locator('form[data-shot=new] input[type=file]').setInputFiles(SMALL); await expect(page).toHaveURL(/shot=/);
  const shot = new URL(page.url()).searchParams.get('shot')!; await page.goto(`/prices/${id}?shot=${shot}`); f = form(page); const src = page.locator('[data-card-src]'); const status = page.locator('[data-shot=tag] [data-shot-status]');
  const snap = async (read: Record<string, unknown>, said: RegExp) => { await reads(page, { ...DARK_TAG, ...read }); await page.locator('[data-shot=tag] input').setInputFiles(SMALL); await expect(status).toHaveText(said); };
  await lidlCards(page).first().tap(); await expect(f.price).toHaveValue('1,65'); await f.store.selectOption('Auchan'); await expect(f.price).toHaveValue(''); const line = await src.textContent();
  await snap({}, /Ціну на знімку не видно/); await expect(src).toHaveText(line!); await expect(f.price).toHaveValue('');
  await f.store.selectOption('Continente'); await expect(f.price).toHaveValue('2'); await expect(f.pack).toHaveValue('250');
  await snap({}, /Ціну на знімку не видно/); await expect(f.price).toHaveValue('2'); await f.store.selectOption('Auchan'); await expect(f.price).toHaveValue('');
  // a readable one: its price with its pack and shop; they leave and come back together
  await snap({ unit: 'g', packQty: 500, packPriceEur: 2, store: 'Auchan' }, /Ціна 2,00/); await expect(f.price).toHaveValue('2'); await expect(f.pack).toHaveValue('500'); await expect(src).toHaveText('Ціна з цінника.');
  await f.store.selectOption('Continente'); await expect(f.price).toHaveValue('2'); await expect(f.pack).toHaveValue('250'); await f.store.selectOption('Auchan'); await expect(f.pack).toHaveValue('500'); await expect(src).toHaveText(/^Обрано магазин Auchan, тому повернуто ціну з цінника: 2 €\.$/);
  await f.save.tap(); await expect(page).toHaveURL(/t=saved/); await page.goto(`/prices/${id}`); await expect(form(page).price).toHaveValue('2'); await expect(form(page).pack).toHaveValue('500'); await expect(form(page).store).toHaveValue('Auchan');
});

test('Lidl search: the price follows pack and shop', async ({ page }) => {
  await page.request.post('/more/connections/lidl', { headers: { origin: ORIGIN }, form: { refreshToken: 'e2e-refresh-token-0001' } });
  await page.goto('/prices/new'); const f = form(page); const name = page.locator('[data-lidl-search]'); const box = page.locator('[data-lidl-find]'); const id = page.locator('input[name=plus_id]');
  await name.fill('кориця'); await name.press('Space'); await page.locator('[data-lidl-find] .lidl-it').first().tap(); await expect(f.price).toHaveValue(/\d/); const price = await f.price.inputValue(); const pack = await f.pack.inputValue();
  await f.pack.fill('333'); await expect(f.price).toHaveValue(''); await expect(box).toContainText(`ціна там ${price} € лише за`); await expect(box.locator('.lidl-chosen')).toBeVisible(); await expect(id).not.toHaveValue('');
  await f.pack.fill(pack); await expect(f.price).toHaveValue(price); await expect(box).not.toContainText('лише за');
  await f.store.selectOption('Auchan'); await expect(f.price).toHaveValue(''); await expect(id).toHaveValue(''); await f.store.selectOption('Lidl'); await expect(f.price).toHaveValue(price); await expect(id).not.toHaveValue(''); await expect(box.locator('.lidl-chosen')).toBeVisible();
  // typed: hers beside any pack
  await f.price.fill('5'); await f.pack.fill('333'); await expect(f.price).toHaveValue('5'); await f.price.fill(''); await f.store.selectOption('Auchan'); await f.store.selectOption('Lidl'); await expect(f.price).toHaveValue('');
});
