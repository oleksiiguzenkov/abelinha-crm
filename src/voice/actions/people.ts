// Group B by voice: clients and chats. A hidden chat is never read, written to or changed (owner 2026-12-17).
import { getClient, updateClient, mergeClients } from '../../domain/clients.ts';
import { queueSend } from '../../domain/outbox.ts';
import { setHidden, chatById, type Message } from '../../domain/sync.ts';
import { linkMessage } from '../../domain/messageLinks.ts';
import { replyFromText, LANGS } from '../../domain/reply.ts';
import { cleanText, type Order } from '../../domain/orders.ts';
import { DomainError } from '../../domain/catalog.ts';
import { isOpen } from '../../domain/orderStates.ts';
import { getSettings } from '../../domain/settings.ts';
import { clientChats, clientName, type ChatRow } from '../match.ts';
import { nameCase } from '../words.ts';
import { type Act, type Step, type Handler, ask, tell, isStep, card, pickClient, dryRun, orderChoice, orderWhat, liveChat, staleUnless } from '../flow.ts';
import type { Draft } from '../dialogue.ts';

const CHANNEL: Record<string, string> = { whatsapp: 'WhatsApp', telegram: 'Telegram', instagram: 'Instagram' };
const clientLink = (id: number) => ({ href: `/clients/${id}`, label: 'Відкрити клієнта' });
const unknown = (n: string): Step => tell(`${nameCase(n, 'gen')} немає серед клієнтів.`);

/** The client's one usable chat, a question which, or why none. */
function pickChat(a: Act, d: Draft): { chat: ChatRow; clientId: number } | Step {
  const c = pickClient(a, d, { askSay: 'Кому?' });
  if (isStep(c)) return c;
  if (typeof c !== 'number') return unknown(c.unknown);
  const chats = clientChats(a.db, c);
  if (d.picks.chat) { const x = chats.usable.find((y) => y.id === d.picks.chat); if (x) return { chat: x, clientId: c }; delete d.picks.chat; }
  if (!chats.usable.length) return tell(chats.hidden ? 'Цей чат прихований — Абелинья його не читає і нічого туди не пише.' : `${clientName(a.db, c)}: чату немає.`, clientLink(c));
  if (chats.usable.length === 1) return { chat: chats.usable[0], clientId: c };
  return { t: 'choose', key: 'chat', say: 'У який чат?', choices: chats.usable.slice(0, 6).map((x) => ({ id: x.id, label: CHANNEL[x.channel] ?? x.channel, sub: x.title })) };
}

export const chatReply: Handler = async (a, d) => {
  const r = pickChat(a, d);
  if (isStep(r)) return r;
  if (!d.slots.text?.trim()) return ask('text', 'Що написати?');
  const words = d.slots.text.trim();
  if (words.length > 2000) return tell('Повідомлення задовге — до 2000 символів.');
  const tr = await replyFromText(a.db, a.ai, r.chat.id, words);
  const why = dryRun(a, () => { queueSend(a.db, r.chat.id, tr.text, a.now, a.settings); });
  if (why) return tell(`${why}.`, { href: `/chats/${r.chat.id}`, label: 'Відкрити чат' });
  const name = clientName(a.db, r.clientId);
  const text = tr.text;
  return {
    t: 'card',
    card: card(`Повідомлення: ${name}`, [text, tr.lang !== 'uk' ? `Українською: ${tr.uk}` : '', `${CHANNEL[r.chat.channel] ?? r.chat.channel}${tr.lang !== 'uk' ? ` · ${LANGS[tr.lang] ?? tr.lang}` : ''}`], { confirm: 'Так, надіслати', danger: true }),
    say: `Надіслати повідомлення для ${nameCase(name, 'gen')}: ${tr.lang === 'uk' ? text : tr.uk}?`,
    run: (b) => {
      liveChat(b.db, r.chat.id);
      queueSend(b.db, r.chat.id, text, b.now, getSettings(b.db));
      b.onQueued?.();
      return { say: 'Повідомлення поставлено в чергу на надсилання.', link: { href: `/chats/${r.chat.id}`, label: 'Відкрити чат' } };
    },
  };
};

export const chatHide: Handler = (a, d) => {
  const r = pickChat(a, d);
  if (isStep(r)) return r;
  return {
    t: 'card', card: card('Приховати чат', [`${CHANNEL[r.chat.channel] ?? r.chat.channel} · ${r.chat.title}`, 'Нові повідомлення цього чату не зберігатимуться і не підуть у ШІ.']),
    say: `Приховати чат ${r.chat.title}?`,
    run: (b) => { const c = chatById(b.db, r.chat.id); if (!c || c.hidden) return { say: 'Цей чат уже прихований.' }; liveChat(b.db, r.chat.id); setHidden(b.db, r.chat.id, true); return { say: 'Чат приховано.', link: { href: '/chats', label: 'Чати' } }; },
  };
};

export const chatLink: Handler = (a, d) => {
  const r = pickChat(a, d);
  if (isStep(r)) return r;
  const msg = a.db.prepare('SELECT * FROM messages WHERE chat_id = ? AND deleted_at IS NULL ORDER BY sent_at DESC, id DESC LIMIT 1').get(r.chat.id) as Message | undefined;
  if (!msg) return tell('У цьому чаті немає повідомлень.');
  const orders = (a.db.prepare('SELECT * FROM orders WHERE chat_id = ? ORDER BY due_date, id').all(r.chat.id) as Order[]).filter((o) => isOpen(o.status) || o.id === d.slots.orderNo);
  let o = d.picks.order ? orders.find((x) => x.id === d.picks.order) : d.slots.orderNo !== null ? orders.find((x) => x.id === d.slots.orderNo) : undefined;
  if (!o && d.slots.orderNo !== null) return tell('Такого замовлення в цьому чаті немає.');
  if (!o) {
    if (!orders.length) return tell('У цього чату немає відкритих замовлень.', { href: `/chats/${r.chat.id}`, label: 'Відкрити чат' });
    if (orders.length > 1) return { t: 'choose', key: 'order', say: 'До якого замовлення?', choices: orders.slice(0, 6).map((x) => orderChoice(a.db, x)) };
    o = orders[0];
  }
  const ord = o;
  return {
    t: 'card', card: card('Привʼязати повідомлення', [`Останнє повідомлення: «${(msg.text || msg.transcript || '(медіа)').slice(0, 160)}»`, `До замовлення: ${orderWhat(ord)}`]),
    say: `Привʼязати останнє повідомлення до замовлення ${ord.cake_name}?`,
    run: (b) => {
      liveChat(b.db, r.chat.id);
      const m = b.db.prepare('SELECT 1 FROM messages WHERE id = ? AND chat_id = ? AND deleted_at IS NULL').get(msg.id, r.chat.id);
      if (!m) throw new DomainError('message_gone', 'Цього повідомлення вже немає', 409);
      linkMessage(b.db, r.chat.id, msg.id, ord.id); return { say: 'Привʼязала.', link: { href: `/chats/${r.chat.id}`, label: 'Відкрити чат' } }; },
  };
};

export const clientEdit: Handler = (a, d) => {
  const c = pickClient(a, d, { askSay: 'Якого клієнта змінити?' });
  if (isStep(c)) return c;
  if (typeof c !== 'number') return unknown(c.unknown);
  const cl = getClient(a.db, c)!;
  const field = d.slots.field === 'name' ? 'name' : d.slots.field === 'notes' || d.slots.text ? 'notes' : null;
  if (!field) return ask('field', 'Що змінити: імʼя чи нотатки?');
  if (!d.slots.text?.trim()) return ask('text', field === 'name' ? 'Яке нове імʼя?' : 'Що записати в нотатки?');
  let v: string;
  try {
    v = field === 'name' ? cleanText(d.slots.text, 120, 'name') : cleanText([cl.notes.trimEnd(), d.slots.text.trim()].filter(Boolean).join('\n'), 2000, 'notes');
  } catch (e) { if (e instanceof DomainError) return tell(`${e.message}.`); throw e; }
  if (!v) return ask('text', 'Яке нове імʼя?');
  return {
    t: 'card', card: card(field === 'name' ? 'Нове імʼя' : 'Нотатки клієнта', [cl.name, field === 'name' ? `Стане: ${v}` : `Додати: ${d.slots.text.trim()}`]),
    say: field === 'name' ? `Перейменувати ${cl.name} на ${v}?` : `Додати в нотатки ${nameCase(cl.name, 'gen')}: ${d.slots.text.trim()}?`,
    run: (b) => {
      const now = getClient(b.db, cl.id);
      if (!now) throw new DomainError('client_gone', 'Цього клієнта вже немає', 409);
      staleUnless(field === 'name' ? now.name === cl.name : now.notes === cl.notes);
      updateClient(b.db, cl.id, field === 'name' ? { name: v } : { notes: v }); return { say: 'Записала.', link: clientLink(cl.id) }; },
  };
};

export const clientMerge: Handler = (a, d) => {
  const keep = pickClient(a, d, { askSay: 'Кого залишити?' });
  if (isStep(keep)) return keep;
  if (typeof keep !== 'number') return unknown(keep.unknown);
  const other = pickClient(a, d, { key: 'client2', askSay: 'Кого приєднати?' });
  if (isStep(other)) return other;
  if (typeof other !== 'number') return unknown(other.unknown);
  if (keep === other) return tell('Це той самий клієнт.');
  const k = getClient(a.db, keep)!; const m = getClient(a.db, other)!;
  return {
    t: 'card', card: card('Обʼєднати клієнтів', [`Залишиться: ${k.name}`, `Приєднається і зникне: ${m.name}`, 'Чати й замовлення перейдуть до першого.'], { confirm: 'Так, обʼєднати', danger: true }),
    say: `Обʼєднати ${m.name} з ${k.name}? ${m.name} зникне, чати й замовлення перейдуть до ${nameCase(k.name, 'gen')}.`,
    run: (b) => { mergeClients(b.db, keep, other); return { say: 'Клієнтів обʼєднано.', link: clientLink(keep) }; },
  };
};
