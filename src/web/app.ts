// HTTP app: one Fastify instance, server-rendered pages. Security hooks run before every route (A75–A80, A84).
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import formbody from '@fastify/formbody';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fstatic from '@fastify/static';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DB } from '../db/index.ts';
import type { Config } from '../config.ts';
import type { AiClient } from '../ai/client.ts';
import type { JevClient } from '../ai/jev.ts';
import { LidlSite, type Clock } from '../integrations/lidlSite.ts';
import { LidlShoppingApi } from '../integrations/lidlShopping.ts';
import { clientIp, csrfOk, safeNext, securityHeaders } from './security.ts';
import { sessionFor, AuthError, type Session } from './auth.ts';
import { DomainError } from '../domain/catalog.ts';
import { log, errCode } from '../lib/log.ts';
import { deriveKey } from '../lib/crypto.ts';
import { errorPage } from './views/common.ts';
import { registerCore } from './routes/core.ts';
import { registerOrders } from './routes/orders.ts';
import { registerChats } from './routes/chats.ts';
import { registerCatalog } from './routes/catalog.ts';
import { registerAnalytics } from './routes/analytics.ts';
import { registerVoice } from './routes/voice.ts';
import type { VoiceDeps } from '../voice/engine.ts';
import { FakeBrain, OpenAiBrain } from '../voice/brain.ts';
import { Dialogues } from '../voice/dialogue.ts';
import { ElevenLabs, fakeEleven, type FakeElevenState } from '../voice/speech.ts';
import { FakeAi } from '../ai/client.ts';
import { OpenAiClient } from '../ai/openai.ts';

declare module 'fastify' {
  interface FastifyRequest { session: Session | null; realIp: string; rawBody?: Buffer; sessionToken?: string }
}

export interface Paths { dataDir: string; mediaDir: string; ledger: string }
export interface AppDeps {
  db: DB; cfg: Config; ai: AiClient; paths: Paths; now?: () => number;
  /** the Jev gate (null without TYPESAFE_API_KEY); fakes mode passes one wired to the in-process fake server */
  jev?: JevClient | null;
  /** called after a chat message is queued, so a dev/test process can drain the outbox at once */
  onQueued?: () => void;
  /** lidl.pt client for «Знайти фото»; tests and fakes mode pass one that reads recorded pages */
  lidl?: LidlSite;
  /** Lidl Plus shopping-list transport; tests and fakes mode pass the fake server (lidlShoppingFake.ts) */
  lidlPlusFetch?: typeof fetch;
  lidlPlusClock?: Clock;
  /** web shops for «Знайти в інтернеті» (product page + photo); tests and fakes mode pass fakeWebShop */
  web?: { fetchFn?: typeof fetch; resolve?: import('../integrations/webShop.ts').Resolve };
  /** how long a shop snapshot waits for the AI before its form opens unfilled (default 40 s) */
  photoLimitMs?: number;
  /** the picture search (SerpApi; tests and fakes mode pass fakeImages), its time limit (default 30 s), how long one request waits for
   *  it before the page asks again (default 20 s), and the limit of the free Lidl lookup (default 10 s) */
  photoSearch?: { fetchFn?: typeof fetch; limitMs?: number; holdMs?: number; lidlMs?: number };
  /** Абелінья: brain, voice and dialogue store; tests and fakes mode get fakes wired from the AI client (see voiceFor) */
  voice?: AppVoice;
}
export type AppVoice = VoiceDeps & { fakeEleven?: FakeElevenState };

/** Real OpenAI → the real brain and ElevenLabs; the fake AI (tests, fakes mode) → the fake brain and a fake ElevenLabs server. */
function voiceFor(deps: AppDeps, now: () => number): AppVoice {
  const store = new Dialogues();
  if (deps.ai instanceof OpenAiClient) return { brain: new OpenAiBrain(deps.ai), eleven: new ElevenLabs(deps.db, deps.cfg.elevenKey, deps.cfg.elevenBaseUrl, now, fetch, deriveKey(deps.cfg.appSecret, 'tts-spoken')), store };
  const fe = fakeEleven(now);
  return { brain: new FakeBrain(deps.ai instanceof FakeAi ? deps.ai : undefined), eleven: new ElevenLabs(deps.db, deps.cfg.elevenKey, deps.cfg.elevenBaseUrl, now, fe.fetch, deriveKey(deps.cfg.appSecret, 'tts-spoken')), store, fakeEleven: fe.state };
}
export interface Ctx extends AppDeps { now: () => number; secretKey: Buffer; https: boolean; lidl: LidlSite; lidlPlus: () => LidlShoppingApi }

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const PUBLIC_DIR = path.join(ROOT, 'public');

/** Routes reachable without a session (A80). */
export const PUBLIC_ROUTES = new Set(['/login', '/healthz', '/webhooks/instagram', '/manifest.webmanifest', '/sw.js', '/favicon.ico', '/static/*']);

export const FORM_LIMIT = 256 * 1024;

export async function buildApp(deps: AppDeps): Promise<FastifyInstance & { routeTable: { method: string; url: string }[]; voice: AppVoice }> {
  const secretKey = deriveKey(deps.cfg.appSecret, 'secrets');
  const ctx: Ctx = {
    ...deps, lidl: deps.lidl ?? new LidlSite(deps.db), now: deps.now ?? Date.now, secretKey, https: deps.cfg.publicOrigin.startsWith('https://'),
    lidlPlus: () => new LidlShoppingApi(deps.db, secretKey, { fetchFn: deps.lidlPlusFetch, clock: deps.lidlPlusClock }),
  };
  const app = Fastify({ logger: false, bodyLimit: FORM_LIMIT, trustProxy: false, return503OnClosing: true, routerOptions: { ignoreTrailingSlash: true } }) as unknown as FastifyInstance & { routeTable: { method: string; url: string }[]; voice: AppVoice };
  app.voice = deps.voice ?? voiceFor(deps, ctx.now);
  const routeTable: { method: string; url: string }[] = [];
  app.routeTable = routeTable;
  app.addHook('onRoute', (r) => {
    for (const m of ([] as string[]).concat(r.method)) if (m !== 'HEAD') routeTable.push({ method: m, url: r.url });
  });
  app.decorateRequest('session', null);
  app.decorateRequest('realIp', '');

  await app.register(cookie);
  await app.register(formbody, { bodyLimit: FORM_LIMIT, parser: strictForm });
  await app.register(multipart, { limits: { fileSize: 31 * 1024 * 1024, files: 1, fields: 20, fieldSize: 8 * 1024 } });
  // JSON keeps the raw bytes for the Instagram signature (A81)
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit: 1024 * 1024 }, (req, body, done) => {
    req.rawBody = body as Buffer;
    try { done(null, (body as Buffer).length ? JSON.parse((body as Buffer).toString('utf8')) : {}); }
    catch { const e = new Error('bad json') as Error & { statusCode: number }; e.statusCode = 400; done(e, undefined); }
  });
  await app.register(fstatic, { root: PUBLIC_DIR, prefix: '/static/', maxAge: '7d', immutable: false, index: false, wildcard: true });

  const headers = securityHeaders(ctx.https);
  app.addHook('onRequest', async (req, reply) => {
    req.realIp = clientIp(req.socket.remoteAddress, req.headers['x-forwarded-for'], ctx.cfg.trustedProxies);
    reply.headers(headers);
    const url = req.routeOptions.url ?? '';
    const isStatic = url.startsWith('/static/');
    if (!isStatic) reply.header('Cache-Control', 'no-store');
    if (url !== '/webhooks/instagram' && !csrfOk(req.method, req.headers, ctx.cfg.publicOrigin)) {
      log('csrf_refused', { method: req.method, route: url });
      return reply.code(403).type('text/html; charset=utf-8').send(errorPage(403, 'Запит відхилено', 'Форму надіслано не зі сторінки Abelinha CRM. Оновіть сторінку й спробуйте ще раз.'));
    }
    const pub = PUBLIC_ROUTES.has(url) || isStatic || !req.routeOptions.url;
    const tok = req.cookies?.abs;
    req.sessionToken = tok;
    req.session = sessionFor(ctx.db, tok, ctx.now());
    if (!pub && !req.session) {
      if (req.method === 'GET') return reply.redirect(`/login?next=${encodeURIComponent(req.url)}`, 303);
      if (wantsJson(req)) return reply.code(401).send({ error: 'Сеанс завершився. Увійдіть знову.', say: 'Сеанс завершився — увійдіть знову.' });
      return reply.code(401).type('text/html; charset=utf-8').send(errorPage(401, 'Потрібно увійти', 'Сеанс завершився. Увійдіть знову.', { href: '/login', label: 'Увійти' }));
    }
  });

  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, req, reply) => {
    const wantsJson = (req.headers.accept ?? '').includes('application/json');
    let status = 500; let title = 'Щось пішло не так'; let text = 'Спробуйте ще раз. Якщо повторюється — перезапустіть застосунок.';
    if (err instanceof DomainError || err instanceof AuthError) { status = err.status; title = status === 404 || status === 410 ? 'Не знайдено' : 'Не вдалося'; text = err.message; }
    else if (err.statusCode === 413 || err.code === 'FST_REQ_FILE_TOO_LARGE' || err.code === 'FST_ERR_CTP_BODY_TOO_LARGE') { status = 413; title = 'Завеликий файл'; text = 'Файл або форма завеликі.'; }
    else if (err.statusCode === 415 || err.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') { status = 415; title = 'Непідтримуваний формат'; text = 'Цей тип файлу не підтримується.'; }
    else if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) { status = err.statusCode; title = 'Некоректний запит'; text = 'Перевірте дані й спробуйте ще раз.'; }
    if (status >= 500) log('http_error', { route: req.routeOptions.url ?? '', err: errCode(err), code: String(err.code ?? '') });
    if (wantsJson) return reply.code(status).send({ error: text });
    return reply.code(status).type('text/html; charset=utf-8').send(errorPage(status, title, text));
  });

  // Unknown method on a known path → 405 with Allow (A76)
  app.setNotFoundHandler((req, reply) => {
    const p = req.url.split('?')[0];
    const allow = [...new Set(routeTable.filter((r) => patternOf(r.url).test(p)).map((r) => r.method))];
    if (allow.length && !allow.includes(req.method)) {
      return reply.code(405).header('Allow', allow.join(', ')).type('text/html; charset=utf-8').send(errorPage(405, 'Метод не підтримується', 'Ця сторінка не приймає такий запит.'));
    }
    if (!req.session && req.method === 'GET') return reply.redirect('/login', 303);
    return reply.code(404).type('text/html; charset=utf-8').send(errorPage(404, 'Сторінку не знайдено', 'Можливо, посилання застаріло.', { href: '/', label: 'На головну' }));
  });

  registerCore(app, ctx);
  registerOrders(app, ctx);
  registerChats(app, ctx);
  registerCatalog(app, ctx);
  registerAnalytics(app, ctx);
  registerVoice(app, ctx, app.voice);
  return app;
}

const patterns = new Map<string, RegExp>();
function patternOf(url: string): RegExp {
  let re = patterns.get(url);
  if (!re) {
    re = new RegExp('^' + url.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\/\*$/, '/.*').replace(/:[A-Za-z_]+/g, '[^/]+') + '/?$');
    patterns.set(url, re);
  }
  return re;
}

/** A form body whose %-escapes do not decode (e.g. «%E0%A4%A») is refused with 400 before any route sees it (review 1 F4);
 *  a valid body parses exactly as before (repeated keys become arrays). */
export function strictForm(str: string): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const part of str.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    let k: string; let v: string;
    try {
      k = decodeURIComponent((eq < 0 ? part : part.slice(0, eq)).replace(/\+/g, ' '));
      v = eq < 0 ? '' : decodeURIComponent(part.slice(eq + 1).replace(/\+/g, ' '));
    } catch {
      const e = new Error('bad form encoding') as Error & { statusCode: number }; e.statusCode = 400; throw e;
    }
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const cur = Object.prototype.hasOwnProperty.call(out, k) ? out[k] : undefined;
    out[k] = cur === undefined ? v : Array.isArray(cur) ? [...cur, v] : [cur, v];
  }
  return out;
}

// ---- small helpers shared by routes
export type Req = FastifyRequest;
export type Rep = FastifyReply;
export function body(req: Req): Record<string, string> {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(b)) out[k] = Array.isArray(v) ? String(v[v.length - 1] ?? '') : String(v ?? '');
  return out;
}
export function bodyAll(req: Req, key: string): string[] {
  const v = ((req.body ?? {}) as Record<string, unknown>)[key];
  return v === undefined ? [] : Array.isArray(v) ? v.map(String) : [String(v)];
}
export function q(req: Req): Record<string, string> {
  const r = (req.query ?? {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(r)) out[k] = Array.isArray(v) ? String(v[0] ?? '') : String(v ?? '');
  return out;
}
export function idParam(req: Req, name = 'id'): number {
  const v = Number((req.params as Record<string, string>)[name]);
  if (!Number.isInteger(v) || v <= 0 || v > 2 ** 31) throw new DomainError('not_found', 'Не знайдено', 404);
  return v;
}
/** A page that answers a POST is marked: reloading it would send the form again, so app.js never refreshes it. */
export function sendHtml(reply: Rep, s: string, status = 200) {
  return reply.code(status).type('text/html; charset=utf-8').send(reply.request.method === 'POST' ? s.replace('<body', '<body data-posted') : s);
}
export function wantsJson(req: Req) { return (req.headers.accept ?? '').includes('application/json'); }
export function see(reply: Rep, url: string) { return reply.redirect(url, 303); }
/** After an action that ends a screen's work: the screen the owner came from (`back`, filled by app.js; local paths only), else `fallback`. */
export function seeBack(reply: Rep, back: unknown, fallback: string, toast: string) {
  const to = typeof back === 'string' && back.length <= 500 && safeNext(back) === back ? back : fallback;
  return see(reply, `${to}${to.includes('?') ? '&' : '?'}t=${toast}`);
}
