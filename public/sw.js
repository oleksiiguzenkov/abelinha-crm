// Service worker: offline read-only copies of pages the signed-in owner has seen, and push notifications.
// The server fills in BUILD (a content hash of app.css, app.js and this file) and the versioned URLs.
// Two caches:
//   STATIC  'abelinha-static-<BUILD>'  the hashed CSS/JS and the shell images of this build; a new build gets a new one.
//   PAGES   'abelinha-pages'           pages kept for offline reading; stable across deploys, wiped on logout.
// On activate the new build copies from older static caches every hashed file a saved page still links,
// so a page shown offline after a deploy keeps the CSS it was rendered with; then the older caches go.
const BUILD = '__BUILD__';
const STATIC = 'abelinha-static-' + BUILD;
const PAGES = 'abelinha-pages';
const VERSIONED = ['__VERSIONED__'];
const SHELL = [...VERSIONED, '/static/logo-160.png', '/static/icons/icon-192.png', '/static/cake-placeholder.svg'];
const HASHED = /\/static\/[\w.-]+\?v=[0-9a-f]+/g;

self.addEventListener('install', (e) => { e.waitUntil(caches.open(STATIC).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });

async function linkedByPages() {
  const pages = await caches.open(PAGES);
  const urls = new Set();
  for (const req of await pages.keys()) {
    const res = await pages.match(req);
    if (res) for (const m of (await res.text()).match(HASHED) || []) urls.add(new URL(m, location.origin).href);
  }
  return urls;
}
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keep = await linkedByPages();
    const current = await caches.open(STATIC);
    for (const name of await caches.keys()) {
      if (name === STATIC || name === PAGES) continue;
      const old = await caches.open(name);
      for (const req of await old.keys()) {
        if (!keep.has(req.url) || (await current.match(req))) continue;
        const res = await old.match(req);
        if (res) await current.put(req, res);
      }
      await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

// logout: the page asks before it posts; Clear-Site-Data on the response is the second line
self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'logout') e.waitUntil(caches.delete(PAGES).then(() => { if (e.ports[0]) e.ports[0].postMessage('ok'); }));
});

const keepIn = (name, r, res) => { if (res.ok && res.type === 'basic') { const copy = res.clone(); caches.open(name).then((c) => c.put(r, copy)); } return res; };
self.addEventListener('fetch', (e) => {
  const r = e.request;
  const url = new URL(r.url);
  if (r.method !== 'GET' || url.origin !== location.origin || /^\/(media|static\/splash|voice|more\/voice)\//.test(url.pathname)) return; // launch images are iOS's own business; Абелинья's answers and voice are never kept
  if (r.mode === 'navigate') {
    // network first; the last good copy of a page is kept only for offline reading.
    // Landing on /login means the session is gone (logout, revoked device, expiry): drop the saved pages.
    e.respondWith(fetch(r).then((res) => {
      if (new URL(res.url || r.url).pathname.startsWith('/login')) { e.waitUntil(caches.delete(PAGES)); return res; }
      return res.redirected ? res : keepIn(PAGES, r, res);
    }).catch(() => caches.match(r, { cacheName: PAGES }).then((m) => m || new Response('<!doctype html><meta charset="utf-8"><title>Немає інтернету</title><p style="font-family:sans-serif;padding:24px">Немає інтернету. Сторінка ще не збережена.</p>', { headers: { 'content-type': 'text/html; charset=utf-8' } }))));
    return;
  }
  if (!url.pathname.startsWith('/static/')) return;
  if (url.searchParams.has('v')) {
    // a content-hashed URL never changes its bytes: match the exact URL (query included), else the network
    e.respondWith(caches.match(r).then((m) => m || fetch(r).then((res) => keepIn(STATIC, r, res))));
    return;
  }
  // unversioned files (photos, icons, fonts): stale-while-revalidate, so a changed file shows on the next view
  e.respondWith(caches.match(r).then((m) => {
    const net = fetch(r).then((res) => keepIn(STATIC, r, res));
    if (m) { e.waitUntil(net.catch(() => {})); return m; }
    return net;
  }));
});
// The number on the app's icon. iOS refuses it without the notification permission: that never gets in the way of the notification.
const setBadge = async (n) => {
  if (!Number.isInteger(n) || n < 0) return;
  try { if ('setAppBadge' in navigator) await (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()); } catch { /* not allowed on this device */ }
};
self.addEventListener('push', (e) => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'Abelinha CRM' }; }
  e.waitUntil(Promise.all([setBadge(d.badge), self.registration.showNotification(d.title || 'Abelinha CRM', { body: d.body || '', icon: '/static/icons/icon-192.png', badge: '/static/icons/icon-192.png', data: { link: d.link || '/' }, ...(d.tag ? { tag: d.tag, renotify: true } : {}) })]));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const link = (e.notification.data && e.notification.data.link) || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((ws) => { for (const w of ws) if ('focus' in w) { w.navigate(link); return w.focus(); } return self.clients.openWindow(link); }));
});
