import { test, expect } from '@playwright/test';

// Every button and link on the main screens leads somewhere or does something.
test('no dead buttons', async ({ page }) => {
  const pages = ['/', '/chats', '/orders', '/orders/new', '/shopping', '/more', '/recipes', '/prices', '/receipts', '/analytics', '/more/settings', '/more/connections', '/bakes/merge', '/clients', '/notifications'];
  const bad: string[] = [];
  for (const url of pages) {
    await page.goto(url);
    const dead = await page.evaluate(() => {
      const out: string[] = [];
      for (const a of document.querySelectorAll('a')) { const h = a.getAttribute('href'); if (!h || h === '#' || h.startsWith('javascript:')) out.push(`a:${a.textContent?.trim()}`); }
      for (const b of document.querySelectorAll('button')) {
        const t = b.getAttribute('type') || 'submit';
        const ok = (t === 'submit' && b.form) || b.hasAttribute('data-push-enable') || b.closest('dialog') || b.hasAttribute('popovertarget') || b.hasAttribute('commandfor') || b.hasAttribute('data-action') || b.onclick
          // the order form's product rows: clicked in order-extras.spec.ts
          || b.hasAttribute('data-add-row') || b.hasAttribute('data-new-product');
        if (!ok) out.push(`button:${b.textContent?.trim()}`);
      }
      return out;
    });
    bad.push(...dead.map((d) => `${url} ${d}`));
    // every internal link answers without a server error
    const hrefs = await page.evaluate(() => [...new Set([...document.querySelectorAll('main a[href^="/"]')].map((a) => a.getAttribute('href')!))].slice(0, 40));
    for (const h of hrefs) {
      if (/\.csv|\/export|\/media\//.test(h)) continue;
      const r = await page.request.get(h, { maxRedirects: 0 });
      if (r.status() >= 400 && r.status() !== 410) bad.push(`${url} → ${h} ${r.status()}`);
    }
  }
  expect(bad).toEqual([]);
});
