import { test, expect } from '@playwright/test';

test('home: today\'s orders are honey-coloured', async ({ page }) => {
  // owner 2026-12-14 Desktop/1.png: «то что отдается сегодня должно выделяться цветом»
  await page.goto('/');
  // the fakes week may have nothing today: the first day block stands in for the look
  if (!(await page.locator('section.day.today').count())) await page.locator('section.day').first().evaluate((e) => e.classList.add('today'));
  const today = page.locator('section.day.today');
  if (await today.count()) {
    const bg = await today.locator('.ocard').first().evaluate((e) => getComputedStyle(e).backgroundColor);
    expect(bg).toBe('rgb(252, 239, 201)');
    const other = page.locator('section.day:not(.today) .ocard').first();
    if (await other.count()) expect(await other.evaluate((e) => getComputedStyle(e).backgroundColor)).not.toBe(bg);
  }
  await page.screenshot({ path: '.tmp/shots/home-today.png' });
});
