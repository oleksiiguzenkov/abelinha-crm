import { test, expect } from '@playwright/test';

test('edit price and see history', async ({ page }) => {
  await page.goto('/prices');
  await page.locator('a.row', { hasText: 'Борошно T65' }).click();
  await page.getByLabel('Ціна упаковки, €').fill('0,95');
  await page.getByRole('button', { name: 'Зберегти' }).click();
  await expect(page).toHaveURL(/\/prices\?t=saved/);
  await expect(page.locator('a.row', { hasText: 'Борошно T65' })).toContainText('0,95');
  await page.locator('a.row', { hasText: 'Борошно T65' }).click();
  await expect(page.locator('main')).toContainText('Історія цін');
  await expect(page.locator('main')).toContainText('FARINHA T65 1KG');
});

test('bulk delete: pick, count, confirm, delete', async ({ page }) => {
  // owner 2026-12-13: массовое удаление on «Ціни продуктів»
  for (const name of ['Тест вода', 'Тест банани']) {
    await page.goto('/prices/new');
    await page.getByLabel('Назва українською').fill(name);
    await page.getByLabel('Одиниця').selectOption('g');
    await page.getByLabel(/^Упаковка/).fill('500');
    await page.getByRole('button', { name: 'Зберегти' }).click();
  }
  await page.goto('/prices?q=Тест');
  const btn = page.locator('[data-bulk-btn]');
  await expect(btn).toBeDisabled();
  await page.getByLabel('Вибрати всі').check();
  await expect(btn).toHaveText('Видалити вибрані (2)');
  await page.getByLabel('Вибрати: Тест банани').uncheck();
  await expect(btn).toHaveText('Видалити вибрані (1)');
  await expect(page.getByLabel('Вибрати всі')).not.toBeChecked();
  await page.getByLabel('Вибрати: Тест банани').check();
  await btn.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Так' }).click();
  await expect(page).toHaveURL(/t=deleted/);
  await page.goto('/prices?q=Тест');
  await expect(page.locator('main')).toContainText('Нічого не знайдено');
});

test('unit can be changed on a product', async ({ page }) => {
  await page.goto('/prices');
  await page.locator('a.row', { hasText: 'Борошно T65' }).click();
  await expect(page.getByLabel('Одиниця')).toHaveValue('g');
  await page.getByLabel('Одиниця').selectOption('pcs');
  await page.getByRole('button', { name: 'Зберегти' }).click();
  await expect(page).toHaveURL(/t=saved/);
  await page.locator('a.row', { hasText: 'Борошно T65' }).click();
  await expect(page.getByLabel('Одиниця')).toHaveValue('pcs');
  await page.getByLabel('Одиниця').selectOption('g');
  await page.getByRole('button', { name: 'Зберегти' }).click();
});
