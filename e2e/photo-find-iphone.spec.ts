import { test, expect } from '@playwright/test';
import { SMALL, cards, form, images, keyOff, keyOn, reads, spent } from './photo-kit.ts';

// Found pictures on Safari's engine with an iPhone profile. A locked phone and the real camera cannot be proved here.
test('find, take, give back, save', async ({ page }) => {
  const errs: string[] = []; page.on('pageerror', (e) => errs.push(String(e))); await keyOn(page); await images(page, { delayMs: 600 });
  await reads(page, { nameUk: 'Розпушувач айфон', namePt: 'Royal', unit: 'g', packQty: 113, packPriceEur: 2.34, unitPriceEur: null, store: 'Continente' });
  await page.goto('/prices/new'); await page.locator('form[data-shot=new] input[type=file]').setInputFiles(SMALL); await expect(page).toHaveURL(/shot=/); const was = await spent(page);
  await page.getByRole('button', { name: 'Знайти фото в інтернеті' }).tap(); await expect(page.locator('[data-find-say]')).toContainText('Шукаю');
  // the page goes away in the middle: the result is there after the return, without a second search
  await page.reload(); await expect(cards(page)).toHaveCount(12); expect(await spent(page)).toBe(was + 1);
  expect(await cards(page).evaluateAll((l) => l.filter((e) => Math.abs(e.getBoundingClientRect().top - l[0].getBoundingClientRect().top) < 2).length)).toBe(2);
  await cards(page).nth(5).tap(); const back = page.getByRole('button', { name: 'Повернути моє фото' }); await expect(back).toBeInViewport(); await back.tap(); await expect(page.locator('input[name=photo_pick]')).toHaveValue('');
  await cards(page).nth(5).tap(); await expect(back).toBeVisible(); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); await page.screenshot({ path: 'test-results/design/find-iphone-390.png', fullPage: true });
  const f = form(page); await expect(f.price).toHaveValue('2,34'); await f.save.tap(); await expect(page).toHaveURL(/t=added/); await expect(page.locator('#photo')).toContainText('Своє фото'); expect(errs).toEqual([]); await keyOff(page);
});

test('the taken picture is gone at save', async ({ page }) => {
  await keyOn(page); await images(page, {}); await reads(page, { nameUk: 'Розпушувач зниклий', namePt: 'Fermento Zniklo', unit: 'g', packQty: 113, packPriceEur: 2.34, unitPriceEur: null, store: 'Continente' });
  await page.goto('/prices/new'); await page.locator('form[data-shot=new] input[type=file]').setInputFiles(SMALL); await expect(page).toHaveURL(/shot=/); await page.getByRole('button', { name: 'Знайти фото в інтернеті' }).tap(); await cards(page).nth(0).tap(); await expect(page.getByRole('button', { name: 'Повернути моє фото' })).toBeVisible();
  await page.locator('input[name=photo_pick]').evaluate((e: HTMLInputElement) => { e.value = 'web-00000000-0000-0000-0000-000000000000.png'; });
  await form(page).save.tap(); await expect(page).toHaveURL(/t=added_my_photo/); await expect(page.locator('body')).toContainText('тому збережено ваш знімок'); await expect(page.locator('#photo')).toContainText('Своє фото'); await keyOff(page);
});
