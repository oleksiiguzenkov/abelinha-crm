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
