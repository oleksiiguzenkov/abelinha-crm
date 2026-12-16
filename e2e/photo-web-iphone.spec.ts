import { test, expect, type Page } from '@playwright/test';
import { SMALL, TIN, ROYAL, finds, form, found, offers, reads, row } from './photo-kit.ts';

// The found product on Safari's engine with an iPhone profile. A locked phone and the real camera cannot be proved here.
async function take(page: Page, what: Parameters<typeof finds>[1]) { await reads(page, TIN); await finds(page, what); await page.goto('/prices/new'); await page.locator('form[data-shot=new] input[type=file]').setInputFiles(SMALL); await expect(page).toHaveURL(/shot=/); }

test('shot, offer, save', async ({ page }) => {
  const errs: string[] = []; page.on('pageerror', (e) => errs.push(String(e))); const f = form(page); const pick = page.locator('input[name=photo_pick]');
  await take(page, { ...offers(ROYAL), delayMs: 500 }); await expect(page.locator('[data-web-say]')).toContainText('Шукаю цей товар в інтернеті…'); await expect(found(page)).toBeVisible();
  await row(page, '80 г · 1,89 €').tap(); await expect(f.price).toHaveValue('1,89');
  await page.getByRole('button', { name: 'Взяти фото з магазину' }).tap(); const a = await pick.inputValue(); expect(a).not.toBe('');
  // another size: the taken photo follows
  await row(page, '113 г · 2,34 €').tap(); await expect(f.unit).toHaveValue('g'); await expect(f.pack).toHaveValue('113'); await expect(f.price).toHaveValue('2,34'); await expect(f.store).toHaveValue('Continente'); await expect(pick).not.toHaveValue(a);
  // a validation error keeps it
  await f.name.fill(''); await f.save.tap(); await expect(page.locator('.errsum')).toBeVisible(); await expect(page.getByRole('button', { name: 'Повернути моє фото' })).toBeVisible(); await expect(f.price).toHaveValue('2,34');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); await page.screenshot({ path: 'test-results/design/web-iphone-390.png', fullPage: true });
  await f.name.fill('Розпушувач айфон'); await f.save.tap(); await expect(page).toHaveURL(/t=added/); await expect(page.locator('#photo')).toContainText('Своє фото');
  expect(await page.locator('#photo img.thumb.prod').evaluate((e: HTMLImageElement) => e.decode().then(() => e.naturalWidth))).toBe(1); expect(errs).toEqual([]);
});

test('another size typed, then save; listed product with a photo price', async ({ page }) => {
  const f = form(page); await take(page, offers(ROYAL)); await row(page, '113 г · 2,34 €').tap(); await expect(f.price).toHaveValue('2,34');
  await f.pack.fill('226'); await f.save.tap(); const say = page.locator('[data-web-say]'); await expect(say).toContainText('Ще не збережено'); await expect(page).toHaveURL(/shot=/); await expect(page.locator('[data-web-offers] legend')).toBeInViewport();
  // deleted on purpose: an error page does not bring it back
  await row(page, '226 г · 4,39 €').tap(); await expect(f.price).toHaveValue('4,39'); await f.price.fill(''); await f.name.fill(''); await f.save.tap(); await expect(page.locator('.errsum')).toBeVisible(); await expect(found(page)).toBeVisible(); await page.waitForTimeout(700); await expect(f.price).toHaveValue('');
  await f.price.fill('2,19'); await f.name.fill('Айфон із ціною'); await f.save.tap(); await expect(page).toHaveURL(/t=added/);
  await reads(page, { ...TIN, nameUk: 'Айфон із ціною', packPriceEur: 2.49 }); await finds(page, offers(ROYAL.filter((r) => r[0] === 226))); await page.goto('/prices/new'); await page.locator('form[data-shot=new] input[type=file]').setInputFiles(SMALL);
  await page.getByRole('link', { name: 'Так, оновити ціну' }).tap(); await page.getByRole('button', { name: 'Взяти фото з магазину' }).tap(); await expect(f.price).toHaveValue('2,49'); await expect(page.locator('[data-web-offers] label')).toHaveCount(0);
  await f.save.tap(); await expect(page).toHaveURL(/t=saved/);
});

test('refresh rules', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true });
    sessionStorage.setItem('app-told', '1'); // already reported: the server would remember it and hide the install hint from pwa-iphone.spec.ts
  });
  const pull = () => page.evaluate(() => {
    scrollTo(0, 0); const t = document.querySelector('h1')!; const at = (y: number) => ({ clientX: 100, clientY: y, identifier: 1, target: t });
    const go = (type: string, y: number) => { const e = new Event(type, { bubbles: true }); Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : [at(y)] }); t.dispatchEvent(e); };
    go('touchstart', 50); go('touchmove', 100); go('touchmove', 300); go('touchend', 300);
  });
  // the list and the name from the internet arrived and nothing was chosen: nothing to lose, the reload shows the same
  await take(page, offers(ROYAL)); await expect(found(page)).toBeVisible(); await expect(form(page).name).toHaveValue('Розпушувач тіста Royal'); await Promise.all([page.waitForEvent('load'), pull()]); await expect(page.locator('[data-web-offers] label')).toHaveCount(6);
  await row(page, '113 г · 2,34 €').tap(); await expect(form(page).price).toHaveValue('2,34'); await pull(); await expect(page.locator('.ptr')).toContainText('є незбережені зміни');
});
