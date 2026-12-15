// Telegram login through «Підключення» (owner 2026-12-14: «ввод кода из пяти цифр ничего не дает»).
// The worker's auth callbacks and the web form talk through channel_login; a refused answer is shown and asked again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { web } from './webkit.ts';
import { NOW } from './helpers.ts';
import { telegramAuth, LOGIN_CANCELLED, type LiveCtx } from '../src/channels/live.ts';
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
  await w.post('/more/connections/telegram/start', {});
  const auth = telegramAuth({ db: w.db, key, now: () => NOW } as unknown as LiveCtx);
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

// owner 2026-12-16: «плохо, что кнопки нет» — a wrong number or a code that never came meant waiting ten minutes
test('telegram_login_can_be_started_again_at_any_step', async () => {
  const w = await web();
  const key = deriveKey(loadConfig({ ...TEST_ENV, DATA_DIR: w.dir }).appSecret, 'secrets');
  const ctx = { db: w.db, key, now: () => NOW } as unknown as LiveCtx;
  const start = () => w.post('/more/connections/telegram/start', {});
  const cancel = { message: LOGIN_CANCELLED };
  for (const [step, ask] of [['need_phone', 'phoneNumber'], ['need_code', 'phoneCode'], ['need_password', 'password']] as const) {
    await start();
    const auth = telegramAuth(ctx);
    assert.equal(auth.cancelled(), false);
    const answer = auth[ask](); const gone = assert.rejects(answer, cancel);
    await until(() => row(w).step === step);
    assert.match((await w.get('/more/connections')).body, /action="\/more\/connections\/telegram\/start"[^]*?Почати знову/, step);
    await start();
    await gone;
    assert.equal(row(w).step, 'start', 'the given-up login leaves the new one alone');
  }

  // pressed while Telegram checks the answer: a refusal that arrives later neither asks again nor shows an error
  let auth = telegramAuth(ctx);
  const code = auth.phoneCode();
  await until(() => row(w).step === 'need_code');
  await w.post('/more/connections/telegram/field', { field: 'code', value: '12345' });
  assert.equal(await code, '12345');
  await start();
  assert.equal(auth.cancelled(), true);
  assert.equal(await auth.onError(Object.assign(new Error('x'), { errorMessage: 'PHONE_CODE_INVALID' })), true);
  await assert.rejects(auth.phoneCode(), cancel);
  assert.deepEqual({ ...row(w) }, { step: 'start', error: null, hint: null });

  // an older login never answers the questions of a newer one; «Відключити» ends a login too
  const old = auth; auth = telegramAuth(ctx);
  const phone = auth.phoneNumber(); const ended = assert.rejects(phone, cancel);
  await until(() => row(w).step === 'need_phone');
  assert.equal(old.cancelled(), true); assert.equal(auth.cancelled(), false);
  await w.post('/more/connections/telegram/disconnect', {});
  await ended;
  assert.equal(row(w).step, 'stop');
});

// ---- the worker side, with fake messenger libraries: a press of «Підключити» / «Відключити» counts at once
async function rig() {
  const { EventEmitter } = await import('node:events');
  const { channelRunner } = await import('../src/channels/runner.ts');
  const { startTelegram, startWhatsApp } = await import('../src/channels/live.ts');
  const { getAdapter, unregisterChannel } = await import('../src/channels/registry.ts');
  const { markChannelConnected, markChannelLost } = await import('../src/domain/sync.ts');
  unregisterChannel('telegram'); unregisterChannel('whatsapp');
  const w = await web();
  const config = loadConfig({ ...TEST_ENV, DATA_DIR: w.dir });
  w.db.prepare("UPDATE channels SET status = 'disconnected', session_enc = NULL").run();
  const socks: any[] = []; const clients: any[] = []; const got: string[] = []; const lost: string[] = [];
  let download = async (): Promise<Buffer> => Buffer.from('x'); let signIn = async (_: any) => {};
  const wa = async () => ({
    default: (cfg: any) => { const s: any = { me: cfg.auth.creds.me, keys: cfg.auth.keys, ended: false, ev: new EventEmitter(), end() { s.ended = true; }, resyncAppState: async () => {} }; socks.push(s); return s; },
    initAuthCreds: () => ({}), BufferJSON: {}, DisconnectReason: { loggedOut: 401 }, Browsers: { ubuntu: () => [] }, downloadMediaMessage: () => download(),
  });
  const tg = async () => ({
    StringSession: class { save() { return 'S'; } }, NewMessage: class {},
    TelegramClient: class { destroyed = false; out = false; session = { save: () => 'S' }; constructor() { clients.push(this); }
      start(a: any) { return signIn(a); } async getMe() { return { id: 1 }; } async logOut() { this.out = true; } async destroy() { this.destroyed = true; } addEventHandler() {} async getDialogs() { return []; } },
  });
  const ctx: LiveCtx = { db: w.db, config, key: deriveKey(config.appSecret, 'secrets'), now: () => NOW,
    ingest: (_c, m) => { got.push(m.externalId); }, lost: (c, e) => { lost.push(`${c}:${e}`); markChannelLost(w.db, c, NOW, e); },
    connected: (c) => markChannelConnected(w.db, c, NOW), retitle() {}, forget() {} };
  const run = channelRunner(ctx, { whatsapp: (c) => startWhatsApp(c, wa), telegram: (c) => startTelegram(c, tg) });
  const pass = async () => { run(); await new Promise((r) => setTimeout(r, 20)); };
  const state = (ch: string) => w.db.prepare('SELECT l.step, c.status, c.session_enc IS NOT NULL AS saved FROM channel_login l JOIN channels c ON c.id = l.channel WHERE l.channel = ?').get(ch) as { step: string; status: string; saved: number };
  const press = (ch: string, what: 'start' | 'disconnect') => w.post(`/more/connections/${ch}/${what}`, {});
  /** the phone scanned the QR */
  const link = (s: any, me: string) => { s.ev.emit('creds.update', { me }); s.ev.emit('connection.update', { connection: 'open' }); };
  return { w, socks, clients, got, lost, pass, state, press, link, getAdapter, set: (o: { download?: typeof download; signIn?: typeof signIn }) => { download = o.download ?? download; signIn = o.signIn ?? signIn; } };
}

test('whatsapp_slow_qr_is_waited_for_and_a_new_press_replaces_the_connection', async () => {
  const r = await rig();
  await r.press('whatsapp', 'start');
  for (let i = 0; i < 4; i++) await r.pass(); // 20 s without an answer from WhatsApp
  assert.equal(r.socks.length, 1); assert.equal(r.socks[0].ended, false);
  r.socks[0].ev.emit('connection.update', { qr: 'A' });
  await r.pass();
  assert.equal(r.state('whatsapp').step, 'qr'); assert.equal(r.socks.length, 1);
  r.w.db.prepare("UPDATE channel_login SET step = 'start' WHERE channel = 'whatsapp'").run(); // an old QR, pressed again
  await r.press('whatsapp', 'start'); await r.pass();
  assert.equal(r.socks.length, 2); assert.equal(r.socks[0].ended, true);
  r.socks[0].ev.emit('connection.update', { qr: 'OLD' });
  assert.equal(r.state('whatsapp').step, 'start');
  // logged out on the phone: nothing is written back, and «Підключити» shows a new QR
  r.link(r.socks[1], 'me1'); await r.pass();
  assert.deepEqual({ ...r.state('whatsapp') }, { step: 'done', status: 'connected', saved: 1 });
  r.socks[1].ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 401 } } } });
  await r.socks[1].keys.set({ k: { a: 1 } });
  assert.equal(r.state('whatsapp').saved, 0); assert.deepEqual(r.lost, ['whatsapp:logged_out']);
  await r.press('whatsapp', 'start'); await r.pass();
  assert.equal(r.socks.length, 3); assert.equal(r.socks[2].me, undefined);
});

test('whatsapp_disconnect_counts_at_once', async () => {
  const r = await rig();
  await r.press('whatsapp', 'start'); await r.pass();
  const old = r.socks[0]; r.link(old, 'OLD'); await r.pass();
  const photo = { key: { remoteJid: '351900000001@s.whatsapp.net', id: 'p1' }, messageTimestamp: NOW / 1000, message: { imageMessage: {} } };
  const text = { ...photo, key: { ...photo.key, id: 't1' }, message: { conversation: 'ok' } };
  old.ev.emit('messages.upsert', { type: 'notify', messages: [text] });
  await until(() => r.got.length === 1);
  let finish = (_: Buffer) => {}; r.set({ download: () => new Promise<Buffer>((res) => { finish = res; }) });
  old.ev.emit('messages.upsert', { type: 'notify', messages: [photo, { ...text, key: { ...text.key, id: 't2' } }] });
  await r.press('whatsapp', 'disconnect');
  // before the worker's next pass: a late key, a late «open» and a photo that was being downloaded
  await old.keys.set({ k: { a: 1 } }); r.link(old, 'OLD'); finish(Buffer.from('x'));
  await new Promise((res) => setTimeout(res, 20));
  assert.deepEqual({ ...r.state('whatsapp') }, { step: 'stop', status: 'disconnected', saved: 0 });
  assert.deepEqual(r.got, ['t1']);
  // connected again at once: a clean login, not the old account
  await r.press('whatsapp', 'start'); await old.keys.set({ k: { b: 1 } }); await r.pass();
  assert.equal(old.ended, true); assert.equal(r.socks.length, 2); assert.equal(r.socks[1].me, undefined);
});

test('telegram_disconnect_or_restart_while_connecting_is_kept', async () => {
  const r = await rig();
  let done = () => {}; r.set({ signIn: () => new Promise<void>((res) => { done = res; }) });
  const { encrypt } = await import('../src/lib/crypto.ts');
  const key = deriveKey(loadConfig({ ...TEST_ENV, DATA_DIR: r.w.dir }).appSecret, 'secrets');
  // a worker restart with a saved session: connecting takes a while, «Відключити» is pressed meanwhile
  r.w.db.prepare("UPDATE channels SET session_enc = ? WHERE id = 'telegram'").run(encrypt('S', key));
  r.w.db.prepare("INSERT INTO channel_login(channel, step, updated_at) VALUES ('telegram', 'done', 1)").run();
  await r.pass(); await r.press('telegram', 'disconnect'); await r.pass();
  done(); await r.pass();
  assert.equal(r.state('telegram').step, 'stop'); assert.equal(r.state('telegram').saved, 0);
  assert.equal(r.clients.length, 1); assert.equal(r.clients[0].destroyed, true); assert.equal(r.clients[0].out, false);
  assert.equal(r.getAdapter('telegram'), undefined);
  // «Почати знову» while Telegram accepts the code: that login is signed out, the new one goes on, no «lost» notice
  r.lost.length = 0;
  await r.press('telegram', 'start'); await r.pass(); const first = done;
  await r.press('telegram', 'start'); await r.pass(); const second = done;
  first(); await r.pass();
  assert.equal(r.clients[1].out, true); assert.equal(r.state('telegram').saved, 0); assert.deepEqual(r.lost, []);
  second(); await r.pass();
  assert.deepEqual({ ...r.state('telegram') }, { step: 'done', status: 'connected', saved: 1 });
  assert.equal(r.clients.length, 3); assert.ok(r.getAdapter('telegram'));
  // connected: «Відключити» closes it
  await r.press('telegram', 'disconnect'); await r.pass();
  assert.equal(r.clients[2].destroyed, true); assert.equal(r.getAdapter('telegram'), undefined);
});
