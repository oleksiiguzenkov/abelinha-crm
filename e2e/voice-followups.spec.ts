// Follow-ups of 2026-12-18 in a real browser: paid-only library voices are refused with a plain message (A11, A12, A14),
// and the client page names the client's language (A19, A22).
import fs from 'node:fs';
import { test, expect, type Page } from '@playwright/test';

const ORIGIN = { origin: 'http://localhost:3999' };
const DESIGN = 'test-results/design';
async function eleven(page: Page, x: { freePlan?: boolean; premade?: boolean }) {
  const r = await page.request.post('/__test/voice', { data: { eleven: x }, headers: ORIGIN });
  expect(r.ok()).toBeTruthy();
}

test('paid voice warned', async ({ page }) => {
  fs.mkdirSync(DESIGN, { recursive: true });
  await eleven(page, { freePlan: true, premade: true });
  try {
    await page.goto('/more/settings#voice');
    const box = page.locator('#voice');
    const before = (await box.locator('p', { hasText: 'Голос:' }).innerText()).trim();
    await box.getByRole('button', { name: 'Підібрати голос' }).click();
    await expect(page.locator('#voice-library-note')).toHaveText('Голоси з бібліотеки ElevenLabs працюють лише на платному тарифі.');
    const items = page.locator('#voice li');
    await expect(items.first()).toContainText('Jessica');
    await expect(items.first()).toContainText('Стандартний голос');
    await expect(page.locator('#voice li', { hasText: 'Софія' })).toContainText('лише платний тариф');
    // a library voice on the free plan: refused, said plainly, nothing saved
    await page.locator('#voice li', { hasText: 'Софія' }).getByRole('button', { name: 'Обрати' }).click();
    await expect(page.locator('.toast')).toContainText('працює лише на платному тарифі — його не збережено');
    await page.screenshot({ path: `${DESIGN}/voice-paid-1280.png`, fullPage: false });
    await page.goto('/more/settings#voice');
    expect((await page.locator('#voice p', { hasText: 'Голос:' }).innerText()).trim()).toBe(before);
    // a premade voice works
    await page.locator('#voice li', { hasText: 'Jessica' }).getByRole('button', { name: 'Обрати' }).click();
    await expect(page.locator('.toast')).toContainText('Голос обрано');
    await expect(page.locator('#voice p', { hasText: 'Голос:' })).toContainText('Jessica');
    await expect(page.locator('#voice-silent')).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/more/settings#voice');
    await page.locator('#voice').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${DESIGN}/voice-paid-390.png`, fullPage: false });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  } finally {
    await eleven(page, { freePlan: false, premade: false });
  }
});

test('client language shown', async ({ page }) => {
  const ingest = (text: string) => page.request.post('/__test/ingest', { data: { channel: 'telegram', chat: 'tg-e2e-lang', title: 'Мира Мова', text, client: true }, headers: ORIGIN });
  expect((await ingest('Добрый день, хотела бы торт на субботу')).ok()).toBeTruthy();
  await page.goto('/clients');
  await page.getByRole('link', { name: /Мира Мова/ }).click();
  const lang = page.locator('.stat', { hasText: 'Мова' }).locator('strong');
  await expect(lang).toHaveText('російська');
  expect((await ingest('Olá, queria um bolo para sábado')).ok()).toBeTruthy();
  await page.reload();
  await expect(lang).toHaveText('португальська');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: `${DESIGN}/client-lang-390.png`, fullPage: false });
  // the chat's «авто» hint follows it too
  await page.getByRole('link', { name: /Мира Мова/ }).first().click();
  await expect(page.locator('#f-lang')).toContainText('PT');
});
