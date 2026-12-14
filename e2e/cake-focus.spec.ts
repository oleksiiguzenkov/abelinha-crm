import { test, expect } from '@playwright/test';

// owner 2026-12-14: «выбранный торт ... не в фокусе внимания. Нужно горизонтально проскролливать до выбранного торта»
test('the chosen cake is scrolled into view in its row', async ({ page }) => {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/orders/new');
    const ids = await page.locator('.cakepick input[name=cakeId]').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    expect(ids.length).toBeGreaterThan(8);
    const last = ids[ids.length - 2];
    await page.goto(`/orders/new?cake=${last}`);
    const card = page.locator('.cakeopt', { has: page.locator(`input[value="${last}"]`) });
    await expect(card.locator('input')).toBeChecked();
    const row = (await page.locator('.cakepick').boundingBox())!; const c = (await card.boundingBox())!;
    expect(c.x, `${width}px: the chosen cake starts inside its row`).toBeGreaterThanOrEqual(row.x - 1);
    expect(c.x + c.width, `${width}px: and ends inside it`).toBeLessThanOrEqual(row.x + row.width + 1);
    expect(await page.evaluate(() => scrollX)).toBe(0);
  }
});
