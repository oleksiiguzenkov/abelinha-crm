import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zonedToUtc, localDate, localTime, untilSunday, minusOneMonth } from '../src/lib/time.ts';
import { eur, parseEur } from '../src/lib/money.ts';
import { loadConfig, ConfigError } from '../src/config.ts';
import { encrypt, decrypt, deriveKey } from '../src/lib/crypto.ts';
import Database from 'better-sqlite3';
import { openDb, migrate } from '../src/db/index.ts';
import { MIGRATIONS } from '../src/db/migrations.ts';
import { getSettings, saveSettings, DEFAULTS } from '../src/domain/settings.ts';
import { TEST_ENV } from './helpers.ts';
import { canonicalPhone } from '../src/lib/phone.ts';

// db.test: A103
test('migrations_idempotent', () => {
  const db = openDb(':memory:');
  assert.equal(migrate(db), 0);
  assert.ok((db.pragma('user_version', { simple: true }) as number) >= 1);
});

/** A database migrated up to version `upto` only, to test the next migration on real old rows. */
function dbAt(upto: number) {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  for (let i = 0; i < upto; i++) db.exec(MIGRATIONS[i]);
  db.pragma(`user_version = ${upto}`);
  return db;
}

test('migration6_resets_claude_models', () => {
  const db = dbAt(5);
  const put = db.prepare('INSERT INTO settings(key, value) VALUES (?, ?)');
  put.run('modelFast', JSON.stringify('claude-haiku-5-5'));
  put.run('modelSmart', JSON.stringify('my-own-model'));
  put.run('sttEurPerMin', '0.002');
  migrate(db);
  const s = getSettings(db);
  assert.equal(s.modelFast, 'gpt-6-luna', 'a stored claude model is replaced by the OpenAI default');
  assert.equal(s.modelSmart, 'my-own-model', 'any other stored model is kept');
  assert.equal(DEFAULTS.modelSmart, 'gpt-6.2-sol');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM settings WHERE key = 'sttEurPerMin'").get()!['n' as never], 0);
});

test('migration6_slices_to_kg', () => {
  const db = dbAt(5);
  db.prepare("INSERT INTO cakes(id, slug, name, unit, price_cents, created_at) VALUES (1, 'nap', 'Наполеон', 'kg', 3500, 0)").run();
  const bake = db.prepare(`INSERT INTO bakes(id, cake_id, cake_name, unit, mode, weight_g, due_date, due_time, slice_g, slice_price_cents, created_at, updated_at)
    VALUES (?, 1, 'Наполеон', 'kg', ?, 2400, '2026-12-19', '12:00', ?, ?, 0, 0)`);
  bake.run(1, 'slices', 200, 700); bake.run(2, 'slices', 150, 550); bake.run(3, 'single', 200, 0);
  const line = db.prepare(`INSERT INTO orders(id, cake_id, cake_name, unit, weight_g, unit_price_cents, due_date, due_time, status, created_at, updated_at, bake_id, sale_kind, slices)
    VALUES (?, 1, 'Наполеон', 'kg', ?, ?, '2026-12-19', '12:00', 'new', 0, 0, ?, ?, ?)`);
  line.run(1, 400, 700, 1, 'slices', 2); line.run(2, 450, 550, 2, 'slices', 3); line.run(3, 1500, 3500, 3, 'whole', null);
  db.exec(MIGRATIONS[5]); // up to version 6 only: migration 10 removes these columns
  const kgOf = (id: number) => (db.prepare('SELECT kg_price_cents k FROM bakes WHERE id = ?').get(id) as { k: number }).k;
  assert.deepEqual([kgOf(1), Math.round(kgOf(2)), kgOf(3)], [3500, 3667, 3500]);
  assert.ok(Math.abs(kgOf(2) - 550000 / 150) < 1e-9, 'the €/kg of a past sale keeps sub-cent precision');
  const unit = (id: number) => (db.prepare('SELECT unit_price_cents u, weight_g w FROM orders WHERE id = ?').get(id) as { u: number; w: number });
  assert.deepEqual([unit(1).u, Math.round(unit(2).u), unit(3).u], [3500, 3667, 3500], 'slice lines become €/kg, whole orders untouched');
  assert.equal(Math.round(unit(1).w * unit(1).u / 1000), 1400, '2 × 200 g stays 14,00 €');
  assert.equal(Math.round(unit(2).w * unit(2).u / 1000), 1650, '3 × 150 g stays 16,50 €');
  const cols = (db.prepare('PRAGMA table_info(bakes)').all() as { name: string }[]).map((c) => c.name);
  assert.equal(cols.includes('slice_price_cents'), false);
});

test('migration6_keeps_past_slice_totals', async () => {
  const { lineQuote } = await import('../src/domain/orders.ts');
  const db = dbAt(5);
  db.prepare("INSERT INTO cakes(id, slug, name, unit, price_cents, created_at) VALUES (1, 'nap', 'Наполеон', 'kg', 3500, 0)").run();
  const bake = db.prepare(`INSERT INTO bakes(id, cake_id, cake_name, unit, mode, weight_g, due_date, due_time, slice_g, slice_price_cents, status, created_at, updated_at)
    VALUES (?, 1, 'Наполеон', 'kg', 'slices', 3000, '2026-12-19', '12:00', ?, ?, ?, 0, 0)`);
  // non-exact cases: 3,50 € and 1,01 € per 150 g slice, 3,33 € per 200 g slice
  bake.run(1, 150, 350, 'open'); bake.run(2, 150, 101, 'closed'); bake.run(3, 200, 333, 'open');
  const line = db.prepare(`INSERT INTO orders(id, cake_id, cake_name, unit, weight_g, unit_price_cents, due_date, due_time, status, final_price_cents, created_at, updated_at, bake_id, sale_kind, slices)
    VALUES (?, 1, 'Наполеон', 'kg', ?, ?, '2026-12-19', '12:00', ?, ?, 0, 0, ?, 'slices', ?)`);
  const cases: [number, number, number, string, number, number][] = [
    // id, slices, unit (per slice), status, bake, slice g
    [1, 20, 350, 'new', 1, 150], [2, 100, 101, 'closed', 2, 150], [3, 7, 350, 'cancelled', 1, 150], [4, 3, 333, 'prepaid', 3, 200], [5, 1, 101, 'closed', 2, 150],
  ];
  for (const [id, n, unit, st, b, g] of cases) line.run(id, n * g, unit, st, st === 'closed' ? n * unit : null, b, n);
  db.exec(MIGRATIONS[5]); // up to version 6 only
  const s = getSettings(db);
  for (const [id, n, unit] of cases) {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as import('../src/domain/orders.ts').Order;
    assert.equal(lineQuote(o, s, null).priceCents, n * unit, `line ${id}: ${n} × ${unit} stays exactly ${n * unit}`);
    if (o.status === 'closed') assert.equal(o.final_price_cents, n * unit, `line ${id}: the closed total is untouched`);
  }
  // a new line on the migrated open sale costs exactly the old slice price per slice
  const kgp = (db.prepare('SELECT kg_price_cents k FROM bakes WHERE id = 1').get() as { k: number }).k;
  assert.equal(Math.round(3 * 150 * kgp / 1000), 1050);
});

test('migration10_removes_slices', async () => {
  const { lineQuote } = await import('../src/domain/orders.ts');
  const { bakeSummary, mustBake } = await import('../src/domain/bakes.ts');
  const db = dbAt(9);
  db.prepare("INSERT INTO cakes(id, slug, name, unit, price_cents, created_at) VALUES (1, 'nap', 'Наполеон', 'kg', 3500, 0)").run();
  db.prepare("INSERT OR IGNORE INTO channels(id) VALUES ('whatsapp')").run();
  db.prepare("INSERT INTO chats(id, channel, external_id, title) VALUES (1, 'whatsapp', 'x', 'Rita')").run();
  const bake = db.prepare(`INSERT INTO bakes(id, cake_id, cake_name, unit, mode, weight_g, due_date, due_time, slice_g, kg_price_cents, reserve_slices, status, created_at, updated_at)
    VALUES (?, 1, 'Наполеон', 'kg', ?, 2400, '2026-12-19', '12:00', 200, 3500, 2, ?, 0, 0)`);
  bake.run(1, 'slices', 'open'); bake.run(2, 'slices', 'open'); bake.run(3, 'slices', 'closed'); bake.run(4, 'single', 'open');
  const line = db.prepare(`INSERT INTO orders(id, cake_id, cake_name, unit, weight_g, unit_price_cents, due_date, due_time, status, final_price_cents, created_at, updated_at, bake_id, sale_kind, slices)
    VALUES (?, 1, 'Наполеон', 'kg', ?, 3500, '2026-12-19', '12:00', ?, ?, 0, 0, ?, ?, ?)`);
  line.run(1, 400, 'new', null, 1, 'slices', 2); line.run(2, 600, 'prepaid', null, 1, 'slices', 3);
  line.run(3, 200, 'closed', 700, 3, 'slices', 1); line.run(4, 1500, 'new', null, 4, 'whole', null);
  const prop = db.prepare("INSERT INTO proposals(chat_id, kind, payload, status, fingerprint, created_at, bake_id) VALUES (1, 'slice', '{}', ?, 'f', 0, 1)");
  prop.run('open'); prop.run('accepted');
  const put = db.prepare('INSERT INTO settings(key, value) VALUES (?, ?)');
  put.run('sliceGDefault', '200'); put.run('sliceContainerCents', '30'); put.run('slicePrepayFull', 'true'); put.run('prepayPct', '40');
  migrate(db);
  const s = getSettings(db);
  const o = (id: number) => db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as import('../src/domain/orders.ts').Order;
  assert.deepEqual([1, 2, 3].map((id) => o(id).sale_kind), ['weight', 'weight', 'weight']);
  assert.equal(o(4).sale_kind, 'whole');
  assert.equal(lineQuote(o(1), s, null).baseCents, 1400, '2 × 200 g at 35 €/kg stays 14,00 €');
  assert.equal(lineQuote(o(2), s, null).baseCents, 2100);
  assert.equal(o(3).final_price_cents, 700, 'a closed total is untouched');
  const mode = (id: number) => db.prepare('SELECT mode, status FROM bakes WHERE id = ?').get(id) as { mode: string; status: string };
  assert.deepEqual(mode(1), { mode: 'shared', status: 'open' });
  assert.deepEqual(mode(2), { mode: 'shared', status: 'cancelled' }, 'an empty sale is cancelled');
  assert.deepEqual(mode(3), { mode: 'shared', status: 'closed' });
  assert.deepEqual(mode(4), { mode: 'single', status: 'open' });
  assert.deepEqual((db.prepare('SELECT status FROM proposals ORDER BY id').all() as { status: string }[]).map((r) => r.status), ['dismissed', 'accepted']);
  const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
  assert.equal(cols('orders').includes('slices'), false);
  for (const c of ['slice_g', 'reserve_slices', 'kg_price_cents']) assert.equal(cols('bakes').includes(c), false, c);
  assert.deepEqual((db.prepare("SELECT key FROM settings WHERE key LIKE 'slice%'").all() as unknown[]).length, 0);
  assert.equal(s.prepayPct, 40, 'other settings stay');
  assert.equal(s.mergeHintBelowG, 1000);
  const sum = bakeSummary(db, mustBake(db, 1));
  assert.equal(sum.revenueCents, 3500); assert.equal(sum.shares.size, 2);
  assert.equal(migrate(db), 0);
});

// review F1: the real upgrade order: slice rows exist BEFORE migration 9 flags every open order for the oven surcharge
test('migration10_real_upgrade_keeps_slice_quotes', async () => {
  const { orderQuote } = await import('../src/domain/orders.ts');
  const { unmergeBake } = await import('../src/domain/bakes.ts');
  type O = import('../src/domain/orders.ts').Order;
  for (const full of ['true', 'false', null] as const) {
    const db = dbAt(8);
    db.prepare("INSERT INTO cakes(id, slug, name, unit, price_cents, created_at) VALUES (1, 'nap', 'Наполеон', 'kg', 3500, 0)").run();
    const bake = db.prepare(`INSERT INTO bakes(id, cake_id, cake_name, unit, mode, weight_g, due_date, due_time, slice_g, kg_price_cents, reserve_slices, status, created_at, updated_at)
      VALUES (?, 1, 'Наполеон', 'kg', ?, 2400, '2026-12-19', '12:00', 200, 3500, 0, 'open', 0, 0)`);
    bake.run(1, 'slices'); bake.run(2, 'single');
    const line = db.prepare(`INSERT INTO orders(id, cake_id, cake_name, unit, weight_g, unit_price_cents, due_date, due_time, status, prepaid_cents, oven_minutes, created_at, updated_at, bake_id, sale_kind, slices)
      VALUES (?, 1, 'Наполеон', 'kg', ?, 3500, '2026-12-19', '12:00', ?, ?, 60, 0, 0, ?, ?, ?)`);
    line.run(1, 400, 'prepaid', 1400, 1, 'slices', 2); // 2 × 200 g, paid in full
    line.run(2, 600, 'new', 0, 1, 'slices', 3);
    line.run(3, 1500, 'new', 0, 2, 'whole', null);
    const put = db.prepare('INSERT INTO settings(key, value) VALUES (?, ?)');
    put.run('prepayPct', '40'); if (full) put.run('slicePrepayFull', full);
    migrate(db);
    const s = getSettings(db);
    const o = (id: number) => db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as O;
    const fullPrepay = full !== 'false';
    for (const [id, price] of [[1, 1400], [2, 2100]] as const) {
      const q = orderQuote(db, o(id), s);
      assert.equal(q.priceCents, price, `${full}: line ${id} keeps its quoted ${price}, no oven surcharge`);
      assert.equal(q.prepayCents, fullPrepay ? price : Math.round(price * 0.4), `${full}: line ${id} prepay`);
      assert.equal(q.prepayPct, fullPrepay ? 100 : 40);
    }
    assert.equal(o(3).oven_surcharge, 0, 'no oven surcharge after migration 16');
    assert.equal(orderQuote(db, o(3), s).prepayPct, 40);
    // apart again, each line is a single cake and still keeps its price and prepay
    unmergeBake(db, 1, { now: 1, today: '2026-12-11' });
    const q1 = orderQuote(db, o(1), s);
    assert.equal(q1.priceCents, 1400); assert.equal(q1.prepayCents, fullPrepay ? 1400 : 560);
  }
});

test('phone_never_plus_zero', () => {
  assert.equal(canonicalPhone('0123456789'), null);
  assert.equal(canonicalPhone('+0 351 912 345 678'), null);
  assert.equal(canonicalPhone('000351912345678'), null);
  assert.equal(canonicalPhone('912345678'), '+351912345678');
  assert.equal(canonicalPhone('00351 912 345 678'), '+351912345678');
  assert.equal(canonicalPhone('+44 7700 900123'), '+447700900123');
});

test('migration_15_marks_receipt_one_piece_products_guessed', async () => {
  const Database = (await import('better-sqlite3')).default;
  const { MIGRATIONS } = await import('../src/db/migrations.ts');
  const db = new Database(':memory:');
  for (let i = 0; i < 14; i++) db.exec(MIGRATIONS[i]);
  const ins = db.prepare("INSERT INTO products(name, base_unit, pack_qty, store, created_at) VALUES (?,?,?,'Lidl',0)");
  const a = Number(ins.run('Цукор', 'pcs', 1).lastInsertRowid); const b = Number(ins.run('Ваніль', 'pcs', 1).lastInsertRowid); const c = Number(ins.run('Яйця', 'pcs', 10).lastInsertRowid);
  db.prepare("INSERT INTO product_names(product_id, store, pt_name) VALUES (?, 'Lidl', 'ACUCAR')").run(a);
  db.prepare("INSERT INTO product_names(product_id, store, pt_name) VALUES (?, 'Lidl', 'OVOS')").run(c);
  db.exec(MIGRATIONS[14]);
  const g = (id: number) => (db.prepare('SELECT unit_guessed FROM products WHERE id = ?').get(id) as { unit_guessed: number }).unit_guessed;
  assert.deepEqual([g(a), g(b), g(c)], [1, 0, 0], 'only a receipt «1 шт» product is a guess');
});

test('migration_18_lidl_branch_and_one_gram_pack', async () => {
  const Database = (await import('better-sqlite3')).default;
  const { MIGRATIONS } = await import('../src/db/migrations.ts');
  const db = new Database(':memory:');
  for (let i = 0; i < 17; i++) db.exec(MIGRATIONS[i]);
  const br = 'LIDL & Cia - Setubal - Sao Juliao';
  db.prepare("INSERT INTO stores(name, online, created_at) VALUES (?, 0, 0)").run(br);
  const ins = db.prepare("INSERT INTO products(name, base_unit, pack_qty, store, created_at) VALUES (?,?,?,?,0)");
  const a = Number(ins.run('Вершки', 'g', 1, br).lastInsertRowid); const b = Number(ins.run('Яйця', 'pcs', 1, br).lastInsertRowid);
  db.prepare("INSERT INTO product_names(product_id, store, pt_name) VALUES (?, ?, 'CHANTILLY')").run(a, br);
  db.prepare("INSERT INTO product_names(product_id, store, pt_name) VALUES (?, 'Lidl', 'CHANTILLY')").run(a); // both: no clash
  db.exec(MIGRATIONS[17]);
  const p = (id: number) => db.prepare('SELECT store, pack_qty FROM products WHERE id = ?').get(id);
  assert.deepEqual([p(a), p(b)], [{ store: 'Lidl', pack_qty: 1000 }, { store: 'Lidl', pack_qty: 1 }]);
  assert.deepEqual(db.prepare('SELECT store FROM product_names').all(), [{ store: 'Lidl' }]);
  assert.deepEqual((db.prepare("SELECT name FROM stores WHERE name LIKE '%lidl%'").all() as { name: string }[]).map((r) => r.name), ['Lidl']);
});
