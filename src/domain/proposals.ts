// AI proposals (A13–A19, A31): the AI suggests, the owner confirms. Nothing is created or changed without a confirm.
import type { DB } from '../db/index.ts';
import { tx } from '../db/index.ts';
import type { AiClient, AgreementT, ChatLine } from '../ai/client.ts';
import { chatById, chatAllowsAi, type Message } from './sync.ts';
import { listCakes, getCake, DomainError } from './catalog.ts';
import { createOrder, updateOrder, getOrder, mustOrder, type OrderInput, type Ctx } from './orders.ts';
import { isOpen, STATUS_LABEL } from './orderStates.ts';
import { mergeHint } from './bakes.ts';
import type { Order } from './orders.ts';
import type { Settings } from './settings.ts';
import { notify } from './notify.ts';
import { channelInfo } from '../channels/registry.ts';
import { localDate, localTime, daysBetween, isValidDate, isValidTime } from '../lib/time.ts';
import { sha256 } from '../lib/crypto.ts';
import { kg } from '../lib/money.ts';
import { log, errCode } from '../lib/log.ts';
import { windowMessages, linkUpTo, markHandled } from './messageLinks.ts';
import { getSettings } from './settings.ts';
import { checkEntries, matchCards, mergeEntry, quoteMessage, sameCake, conflicts, compatible, aboutSameCake, gluedWith, saysNothing, MAX_ENTRIES, type Card, type Source, type StoredAgreement } from './agreementEntries.ts';
import { JevError, setJevStatus, type JevClient } from '../ai/jev.ts';
import fs from 'node:fs';
import path from 'node:path';

export interface Proposal {
  id: number; chat_id: number; kind: 'new' | 'change' | 'maybe_existing' | 'paid'; order_id: number | null; bake_id?: number | null; payload: string; status: string;
  anchor_message_id: number | null; snoozed_upto: number | null; fingerprint: string; another: number; quote_text: string; created_at: number;
  confidence: number | null;
}

export function fingerprint(a: Pick<AgreementT, 'cakeId' | 'cakeName' | 'dueDate' | 'copy'>): string {
  return sha256(`${a.cakeId ?? a.cakeName.toLowerCase()}|${a.dueDate ?? ''}${a.copy && a.copy > 1 ? `|${a.copy}` : ''}`).slice(0, 16);
}

function lines(msgs: Message[]): ChatLine[] {
  return msgs.filter((m) => !m.deleted_at).map((m) => ({
    dir: m.direction, at: `${localDate(m.sent_at)} ${localTime(m.sent_at)}`,
    text: (m.text + (m.transcript ? ` [голосове: ${m.transcript}]` : '')).slice(0, 2000),
  }));
}

function linkedSummary(db: DB, orderId: number): string {
  const o = mustOrder(db, orderId);
  return `#${o.id} ${o.cake_name} ${o.unit === 'kg' ? kg(o.weight_g ?? 0) : `${o.qty} шт`}, due ${o.due_date} ${o.due_time}, packaging ${o.packaging_label} ${o.packaging_cents / 100}€, decor ${o.decor_label} ${o.decor_cents / 100}€, status ${STATUS_LABEL[o.status]}`;
}

export interface RunOpts {
  now: number; mediaDir?: string;
  /** the Jev gate; null/undefined = no key, OpenAI decides alone */
  jev?: JevClient | null;
  /** the owner's «Перевірити ще раз» or the daily safety net: look at the window even without new messages, no gate */
  force?: boolean;
}

/** Transcribe client voice messages in allowed chats only (A44). */
async function transcribeVoices(db: DB, ai: AiClient, msgs: Message[], o: RunOpts) {
  for (const m of msgs) {
    if (m.media_kind !== 'voice' || m.transcript !== null || !m.media_path || !o.mediaDir || m.direction !== 'in' || m.backfill) continue;
    try {
      const buf = fs.readFileSync(path.join(o.mediaDir, m.media_path));
      const t = await ai.transcribe(buf, 'audio/ogg');
      db.prepare('UPDATE messages SET transcript = ? WHERE id = ?').run(t.text.slice(0, 4000), m.id);
      m.transcript = t.text;
    } catch (e) { log('stt_failed', { id: m.id, err: errCode(e) }); }
  }
}

/** The orders a change or payment can refer to: the chat's open orders, else its latest not-cancelled one (A19 note). */
function contextOrders(db: DB, chatId: number): Order[] {
  const open = db.prepare("SELECT * FROM orders WHERE chat_id = ? AND status NOT IN ('closed','cancelled') ORDER BY id DESC LIMIT 5").all(chatId) as Order[];
  if (open.length) return open;
  return db.prepare("SELECT * FROM orders WHERE chat_id = ? AND status != 'cancelled' ORDER BY id DESC LIMIT 1").all(chatId) as Order[];
}

/** Jev state (spec §3): plain dated lines, text and voice transcripts, and the open orders' cake, date and status.
 *  No chat title, names, phones or handles. */
export function jevState(msgs: Message[], orders: Order[]): string {
  const head = orders.length
    ? `Відкриті замовлення: ${orders.map((o) => `${o.cake_name}, ${o.due_date} ${o.due_time}, ${STATUS_LABEL[o.status]}`).join('; ')}`
    : 'Відкритих замовлень немає';
  return [head, ...lines(msgs).map((l) => `[${l.at}] ${l.dir === 'in' ? 'клієнт' : 'ми'}: ${l.text}`)].join('\n');
}

export interface JevLast { agreed: number; changeOrPaid: number; at: number; routed: boolean }

/** The chat's cards for new orders that the owner has not decided on. */
function pendingCards(db: DB, chatId: number): (Omit<Card, 'unseen'> & { status: string; anchor: number | null })[] {
  const rows = db.prepare("SELECT * FROM proposals WHERE chat_id = ? AND kind IN ('new','maybe_existing') AND status IN ('open','snoozed') ORDER BY id").all(chatId) as Proposal[];
  return rows.map((p) => { const a = JSON.parse(p.payload) as StoredAgreement; return { id: p.id, status: p.status, anchor: p.anchor_message_id, a, waiting: taken(db, a.src?.msgs ?? (p.anchor_message_id ? [p.anchor_message_id] : [])) }; });
}
/** Some of these messages already belong to an order or were turned down. */
function taken(db: DB, ids: number[]): boolean {
  const st = db.prepare('SELECT 1 FROM messages WHERE id = ? AND (order_id IS NOT NULL OR handled = 1)');
  return ids.some((id) => st.get(id) !== undefined);
}

/** One pass over a chat's new messages. Returns the id of the first card created or updated, if any. */
export async function runChat(db: DB, ai: AiClient, chatId: number, o: RunOpts): Promise<number | null> {
  const chat = chatById(db, chatId);
  if (!chat || chat.erased) return null;
  const fresh = db.prepare('SELECT * FROM messages WHERE chat_id = ? AND id > ? ORDER BY sent_at, id').all(chatId, chat.ai_checked_upto) as Message[];
  if (!fresh.length && !o.force) return null;
  const maxId = Math.max(chat.ai_checked_upto, ...fresh.map((m) => m.id));
  const markChecked = () => db.prepare('UPDATE chats SET ai_checked_upto = MAX(ai_checked_upto, ?) WHERE id = ?').run(maxId, chatId);
  // hidden, erased or never flagged: stays local (A33, A34); a forced check is the owner's own button, hidden still refused
  if (o.force ? chat.hidden === 1 : !chatAllowsAi(chat)) { markChecked(); return null; }
  const live = o.force || fresh.some((m) => !m.backfill);
  // "Не зараз" hides only until a newer message arrives (A16)
  if (live && fresh.length) db.prepare("UPDATE proposals SET status = 'open' WHERE chat_id = ? AND status = 'snoozed' AND snoozed_upto < ?").run(chatId, maxId);
  await transcribeVoices(db, ai, fresh, o);
  // only messages that belong to no order and were not turned down (spec §2 Window)
  const win = windowMessages(db, chatId);
  if (!win.length) { markChecked(); return null; }
  const ctxOrders = contextOrders(db, chatId);
  const today = localDate(o.now);
  let scores: { agreed: number; changeOrPaid: number } | null = null;
  if (o.jev && live && !o.force) {
    try {
      const g = await o.jev.gate(jevState(win, ctxOrders));
      setJevStatus(db, { status: 'ok', at: o.now });
      const th = getSettings(db).jevThreshold;
      const routed = g.agreed >= th || g.changeOrPaid >= th;
      const last: JevLast = { agreed: g.agreed, changeOrPaid: g.changeOrPaid, at: o.now, routed };
      db.prepare('UPDATE chats SET jev_last = ? WHERE id = ?').run(JSON.stringify(last), chatId);
      if (!routed) {
        db.prepare('UPDATE chats SET gate_skipped_on = ? WHERE id = ?').run(today, chatId);
        markChecked();
        return null;
      }
      scores = g;
    } catch (e) {
      const code = e instanceof JevError ? e.code : errCode(e);
      log('jev_failed', { chat: chatId, err: code });
      if (code !== 'jev_paused') setJevStatus(db, { status: 'error', at: o.now, err: code });
    }
  }
  db.prepare('UPDATE chats SET gate_skipped_on = NULL WHERE id = ?').run(chatId);
  const negatives = (db.prepare('SELECT excerpt FROM negative_examples ORDER BY id DESC LIMIT 10').all() as { excerpt: string }[]).map((r) => r.excerpt);
  const chatLines = lines(win);
  // cakes found earlier whose messages went to another order: without this «медовик зробіть 2 кг» would look like a change of that order
  const waiting = pendingCards(db, chatId).filter((c) => c.waiting && c.a.cakeId).map((c) => [c.a.cakeName, c.a.weightKg ? `${c.a.weightKg} kg` : c.a.qty ? `${c.a.qty} pcs` : '', c.a.dueDate ?? ''].filter(Boolean).join(', '));
  const raw = await ai.agreement({
    lines: chatLines, catalog: listCakes(db).map((c) => ({ id: c.id, name: c.name, name_pt: c.name_pt, unit: c.unit, priceEur: c.price_cents / 100 })),
    linkedOrder: ctxOrders.length ? ctxOrders.map((x) => linkedSummary(db, x.id)).join('\n') : null, waiting, negatives, today, history: !live,
  }, live ? 'proposal' : 'history');
  return tx(db, () => {
    markChecked();
    // the answer took a while: the owner may have hidden the chat meanwhile
    const now = chatById(db, chatId);
    if (!now || now.erased || now.hidden) return null;
    return storeReading(db, { chat: now, entries: checkEntries(raw, listCakes(db), chatLines), win, live, today, scores, now: o.now });
  });
}

/** Puts one reading into cards (spec 2026-12-16-several-cakes): one card per cake, known cards updated, outdated ones replaced.
 *  Nothing the AI found is dropped without a trace: each way to leave an entry without a card, an update or a note says why (review 3). */
function storeReading(db: DB, r: { chat: NonNullable<ReturnType<typeof chatById>>; entries: StoredAgreement[]; win: Message[]; live: boolean; today: string; scores: { agreed: number; changeOrPaid: number } | null; now: number }): number | null {
  const { chat, win } = r; const chatId = chat.id;
  const winIds = new Set(win.map((m) => m.id)); const anchor = Math.max(...winIds);
  const ctxOrders = contextOrders(db, chatId);
  // an order was created (or a card turned down) while the AI was reading: those messages are not free any more
  const stale = taken(db, [...winIds]);
  const free = stale ? win.filter((m) => !taken(db, [m.id])) : win;
  let all: Message[] | null = null;
  const whole = () => all ??= db.prepare('SELECT * FROM messages WHERE chat_id = ? ORDER BY sent_at, id').all(chatId) as Message[];
  /** The message with the client's sentence. `fresh` = it belongs to no order and was not turned down; null = not found, the AI reworded it. */
  const places = new Map<AgreementT, { id: number; fresh: boolean } | null>();
  const place = (a: AgreementT) => {
    if (places.has(a)) return places.get(a)!;
    const now = quoteMessage(a.quote, free);
    const id = now ?? quoteMessage(a.quote, whole());
    const found = id === null ? null : { id, fresh: now !== null }; places.set(a, found); return found;
  };
  /** Already handled messages: the AI only repeats what had its card before. */
  const oldWords = (a: AgreementT) => place(a)?.fresh === false;

  /** Did the AI see every message a card was made from? A card of an older release knows only the last one. */
  const complete = (a: StoredAgreement, last: number | null) => a.src ? a.src.msgs.length > 0 && a.src.msgs.every((m) => winIds.has(m))
    : last !== null && winIds.has(last) && !(db.prepare('SELECT id FROM messages WHERE chat_id = ? AND id <= ? AND order_id IS NULL AND handled = 0 AND deleted_at IS NULL').all(chatId, last) as { id: number }[]).some((m) => !winIds.has(m.id));
  const cards = pendingCards(db, chatId).map((c) => ({ ...c, unseen: c.waiting || !complete(c.a, c.anchor) }));
  const source = (a: AgreementT, c: { a: StoredAgreement; anchor: number | null }): Source => {
    const at = place(a); if (!at) return 'unknown';
    return at.fresh && !(c.a.src ? c.a.src.msgs.includes(at.id) : c.anchor !== null && at.id <= c.anchor) ? 'new' : 'known';
  };
  const made = new Map<number, string>(); // card id → its status
  const conf = (a: AgreementT) => (r.scores ? (a.kind === 'new_order' ? r.scores.agreed : r.scores.changeOrPaid) : null);
  const tell = (id: number, kind: Proposal['kind'], key: string, title: string, a: AgreementT, orderId: number | null) => notify(db, {
    dedupe: key, kind: `proposal_${kind}`, title, body: `${a.cakeName || (orderId ? mustOrder(db, orderId).cake_name : 'Торт')} · ${channelInfo(chat.channel).label}`, link: `/chats/${chatId}`, channel: chat.channel }, r.now);
  const unplaced: AgreementT[] = []; // entries that became no card: the cards about the same cake stay

  const update = (c: { id: number; kind: Proposal['kind']; status: string; a: StoredAgreement; anchor: number | null; unseen: boolean }, e: StoredAgreement) => {
    const at = place(e); const from = source(e, c);
    const a = mergeEntry(c.a, e, { whole: !made.has(c.id) && !c.unseen, waiting: c.unseen });
    // a card the AI did not see whole keeps its own messages and gets only the one quoted now: the others are still news to it
    const known = c.a.src?.msgs ?? (c.anchor ? [c.anchor] : []);
    const msgs = c.unseen ? [...new Set([...known, ...(at ? [at.id] : [])])] : [...winIds];
    db.prepare('UPDATE proposals SET payload = ?, anchor_message_id = ?, quote_text = ?, confidence = ?, fingerprint = ? WHERE id = ?')
      .run(JSON.stringify({ ...a, src: { msgs, quoteMsg: at?.id ?? null } }), anchor, a.quote.slice(0, 500), conf(e), fingerprint(a), c.id);
    made.set(c.id, c.status);
    // new words of the client went into a card she may have looked at already
    if (c.unseen && c.kind !== 'paid' && (from === 'new' || a.dueDate !== c.a.dueDate || a.weightKg !== c.a.weightKg || a.qty !== c.a.qty))
      tell(c.id, c.kind, `proposal:${c.id}:${anchor}`, `${chat.title} — ШІ доповнив картку`, a, null);
  };
  const insert = (kind: Proposal['kind'], orderId: number | null, e: StoredAgreement, another = 0) => {
    let a = e;
    if (kind === 'new' || kind === 'maybe_existing') {
      // cakes of one kind for one day are numbered, so that each keeps its own card
      const decided = (db.prepare("SELECT payload FROM proposals WHERE chat_id = ? AND kind IN ('new','maybe_existing') AND status IN ('rejected','accepted')").all(chatId) as { payload: string }[]).map((p) => JSON.parse(p.payload) as StoredAgreement);
      const used = new Set([...decided, ...pendingCards(db, chatId).map((c) => c.a)].filter((x) => sameCake(x, a) && x.dueDate === a.dueDate).map((x) => x.copy ?? 1));
      let copy = a.copy ?? 1; while (used.has(copy)) copy++;
      a = { ...a, copy };
    }
    const id = Number(db.prepare(`INSERT INTO proposals(chat_id, kind, order_id, payload, anchor_message_id, fingerprint, another, quote_text, created_at, confidence)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(chatId, kind, orderId, JSON.stringify({ ...a, src: { msgs: [...winIds], quoteMsg: place(e)?.id ?? null } }), anchor, fingerprint(a), another, a.quote.slice(0, 500), r.now, conf(a)).lastInsertRowid);
    made.set(id, 'open');
    tell(id, kind, `proposal:${id}`, kind === 'change' ? `${chat.title} хоче змінити замовлення` : kind === 'paid' ? `${chat.title} пише, що оплатив(ла)` : kind === 'maybe_existing' ? `Можливо, це вже замовлення: ${chat.title}` : `${chat.title} — ШІ знайшов домовленість`, a, orderId);
  };
  /** «Не замовлення» counts only for the agreement she turned down, in this chat: the same cake and day, and no newer words of the client. */
  const turnedDown = (a: AgreementT, kinds: 'new' | 'change' | 'paid', orderId: number | null = null) =>
    (db.prepare(`SELECT payload, anchor_message_id FROM proposals WHERE chat_id = ? AND status = 'rejected' AND ${kinds === 'new' ? "kind IN ('new','maybe_existing') AND ? IS NULL" : `kind = '${kinds}' AND order_id = ?`}`).all(chatId, orderId) as { payload: string; anchor_message_id: number | null }[]).some((p) => {
      const d = JSON.parse(p.payload) as StoredAgreement; const at = place(a);
      if ((kinds !== 'paid' && !sameCake(a, d)) || a.dueDate !== d.dueDate) return false;
      // nowhere in the chat: everything the AI sees is newer than the card she turned down, unless she did it just now
      if (!at) return stale && !conflicts(a, d);
      const last = p.anchor_message_id; if (last === null || at.id <= last) return true;
      // sent once more word for word: she has judged this very sentence, for this very cake and day
      return a.quote.length >= 20 && quoteMessage(a.quote, whole().filter((m) => m.id <= last)) !== null;
    });
  /** A change or a payment of an order: into its open card, or a card of its own when the two contradict each other. */
  const toOrder = (kind: 'change' | 'paid', orderId: number, e: StoredAgreement) => {
    const open = (db.prepare("SELECT * FROM proposals WHERE chat_id = ? AND kind = ? AND status IN ('open','snoozed') AND (order_id = ? OR ?) ORDER BY id DESC").all(chatId, kind, orderId, kind === 'paid' && !e.orderId ? 1 : 0) as Proposal[])
      .map((p) => { const a = JSON.parse(p.payload) as StoredAgreement; return { id: p.id, kind, status: p.status, a, anchor: p.anchor_message_id, unseen: !complete(a, p.anchor_message_id) }; });
    const fits = (c: (typeof open)[number]) => compatible(e, c.a);
    const c = kind === 'paid' ? open[0] : open.find((x) => !made.has(x.id) && fits(x)) ?? open.find((x) => !made.has(x.id) && (e.kind === 'change' || !x.unseen)) ?? open.find(fits);
    if (c) return update(c, e);
    if (turnedDown(e, kind, orderId)) { unplaced.push(e); return; } // silent: the very change or payment she turned down
    insert(kind, orderId, e);
  };
  const firstOpen = () => [...made].find(([, status]) => status === 'open')?.[0] ?? null;
  const toCard = (c: (typeof cards)[number], e: StoredAgreement) => update({ ...c, kind: 'new' }, e);

  if (!r.live) {
    // History import never proposes new orders; future agreements are listed for manual confirmation (A17).
    // Silent: a past day, or no day at all (old talk cannot be told from a new order), and a cake whose order for that day is in the book
    const booked = (a: AgreementT) => (db.prepare("SELECT cake_id, cake_name FROM orders WHERE chat_id = ? AND due_date = ? AND status != 'cancelled'").all(chatId, a.dueDate) as { cake_id: number | null; cake_name: string }[]).some((x) => sameCake(a, { cakeId: x.cake_id, cakeName: x.cake_name }));
    const future = r.entries.filter((a) => a.kind === 'new_order' && a.dueDate && daysBetween(r.today, a.dueDate) >= 0 && !booked(a));
    const match = matchCards(future, cards, (e, c) => source(e, c as (typeof cards)[number]));
    for (const a of future) { const c = match.get(a); if (c) toCard(c as (typeof cards)[number], a); else if (!turnedDown(a, 'new')) insert('maybe_existing', null, a); }
    return firstOpen();
  }

  // a payment: one card is enough, also when it is not clear for which order. Silent: no order yet (A28: the cards stay as they are),
  // or the words stand in messages that became an order while the AI was reading (the prepayment of that very order)
  const paid = r.entries.find((a) => a.kind === 'paid');
  const paidFor = paid && (ctxOrders.find((x) => x.id === paid.orderId) ?? ctxOrders[0]);
  if (paid && paidFor && !(stale && !place(paid)?.fresh)) toOrder('paid', paidFor.id, paid);
  const paidCards = new Set(made.keys());

  const orders = r.entries.filter((a) => a.kind !== 'paid' && !saysNothing(a));
  const namedOrder = (a: AgreementT) => ctxOrders.find((x) => x.id === a.orderId);
  // a change that names an order of the same cake belongs to that order, everything else may be about a waiting card
  const match = matchCards(orders.filter((a) => !(a.kind === 'change' && namedOrder(a) && (!a.cakeId || a.cakeId === namedOrder(a)!.cake_id))), cards, (e, c) => source(e, c as (typeof cards)[number]), !ctxOrders.length);
  /** What the order was made from: its card, or what she wrote in the order herself. */
  const details = (x: Order) => {
    const p = db.prepare("SELECT payload FROM proposals WHERE order_id = ? AND kind IN ('new','maybe_existing') AND status = 'accepted' ORDER BY id DESC LIMIT 1").get(x.id) as { payload: string } | undefined;
    return p ? JSON.parse(p.payload) as StoredAgreement : { wishes: x.notes, recipient: x.recipient, decorLabel: x.decor_label, packagingLabel: '', dueTime: null };
  };
  const note = (orderId: number, text: string) => {
    const t = text.slice(0, 600); if (db.prepare("SELECT 1 FROM order_events WHERE order_id = ? AND kind = 'note' AND text = ?").get(orderId, t)) return;
    db.prepare('INSERT INTO order_events(order_id, at, kind, text) VALUES (?,?,?,?)').run(orderId, r.now, 'note', t);
  };
  /** The very sentence this order's card was made from: the same messages read again (an order beside it was deleted, say). */
  const retold = (a: StoredAgreement, x: Order) => { const d = details(x); return 'src' in d && !!d.src?.quoteMsg && d.src.quoteMsg === place(a)?.id && compatible(a, { ...d, dueDate: x.due_date }) && (a.copy ?? 1) <= (d.copy ?? 1); };
  for (const a of orders) {
    const c = match.get(a);
    if (c) { toCard(c as (typeof cards)[number], a); continue; }
    const isNew = a.kind === 'new_order';
    if (isNew && turnedDown(a, 'new')) { unplaced.push(a); continue; } // silent: the very agreement she turned down
    const named = a.cakeId !== null || a.cakeName !== '';
    // without an order there is nothing to change: whatever it is, she sees it as a card
    if (!ctxOrders.length) { insert('new', null, a); continue; }
    const same = ctxOrders.filter((x) => sameCake(a, { cakeId: x.cake_id, cakeName: x.cake_name }));
    const sameDay = same.filter((x) => a.dueDate === null || x.due_date === a.dueDate);
    const twin = sameDay.find((x) => !conflicts(a, details(x)));
    if (isNew) {
      // silent: the AI repeats words from messages that already had their card, and that cake has its order for that day.
      // When the order was made during this very reading, only the same cake again, not a second one with another wish or number
      if (oldWords(a) && (stale ? twin && (a.copy ?? 1) <= sameDay.length : sameDay.length)) { unplaced.push(a); continue; }
      if (sameDay.some((x) => retold(a, x))) { unplaced.push(a); continue; } // silent: that sentence is this order already
      // A15: another cake than every open order, or one more of the same: she can turn a card down, but cannot see a missing one
      const open = same.filter((x) => isOpen(x.status));
      if ((named && !open.length) || a.separateFromLinked || (a.copy ?? 1) > 1 || (named && !open.some((x) => !conflicts(a, details(x))))) { insert('new', null, a, 1); continue; }
    } else if (named && !same.length && a.orderId === null && cards.length) { insert('new', null, a, 1); continue; } // «замість медовика наполеон» about a card that waits
    const order = (isNew ? undefined : namedOrder(a)) ?? (twin && isOpen(twin.status) ? twin : undefined) ?? sameDay[0] ?? same.find((x) => !conflicts(a, details(x))) ?? same[0] ?? namedOrder(a) ?? ctxOrders[0];
    if (!isOpen(order.status)) {
      // a new day for a cake that is done and handed over is a new order
      if (named && a.dueDate && a.dueDate !== order.due_date && daysBetween(r.today, a.dueDate) >= 0) { insert('new', null, a, 1); continue; }
      // A19: after close a change is not proposed, only noted on the order
      note(order.id, `клієнт просить зміну після закриття: «${a.quoteUk || a.quote}»`);
      continue;
    }
    if (!isNew || hasDiff(order, a)) toOrder('change', order.id, a); // A14
    // «Дякую, до 20-го!»: no amount, no day, no wish of its own, so nothing that could be another order; noted on the order it is about
    else if (named && !a.weightKg && !a.qty && !a.dueDate && !a.wishes && !a.recipient && !a.decorLabel) { unplaced.push(a); note(order.id, `клієнт пише про це замовлення: «${a.quoteUk || a.quote}»`); }
    else insert('maybe_existing', null, a, 1); // the same cake and day in new words of the client: one more, or the order again? She decides
  }

  // Cards read from the same, still free messages that this reading no longer has: replaced, but only by something, only when the AI saw
  // every message the card came from, and not when the list was cut at ten.
  if (r.entries.length < MAX_ENTRIES && [...made.keys()].some((id) => !paidCards.has(id))) {
    for (const p of db.prepare("SELECT * FROM proposals WHERE chat_id = ? AND status = 'open' AND kind IN ('new','maybe_existing','change')").all(chatId) as Proposal[]) {
      if (made.has(p.id)) continue;
      const old = JSON.parse(p.payload) as StoredAgreement;
      if (p.kind !== 'change' && unplaced.some((e) => aboutSameCake(e, old))) continue;
      const msgs = old.src?.msgs ?? (p.anchor_message_id ? [p.anchor_message_id] : []);
      // a glued card of an older release also goes when its cake has a card of its own now
      const split = !old.src && msgs.some((m) => winIds.has(m)) && orders.some((e) => !unplaced.includes(e) && gluedWith(e, old));
      if ((complete(old, p.anchor_message_id) || split) && !taken(db, msgs)) db.prepare("UPDATE proposals SET status = 'dismissed', decided_at = ? WHERE id = ?").run(r.now, p.id);
    }
  }
  return firstOpen();
}

/** Daily safety net (spec §5): chats the gate turned down get the normal OpenAI check once. */
export async function recheckGated(db: DB, ai: AiClient, o: { now: number; mediaDir?: string }): Promise<number> {
  const ids = (db.prepare('SELECT id FROM chats WHERE gate_skipped_on IS NOT NULL AND erased = 0').all() as { id: number }[]).map((r) => r.id);
  let n = 0;
  for (const id of ids) {
    const c = chatById(db, id)!;
    db.prepare('UPDATE chats SET gate_skipped_on = NULL WHERE id = ?').run(id);
    if (!chatAllowsAi(c)) continue;
    try { await runChat(db, ai, id, { ...o, force: true }); n++; } catch (e) { log('safety_net_failed', { chat: id, err: errCode(e) }); }
  }
  return n;
}

function hasDiff(o: NonNullable<ReturnType<typeof getOrder>>, a: AgreementT): boolean {
  return (a.weightKg !== null && Math.round(a.weightKg * 1000) !== o.weight_g) || (a.dueDate !== null && a.dueDate !== o.due_date)
    || (a.decorEur !== null && Math.round(a.decorEur * 100) !== o.decor_cents);
}

/** Pre-filled modal values from a proposal. `timeAgreed` = false: the chat has no time, 12:00 is only a start. */
export function proposalInput(db: DB, p: Proposal): OrderInput & { cakeName: string; timeAgreed: boolean; /** named in the chat, but not clearly agreed: shown, never applied by itself */ doubtPriceCents: number | null } {
  const a = JSON.parse(p.payload) as StoredAgreement;
  const cake = a.cakeId ? getCake(db, a.cakeId) : undefined;
  const timeAgreed = !!a.dueTime && isValidTime(a.dueTime);
  const agreed = a.agreedPriceEur ? Math.round(a.agreedPriceEur * 100) : null;
  return {
    cakeId: cake && !cake.archived ? cake.id : 0, cakeName: cake?.name ?? a.cakeName,
    weightG: a.weightKg ? Math.round(a.weightKg * 1000) : null, qty: a.qty,
    unitPriceCents: agreed !== null && agreed !== cake?.price_cents && !a.priceCheck ? agreed : null,
    doubtPriceCents: agreed !== null && agreed !== cake?.price_cents && a.priceCheck ? agreed : null,
    packagingLabel: a.packagingLabel, packagingCents: a.packagingEur ? Math.round(a.packagingEur * 100) : 0,
    decorLabel: a.decorLabel, decorCents: a.decorEur ? Math.round(a.decorEur * 100) : 0,
    dueDate: a.dueDate && isValidDate(a.dueDate) ? a.dueDate : '', dueTime: timeAgreed ? a.dueTime! : '12:00', timeAgreed,
    recipient: a.recipient, chatId: p.chat_id, notes: a.wishes ? `Побажання: ${a.wishes}` : '',
  };
}

/** What a card says: «Медовик · 1,5 кг» and the client's wish. */
export function proposalFacts(db: DB, p: Proposal): { what: string; wishes: string; dueDate: string | null } {
  const a = JSON.parse(p.payload) as AgreementT;
  const cake = a.cakeId ? getCake(db, a.cakeId) : undefined;
  const name = cake?.name ?? (a.cakeName || (p.order_id ? getOrder(db, p.order_id)?.cake_name : '') || 'Торт');
  const amount = a.weightKg && cake?.unit !== 'piece' ? `${String(a.weightKg).replace('.', ',')} кг` : a.qty && cake?.unit === 'piece' ? `${a.qty} шт` : '';
  return { what: amount ? `${name} · ${amount}` : name, wishes: a.wishes ?? '', dueDate: a.dueDate };
}

export function getProposal(db: DB, id: number): Proposal | undefined { return db.prepare('SELECT * FROM proposals WHERE id = ?').get(id) as Proposal | undefined; }

/** Confirm a new-order proposal (A13, A31): idempotent by form token; re-validates inside the transaction. */
export function confirmProposal(db: DB, id: number, input: OrderInput, ctx: Ctx & { formToken: string; expectedPriceCents: number | null }): { orderId: number; existed: boolean; loadWarning: string | null } {
  return tx(db, () => {
    const p = getProposal(db, id);
    if (!p) throw new DomainError('proposal_gone', 'Пропозицію не знайдено', 410);
    if (p.status === 'accepted') {
      const ord = db.prepare('SELECT id FROM orders WHERE proposal_id = ?').get(id) as { id: number } | undefined;
      if (ord) return { orderId: ord.id, existed: true, loadWarning: null };
    }
    if (p.kind !== 'new' && p.kind !== 'maybe_existing') throw new DomainError('wrong_kind', 'Це не пропозиція нового замовлення', 409);
    if (p.status === 'dismissed') throw new DomainError('proposal_closed', 'ШІ уточнив цю домовленість — правильна картка в чаті й на «Сьогодні»', 409);
    if (p.status === 'rejected') throw new DomainError('proposal_closed', 'Пропозицію вже відхилено', 409);
    const r = createOrder(db, { ...input, chatId: p.chat_id }, { ...ctx, source: 'ai', proposalId: id, linkUpTo: p.anchor_message_id ?? undefined });
    db.prepare("UPDATE proposals SET status = 'accepted', decided_at = ?, order_id = ? WHERE id = ?").run(ctx.now, r.id, id);
    return { orderId: r.id, existed: r.existed, loadWarning: r.loadWarning };
  });
}

export function snoozeProposal(db: DB, id: number, now: number): void {
  const p = getProposal(db, id); if (!p) throw new DomainError('proposal_gone', 'Пропозицію не знайдено', 410);
  const max = (db.prepare('SELECT COALESCE(MAX(id),0) AS m FROM messages WHERE chat_id = ?').get(p.chat_id) as { m: number }).m;
  db.prepare("UPDATE proposals SET status = 'snoozed', snoozed_upto = ?, decided_at = ? WHERE id = ? AND status = 'open'").run(max, now, id);
}

/** "Це не замовлення": never again for this agreement; stored as a negative example for the prompt (A16). */
export function rejectProposal(db: DB, id: number, now: number): void {
  const p = getProposal(db, id); if (!p) throw new DomainError('proposal_gone', 'Пропозицію не знайдено', 410);
  db.transaction(() => {
    db.prepare("UPDATE proposals SET status = 'rejected', decided_at = ? WHERE id = ?").run(now, id);
    if (p.anchor_message_id) markHandled(db, p.chat_id, p.anchor_message_id);
    db.prepare('INSERT INTO negative_examples(fingerprint, excerpt, created_at) VALUES (?,?,?)').run(p.fingerprint, p.quote_text.slice(0, 300), now);
  })();
}

/** Apply a change proposal through the normal order write path (A18). Never sends anything. */
export function applyChange(db: DB, id: number, patch: Partial<OrderInput>, version: number, ctx: Ctx): number {
  return tx(db, () => {
    const p = getProposal(db, id);
    if (!p || p.kind !== 'change' || !p.order_id) throw new DomainError('proposal_gone', 'Пропозицію не знайдено', 410);
    if (p.status !== 'open' && p.status !== 'snoozed') throw new DomainError('proposal_closed', 'Цю зміну вже оброблено', 409);
    const a = JSON.parse(p.payload) as AgreementT;
    updateOrder(db, p.order_id, patch, version, { ...ctx, reason: `зміна з чату: «${(a.quoteUk || a.quote).slice(0, 300)}»` });
    db.prepare("UPDATE proposals SET status = 'accepted', decided_at = ? WHERE id = ?").run(ctx.now, id);
    if (p.anchor_message_id) linkUpTo(db, p.chat_id, p.order_id, p.anchor_message_id);
    return p.order_id;
  });
}

/** «Підтвердити оплату» on a paid proposal: accepted, and the conversation up to it belongs to the order. */
export function acceptPaid(db: DB, id: number, now: number): number {
  return tx(db, () => {
    const p = getProposal(db, id);
    if (!p || p.kind !== 'paid' || !p.order_id) throw new DomainError('proposal_gone', 'Пропозицію не знайдено', 410);
    if (p.status === 'accepted') return p.order_id;
    if (p.status !== 'open' && p.status !== 'snoozed') throw new DomainError('proposal_closed', 'Цю пропозицію вже оброблено', 409);
    db.prepare("UPDATE proposals SET status = 'accepted', decided_at = ? WHERE id = ?").run(now, id);
    if (p.anchor_message_id) linkUpTo(db, p.chat_id, p.order_id, p.anchor_message_id);
    return p.order_id;
  });
}

export function openProposals(db: DB, chatId?: number): Proposal[] {
  return db.prepare(`SELECT * FROM proposals WHERE status = 'open' ${chatId ? 'AND chat_id = ?' : ''} ORDER BY created_at DESC, id`).all(...(chatId ? [chatId] : [])) as Proposal[];
}

/** «Обʼєднати з #N» on a new-order proposal: only a hint, the owner decides (spec 2026-12-11). */
export function proposalMergeHint(db: DB, p: Proposal, settings?: Settings): Order | undefined {
  if ((p.kind !== 'new' && p.kind !== 'maybe_existing') || p.status === 'accepted') return undefined;
  const i = proposalInput(db, p);
  return mergeHint(db, { cakeId: i.cakeId, weightG: i.weightG, dueDate: i.dueDate }, settings);
}
