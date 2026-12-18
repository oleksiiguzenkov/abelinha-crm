// Абелінья test kit: the real app (webkit), the fake brain fed with the slots a test wants, and a shop with clients and orders.
import { web, ORIGIN, type Web } from './webkit.ts';
import { NOW, withNapoleonRecipe, cakeId } from './helpers.ts';
import { talk } from './chatkit.ts';
import type { FakeBrain } from '../src/voice/brain.ts';
import type { Intent } from '../src/voice/types.ts';
import type { DB } from '../src/db/index.ts';
import { createOrder, markPrepaid, mustOrder } from '../src/domain/orders.ts';
import { addFree } from '../src/domain/shoppingFree.ts';
import { clientForChat, updateClient } from '../src/domain/clients.ts';
import { NOT_UKRAINIAN } from '../src/voice/words.ts';

export interface VoiceAnswer {
  status: number; dialog: string; turn: string; heard: string; say: string; listen: boolean; closed?: boolean; speak: boolean; error?: string;
  card?: { title: string; lines: string[]; confirm: string; danger: boolean; token: string };
  choices?: { id: number; label: string; sub: string }[]; link?: { href: string; label: string }; info?: { title: string; lines: string[] };
}
export interface VK extends Web {
  brain: FakeBrain;
  /** every word Абелінья said in this test (A21) */
  said: string[];
  call(url: string, form: Record<string, string>, o?: { cookie?: string; origin?: string | null; accept?: boolean }): Promise<VoiceAnswer>;
  turn(text: string, intent?: Partial<Intent> | null, dialog?: string): Promise<VoiceAnswer>;
  choose(dialog: string, id: number): Promise<VoiceAnswer>;
  confirm(token: string): Promise<VoiceAnswer>;
}

function enc(form: Record<string, string>): string { return new URLSearchParams(form).toString(); }

export async function vweb(o: Parameters<typeof web>[0] = {}): Promise<VK> {
  const w = await web(o);
  const said: string[] = [];
  const vk = w as VK;
  vk.brain = w.app.voice.brain as FakeBrain;
  vk.said = said;
  vk.call = async (url, form, co = {}) => {
    const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', cookie: co.cookie ?? w.cookie };
    if (co.accept !== false) headers.accept = 'application/json';
    if (co.origin !== null) headers.origin = co.origin ?? ORIGIN;
    const r = await w.app.inject({ method: 'POST', url, headers, payload: enc(form) });
    let j: Partial<VoiceAnswer> = {};
    try { j = r.body ? JSON.parse(r.body) : {}; } catch { j = {}; }
    if (typeof j.say === 'string') said.push(j.say);
    if (j.card) said.push(j.card.title, ...j.card.lines, j.card.confirm);
    return { ...(j as VoiceAnswer), status: r.statusCode };
  };
  vk.turn = (text, intent, dialog) => { if (intent) vk.brain.intents.push(intent); return vk.call('/voice/turn', { text, dialog: dialog ?? '' }); };
  vk.choose = (dialog, id) => vk.call('/voice/choose', { dialog, id: String(id) });
  vk.confirm = (token) => vk.call('/voice/confirm', { token });
  return vk;
}
export const ukrainianOnly = (said: string[]) => said.filter((s) => NOT_UKRAINIAN.test(s));

/** Every row of every table: a card must leave all of them as they were (A3). */
export function snapshot(db: DB): string {
  // ai_usage: a translation for a message card is a real (paid) AI call, not a business change
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'ai_usage' ORDER BY name").all() as { name: string }[]).map((t) => t.name);
  return JSON.stringify(tables.map((t) => [t, db.prepare(`SELECT * FROM "${t}"`).all()]));
}

export interface Shop { mira: number; olena: number; miraOrder: number; olenaOrder: number; napOrder: number; chat: number; medovyk: number; butter: number; cream: number; eggs: number; nap: number }
/**
 * Міра: Медовик 1,5 кг «Нове» on Sat 19.12, a WhatsApp chat with a message.
 * Олена: Медовик 1,2 кг «Передоплата» 20 € on Sat 19.12. Наполеон 1 кг for Олена on 20.12 (the shopping list: масло, вершки, яйця).
 */
export function shop(db: DB): Shop {
  const ctx = { now: NOW, today: '2026-12-11' };
  const r = withNapoleonRecipe(db);
  const medovyk = cakeId(db, 'medovyk-chay');
  const chat = talk(db, 'whatsapp', [['in', 'Olá, queria um bolo para sábado']], { chat: 'mira@s.whatsapp.net', title: 'Міра' });
  const mira = clientForChat(db, chat, NOW);
  updateClient(db, mira, { name: 'Міра' });
  const miraOrder = createOrder(db, { cakeId: medovyk, weightG: 1500, dueDate: '2026-12-19', dueTime: '18:00', clientId: mira, chatId: chat }, ctx).id;
  const olenaOrder = createOrder(db, { cakeId: medovyk, weightG: 1200, dueDate: '2026-12-19', dueTime: '12:00', clientName: 'Олена' }, ctx).id;
  markPrepaid(db, olenaOrder, 2000, mustOrder(db, olenaOrder).version, ctx);
  const olena = mustOrder(db, olenaOrder).client_id!;
  const napOrder = createOrder(db, { cakeId: r.cake, weightG: 1000, dueDate: '2026-12-20', dueTime: '15:00', clientId: olena }, ctx).id;
  addFree(db, { text: 'Харчова плівка', amount: '1 рулон' }, NOW);
  return { mira, olena, miraOrder, olenaOrder, napOrder, chat, medovyk, nap: r.cake, butter: r.butter, cream: r.cream, eggs: r.eggs };
}

/** An open AI proposal on a chat, as the pipeline stores it. */
export function proposal(db: DB, chatId: number, kind: 'new' | 'change' | 'paid', a: Record<string, unknown>, orderId: number | null = null): number {
  const payload = { kind: kind === 'new' ? 'new_order' : kind, cakeName: '', cakeId: null, weightKg: null, qty: null, packagingLabel: '', packagingEur: null, decorLabel: '', decorEur: null,
    dueDate: null, dueTime: null, recipient: '', quote: 'quero', quoteUk: 'хочу', separateFromLinked: false, ownerAgreed: true, clientLang: 'pt', wishes: '', agreedPriceEur: null, ...a };
  return Number(db.prepare("INSERT INTO proposals(chat_id, kind, order_id, payload, status, fingerprint, quote_text, created_at) VALUES (?,?,?,?, 'open', ?, ?, ?)")
    .run(chatId, kind, orderId, JSON.stringify(payload), `fp-${Math.random()}`, String(a.quote ?? 'quero um bolo'), NOW).lastInsertRowid);
}
