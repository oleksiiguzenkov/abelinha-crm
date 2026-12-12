// In-process fake of the Jev System One endpoint (tests and fakes mode). It answers like the real server
// (auth, request validation → 422, 429/529 with retry-after, delays) and scores the state with keywords.
// Nothing ever leaves the process.
import { JEV_URL } from './jev.ts';

export interface FakeJevState {
  key: string;
  requests: { auth: string | null; body: any }[];
  /** scripted answers, consumed in order; when empty the keyword scorer answers */
  script: ({ status: number; retryAfter?: string; delayMs?: number; body?: unknown } | { scores: { agreed: number; change_or_paid: number }; delayMs?: number })[];
  /** fixed scores instead of keywords (still overridden by script) */
  fixed: { agreed: number; change_or_paid: number } | null;
}

const AGREED = /\b(combinado|ok|okay|sure|deal|claro|fica|домовились|домовилися|добре|так|згода|чудово)\b/i;
const CHANGE = /\b(paguei|pago|transferi|paid|оплатила|оплатив|переказала|mudar|change|instead|em vez|змінити|замість|перенести)\b/i;

export function keywordScores(state: string): { agreed: number; change_or_paid: number } {
  const lines = state.split('\n');
  const ours = lines.filter((l) => /\] ми:/.test(l)).join('\n');
  const theirs = lines.filter((l) => /\] клієнт:/.test(l)).join('\n');
  return { agreed: AGREED.test(ours) ? 0.9 : 0.1, change_or_paid: CHANGE.test(theirs) ? 0.88 : 0.08 };
}

export function fakeJev(key = 'ts-fake-key-0123456789'): { state: FakeJevState; fetch: typeof fetch } {
  const state: FakeJevState = { key, requests: [], script: [], fixed: null };
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const wait = (ms: number, signal?: AbortSignal | null) => new Promise<void>((res, rej) => {
    if (!ms) return res();
    const t = setTimeout(res, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); rej(Object.assign(new Error('aborted'), { name: 'TimeoutError' })); });
  });
  const f = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    if (url !== JEV_URL) throw new TypeError(`fake Jev: unexpected host ${url}`);
    const auth = new Headers(init?.headers).get('authorization');
    let body: any = null;
    try { body = JSON.parse(String(init?.body ?? '')); } catch { body = null; }
    state.requests.push({ auth, body });
    const step = state.script.shift();
    if (step?.delayMs) await wait(step.delayMs, init?.signal);
    if (auth !== `Bearer ${state.key}`) return json(401, { detail: 'Invalid API key' });
    if (step && 'status' in step) return json(step.status, step.body ?? { detail: 'scripted' }, step.retryAfter ? { 'retry-after': step.retryAfter } : {});
    if (!body || typeof body.model !== 'string' || body.state === undefined || !body.questions || !Object.keys(body.questions).length) {
      return json(422, { detail: [{ loc: ['body'], msg: 'Field required', type: 'missing', input: body, ctx: {} }] });
    }
    const st = typeof body.state === 'string' ? body.state : JSON.stringify(body.state);
    const sc = step && 'scores' in step ? step.scores : state.fixed ?? keywordScores(st);
    const answers: Record<string, unknown> = {};
    for (const [name, q] of Object.entries(body.questions as Record<string, { type: string }>)) {
      if (q.type !== 'noul') return json(422, { detail: [{ loc: ['body', 'questions', name, 'type'], msg: 'unsupported in fake', type: 'value_error', input: q, ctx: {} }] });
      answers[name] = { type: 'noul', noul: name === 'agreed' ? sc.agreed : name === 'change_or_paid' ? sc.change_or_paid : 0.97 };
    }
    return json(200, { model: 'jev-1.14.0', answers, usage: { input_tokens: Math.ceil(st.length / 4) + 60, output_tokens: 4 } });
  };
  return { state, fetch: f as typeof fetch };
}
