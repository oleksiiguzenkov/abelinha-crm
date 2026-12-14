import { test, expect, type Page } from '@playwright/test';

// Recipe form (spec 2026-12-11-recipe-form): unlimited rows, no minutes, searchable photo picker with inline new product, long names.

/** The edit URL of the n-th cake that is not the Napoleon (recipes.spec.ts checks that one). */
async function cakeEdit(page: Page, n: number): Promise<string> {
  await page.goto('/recipes');
  const href = await page.locator('a.card').filter({ hasNotText: 'Наполеон' }).nth(n).getAttribute('href');
  return `${href}/edit`;
}
const rows = (page: Page) => page.locator('ol.ings > li.ing');
const combo = (page: Page, i: number) => rows(page).nth(i).locator('input[role=combobox]'); // the product picker, not the unit select

test('add and remove rows', async ({ page }) => {
  const url = await cakeEdit(page, 0);
  await page.goto(url);
  await expect(page.locator('main')).not.toContainText('Випікання');
  await expect(page.locator('main')).not.toContainText('Збирання');
  await expect(rows(page)).toHaveCount(1);
  // six more rows, past the old fixed six
  for (let k = 0; k < 6; k++) await page.getByRole('button', { name: 'Додати інгредієнт' }).click();
  await expect(rows(page)).toHaveCount(7);
  await expect(combo(page, 6)).toBeFocused();
  const pick = async (i: number, text: string, qty: string) => {
    await combo(page, i).fill(text);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(rows(page).nth(i).locator('input[name=qty]')).toBeFocused();
    await page.keyboard.type(qty);
  };
  await pick(0, 'масло', '200');
  await pick(1, 'вершки', '150');
  await pick(2, 'яйця', '3');
  await pick(3, 'борошно', '400');
  // × removes row 2 («Вершки») at once and the labels renumber
  await rows(page).nth(1).getByRole('button', { name: 'Прибрати рядок 2' }).click();
  await expect(rows(page)).toHaveCount(6);
  await expect(rows(page).nth(1).getByRole('button', { name: 'Прибрати рядок 2' })).toBeVisible();
  await expect(combo(page, 1)).toHaveValue('Яйця L');
  await page.getByRole('button', { name: 'Зберегти рецепт' }).click();
  await expect(page).toHaveURL(/t=saved/);
  const items = page.locator('ul.shop > li');
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText('Масло 82%');
  await expect(items.nth(1)).toContainText('Яйця L');
  await expect(items.nth(2)).toContainText('Борошно T65');
  await expect(page.locator('main')).not.toContainText('Вершки');
  // the edit page shows the 3 rows + 1 spare
  await page.goto(url);
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).nth(0).locator('input[name=qty]')).toHaveValue('200');
});

test('works without JS', async ({ browser }) => {
  const ctx = await browser.newContext({ javaScriptEnabled: false, storageState: '.tmp/e2e-state.json' });
  const page = await ctx.newPage();
  const url = await cakeEdit(page, 1);
  await page.goto(url);
  await expect(rows(page)).toHaveCount(1);
  await page.locator('#p-0').selectOption((await page.locator('#p-0 option', { hasText: 'Масло 82%' }).first().getAttribute('value'))!);
  await page.locator('#q-0').fill('250');
  await page.getByRole('button', { name: 'Додати інгредієнт' }).click();
  await expect(rows(page)).toHaveCount(2);
  await expect(page.locator('#q-0')).toHaveValue('250');
  await page.locator('#p-1').selectOption((await page.locator('#p-1 option', { hasText: 'Яйця L' }).first().getAttribute('value'))!);
  await page.locator('#q-1').fill('4');
  // a new product from the panel (no JS: the form is re-rendered with it in the empty row)
  await page.getByRole('button', { name: 'Додати інгредієнт' }).click();
  await page.locator('#f-new summary').click();
  await page.getByLabel('Назва нового продукту').fill('Цукор без JS');
  await page.getByRole('button', { name: 'Створити продукт' }).click();
  await expect(page.locator('main')).toContainText('Продукт «Цукор без JS» додано');
  await expect(page.locator('#p-2 option:checked')).toHaveText(/Цукор без JS/);
  await page.locator('#q-2').fill('120');
  await expect(page.locator('#q-0')).toHaveValue('250');
  // × on «Яйця»
  await page.getByRole('button', { name: 'Прибрати рядок 2' }).click();
  await expect(rows(page)).toHaveCount(3);
  await page.getByRole('button', { name: 'Зберегти рецепт' }).click();
  await expect(page).toHaveURL(/t=saved/);
  const items = page.locator('ul.shop > li');
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText('Масло 82%');
  await expect(items.nth(1)).toContainText('Цукор без JS');
  await ctx.close();
});

test('picker keyboard and roles', async ({ page }) => {
  const url = await cakeEdit(page, 2);
  await page.goto(url);
  const cb = combo(page, 0);
  await expect(cb).toHaveAccessibleName('Продукт 1');
  await expect(cb).toHaveAttribute('aria-autocomplete', 'list');
  await expect(cb).toHaveAttribute('aria-expanded', 'false');
  const lbId = await cb.getAttribute('aria-controls');
  const list = page.locator(`#${lbId}`);
  await expect(list).toHaveAttribute('role', 'listbox');
  await expect(page.locator('select#p-0')).toBeHidden();
  await cb.fill('mant'); // Portuguese receipt name: MANTEIGA
  await expect(cb).toHaveAttribute('aria-expanded', 'true');
  const opt = list.getByRole('option', { name: /Масло 82%/ });
  await expect(opt).toBeVisible();
  await expect(opt).toContainText(/MANTEIGA/); // the Portuguese receipt name
  await expect(list.getByRole('option', { name: /Яйця/ })).toHaveCount(0);
  // a photo: a local packshot (the background pass has fetched it by now) or the initials tile, never an outside URL
  await expect(opt.locator('img.thumb.prod[src^="/media/products/"], .thumb.ini')).toHaveCount(1);
  expect(await list.locator('img').evaluateAll((xs) => xs.filter((i) => !(i.getAttribute('src') ?? '').startsWith('/media/')).length)).toBe(0);
  await cb.fill('яйц');
  await page.keyboard.press('ArrowDown');
  const active = await cb.getAttribute('aria-activedescendant');
  await expect(page.locator(`#${active}`)).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator(`#${active}`)).toContainText('Яйця L');
  await expect(cb).toBeFocused();
  await page.keyboard.press('ArrowDown'); // moves to «+ Новий продукт»
  await expect(page.locator(`#${await cb.getAttribute('aria-activedescendant')}`)).toContainText('Новий продукт «яйц»');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Escape');
  await expect(cb).toHaveAttribute('aria-expanded', 'false');
  await expect(cb).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(cb).toHaveValue('Яйця L');
  await expect(rows(page).nth(0).locator('.ing-u')).toHaveValue('pcs');
  // nothing matches: «Нічого не знайдено» and the new-product choice
  await cb.fill('qqqzzz');
  await expect(list).toContainText('Нічого не знайдено');
  await expect(list.getByRole('option')).toHaveCount(1);
  // initials placeholder for a product without a photo
  await cb.fill('вершки');
  await expect(list.getByRole('option', { name: /Вершки/ }).locator('.thumb.ini')).toBeVisible();
});

test('inline new product gets a lidl photo', async ({ page }) => {
  test.setTimeout(90_000); // the fakes-mode photo pass runs every 3 s, paced at 1 lidl.pt request per second
  const url = await cakeEdit(page, 3);
  await page.goto(url);
  const cb = combo(page, 0);
  await cb.fill('Manteiga sem sal');
  await page.getByRole('option', { name: 'Новий продукт «Manteiga sem sal»' }).click();
  const panel = page.locator('#f-new');
  await expect(panel).toHaveAttribute('open', '');
  await expect(page.getByLabel('Назва нового продукту')).toHaveValue('Manteiga sem sal');
  await panel.getByRole('radio', { name: 'грами' }).check();
  await page.locator('#f-new_pack').fill('250');
  await page.locator('#f-new_price').fill('2,49');
  // an invalid price is answered in place, nothing is created
  await page.locator('#f-new_price').fill('abc');
  await page.getByRole('button', { name: 'Створити продукт' }).click();
  await expect(panel.locator('[data-newprod-err]')).toHaveText('Перевірте ціну');
  await page.locator('#f-new_price').fill('2,49');
  await page.getByRole('button', { name: 'Створити продукт' }).click();
  await expect(cb).toHaveValue('Manteiga sem sal');
  await expect(panel).not.toHaveAttribute('open', '');
  await expect(rows(page).nth(0).locator('input[name=qty]')).toBeFocused();
  await page.keyboard.type('180');
  await page.getByRole('button', { name: 'Зберегти рецепт' }).click();
  await expect(page).toHaveURL(/t=saved/);
  await expect(page.locator('ul.shop')).toContainText('Manteiga sem sal');
  // the background lidl.pt pass gives it a photo: visible in the picker without pressing «Знайти фото»
  await page.goto(url);
  await expect.poll(async () => {
    await page.goto(url);
    await combo(page, 0).click();
    return page.locator('.picker .pk-face').first().evaluate((e) => e.tagName);
  }, { timeout: 60_000, intervals: [2000] }).toBe('IMG');
  await expect(page.locator('.picker img.pk-face').first()).toHaveAttribute('src', /^\/media\/products\//);
  // the same name again does not make a second product
  await page.goto('/prices?q=Manteiga%20sem%20sal');
  await expect(page.locator('.list a.row')).toHaveCount(1);
});

test('long names fit on phones', async ({ page }) => {
  const long = 'Торт медовий з карамельним кремом, волоськими горіхами і ягідним конфі на святковий стіл';
  const url = await cakeEdit(page, 4);
  for (const w of [430, 390, 360]) {
    await page.setViewportSize({ width: w, height: 844 });
    await page.goto(url);
    const name = page.getByLabel('Назва', { exact: true });
    await name.fill(long);
    const fits = await name.evaluate((el: HTMLTextAreaElement) => ({ sh: el.scrollHeight, ch: el.clientHeight, sw: el.scrollWidth, cw: el.clientWidth, right: el.getBoundingClientRect().right }));
    expect(fits.sh, `${w}: whole name visible`).toBeLessThanOrEqual(fits.ch + 1);
    expect(fits.sw).toBeLessThanOrEqual(fits.cw + 1);
    expect(fits.right).toBeLessThanOrEqual(w);
    expect(fits.ch, `${w}: grew past one line`).toBeGreaterThan(50);
    // Enter does not put a line break into a name
    await name.press('End'); await name.press('Enter');
    await expect(name).toHaveValue(long);
  }
  await page.getByRole('button', { name: 'Зберегти рецепт' }).click();
  await expect(page).toHaveURL(/t=saved/);
  await expect(page.locator('h1')).toHaveText(long);
  // product name and order notes grow the same way
  await page.goto('/prices/new');
  const pn = page.getByLabel('Назва українською');
  await pn.fill('Борошно пшеничне вищого ґатунку для випічки тортів Lidl Belbake');
  expect(await pn.evaluate((el: HTMLTextAreaElement) => el.scrollHeight <= el.clientHeight + 1 && el.getBoundingClientRect().right <= 360)).toBe(true);
  await page.goto('/orders/new');
  const notes = page.locator('#f-notes');
  await notes.fill('Напис «З днем народження, бабусю Олю!», без горіхів, коробка з віконцем, забере донька о 15:00, подзвонити за годину');
  expect(await notes.evaluate((el: HTMLTextAreaElement) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
});

test('design shots', async ({ page }) => {
  test.setTimeout(60_000); // four viewports with full-page screenshots
  const url = await cakeEdit(page, 0); // the recipe saved with 3 rows above
  for (const [w, h, tag] of [[1280, 800, 'laptop'], [430, 932, 'phone430'], [390, 844, 'phone390'], [360, 780, 'phone360']] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(url);
    await page.evaluate(() => document.fonts.ready);
    await expect(combo(page, 0)).toHaveValue('Масло 82%');
    await combo(page, 3).focus();
    await page.keyboard.press('ArrowDown'); // the spare row's picker opens with every product
    await expect(rows(page).nth(3).locator('.pk-list')).toBeVisible();
    const scrollW = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollW, `${tag}: no sideways scroll`).toBeLessThanOrEqual(w);
    // targets in a row are at least 24 px
    for (const sel of ['[data-remove-row]', 'input[role=combobox]', 'input[name=qty]']) {
      const b = (await rows(page).nth(0).locator(sel).boundingBox())!;
      expect(Math.min(b.width, b.height), `${tag} ${sel}`).toBeGreaterThanOrEqual(24);
    }
    await page.screenshot({ path: `test-results/design/recipe-${tag}.png`, fullPage: true });
    if (tag === 'laptop' || tag === 'phone360') {
      await page.keyboard.press('Escape');
      await expect(combo(page, 3)).toHaveValue('');
      await page.locator('#f-new summary').click();
      await page.screenshot({ path: `test-results/design/recipe-new-${tag}.png`, fullPage: true });
    }
  }
});

test('unit is chosen right on the row', async ({ page }) => {
  // owner 2026-12-13: «А нельзя прямо тут выбирать единицу?» and «нахуя упаковка в рецепте?» — unit only, nothing else
  const url = await cakeEdit(page, 2);
  await page.goto(url);
  await expect(rows(page).nth(0).getByLabel('Одиниця 1')).toHaveValue('g'); // grams by default, not pieces
  await combo(page, 0).fill('яйця');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  const row = rows(page).nth(0);
  await row.locator('input[name=qty]').fill('4');
  const unit = row.getByLabel('Одиниця 1');
  await expect(unit).toHaveValue('pcs');
  await expect(row.locator('input[name=pack]')).toHaveCount(0);
  await unit.selectOption('g');
  await page.getByRole('button', { name: 'Зберегти рецепт' }).click();
  await expect(page).toHaveURL(/t=saved/);
  await expect(page.locator('ul.shop > li').first()).toContainText('4 г');
  await expect(page.locator('main')).toContainText('Немає ціни');
  await page.goto(url);
  await expect(rows(page).nth(0).getByLabel('Одиниця 1')).toHaveValue('g');
  // put eggs back as pieces with their price for the other specs
  await rows(page).nth(0).getByLabel('Одиниця 1').selectOption('pcs');
  await page.getByRole('button', { name: 'Зберегти рецепт' }).click();
  await page.goto('/prices');
  await page.locator('a.row', { hasText: 'Яйця L' }).click();
  await page.getByLabel(/^Упаковка/).fill('10');
  await page.getByLabel('Ціна упаковки, €').fill('2,74');
  await page.getByRole('button', { name: 'Зберегти' }).click();
});

test('a guessed «1 шт» product picked now is offered in grams; a unit set by hand and saved rows keep theirs', async ({ page }) => {
  // owner 2026-12-13: «В селекторе должны быть граммы по умолчанию, а не штуки»; reviews: an untouched save changes nothing,
  // and a product set to шт on purpose is not offered in grams again
  await page.goto('/prices/new');
  await page.getByLabel('Назва українською').fill('Тест вершки шт');
  await page.getByLabel('Одиниця').selectOption('pcs');
  await page.getByLabel(/^Упаковка/).fill('1');
  await page.getByLabel('Ціна упаковки, €').fill('1,59');
  await page.getByRole('button', { name: 'Зберегти' }).click();
  // as if a receipt line with no unit had created it
  const { default: Database } = await import('better-sqlite3');
  const db = new Database('.tmp/e2e/abelinha.sqlite');
  db.prepare("UPDATE products SET unit_guessed = 1 WHERE name = 'Тест вершки шт'").run(); db.close();
  const url = await cakeEdit(page, 3);
  const pickCream = async () => { await combo(page, 0).fill('Тест вершки'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); };
  await page.goto(url);
  await pickCream();
  await expect(rows(page).nth(0).getByLabel('Одиниця 1')).toHaveValue('g');
  await rows(page).nth(0).getByLabel('Одиниця 1').selectOption('pcs'); // the owner keeps it as pieces on purpose
  await rows(page).nth(0).locator('input[name=qty]').fill('2');
  await page.getByRole('button', { name: 'Зберегти рецепт' }).click();
  await expect(page).toHaveURL(/t=saved/);
  await page.goto(url);
  await expect(rows(page).nth(0).getByLabel('Одиниця 1')).toHaveValue('pcs');
  await page.getByRole('button', { name: 'Зберегти рецепт' }).click(); // untouched save
  await expect(page).toHaveURL(/t=saved/);
  await expect(page.locator('ul.shop > li').first()).toContainText('2 шт');
  // picked again in another row: pieces now, not grams
  await page.goto(url);
  await page.getByRole('button', { name: 'Додати інгредієнт' }).click();
  const last = rows(page).last();
  await last.locator('input[role=combobox]').fill('Тест вершки'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  await expect(last.getByLabel(/^Одиниця/)).toHaveValue('pcs');
});
