import { test, expect } from '@playwright/test';
import { incoming, isoIn } from './helpers.ts';

// The Jev gate, messages linked to orders and the incoming translations, in fakes mode (in-process fake Jev server).
test('connections row and key check', async ({ page }) => {
  await page.goto('/more/connections');
  const row = page.locator('#jev');
  await expect(row).toContainText('Jev — «договорились?»');
  await row.getByRole('button', { name: 'Перевірити ключ' }).click();
  await expect(page).toHaveURL(/t=jev_ok/);
  await expect(page.locator('#jev .chip')).toHaveText('працює');
});

test('demo shows gate and translations', async ({ page }) => {
  await incoming(page, { channel: 'whatsapp', chat: 'wa-jev-demo', title: 'Lúcia Demo', text: `Olá! Queria um napoleão de 1,5 kg para ${isoIn(8)} às 11:00` });
  await incoming(page, { channel: 'whatsapp', chat: 'wa-jev-demo', title: 'Lúcia Demo', text: 'Combinado! Fica 52 €', dir: 'out' });
  await page.goto('/chats');
  await page.locator('a.chatrow', { hasText: 'Lúcia Demo' }).click();
  await expect(page.locator('.msg.in .tr').first()).toContainText('Переклад:');
  await expect(page.locator('.ai .conf')).toContainText(/впевненість \d+%/);
  await page.locator('#ai-details summary').click();
  await expect(page.locator('[data-jev-last]')).toContainText('передано OpenAI');
  await expect(page.getByRole('radio', { name: /Як у клієнта \(авто\)/ })).toBeChecked();
});

test('recheck', async ({ page }) => {
  await incoming(page, { channel: 'telegram', chat: 'tg-jev-recheck', title: 'Rita Recheck', text: `Olá! Queria um napoleão de 2 kg para ${isoIn(9)} às 12:00` });
  await incoming(page, { channel: 'telegram', chat: 'tg-jev-recheck', title: 'Rita Recheck', text: 'Perfeito!', dir: 'out' });
  await page.goto('/chats');
  await page.locator('a.chatrow', { hasText: 'Rita Recheck' }).click();
  await expect(page.locator('.ai')).toHaveCount(0);
  await page.locator('#ai-details summary').click();
  await expect(page.locator('[data-jev-last]')).toContainText('OpenAI не питали');
  await page.getByRole('button', { name: 'Перевірити ще раз' }).click();
  await expect(page).toHaveURL(/t=rechecked_found/);
  await expect(page.locator('.ai').first()).toContainText('ШІ знайшов домовленість');
});

test('link and unlink a message', async ({ page }) => {
  await incoming(page, { channel: 'whatsapp', chat: 'wa-jev-link', title: 'Inês Link', text: `Olá! Queria um napoleão de 1 kg para ${isoIn(10)} às 10:00` });
  await incoming(page, { channel: 'whatsapp', chat: 'wa-jev-link', title: 'Inês Link', text: 'Combinado!', dir: 'out' });
  await page.goto('/chats');
  await page.locator('a.chatrow', { hasText: 'Inês Link' }).click();
  await page.getByRole('link', { name: 'Створити замовлення' }).first().click();
  await page.getByRole('button', { name: 'Створити замовлення' }).click();
  await expect(page).toHaveURL(/t=created/);
  const orderUrl = new URL(page.url()).pathname;
  await expect(page.locator('.ordermsgs')).toContainText('Queria um napoleão de 1 kg');
  await page.getByRole('link', { name: 'Відкрити чат' }).last().click();
  await incoming(page, { channel: 'whatsapp', chat: 'wa-jev-link', title: 'Inês Link', text: 'Pode escrever «Parabéns Sofia»?' });
  await page.reload();
  const last = page.locator('.msg.in').last();
  await expect(last).not.toContainText('замовлення #');
  await last.getByRole('button', { name: 'Дії з повідомленням' }).click();
  await page.locator('.menu:popover-open').getByRole('button', { name: 'Привʼязати' }).click();
  await expect(page).toHaveURL(/t=linked/);
  await expect(page.locator('.msg.in').last()).toContainText('замовлення #');
  await page.goto(orderUrl);
  await expect(page.locator('.ordermsgs')).toContainText('Parabéns Sofia');
  await page.goBack();
  await page.locator('.msg.in').last().getByRole('button', { name: 'Дії з повідомленням' }).click();
  await page.locator('.menu:popover-open').getByRole('button', { name: /Відвʼязати/ }).click();
  await expect(page).toHaveURL(/t=unlinked/);
  await expect(page.locator('.msg.in').last()).not.toContainText('замовлення #');
});
