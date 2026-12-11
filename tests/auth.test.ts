import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW } from './helpers.ts';
import { web, ORIGIN, PASSWORD } from './webkit.ts';
import { setupAccount, passwordLogin, verifyDeviceCode, useRecoveryCode, sessionFor, logout, revokeDevice, changePassword, loginBlocked, IDLE_MS, ABSOLUTE_MS, AuthError } from '../src/web/auth.ts';
import { markChannelConnected } from '../src/domain/sync.ts';
import type { DB } from '../src/db/index.ts';
import { sha256 } from '../src/lib/crypto.ts';

const SECRET = 's8Fq2Lw9Zx4Cv7Bn1Mk5Hj3Gd6Sa0Pp2Oi8Uy4Tr';
const login = (db: DB, o: { ip?: string; device?: string | null; now?: number; password?: string } = {}) =>
  passwordLogin(db, { password: o.password ?? PASSWORD, ip: o.ip ?? '203.0.113.5', deviceToken: o.device ?? null, userAgent: 'test', secret: SECRET, now: o.now ?? NOW });
const lastCode = (db: DB) => /(\d{6})/.exec((db.prepare("SELECT text FROM outbox WHERE kind = 'self' ORDER BY id DESC LIMIT 1").get() as { text: string }).text)![1];
async function account() { const db = freshDb(); markChannelConnected(db, 'telegram', NOW); const codes = await setupAccount(db, PASSWORD, NOW); return { db, codes }; }

test('new_device_needs_code', async () => {
  const { db } = await account();
  const r = await login(db);
  assert.equal(r.confirmed, false); assert.equal(r.codeSent, true);
  assert.equal(sessionFor(db, r.sessionToken, NOW), null, 'no session before the code');
  const code = lastCode(db);
  assert.throws(() => verifyDeviceCode(db, r.sessionToken, '000000' === code ? '111111' : '000000', SECRET, NOW), AuthError);
  assert.throws(() => verifyDeviceCode(db, r.sessionToken, code, SECRET, NOW + 10 * 60_000 + 1), /прострочений/, 'expired after 10 min');
  const r2 = await login(db, { device: r.deviceToken });
  const fresh = verifyDeviceCode(db, r2.sessionToken, lastCode(db), SECRET, NOW);
  assert.notEqual(fresh, r2.sessionToken, 'session id rotated');
  assert.ok(sessionFor(db, fresh, NOW));
  assert.throws(() => verifyDeviceCode(db, fresh, lastCode(db), SECRET, NOW), AuthError, 'single use');
  const again = await login(db, { device: r.deviceToken });
  assert.equal(again.confirmed, true, 'trusted device needs no code');
});

test('recovery_code_single_use', async () => {
  const { db, codes } = await account();
  const r = await login(db);
  const s = useRecoveryCode(db, r.sessionToken, codes[0], NOW);
  assert.ok(sessionFor(db, s, NOW));
  const r2 = await login(db);
  assert.throws(() => useRecoveryCode(db, r2.sessionToken, codes[0], NOW), /вже використаний/);
});

test('session_lifecycle', async () => {
  const { db } = await account();
  const r = await login(db);
  const s = verifyDeviceCode(db, r.sessionToken, lastCode(db), SECRET, NOW);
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
  const s = verifyDeviceCode(db, r.sessionToken, lastCode(db), SECRET, NOW);
  const sess = sessionFor(db, s, NOW)!;
  revokeDevice(db, sess.deviceHash, NOW);
  assert.equal(sessionFor(db, s, NOW), null);
  const again = await login(db, { device: r.deviceToken });
  assert.equal(again.confirmed, false, 'a revoked device needs a new code');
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
