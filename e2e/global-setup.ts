import { chromium, type FullConfig } from '@playwright/test';
import { login } from './helpers.ts';

export default async function globalSetup(config: FullConfig) {
  const base = config.projects[0].use.baseURL!;
  const browser = await chromium.launch();
  const page = await browser.newPage({ baseURL: base, locale: 'uk-UA', timezoneId: 'Europe/Lisbon' });
  await login(page);
  await page.context().storageState({ path: '.tmp/e2e-state.json' });
  await browser.close();
}
