import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config.ts';
// Safari engine with an iPhone profile (owner 2026-12-14: «На айфоне вообще… поиском после пробела не работает»)
export default defineConfig({ ...base, testMatch: /iphone\.spec\.ts/, testIgnore: [], projects: [{ name: 'iphone', use: { ...devices['iPhone 13'] } }] });
