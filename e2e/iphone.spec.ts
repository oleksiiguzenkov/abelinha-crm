import { test, expect } from '@playwright/test';

test('iphone: new product name + space lists Lidl products', async ({ page }) => {
  const errs: string[] = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await page.goto('/more/connections');
  const card = page.locator('#lidl');
  await card.getByText('Для налаштування').click();
  if (await card.getByLabel('Refresh token Lidl Plus').isVisible()) {
    await card.getByLabel('Refresh token Lidl Plus').fill('e2e-refresh-token-0001');
    await card.getByRole('button', { name: /Зберегти/ }).first().click();
  }
  await page.goto('/prices/new');
  const name = page.getByLabel('Назва українською');
  await name.tap();
  await name.pressSequentially('Кориця ');
  await page.waitForTimeout(2500);
  await page.screenshot({ path: '.tmp/shots/iphone-search.png', fullPage: true });
  console.log('ERRS', JSON.stringify(errs));
  console.log('BOX', await page.locator('[data-lidl-find]').innerText());
  await expect(page.getByRole('button', { name: /Kania Canela em Pau/ })).toBeVisible();
});

test('iphone: recipe ingredient name + space lists Lidl products', async ({ page }) => {
  // review 100650 F1: the recipe picker on the Safari engine
  await page.goto('/recipes');
  await page.goto(`${await page.locator('a.card').first().getAttribute('href')}/edit`);
  await page.getByRole('button', { name: 'Додати інгредієнт' }).tap();
  const cb = page.locator('ol.ings > li.ing').last().locator('input[role=combobox]');
  await cb.tap();
  await cb.pressSequentially('кориця ');
  await expect(page.locator('li.pk-lidl', { hasText: 'Kania Canela em Pau' })).toBeVisible();
  // a pause without a space searches too
  await cb.fill('');
  await cb.pressSequentially('дріжджі');
  await expect(page.locator('li.pk-lidl', { hasText: 'Fermento de Padeiro' })).toBeVisible({ timeout: 5000 });
});
