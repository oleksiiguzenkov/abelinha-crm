import { test, expect, type Page } from '@playwright/test';
import { ORIGIN, SMALL, form, reads } from './photo-kit.ts';

// The shop is picked from a list (owner 2026-12-16); a new one is typed once, in any spelling.
const other = (page: Page) => page.getByLabel('Назва нового магазину'); const names = (page: Page) => page.locator('#f-store option').evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value));
async function add(page: Page, name: string, shop: string) {
  await page.goto('/prices/new'); const f = form(page); await expect(f.store).toHaveValue('Lidl'); await expect(other(page)).toBeHidden(); await f.name.fill(name); await f.pack.fill('1'); await f.store.selectOption('+'); await expect(other(page)).toBeVisible(); await other(page).fill(shop); await f.save.click();
}
test('new shop once, then from the list', async ({ page }) => {
  await add(page, 'Товар крамниці', 'Casa do Bolo'); await expect(page).toHaveURL(/t=added/); await expect(form(page).store).toHaveValue('Casa do Bolo'); await expect(other(page)).toBeHidden();
  await add(page, 'Товар крамниці 2', 'CASA DO BOLO, Lda'); await expect(page).toHaveURL(/t=added/); await expect(form(page).store).toHaveValue('Casa do Bolo'); await add(page, 'Товар Лідл', 'лідл'); await expect(page).toHaveURL(/t=added/); await expect(form(page).store).toHaveValue('Lidl');
  await page.goto('/prices/new'); const l = await names(page); expect(l.filter((x) => /casa/i.test(x))).toEqual(['Casa do Bolo']); expect(l.filter((x) => /lidl/i.test(x))).toEqual(['Lidl']); expect(l.at(-1)).toBe('+');
  await add(page, 'Без магазину', ' '); await expect(page.locator('.errsum')).toContainText('Впишіть назву магазину'); await expect(other(page)).toBeVisible();
});
test('a shop from the photo is chosen', async ({ page }) => {
  await reads(page, { nameUk: 'Товар з нової крамниці', namePt: '', store: 'Mercearia Nova' }); await page.goto('/prices/new'); await page.locator('form[data-shot=new] input[type=file]').setInputFiles(SMALL); await expect(page).toHaveURL(/shot=/);
  await expect(form(page).store).toHaveValue('Mercearia Nova'); await page.screenshot({ path: 'test-results/design/shop-picker-1280.png' }); await form(page).save.click(); await expect(page).toHaveURL(/t=added/);
});
test('without JavaScript', async ({ browser }) => {
  const ctx = await browser.newContext({ javaScriptEnabled: false, storageState: '.tmp/e2e-state.json', baseURL: ORIGIN }); const p = await ctx.newPage(); await add(p, 'Товар без скриптів', 'Loja Verde'); await expect(p).toHaveURL(/t=added/); await expect(form(p).store).toHaveValue('Loja Verde'); await ctx.close();
});
