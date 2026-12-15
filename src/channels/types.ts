import type { Settings } from '../domain/settings.ts';

export interface ChannelInfo { id: string; label: string; color: string; short: string }

export interface IncomingMessage {
  chatExternalId: string;
  chatTitle: string;
  isGroup?: boolean;
  phone?: string | null;
  handle?: string | null;
  externalId: string;
  direction: 'in' | 'out';
  sender?: string;
  text: string;
  sentAt: number;
  mediaKind?: 'voice' | 'photo' | 'file' | null;
  media?: { data: Buffer; ext: string } | null;
  editedAt?: number | null;
  deleted?: boolean;
}

export interface SendPolicy { allowed: boolean; tag?: 'HUMAN_AGENT'; reason?: string; remainingMs?: number }
export interface ChatForPolicy { last_inbound_at: number | null }

export interface ChannelAdapter {
  info: ChannelInfo;
  sendPolicy(chat: ChatForPolicy, now: number, s: Settings): SendPolicy;
  /** Sends one message; called only by the outbox worker for a row the user created. */
  send(chatExternalId: string, text: string, opts: { tag?: string }): Promise<{ externalId: string; sentAt: number }>;
  sendToSelf?(text: string): Promise<void>;
  /** «Відключити» or a new login: closes the connection for good, nothing more is received or saved from it */
  close?(): void;
}

export const OPEN_POLICY: SendPolicy = { allowed: true };
