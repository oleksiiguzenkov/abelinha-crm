// HTTP test kit: a real Fastify app on an in-memory DB, logged in through the real password + device-code flow.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { freshDb, TEST_ENV, NOW } from './helpers.ts';
import { loadConfig } from '../src/config.ts';
import { buildApp } from '../src/web/app.ts';
import { FakeAi } from '../src/ai/client.ts';
import { setAdapter } from '../src/channels/registry.ts';
import { fakeAdapters, type FakeAdapter } from '../src/channels/adapters.ts';
import { markChannelConnected } from '../src/domain/sync.ts';
import { setupAccount } from '../src/web/auth.ts';
import { processOutbox } from '../src/domain/outbox.ts';
import { LidlSite } from '../src/integrations/lidlSite.ts';
import { fixtureFetch, TINY_PNG, type FixtureLog } from '../src/integrations/lidlFixtures.ts';
import { fakeWebShop } from '../src/integrations/webShop.ts';
import { fakeImages, FAKE_KEY, type FakeImagesState } from '../src/integrations/imageSearch.ts';
import { secretSet } from '../src/domain/kv.ts';
import { deriveKey } from '../src/lib/crypto.ts';
import type { DB } from '../src/db/index.ts';
import { fakeLidlShopping, type FakeLidlState } from '../src/integrations/lidlShoppingFake.ts';
import { JevHttp } from '../src/ai/jev.ts';
import { fakeJev, type FakeJevState } from '../src/ai/jevFake.ts';

export const ORIGIN = TEST_ENV.PUBLIC_ORIGIN;
export const PASSWORD = 'correct horse battery';

export interface Web {
  db: DB; app: Awaited<ReturnType<typeof buildApp>>; ai: FakeAi; fakes: Record<string, FakeAdapter>; cookie: string; dir: string;
  /** every lidl.pt request the app made (answered from tests/fixtures/lidl) */
  lidlLog: FixtureLog; mediaDir: string;
  /** the fake Lidl Plus shopping-list server the app talks to */
  lidlPlus: FakeLidlState;
  /** every picture and page asked from the fake web */
  shopUrls: string[];
  /** the fake picture search service; `images: true` stores its key */
  images: FakeImagesState;
  /** the fake Jev server, when the app was built with a Jev key (`web({ jev: true })`) */
  jev: FakeJevState | null;
  get(url: string): Promise<{ status: number; body: string; headers: Record<string, unknown> }>;
  post(url: string, form: Record<string, string | number | string[]>, o?: { origin?: string | null; cookie?: string }): Promise<{ status: number; body: string; location: string }>;
}

function enc(form: Record<string, string | number | string[]>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(form)) for (const x of ([] as (string | number)[]).concat(v)) p.append(k, String(x));
  return p.toString();
}

export async function web(o: { login?: boolean; now?: number; env?: Record<string, string>; lidlFetch?: typeof fetch; jev?: boolean; photoLimitMs?: number; images?: boolean; photoSearch?: { limitMs?: number; holdMs?: number; lidlMs?: number } } = {}): Promise<Web> {
  const db = freshDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abw-'));
  const now = () => o.now ?? NOW;
  const ai = new FakeAi(db, now);
  const fakes = fakeAdapters();
  for (const a of Object.values(fakes)) { setAdapter(a); markChannelConnected(db, a.info.id, now()); }
  const cfg = loadConfig({ ...TEST_ENV, DATA_DIR: dir, ...(o.env ?? {}) });
  const lidlLog: FixtureLog = { urls: [], headers: [] };
  const lidl = new LidlSite(db, o.lidlFetch ?? fixtureFetch(lidlLog), { now, sleep: async () => {} });
  const mediaDir = path.join(dir, 'media');
  const lidlPlus = fakeLidlShopping();
  const webShop = fakeWebShop(TINY_PNG);
  const fi = fakeImages();
  if (o.images) secretSet(db, deriveKey(cfg.appSecret, 'secrets'), 'photo_search_key', FAKE_KEY, now());
  const fj = o.jev ? fakeJev() : null;
  const jev = fj ? new JevHttp(db, fj.state.key, now, fj.fetch) : null;
  const app = await buildApp({ db, cfg, ai, jev, lidl, paths: { dataDir: dir, mediaDir, ledger: path.join(dir, 'erasures.jsonl') }, now, onQueued: () => { void processOutbox(db, now); },
    lidlPlusFetch: lidlPlus.fetch, lidlPlusClock: { now, sleep: async () => {} }, web: webShop, photoLimitMs: o.photoLimitMs, photoSearch: { ...o.photoSearch, fetchFn: fi.fetch } });
  await app.ready();
  const w: Web = {
    db, app, ai, fakes, cookie: '', dir, lidlLog, mediaDir, lidlPlus: lidlPlus.state, shopUrls: webShop.urls, images: fi.state, jev: fj?.state ?? null,
    async get(url) { const r = await app.inject({ method: 'GET', url, headers: { cookie: w.cookie } }); return { status: r.statusCode, body: r.body, headers: r.headers }; },
    async post(url, form, po = {}) {
      const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', cookie: po.cookie ?? w.cookie };
      if (po.origin !== null) headers.origin = po.origin ?? ORIGIN;
      const r = await app.inject({ method: 'POST', url, headers, payload: enc(form) });
      return { status: r.statusCode, body: r.body, location: String(r.headers.location ?? '') };
    },
  };
  if (o.login !== false) {
    await setupAccount(db, PASSWORD, now());
    const r1 = await app.inject({ method: 'POST', url: '/login', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN }, payload: enc({ password: PASSWORD, next: '/' }) });
    const jar = new Map<string, string>();
    const take = (h: unknown) => { for (const c of ([] as string[]).concat((h as string[] | string | undefined) ?? [])) { const [kv] = c.split(';'); const [k, v] = kv.split('='); jar.set(k, v); } };
    take(r1.headers['set-cookie']);
    w.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  return w;
}
