// Web process: config check, database, catalogue seed, HTTP server. Background work runs in src/worker.ts
// (in fakes mode, for tests and the demo, it runs in-process instead).
import { loadConfig, ConfigError } from './config.ts';
import { openDb, ensurePrivateDir } from './db/index.ts';
import { ensureChannels } from './channels/registry.ts';
import { seedCatalog } from './domain/catalog.ts';
import { buildApp } from './web/app.ts';
import { FakeAi, type AiClient } from './ai/client.ts';
import { OpenAiClient } from './ai/openai.ts';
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
  const now = () => Date.now();
  ensureChannels(db);
  seedCatalog(db, now());
  const ai: AiClient = cfg.fakes ? new FakeAi(db, now) : new OpenAiClient(db, cfg, now);
  let onQueued: (() => void) | undefined;
  let lidl: import('./integrations/lidlSite.ts').LidlSite | undefined;
  if (cfg.fakes) {
    const { setupFakes } = await import('./demo.ts');
    const { pass } = await import('./pipeline.ts');
    await setupFakes(db, p.dataDir, now);
    onQueued = () => { void pass(db, ai, now, { mediaDir: p.mediaDir }); };
    setInterval(onQueued, 2000).unref();
    // lidl.pt is never contacted in fakes mode: recorded pages answer instead
    const { LidlSite } = await import('./integrations/lidlSite.ts');
    const { fixtureFetch } = await import('./integrations/lidlFixtures.ts');
    const { photoPass } = await import('./domain/productPhotos.ts');
    const site = new LidlSite(db, fixtureFetch());
    lidl = site;
    let busy = false;
    setInterval(() => { if (busy) return; busy = true; void photoPass({ db, lidl: site, mediaDir: p.mediaDir, now }).finally(() => { busy = false; }); }, 3000).unref();
  }
  const app = await buildApp({ db, cfg, ai, paths: p, now, onQueued, lidl });
  if (cfg.fakes) {
    const { registerTestHooks } = await import('./demo.ts');
    registerTestHooks(app, db, ai, now, p.mediaDir);
  }
  await app.listen({ port: cfg.port, host: cfg.host });
  log('web_started', { port: cfg.port, fakes: cfg.fakes });
  const stop = async () => { await app.close(); db.close(); process.exit(0); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}

main().catch((e) => { log('web_crashed', { err: errCode(e) }); console.error(e); process.exit(1); });
