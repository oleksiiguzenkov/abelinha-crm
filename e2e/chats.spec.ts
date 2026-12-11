import { test, expect } from '@playwright/test';

test('channel dots', async ({ page }) => {
  await page.goto('/chats');
  for (const [name, color] of [['Telegram', 'rgb(43, 123, 185)'], ['WhatsApp', 'rgb(31, 138, 76)'], ['Instagram', 'rgb(193, 53, 132)']]) {
    const tab = page.locator('.seg a', { hasText: name });
    await expect(tab).toBeVisible();
    const dot = tab.locator('.chan i');
    await expect(dot).toHaveCSS('background-color', color);
  }
  const ig = page.locator('a.chatrow', { hasText: 'Ana Ribeiro' });
  await expect(ig).toContainText('Instagram');
});
