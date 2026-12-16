// Chat and settings pages for the gate and the message links (plan T3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NOW, TODAY, cakeId } from './helpers.ts';
import { web } from './webkit.ts';
import { talk, AGREE } from './chatkit.ts';
import { runChat, getProposal } from '../src/domain/proposals.ts';
import { JevHttp } from '../src/ai/jev.ts';
import { fakeJev } from '../src/ai/jevFake.ts';
import { createOrder } from '../src/domain/orders.ts';
import { getSettings } from '../src/domain/settings.ts';
import { setHidden } from '../src/domain/sync.ts';

test('proposal_card_confidence', async () => {
  const w = await web(); const f = fakeJev();
  f.state.fixed = { agreed: 0.874, change_or_paid: 0.1 };
  const chatId = talk(w.db, 'whatsapp', AGREE);
  const pid = await runChat(w.db, w.ai, chatId, { now: NOW, jev: new JevHttp(w.db, f.state.key, () => NOW, f.fetch) });
  assert.equal(getProposal(w.db, pid!)!.confidence, 0.874);
  const page = await w.get(`/chats/${chatId}`);
  assert.match(page.body, /<span class="conf">впевненість 87%<\/span>/);
  // owner 2026-12-14 («ШІ в цьому чаті — кому это нужно?»): no gate details on the chat page; the recheck is in the ⋯ menu
  assert.doesNotMatch(page.body, /ШІ в цьому чаті|data-jev-last/);
  assert.match(page.body, new RegExp(`action="/chats/${chatId}/recheck"[^]*?Знайти замовлення в чаті`));
});

test('jev_threshold_setting', async () => {
  const w = await web();
  const page = await w.get('/more/settings');
  assert.match(page.body, /name="jevThreshold"[^>]*value="0,35"|value="0,35"[^>]*name="jevThreshold"/);
  const form = (v: string) => ({ jevThreshold: v });
  for (const [v, ok] of [['-0,01', false], ['0', true], ['1', true], ['1,01', false], ['abc', false]] as const) {
    const r = await w.post('/more/settings', form(v));
    assert.equal(r.status, ok ? 303 : 400, `threshold ${v}`);
    if (!ok) assert.match(r.body, /Поріг Jev/);
  }
  await w.post('/more/settings', form('0,5'));
  assert.equal(getSettings(w.db).jevThreshold, 0.5, 'read back, applies without restart');
  await w.post('/more/settings', { jevUsdPerMTok: '0,05' });
  assert.equal(getSettings(w.db).jevUsdPerMTok, 0.05);
});

test('connections_jev_row', async () => {
  const off = await web();
  const p0 = await off.get('/more/connections');
  assert.match(p0.body, /Jev — «договорились\?»<\/strong><span class="chip[^"]*">не підключено/);
  assert.doesNotMatch(p0.body, /Перевірити звʼязок/);
  assert.equal((await off.post('/more/connections/jev/check', {})).status, 400);

  const w = await web({ jev: true });
  assert.match((await w.get('/more/connections')).body, /Jev — «договорились\?»<\/strong><span class="chip[^"]*">підключено/);
  const ok = await w.post('/more/connections/jev/check', {});
  assert.equal(ok.status, 303); assert.equal(ok.location, '/more/connections?t=jev_ok#jev');
  assert.equal(w.jev!.requests.length, 1, 'one harmless request');
  assert.match((await w.get('/more/connections')).body, /<span class="chip ok">працює/);
  w.jev!.script.push({ status: 401 });
  const bad = await w.post('/more/connections/jev/check', {});
  assert.equal(bad.status, 502);
  assert.match(bad.body, /Jev не прийняв ключ/);
  const p2 = await w.get('/more/connections');
  assert.match(p2.body, /<span class="chip alert">помилка/);
  assert.equal((p2.body.match(/data-jev-error/g) ?? []).length, 1, 'one warning');
  assert.match(p2.body, /<code>jev_http_401<\/code>/);
});

test('manual_link_unlink_web', async () => {
  const w = await web();
  const chatId = talk(w.db, 'whatsapp', AGREE);
  const other = talk(w.db, 'telegram', [['in', 'Olá bolo']], { chat: 'o' });
  const id = createOrder(w.db, { cakeId: cakeId(w.db, 'fraisier'), weightG: 2000, dueDate: '2026-12-20', dueTime: '15:00', chatId }, { now: NOW, today: TODAY }).id;
  const foreign = createOrder(w.db, { cakeId: cakeId(w.db, 'fraisier'), weightG: 2000, dueDate: '2026-12-20', dueTime: '15:00', chatId: other }, { now: NOW, today: TODAY }).id;
  const [m1] = w.db.prepare('SELECT id FROM messages WHERE chat_id = ? ORDER BY id').all(chatId) as { id: number }[];
  const page = await w.get(`/chats/${chatId}`);
  assert.match(page.body, new RegExp(`action="/chats/${chatId}/messages/${m1.id}/unlink"`));
  assert.match(page.body, /Привʼязати до замовлення…/);
  const un = await w.post(`/chats/${chatId}/messages/${m1.id}/unlink`, {});
  assert.equal(un.status, 303);
  assert.equal((w.db.prepare('SELECT order_id o FROM messages WHERE id = ?').get(m1.id) as { o: number | null }).o, null);
  assert.equal((await w.post(`/chats/${chatId}/messages/${m1.id}/link`, { orderId: String(foreign) })).status, 400, 'another chat\'s order');
  assert.equal((await w.post(`/chats/${chatId}/messages/${m1.id}/link`, { orderId: 'x' })).status, 400);
  const otherMsg = (w.db.prepare('SELECT id FROM messages WHERE chat_id = ?').get(other) as { id: number }).id;
  assert.equal((await w.post(`/chats/${chatId}/messages/${otherMsg}/link`, { orderId: String(id) })).status, 404, 'another chat\'s message');
  assert.equal((await w.post(`/chats/${chatId}/messages/${m1.id}/link`, { orderId: String(id) })).status, 303);
  assert.equal((w.db.prepare('SELECT order_id o FROM messages WHERE id = ?').get(m1.id) as { o: number | null }).o, id, 'read back');
});

test('new_routes_guarded', async () => {
  const w = await web({ jev: true });
  const chatId = talk(w.db, 'whatsapp', AGREE);
  const pid = (await runChat(w.db, w.ai, chatId, { now: NOW }))!;
  const mid = (w.db.prepare('SELECT id FROM messages WHERE chat_id = ?').get(chatId) as { id: number }).id;
  const routes = [`/chats/${chatId}/recheck`, `/chats/${chatId}/messages/${mid}/link`, `/chats/${chatId}/messages/${mid}/unlink`, `/proposals/${pid}/paid`, '/more/connections/jev/check'];
  for (const url of routes) {
    assert.equal((await w.post(url, { orderId: '1' }, { cookie: '' })).status, 401, `${url} without a session`);
    assert.equal((await w.post(url, { orderId: '1' }, { origin: 'https://evil.example' })).status, 403, `${url} cross-site`);
    assert.equal((await w.post(url, { orderId: '1' }, { origin: null })).status, 403, `${url} Origin missing`);
    assert.equal((await w.get(url)).status, 405, `${url} GET`);
  }
  assert.equal(w.jev!.requests.length, 0, 'refused requests reached nothing');
  assert.equal((await w.post(`/proposals/${pid}/paid`, {})).status, 410, 'a new-order proposal is not a payment');
  assert.equal((await w.post('/chats/999999/recheck', {})).status, 404);
});

test('recheck_forces_openai', async () => {
  const w = await web({ jev: true });
  const chatId = talk(w.db, 'whatsapp', AGREE);
  const f = fakeJev(); f.state.fixed = { agreed: 0.05, change_or_paid: 0.05 };
  const jev = new JevHttp(w.db, f.state.key, () => NOW, f.fetch);
  assert.equal(await runChat(w.db, w.ai, chatId, { now: NOW, jev }), null, 'the gate said no');
  const n = w.ai.calls.filter((c) => c.task === 'proposal').length;
  const r = await w.post(`/chats/${chatId}/recheck`, {});
  assert.equal(r.status, 303); assert.equal(r.location, `/chats/${chatId}?t=rechecked_found`);
  assert.equal(w.ai.calls.filter((c) => c.task === 'proposal').length, n + 1, 'OpenAI ran');
  assert.ok(w.db.prepare("SELECT 1 FROM proposals WHERE chat_id = ? AND status = 'open'").get(chatId));
  // empty window: says so
  w.db.prepare('UPDATE messages SET handled = 1 WHERE chat_id = ?').run(chatId);
  const e = await w.post(`/chats/${chatId}/recheck`, {});
  assert.equal(e.location, `/chats/${chatId}?t=nothing_new`);
  assert.match((await w.get(e.location)).body, /Нічого нового/);
  setHidden(w.db, chatId, true);
  assert.equal((await w.post(`/chats/${chatId}/recheck`, {})).status, 409);
});

test('paid_confirm_web', async () => {
  const w = await web();
  const chatId = talk(w.db, 'whatsapp', AGREE);
  const id = createOrder(w.db, { cakeId: cakeId(w.db, 'fraisier'), weightG: 2000, dueDate: '2026-12-20', dueTime: '15:00', chatId }, { now: NOW, today: TODAY }).id;
  talk(w.db, 'whatsapp', [['in', 'Paguei agora por MB Way']]);
  const pid = (await runChat(w.db, w.ai, chatId, { now: NOW }))!;
  assert.match((await w.get(`/chats/${chatId}`)).body, new RegExp(`action="/proposals/${pid}/paid"[\\s\\S]*Підтвердити оплату`));
  const r = await w.post(`/proposals/${pid}/paid`, {});
  assert.equal(r.location, `/orders/${id}?t=paid_ack#pay`);
  assert.equal(getProposal(w.db, pid)!.status, 'accepted');
  assert.equal((w.db.prepare('SELECT COUNT(*) n FROM messages WHERE chat_id = ? AND order_id IS NULL').get(chatId) as { n: number }).n, 0);
  assert.match((await w.get(`/orders/${id}`)).body, /id="pay"/);
});

test('order_page_conversation', async () => {
  const w = await web();
  const chatId = talk(w.db, 'whatsapp', [...AGREE, ['in', '<b>sem glúten</b>, por favor']]);
  const id = createOrder(w.db, { cakeId: cakeId(w.db, 'fraisier'), weightG: 2000, dueDate: '2026-12-20', dueTime: '15:00', chatId }, { now: NOW, today: TODAY }).id;
  w.db.prepare("UPDATE messages SET translation_uk = 'Без глютену, будь ласка' WHERE chat_id = ? AND text LIKE '%glúten%'").run(chatId);
  talk(w.db, 'whatsapp', [['in', 'Mensagem depois do pedido']]);
  const page = await w.get(`/orders/${id}`);
  assert.match(page.body, /Переписка щодо замовлення/);
  assert.match(page.body, /<li class="om in"><span class="who small muted">Клієнт · [^<]+<\/span><p>Olá! Queria um fraisier/);
  assert.match(page.body, /<li class="om out"><span class="who small muted">Ми · /);
  assert.match(page.body, /&lt;b&gt;sem glúten&lt;\/b&gt;/, 'escaped');
  assert.match(page.body, /Переклад: Без глютену, будь ласка/);
  assert.doesNotMatch(page.body, /Mensagem depois do pedido/, 'only its own messages');
});
