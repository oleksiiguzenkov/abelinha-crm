import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW, TODAY, cakeId } from './helpers.ts';
import { talk } from './chatkit.ts';
import { clientForChat, mergeClients, getClient, updateClient } from '../src/domain/clients.ts';
import { createOrder } from '../src/domain/orders.ts';

test('merge_clients', () => {
  const db = freshDb();
  const tg = talk(db, 'telegram', [['in', 'Olá']], { chat: 'tg-ana', title: 'Ana (Telegram)' });
  const wa = talk(db, 'whatsapp', [['in', 'Olá']], { chat: 'wa-ana', title: 'Ana Silva' });
  const a = clientForChat(db, tg, NOW);
  const b = clientForChat(db, wa, NOW);
  assert.notEqual(a, b);
  updateClient(db, a, { notes: 'sem glúten' });
  updateClient(db, b, { notes: 'prefere MB Way' });
  const cake = cakeId(db, 'medovyk-chay');
  const o1 = createOrder(db, { cakeId: cake, weightG: 1500, dueDate: '2026-12-20', dueTime: '12:00', chatId: tg }, { now: NOW, today: TODAY }).id;
  const o2 = createOrder(db, { cakeId: cake, weightG: 2000, dueDate: '2026-12-27', dueTime: '12:00', chatId: wa }, { now: NOW, today: TODAY }).id;
  mergeClients(db, a, b);
  assert.equal(getClient(db, b), undefined);
  const chats = db.prepare('SELECT id, client_id FROM chats ORDER BY id').all() as { id: number; client_id: number }[];
  assert.deepEqual(chats.map((c) => c.client_id), [a, a]);
  const orders = db.prepare('SELECT id, client_id, chat_id FROM orders ORDER BY id').all() as { id: number; client_id: number; chat_id: number }[];
  assert.deepEqual(orders, [{ id: o1, client_id: a, chat_id: tg }, { id: o2, client_id: a, chat_id: wa }]);
  assert.equal(getClient(db, a)!.notes, 'sem glúten\nprefere MB Way');
  assert.throws(() => mergeClients(db, a, a), /same_client|той самий/);
});
