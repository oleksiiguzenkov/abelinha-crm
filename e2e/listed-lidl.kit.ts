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
  // she says it is sold in grams now: the gram tile fills the form
  await page.goto(pcs); await f.unit.selectOption('g'); await f.name.fill('кориця'); await f.name.press('Space'); await tile.click(); await expect(f.pack).toHaveValue('30'); await expect(f.price).toHaveValue('0,78');
  // a second pick: without a price, in another unit, or with a pack that cannot be read (review F1–F4)
  const item = (id: string, pack: string | null, priceCents: number | null) => ({ id, title: `Canela ${id}`, pack, priceCents, image: 'https://mam.cdn.schwarz/m/1_m.png', img: '/static/cake-placeholder.svg' });
  await page.route('**/prices/lidl-search?*', (r) => r.fulfill({ json: { pt: 'canela', items: [item('a', '30g', 78), item('b', '50g', null), item('c', '0,5l', 120), item('d', 'Emb. especial', 150)] } }));
  const at = (n: number) => box.locator('.lidl-it').nth(n); const other = box.getByRole('button', { name: 'Інший' });
  const listed = await make(`Кориця мелена ${Date.now()}`, 'g');
  const open = async () => { await page.goto(listed); await f.name.fill('кориця'); await f.name.press('Space'); };
  // sold in litres, counted in grams: 1 ml = 1 g
  await open(); await at(2).click(); await expect(f.pack).toHaveValue('500'); await expect(f.price).toHaveValue('1,20'); await expect(f.unit).toHaveValue('g'); await expect(box).toContainText('1 мл = 1 г');
  // a real key press: the price stays when she says millilitres; Lidl's price gone, the line goes too
  // WebKit opens its own list on a key press, so only Chromium does this step
  if (page.context().browser()!.browserType().name() === 'chromium') { await f.unit.focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(200); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await expect(f.unit).toHaveValue('ml'); await expect(f.price).toHaveValue('1,20'); await expect(f.pack).toHaveValue('500'); }
  await open(); await at(2).click(); await expect(f.price).toHaveValue('1,20');
  await pickStore(page, 'Continente'); await expect(f.price).toHaveValue('2,5'); await expect(f.pack).toHaveValue('40');
  for (const [first, second, pack] of [[0, 1, '50'], [0, 3, '40'], [2, 3, '40'], [2, 1, '50'], [3, 1, '50']] as const) {
    await open(); await at(first).click(); await other.click(); await at(second).click();
    await expect(f.price, `${first}→${second}`).toHaveValue(''); await expect(f.pack, `${first}→${second}`).toHaveValue(pack); await expect(f.unit).toHaveValue('g'); await expect(f.store).toHaveValue('Lidl');
    if (second !== 1) await expect(box).toContainText('Впишіть упаковку й ціну самі.');
  }
  for (const [first, second] of [[0, 0], [2, 0], [1, 0]] as const) {
    await open(); await at(first).click(); await other.click(); await at(second).click(); await expect(f.price).toHaveValue('0,78'); await expect(f.pack).toHaveValue('30');
    await pickStore(page, 'Continente'); await expect(f.price, `${first}→${second}→Continente`).toHaveValue('2,5'); await expect(f.pack).toHaveValue('40');
  }
  await page.unroute('**/prices/lidl-search?*');
}
