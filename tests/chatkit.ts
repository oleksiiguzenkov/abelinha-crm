// Shared fixtures for chat/proposal tests.
import type { DB } from '../src/db/index.ts';
import type { IncomingMessage } from '../src/channels/types.ts';
import { ingest } from '../src/domain/sync.ts';
import { NOW } from './helpers.ts';

let seq = 0;
export function msg(o: Partial<IncomingMessage> = {}): IncomingMessage {
  seq++;
  return { chatExternalId: 'chat-ana', chatTitle: 'Ana Silva', externalId: `m${seq}`, direction: 'in', text: 'Olá', sentAt: NOW - 3600_000 + seq * 1000, ...o };
}

/** Ingest a conversation; returns the chat id. */
export function talk(db: DB, channel: string, lines: [('in' | 'out'), string][], o: { chat?: string; title?: string; now?: number; backfill?: boolean; at?: number } = {}): number {
  for (const [direction, text] of lines) {
    ingest(db, channel, msg({ direction, text, chatExternalId: o.chat ?? 'chat-ana', chatTitle: o.title ?? 'Ana Silva', ...(o.at ? { sentAt: o.at + ++seq * 1000 } : {}) }), { now: o.now ?? NOW, backfill: o.backfill });
  }
  return (db.prepare('SELECT id FROM chats WHERE channel = ? AND external_id = ?').get(channel, o.chat ?? 'chat-ana') as { id: number }).id;
}

export const AGREE: [('in' | 'out'), string][] = [
  ['in', 'Olá! Queria um fraisier de 2 kg para 2026-12-20 às 15:00, numa caixa, por favor'],
  ['out', 'Combinado! Fica 90 € + caixa 4 €'],
];
