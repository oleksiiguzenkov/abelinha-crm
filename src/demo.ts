// Fakes mode only (NODE_ENV=test + ABELINHA_FAKES=1): demo data, a test account, fake channels and test hooks for the browser tests.
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { DB } from './db/index.ts';
import { FakeAi, type AiClient } from './ai/client.ts';
import { FakeBrain } from './voice/brain.ts';
import { FAKE_PREMADE } from './voice/speech.ts';
import { clientForChat } from './domain/clients.ts';
import type { JevClient } from './ai/jev.ts';
import { setAdapter } from './channels/registry.ts';
import { fakeAdapters } from './channels/adapters.ts';
import { ingest, markChannelConnected } from './domain/sync.ts';
import { createProduct, saveRecipe } from './domain/catalog.ts';
import { createOrder } from './domain/orders.ts';
import { setupAccount, hasAccount } from './web/auth.ts';
import { pass } from './pipeline.ts';
import { localDate, addDays } from './lib/time.ts';
import type { FakeLidlState } from './integrations/lidlShoppingFake.ts';
import type { FakeImagesState } from './integrations/imageSearch.ts';

export const TEST_PASSWORD = 'abelinha-test-password';

export async function setupFakes(db: DB, dataDir: string, now: () => number): Promise<void> {
  const selfFile = path.join(dataDir, 'fake-self.txt');
  for (const [id, a] of Object.entries(fakeAdapters())) {
    a.sendToSelf = async (text: string) => { fs.appendFileSync(selfFile, text + '\n', { mode: 0o600 }); };
    setAdapter(a);
    markChannelConnected(db, id, now());
  }
  if (hasAccount(db)) return;
  await setupAccount(db, TEST_PASSWORD, now());
  const today = localDate(now());
  const cake = (slug: string) => (db.prepare('SELECT id FROM cakes WHERE slug = ?').get(slug) as { id: number } | undefined)?.id;
  const nap = cake('napoleao-classico');
  if (nap) {
    const P = (name: string, unit: 'g' | 'ml' | 'pcs', pack: number, store: string, price: number, group: string) =>
      createProduct(db, { name, base_unit: unit, pack_qty: pack, store, price_cents: price, price_date: addDays(today, -5), group_name: group }, now());
    const butter = P('Масло 82%', 'g', 250, 'Lidl', 249, 'Молочне');
    const cream = P('Вершки 35%', 'ml', 200, 'Continente', 119, 'Молочне');
    const eggs = P('Яйця L', 'pcs', 10, 'Lidl', 274, 'Яйця');
    const flour = P('Борошно T65', 'g', 1000, 'Lidl', 89, 'Сухе');
    const ins = db.prepare('INSERT OR IGNORE INTO product_names(product_id, store, pt_name, last_seen) VALUES (?,?,?,?)');
    ins.run(butter, 'Lidl', 'MANTEIGA S/SAL 250G', addDays(today, -5)); ins.run(cream, 'Continente', 'NATAS 35% UHT 200ML', addDays(today, -5));
    ins.run(eggs, 'Lidl', 'OVOS L 10UN', addDays(today, -5)); ins.run(flour, 'Lidl', 'FARINHA T65 1KG', addDays(today, -5));
    saveRecipe(db, nap, { summary: 'Листкові коржі, заварний крем', bakeMinPerUnit: 45, assemblyMinPerUnit: 30, steps: ['Спекти коржі', 'Зварити крем', 'Зібрати'],
      items: [{ productId: butter, rawName: '', qty: 300 }, { productId: cream, rawName: '', qty: 300 }, { productId: eggs, rawName: '', qty: 5 }, { productId: flour, rawName: '', qty: 350 }] }, { manual: true }, now());
    const ctx = { now: now(), today };
    createOrder(db, { cakeId: nap, weightG: 1500, dueDate: addDays(today, 2), clientName: 'Olena Koval' }, ctx);
    createOrder(db, { cakeId: nap, weightG: 1200, dueDate: addDays(today, 3), clientName: 'Maria Santos' }, ctx);
  }
  const msg = (channel: string, chat: string, title: string, dir: 'in' | 'out', text: string, ago: number) =>
    ingest(db, channel, { chatExternalId: chat, chatTitle: title, externalId: `demo-${chat}-${ago}`, direction: dir, text, sentAt: now() - ago * 60_000 }, { now: now() });
  msg('telegram', 'tg-iryna', 'Ірина Петренко', 'in', 'Добрий день! Можна торт на суботу?', 300);
  msg('instagram', 'ig-ana', 'Ana Ribeiro', 'in', 'Olá! Fazem bolos por encomenda?', 200);
}

/** Test-only hooks; registered only in fakes mode. */
export function registerTestHooks(app: FastifyInstance, db: DB, ai: AiClient, now: () => number, mediaDir: string, lidlPlus?: FakeLidlState, jev?: JevClient | null, images?: FakeImagesState): void {
  // Абелінья: what the fake brain hears next and reads from it (parts of Intent); what the fake ElevenLabs answered
  app.post('/__test/voice', async (req, reply) => {
    const v = (app as unknown as { voice?: import('./web/app.ts').AppVoice }).voice;
    const b = req.body as { intents?: Partial<import('./voice/types.ts').Intent>[]; queries?: Partial<import('./voice/free.ts').QuerySpec>[]; transcripts?: string[]; down?: boolean; reset?: boolean; eleven?: { freePlan?: boolean; premade?: boolean } };
    // the fake ElevenLabs account: free plan (library voices answer 402), premade voices listed
    if (v?.fakeEleven && b.eleven) {
      if (b.eleven.freePlan !== undefined) v.fakeEleven.freePlan = b.eleven.freePlan;
      if (b.eleven.premade !== undefined) v.fakeEleven.premade = b.eleven.premade ? FAKE_PREMADE.map((x) => ({ ...x, labels: { ...x.labels } })) : [];
    }
    if (v?.brain instanceof FakeBrain) {
      if (b.reset) { v.brain.intents.length = 0; v.brain.queries.length = 0; v.brain.transcripts.length = 0; v.brain.inputs.length = 0; v.store.skewMs += 3600_000; }
      v.brain.intents.push(...(b.intents ?? [])); v.brain.queries.push(...(b.queries ?? [])); v.brain.transcripts.push(...(b.transcripts ?? []));
      if (b.down !== undefined) v.brain.down = b.down;
    }
    return reply.send({ ok: true });
  });
  app.get('/__test/voice', async (_req, reply) => {
    const v = (app as unknown as { voice?: import('./web/app.ts').AppVoice }).voice;
    return reply.send({ audio: v?.brain instanceof FakeBrain ? v.brain.audio : [], tts: v?.fakeEleven?.requests.filter((r) => r.method === 'POST' && r.path.startsWith('/v1/text-to-speech/')).length ?? 0 });
  });
  // the fake Lidl Plus server's lists, for the browser test to read back what was sent
  app.get('/__test/lidl-plus', async (_req, reply) => reply.send({ lists: lidlPlus?.lists ?? [] }));
  // what the fake AI answers to the next snapshot: part of ProductPhotoT, 'fail' or 'hang'
  app.post('/__test/photo', async (req, reply) => { if (ai instanceof FakeAi) ai.photos.push((req.body as { next: FakeAi['photos'][number] }).next); return reply.send({ ok: true }); });
  // how the fake picture search behaves (part of FakeImagesState); GET counts the searches a tap has spent
  app.post('/__test/images', async (req, reply) => { if (images) Object.assign(images, req.body as Partial<FakeImagesState>); return reply.send({ ok: true }); });
  app.get('/__test/images', async (_req, reply) => reply.send({ searches: images?.urls.filter((u) => new URL(u).pathname === '/search').length ?? 0 }));
  // the orders the fake AI finds at its next look at a chat (parts of AgreementT); a name picks the cake from the catalogue
  app.post('/__test/agreements', async (req, reply) => {
    const { next } = req.body as { next: FakeAi['agreements'][number] };
    const idOf = (name?: string) => (db.prepare('SELECT id FROM cakes WHERE name = ?').get(name ?? '') as { id: number } | undefined)?.id ?? null;
    if (ai instanceof FakeAi) ai.agreements.push(next.map((a) => ({ cakeId: idOf(a.cakeName), ...a })));
    return reply.send({ ok: true });
  });
  app.post('/__test/ingest', async (req, reply) => {
    const b = req.body as { channel: string; chat: string; title: string; text: string; dir?: 'in' | 'out'; client?: boolean };
    ingest(db, b.channel, { chatExternalId: b.chat, chatTitle: b.title, externalId: `t-${Date.now()}-${Math.random()}`, direction: b.dir ?? 'in', text: b.text, sentAt: now() }, { now: now() });
    // the chat already belongs to a client (as after a first order)
    if (b.client) clientForChat(db, (db.prepare('SELECT id FROM chats WHERE channel = ? AND external_id = ?').get(b.channel, b.chat) as { id: number }).id, now());
    await pass(db, ai, now, { mediaDir, jev });
    return reply.send({ ok: true });
  });
  app.post('/__test/pass', async (_req, reply) => { await pass(db, ai, now, { mediaDir, jev }); return reply.send({ ok: true }); });
}
