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
  migrate(db);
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
  migrate(db);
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

test('phone_never_plus_zero', () => {
  assert.equal(canonicalPhone('0123456789'), null);
  assert.equal(canonicalPhone('+0 351 912 345 678'), null);
  assert.equal(canonicalPhone('000351912345678'), null);
  assert.equal(canonicalPhone('912345678'), '+351912345678');
  assert.equal(canonicalPhone('00351 912 345 678'), '+351912345678');
  assert.equal(canonicalPhone('+44 7700 900123'), '+447700900123');
});
