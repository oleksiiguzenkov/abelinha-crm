import { test, expect } from '@playwright/test';

test('pt names shown', async ({ page }) => {
  await page.goto('/prices');
  const row = page.locator('a.row', { hasText: 'Вершки 35%' });
  await expect(row.locator('.pt')).toHaveText('NATAS 35% UHT 200ML');
  await page.goto('/receipts/new');
  await page.setInputFiles('input[name=file]', { name: 'order.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 online order') });
  await page.getByRole('button', { name: 'Розпізнати' }).click();
  await expect(page).toHaveURL(/\/receipts\/\d+/);
  await expect(page.locator('main')).toContainText('Доставка і збори');
  await expect(page.locator('main')).toContainText('TAXA DE ENTREGA');
  await expect(page.locator('main')).toContainText('NATAS P/ BATER AUCHAN 200ML');
  await page.getByRole('button', { name: 'Оновити ціни' }).click();
  await expect(page).toHaveURL(/t=applied/);
  await page.goto('/shopping?period=week');
  await expect(page.locator('main')).toContainText(/NATAS|MANTEIGA|OVOS|FARINHA/);
});
