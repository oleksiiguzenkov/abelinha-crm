// Абелінья's endpoints. Same guards as the chat dictation (session, CSRF Origin check, no-store, 25 MB upload, sniffed audio) plus a
// per-session rate limit. Answers are JSON for the panel script; audio and words are never stored or logged (plan C3).
import type { FastifyInstance } from 'fastify';
import { type Ctx, body, see, type Req, type Rep } from '../app.ts';
import { readUpload } from '../upload.ts';
import { sniff, MIME, AUDIO } from '../security.ts';
import { MAX_VOICE_BYTES } from './chats.ts';
import { getSettings, saveSettings } from '../../domain/settings.ts';
import { kvGet } from '../../domain/kv.ts';
import { localDate } from '../../lib/time.ts';
import { log, errCode } from '../../lib/log.ts';
import { voiceTurn, voiceConfirm, pick, AiDown, SAY, type VoiceDeps, type Out } from '../../voice/engine.ts';
import { newId, type Dialogue } from '../../voice/dialogue.ts';
import { speak, silentReason, saveCandidates, testVoice, type VoiceCandidate } from '../../voice/speech.ts';
import type { Act } from '../../voice/flow.ts';

const MAX_TEXT = 1000;
const MAX_SAID = 30;

export function registerVoice(app: FastifyInstance, ctx: Ctx, v: VoiceDeps) {
  const { db } = ctx;
  const act = (): Act => {
    const now = ctx.now();
    return { db, now, today: localDate(now), settings: getSettings(db), ai: ctx.ai, secretKey: ctx.secretKey, lidlPlus: ctx.lidlPlus, mediaDir: ctx.paths.mediaDir, onQueued: ctx.onQueued };
  };
  const owner = (req: Req) => req.session!.idHash;
  const json = (reply: Rep, status: number, x: unknown) => reply.code(status).header('Cache-Control', 'no-store').type('application/json; charset=utf-8').send(x);
  /** her words for this turn are kept (in memory) so /voice/say can speak them; the browser never sends the text */
  const answer = (reply: Rep, status: number, dlg: Dialogue | null, out: Out, heard = '') => {
    let turn = '';
    if (dlg) {
      turn = newId(); dlg.said.set(turn, out.say);
      while (dlg.said.size > MAX_SAID) dlg.said.delete(dlg.said.keys().next().value!);
    }
    return json(reply, status, { dialog: dlg?.id ?? '', turn, heard, ...out, speak: !!dlg && !silentReason(db, v.eleven, ctx.now()) });
  };
  const limited = (req: Req, reply: Rep, kind: 'turn' | 'say') => {
    if (v.store.hit(owner(req), kind, ctx.now())) return false;
    log('voice_rate_limited', { kind });
    void json(reply, 429, { say: SAY.busy, listen: false, error: 'rate' });
    return true;
  };
  /** the caller's dialogue: an unknown id (or another session's) starts a new one; an idle one says it ended */
  const dialogue = (req: Req, id: string | undefined): Dialogue | 'expired' => {
    if (id && /^[0-9a-f]{32}$/.test(id)) {
      const d = v.store.get(id, owner(req), ctx.now());
      if (d === 'expired') return 'expired';
      if (d && !d.closed) return d;
    }
    return v.store.open(owner(req), ctx.now());
  };
  const failed = (reply: Rep, e: unknown) => {
    if (e instanceof AiDown) { log('voice_ai_down', {}); return json(reply, 503, { say: SAY.aiDown, listen: false, error: 'ai' }); }
    log('voice_failed', { err: errCode(e) });
    return json(reply, 500, { say: 'Щось пішло не так — спробуйте ще раз.', listen: false, error: 'internal' });
  };

  app.post('/voice/turn', async (req, reply) => {
    if (limited(req, reply, 'turn')) return reply;
    let text: string; let id: string | undefined;
    if (req.isMultipart()) {
      const up = await readUpload(req, MAX_VOICE_BYTES);
      if ('error' in up) return json(reply, up.error, { say: up.error === 413 ? 'Запис задовгий — до 25 МБ.' : 'Не вдалося прочитати запис.', listen: false, error: 'upload' });
      const kind = sniff(up.buf);
      if (!up.buf.length || !kind || !AUDIO.includes(kind)) return json(reply, 415, { say: 'Це не схоже на аудіо.', listen: false, error: 'type' });
      id = up.fields.dialog;
      const d = dialogue(req, id);
      if (d === 'expired') return answer(reply, 410, null, { say: SAY.expired, listen: false, closed: true });
      try { text = await v.brain.transcribe(up.buf, MIME[kind]); } catch (e) { return failed(reply, new AiDown(errCode(e))); }
      try { return answer(reply, 200, d, await voiceTurn(v, act(), d, text), text); } catch (e) { return failed(reply, e); }
    }
    const b = body(req);
    text = typeof b.text === 'string' ? b.text : '';
    if (text.length > MAX_TEXT) return json(reply, 400, { say: 'Задовго — скажіть коротше.', listen: false, error: 'long' });
    const d = dialogue(req, b.dialog);
    if (d === 'expired') return answer(reply, 410, null, { say: SAY.expired, listen: false, closed: true });
    try { return answer(reply, 200, d, await voiceTurn(v, act(), d, text), text); } catch (e) { return failed(reply, e); }
  });

  app.post('/voice/choose', async (req, reply) => {
    if (limited(req, reply, 'turn')) return reply;
    const b = body(req);
    const d = b.dialog && /^[0-9a-f]{32}$/.test(b.dialog) ? v.store.get(b.dialog, owner(req), ctx.now()) : null;
    if (d === 'expired') return answer(reply, 410, null, { say: SAY.expired, listen: false, closed: true });
    if (!d || d.closed) return json(reply, 404, { say: SAY.unknownCard, listen: false, error: 'dialog' });
    const id = Number(b.id);
    if (!Number.isSafeInteger(id) || id <= 0) return json(reply, 400, { say: SAY.noChoice, listen: false, error: 'choice' });
    try { return answer(reply, 200, d, await pick(v, act(), d, id)); } catch (e) { return failed(reply, e); }
  });

  app.post('/voice/confirm', async (req, reply) => {
    if (limited(req, reply, 'turn')) return reply;
    const token = body(req).token ?? '';
    if (!/^[0-9a-f]{32}$/.test(token)) return json(reply, 404, { say: SAY.unknownCard, listen: false, error: 'token' });
    try {
      const r = await voiceConfirm(v, act(), owner(req), token);
      return answer(reply, r.status, r.dlg, r.out);
    } catch (e) { return failed(reply, e); }
  });

  app.post('/voice/cancel', async (req, reply) => {
    const b = body(req);
    const d = b.dialog && /^[0-9a-f]{32}$/.test(b.dialog) ? v.store.get(b.dialog, owner(req), ctx.now()) : null;
    if (d && d !== 'expired') v.store.close(d);
    return json(reply, 200, { say: SAY.cancelled, listen: false, closed: true, speak: false });
  });

  // her voice: only a reply of the caller's own dialogue, by turn id (A38)
  app.post('/voice/say', async (req, reply) => {
    if (limited(req, reply, 'say')) return reply;
    const b = body(req);
    const d = b.dialog && /^[0-9a-f]{32}$/.test(b.dialog) ? v.store.get(b.dialog, owner(req), ctx.now()) : null;
    const text = d && d !== 'expired' && /^[0-9a-f]{32}$/.test(b.turn ?? '') ? d.said.get(b.turn) : undefined;
    if (!text) return json(reply, 404, { error: 'turn' });
    const audio = await speak(db, v.eleven, text, ctx.now);
    if (!audio) return reply.code(204).header('Cache-Control', 'no-store').send();
    return reply.code(200).header('Cache-Control', 'no-store').type('audio/mpeg').send(audio);
  });

  // ---- Налаштування → «Голос Абеліньї» (A43)
  app.post('/more/voice/voices', async (_req, reply) => {
    try {
      const list = await v.eleven.candidates();
      saveCandidates(db, list, ctx.now());
      return see(reply, `/more/settings?t=${list.length ? 'saved' : 'voice_none'}#voice`);
    } catch (e) { log('voice_list_failed', { err: errCode(e) }); return see(reply, '/more/settings?t=voice_failed#voice'); }
  });
  app.post('/more/voice/pick', async (req, reply) => {
    // only a plain index of the shown list (review 1, F3: '' or an array must not pick the first voice)
    const raw = body(req).pick;
    if (typeof raw !== 'string' || !/^\d{1,2}$/.test(raw)) return reply.code(400).header('Cache-Control', 'no-store').type('text/plain; charset=utf-8').send('Bad request');
    const c = kvGet<VoiceCandidate[]>(db, 'voice_candidates', [])[Number(raw)];
    if (!c) return see(reply, '/more/settings#voice');
    try {
      // a premade voice is already in every account; a library one is added first. Either way it is saved only after it
      // spoke a short test phrase: on the free plan a library voice answers 402 and is not saved (spec 2026-12-18 follow-ups)
      const id = c.kind === 'premade' ? c.voiceId : await v.eleven.addVoice(c);
      const t = await testVoice(db, v.eleven, id, ctx.now);
      if (t === 'paid') { log('voice_pick_paid', {}); return see(reply, '/more/settings?t=voice_paid#voice'); }
      if (t !== 'ok') { log('voice_pick_failed', { err: 'test' }); return see(reply, '/more/settings?t=voice_failed#voice'); }
      saveSettings(db, { voiceId: id, voiceName: c.name, voiceSource: c.voiceId });
      return see(reply, '/more/settings?t=voice_picked#voice');
    } catch (e) { log('voice_pick_failed', { err: errCode(e) }); return see(reply, '/more/settings?t=voice_failed#voice'); }
  });
  app.post('/more/voice/sample', async (req, reply) => {
    const c = kvGet<VoiceCandidate[]>(db, 'voice_candidates', [])[Number(body(req).i)];
    if (!c?.previewUrl) return json(reply, 404, { error: 'sample' });
    try { return reply.code(200).header('Cache-Control', 'no-store').type('audio/mpeg').send(await v.eleven.preview(c.previewUrl)); }
    catch (e) { log('voice_sample_failed', { err: errCode(e) }); return json(reply, 502, { error: 'sample' }); }
  });
  void getSettings;
}
