// Абелінья's actions and questions, each through its own domain function (spec 2026-12-18): A2, A7–A9, A23–A27, A29, A58.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NOW, cakeId } from './helpers.ts';
import { vweb, shop, proposal, type VK } from './voicekit.ts';
import { talk } from './chatkit.ts';
import { mustOrder, getOrder, orderEvents, previewQuote, orderQuote, markPrepaid, createOrder } from '../src/domain/orders.ts';
import { getCake, getProduct, saveCake, setCakeArchived, createProduct } from '../src/domain/catalog.ts';
import { getBake, bakeEvents } from '../src/domain/bakes.ts';
import { getClient } from '../src/domain/clients.ts';
import { setHidden, chatById } from '../src/domain/sync.ts';
import { getProposal } from '../src/domain/proposals.ts';
import { listFree } from '../src/domain/shoppingFree.ts';
import { monthTotals } from '../src/domain/analytics.ts';
import { eur } from '../src/lib/money.ts';
import { RATE_WINDOW_MS } from '../src/voice/dialogue.ts';
import type { Intent } from '../src/voice/types.ts';

const ctx = { now: NOW, today: '2026-12-11' };
const VIA = / — через Абелінью\.$/;
const lastEvent = (w: VK, id: number) => orderEvents(w.db, id).at(-1)!.text;
/** a card, then its confirm; returns both answers */
async function doIt(w: VK, i: Partial<Intent>, label = String(i.action)) {
  w.app.voice.store.skewMs += RATE_WINDOW_MS;
  const r = await w.turn('команда', i);
  assert.ok(r.card, `${label}: a card, got «${r.say}»`);
  const c = await w.confirm(r.card!.token);
  assert.equal(c.status, 200, `${label}: ${c.say}`);
  return { r, c };
}

test('voice_prepay_card_then_confirm', async () => {
  const w = await vweb(); const s = shop(w.db);
  const r = await w.turn('Міра закинула 20 € передоплати', { action: 'order_prepay', client: 'Міра', amountEur: 20 });
  assert.equal(r.card!.title, 'Передоплата 20,00\u00a0€'.replace('\u00a0', eur(2000).slice(5, 6)));
  assert.deepEqual(r.card!.lines, ['Медовик · 1,5 кг', 'субота, 19 грудня', 'Міра']);
  assert.match(r.say, /^Передоплата 20 євро для Міри: Медовик, на суботу, 19 грудня\. Підтвердити\?$/);
  assert.equal(mustOrder(w.db, s.miraOrder).prepaid_cents, 0, 'nothing before the tap');
  const c = await w.confirm(r.card!.token);
  assert.equal(c.say, 'Передоплату записано.'); assert.equal(c.link?.href, `/orders/${s.miraOrder}`);
  const o = mustOrder(w.db, s.miraOrder);
  assert.equal(o.prepaid_cents, 2000); assert.equal(o.status, 'prepaid');
  assert.match(lastEvent(w, s.miraOrder), /^передоплату отримано: 20,00.€ — через Абелінью\.$/);
});

test('voice_create_order_card_and_confirm', async () => {
  const w = await vweb(); const s = shop(w.db);
  const n = (w.db.prepare('SELECT COUNT(*) AS n FROM orders').get() as { n: number }).n;
  const r = await w.turn('новий заказ, медовик на суботу, півтора кіло, для Міри, на шосту', { action: 'order_create', cake: 'медовик', weekday: 6, weightKg: 1.5, client: 'Міра', hour: 6 });
  const q = previewQuote(w.db, { cakeId: s.medovyk, weightG: 1500, dueDate: '2026-12-12', clientId: s.mira });
  assert.equal(r.card!.title, 'Нове замовлення');
  assert.deepEqual(r.card!.lines, ['Медовик · 1,5 кг', 'субота, 12 грудня', 'Міра', `Ціна: ${eur(q.priceCents)}`]);
  const c = await w.confirm(r.card!.token);
  assert.equal(c.say, 'Замовлення створено.');
  assert.equal((w.db.prepare('SELECT COUNT(*) AS n FROM orders').get() as { n: number }).n, n + 1);
  const o = getOrder(w.db, Number(c.link!.href.split('/').pop()))!;
  assert.deepEqual([o.cake_id, o.weight_g, o.due_date, (w.db.prepare('SELECT due_time FROM orders WHERE id = ?').get(o.id) as { due_time: string }).due_time, o.client_id, o.status, o.unit_price_cents], [s.medovyk, 1500, '2026-12-12', '', s.mira, 'new', 3300]);
  assert.equal(o.form_token, r.card!.token, 'the card token is the form token: one order only');
  assert.match(lastEvent(w, o.id), /^створено вручну — через Абелінью\.$/);
});

test('voice_create_same_rules_boundaries', async () => {
  const w = await vweb(); shop(w.db);
  const base = { action: 'order_create', cake: 'Медовик', weightKg: 1, relDays: 1, hour: 15, client: 'Міра' } as Partial<Intent>;
  const go = async (p: Partial<Intent>) => { w.app.voice.store.skewMs += RATE_WINDOW_MS; return w.turn('команда', { ...base, ...p }); };
  let r = await go({ weightKg: 0.19 }); assert.equal(r.say, 'Вага від 200 г (0,2 кг)'); assert.equal(r.card, undefined);
  r = await go({ weightKg: 0.2 }); assert.ok(r.card);
  r = await go({ weightKg: 1000.001 }); assert.equal(r.say, 'Завелика вага — не більше 1000 кг'); assert.equal(r.card, undefined);
  for (const [qty, ok] of [[0, false], [1, true], [1000, true], [1001, false]] as const) {
    r = await go({ cake: 'Зефір', weightKg: null, qty });
    if (ok) assert.ok(r.card, `qty ${qty}`); else { assert.equal(r.say, 'Кількість від 1 до 1000', `qty ${qty}`); assert.equal(r.card, undefined); }
  }
  r = await go({ relDays: null, date: '2026-12-10' }); assert.equal(r.say, 'Дата видачі вже минула'); assert.equal(r.card, undefined);
  r = await go({ relDays: 0 }); assert.ok(r.card, 'today is allowed');
  r = await go({ amountEur: 0 }); assert.equal(r.say, 'Перевірте ціну — напр. 45 або 45,50'); assert.equal(r.card, undefined);
  r = await go({ amountEur: 10000 }); assert.ok(r.card); assert.ok(r.card!.lines.some((l) => l.endsWith('(своя ціна)')));
  r = await go({ amountEur: 10000.01 }); assert.equal(r.say, 'Перевірте ціну — напр. 45 або 45,50'); assert.equal(r.card, undefined);
  r = await go({ text: 'x'.repeat(2001) }); assert.equal(r.say, 'Не більше 2000 символів'); assert.equal(r.card, undefined);
  r = await go({ hour: 25 }); assert.ok(r.card, 'a time, even an impossible one, is never asked for (2026-12-18)'); assert.doesNotMatch(r.say, /годин/);
  setCakeArchived(w.db, cakeId(w.db, 'morkvianyi'), true);
  r = await go({ cake: 'Морквяний' }); assert.equal(r.say, 'Торт Морквяний в архіві — його не можна замовити.'); assert.equal(r.card, undefined);
  r = await go({ cake: 'Тірамісу' }); assert.equal(r.say, 'Торта «Тірамісу» немає в каталозі.');
});

test('voice_create_price_changed', async () => {
  const w = await vweb(); const s = shop(w.db);
  const n = (w.db.prepare('SELECT COUNT(*) AS n FROM orders').get() as { n: number }).n;
  const r = await w.turn('команда', { action: 'order_create', cake: 'Медовик', weightKg: 2, relDays: 3, hour: 15, client: 'Міра' });
  assert.ok(r.card!.lines.includes(`Ціна: ${eur(6600)}`));
  const c = getCake(w.db, s.medovyk)!;
  saveCake(w.db, { ...c, price_cents: 3500 }, NOW); // the price changed on another device
  const x = await w.confirm(r.card!.token);
  assert.equal(x.status, 409); assert.match(x.say, /^Ціна змінилась, ось нова версія\./);
  assert.ok(x.card!.lines.includes(`Ціна: ${eur(7000)}`));
  assert.equal((w.db.prepare('SELECT COUNT(*) AS n FROM orders').get() as { n: number }).n, n, 'nothing created');
  assert.equal((await w.confirm(x.card!.token)).status, 200);
  assert.equal((w.db.prepare('SELECT COUNT(*) AS n FROM orders').get() as { n: number }).n, n + 1);
});

test('voice_group_a_actions', async () => {
  const w = await vweb(); const s = shop(w.db);
  // next status; «Нове» → asks the prepayment
  await doIt(w, { action: 'order_step', orderNo: s.olenaOrder });
  assert.equal(mustOrder(w.db, s.olenaOrder).status, 'in_work'); assert.match(lastEvent(w, s.olenaOrder), VIA);
  w.app.voice.store.skewMs += RATE_WINDOW_MS;
  let r = await w.turn('команда', { action: 'order_step', client: 'Міра' });
  assert.equal(r.say, 'Скільки передоплати?');
  r = await w.turn('двадцять', { kind: 'answer', qty: 20 }, r.dialog);
  assert.equal(r.card!.title.startsWith('Передоплата 20,00'), true);
  // edit date, weight, filling; a time is answered honestly and changes nothing (2026-12-18)
  await doIt(w, { action: 'order_edit', client: 'Міра', field: 'date', date: '2026-12-20' });
  w.app.voice.store.skewMs += RATE_WINDOW_MS;
  assert.equal((await w.turn('команда', { action: 'order_edit', client: 'Міра', field: 'time', hour: 4, minute: 30 })).say, 'Час у замовленнях не ведемо — лише дату.');
  await doIt(w, { action: 'order_edit', client: 'Міра', field: 'weight', weightKg: 2 });
  await doIt(w, { action: 'order_edit', client: 'Міра', field: 'filling', cake: 'Київський' });
  let o = mustOrder(w.db, s.miraOrder);
  assert.deepEqual([o.due_date, (w.db.prepare('SELECT due_time FROM orders WHERE id = ?').get(o.id) as { due_time: string }).due_time, o.weight_g, o.cake_name], ['2026-12-20', '', 2000, 'Київський']);
  assert.ok(orderEvents(w.db, s.miraOrder).slice(-3).every((e) => VIA.test(e.text)));
  // a product outside the recipe
  await doIt(w, { action: 'order_extra', client: 'Міра', product: 'Вершки', qty: 0.5, unit: 'l' });
  assert.deepEqual(w.db.prepare('SELECT product_id, qty FROM order_items WHERE order_id = ?').all(s.miraOrder), [{ product_id: s.cream, qty: 500 }]);
  // delete «Нове» without payment
  const extra = createOrder(w.db, { cakeId: s.medovyk, weightG: 1000, dueDate: '2026-12-28', clientName: 'Ганна' }, ctx).id;
  await doIt(w, { action: 'order_delete', client: 'Ганна' });
  assert.equal(getOrder(w.db, extra), undefined);
  // cancel: hint, refund part, refund all, keep
  const c1 = createOrder(w.db, { cakeId: s.medovyk, weightG: 1000, dueDate: '2026-12-28', clientName: 'Віра' }, ctx).id;
  markPrepaid(w.db, c1, 3000, mustOrder(w.db, c1).version, ctx);
  w.app.voice.store.skewMs += RATE_WINDOW_MS;
  r = await w.turn('скасуй замовлення Віри', { action: 'order_cancel', client: 'Віра' });
  assert.match(r.say, /^До видачі більше трьох днів — передоплату зазвичай повертають\./);
  r = await w.turn('частину', { kind: 'answer', refund: 'part' }, r.dialog);
  assert.equal(r.say, 'Скільки повернути?');
  r = await w.turn('десять', { kind: 'answer', amountEur: 10 }, r.dialog);
  assert.equal((await w.confirm(r.card!.token)).status, 200);
  assert.deepEqual([mustOrder(w.db, c1).status, mustOrder(w.db, c1).refund_cents], ['cancelled', 1000]);
  const c2 = createOrder(w.db, { cakeId: s.medovyk, weightG: 1000, dueDate: '2026-12-12', clientName: 'Леся' }, ctx).id;
  markPrepaid(w.db, c2, 3000, mustOrder(w.db, c2).version, ctx);
  w.app.voice.store.skewMs += RATE_WINDOW_MS;
  r = await w.turn('команда', { action: 'order_cancel', client: 'Леся' });
  assert.match(r.say, /^До видачі три дні або менше — передоплату зазвичай залишають\./);
  await doIt(w, { action: 'order_cancel', client: 'Леся', refund: 'all' });
  assert.equal(mustOrder(w.db, c2).refund_cents, 3000);
  // close with the real weight, the method and the balance
  await doIt(w, { action: 'order_close', orderNo: s.olenaOrder, weightKg: 1.3, method: 'mbway' });
  o = mustOrder(w.db, s.olenaOrder);
  assert.deepEqual([o.status, o.real_weight_g, o.balance_method, o.balance_paid_cents], ['closed', 1300, 'mbway', o.final_price_cents! - 2000]);
  assert.match(lastEvent(w, s.olenaOrder), VIA);
  // proposals: confirm (new), apply (change), paid, reject, snooze
  const pNew = proposal(w.db, s.chat, 'new', { cakeId: s.medovyk, cakeName: 'Медовик', weightKg: 2, dueDate: '2026-12-24' });
  const { c } = await doIt(w, { action: 'proposal_confirm', client: 'Міра' });
  assert.equal(getProposal(w.db, pNew)!.status, 'accepted');
  assert.equal(getOrder(w.db, Number(c.link!.href.split('/').pop()))!.proposal_id, pNew);
  const pChange = proposal(w.db, s.chat, 'change', { dueTime: '11:00', dueDate: '2026-12-21' }, s.miraOrder);
  w.app.voice.store.skewMs += RATE_WINDOW_MS;
  r = await w.turn('команда', { action: 'proposal_confirm', client: 'Міра' });
  assert.ok(r.card, r.say); assert.equal((await w.confirm(r.card!.token)).status, 200);
  assert.equal(getProposal(w.db, pChange)!.status, 'accepted'); assert.deepEqual([mustOrder(w.db, s.miraOrder).due_date, (w.db.prepare('SELECT due_time FROM orders WHERE id = ?').get(s.miraOrder) as { due_time: string }).due_time], ['2026-12-21', '']);
  const pPaid = proposal(w.db, s.chat, 'paid', {}, s.miraOrder);
  await doIt(w, { action: 'proposal_paid', client: 'Міра' });
  assert.equal(getProposal(w.db, pPaid)!.status, 'accepted');
  const pR = proposal(w.db, s.chat, 'new', { cakeName: 'Фрезьє' });
  await doIt(w, { action: 'proposal_reject', client: 'Міра' });
  assert.equal(getProposal(w.db, pR)!.status, 'rejected');
  const pS = proposal(w.db, s.chat, 'new', { cakeName: 'Фрезьє' });
  await doIt(w, { action: 'proposal_snooze', client: 'Міра' });
  assert.equal(getProposal(w.db, pS)!.status, 'snoozed');
  // merge, unmerge, merge again, weigh the merged cake
  const m1 = createOrder(w.db, { cakeId: s.medovyk, weightG: 1000, dueDate: '2026-12-22', clientName: 'Інна' }, ctx).id;
  const m2 = createOrder(w.db, { cakeId: s.medovyk, weightG: 1500, dueDate: '2026-12-22', clientName: 'Зоя' }, ctx).id;
  await doIt(w, { action: 'bake_merge', client: 'Інна', client2: 'Зоя' });
  const bake = mustOrder(w.db, m1).bake_id!;
  assert.equal(mustOrder(w.db, m2).bake_id, bake); assert.equal(getBake(w.db, bake)!.mode, 'shared');
  assert.match(bakeEvents(w.db, bake).at(-1)!.text, VIA);
  await doIt(w, { action: 'bake_unmerge', client: 'Зоя' });
  assert.notEqual(mustOrder(w.db, m1).bake_id, mustOrder(w.db, m2).bake_id);
  await doIt(w, { action: 'bake_merge', client: 'Інна', client2: 'Зоя' });
  await doIt(w, { action: 'bake_close', client: 'Інна', weightKg: 2.6 });
  const b2 = getBake(w.db, mustOrder(w.db, m1).bake_id!)!;
  assert.deepEqual([b2.status, b2.real_weight_g], ['closed', 2600]);
});

test('voice_edit_price_refused', async () => {
  const w = await vweb(); const s = shop(w.db);
  const before = mustOrder(w.db, s.miraOrder);
  for (const i of [{ action: 'order_edit', client: 'Міра', field: 'price', amountEur: 40 }, { action: 'order_edit', client: 'Міра', amountEur: 40 }] as Partial<Intent>[]) {
    const r = await w.turn('зміни ціну замовлення на 40', i);
    assert.equal(r.say, 'Ціну вже створеного замовлення змінити не можна — так само, як у формі. Можна скасувати його й створити нове.');
    assert.equal(r.card, undefined);
  }
  assert.deepEqual(mustOrder(w.db, s.miraOrder), before);
});

test('voice_group_b_actions', async () => {
  const w = await vweb(); const s = shop(w.db);
  await doIt(w, { action: 'shop_bought', product: 'Масло' });
  assert.equal((w.db.prepare("SELECT bought FROM shopping_marks WHERE product_id = ? AND period = 'all'").get(s.butter) as { bought: number }).bought, 1);
  await doIt(w, { action: 'shop_home', product: 'Яйця', qty: 2, unit: 'pcs' });
  assert.equal(getProduct(w.db, s.eggs)!.home_qty, 2);
  w.app.voice.store.skewMs += RATE_WINDOW_MS;
  const kg = await w.turn('є вдома 2 кг масла', { action: 'shop_home', product: 'Масло', qty: 2, unit: 'kg' });
  assert.ok(kg.card!.lines[0].endsWith('2000 г'));
  const l = await doIt(w, { action: 'lidl_send' });
  assert.ok(l.c.say.length > 3);
  await doIt(w, { action: 'product_add', product: 'Цукор', qty: 1, unit: 'kg', store: 'Lidl', amountEur: 1.09 });
  const sugar = w.db.prepare("SELECT * FROM products WHERE name = 'Цукор'").get() as { base_unit: string; pack_qty: number; price_cents: number; store: string };
  assert.deepEqual([sugar.base_unit, sugar.pack_qty, sugar.price_cents, sugar.store], ['g', 1000, 109, 'Lidl']);
  w.app.voice.store.skewMs += RATE_WINDOW_MS;
  assert.equal((await w.turn('команда', { action: 'product_add', product: 'цукор', qty: 1, unit: 'kg', store: 'Lidl' })).say, '«Цукор» уже є в цінах.');
  await doIt(w, { action: 'product_price', product: 'масло', store: 'Lidl', amountEur: 2.49 });
  assert.equal(getProduct(w.db, s.butter)!.price_cents, 249);
  assert.ok(w.db.prepare('SELECT 1 FROM price_history WHERE product_id = ? AND price_cents = 249').get(s.butter));
  const inRecipe = await w.turn('видали масло', { action: 'product_delete', product: 'Масло' });
  assert.equal(inRecipe.say, 'Продукт є в рецептах — позначте його «не купується».'); assert.equal(inRecipe.card, undefined);
  assert.ok(getProduct(w.db, s.butter));
  const vanilla = createProduct(w.db, { name: 'Ваніль', base_unit: 'g', pack_qty: 10, store: 'Lidl', price_cents: 199 }, NOW);
  await doIt(w, { action: 'product_delete', product: 'ваніль' });
  assert.equal(getProduct(w.db, vanilla), undefined);
  await doIt(w, { action: 'cake_price', cake: 'Медовик', amountEur: 36 });
  assert.equal(getCake(w.db, s.medovyk)!.price_cents, 3600);
  assert.equal(mustOrder(w.db, s.miraOrder).unit_price_cents, 3300, 'orders keep their price');
  await doIt(w, { action: 'recipe_amount', cake: 'Наполеон класичний', product: 'Вершки', qty: 350, unit: 'ml' });
  assert.equal((w.db.prepare('SELECT qty FROM recipe_items WHERE cake_id = ? AND product_id = ?').get(s.nap, s.cream) as { qty: number }).qty, 350);
  await doIt(w, { action: 'recipe_archive', cake: 'Морквяний' });
  assert.equal(getCake(w.db, cakeId(w.db, 'morkvianyi'))!.archived, 1);
  await doIt(w, { action: 'client_edit', client: 'Міра', field: 'notes', text: 'любить менше цукру' });
  assert.match(getClient(w.db, s.mira)!.notes, /любить менше цукру$/);
  await doIt(w, { action: 'client_edit', client: 'Олена', field: 'name', text: 'Олена Коваль' });
  assert.equal(getClient(w.db, s.olena)!.name, 'Олена Коваль');
  await doIt(w, { action: 'chat_link', client: 'Міра' });
  assert.equal((w.db.prepare('SELECT order_id FROM messages WHERE chat_id = ? ORDER BY id DESC').get(s.chat) as { order_id: number }).order_id, s.miraOrder);
  await doIt(w, { action: 'chat_hide', client: 'Міра' });
  assert.equal(chatById(w.db, s.chat)!.hidden, 1);
  const third = createOrder(w.db, { cakeId: s.medovyk, weightG: 1000, dueDate: '2026-12-28', clientName: 'Міра Друга' }, ctx).id;
  const keep = mustOrder(w.db, third).client_id!;
  await doIt(w, { action: 'client_merge', client: 'Олена Коваль', client2: 'Міра Друга' });
  assert.equal(getClient(w.db, keep), undefined); assert.equal(mustOrder(w.db, third).client_id, s.olena);
});

test('voice_chat_reply_card_and_send', async () => {
  const w = await vweb(); const s = shop(w.db);
  const r = await w.turn('напиши Мірі, що торт готовий', { action: 'chat_reply', client: 'Міра', text: 'торт готовий' });
  assert.equal(r.card!.confirm, 'Так, надіслати'); assert.equal(r.card!.danger, true);
  assert.deepEqual(r.card!.lines, ['[pt] торт готовий', 'Українською: торт готовий', 'WhatsApp · Português']);
  assert.equal(w.db.prepare('SELECT COUNT(*) AS n FROM outbox').get() !== undefined, true);
  const before = (w.db.prepare('SELECT COUNT(*) AS n FROM outbox').get() as { n: number }).n;
  assert.equal((await w.confirm(r.card!.token)).status, 200);
  const rows = w.db.prepare('SELECT chat_id, text FROM outbox ORDER BY id DESC').all() as { chat_id: number; text: string }[];
  assert.equal(rows.length, before + 1); assert.deepEqual(rows[0], { chat_id: s.chat, text: '[pt] торт готовий' });
  // a client with two chats: which one
  const tg = talk(w.db, 'telegram', [['in', 'Привіт']], { chat: 'tg-mira', title: 'Міра TG' });
  w.db.prepare('UPDATE chats SET client_id = ? WHERE id = ?').run(s.mira, tg);
  w.app.voice.store.skewMs += RATE_WINDOW_MS;
  const two = await w.turn('команда', { action: 'chat_reply', client: 'Міра', text: 'дякую' });
  assert.equal(two.say, 'У який чат?'); assert.deepEqual(new Set(two.choices!.map((c) => c.id)), new Set([s.chat, tg]));
  const c = await w.choose(two.dialog, tg);
  assert.deepEqual(c.card!.lines, ['дякую', 'Telegram']);
});

test('voice_hidden_chats_untouched', async () => {
  const w = await vweb(); const s = shop(w.db);
  proposal(w.db, s.chat, 'new', { cakeId: s.medovyk, cakeName: 'Медовик', weightKg: 2, dueDate: '2026-12-24' });
  // cards made while the chat was shown, confirmed after it was hidden: refused at the tap (review 1 F3)
  w.db.prepare('UPDATE messages SET order_id = NULL WHERE chat_id = ?').run(s.chat);
  const early = [await w.turn('команда', { action: 'chat_link', client: 'Міра' }), await w.turn('команда', { action: 'chat_reply', client: 'Міра', text: 'привіт' }), await w.turn('команда', { action: 'proposal_confirm', client: 'Міра' })];
  setHidden(w.db, s.chat, true);
  const translatedBefore = w.ai.calls.filter((c) => c.task === 'translate').length; // the early reply card was made while shown
  for (const e of early) assert.equal((await w.confirm(e.card!.token)).say, 'Цей чат прихований — Абелінья його не читає і нічого туди не пише.');
  assert.equal(w.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE chat_id = ? AND order_id IS NOT NULL').get(s.chat) !== undefined, true);
  assert.equal((w.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE chat_id = ? AND order_id IS NOT NULL').get(s.chat) as { n: number }).n, 0);
  assert.equal((w.db.prepare("SELECT COUNT(*) AS n FROM orders WHERE proposal_id IS NOT NULL").get() as { n: number }).n, 0);
  w.app.voice.store.skewMs += RATE_WINDOW_MS;
  const outbox = (w.db.prepare('SELECT COUNT(*) AS n FROM outbox').get() as { n: number }).n;
  for (const i of [{ action: 'chat_reply', client: 'Міра', text: 'привіт' }, { action: 'chat_link', client: 'Міра' }, { action: 'chat_hide', client: 'Міра' }] as Partial<Intent>[]) {
    const r = await w.turn('команда', i);
    assert.equal(r.say, 'Цей чат прихований — Абелінья його не читає і нічого туди не пише.', String(i.action)); assert.equal(r.card, undefined);
  }
  for (const a of ['proposal_confirm', 'proposal_reject', 'proposal_snooze'] as const) {
    const r = await w.turn('команда', { action: a, client: 'Міра' });
    assert.equal(r.say, 'Цей чат прихований — Абелінья його не читає.'); assert.equal(r.card, undefined);
  }
  assert.equal((w.db.prepare('SELECT COUNT(*) AS n FROM outbox').get() as { n: number }).n, outbox);
  assert.equal(w.ai.calls.filter((c) => c.task === 'translate').length, translatedBefore, 'nothing of the chat went to the AI while hidden');
  // the order itself is not a chat: it can still be paid by voice
  const p = await w.turn('команда', { action: 'order_prepay', client: 'Міра', amountEur: 10 });
  assert.ok(p.card);
});

test('voice_questions_answers', async () => {
  const w = await vweb(); const s = shop(w.db);
  const before = JSON.stringify(w.db.prepare('SELECT * FROM orders').all());
  let r = await w.turn('що на суботу', { action: 'q_due', date: '2026-12-19' });
  assert.equal(r.say, 'На суботу, 19 грудня 2 замовлення: Медовик 1,5 кг для Міри; Медовик 1,2 кг для Олени.');
  assert.equal(r.link?.href, '/orders'); assert.equal(r.card, undefined); assert.equal(r.listen, false);
  r = await w.turn('що на понеділок', { action: 'q_due', weekday: 1 });
  assert.equal(r.say, 'На понеділок, 14 грудня замовлень немає.');
  const owes = [s.olenaOrder, s.napOrder].map((id) => { const o = mustOrder(w.db, id); return orderQuote(w.db, o).priceCents - o.prepaid_cents; }).reduce((t, x) => t + x, 0);
  r = await w.turn('скільки винна Олена', { action: 'q_owes', client: 'Олена' });
  assert.equal(r.say, `Олена: ще треба доплатити ${eur(owes)} за 2 замовлення.`); assert.equal(r.link?.href, `/clients/${s.olena}`);
  r = await w.turn('що купити', { action: 'q_buy' });
  assert.match(r.say, /^Купити 3 позиції: .*Масло 82%.*\. В «Інше»: Харчова плівка, 1 рулон\.$/);
  const m = monthTotals(w.db, '2026-12');
  r = await w.turn('яка виручка за місяць', { action: 'q_month' });
  assert.equal(r.say, `У грудні виручка ${eur(m.revenue)}, прибуток ${eur(m.profit)}, закрито ${m.orders} замовлень.`);
  r = await w.turn('що з замовленням Міри', { action: 'q_order', client: 'Міра' });
  assert.equal(r.say, 'Медовик 1,5 кг для Міри, субота, 19 грудня — статус «Нове», без передоплати.');
  assert.equal(r.link?.href, `/orders/${s.miraOrder}`);
  assert.equal(JSON.stringify(w.db.prepare('SELECT * FROM orders').all()), before, 'nothing written');
});

test('voice_free_items_by_voice', async () => {
  const w = await vweb(); shop(w.db);
  const r = await w.turn('додай плівку в закупи, 2 рулони', { action: 'free_add', text: 'плівка', amountText: '2 рулони' });
  assert.deepEqual(r.card!.lines, ['плівка — 2 рулони']);
  assert.equal(listFree(w.db, NOW).length, 1, 'nothing before the tap');
  await w.confirm(r.card!.token);
  await w.confirm(r.card!.token);
  assert.deepEqual(listFree(w.db, NOW).map((f) => [f.text, f.amount]), [['Харчова плівка', '1 рулон'], ['плівка', '2 рулони']]);
  const two = await w.turn('прибери плівку', { action: 'free_remove', text: 'плівку' });
  assert.equal(two.say, 'Що саме прибрати?');
  const id = listFree(w.db, NOW).find((f) => f.text === 'плівка')!.id;
  const c = await w.choose(two.dialog, id);
  await w.confirm(c.card!.token);
  assert.deepEqual(listFree(w.db, NOW).map((f) => f.text), ['Харчова плівка']);
  const long = await w.turn('команда', { action: 'free_add', text: 'ж'.repeat(121) });
  assert.equal(long.say, 'Не більше 120 символів.'); assert.equal(long.card, undefined);
});
