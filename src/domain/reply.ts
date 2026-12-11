// Reply drafting (A42, A43): drafts only. Sending is a separate POST by the owner (outbox).
import type { DB } from '../db/index.ts';
import type { AiClient } from '../ai/client.ts';
import { chatById, chatMessages } from './sync.ts';
import { DomainError } from './catalog.ts';
import { localDate, localTime } from '../lib/time.ts';
import { kg } from '../lib/money.ts';

export const LANGS: Record<string, string> = { pt: 'Português', en: 'English', es: 'Español', fr: 'Français', uk: 'Українська', ru: 'Русский', de: 'Deutsch', it: 'Italiano' };

export function detectLang(text: string): string {
  const t = text.toLowerCase();
  if (/[іїєґ]/.test(t)) return 'uk';
  if (/[ыэъё]/.test(t)) return 'ru';
  if (/[а-я]/.test(t)) return 'uk';
  if (/\b(olá|ola|obrigad|bolo|quero|queria|para|você|sábado|domingo|não)\b|[ãõç]/.test(t)) return 'pt';
  if (/\b(hola|gracias|pastel|tarta|quiero|sí)\b|ñ/.test(t)) return 'es';
  if (/\b(bonjour|merci|gâteau|je|voudrais)\b/.test(t)) return 'fr';
  return 'en';
}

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

export async function draftReply(db: DB, ai: AiClient, chatId: number, o: { lang?: string; tone?: 'normal' | 'warmer' | 'shorter'; variant?: number; intent?: string }) {
  // the owner pressing the button is the consent for this one chat; the background pipeline still skips it (A34)
  const chat = guardChat(db, chatId);
  const lang = o.lang && /^[a-z]{2}$/.test(o.lang) ? o.lang : clientLang(db, chatId);
  const order = db.prepare("SELECT * FROM orders WHERE chat_id = ? AND status != 'cancelled' ORDER BY id DESC LIMIT 1").get(chatId) as any;
  const r = await ai.reply({
    lines: chatMessages(db, chatId, 30).filter((m) => !m.deleted_at).map((m) => ({ dir: m.direction, text: m.text + (m.transcript ? ` [${m.transcript}]` : ''), at: `${localDate(m.sent_at)} ${localTime(m.sent_at)}` })),
    lang, tone: o.tone ?? 'normal', variant: o.variant ?? 1, clientName: chat.title,
    orderSummary: order ? `${order.cake_name} ${order.unit === 'kg' ? kg(order.weight_g) : order.qty + ' шт'}, ${order.due_date} ${order.due_time}` : null,
    intent: o.intent?.slice(0, 1000),
  });
  return { text: r.text, uk: r.translationUk, lang };
}

/** Voice reply: Ukrainian speech -> transcript -> chosen language (A43). */
export async function voiceReply(db: DB, ai: AiClient, chatId: number, audio: Buffer, mime: string, lang?: string) {
  guardChat(db, chatId);
  const target = lang && /^[a-z]{2}$/.test(lang) ? lang : clientLang(db, chatId);
  const t = await ai.transcribe(audio, mime, 'uk');
  const tr = await ai.translate(t.text, target);
  return { transcript: t.text, text: tr.text, uk: tr.backUk, lang: target };
}

/** «Оголошення в чат» (A115): drafts UA/PT/EN only. Sending is the owner's «Надіслати» → queueSend to one chosen chat. */
export async function draftAnnouncement(db: DB, ai: AiClient, bakeId: number, today: string) {
  const { mustBake, bakeSummary } = await import('./bakes.ts');
  const b = mustBake(db, bakeId);
  if (b.mode !== 'slices') throw new DomainError('not_slices', 'Оголошення — лише для продажу шматочками', 409);
  if (b.status !== 'open' || b.due_date < today) throw new DomainError('bake_closed', 'Цей продаж уже закрито', 409);
  const sum = bakeSummary(db, b);
  return ai.announce({ cakeName: b.cake_name, sliceG: b.slice_g, slicePriceEur: b.slice_price_cents / 100, dueDate: b.due_date,
    window: b.due_time_end ? `${b.due_time}–${b.due_time_end}` : b.due_time, freeSlices: Math.max(0, sum.freeSlices - b.reserve_slices) });
}
