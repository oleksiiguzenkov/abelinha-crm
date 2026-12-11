import { test, expect } from '@playwright/test';

test('push button present', async ({ page }) => {
  await page.goto('/more/settings');
  const b = page.locator('[data-push-enable]');
  await expect(b).toBeVisible();
  await expect(b).toHaveText(/Увімкнути сповіщення/);
  // no permission prompt without a tap
  expect(await page.evaluate(() => Notification.permission)).not.toBe('granted');
});

test('change prepay percent', async ({ page }) => {
  await page.goto('/more/settings');
  await page.getByLabel('Передоплата, %').fill('40');
  await page.getByRole('button', { name: 'Зберегти' }).first().click();
  await expect(page).toHaveURL(/t=saved/);
  await expect(page.getByLabel('Передоплата, %')).toHaveValue('40');
  await page.goto('/orders/new');
  await page.locator('label.cakeopt', { hasText: 'Наполеон класичний' }).click();
  await page.getByLabel('Вага, кг').fill('1');
  await page.getByRole('button', { name: 'Порахувати' }).click();
  await expect(page.locator('.quote')).toContainText('40%');
  await page.goto('/more/settings');
  await page.getByLabel('Передоплата, %').fill('50');
  await page.getByRole('button', { name: 'Зберегти' }).first().click();
});
