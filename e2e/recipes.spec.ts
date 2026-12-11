import { test, expect } from '@playwright/test';

test('edit recipe', async ({ page }) => {
  await page.goto('/recipes');
  await page.locator('a.card', { hasText: 'Наполеон класичний' }).click();
  await expect(page.locator('main')).toContainText('Масло 82%');
  await page.getByRole('link', { name: 'Змінити рецепт' }).click();
  await page.getByLabel('Опис').fill('Листкові коржі, крем дипломат');
  await page.getByRole('button', { name: 'Зберегти рецепт' }).click();
  await expect(page).toHaveURL(/t=saved/);
  await expect(page.locator('main')).toContainText('крем дипломат');
  await expect(page.locator('main')).toContainText('Змінено вручну');
});
