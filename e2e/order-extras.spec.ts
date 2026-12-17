import { test, expect } from '@playwright/test';
import { orderWithCherry } from './order-extras.kit.ts';

for (const [w, h] of [[390, 844], [1280, 860]] as const) {
  test(`a product outside the recipe belongs to one order, ${w}px`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    const product = `Вишня тест ${w}`;
    const order = await orderWithCherry(page, { product, shot: String(w), client: `Mira ${w}` });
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
  await row.getByRole('combobox').fill('Журавлина тест');
  await row.getByRole('option', { name: /Новий продукт/ }).click();
  await page.getByRole('button', { name: 'Створити продукт' }).click();
  await expect(row.getByRole('combobox')).toHaveValue('Журавлина тест');
  await expect(row.locator('[data-qty]')).toBeFocused();
  await expect(page).toHaveURL(/\/orders\/new$/);
});
