// Text item → product card swap (review 20261214-110318 F1/F2): reproduced by the reviewer, kept as regression tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, TEST_ENV, NOW, TODAY, withNapoleonRecipe } from './helpers.ts';
import { deriveKey } from '../src/lib/crypto.ts';
import { secretSet } from '../src/domain/kv.ts';
import { createOrder } from '../src/domain/orders.ts';
import { sendToLidl } from '../src/domain/lidlSend.ts';
import { LidlShoppingApi } from '../src/integrations/lidlShopping.ts';
import { fakeLidlShopping } from '../src/integrations/lidlShoppingFake.ts';
const KEY = deriveKey(TEST_ENV.APP_SECRET_KEY, 'secrets');
const PERIOD = { from: TODAY, to: '2026-12-13' };
function scene(strip = { del: false }) {
  const db = freshDb(); const ids = withNapoleonRecipe(db);
  db.prepare('INSERT INTO product_names(product_id, store, pt_name, last_seen) VALUES (?,?,?,?)').run(ids.butter, 'Lidl', 'MANTEIGA S/SAL 250G', '2026-12-01');
  createOrder(db, { cakeId: ids.cake, weightG: 1000, dueDate: '2026-12-12', dueTime: '12:00', clientName: 'A' }, { now: NOW, today: TODAY });
  secretSet(db, KEY, 'lidl_refresh_token', 'ref-0', NOW);
  const fake = fakeLidlShopping();
  const f = (async (u: any, init: any) => {
    if (strip.del && init?.method === 'PATCH' && typeof init.body === 'string') { const b = JSON.parse(init.body); if (b.list?.deletedItems) b.list.deletedItems = []; init = { ...init, body: JSON.stringify(b) }; }
    return fake.fetch(u, init);
  }) as typeof fetch;
  const api = new LidlShoppingApi(db, KEY, { fetchFn: f, clock: { now: () => NOW, sleep: async () => {} } });
  const send = (now: number) => sendToLidl(db, KEY, api, { ...PERIOD, now });
  const butterItems = () => fake.state.lists[0].items.filter((i) => String(i.title).startsWith('MANTEIGA') || i.productId === '8835544065899_PT');
  const map = () => db.prepare('SELECT product_id, item_id, pending FROM lidl_list_items WHERE product_id = ?').all(ids.butter);
  return { db, ids, fake, send, butterItems, map, strip };
}
const P = '8835544065899_PT';
test('A_dropped_replace_write_then_retry_leaves_one_butter_item', async () => {
  const s = scene(); await s.send(NOW);
  s.db.prepare('UPDATE products SET lidl_plus_id = ? WHERE id = ?').run(P, s.ids.butter);
  s.fake.state.dropWrites = true; const r1 = await s.send(NOW + 60_000);
  s.fake.state.dropWrites = false; const r2 = await s.send(NOW + 120_000);
  assert.equal(s.butterItems().length, 1);
});
test('B_card_lands_delete_dropped_then_retry_leaves_one_butter_item', async () => {
  const s = scene(); await s.send(NOW);
  s.db.prepare('UPDATE products SET lidl_plus_id = ? WHERE id = ?').run(P, s.ids.butter);
  s.strip.del = true; const r1 = await s.send(NOW + 60_000);
  s.strip.del = false; const r2 = await s.send(NOW + 120_000); const r3 = await s.send(NOW + 180_000);
  assert.equal(s.butterItems().length, 1);
});
test('C_owner_edit_of_crm_text_item_survives_replace', async () => {
  const s = scene(); await s.send(NOW);
  const t = s.butterItems()[0]; t.quantity = 9; t.title = 'MANTEIGA (minha nota)';
  s.db.prepare('UPDATE products SET lidl_plus_id = ? WHERE id = ?').run(P, s.ids.butter);
  const r = await s.send(NOW + 60_000);
  assert.ok(s.fake.state.lists[0].items.some((i) => i.quantity === 9), 'owner edit lost');
});
test('D_owner_items_untouched_and_checked_text_kept', async () => {
  const s = scene(); await s.send(NOW);
  s.butterItems()[0].isChecked = true;
  s.db.prepare('UPDATE products SET lidl_plus_id = ? WHERE id = ?').run(P, s.ids.butter);
  const r = await s.send(NOW + 60_000);
  const items = s.fake.state.lists[0].items;
  assert.ok(items.some((i) => i.id === 'own-1')); assert.ok(items.some((i) => i.isChecked && String(i.title).startsWith('MANTEIGA')));
});
