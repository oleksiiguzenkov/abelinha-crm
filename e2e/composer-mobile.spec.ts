import { test, expect } from '@playwright/test';
import { incoming } from './helpers.ts';

// owner 2026-12-14: «оставь только PT EN FR» and «сделай нормальную мобильную верстку в этом месте»
test('reply language chips: auto + PT EN FR, all visible on a phone', async ({ page }) => {
  await incoming(page, { channel: 'whatsapp', chat: 'wa-chips', title: 'Chips Rita', text: 'Olá! Queria um bolo para sábado' });
  for (const width of [320, 360, 390, 430, 767, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/chats');
    await page.locator('a.chatrow', { hasText: 'Chips Rita' }).first().click();
    const radios = page.locator('#f-lang input[type=radio]');
    await expect(radios).toHaveCount(4);
    expect(await radios.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).toEqual(['auto', 'pt', 'en', 'fr']);
    await expect(page.getByRole('radio', { name: /Як у клієнта \(авто\)/ })).toBeChecked();
    const box = (await page.locator('#composer').boundingBox())!;
    for (const chip of await page.locator('#f-lang label > span').all()) {
      const b = (await chip.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(box.x); expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
    }
    for (const btn of await page.locator('#composer .tones .btn:visible').all()) {
      const b = (await btn.boundingBox())!;
      expect(b.x + b.width, `${width}px: a button leaves the card`).toBeLessThanOrEqual(box.x + box.width + 0.5);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});
