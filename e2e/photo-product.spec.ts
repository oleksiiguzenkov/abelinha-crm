import fs from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { ORIGIN, SMALL, file, form, jpegOf, pickStore, reads, size } from './photo-kit.ts';

// «Сфотографувати товар» (owner 2026-12-16): a shot in the shop → the AI reads it → she checks and saves.
const shot = (page: Page) => page.locator('form[data-shot=new] input[type=file]');
const SNAP = '.shot-top .web-chosen img';
async function addProduct(page: Page, name: string, price = '2,19'): Promise<string> {
  await page.goto('/prices/new');
  const f = form(page); await f.name.fill(name); await f.pack.fill('250'); await f.price.fill(price); await pickStore(page, 'Continente'); await f.save.click();
  await expect(page).toHaveURL(/\/prices\/\d+\?t=added/);
  return new URL(page.url()).pathname;
}

test('camera and gallery', async ({ page }) => {
  for (const u of ['/prices', '/prices/new']) {
    await page.goto(u);
    for (const [button, capture] of [['Обрати з галереї', null], ['Сфотографувати товар', 'environment']] as const) {
      const [c] = await Promise.all([page.waitForEvent('filechooser'), page.locator('form[data-shot=new] label', { hasText: button }).click()]);
      expect(c.isMultiple()).toBe(false);
      expect(await shot(page).getAttribute('capture')).toBe(capture); expect(await shot(page).getAttribute('accept')).toBe('image/*');
    }
  }
});

test('one shot fills the form and saves', async ({ page }) => {
  const errs: string[] = []; page.on('pageerror', (e) => errs.push(String(e)));
  await reads(page, { nameUk: 'Масло перше', namePt: 'Manteiga Primeira 250g' });
  await page.route('**/prices/shot', async (r) => { await new Promise((ok) => setTimeout(ok, 700)); await r.continue(); });
  await page.goto('/prices');
  await shot(page).setInputFiles(SMALL);
  await expect(page.getByText('Читаю упаковку…')).toBeVisible();
  await expect(page.locator('[data-shot-img]')).toBeVisible();
  await expect(page).toHaveURL(/\/prices\/new\?shot=/);
  const f = form(page);
  await expect(f.name).toHaveValue('Масло перше'); await expect(f.unit).toHaveValue('g'); await expect(f.pack).toHaveValue('250'); await expect(f.price).toHaveValue('2,59'); await expect(f.store).toHaveValue('Continente');
  expect(await size(page, SNAP)).toEqual([120, 90]);
  await f.save.click();
  await expect(page).toHaveURL(/\/prices\/\d+\?t=added/);
  await expect(page.locator('#photo')).toContainText('Своє фото'); await expect(page.locator('main')).toContainText('Manteiga Primeira 250g');
  expect(errs).toEqual([]);
});

test('price tag second shot', async ({ page }) => {
  await reads(page, { nameUk: 'Масло друге', namePt: 'Manteiga Segunda', packPriceEur: null, unitPriceEur: null });
  await page.goto('/prices/new');
  await shot(page).setInputFiles(SMALL);
  await expect(page.locator('main')).toContainText('Не прочиталось: ціна');
  const f = form(page); const tag = page.locator('[data-shot=tag]'); const pic = await page.locator(SNAP).getAttribute('src');
  await f.name.fill('Масло з ринку');
  await reads(page, { kind: 'price_tag', nameUk: 'Не та назва', packPriceEur: 3.49, unitPriceEur: 13.96 });
  await tag.locator('input').setInputFiles(file(jpegOf(90, 60)));
  await expect(f.price).toHaveValue('3,49');
  await expect(tag).toContainText('Ціна 3,49'); await expect(tag.getByText('Сфотографувати цінник')).toBeHidden();
  await expect(f.name).toHaveValue('Масло з ринку'); expect(await page.locator(SNAP).getAttribute('src')).toBe(pic);
  await f.price.fill(''); await expect(tag.getByText('Сфотографувати цінник')).toBeVisible();
  await f.price.fill('3,49'); await f.save.click();
  await expect(page).toHaveURL(/t=added/); await expect(page.locator('#photo')).toContainText('Своє фото');
});

test('already there', async ({ page }) => {
  const url = await addProduct(page, 'Масло третє');
  await reads(page, { nameUk: 'Масло третє', namePt: 'Manteiga Terceira' });
  await page.goto('/prices'); await shot(page).setInputFiles(SMALL);
  await expect(page.getByRole('heading', { name: 'Схоже, це вже є: Масло третє' })).toBeVisible();
  const choice = page.url();
  await page.getByRole('link', { name: 'Ні, додати як новий' }).click();
  await expect(form(page).name).toHaveValue('Масло третє'); await expect(page).toHaveURL(/new=1/);
  await page.goto(choice);
  await page.getByRole('link', { name: 'Так, оновити ціну' }).click();
  const f = form(page); await expect(f.price).toHaveValue('2,59'); await expect(page.locator('main')).toContainText('Було 2,19 €, стане 2,59 €');
  await f.save.click(); await expect(page).toHaveURL(/\/prices\?t=saved/);
  await page.goto(url); await expect(form(page).price).toHaveValue('2,59'); await expect(page.locator('#photo')).toContainText('Своє фото');
});

test('product card saves at once', async ({ page }) => {
  const url = await addProduct(page, 'Масло четверте');
  const pf = page.locator('#pf'); const img = page.locator('#photo img.thumb.prod');
  await pf.setInputFiles(SMALL);
  await expect(page).toHaveURL(/t=photo_own/); await expect(img).toBeVisible();
  const first = await img.getAttribute('src');
  // the same address again: the page still shows the new photo
  await pf.setInputFiles(file(jpegOf(80, 80)));
  await expect(img).not.toHaveAttribute('src', first!);
  // something typed beside it stays
  const second = await img.getAttribute('src');
  await form(page).price.fill('9,99');
  await pf.setInputFiles(file(jpegOf(60, 90)));
  await expect(page.locator('#photo')).toContainText('Фото збережено');
  await expect(img).not.toHaveAttribute('src', second!); await expect(form(page).price).toHaveValue('9,99');
  expect(await size(page, '#photo img.thumb.prod')).toEqual([60, 90]);
  await page.goto(url); await expect(form(page).price).toHaveValue('2,19'); expect(await size(page, '#photo img.thumb.prod')).toEqual([60, 90]);
});

test('offline then retry', async ({ page, context }) => {
  await page.goto('/prices');
  await context.setOffline(true);
  await shot(page).setInputFiles(SMALL);
  const z = page.locator('form[data-shot=new]');
  await expect(z.locator('[data-shot-err]')).toContainText('Немає інтернету'); await expect(z.locator('[data-shot-img]')).toBeVisible();
  await context.setOffline(false);
  // the server fails once more
  await page.route('**/prices/shot', (r) => r.fulfill({ status: 502, body: 'bad gateway' }));
  await z.getByRole('button', { name: 'Спробувати ще раз' }).click();
  await expect(z.locator('[data-shot-err]')).toContainText('Не вдалося надіслати');
  await page.unroute('**/prices/shot');
  await reads(page, { nameUk: 'Масло пʼяте', namePt: '' });
  await z.getByRole('button', { name: 'Спробувати ще раз' }).click();
  await expect(form(page).name).toHaveValue('Масло пʼяте'); expect(await size(page, SNAP)).toEqual([120, 90]);
  // a refused file says why and offers no useless retry
  await page.goto('/prices');
  await shot(page).setInputFiles(file(Buffer.from('hello'), 'a.txt', 'text/plain'));
  await expect(z.locator('[data-shot-err]')).toContainText('Підходять фото JPG'); await expect(z.getByRole('button', { name: 'Спробувати ще раз' })).toBeHidden();
});

test('rotated photo stays upright', async ({ page }) => {
  // stored 120×60 with the top on the right side (an iPhone held upright): shown 60×120
  await addProduct(page, 'Масло шосте');
  const upright = async (sel: string) => page.locator(sel).evaluate(async (e: HTMLImageElement) => {
    await e.decode(); const c = document.createElement('canvas'); c.width = e.naturalWidth; c.height = e.naturalHeight; const g = c.getContext('2d')!; g.drawImage(e, 0, 0);
    const red = (x: number, y: number) => { const p = g.getImageData(x, y, 1, 1).data; return p[0] > 120 && p[1] < 100; };
    return { portrait: c.height > c.width, right: red(c.width - 3, c.height >> 1), left: red(2, c.height >> 1) };
  });
  await page.locator('#pf').setInputFiles(file(jpegOf(120, 60, 6)));
  await expect(page.locator('#photo')).toContainText('Своє фото');
  expect(await upright('#photo img.thumb.prod')).toEqual({ portrait: true, right: true, left: false });
  // a large one is turned by the browser while it is made smaller
  await reads(page, { nameUk: 'Масло сьоме', namePt: '' });
  await page.goto('/prices'); await shot(page).setInputFiles(file(jpegOf(2400, 1200, 6)));
  await expect(page).toHaveURL(/shot=/);
  expect(await upright(SNAP)).toEqual({ portrait: true, right: true, left: false }); expect(await size(page, SNAP)).toEqual([1024, 2048]);
});

test('double choice, one upload', async ({ page }) => {
  let n = 0; page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/prices/shot')) n++; });
  await page.goto('/prices');
  await shot(page).evaluate((e) => e.dispatchEvent(new Event('change', { bubbles: true }))); // the camera was cancelled
  await page.waitForTimeout(200); expect(n).toBe(0); await expect(page.getByText('Читаю упаковку…')).toBeHidden();
  await reads(page, { nameUk: 'Масло восьме', namePt: '' });
  await page.route('**/prices/shot', async (r) => { await new Promise((ok) => setTimeout(ok, 500)); await r.continue(); });
  await shot(page).setInputFiles(SMALL); await shot(page).setInputFiles(SMALL);
  let opened = false; page.once('filechooser', () => { opened = true; });
  await page.locator('form[data-shot=new] label').first().click({ force: true });
  await expect(page).toHaveURL(/shot=/); expect(n).toBe(1); expect(opened).toBe(false);
});

test('without JavaScript', async ({ page, browser }) => {
  await reads(page, { nameUk: 'Масло девʼяте', namePt: '', packPriceEur: null, unitPriceEur: null });
  const ctx = await browser.newContext({ javaScriptEnabled: false, storageState: '.tmp/e2e-state.json', baseURL: ORIGIN }); const p = await ctx.newPage();
  await p.goto('/prices');
  await expect(shot(p)).toBeVisible(); await shot(p).setInputFiles(SMALL); await p.getByRole('button', { name: 'Надіслати фото' }).click();
  await expect(p).toHaveURL(/shot=/); const f = form(p); await expect(f.name).toHaveValue('Масло девʼяте');
  await reads(page, { kind: 'price_tag' });
  await f.name.fill('Масло без скриптів'); await p.locator('input[name=tag]').setInputFiles(SMALL); await p.getByRole('button', { name: 'Прочитати цінник' }).click();
  await expect(f.price).toHaveValue('2,59'); await expect(f.name).toHaveValue('Масло без скриптів');
  await f.save.click(); await expect(p).toHaveURL(/t=added/); await expect(p.locator('#photo')).toContainText('Своє фото');
  // typed first, then a shot and a retake: the same without JavaScript
  await reads(page, 'fail'); await p.goto('/prices/new'); await f.name.fill('Своя назва'); await f.price.fill('1,11');
  await p.locator('input[name=photo]:visible').setInputFiles(SMALL); await p.getByRole('button', { name: 'Надіслати фото товару' }).click();
  await expect(p.locator('main')).toContainText('Не вдалося прочитати фото'); await expect(f.name).toHaveValue('Своя назва');
  await reads(page, { nameUk: 'Інший товар', namePt: '' });
  await p.locator('input[name=photo]:visible').setInputFiles(SMALL); await p.getByRole('button', { name: 'Надіслати фото товару' }).click();
  await expect(f.pack).toHaveValue('250'); await expect(f.name).toHaveValue('Своя назва'); await expect(f.price).toHaveValue('1,11');
  await ctx.close();
});

test('typed values survive', async ({ page }) => {
  await page.goto('/prices/new');
  const f = form(page); await f.name.fill('Моя назва'); await f.price.fill('1,11');
  await reads(page, { nameUk: 'Назва з фото', namePt: '' });
  await shot(page).setInputFiles(SMALL); await expect(page).toHaveURL(/shot=/);
  await expect(f.name).toHaveValue('Моя назва'); await expect(f.price).toHaveValue('1,11'); await expect(f.pack).toHaveValue('250');
  // another shot: what the first photo filled gives way, what she typed before either shot stays
  await pickStore(page, 'Мій магазин');
  await reads(page, { nameUk: 'Інший товар', namePt: '', packQty: 500, packPriceEur: 4.99, unitPriceEur: 9.98 });
  await shot(page).setInputFiles(SMALL); await expect(f.pack).toHaveValue('500'); await expect(f.store).toHaveValue('Мій магазин'); await expect(f.price).toHaveValue('1,11'); await expect(f.name).toHaveValue('Моя назва');
  // a first shot that could not be read, then a retake
  await page.goto('/prices/new');
  await f.name.fill('Моя назва'); await f.pack.fill('250'); await f.price.fill('1,11');
  await reads(page, 'fail'); await shot(page).setInputFiles(SMALL); await expect(page.locator('main')).toContainText('Не вдалося прочитати фото');
  await reads(page, { nameUk: 'Інший товар', namePt: '', packQty: 500, packPriceEur: 4.99, unitPriceEur: 9.98 });
  const was = page.url(); await shot(page).setInputFiles(SMALL); await expect(page).not.toHaveURL(was);
  await expect(f.name).toHaveValue('Моя назва'); await expect(f.pack).toHaveValue('250'); await expect(f.price).toHaveValue('1,11');
});

test('large photo is shrunk', async ({ page }) => {
  await reads(page, { nameUk: 'Масло десяте', namePt: '' });
  await page.goto('/prices'); await shot(page).setInputFiles(file(jpegOf(4000, 3000)));
  await expect(page).toHaveURL(/shot=/, { timeout: 15_000 }); expect(await size(page, SNAP)).toEqual([2048, 1536]);
  // this browser cannot open HEIC: the original goes, the server opens it
  await reads(page, { nameUk: 'Масло HEIC', namePt: '' });
  await page.goto('/prices'); await shot(page).setInputFiles(file(fs.readFileSync('tests/fixtures/heic/small.heic'), 'IMG_2.HEIC', 'image/heic'));
  await expect(form(page).name).toHaveValue('Масло HEIC'); expect(await size(page, SNAP)).toEqual([64, 48]);
});

test('design shots', async ({ page, browser }) => {
  // a drawn pack on a shelf instead of a real photo
  const art = await browser.newPage({ viewport: { width: 900, height: 1200 } });
  await art.setContent(`<body style="margin:0;background:linear-gradient(#d8d2c8,#b9b1a4);font-family:sans-serif"><div style="margin:260px 120px 0;height:420px;border-radius:26px;background:#1f4e9c;color:#fff;display:grid;place-items:center;font-size:92px;font-weight:800;box-shadow:0 30px 50px #0006">Mimosa<small style="font-size:40px">Manteiga com Sal 250 g</small></div><div style="margin:40px 120px;background:#fff;padding:24px;font-size:74px;font-weight:800">2,59 €<div style="font-size:26px;font-weight:400">10,36 €/kg</div></div></body>`);
  const PACK = file(await art.screenshot({ type: 'jpeg' })); await art.close();
  const old = await addProduct(page, 'Масло вершкове Mimosa з сіллю');
  const snap = async (name: string, w: number) => {
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), name).toBeLessThanOrEqual(w);
    const words = await page.locator('main').innerText(); expect(words, name).not.toMatch(/shot-|web_|undefined|null|NaN|OpenAI|JSON|\bAI\b|HTTP/);
    await page.screenshot({ path: `test-results/design/photo-${name}.png`, fullPage: !name.includes('list') });
  };
  const take = async () => { await shot(page).setInputFiles(PACK); await expect(page).toHaveURL(/shot=/); await expect(page.locator('.web-chosen img').first()).toBeVisible(); };
  for (const [w, h, tag] of [[390, 844, 'phone'], [1280, 800, 'laptop']] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto('/prices'); await snap(`${tag}-list`, w);
    if (tag === 'phone') {
      await page.route('**/prices/shot', async (r) => { await new Promise((ok) => setTimeout(ok, 1200)); await r.abort(); });
      await shot(page).setInputFiles(PACK); await expect(page.locator('[data-shot-img]')).toBeVisible(); await snap('phone-reading-list', w);
      await expect(page.getByRole('button', { name: 'Спробувати ще раз' })).toBeVisible(); await snap('phone-failed-list', w); await page.unroute('**/prices/shot');
      await reads(page, { nameUk: 'Масло вершкове Mimosa з сіллю', namePt: '', store: 'Continente' }); await page.goto('/prices'); await take(); await snap('phone-match', w);
      await page.getByRole('link', { name: 'Так, оновити ціну' }).click(); await expect(form(page).price).toHaveValue('2,59'); await snap('phone-existing', w);
    }
    await reads(page, { nameUk: 'Масло селянське', namePt: 'Manteiga com Sal', packPriceEur: null, unitPriceEur: null }); await page.goto('/prices/new'); await take(); await snap(`${tag}-form`, w);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(old); await page.locator('#photo').scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.locator('#photo').screenshot({ path: 'test-results/design/photo-phone-card.png' });
});
