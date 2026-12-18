// Review round 1 of the voice assistant (run 20261218-094836): each finding as a regression test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NOW, cakeId, TEST_ENV } from './helpers.ts';
import { vweb, shop } from './voicekit.ts';
import { getCake, saveCake, getProduct, updateProduct, saveRecipe, getRecipeRow } from '../src/domain/catalog.ts';
import { getClient, updateClient } from '../src/domain/clients.ts';
import { setHidden } from '../src/domain/sync.ts';
import { getProposal } from '../src/domain/proposals.ts';
import { placeholderApiKey, loadConfig } from '../src/config.ts';
import { proposal } from './voicekit.ts';

const recipeItems = (db: import('../src/db/index.ts').DB, cake: number) =>
  db.prepare('SELECT product_id, raw_name, qty FROM recipe_items WHERE cake_id = ? ORDER BY position, id').all(cake) as { product_id: number | null; raw_name: string; qty: number }[];

test('review1_f1_cake_price_keeps_hand_edits', async () => {
  const w = await vweb(); const s = shop(w.db);
  const r = await w.turn('команда', { action: 'cake_price', cake: 'Медовик', amountEur: 36 });
  const c = getCake(w.db, s.medovyk)!;
  // a hand edit of name and description after the card, price untouched
  saveCake(w.db, { ...c, name: 'Медовик класичний', description: 'Новий опис' }, NOW);
  const x = await w.confirm(r.card!.token);
  assert.equal(x.status, 200, x.say);
  const now = getCake(w.db, s.medovyk)!;
  assert.deepEqual([now.name, now.description, now.price_cents], ['Медовик класичний', 'Новий опис', 3600]);
  // the price changed by hand after the card: nothing written, a fresh card with the new «Було»
  w.app.voice.store.skewMs += 3600_000;
  const r2 = await w.turn('команда', { action: 'cake_price', cake: 'Медовик класичний', amountEur: 40 });
  saveCake(w.db, { ...getCake(w.db, s.medovyk)!, price_cents: 3800 }, NOW);
  const y = await w.confirm(r2.card!.token);
  assert.equal(y.status, 409); assert.match(y.say, /^Замовлення щойно змінили|^Запис щойно змінили|ось нова версія/);
  assert.equal(getCake(w.db, s.medovyk)!.price_cents, 3800);
  assert.ok(y.card!.lines.some((l) => l.startsWith('Було: 38,00')));
  assert.equal((await w.confirm(y.card!.token)).status, 200);
  assert.equal(getCake(w.db, s.medovyk)!.price_cents, 4000);
});

test('review1_f2_product_price_and_recipe_amount_stale', async () => {
  const w = await vweb(); const s = shop(w.db);
  const r = await w.turn('команда', { action: 'product_price', product: 'Масло', store: 'Lidl', amountEur: 2.49 });
  updateProduct(w.db, s.butter, { price_cents: 299 }, '2026-12-11', NOW);
  const x = await w.confirm(r.card!.token);
  assert.equal(x.status, 409);
  assert.equal(getProduct(w.db, s.butter)!.price_cents, 299, 'the hand price stays');
  assert.ok(x.card!.lines.some((l) => l.startsWith('Було: 2,99')));
  assert.equal((await w.confirm(x.card!.token)).status, 200);
  assert.equal(getProduct(w.db, s.butter)!.price_cents, 249);
  // recipe amount: a hand change of another item survives; a hand change of this item → a fresh card
  w.app.voice.store.skewMs += 3600_000;
  const before = recipeItems(w.db, s.nap);
  const other = before.findIndex((i) => i.product_id !== s.cream);
  const r2 = await w.turn('команда', { action: 'recipe_amount', cake: 'Наполеон класичний', product: 'Вершки', qty: 350, unit: 'ml' });
  const cur = getRecipeRow(w.db, s.nap)!;
  const edited = before.map((i, k) => ({ productId: i.product_id, rawName: i.raw_name, qty: k === other ? i.qty + 7 : i.qty }));
  saveRecipe(w.db, s.nap, { summary: cur.summary, steps: JSON.parse(cur.steps) as string[], items: edited }, { manual: true }, NOW);
  assert.equal((await w.confirm(r2.card!.token)).status, 200);
  const after = recipeItems(w.db, s.nap);
  assert.equal(after[other].qty, before[other].qty + 7, 'the other hand edit survives');
  assert.equal(after.find((i) => i.product_id === s.cream)!.qty, 350);
  w.app.voice.store.skewMs += 3600_000;
  const r3 = await w.turn('команда', { action: 'recipe_amount', cake: 'Наполеон класичний', product: 'Вершки', qty: 400, unit: 'ml' });
  const c3 = getRecipeRow(w.db, s.nap)!;
  saveRecipe(w.db, s.nap, { summary: c3.summary, steps: JSON.parse(c3.steps) as string[], items: recipeItems(w.db, s.nap).map((i) => ({ productId: i.product_id, rawName: i.raw_name, qty: i.product_id === s.cream ? 380 : i.qty })) }, { manual: true }, NOW);
  const y = await w.confirm(r3.card!.token);
  assert.equal(y.status, 409);
  assert.equal(recipeItems(w.db, s.nap).find((i) => i.product_id === s.cream)!.qty, 380);
  assert.ok(y.card!.lines.some((l) => l.includes('було 380')));
  // client notes: a hand edit after the card is not overwritten
  w.app.voice.store.skewMs += 3600_000;
  const r4 = await w.turn('команда', { action: 'client_edit', client: 'Міра', field: 'notes', text: 'без горіхів' });
  updateClient(w.db, s.mira, { notes: 'алергія на мед' });
  assert.equal((await w.confirm(r4.card!.token)).status, 409);
  assert.equal(getClient(w.db, s.mira)!.notes, 'алергія на мед');
});

test('review1_f3_chat_hidden_after_card', async () => {
  const w = await vweb(); const s = shop(w.db);
  const outbox = () => (w.db.prepare('SELECT COUNT(*) AS n FROM outbox').get() as { n: number }).n;
  const links = () => (w.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE chat_id = ? AND order_id IS NOT NULL').get(s.chat) as { n: number }).n;
  const HIDDEN = 'Цей чат прихований — Абелінья його не читає і нічого туди не пише.';
  w.db.prepare('UPDATE messages SET order_id = NULL WHERE chat_id = ?').run(s.chat); // nothing linked yet
  const cards = [
    await w.turn('команда', { action: 'chat_link', client: 'Міра' }),
    await w.turn('команда', { action: 'chat_reply', client: 'Міра', text: 'торт готовий' }),
  ];
  const pid = proposal(w.db, s.chat, 'new', { cakeName: 'Фрезьє' });
  cards.push(await w.turn('команда', { action: 'proposal_reject', client: 'Міра' }));
  const before = [outbox(), links()];
  setHidden(w.db, s.chat, true);
  for (const c of cards) {
    assert.ok(c.card, c.say);
    const x = await w.confirm(c.card!.token);
    assert.equal(x.say, HIDDEN);
  }
  assert.deepEqual([outbox(), links()], before);
  assert.equal(getProposal(w.db, pid)!.status, 'open');
  assert.equal((w.db.prepare('SELECT order_id FROM messages WHERE chat_id = ? ORDER BY sent_at DESC, id DESC').get(s.chat) as { order_id: number | null }).order_id, null, 'not linked while hidden');
  // F4: the refusal does not spend the card — shown again, and a second tap after the chat is shown works
  setHidden(w.db, s.chat, false);
  const again = await w.confirm(cards[0].card!.token);
  assert.equal(again.status, 200); assert.equal(again.say, 'Привʼязала.');
  assert.equal((w.db.prepare('SELECT order_id FROM messages WHERE chat_id = ? ORDER BY sent_at DESC, id DESC').get(s.chat) as { order_id: number }).order_id, s.miraOrder);
});

test('review1_f4_failed_run_does_not_spend_the_card', async () => {
  const w = await vweb(); shop(w.db);
  // Lidl Plus not connected: the send fails, the card stays usable
  const r = await w.turn('команда', { action: 'lidl_send' });
  assert.ok(r.card, r.say);
  const x = await w.confirm(r.card!.token);
  assert.equal(x.status, 200); assert.notEqual(x.say, 'Це вже зроблено.'); assert.equal(x.card?.token, r.card!.token);
  const y = await w.confirm(r.card!.token);
  assert.equal(y.say, x.say, 'a second tap tries again instead of «Це вже зроблено»');
  // a successful run still spends it
  const ok = await w.turn('команда', { action: 'cake_price', cake: 'Наполеон класичний', amountEur: 36 });
  assert.equal((await w.confirm(ok.card!.token)).status, 200);
  assert.equal((await w.confirm(ok.card!.token)).say, 'Це вже зроблено.');
  void cakeId;
});

test('review1_f5_placeholder_keys', () => {
  for (const k of ['sk_your-elevenlabs-key', 'sk_elevenlabs-api-key-goes-here', 'sk_api_key_here_000000', 'sk_xxxxxxxxxxxxxxxxxxxxxxxx', 'sk-goes-here-0123456789'])
    assert.equal(placeholderApiKey(k), true, k);
  for (const k of ['sk_3f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e', 'sk-proj-a8F3kq92LmZx7Qw4Er5Ty6Ui'])
    assert.equal(placeholderApiKey(k), false, k);
  const prod = { ...TEST_ENV, ABELINHA_FAKES: '', NODE_ENV: 'production', PUBLIC_ORIGIN: 'https://crm.abelinhafeliz.pt' };
  assert.equal(loadConfig({ ...prod, ELEVENLABS_API_KEY: 'sk_3f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e' }).elevenKey?.startsWith('sk_3f9a'), true, 'the base env starts');
  assert.throws(() => loadConfig({ ...prod, ELEVENLABS_API_KEY: 'sk_elevenlabs-api-key-goes-here' }), /ELEVENLABS_API_KEY has a placeholder value/);
  assert.throws(() => loadConfig({ ...prod, ELEVENLABS_API_KEY: 'sk_API-KEY-1234567890abcdef' }), /ELEVENLABS_API_KEY has a placeholder value/);
});

// Deploy 2026-12-18: the real TypeSafe key starts «apikey…» and the F5 rule refused it, so production did not start
test('real_typesafe_key_starting_with_apikey_starts_in_production', () => {
  const prod = { ...TEST_ENV, ABELINHA_FAKES: '', NODE_ENV: 'production', PUBLIC_ORIGIN: 'https://crm.abelinhafeliz.pt' };
  for (const k of ['apikey_7Gq2Lm9Xc4Rt8Vb1Nz6Kw3Hd5Jf0Sa2Pe9Uy4Io7', 'apiKey-a8F3kq92LmZx7Qw4Er5Ty6Ui0Op1As2Df3Gh4Jk']) {
    assert.equal(placeholderApiKey(k), false, k);
    assert.equal(loadConfig({ ...prod, TYPESAFE_API_KEY: k }).typesafeKey, k);
  }
});
