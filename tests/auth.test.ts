import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW } from './helpers.ts';
import { web, ORIGIN, PASSWORD } from './webkit.ts';
import { setupAccount, passwordLogin, sessionFor, logout, revokeDevice, markInstalled, appInstalled, changePassword, loginBlocked, IDLE_MS, ABSOLUTE_MS, AuthError } from '../src/web/auth.ts';
import { markChannelConnected } from '../src/domain/sync.ts';
import type { DB } from '../src/db/index.ts';
import { sha256 } from '../src/lib/crypto.ts';

const SECRET = 's8Fq2Lw9Zx4Cv7Bn1Mk5Hj3Gd6Sa0Pp2Oi8Uy4Tr';
const login = (db: DB, o: { ip?: string; device?: string | null; now?: number; password?: string } = {}) =>
  passwordLogin(db, { password: o.password ?? PASSWORD, ip: o.ip ?? '203.0.113.5', deviceToken: o.device ?? null, userAgent: 'test', secret: SECRET, now: o.now ?? NOW });
async function account() { const db = freshDb(); markChannelConnected(db, 'telegram', NOW); const codes = await setupAccount(db, PASSWORD, NOW); return { db, codes }; }

test('password_alone_signs_in', async () => {
  // owner's decision 2026-12-13: no Telegram device code, even on a new device with Telegram connected
  const { db } = await account();
  const r = await login(db);
  assert.equal(r.confirmed, true); assert.equal(r.codeSent, false);
  assert.ok(sessionFor(db, r.sessionToken, NOW), 'session works at once');
  assert.equal((db.prepare("SELECT COUNT(*) AS c FROM outbox WHERE kind = 'self'").get() as { c: number }).c, 0, 'nothing sent to Telegram');
  const other = await login(db, { device: null });
  assert.notEqual(other.sessionToken, r.sessionToken, 'new session id every login');
  await assert.rejects(login(db, { password: 'wrong password!' }), /Невірний пароль/);
});

test('session_lifecycle', async () => {
  const { db } = await account();
  const r = await login(db);
  const s = r.sessionToken;
  assert.ok(sessionFor(db, s, NOW + IDLE_MS - 1000));
  assert.equal(sessionFor(db, s, NOW + IDLE_MS - 1000 + IDLE_MS + 1), null, 'idle 30 days');
  const r2 = await login(db, { device: r.deviceToken });
  let t = NOW;
  for (; t < NOW + ABSOLUTE_MS - 86400_000; t += 20 * 86400_000) assert.ok(sessionFor(db, r2.sessionToken, t));
  assert.equal(sessionFor(db, r2.sessionToken, NOW + ABSOLUTE_MS + 1), null, 'absolute 180 days');
  const r3 = await login(db, { device: r.deviceToken });
  logout(db, r3.sessionToken, NOW);
  assert.equal(sessionFor(db, r3.sessionToken, NOW), null, 'logout ends at once');
  const keep = (await login(db, { device: r.deviceToken })).sessionToken; const other = (await login(db, { device: r.deviceToken })).sessionToken;
  await changePassword(db, PASSWORD, 'another long password', sha256(keep), NOW);
  assert.ok(sessionFor(db, keep, NOW)); assert.equal(sessionFor(db, other, NOW), null, 'password change ends other sessions');
  // cookie flags over https
  const w = await web({ login: false, env: { PUBLIC_ORIGIN: 'https://crm.example.pt' } });
  await setupAccount(w.db, PASSWORD, NOW);
  const res = await w.app.inject({ method: 'POST', url: '/login', headers: { origin: 'https://crm.example.pt', 'content-type': 'application/x-www-form-urlencoded' }, payload: `password=${encodeURIComponent(PASSWORD)}` });
  const ck = ([] as string[]).concat(res.headers['set-cookie'] as string[]).join('\n');
  assert.match(ck, /abs=[^;]+;.*HttpOnly/); assert.match(ck, /Secure/); assert.match(ck, /SameSite=Lax/);
});

test('revoke_device_immediate', async () => {
  const { db } = await account();
  const r = await login(db);
  const s = r.sessionToken;
  const sess = sessionFor(db, s, NOW)!;
  revokeDevice(db, sess.deviceHash, NOW);
  assert.equal(sessionFor(db, s, NOW), null);
  const again = await login(db, { device: r.deviceToken });
  assert.notEqual(again.deviceToken, r.deviceToken, 'a revoked device gets a new device id');
});

test('rate_limit_by_network', async () => {
  const { db } = await account();
  for (let i = 0; i < 4; i++) await assert.rejects(login(db, { password: 'wrong password!', ip: '198.51.100.1' }));
  assert.equal(loginBlocked(db, '198.51.100.1', NOW), 0, '4 failures: no delay');
  await assert.rejects(login(db, { password: 'wrong password!', ip: '198.51.100.1' }));
  assert.ok(loginBlocked(db, '198.51.100.1', NOW) >= 1, '5th failure: delay');
  await assert.rejects(login(db, { ip: '198.51.100.1' }), /Забагато/, 'even the right password waits');
  assert.equal(loginBlocked(db, '198.51.100.1', NOW + 60_001), 0, 'delay of 1 minute after 5');
  // IPv6: same /64 shares the bucket
  for (let i = 0; i < 5; i++) await assert.rejects(login(db, { password: 'wrong password!', ip: `2001:db8:5:6::${i + 1}` }));
  assert.ok(loginBlocked(db, '2001:db8:5:6:ffff::9', NOW) > 0);
  assert.equal(loginBlocked(db, '2001:db8:5:7::1', NOW), 0, 'other /64 unaffected');
});

test('correct_password_other_network', async () => {
  const { db } = await account();
  for (let i = 0; i < 40; i++) await assert.rejects(login(db, { password: 'wrong password!', ip: `198.51.${100 + (i % 20)}.${i}` }));
  const r = await login(db, { ip: '203.0.113.77' });
  assert.ok(r.sessionToken, 'a network with no failures is never refused');
  void ORIGIN;
});

test('installed_app_is_known_for_60_days', () => {
  const db = freshDb();
  db.prepare("INSERT INTO devices(id_hash, label, created_at) VALUES ('app', 'iPhone', ?), ('safari', 'iPhone', ?)").run(NOW, NOW);
  assert.equal(appInstalled(db, NOW), false);
  markInstalled(db, 'app', NOW);
  assert.equal(appInstalled(db, NOW), true);
  assert.equal(appInstalled(db, NOW + 61 * 86400_000), false, 'the icon was removed or is not used: offered again');
  revokeDevice(db, 'app', NOW);
  assert.equal(appInstalled(db, NOW), false, 'a device that was shut out does not count');
});
