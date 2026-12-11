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

test('slice sale priced by weight', async ({ page }) => {
  await page.goto('/bakes/new');
  // no slice price anywhere: the price is the cake's €/kg × slice weight
  await expect(page.locator('main')).not.toContainText('Ціна шматочка');
  await expect(page.locator('input[name=slicePrice]')).toHaveCount(0);
  const v = await page.locator('select[name=cakeId] option', { hasText: 'Наполеон класичний' }).getAttribute('value');
  await page.locator('#cake').selectOption(v!);
  await page.getByLabel('Вага торта, кг').fill('3');
  await page.locator('label', { hasText: '250 г' }).click();
  await page.getByLabel('Дата').fill(isoIn(6));
  await page.getByRole('button', { name: 'Створити продаж' }).click();
  await expect(page).toHaveURL(/\/bakes\/\d+/);
  await expect(page.locator('main')).toContainText(/35,00\s€\/кг · шматочок 250 г — 8,75\s€/);
  await page.getByLabel('Клієнт').fill('Weight Buyer');
  await page.getByLabel('Шматочків').fill('3');
  await page.getByRole('button', { name: 'Додати', exact: true }).click();
  // 3 × 250 g × 35 €/kg = 26,25 €
  await expect(page.locator('main')).toContainText(/3 шм\. · 26,25\s€/);
  await page.getByRole('button', { name: /Згенерувати оголошення/ }).click();
  await expect(page.getByLabel('Português')).toHaveValue(/35,00 €\/kg: 250 g — 8,75 €/);
});
