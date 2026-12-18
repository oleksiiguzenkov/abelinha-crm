// Абелінья: honest «не вмію», the payments question, free questions, her name (spec 2026-12-18-abelinha-questions). A1–A25, A28, A29.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { NOW, freshDb, cakeId } from './helpers.ts';
import { vweb, shop, snapshot, ukrainianOnly, type VK, type VoiceAnswer } from './voicekit.ts';
import { talk } from './chatkit.ts';
import { createOrder, markPrepaid, closeOrder, cancelOrder, mustOrder, orderQuote } from '../src/domain/orders.ts';
import { createClient } from '../src/domain/clients.ts';
import { createProduct } from '../src/domain/catalog.ts';
import { getSettings } from '../src/domain/settings.ts';
import { withVia } from '../src/domain/via.ts';
import { paymentsIn } from '../src/voice/questions.ts';
import { OpenAiBrain } from '../src/voice/brain.ts';
import { NO_QUERY, normPeriod, type QuerySpec } from '../src/voice/free.ts';
import { zonedToUtc } from '../src/lib/time.ts';
import { migrate, type DB } from '../src/db/index.ts';
import { MIGRATIONS } from '../src/db/migrations.ts';
import type { Intent } from '../src/voice/types.ts';
import type { OpenAiClient } from '../src/ai/openai.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const NOISE = 'Не розчула, повторіть, будь ласка.';
const at = (date: string, time: string, sec = 0) => zonedToUtc(date, time) + sec * 1000;

/** an order for the client, its prepayment received at `when` */
function paid(db: DB, clientId: number, cents: number, when: number, o: { due?: string; today?: string; kg?: number } = {}): number {
  const today = o.today ?? '2026-11-01';
  const id = createOrder(db, { cakeId: cakeId(db, 'medovyk-chay'), weightG: (o.kg ?? 1) * 1000, dueDate: o.due ?? '2026-12-24', clientId }, { now: NOW, today }).id;
  markPrepaid(db, id, cents, mustOrder(db, id).version, { now: when, today });
  return id;
}
/** money is written with a no-break space: compared with a plain one */
const sp = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');
const norm = (r: VoiceAnswer): VoiceAnswer => ({ ...r, say: sp(r.say ?? ''), ...(r.info ? { info: { title: r.info.title, lines: r.info.lines.map(sp) } } : {}) });
const ask = async (w: VK, text: string, i: Partial<Intent>, dialog?: string) => norm(await w.turn(text, i, dialog));
const free = async (w: VK, text: string, q: Partial<QuerySpec>): Promise<VoiceAnswer> => { w.brain.queries.push(q); return norm(await w.turn(text, { kind: 'free' })); };

// ---------- 1. honest replies

test('noise still says не розчула', async () => {
  const w = await vweb(); shop(w.db);
  for (const r of [await w.turn(''), await w.turn('   '), await w.turn('ммм', { kind: 'unclear' }), await w.turn('е-е', { kind: 'unclear' })]) {
    assert.equal(r.say, NOISE); assert.equal(r.listen, true);
  }
});

test('unclear but heard is honest', async () => {
  const w = await vweb(); shop(w.db);
  const before = snapshot(w.db);
  const r = await w.turn('Сьогодні отримала передоплату. Скільки вона складала?', { kind: 'unclear' });
  assert.notEqual(r.say, NOISE);
  assert.match(r.say, /^Почула: «Сьогодні отримала передоплату\. Скільки вона складала\?»\. Такого я поки не вмію\./);
  assert.equal(r.heard, 'Сьогодні отримала передоплату. Скільки вона складала?');
  assert.equal(snapshot(w.db), before);
  // in the middle of her question the words are quoted and the draft is kept
  const q = await w.turn('команда', { action: 'order_create', cake: 'Медовик' });
  const m = await w.turn('щось зовсім інше тут', { kind: 'unclear' }, q.dialog);
  // owner 2026-12-18 (no loops): the quote and a hint, not the same question again
  assert.match(m.say, /^Почула: «щось зовсім інше тут»\. Скажіть день/); assert.notEqual(m.say, q.say); assert.equal(m.listen, true);
  assert.equal((await w.turn('завтра', { kind: 'answer', relDays: 1 }, q.dialog)).say, 'Яка вага?');
});

test('cant names what she can', async () => {
  const w = await vweb(); shop(w.db);
  const r = await w.turn('зроби мені каву', { kind: 'cant' });
  assert.match(r.say, /^Почула: «зроби мені каву»\. Такого я поки не вмію\. Я можу, наприклад, записати нове замовлення, відмітити передоплату, сказати, що купити, або скільки оплат прийшло сьогодні\.$/);
  assert.deepEqual(ukrainianOnly(w.said), []);
});

test('long quote is cut', async () => {
  const w = await vweb(); shop(w.db);
  const long = 'Слухай '.repeat(30).trim();
  const r = await w.turn(long, { kind: 'cant' });
  const q = /«(.*)»/.exec(r.say)![1];
  assert.ok(q.length <= 80 && q.endsWith('…'), q);
  assert.equal(r.heard, long);
});

// ---------- 2. q_paid

test('q_paid today prepayment', async () => {
  const w = await vweb(); const s = shop(w.db); // Олена: 20 € prepaid at NOW (11 December)
  const r = await ask(w, 'Сьогодні отримала передоплату. Скільки вона складала?', { action: 'q_paid', relDays: 0 });
  assert.equal(r.say, 'Сьогодні отримано 20,00 €: 1 передоплата.');
  assert.equal(mustOrder(w.db, s.olenaOrder).prepaid_cents, 2000);
  assert.deepEqual(r.info, { title: 'Оплати', lines: ['Олена — Медовик 1,2 кг, на 19 грудня: передоплата 20,00 €'] });
  assert.equal(r.card, undefined);
  // no period said at all → today too
  assert.equal((await ask(w, 'скільки оплат', { action: 'q_paid' })).say, 'Сьогодні отримано 20,00 €: 1 передоплата.');
});

test('q_paid lisbon day boundaries', async () => {
  const w = await vweb(); const s = shop(w.db);
  paid(w.db, s.mira, 1000, at('2026-12-10', '23:59', 59));
  paid(w.db, s.mira, 300, at('2026-12-11', '00:00'));
  paid(w.db, s.mira, 500, at('2026-12-11', '23:59', 59));
  assert.equal((await ask(w, 'скільки сьогодні', { action: 'q_paid', relDays: 0 })).say, 'Сьогодні отримано 28,00 €: 3 передоплати.');
  assert.equal((await ask(w, 'а вчора', { action: 'q_paid', relDays: -1 })).say, 'Вчора отримано 10,00 €: 1 передоплата.');
});

test('q_paid dst day', () => {
  const db = freshDb(); const c = createClient(db, 'Ліна', '', NOW);
  paid(db, c, 100, Date.UTC(2026, 2, 29, 0, 30), { today: '2026-03-01', due: '2026-04-10' });
  paid(db, c, 200, Date.UTC(2026, 2, 29, 23, 30), { today: '2026-03-01', due: '2026-04-10' }); // 00:30 WEST on the 30th
  assert.deepEqual(paymentsIn(db, '2026-03-29', '2026-03-29', null).map((p) => p.cents), [100]);
  assert.deepEqual(paymentsIn(db, '2026-03-30', '2026-03-30', null).map((p) => p.cents), [200]);
});

test('q_paid week boundaries', async () => {
  const w = await vweb(); const s = shop(w.db);
  paid(w.db, s.mira, 700, at('2026-12-05', '00:00'));
  paid(w.db, s.mira, 900, at('2026-12-04', '23:59', 59));
  const r = await ask(w, 'скільки за тиждень', { action: 'q_paid', period: 'week' });
  assert.equal(r.say, 'З 5 по 11 грудня отримано 27,00 €: 2 передоплати.');
  assert.equal(r.info!.lines.length, 2);
});

test('q_paid month boundaries', async () => {
  const w = await vweb(); const s = shop(w.db); // Олена's 20 € is on 11 December
  paid(w.db, s.mira, 100, at('2026-11-01', '00:00'));
  paid(w.db, s.mira, 200, at('2026-11-30', '23:59', 59));
  paid(w.db, s.mira, 400, at('2026-10-31', '23:59', 59), { today: '2026-10-01' });
  paid(w.db, s.mira, 800, at('2026-12-01', '00:00'));
  assert.equal((await ask(w, 'за листопад', { action: 'q_paid', period: 'month', month: '2026-11' })).say, 'За листопад отримано 3,00 €: 2 передоплати.');
  assert.equal((await ask(w, 'за листопад', { action: 'q_paid', month: '2026-11' })).say, 'За листопад отримано 3,00 €: 2 передоплати.');
  assert.equal((await ask(w, 'цього місяця', { action: 'q_paid', period: 'month' })).say, 'За грудень отримано 28,00 €: 2 передоплати.');
});

test('q_paid yesterday', async () => {
  const w = await vweb(); const s = shop(w.db);
  paid(w.db, s.mira, 1500, at('2026-12-10', '09:00'));
  paid(w.db, s.mira, 2500, at('2026-12-09', '09:00'));
  assert.equal((await ask(w, 'вчора', { action: 'q_paid', relDays: -1 })).say, 'Вчора отримано 15,00 €: 1 передоплата.');
  // a weekday = the latest such day: Wednesday 9 December
  assert.equal((await ask(w, 'в середу', { action: 'q_paid', weekday: 3 })).say, '9 грудня отримано 25,00 €: 1 передоплата.');
});

test('q_paid counts final payments', async () => {
  const w = await vweb(); const s = shop(w.db);
  const ctx = { now: NOW, today: '2026-12-11', settings: getSettings(w.db) };
  // Олена's order closed today with the balance paid
  const o = mustOrder(w.db, s.olenaOrder);
  const price = orderQuote(w.db, o, ctx.settings).priceCents;
  closeOrder(w.db, o.id, { realWeightG: 1200, method: 'cash' }, o.version, ctx);
  // a zero balance on close is not a payment
  const z = paid(w.db, s.mira, price, at('2026-12-01', '10:00'), { kg: 1.2 });
  closeOrder(w.db, z, { realWeightG: 1200, method: 'cash', balancePaidCents: 0 }, mustOrder(w.db, z).version, ctx);
  // a cancelled order's prepayment counts on its day
  const c = paid(w.db, s.mira, 500, at('2026-12-11', '08:00'));
  cancelOrder(w.db, c, { kind: 'keep' }, mustOrder(w.db, c).version, ctx);
  const r = await ask(w, 'скільки сьогодні', { action: 'q_paid', relDays: 0 });
  const balance = price - 2000;
  assert.equal(r.say, `Сьогодні отримано ${((2000 + balance + 500) / 100).toFixed(2).replace('.', ',')} €: 2 передоплати і 1 остаточна оплата.`);
  assert.ok(r.info!.lines.some((l) => l.includes(`остаточна оплата ${(balance / 100).toFixed(2).replace('.', ',')} €`)));
  assert.equal(r.info!.lines.filter((l) => l.includes('остаточна')).length, 1);
});

test('q_paid client two matches asks', async () => {
  const w = await vweb(); const s = shop(w.db);
  paid(w.db, s.mira, 1000, at('2026-11-20', '10:00'));
  paid(w.db, s.mira, 500, at('2026-12-02', '10:00'));
  const r = await ask(w, 'скільки заплатила Міра', { action: 'q_paid', client: 'Міра' });
  assert.equal(r.say, 'За весь час від Міри отримано 15,00 €: 2 передоплати.');
  assert.equal(r.link!.href, `/clients/${s.mira}`);
  // a second «Міра» (another id): she asks which, never picks one
  const other = createClient(w.db, 'Міра', '', NOW);
  paid(w.db, other, 7000, at('2026-12-03', '10:00'));
  const q = await ask(w, 'скільки заплатила Міра', { action: 'q_paid', client: 'Міра' });
  assert.equal(q.card, undefined); assert.equal(q.choices!.length, 2);
  const c = norm(await w.choose(q.dialog, other));
  assert.equal(c.say, 'За весь час від Міри отримано 70,00 €: 1 передоплата.');
});

test('q_paid zero', async () => {
  const w = await vweb(); shop(w.db);
  const r = await ask(w, 'скільки вчора', { action: 'q_paid', relDays: -1 });
  assert.equal(r.say, 'Вчора оплат не було.');
  assert.equal(r.info, undefined);
});

test('q_paid unknown client', async () => {
  const w = await vweb(); shop(w.db);
  assert.equal((await ask(w, 'скільки заплатила Зоя', { action: 'q_paid', client: 'Зоя' })).say, 'Зої немає серед клієнтів.');
});

// ---------- 3. free questions

test('free unpaid december', async () => {
  const w = await vweb(); const s = shop(w.db);
  const st = getSettings(w.db);
  const owed = (id: number) => { const o = mustOrder(w.db, id); return orderQuote(w.db, o, st).priceCents - o.prepaid_cents; };
  const total = owed(s.miraOrder) + owed(s.olenaOrder) + owed(s.napOrder);
  const r = await free(w, 'хто ще не доплатив за грудень?', { subject: 'orders', from: '2026-12-01', to: '2026-12-31', owes: true, measure: 'list' });
  assert.equal(r.say, `Ще не доплатили, за грудень: 3 замовлення, разом ${(total / 100).toFixed(2).replace('.', ',')} €.`);
  assert.equal(r.info!.lines.length, 3);
  assert.ok(r.info!.lines.some((l) => l.startsWith('Міра — Медовик 1,5 кг, 19 грудня, Нове, доплатити')));
  assert.equal(r.card, undefined);
  // a November order with a balance is not in December
  createOrder(w.db, { cakeId: s.medovyk, weightG: 1000, dueDate: '2026-11-28', clientId: s.mira }, { now: NOW, today: '2026-11-01' });
  assert.equal((await free(w, 'хто ще не доплатив за грудень?', { subject: 'orders', from: '2026-12-01', to: '2026-12-31', owes: true })).info!.lines.length, 3);
});

test('free count medovyk month', async () => {
  const w = await vweb(); const s = shop(w.db); // 2 Медовик + 1 Наполеон in December
  const c = createOrder(w.db, { cakeId: s.medovyk, weightG: 1000, dueDate: '2026-12-22', clientId: s.mira }, { now: NOW, today: '2026-12-11' }).id;
  cancelOrder(w.db, c, { kind: 'keep' }, mustOrder(w.db, c).version, { now: NOW, today: '2026-12-11' });
  const r = await free(w, 'скільки медовиків цього місяця?', { subject: 'orders', from: '2026-12-01', to: '2026-12-31', cake: 'Медовик', measure: 'count' });
  assert.equal(r.say, 'Замовлення «Медовик», за грудень: 2 замовлення.');
});

test('free not answerable', async () => {
  const w = await vweb(); shop(w.db);
  w.brain.queries.push({ answerable: false });
  const r = await w.turn('що мені написала Міра вчора?', { kind: 'free' });
  assert.equal(r.say, 'Почула: «що мені написала Міра вчора?». На це в CRM даних немає — я не вгадуватиму.');
});

test('free sends only her words', async () => {
  const w = await vweb(); shop(w.db);
  const before = snapshot(w.db);
  await free(w, 'хто ще не доплатив?', { subject: 'orders', owes: true });
  assert.equal(snapshot(w.db), before);
  const sent = JSON.stringify(w.brain.queryInputs);
  assert.deepEqual(w.brain.queryInputs.map((x) => x.utterance), ['хто ще не доплатив?']);
  for (const leak of ['Олена', 'Міра', '20,00', 'Olá']) assert.ok(!sent.includes(leak), leak);
});

test('free never reads chat text', async () => {
  const w = await vweb(); const s = shop(w.db);
  const chat = talk(w.db, 'whatsapp', [['in', 'ТАЄМНИЙ-ТЕКСТ-123']], { chat: 'mira2@s.whatsapp.net', title: 'Міра' });
  w.db.prepare('UPDATE chats SET hidden = 1, client_id = ? WHERE id = ?').run(s.mira, chat);
  const answers = [
    await free(w, 'що замовила Міра?', { subject: 'orders', client: 'Міра', measure: 'list' }),
    await free(w, 'скільки заплатила Міра?', { subject: 'payments', client: 'Міра' }),
  ];
  for (const a of answers) assert.ok(!JSON.stringify(a).includes('ТАЄМНИЙ') && !JSON.stringify(a).includes('Olá'));
  assert.match(answers[0].say, /^Замовлення для Міри, за весь час: 1 замовлення\.$/);
});

test('free bad dates', async () => {
  assert.deepEqual(normPeriod('2026-13-01', 'вчора'), { from: null, to: null });
  assert.deepEqual(normPeriod('2026-12-31', '2026-12-01'), { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(normPeriod('2020-01-01', '2026-12-31'), { from: '2025-11-26', to: '2026-12-31' });
  const w = await vweb(); shop(w.db);
  const r = await free(w, 'скільки замовлень', { subject: 'orders', from: '31.12.2026', to: '2026-12-01', measure: 'count' });
  assert.equal(r.status, 200);
  assert.equal(r.say, 'Замовлення, до 1 грудня: немає.');
});

test('free ai down', async () => {
  const w = await vweb(); shop(w.db);
  w.brain.intents.push({ kind: 'free' });
  const real = w.brain.query.bind(w.brain);
  w.brain.query = async () => { throw new Error('ai_down'); };
  const r = await w.call('/voice/turn', { text: 'хто не доплатив?', dialog: '' });
  assert.equal(r.status, 503); assert.equal(r.say, 'Зараз не можу зрозуміти — спробуйте трохи пізніше.');
  w.brain.query = real;
});

test('free payments equals q_paid', async () => {
  const w = await vweb(); const s = shop(w.db);
  paid(w.db, s.mira, 1234, at('2026-12-08', '10:00'));
  const a = await ask(w, 'за тиждень', { action: 'q_paid', period: 'week' });
  const b = await free(w, 'скільки грошей прийшло за тиждень', { subject: 'payments', from: '2026-12-05', to: '2026-12-11', measure: 'sum_paid' });
  assert.equal(b.say, a.say); assert.deepEqual(b.info, a.info);
});

test('free products and same names', async () => {
  const w = await vweb(); const s = shop(w.db);
  createProduct(w.db, { name: 'Борошно', base_unit: 'g', pack_qty: 1000, store: 'Lidl', price_cents: 89 }, NOW);
  const p = await free(w, 'скільки коштує борошно', { subject: 'products', product: 'борошно' });
  assert.equal(p.say, 'Борошно — 0,89 € за 1000 г, Lidl.');
  // two clients called «Міра», different ids: both counted, and she says so
  const other = createClient(w.db, 'Міра', '', NOW);
  createOrder(w.db, { cakeId: s.medovyk, weightG: 2000, dueDate: '2026-12-23', clientId: other }, { now: NOW, today: '2026-12-11' });
  const r = await free(w, 'що замовила Міра', { subject: 'orders', client: 'Міра', measure: 'count' });
  assert.equal(r.say, 'Клієнтів з іменем Міра — 2, рахую всіх. Замовлення для Міри, за весь час: 2 замовлення.');
  const c = await free(w, 'скільки коштує медовик', { subject: 'cakes', cake: 'Медовик' });
  assert.match(c.say, /^Медовик — \d+,\d\d € за кг\.$/);
});

test('question without action goes free', async () => {
  const w = await vweb(); shop(w.db);
  w.brain.queries.push({ subject: 'orders', measure: 'count', from: '2026-12-19', to: '2026-12-19' });
  const r = await w.turn('скільки тортів у суботу', { kind: 'question', action: null });
  assert.match(r.say, /^Замовлення, 19 грудня: 2 замовлення\.$/);
  assert.equal(w.brain.queryInputs.length, 1);
});

test('query uses voice task', async () => {
  const calls: { system: string; text: string }[] = [];
  const ai = { voiceIntent: async (system: string, text: string) => { calls.push({ system, text }); return NO_QUERY; } } as unknown as OpenAiClient;
  const q = await new OpenAiBrain(ai).query('хто не доплатив?', { today: '2026-12-11', weekday: 'пʼятниця', action: null, asked: null });
  assert.deepEqual(q, NO_QUERY);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].text, 'Today: 2026-12-11 (пʼятниця).\nThe owner asked: «хто не доплатив?»');
  const src = fs.readFileSync(path.join(ROOT, 'src/ai/openai.ts'), 'utf8');
  assert.match(src, /voiceIntent<T extends z\.ZodType>\(system: string, text: string, schema: T\)[^]*?this\.parse\('voice'/);
});

// ---------- 4. her name

test('no old spelling', async () => {
  const OLD = new RegExp('Абел\u0438н');
  const bad: string[] = [];
  const walk = (p: string) => {
    const st = fs.statSync(p);
    if (st.isDirectory()) { for (const f of fs.readdirSync(p)) walk(path.join(p, f)); return; }
    if (!/\.(ts|js|css|md|sh|html|json|webmanifest)$/.test(p)) return;
    if (OLD.test(fs.readFileSync(p, 'utf8'))) bad.push(path.relative(ROOT, p));
  };
  for (const p of ['src', 'public', 'tests', 'e2e', 'scripts/e2e-server.sh', 'README.md', 'OPERATOR.md', 'DESIGN.md']) walk(path.join(ROOT, p));
  assert.deepEqual(bad, []);
  const w = await vweb();
  const page = (await w.get('/')).body;
  for (const s of ['aria-label="Абелінья — голосовий помічник"', '>Абелінья</h2>', 'Написати Абеліньї']) assert.ok(page.includes(s), s);
});

test('migration renames via marker', async () => {
  const w = await vweb(); const s = shop(w.db);
  const ctx = { now: NOW, today: '2026-12-11' };
  withVia('voice', () => markPrepaid(w.db, s.miraOrder, 1000, mustOrder(w.db, s.miraOrder).version, ctx));
  const last = w.db.prepare('SELECT text FROM order_events WHERE order_id = ? ORDER BY id DESC LIMIT 1').get(s.miraOrder) as { text: string };
  assert.equal(sp(last.text), 'передоплату отримано: 10,00 € — через Абелінью.');
  // an old row written before the rename, and one that only mentions the name otherwise
  const old = 'передоплату отримано: 5,00 € — через Абел\u0438нью.';
  const other = 'нотатка: Абел\u0438нья';
  w.db.prepare("INSERT INTO order_events(order_id, at, kind, text) VALUES (?, ?, 'note', ?), (?, ?, 'note', ?)").run(s.olenaOrder, NOW, old, s.olenaOrder, NOW, other);
  w.db.pragma('user_version = 25');
  assert.equal(migrate(w.db), MIGRATIONS.length - 25, 'migration 26 and every later one ran');
  const texts = (w.db.prepare('SELECT text FROM order_events WHERE order_id = ? ORDER BY id').all(s.olenaOrder) as { text: string }[]).map((x) => x.text);
  assert.ok(texts.map(sp).includes('передоплату отримано: 5,00 € — через Абелінью.'));
  assert.ok(texts.includes(other), 'other text is untouched');
});
