// Message ingest from any channel (A20, A32, A33, A37, A38). Idempotent per (chat, external id).
import fs from 'node:fs';
import path from 'node:path';
import type { DB } from '../db/index.ts';
import type { IncomingMessage } from '../channels/types.ts';
import { channelInfo } from '../channels/registry.ts';
import { prefilterHit } from './prefilter.ts';
import { notify } from './notify.ts';
import { minusOneMonth, localDate, localTime, zonedToUtc } from '../lib/time.ts';
import { canonicalPhone } from '../lib/phone.ts';
import { ensurePrivateDir } from '../db/index.ts';
import { log } from '../lib/log.ts';

export interface Chat {
  id: number; channel: string; external_id: string; title: string; is_group: number; phone: string | null; handle: string | null;
  client_id: number | null; hidden: number; erased: number; prefilter_hit: number; last_message_at: number | null;
  last_inbound_at: number | null; unread: number; ai_checked_upto: number; lang: string | null;
  jev_last: string | null; gate_skipped_on: string | null;
}
export interface Message {
  id: number; chat_id: number; external_id: string; direction: 'in' | 'out'; sender: string; text: string; media_kind: string | null;
  media_path: string | null; transcript: string | null; sent_at: number; edited_at: number | null; deleted_at: number | null; order_id: number | null; backfill: number;
  handled: number; translation_uk: string | null; lang: string | null;
}

/** First connection keeps one calendar month: same wall time one month earlier, inclusive. */
export function backfillCutoff(now: number): number {
  return zonedToUtc(minusOneMonth(localDate(now)), localTime(now));
}

const MEDIA_WORD: Record<string, string> = { photo: '📷 Фото', voice: '🎤 Голосове', video: '🎬 Відео', document: '📎 Файл', sticker: 'Стікер' };

export interface IngestOpts { now: number; backfill?: boolean; mediaDir?: string }
export type IngestResult = 'inserted' | 'duplicate' | 'updated' | 'skipped_erased' | 'skipped_hidden' | 'skipped_unknown' | 'skipped_old';

export function ingest(db: DB, channel: string, m: IncomingMessage, o: IngestOpts): IngestResult {
  if (o.backfill && m.sentAt < backfillCutoff(o.now)) return 'skipped_old';
  return db.transaction((): IngestResult => {
    let chat = db.prepare('SELECT * FROM chats WHERE channel = ? AND external_id = ?').get(channel, m.chatExternalId) as Chat | undefined;
    if (chat?.erased) return 'skipped_erased';
    if (!chat && m.deleted) return 'skipped_unknown';
    const phone = canonicalPhone(m.phone ?? null);
    if (!chat) {
      // no name known yet: the number (or @handle) stands in, so a chat is never a blank «?»; the real name replaces it later
      const title = m.chatTitle.trim() || phone || (m.handle ? `@${m.handle}` : '');
      const id = Number(db.prepare('INSERT INTO chats(channel, external_id, title, is_group, phone, handle) VALUES (?,?,?,?,?,?)')
        .run(channel, m.chatExternalId, title.slice(0, 200), m.isGroup ? 1 : 0, phone, m.handle ?? null).lastInsertRowid);
      chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(id) as Chat;
    } else if (!chat.title && phone) {
      db.prepare('UPDATE chats SET title = ? WHERE id = ?').run(phone, chat.id);
      chat = { ...chat, title: phone };
    }
    const existing = db.prepare('SELECT * FROM messages WHERE chat_id = ? AND external_id = ?').get(chat.id, m.externalId) as Message | undefined;
    if (existing) {
      const changedText = m.text !== existing.text && (m.editedAt || m.text !== '');
      if (m.deleted && !existing.deleted_at) {
        db.prepare('UPDATE messages SET deleted_at = ? WHERE id = ?').run(o.now, existing.id);
        flagOrder(db, existing.order_id, 'deleted');
        return 'updated';
      }
      if (changedText && m.editedAt) {
        db.prepare('UPDATE messages SET text = ?, edited_at = ?, translation_uk = NULL, lang = NULL WHERE id = ?').run(m.text, m.editedAt, existing.id);
        flagOrder(db, existing.order_id, 'edited');
        db.prepare('UPDATE chats SET ai_checked_upto = MIN(ai_checked_upto, ?) WHERE id = ?').run(existing.id - 1, chat.id);
        return 'updated';
      }
      return 'duplicate';
    }
    if (m.deleted) return 'skipped_unknown'; // the deletion of a message never stored (it came while the chat was hidden) is not a new message
    if (chat.hidden) return 'skipped_hidden'; // owner 2026-12-17: nothing new is kept from a hidden chat, neither text nor files
    let mediaPath: string | null = null;
    // a new message belongs to no order until an order is created or a change / payment is confirmed (spec 2026-12-11 §2)
    const r = db.prepare(`INSERT INTO messages(chat_id, external_id, direction, sender, text, media_kind, sent_at, backfill)
      VALUES (?,?,?,?,?,?,?,?)`).run(chat.id, m.externalId, m.direction, (m.sender ?? '').slice(0, 120), m.text, m.mediaKind ?? null, m.sentAt, o.backfill ? 1 : 0);
    const msgId = Number(r.lastInsertRowid);
    if (m.media && o.mediaDir) {
      const dir = path.join(o.mediaDir, String(chat.id));
      ensurePrivateDir(dir);
      const ext = m.media.ext.replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'bin';
      mediaPath = path.join(String(chat.id), `${msgId}.${ext}`);
      fs.writeFileSync(path.join(o.mediaDir, mediaPath), m.media.data, { mode: 0o600 });
      db.prepare('UPDATE messages SET media_path = ? WHERE id = ?').run(mediaPath, msgId);
    }
    const hit = prefilterHit(m.text) ? 1 : 0;
    db.prepare(`UPDATE chats SET title = CASE WHEN ? != '' THEN ? ELSE title END, last_message_at = MAX(COALESCE(last_message_at, 0), ?),
        last_inbound_at = CASE WHEN ? = 'in' THEN MAX(COALESCE(last_inbound_at, 0), ?) ELSE last_inbound_at END,
        unread = unread + CASE WHEN ? = 'in' AND ? = 0 THEN 1 ELSE 0 END, prefilter_hit = MAX(prefilter_hit, ?) WHERE id = ?`)
      .run(m.chatTitle, m.chatTitle.slice(0, 200), m.sentAt, m.direction, m.sentAt, m.direction, o.backfill ? 1 : 0, hit, chat.id);
    // a push with what was written (owner 2026-12-14): live incoming only, never a hidden chat or a catch-up of old messages
    if (m.direction === 'in' && !o.backfill && !chat.hidden && m.sentAt >= o.now - 15 * 60_000) {
      const who = (m.chatTitle.trim() || chat.title || 'Новий чат').slice(0, 60);
      const what = m.text.trim() || MEDIA_WORD[m.mediaKind ?? ''] || 'Нове повідомлення';
      notify(db, { dedupe: `msg:${msgId}`, kind: 'message', title: `${who} · ${channelInfo(channel)?.label ?? channel}`,
        body: what.length > 160 ? `${what.slice(0, 159)}…` : what, link: `/chats/${chat.id}`, channel }, o.now);
      // a phone push only: the chat list already counts unread messages, so it never adds to the in-app bell
      db.prepare("UPDATE notifications SET read_at = created_at WHERE dedupe = ?").run(`msg:${msgId}`);
    }
    return 'inserted';
  })();
}

function flagOrder(db: DB, orderId: number | null, what: 'edited' | 'deleted') {
  if (!orderId) return;
  db.prepare('UPDATE orders SET message_flag = ? WHERE id = ?').run(what === 'edited' ? 'повідомлення змінено' : 'повідомлення видалено', orderId);
}

export function chatById(db: DB, id: number): Chat | undefined { return db.prepare('SELECT * FROM chats WHERE id = ?').get(id) as Chat | undefined; }
export function chatMessages(db: DB, chatId: number, limit = 200): Message[] {
  return (db.prepare('SELECT * FROM messages WHERE chat_id = ? ORDER BY sent_at DESC, id DESC LIMIT ?').all(chatId, limit) as Message[]).reverse();
}
export function setHidden(db: DB, chatId: number, hidden: boolean): void {
  db.prepare('UPDATE chats SET hidden = ? WHERE id = ?').run(hidden ? 1 : 0, chatId);
}
/** False for a hidden or erased chat: its new messages are not stored, so their files are not even downloaded. A chat not seen yet is stored. */
export function keepsMessages(db: DB, channel: string, externalId: string): boolean {
  return !db.prepare('SELECT 1 FROM chats WHERE channel = ? AND external_id = ? AND (hidden = 1 OR erased = 1)').get(channel, externalId);
}
/** Chats that may be sent to AI/STT (A33, A44): not hidden, not erased, flagged by the prefilter or tied to a client. */
export function chatAllowsAi(c: Chat): boolean {
  return !c.hidden && !c.erased && (c.prefilter_hit === 1 || c.client_id !== null);
}

/** Other usable chats of the same client (A39: offered when the Instagram window is closed). */
export function otherChats(db: DB, chatId: number): Chat[] {
  const c = chatById(db, chatId);
  if (!c?.client_id) return [];
  return db.prepare('SELECT * FROM chats WHERE client_id = ? AND id != ? AND erased = 0 AND hidden = 0 ORDER BY last_message_at DESC').all(c.client_id, chatId) as Chat[];
}

// ---- session state (A37)
export function markChannelLost(db: DB, channel: string, now: number, err: string): void {
  const cur = db.prepare('SELECT status, lost_at FROM channels WHERE id = ?').get(channel) as { status: string; lost_at: number | null } | undefined;
  if (cur?.status === 'lost') return;
  db.prepare("UPDATE channels SET status = 'lost', lost_at = ?, last_error = ? WHERE id = ?").run(now, err.slice(0, 200), channel);
  const label = channelInfo(channel).label;
  notify(db, { dedupe: `lost:${channel}:${now}`, kind: 'channel_lost', title: `${label}: зʼєднання втрачено`, body: 'Підключіть знову в «Ще → Підключення».', link: '/more/connections', channel }, now);
  log('channel_lost', { channel });
}
export function markChannelConnected(db: DB, channel: string, now: number): { backfillFrom: number } {
  const cur = db.prepare('SELECT status, lost_at, connected_at FROM channels WHERE id = ?').get(channel) as { status: string; lost_at: number | null; connected_at: number | null };
  const from = cur.lost_at ?? (cur.connected_at ? now : backfillCutoff(now));
  db.prepare("UPDATE channels SET status = 'connected', connected_at = ?, lost_at = NULL, last_error = NULL WHERE id = ?").run(now, channel);
  return { backfillFrom: from };
}
