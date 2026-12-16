import { test, expect, type Page } from '@playwright/test';
import { isoIn } from './helpers.ts';

// Lidl Plus «Lista de compras»: in fakes mode an in-process fake shopping-list server answers (src/integrations/lidlShoppingFake.ts).
// A custom period of its own, so the marks other specs set on «До неділі» / «7 днів» don't matter.
const SHOP = () => `/shopping?period=custom&from=${isoIn(0)}&to=${isoIn(5)}`;
type FakeList = { id: string; title: string; items: { id: string; title: string; quantity: number }[] };
const fakeLists = async (page: Page): Promise<FakeList[]> => (await (await page.request.get('/__test/lidl-plus')).json() as { lists: FakeList[] }).lists;

test.describe.serial('Lidl Plus shopping list', () => {
  test('choose list and store', async ({ page }) => {
    await page.goto('/more/connections');
    const card = page.locator('#lidl-list');
    await expect(card.getByText('Спершу треба підключити Lidl Plus (вище).')).toBeVisible();
    await page.locator('#lidl').getByText('Для налаштування').click();
    await page.getByLabel('Refresh token Lidl Plus').fill('e2e-refresh-token-0001');
    await page.locator('#lidl').getByRole('button', { name: 'Зберегти' }).click();
    await expect(page).toHaveURL(/t=connected/);
    await card.getByRole('button', { name: 'Завантажити списки з Lidl Plus' }).click();
    await expect(page).toHaveURL(/t=lidl_lists/);
    await expect(card.getByRole('radio', { name: /A minha lista/ })).toBeChecked();
    const store = card.getByRole('combobox', { name: 'Магазин Lidl' });
    await expect(store).toHaveValue('Setúbal - São Julião');
    await expect(card).toContainText('Avenida de Moçambique 4B, 2900-082 Setúbal');
    await expect(card).not.toContainText(/PT\d{3}|Store-Id/);
    await card.locator('label', { hasText: 'Casa' }).click();
    // opening offers every shop, her town first; typing without accents finds by town or street
    await store.click();
    await expect(card.getByRole('option')).toHaveText([/São Julião/, /Monte Belo/, /Aveiro/]);
    await page.screenshot({ path: '.tmp/shots/laptop-lidl-store-open.png' });
    await store.fill('setubal nova');
    await expect(card.getByRole('option')).toHaveText([/Monte Belo/]);
    await store.press('Escape');
    await expect(store).toHaveValue('Setúbal - São Julião');
    await store.fill('europa');
    await card.getByRole('option', { name: /Aveiro/ }).click();
    await expect(card).toContainText('Avenida da Europa 458');
    await card.getByRole('button', { name: 'Зберегти список і магазин' }).click();
    await expect(page).toHaveURL(/t=saved/);
    await page.reload();
    await expect(card.getByRole('radio', { name: /Casa/ })).toBeChecked();
    await expect(store).toHaveValue('Aveiro - Esgueira');
    await expect(card.locator('.chip.ok', { hasText: 'Casa' })).toBeVisible();
  });

  test('send to Lidl Plus', async ({ page }) => {
    await page.goto(SHOP());
    await page.getByRole('button', { name: 'Відправити в Lidl Plus' }).click();
    await expect(page.locator('.banner.ok')).toContainText('Надіслано в Lidl Plus («Casa»): нових 3, оновлено 0');
    let casa = (await fakeLists(page)).find((l) => l.id === 'list-casa')!;
    const titles = casa.items.map((i) => i.title.replace(/ ×\d+$/, '')).sort();
    expect(titles).toEqual(['FARINHA T65 1KG', 'MANTEIGA S/SAL 250G', 'OVOS L 10UN']);
    for (const i of casa.items) expect(i.title.endsWith(` ×${i.quantity}`)).toBeTruthy();
    expect((await fakeLists(page)).find((l) => l.id === 'list-main')!.items.map((i) => i.title)).toEqual(['Pão']);
    // the same press again: nothing duplicated
    await page.reload();
    await expect(page.locator('.banner.ok')).toContainText('нових 3');
    await page.getByRole('button', { name: 'Відправити в Lidl Plus' }).click();
    await expect(page.locator('.banner.ok')).toContainText('нових 0, оновлено 0, без змін 3');
    casa = (await fakeLists(page)).find((l) => l.id === 'list-casa')!;
    expect(casa.items.length).toBe(3);
    // the list itself is untouched by the send
    await expect(page.locator('.shop li', { hasText: 'Масло 82%' })).toBeVisible();
  });

  test('screenshots', async ({ page }) => {
    for (const [w, h, tag] of [[1280, 800, 'laptop'], [390, 844, 'phone']] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const [name, url] of [['lidl-shopping', `${SHOP()}&lidl=1`], ['lidl-connections', '/more/connections#lidl-list']] as const) {
        await page.goto(url);
        await page.evaluate(() => document.fonts.ready);
        if (name === 'lidl-connections') await page.locator('#lidl-list').scrollIntoViewIfNeeded();
        // nothing of the new UI sticks out sideways (the Канали cards have a pre-existing 2 px chip overflow at 390 px)
        const sel = name === 'lidl-connections' ? '#lidl-list, #lidl-list *' : '.lidl-send, .lidl-send *, .banner, .banner *';
        const over = await page.evaluate((s) => [...document.querySelectorAll(s)].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5).map((e) => e.outerHTML.slice(0, 80)), sel);
        expect(over, `${tag} ${name} sticks out sideways`).toEqual([]);
        const buf = await page.screenshot({ path: `.tmp/shots/${tag}-${name}.png`, fullPage: false });
        expect(buf.length).toBeGreaterThan(5000);
        if (name === 'lidl-connections') await page.screenshot({ path: `.tmp/shots/${tag}-connections-full.png`, fullPage: true });
      }
    }
  });
});
