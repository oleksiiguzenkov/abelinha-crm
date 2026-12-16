import { test, expect } from '@playwright/test';
import { file, form, jpegOf, reads, size, SMALL } from './photo-kit.ts';

// The main flow on Safari's engine with an iPhone profile. The real camera cannot be proved here.
test('shot, price tag, save', async ({ page }) => {
  const errs: string[] = []; page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto('/prices');
  await expect(page.getByText('Сфотографувати товар')).toBeInViewport();
  await reads(page, { nameUk: 'Вершки айфон', namePt: 'Natas iPhone', unit: 'ml', packQty: 200, packPriceEur: null, unitPriceEur: null });
  await page.locator('form[data-shot=new] input[type=file]').setInputFiles(file(jpegOf(3000, 2000, 6)));
  await expect(page).toHaveURL(/shot=/);
  expect(await size(page, '.shot-top .web-chosen img')).toEqual([1365, 2048]);
  const f = form(page); await expect(f.name).toHaveValue('Вершки айфон'); await expect(f.price).toHaveValue('');
  await reads(page, { kind: 'price_tag', unit: 'ml', packQty: 200, packPriceEur: 0.89, unitPriceEur: 4.45 });
  await page.locator('[data-shot=tag] input').setInputFiles(SMALL);
  await expect(f.price).toHaveValue('0,89');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await f.save.tap(); await expect(page).toHaveURL(/t=added/);
  await page.locator('#pf').setInputFiles(SMALL); await expect(page).toHaveURL(/t=photo_own/); await expect(page.locator('#photo')).toContainText('Своє фото');
  expect(errs).toEqual([]);
});
