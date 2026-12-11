import fs from 'node:fs';
import crypto from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';

// The owner's case: a browser that ran an older deploy keeps its service worker and cache. After a deploy
// the new HTML must get the new CSS, and the old cache must go. The "old deploy" is simulated by routing:
// its HTML links app.css under an old hash with the old stylesheet, and its worker carries an old build id.

const hash = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(`public/${f}`)).digest('hex').slice(0, 10);
const CSS = hash('app.css');
const OLD = '0123456789';
// what the previous release looked like: numbered steps and a native file input
const STALE_CSS = 'ol,ul{list-style:decimal outside} input[type=file]{position:static!important;width:auto!important;height:auto!important;clip:auto!important;clip-path:none!important;opacity:1!important;overflow:visible!important}';

const swReady = (page: Page) => page.evaluate(async () => { await navigator.serviceWorker.ready; return !!navigator.serviceWorker.controller || (await new Promise<boolean>((r) => { navigator.serviceWorker.addEventListener('controllerchange', () => r(true)); setTimeout(() => r(false), 5000); })); });

test('a deploy replaces old css held by an old service worker', async ({ page, context }) => {
  // ---- the old deploy
  await context.route('**/*', async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (u.pathname === '/static/app.css' && u.searchParams.get('v') !== CSS) return route.fulfill({ status: 200, contentType: 'text/css', body: STALE_CSS });
    if (u.pathname === '/sw.js') {
      const res = await route.fetch();
      return route.fulfill({ response: res, body: (await res.text()).replace(/const BUILD = "[0-9a-f]+"/, `const BUILD = "${OLD}"`).replace(/app\.css\?v=[0-9a-f]+/, `app.css?v=${OLD}`) });
    }
    // pages (fetched by the page, or by the worker once it controls the page)
    if (req.method() === 'GET' && !u.pathname.startsWith('/static/')) {
      const res = await route.fetch();
      if (!(res.headers()['content-type'] ?? '').includes('text/html')) return route.fulfill({ response: res });
      return route.fulfill({ response: res, body: (await res.text()).replace(/app\.css\?v=[0-9a-f]+/g, `app.css?v=${OLD}`) });
    }
    return route.fallback();
  });
  await page.goto('/receipts/new');
  await swReady(page);
  await page.reload();
  // the old release really is what this browser shows: the native file input is on screen
  await expect(page.locator('link[rel=stylesheet]')).toHaveAttribute('href', `/static/app.css?v=${OLD}`);
  expect((await page.locator('input[type=file]').boundingBox())!.width).toBeGreaterThan(40);
  // and the cache the old worker filled, plus the fixed cache of the first release
  await page.evaluate(async () => { const c = await caches.open('abelinha-v1'); await c.put('/static/app.css', new Response('ol{list-style:decimal}', { headers: { 'content-type': 'text/css' } })); });
  expect(await page.evaluate(() => caches.keys())).toContain(`abelinha-${OLD}`);

  // ---- the new deploy
  await context.unroute('**/*');
  await page.reload();
  await expect(page.locator('link[rel=stylesheet]')).toHaveAttribute('href', `/static/app.css?v=${CSS}`);
  // the native input is visually hidden (1 px, clipped) behind the drop zone
  await expect.poll(async () => (await page.locator('input[type=file]').boundingBox())?.width ?? 0).toBeLessThanOrEqual(1);
  await expect(page.locator('.filedrop .drop')).toBeVisible();
  // order status steps: no "1. Нове 2. …" numbering
  await page.goto('/orders');
  await page.locator('a.ocard').first().click();
  await expect(page.locator('ol.steps')).toBeVisible();
  expect(await page.locator('ol.steps').evaluate((el) => getComputedStyle(el).listStyleType)).toBe('none');
  // the new worker took over and deleted every older cache
  await expect.poll(() => page.evaluate(() => caches.keys()), { timeout: 15000 }).toEqual([expect.stringMatching(/^abelinha-[0-9a-f]{10}$/)]);
  const keys = await page.evaluate(() => caches.keys());
  expect(keys[0]).not.toBe(`abelinha-${OLD}`);
  // reloading again is still the new css (served by the new worker's cache or the network, never the old one)
  await page.goto('/shopping');
  expect(await page.locator('main').evaluate(() => [...document.styleSheets].map((s) => s.href ?? '').filter((h) => h.includes('app.css')))).toEqual([expect.stringContaining(`v=${CSS}`)]);
});
