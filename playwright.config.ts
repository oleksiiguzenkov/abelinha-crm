import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  testIgnore: /iphone\.spec\.ts/, // WebKit iPhone run: playwright.iphone.config.ts
  outputDir: '.tmp/test-results',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 30_000,
  reporter: [['line']],
  globalSetup: './e2e/global-setup.ts',
  use: { baseURL: 'http://localhost:3999', storageState: '.tmp/e2e-state.json', locale: 'uk-UA', timezoneId: 'Europe/Lisbon', trace: 'retain-on-failure' },
  projects: [{ name: 'laptop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 860 } } }],
  webServer: { command: 'bash scripts/e2e-server.sh', url: 'http://localhost:3999/healthz', reuseExistingServer: false, timeout: 60_000 },
});
