import { test, expect } from '@playwright/test';

// owner 2026-12-17: «Каждый товар из списка товаров должен иметь список тортов, в которых он используется»
test.describe.configure({ mode: 'serial' });
const db = async () => { const { default: Database } = await import('better-sqlite3'); return new Database('.tmp/e2e/abelinha.sqlite'); };
const NAMES = ['Тестовий мигдаль', 'Тестова шавлія', 'Тестова пустка'];
let made: number[] = [];
let cakes: { id: number; name: string; unit: string }[] = [];
test.beforeAll(async () => {
  const d = await db();
  try {
    cakes = d.prepare('SELECT id, name, unit FROM cakes WHERE archived = 0 ORDER BY id LIMIT 5').all() as typeof cakes;
    const add = (n: string) => Number(d.prepare("INSERT INTO products(name, base_unit, pack_qty, store, created_at) VALUES (?, 'g', 500, 'Lidl', 0)").run(n).lastInsertRowid);
    const [many, one] = NAMES.map(add);
    const it = d.prepare("INSERT INTO recipe_items(cake_id, product_id, raw_name, qty, position) VALUES (?, ?, '', ?, 90)");
    // a cake without a recipe gets an empty one for the test
    for (const c of cakes) if (d.prepare('INSERT OR IGNORE INTO recipes(cake_id, steps, updated_at) VALUES (?, ?, 0)').run(c.id, '[]').changes) made.push(c.id);
    for (const c of cakes) it.run(c.id, many, 120);
    it.run(cakes[0].id, one, 7);
  } finally { d.close(); }
});
test.afterAll(async () => {
  const d = await db();
  try {
    d.prepare("DELETE FROM recipe_items WHERE product_id IN (SELECT id FROM products WHERE name LIKE 'Тестов% %' AND created_at = 0)").run();
    d.prepare("DELETE FROM products WHERE name LIKE 'Тестов% %' AND created_at = 0").run();
    for (const id of made) d.prepare('DELETE FROM recipes WHERE cake_id = ? AND updated_at = 0').run(id);
  } finally { d.close(); }
});

for (const [w, h] of [[390, 844], [1280, 860]] as const) {
  test(`a product shows its cakes, ${w}px`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto('/prices');
    const row = (n: string) => page.locator('a.row', { hasText: n });
    await expect(row(NAMES[0]).locator('.in-cakes')).toHaveText(/^Торти: [^,]+ і ще 4$/);
    await expect(row(NAMES[1]).locator('.in-cakes')).toHaveText(`Торти: ${cakes[0].name}`);
    await expect(row(NAMES[2]).locator('.in-cakes')).toHaveText('Немає в рецептах');
    await row(NAMES[0]).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `.tmp/used-in-list-${w}.png` });
    await row(NAMES[0]).click();
    const list = page.locator('.used-in a');
    await expect(list).toHaveCount(5);
    const first = list.filter({ has: page.getByText(cakes[0].name, { exact: true }) });
    await expect(first).toContainText(`120 г на 1 ${cakes[0].unit === 'kg' ? 'кг' : 'шт'}`);
    await first.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `.tmp/used-in-page-${w}.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    // the row opens the recipe, and «Назад» returns to the product
    const product = new URL(page.url()).pathname;
    await first.click();
    await expect(page).toHaveURL(new RegExp(`/recipes/${cakes[0].id}$`));
    await page.locator('.topbar a.back').click();
    await expect.poll(() => new URL(page.url()).pathname).toBe(product);
  });
}

test('a product in no recipe says so', async ({ page }) => {
  await page.goto('/prices');
  await page.locator('a.row', { hasText: NAMES[2] }).click();
  await expect(page.locator('main')).toContainText('Цього продукту ще немає в жодному рецепті.');
});
