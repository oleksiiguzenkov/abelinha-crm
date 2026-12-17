import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW, TODAY, withNapoleonRecipe } from './helpers.ts';
import { FakeAi } from '../src/ai/client.ts';
import { draftFromUpload, getReceipt, editDraft, applyReceipt, createDraft, normalisePrice, isStale, priceHistory } from '../src/domain/receipts.ts';
import { getProduct, createProduct, deleteProduct, updateProduct, listProducts } from '../src/domain/catalog.ts';
import { syncLidl, LidlAuthError, type LidlSource } from '../src/integrations/lidlPlus.ts';
import { kvGet } from '../src/domain/kv.ts';
import { shoppingList } from '../src/domain/shopping.ts';
import { createOrder } from '../src/domain/orders.ts';

test('upload_creates_draft_only', async () => {
  const db = freshDb(); const { eggs, cream } = withNapoleonRecipe(db);
  const id = await draftFromUpload(db, new FakeAi(db, () => NOW), Buffer.from('%PDF'), 'application/pdf', 'receipts/1.pdf', NOW);
  const { r, lines } = getReceipt(db, id);
  assert.deepEqual([r.status, r.store, r.purchased_at, r.source], ['draft', 'Continente', '2026-12-08', 'upload']);
  assert.equal(lines.length, 5);
  assert.equal(getProduct(db, eggs)!.price_cents, 274, 'a draft changes no price');
  assert.equal(priceHistory(db, eggs).length, 1);
  editDraft(db, id, { store: 'Pingo Doce', date: '2026-12-09' });
  assert.deepEqual([getReceipt(db, id).r.store, getReceipt(db, id).r.purchased_at], ['Pingo Doce', '2026-12-09']);
  assert.throws(() => editDraft(db, id, { date: '2026-02-30' }), /дату/);
  const res = applyReceipt(db, id, NOW);
  assert.equal(res.updated, 2, 'eggs (matched by the AI) and cream (matched by name)');
  assert.equal(getProduct(db, eggs)!.store, 'Pingo Doce');
  assert.equal(getProduct(db, cream)!.price_cents, 125);
  assert.throws(() => applyReceipt(db, id, NOW), /уже застосовано/);
});

test('pack_normalisation', async () => {
  const db = freshDb(); const { eggs } = withNapoleonRecipe(db);
  assert.equal(normalisePrice(319, 12, 'pcs', getProduct(db, eggs)!), 266);
  assert.equal(normalisePrice(319, 10, 'pcs', getProduct(db, eggs)!), 319);
  assert.equal(normalisePrice(319, 12, 'g', getProduct(db, eggs)!), 319, 'different units are not converted');
  assert.equal(normalisePrice(120, 1000, 'ml', { ...getProduct(db, eggs)!, base_unit: 'g', pack_qty: 1500 }), 180, 'millilitres count as grams');
  const id = await draftFromUpload(db, new FakeAi(db, () => NOW), Buffer.from('jpg'), 'image/jpeg', 'r.jpg', NOW);
  applyReceipt(db, id, NOW);
  assert.equal(getProduct(db, eggs)!.price_cents, 266);
  assert.equal(priceHistory(db, eggs)[0].price_cents, 266);
});

test('skipped_lines_restore', async () => {
  const db = freshDb(); withNapoleonRecipe(db);
  const id = await draftFromUpload(db, new FakeAi(db, () => NOW), Buffer.from('jpg'), 'image/jpeg', 'r.jpg', NOW);
  const skipped = () => getReceipt(db, id).lines.filter((l) => l.skipped).map((l) => l.raw);
  assert.deepEqual(skipped(), ['DETERG. LOICA 1L', 'PAO DE FORMA']);
  const det = getReceipt(db, id).lines.find((l) => l.raw.startsWith('DETERG'))!;
  editDraft(db, id, { lines: [{ id: det.id, skipped: false, addNew: true }] }); // "Це інгредієнт"
  assert.deepEqual(skipped(), ['PAO DE FORMA']);
  applyReceipt(db, id, NOW);
  assert.ok(listProducts(db).some((p) => p.name === 'Засіб для посуду'));
  assert.equal(listProducts(db).some((p) => p.name === 'Хліб'), false);
});

test('newer_date_rule_boundary', () => {
  const db = freshDb(); const { butter } = withNapoleonRecipe(db); // last purchase 2026-12-01 at 2,49 €
  const apply = (date: string, price: number, store = 'Continente') => {
    const id = createDraft(db, { source: 'upload', store, date, totalCents: null, lines: [{ raw: 'MANTEIGA', name: 'Масло', priceCents: price, packQty: 250, baseUnit: 'g', isIngredient: true, productId: butter }] }, NOW);
    return applyReceipt(db, id, NOW);
  };
  assert.deepEqual(apply('2026-11-30', 199), { updated: 0, historyOnly: 1, created: 0 });
  assert.deepEqual(apply('2026-12-01', 209), { updated: 0, historyOnly: 1, created: 0 }, 'same day: history only');
  assert.equal(getProduct(db, butter)!.price_cents, 249);
  assert.deepEqual(apply('2026-12-02', 259), { updated: 1, historyOnly: 0, created: 0 });
  const p = getProduct(db, butter)!;
  assert.deepEqual([p.price_cents, p.price_date, p.store], [259, '2026-12-02', 'Continente']);
  assert.equal(priceHistory(db, butter).length, 4);
  assert.deepEqual(apply('2026-12-02', 239, 'Lidl'), { updated: 0, historyOnly: 1, created: 0 }, 'any store counts');
});

test('new_products_by_default_untick_to_skip', async () => {
  // owner 2026-12-13: a receipt on an empty catalog put nothing into «Ціни продуктів» — unknown ingredients are now
  // ticked as new products by default; unticking one keeps it out
  const db = freshDb();
  const id = await draftFromUpload(db, new FakeAi(db, () => NOW), Buffer.from('jpg'), 'image/jpeg', 'r.jpg', NOW);
  const lines = getReceipt(db, id).lines;
  const used = lines.filter((l) => !l.skipped && !l.is_fee);
  assert.ok(used.length >= 2);
  assert.ok(used.every((l) => l.add_new === 1 || l.product_id), 'every unknown ingredient is ticked');
  const masc = used.find((l) => l.raw.startsWith('MASCARPONE'))!;
  const other = used.filter((l) => l.id !== masc.id && !l.product_id);
  for (const o of other) editDraft(db, id, { lines: [{ id: o.id, addNew: false }] });
  const res = applyReceipt(db, id, NOW);
  assert.equal(res.created, 1);
  const m = listProducts(db).find((p) => p.name === 'Маскарпоне')!;
  assert.deepEqual([m.price_cents, m.pack_qty, m.base_unit, m.store], [199, 250, 'g', 'Continente']);
  assert.equal(listProducts(db).length, 1, 'unticked lines created nothing');
});

test('first_receipt_fills_empty_catalog', async () => {
  const db = freshDb();
  assert.equal(listProducts(db).length, 0);
  const id = await draftFromUpload(db, new FakeAi(db, () => NOW), Buffer.from('jpg'), 'image/jpeg', 'r.jpg', NOW);
  const res = applyReceipt(db, id, NOW);
  assert.ok(res.created >= 2, `created ${res.created}`);
  assert.equal(listProducts(db).length, res.created);
});

test('lidl_plus_discount_folded_into_item', () => {
  const db = freshDb();
  const L = (raw: string, priceCents: number, isIngredient = true) => ({ raw, name: raw, priceCents, packQty: null, baseUnit: null, isIngredient, productId: null });
  const id = createDraft(db, { source: 'upload', store: 'Lidl', date: '2026-11-27', totalCents: null, lines: [
    L('ACUCAR BRANCO XXL', 676), L('Promoção Lidl Plus', -338, false), L('MANTEIGA SEM SAL', 199), L('Promoção Lidl Plus', -50, false), L('OVOS', 300),
  ] }, NOW);
  const lines = getReceipt(db, id).lines;
  const price = (raw: string) => lines.find((l) => l.raw === raw)!.price_cents;
  assert.deepEqual([price('ACUCAR BRANCO XXL'), price('MANTEIGA SEM SAL'), price('OVOS')], [338, 149, 300]);
  assert.ok(lines.filter((l) => l.price_cents < 0).every((l) => l.skipped === 1 && l.add_new === 0), 'discount lines kept, skipped');
  applyReceipt(db, id, NOW);
  const sugar = listProducts(db).find((p) => p.name === 'ACUCAR BRANCO XXL')!;
  assert.equal(sugar.price_cents, 338, 'the price actually paid');
});

test('manual_product', () => {
  const db = freshDb();
  const id = createProduct(db, { name: 'Ягоди заморожені', base_unit: 'g', pack_qty: 500, store: 'Mercado do Livramento', price_cents: 650, price_date: TODAY }, NOW);
  const p = getProduct(db, id)!;
  assert.deepEqual([p.store, p.price_cents], ['Mercado do Livramento', 650]);
  assert.equal(priceHistory(db, id).length, 1);
  updateProduct(db, id, { price_cents: 700 }, TODAY, NOW);
  assert.equal(getProduct(db, id)!.price_cents, 700);
  assert.match(priceHistory(db, id)[0].store, /вручну/);
});

test('lidl_sync_uses_apply', async () => {
  const db = freshDb(); const { butter } = withNapoleonRecipe(db);
  const src: LidlSource = { async tickets() { return [{ id: 'T1', date: '2026-12-10', totalCents: 279, lines: [{ name: 'Masło 82%', priceCents: 279, packQty: 250, baseUnit: 'g', photoUrl: 'https://img.lidl/maslo.jpg' }] }]; } };
  db.prepare("UPDATE products SET aliases = '[\"Masło 82%\"]' WHERE id = ?").run(butter);
  assert.deepEqual(await syncLidl(db, src, NOW), { drafts: 1 });
  assert.deepEqual(await syncLidl(db, src, NOW), { drafts: 0 }, 'a ticket is imported once');
  const r = db.prepare("SELECT id, source, status FROM receipts WHERE external_id = 'lidl:T1'").get() as { id: number; source: string; status: string };
  assert.deepEqual([r.source, r.status], ['lidlplus', 'draft']);
  assert.equal(getProduct(db, butter)!.price_cents, 249, 'nothing applied before "Оновити ціни"');
  applyReceipt(db, r.id, NOW);
  const p = getProduct(db, butter)!;
  assert.deepEqual([p.price_cents, p.photo_url], [279, 'https://img.lidl/maslo.jpg']);
  assert.equal((kvGet<{ status: string } | null>(db, 'lidl', null)!).status, 'ok');
});

test('lidl_token_expired_banner', async () => {
  const db = freshDb(); const { butter } = withNapoleonRecipe(db);
  const src: LidlSource = { async tickets() { throw new LidlAuthError('refresh token rejected'); } };
  assert.deepEqual(await syncLidl(db, src, NOW), { drafts: 0, error: 'expired' });
  await syncLidl(db, src, NOW + 3600_000);
  assert.equal((kvGet<{ status: string } | null>(db, 'lidl', null)!).status, 'expired');
  const n = db.prepare("SELECT title FROM notifications WHERE kind = 'lidl'").all() as { title: string }[];
  assert.deepEqual(n.map((x) => x.title), ['Lidl Plus: увійдіть знову']);
  updateProduct(db, butter, { price_cents: 255 }, TODAY, NOW);
  assert.equal(getProduct(db, butter)!.price_cents, 255, 'manual prices keep working');
});

test('stale_boundary', () => {
  assert.equal(isStale('2026-10-12', TODAY, 60), false, '60 days: fresh');
  assert.equal(isStale('2026-10-11', TODAY, 60), true, '61 days: stale');
  assert.equal(isStale(null, TODAY, 60), true);
  assert.equal(isStale(TODAY, TODAY, 60), false);
});

test('product_delete_rules', () => {
  const db = freshDb(); const { butter, cake } = withNapoleonRecipe(db);
  assert.throws(() => deleteProduct(db, butter), /не купується/);
  assert.ok(getProduct(db, butter));
  updateProduct(db, butter, { not_bought: true }, TODAY, NOW);
  assert.equal(getProduct(db, butter)!.not_bought, 1);
  const unused = createProduct(db, { name: 'Кокосова стружка', base_unit: 'g', pack_qty: 200, store: 'Lidl', price_cents: 129 }, NOW);
  deleteProduct(db, unused);
  assert.equal(getProduct(db, unused), undefined);
  // the recipe and shopping still see the product
  createOrder(db, { cakeId: cake, weightG: 1000, dueDate: '2026-12-12', dueTime: '12:00', clientName: 'Ana' }, { now: NOW, today: TODAY });
  assert.ok(shoppingList(db, TODAY, '2026-12-13').groups.flatMap((g) => g.items).some((i) => i.productId === butter));
});

test('stores_grow_from_receipts', async () => {
  const { listStores, storeGroup } = await import('../src/domain/receipts.ts');
  const db = freshDb(); const { cream } = withNapoleonRecipe(db);
  const before = listStores(db).map((s) => s.name);
  assert.ok(['Lidl', 'Continente', 'Pingo Doce', 'Mercadona', 'Auchan'].every((n) => before.includes(n)));
  const id = createDraft(db, { source: 'upload', store: 'Minipreço Setúbal', date: '2026-12-09', totalCents: 119,
    lines: [{ raw: 'NATAS 200ML', name: 'Вершки 35%', priceCents: 119, packQty: 200, baseUnit: 'ml', isIngredient: true, productId: cream }] }, NOW);
  applyReceipt(db, id, NOW);
  assert.ok(listStores(db).some((s) => s.name === 'Minipreço'), 'a new shop is added from the receipt, under its one spelling');
  // same shop, other case: no duplicate
  const id2 = createDraft(db, { source: 'upload', store: 'MINIPREÇO SETÚBAL', date: '2026-12-10', totalCents: 119,
    lines: [{ raw: 'NATAS 200ML', name: 'Вершки 35%', priceCents: 119, packQty: 200, baseUnit: 'ml', isIngredient: true, productId: cream }] }, NOW);
  applyReceipt(db, id2, NOW);
  assert.equal(listStores(db).filter((s) => /minipre/i.test(s.name)).length, 1);
  assert.equal(getProduct(db, cream)!.store, 'Minipreço');
  assert.equal(storeGroup(db, 'Lidl'), 'Lidl');
  assert.equal(storeGroup(db, 'Minipreço Setúbal'), 'Інші й онлайн');
});

test('online_fees_separate', async () => {
  const { feesInMonth, storeGroup } = await import('../src/domain/receipts.ts');
  const { monthTotals } = await import('../src/domain/analytics.ts');
  const db = freshDb(); const { butter, cream } = withNapoleonRecipe(db);
  const id = await draftFromUpload(db, new FakeAi(db, () => NOW), Buffer.from('%PDF online order'), 'application/pdf', 'receipts/2.pdf', NOW);
  const { r, lines } = getReceipt(db, id);
  assert.equal(r.online, 1); assert.equal(r.fees_cents, 499);
  const fees = lines.filter((l) => l.is_fee);
  assert.equal(fees.length, 2);
  assert.ok(fees.every((l) => l.skipped === 1 && l.product_id === null), 'fees never match a product');
  assert.throws(() => editDraft(db, id, { lines: [{ id: fees[0].id, skipped: false }] }), /окрема витрата/);
  applyReceipt(db, id, NOW);
  assert.equal(getProduct(db, cream)!.price_cents, 119, 'ingredient price without the delivery fee');
  assert.equal(getProduct(db, butter)!.price_cents, 220);
  assert.equal(feesInMonth(db, '2026-12'), 499);
  const t = monthTotals(db, '2026-12');
  assert.equal(t.fees, 499); assert.equal(t.net, t.profit - 499);
  assert.equal(storeGroup(db, 'Auchan Online'), 'Інші й онлайн');
});

test('pt_names_remembered', async () => {
  const { ptNames, ptNameFor } = await import('../src/domain/receipts.ts');
  const db = freshDb(); const { cake, cream } = withNapoleonRecipe(db);
  const mk = (store: string, raw: string, date: string, productId: number | null, isIngredient = false) => createDraft(db, { source: 'upload', store, date, totalCents: 125,
    lines: [{ raw, name: 'щось', priceCents: 125, packQty: 200, baseUnit: 'ml', isIngredient, productId }] }, NOW);
  // first time the owner confirms the match by hand
  const a = mk('Continente', 'NATAS 35% UHT 200ML', '2026-12-08', null);
  assert.equal(getReceipt(db, a).lines[0].product_id, null);
  editDraft(db, a, { lines: [{ id: getReceipt(db, a).lines[0].id, productId: cream, skipped: false }] });
  applyReceipt(db, a, NOW);
  // the next receipt with the same name matches automatically, even if the AI marked it skipped
  const b = mk('Continente', 'NATAS 35% UHT 200ML', '2026-12-10', null);
  assert.deepEqual([getReceipt(db, b).lines[0].product_id, getReceipt(db, b).lines[0].skipped], [cream, 0]);
  applyReceipt(db, b, NOW);
  // another store's name is kept too
  const c = mk('Pingo Doce', 'NATAS P/ BATER PD 200ML', '2026-12-11', cream, true);
  applyReceipt(db, c, NOW);
  const names = ptNames(db, cream).map((n) => `${n.store}: ${n.pt_name}`);
  assert.ok(names.includes('Continente: NATAS 35% UHT 200ML') && names.includes('Pingo Doce: NATAS P/ BATER PD 200ML'), names.join(' | '));
  assert.equal(ptNameFor(db, cream, 'Continente'), 'NATAS 35% UHT 200ML');
  assert.equal(ptNameFor(db, cream, 'Pingo Doce'), 'NATAS P/ BATER PD 200ML');
  assert.deepEqual(priceHistory(db, cream).slice(0, 3).map((h) => h.pt_name), ['NATAS P/ BATER PD 200ML', 'NATAS 35% UHT 200ML', 'NATAS 35% UHT 200ML']);
  // the shopping list shows the name to look for on the shelf (product's current store = Pingo Doce)
  createOrder(db, { cakeId: cake, weightG: 1000, dueDate: '2026-12-12', dueTime: '12:00', clientName: 'Ana' }, { now: NOW, today: TODAY });
  const item = shoppingList(db, TODAY, '2026-12-13').groups.flatMap((g) => g.items).find((i) => i.productId === cream)!;
  assert.equal(item.ptName, 'NATAS P/ BATER PD 200ML');
});

test('lidl_photo_fills_empty', async () => {
  const db = freshDb(); const { butter, cream } = withNapoleonRecipe(db);
  db.prepare("UPDATE products SET photo_url = '' WHERE id = ?").run(butter);
  db.prepare("UPDATE products SET photo_url = 'https://img.lidl/own.jpg' WHERE id = ?").run(cream);
  db.prepare("UPDATE products SET aliases = '[\"Masło 82%\"]' WHERE id = ?").run(butter);
  db.prepare("UPDATE products SET aliases = '[\"Śmietana 35%\"]' WHERE id = ?").run(cream);
  const src: LidlSource = { async tickets() { return [{ id: 'T9', date: '2026-12-10', totalCents: 400, lines: [
    { name: 'Masło 82%', priceCents: 279, packQty: 250, baseUnit: 'g', photoUrl: 'https://img.lidl/maslo.jpg' },
    { name: 'Śmietana 35%', priceCents: 121, packQty: 200, baseUnit: 'ml', photoUrl: 'https://img.lidl/other.jpg' }] }]; } };
  await syncLidl(db, src, NOW);
  const r = db.prepare("SELECT id FROM receipts WHERE external_id = 'lidl:T9'").get() as { id: number };
  applyReceipt(db, r.id, NOW);
  assert.equal(getProduct(db, butter)!.photo_url, 'https://img.lidl/maslo.jpg', 'an empty photo on an existing product is filled');
  assert.equal(getProduct(db, cream)!.photo_url, 'https://img.lidl/own.jpg', 'an existing photo is kept');
});

test('review_fixes_duplicates_zero_pack_full_discount', () => {
  // review of fe7d1cc: one product per unknown item; pack 0 does not break apply; a 100 % discount is not folded
  const db = freshDb();
  const L = (raw: string, priceCents: number, packQty: number | null = null, isIngredient = true) => ({ raw, name: raw, priceCents, packQty, baseUnit: packQty === null ? null : 'g' as const, isIngredient, productId: null });
  const id = createDraft(db, { source: 'upload', store: 'Lidl', date: '2026-11-27', totalCents: null, lines: [
    L('MANTEIGA', 199), L('MANTEIGA', 199), L('FARINHA', 89, 0), L('OVOS', 300), L('Oferta', -300, null, false),
  ] }, NOW);
  const lines = getReceipt(db, id).lines;
  assert.equal(lines.find((l) => l.raw === 'OVOS')!.price_cents, 300, 'a discount equal to the price is not folded');
  const res = applyReceipt(db, id, NOW);
  assert.equal(res.created, 3);
  const ps = listProducts(db);
  assert.equal(ps.filter((p) => p.name === 'MANTEIGA').length, 1, 'one product for two lines');
  assert.equal(ps.find((p) => p.name === 'FARINHA')!.pack_qty, 1, 'pack 0 becomes 1');
  assert.ok(ps.every((p) => (p.price_cents ?? 1) > 0), 'no 0 € price');
});

test('discount_line_marked_ingredient_never_becomes_product', async () => {
  // review of 39db760 F1: «Це інгредієнт» on a negative line created a −1,00 € product
  const { web } = await import('./webkit.ts');
  const w = await web();
  const id = createDraft(w.db, { source: 'upload', store: 'Lidl', date: '2026-11-27', totalCents: null, lines: [
    { raw: 'OVOS', name: 'OVOS', priceCents: 300, packQty: 12, baseUnit: 'pcs', isIngredient: true, productId: null },
    { raw: 'Promoção Lidl Plus', name: 'Знижка', priceCents: -100, packQty: null, baseUnit: null, isIngredient: false, productId: null },
  ] }, NOW);
  const disc = getReceipt(w.db, id).lines.find((l) => l.price_cents < 0)!;
  await w.post(`/receipts/${id}`, { unskip: String(disc.id), op: 'save', date: '2026-11-27', store: 'Lidl' });
  assert.equal(getReceipt(w.db, id).lines.find((l) => l.id === disc.id)!.add_new, 0);
  w.db.prepare('UPDATE receipt_lines SET add_new = 1, skipped = 0 WHERE id = ?').run(disc.id); // even if forced
  applyReceipt(w.db, id, NOW);
  assert.ok(listProducts(w.db).every((p) => (p.price_cents ?? 0) > 0), 'no product with a negative or zero price');
});

test('lidl_branch_name_is_the_chain', async () => {
  // owner 2026-12-13: «Відправити в Lidl Plus» was missing — products said «LIDL & Cia - Setubal - Sao Juliao», not «Lidl»
  const { createDraft, applyReceipt, canonicalStore } = await import('../src/domain/receipts.ts');
  const { freshDb, NOW } = await import('./helpers.ts');
  assert.equal(canonicalStore('LIDL & Cia - Setubal - Sao Juliao'), 'Lidl');
  assert.equal(canonicalStore('Continente Modelo'), 'Continente');
  const db = freshDb();
  const rid = createDraft(db, { source: 'upload', store: 'LIDL & Cia - Setubal - Sao Juliao', date: '2026-12-10', totalCents: null, lines: [{ raw: 'CHANTILLY', name: 'Збиті вершки', priceCents: 159, packQty: 200, baseUnit: 'g', isIngredient: true, productId: null }] }, NOW);
  applyReceipt(db, rid, NOW);
  assert.equal((db.prepare("SELECT store FROM products WHERE name = 'Збиті вершки'").get() as { store: string }).store, 'Lidl');
  assert.equal((db.prepare('SELECT store FROM receipts WHERE id = ?').get(rid) as { store: string }).store, 'Lidl');
});

test('lidl_branch_typed_on_the_product_page_is_the_chain', async () => {
  // review F3: a product created or edited by hand with a Lidl branch name is «Lidl» too (same rule as migration 18)
  const { createProduct, updateProduct, canonicalStore } = await import('../src/domain/catalog.ts');
  const { freshDb, NOW, TODAY } = await import('./helpers.ts');
  assert.equal(canonicalStore('Lidl&Cia Setubal'), 'Lidl', 'substring, like the migration');
  const db = freshDb();
  const id = createProduct(db, { name: 'Цукор', base_unit: 'g', pack_qty: 1000, store: 'LIDL & Cia - Setubal', price_cents: 99 }, NOW);
  assert.equal((db.prepare('SELECT store FROM products WHERE id = ?').get(id) as { store: string }).store, 'Lidl');
  updateProduct(db, id, { store: 'lidl setubal' }, TODAY, NOW);
  assert.equal((db.prepare('SELECT store FROM products WHERE id = ?').get(id) as { store: string }).store, 'Lidl');
});
