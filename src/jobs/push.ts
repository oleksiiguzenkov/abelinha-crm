// Web Push delivery (DR4, DR5, A65). Subscriptions are created only from a user tap in the page.
import type { DB } from '../db/index.ts';
import { log } from '../lib/log.ts';
import { unreadChats } from '../domain/unread.ts';

export interface PushSub { endpoint: string; p256dh: string; auth: string }
export type PushSender = (sub: PushSub, payload: string) => Promise<number>;

export function saveSubscription(db: DB, s: PushSub, now: number): void {
  if (!/^https:\/\//.test(s.endpoint) || s.endpoint.length > 1000 || !s.p256dh || !s.auth || s.p256dh.length > 200 || s.auth.length > 100) throw new Error('bad_subscription');
  db.prepare('INSERT INTO push_subscriptions(endpoint, p256dh, auth, created_at) VALUES (?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth')
    .run(s.endpoint, s.p256dh, s.auth, now);
}

export async function sendPending(db: DB, send: PushSender): Promise<number> {
  const subs = db.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions').all() as PushSub[];
  const pending = db.prepare('SELECT * FROM notifications WHERE pushed = 0 ORDER BY id LIMIT 20').all() as { id: number; kind: string; title: string; body: string; link: string; read_at: number | null }[];
  let sent = 0;
  for (const n of pending) {
    // a message push whose chat was hidden or erased before it went out is dropped
    if (n.kind === 'message') {
      const id = Number(/^\/chats\/(\d+)$/.exec(n.link)?.[1] ?? 0);
      const c = db.prepare('SELECT hidden, erased FROM chats WHERE id = ?').get(id) as { hidden: number; erased: number } | undefined;
      if (!c || c.hidden || c.erased) { db.prepare('UPDATE notifications SET pushed = 1 WHERE id = ?').run(n.id); continue; }
    }
    // badge: the number on «Чати», which sw.js puts on the app's icon
    // one banner per chat: a newer message replaces the older one on the phone
    const payload = JSON.stringify({ title: n.title, body: n.body, link: n.link, badge: unreadChats(db), ...(n.kind === 'message' ? { tag: n.link } : {}) });
    for (const s of subs) {
      try {
        const code = await send(s, payload);
        if (code === 404 || code === 410) { db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(s.endpoint); log('push_sub_removed', { code: String(code) }); }
        else sent++;
      } catch { log('push_failed', {}); }
    }
    db.prepare('UPDATE notifications SET pushed = 1 WHERE id = ?').run(n.id);
  }
  return sent;
}

export async function webPushSender(vapid: { publicKey: string; privateKey: string; subject: string }): Promise<PushSender> {
  // web-push 4 is ESM with named exports only; older versions are CJS behind `default`.
  const mod = (await import('web-push')) as unknown as { default?: typeof import('web-push') } & typeof import('web-push');
  const wp = mod.default ?? mod;
  wp.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  return async (sub, payload) => {
    try {
      const r = await wp.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, { TTL: 3600 * 12 });
      return r.statusCode;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code) return code;
      throw e;
    }
  };
}
