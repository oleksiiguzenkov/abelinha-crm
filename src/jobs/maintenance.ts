// Retention (A48, A88) and encrypted backups (A86, A90, A101).
import { purgeFree } from '../domain/shoppingFree.ts';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { DB } from '../db/index.ts';
import { ensurePrivateDir } from '../db/index.ts';
import { localDate, localTime, zonedToUtc, addDays, addMonths, pad } from '../lib/time.ts';
import { encryptBuf, decryptRaw } from '../lib/crypto.ts';
import { log } from '../lib/log.ts';
import { dropAbandoned } from '../domain/photoProduct.ts';

function monthsAgo(now: number, n: number): number {
  const d = localDate(now);
  const ym = addMonths(d.slice(0, 7), -n);
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return zonedToUtc(`${ym}-${pad(Math.min(Number(d.slice(8)), last))}`, localTime(now));
}

export function retention(db: DB, mediaDir: string, now: number): { messages: number; aiUsage: number } {
  const cut24 = monthsAgo(now, 24);
  // free shopping items ticked on an earlier day (spec 2026-12-18 decision 16)
  purgeFree(db, now);
  const old = db.prepare(`SELECT m.id, m.media_path FROM messages m JOIN chats c ON c.id = m.chat_id
    WHERE m.sent_at < ? AND m.order_id IS NULL AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.chat_id = c.id)`).all(cut24) as { id: number; media_path: string | null }[];
  const del = db.prepare('DELETE FROM messages WHERE id = ?');
  db.transaction(() => { for (const m of old) del.run(m.id); })();
  for (const m of old) if (m.media_path) fs.rmSync(path.join(mediaDir, m.media_path), { force: true });
  const ai = db.prepare('DELETE FROM ai_usage WHERE at < ?').run(monthsAgo(now, 12)).changes;
  db.prepare('DELETE FROM login_failures WHERE at < ?').run(now - 2 * 86400_000);
  db.prepare('DELETE FROM form_tokens WHERE created_at < ?').run(now - 7 * 86400_000);
  db.prepare("DELETE FROM outbox WHERE status IN ('sent','failed') AND created_at < ?").run(now - 30 * 86400_000);
  db.prepare('DELETE FROM notifications WHERE created_at < ? AND read_at IS NOT NULL').run(now - 90 * 86400_000);
  db.prepare('DELETE FROM sessions WHERE revoked_at IS NOT NULL OR last_seen_at < ?').run(now - 31 * 86400_000);
  const shots = dropAbandoned(mediaDir, now);
  log('retention', { count: old.length + ai + shots });
  return { messages: old.length, aiUsage: ai };
}

// ---- backups: archive = gzip([nameLen u16][name][dataLen u32][data]...), then AES-256-GCM
function pack(files: { name: string; data: Buffer }[]): Buffer {
  const parts: Buffer[] = [];
  for (const f of files) {
    const n = Buffer.from(f.name, 'utf8'); const h = Buffer.alloc(6);
    h.writeUInt16BE(n.length, 0); h.writeUInt32BE(f.data.length, 2);
    parts.push(h, n, f.data);
  }
  return zlib.gzipSync(Buffer.concat(parts));
}
function unpack(buf: Buffer): { name: string; data: Buffer }[] {
  const b = zlib.gunzipSync(buf); const out: { name: string; data: Buffer }[] = []; let i = 0;
  while (i < b.length) {
    const nl = b.readUInt16BE(i); const dl = b.readUInt32BE(i + 2); i += 6;
    const name = b.subarray(i, i + nl).toString('utf8'); i += nl;
    out.push({ name, data: b.subarray(i, i + dl) }); i += dl;
  }
  return out;
}
function walk(dir: string, base = dir): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name))]);
}

export function backupName(date: string) { return `backup-${date}.abk`; }

export async function createBackup(db: DB, dataDir: string, key: Buffer, now: number): Promise<string> {
  const dir = path.join(dataDir, 'backups'); ensurePrivateDir(dir);
  const tmp = path.join(dir, `.tmp-${now}.sqlite`);
  fs.rmSync(tmp, { force: true });
  db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  const files = [{ name: 'db.sqlite', data: fs.readFileSync(tmp) }];
  fs.rmSync(tmp, { force: true });
  const media = path.join(dataDir, 'media');
  // lidl-cache: the «Новий продукт» search pictures, refetched on demand, and snapshots waiting for their form — never in a backup (review 092430 F1)
  for (const f of walk(media).filter((x) => !x.startsWith('lidl-cache'))) files.push({ name: `media/${f}`, data: fs.readFileSync(path.join(media, f)) });
  const out = path.join(dir, backupName(localDate(now)));
  fs.writeFileSync(out, encryptBuf(pack(files), key), { mode: 0o600 });
  fs.chmodSync(out, 0o600);
  return out;
}

/** Keep 30 days: a backup dated exactly 30 days ago stays, 31 days ago goes. */
export function pruneBackups(dataDir: string, now: number): string[] {
  const dir = path.join(dataDir, 'backups'); if (!fs.existsSync(dir)) return [];
  const oldest = addDays(localDate(now), -30);
  const removed: string[] = [];
  for (const f of fs.readdirSync(dir)) {
    const m = /^backup-(\d{4}-\d{2}-\d{2})\.abk$/.exec(f);
    if (m && m[1] < oldest) { fs.rmSync(path.join(dir, f)); removed.push(f); }
  }
  return removed;
}

export type Exec = (cmd: string, args: string[]) => Promise<void>;
const realExec: Exec = async (cmd, args) => { await promisify(execFile)(cmd, args, { timeout: 600_000 }); };

/** Off-server copy (Hetzner Storage Box over scp/sftp, port 23): upload today's file, the erasure ledger, and delete the expired one. */
export async function uploadBackup(target: string, file: string, ledger: string, now: number, exec: Exec = realExec): Promise<void> {
  const [hostPart, remoteDir = '.'] = target.split(':');
  await exec('scp', ['-P', '23', '-o', 'BatchMode=yes', file, `${hostPart}:${remoteDir}/`]);
  if (fs.existsSync(ledger)) await exec('scp', ['-P', '23', '-o', 'BatchMode=yes', ledger, `${hostPart}:${remoteDir}/erasures.jsonl`]);
  const expired = backupName(addDays(localDate(now), -31));
  const batch = path.join(path.dirname(file), '.sftp-batch');
  fs.writeFileSync(batch, `-rm ${remoteDir}/${expired}\n`, { mode: 0o600 });
  await exec('sftp', ['-P', '23', '-o', 'BatchMode=yes', '-b', batch, hostPart]);
  fs.rmSync(batch, { force: true });
}

/** Restore into dataDir (DB + media). The caller re-applies the erasure ledger before serving. */
export const DB_FILE = 'abelinha.sqlite';
export function restoreBackup(file: string, dataDir: string, key: Buffer, dbFile = DB_FILE): void {
  const files = unpack(decryptRaw(fs.readFileSync(file), key));
  ensurePrivateDir(dataDir);
  for (const f of files) {
    if (f.name.includes('..') || path.isAbsolute(f.name)) throw new Error('bad entry');
    const dest = path.join(dataDir, f.name === 'db.sqlite' ? dbFile : f.name);
    ensurePrivateDir(path.dirname(dest));
    if (f.name === 'db.sqlite') for (const sfx of ['', '-wal', '-shm']) fs.rmSync(dest + sfx, { force: true });
    fs.writeFileSync(dest, f.data, { mode: 0o600 });
  }
}
