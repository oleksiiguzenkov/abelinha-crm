// Draws the iPhone launch images (public/splash/*.png): the logo on cream, one file per size in src/web/pwa.ts.
// Run after changing the logo or the size list, and commit the result: bash scripts/n22.sh npx tsx scripts/splash.ts
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { SPLASH, splashFile } from '../src/web/pwa.ts';

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');
const logo = `data:image/png;base64,${fs.readFileSync(path.join(PUBLIC, 'logo.png')).toString('base64')}`;
fs.rmSync(path.join(PUBLIC, 'splash'), { recursive: true, force: true });
const browser = await chromium.launch();
for (const [width, height, deviceScaleFactor] of SPLASH) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor });
  await page.setContent(`<body style="margin:0;height:100vh;display:grid;place-items:center;background:#FBF6EC"><img src="${logo}" style="width:200px"></body>`);
  await page.locator('img').evaluate((i) => (i as HTMLImageElement).decode());
  await page.screenshot({ path: path.join(PUBLIC, splashFile(width, height, deviceScaleFactor)) });
  await page.close();
}
await browser.close();
