import { test, expect } from '@playwright/test';
import { isoIn } from './helpers.ts';

test('merge and slice sale', async ({ page }) => {
  // two Napoleon orders from the demo (Maria Santos and one more created here)
  await page.goto('/orders/new');
  await page.locator('label.cakeopt', { hasText: 'Наполеон класичний' }).click();
  await page.getByLabel('Вага, кг').fill('1');
  await page.getByLabel('Дата видачі').fill(isoIn(3));
  await page.getByLabel('Клієнт').fill('Joana Merge');
  await page.getByRole('button', { name: 'Створити замовлення' }).click();
  await expect(page).toHaveURL(/t=created/);

  await page.goto('/orders');
  await page.getByRole('link', { name: 'Обʼєднати' }).first().click();
  await page.locator('a.chip', { hasText: 'Наполеон класичний' }).click();
  // manual first: every active order of the cake is listed, nothing pre-ticked
  await expect(page.locator('label.row', { hasText: 'Joana Merge' }).locator('input')).not.toBeChecked();
  await expect(page.locator('label.row', { hasText: 'Olena Koval' })).toBeVisible();
  await page.locator('label.row', { hasText: 'Joana Merge' }).locator('input').check();
  await page.locator('label.row', { hasText: 'Maria Santos' }).locator('input').check();
  await page.getByRole('radio', { name: 'Шматочками' }).check();
  await page.getByRole('radio', { name: '2', exact: true }).check();
  await page.getByRole('button', { name: 'Порахувати' }).click();
  await expect(page.locator('main')).toContainText('Загальна вага');
  await page.getByRole('button', { name: 'Обʼєднати', exact: true }).click();
  await expect(page).toHaveURL(/\/bakes\/\d+/);
  await expect(page.locator('main')).toContainText('Joana Merge');
  await expect(page.locator('main')).toContainText('Maria Santos');

  // a slice sale with oversell warning
  await page.goto('/orders/new');
  await page.getByRole('link', { name: 'Продаж шматочками' }).click();
  const v = await page.locator('select[name=cakeId] option', { hasText: 'Наполеон класичний' }).getAttribute('value');
  await page.locator('#cake').selectOption(v!);
  await page.getByLabel('Вага торта, кг').fill('2,4');
  await page.getByLabel('Дата').fill(isoIn(5));
  await page.getByRole('button', { name: 'Створити продаж' }).click();
  await expect(page.locator('main')).toContainText('7,00');
  await page.getByLabel('Клієнт').fill('Rita Slice');
  await page.getByLabel('Шматочків').fill('13');
  await page.getByRole('button', { name: 'Додати', exact: true }).click();
  await expect(page.locator('.banner.warn')).toContainText('13 з 12');
  await expect(page.locator('main')).toContainText('Rita Slice');
  await page.getByRole('button', { name: /Згенерувати оголошення/ }).click();
  await expect(page.getByLabel('Português')).toHaveValue(/fatia/);
});
