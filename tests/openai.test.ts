// OpenAI client against a fake fetch (no network): request shapes, strict schemas, errors, usage (A2–A6, A9, A10).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW } from './helpers.ts';
import { OpenAiClient, strictSchema, agreementSchema, SYS_AGREEMENT, estimateSeconds } from '../src/ai/openai.ts';
import { Agreement, Agreements, ReceiptOut, RecipesOut, ReplyOut, TranslateOut } from '../src/ai/client.ts';
import { saveSettings } from '../src/domain/settings.ts';
import type { DB } from '../src/db/index.ts';

const CFG = { openaiKey: 'sk-proj-test-0123456789abcdefghij', openaiBaseUrl: 'https://api.openai.com/v1', sttApiKey: 'sk-proj-test-0123456789abcdefghij', sttBaseUrl: 'https://api.openai.com/v1', sttModel: 'gpt-transcribe' };

interface Call { url: string; init: RequestInit; body: Record<string, any> | FormData }
function fakeFetch(reply: (c: Call) => { status?: number; json: unknown }) {
  const calls: Call[] = [];
  const fn = (async (url: string | URL, init: RequestInit = {}) => {
    const body = init.body instanceof FormData ? init.body : JSON.parse(String(init.body));
    const c = { url: String(url), init, body };
    calls.push(c);
    const r = reply(c);
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { fn, calls };
}
const ok = (data: unknown, usage = { input_tokens: 1000, output_tokens: 200, input_tokens_details: { cached_tokens: 0 } }) =>
  ({ json: { status: 'completed', output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(data) }] }], usage } });
const usageRows = (db: DB) => db.prepare('SELECT task, model, input_tokens i, output_tokens o, cost_microeur c FROM ai_usage ORDER BY id').all() as { task: string; model: string; i: number; o: number; c: number }[];

const AGREEMENT = { kind: 'none', cakeName: '', cakeId: null, weightKg: null, qty: null, packagingLabel: '', packagingEur: null, decorLabel: '', decorEur: null, dueDate: null, dueTime: null, recipient: '', quote: '', quoteUk: '', separateFromLinked: false, ownerAgreed: false, clientLang: 'pt' };
const RECEIPT = { store: 'Lidl', online: false, date: '2026-12-10', totalEur: 2.19, lines: [{ raw: 'MANTEIGA S/SAL 250G', name: 'Масло', priceEur: 2.19, packQty: 250, baseUnit: 'g', isIngredient: true, isFee: false, productId: null }] };

test('responses_request_shape_per_task', async () => {
  const db = freshDb();
  const f = fakeFetch((c) => {
    const name = (c.body as any).text.format.name as string;
    const data = name === 'proposal' ? { orders: [AGREEMENT] }
      : name === 'reply' ? { text: 'Olá', translationUk: 'Вітаю', lang: 'pt' } : name === 'translate' ? { text: 'Olá', backUk: 'Вітаю' }
      : name === 'receipt' ? RECEIPT : { recipes: [] };
    return ok(data);
  });
  const ai = new OpenAiClient(db, CFG, () => NOW, f.fn);
  await ai.agreement({ lines: [{ dir: 'in', text: 'Olá', at: '10:00' }], catalog: [], linkedOrder: null, negatives: [], today: '2026-12-11', history: false });
  await ai.reply({ lines: [], lang: 'pt', tone: 'normal', variant: 1, clientName: 'Ana', orderSummary: null });
  await ai.translate('Дякую', 'pt');
  await ai.receipt(Buffer.from('x'), 'text/plain', []);
  await ai.recipes('Наполеон', 'text', []);
  assert.equal(f.calls.length, 5);
  for (const c of f.calls) {
    const b = c.body as Record<string, any>;
    assert.equal(c.url, 'https://api.openai.com/v1/responses');
    assert.equal(c.init.method, 'POST');
    assert.equal((c.init.headers as Record<string, string>).Authorization, `Bearer ${CFG.openaiKey}`);
    assert.equal(b.store, false, 'DR1: no stored responses');
    assert.equal(b.text.format.type, 'json_schema'); assert.equal(b.text.format.strict, true);
    assert.equal(b.input[0].role, 'user');
    assert.ok(b.max_output_tokens >= 3000);
    assert.equal(b.reasoning.effort === 'low' || b.reasoning.effort === 'medium', true);
  }
  assert.deepEqual(f.calls.map((c) => (c.body as any).model), ['gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.2-sol', 'gpt-6.2-sol', 'gpt-6.2-sol'], 'fast for agreement, smart for the rest');
  assert.doesNotMatch((f.calls[0].body as any).input[0].content[0].text, /[Ss]lice/, 'no slice sales in the prompt');
  const rows = usageRows(db);
  assert.deepEqual(rows.map((r) => r.task), ['proposal', 'reply', 'translate', 'receipt', 'import']);
  assert.equal(rows[0].c, Math.round((1000 * 0.10 + 200 * 0.50) / 1e6 * 0.92 * 1e6), 'luna cost at 0.92');
  // a non-reasoning model gets no reasoning parameter
  saveSettings(db, { modelSmart: 'gpt-4o-mini' });
  await ai.translate('Дякую', 'pt');
  assert.equal('reasoning' in (f.calls[5].body as object), false);
});

test('strict_schema_all_required', () => {
  const check = (n: any, path: string) => {
    if (!n || typeof n !== 'object') return;
    if (n.type === 'object') {
      assert.equal(n.additionalProperties, false, `${path} is closed`);
      assert.deepEqual([...n.required].sort(), Object.keys(n.properties).sort(), `${path} requires every property`);
      for (const [k, v] of Object.entries(n.properties)) check(v, `${path}.${k}`);
    }
    if (n.items) check(n.items, `${path}[]`);
    for (const a of n.anyOf ?? []) check(a, path);
    assert.equal('minimum' in n || 'maximum' in n || 'format' in n || '$schema' in n, false, `${path}: only the strict subset`);
  };
  for (const [name, s] of Object.entries({ Agreement, Agreements, ReplyOut, TranslateOut, ReceiptOut, RecipesOut })) check(strictSchema(s), name);
  const a = strictSchema(Agreement) as any;
  const nullable = JSON.stringify(a.properties.cakeId);
  assert.match(nullable, /"null"/, 'nullable is a union with null');
  assert.match(JSON.stringify(a.properties.kind), /"enum"/);
});

test('receipt_parts_image_pdf_text', async () => {
  const db = freshDb();
  const f = fakeFetch(() => ok(RECEIPT));
  const ai = new OpenAiClient(db, CFG, () => NOW, f.fn);
  await ai.receipt(Buffer.from([0xff, 0xd8, 0xff, 0x01]), 'image/jpeg', [{ id: 7, name: 'Масло' }]);
  await ai.receipt(Buffer.from('%PDF-1.7 x'), 'application/pdf', []);
  const r = await ai.receipt(Buffer.from('Encomenda online Auchan'), 'text/plain', []);
  assert.equal(r.lines[0].raw, 'MANTEIGA S/SAL 250G');
  const parts = f.calls.map((c) => (c.body as any).input[0].content);
  assert.equal(parts[0][0].type, 'input_image');
  assert.equal(parts[0][0].image_url, `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0x01]).toString('base64')}`);
  assert.match(parts[0][1].text, /7=Масло/);
  assert.deepEqual(parts[1][0], { type: 'input_file', filename: 'receipt.pdf', file_data: `data:application/pdf;base64,${Buffer.from('%PDF-1.7 x').toString('base64')}` });
  assert.equal(parts[2][0].type, 'input_text'); assert.match(parts[2][0].text, /Encomenda online Auchan/);
});

test('refusal_and_incomplete_throw', async () => {
  const db = freshDb();
  const cases: [string, () => { status?: number; json: unknown }][] = [
    ['ai_refusal', () => ({ json: { status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }], usage: { input_tokens: 10, output_tokens: 1 } } })],
    ['ai_incomplete_max_output_tokens', () => ({ json: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [], usage: { input_tokens: 10, output_tokens: 4000 } } })],
    ['ai_bad_json', () => ({ json: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '{"store":' }] }] } })],
    ['ai_schema_mismatch', () => ok({ store: 'Lidl' })],
    ['ai_no_output', () => ({ json: { status: 'completed', output: [] } })],
    ['ai_http_429', () => ({ status: 429, json: { error: { message: 'rate' } } })],
    ['ai_http_500', () => ({ status: 500, json: {} })],
  ];
  for (const [code, reply] of cases) {
    const ai = new OpenAiClient(db, CFG, () => NOW, fakeFetch(reply).fn);
    await assert.rejects(ai.receipt(Buffer.from('x'), 'text/plain', []), new RegExp(`^AiError: ${code}$`), code);
  }
  assert.equal(usageRows(db).length, 3, 'usage recorded for the refusal, the incomplete answer and the schema mismatch (billed), not for the rest');
  // a failed reading stores no draft
  const { draftFromUpload } = await import('../src/domain/receipts.ts');
  const ai = new OpenAiClient(db, CFG, () => NOW, fakeFetch(cases[0][1]).fn);
  await assert.rejects(draftFromUpload(db, ai, Buffer.from('x'), 'text/plain', 'receipts/x.txt', NOW));
  assert.equal((db.prepare('SELECT COUNT(*) n FROM receipts').get() as { n: number }).n, 0);
});

test('transcribe_openai_request_and_cost', async () => {
  const db = freshDb();
  const f = fakeFetch((c) => ({ json: (c.body as FormData).get('model') === 'whisper-1' ? { text: 'Olá', duration: 61.2 } : { text: 'Дякую', usage: { type: 'duration', seconds: 30 } } }));
  const ai = new OpenAiClient(db, CFG, () => NOW, f.fn);
  const r = await ai.transcribe(Buffer.alloc(1000), 'audio/webm', 'uk');
  assert.deepEqual(r, { text: 'Дякую', seconds: 30 });
  const c = f.calls[0];
  assert.equal(c.url, 'https://api.openai.com/v1/audio/transcriptions');
  assert.equal((c.init.headers as Record<string, string>).Authorization, `Bearer ${CFG.openaiKey}`);
  const fd = c.body as FormData;
  assert.equal(fd.get('model'), 'gpt-transcribe');
  assert.deepEqual(fd.getAll('languages[]'), ['uk']); assert.equal(fd.get('language'), null, 'never both');
  assert.equal((fd.get('file') as File).name, 'audio.webm');
  assert.equal(usageRows(db)[0].c, Math.round((30 / 60) * 0.0045 * 0.92 * 1e6), '30 s at 0.0045 USD/min × 0.92');
  // another model: single `language`, duration from verbose_json
  const w = new OpenAiClient(db, { ...CFG, sttModel: 'whisper-1' }, () => NOW, f.fn);
  assert.equal((await w.transcribe(Buffer.alloc(10), 'audio/ogg', 'pt')).seconds, 62);
  assert.equal((f.calls[1].body as FormData).get('language'), 'pt'); assert.equal((f.calls[1].body as FormData).get('response_format'), 'verbose_json');
  // no duration reported: estimated from the size, never 0
  const n = new OpenAiClient(db, CFG, () => NOW, fakeFetch(() => ({ json: { text: 'x', usage: { type: 'tokens', input_tokens: 5, output_tokens: 1 } } })).fn);
  assert.equal((await n.transcribe(Buffer.alloc(40_000), 'audio/ogg')).seconds, 10);
  assert.equal(estimateSeconds(1), 1);
  const bad = new OpenAiClient(db, CFG, () => NOW, fakeFetch(() => ({ status: 413, json: {} })).fn);
  await assert.rejects(bad.transcribe(Buffer.alloc(10), 'audio/ogg'), /stt_413/);
});

test('model_from_settings_next_call', async () => {
  const db = freshDb();
  const f = fakeFetch(() => ok({ text: 'Olá', backUk: 'Вітаю' }));
  const ai = new OpenAiClient(db, CFG, () => NOW, f.fn);
  await ai.translate('Вітаю', 'pt');
  saveSettings(db, { modelSmart: 'gpt-6.1-terra' });
  await ai.translate('Вітаю', 'pt');
  assert.deepEqual(f.calls.map((c) => (c.body as any).model), ['gpt-6.2-sol', 'gpt-6.1-terra'], 'no restart needed');
});

test('ai_contract_has_no_slices', async () => {
  const { SYS_AGREEMENT, OpenAiClient: C } = await import('../src/ai/openai.ts');
  const { FakeAi } = await import('../src/ai/client.ts');
  assert.deepEqual(Agreement.shape.kind.options, ['none', 'new_order', 'change', 'paid']);
  assert.equal('slices' in Agreement.shape, false);
  assert.doesNotMatch(SYS_AGREEMENT, /slice/i);
  assert.equal('announce' in C.prototype, false);
  assert.equal('announce' in FakeAi.prototype, false);
});

// spec 2026-12-16-several-cakes: the cake can only be picked from the list
const AG_INPUT = { lines: [{ dir: 'in' as const, text: 'Olá', at: '10:00' }], linkedOrder: null, negatives: [], today: '2026-12-11', history: false };
test('agreement_schema_enum_of_current_cakes', async () => {
  const cakeOf = (s: any) => s.properties.orders.items.properties.cakeId;
  const s = agreementSchema([12, 8]) as any;
  assert.equal(s.type, 'object', 'the root is an object'); assert.equal(s.properties.orders.type, 'array');
  const c = cakeOf(s);
  assert.deepEqual(c.anyOf.find((x: any) => x.enum).enum, [12, 8]);
  assert.ok(c.anyOf.some((x: any) => x.type === 'null')); assert.equal(c.anyOf.length, 2, 'nothing else is possible');
  const item = s.properties.orders.items;
  assert.deepEqual([...item.required].sort(), Object.keys(item.properties).sort()); assert.equal(item.additionalProperties, false);
  for (const k of ['wishes', 'agreedPriceEur', 'copy', 'orderId']) assert.ok(item.required.includes(k), k);
  assert.deepEqual(cakeOf(agreementSchema([])), { type: 'null' }, 'an empty catalogue: null only');
  // built per call from the catalogue given; every entry comes back, an unknown id does not lose the answer
  const db = freshDb();
  const f = fakeFetch(() => ok({ orders: [{ ...AGREEMENT, cakeId: 12 }, { ...AGREEMENT, cakeId: 999 }] }));
  const ai = new OpenAiClient(db, CFG, () => NOW, f.fn);
  const got = await ai.agreement({ ...AG_INPUT, catalog: [{ id: 12, name: 'Червоний оксамит', name_pt: 'Red Velvet', unit: 'kg', priceEur: 40 }, { id: 8, name: 'Медовик', name_pt: 'Medovik', unit: 'kg', priceEur: 33 }], waiting: ['Медовик, 1.5 kg, 2026-12-19'] });
  assert.deepEqual(got.map((x) => x.cakeId), [12, 999]);
  const body = f.calls[0].body as any;
  assert.deepEqual(cakeOf(body.text.format.schema).anyOf.find((x: any) => x.enum).enum, [12, 8]);
  assert.match(body.input[0].content[0].text, /12=Червоний оксамит \/ Red Velvet \(40 € per kg\)/);
  assert.match(body.input[0].content[0].text, /Waiting: Медовик, 1\.5 kg/);
});

test('agreement_prompt_rules', () => {
  for (const re of [/ONE ENTRY = ONE CAKE/, /applies to each/, /any language/, /variation in wishes/, /alternative cake that was not chosen[^\n]*is not a wish for the agreed cake/, /cakeId = null only when/, /Never from a price list/, /never from the client's words alone/, /empty list/]) assert.match(SYS_AGREEMENT, re);
});
