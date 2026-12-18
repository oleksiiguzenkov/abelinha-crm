// Web process: config check, database, catalogue seed, HTTP server. Background work runs in src/worker.ts
// (in fakes mode, for tests and the demo, it runs in-process instead).
import { loadConfig, ConfigError } from './config.ts';
import { openDb, ensurePrivateDir } from './db/index.ts';
import { backfillLangs } from './domain/clients.ts';
import { ensureChannels } from './channels/registry.ts';
import { seedCatalog } from './domain/catalog.ts';
import { buildApp } from './web/app.ts';
import { FakeAi, type AiClient } from './ai/client.ts';
import { OpenAiClient } from './ai/openai.ts';
import { JevHttp, type JevClient } from './ai/jev.ts';
import { pathsFor } from './paths.ts';
import { log, errCode } from './lib/log.ts';

async function main() {
  let cfg;
  try { cfg = loadConfig(); } catch (e) {
    if (e instanceof ConfigError) { console.error(`Config error: ${e.message}`); process.exit(1); }
    throw e;
  }
  const p = pathsFor(cfg.dataDir);
  ensurePrivateDir(p.dataDir); ensurePrivateDir(p.mediaDir);
  const db = openDb(p.dbFile);
  // chats and clients get the language of their latest incoming message (spec 2026-12-18; idempotent)
  backfillLangs(db);
  const now = () => Date.now();
  ensureChannels(db);
  seedCatalog(db, now());
  const ai: AiClient = cfg.fakes ? new FakeAi(db, now) : new OpenAiClient(db, cfg, now);
  // the web process uses Jev only for «Перевірити ключ»; fakes mode wires it to the in-process fake server
  let jev: JevClient | null = cfg.typesafeKey && !cfg.fakes ? new JevHttp(db, cfg.typesafeKey, now) : null;
  let onQueued: (() => void) | undefined;
  let lidl: import('./integrations/lidlSite.ts').LidlSite | undefined;
  let lidlPlusFetch: typeof fetch | undefined;
  let lidlPlusClock: import('./integrations/lidlSite.ts').Clock | undefined;
  let lidlPlusState: import('./integrations/lidlShoppingFake.ts').FakeLidlState | undefined;
  let web: { fetchFn?: typeof fetch; resolve?: import('./integrations/webShop.ts').Resolve } | undefined;
  let photoSearch: import('./web/app.ts').AppDeps['photoSearch']; let images: import('./integrations/imageSearch.ts').FakeImagesState | undefined;
  if (cfg.fakes) {
    // Lidl Plus is never contacted in fakes mode: an in-process fake shopping-list server answers
    const { fakeLidlShopping } = await import('./integrations/lidlShoppingFake.ts');
    const fake = fakeLidlShopping();
    lidlPlusFetch = fake.fetch;
    lidlPlusClock = { now, sleep: async () => {} };
    lidlPlusState = fake.state;
    const { setupFakes } = await import('./demo.ts');
    const { pass } = await import('./pipeline.ts');
    const { fakeJev } = await import('./ai/jevFake.ts');
    const fj = fakeJev();
    jev = new JevHttp(db, fj.state.key, now, fj.fetch);
    await setupFakes(db, p.dataDir, now);
    const jevFake = jev;
    onQueued = () => { void pass(db, ai, now, { mediaDir: p.mediaDir, jev: jevFake }); };
    setInterval(onQueued, 2000).unref();
    // lidl.pt is never contacted in fakes mode: recorded pages answer instead
    const { LidlSite } = await import('./integrations/lidlSite.ts');
    const { fixtureFetch } = await import('./integrations/lidlFixtures.ts');
    const { photoPass } = await import('./domain/productPhotos.ts');
    const site = new LidlSite(db, fixtureFetch(), undefined, async () => ['93.184.216.34']); // no real name lookup either: a slow one hung the tests
    const { fakeWebShop } = await import('./integrations/webShop.ts');
    const { TINY_PNG } = await import('./integrations/lidlFixtures.ts');
    web = fakeWebShop(TINY_PNG);
    // the picture search is never contacted in fakes mode either
    const { fakeImages } = await import('./integrations/imageSearch.ts');
    const fi = fakeImages(); photoSearch = { fetchFn: fi.fetch }; images = fi.state;
    lidl = site;
    let busy = false;
    setInterval(() => { if (busy) return; busy = true; void photoPass({ db, lidl: site, mediaDir: p.mediaDir, now }).finally(() => { busy = false; }); }, 3000).unref();
  }
  const app = await buildApp({ db, cfg, ai, jev, paths: p, now, onQueued, lidl, lidlPlusFetch, lidlPlusClock, web, photoSearch });
  if (cfg.fakes) {
    const { registerTestHooks } = await import('./demo.ts');
    registerTestHooks(app, db, ai, now, p.mediaDir, lidlPlusState, jev, images);
  }
  await app.listen({ port: cfg.port, host: cfg.host });
  log('web_started', { port: cfg.port, fakes: cfg.fakes });
  const stop = async () => { await app.close(); db.close(); process.exit(0); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}

main().catch((e) => { log('web_crashed', { err: errCode(e) }); console.error(e); process.exit(1); });
