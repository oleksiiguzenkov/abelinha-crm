import { test, expect } from '@playwright/test';

test('tabs render', async ({ page }) => {
  await page.goto('/analytics');
  for (const tab of ['Огляд', 'Гроші', 'Торти', 'Клієнти', 'Навантаження']) {
    await page.getByRole('tab', { name: tab }).click();
    await expect(page.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('main')).not.toContainText('NaN');
  }
  for (const p of ['Цей місяць', 'Минулий', '12 місяців']) {
    await page.locator('.seg a', { hasText: p }).click();
    await expect(page.locator('.seg a.on')).toHaveText(p);
  }
  await page.getByRole('tab', { name: 'Огляд' }).click();
  await expect(page.locator('main')).toContainText('Податки не враховано');
  await page.getByRole('tab', { name: 'Гроші' }).click();
  await expect(page.locator('main')).toContainText('Чистий прибуток');
});

// owner 2026-12-16: an empty «Прибуток за годину роботи» and sums cut off at the edge of a phone
test('no empty cards and no cut-off sums on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const tab of ['overview', 'money', 'cakes', 'clients', 'load']) for (const period of ['month', 'year']) {
    await page.goto(`/analytics?tab=${tab}&period=${period}`);
    await expect(page.getByText(/за годину|€\/год/)).toHaveCount(0);
    const bad = await page.evaluate(() => [...document.querySelectorAll('main .card, main .hbars')]
      .filter((el) => !el.textContent!.trim() || (!el.querySelector('.heat') && el.scrollWidth > el.clientWidth + 1)).map((el) => el.outerHTML.slice(0, 120)));
    expect(bad, `${tab} ${period}`).toEqual([]);
    if (period === 'year') await page.screenshot({ path: `.tmp/shots/an-${tab}.png`, fullPage: true });
  }
});
