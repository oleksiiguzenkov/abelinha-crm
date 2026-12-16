import { test, expect } from '@playwright/test';
import { ORIGIN, SMALL, form, lidlCards, reads } from './photo-kit.ts';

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
