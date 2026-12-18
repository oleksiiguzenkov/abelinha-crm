// Worker process: owns channel sessions, the outbox, the AI pipeline, reminders and push, retention, backups, the Lidl Plus sync and product photos.
import { loadConfig, ConfigError } from './config.ts';
import { openDb } from './db/index.ts';
import { ensureChannels, setAdapter } from './channels/registry.ts';
import { recoverChannelLogins, type LiveCtx } from './channels/live.ts';
import { channelRunner } from './channels/runner.ts';
import { InstagramAdapter } from './channels/adapters.ts';
import { ingest, markChannelConnected, markChannelLost } from './domain/sync.ts';
import { secretGet, kvGet, kvSet } from './domain/kv.ts';
import { OpenAiClient } from './ai/openai.ts';
import { JevHttp } from './ai/jev.ts';
import { recheckGated } from './domain/proposals.ts';
import { webPushSender } from './jobs/push.ts';
import { retention, createBackup, pruneBackups, uploadBackup } from './jobs/maintenance.ts';
import { syncLidl, LidlPlusHttp } from './integrations/lidlPlus.ts';
import { LidlSite } from './integrations/lidlSite.ts';
import { LidlShoppingApi } from './integrations/lidlShopping.ts';
import { photoPass, plusSearcher, plusPricer } from './domain/productPhotos.ts';
import { pass } from './pipeline.ts';
import { pathsFor } from './paths.ts';
import { eraseChat } from './domain/privacy.ts';
import { deriveKey } from './lib/crypto.ts';
import { localDate, localTime } from './lib/time.ts';
import { log, errCode } from './lib/log.ts';
import { refreshFx } from './domain/fx.ts';
import { ElevenLabs, cleanupPass } from './voice/speech.ts';

async function main() {
  let cfg;
  try { cfg = loadConfig(); } catch (e) {
    if (e instanceof ConfigError) { console.error(`Config error: ${e.message}`); process.exit(1); }
    throw e;
  }
  if (cfg.fakes) { console.error('The worker never runs with fakes; the test web process runs its own loop.'); process.exit(1); }
  const p = pathsFor(cfg.dataDir);
  const db = openDb(p.dbFile);
  const now = () => Date.now();
  const key = deriveKey(cfg.appSecret, 'secrets');
  const backupKey = deriveKey(cfg.appSecret, 'backup');
  ensureChannels(db);
  const ai = new OpenAiClient(db, cfg, now);
  // the Jev gate only with a key (spec §1); without it OpenAI decides alone
  const jev = cfg.typesafeKey ? new JevHttp(db, cfg.typesafeKey, now) : null;
  const push = await webPushSender({ publicKey: cfg.vapidPublic, privateKey: cfg.vapidPrivate, subject: cfg.vapidSubject });
  const live: LiveCtx = {
    db, config: cfg, key, now,
    ingest: (channel, m, backfill) => { ingest(db, channel, m, { now: now(), backfill, mediaDir: p.mediaDir }); },
    lost: (channel, err) => markChannelLost(db, channel, now(), err),
    connected: (channel) => markChannelConnected(db, channel, now()),
    retitle: (channel, externalId, title, authoritative) => {
      // the contact's name in the owner's phone (or a group's subject) wins over a number or the name a client gave themselves;
      // a self-chosen name only replaces a blank or a number
      const t = title.slice(0, 200);
      db.prepare(`UPDATE chats SET title = ? WHERE channel = ? AND external_id = ? AND erased = 0 AND title <> ?${authoritative ? '' : " AND (title = '' OR title = phone)"}`).run(t, channel, externalId, t);
    },
    forget: (channel, externalId) => {
      const c = db.prepare('SELECT id FROM chats WHERE channel = ? AND external_id = ? AND erased = 0').get(channel, externalId) as { id: number } | undefined;
      if (c) { eraseChat(db, c.id, p, now()); log('chat_forgotten', { channel }); }
    },
  };

  // channel sessions: started from the web UI («Підключити») through channel_login rows
  recoverChannelLogins(db, now());
  const runLogins = channelRunner(live);
  let instagram = false;
  async function channelsLoop() {
    runLogins();
    if (secretGet(db, key, 'instagram_token') && !instagram) {
      instagram = true;
      setAdapter(new InstagramAdapter(() => secretGet(db, key, 'instagram_token')));
      markChannelConnected(db, 'instagram', now());
    } else if (!secretGet(db, key, 'instagram_token') && instagram) instagram = false;
  }

  // daily: retention, backup, prune, off-server copy, Lidl Plus
  async function daily() {
    const today = localDate(now());
    if (kvGet<string>(db, 'daily_done', '') === today) return;
    try {
      retention(db, p.mediaDir, now());
      const file = await createBackup(db, p.dataDir, backupKey, now());
      pruneBackups(p.dataDir, now());
      if (cfg!.backupTarget) await uploadBackup(cfg!.backupTarget, file, p.ledger, now());
      // safety net: chats the gate turned down get the normal OpenAI check once a day (spec §5)
      await recheckGated(db, ai, { now: now(), mediaDir: p.mediaDir });
      if (secretGet(db, key, 'lidl_refresh_token')) await syncLidl(db, new LidlPlusHttp(db, key), now());
      kvSet(db, 'daily_done', today, now());
      log('daily_done', {});
    } catch (e) { log('daily_failed', { err: errCode(e) }); }
  }

  const loop = async () => {
    await channelsLoop().catch((e) => log('channels_loop_failed', { err: errCode(e) }));
    await pass(db, ai, now, { mediaDir: p.mediaDir, push, jev });
    db.prepare("INSERT INTO heartbeats(name, at) VALUES ('worker', ?) ON CONFLICT(name) DO UPDATE SET at = excluded.at").run(now());
  };
  setInterval(() => { void loop(); }, 5000);
  // product photos from lidl.pt: at most 3 products a minute, never overlapping, failures pause it (productPhotos.ts)
  const site = new LidlSite(db);
  let photosBusy = false;
  setInterval(() => {
    if (photosBusy) return; photosBusy = true;
    void photoPass({ db, lidl: site, mediaDir: p.mediaDir, now, plus: plusSearcher(db, new LidlShoppingApi(db, key), key, now), plusPrice: plusPricer(db, new LidlShoppingApi(db, key), key, now) }).catch((e) => log('photo_pass_failed', { err: errCode(e) })).finally(() => { photosBusy = false; });
  }, 60_000);
  setInterval(() => { void daily(); }, 15 * 60_000);
  // the ECB rate once a day (after 17:00 Lisbon the new one is out); a failure keeps the last rate and is retried in 15 minutes
  async function fxDaily() {
    const today = localDate(now());
    if (kvGet<string>(db, 'fx_done', '') === today) return;
    // done for the day once today's rate is in, or after 18:00 Lisbon (weekends and TARGET holidays publish nothing)
    if (await refreshFx(db, now()) && (kvGet<{ date?: string }>(db, 'fx_usd_eur', {}).date === today || localTime(now()) >= '18:00')) kvSet(db, 'fx_done', today, now());
  }
  setInterval(() => { void fxDaily(); }, 15 * 60_000);
  // ElevenLabs history items whose deletion failed right after speaking (spec decision 15), and the 24 h safety sweep of her own phrases
  const eleven = new ElevenLabs(db, cfg.elevenKey, cfg.elevenBaseUrl, now, fetch, deriveKey(cfg.appSecret, 'tts-spoken'));
  setInterval(() => { void cleanupPass(db, eleven, now()).catch((e) => log('tts_cleanup_failed', { err: errCode(e) })); }, 60_000);
  void loop(); void daily(); void fxDaily();
  log('worker_started', {});
  const stop = () => { db.close(); process.exit(0); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}

main().catch((e) => { log('worker_crashed', { err: errCode(e) }); console.error(e); process.exit(1); });
