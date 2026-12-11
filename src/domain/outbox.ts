// Sending to a client happens only from a row created by the owner's POST (A45); the worker drains it.
import type { DB } from '../db/index.ts';
import { getAdapter, policyFor } from '../channels/registry.ts';
import { DomainError } from './catalog.ts';
import { cleanText } from './orders.ts';
import { chatById } from './sync.ts';
import type { Settings } from './settings.ts';
import { log, errCode } from '../lib/log.ts';

export function queueSend(db: DB, chatId: number, text: string, now: number, s: Settings): number {
  const chat = chatById(db, chatId);
  if (!chat || chat.erased) throw new DomainError('chat_missing', 'Чат недоступний', 409);
  if (chat.hidden) throw new DomainError('chat_hidden', 'Чат прихований', 409);
  const body = cleanText(text, 4000, 'text');
  if (!body) throw new DomainError('empty', 'Напишіть текст відповіді', 400, 'text');
  const st = db.prepare('SELECT status FROM channels WHERE id = ?').get(chat.channel) as { status: string } | undefined;
  if (st?.status !== 'connected') throw new DomainError('channel_down', 'Канал не підключено — підключіть його в «Ще → Підключення»', 409);
  const policy = policyFor(chat.channel, chat, now, s);
  if (!policy.allowed) throw new DomainError('window_closed', policy.reason ?? 'Надсилання недоступне', 409);
  return Number(db.prepare("INSERT INTO outbox(kind, channel, chat_id, text, tag, created_at) VALUES ('chat',?,?,?,?,?)")
    .run(chat.channel, chatId, body, policy.tag ?? null, now).lastInsertRowid);
}

export function queueSelf(db: DB, channel: string, text: string, now: number): void {
  db.prepare("INSERT INTO outbox(kind, channel, text, created_at) VALUES ('self',?,?,?)").run(channel, text, now);
}

export async function processOutbox(db: DB, now: () => number): Promise<number> {
  const rows = db.prepare("SELECT * FROM outbox WHERE status = 'pending' ORDER BY id LIMIT 20").all() as
    { id: number; kind: string; channel: string; chat_id: number | null; text: string; tag: string | null }[];
  let sent = 0;
  for (const r of rows) {
    const claimed = db.prepare("UPDATE outbox SET status = 'sending' WHERE id = ? AND status = 'pending'").run(r.id).changes;
    if (!claimed) continue;
    const a = getAdapter(r.channel);
    try {
      if (!a) throw new Error('no_adapter');
      if (r.kind === 'self') {
        if (!a.sendToSelf) throw new Error('no_self');
        await a.sendToSelf(r.text);
        db.prepare("UPDATE outbox SET status = 'sent', sent_at = ?, text = '' WHERE id = ?").run(now(), r.id);
      } else {
        const chat = chatById(db, r.chat_id!);
        if (!chat || chat.erased || chat.hidden) throw new Error('chat_unavailable');
        const res = await a.send(chat.external_id, r.text, { tag: r.tag ?? undefined });
        const mid = Number(db.prepare(`INSERT OR IGNORE INTO messages(chat_id, external_id, direction, sender, text, sent_at, order_id)
          VALUES (?,?,'out','Ви',?,?,(SELECT id FROM orders WHERE chat_id = ? AND status != 'cancelled' ORDER BY id DESC LIMIT 1))`)
          .run(chat.id, res.externalId, r.text, res.sentAt, chat.id).lastInsertRowid);
        db.prepare('UPDATE chats SET last_message_at = ?, unread = 0 WHERE id = ?').run(res.sentAt, chat.id);
        db.prepare("UPDATE outbox SET status = 'sent', sent_at = ?, message_id = ? WHERE id = ?").run(now(), mid || null, r.id);
      }
      sent++;
      log('outbox_sent', { id: r.id, channel: r.channel, kind: r.kind });
    } catch (e) {
      db.prepare("UPDATE outbox SET status = 'failed', error = ? WHERE id = ?").run(errCode(e) + ':' + String((e as Error).message ?? '').slice(0, 60), r.id);
      log('outbox_failed', { id: r.id, channel: r.channel, err: errCode(e) });
    }
  }
  return sent;
}
