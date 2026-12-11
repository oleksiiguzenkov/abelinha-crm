import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';

export const PASSWORD = 'abelinha-test-password';
export const SELF = path.resolve('.tmp/e2e/fake-self.txt');

export function lastCode(): string {
  const lines = fs.readFileSync(SELF, 'utf8').trim().split('\n');
  return /(\d{6})/.exec(lines[lines.length - 1])![1];
}

/** Real login: password, then the 6-digit code the fake Telegram «Saved Messages» received. */
const lineCount = () => (fs.existsSync(SELF) ? fs.readFileSync(SELF, 'utf8').trim().split('\n').filter(Boolean).length : 0);

export async function login(page: Page) {
  const before = lineCount();
  await page.goto('/login');
  await page.locator('input[name=password]').fill(PASSWORD);
  await page.locator('form button[type=submit]').first().click();
  await expect(page).toHaveURL(/\/login\/code/);
  await expect.poll(lineCount).toBeGreaterThan(before);
  await page.locator('input[name=code]').fill(lastCode());
  await page.locator('input[name=code]').press('Enter');
  await expect(page).toHaveURL(/\/$/);
}

/** Simulate an incoming chat message (fake channel) and run one background pass. */
export async function incoming(page: Page, m: { channel: string; chat: string; title: string; text: string; dir?: 'in' | 'out' }) {
  const r = await page.request.post('/__test/ingest', { data: m, headers: { origin: 'http://localhost:3999' } });
  expect(r.ok()).toBeTruthy();
}

export function isoIn(days: number): string {
  const d = new Date(Date.now() + days * 86400_000);
  return d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Lisbon' });
}
