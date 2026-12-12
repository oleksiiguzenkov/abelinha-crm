// Messages belong to orders (spec 2026-12-11-jev-agreement-gate §2). The one place that links, unlinks and marks
// messages handled; the AI window reads only messages that are neither linked nor handled.
import type { DB } from '../db/index.ts';
import { DomainError } from './catalog.ts';
import type { Message } from './sync.ts';

/** The AI window: at most this many of the latest unlinked, unhandled, not-deleted messages. */
export const WINDOW = 30;

export function windowMessages(db: DB, chatId: number, limit = WINDOW): Message[] {
  return (db.prepare(`SELECT * FROM messages WHERE chat_id = ? AND order_id IS NULL AND handled = 0 AND deleted_at IS NULL
    ORDER BY sent_at DESC, id DESC LIMIT ?`).all(chatId, limit) as Message[]).reverse();
}

/** Link every still-free message of the chat with id ≤ uptoId (a message the owner linked elsewhere stays there). */
export function linkUpTo(db: DB, chatId: number, orderId: number, uptoId: number): number {
  return db.prepare('UPDATE messages SET order_id = ?, handled = 0 WHERE chat_id = ? AND order_id IS NULL AND id <= ?').run(orderId, chatId, uptoId).changes;
}

/** «Ні» on a proposal: the conversation up to its anchor is not proposed again. */
export function markHandled(db: DB, chatId: number, uptoId: number): number {
  return db.prepare('UPDATE messages SET handled = 1 WHERE chat_id = ? AND order_id IS NULL AND id <= ?').run(chatId, uptoId).changes;
}

export function maxMessageId(db: DB, chatId: number): number {
  return (db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM messages WHERE chat_id = ?').get(chatId) as { m: number }).m;
}

function mustMessage(db: DB, chatId: number, messageId: number): Message {
  const m = db.prepare('SELECT * FROM messages WHERE id = ? AND chat_id = ?').get(messageId, chatId) as Message | undefined;
  if (!m) throw new DomainError('not_found', 'Повідомлення не знайдено', 404);
  return m;
}

/** «Привʼязати до замовлення…»: only to an order of the same chat. */
export function linkMessage(db: DB, chatId: number, messageId: number, orderId: number): void {
  db.transaction(() => {
    mustMessage(db, chatId, messageId);
    const o = db.prepare('SELECT id FROM orders WHERE id = ? AND chat_id = ?').get(orderId, chatId);
    if (!o) throw new DomainError('order', 'Оберіть замовлення з цього чату', 400, 'orderId');
    db.prepare('UPDATE messages SET order_id = ?, handled = 0 WHERE id = ?').run(orderId, messageId);
  })();
}

/** «Відвʼязати»: the message is free again and the AI looks at it on the next pass. */
export function unlinkMessage(db: DB, chatId: number, messageId: number): void {
  db.transaction(() => {
    const m = mustMessage(db, chatId, messageId);
    db.prepare('UPDATE messages SET order_id = NULL, handled = 0 WHERE id = ?').run(m.id);
    db.prepare('UPDATE chats SET ai_checked_upto = MIN(ai_checked_upto, ?) WHERE id = ?').run(m.id - 1, chatId);
  })();
}

export function orderMessages(db: DB, orderId: number, limit = 200): Message[] {
  return (db.prepare('SELECT * FROM messages WHERE order_id = ? ORDER BY sent_at DESC, id DESC LIMIT ?').all(orderId, limit) as Message[]).reverse();
}
