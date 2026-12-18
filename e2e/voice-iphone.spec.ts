// Абелінья on the iPhone profile (WebKit). WebKit in Playwright has no microphone, so recording cannot start here:
// the pulsing «Говорити» fallback and the typed path must carry the whole dialogue (A44; real-device mic is checked by hand).
import { test, expect } from '@playwright/test';

const ORIGIN = { origin: 'http://localhost:3999' };

test('dialogue on iPhone', async ({ page }) => {
  await page.request.post('/__test/voice', { data: { reset: true, intents: [{ action: 'order_create', cake: 'Медовик', weightKg: 1, relDays: 6, hour: 15 }, { kind: 'answer', client: 'Ірина Айфон' }] }, headers: ORIGIN });
  await page.goto('/');
  const bee = page.getByRole('button', { name: 'Абелінья — голосовий помічник' });
  await expect(bee).toBeVisible();
  const b = await bee.boundingBox(); const tab = await page.locator('.tabbar').boundingBox();
  expect(b!.y + b!.height).toBeLessThanOrEqual(tab!.y);
  await bee.tap();
  const panel = page.getByRole('dialog', { name: 'Абелінья' });
  await expect(panel).toBeVisible();
  const talk = panel.getByRole('button', { name: 'Говорити' });
  await expect(talk).toBeVisible();
  await expect(talk).toHaveClass(/pulse/);
  await panel.getByRole('textbox', { name: 'Написати Абеліньї' }).fill('новий заказ медовик');
  await panel.getByRole('button', { name: 'Надіслати' }).tap();
  await expect(panel.getByText('Для кого замовлення?', { exact: true })).toBeVisible();
  // after her question she tries to listen again: the mic cannot open here, so the button is offered again
  await expect(talk).toBeVisible();
  await panel.getByRole('textbox', { name: 'Написати Абеліньї' }).fill('для Ірини');
  await panel.getByRole('button', { name: 'Надіслати' }).tap();
  const card = panel.getByRole('group', { name: 'Нове замовлення' });
  await expect(card).toContainText('Новий клієнт: Ірина Айфон');
  await card.getByRole('button', { name: 'Підтвердити' }).tap();
  await expect(panel.getByText('Замовлення створено.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: '.tmp/voice-iphone.png' });
});
