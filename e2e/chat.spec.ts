import { test, expect } from '@playwright/test';
import { incoming, isoIn } from './helpers.ts';

test('generate and send reply', async ({ page }) => {
  await incoming(page, { channel: 'whatsapp', chat: 'wa-sofia', title: 'Sofia Almeida', text: `Olá! Queria um napoleão de 2 kg para ${isoIn(6)} às 15:00, numa caixa` });
  await incoming(page, { channel: 'whatsapp', chat: 'wa-sofia', title: 'Sofia Almeida', text: 'Combinado! Fica 70 € + caixa 4 €', dir: 'out' });
  await page.goto('/chats');
  await page.locator('a.chatrow', { hasText: 'Sofia Almeida' }).click();
  await expect(page.locator('.ai').first()).toContainText('ШІ знайшов домовленість');
  await page.getByRole('button', { name: /Згенерувати відповідь/ }).click();
  await expect(page.locator('#f-text')).toHaveValue(/Olá! Obrigada/);
  await expect(page.locator('.draftuk')).toContainText('Вітаю');
  await page.getByRole('button', { name: 'Надіслати' }).click();
  await expect(page).toHaveURL(/t=queued/);
  await expect.poll(async () => (await page.reload(), await page.locator('.msg.out').last().textContent()), { timeout: 10_000 }).toContain('Olá! Obrigada');
  // the proposal creates the order, linked to the chat
  await page.getByRole('link', { name: 'Створити замовлення' }).first().click();
  await expect(page.getByLabel('Вага, кг')).toHaveValue('2');
  await page.getByRole('button', { name: 'Створити замовлення' }).click();
  await expect(page).toHaveURL(/t=created/);
  await expect(page.locator('main')).toContainText('WhatsApp');
});
