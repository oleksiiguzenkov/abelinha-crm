// AI proposals (A13–A19, A31): the AI suggests, the owner confirms. Nothing is created or changed without a confirm.
import type { DB } from '../db/index.ts';
import { tx } from '../db/index.ts';
import type { AiClient, AgreementT, ChatLine } from '../ai/client.ts';
import { chatById, chatAllowsAi, type Message } from './sync.ts';
import { listCakes, getCake, DomainError } from './catalog.ts';
import { createOrder, updateOrder, getOrder, mustOrder, type OrderInput, type Ctx } from './orders.ts';
import { isOpen, STATUS_LABEL } from './orderStates.ts';
import { activeSliceBakes, addSliceLine, mustBake } from './bakes.ts';
import { notify } from './notify.ts';
import { channelInfo } from '../channels/registry.ts';
import { localDate, localTime, daysBetween, isValidDate, isValidTime } from '../lib/time.ts';
import { sha256 } from '../lib/crypto.ts';
import { kg } from '../lib/money.ts';
import { log, errCode } from '../lib/log.ts';
import fs from 'node:fs';
import path from 'node:path';

export interface Proposal {
  id: number; chat_id: number; kind: 'new' | 'change' | 'maybe_existing' | 'paid' | 'slice'; order_id: number | null; bake_id?: number | null; payload: string; status: string;
  anchor_message_id: number | null; snoozed_upto: number | null; fingerprint: string; another: number; quote_text: string; created_at: number;
}

export function fingerprint(a: Pick<AgreementT, 'cakeId' | 'cakeName' | 'dueDate'>): string {
  return sha256(`${a.cakeId ?? a.cakeName.toLowerCase()}|${a.dueDate ?? ''}`).slice(0, 16);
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

export interface RunOpts { now: number; mediaDir?: string }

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

/** One pass over a chat's new messages. Returns the proposal id created, if any. */
export async function runChat(db: DB, ai: AiClient, chatId: number, o: RunOpts): Promise<number | null> {
  const chat = chatById(db, chatId);
  if (!chat) return null;
  const fresh = db.prepare('SELECT * FROM messages WHERE chat_id = ? AND id > ? ORDER BY sent_at, id').all(chatId, chat.ai_checked_upto) as Message[];
  if (!fresh.length) return null;
  const maxId = Math.max(...fresh.map((m) => m.id));
  const markChecked = () => db.prepare('UPDATE chats SET ai_checked_upto = ? WHERE id = ?').run(maxId, chatId);
  if (!chatAllowsAi(chat)) { markChecked(); return null; } // hidden, erased or never flagged: stays local (A33, A34)
  const live = fresh.some((m) => !m.backfill);
  // "Не зараз" hides only until a newer message arrives (A16)
  if (live) db.prepare("UPDATE proposals SET status = 'open' WHERE chat_id = ? AND status = 'snoozed' AND snoozed_upto < ?").run(chatId, maxId);
  await transcribeVoices(db, ai, fresh, o);
  const context = (db.prepare('SELECT * FROM messages WHERE chat_id = ? ORDER BY sent_at DESC, id DESC LIMIT 40').all(chatId) as Message[]).reverse();
  const linked = db.prepare("SELECT id, status FROM orders WHERE chat_id = ? AND status != 'cancelled' ORDER BY id DESC LIMIT 1").get(chatId) as { id: number; status: string } | undefined;
  const negatives = (db.prepare('SELECT excerpt FROM negative_examples ORDER BY id DESC LIMIT 10').all() as { excerpt: string }[]).map((r) => r.excerpt);
  const today = localDate(o.now);
  const sales = activeSliceBakes(db, today);
  const a = await ai.agreement({
    lines: lines(context), catalog: listCakes(db).map((c) => ({ id: c.id, name: c.name, name_pt: c.name_pt })),
    linkedOrder: linked ? linkedSummary(db, linked.id) : null, negatives, today, history: !live,
    sliceSales: sales.map((b) => `#${b.id} ${b.cake_name} ${b.due_date}, ${b.slice_g} g`),
  }, live ? 'proposal' : 'history');
  markChecked();
  if (a.kind === 'slices') {
    // "додати до розпродажу" (A114): a request for N slices of an active sale
    if (!live || !a.slices || a.slices < 1 || !sales.length) return null;
    const bake = sales.find((b) => b.cake_id === a.cakeId) ?? (sales.length === 1 ? sales[0] : undefined);
    if (!bake) return null;
    const fpS = sha256(`slice:${bake.id}`).slice(0, 24);
    const prev = db.prepare("SELECT id, status FROM proposals WHERE chat_id = ? AND kind = 'slice' AND bake_id = ? ORDER BY id DESC LIMIT 1").get(chatId, bake.id) as { id: number; status: string } | undefined;
    if (prev && prev.status !== 'snoozed' && prev.status !== 'open') return null;
    const pl = JSON.stringify(a);
    if (prev) { db.prepare("UPDATE proposals SET payload = ?, anchor_message_id = ?, quote_text = ?, status = 'open' WHERE id = ?").run(pl, maxId, a.quote.slice(0, 500), prev.id); return prev.id; }
    const id = Number(db.prepare(`INSERT INTO proposals(chat_id, kind, order_id, payload, anchor_message_id, fingerprint, quote_text, created_at, bake_id) VALUES (?,'slice',NULL,?,?,?,?,?,?)`)
      .run(chatId, pl, maxId, fpS, a.quote.slice(0, 500), o.now, bake.id).lastInsertRowid);
    notify(db, { dedupe: `proposal:${id}`, kind: 'proposal_slice', title: `${chat.title}: ${a.slices} шм. ${bake.cake_name}`, body: `Додати до розпродажу · ${channelInfo(chat.channel).label}`, link: `/bakes/${bake.id}`, channel: chat.channel }, o.now);
    return id;
  }
  if (a.kind === 'none' || !a.ownerAgreed && a.kind !== 'paid') return null;
  const fp = fingerprint(a);
  const anchor = maxId;
  const payload = JSON.stringify(a);
  const insert = (kind: Proposal['kind'], orderId: number | null, another = 0) => {
    if (db.prepare('SELECT 1 FROM negative_examples WHERE fingerprint = ?').get(fp)) return null;
    const prev = db.prepare("SELECT id, status FROM proposals WHERE chat_id = ? AND fingerprint = ? AND kind = ? AND status IN ('open','snoozed','rejected','accepted') ORDER BY id DESC LIMIT 1").get(chatId, fp, kind) as { id: number; status: string } | undefined;
    if (prev && (prev.status === 'rejected' || (prev.status === 'accepted' && kind !== 'change'))) return null;
    if (prev && prev.status !== 'accepted') {
      db.prepare('UPDATE proposals SET payload = ?, anchor_message_id = ?, quote_text = ? WHERE id = ?').run(payload, anchor, a.quote.slice(0, 500), prev.id);
      return prev.status === 'open' ? prev.id : null;
    }
    const id = Number(db.prepare(`INSERT INTO proposals(chat_id, kind, order_id, payload, anchor_message_id, fingerprint, another, quote_text, created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(chatId, kind, orderId, payload, anchor, fp, another, a.quote.slice(0, 500), o.now).lastInsertRowid);
    const ch = channelInfo(chat.channel).label;
    const title = kind === 'change' ? `${chat.title} хоче змінити замовлення` : kind === 'paid' ? `${chat.title} пише, що оплатив(ла)` : kind === 'maybe_existing' ? `Можливо, це вже замовлення: ${chat.title}` : `${chat.title} — ШІ знайшов домовленість`;
    notify(db, { dedupe: `proposal:${id}`, kind: `proposal_${kind}`, title, body: `${a.cakeName} · ${ch}`, link: `/chats/${chatId}`, channel: chat.channel }, o.now);
    return id;
  };
  if (!live) {
    // History import never proposes new orders; future agreements are listed for manual confirmation (A17)
    if (a.kind === 'new_order' && a.dueDate && isValidDate(a.dueDate) && daysBetween(today, a.dueDate) >= 0 && !linked) return insert('maybe_existing', null);
    return null;
  }
  if (a.kind === 'paid') return linked ? insert('paid', linked.id) : null;
  if (linked) {
    const order = getOrder(db, linked.id)!;
    const isSeparate = a.kind === 'new_order' && a.separateFromLinked && (a.cakeId !== order.cake_id || (a.dueDate !== null && a.dueDate !== order.due_date));
    if (isSeparate) return insert('new', null, 1); // A15
    if (!isOpen(order.status)) {
      // A19: after close a change is not proposed, only noted on the order
      if (a.kind === 'change' || a.kind === 'new_order') {
        db.prepare('INSERT INTO order_events(order_id, at, kind, text) VALUES (?,?,?,?)').run(order.id, o.now, 'note', `клієнт просить зміну після закриття: «${a.quoteUk || a.quote}»`.slice(0, 600));
      }
      return null;
    }
    return a.kind === 'change' || hasDiff(order, a) ? insert('change', order.id) : null; // A14
  }
  return a.kind === 'new_order' ? insert('new', null) : null;
}

function hasDiff(o: NonNullable<ReturnType<typeof getOrder>>, a: AgreementT): boolean {
  return (a.weightKg !== null && Math.round(a.weightKg * 1000) !== o.weight_g) || (a.dueDate !== null && a.dueDate !== o.due_date)
    || (a.decorEur !== null && Math.round(a.decorEur * 100) !== o.decor_cents);
}

/** Pre-filled modal values from a proposal. */
export function proposalInput(db: DB, p: Proposal): OrderInput & { cakeName: string } {
  const a = JSON.parse(p.payload) as AgreementT;
  const cake = a.cakeId ? getCake(db, a.cakeId) : undefined;
  return {
    cakeId: cake && !cake.archived ? cake.id : 0, cakeName: a.cakeName,
    weightG: a.weightKg ? Math.round(a.weightKg * 1000) : null, qty: a.qty,
    packagingLabel: a.packagingLabel, packagingCents: a.packagingEur ? Math.round(a.packagingEur * 100) : 0,
    decorLabel: a.decorLabel, decorCents: a.decorEur ? Math.round(a.decorEur * 100) : 0,
    dueDate: a.dueDate && isValidDate(a.dueDate) ? a.dueDate : '', dueTime: a.dueTime && isValidTime(a.dueTime) ? a.dueTime : '12:00',
    recipient: a.recipient, chatId: p.chat_id,
  };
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
    if (p.status === 'rejected' || p.status === 'dismissed') throw new DomainError('proposal_closed', 'Пропозицію вже відхилено', 409);
    const r = createOrder(db, { ...input, chatId: p.chat_id }, { ...ctx, source: 'ai', proposalId: id });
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
    return p.order_id;
  });
}

export function openProposals(db: DB, chatId?: number): Proposal[] {
  return db.prepare(`SELECT * FROM proposals WHERE status = 'open' ${chatId ? 'AND chat_id = ?' : ''} ORDER BY created_at DESC`).all(...(chatId ? [chatId] : [])) as Proposal[];
}

/** Slice requests the AI found for one sale (A114: "ШІ знайшов у чатах ще N запити — додати"). */
export function sliceRequests(db: DB, bakeId: number): (Proposal & { slices: number; chatTitle: string; channel: string })[] {
  const rows = db.prepare(`SELECT p.*, c.title AS chatTitle, c.channel AS channel FROM proposals p JOIN chats c ON c.id = p.chat_id
    WHERE p.kind = 'slice' AND p.bake_id = ? AND p.status = 'open' ORDER BY p.id`).all(bakeId) as (Proposal & { chatTitle: string; channel: string })[];
  return rows.map((r) => ({ ...r, slices: (JSON.parse(r.payload) as AgreementT).slices ?? 1 }));
}

/** Adds one found request as a buyer line; the chat is linked to it (its client, channel, chat). Idempotent per proposal. */
export function acceptSliceRequest(db: DB, id: number, ctx: Ctx, slices?: number): { orderId: number; warning: string | null } {
  return tx(db, () => {
    const p = getProposal(db, id);
    if (!p || p.kind !== 'slice' || !p.bake_id) throw new DomainError('proposal_gone', 'Запит уже оброблено', 410);
    if (p.status === 'accepted') {
      const o = db.prepare('SELECT id FROM orders WHERE proposal_id = ?').get(id) as { id: number } | undefined;
      if (o) return { orderId: o.id, warning: null };
    }
    if (p.status !== 'open' && p.status !== 'snoozed') throw new DomainError('proposal_gone', 'Запит уже оброблено', 410);
    mustBake(db, p.bake_id);
    const chat = chatById(db, p.chat_id);
    const n = slices ?? (JSON.parse(p.payload) as AgreementT).slices ?? 1;
    const r = addSliceLine(db, p.bake_id, { slices: n, chatId: p.chat_id, clientId: chat?.client_id ?? null, clientName: chat?.title, proposalId: id, source: 'ai' }, ctx);
    db.prepare("UPDATE proposals SET status = 'accepted', decided_at = ?, order_id = ? WHERE id = ?").run(ctx.now, r.orderId, id);
    return r;
  });
}

export function acceptAllSliceRequests(db: DB, bakeId: number, ctx: Ctx): { added: number; warning: string | null } {
  return tx(db, () => {
    let warning: string | null = null; let added = 0;
    for (const p of sliceRequests(db, bakeId)) { warning = acceptSliceRequest(db, p.id, ctx).warning; added++; }
    return { added, warning };
  });
}
