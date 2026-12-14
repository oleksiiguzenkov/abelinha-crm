import { test, expect } from '@playwright/test';
import { incoming } from './helpers.ts';

// owner 2026-12-14: «Ответ ушел, а тут на экране его нет» — an open chat shows new messages by itself
test('open chat updates by itself, never while typing', async ({ page }) => {
  await incoming(page, { channel: 'telegram', chat: 'tg-live', title: 'Live Rita', text: 'Olá!' });
  await page.goto('/chats');
  await page.locator('a.chatrow', { hasText: 'Live Rita' }).click();
  await expect(page.locator('.msg').last()).toContainText('Olá!');
  // a reply sent from the phone appears without a reload by hand
  await incoming(page, { channel: 'telegram', chat: 'tg-live', title: 'Live Rita', text: 'Respondi do telemóvel', dir: 'out' });
  await expect(page.locator('.msg.out').last()).toContainText('Respondi do telemóvel', { timeout: 12_000 });
  // while typing: no reload (the text stays), a «Нові повідомлення» link instead
  await page.locator('#f-text').fill('rascunho');
  await incoming(page, { channel: 'telegram', chat: 'tg-live', title: 'Live Rita', text: 'Mais uma coisa' });
  await expect(page.locator('.livenote')).toBeVisible({ timeout: 12_000 });
  await expect(page.locator('#f-text')).toHaveValue('rascunho');
  await page.locator('.livenote').click();
  await expect(page.locator('.msg.in').last()).toContainText('Mais uma coisa');
});
