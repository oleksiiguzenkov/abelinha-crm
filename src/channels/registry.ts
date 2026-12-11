// Channels are pluggable (spec §3.2): schema, UI and analytics iterate this registry.
import type { DB } from '../db/index.ts';
import type { ChannelAdapter, ChannelInfo, SendPolicy, ChatForPolicy } from './types.ts';
import type { Settings } from '../domain/settings.ts';

export const BUILTIN: ChannelInfo[] = [
  { id: 'telegram', label: 'Telegram', short: 'TG', color: '#2B7BB9' },
  { id: 'whatsapp', label: 'WhatsApp', short: 'WA', color: '#1F8A4C' },
  { id: 'instagram', label: 'Instagram', short: 'IG', color: '#C13584' },
];

const infos = new Map<string, ChannelInfo>(BUILTIN.map((c) => [c.id, c]));
const adapters = new Map<string, ChannelAdapter>();

export function registerChannel(info: ChannelInfo, adapter?: ChannelAdapter): void {
  infos.set(info.id, info);
  if (adapter) adapters.set(info.id, adapter);
}
export function unregisterChannel(id: string): void {
  if (!BUILTIN.some((b) => b.id === id)) infos.delete(id);
  adapters.delete(id);
}
export function setAdapter(adapter: ChannelAdapter): void { adapters.set(adapter.info.id, adapter); }
export function getAdapter(id: string): ChannelAdapter | undefined { return adapters.get(id); }
export function channels(): ChannelInfo[] { return [...infos.values()]; }
export function channelInfo(id: string | null | undefined): ChannelInfo {
  return (id && infos.get(id)) || { id: id ?? 'manual', label: 'Вручну', short: '—', color: '#76625A' };
}

/** Rows in `channels` for every registered channel (no schema change per channel). */
export function ensureChannels(db: DB): void {
  const ins = db.prepare('INSERT OR IGNORE INTO channels(id) VALUES (?)');
  for (const c of infos.values()) ins.run(c.id);
}

export const HOUR = 3600_000;
export const DAY = 24 * HOUR;

/** Instagram messaging window (spec §3.2, O1): < 24 h standard, < 7 d with HUMAN_AGENT, then closed. */
export function instagramPolicy(chat: ChatForPolicy, now: number, s: Settings): SendPolicy {
  if (chat.last_inbound_at === null) return { allowed: false, reason: 'Клієнт ще не писав в Instagram — Meta дозволяє лише відповідати.' };
  const elapsed = now - chat.last_inbound_at;
  const std = s.igStandardHours * HOUR;
  const human = s.igHumanAgentDays * DAY;
  if (elapsed < std) return { allowed: true, remainingMs: std - elapsed };
  if (elapsed < human) return { allowed: true, tag: 'HUMAN_AGENT', remainingMs: human - elapsed };
  return { allowed: false, reason: `Вікно Instagram закрите: клієнт писав понад ${s.igHumanAgentDays} днів тому.` };
}

export function policyFor(channelId: string, chat: ChatForPolicy, now: number, s: Settings): SendPolicy {
  const a = adapters.get(channelId);
  if (a) return a.sendPolicy(chat, now, s);
  if (channelId === 'instagram') return instagramPolicy(chat, now, s);
  return { allowed: true };
}
