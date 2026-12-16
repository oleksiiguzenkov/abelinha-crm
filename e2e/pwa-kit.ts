// Helpers for the installed-iPhone-app tests. Real iOS cannot run here: the installed app is navigator.standalone,
// and the icon badge is a recorder in place of the system API.
import { devices, expect, type Browser, type BrowserContext, type CDPSession, type Page } from '@playwright/test';

const { defaultBrowserType: _engine, ...IPHONE } = devices['iPhone 13'];
export const ORIGIN = 'http://localhost:3999';

export async function phone(browser: Browser, o: { installed?: boolean; signedIn?: boolean; ua?: string; width?: number; js?: boolean; reducedMotion?: 'reduce'; tells?: boolean } = {}): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    ...IPHONE, baseURL: ORIGIN, locale: 'uk-UA', timezoneId: 'Europe/Lisbon', javaScriptEnabled: o.js ?? true, reducedMotion: o.reducedMotion,
    storageState: o.signedIn === false ? { cookies: [], origins: [] } : '.tmp/e2e-state.json',
    ...(o.ua ? { userAgent: o.ua } : {}), ...(o.width ? { viewport: { width: o.width, height: 664 } } : {}),
  });
  if (!o.tells) await ctx.route('**/installed', (r) => r.fulfill({ status: 204 })); // would hide the card for every later test
  if (o.installed) await ctx.addInitScript(() => { Object.defineProperty(navigator, 'standalone', { value: true, configurable: true }); });
  return { ctx, page: await ctx.newPage() };
}

/** Replaces the badge API with a recorder; 'refuse' rejects like a device without the notification permission. */
export async function recordBadge(ctx: BrowserContext, mode: 'ok' | 'refuse' = 'ok'): Promise<number[]> {
  const calls: number[] = [];
  await ctx.exposeFunction('__badge', (n: number) => { calls.push(n); });
  await ctx.addInitScript((refuse) => {
    const rec = (n: number) => { void (window as unknown as { __badge(n: number): void }).__badge(n); return refuse ? Promise.reject(new DOMException('no', 'NotAllowedError')) : Promise.resolve(); };
    Object.defineProperty(navigator, 'setAppBadge', { value: (n: number) => rec(n), configurable: true });
    Object.defineProperty(navigator, 'clearAppBadge', { value: () => rec(0), configurable: true });
  }, mode === 'refuse');
  return calls;
}

export type Step = [dx: number, dy: number];
type Finger = { x: number; y: number };
export async function at(page: Page, selector: string): Promise<Finger> {
  const b = (await page.locator(selector).first().boundingBox())!;
  return { x: b.x + Math.min(b.width / 2, 60), y: b.y + b.height / 2 };
}
// one touch sequence belongs to one CDP session
const sessions = new WeakMap<Page, CDPSession>();
type TouchType = 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel';
export async function finger(page: Page, type: TouchType, touchPoints: (Finger & { id?: number })[] = []) {
  let s = sessions.get(page);
  if (!s) { s = await page.context().newCDPSession(page); sessions.set(page, s); }
  await s.send('Input.dispatchTouchEvent', { type, touchPoints });
}
/** A real touch through the browser's input pipeline (Chromium). `end: 'hold'` leaves the finger down. */
export async function drag(page: Page, from: Finger, steps: Step[], end: 'touchEnd' | 'touchCancel' | 'hold' = 'touchEnd') {
  await finger(page, 'touchStart', [from]);
  for (const [dx, dy] of steps) await finger(page, 'touchMove', [{ x: from.x + dx, y: from.y + dy }]);
  if (end !== 'hold') await finger(page, end);
}
/** The same gesture as script-made events, for WebKit and for exact distances. */
export async function fakeDrag(page: Page, selector: string, steps: Step[]) {
  await page.locator(selector).first().evaluate((el, moves) => {
    const r = el.getBoundingClientRect(); const x = r.x + 10; const y = r.y + 5;
    const fire = (type: string, dx: number, dy: number, down: boolean) => {
      const e = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(e, 'touches', { value: down ? [{ clientX: x + dx, clientY: y + dy }] : [] });
      el.dispatchEvent(e);
    };
    fire('touchstart', 0, 0, true);
    for (const [dx, dy] of moves) fire('touchmove', dx, dy, true);
    fire('touchend', 0, 0, false);
  }, steps);
}
export const PULL: Step[] = [[0, 15], [0, 60], [0, 110], [0, 160]];

export const mark = (page: Page) => page.evaluate(() => { (window as unknown as { __mark: boolean }).__mark = true; });
const marked = (page: Page) => page.evaluate(() => (window as unknown as { __mark?: boolean }).__mark === true);
/** The page was loaded anew since mark(). */
export async function expectReload(page: Page) {
  await expect.poll(() => marked(page).catch(() => true), { timeout: 8000 }).toBe(false);
  await page.waitForLoadState('load');
}
export async function expectKept(page: Page, ms = 700) { await page.waitForTimeout(ms); expect(await marked(page), 'the page was not reloaded').toBe(true); }
export const note = (page: Page) => page.locator('.ptr [role=status]');
