import { test, expect } from '@playwright/test';
import { isoIn } from './helpers.ts';

test('manual order end to end', async ({ page }) => {
  await page.goto('/orders/new');
  await page.locator('label.cakeopt', { hasText: 'Наполеон класичний' }).click();
  await page.getByLabel('Вага, кг').fill('1,5');
  await page.getByLabel('Дата видачі').fill(isoIn(4));
  await expect(page.getByLabel('Час', { exact: true })).toHaveCount(0); // orders have a date only (2026-12-18)
  await page.getByLabel('Клієнт').fill('Sofia Almeida');
  await page.getByLabel('Упаковка, €').fill('4');
  await expect(page.locator('.quote')).toContainText('Що купити');
  await expect(page.locator('.quote')).toContainText('Масло 82%');
  await page.getByRole('button', { name: 'Створити замовлення' }).click();
  await expect(page).toHaveURL(/\/orders\/\d+\?t=created/);
  await expect(page.locator('.toast')).toContainText('Замовлення створено');
  await expect(page.locator('main')).toContainText('1,5');
  await expect(page.locator('main')).toContainText('Sofia Almeida');
  await page.reload();
  await expect(page.locator('main')).toContainText('Собівартість');
});

test('form errors', async ({ page }) => {
  await page.goto('/orders/new');
  await page.getByRole('button', { name: 'Створити замовлення' }).click();
  const sum = page.locator('.errsum');
  await expect(sum).toBeVisible();
  await expect(sum).toBeFocused();
  await expect(page).toHaveTitle(/^Помилка/);
  await expect(sum).toContainText(/торт/i);
});

test('close with real weight', async ({ page }) => {
  await page.goto('/orders');
  await page.locator('a.ocard', { hasText: 'Olena Koval' }).first().click();
  const url = page.url();
  await page.getByRole('link', { name: 'Закрити' }).click();
  await page.getByLabel('Реальна вага, кг').fill('1,62');
  await page.getByRole('radio', { name: /Готівка/ }).check();
  await page.locator('#close-dlg').getByRole('button', { name: 'Закрити', exact: true }).click();
  await expect(page).toHaveURL(/t=closed/);
  await expect(page.locator('main')).toContainText('1,62');
  await expect(page.locator('main')).toContainText('Остаточна ціна');
  expect(page.url()).toContain(url.split('?')[0]);
});
