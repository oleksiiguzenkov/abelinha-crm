import { expect, test } from '@playwright/test';

test('recipe amounts stand on the line of their product on a phone', async ({ page }) => {
  await page.goto('/recipes');
  const links = await page.locator('a[href^="/recipes/"]').evaluateAll((a) => a.map((x) => x.getAttribute('href')!).filter((h) => /^\/recipes\/\d+$/.test(h)));
  for (const w of [390, 320]) {
    await page.setViewportSize({ width: w, height: 844 });
    let seen = 0;
    for (const href of links) {
      await page.goto(href);
      const rows = page.locator('ul.shop.amounts > li');
      if (!(await rows.count())) continue;
      seen++;
      const ok = await rows.evaluateAll((lis) => lis.every((li) => {
        const s = li.querySelector('strong')!.getBoundingClientRect(); const n = li.querySelector('.num')!.getBoundingClientRect();
        return n.left >= s.right - 1 && n.right <= innerWidth && n.top < s.bottom && n.bottom > s.top;
      }));
      expect(ok, `${href} at ${w}`).toBe(true);
      break;
    }
    expect(seen).toBe(1);
  }
});
