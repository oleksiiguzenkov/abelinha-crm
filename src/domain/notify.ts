// In-app notifications; the worker pushes rows with pushed = 0 (one row per dedupe key = sent once).
import type { DB } from '../db/index.ts';

export function notify(db: DB, n: { dedupe: string; kind: string; title: string; body?: string; link?: string; channel?: string | null }, now: number): boolean {
  const r = db.prepare('INSERT OR IGNORE INTO notifications(dedupe, kind, title, body, link, channel, created_at) VALUES (?,?,?,?,?,?,?)')
    .run(n.dedupe, n.kind, n.title, n.body ?? '', n.link ?? '/', n.channel ?? null, now);
  return r.changes > 0;
}
export function unreadNotifications(db: DB, limit = 20) {
  return db.prepare('SELECT * FROM notifications WHERE read_at IS NULL ORDER BY created_at DESC LIMIT ?').all(limit) as
    { id: number; kind: string; title: string; body: string; link: string; channel: string | null; created_at: number }[];
}
