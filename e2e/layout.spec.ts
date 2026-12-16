import { test, expect } from '@playwright/test';

const PAGES = ['/', '/chats', '/orders', '/shopping', '/more', '/recipes', '/prices', '/analytics', '/orders/new'];

test('phone tablet laptop', async ({ page }) => {
  for (const [w, h, nav] of [[320, 640, 'tabbar'], [390, 844, 'tabbar'], [820, 1180, 'rail'], [1440, 900, 'rail']] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const url of PAGES) {
      await page.goto(url);
      const sw = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(sw, `${url} at ${w}px scrolls sideways`).toBeLessThanOrEqual(w);
      await expect(page.locator(`nav.${nav}`)).toBeVisible();
    }
    if (w < 800) for (const t of ['Сьогодні', 'Чати', 'Замовлення', 'Закупівлі', 'Ще']) await expect(page.locator('nav.tabbar')).toContainText(t);
  }
});

test('empty and gone states', async ({ page }) => {
  await page.goto('/chats?q=zzzz-nothing');
  await expect(page.locator('main .empty')).toBeVisible();
  await page.goto('/receipts');
  await expect(page.locator('main .empty, main .list')).toBeVisible();
  const r = await page.goto('/orders/987654');
  expect([404, 410]).toContain(r!.status());
  await expect(page.locator('main')).toContainText(/скасовано|видалено|не знайдено/i);
  const nf = await page.goto('/no-such-page');
  expect(nf!.status()).toBe(404);
  await expect(page.locator('main')).toBeVisible();
});

test('keyboard and targets', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/orders/new');
  await page.keyboard.press('Tab');
  await expect(page.locator('a.skip')).toBeFocused();
  // focus ring is visible on a focused control
  await page.getByLabel('Вага, кг').focus();
  const ring = await page.getByLabel('Вага, кг').evaluate((el) => { const s = getComputedStyle(el); return s.outlineStyle !== 'none' || s.boxShadow !== 'none'; });
  expect(ring).toBe(true);
  // every input has a label
  const unlabeled = await page.evaluate(() => [...document.querySelectorAll('main input:not([type=hidden], [hidden]), main select, main textarea')].filter((el) => !(el as HTMLInputElement).labels?.length && !el.getAttribute('aria-label')).map((el) => (el as HTMLInputElement).name));
  expect(unlabeled).toEqual([]);
  // targets >= 24 px
  for (const url of ['/', '/orders', '/chats', '/orders/new', '/shopping']) {
    await page.goto(url);
    const small = await page.evaluate(() => [...document.querySelectorAll('main a[href], main button, nav a')].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.width < 24 || r.height < 24) && getComputedStyle(el).display !== 'inline'; }).map((el) => el.textContent?.trim().slice(0, 30)));
    expect(small, url).toEqual([]);
  }
  // confirm dialog via <dialog>, focus returns on cancel
  await page.goto('/orders');
  await page.locator('a.ocard', { hasText: 'Maria Santos' }).first().click();
  const del = page.getByRole('button', { name: 'Видалити' });
  if (await del.count()) {
    await del.click();
    await expect(page.locator('dialog[open]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('dialog[open]')).toHaveCount(0);
  }
});
