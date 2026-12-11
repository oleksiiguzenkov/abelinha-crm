// Service worker: offline read-only shell for pages already seen, and push notifications.
const CACHE = 'abelinha-v1';
const SHELL = ['/static/app.css', '/static/app.js', '/static/logo-160.png', '/static/icons/icon-192.png', '/static/cake-placeholder.svg'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== location.origin || r.url.includes('/media/')) return;
  if (r.mode === 'navigate') {
    // network first; the last good copy of a page is kept only for offline reading
    e.respondWith(fetch(r).then((res) => { if (res.ok && res.type === 'basic' && !res.redirected) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(r, copy)); } return res; })
      .catch(() => caches.match(r).then((m) => m || new Response('<!doctype html><meta charset="utf-8"><title>Немає інтернету</title><p style="font-family:sans-serif;padding:24px">Немає інтернету. Сторінка ще не збережена.</p>', { headers: { 'content-type': 'text/html; charset=utf-8' } }))));
    return;
  }
  if (r.url.includes('/static/')) e.respondWith(caches.match(r).then((m) => m || fetch(r)));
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
