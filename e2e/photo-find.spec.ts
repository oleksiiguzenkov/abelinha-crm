import { test, expect, type Page } from '@playwright/test';
import { ORIGIN, SMALL, cards, form, images, keyOff, keyOn, reads, size, spent } from './photo-kit.ts';

// «Знайти фото в інтернеті» (owner 2026-12-16): a poor snapshot is replaced by a found picture; only the picture changes.
const pick = (page: Page) => page.locator('input[name=photo_pick]'); const say = (page: Page) => page.locator('[data-find-say]');
const go = (page: Page) => page.getByRole('button', { name: 'Знайти фото в інтернеті' }); const back = (page: Page) => page.getByRole('button', { name: 'Повернути моє фото' });
let n = Date.now() % 1e6; const READ = () => ({ nameUk: `Розпушувач пошук ${++n}`, namePt: `Royal Pó ${n}`, unit: 'g', packQty: 113, packPriceEur: 2.34, unitPriceEur: null, store: 'Continente' });
async function shoot(page: Page) { await reads(page, READ()); await page.goto('/prices/new'); await page.locator('form[data-shot=new] input[type=file]').setInputFiles(SMALL); await expect(page).toHaveURL(/shot=/); }
async function product(page: Page) { await page.goto('/prices/new'); const f = form(page); await f.name.fill(`Товар пошук ${++n}`); await f.pack.fill('250'); await f.price.fill('2'); await f.save.click(); await expect(page).toHaveURL(/t=added/); return new URL(page.url()).pathname; }
const full = (page: Page) => page.locator('#photo .prodphoto img').evaluate((e: HTMLImageElement) => e.decode().then(() => [e.naturalWidth, e.naturalHeight]));
test.beforeEach(async ({ page }) => { await keyOn(page); });
test.afterAll(async ({ browser }) => { const c = await browser.newContext({ storageState: '.tmp/e2e-state.json', baseURL: ORIGIN }); await keyOff(await c.newPage()); await c.close(); });

test('take, give back, take, save', async ({ page }) => {
  const errs: string[] = []; page.on('pageerror', (e) => errs.push(String(e)));
  await images(page, { delayMs: 700 }); await shoot(page); const f = form(page); const was = await spent(page);
  await go(page).click(); await expect(say(page)).toContainText('Шукаю фото в інтернеті…'); await go(page).click({ force: true }); await f.price.fill('2,40'); // the form is usable meanwhile
  await expect(cards(page)).toHaveCount(12); await expect(say(page)).toContainText('Торкніться фото'); expect(await spent(page)).toBe(was + 1); await expect(f.price).toHaveValue('2,40');
  await expect(cards(page).nth(1)).toContainText('Auchan'); expect(await size(page, '[data-find-body] li:first-child .pcard img')).toEqual([150, 150]);
  await cards(page).nth(1).click(); await expect(page.locator('.pics figure')).toHaveCount(2); await expect(pick(page)).not.toHaveValue(''); await expect(cards(page).nth(1)).toHaveAttribute('aria-pressed', 'true'); await expect(cards(page).nth(1)).toBeHidden();
  await back(page).click(); await expect(pick(page)).toHaveValue(''); await expect(page.locator('.pics')).toHaveCount(0); await expect(cards(page).nth(1)).toBeVisible();
  await cards(page).nth(2).click(); await expect(back(page)).toBeVisible(); const a = await pick(page).inputValue(); await page.getByText('Фото з інтернету (12)').click(); await cards(page).nth(0).click(); await expect(pick(page)).not.toHaveValue(a);
  await expect(f.name).toHaveValue(/Розпушувач пошук/); await expect(f.pack).toHaveValue('113'); await expect(f.store).toHaveValue('Continente');
  await f.save.click(); await expect(page).toHaveURL(/t=added/); await expect(page.locator('#photo')).toContainText('Своє фото'); expect(await full(page)).toEqual([600, 450]); expect(errs).toEqual([]);
});

test('tap and save at once', async ({ page }) => {
  await shoot(page); await go(page).click(); await expect(cards(page)).toHaveCount(12); await page.route('**/prices/photo/take', async (r) => { await new Promise((ok) => setTimeout(ok, 500)); await r.continue(); });
  await cards(page).nth(3).click(); await form(page).save.click(); await expect(page).toHaveURL(/t=added/); expect(await full(page)).toEqual([600, 450]);
});

test('other words, nothing found, Enter', async ({ page }) => {
  await shoot(page); await go(page).click(); const q = page.getByLabel('Що шукати'); await expect(q).toHaveValue(/^Royal Pó \d+ Portugal$/); const was = await spent(page);
  await q.fill('nada'); await q.press('Enter'); await expect(say(page)).toContainText('За цими словами фото не знайшлося'); await expect(page).toHaveURL(/shot=/); await expect(q).toHaveValue('nada'); await expect(cards(page)).toHaveCount(0);
  await q.fill('fermento royal'); await page.getByRole('button', { name: 'Шукати', exact: true }).click(); await expect(cards(page)).toHaveCount(12); expect(await spent(page)).toBe(was + 2);
  await page.reload(); await expect(cards(page)).toHaveCount(12); expect(await spent(page)).toBe(was + 2);
});

test('listed product without a snapshot', async ({ page }) => {
  const url = await product(page); await page.goto(url); await expect(page.locator('#photo')).toContainText('Фото ще немає');
  await go(page).click(); await cards(page).nth(0).click(); await expect(page.locator('.pics')).toBeVisible(); await page.goto(url); await expect(page.locator('#photo')).toContainText('Фото ще немає'); // a tap alone writes nothing
  await cards(page).nth(0).click(); await page.locator('.pics').getByRole('button', { name: 'Зберегти' }).click(); await expect(page).toHaveURL(/t=saved/);
  await page.goto(url); await expect(page.locator('#photo')).toContainText('Своє фото'); expect(await full(page)).toEqual([600, 450]);
});

test('unavailable picture', async ({ page }) => {
  await images(page, { results: ['1', 'gone'].map((x) => ({ title: x, source: 'Auchan', link: 'https://x.example.pt/', thumbnail: 'https://img.example.pt/t/1.png', original: `https://img.example.pt/f/${x}.png` })) });
  await shoot(page); await go(page).click(); await cards(page).nth(1).click(); await expect(say(page)).toContainText('Це фото не завантажилося'); await expect(cards(page).nth(1)).toContainText('Фото недоступне'); await expect(pick(page)).toHaveValue('');
  await cards(page).nth(0).click(); await expect(back(page)).toBeVisible();
});

test('the taken picture is gone at save', async ({ page }) => {
  await shoot(page); await go(page).click(); await cards(page).nth(0).click(); await expect(back(page)).toBeVisible();
  await page.locator('input[name=photo_pick]').evaluate((e: HTMLInputElement) => { e.value = 'web-00000000-0000-0000-0000-000000000000.png'; });
  await form(page).save.click(); await expect(page).toHaveURL(/t=added_my_photo/); await expect(page.locator('body')).toContainText('тому збережено ваш знімок'); await expect(page.locator('#photo')).toContainText('Своє фото');
});

test('used-up month', async ({ page }) => {
  await images(page, { mode: 'quota' }); await shoot(page); await go(page).click(); await expect(say(page)).toContainText('Безкоштовні пошуки на цей місяць закінчилися'); await page.goto('/more/connections'); await expect(page.locator('#photo-search')).toContainText('пошуки закінчилися');
});

test('no connection', async ({ page }) => {
  await shoot(page); await go(page).click(); await expect(cards(page)).toHaveCount(12); await page.route('**/prices/photo/take', (r) => r.abort()); await cards(page).nth(0).click(); await expect(say(page)).toContainText('Не вдалося надіслати. Спробуйте ще раз.'); await expect(pick(page)).toHaveValue('');
  await page.unroute('**/prices/photo/take'); await cards(page).nth(0).click(); await expect(back(page)).toBeVisible();
});

test('key on and off', async ({ page }) => {
  await keyOff(page); const url = await product(page); await page.goto(url); await expect(go(page)).toHaveCount(0); await page.goto('/more/connections'); const c = page.locator('#photo-search'); await expect(c).toContainText('не підключено');
  await c.getByLabel('Ключ').fill('wrong-key-wrong-key-0001'); await c.getByRole('button', { name: 'Зберегти' }).click(); await expect(page.locator('.errsum')).toContainText('Ключ не підійшов');
  await c.getByLabel('Ключ').fill('fake-photo-search-key-0001'); await c.getByRole('button', { name: 'Зберегти' }).click(); await expect(page).toHaveURL(/photo_search_on/); await expect(c).toContainText('працює'); expect(await page.content()).not.toContain('fake-photo-search-key');
  await page.goto(url); await expect(go(page)).toBeVisible(); await page.goto('/more/connections'); await c.getByRole('button', { name: 'Прибрати' }).click(); await page.getByRole('button', { name: 'Так' }).click(); await expect(c).toContainText('не підключено'); await page.goto(url); await expect(go(page)).toHaveCount(0);
});

test('without JavaScript', async ({ page, browser }) => {
  await reads(page, READ()); const ctx = await browser.newContext({ javaScriptEnabled: false, storageState: '.tmp/e2e-state.json', baseURL: ORIGIN }); const p = await ctx.newPage();
  await p.goto('/prices'); await p.locator('form[data-shot=new] input[type=file]').setInputFiles(SMALL); await p.getByRole('button', { name: 'Надіслати фото' }).click(); await go(p).click(); await expect(cards(p)).toHaveCount(12);
  await cards(p).nth(4).click(); await expect(back(p)).toBeVisible(); await back(p).click(); await expect(p.locator('.pics')).toHaveCount(0); await cards(p).nth(4).click(); await form(p).price.fill('2,50'); await form(p).price.press('Enter');
  await expect(p).toHaveURL(/t=added/); await expect(form(p).price).toHaveValue('2,5'); expect(await p.locator('#photo .prodphoto img').count()).toBe(1); await ctx.close();
});

test('screenshots', async ({ page }) => {
  const snap = async (name: string, w: number) => { await page.setViewportSize({ width: w, height: w < 500 ? 844 : 800 }); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); await page.screenshot({ path: `test-results/design/${name}-${w}.png`, fullPage: true }); };
  const perRow = () => cards(page).evaluateAll((l) => l.filter((e) => Math.abs(e.getBoundingClientRect().top - l[0].getBoundingClientRect().top) < 2).length);
  await shoot(page); await go(page).click(); await expect(cards(page)).toHaveCount(12); await page.waitForLoadState('networkidle');
  await snap('find-cards', 390); expect(await perRow()).toBe(2); await snap('find-cards', 1280); expect(await perRow()).toBeGreaterThan(2);
  await cards(page).nth(0).click(); await expect(back(page)).toBeVisible(); await snap('find-taken', 390); await snap('find-taken', 1280);
  await page.goto('/more/connections'); await snap('find-connections', 390);
});
