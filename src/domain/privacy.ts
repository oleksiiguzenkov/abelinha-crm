// Erasure and access (A85, A86, A89). The ledger lives outside the DB so a restore can re-apply it.
import fs from 'node:fs';
import path from 'node:path';
import type { DB } from '../db/index.ts';
import { tx } from '../db/index.ts';
import { DomainError } from './catalog.ts';
import { sha256 } from '../lib/crypto.ts';
import { log } from '../lib/log.ts';

export interface PrivacyPaths { mediaDir: string; ledger: string }

function chatKey(channel: string, externalId: string) { return sha256(`${channel}:${externalId}`); }

function eraseChatRows(db: DB, chatId: number, p: PrivacyPaths): void {
  const media = db.prepare('SELECT media_path FROM messages WHERE chat_id = ? AND media_path IS NOT NULL').all(chatId) as { media_path: string }[];
  const quotes = db.prepare('SELECT quote_text FROM proposals WHERE chat_id = ?').all(chatId) as { quote_text: string }[];
  for (const q of quotes) if (q.quote_text) db.prepare('DELETE FROM negative_examples WHERE excerpt = ?').run(q.quote_text.slice(0, 300));
  db.prepare('DELETE FROM messages WHERE chat_id = ?').run(chatId);
  db.prepare('DELETE FROM proposals WHERE chat_id = ?').run(chatId);
  db.prepare('DELETE FROM outbox WHERE chat_id = ?').run(chatId);
  // exactly this chat (/chats/1, /chats/1?…, /chats/1#…), never /chats/10
  db.prepare("DELETE FROM notifications WHERE link = ? OR link LIKE ? OR link LIKE ?").run(`/chats/${chatId}`, `/chats/${chatId}?%`, `/chats/${chatId}#%`);
  db.prepare("UPDATE chats SET erased = 1, title = 'стерто', phone = NULL, handle = NULL, client_id = NULL, unread = 0, lang = NULL, jev_last = NULL, gate_skipped_on = NULL WHERE id = ?").run(chatId);
  for (const m of media) { try { fs.rmSync(path.join(p.mediaDir, m.media_path), { force: true }); } catch { /* already gone */ } }
  try { fs.rmSync(path.join(p.mediaDir, String(chatId)), { recursive: true, force: true }); } catch { /* none */ }
}

function anonymiseOrders(db: DB, where: string, arg: number, p: PrivacyPaths): void {
  const orders = db.prepare(`SELECT id, reference_media FROM orders WHERE ${where}`).all(arg) as { id: number; reference_media: string }[];
  for (const o of orders) {
    for (const f of JSON.parse(o.reference_media) as string[]) { try { fs.rmSync(path.join(p.mediaDir, f), { force: true }); } catch { /* gone */ } }
    db.prepare(`UPDATE orders SET client_id = NULL, chat_id = NULL, recipient = '', notes = '', reference_media = '[]', message_flag = NULL, anonymized = 1 WHERE id = ?`).run(o.id);
    db.prepare(`UPDATE order_events SET text = CASE kind WHEN 'changed' THEN 'змінено (текст стерто).' WHEN 'note' THEN 'нотатка (текст стерто).' ELSE text END WHERE order_id = ?`).run(o.id);
    db.prepare('DELETE FROM notifications WHERE link LIKE ?').run(`/orders/${o.id}%`);
  }
}

function appendLedger(p: PrivacyPaths, entry: object): void {
  fs.mkdirSync(path.dirname(p.ledger), { recursive: true, mode: 0o700 });
  fs.appendFileSync(p.ledger, JSON.stringify(entry) + '\n', { mode: 0o600 });
}

/** Client erasure: messages and media of their chats, chat marked "стерто", orders anonymised but kept in totals. */
export function eraseClient(db: DB, clientId: number, p: PrivacyPaths, now: number): void {
  const chats = tx(db, () => {
    const c = db.prepare('SELECT id FROM clients WHERE id = ?').get(clientId);
    if (!c) throw new DomainError('not_found', 'Клієнта не знайдено', 404);
    const chats = db.prepare('SELECT id, channel, external_id FROM chats WHERE client_id = ?').all(clientId) as { id: number; channel: string; external_id: string }[];
    anonymiseOrders(db, 'client_id = ?', clientId, p);
    for (const ch of chats) { anonymiseOrders(db, 'chat_id = ?', ch.id, p); eraseChatRows(db, ch.id, p); }
    db.prepare('DELETE FROM clients WHERE id = ?').run(clientId);
    return chats;
  });
  appendLedger(p, { at: now, clientId, chats: chats.map((c) => chatKey(c.channel, c.external_id)) });
  log('client_erased', { id: clientId, count: chats.length });
}

/** Erase one chat (e.g. a friend's): everything stored from it. */
export function eraseChat(db: DB, chatId: number, p: PrivacyPaths, now: number): void {
  const ch = tx(db, () => {
    const ch = db.prepare('SELECT id, channel, external_id FROM chats WHERE id = ?').get(chatId) as { id: number; channel: string; external_id: string } | undefined;
    if (!ch) throw new DomainError('not_found', 'Чат не знайдено', 404);
    anonymiseOrders(db, 'chat_id = ?', chatId, p);
    eraseChatRows(db, chatId, p);
    return ch;
  });
  appendLedger(p, { at: now, chats: [chatKey(ch.channel, ch.external_id)] });
}

/** The owner lifts the "стерто" mark; sync stores new messages again. */
export function unmarkErased(db: DB, chatId: number): void {
  db.prepare('UPDATE chats SET erased = 0 WHERE id = ?').run(chatId);
}

/** Re-apply every recorded erasure (after a restore). */
export function reapplyLedger(db: DB, p: PrivacyPaths): number {
  if (!fs.existsSync(p.ledger)) return 0;
  let n = 0;
  const all = db.prepare('SELECT id, channel, external_id FROM chats').all() as { id: number; channel: string; external_id: string }[];
  const byKey = new Map(all.map((c) => [chatKey(c.channel, c.external_id), c.id]));
  for (const line of fs.readFileSync(p.ledger, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const e = JSON.parse(line) as { clientId?: number; chats?: string[] };
    tx(db, () => {
      if (e.clientId && db.prepare('SELECT 1 FROM clients WHERE id = ?').get(e.clientId)) {
        anonymiseOrders(db, 'client_id = ?', e.clientId, p);
        db.prepare('UPDATE chats SET client_id = NULL WHERE client_id = ?').run(e.clientId);
        db.prepare('DELETE FROM clients WHERE id = ?').run(e.clientId); n++;
      }
      for (const k of e.chats ?? []) {
        const id = byKey.get(k);
        if (id) { anonymiseOrders(db, 'chat_id = ?', id, p); eraseChatRows(db, id, p); n++; }
      }
    });
  }
  return n;
}

/** Access request (GDPR 15): everything stored about a client. */
export function exportClient(db: DB, clientId: number) {
  const client = db.prepare('SELECT id, name, notes, lang, created_at FROM clients WHERE id = ?').get(clientId);
  if (!client) throw new DomainError('not_found', 'Клієнта не знайдено', 404);
  const chats = (db.prepare('SELECT id, channel, title, phone, handle FROM chats WHERE client_id = ?').all(clientId) as { id: number }[])
    .map((c) => ({ ...c, messages: db.prepare('SELECT direction, text, transcript, translation_uk, order_id, sent_at, media_kind FROM messages WHERE chat_id = ? ORDER BY sent_at').all(c.id) }));
  const orders = (db.prepare('SELECT id, cake_name, unit, weight_g, qty, real_weight_g, due_date, due_time, recipient, notes, status, final_price_cents, prepaid_cents FROM orders WHERE client_id = ?').all(clientId) as { id: number }[])
    .map((o) => ({ ...o, extra_products: db.prepare('SELECT name, qty, base_unit FROM order_items WHERE order_id = ? ORDER BY position').all(o.id) }));
  return { exported_at: new Date().toISOString(), controller: 'Abelinha Feliz, Setúbal', client, chats, orders };
}
