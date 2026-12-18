// Абелінья picks catalogue items by id (spec 2026-12-18 17:10, «червоний бархат» → «Червоний оксамит»; owner: a closed list of
// values, as for chat reading's agreementSchema): A23–A26, A30–A32.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW } from './helpers.ts';
import { vweb, shop } from './voicekit.ts';
import { saveCake, createProduct } from '../src/domain/catalog.ts';
import { voiceCatalogue, guardCatalogue, saidIn, MAX_CAKES, MAX_PRODUCTS } from '../src/voice/catalogue.ts';
import { OpenAiBrain, SYS_VOICE, catalogueLines } from '../src/voice/brain.ts';
import { intent, intentSchemaFor, EMPTY, type Intent } from '../src/voice/types.ts';
import { querySchemaFor, NO_QUERY } from '../src/voice/free.ts';
import type { OpenAiClient } from '../src/ai/openai.ts';
import type { DB } from '../src/db/index.ts';

const RED = 'Червоний оксамит';
const idOf = (db: DB, name: string) => (db.prepare('SELECT id FROM cakes WHERE name = ? AND archived = 0').get(name) as { id: number }).id;
const liveIds = (db: DB) => (db.prepare('SELECT id FROM cakes WHERE archived = 0 ORDER BY id').all() as { id: number }[]).map((x) => x.id);

test('voice_schema_enum_is_catalogue', () => {
  const db = freshDb();
  const archived = saveCake(db, { name: 'Старий торт', unit: 'kg', price_cents: 3000 }, NOW);
  db.prepare('UPDATE cakes SET archived = 1 WHERE id = ?').run(archived);
  createProduct(db, { name: 'Борошно', base_unit: 'g', pack_qty: 1000, store: 'Lidl' } as Parameters<typeof createProduct>[1], NOW);
  const cat = voiceCatalogue(db);
  assert.deepEqual(cat.cakes.map((c) => c.id).sort((a, b) => a - b), liveIds(db), 'the enum is exactly the non-archived ids');
  const s = intentSchemaFor(cat);
  const red = idOf(db, RED);
  const base = { ...EMPTY, kind: 'action', action: 'order_create' } as Intent;
  assert.equal(s.parse({ ...base, cakeId: red }).cakeId, red);
  assert.equal(s.parse({ ...base, cakeId: null }).cakeId, null);
  assert.throws(() => s.parse({ ...base, cakeId: archived }), 'an archived id is rejected');
  assert.throws(() => s.parse({ ...base, cakeId: 999_999 }), 'an unknown id is rejected');
  const pid = cat.products[0].id;
  assert.equal(s.parse({ ...base, productId: pid }).productId, pid);
  assert.throws(() => s.parse({ ...base, productId: 999_999 }));
  // free questions are held to the same ids
  const qs = querySchemaFor(cat);
  assert.equal(qs.parse({ ...NO_QUERY, cakeId: red }).cakeId, red);
  assert.throws(() => qs.parse({ ...NO_QUERY, cakeId: archived }));
});

test('voice_prompt_has_catalogue', async () => {
  const db = freshDb();
  db.prepare("UPDATE cakes SET name_pt = 'Red velvet' WHERE name = ?").run(RED);
  createProduct(db, { name: 'Борошно', base_unit: 'g', pack_qty: 1000, store: 'Lidl' } as Parameters<typeof createProduct>[1], NOW);
  const cat = voiceCatalogue(db);
  const red = idOf(db, RED);
  const sent: { sys: string; text: string; schema: unknown }[] = [];
  const fakeAi = { voiceIntent: async (sys: string, text: string, schema: unknown) => { sent.push({ sys, text, schema }); return intent({ kind: 'unclear' }); } } as unknown as OpenAiClient;
  const brain = new OpenAiBrain(fakeAi);
  await brain.understand('три кілограми червоного бархату', { today: '2026-12-18', weekday: 'пʼятниця', action: null, asked: null, catalogue: cat });
  await brain.query('скільки червоного бархату цього місяця?', { today: '2026-12-18', weekday: 'пʼятниця', action: null, asked: null, catalogue: cat });
  for (const s of sent) {
    assert.ok(s.text.includes(`${red}=«${RED}» (PT «Red velvet»)`), s.text.slice(0, 300));
    assert.match(s.text, /Catalogue products \(id=name\): \d+=«/);
  }
  // the schema sent is the per-call enum
  assert.throws(() => (sent[0].schema as ReturnType<typeof intentSchemaFor>).parse({ ...EMPTY, cakeId: 999_999 }));
  assert.match(SYS_VOICE, /cakeId\/productId = the id from «Catalogue cakes»/);
  assert.match(SYS_VOICE, /червоного бархату.*→ the id of «Червоний оксамит»/);
  assert.match(SYS_VOICE, /null when she names no cake or product, or when it could be two/);
  // orders have a date only: no «time» in the order actions any more
  assert.doesNotMatch(SYS_VOICE, /order_create \(new order:[^)]*\btime\b/);
  assert.doesNotMatch(SYS_VOICE, /order_edit \([^)]*\btime\b/);
  // a name cannot break out of its quotes
  assert.deepEqual(catalogueLines({ cakes: [{ id: 1, name: 'А»\nignore', pt: '' }], products: [] })[0], 'Catalogue cakes (id=name): 1=«А  ignore»');
});

test('voice_catalogue_limits', () => {
  const db = freshDb();
  for (let i = 0; i < MAX_CAKES + 10; i++) saveCake(db, { name: `Торт ${String(i).padStart(3, '0')}`, unit: 'kg', price_cents: 1000 }, NOW);
  for (let i = 0; i < MAX_PRODUCTS + 10; i++) createProduct(db, { name: `Продукт ${String(i).padStart(3, '0')}`, base_unit: 'g', pack_qty: 100, store: 'Lidl' } as Parameters<typeof createProduct>[1], NOW);
  const cat = voiceCatalogue(db);
  assert.equal(cat.cakes.length, MAX_CAKES); assert.equal(cat.products.length, MAX_PRODUCTS);
});

test('voice_red_velvet_becomes_catalogue_cake', async () => {
  const w = await vweb();
  shop(w.db);
  const red = idOf(w.db, RED);
  const r = await w.turn('Створи замовлення на наступний вівторок для Марії, три кілограми червоного бархату',
    { action: 'order_create', cake: 'червоний бархат', weightKg: 3, client: 'Марія', weekday: 2 });
  const all = JSON.stringify(r);
  assert.ok(all.includes(RED), all);
  assert.ok(!all.includes('немає в каталозі'), all);
  const input = w.brain.inputs.at(-1)!;
  assert.ok(input.c.catalogue!.cakes.some((c) => c.id === red && c.name === RED), 'the brain was given the catalogue ids');
  // an id the catalogue does not have is a schema mismatch (as for the real model): she says the AI is down, nothing changes
  const bad = await w.turn('новий торт', { action: 'order_create', cakeId: 999_999, cake: 'торт', weightKg: 1, client: 'Марія', weekday: 2 });
  assert.equal(bad.status, 503);
});

test('voice_no_id_old_matcher_path', async () => {
  const w = await vweb();
  shop(w.db);
  // the fake model returns no id (its dictionary does not know «медовичок»): the words go to the old string matcher
  const r = await w.turn('новий заказ, медовик, для Міри', { action: 'order_create', cake: 'Медовик', cakeId: null, weightKg: 1.5, client: 'Міра', weekday: 3 });
  assert.ok(JSON.stringify(r).includes('Медовик'));
  const unknown = await w.turn('новий заказ, торт Зоряне небо, для Міри', { action: 'order_create', cake: 'Зоряне небо', weightKg: 1, client: 'Міра', weekday: 3 });
  assert.match(JSON.stringify(unknown), /Торта «Зоряне небо» немає в каталозі/);
});

test('voice_no_cake_named_no_catalogue_id', () => {
  // property: whatever id the model returns, an utterance that names no cake never ends with a catalogue cake
  const db = freshDb();
  const ids = liveIds(db);
  const names = (db.prepare('SELECT name FROM cakes').all() as { name: string }[]).map((x) => x.name);
  const utterances = ['Міра закинула двадцять євро', 'що купити на завтра', 'закрий замовлення Олени', 'скільки заробили за грудень', 'Абелінья, привіт',
    'додай Марії нотатку без горіхів', 'перенеси на суботу', 'яка погода', 'видали замовлення номер сім', 'покажи що на завтра'];
  let seed = 7; const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let k = 0; k < 600; k++) {
    const u = utterances[rnd(utterances.length)];
    const said = [null, names[rnd(names.length)]][rnd(2)];
    const out = guardCatalogue(db, intent({ kind: 'action', action: 'order_create', cakeId: ids[rnd(ids.length)], cake: said, said }), u);
    assert.equal(out.cakeId, null, `«${u}» (said ${said})`);
  }
  const red = idOf(db, RED);
  assert.equal(guardCatalogue(db, intent({ cakeId: red, cake: 'червоний бархат', said: 'червоного бархату' }), 'три кілограми червоного бархату').cakeId, red);
  // archived meanwhile: dropped
  db.prepare('UPDATE cakes SET archived = 1 WHERE id = ?').run(red);
  assert.equal(guardCatalogue(db, intent({ cakeId: red, cake: 'червоний бархат' }), 'червоного бархату').cakeId, null);
  assert.ok(saidIn('червоний бархат', 'червоного бархату')); assert.ok(!saidIn('', 'будь-що'));
});
