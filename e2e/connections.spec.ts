import { test, expect } from '@playwright/test';

// owner 2026-12-14: the three channel cards fill the whole row, and the WhatsApp QR stays inside its card
test('channel cards fill the row, QR fits its card', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/more/connections');
  const grid = page.locator('.grid-cards.conn');
  const g = (await grid.boundingBox())!;
  const boxes = await Promise.all(['#telegram', '#whatsapp', '#instagram'].map(async (s) => (await page.locator(s).boundingBox())!));
  expect(boxes[0].y).toBe(boxes[2].y);
  expect(Math.abs(boxes[0].width - boxes[2].width)).toBeLessThan(2);
  expect(boxes[2].x + boxes[2].width).toBeGreaterThan(g.x + g.width - 2);
  // the server renders a 240px QR svg; put one in the narrowest layout the card gets
  await page.setViewportSize({ width: 800, height: 900 });
  await page.locator('#whatsapp').evaluate((card) => {
    const d = document.createElement('div'); d.className = 'qr';
    d.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
    card.append(d);
  });
  const card = (await page.locator('#whatsapp').boundingBox())!;
  const qr = (await page.locator('#whatsapp .qr').boundingBox())!;
  expect(qr.x + qr.width).toBeLessThanOrEqual(card.x + card.width);
  // centred in its card
  expect(Math.abs((qr.x + qr.width / 2) - (card.x + card.width / 2))).toBeLessThan(2);
  // every channel card's buttons have the same shape: full card width
  for (const id of ['#telegram', '#whatsapp', '#instagram']) {
    const inner = await page.locator(id).evaluate((el) => { const cs = getComputedStyle(el); return el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight); });
    for (const b of await page.locator(`${id} .btn`).all()) expect(Math.abs((await b.boundingBox())!.width - inner)).toBeLessThan(2);
  }
  await page.screenshot({ path: '.tmp/connections-800.png', fullPage: false });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: '.tmp/connections-1280.png', fullPage: false });
});
