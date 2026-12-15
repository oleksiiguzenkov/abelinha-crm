import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { web } from './webkit.ts';
import { talk } from './chatkit.ts';
import { SPLASH, splashFile, pwaHead } from '../src/web/pwa.ts';
import { installSteps } from '../src/web/ui.ts';
import { serviceWorkerSource } from '../src/web/assets.ts';

const links = (b: string) => [...b.matchAll(/<link rel="apple-touch-startup-image" media="([^"]+)" href="([^"]+)">/g)].map((m) => ({ media: m[1], href: m[2] }));

test('pwa_head_same_on_shell_and_login', async () => {
  const w = await web();
  const out = await web({ login: false });
  const head = pwaHead().s;
  const pages = [(await w.get('/')).body, (await w.get('/more/settings')).body, (await out.get('/login')).body];
  assert.match(pages[2], /<main id="main" class="login">/);
  for (const b of pages) {
    assert.equal(b.split(head).length, 2, 'the whole fragment, once');
    assert.equal(b.match(/<meta name="viewport"/g)?.length, 1);
  }
  assert.match(head, /viewport-fit=cover/);
  assert.match(head, /name="apple-mobile-web-app-capable" content="yes"/);
  assert.doesNotMatch(head, /<script|https?:/);
});

test('splash_links_served_without_session', async () => {
  const w = await web({ login: false });
  const l = links((await w.get('/login')).body);
  assert.equal(l.length, SPLASH.length);
  assert.equal(new Set(l.map((x) => x.media)).size, l.length, 'one image per screen');
  for (const { media, href } of l) {
    assert.match(media, /^screen and \(device-width: \d+px\) and \(device-height: \d+px\) and \(-webkit-device-pixel-ratio: [23]\) and \(orientation: portrait\)$/);
    const r = await w.get(href);
    assert.equal(r.status, 200, href);
    assert.match(String(r.headers['content-type']), /^image\/png/);
  }
});

test('splash_files_match_sizes', () => {
  // the sizes of DR2, in pixels: a size dropped from the list is a blank start on that phone
  const want = ['1320x2868', '1206x2622', '1260x2736', '1398x2034', '2007x2853', '1290x2796', '1179x2556', '1170x2532', '1284x2778', '1125x2436', '1242x2688', '828x1792', '1242x2208', '750x1334'];
  assert.deepEqual(SPLASH.map(([w, h, s]) => `${w * s}x${h * s}`).sort(), [...want].sort());
  for (const [w, h, s] of SPLASH) {
    const b = fs.readFileSync(new URL(`../public/${splashFile(w, h, s)}`, import.meta.url));
    assert.equal(b.subarray(1, 4).toString(), 'PNG');
    assert.deepEqual([b.readUInt32BE(16), b.readUInt32BE(20)], [w * s, h * s], splashFile(w, h, s));
  }
  assert.equal(fs.readdirSync(new URL('../public/splash/', import.meta.url)).length, SPLASH.length, 'no leftover images');
});

// ---------- the real sw.js in a fake worker scope
type Handler = (e: Record<string, unknown>) => void;
function worker(nav: Record<string, unknown>) {
  const on: Record<string, Handler> = {}; const shown: { title: string; body: string }[] = [];
  const self = {
    addEventListener: (t: string, h: Handler) => { on[t] = h; }, clients: {}, skipWaiting() {},
    registration: { showNotification: async (title: string, o: { body: string }) => { shown.push({ title, body: o.body }); } },
  };
  vm.runInNewContext(serviceWorkerSource(), { self, navigator: nav, caches: { match: async () => new Response("kept"), open: async () => ({ put: async () => {} }) }, location: { origin: 'https://crm.test' }, URL, Response, fetch: () => Promise.reject(new Error('offline')) });
  return {
    shown,
    async push(json: unknown) { let p: Promise<unknown> | undefined; on.push({ data: { json: () => json }, waitUntil: (x: Promise<unknown>) => { p = x; } }); assert.ok(p, 'waitUntil'); await p; },
    /** true when the worker answers the request itself */
    takes(url: string, mode = 'no-cors') { let took = false; on.fetch({ request: { url, method: 'GET', mode }, respondWith: (p: Promise<unknown>) => { took = true; Promise.resolve(p).catch(() => {}); }, waitUntil() {} }); return took; },
  };
}

test('sw_push_sets_badge', async () => {
  const calls: string[] = [];
  const w = worker({ setAppBadge: async (n: number) => { calls.push(`set ${n}`); }, clearAppBadge: async () => { calls.push('clear'); } });
  await w.push({ title: 'Ana · Telegram', body: 'Olá', link: '/chats/1', badge: 3 });
  await w.push({ title: 'Медовик видано?', badge: 0 });
  assert.deepEqual(calls, ['set 3', 'clear']);
  assert.deepEqual(w.shown.map((s) => s.title), ['Ana · Telegram', 'Медовик видано?']);
});

test('sw_badge_failure_never_blocks_notification', async () => {
  const bad: Record<string, unknown>[] = [
    {}, // no API
    { setAppBadge: async () => { throw new Error('NotAllowedError'); }, clearAppBadge: async () => { throw new Error('NotAllowedError'); } },
    { setAppBadge: () => { throw new Error('sync'); }, clearAppBadge: () => { throw new Error('sync'); } },
  ];
  for (const nav of bad) for (const badge of [2, 0]) {
    const w = worker(nav);
    await w.push({ title: 'Нове', badge });
    assert.equal(w.shown.length, 1);
  }
  // a payload without a usable number leaves the icon alone
  const calls: unknown[] = [];
  const w = worker({ setAppBadge: async (n: unknown) => { calls.push(n); }, clearAppBadge: async () => { calls.push('clear'); } });
  for (const badge of [undefined, null, '3', -1, 1.5]) await w.push({ title: 'Нове', badge });
  assert.deepEqual(calls, []);
  assert.equal(w.shown.length, 5);
});

test('sw_ignores_splash', () => {
  const w = worker({});
  assert.equal(w.takes('https://crm.test/static/splash/1170x2532.png'), false);
  assert.equal(w.takes('https://crm.test/media/1/2.jpg'), false);
  assert.equal(w.takes('https://crm.test/static/icons/icon-192.png'), true, 'other static files are still kept');
  const shell = /const SHELL = [^\n]+/.exec(serviceWorkerSource())![0];
  assert.doesNotMatch(shell, /splash/);
});

test('unread_endpoint_guarded', async () => {
  const w = await web();
  const a = talk(w.db, 'telegram', [['in', 'Olá'], ['in', 'Bom dia']], { chat: 'a' });
  talk(w.db, 'telegram', [['in', 'Olá']], { chat: 'b' });
  const r = await w.get('/chats/unread');
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body), { n: 2 });
  assert.equal(String(r.headers['cache-control']), 'no-store');
  assert.equal((await w.get('/orders')).body.match(/<span class="badge">2<\/span>/g)?.length, 2, 'the rail and the tab bar show the same number');
  await w.post(`/chats/${a}/read`, {});
  assert.deepEqual(JSON.parse((await w.get('/chats/unread')).body), { n: 1 });
  // no session: no number
  const anon = await w.app.inject({ method: 'GET', url: '/chats/unread' });
  assert.equal(anon.statusCode, 303);
  assert.match(String(anon.headers.location), /^\/login/);
  assert.doesNotMatch(anon.body, /\d/);
  const post = await w.post('/chats/unread', {});
  assert.equal(post.status, 405);
});

test('posted_pages_are_marked', async () => {
  const w = await web();
  assert.doesNotMatch((await w.get('/more/settings')).body, /data-posted/);
  const bad = await w.post('/more/settings', { prepayPct: 'abc' });
  assert.equal(bad.status, 400);
  assert.match(bad.body, /<body data-posted/);
  const login = await w.post('/login', { password: 'wrong-password-1' });
  assert.match(login.body, /<body data-posted/);
});

test('install_steps_shared', async () => {
  const w = await web();
  const steps = installSteps().s;
  for (const t of ['«Поширити»', '«Меню сторінки»', '«На Початковий екран»', '«Відкрити як вебпрограму»', '«Додати»']) assert.ok(steps.includes(t), t);
  const today = (await w.get('/')).body; const settings = (await w.get('/more/settings')).body;
  assert.ok(today.includes(steps)); assert.ok(settings.includes(steps));
  assert.match(today, /<section class="card pad install" data-install-hint[^>]* hidden>/, 'hidden until app.js shows it');
  assert.ok(settings.indexOf('data-push-enable') < settings.indexOf(steps) && settings.indexOf(steps) < settings.indexOf('weeklyNormKg'), 'beside the push button');
});
