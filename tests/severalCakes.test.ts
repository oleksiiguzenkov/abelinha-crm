// Several cakes in one conversation (spec 2026-12-16-several-cakes): one card and one order per cake, read again without copies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW, TODAY, cakeId } from './helpers.ts';
import { talk } from './chatkit.ts';
import { runChat, proposalInput, getProposal, openProposals, confirmProposal, rejectProposal, snoozeProposal, acceptPaid, type Proposal } from '../src/domain/proposals.ts';
import { checkEntries } from '../src/domain/agreementEntries.ts';
import { FakeAi, type AgreementT } from '../src/ai/client.ts';
import { getOrder, closeOrder } from '../src/domain/orders.ts';
import { listCakes, setCakeArchived } from '../src/domain/catalog.ts';
import type { DB } from '../src/db/index.ts';

type Entry = Partial<AgreementT>;
const ctx = { now: NOW, today: TODAY };
const count = (db: DB, sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { n: number }).n;
const notes = (db: DB) => (db.prepare("SELECT body FROM notifications WHERE kind LIKE 'proposal_%' ORDER BY id").all() as { body: string }[]).map((r) => r.body);
const data = (p: Proposal) => JSON.parse(p.payload) as AgreementT;
const cards = (db: DB, chatId: number) => openProposals(db, chatId).sort((a, b) => a.id - b.id);
const names = (db: DB, chatId: number) => cards(db, chatId).map((p) => data(p).cakeName);
const confirm = (db: DB, pid: number, token = `tok-${pid}`) => confirmProposal(db, pid, proposalInput(db, getProposal(db, pid)!), { ...ctx, formToken: token, expectedPriceCents: null });

/** The owner's conversation of 2026-12-16, shortened, without names, numbers or addresses. */
export const CHAT: [('in' | 'out'), string][] = [
  ['in', 'Здравствуйте! Можете сделать красный бархат с вишней? Если нет, то шоколадный с вишней и белым кремом'],
  ['out', 'Торты: Медовик 33€/кг, Красный бархат 40€/кг, Наполеон 35€/кг, Эстерхази 40€/кг, Сникерс 45€/кг'],
  ['out', 'Да, я готовлю красный бархат. С вишней стоимость будет 45€/кг'],
  ['in', 'Муж говорит, ещё и медовик. Можно пожалуйста по 1.5 кг?'],
  ['out', 'Ок, я чуть позже напишу вам, сориентирую на какой день'],
  ['in', '❤️'],
  ['out', 'Здравствуйте, на 19.12 смогу подготовить тортики. Если вам подходит, предоплату на МВ?'],
  ['in', 'Да, конечно, сколько и куда?'],
  ['out', '50€'],
];
function kit() {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const velvet = cakeId(db, 'chervony-oksamyt'); const honey = cakeId(db, 'medovyk-chay');
  const V: Entry = { cakeId: velvet, cakeName: 'Червоний оксамит', weightKg: 1.5, dueDate: '2026-12-19', wishes: 'з вишнею', agreedPriceEur: 45, quote: 'Можете сделать красный бархат с вишней?' };
  const H: Entry = { cakeId: honey, cakeName: 'Медовик', weightKg: 1.5, dueDate: '2026-12-19', quote: 'Муж говорит, ещё и медовик. Можно пожалуйста по 1.5 кг?' };
  const read = (next: Entry[], o: { force?: boolean; now?: number } = {}) => { ai.agreements.push(next); return (chatId: number) => runChat(db, ai, chatId, { now: NOW, ...o }); };
  const say = (lines: [('in' | 'out'), string][]) => talk(db, 'whatsapp', lines);
  return { db, ai, velvet, honey, V, H, read, say };
}
async function two() { const k = kit(); const chatId = k.say(CHAT); await k.read([k.V, k.H])(chatId); const [a, b] = cards(k.db, chatId); return { ...k, chatId, a, b }; }

test('two_cakes_two_cards', async () => {
  const { db, chatId, velvet, honey, a, b } = await two();
  assert.equal(cards(db, chatId).length, 2);
  assert.deepEqual([a, b].map((p) => { const i = proposalInput(db, p); return [p.kind, i.cakeId, i.weightG, i.dueDate, i.unitPriceCents, i.notes]; }),
    [['new', velvet, 1500, '2026-12-19', 4500, 'Побажання: з вишнею'], ['new', honey, 1500, '2026-12-19', null, '']]);
  assert.match(a.quote_text, /красный бархат/); assert.match(b.quote_text, /медовик/);
  assert.deepEqual(notes(db), ['Червоний оксамит · WhatsApp', 'Медовик · WhatsApp'], 'one cake in each notification');
  assert.deepEqual(openProposals(db, chatId).map((p) => p.id), [a.id, b.id], 'shown in the order of the conversation');
});

test('reading_again_adds_nothing', async () => {
  const { db, chatId, V, H, read, say, a, b } = await two();
  say([['out', 'Вот место, где можно забрать']]);
  // the model words the names and the wish differently, and forgets the date once
  await read([{ ...H, cakeName: 'Медовик классический', dueDate: null }, { ...V, cakeName: 'Красный бархат', wishes: 'вишня всередині' }])(chatId);
  assert.deepEqual(cards(db, chatId).map((p) => p.id), [a.id, b.id]);
  assert.deepEqual(names(db, chatId), ['Червоний оксамит', 'Медовик']);
  assert.equal(data(getProposal(db, b.id)!).dueDate, '2026-12-19', 'a known date is not lost');
  assert.equal(data(getProposal(db, a.id)!).wishes, 'вишня всередині', 'the wish is not piled up');
  await read([V, H], { force: true })(chatId);
  assert.equal(count(db, 'SELECT COUNT(*) n FROM proposals'), 2); assert.equal(notes(db).length, 2, 'no new notification');
});

test('three_cakes_pieces_and_dates', async () => {
  const { db, V, H, read, say } = kit(); const macarons = cakeId(db, 'macarons');
  const chatId = say(CHAT);
  await read([V, { ...H, dueDate: '2026-12-22' }, { cakeId: macarons, cakeName: 'Макарони', qty: 12, weightKg: null, dueDate: '2026-12-19' }])(chatId);
  const c = cards(db, chatId); assert.equal(c.length, 3);
  assert.deepEqual(c.map((p) => data(p).dueDate), ['2026-12-19', '2026-12-22', '2026-12-19']);
  const made = c.map((p) => getOrder(db, confirm(db, p.id).orderId)!);
  assert.deepEqual(made.map((o) => [o.unit, o.weight_g, o.qty, o.due_date]), [['kg', 1500, null, '2026-12-19'], ['kg', 1500, null, '2026-12-22'], ['piece', null, 12, '2026-12-19']]);
});

const entry = (a: Entry): AgreementT => ({ kind: 'new_order', cakeName: '', cakeId: null, weightKg: null, qty: null, packagingLabel: '', packagingEur: null, decorLabel: '', decorEur: null, dueDate: null, dueTime: null, recipient: '', quote: '', quoteUk: '', separateFromLinked: false, ownerAgreed: true, clientLang: 'uk', ...a });

test('server_checks_entries', () => {
  const { db, velvet, honey } = kit();
  const run = (...a: Entry[]) => checkEntries(a.map(entry), listCakes(db), []).map((e) => [e.cakeId, e.cakeName, e.weightKg, e.qty]);
  assert.deepEqual(run({ cakeId: 99999, cakeName: 'Павлова велика', weightKg: 1 }), [[null, 'Павлова велика', 1, null]], 'an unknown id is dropped');
  assert.deepEqual(run({ cakeId: null, cakeName: 'торт «медовик»', weightKg: 1 }), [[honey, 'Медовик', 1, null]], 'the same name is the listed cake');
  assert.deepEqual(run({ cakeName: 'Червоний оксамит і Медовик', weightKg: 1.5, qty: 2 }), [[velvet, 'Червоний оксамит', 1.5, null], [honey, 'Медовик', 1.5, null]], 'never two cakes in one entry');
  assert.equal(run({ cakeName: 'Шоколадний Наполеон з вишнею і маком' }).length, 1, 'a longer listed name is one cake');
  assert.equal(run({ cakeId: honey, weightKg: 1.5 }, { cakeId: honey, weightKg: 1.5 }).length, 1, 'the same entry twice');
  assert.equal(run({ cakeId: honey, weightKg: 1.5 }, { cakeId: honey, weightKg: 1.5, copy: 2 }).length, 2, 'two identical cakes');
  assert.equal(run({ cakeId: honey, weightKg: 1 }, { cakeId: honey, weightKg: 2 }).length, 2, 'two sizes');
  assert.deepEqual(run({ kind: 'none' }, { ownerAgreed: false }), []);
  setCakeArchived(db, honey, true);
  assert.deepEqual(run({ cakeId: honey, cakeName: 'Медовик' }), [[null, 'Медовик', null, null]], 'an archived cake cannot be picked');
  const bad = checkEntries([entry({ cakeId: velvet, dueDate: '2026-02-31', dueTime: '25:00', weightKg: -1, wishes: ' з\u0000 вишнею\n' })], listCakes(db), [])[0];
  assert.deepEqual([bad.dueDate, bad.dueTime, bad.weightKg, bad.wishes], [null, null, null, 'з вишнею']);
});

test('entries_cut_at_ten', async () => {
  for (const [n, want] of [[10, 10], [11, 10]]) {
    const { db, read, say } = kit(); const chatId = say(CHAT);
    await read(listCakes(db).slice(0, n).map((c) => ({ cakeId: c.id, cakeName: c.name })))(chatId);
    assert.equal(cards(db, chatId).length, want, String(n));
  }
});

test('card_matching_rules', async () => {
  const { db, chatId, V, H, read, b } = await two();
  // a cake that is not in the list, beside a listed one
  const own = { cakeId: null, cakeName: 'Спартак', weightKg: 1, dueDate: null };
  await read([V, H, own], { force: true })(chatId);
  assert.equal(cards(db, chatId).length, 3);
  const spartak = cards(db, chatId)[2].id;
  await read([V, H, { ...own, cakeName: 'торт «спартак»', dueDate: '2026-12-20' }], { force: true })(chatId);
  assert.equal(cards(db, chatId).length, 3); assert.equal(data(getProposal(db, spartak)!).dueDate, '2026-12-20', 'the missing date is filled in');
  // a new weight updates, another date is another card and the old one is replaced
  await read([V, { ...H, weightKg: 2 }, own], { force: true })(chatId);
  assert.equal(data(getProposal(db, b.id)!).weightKg, 2); assert.equal(cards(db, chatId).length, 3);
  await read([V, { ...H, dueDate: '2026-12-23' }, own], { force: true })(chatId);
  assert.equal(getProposal(db, b.id)!.status, 'dismissed');
  assert.deepEqual(cards(db, chatId).map((p) => data(p).dueDate), ['2026-12-19', '2026-12-20', '2026-12-23']);
  // two identical cakes: two cards, read again still two
  const k = kit(); const c2 = k.say(CHAT);
  for (let i = 0; i < 2; i++) await k.read([k.H, { ...k.H, copy: 2 }], { force: true })(c2);
  assert.equal(cards(k.db, c2).length, 2);
});

/** A card as production stored it before this release: one payload, two names, no id. */
function oldCard(db: DB, chatId: number, cakeName: string, o: Entry = {}): number {
  const last = (db.prepare('SELECT MAX(id) m FROM messages WHERE chat_id = ?').get(chatId) as { m: number }).m;
  const { wishes: _w, agreedPriceEur: _p, copy: _c, ...a } = { ...entry({ cakeName, weightKg: 1.5, qty: 2, dueDate: '2026-12-19', quote: 'Можно пожалуйста по 1.5 кг?' }), ...o };
  return Number(db.prepare("INSERT INTO proposals(chat_id, kind, payload, anchor_message_id, fingerprint, quote_text, created_at) VALUES (?, 'new', ?, ?, ?, ?, ?)").run(chatId, JSON.stringify(a), last, cakeName, a.quote, NOW - 1000).lastInsertRowid);
}

test('glued_cards_replaced', async () => {
  const { db, V, H, read, say } = kit(); const chatId = say(CHAT);
  const old = [oldCard(db, chatId, 'Червоний оксамит і Медовик'), oldCard(db, chatId, 'Красный бархат с вишней и медовик')];
  db.prepare('UPDATE chats SET ai_checked_upto = 100000 WHERE id = ?').run(chatId);
  // the lead's forced check on production
  assert.ok(await read([V, H], { force: true })(chatId));
  assert.deepEqual(old.map((id) => getProposal(db, id)!.status), ['dismissed', 'dismissed']);
  assert.deepEqual(names(db, chatId), ['Червоний оксамит', 'Медовик']);
  assert.equal(count(db, 'SELECT COUNT(*) n FROM negative_examples'), 0, 'a replaced card is not «not an order»');
});

test('dropped_cake_replaced', async () => {
  const { db, chatId, V, read, say, a, b } = await two();
  say([['in', 'Медовик всё-таки не нужен'], ['out', 'Хорошо']]);
  await read([V])(chatId);
  assert.deepEqual([a, b].map((p) => getProposal(db, p.id)!.status), ['open', 'dismissed']);
});

test('empty_reading_keeps_cards', async () => {
  const { db, chatId, read, say } = await two();
  say([['in', 'Спасибо!']]);
  await read([])(chatId); await read([{ kind: 'change', cakeName: '' }], { force: true })(chatId);
  assert.equal(cards(db, chatId).length, 2);
  // the sentence a card came from slid out of the 30 messages the AI sees: the card stays
  say(Array.from({ length: 31 }, (_, i) => ['in', `повідомлення ${i}`] as ['in', string]));
  await read([{ cakeId: cakeId(db, 'fraisier'), cakeName: 'Фрезьє' }])(chatId);
  assert.deepEqual(names(db, chatId), ['Червоний оксамит', 'Медовик', 'Фрезьє']);
});

test('confirm_first_read_again_confirm_second', async () => {
  const { db, chatId, V, H, read, say, a, b } = await two();
  const first = confirm(db, a.id).orderId;
  assert.equal(getProposal(db, b.id)!.status, 'open');
  say([['in', 'Спасибо, жду!']]);
  // whatever the model makes of it: nothing, the first order again, both again
  for (const next of [[], [V], [{ ...V, separateFromLinked: true }, H]]) {
    await read(next, { force: true })(chatId);
    const p = getProposal(db, b.id)!; const i = proposalInput(db, p);
    assert.deepEqual([p.status, p.kind, i.cakeId, i.weightG, i.dueDate], ['open', 'new', H.cakeId, 1500, '2026-12-19']);
    assert.match(p.quote_text, /медовик/);
    assert.equal(count(db, 'SELECT COUNT(*) n FROM proposals'), 2, 'no change card, no copy');
  }
  const second = confirm(db, b.id).orderId;
  assert.notEqual(first, second);
  const [o1, o2] = [getOrder(db, first)!, getOrder(db, second)!];
  assert.deepEqual([o1.cake_name, o1.unit_price_cents, o1.notes, o2.cake_name, o2.unit_price_cents], ['Червоний оксамит', 4500, 'Побажання: з вишнею', 'Медовик', 3300]);
  assert.equal(o1.chat_id, o2.chat_id); assert.equal(o1.client_id, o2.client_id, 'one client');
  assert.equal(cards(db, chatId).length, 0); assert.equal(count(db, 'SELECT COUNT(*) n FROM outbox'), 0);
});

test('reject_and_snooze_per_cake', async () => {
  const { db, chatId, V, H, read, say, a, b } = await two();
  rejectProposal(db, a.id, NOW);
  assert.equal(getProposal(db, b.id)!.status, 'open');
  say([['in', 'Добре']]);
  await read([V, H])(chatId);
  assert.deepEqual([a, b].map((p) => getProposal(db, p.id)!.status), ['rejected', 'open']);
  assert.equal(count(db, 'SELECT COUNT(*) n FROM proposals'), 2);
  assert.equal(getOrder(db, confirm(db, b.id).orderId)!.cake_name, 'Медовик');
  const k = await two();
  snoozeProposal(k.db, k.a.id, NOW);
  await k.read([k.V, k.H], { force: true })(k.chatId);
  assert.deepEqual([k.a, k.b].map((p) => getProposal(k.db, p.id)!.status), ['snoozed', 'open']);
});

test('agreed_price_guard', () => {
  const { db, velvet } = kit(); const cakes = listCakes(db);
  const price = (eur: number | null, ...lines: [('in' | 'out'), string][]) => checkEntries([entry({ cakeId: velvet, agreedPriceEur: eur })], cakes, lines.map(([dir, text]) => ({ dir, text, at: '' }))).map((e) => (e.priceCheck ? `check ${e.agreedPriceEur}` : e.agreedPriceEur))[0];
  assert.equal(price(45, ...CHAT), 45);
  assert.equal(price(45.5, ['out', 'буде 45,50 € за кг']), 45.5);
  assert.equal(price(40, ['out', '40€/кг']), null, 'the catalogue price is not an agreed one');
  assert.equal(price(30, ['in', 'А за 30€/кг можна?'], ['out', 'Ок']), 'check 30', 'only the client said it');
  assert.equal(price(45, CHAT[1]), 'check 45', 'only in the price list');
  assert.equal(price(38, ['out', 'Прайс: червоний оксамит 38, медовик 33, естерхазі 40']), 'check 38', 'a price list without euro signs');
  assert.equal(price(50, ...CHAT), 'check 50', 'the prepayment');
  assert.equal(price(0, ['out', '0€']), null); assert.equal(price(-45, ['out', '45€']), null); assert.equal(price(null, ['out', '45€']), null);
});

test('waiting_card_updated_not_change', async () => {
  // only a «change» moves the day (a new order for another day is another cake, see separate_order_keeps_waiting_card)
  for (const how of [{ kind: 'new_order' as const, dueDate: '2026-12-19' }, { kind: 'change' as const, dueDate: '2026-12-20' }]) {
    const { db, ai, chatId, H, read, say, a, b } = await two();
    confirm(db, a.id);
    say([['in', 'Медовик давайте 2 кг на 20.12'], ['out', 'Хорошо']]);
    await read([{ ...H, ...how, weightKg: 2, quote: 'Медовик давайте 2 кг на 20.12' }])(chatId);
    const i = proposalInput(db, getProposal(db, b.id)!);
    assert.deepEqual([i.weightG, i.dueDate], [2000, how.dueDate], how.kind);
    assert.equal(count(db, 'SELECT COUNT(*) n FROM proposals'), 2, 'no change of the first order');
    const sent = ai.calls.at(-1)!.input as { waiting: string[] };
    assert.deepEqual(sent.waiting, ['Медовик, 1.5 kg, 2026-12-19'], 'cake, weight and date only');
    // the messages about it join its order
    const { orderId } = confirm(db, b.id);
    assert.equal(count(db, 'SELECT COUNT(*) n FROM messages WHERE order_id = ?', orderId), 2);
  }
});

test('change_and_new_cake_together', async () => {
  const { db, chatId, V, H, read, say, a, b } = await two();
  const [o1, o2] = [confirm(db, a.id).orderId, confirm(db, b.id).orderId];
  say([['in', 'Красный бархат давайте 2 кг. И ещё эстерхази 1 кг'], ['out', 'Хорошо']]);
  const est = { cakeId: cakeId(db, 'esterhazi'), cakeName: 'Естерхазі', weightKg: 1, dueDate: '2026-12-19' };
  await read([{ ...V, kind: 'change', orderId: o1, weightKg: 2 }, est])(chatId);
  assert.deepEqual(cards(db, chatId).map((p) => [p.kind, p.order_id, data(p).cakeName]), [['change', o1, 'Червоний оксамит'], ['new', null, 'Естерхазі']]);
  // changes to two orders, one of them without a cake name; read twice
  for (let i = 0; i < 2; i++) await read([{ ...V, kind: 'change', orderId: o1, weightKg: 2 }, { ...H, kind: 'change', orderId: o2, cakeId: null, cakeName: '', weightKg: 1 }, est], { force: true })(chatId);
  assert.deepEqual(cards(db, chatId).map((p) => [p.kind, p.order_id]), [['change', o1], ['new', null], ['change', o2]]);
});

test('one_paid_card', async () => {
  const { db, chatId, read, say, a, b } = await two();
  const [o1, o2] = [confirm(db, a.id).orderId, confirm(db, b.id).orderId];
  say([['in', 'Оплатила']]);
  await read([{ kind: 'paid', orderId: o1 }, { kind: 'paid', orderId: o2 }])(chatId);
  await read([{ kind: 'paid', quote: 'Оплатила' }], { force: true })(chatId);
  const c = cards(db, chatId); assert.equal(c.length, 1); assert.equal(c[0].kind, 'paid');
  assert.equal(acceptPaid(db, c[0].id, NOW), o1);
});

test('cake_added_after_first_order', async () => {
  const { db, velvet, honey, V, H, read, say } = kit(); const chatId = say(CHAT);
  await read([V])(chatId);
  const first = confirm(db, cards(db, chatId)[0].id).orderId;
  say([['in', 'И ещё медовик 1.5 кг'], ['out', 'Хорошо']]);
  await read([{ ...H, separateFromLinked: false }])(chatId);
  const [p] = cards(db, chatId);
  assert.deepEqual([p.kind, p.another, data(p).cakeId], ['new', 1, honey]);
  assert.equal(getOrder(db, first)!.cake_id, velvet);
  // also when the only earlier order is closed
  const k = kit(); const c2 = k.say(CHAT); await k.read([k.V])(c2);
  const o = confirm(k.db, cards(k.db, c2)[0].id).orderId;
  closeOrder(k.db, o, { realWeightG: 1500, method: 'cash' }, getOrder(k.db, o)!.version, ctx);
  k.say([['in', 'Хочу ещё медовик'], ['out', 'Хорошо']]); await k.read([k.H])(c2);
  assert.deepEqual(names(k.db, c2), ['Медовик']);
});

test('old_payload_confirms', () => {
  const { db, honey, say } = kit(); const chatId = say(CHAT);
  const id = oldCard(db, chatId, 'Медовик', { cakeId: honey, qty: null });
  const o = getOrder(db, confirm(db, id).orderId)!;
  assert.deepEqual([o.cake_id, o.weight_g, o.unit_price_cents, o.notes, o.due_time], [honey, 1500, 3300, '', '12:00']);
});

test('history_two_cakes', async () => {
  const { db, ai, V, H } = kit();
  const chatId = talk(db, 'telegram', CHAT, { chat: 'old', backfill: true, at: NOW - 5 * 86400_000 });
  ai.agreements.push([V, H, { ...H, cakeId: cakeId(db, 'fraisier'), dueDate: '2026-11-19' }]);
  await runChat(db, ai, chatId, { now: NOW });
  assert.deepEqual(cards(db, chatId).map((p) => [p.kind, data(p).cakeName]), [['maybe_existing', 'Червоний оксамит'], ['maybe_existing', 'Медовик']], 'the past one is left out');
});

test('order_created_during_reading', async () => {
  const { db, ai, chatId, V, H, a, b } = await two();
  const real = ai.agreement.bind(ai);
  ai.agreements.push([V, H]);
  // she changes the weight and presses «Створити замовлення» while the AI is still reading
  ai.agreement = async (i, task) => { const r = await real(i, task); confirmProposal(db, a.id, { ...proposalInput(db, getProposal(db, a.id)!), weightG: 2000 }, { ...ctx, formToken: 'race', expectedPriceCents: null }); return r; };
  await runChat(db, ai, chatId, { now: NOW, force: true });
  assert.deepEqual([a, b].map((p) => getProposal(db, p.id)!.status), ['accepted', 'open']);
  assert.equal(count(db, 'SELECT COUNT(*) n FROM proposals'), 2);
  // a chat hidden meanwhile gets no card
  const k = kit(); const c2 = k.say(CHAT); const r2 = k.ai.agreement.bind(k.ai); k.ai.agreements.push([k.V]);
  k.ai.agreement = async (i, task) => { k.db.prepare('UPDATE chats SET hidden = 1 WHERE id = ?').run(c2); return r2(i, task); };
  assert.equal(await runChat(k.db, k.ai, c2, { now: NOW }), null); assert.equal(cards(k.db, c2).length, 0);
});

test('paid_without_order_changes_nothing', async () => {
  const { db, chatId, read, say } = await two();
  const state = () => JSON.stringify([db.prepare('SELECT * FROM proposals ORDER BY id').all(), db.prepare('SELECT id, order_id, handled FROM messages ORDER BY id').all(), notes(db)]);
  say([['in', 'Оплатила']]);
  const before = state();
  assert.equal(await read([{ kind: 'paid', quote: 'Оплатила' }])(chatId), null);
  assert.equal(state(), before); assert.equal(cards(db, chatId).length, 2); assert.equal(count(db, 'SELECT COUNT(*) n FROM orders'), 0);
});

// ---- review round 1: an order is never lost silently ----

test('same_cake_different_details_two_cards', async () => { // F1
  for (const [x, y] of [[{ wishes: 'напис «Анна»' }, { wishes: 'напис «Марко»' }], [{ recipient: 'Анна' }, { recipient: 'Марко' }], [{ dueTime: '10:00' }, { dueTime: '18:00' }],
    [{ decorLabel: 'квіти' }, { decorLabel: 'машинка' }], [{ packagingLabel: 'коробка' }, { packagingLabel: 'підставка' }]] as [Entry, Entry][]) {
    const { db, H, read, say } = kit(); const chatId = say(CHAT); const label = JSON.stringify(x);
    await read([{ ...H, ...x }, { ...H, ...y }])(chatId);
    const first = cards(db, chatId); assert.equal(first.length, 2, label);
    assert.deepEqual(first.map((p) => data(p).copy), [1, 2], 'numbered by the server');
    assert.equal(notes(db).length, 2);
    // read again, the other way round: each keeps its own card
    say([['in', 'Спасибо']]);
    await read([{ ...H, ...y }, { ...H, ...x }])(chatId);
    const again = cards(db, chatId);
    assert.deepEqual(again.map((p) => p.id), first.map((p) => p.id), label);
    const key = Object.keys(x)[0] as keyof AgreementT;
    assert.deepEqual(again.map((p) => data(p)[key]), [x[key], y[key]], label);
    assert.equal(notes(db).length, 2, label);
  }
  // the very same entry twice is still one cake
  const k = kit(); const c = k.say(CHAT); await k.read([k.H, k.H])(c); assert.equal(cards(k.db, c).length, 1);
});

test('reworded_wish_same_card', async () => { // F1: the model words the wish differently from run to run
  const words = ['з вишнею, білий крем', 'з вишнею та білим кремом', 'вишня і крем білий', '', 'більше вишні'];
  const { db, V, H, read, say } = kit(); const chatId = say(CHAT);
  for (const wishes of words) { await read([{ ...V, wishes }, H], { force: true })(chatId); assert.equal(cards(db, chatId).length, 2, wishes); }
  assert.equal(count(db, 'SELECT COUNT(*) n FROM proposals'), 2); assert.equal(notes(db).length, 2);
});

test('separate_order_keeps_waiting_card', async () => { // F2
  for (const decide of ['confirm', 'reject']) for (const separateFromLinked of [true, false]) {
    const { db, chatId, H, read, say, a, b } = await two(); const label = `${decide} ${separateFromLinked}`;
    if (decide === 'confirm') confirm(db, a.id); else rejectProposal(db, a.id, NOW);
    say([['in', 'И ещё один медовик на 26.12'], ['out', 'Хорошо']]);
    const more = { ...H, dueDate: '2026-12-26', separateFromLinked, quote: 'И ещё один медовик на 26.12' };
    await read([more])(chatId);
    const open = cards(db, chatId);
    assert.deepEqual(open.filter((p) => p.kind === 'new').map((p) => data(p).dueDate).includes('2026-12-19'), true, label);
    assert.equal(getProposal(db, b.id)!.status, 'open', label); assert.equal(data(getProposal(db, b.id)!).dueDate, '2026-12-19', label);
    assert.deepEqual(open.map((p) => [p.kind, data(p).dueDate]), [['new', '2026-12-19'], ['new', '2026-12-26']], label);
    assert.equal(notes(db).length, 3, `${label}: she is told about it`);
    await read([more], { force: true })(chatId);
    assert.equal(cards(db, chatId).length, 2, `${label}: read again`);
  }
});

test('totals_are_not_a_price_list', async () => { // F3
  const { db, V, H, read, say } = kit();
  for (const t of ['Красный бархат с вишней 45€/кг, медовик 33€/кг, вместе 117€, предоплата 50€', 'С вишней 45€/кг: 1,5 кг = 67,50€, коробка 4€, итого 71,50€',
    'Червоний оксамит з вишнею 45€/кг, медовик і естерхазі за каталогом', 'З вишнею 45 € за кг, коробка 4 €, доставка 5 €, разом 76,50 €']) {
    const price = (eur: number) => { const [e] = checkEntries([entry({ cakeId: V.cakeId, agreedPriceEur: eur, quote: V.quote })], listCakes(db), [{ dir: 'out', text: t, at: '' }]); return [e.agreedPriceEur, e.priceCheck]; };
    assert.deepEqual(price(45), [45, false], t);
    for (const other of [117, 50, 67.5, 4, 71.5, 76.5, 5]) if (t.includes(String(other).replace('.', ','))) assert.deepEqual(price(other), [other, true], `${other}: ${t}`);
  }
  const chatId = say([CHAT[0], ['out', 'Красный бархат с вишней 45€/кг, медовик 33€/кг, вместе 117€, предоплата 50€']]);
  await read([V, H])(chatId);
  assert.equal(getOrder(db, confirm(db, cards(db, chatId)[0].id).orderId)!.unit_price_cents, 4500);
  // a doubtful price is never applied by itself, and never hides a clear one
  const k = kit(); const c = k.say([CHAT[0], ['in', 'А за 30€/кг можна?'], ['out', 'Ок, на 19.12']]);
  await k.read([{ ...k.V, agreedPriceEur: 30 }])(c);
  const i = proposalInput(k.db, cards(k.db, c)[0]); assert.deepEqual([i.unitPriceCents, i.doubtPriceCents], [null, 3000]);
  k.say([['out', 'Ні, з вишнею 45€/кг']]);
  await k.read([{ ...k.V, agreedPriceEur: 45 }])(c); await k.read([{ ...k.V, agreedPriceEur: 30 }], { force: true })(c);
  const j = proposalInput(k.db, cards(k.db, c)[0]); assert.deepEqual([j.unitPriceCents, j.doubtPriceCents], [4500, null]);
});

test('card_kept_when_messages_left_window', async () => { // F4
  for (const quote of ['Муж говорит, ещё и медовик. Можно пожалуйста по 1.5 кг?', 'Клієнтка хоче медовик']) {
    const { db, V, H, read, say } = kit(); const chatId = say(CHAT.slice(3)); // six messages
    await read([V, { ...H, quote }])(chatId);
    const honey = cards(db, chatId)[1];
    const fill = (n: number) => say(Array.from({ length: n }, (_, i) => ['in', `x${i}`] as ['in', string]));
    fill(25); // 31 messages: the one that names the cakes is out of the window, the other five are still in it
    await read([V])(chatId);
    assert.equal(getProposal(db, honey.id)!.status, 'open', quote);
  }
  // everything still in view: a cake the reading no longer has is withdrawn
  const k = kit(); const c = k.say(CHAT); await k.read([k.V, { ...k.H, quote: 'Клієнтка хоче медовик' }])(c);
  const id = cards(k.db, c)[1].id; await k.read([k.V], { force: true })(c); assert.equal(getProposal(k.db, id)!.status, 'dismissed');
});

test('rejection_stays_in_its_chat', async () => { // F5
  const { db, chatId, V, H, read, b } = await two();
  rejectProposal(db, b.id, NOW);
  const other = talk(db, 'whatsapp', CHAT, { chat: 'other-chat', title: 'Інша клієнтка' });
  await read([V, H])(other);
  assert.deepEqual(names(db, other), ['Червоний оксамит', 'Медовик']);
  assert.equal(openProposals(db, chatId).some((p) => data(p).cakeId === H.cakeId), false, 'not offered again where she turned it down');
});

test('suppressed_entry_keeps_old_card', async () => { // F5
  const { db, chatId, V, H, read, say, b } = await two();
  // a card for the 22nd was turned down here before; the newer reading says the 22nd
  db.prepare("INSERT INTO proposals(chat_id, kind, payload, fingerprint, quote_text, created_at, status) VALUES (?, 'new', ?, 'x', '', ?, 'rejected')").run(chatId, JSON.stringify({ ...data(b), dueDate: '2026-12-22' }), NOW);
  say([['in', 'Медовик лучше на 22'], ['out', 'Ок']]);
  await read([V, { ...H, dueDate: '2026-12-22' }])(chatId);
  assert.equal(getProposal(db, b.id)!.status, 'open', 'its replacement was not offered, so it stays');
});

test('same_cake_same_day_after_first_order', async () => { // F6
  for (const more of [{ copy: 2 }, { separateFromLinked: true }, { copy: 2, separateFromLinked: true, weightKg: 2 }] as Entry[]) {
    const { db, H, read, say } = kit(); const chatId = say(CHAT); const label = JSON.stringify(more);
    await read([H])(chatId); const first = confirm(db, cards(db, chatId)[0].id).orderId;
    say([['in', 'Мне нужен такой же медовик для сестры'], ['out', 'Хорошо']]);
    const e = { ...H, ...more, quote: 'Мне нужен такой же медовик для сестры' };
    await read([e])(chatId); await read([e], { force: true })(chatId);
    const open = cards(db, chatId);
    assert.deepEqual(open.map((p) => [p.kind, p.another]), [['new', 1]], label);
    assert.notEqual(confirm(db, open[0].id).orderId, first); assert.equal(getOrder(db, first)!.weight_g, 1500, label);
    assert.equal(count(db, 'SELECT COUNT(*) n FROM orders'), 2, label);
  }
});

test('unlisted_cake_after_first_order', async () => { // F7
  for (const weightKg of [1.5, 2]) {
    const { db, V, read, say } = kit(); const chatId = say(CHAT);
    await read([V])(chatId); confirm(db, cards(db, chatId)[0].id);
    say([['in', 'И ещё Спартак'], ['out', 'Хорошо']]);
    const e: Entry = { cakeId: null, cakeName: 'Спартак', weightKg, dueDate: '2026-12-19', separateFromLinked: false };
    await read([e])(chatId); await read([e], { force: true })(chatId);
    assert.deepEqual(cards(db, chatId).map((p) => [p.kind, p.order_id, data(p).cakeName]), [['new', null, 'Спартак']], String(weightKg));
  }
});

test('waiting_cake_replaced_by_another', async () => { // F2: the model calls it a change, but no order is meant
  for (const ordered of [true, false]) {
    const { db, chatId, read, say, a, b } = await two();
    if (ordered) confirm(db, a.id); else rejectProposal(db, a.id, NOW);
    say([['in', 'Вместо медовика давайте эстерхази'], ['out', 'Хорошо']]);
    await read([{ kind: 'change', orderId: null, cakeId: cakeId(db, 'esterhazi'), cakeName: 'Естерхазі', weightKg: 1.5, dueDate: '2026-12-19', quote: 'Вместо медовика давайте эстерхази' }])(chatId);
    assert.deepEqual(cards(db, chatId).map((p) => [p.kind, data(p).cakeName]), [['new', 'Медовик'], ['new', 'Естерхазі']], String(ordered));
    assert.equal(getProposal(db, b.id)!.status, 'open');
  }
});

// ---- review round 3: a new sentence of the client never disappears, the same messages never add anything ----

/** Everything the owner can see or is told: cards with their sentence, notifications, notes on orders. */
const visible = (db: DB) => ({
  quotes: (db.prepare("SELECT quote_text q FROM proposals WHERE status IN ('open','snoozed')").all() as { q: string }[]).map((r) => r.q),
  cards: count(db, 'SELECT COUNT(*) n FROM proposals'), notes: notes(db).length, events: count(db, "SELECT COUNT(*) n FROM order_events WHERE kind = 'note'"),
});

test('new_words_never_disappear', async () => {
  const NEW = 'Мне нужен такой же медовик для сестры';
  let n = 0;
  for (const state of ['waiting', 'accepted', 'rejected', 'closed']) for (const cardDate of ['2026-12-19', null]) for (const date of ['2026-12-19', '2026-12-26', null])
    for (const words of ['new', 'reworded', 'same']) for (const separateFromLinked of [true, false]) for (const wishes of ['', 'напис «Марко»']) {
      const label = JSON.stringify({ state, cardDate, date, words, separateFromLinked, wishes });
      const { db, V, H, read, say } = kit(); const chatId = say(CHAT); const honey = { ...H, dueDate: cardDate, wishes: 'напис «Анна»' };
      await read([V, honey])(chatId); const [a, b] = cards(db, chatId);
      if (state === 'rejected') rejectProposal(db, b.id, NOW); else confirmProposal(db, state === 'waiting' ? a.id : b.id, { ...proposalInput(db, state === 'waiting' ? a : b), dueDate: '2026-12-19' }, { ...ctx, formToken: 't', expectedPriceCents: null });
      if (state === 'closed') { const o = (db.prepare('SELECT MAX(id) n FROM orders').get() as { n: number }).n; closeOrder(db, o, { realWeightG: 1500, method: 'cash' }, getOrder(db, o)!.version, ctx); }
      const before = visible(db);
      say([['in', words === 'same' ? 'Спасибо!' : NEW], ['out', 'Хорошо']]);
      const quote = words === 'new' ? NEW : words === 'reworded' ? 'Клієнтка хоче такий самий медовик сестрі' : H.quote!;
      const e: Entry = { ...honey, dueDate: date, quote, separateFromLinked, wishes: words === 'same' ? 'текст: Анна' : wishes };
      await read([e])(chatId);
      const after = visible(db); n++;
      if (words !== 'same') {
        assert.ok(after.quotes.includes(quote), `${label}: the client's words are on a card`);
        assert.ok(after.notes > before.notes || words === 'reworded', `${label}: she is told`);
        if (state === 'waiting' && separateFromLinked && words === 'new') assert.equal(after.cards, before.cards + 1, `${label}: a card of its own`);
        if (state === 'waiting') assert.ok(['open'].includes(getProposal(db, b.id)!.status), `${label}: the old card stays`);
      } else if (date === cardDate) {
        assert.deepEqual([after.cards, after.notes], [before.cards, before.notes], `${label}: nothing new was said`);
      }
      // the same messages again, the wish worded differently: no card, no notification
      for (const w of [e.wishes!, e.wishes ? `з написом ${/Марко|Анна/.exec(e.wishes)![0]}` : '']) await read([{ ...e, wishes: w }], { force: true })(chatId);
      const again = visible(db); assert.deepEqual([again.cards, again.notes, again.events], [after.cards, after.notes, after.events], `${label}: read again`);
    }
  assert.equal(n, 288);
});

test('rejection_is_for_that_agreement_only', async () => { // F1
  for (const [first, next] of [[null, '2026-12-26'], ['2026-12-19', null], [null, null], ['2026-12-19', '2026-12-19']]) {
    const { db, H, read, say } = kit(); const chatId = say(CHAT); const label = `${first} → ${next}`;
    await read([{ ...H, dueDate: first }])(chatId); rejectProposal(db, cards(db, chatId)[0].id, NOW);
    say([['in', 'Спасибо']]); await read([{ ...H, dueDate: first, wishes: 'інакше' }])(chatId);
    assert.equal(cards(db, chatId).length, 0, `${label}: the same agreement is not offered again`);
    say([['in', 'Хочу медовик 1.5 кг на праздник'], ['out', 'Хорошо, сделаю']]);
    await read([{ ...H, dueDate: next, quote: 'Хочу медовик 1.5 кг на праздник' }])(chatId);
    assert.deepEqual(cards(db, chatId).map((p) => data(p).dueDate), [next], label);
  }
});

test('second_cake_with_other_details_without_flag', async () => { // F2
  for (const [x, y] of [[{ wishes: 'напис Анна' }, { wishes: 'напис Марко' }], [{ wishes: 'напис «З днем народження, Анна»' }, { wishes: 'напис «З днем народження, Марко»' }],
    [{ recipient: 'Анна' }, { recipient: 'Марко' }], [{ dueTime: '10:00' }, { dueTime: '18:00' }], [{ decorLabel: 'квіти' }, { decorLabel: 'машинка' }]] as [Entry, Entry][]) {
    const { db, H, read, say } = kit(); const chatId = say(CHAT); const label = JSON.stringify(y);
    await read([{ ...H, ...x }])(chatId); confirm(db, cards(db, chatId)[0].id);
    say([['in', 'Нужен такой же медовик с надписью Марко'], ['out', 'Хорошо']]);
    const e = { ...H, ...y, quote: 'Нужен такой же медовик с надписью Марко', separateFromLinked: false };
    await read([e])(chatId); await read([e], { force: true })(chatId);
    assert.deepEqual(cards(db, chatId).map((p) => [p.kind, p.another]), [['new', 1]], label);
  }
});

test('one_more_beside_waiting_card', async () => { // F3: no word like «ещё»
  const { db, chatId, H, read, say, a, b } = await two(); confirm(db, a.id);
  say([['in', 'Мне нужен такой же медовик для сестры'], ['out', 'Хорошо']]);
  const e = { ...H, separateFromLinked: true, quote: 'Мне нужен такой же медовик для сестры' };
  await read([e])(chatId); await read([e], { force: true })(chatId);
  assert.equal(cards(db, chatId).length, 2); assert.equal(notes(db).length, 3);
  assert.equal(getProposal(db, b.id)!.quote_text, H.quote, 'the waiting card is as it was');
  assert.equal(confirm(db, b.id).orderId !== confirm(db, cards(db, chatId)[0].id).orderId, true);
});

test('card_withdrawn_only_when_all_was_seen', async () => { // F4
  // the card's own sentence is still in view, the two messages before it are not
  const { db, chatId, V, read, say, b } = await two();
  say(Array.from({ length: 23 }, (_, i) => ['in', `x${i}`] as ['in', string])); // 32 messages, the AI sees 30
  await read([V])(chatId);
  assert.equal(getProposal(db, b.id)!.status, 'open');
  // the sentence does not name the cake, and the message that does has left
  const k = kit(); const c = k.say([['out', 'Есть медовик и наполеон'], ['in', 'Медовик, пожалуйста'], ['in', '1.5 кг на 19.12 можно?'], ['out', 'Хорошо'], ['in', 'И красный бархат'], ['out', 'Да']]);
  await k.read([{ ...k.H, quote: '1.5 кг на 19.12 можно?' }, { ...k.V, quote: 'И красный бархат' }])(c); const id = cards(k.db, c)[0].id;
  k.say(Array.from({ length: 26 }, (_, i) => ['in', `x${i}`] as ['in', string])); await k.read([{ ...k.V, quote: 'И красный бархат' }])(c);
  assert.equal(getProposal(k.db, id)!.status, 'open');
});

test('agreed_price_survives_next_reading', async () => { // F5
  const { db, chatId, V, H, read, say, a } = await two();
  say([['out', 'Вот адрес']]); await read([{ ...V, agreedPriceEur: null, wishes: '' }, H])(chatId);
  const p = () => { const i = proposalInput(db, getProposal(db, a.id)!); return [i.unitPriceCents, i.doubtPriceCents, i.notes]; };
  assert.deepEqual(p(), [null, 4500, 'Побажання: з вишнею'], 'she is asked to check it; the wish stays too');
  await read([{ ...V, agreedPriceEur: null }, H], { force: true })(chatId); assert.deepEqual(p(), [null, 4500, 'Побажання: з вишнею'], 'and once more');
  await read([V, H], { force: true })(chatId); assert.deepEqual(p(), [4500, null, 'Побажання: з вишнею'], 'named again: clear again');
});

test('price_words_on_both_sides', () => { // F6
  const { db, V, H } = kit(); const cakes = listCakes(db); const nap = cakes.find((c) => c.name === 'Естерхазі')!;
  const price = (eur: number, text: string, ...who: Entry[]) => { const [e] = checkEntries(who.map((w) => entry({ ...w, agreedPriceEur: w === who[0] ? eur : null })), cakes, [{ dir: 'out', text, at: '' }]); return e.priceCheck ? 'check' : e.agreedPriceEur; };
  for (const [eur, t] of [[50, 'Нужно 50€ предоплаты'], [50, '45€/кг, 50€ предоплата'], [50, '45€/кг и 50€ передоплати на MB Way'], [67.5, 'Красный бархат 1,5 кг — 67,50€'],
    [67.5, '45€/кг, за 1,5 кг выйдет 67,50€'], [67.5, 'С вас 67,50€'], [45, 'С вишней будет 45€'], [45, 'по 45 кг'], [45, 'раньше было 45€/кг'], [45, 'Медовик 45€/кг'], [45, '45€ за шт']] as [number, string][])
    assert.equal(price(eur, t, V, H), 'check', t);
  for (const t of ['45€/кг', '45 євро за кілограм', '45 за кг', 'За кг 45€', '45.00 €/kg', 'Красный бархат 45€/кг, медовик 33€/кг', '33€/кг медовик, 45€/кг красный бархат', 'Медовик 33€/кг и бархат 45€/кг',
    'Червоний оксамит 1,5 кг 45€/кг, медовик за каталогом', 'Да, я готовлю красный бархат. С вишней стоимость будет 45€/кг']) assert.equal(price(45, t, V, H), 45, t);
  // the price of one cake is never the price of the other
  for (const t of ['Красный бархат 45€/кг, медовик 33€/кг', '33€/кг медовик, 45€/кг красный бархат', 'С вишней будет 45€/кг', 'Бархат с вишней 45€/кг, а медовик как в каталоге']) assert.equal(price(45, t, H, V), 'check', t);
  assert.equal(price(45, 'Красный бархат 45€/кг, медовик 33€/кг', { cakeId: nap.id, quote: 'и ещё слоёный' }), 'check', 'a cake the message does not name');
  assert.equal(price(38, 'Медовик і Естерхазі по 38€/кг', H, { cakeId: nap.id }), 38, 'one price for both');
});

test('orders_after_a_closed_one_and_changes_without_order', async () => { // silent branches found in round 3
  const { db, H, read, say } = kit(); const chatId = say(CHAT); await read([H])(chatId);
  const o = confirm(db, cards(db, chatId)[0].id).orderId; closeOrder(db, o, { realWeightG: 1500, method: 'cash' }, getOrder(db, o)!.version, ctx);
  say([['in', 'Хочу медовик на 10 января'], ['out', 'Хорошо']]);
  await read([{ ...H, kind: 'change', orderId: o, dueDate: '2027-01-10', quote: 'Хочу медовик на 10 января' }])(chatId);
  assert.deepEqual(cards(db, chatId).map((p) => [p.kind, data(p).dueDate]), [['new', '2027-01-10']], 'a done order is not moved to another day');
  // a «change» while there is no order and no card at all
  const k = kit(); const c = k.say(CHAT); await k.read([{ ...k.H, kind: 'change' }])(c); assert.equal(cards(k.db, c).length, 1);
  // «лучше на 20-е» about the only card, without naming the cake
  k.say([['in', 'Лучше на 20-е']]); await k.read([{ kind: 'change', cakeName: '', dueDate: '2026-12-20', quote: 'Лучше на 20-е' }], { force: true })(c);
  assert.deepEqual(cards(k.db, c).map((p) => [data(p).cakeName, data(p).dueDate]), [['Медовик', '2026-12-20']]);
});

test('two_changes_do_not_overwrite_each_other', async () => {
  const { db, H, read, say } = kit(); const chatId = say(CHAT); await read([H])(chatId); const o = confirm(db, cards(db, chatId)[0].id).orderId;
  say([['in', 'Медовик на 26.12'], ['in', 'И медовик на 30.12'], ['out', 'Хорошо']]);
  const two = [{ ...H, dueDate: '2026-12-26', quote: 'Медовик на 26.12' }, { ...H, dueDate: '2026-12-30', quote: 'И медовик на 30.12' }];
  for (let i = 0; i < 2; i++) { await read(two, { force: true })(chatId); assert.deepEqual(cards(db, chatId).map((p) => data(p).dueDate), ['2026-12-26', '2026-12-30']); }
  assert.equal(getOrder(db, o)!.due_date, '2026-12-19');
  // one change told in two entries is one card
  const k = kit(); const c = k.say(CHAT); await k.read([k.H])(c); const id = confirm(k.db, cards(k.db, c)[0].id).orderId; k.say([['in', 'Медовик 2 кг и на 20'], ['out', 'Ок']]);
  await k.read([{ ...k.H, kind: 'change', orderId: id, weightKg: 2, dueDate: null }, { ...k.H, kind: 'change', orderId: id, weightKg: null, dueDate: '2026-12-20' }])(c);
  assert.deepEqual(cards(k.db, c).map((p) => [data(p).weightKg, data(p).dueDate]), [[2, '2026-12-20']]);
});

test('history_beside_an_order', async () => {
  const { db, V, H, read, say } = kit(); const chatId = say(CHAT); await read([V])(chatId); confirm(db, cards(db, chatId)[0].id);
  talk(db, 'whatsapp', [['in', 'И медовик на 26.12'], ['out', 'Хорошо']], { backfill: true });
  await read([V, { ...H, dueDate: '2026-12-26', quote: 'И медовик на 26.12' }])(chatId);
  assert.deepEqual(cards(db, chatId).map((p) => [p.kind, data(p).cakeName]), [['maybe_existing', 'Медовик']], 'agreed while the messenger was off');
});
