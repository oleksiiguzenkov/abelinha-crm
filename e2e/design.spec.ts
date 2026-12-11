import { test, expect } from '@playwright/test';

// Screenshots for the design review against DESIGN.md (kept under .tmp, gitignored).
const SHOTS: [string, string][] = [['today', '/'], ['orders', '/orders'], ['new-order', '/orders/new'], ['chats', '/chats']];

test('screenshots', async ({ page }) => {
  for (const [w, h, tag] of [[390, 844, 'phone'], [1180, 820, 'tablet']] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const [name, url] of SHOTS) {
      await page.goto(url);
      await page.evaluate(() => document.fonts.ready);
      const buf = await page.screenshot({ path: `.tmp/shots/${tag}-${name}.png`, fullPage: false });
      expect(buf.length).toBeGreaterThan(5000);
    }
  }
});
