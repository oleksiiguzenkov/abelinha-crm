// The bee never covers a page's own buttons (owner 2026-12-18: on her laptop the bee sat on top of the new-order button).
// Laptop and iPhone widths. A control that does not scroll (the «+», a sticky bar, the tab bar) is never under her; a control
// in the scrolling page may pass under her while scrolling, as under any floating button, but is never under her at the end
// of the page, where nothing can move it out.
import { test, expect, type Page } from '@playwright/test';

const SIZES = [{ name: 'laptop', width: 1280, height: 800 }, { name: 'laptop-small', width: 1024, height: 700 }, { name: 'iphone', width: 390, height: 844 }];
const PAGES = ['/', '/orders', '/shopping', '/chats', '/recipes', '/prices', '/clients', '/analytics', '/more'];

/** every visible control of the page itself (not the bee, not her panel) that intersects the bee */
async function covered(page: Page, fixedOnly: boolean): Promise<string[]> {
  return page.evaluate((fixedOnly) => {
    const bee = document.querySelector('[data-bee]') as HTMLElement | null;
    if (!bee || bee.hidden) return ['no bee'];
    const b = bee.getBoundingClientRect();
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll('a.btn, button, .fab, input[type=submit], .sticky-actions a, .tabbar a, .rail a'))) {
      const e = el as HTMLElement;
      if (e.closest('[data-bee], [data-bee-panel]')) continue;
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height || !e.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true })) continue;
      if (fixedOnly) {
        let pinned = false;
        for (let x: HTMLElement | null = e; x && !pinned; x = x.parentElement) pinned = ['fixed', 'sticky'].includes(getComputedStyle(x).position);
        if (!pinned) continue;
      }
      if (r.right <= b.left || r.left >= b.right || r.bottom <= b.top || r.top >= b.bottom) continue;
      out.push(`${e.tagName.toLowerCase()}.${e.className} «${(e.textContent ?? '').trim().slice(0, 30)}» ${Math.round(r.left)},${Math.round(r.top)}`);
    }
    return out;
  }, fixedOnly);
}

for (const s of SIZES) {
  test(`bee covers no button · ${s.name}`, async ({ page }) => {
    await page.setViewportSize({ width: s.width, height: s.height });
    for (const url of PAGES) {
      await page.goto(url);
      await expect(page.locator('[data-bee]')).toBeVisible();
      expect(await covered(page, true), `${url} top`).toEqual([]);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(50);
      expect(await covered(page, false), `${url} end`).toEqual([]);
    }
  });
}
