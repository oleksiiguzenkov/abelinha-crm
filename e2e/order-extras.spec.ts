import { test, expect } from '@playwright/test';
import { orderWithCherry } from './order-extras.kit.ts';

for (const [w, h] of [[390, 844], [1280, 860]] as const) {
  test(`a product outside the recipe belongs to one order, ${w}px`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    const product = `Вишня проба ${w}`;
    const order = await orderWithCherry(page, { product, shot: String(w), client: `Klient ${w}` });
    // shopping has it, the recipe does not
    await page.goto('/shopping');
    await expect(page.locator('main')).toContainText(product);
    await page.goto('/prices?q=' + encodeURIComponent(product));
    await expect(page.locator('a.row', { hasText: product })).toContainText('Немає в рецептах');
    // the edit form shows it; removing it and saving takes it off the order
    await page.goto(`${order}/edit`);
    const rows = page.locator('#f-extras [data-ing]');
    await expect(rows).toHaveCount(1);
    await expect(rows.locator('[data-qty]')).toHaveValue('300');
    await rows.locator('[data-remove-row]').click();
    await page.getByRole('button', { name: 'Зберегти зміни' }).click();
    await expect(page).toHaveURL(/t=updated/);
    await expect(page.locator('main')).not.toContainText(`+ ${product}`);
  });
}

test('a product missing from the list is created right in the order form, the order stays unsent', async ({ page }) => {
  await page.goto('/orders/new');
  await page.locator('label.cakeopt', { hasText: 'Наполеон класичний' }).click();
  await page.getByRole('button', { name: 'Додати продукт', exact: true }).click();
  const row = page.locator('#f-extras [data-ing]').first();
  await row.getByRole('combobox').fill('Журавлина проба');
  await row.getByRole('option', { name: /Новий продукт/ }).click();
  // Enter in the panel creates the product, it never sends the order
  await page.getByLabel(/^Упаковка ·/).fill('500');
  await page.getByLabel(/^Ціна упаковки/).fill('3');
  await page.getByLabel(/^Ціна упаковки/).press('Enter');
  await expect(row.getByRole('combobox')).toHaveValue('Журавлина проба');
  await expect(row.locator('[data-qty]')).toBeFocused();
  await expect(page).toHaveURL(/\/orders\/new$/);
});

test('a product whose unit was guessed from a receipt shows the unit its amount is stored in', async ({ page }) => {
  const { default: Database } = await import('better-sqlite3');
  const run = (sql: string) => { const d = new Database('.tmp/e2e/abelinha.sqlite'); try { d.prepare(sql).run(); } finally { d.close(); } };
  run("INSERT INTO products(name, base_unit, unit_guessed, pack_qty, store, created_at) VALUES ('Здогадна вишня', 'pcs', 1, 1, 'Lidl', 0)");
  try {
    await page.goto('/orders/new');
    await page.getByRole('button', { name: 'Додати продукт', exact: true }).click();
    const row = page.locator('#f-extras [data-ing]').first();
    await row.getByRole('combobox').fill('Здогадна вишня');
    await row.getByRole('option', { name: 'Здогадна вишня' }).first().click();
    await expect(row.locator('[data-unit-out]')).toHaveText('шт');
  } finally { run("DELETE FROM products WHERE name = 'Здогадна вишня'"); }
});
