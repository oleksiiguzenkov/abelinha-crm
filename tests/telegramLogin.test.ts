// Telegram login through «Підключення» (owner 2026-12-14: «ввод кода из пяти цифр ничего не дает»).
// The worker's auth callbacks and the web form talk through channel_login; a refused answer is shown and asked again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { web } from './webkit.ts';
import { NOW } from './helpers.ts';
import { telegramAuth, type LiveCtx } from '../src/channels/live.ts';
import { deriveKey } from '../src/lib/crypto.ts';
import { loadConfig } from '../src/config.ts';
import { TEST_ENV } from './helpers.ts';

const row = (w: { db: any }) => w.db.prepare("SELECT step, error, hint FROM channel_login WHERE channel = 'telegram'").get() as { step: string; error: string | null; hint: string | null };
const until = async (f: () => boolean) => { for (let i = 0; i < 50 && !f(); i++) await new Promise((r) => setTimeout(r, 100)); assert.ok(f(), 'timed out'); };

test('telegram_login_code_then_password_with_retry', async () => {
  const w = await web();
  const key = deriveKey(loadConfig({ ...TEST_ENV, DATA_DIR: w.dir }).appSecret, 'secrets');
  const ctx = { db: w.db, key, now: () => NOW } as unknown as LiveCtx;
  await w.post('/more/connections/telegram/start', {});
  const auth = telegramAuth(ctx);

  // code: the form is shown, a sent code is not asked again while the worker checks it
  const code = auth.phoneCode();
  await until(() => row(w).step === 'need_code');
  let page = (await w.get('/more/connections')).body;
  assert.match(page, /Код з Telegram/); assert.match(page, /autocomplete="one-time-code"/);
  await w.post('/more/connections/telegram/field', { field: 'code', value: ' 12345 ' });
  page = (await w.get('/more/connections')).body;
  assert.doesNotMatch(page, /Код з Telegram/); assert.match(page, /Перевіряємо в Telegram/); assert.match(page, /data-reload-in/);
  assert.equal(await code, '12345');

  // a wrong code is not the end: the reason is shown and the code is asked again
  assert.equal(await auth.onError(Object.assign(new Error('x'), { errorMessage: 'PHONE_CODE_INVALID' })), false);
  const code2 = auth.phoneCode();
  await until(() => row(w).step === 'need_code');
  page = (await w.get('/more/connections')).body;
  assert.match(page, /Код не підійшов/); assert.match(page, /Код з Telegram/);
  await w.post('/more/connections/telegram/field', { field: 'code', value: '54321' });
  assert.equal(await code2, '54321');

  // 2FA: explains it is the cloud password, shows Telegram's hint, the browser does not autofill the CRM password
  const pw = auth.password('кіт');
  await until(() => row(w).step === 'need_password');
  page = (await w.get('/more/connections')).body;
  assert.match(page, /Код прийнято/); assert.match(page, /Підказка до пароля: кіт/); assert.match(page, /autocomplete="new-password"/);
  assert.doesNotMatch(page, /Код не підійшов/);
  await w.post('/more/connections/telegram/field', { field: 'password', value: 'bad' });
  assert.equal(await pw, 'bad');
  assert.equal(await auth.onError(Object.assign(new Error('x'), { errorMessage: 'PASSWORD_HASH_INVALID' })), false);
  const pw2 = auth.password('кіт');
  await until(() => row(w).step === 'need_password');
  assert.match((await w.get('/more/connections')).body, /Пароль двоетапної перевірки не підійшов/);
  await w.post('/more/connections/telegram/field', { field: 'password', value: 'good' });
  assert.equal(await pw2, 'good');
});

test('telegram_login_fatal_error_is_shown', async () => {
  const w = await web();
  const key = deriveKey(loadConfig({ ...TEST_ENV, DATA_DIR: w.dir }).appSecret, 'secrets');
  const auth = telegramAuth({ db: w.db, key, now: () => NOW } as unknown as LiveCtx);
  await w.post('/more/connections/telegram/start', {});
  assert.equal(await auth.onError(Object.assign(new Error('x'), { errorMessage: 'FLOOD_WAIT_300' })), true);
  assert.equal(row(w).step, 'error');
  w.db.prepare("UPDATE channels SET status = 'lost' WHERE id = 'telegram'").run(); // what the worker does when client.start fails
  const page = (await w.get('/more/connections')).body;
  assert.match(page, /Telegram просить зачекати/); assert.match(page, /Спробувати ще раз/);
});

test('worker_restart_mid_login_is_shown_and_sessions_restart', async () => {
  const { recoverChannelLogins, shouldStartChannel } = await import('../src/channels/live.ts');
  const w = await web();
  await w.post('/more/connections/telegram/start', {});
  w.db.prepare("UPDATE channel_login SET step = 'need_password' WHERE channel = 'telegram'").run();
  await w.post('/more/connections/telegram/field', { field: 'password', value: 'secret' });
  assert.equal(row(w).step, 'check_password');
  w.db.prepare("INSERT INTO channel_login(channel, step, qr, updated_at) VALUES ('whatsapp', 'qr', 'QRDATA', 1)").run();
  recoverChannelLogins(w.db, NOW); // what the new worker does first
  assert.deepEqual({ ...row(w), hint: undefined }, { step: 'error', error: 'login_interrupted', hint: undefined });
  assert.equal((w.db.prepare("SELECT password_enc FROM channel_login WHERE channel = 'telegram'").get() as { password_enc: string | null }).password_enc, null);
  assert.equal((w.db.prepare("SELECT step FROM channel_login WHERE channel = 'whatsapp'").get() as { step: string }).step, 'error');
  w.db.prepare("UPDATE channels SET status = 'lost' WHERE id = 'telegram'").run();
  const page = (await w.get('/more/connections')).body;
  assert.match(page, /Вхід перервано/); assert.match(page, /Спробувати ще раз/); assert.doesNotMatch(page, /Перевіряємо/);
  // a connected channel (step done + saved session) starts again after a restart; done without a session does not
  assert.equal(shouldStartChannel({ step: 'done', has_session: 1 }), true);
  assert.equal(shouldStartChannel({ step: 'done', has_session: 0 }), false);
  assert.equal(shouldStartChannel({ step: 'start', has_session: 0 }), true);
  assert.equal(shouldStartChannel({ step: 'error', has_session: 1 }), false);
  assert.equal(shouldStartChannel({ step: 'stop', has_session: 1 }), false);
});

test('telegram_field_guard_and_exact_password', async () => {
  const { decrypt } = await import('../src/lib/crypto.ts');
  const w = await web();
  const key = deriveKey(loadConfig({ ...TEST_ENV, DATA_DIR: w.dir }).appSecret, 'secrets');
  const enc = (f: string) => (w.db.prepare(`SELECT ${f}_enc AS v FROM channel_login WHERE channel = 'telegram'`).get() as { v: string | null }).v;
  await w.post('/more/connections/telegram/start', {});
  // not asked for a code yet: nothing is stored, the step stays
  await w.post('/more/connections/telegram/field', { field: 'code', value: '12345' });
  assert.equal(row(w).step, 'start'); assert.equal(enc('code'), null);
  // password kept exactly as typed (spaces too); a second submit while it is checked is not stored
  w.db.prepare("UPDATE channel_login SET step = 'need_password' WHERE channel = 'telegram'").run();
  assert.equal((await w.post('/more/connections/telegram/field', { field: 'password', value: '   ' })).status, 400);
  assert.equal(row(w).step, 'need_password');
  await w.post('/more/connections/telegram/field', { field: 'password', value: ' my pass ' });
  assert.equal(decrypt(enc('password')!, key), ' my pass ');
  const first = enc('password');
  await w.post('/more/connections/telegram/field', { field: 'password', value: 'other' });
  assert.equal(enc('password'), first);
  const page = (await w.get('/more/connections')).body;
  assert.match(page, /Перевіряємо/); assert.match(page, /Почати знову/);
  // a new question drops an answer left over from before it
  const auth = telegramAuth({ db: w.db, key, now: () => NOW } as unknown as LiveCtx);
  w.db.prepare("UPDATE channel_login SET code_enc = ? WHERE channel = 'telegram'").run(first);
  const code = auth.phoneCode();
  await until(() => row(w).step === 'need_code');
  assert.equal(enc('code'), null);
  await w.post('/more/connections/telegram/field', { field: 'code', value: '777' });
  assert.equal(await code, '777');
});

test('telegram_only_people_and_groups_are_ingested', async () => {
  const { tgChatKind } = await import('../src/channels/live.ts');
  assert.equal(tgChatKind({ className: 'User', id: 123, firstName: 'Ana' }), 'private');
  assert.equal(tgChatKind({ className: 'User', id: 124, bot: true }), 'skip');
  assert.equal(tgChatKind({ className: 'User', id: 777000 }), 'skip'); // Telegram's login codes
  assert.equal(tgChatKind({ className: 'User', id: 5, self: true }), 'skip');
  assert.equal(tgChatKind({ className: 'User', id: 9 }, '9'), 'skip');
  assert.equal(tgChatKind({ className: 'User', id: 10, deleted: true }), 'skip');
  assert.equal(tgChatKind({ className: 'Channel', id: 1, broadcast: true }), 'skip'); // a public channel
  assert.equal(tgChatKind({ className: 'Channel', id: 2, megagroup: true }), 'group');
  assert.equal(tgChatKind({ className: 'Chat', id: 3 }), 'group');
  assert.equal(tgChatKind(null), 'skip');
  assert.equal(tgChatKind({ className: 'Something' }), 'skip');
});

test('whatsapp_qr_refreshes_in_place_and_interrupt_is_explained', async () => {
  const w = await web();
  w.db.prepare("UPDATE channels SET status = 'disconnected' WHERE id = 'whatsapp'").run();
  assert.equal((await w.get('/more/connections/whatsapp/qr.svg')).status, 404);
  w.db.prepare("INSERT INTO channel_login(channel, step, qr, updated_at) VALUES ('whatsapp', 'qr', '2@abcdef,ghij', ?)").run(NOW);
  const img = await w.get('/more/connections/whatsapp/qr.svg');
  assert.equal(img.status, 200); assert.match(String(img.headers['content-type']), /image\/svg\+xml/); assert.equal(img.headers['cache-control'], 'no-store');
  assert.match(img.body, /<svg/);
  let page = (await w.get('/more/connections')).body;
  assert.match(page, /<img class="qr" src="\/more\/connections\/whatsapp\/qr\.svg\?t=\d+" data-qr-live/);
  // worker restart: QR gone, the card says why
  const { recoverChannelLogins } = await import('../src/channels/live.ts');
  recoverChannelLogins(w.db, NOW);
  assert.equal((await w.get('/more/connections/whatsapp/qr.svg')).status, 404);
  page = (await w.get('/more/connections')).body;
  assert.doesNotMatch(page, /data-qr-live/); assert.match(page, /Вхід перервано/);
  // connected: no QR even if one is still stored
  w.db.prepare("UPDATE channel_login SET step = 'qr', qr = 'x' WHERE channel = 'whatsapp'").run();
  w.db.prepare("UPDATE channels SET status = 'connected' WHERE id = 'whatsapp'").run();
  assert.equal((await w.get('/more/connections/whatsapp/qr.svg')).status, 404);
});

// owner 2026-12-16: «какого хуя вотсап не работает» — the card did not change after «Підключити», and a second press wiped the QR
test('whatsapp_connect_shows_progress_and_a_second_press_keeps_the_qr', async () => {
  const w = await web();
  w.db.prepare("UPDATE channels SET status = 'lost' WHERE id = 'whatsapp'").run();
  const wa = () => w.db.prepare("SELECT step, qr FROM channel_login WHERE channel = 'whatsapp'").get() as { step: string; qr: string | null };
  const card = async () => /<div class="card pad stack" id="whatsapp">[^]*?id="instagram"/.exec((await w.get('/more/connections')).body)![0];
  await w.post('/more/connections/whatsapp/start', {});
  assert.match(await card(), /data-reload-in="3000">Готуємо QR-код/); assert.doesNotMatch(await card(), /<button/);
  w.db.prepare("UPDATE channel_login SET updated_at = updated_at - 31000 WHERE channel = 'whatsapp'").run();
  assert.match(await card(), /Почати знову/);
  w.db.prepare("UPDATE channel_login SET step = 'qr', qr = '2@abc', updated_at = ? WHERE channel = 'whatsapp'").run(NOW);
  await w.post('/more/connections/whatsapp/start', {});
  assert.deepEqual({ ...wa() }, { step: 'qr', qr: '2@abc' });
  assert.match(await card(), /data-qr-live/);
  w.db.prepare("UPDATE channel_login SET updated_at = ? WHERE channel = 'whatsapp'").run(NOW - 120_000); // a dead QR may be replaced
  await w.post('/more/connections/whatsapp/start', {});
  assert.deepEqual({ ...wa() }, { step: 'start', qr: null });
});
