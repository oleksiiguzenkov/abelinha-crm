// The Safari engine with an iPhone profile (playwright.iphone.config.ts). Touches are script-made: WebKit here has no touch input to drive.
import { test, expect } from '@playwright/test';
import { PULL, expectKept, expectReload, fakeDrag, mark, note } from './pwa-kit.ts';

const install = () => { Object.defineProperty(navigator, 'standalone', { value: true, configurable: true }); };

test('install hint', async ({ page }) => {
  await page.goto('/');
  const card = page.locator('[data-install-hint]');
  await expect(card).toBeVisible();
  await expect(card.locator('li').first()).toBeHidden();
  await card.getByText('Як встановити', { exact: true }).tap();
  await expect(card.locator('li').nth(2)).toBeVisible();
  await card.getByRole('button', { name: 'Закрити підказку' }).tap();
  await expect(card).toHaveCount(0);
  await page.reload();
  await expect(page.locator('main h1').first()).toBeVisible();
  await expect(card).toBeHidden();
});

test('pull reloads', async ({ page }) => {
  const errs: string[] = []; page.on('pageerror', (e) => errs.push(String(e)));
  await page.addInitScript(install);
  await page.goto('/'); await mark(page);
  await expect(page.locator('[data-install-hint]')).toBeHidden();
  await fakeDrag(page, '.topbar h1', PULL);
  await expectReload(page);
  expect(errs).toEqual([]);
});

test('pull keeps unsaved text', async ({ page }) => {
  await page.addInitScript(install);
  await page.goto('/orders/new');
  await page.locator('#f-weight').fill('3,5');
  await page.evaluate(() => scrollTo(0, 0)); await mark(page);
  await fakeDrag(page, '.topbar h1', PULL);
  await expect(note(page)).toHaveText(/незбережені зміни/);
  await expectKept(page);
  await expect(page.locator('#f-weight')).toHaveValue('3,5');
});
