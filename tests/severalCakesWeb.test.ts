// Several cakes in one conversation, through the real pages: cards, confirm form, order page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { NOW, cakeId } from './helpers.ts';
import { web, type Web } from './webkit.ts';
import { talk } from './chatkit.ts';
import { runChat, openProposals, getProposal } from '../src/domain/proposals.ts';
import { getOrder } from '../src/domain/orders.ts';
import type { AgreementT } from '../src/ai/client.ts';

const LINES: [('in' | 'out'), string][] = [
  ['in', 'Можете сделать красный бархат с вишней?'], ['out', 'С вишней стоимость будет 45€/кг'],
  ['in', 'Ещё и медовик. Можно по 1.5 кг?'], ['out', 'На 19.12 смогу подготовить тортики'],
];
async function two(o: { velvet?: Partial<AgreementT>; honey?: Partial<AgreementT> } = {}) {
  const w = await web(); const chatId = talk(w.db, 'whatsapp', LINES);
  const velvet = cakeId(w.db, 'chervony-oksamyt'); const honey = cakeId(w.db, 'medovyk-chay');
  w.ai.agreements.push([
    { cakeId: velvet, weightKg: 1.5, dueDate: '2026-12-19', wishes: 'з вишнею', agreedPriceEur: 45, quote: LINES[0][1], ...o.velvet },
    { cakeId: honey, weightKg: 1.5, dueDate: '2026-12-19', quote: LINES[2][1], ...o.honey }]);
  await runChat(w.db, w.ai, chatId, { now: NOW });
  const [a, b] = openProposals(w.db, chatId);
  return { w, chatId, velvet, honey, a, b };
}
/** The form's values as the browser would post them. */
function formOf(html: string): Record<string, string> {
  const f: Record<string, string> = {};
  const form = html.slice(html.indexOf('data-quote-url'));
  for (const m of form.matchAll(/<input[^>]*>/g)) {
    const name = /name="([^"]+)"/.exec(m[0])?.[1]; if (!name) continue;
    if (/type="radio"/.test(m[0]) && !/ checked/.test(m[0])) continue;
    f[name] = /value="([^"]*)"/.exec(m[0])?.[1] ?? '';
  }
  f.notes = /<textarea id="f-notes"[^>]*>([^<]*)</.exec(form)?.[1] ?? '';
  return { ...f, op: 'save' };
}
const orders = (w: Web) => (w.db.prepare('SELECT COUNT(*) n FROM orders').get() as { n: number }).n;
const idOf = (r: { location: string }) => Number(/^\/orders\/(\d+)/.exec(r.location)![1]);

test('wish_on_card_and_notes', async () => {
  const { w, chatId, a, b } = await two();
  for (const url of ['/', `/chats/${chatId}`]) {
    const page = (await w.get(url)).body;
    assert.match(page, /<strong>Червоний оксамит · 1,5 кг/, url); assert.match(page, /<strong>Медовик · 1,5 кг/, url);
    assert.equal(page.match(/Побажання: з вишнею/g)?.length, 1, `${url}: only on its cake`);
    assert.ok(page.includes(`/proposals/${a.id}"`) && page.includes(`/proposals/${b.id}"`));
  }
  const r = await w.post(`/proposals/${a.id}/confirm`, formOf((await w.get(`/proposals/${a.id}`)).body));
  assert.equal(getOrder(w.db, idOf(r))!.notes, 'Побажання: з вишнею');
});

test('agreed_price_form', async () => {
  const { w, velvet, honey, a, b } = await two();
  const page = (await w.get(`/proposals/${a.id}`)).body;
  assert.match(page, /Домовлена ціна за 1 кг, €/); assert.match(page, /У чаті ви назвали 45,00\s€ за кг, а в каталозі 40,00\s€/);
  assert.match(page, /67,50/, '1,5 kg at 45 €');
  const form = formOf(page); assert.equal(form.unitPrice, '45');
  const quote = async (f: Record<string, string>) => (await w.post('/orders/quote', { ...form, ...f })).body;
  assert.match(await quote({ unitPrice: '50' }), /75,00/); assert.match(await quote({ unitPrice: '' }), /60,00/, 'empty: the catalogue price');
  assert.match(await quote({ cakeId: String(honey) }), /49,50/, 'another cake: its own price');
  for (const bad of ['0', '-5', 'abc', '10000,01']) {
    const r = await w.post(`/proposals/${a.id}/confirm`, { ...form, unitPrice: bad });
    assert.equal(r.status, 400, bad); assert.match(r.body, /Перевірте ціну — напр\. 45 або 45,50/); assert.ok(r.body.includes(`value="${bad}"`), 'input kept');
  }
  assert.equal(orders(w), 0);
  const id = idOf(await w.post(`/proposals/${a.id}/confirm`, { ...form, unitPrice: '46,50' }));
  assert.equal(getOrder(w.db, id)!.unit_price_cents, 4650);
  assert.equal((w.db.prepare('SELECT price_cents p FROM cakes WHERE id = ?').get(velvet) as { p: number }).p, 4000, 'the catalogue is not touched');
  // an edit keeps the price of the order
  const edit = formOf((await w.get(`/orders/${id}/edit`)).body); assert.equal('unitPrice' in edit, false);
  assert.equal((await w.post(`/orders/${id}`, { ...edit, weight: '2' })).status, 303);
  assert.deepEqual([getOrder(w.db, id)!.unit_price_cents, getOrder(w.db, id)!.weight_g], [4650, 2000]);
  // the other cake has no such field and takes the catalogue price
  const second = (await w.get(`/proposals/${b.id}`)).body; assert.doesNotMatch(second, /Домовлена ціна/);
  assert.equal(getOrder(w.db, idOf(await w.post(`/proposals/${b.id}/confirm`, formOf(second))))!.unit_price_cents, 3300);
  // an emptied price, and another cake chosen in the form
  const k = await two(); const f2 = formOf((await k.w.get(`/proposals/${k.a.id}`)).body);
  assert.equal(getOrder(k.w.db, idOf(await k.w.post(`/proposals/${k.a.id}/confirm`, { ...f2, cakeId: String(k.honey) })))!.unit_price_cents, 3300);
  const m = await two(); const f3 = formOf((await m.w.get(`/proposals/${m.a.id}`)).body);
  assert.equal(getOrder(m.w.db, idOf(await m.w.post(`/proposals/${m.a.id}/confirm`, { ...f3, unitPrice: '' })))!.unit_price_cents, 4000);
});

test('agreed_price_of_unlisted_cake', async () => {
  const { w, honey, a } = await two({ velvet: { cakeId: null, cakeName: 'Спартак' } });
  const page = (await w.get(`/proposals/${a.id}`)).body;
  assert.match(page, /ШІ не знайшов «Спартак» у каталозі/); assert.match(page, /У чаті ви назвали 45,00/);
  const id = idOf(await w.post(`/proposals/${a.id}/confirm`, { ...formOf(page), cakeId: String(honey) }));
  assert.equal(getOrder(w.db, id)!.unit_price_cents, 4500, 'no cake was known: the price goes to the one she picks');
});

test('time_not_agreed_note', async () => {
  // orders have no time (2026-12-18): a card with or without an old time opens without a time field or note
  const { w, a, b } = await two({ honey: { dueTime: '17:30' } as unknown as Partial<AgreementT> });
  const p1 = (await w.get(`/proposals/${a.id}`)).body; const p2 = (await w.get(`/proposals/${b.id}`)).body;
  assert.doesNotMatch(p1, /про час не домовлялись/); assert.equal(formOf(p1).dueTime, undefined);
  assert.doesNotMatch(p2, /про час не домовлялись|17:30/); assert.equal(formOf(p2).dueTime, undefined);
  assert.doesNotMatch((await w.get('/orders/new')).body, /про час не домовлялись/);
});

test('second_order_shows_quote_and_chat', async () => {
  const { w, chatId, a, b } = await two();
  const [o1, o2] = [idOf(await w.post(`/proposals/${a.id}/confirm`, formOf((await w.get(`/proposals/${a.id}`)).body))), idOf(await w.post(`/proposals/${b.id}/confirm`, formOf((await w.get(`/proposals/${b.id}`)).body)))];
  const page = (await w.get(`/orders/${o2}`)).body;
  assert.match(page, /class="ordermsgs"[\s\S]*«Ещё и медовик\. Можно по 1\.5 кг\?»/); assert.ok(page.includes(`href="/chats/${chatId}"`));
  assert.doesNotMatch(page, /\(0 повід\.\)/); assert.match(page, /переписка спільна з іншим замовленням/);
  assert.match((await w.get(`/orders/${o1}`)).body, /class="ordermsgs"/, 'the first one holds the messages');
});

test('double_submit_and_replaced_card', async () => {
  const { w, chatId, a, b } = await two();
  const form = formOf((await w.get(`/proposals/${a.id}`)).body); const open = formOf((await w.get(`/proposals/${b.id}`)).body);
  const r1 = await w.post(`/proposals/${a.id}/confirm`, form); const r2 = await w.post(`/proposals/${a.id}/confirm`, form); const r3 = await w.post(`/proposals/${a.id}/confirm`, { ...form, form_token: randomUUID() });
  assert.deepEqual([r2.location, r3.location].map((l) => idOf({ location: l })), [idOf(r1), idOf(r1)]); assert.equal(orders(w), 1);
  // the second card is replaced while its form is open
  w.db.prepare("UPDATE proposals SET status = 'dismissed' WHERE id = ?").run(b.id);
  const late = await w.post(`/proposals/${b.id}/confirm`, open);
  assert.equal(late.status, 409); assert.match(late.body, /ШІ уточнив цю домовленість/); assert.equal(orders(w), 1);
  assert.equal(getProposal(w.db, b.id)!.status, 'dismissed');
  const r = await w.app.inject({ method: 'GET', url: `/proposals/${b.id}`, headers: { cookie: w.cookie } });
  assert.equal(r.headers.location, `/chats/${chatId}`, 'an old link leads to the chat with the right card');
});

test('recheck_button_replaces_glued_cards', async () => {
  const w = await web(); const chatId = talk(w.db, 'whatsapp', LINES);
  const last = (w.db.prepare('SELECT MAX(id) m FROM messages WHERE chat_id = ?').get(chatId) as { m: number }).m;
  w.db.prepare("INSERT INTO proposals(chat_id, kind, payload, anchor_message_id, fingerprint, quote_text, created_at) VALUES (?, 'new', ?, ?, 'x', '', ?)").run(chatId, JSON.stringify({ kind: 'new_order', cakeName: 'Червоний оксамит і Медовик', cakeId: null, weightKg: 1.5, qty: 2, dueDate: '2026-12-19', dueTime: null, quote: '' }), last, NOW);
  assert.match((await w.get(`/chats/${chatId}`)).body, /Червоний оксамит і Медовик/);
  w.ai.agreements.push([{ cakeId: cakeId(w.db, 'chervony-oksamyt'), weightKg: 1.5 }, { cakeId: cakeId(w.db, 'medovyk-chay'), weightKg: 1.5 }]);
  assert.match((await w.post(`/chats/${chatId}/recheck`, {})).location, /rechecked_found/);
  const page = (await w.get(`/chats/${chatId}`)).body;
  assert.doesNotMatch(page, /оксамит і Медовик/); assert.equal(page.match(/ШІ знайшов домовленість<?/g)!.length >= 2, true);
});

test('doubtful_price_is_shown', async () => { // F3
  const { w, a } = await two({ velvet: { agreedPriceEur: 30 } }); // nobody named 30
  const page = (await w.get(`/proposals/${a.id}`)).body;
  assert.match(page, /Перевірте ціну за 1 кг, €/); assert.match(page, /У чаті є ціна 30,00\s*€ за кг, але незрозуміло, чи ви на неї погодились\. У каталозі 40,00\s*€/);
  const f = formOf(page);
  const id = idOf(await w.post(`/proposals/${a.id}/confirm`, f));
  assert.equal(getOrder(w.db, id)!.unit_price_cents, 4000, 'not applied by itself');
});

test('form_banner_readable', async () => {
  const { w, a } = await two();
  const page = (await w.get(`/proposals/${a.id}`)).body;
  assert.match(page, /ШІ знайшов домовленість<\/span><span class="small aiwho">/, 'channel and name on a line of their own');
  assert.match(page, /<span class="m">Перевірте поля/, 'the light tone for dark panels');
});
