// Абелінья's voice: ElevenLabs text-to-speech, server side only (the key never reaches the browser).
// REST shapes read 2026-12-18: POST /v1/text-to-speech/{voice_id} (xi-api-key, output_format, enable_logging),
// GET /v1/history (page_size, date_after_unix, voice_id, source, start_after_history_item_id → history[], has_more,
// last_history_item_id; items carry history_item_id, request_id, voice_id, text, date_unix, source),
// DELETE /v1/history/{history_item_id} (200 {status:"ok"}; nothing documents 404 as «gone»), GET /v2/voices?category=premade,
// GET /v1/shared-voices, POST /v1/voices/add/{public_user_id}/{voice_id} (elevenlabs.io/docs/api-reference/...).
// Nothing is stored: the audio goes to the browser once, the history item is deleted right after (spec decision 15). A 404
// right after generation means «not there yet» (production 2026-12-18), so the item waits in tts_cleanup (ids only) until
// it is really deleted. A safety sweep deletes her own phrases the queue missed: only items whose voice and text HMAC match
// a reply she spoke in the last 24 h (tts_spoken: HMAC + voice id + time, never text). Nothing else is ever deleted.
import { createHmac } from 'node:crypto';
import type { DB } from '../db/index.ts';
import { getSettings, type Settings } from '../domain/settings.ts';
import { recordUsage, budgetState } from '../ai/budget.ts';
import { kvGet, kvSet } from '../domain/kv.ts';
import { log, errCode } from '../lib/log.ts';

export const TTS_MODELS: Record<Settings['ttsModel'], string> = {
  eleven_multilingual_v2: 'Multilingual v2 (рівний, природний)',
  eleven_flash_v2_5: 'Flash v2.5 (швидший, удвічі дешевший)',
  eleven_v3: 'v3 (найвиразніший)',
};
/** premade = a default voice of every account (works on the free plan); library = a shared voice (paid plans only) */
export interface VoiceCandidate { name: string; description: string; publicOwnerId: string; voiceId: string; previewUrl: string; kind?: 'premade' | 'library' }
export const MAX_SPOKEN_CHARS = 1200;
export const CLEANUP_MAX_ATTEMPTS = 24;
/** an item not found in history counts as gone only this long after it was made (it may not be listed yet before) */
export const ABSENT_AFTER_MS = 10 * 60_000;
/** the sweep leaves items younger than this to the immediate deletion */
export const SWEEP_MIN_AGE_MS = 120_000;
export const SWEEP_EVERY_MS = 5 * 60_000;
/** HMACs of her phrases are kept less than this */
export const SPOKEN_KEEP_MS = 24 * 3600_000;
export const DENIED_LOG_EVERY_MS = 3600_000;
/** the test phrase spoken before a voice is saved (≤ 20 characters) */
export const TEST_PHRASE = 'Привіт! Це Абелінья.';

export type DeleteOutcome = 'deleted' | 'absent' | 'not_yet' | 'denied' | 'error';
const DONE: ReadonlySet<DeleteOutcome> = new Set(['deleted', 'absent']);
interface HistoryItem { history_item_id: string; request_id?: string | null; voice_id?: string | null; text?: string | null; date_unix?: number; source?: string | null }
type Listing = { items: HistoryItem[]; complete: boolean } | { status: number };

export class SpeechError extends Error { name = 'SpeechError'; }

export class ElevenLabs {
  constructor(private db: DB, private key: string | null, private base: string, private now: () => number, private fetchFn: typeof fetch = fetch, private hashKey: Buffer | null = null) {}
  get configured(): boolean { return !!this.key; }
  /** without a hash key nothing is remembered and the sweep deletes nothing */
  get hashing(): boolean { return !!this.hashKey; }
  hash(text: string): string | null { return this.hashKey ? createHmac('sha256', this.hashKey).update(text, 'utf8').digest('hex') : null; }

  private async call(path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
    if (!this.key) throw new SpeechError('no_key');
    const headers = { ...(init.headers as Record<string, string> | undefined), 'xi-api-key': this.key };
    return this.fetchFn(`${this.base}${path}`, { ...init, headers, signal: AbortSignal.timeout(init.timeoutMs ?? 15_000) });
  }

  /** Text → mp3 bytes, with the ids needed to delete the history item. */
  async tts(text: string, s: Settings): Promise<{ audio: Buffer; historyItemId: string | null; requestId: string | null }> {
    const q = new URLSearchParams({ output_format: 'mp3_44100_64' });
    if (s.ttsZeroRetention) q.set('enable_logging', 'false');
    const body: Record<string, unknown> = { text, model_id: s.ttsModel };
    if (s.ttsModel !== 'eleven_multilingual_v2') body.language_code = 'uk';
    const r = await this.call(`/v1/text-to-speech/${encodeURIComponent(s.voiceId)}?${q}`, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'audio/mpeg' }, body: JSON.stringify(body), timeoutMs: 20_000,
    });
    if (!r.ok) throw new SpeechError(`tts_http_${r.status}`);
    const audio = Buffer.from(await r.arrayBuffer());
    if (!audio.length) throw new SpeechError('tts_empty');
    return { audio, historyItemId: r.headers.get('history-item-id'), requestId: r.headers.get('request-id') };
  }

  /** History pages (TTS only), at most maxPages of 100; complete = the whole window was read. */
  async listHistory(params: Record<string, string>, maxPages: number): Promise<Listing> {
    const items: HistoryItem[] = [];
    let after: string | null = null;
    for (let p = 0; p < maxPages; p++) {
      const q = new URLSearchParams({ page_size: '100', source: 'TTS', ...params });
      if (after) q.set('start_after_history_item_id', after);
      const r = await this.call(`/v1/history?${q}`);
      if (!r.ok) return { status: r.status };
      const j = (await r.json()) as { history?: HistoryItem[]; has_more?: boolean; last_history_item_id?: string | null };
      const page = (j.history ?? []).filter((h) => h && typeof h.history_item_id === 'string');
      items.push(...page);
      if (!j.has_more) return { items, complete: true };
      after = j.last_history_item_id ?? page.at(-1)?.history_item_id ?? null;
      if (!after) break;
    }
    return { items, complete: false };
  }

  /** DELETE one history item; the HTTP status (0 when the call itself failed). */
  async deleteItem(id: string): Promise<number> {
    const d = await this.call(`/v1/history/${encodeURIComponent(id)}`, { method: 'DELETE' });
    return d.status;
  }

  /** Deletes one generation. Done only on a 2xx, or when the item is not in history ABSENT_AFTER_MS after it was made. */
  async deleteHistory(x: { historyItemId: string | null; requestId: string | null; voiceId: string | null; since: number; now: number }): Promise<DeleteOutcome> {
    const verdict = (st: number): DeleteOutcome | null => (st >= 200 && st < 300 ? 'deleted' : st === 401 || st === 403 ? 'denied' : null);
    if (x.historyItemId) {
      const st = await this.deleteItem(x.historyItemId);
      const v = verdict(st);
      if (v) return v;
      if (st !== 404) return 'error';
    }
    if (!x.requestId && !x.historyItemId) return 'error';
    const params: Record<string, string> = { date_after_unix: String(Math.floor(x.since / 1000) - 120) };
    if (x.voiceId) params.voice_id = x.voiceId;
    const l = await this.listHistory(params, 3);
    if ('status' in l) return verdict(l.status) === 'denied' ? 'denied' : 'error';
    const found = l.items.find((h) => (x.requestId && h.request_id === x.requestId) || (x.historyItemId && h.history_item_id === x.historyItemId));
    if (found) {
      const st = await this.deleteItem(found.history_item_id);
      return verdict(st) ?? (st === 404 ? 'not_yet' : 'error');
    }
    if (!l.complete) return 'not_yet';
    return x.now - x.since >= ABSENT_AFTER_MS ? 'absent' : 'not_yet';
  }

  /** Premade account voices first (female, up to 3), then up to 3 Ukrainian female library voices, most used first (DR6). */
  async candidates(): Promise<VoiceCandidate[]> {
    const ok = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9]{1,40}$/.test(id);
    let premade: VoiceCandidate[] = []; let library: VoiceCandidate[] = []; let fails = 0;
    try {
      const r = await this.call(`/v2/voices?${new URLSearchParams({ category: 'premade', page_size: '100' })}`);
      if (!r.ok) throw new SpeechError(`premade_http_${r.status}`);
      const j = (await r.json()) as { voices?: { name?: string; description?: string | null; voice_id?: string; preview_url?: string | null; category?: string; labels?: Record<string, string> | null }[] };
      premade = (j.voices ?? []).filter((v) => ok(v.voice_id) && (v.category ?? 'premade') === 'premade' && String(v.labels?.gender ?? '').toLowerCase() === 'female').slice(0, 3)
        .map((v) => ({ kind: 'premade' as const, name: String(v.name ?? 'Голос').slice(0, 60), description: String(v.description ?? v.labels?.descriptive ?? v.labels?.description ?? '').slice(0, 160), publicOwnerId: '', voiceId: v.voice_id!, previewUrl: String(v.preview_url ?? '') }));
    } catch (e) { fails++; log('voice_premade_failed', { err: errCode(e), code: e instanceof SpeechError ? e.message : '' }); }
    try {
      const q = new URLSearchParams({ language: 'uk', gender: 'female', sort: 'usage_character_count_1y', page_size: '3' });
      const r = await this.call(`/v1/shared-voices?${q}`);
      if (!r.ok) throw new SpeechError(`voices_http_${r.status}`);
      const j = (await r.json()) as { voices?: { name?: string; description?: string | null; public_owner_id?: string; voice_id?: string; preview_url?: string | null }[] };
      library = (j.voices ?? []).filter((v) => ok(v.voice_id) && v.public_owner_id && /^[A-Za-z0-9]{1,80}$/.test(v.public_owner_id)).slice(0, 3)
        .map((v) => ({ kind: 'library' as const, name: String(v.name ?? 'Голос').slice(0, 60), description: String(v.description ?? '').slice(0, 160), publicOwnerId: v.public_owner_id!, voiceId: v.voice_id!, previewUrl: String(v.preview_url ?? '') }));
    } catch (e) { fails++; if (!premade.length) throw e; }
    if (fails === 2) throw new SpeechError('voices_failed');
    return [...premade, ...library];
  }

  /** Adds a library voice to the account; returns the voice id to use for speech. */
  async addVoice(c: VoiceCandidate): Promise<string> {
    const r = await this.call(`/v1/voices/add/${encodeURIComponent(c.publicOwnerId)}/${encodeURIComponent(c.voiceId)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ new_name: `Абелінья (${c.name})`.slice(0, 80) }),
    });
    if (!r.ok) throw new SpeechError(`add_voice_http_${r.status}`);
    const j = (await r.json()) as { voice_id?: string };
    if (!j.voice_id || !/^[A-Za-z0-9]{1,40}$/.test(j.voice_id)) throw new SpeechError('add_voice_bad');
    return j.voice_id;
  }

  /** A library preview sample, fetched by the server (the page's CSP allows only our own audio). */
  async preview(url: string): Promise<Buffer> {
    let u: URL;
    try { u = new URL(url); } catch { throw new SpeechError('preview_bad_url'); }
    if (u.protocol !== 'https:' || !/(^|\.)(elevenlabs\.io|storage\.googleapis\.com)$/.test(u.hostname)) throw new SpeechError('preview_bad_url');
    const r = await this.fetchFn(u.toString(), { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new SpeechError(`preview_http_${r.status}`);
    const b = Buffer.from(await r.arrayBuffer());
    if (b.length > 3 * 1024 * 1024) throw new SpeechError('preview_too_big');
    return b;
  }
}

/** Why Абелінья stays silent now, or null when she may speak (decision 10: no key, off, no voice, budget spent). */
export function silentReason(db: DB, el: ElevenLabs, now: number): string | null {
  const s = getSettings(db);
  if (!el.configured) return 'no_key';
  if (!s.voiceOn) return 'off';
  if (!s.voiceId) return 'no_voice';
  if (budgetState(db, now).level === 'over100') return 'budget';
  return null;
}

// ---- notes for Налаштування (codes only, no text)
interface LastFail { code: 'paid'; voiceId: string; at: number }
interface Denied { at: number; loggedAt: number }
/** the last spoken reply failed with 402 for this voice: she is silent because the voice needs a paid plan */
export function paidVoiceSilent(db: DB, voiceId: string): boolean {
  const f = kvGet<LastFail | null>(db, 'tts_last_fail', null);
  return !!f && f.code === 'paid' && !!voiceId && f.voiceId === voiceId;
}
/** the key may not read or delete the history (401/403 since the last successful deletion) */
export function historyDenied(db: DB): boolean { return (kvGet<Denied | null>(db, 'tts_history_denied', null)?.at ?? 0) > 0; }

/** Logs one deletion attempt (a code, never text) and keeps the «no history permission» note; denied is logged once an hour. */
function noteOutcome(db: DB, outcome: DeleteOutcome, via: 'now' | 'retry' | 'sweep', now: number): void {
  const d = kvGet<Denied | null>(db, 'tts_history_denied', null) ?? { at: 0, loggedAt: 0 };
  if (outcome === 'denied') {
    const logIt = !d.loggedAt || now - d.loggedAt >= DENIED_LOG_EVERY_MS;
    if (logIt) log('tts_history_denied', { kind: via });
    kvSet(db, 'tts_history_denied', { at: now, loggedAt: logIt ? now : d.loggedAt }, now);
    return;
  }
  log('tts_delete', { code: outcome, kind: via });
  if (outcome === 'deleted' && d.at) kvSet(db, 'tts_history_denied', { at: 0, loggedAt: d.loggedAt }, now);
}

/** HMAC of a phrase she spoke, with its voice, time and ids, so the sweep can recognise her own item (never the text).
 *  One row stands for one generation: it is used up when that item is deleted (review 1, F1). */
function remember(db: DB, el: ElevenLabs, text: string, voiceId: string, at: number, r: { historyItemId: string | null; requestId: string | null }): void {
  const h = el.hash(text);
  if (h) db.prepare('INSERT INTO tts_spoken(hash, voice_id, at, request_id, history_item_id) VALUES (?,?,?,?,?)').run(h, voiceId, at, r.requestId, r.historyItemId);
}
/** the generation is gone (deleted, or confirmed absent): its phrase may not remove anything else */
function consume(db: DB, r: { historyItemId: string | null; requestId: string | null }): void {
  if (r.requestId) db.prepare('DELETE FROM tts_spoken WHERE request_id = ?').run(r.requestId);
  else if (r.historyItemId) db.prepare('DELETE FROM tts_spoken WHERE history_item_id = ?').run(r.historyItemId);
}

/** One generation is spoken: remember it, delete it now, queue it unless that worked. */
async function afterSpoken(db: DB, el: ElevenLabs, text: string, r: { historyItemId: string | null; requestId: string | null }, voiceId: string, started: number, now: () => number): Promise<void> {
  remember(db, el, text, voiceId, started, r);
  let outcome: DeleteOutcome = 'error';
  try { outcome = await el.deleteHistory({ ...r, voiceId, since: started, now: now() }); } catch (e) { log('tts_delete_failed', { err: errCode(e) }); }
  noteOutcome(db, outcome, 'now', now());
  if (DONE.has(outcome)) consume(db, r);
  else {
    db.prepare('INSERT INTO tts_cleanup(history_item_id, request_id, voice_id, created_at, attempts, next_at) VALUES (?,?,?,?,0,?)')
      .run(r.historyItemId, r.requestId, voiceId, started, now() + 60_000);
  }
}

function ttsFailed(db: DB, e: unknown, voiceId: string, now: number): 'paid' | 'error' {
  const code = e instanceof SpeechError ? e.message : '';
  log('tts_failed', { err: errCode(e), code });
  if (code === 'tts_http_402') { kvSet(db, 'tts_last_fail', { code: 'paid', voiceId, at: now } satisfies LastFail, now); return 'paid'; }
  return 'error';
}

/** Speaks one server-made text: audio, or null (silent). Records the cost and deletes the history item. */
export async function speak(db: DB, el: ElevenLabs, text: string, now: () => number): Promise<Buffer | null> {
  if (silentReason(db, el, now())) return null;
  const s = getSettings(db);
  const t = text.trim().slice(0, MAX_SPOKEN_CHARS);
  if (!t) return null;
  const started = now();
  let r: Awaited<ReturnType<ElevenLabs['tts']>>;
  try { r = await el.tts(t, s); } catch (e) { ttsFailed(db, e, s.voiceId, now()); return null; }
  if (kvGet<LastFail | null>(db, 'tts_last_fail', null)) kvSet(db, 'tts_last_fail', null, now());
  recordUsage(db, { task: 'tts', model: `elevenlabs:${s.ttsModel}`, inputTokens: t.length, outputTokens: 0, costMicroEur: Math.round((t.length / 1000) * s.ttsEurPer1000 * 1e6) }, now());
  await afterSpoken(db, el, t, r, s.voiceId, started, now);
  return r.audio;
}

/** Before a voice is saved it says TEST_PHRASE once (deleted like any reply): ok, paid (402: needs a paid plan) or error. */
export async function testVoice(db: DB, el: ElevenLabs, voiceId: string, now: () => number): Promise<'ok' | 'paid' | 'error'> {
  const s = { ...getSettings(db), voiceId };
  const started = now();
  let r: Awaited<ReturnType<ElevenLabs['tts']>>;
  try { r = await el.tts(TEST_PHRASE, s); } catch (e) { return ttsFailed(db, e, voiceId, now()); }
  recordUsage(db, { task: 'tts', model: `elevenlabs:${s.ttsModel}`, inputTokens: TEST_PHRASE.length, outputTokens: 0, costMicroEur: Math.round((TEST_PHRASE.length / 1000) * s.ttsEurPer1000 * 1e6) }, now());
  await afterSpoken(db, el, TEST_PHRASE, r, voiceId, started, now);
  return 'ok';
}

/** an item matches a phrase of hers only if it was made from 5 s before to 2 min after she started saying it */
export const MATCH_BEFORE_MS = 5_000;
export const MATCH_AFTER_MS = 120_000;

/** Safety sweep: deletes her own items the queue missed. Each item needs its own unused phrase of hers (same voice, same
 *  text HMAC, made within [at − 5 s, at + 2 min]); the phrase is used up by the deletion, so N phrases remove at most N
 *  items, and an item of someone else made at another time never matches (review 1, F1). Source TTS, older than 2 min,
 *  not queued. */
export async function sweepHistory(db: DB, el: ElevenLabs, now: number): Promise<number> {
  if (!el.configured || !el.hashing) return 0;
  const queued = new Set<string>();
  for (const q of db.prepare('SELECT history_item_id, request_id FROM tts_cleanup').all() as { history_item_id: string | null; request_id: string | null }[]) {
    if (q.history_item_id) queued.add(q.history_item_id);
    if (q.request_id) queued.add(q.request_id);
  }
  // a phrase whose generation still waits in the queue belongs to the queue, not to the sweep
  const spoken = (db.prepare('SELECT id, hash, voice_id, at, request_id, history_item_id FROM tts_spoken WHERE at > ? ORDER BY at, id').all(now - SPOKEN_KEEP_MS) as { id: number; hash: string; voice_id: string; at: number; request_id: string | null; history_item_id: string | null }[])
    .filter((x) => !(x.request_id && queued.has(x.request_id)) && !(x.history_item_id && queued.has(x.history_item_id)));
  if (!spoken.length) return 0;
  const oldest = Math.min(...spoken.map((x) => x.at));
  const l = await el.listHistory({ date_after_unix: String(Math.floor((oldest - MATCH_BEFORE_MS) / 1000) - 1) }, 5);
  if ('status' in l) {
    if (l.status === 401 || l.status === 403) noteOutcome(db, 'denied', 'sweep', now); else log('tts_sweep_failed', { status: l.status });
    return 0;
  }
  const used = new Set<number>();
  const items = l.items.filter((h) => h.source === 'TTS' && !!h.voice_id && typeof h.text === 'string' && typeof h.date_unix === 'number')
    .sort((a, b) => a.date_unix! - b.date_unix!);
  let n = 0;
  for (const h of items) {
    const madeAt = h.date_unix! * 1000;
    if (now - madeAt <= SWEEP_MIN_AGE_MS) continue;
    if (queued.has(h.history_item_id) || (h.request_id && queued.has(h.request_id))) continue;
    const hash = el.hash(h.text!);
    // the nearest unused phrase of hers in the window; none → not hers
    let best: (typeof spoken)[number] | null = null;
    for (const x of spoken) {
      if (used.has(x.id) || x.voice_id !== h.voice_id || x.hash !== hash) continue;
      if (madeAt < x.at - MATCH_BEFORE_MS || madeAt > x.at + MATCH_AFTER_MS) continue;
      if (!best || Math.abs(madeAt - x.at) < Math.abs(madeAt - best.at)) best = x;
    }
    if (!best) continue;
    used.add(best.id);
    let st = 0;
    try { st = await el.deleteItem(h.history_item_id); } catch { st = 0; }
    const outcome: DeleteOutcome = st >= 200 && st < 300 ? 'deleted' : st === 401 || st === 403 ? 'denied' : 'error';
    noteOutcome(db, outcome, 'sweep', now);
    if (outcome === 'deleted') { db.prepare('DELETE FROM tts_spoken WHERE id = ?').run(best.id); n++; }
  }
  return n;
}

/** Worker: retries the deletions that failed (gives up after 24 attempts, logged without content), forgets HMACs at 24 h,
 *  and sweeps at most every 5 minutes while there is something of hers to look for. */
export async function cleanupPass(db: DB, el: ElevenLabs, now: number): Promise<number> {
  if (!el.configured) return 0;
  const rows = db.prepare('SELECT * FROM tts_cleanup WHERE next_at <= ? ORDER BY id LIMIT 20').all(now) as { id: number; history_item_id: string | null; request_id: string | null; voice_id: string | null; created_at: number; attempts: number }[];
  let done = 0;
  for (const x of rows) {
    let outcome: DeleteOutcome = 'error';
    try { outcome = await el.deleteHistory({ historyItemId: x.history_item_id, requestId: x.request_id, voiceId: x.voice_id, since: x.created_at, now }); } catch { outcome = 'error'; }
    noteOutcome(db, outcome, 'retry', now);
    if (DONE.has(outcome)) { db.prepare('DELETE FROM tts_cleanup WHERE id = ?').run(x.id); consume(db, { historyItemId: x.history_item_id, requestId: x.request_id }); done++; continue; }
    const attempts = x.attempts + 1;
    if (attempts >= CLEANUP_MAX_ATTEMPTS) { db.prepare('DELETE FROM tts_cleanup WHERE id = ?').run(x.id); log('tts_cleanup_gave_up', { id: x.id }); continue; }
    db.prepare('UPDATE tts_cleanup SET attempts = ?, next_at = ? WHERE id = ?').run(attempts, now + Math.min(2 ** attempts * 60_000, 6 * 3600_000), x.id);
  }
  db.prepare('DELETE FROM tts_spoken WHERE at <= ?').run(now - SPOKEN_KEEP_MS);
  if (now - kvGet<number>(db, 'tts_sweep_at', 0) >= SWEEP_EVERY_MS && db.prepare('SELECT 1 FROM tts_spoken LIMIT 1').get()) {
    kvSet(db, 'tts_sweep_at', now, now);
    try { done += await sweepHistory(db, el, now); } catch (e) { log('tts_sweep_failed', { err: errCode(e) }); }
  }
  return done;
}

export function saveCandidates(db: DB, list: VoiceCandidate[], now: number): void { kvSet(db, 'voice_candidates', list, now); }

// ---------- fake ElevenLabs server (tests and fakes mode): never contacts the internet
export interface FakeHistoryItem { history_item_id: string; request_id: string; voice_id: string; text: string; date_unix: number; source: string }
export interface FakeElevenState {
  requests: { method: string; path: string; key: string | null; body: string }[];
  history: FakeHistoryItem[];
  /** generated but not listed yet: GET does not show them and DELETE answers 404 (production 2026-12-18) until settle() */
  pending: FakeHistoryItem[];
  failTts: boolean; failDelete: number; noHistoryHeader: boolean;
  /** new items wait in pending */
  lagging: boolean;
  /** the history-item-id header names no real item */
  wrongHeaderId: boolean;
  /** forces this status on every /v1/history call (401/403: key without history permission, 503: down); 0 = normal */
  historyStatus: number;
  /** free plan: speech with a library voice added to the account (ids «acct…») answers 402 */
  freePlan: boolean;
  /** the clock for date_unix (ms); null = the app's clock */
  nowMs: number | null;
  premade: { name: string; description: string; voice_id: string; preview_url: string; category: string; labels: Record<string, string> }[];
  voices: { name: string; description: string; public_owner_id: string; voice_id: string; preview_url: string }[];
  /** the pending items appear in history */
  settle: () => void;
}
/** a few bytes that start like an mp3 file */
export const FAKE_MP3 = Buffer.from('ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0000fake-abelinha-voice', 'latin1');
export const FAKE_PREMADE = [
  { name: 'Jessica', description: 'Грайливий, яскравий', voice_id: 'premadejessica', preview_url: 'https://storage.googleapis.com/eleven-public-prod/premade1.mp3', category: 'premade', labels: { gender: 'female' } },
  { name: 'Roger', description: 'Спокійний', voice_id: 'premaderoger', preview_url: '', category: 'premade', labels: { gender: 'male' } },
];
export function fakeEleven(clock: () => number = Date.now): { fetch: typeof fetch; state: FakeElevenState } {
  const state: FakeElevenState = {
    requests: [], history: [], pending: [], failTts: false, failDelete: 0, noHistoryHeader: false, lagging: false, wrongHeaderId: false, historyStatus: 0, freePlan: false, nowMs: null,
    premade: [],
    voices: [
      { name: 'Олена', description: 'Теплий жіночий голос', public_owner_id: 'owner1', voice_id: 'libvoice1', preview_url: 'https://storage.googleapis.com/eleven-public-prod/preview1.mp3' },
      { name: 'Софія', description: 'Спокійний, молодий', public_owner_id: 'owner2', voice_id: 'libvoice2', preview_url: 'https://storage.googleapis.com/eleven-public-prod/preview2.mp3' },
      { name: 'Марія', description: 'Жвавий', public_owner_id: 'owner3', voice_id: 'libvoice3', preview_url: '' },
    ],
    settle: () => { state.history.push(...state.pending); state.pending = []; },
  };
  let n = 0;
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const h = new Headers(init?.headers);
    const method = init?.method ?? 'GET';
    const bodyText = typeof init?.body === 'string' ? init.body : '';
    state.requests.push({ method, path: url.pathname + url.search, key: h.get('xi-api-key'), body: bodyText });
    if (url.hostname === 'storage.googleapis.com') return new Response(new Uint8Array(FAKE_MP3), { headers: { 'content-type': 'audio/mpeg' } });
    if (method === 'POST' && url.pathname.startsWith('/v1/text-to-speech/')) {
      if (state.failTts) return new Response('{}', { status: 500 });
      const voice = decodeURIComponent(url.pathname.split('/').pop() ?? '');
      if (state.freePlan && voice.startsWith('acct')) return Response.json({ detail: { status: 'payment_required' } }, { status: 402 });
      n++;
      const item: FakeHistoryItem = { history_item_id: `hist${n}`, request_id: `req${n}`, voice_id: voice, text: String((JSON.parse(bodyText || '{}') as { text?: string }).text ?? ''), date_unix: Math.floor((state.nowMs ?? clock()) / 1000), source: 'TTS' };
      (state.lagging ? state.pending : state.history).push(item);
      const headers: Record<string, string> = { 'content-type': 'audio/mpeg', 'request-id': item.request_id };
      if (!state.noHistoryHeader) headers['history-item-id'] = state.wrongHeaderId ? `other${n}` : item.history_item_id;
      return new Response(new Uint8Array(FAKE_MP3), { headers });
    }
    if (url.pathname.startsWith('/v1/history') && state.historyStatus) return new Response('{}', { status: state.historyStatus });
    if (method === 'GET' && url.pathname === '/v1/history') {
      const p = url.searchParams;
      const after = Number(p.get('date_after_unix') ?? '-Infinity');
      let list = state.history.filter((x) => (!p.get('voice_id') || x.voice_id === p.get('voice_id')) && (!p.get('source') || x.source === p.get('source')) && x.date_unix >= after);
      const start = p.get('start_after_history_item_id');
      if (start) { const i = list.findIndex((x) => x.history_item_id === start); list = i >= 0 ? list.slice(i + 1) : []; }
      const size = Math.min(Number(p.get('page_size') ?? 100), 1000);
      const page = list.slice(0, size);
      return Response.json({ history: page, has_more: list.length > size, last_history_item_id: page.at(-1)?.history_item_id ?? null });
    }
    if (method === 'DELETE' && url.pathname.startsWith('/v1/history/')) {
      if (state.failDelete > 0) { state.failDelete--; return new Response('{}', { status: 503 }); }
      const id = decodeURIComponent(url.pathname.split('/').pop() ?? '');
      const had = state.history.length; state.history = state.history.filter((x) => x.history_item_id !== id);
      return had === state.history.length ? new Response('{}', { status: 404 }) : Response.json({ status: 'ok' });
    }
    if (method === 'GET' && url.pathname === '/v2/voices') return Response.json({ voices: url.searchParams.get('category') === 'premade' ? state.premade : [], has_more: false });
    if (method === 'GET' && url.pathname === '/v1/shared-voices') return Response.json({ voices: state.voices, has_more: false });
    if (method === 'POST' && url.pathname.startsWith('/v1/voices/add/')) return Response.json({ voice_id: `acct${url.pathname.split('/').pop()}` });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  return { fetch: f, state };
}
