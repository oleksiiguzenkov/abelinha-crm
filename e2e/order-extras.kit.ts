import { expect, type Page } from '@playwright/test';
import { isoIn } from './helpers.ts';

/** owner 2026-12-17: «Красный бархат, но с вишней» — a product outside the recipe, for this order only. */
export async function orderWithCherry(page: Page, o: { product: string; shot?: string; client: string }) {
  await page.goto('/prices/new');
  await page.getByLabel('Назва українською').fill(o.product);
  await page.getByLabel('Одиниця').selectOption('g');
  await page.getByLabel(/^Упаковка/).fill('1000');
  await page.getByLabel('Ціна упаковки, €').fill('4');
  await page.getByRole('button', { name: 'Зберегти', exact: true }).click();
  await expect(page).toHaveURL(/\/prices/);

  await page.goto('/orders/new');
  await page.locator('label.cakeopt', { hasText: 'Наполеон класичний' }).click();
  await page.getByLabel('Вага, кг').fill('2');
  const quote = page.locator('.sumcol .quote');
  await expect(quote).toContainText('70,00');
  const rows = page.locator('#f-extras [data-ing]');
  await expect(rows).toHaveCount(0);
  await expect(page.locator('#f-new')).toBeHidden();
  await page.getByRole('button', { name: 'Додати продукт', exact: true }).click();
  await rows.first().getByRole('combobox').fill(o.product);
  await rows.first().getByRole('option', { name: o.product }).first().click();
  await expect(rows.first().locator('[data-unit-out]')).toHaveText('г');
  // the delayed Lidl search (1.2 s after typing) must not open the list again over a picked product
  await page.waitForTimeout(1500);
  await expect(rows.first().getByRole('listbox')).toBeHidden();
  await rows.first().locator('[data-qty]').fill('300');
  await expect(quote).toContainText(o.product);
  await expect(quote).toContainText('не за рецептом');
  await expect(quote).toContainText('70,00');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  if (o.shot) { await page.locator('#f-extras').scrollIntoViewIfNeeded(); await page.screenshot({ path: `.tmp/extras-form-${o.shot}.png`, fullPage: true }); }
  // «×» takes the row away and the price follows; add it again
  await rows.first().locator('[data-remove-row]').click();
  await expect(rows).toHaveCount(0);
  await expect(quote).not.toContainText(o.product);
  await page.getByRole('button', { name: 'Додати продукт', exact: true }).click();
  await rows.first().getByRole('combobox').fill(o.product);
  await rows.first().getByRole('option', { name: o.product }).first().click();
  // no amount yet: refused with the reason, the row stays
  await page.getByLabel('Дата видачі').fill(isoIn(6));
  await page.getByLabel('Клієнт').fill(o.client);
  await page.getByRole('button', { name: 'Створити замовлення' }).click();
  await expect(page.locator('#e-extras')).toContainText('Вкажіть, скільки потрібно');
  await expect(rows.first().getByRole('combobox')).toHaveValue(o.product);
  await rows.first().locator('[data-qty]').fill('300');
  await page.getByRole('button', { name: 'Створити замовлення' }).click();
  await expect(page).toHaveURL(/\/orders\/\d+\?t=created/);
  await expect(page.locator('.ohero .what')).toContainText(`+ ${o.product}`);
  const line = page.locator('.ings-ro li', { hasText: o.product });
  await expect(line).toContainText('300 г'); await expect(line).toContainText('лише для цього замовлення');
  if (o.shot) await page.screenshot({ path: `.tmp/extras-order-${o.shot}.png`, fullPage: true });
  return new URL(page.url()).pathname;
}
