// Adapters that need no live session library: fake (tests/dev), Instagram (HTTP + webhooks),
// and the WhatsApp human-pace sender used by the live Baileys adapter.
import { createHmac } from 'node:crypto';
import type { ChannelAdapter, ChannelInfo, IncomingMessage, SendPolicy, ChatForPolicy } from './types.ts';
import { instagramPolicy, BUILTIN } from './registry.ts';
import type { Settings } from '../domain/settings.ts';
import { safeEqual } from '../lib/crypto.ts';

export class FakeAdapter implements ChannelAdapter {
  sent: { chat: string; text: string; tag?: string }[] = [];
  self: string[] = [];
  fail = false;
  private n = 0;
  constructor(public info: ChannelInfo) {}
  sendPolicy(chat: ChatForPolicy, now: number, s: Settings): SendPolicy {
    return this.info.id === 'instagram' ? instagramPolicy(chat, now, s) : { allowed: true };
  }
  async send(chat: string, text: string, opts: { tag?: string }) {
    if (this.fail) throw new Error('send failed');
    this.sent.push({ chat, text, tag: opts.tag });
    return { externalId: `fake-out-${this.info.id}-${++this.n}-${Date.now()}`, sentAt: Date.now() };
  }
  async sendToSelf(text: string) { this.self.push(text); }
}
export function fakeAdapters(): Record<string, FakeAdapter> {
  return Object.fromEntries(BUILTIN.map((i) => [i.id, new FakeAdapter(i)]));
}

// ---- WhatsApp human pace (DR6, A40)
export interface PresenceSock {
  sendPresenceUpdate(type: 'composing' | 'paused', jid: string): Promise<void>;
  sendMessage(jid: string, content: { text: string }): Promise<{ key?: { id?: string | null } } | undefined>;
}
export async function humanSend(sock: PresenceSock, jid: string, text: string, s: Settings,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)), rand: () => number = Math.random): Promise<{ externalId: string; sentAt: number; delayMs: number }> {
  const delayMs = Math.round(s.waDelayMinMs + rand() * (s.waDelayMaxMs - s.waDelayMinMs));
  await sock.sendPresenceUpdate('composing', jid);
  await sleep(delayMs);
  await sock.sendPresenceUpdate('paused', jid);
  const r = await sock.sendMessage(jid, { text });
  return { externalId: r?.key?.id ?? `wa-${Date.now()}`, sentAt: Date.now(), delayMs };
}

// ---- Instagram (official API with Instagram Login; O1)
export const IG_GRAPH = 'https://graph.instagram.com/v23.0';

export function verifyInstagramSignature(raw: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!header || !header.startsWith('sha256=')) return false;
  const mac = createHmac('sha256', appSecret).update(raw).digest('hex');
  return safeEqual(header.slice(7), mac);
}

interface IgEntry { id?: string; messaging?: { sender?: { id?: string }; recipient?: { id?: string }; timestamp?: number; message?: { mid?: string; text?: string; is_echo?: boolean; is_deleted?: boolean; attachments?: { type?: string }[] } }[] }
export function parseInstagramWebhook(body: unknown, ownId: string | null): IncomingMessage[] {
  const out: IncomingMessage[] = [];
  const entries = (body as { entry?: IgEntry[] })?.entry;
  if (!Array.isArray(entries)) return out;
  for (const e of entries) {
    for (const ev of e.messaging ?? []) {
      const msg = ev.message; if (!msg?.mid) continue;
      const echo = !!msg.is_echo || (ownId !== null && ev.sender?.id === ownId);
      const peer = echo ? ev.recipient?.id : ev.sender?.id;
      if (!peer) continue;
      const att = msg.attachments?.[0]?.type;
      out.push({
        chatExternalId: peer, chatTitle: '', externalId: msg.mid, direction: echo ? 'out' : 'in', sender: echo ? 'Ви' : '',
        text: (msg.text ?? (att ? `[${att}]` : '')).slice(0, 10000), sentAt: ev.timestamp ?? Date.now(),
        mediaKind: att === 'audio' ? 'voice' : att === 'image' ? 'photo' : att ? 'file' : null, deleted: !!msg.is_deleted,
      });
    }
  }
  return out;
}

export class InstagramAdapter implements ChannelAdapter {
  info = BUILTIN.find((b) => b.id === 'instagram')!;
  constructor(private token: () => string | null, private fetchFn: typeof fetch = fetch) {}
  sendPolicy(chat: ChatForPolicy, now: number, s: Settings) { return instagramPolicy(chat, now, s); }
  async send(chat: string, text: string, opts: { tag?: string }) {
    const t = this.token();
    if (!t) throw new Error('instagram_not_connected');
    const body: Record<string, unknown> = { recipient: { id: chat }, message: { text } };
    if (opts.tag) { body.messaging_type = 'MESSAGE_TAG'; body.tag = opts.tag; }
    const r = await this.fetchFn(`${IG_GRAPH}/me/messages`, { method: 'POST', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`instagram_${r.status}`);
    const j = (await r.json()) as { message_id?: string };
    return { externalId: j.message_id ?? `ig-${Date.now()}`, sentAt: Date.now() };
  }
}
