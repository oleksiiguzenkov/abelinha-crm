import { test, expect } from '@playwright/test';

test('pt names shown', async ({ page }) => {
  await page.goto('/prices');
  const row = page.locator('a.row', { hasText: 'Вершки 35%' });
  await expect(row.locator('.pt')).toHaveText('NATAS 35% UHT 200ML');
  await page.goto('/receipts/new');
  await page.setInputFiles('input[name=file]', { name: 'order.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 online order') });
  await page.getByRole('button', { name: 'Розпізнати' }).click();
  await expect(page).toHaveURL(/\/receipts\/\d+/);
  await expect(page.locator('main')).toContainText('Доставка і збори');
  await expect(page.locator('main')).toContainText('TAXA DE ENTREGA');
  await expect(page.locator('main')).toContainText('NATAS P/ BATER AUCHAN 200ML');
  await page.getByRole('button', { name: 'Оновити ціни' }).click();
  await expect(page).toHaveURL(/t=applied/);
  await page.goto('/shopping?period=week');
  await expect(page.locator('main')).toContainText(/NATAS|MANTEIGA|OVOS|FARINHA/);
});

test('recognising a receipt shows a loader on the button', async ({ page }) => {
  // regression (owner screenshot 2026-12-13): nothing showed that the upload was being processed.
  // While the page is navigating Playwright cannot read it, so the page reports the pressed button's state itself.
  await page.goto('/receipts/new');
  await page.setInputFiles('input[name=file]', { name: 'order.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 online order') });
  await page.route('**/receipts', async (route) => { if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 1500)); await route.continue().catch(() => {}); });
  await page.evaluate(() => document.addEventListener('submit', (e) => setTimeout(() => {
    const b = (e as SubmitEvent).submitter as HTMLElement;
    console.log('BUSY ' + JSON.stringify({ cls: b.className, aria: b.getAttribute('aria-busy'), text: b.textContent, spin: getComputedStyle(b, '::before').animationName }));
  }, 50)));
  const report = page.waitForEvent('console', (m) => m.text().startsWith('BUSY '));
  await page.getByRole('button', { name: 'Розпізнати' }).click();
  const st = JSON.parse((await report).text().slice(5));
  expect(st.cls).toContain('is-busy');
  expect(st.aria).toBe('true');
  expect(st.text).toBe('Розпізнаю чек…');
  expect(st.spin).toBe('btnspin');
  await expect(page).toHaveURL(/\/receipts\/\d+/);
});

test('loader leaves prevented submits alone and clears on back/forward restore', async ({ page }) => {
  // review of fe7d1cc: acceptance row had no check for these two
  await page.goto('/receipts/new');
  const state = await page.evaluate(async () => {
    const f = document.querySelector('form[action="/receipts"]') as HTMLFormElement;
    const b = f.querySelector('button[type=submit]') as HTMLButtonElement;
    const stop = (e: Event) => e.preventDefault();
    document.addEventListener('submit', stop);
    f.requestSubmit(b);
    await new Promise((r) => setTimeout(r, 60));
    const prevented = b.classList.contains('is-busy');
    document.removeEventListener('submit', stop);
    b.classList.add('is-busy'); b.setAttribute('aria-busy', 'true'); b.dataset.idle = 'Розпізнати'; b.textContent = 'Розпізнаю чек…';
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    return { prevented, busyAfter: b.classList.contains('is-busy'), aria: b.getAttribute('aria-busy'), text: b.textContent };
  });
  expect(state.prevented, 'a submit another handler took over gets no loader').toBe(false);
  expect([state.busyAfter, state.aria, state.text]).toEqual([false, null, 'Розпізнати']);
});
