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
import { checkEntries, matchCards, mergeEntry, quoteMessage, sameCake, repeats, asksForMore, aboutSameCake, type Card, type StoredAgreement } from './agreementEntries.ts';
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
function pendingCards(db: DB, chatId: number): (Card & { status: string })[] {
  const rows = db.prepare("SELECT * FROM proposals WHERE chat_id = ? AND kind IN ('new','maybe_existing') AND status IN ('open','snoozed') ORDER BY id").all(chatId) as Proposal[];
  return rows.map((p) => { const a = JSON.parse(p.payload) as StoredAgreement; return { id: p.id, status: p.status, a, waiting: taken(db, a.src?.msgs ?? (p.anchor_message_id ? [p.anchor_message_id] : [])) }; });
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

/** Puts one reading into cards (spec 2026-12-16-several-cakes): one card per cake, known cards updated, outdated ones replaced. */
function storeReading(db: DB, r: { chat: NonNullable<ReturnType<typeof chatById>>; entries: StoredAgreement[]; win: Message[]; live: boolean; today: string; scores: { agreed: number; changeOrPaid: number } | null; now: number }): number | null {
  const { chat, win } = r; const chatId = chat.id;
  const winIds = new Set(win.map((m) => m.id)); const anchor = Math.max(...winIds);
  const ctxOrders = contextOrders(db, chatId);
  // an order was created (or a card turned down) while the AI was reading
  const stale = taken(db, [...winIds]);
  const cards = pendingCards(db, chatId);
  const made = new Map<number, string>(); // card id → its status
  const conf = (a: AgreementT) => (r.scores ? (a.kind === 'new_order' ? r.scores.agreed : r.scores.changeOrPaid) : null);
  const quoteOf = (a: AgreementT) => quoteMessage(a.quote, win);
  const pack = (a: StoredAgreement, oldMsgs: number[] = []): StoredAgreement => ({ ...a, src: { msgs: [...new Set([...oldMsgs, ...winIds])], quoteMsg: quoteOf(a) } });
  // cards she has already decided on, in this chat only: «не замовлення» for one client says nothing about another
  const decided = (db.prepare("SELECT status, payload FROM proposals WHERE chat_id = ? AND kind IN ('new','maybe_existing') AND status IN ('rejected','accepted')").all(chatId) as { status: string; payload: string }[]).map((p) => ({ ...(JSON.parse(p.payload) as StoredAgreement), status: p.status }));
  const linked = () => db.prepare('SELECT * FROM messages WHERE chat_id = ? AND order_id IS NOT NULL').all(chatId) as Message[];
  const unplaced: AgreementT[] = []; // entries that became no card: the cards about the same cake stay

  const update = (id: number, status: string, old: StoredAgreement, e: StoredAgreement, isWaiting: boolean) => {
    const seen = old.src?.msgs;
    const a = mergeEntry(old, e, { whole: !made.has(id) && !isWaiting && !!seen && seen.every((m) => winIds.has(m)), waiting: isWaiting });
    db.prepare('UPDATE proposals SET payload = ?, anchor_message_id = ?, quote_text = ?, confidence = ?, fingerprint = ? WHERE id = ?')
      .run(JSON.stringify(pack(a, isWaiting ? seen ?? [] : [])), anchor, a.quote.slice(0, 500), conf(e), fingerprint(a), id);
    made.set(id, status);
  };
  const insert = (kind: Proposal['kind'], orderId: number | null, e: StoredAgreement, another = 0) => {
    let a = e;
    if (kind === 'change' || kind === 'paid') {
      const open = db.prepare("SELECT id, status, payload FROM proposals WHERE chat_id = ? AND kind = ? AND status IN ('open','snoozed') AND (order_id = ? OR ?) ORDER BY id DESC LIMIT 1")
        .get(chatId, kind, orderId, kind === 'paid' && !a.orderId ? 1 : 0) as { id: number; status: string; payload: string } | undefined;
      if (open) return update(open.id, open.status, JSON.parse(open.payload) as StoredAgreement, a, false);
      const prev = db.prepare("SELECT status FROM proposals WHERE chat_id = ? AND fingerprint = ? AND kind = ? AND status IN ('rejected','accepted') AND order_id = ? ORDER BY id DESC LIMIT 1")
        .get(chatId, fingerprint(a), kind, orderId) as { status: string } | undefined;
      if (prev?.status === 'rejected') { unplaced.push(a); return; }
    } else {
      // turned down: not offered again. Already an order: the same again only when it became one during this reading,
      // or when the AI quotes the very messages that order was made from; new messages are a new request
      const old = (d: StoredAgreement & { status: string }) => stale || (d.status === 'rejected' ? !asksForMore(a, d, quoteOf(a)) : quoteOf(a) === null && quoteMessage(a.quote, linked()) !== null);
      if (decided.some((d) => repeats(a, d) && old(d))) { unplaced.push(a); return; }
      // cakes of one kind for one day are numbered, so that each keeps its own card
      const used = new Set([...decided, ...pendingCards(db, chatId).map((c) => c.a)].filter((x) => sameCake(x, a) && x.dueDate === a.dueDate).map((x) => x.copy ?? 1));
      let copy = a.copy ?? 1; while (used.has(copy)) copy++;
      a = { ...a, copy };
    }
    const id = Number(db.prepare(`INSERT INTO proposals(chat_id, kind, order_id, payload, anchor_message_id, fingerprint, another, quote_text, created_at, confidence)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(chatId, kind, orderId, JSON.stringify(pack(a)), anchor, fingerprint(a), another, a.quote.slice(0, 500), r.now, conf(a)).lastInsertRowid);
    made.set(id, 'open');
    const ch = channelInfo(chat.channel).label;
    const title = kind === 'change' ? `${chat.title} хоче змінити замовлення` : kind === 'paid' ? `${chat.title} пише, що оплатив(ла)` : kind === 'maybe_existing' ? `Можливо, це вже замовлення: ${chat.title}` : `${chat.title} — ШІ знайшов домовленість`;
    const name = a.cakeName || (orderId ? mustOrder(db, orderId).cake_name : 'Торт');
    notify(db, { dedupe: `proposal:${id}`, kind: `proposal_${kind}`, title, body: `${name} · ${ch}`, link: `/chats/${chatId}`, channel: chat.channel }, r.now);
  };
  const firstOpen = () => [...made].find(([, status]) => status === 'open')?.[0] ?? null;

  if (!r.live) {
    // History import never proposes new orders; future agreements are listed for manual confirmation (A17)
    const future = r.entries.filter((a) => a.kind === 'new_order' && a.dueDate && daysBetween(r.today, a.dueDate) >= 0);
    if (ctxOrders.length) return null;
    const match = matchCards(future, cards, quoteOf);
    for (const a of future) { const c = match.get(a); if (c) update(c.id, cards.find((x) => x.id === c.id)!.status, c.a, a, c.waiting); else insert('maybe_existing', null, a); }
    return firstOpen();
  }

  // a payment: one card is enough, also when it is not clear for which order
  const paid = r.entries.find((a) => a.kind === 'paid');
  const paidFor = paid && (ctxOrders.find((x) => x.id === paid.orderId) ?? ctxOrders[0]);
  if (paid && paidFor && !stale) insert('paid', paidFor.id, paid);
  const paidCards = new Set(made.keys());

  const orders = r.entries.filter((a) => a.kind !== 'paid');
  const namedOrder = (a: AgreementT) => ctxOrders.find((x) => x.id === a.orderId);
  // a change that names an order of the same cake belongs to that order, everything else may be about a waiting card
  const match = matchCards(orders.filter((a) => !(a.kind === 'change' && namedOrder(a) && (!a.cakeId || a.cakeId === namedOrder(a)!.cake_id))), cards, quoteOf);
  for (const a of orders) {
    const c = match.get(a);
    if (c) { update(c.id, cards.find((x) => x.id === c.id)!.status, c.a, a, c.waiting); continue; }
    const named = a.cakeId !== null || a.cakeName !== '';
    // «замість медовика наполеон» about a card that waits: it names no order, so it is a cake of its own
    const toCard = a.kind === 'change' && named && a.orderId === null && cards.length > 0;
    if (!ctxOrders.length) { if (a.kind === 'new_order' || toCard) insert('new', null, a); continue; }
    const same = ctxOrders.filter((x) => sameCake(a, { cakeId: x.cake_id, cakeName: x.cake_name }));
    const sameDay = same.find((x) => a.dueDate === null || x.due_date === a.dueDate);
    // A15: another cake than every open order, or one more of the same (also for the same day: she can turn the card down, but cannot see a missing one)
    const other = !same.length && named;
    const isSeparate = a.kind === 'new_order' ? other || a.separateFromLinked || (a.copy ?? 1) > 1 : other && toCard;
    if (isSeparate) { insert('new', null, a, 1); continue; }
    if (stale) { unplaced.push(a); continue; } // the order just created from these very messages
    const order = (a.kind === 'change' ? namedOrder(a) : undefined) ?? sameDay ?? same[0] ?? namedOrder(a) ?? ctxOrders[0];
    if (!isOpen(order.status)) {
      // A19: after close a change is not proposed, only noted on the order
      db.prepare('INSERT INTO order_events(order_id, at, kind, text) VALUES (?,?,?,?)').run(order.id, r.now, 'note', `клієнт просить зміну після закриття: «${a.quoteUk || a.quote}»`.slice(0, 600));
      continue;
    }
    if (a.kind === 'change' || hasDiff(order, a)) insert('change', order.id, a); else unplaced.push(a); // A14
  }

  // Cards read from the same, still free messages that this reading no longer has: replaced, but only by something.
  if ([...made.keys()].some((id) => !paidCards.has(id))) {
    for (const p of db.prepare("SELECT * FROM proposals WHERE chat_id = ? AND status = 'open' AND kind IN ('new','maybe_existing','change')").all(chatId) as Proposal[]) {
      if (made.has(p.id)) continue;
      const old = JSON.parse(p.payload) as StoredAgreement;
      const src = old.src ?? { msgs: p.anchor_message_id ? [p.anchor_message_id] : [], quoteMsg: null };
      if (p.kind !== 'change' && unplaced.some((e) => aboutSameCake(e, old))) continue;
      // the AI must have seen what the card came from: its sentence, or, when that was not found, every message
      const visible = src.quoteMsg ? winIds.has(src.quoteMsg) : src.msgs.length > 0 && src.msgs.every((m) => winIds.has(m));
      if (visible && !taken(db, src.msgs)) db.prepare("UPDATE proposals SET status = 'dismissed', decided_at = ? WHERE id = ?").run(r.now, p.id);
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
