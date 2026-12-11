import { test, expect } from '@playwright/test';
import { login } from './helpers.ts';

test.describe('auth', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  test('login with device code', async ({ page }) => {
    await page.goto('/orders');
    await expect(page).toHaveURL(/\/login/);
    await page.locator('input[name=password]').fill('wrong password here');
    await page.locator('form button[type=submit]').first().click();
    await expect(page.getByRole('alert')).toContainText(/Невірний пароль/);
    await login(page);
    await expect(page.locator('h1').first()).toBeVisible();
  });
});

test('forms work same-origin', async ({ page }) => {
  await page.goto('/notifications');
  // a real browser form post carries Origin / Sec-Fetch-Site and is accepted
  const btn = page.getByRole('button', { name: 'Прочитати всі' });
  if (await btn.count()) { await btn.click(); await expect(page).toHaveURL(/t=read/); }
  // a cross-site post from another origin is refused
  const r = await page.request.post('/notifications/read-all', { headers: { origin: 'https://evil.example' } });
  expect(r.status()).toBe(403);
  const n = await page.request.post('/notifications/read-all', { headers: { origin: 'null' } });
  expect(n.status()).toBe(403);
});
