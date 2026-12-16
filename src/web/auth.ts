// Single-owner auth (A72–A74): argon2id password only (the Telegram device code was removed at the owner's request).
import { hash, verify } from '@node-rs/argon2';
import type { DB } from '../db/index.ts';
import { tx } from '../db/index.ts';
import { sha256, token, digits } from '../lib/crypto.ts';
import { netOf } from './security.ts';
import { log } from '../lib/log.ts';

export const IDLE_MS = 30 * 86400_000;
export const ABSOLUTE_MS = 180 * 86400_000;
export const MIN_PASSWORD = 12;
const ARGON = { algorithm: 2 as const, memoryCost: 19456, timeCost: 2, parallelism: 1 }; // argon2id (OWASP minimum)

export class AuthError extends Error {
  constructor(public code: string, message: string, public status = 401, public retryMin = 0) { super(message); this.name = 'AuthError'; }
}

export async function hashPassword(p: string): Promise<string> { return hash(p, ARGON); }

export function checkPasswordRules(p: string): void {
  if (typeof p !== 'string' || [...p].length < MIN_PASSWORD) throw new AuthError('weak', `Пароль щонайменше ${MIN_PASSWORD} символів`, 400);
  if (p.length > 200) throw new AuthError('weak', 'Пароль задовгий', 400);
}

/** One-time setup (scripts/setup-account.ts): password + 10 recovery codes shown once. */
export async function setupAccount(db: DB, password: string, now: number): Promise<string[]> {
  checkPasswordRules(password);
  const h = await hashPassword(password);
  const codes = Array.from({ length: 10 }, () => `${digits(4)}-${digits(4)}-${digits(4)}`);
  tx(db, () => {
    db.prepare('INSERT INTO account(id, password_hash, created_at, password_changed_at) VALUES (1,?,?,?) ON CONFLICT(id) DO UPDATE SET password_hash = excluded.password_hash, password_changed_at = excluded.password_changed_at').run(h, now, now);
    db.prepare('DELETE FROM recovery_codes').run();
    const ins = db.prepare('INSERT INTO recovery_codes(code_hash) VALUES (?)');
    for (const c of codes) ins.run(sha256(c));
    db.prepare('UPDATE sessions SET revoked_at = ? WHERE revoked_at IS NULL').run(now);
  });
  return codes;
}

export function hasAccount(db: DB): boolean { return !!db.prepare('SELECT 1 FROM account WHERE id = 1').get(); }

// ---- rate limiting (A74): per network bucket, progressive; an account-wide brake only for networks that already failed
const WINDOW = 15 * 60_000;
export function loginBlocked(db: DB, ip: string, now: number): number {
  const n = netOf(ip);
  const r = db.prepare('SELECT COUNT(*) AS c, MAX(at) AS last FROM login_failures WHERE net = ? AND at > ?').get(n, now - WINDOW) as { c: number; last: number | null };
  if (r.c >= 5) {
    const waitMs = Math.min(2 ** (r.c - 5), 15) * 60_000;
    if (r.last !== null && now < r.last + waitMs) return Math.ceil((r.last + waitMs - now) / 60_000);
  }
  if (r.c > 0) {
    const all = (db.prepare('SELECT COUNT(*) AS c FROM login_failures WHERE at > ?').get(now - 3600_000) as { c: number }).c;
    if (all >= 30) return 15;
  }
  return 0;
}

export interface LoginResult { sessionToken: string; deviceToken: string; confirmed: boolean; codeSent: boolean }

/** Step 1: password. Creates a new session id every time (A73). */
export async function passwordLogin(db: DB, o: { password: string; ip: string; deviceToken?: string | null; userAgent: string; secret: string; now: number }): Promise<LoginResult> {
  const wait = loginBlocked(db, o.ip, o.now);
  if (wait) throw new AuthError('rate', `Забагато спроб. Спробуйте через ${wait} хв.`, 429, wait);
  const acc = db.prepare('SELECT password_hash FROM account WHERE id = 1').get() as { password_hash: string } | undefined;
  const ok = !!acc && typeof o.password === 'string' && o.password.length <= 200 && await verify(acc.password_hash, o.password);
  if (!ok) {
    db.prepare('INSERT INTO login_failures(net, at) VALUES (?,?)').run(netOf(o.ip), o.now);
    log('login_failed', {});
    throw new AuthError('bad_password', 'Невірний пароль', 401);
  }
  db.prepare('DELETE FROM login_failures WHERE net = ?').run(netOf(o.ip));
  let deviceToken = o.deviceToken && /^[\w-]{20,100}$/.test(o.deviceToken) ? o.deviceToken : token();
  let dev = db.prepare('SELECT * FROM devices WHERE id_hash = ?').get(sha256(deviceToken)) as { trusted_at: number | null; revoked_at: number | null } | undefined;
  if (dev?.revoked_at) { deviceToken = token(); dev = undefined; }
  if (!dev) db.prepare('INSERT INTO devices(id_hash, label, created_at) VALUES (?,?,?)').run(sha256(deviceToken), deviceLabel(o.userAgent), o.now);
  // Owner's decision (2026-12-13): the password alone signs in; no Telegram device code.
  const sessionToken = token();
  db.prepare('INSERT INTO sessions(id_hash, device_hash, created_at, last_seen_at, user_agent, confirmed) VALUES (?,?,?,?,?,1)').run(sha256(sessionToken), sha256(deviceToken), o.now, o.now, o.userAgent.slice(0, 200));
  db.prepare('UPDATE devices SET trusted_at = COALESCE(trusted_at, ?) WHERE id_hash = ?').run(o.now, sha256(deviceToken));
  log('login_password_ok', {});
  return { sessionToken, deviceToken, confirmed: true, codeSent: false };
}

export interface Session { idHash: string; deviceHash: string; createdAt: number }
/** Validates a session cookie: confirmed, not revoked, device not revoked, idle ≤ 30 d, absolute ≤ 180 d. */
export function sessionFor(db: DB, sessionToken: string | undefined, now: number): Session | null {
  if (!sessionToken || sessionToken.length > 100) return null;
  const s = db.prepare(`SELECT s.*, d.revoked_at AS dev_revoked FROM sessions s JOIN devices d ON d.id_hash = s.device_hash WHERE s.id_hash = ?`).get(sha256(sessionToken)) as
    { id_hash: string; device_hash: string; created_at: number; last_seen_at: number; revoked_at: number | null; confirmed: number; dev_revoked: number | null } | undefined;
  if (!s || !s.confirmed || s.revoked_at || s.dev_revoked) return null;
  if (now - s.last_seen_at > IDLE_MS || now - s.created_at > ABSOLUTE_MS) return null;
  if (now - s.last_seen_at > 60_000) db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?').run(now, s.id_hash);
  return { idHash: s.id_hash, deviceHash: s.device_hash, createdAt: s.created_at };
}

export function logout(db: DB, sessionToken: string | undefined, now: number): void {
  if (sessionToken) db.prepare('UPDATE sessions SET revoked_at = ? WHERE id_hash = ?').run(now, sha256(sessionToken));
}

export function listDevices(db: DB) {
  return db.prepare(`SELECT d.id_hash, d.label, d.trusted_at, d.created_at, MAX(s.last_seen_at) AS last_seen FROM devices d LEFT JOIN sessions s ON s.device_hash = d.id_hash
    WHERE d.revoked_at IS NULL AND d.trusted_at IS NOT NULL GROUP BY d.id_hash ORDER BY last_seen DESC`).all() as { id_hash: string; label: string; trusted_at: number; created_at: number; last_seen: number | null }[];
}

const INSTALLED_MS = 60 * 86400_000;
/** The Home Screen app was opened on this device. */
export function markInstalled(db: DB, deviceHash: string, now: number): void {
  db.prepare('UPDATE devices SET installed_at = ? WHERE id_hash = ?').run(now, deviceHash);
}
/** The app is on a Home Screen: opened from its icon in the last 60 days, on a device that is still allowed in. Safari on the
 *  same iPhone may be another device here (its own cookies), so any one counts; the steps always stay in «Налаштування». */
export function appInstalled(db: DB, now: number): boolean {
  return !!db.prepare('SELECT 1 FROM devices WHERE installed_at > ? AND revoked_at IS NULL').get(now - INSTALLED_MS);
}

/** Revoking a device ends its sessions at once (A73). */
export function revokeDevice(db: DB, deviceHash: string, now: number): void {
  tx(db, () => {
    db.prepare('UPDATE devices SET revoked_at = ? WHERE id_hash = ?').run(now, deviceHash);
    db.prepare('UPDATE sessions SET revoked_at = ? WHERE device_hash = ? AND revoked_at IS NULL').run(now, deviceHash);
  });
}

/** Password change ends every other session (A73). */
export async function changePassword(db: DB, current: string, next: string, keepSession: string, now: number): Promise<void> {
  const acc = db.prepare('SELECT password_hash FROM account WHERE id = 1').get() as { password_hash: string };
  if (!(await verify(acc.password_hash, String(current ?? '')))) throw new AuthError('bad_password', 'Поточний пароль невірний', 400);
  checkPasswordRules(next);
  const h = await hashPassword(next);
  tx(db, () => {
    db.prepare('UPDATE account SET password_hash = ?, password_changed_at = ? WHERE id = 1').run(h, now);
    db.prepare('UPDATE sessions SET revoked_at = ? WHERE id_hash != ? AND revoked_at IS NULL').run(now, keepSession);
  });
}

function deviceLabel(ua: string): string {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Пристрій';
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return br ? `${os} · ${br}` : os;
}
