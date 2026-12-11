// Service worker: offline read-only shell for pages already seen, and push notifications.
// The server fills in BUILD (a content hash of app.css, app.js and this file) and the versioned URLs,
// so every deploy installs a new worker whose cache name differs, and activate deletes the old caches.
const BUILD = '__BUILD__';
const CACHE = 'abelinha-' + BUILD;
const VERSIONED = ['__VERSIONED__'];
const SHELL = [...VERSIONED, '/static/logo-160.png', '/static/icons/icon-192.png', '/static/cake-placeholder.svg'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
const keep = (r, res) => { if (res.ok && res.type === 'basic') { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(r, copy)); } return res; };
self.addEventListener('fetch', (e) => {
  const r = e.request;
  const url = new URL(r.url);
  if (r.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/media/')) return;
  if (r.mode === 'navigate') {
    // network first; the last good copy of a page is kept only for offline reading
    e.respondWith(fetch(r).then((res) => (res.redirected ? res : keep(r, res)))
      .catch(() => caches.match(r).then((m) => m || new Response('<!doctype html><meta charset="utf-8"><title>Немає інтернету</title><p style="font-family:sans-serif;padding:24px">Немає інтернету. Сторінка ще не збережена.</p>', { headers: { 'content-type': 'text/html; charset=utf-8' } }))));
    return;
  }
  if (!url.pathname.startsWith('/static/')) return;
  if (url.searchParams.has('v')) {
    // a content-hashed URL never changes its bytes: match the exact URL (query included), else the network
    e.respondWith(caches.match(r).then((m) => m || fetch(r).then((res) => keep(r, res))));
    return;
  }
  // unversioned files (photos, icons, fonts): stale-while-revalidate, so a changed file shows on the next view
  e.respondWith(caches.match(r).then((m) => {
    const net = fetch(r).then((res) => keep(r, res));
    if (m) { e.waitUntil(net.catch(() => {})); return m; }
    return net;
  }));
});
self.addEventListener('push', (e) => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'Abelinha CRM' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Abelinha CRM', { body: d.body || '', icon: '/static/icons/icon-192.png', badge: '/static/icons/icon-192.png', data: { link: d.link || '/' } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const link = (e.notification.data && e.notification.data.link) || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((ws) => { for (const w of ws) if ('focus' in w) { w.navigate(link); return w.focus(); } return self.clients.openWindow(link); }));
});
