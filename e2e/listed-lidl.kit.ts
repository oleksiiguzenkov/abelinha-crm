import { expect, type Page } from '@playwright/test';
import { ORIGIN, form, pickStore } from './photo-kit.ts';

/** The Lidl search on the page of a listed product (owner 2026-12-17). */
export async function listedLidl(page: Page) {
  await page.request.post('/more/connections/lidl', { headers: { origin: ORIGIN }, form: { refreshToken: 'e2e-refresh-token-0001' } });
  const make = async (name: string, unit: string) => {
    await page.goto('/prices/new'); const f = form(page); await f.name.fill(name); await f.unit.selectOption(unit); await f.pack.fill('40'); await f.price.fill('2,50'); await pickStore(page, 'Continente');
    await f.save.click(); await expect(page).toHaveURL(/t=added/); return new URL(page.url()).pathname;
  };
  const box = page.locator('[data-lidl-find]'); const tile = box.locator('.lidl-it').first(); const f = form(page);
  const url = await make(`Кориця ${Date.now()}`, 'g');
  await page.goto(url); await expect(f.price).toHaveValue('2,5'); await page.waitForTimeout(300); await expect(box).toBeEmpty(); // a filled product does not search by itself
  await f.name.fill('кориця'); await f.name.press('Space'); await expect(tile).toBeVisible();
  await tile.click(); await expect(f.price).toHaveValue('0,78'); await expect(f.pack).toHaveValue('30'); await expect(f.store).toHaveValue('Lidl'); await expect(f.name).toHaveValue('кориця');
  await pickStore(page, 'Continente'); await expect(f.price).toHaveValue('2,5'); await expect(f.pack).toHaveValue('40');
  await pickStore(page, 'Lidl'); await expect(f.price).toHaveValue('0,78');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await f.save.click(); await expect(page).toHaveURL(/\/prices\?.*t=saved/);
  await page.goto(url); await expect(f.price).toHaveValue('0,78'); await expect(page.locator('#photo')).toContainText('Kania Canela em Pau');
  // recipes count this one in pieces: a pack in grams changes neither the unit nor the amounts, and the old shop's price goes
  const pcs = await make(`Кориця палички ${Date.now()}`, 'pcs');
  await page.goto(pcs); await f.name.fill('кориця'); await f.name.press('Space'); await tile.click();
  await expect(f.unit).toHaveValue('pcs'); await expect(f.pack).toHaveValue('40'); await expect(f.price).toHaveValue(''); await expect(box).toContainText('цей продукт рахується у штуках');
}
