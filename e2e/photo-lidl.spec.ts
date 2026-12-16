import { test, expect, type Page } from '@playwright/test';
import { ORIGIN, SMALL, cards, form, keyOff, keyOn, lidlCards, reads } from './photo-kit.ts';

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
  await shoot(page, 'Йогурт третій', { namePt: 'Milbona Iogurte Grego Morango' }); await expect(lidlCards(page).first()).toBeVisible(); await lidlCards(page).first().click(); await expect(f.price).toHaveValue('1,65'); await f.pack.fill('400'); await f.save.click();
  await expect(page.locator('main')).toContainText('Ще не збережено'); await expect(f.pack).toHaveValue('400'); await expect(f.price).toHaveValue(''); await f.price.fill('1,40'); await f.save.click(); await expect(page).toHaveURL(/t=added/); await expect(f.price).toHaveValue('1,4');
});

test('a deleted price stays deleted after a dark tag', async ({ page }) => {
  await shoot(page, 'Йогурт без ціни', { namePt: 'Milbona Grego Iogurte Morango' }); const f = form(page); await lidlCards(page).first().click(); await expect(f.price).toHaveValue('1,65'); await f.price.fill('');
  await reads(page, { kind: 'price_tag', nameUk: '', namePt: '', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' }); await page.locator('[data-shot=tag] input').setInputFiles(SMALL);
  await expect(page.locator('main')).toContainText('Ціну на знімку не видно'); await expect(f.price).toHaveValue(''); await expect(f.pack).toHaveValue('500'); await lidlCards(page).first().click(); await expect(f.price).toHaveValue('1,65');
});

test('another brand shows nothing', async ({ page }) => {
  await shoot(page, 'Розпушувач без карток', { namePt: 'Royal Fermento em Pó' }); await page.waitForLoadState('networkidle'); await expect(lidlCards(page)).toHaveCount(0); await expect(page.locator('main')).not.toContainText('Схоже в Lidl');
});
