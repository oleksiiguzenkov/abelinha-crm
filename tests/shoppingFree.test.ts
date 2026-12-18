// Free shopping items «Інше» (spec 2026-12-18 decision 16): A52–A57.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NOW, TEST_ENV, freshDb } from './helpers.ts';
import { web } from './webkit.ts';
import { openDb } from '../src/db/index.ts';
import { addFree, listFree, setFreeBought, purgeFree, editFree, deleteFree } from '../src/domain/shoppingFree.ts';
import { shoppingList, periodRange } from '../src/domain/shopping.ts';
import { lidlItemsFor } from '../src/domain/lidlSend.ts';
import { createBackup, restoreBackup } from '../src/jobs/maintenance.ts';
import { deriveKey } from '../src/lib/crypto.ts';
import { zonedToUtc } from '../src/lib/time.ts';

const rows = (db: ReturnType<typeof freshDb>) => db.prepare('SELECT text, amount, bought_day FROM shopping_free ORDER BY id').all() as { text: string; amount: string; bought_day: string | null }[];
const TOKEN = '11111111-2222-4333-8444-555555555555';

test('free_items_add_validation_once', async () => {
  const w = await web();
  // empty refused, 120 ok, 121 refused; the error is shown with the input kept
  const empty = await w.post('/shopping/free', { freeText: '   ', freeAmount: '2', back: 'all' });
  assert.equal(empty.status, 400); assert.match(empty.body, /<title>Помилка: Закупи/); assert.match(empty.body, /Напишіть, що купити/);
  const long = await w.post('/shopping/free', { freeText: 'ж'.repeat(121), freeAmount: '', back: 'all' });
  assert.equal(long.status, 400); assert.match(long.body, /Не більше 120 символів/); assert.ok(long.body.includes('ж'.repeat(121)), 'input kept');
  const ctl = await w.post('/shopping/free', { freeText: 'плівка\u0007', back: 'all' });
  assert.equal(ctl.status, 400);
  const amt = await w.post('/shopping/free', { freeText: 'коробки', freeAmount: 'x'.repeat(41), back: 'all' });
  assert.equal(amt.status, 400);
  assert.equal(rows(w.db).length, 0, 'nothing stored on errors');
  const ok = await w.post('/shopping/free', { freeText: 'ж'.repeat(120), freeAmount: '', back: 'all' });
  assert.equal(ok.status, 303); assert.equal(ok.location, '/shopping?period=all#free');
  // every script, joiners kept; the same token twice = one row
  const a = await w.post('/shopping/free', { freeText: 'Плёнка 👩‍🍳 película', freeAmount: '5 шт', form_token: TOKEN, back: 'week' });
  const b = await w.post('/shopping/free', { freeText: 'Плёнка 👩‍🍳 película', freeAmount: '5 шт', form_token: TOKEN, back: 'week' });
  assert.equal(a.status, 303); assert.equal(b.status, 303); assert.equal(a.location, '/shopping?period=week#free');
  assert.deepEqual(rows(w.db).map((r) => r.text), ['ж'.repeat(120), 'Плёнка 👩‍🍳 película']);
  assert.equal(rows(w.db)[1].amount, '5 шт');
});

test('free_items_every_period', async () => {
  const w = await web();
  addFree(w.db, { text: 'Харчова плівка', amount: '1 рулон' }, NOW);
  for (const u of ['/shopping', '/shopping?period=all', '/shopping?period=sunday', '/shopping?period=week', '/shopping?period=custom&from=2026-12-20&to=2026-12-27']) {
    const r = await w.get(u);
    assert.equal(r.status, 200);
    const free = r.body.indexOf('id="free"');
    assert.ok(free > 0 && r.body.slice(free, free + 3000).includes('Харчова плівка') && r.body.includes('1 рулон'), `shown in ${u}`);
  }
  assert.equal(shoppingList(w.db, ...Object.values(periodRange('all', '2026-12-11')) as [string, string]).count, 0, 'the recipe list is unchanged');
});

test('free_items_tick_day_boundary', () => {
  const db = freshDb();
  const { id } = addFree(db, { text: 'Плівка' }, NOW);
  const at = (d: string, t: string) => zonedToUtc(d, t);
  setFreeBought(db, id, true, at('2026-12-11', '00:00'));
  assert.equal(rows(db)[0].bought_day, '2026-12-11');
  assert.equal(listFree(db, at('2026-12-11', '23:59') + 59_000).length, 1, '23:59:59 Lisbon: still shown, crossed out');
  assert.equal(listFree(db, at('2026-12-12', '00:00')).length, 0, '00:00 next day: gone');
  assert.equal(purgeFree(db, at('2026-12-11', '23:59')), 0);
  assert.equal(purgeFree(db, at('2026-12-12', '00:00')), 1);
  assert.equal(rows(db).length, 0);
  // DST: Lisbon moves to summer time at 01:00 on 2027-03-28
  const d = addFree(db, { text: 'Коробки' }, NOW).id;
  setFreeBought(db, d, true, at('2027-03-28', '00:30'));
  assert.equal(listFree(db, at('2027-03-28', '23:59')).length, 1);
  assert.equal(listFree(db, at('2027-03-29', '00:00')).length, 0);
  // unticked items never go away by themselves
  addFree(db, { text: 'Свічки' }, NOW);
  purgeFree(db, at('2027-06-01', '12:00'));
  assert.deepEqual(rows(db).map((r) => r.text), ['Свічки']);
});

test('free_items_edit_delete', async () => {
  const w = await web();
  const { id } = addFree(w.db, { text: 'Плівка', amount: '' }, NOW);
  assert.equal((await w.post(`/shopping/free/${id}`, { freeText: 'Плівка харчова', freeAmount: '2 рулони', back: 'all' })).status, 303);
  assert.deepEqual(rows(w.db)[0], { text: 'Плівка харчова', amount: '2 рулони', bought_day: null });
  assert.equal((await w.post(`/shopping/free/${id}`, { freeText: '', back: 'all' })).status, 400);
  assert.equal(rows(w.db)[0].text, 'Плівка харчова', 'kept on error');
  await w.post(`/shopping/free/${id}/bought`, { value: '1', back: 'all' });
  assert.equal(rows(w.db)[0].bought_day, '2026-12-11');
  assert.match((await w.get('/shopping')).body, /class="row done"[\s\S]{0,400}Плівка харчова/);
  await w.post(`/shopping/free/${id}/bought`, { value: '0', back: 'all' });
  assert.equal(rows(w.db)[0].bought_day, null);
  assert.equal((await w.post(`/shopping/free/${id}/delete`, { back: 'all' })).status, 303);
  assert.equal(rows(w.db).length, 0, 'hard delete');
  assert.equal((await w.post(`/shopping/free/${id}/delete`, { back: 'all' })).status, 404);
  assert.throws(() => editFree(w.db, id, { text: 'x' })); assert.throws(() => deleteFree(w.db, id));
});

test('free_items_not_sent_to_lidl', () => {
  const db = freshDb();
  addFree(db, { text: 'Lidl плівка', amount: '1' }, NOW);
  const items = lidlItemsFor(shoppingList(db, '2026-12-11', '9999-12-31'));
  assert.equal(items.some((i) => /плівка/i.test(JSON.stringify(i))), false);
});

test('free_items_in_backup', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abel-free-'));
  try {
    const dataDir = path.join(dir, 'data');
    const db = openDb(path.join(dataDir, 'abelinha.sqlite'));
    addFree(db, { text: 'Свічки', amount: '10 шт' }, NOW);
    const key = deriveKey(TEST_ENV.APP_SECRET_KEY, 'backup');
    const file = await createBackup(db, dataDir, key, NOW);
    db.close();
    const out = path.join(dir, 'restored');
    restoreBackup(file, out, key);
    const back = openDb(path.join(out, 'abelinha.sqlite'));
    assert.deepEqual(back.prepare('SELECT text, amount FROM shopping_free').all(), [{ text: 'Свічки', amount: '10 шт' }]);
    back.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
