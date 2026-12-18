// Абелінья's voice: ElevenLabs text-to-speech, server side only (the key never reaches the browser).
// REST shapes read 2026-12-18: POST /v1/text-to-speech/{voice_id} (xi-api-key, output_format, enable_logging),
// GET /v1/history, DELETE /v1/history/{history_item_id}, GET /v1/shared-voices, POST /v1/voices/add/{public_user_id}/{voice_id}
// (elevenlabs.io/docs/api-reference/...). Nothing is stored: the audio goes to the browser once, the history item is deleted
// right after (spec decision 15); only its id waits in tts_cleanup when the deletion failed.
import type { DB } from '../db/index.ts';
import { getSettings, type Settings } from '../domain/settings.ts';
import { recordUsage, budgetState } from '../ai/budget.ts';
import { kvSet } from '../domain/kv.ts';
import { log, errCode } from '../lib/log.ts';

export const TTS_MODELS: Record<Settings['ttsModel'], string> = {
  eleven_multilingual_v2: 'Multilingual v2 (рівний, природний)',
  eleven_flash_v2_5: 'Flash v2.5 (швидший, удвічі дешевший)',
  eleven_v3: 'v3 (найвиразніший)',
};
export interface VoiceCandidate { name: string; description: string; publicOwnerId: string; voiceId: string; previewUrl: string }
export const MAX_SPOKEN_CHARS = 1200;
export const CLEANUP_MAX_ATTEMPTS = 24;

export class SpeechError extends Error { name = 'SpeechError'; }

export class ElevenLabs {
  constructor(private db: DB, private key: string | null, private base: string, private now: () => number, private fetchFn: typeof fetch = fetch) {}
  get configured(): boolean { return !!this.key; }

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

  /** Deletes one generation from the account history; finds it by request id when the id was not returned. */
  async deleteHistory(x: { historyItemId: string | null; requestId: string | null; voiceId: string | null; since: number }): Promise<boolean> {
    let id = x.historyItemId;
    if (!id && x.requestId) {
      const q = new URLSearchParams({ page_size: '50', date_after_unix: String(Math.floor(x.since / 1000) - 120), source: 'TTS' });
      if (x.voiceId) q.set('voice_id', x.voiceId);
      const r = await this.call(`/v1/history?${q}`);
      if (!r.ok) return false;
      const j = (await r.json()) as { history?: { history_item_id: string; request_id?: string }[] };
      id = j.history?.find((h) => h.request_id === x.requestId)?.history_item_id ?? null;
    }
    if (!id) return false;
    const d = await this.call(`/v1/history/${encodeURIComponent(id)}`, { method: 'DELETE' });
    return d.ok || d.status === 404;
  }

  /** Up to 3 Ukrainian female voices from the library, most used first (DR6). */
  async candidates(): Promise<VoiceCandidate[]> {
    const q = new URLSearchParams({ language: 'uk', gender: 'female', sort: 'usage_character_count_1y', page_size: '3' });
    const r = await this.call(`/v1/shared-voices?${q}`);
    if (!r.ok) throw new SpeechError(`voices_http_${r.status}`);
    const j = (await r.json()) as { voices?: { name?: string; description?: string | null; public_owner_id?: string; voice_id?: string; preview_url?: string | null }[] };
    return (j.voices ?? []).filter((v) => v.voice_id && v.public_owner_id && /^[A-Za-z0-9]{1,40}$/.test(v.voice_id) && /^[A-Za-z0-9]{1,80}$/.test(v.public_owner_id)).slice(0, 3)
      .map((v) => ({ name: String(v.name ?? 'Голос').slice(0, 60), description: String(v.description ?? '').slice(0, 160), publicOwnerId: v.public_owner_id!, voiceId: v.voice_id!, previewUrl: String(v.preview_url ?? '') }));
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

/** Speaks one server-made text: audio, or null (silent). Records the cost and deletes the history item. */
export async function speak(db: DB, el: ElevenLabs, text: string, now: () => number): Promise<Buffer | null> {
  if (silentReason(db, el, now())) return null;
  const s = getSettings(db);
  const t = text.trim().slice(0, MAX_SPOKEN_CHARS);
  if (!t) return null;
  const started = now();
  let r: Awaited<ReturnType<ElevenLabs['tts']>>;
  try { r = await el.tts(t, s); } catch (e) { log('tts_failed', { err: errCode(e), code: e instanceof SpeechError ? e.message : '' }); return null; }
  recordUsage(db, { task: 'tts', model: `elevenlabs:${s.ttsModel}`, inputTokens: t.length, outputTokens: 0, costMicroEur: Math.round((t.length / 1000) * s.ttsEurPer1000 * 1e6) }, now());
  let deleted = false;
  try { deleted = await el.deleteHistory({ ...r, voiceId: s.voiceId, since: started }); } catch (e) { log('tts_delete_failed', { err: errCode(e) }); }
  if (!deleted) {
    db.prepare('INSERT INTO tts_cleanup(history_item_id, request_id, voice_id, created_at, attempts, next_at) VALUES (?,?,?,?,0,?)')
      .run(r.historyItemId, r.requestId, s.voiceId, started, now() + 60_000);
  }
  return r.audio;
}

/** Worker: retries the deletions that failed; gives up after 24 attempts (logged, no content). */
export async function cleanupPass(db: DB, el: ElevenLabs, now: number): Promise<number> {
  if (!el.configured) return 0;
  const rows = db.prepare('SELECT * FROM tts_cleanup WHERE next_at <= ? ORDER BY id LIMIT 20').all(now) as { id: number; history_item_id: string | null; request_id: string | null; voice_id: string | null; created_at: number; attempts: number }[];
  let done = 0;
  for (const x of rows) {
    let ok = false;
    try { ok = await el.deleteHistory({ historyItemId: x.history_item_id, requestId: x.request_id, voiceId: x.voice_id, since: x.created_at }); } catch { ok = false; }
    if (ok) { db.prepare('DELETE FROM tts_cleanup WHERE id = ?').run(x.id); done++; continue; }
    const attempts = x.attempts + 1;
    if (attempts >= CLEANUP_MAX_ATTEMPTS) { db.prepare('DELETE FROM tts_cleanup WHERE id = ?').run(x.id); log('tts_cleanup_gave_up', { id: x.id }); continue; }
    db.prepare('UPDATE tts_cleanup SET attempts = ?, next_at = ? WHERE id = ?').run(attempts, now + Math.min(2 ** attempts * 60_000, 6 * 3600_000), x.id);
  }
  return done;
}

export function saveCandidates(db: DB, list: VoiceCandidate[], now: number): void { kvSet(db, 'voice_candidates', list, now); }

// ---------- fake ElevenLabs server (tests and fakes mode): never contacts the internet
export interface FakeElevenState {
  requests: { method: string; path: string; key: string | null; body: string }[];
  history: { history_item_id: string; request_id: string; voice_id: string }[];
  failTts: boolean; failDelete: number; noHistoryHeader: boolean;
  voices: { name: string; description: string; public_owner_id: string; voice_id: string; preview_url: string }[];
}
/** a few bytes that start like an mp3 file */
export const FAKE_MP3 = Buffer.from('ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0000fake-abelinha-voice', 'latin1');
export function fakeEleven(): { fetch: typeof fetch; state: FakeElevenState } {
  const state: FakeElevenState = {
    requests: [], history: [], failTts: false, failDelete: 0, noHistoryHeader: false,
    voices: [
      { name: 'Олена', description: 'Теплий жіночий голос', public_owner_id: 'owner1', voice_id: 'libvoice1', preview_url: 'https://storage.googleapis.com/eleven-public-prod/preview1.mp3' },
      { name: 'Софія', description: 'Спокійний, молодий', public_owner_id: 'owner2', voice_id: 'libvoice2', preview_url: 'https://storage.googleapis.com/eleven-public-prod/preview2.mp3' },
      { name: 'Марія', description: 'Жвавий', public_owner_id: 'owner3', voice_id: 'libvoice3', preview_url: '' },
    ],
  };
  let n = 0;
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const h = new Headers(init?.headers);
    const method = init?.method ?? 'GET';
    state.requests.push({ method, path: url.pathname + url.search, key: h.get('xi-api-key'), body: typeof init?.body === 'string' ? init.body : '' });
    if (url.hostname === 'storage.googleapis.com') return new Response(new Uint8Array(FAKE_MP3), { headers: { 'content-type': 'audio/mpeg' } });
    if (method === 'POST' && url.pathname.startsWith('/v1/text-to-speech/')) {
      if (state.failTts) return new Response('{}', { status: 500 });
      n++; const item = { history_item_id: `hist${n}`, request_id: `req${n}`, voice_id: url.pathname.split('/').pop() ?? '' };
      state.history.push(item);
      const headers: Record<string, string> = { 'content-type': 'audio/mpeg', 'request-id': item.request_id };
      if (!state.noHistoryHeader) headers['history-item-id'] = item.history_item_id;
      return new Response(new Uint8Array(FAKE_MP3), { headers });
    }
    if (method === 'GET' && url.pathname === '/v1/history') return Response.json({ history: state.history, has_more: false });
    if (method === 'DELETE' && url.pathname.startsWith('/v1/history/')) {
      if (state.failDelete > 0) { state.failDelete--; return new Response('{}', { status: 503 }); }
      const id = decodeURIComponent(url.pathname.split('/').pop() ?? '');
      const had = state.history.length; state.history = state.history.filter((x) => x.history_item_id !== id);
      return had === state.history.length ? new Response('{}', { status: 404 }) : Response.json({ status: 'ok' });
    }
    if (method === 'GET' && url.pathname === '/v1/shared-voices') return Response.json({ voices: state.voices, has_more: false });
    if (method === 'POST' && url.pathname.startsWith('/v1/voices/add/')) return Response.json({ voice_id: `acct${url.pathname.split('/').pop()}` });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  return { fetch: f, state };
}
