// Reply drafting (A42, A43): drafts only. Sending is a separate POST by the owner (outbox).
import type { DB } from '../db/index.ts';
import { latestClientLines, type AiClient, type ChatLine } from '../ai/client.ts';
import { chatById, chatMessages } from './sync.ts';
import { DomainError } from './catalog.ts';
import { localDate, localTime, addDays, weekday } from '../lib/time.ts';
import { listCakes } from './catalog.ts';
import { getSettings } from './settings.ts';
import { eur } from '../lib/money.ts';
import { kg } from '../lib/money.ts';
import { detectLang } from '../lib/lang.ts';
import { chatLangFromMessages } from './clients.ts';

export const LANGS: Record<string, string> = { pt: 'Português', en: 'English', es: 'Español', fr: 'Français', uk: 'Українська', ru: 'Русский', de: 'Deutsch', it: 'Italiano' };

export { detectLang } from '../lib/lang.ts';

export function clientLang(db: DB, chatId: number): string {
  const chat = chatById(db, chatId);
  if (chat?.lang) return chat.lang;
  const ins = chatMessages(db, chatId, 30).filter((m) => m.direction === 'in' && m.text.trim().length > 3);
  return ins.length ? detectLang(ins.map((m) => m.text).join(' ')) : 'pt';
}

function guardChat(db: DB, chatId: number) {
  const chat = chatById(db, chatId);
  if (!chat || chat.erased) throw new DomainError('chat_missing', 'Чат недоступний', 404);
  if (chat.hidden) throw new DomainError('chat_hidden', 'Прихований чат не надсилається в ШІ', 409);
  return chat;
}

/** Chat lines for the reply and translate prompts (latest 30, deleted left out, voice transcripts kept). */
function chatLines(db: DB, chatId: number): ChatLine[] {
  return chatMessages(db, chatId, 30).filter((m) => !m.deleted_at).map((m) => ({ dir: m.direction, text: m.text + (m.transcript ? ` [${m.transcript}]` : ''), at: `${localDate(m.sent_at)} ${localTime(m.sent_at)}` }));
}

/** A two-letter code picked by the owner, else 'auto' (the language of the client's latest messages, spec 2026-12-12 §1). */
export function replyLangChoice(v: string | undefined): string {
  return v && /^[a-z]{2}$/.test(v) ? v : 'auto';
}

/** Local guess of the client's latest language, for the «авто» hint before any draft (no AI). */
export function latestClientLang(db: DB, chatId: number): string | null {
  // the detected language of the latest incoming message first (spec 2026-12-18), the local guess only before that
  const known = chatLangFromMessages(db, chatId);
  if (known) return known;
  const t = latestClientLines(chatLines(db, chatId)).map((l) => l.text).join(' ').trim();
  return t ? detectLang(t) : null;
}

export async function draftReply(db: DB, ai: AiClient, chatId: number, o: { lang?: string; tone?: 'normal' | 'warmer' | 'shorter'; variant?: number; intent?: string; now?: number }) {
  // the owner pressing the button is the consent for this one chat; the background pipeline still skips it (A34)
  const chat = guardChat(db, chatId);
  const choice = replyLangChoice(o.lang);
  const order = db.prepare("SELECT * FROM orders WHERE chat_id = ? AND status != 'cancelled' ORDER BY id DESC LIMIT 1").get(chatId) as any;
  const r = await ai.reply({
    shop: shopFacts(db, o.now ?? Date.now()),
    lines: chatLines(db, chatId), lang: choice, tone: o.tone ?? 'normal', variant: o.variant ?? 1, clientName: chat.title,
    orderSummary: order ? `${order.cake_name} ${order.unit === 'kg' ? kg(order.weight_g) : order.qty + ' шт'}, ${order.due_date}` : null,
    intent: o.intent?.slice(0, 1000),
  });
  const lang = choice !== 'auto' ? choice : /^[a-z]{2}$/.test(r.lang) ? r.lang : latestClientLang(db, chatId) ?? 'pt';
  return { text: r.text, uk: r.translationUk, lang, auto: choice === 'auto' };
}

const WD = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
/** The menu, prices and the booked load per day: what a useful answer needs (owner 2026-12-14). No client data. */
export function shopFacts(db: DB, now: number) {
  const today = localDate(now);
  const s = getSettings(db);
  const ordered = new Map((db.prepare("SELECT cake_id AS id, COUNT(*) AS n FROM orders WHERE status != 'cancelled' AND cake_id IS NOT NULL GROUP BY cake_id").all() as { id: number; n: number }[]).map((r) => [r.id, r.n]));
  const menu = listCakes(db).sort((a, b) => (ordered.get(b.id) ?? 0) - (ordered.get(a.id) ?? 0)).map((c) => `${c.name_pt || c.name} — ${eur(c.price_cents)}${c.unit === 'kg' ? '/kg' : '/un'}`);
  const booked = (db.prepare(`SELECT due_date AS d, SUM(CASE WHEN unit = 'kg' THEN COALESCE(weight_g, 0) ELSE 0 END) AS g, COUNT(*) AS n FROM orders
    WHERE status NOT IN ('cancelled','closed') AND due_date BETWEEN ? AND ? GROUP BY due_date ORDER BY due_date`).all(today, addDays(today, 60)) as { d: string; g: number; n: number }[])
    .map((r) => `${r.d} ${WD[weekday(r.d)]}: ${(r.g / 1000).toFixed(1)} kg, ${r.n} orders`);
  return { today: `${today} ${WD[weekday(today)]}`, menu, booked, prepayPct: s.prepayPct, packaging: s.packaging.map((p) => `${p.label} ${eur(p.priceCents)}`) };
}

/** The owner edited the draft: what it now says, in Ukrainian (owner 2026-12-14: «как жена поймет, что здесь написано?»). */
export async function ukOf(db: DB, ai: AiClient, chatId: number, text: string): Promise<string> {
  guardChat(db, chatId);
  const t = text.trim().slice(0, 4000);
  if (!t) return '';
  return (await ai.translate(t, 'uk')).text;
}

/** Dictation (spec 2026-12-12 §4): speech in any language (auto-detected) -> transcript -> the reply language. */
export async function voiceReply(db: DB, ai: AiClient, chatId: number, audio: Buffer, mime: string, lang?: string) {
  guardChat(db, chatId);
  const choice = replyLangChoice(lang);
  const t = await ai.transcribe(audio, mime);
  const tr = await ai.translate(t.text, choice, chatLines(db, chatId));
  return { transcript: t.text, text: tr.text, uk: tr.backUk, lang: tr.lang, auto: choice === 'auto' };
}

/** Абелінья (spec 2026-12-18 decision 9): the owner's words → the client's language, as dictation does, from text. */
export async function replyFromText(db: DB, ai: AiClient, chatId: number, text: string) {
  guardChat(db, chatId);
  const tr = await ai.translate(text.trim().slice(0, 4000), 'auto', chatLines(db, chatId));
  return { text: tr.text, uk: tr.backUk, lang: tr.lang };
}
