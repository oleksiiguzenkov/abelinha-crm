import type { DB } from '../db/index.ts';
import { encrypt, decrypt } from '../lib/crypto.ts';

export function kvGet<T>(db: DB, key: string, fallback: T): T {
  const r = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
  return r ? (JSON.parse(r.value) as T) : fallback;
}
export function kvSet(db: DB, key: string, value: unknown, now = Date.now()): void {
  db.prepare('INSERT INTO kv(key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .run(key, JSON.stringify(value), now);
}
/** Secrets entered in the UI (Lidl token, Instagram token) are stored encrypted (A82). */
export function secretGet(db: DB, key: Buffer, name: string): string | null {
  const r = db.prepare('SELECT value_enc FROM secrets WHERE key = ?').get(name) as { value_enc: string } | undefined;
  return r ? decrypt(r.value_enc, key) : null;
}
export function secretSet(db: DB, key: Buffer, name: string, value: string | null, now = Date.now()): void {
  if (value === null) { db.prepare('DELETE FROM secrets WHERE key = ?').run(name); return; }
  db.prepare('INSERT INTO secrets(key, value_enc, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value_enc = excluded.value_enc, updated_at = excluded.updated_at')
    .run(name, encrypt(value, key), now);
}
