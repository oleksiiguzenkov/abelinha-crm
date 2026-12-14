import { test, expect } from '@playwright/test';
import { incoming } from './helpers.ts';

// owner 2026-12-14: «добавь в чаты возможность скрыть чат» — straight from the list, on a phone too
test('hide a chat from the list and bring it back', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await incoming(page, { channel: 'telegram', chat: 'tg-hide-me', title: 'Канал Новини', text: 'реклама' });
  await page.goto('/chats?channel=telegram');
  await page.getByRole('button', { name: 'Приховати чат «Канал Новини»' }).click();
  await expect(page).toHaveURL(/\/chats\?channel=telegram/);
  await expect(page.locator('a.chatrow', { hasText: 'Канал Новини' })).toHaveCount(0);
  await page.goto('/chats?hidden=1');
  await page.getByRole('button', { name: 'Показати чат «Канал Новини»' }).click();
  await page.goto('/chats');
  await expect(page.locator('a.chatrow', { hasText: 'Канал Новини' })).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: '.tmp/chats-hide-390.png' });
});
