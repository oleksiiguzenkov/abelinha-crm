// Recipe form (spec 2026-12-11-recipe-form): unlimited rows, no minutes fields, picker with photos, inline new product, long names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { web, type Web } from './webkit.ts';
import { NOW, TODAY, withNapoleonRecipe, cakeId, freshDb, closeAll } from './helpers.ts';
import { createProduct, getRecipeRow, missingRecipes, saveRecipe, getCake, deleteProduct } from '../src/domain/catalog.ts';
import { quote, loadRecipe } from '../src/domain/pricing.ts';
import { getSettings } from '../src/domain/settings.ts';
import { analytics } from '../src/domain/analytics.ts';
import { createOrder } from '../src/domain/orders.ts';
import { photoPass } from '../src/domain/productPhotos.ts';
import { MAX_ROWS } from '../src/web/routes/catalog.ts';
import { LidlSite } from '../src/integrations/lidlSite.ts';
import { fixtureFetch } from '../src/integrations/lidlFixtures.ts';

type Item = { product_id: number | null; raw_name: string; qty: number; position: number };
const itemsOf = (w: Web, cake: number) => w.db.prepare('SELECT product_id, raw_name, qty, position FROM recipe_items WHERE cake_id = ? ORDER BY position').all(cake) as Item[];
const productCount = (w: Web) => (w.db.prepare('SELECT COUNT(*) n FROM products').get() as { n: number }).n;
const base = (w: Web, cake: number) => ({ name: getCake(w.db, cake)!.name, price: '35', summary: 's', steps: 'a' });
const rows = (ps: (number | string)[], qs: string[], raws?: string[]) => ({ product: ps.map(String), qty: qs, raw: raws ?? ps.map(() => '') });
const mkProducts = (w: Web, n: number) => Array.from({ length: n }, (_, i) => createProduct(w.db, { name: `Продукт ${i + 1}`, base_unit: 'g', pack_qty: 100, store: 'Lidl', price_cents: 100 }, NOW));

test('recipe_form_has_no_minutes_fields', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const r = await w.get(`/recipes/${cake}/edit`);
  assert.equal(r.status, 200);
  assert.doesNotMatch(r.body, /Випікання|Збирання|name="bakeMin"|name="assemblyMin"/);
});

test('recipe_save_keeps_stored_minutes', async () => {
  const w = await web(); const { cake, butter } = withNapoleonRecipe(w.db);
  const r = await w.post(`/recipes/${cake}`, { ...base(w, cake), ...rows([butter, ''], ['250', '']), op: 'save' });
  assert.equal(r.status, 303);
  const row = getRecipeRow(w.db, cake)!;
  assert.equal(row.bake_min_per_unit, 46.6667);
  assert.equal(row.assembly_min_per_unit, 30);
  assert.deepEqual(itemsOf(w, cake).map((i) => [i.product_id, i.qty]), [[butter, 250]]);
});

test('no_bake_time_not_incomplete', () => {
  const db = freshDb(); const { cake, butter } = withNapoleonRecipe(db);
  saveRecipe(db, cake, { summary: '', bakeMinPerUnit: null, assemblyMinPerUnit: 0, steps: [], items: [{ productId: butter, rawName: '', qty: 100 }] }, { manual: true }, NOW);
  const q = quote({ unit: 'kg', weightG: 1000, unitPriceCents: 3500, packagingCents: 0, packagingCostCents: 0, decorCents: 0, recipe: loadRecipe(db, cake), settings: getSettings(db) });
  assert.equal(q.costIncomplete, false);
  assert.ok(!q.missing.includes('час випікання'));
  assert.ok(!missingRecipes(db).some((m) => m.id === cake), 'no «немає часу випікання»');
});

test('missing_recipe_reasons', async () => {
  const w = await web(); const { cake, butter } = withNapoleonRecipe(w.db); const med = cakeId(w.db, 'medovyk-chay'); const why = (id: number) => missingRecipes(w.db).find((m) => m.id === id)?.reason;
  const save = (items: { productId: number | null; rawName: string; qty: number }[]) => saveRecipe(w.db, med, { summary: '', steps: [], items }, { manual: false }, NOW);
  assert.equal(why(cake), undefined); assert.equal(why(med), 'немає рецепта'); save([]); assert.equal(why(med), 'немає складу');
  save([{ productId: null, rawName: 'Ваніль', qty: 1 }]); assert.equal(why(med), 'немає ціни продукту');
  const honey = createProduct(w.db, { name: 'Мед', base_unit: 'g', pack_qty: 500, store: 'Lidl', price_cents: null }, NOW); save([{ productId: honey, rawName: '', qty: 100 }]); assert.equal(why(med), 'немає ціни продукту');
  save([{ productId: butter, rawName: '', qty: 100 }]); assert.equal(why(med), undefined);
  assert.match((await w.get('/recipes')).body, /Немає рецепта/, 'the other cakes are still marked on the page');
});

test('analytics_work_minutes_fallback', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const ctx = { now: NOW, today: TODAY };
  createOrder(db, { cakeId: cake, weightG: 2000, dueDate: '2026-12-20', dueTime: '12:00', clientName: 'Ana' }, ctx); closeAll(db);
  const q = quote({ unit: 'kg', weightG: 2000, unitPriceCents: 3500, packagingCents: 0, packagingCostCents: 0, decorCents: 0, recipe: loadRecipe(db, cake), settings: getSettings(db) });
  assert.ok(Math.abs(q.workMinutes - 30 * 2) < 0.01, 'assembly minutes only, no oven');
  // a cake with no minutes: nothing NaN
  const other = cakeId(db, 'medovyk-chay');
  saveRecipe(db, other, { summary: '', steps: [], items: [] }, { manual: true }, NOW);
  assert.equal(getRecipeRow(db, other)!.bake_min_per_unit, null);
  assert.equal(getRecipeRow(db, other)!.assembly_min_per_unit, 0);
  createOrder(db, { cakeId: other, weightG: 1000, dueDate: '2026-12-21', dueTime: '12:00', clientName: 'Rui' }, ctx); closeAll(db);
  assert.ok(analytics(db, 'month', TODAY).cakes.every((c) => Number.isFinite(c.profitPerKg)));
});

test('recipe_saves_many_rows_in_order', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const ps = mkProducts(w, 12).reverse();
  const r = await w.post(`/recipes/${cake}`, { ...base(w, cake), ...rows([...ps, ''], [...ps.map((_, i) => String(i + 1)), '']), op: 'save' });
  assert.equal(r.status, 303);
  assert.deepEqual(itemsOf(w, cake).map((i) => i.product_id), ps, 'order kept');
  assert.deepEqual(itemsOf(w, cake).map((i) => i.position), ps.map((_, i) => i));
  const page = await w.get(`/recipes/${cake}/edit`);
  assert.equal([...page.body.matchAll(/<li class="ing" data-ing>/g)].length - 1, 12 + 1, '12 filled rows + 1 spare (+ the template)');
});

test('recipe_row_cap_boundary', async () => {
  assert.equal(MAX_ROWS, 200);
  const w = await web(); const { cake, butter } = withNapoleonRecipe(w.db);
  const ps = mkProducts(w, 201);
  for (const n of [199, 200]) {
    const r = await w.post(`/recipes/${cake}`, { ...base(w, cake), ...rows(ps.slice(0, n), ps.slice(0, n).map(() => '1')), op: 'save' });
    assert.equal(r.status, 303, `${n} rows save`);
    assert.equal(itemsOf(w, cake).length, n);
  }
  saveRecipe(w.db, cake, { summary: '', steps: [], items: [{ productId: butter, rawName: '', qty: 1 }] }, { manual: true }, NOW);
  const r = await w.post(`/recipes/${cake}`, { ...base(w, cake), ...rows(ps, ps.map(() => '1')), op: 'save' });
  assert.equal(r.status, 400);
  assert.match(r.body, /Не більше 200 інгредієнтів/);
  assert.deepEqual(itemsOf(w, cake).map((i) => i.product_id), [butter], 'nothing changed');
  assert.equal([...r.body.matchAll(/name="qty" inputmode="decimal" value="1"/g)].length, 201, 'input kept');
});

test('recipe_nojs_add_remove_rows', async () => {
  const w = await web(); const { cake, butter, cream } = withNapoleonRecipe(w.db);
  const before = itemsOf(w, cake);
  const add = await w.post(`/recipes/${cake}`, { ...base(w, cake), name: 'Нова назва', ...rows([butter, cream, ''], ['111', '222', '']), op: 'addrow' });
  assert.equal(add.status, 200);
  assert.equal([...add.body.matchAll(/<li class="ing" data-ing>/g)].length - 1, 4, 'one more empty row');
  assert.match(add.body, /value="111"/); assert.match(add.body, /value="222"/); assert.match(add.body, />Нова назва<\/textarea>/);
  assert.deepEqual(itemsOf(w, cake), before, 'nothing saved');
  assert.equal(getCake(w.db, cake)!.name !== 'Нова назва', true);
  // × on row 1 (index 0) removes it, nothing saved
  const rm = await w.post(`/recipes/${cake}`, { ...base(w, cake), ...rows([butter, cream, ''], ['111', '222', '']), remove: '0' });
  assert.equal(rm.status, 200);
  assert.doesNotMatch(rm.body, /value="111"/); assert.match(rm.body, /value="222"/);
  assert.deepEqual(itemsOf(w, cake), before);
  // then save
  const sv = await w.post(`/recipes/${cake}`, { ...base(w, cake), ...rows([cream, ''], ['222', '']), op: 'save' });
  assert.equal(sv.status, 303);
  assert.deepEqual(itemsOf(w, cake).map((i) => [i.product_id, i.qty]), [[cream, 222]]);
  // the form's first submit button (Enter in a field) is «Зберегти», never a row's ×
  const page = await w.get(`/recipes/${cake}/edit`);
  const firstSubmit = /<button[^>]*type="submit"[^>]*>/.exec(page.body.slice(page.body.indexOf(`action="/recipes/${cake}"`)))![0];
  assert.match(firstSubmit, /name="op" value="save"/);
});

test('recipe_keeps_unmatched_import_row', async () => {
  const w = await web(); const { cake, butter } = withNapoleonRecipe(w.db);
  saveRecipe(w.db, cake, { summary: '', steps: [], items: [{ productId: butter, rawName: '', qty: 100 }, { productId: null, rawName: 'Ваніль стручок', qty: 2 }] }, { manual: false }, NOW);
  const page = await w.get(`/recipes/${cake}/edit`);
  assert.match(page.body, /З імпорту: «Ваніль стручок»/);
  assert.match(page.body, /name="raw" value="Ваніль стручок"/);
  const r = await w.post(`/recipes/${cake}`, { ...base(w, cake), ...rows([butter, '', ''], ['100', '2', ''], ['', 'Ваніль стручок', '']), op: 'save' });
  assert.equal(r.status, 303);
  assert.deepEqual(itemsOf(w, cake).map((i) => [i.product_id, i.raw_name, i.qty]), [[butter, '', 100], [null, 'Ваніль стручок', 2]]);
  // choosing a product for it replaces the imported name
  await w.post(`/recipes/${cake}`, { ...base(w, cake), ...rows([butter, butter], ['100', '2'], ['', 'Ваніль стручок']), op: 'save' });
  assert.deepEqual(itemsOf(w, cake).map((i) => [i.product_id, i.raw_name]), [[butter, ''], [butter, '']]);
});

test('recipe_nojs_new_product', async () => {
  const w = await web(); const { cake, butter } = withNapoleonRecipe(w.db);
  const n0 = productCount(w);
  const bad = await w.post(`/recipes/${cake}`, { ...base(w, cake), ...rows([butter, ''], ['300', '']), op: 'newproduct', new_name: 'Цукор', new_unit: 'g', new_pack: '0', new_price: '' });
  assert.equal(bad.status, 400);
  assert.match(bad.body, /<title>Помилка:/);
  assert.match(bad.body, /id="e-new_pack"/);
  assert.match(bad.body, /<details class="newprod" id="f-new" open>/);
  assert.match(bad.body, /value="300"/);
  assert.equal(productCount(w), n0);
  const ok = await w.post(`/recipes/${cake}`, { ...base(w, cake), ...rows([butter, ''], ['300', '']), op: 'newproduct', new_name: 'Цукор  тростинний', new_unit: 'g', new_pack: '1000', new_price: '1,49' });
  assert.equal(ok.status, 200);
  assert.equal(productCount(w), n0 + 1);
  const p = w.db.prepare("SELECT * FROM products WHERE name = 'Цукор тростинний'").get() as { id: number; store: string; price_cents: number; pack_qty: number };
  assert.deepEqual([p.store, p.price_cents, p.pack_qty], ['Lidl', 149, 1000]);
  assert.match(ok.body, new RegExp(`<option value="${p.id}"[^>]*selected>`), 'the new product fills the empty row');
  assert.match(ok.body, /value="300"/);
  assert.match(ok.body, /Продукт «Цукор тростинний» додано/);
  assert.equal(itemsOf(w, cake).length, 3, 'recipe itself not saved yet');
});

test('recipe_save_rechecks_products', async () => {
  const w = await web(); const { cake, butter } = withNapoleonRecipe(w.db);
  const gone = createProduct(w.db, { name: 'Тимчасовий', base_unit: 'g', pack_qty: 100, store: 'Lidl', price_cents: 10 }, NOW);
  const before = itemsOf(w, cake);
  w.db.prepare('DELETE FROM products WHERE id = ?').run(gone); // deleted after it was picked
  const r = await w.post(`/recipes/${cake}`, { ...base(w, cake), ...rows([butter, gone], ['300', '5']), op: 'save' });
  assert.equal(r.status, 400);
  assert.match(r.body, /Продукт у рядку 2 не знайдено/);
  assert.match(r.body, /value="300"/);
  assert.deepEqual(itemsOf(w, cake), before);
  assert.throws(() => deleteProduct(w.db, butter), /є в рецептах/);
});

test('recipe_qty_boundaries', async () => {
  const w = await web(); const { cake, butter } = withNapoleonRecipe(w.db);
  for (const [qty, ok, stored] of [['0', false], ['0,001', true, 0.001], ['100000', true, 100000], ['100 000', true, 100000], ['100000,01', false], ['abc', false], ['-1', false]] as [string, boolean, number?][]) {
    const r = await w.post(`/recipes/${cake}`, { ...base(w, cake), ...rows(['', butter], ['', qty]), op: 'save' });
    assert.equal(r.status, ok ? 303 : 400, qty);
    if (ok) assert.equal(itemsOf(w, cake)[0].qty, stored);
    else assert.match(r.body, /Вкажіть кількість для рядка 2/);
  }
  // a stored 0,001 is shown so that saving again keeps it
  saveRecipe(w.db, cake, { summary: '', steps: [], items: [{ productId: butter, rawName: '', qty: 0.001 }] }, { manual: true }, NOW);
  assert.match((await w.get(`/recipes/${cake}/edit`)).body, /name="qty" inputmode="decimal" value="0,001"/);
});

test('picker_same_name_different_ids', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const a = createProduct(w.db, { name: 'Молоко <b>', base_unit: 'ml', pack_qty: 1000, store: 'Lidl', price_cents: 90 }, NOW);
  const b = createProduct(w.db, { name: 'Молоко <b>', base_unit: 'g', pack_qty: 500, store: 'Lidl', price_cents: 300 }, NOW);
  const page = await w.get(`/recipes/${cake}/edit`);
  assert.match(page.body, new RegExp(`<option value="${a}" data-name="Молоко &lt;b&gt;" data-unit="ml"`));
  assert.match(page.body, new RegExp(`<option value="${b}" data-name="Молоко &lt;b&gt;" data-unit="g"`));
  assert.doesNotMatch(page.body, /Молоко <b>/, 'escaped');
  await w.post(`/recipes/${cake}`, { ...base(w, cake), ...rows([b], ['10']), op: 'save' });
  assert.deepEqual(itemsOf(w, cake).map((i) => i.product_id), [b]);
});

test('picker_options_carry_photo_and_pt', async () => {
  const w = await web(); const { cake, butter, cream } = withNapoleonRecipe(w.db);
  w.db.prepare("UPDATE products SET photo_url = '/media/products/x.jpg' WHERE id = ?").run(butter);
  w.db.prepare("UPDATE products SET photo_url = 'https://cdn.example/y.jpg' WHERE id = ?").run(cream);
  w.db.prepare("INSERT INTO product_names(product_id, store, pt_name) VALUES (?, 'Lidl', 'MANTEIGA S/SAL')").run(butter);
  const page = await w.get(`/recipes/${cake}/edit`);
  assert.match(page.body, new RegExp(`<option value="${butter}" data-name="Масло 82%" data-unit="g" data-unit-default="g" data-pt="MANTEIGA S/SAL" data-photo="/media/products/x.jpg"`));
  assert.match(page.body, new RegExp(`<option value="${cream}" data-name="Вершки 35%" data-unit="ml" data-unit-default="ml" data-pt="" data-photo=""`), 'an outside URL is never used');
  assert.match(page.body, /Масло 82% \(г\) · MANTEIGA S\/SAL<\/option>/, 'the no-JS select shows the PT name too');
});

test('cake_name_rules', async () => {
  const w = await web(); const { cake, butter } = withNapoleonRecipe(w.db);
  const save = (name: string) => w.post(`/recipes/${cake}`, { ...base(w, cake), name, ...rows([butter], ['300']), op: 'save' });
  assert.equal((await save('Торт\nз дуже\r\nдовгою   назвою')).status, 303);
  assert.equal(getCake(w.db, cake)!.name, 'Торт з дуже довгою назвою');
  const n200 = 'Н'.repeat(200);
  assert.equal((await save(n200)).status, 303); assert.equal(getCake(w.db, cake)!.name, n200);
  for (const bad of ['Н'.repeat(201), '   ', 'Торт\u0001']) {
    const r = await save(bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.match(r.body, /id="e-name"/);
  }
  assert.equal(getCake(w.db, cake)!.name, n200);
  const page = await w.get(`/recipes/${cake}/edit`);
  assert.match(page.body, /<textarea id="f-name" name="name" rows="1" class="grow1" data-oneline[^>]*maxlength="400"/, "UTF-16 units: room for 200 emoji; the server caps 200 characters (review low 2)");
  // product name and order notes grow too
  assert.match((await w.get('/prices/new')).body, /<textarea id="f-name" name="name" rows="1" class="grow1" data-oneline/);
  assert.match((await w.get('/orders/new')).body, /<textarea id="f-notes" name="notes"[^>]*class="grow1"/);
});

test('quick_product_guarded', async () => {
  const w = await web(); const n0 = productCount(w);
  const form = { name: 'Ніхто', unit: 'g' };
  const anon = await w.post('/products/quick', form, { cookie: '' });
  assert.equal(anon.status, 401);
  assert.equal((await w.post('/products/quick', form, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await w.post('/products/quick', form, { origin: null })).status, 403);
  assert.equal((await w.post('/products/quick', form, { origin: 'null' })).status, 403);
  assert.equal((await w.app.inject({ method: 'GET', url: '/products/quick', headers: { cookie: w.cookie } })).statusCode, 405);
  assert.equal(productCount(w), n0);
});

test('quick_product_validation_boundaries', async () => {
  const w = await web(); const n0 = productCount(w);
  const bad: [Record<string, string>, string][] = [
    [{ name: '', unit: 'g' }, 'name'], [{ name: 'Н'.repeat(201), unit: 'g' }, 'name'], [{ name: 'X', unit: 'kg' }, 'unit'], [{ name: 'X' }, 'unit'],
    [{ name: 'X', unit: 'g', pack: '0' }, 'pack'], [{ name: 'X', unit: 'g', pack: '100001' }, 'pack'], [{ name: 'X', unit: 'g', pack: '100', price: '-1' }, 'price'],
    [{ name: 'X', unit: 'g', price: '2' }, 'pack'], [{ name: 'Цук\u0007ор', unit: 'g' }, 'name'], [{ name: 'X', unit: 'g', pack: '1e3' }, 'pack'],
  ];
  for (const [f, field] of bad) {
    const r = await w.post('/products/quick', f);
    assert.equal(r.status, 400, JSON.stringify(f));
    assert.equal(JSON.parse(r.body).errors[0].field, field, JSON.stringify(f));
  }
  assert.equal(productCount(w), n0, 'nothing created');
  const ok = await w.post('/products/quick', { name: 'Н'.repeat(200), unit: 'pcs', pack: '100000', price: '0' });
  assert.equal(ok.status, 201);
  const j = JSON.parse(ok.body);
  assert.deepEqual([j.name.length, j.unit, j.unitLabel, j.existed], [200, 'pcs', 'шт', false]);
  const row = w.db.prepare('SELECT pack_qty, price_cents, store, price_date FROM products WHERE id = ?').get(j.id);
  assert.deepEqual(row, { pack_qty: 100000, price_cents: 0, store: 'Lidl', price_date: TODAY });
  // the product page uses the same rules (201 chars refused, not cut; review F1 moved the cap from 80 to 200)
  assert.equal((await w.post('/prices', { name: 'Н'.repeat(201), unit: 'g', pack: '100', store: 'Lidl' })).status, 400);
});

test('quick_product_creates_and_dedupes', async () => {
  const w = await web(); const n0 = productCount(w);
  const a = await w.post('/products/quick', { name: 'Manteiga  nova', unit: 'g' });
  assert.equal(a.status, 201);
  const ja = JSON.parse(a.body);
  const p = w.db.prepare('SELECT name, base_unit, pack_qty, store, price_cents FROM products WHERE id = ?').get(ja.id);
  assert.deepEqual(p, { name: 'Manteiga nova', base_unit: 'g', pack_qty: 1000, store: 'Lidl', price_cents: null }, 'defaults: 1000 g, Lidl, no price');
  const again = await w.post('/products/quick', { name: ' MANTEIGA nova ', unit: 'g' });
  assert.equal(again.status, 200);
  assert.deepEqual([JSON.parse(again.body).id, JSON.parse(again.body).existed], [ja.id, true]);
  assert.equal(productCount(w), n0 + 1, 'one product for a double submit');
  const ml = await w.post('/products/quick', { name: 'Manteiga nova', unit: 'ml' });
  assert.equal(ml.status, 201, 'another unit is another product');
  const pcs = JSON.parse((await w.post('/products/quick', { name: 'Яйця M', unit: 'pcs' })).body);
  assert.equal((w.db.prepare('SELECT pack_qty FROM products WHERE id = ?').get(pcs.id) as { pack_qty: number }).pack_qty, 10);
});

test('quick_product_enters_photo_pass', async () => {
  const w = await web();
  const j = JSON.parse((await w.post('/products/quick', { name: 'Manteiga sem sal', unit: 'g' })).body);
  assert.equal(j.photo, '');
  const lidl = new LidlSite(w.db, fixtureFetch({ urls: [], headers: [] }), { now: () => NOW, sleep: async () => {} });
  const r = await photoPass({ db: w.db, lidl, mediaDir: w.mediaDir, now: () => NOW });
  assert.ok(r.searched >= 1);
  const p = w.db.prepare('SELECT photo_url, photo_source FROM products WHERE id = ?').get(j.id) as { photo_url: string | null; photo_source: string | null };
  assert.equal(p.photo_source, 'lidl');
  assert.match(p.photo_url!, /^\/media\/products\//);
  const page = await w.get(`/recipes/${cakeId(w.db, 'napoleao-classico')}/edit`);
  assert.match(page.body, new RegExp(`<option value="${j.id}"[^>]*data-photo="${p.photo_url}"`), 'the picker shows it');
});

test('recipe_row_unit_changes_product', async () => {
  // owner 2026-12-13: the unit is chosen on the recipe row, nothing else is asked; grams by default, not pieces
  const w = await web(); const { cake, eggs } = withNapoleonRecipe(w.db);
  const cream = createProduct(w.db, { name: 'Збиті вершки', base_unit: 'pcs', pack_qty: 1, store: 'Lidl', price_cents: 159 }, NOW);
  const prod = () => w.db.prepare('SELECT base_unit, pack_qty, price_cents FROM products WHERE id = ?').get(cream) as { base_unit: string; pack_qty: number; price_cents: number | null };
  const save = (unit: string, orig?: string) => w.post(`/recipes/${cake}`, { ...base(w, cake), product: [String(cream), ''], qty: ['120', ''], raw: ['', ''], unit: [unit, ''], ...(orig !== undefined ? { unit_orig: [orig, ''] } : {}), op: 'save' } as unknown as Record<string, string>);
  // a «1 шт» product (no pack size known) and an empty row are offered in grams; real piece goods keep шт
  saveRecipe(w.db, cake, { summary: 's', steps: [], items: [{ productId: cream, rawName: '', qty: 120 }, { productId: eggs, rawName: '', qty: 3 }] }, { manual: true }, NOW);
  const page = await w.get(`/recipes/${cake}/edit`);
  assert.doesNotMatch(page.body, /name="pack"/, 'no pack field on the recipe');
  const sel = (k: number) => new RegExp(`<select id="u-${k}"[^>]*>(.*?)</select>`).exec(page.body)![1];
  assert.match(sel(0), /<option value="pcs" selected>/, 'a saved «1 шт» row shows its stored unit (review F3)');
  assert.match(sel(1), /<option value="pcs" selected>/, 'eggs by 10 stay pieces');
  assert.match(sel(2), /<option value="g" selected>/, 'empty row → grams');
  assert.match(page.body, /name="unit_orig" value="pcs"/);
  // saving the form untouched changes nothing (review F3)
  await w.post(`/recipes/${cake}`, { ...base(w, cake), product: [String(cream), String(eggs), ''], qty: ['120', '3', ''], raw: ['', '', ''], unit: ['pcs', 'pcs', ''], unit_orig: ['pcs', 'pcs', ''], op: 'save' });
  assert.deepEqual([prod().base_unit, prod().pack_qty, prod().price_cents], ['pcs', 1, 159]);
  // choosing grams on the row turns the cream into grams: price cleared, pack 1 kg (never 1,59 € per gram)
  const r = await save('g', 'pcs');
  assert.equal(r.status, 303, 'a unit change asks for nothing');
  assert.deepEqual([prod().base_unit, prod().pack_qty, prod().price_cents], ['g', 1000, null]);
  assert.match((await w.get(`/recipes/${cake}`)).body, /Немає ціни/);
  // a later receipt line of 200 g at 1,59 € gives a sane price per 1 kg (review F1)
  const { createDraft, applyReceipt } = await import('../src/domain/receipts.ts');
  const rid = createDraft(w.db, { source: 'upload', store: 'Lidl', date: '2026-12-20', totalCents: null, lines: [{ raw: 'NATAS MONTAR', name: 'Збиті вершки', priceCents: 159, packQty: 200, baseUnit: 'g', isIngredient: true, productId: cream }] }, NOW);
  applyReceipt(w.db, rid, NOW);
  assert.equal(prod().price_cents, 795, '1,59 € per 200 g = 7,95 € per kg');
  // a form opened before the unit changed elsewhere (row still shows its old unit) does not undo it
  w.db.prepare("UPDATE products SET base_unit = 'ml', pack_qty = 200, price_cents = 189 WHERE id = ?").run(cream);
  await save('g', 'g');
  assert.deepEqual([prod().base_unit, prod().price_cents], ['ml', 189]);
  // the same unit: nothing happens, the price stays
  await save('ml', 'ml');
  assert.deepEqual([prod().base_unit, prod().pack_qty, prod().price_cents], ['ml', 200, 189]);
  // without JS an empty row shows «г»; picking eggs there and saving keeps eggs as pieces with their price (review F1)
  const eggsBefore = w.db.prepare('SELECT base_unit, pack_qty, price_cents FROM products WHERE id = ?').get(eggs);
  await w.post(`/recipes/${cake}`, { ...base(w, cake), product: [String(eggs), ''], qty: ['3', ''], raw: ['', ''], unit: ['g', 'g'], unit_orig: ['', ''], op: 'save' });
  assert.deepEqual(w.db.prepare('SELECT base_unit, pack_qty, price_cents FROM products WHERE id = ?').get(eggs), eggsBefore);
  // …and the same through «Додати інгредієнт» first (review round 2): the re-rendered row shows шт, the save keeps eggs
  const added = await w.post(`/recipes/${cake}`, { ...base(w, cake), product: [String(eggs)], qty: ['3'], raw: [''], unit: ['g'], unit_orig: [''], op: 'addrow' });
  assert.match(new RegExp('<select id="u-0"[^>]*>(.*?)</select>').exec(added.body)![1], /<option value="pcs" selected>/);
  const shownOrig = /name="unit_orig" value="(\w*)"/.exec(added.body)![1];
  await w.post(`/recipes/${cake}`, { ...base(w, cake), product: [String(eggs), ''], qty: ['3', ''], raw: ['', ''], unit: ['pcs', 'g'], unit_orig: [shownOrig, ''], op: 'save' });
  assert.deepEqual(w.db.prepare('SELECT base_unit, pack_qty, price_cents FROM products WHERE id = ?').get(eggs), eggsBefore);
  // one product, one unit: refused even when one row is untouched (review F2)
  for (const units of [['ml', 'pcs'], ['g', 'ml']]) {
    const two = await w.post(`/recipes/${cake}`, { ...base(w, cake), product: [String(cream), String(cream), ''], qty: ['1', '2', ''], raw: ['', '', ''], unit: [...units, ''], unit_orig: ['ml', 'ml', ''], op: 'save' });
    assert.equal(two.status, 400); assert.match(two.body, /у двох рядках з різними одиницями/);
  }
  assert.equal(prod().base_unit, 'ml');
});

test('guessed_unit_grams_default_only_until_chosen', async () => {
  // review of run 20261213-210925: F1 a hand-chosen шт is not offered as grams again; F2 the unit is checked whole; F3 a
  // no-JS empty-row «г» the save ignores does not count toward the one-unit rule
  const w = await web(); const { cake, eggs } = withNapoleonRecipe(w.db);
  const { createDraft, applyReceipt } = await import('../src/domain/receipts.ts');
  const rid = createDraft(w.db, { source: 'upload', store: 'Lidl', date: '2026-11-27', totalCents: null, lines: [{ raw: 'NATAS MONTAR', name: 'Збиті вершки', priceCents: 159, packQty: null, baseUnit: null, isIngredient: true, productId: null }] }, NOW);
  applyReceipt(w.db, rid, NOW);
  const cream = (w.db.prepare("SELECT id FROM products WHERE name = 'Збиті вершки'").get() as { id: number }).id;
  const row = () => w.db.prepare('SELECT base_unit, pack_qty, price_cents, unit_guessed FROM products WHERE id = ?').get(cream) as { base_unit: string; pack_qty: number; price_cents: number | null; unit_guessed: number };
  assert.deepEqual([row().base_unit, row().unit_guessed], ['pcs', 1], 'a line with no unit: «1 шт» guessed');
  const opt = async () => /<option value="\d+" data-name="Збиті вершки" data-unit="(\w+)" data-unit-default="(\w+)"/.exec((await w.get(`/recipes/${cake}/edit`)).body)!.slice(1);
  assert.deepEqual(await opt(), ['pcs', 'g'], 'guessed → grams first');
  // the owner keeps it as pieces on a row: no longer a guess, pieces first from now on
  await w.post(`/recipes/${cake}`, { ...base(w, cake), product: [String(cream), ''], qty: ['2', ''], raw: ['', ''], unit: ['pcs', ''], unit_orig: ['pcs', ''], op: 'save' });
  assert.deepEqual([row().base_unit, row().price_cents, row().unit_guessed], ['pcs', 159, 0], 'kept as шт: price stays, no longer a guess');
  // the product page choice clears it too
  w.db.prepare('UPDATE products SET unit_guessed = 1 WHERE id = ?').run(cream);
  const { updateProduct } = await import('../src/domain/catalog.ts');
  updateProduct(w.db, cream, { base_unit: 'pcs' }, TODAY, NOW);
  assert.equal(row().unit_guessed, 0);
  assert.deepEqual(await opt(), ['pcs', 'pcs'], 'a hand-chosen шт stays шт');
  // F2: a unit with junk after it is no unit
  await w.post(`/recipes/${cake}`, { ...base(w, cake), product: [String(cream), ''], qty: ['2', ''], raw: ['', ''], unit: ['gXYZ', ''], unit_orig: ['pcs', ''], op: 'save' });
  assert.equal(row().base_unit, 'pcs');
  // F3: two eggs rows, one picked without JS on an empty row (shows «г», ignored) — saved, not refused
  const two = await w.post(`/recipes/${cake}`, { ...base(w, cake), product: [String(eggs), String(eggs), ''], qty: ['3', '1', ''], raw: ['', '', ''], unit: ['pcs', 'g', ''], unit_orig: ['pcs', '', ''], op: 'save' });
  assert.equal(two.status, 303);
  assert.equal((w.db.prepare('SELECT base_unit FROM products WHERE id = ?').get(eggs) as { base_unit: string }).base_unit, 'pcs');
});
