// Live sessions (worker process only): Telegram user account via MTProto (teleproto, the maintained
// GramJS fork) and WhatsApp as a linked device via Baileys. Read-only except sends drained from the outbox.
import { kvGet, kvSet } from '../domain/kv.ts';
import type { DB } from '../db/index.ts';
import type { Config } from '../config.ts';
import type { ChannelAdapter, IncomingMessage } from './types.ts';
import { BUILTIN } from './registry.ts';
import { humanSend } from './adapters.ts';
import { encrypt, decrypt } from '../lib/crypto.ts';
import { getSettings } from '../domain/settings.ts';
import { keepsMessages } from '../domain/sync.ts';
import { log, errCode } from '../lib/log.ts';

export interface LiveCtx {
  db: DB;
  config: Config;
  key: Buffer;
  now: () => number;
  ingest: (channel: string, m: IncomingMessage, backfill: boolean) => void;
  lost: (channel: string, err: string) => void;
  connected: (channel: string) => { backfillFrom: number };
  /** erase a stored chat that should never have been ingested (a Telegram channel or bot) */
  forget: (channel: string, externalId: string) => void;
  /** give a chat its real name: the contact's name in the owner's phone, or a group's subject */
  retitle: (channel: string, externalId: string, title: string, authoritative: boolean) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function loginRow(db: DB, channel: string) {
  return db.prepare('SELECT * FROM channel_login WHERE channel = ?').get(channel) as
    { step: string; phone_enc: string | null; code_enc: string | null; password_enc: string | null } | undefined;
}
function setLogin(db: DB, channel: string, step: string, now: number, extra: { qr?: string | null; error?: string | null; hint?: string | null } = {}) {
  db.prepare(`INSERT INTO channel_login(channel, step, qr, error, hint, updated_at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(channel) DO UPDATE SET step = excluded.step, qr = excluded.qr, error = excluded.error, hint = excluded.hint, updated_at = excluded.updated_at`)
    .run(channel, step, extra.qr ?? null, extra.error ?? null, extra.hint ?? null, now);
}
/** The owner pressed «Почати знову» or «Відключити» during a login. teleproto passes this message through and stops. */
export const LOGIN_CANCELLED = 'AUTH_USER_CANCEL';
/** Every press of «Підключити», «Почати знову» and «Відключити» gets the next number. */
export const loginAttempt = (db: DB, channel: string): number => kvGet(db, `login_attempt:${channel}`, 0);
export const newLoginAttempt = (db: DB, channel: string, now: number): void => kvSet(db, `login_attempt:${channel}`, loginAttempt(db, channel) + 1, now);
/** What a connection may still do: nothing any more once it is closed or the owner pressed one of those buttons. */
function guard(ctx: LiveCtx, channel: string) {
  const mine = loginAttempt(ctx.db, channel);
  let closed = false;
  const alive = () => !closed && loginAttempt(ctx.db, channel) === mine;
  const live: LiveCtx = { ...ctx,
    ingest: (...a) => { if (alive()) ctx.ingest(...a); },
    retitle: (...a) => { if (alive()) ctx.retitle(...a); },
    forget: (...a) => { if (alive()) ctx.forget(...a); },
  };
  return { alive, live, close: () => { closed = true; } };
}
/** Waits until the web UI stores the requested login field (phone / code / password). `error` is why the previous answer was refused. */
async function waitField(ctx: LiveCtx, channel: string, field: 'phone' | 'code' | 'password', extra: { error?: string | null; hint?: string | null } = {}, cancelled: () => boolean = () => false): Promise<string> {
  ctx.db.prepare(`UPDATE channel_login SET ${field}_enc = NULL WHERE channel = ?`).run(channel); // only an answer typed after this question counts
  setLogin(ctx.db, channel, `need_${field}`, ctx.now(), extra);
  for (let i = 0; i < 600; i++) {
    if (cancelled()) throw new Error(LOGIN_CANCELLED);
    const r = loginRow(ctx.db, channel);
    const v = r?.[`${field}_enc` as const];
    if (v) {
      ctx.db.prepare(`UPDATE channel_login SET ${field}_enc = NULL WHERE channel = ?`).run(channel);
      return decrypt(v, ctx.key);
    }
    await sleep(1000);
  }
  throw new Error('login_timeout');
}

/** At worker start: a login that was waiting for the owner (code, password, QR) belonged to the previous worker process
 *  and nobody is listening for it any more, so it is shown as interrupted with «Спробувати ще раз». */
export function recoverChannelLogins(db: DB, now: number): void {
  db.prepare(`UPDATE channel_login SET step = 'error', error = 'login_interrupted', qr = NULL, hint = NULL,
    phone_enc = NULL, code_enc = NULL, password_enc = NULL, updated_at = ?
    WHERE step LIKE 'need\\_%' ESCAPE '\\' OR step LIKE 'check\\_%' ESCAPE '\\' OR step = 'qr'`).run(now);
}
/** A channel runs when the owner pressed «Підключити», or when it has a saved session (after any worker restart). */
export function shouldStartChannel(r: { step: string; has_session: number }): boolean {
  return r.step === 'start' || ((r.step === 'done' || r.step === 'connected') && !!r.has_session);
}

/** Which Telegram chats belong in the CRM (owner 2026-12-14: «не отличает публичные страницы и контакты реальных людей»):
 *  private chats with people and groups; never broadcast channels, bots, Telegram's own service account (777000, it sends
 *  the login codes) or Saved Messages. An unknown entity is left out. */
export function tgChatKind(e: any, selfId = ''): 'private' | 'group' | 'skip' {
  if (!e) return 'skip';
  switch (e.className) {
    case 'User': { const id = String(e.id ?? ''); return e.bot || e.self || e.support || e.deleted || id === '777000' || id === '42777' || (selfId && id === selfId) ? 'skip' : 'private'; }
    case 'Chat': case 'ChatForbidden': return 'group';
    case 'Channel': case 'ChannelForbidden': return e.megagroup ? 'group' : 'skip';
    default: return 'skip';
  }
}
function tgTitle(e: any): string {
  return String(e?.title ?? ([e?.firstName, e?.lastName].filter(Boolean).join(' ') || e?.username || ''));
}

/** WhatsApp wraps content (disappearing, view-once, captioned documents, edits): the inner message. */
function waUnwrap(msg: any): any {
  let m = msg ?? {};
  for (let i = 0; i < 5; i++) {
    const inner = m.ephemeralMessage?.message ?? m.viewOnceMessage?.message ?? m.viewOnceMessageV2?.message ?? m.viewOnceMessageV2Extension?.message
      ?? m.documentWithCaptionMessage?.message ?? m.editedMessage?.message;
    if (!inner) break;
    m = inner;
  }
  return m;
}
/** What a WhatsApp message shows in the CRM (owner 2026-12-14: «что за пиздец с Вотсап-сообщениями» — empty bubbles):
 *  text, or a short label for stickers, video, documents…; null for service events (reactions, keys, protocol) that are no message. */
export function waContent(raw: any): { text: string; kind: 'voice' | 'photo' | null } | null {
  const m = waUnwrap(raw);
  const caption = (x: any) => (x?.caption ? ` ${x.caption}` : '');
  if (m.conversation) return { text: String(m.conversation), kind: null };
  if (m.extendedTextMessage?.text) return { text: String(m.extendedTextMessage.text), kind: null };
  if (m.imageMessage) return { text: String(m.imageMessage.caption ?? ''), kind: 'photo' };
  if (m.audioMessage) return { text: '', kind: 'voice' };
  if (m.videoMessage) return { text: `[Відео]${caption(m.videoMessage)}`, kind: null };
  if (m.ptvMessage) return { text: '[Відеоповідомлення]', kind: null };
  if (m.stickerMessage) return { text: '[Стікер]', kind: null };
  if (m.documentMessage) return { text: `[Документ${m.documentMessage.fileName ? `: ${m.documentMessage.fileName}` : ''}]${caption(m.documentMessage)}`, kind: null };
  if (m.contactMessage) return { text: `[Контакт: ${m.contactMessage.displayName ?? ''}]`, kind: null };
  if (m.contactsArrayMessage) return { text: '[Контакти]', kind: null };
  if (m.locationMessage || m.liveLocationMessage) return { text: '[Геолокація]', kind: null };
  const poll = m.pollCreationMessage ?? m.pollCreationMessageV2 ?? m.pollCreationMessageV3;
  if (poll) return { text: `[Опитування: ${poll.name ?? ''}]`, kind: null };
  if (m.buttonsResponseMessage?.selectedDisplayText) return { text: String(m.buttonsResponseMessage.selectedDisplayText), kind: null };
  if (m.listResponseMessage?.title) return { text: String(m.listResponseMessage.title), kind: null };
  return null; // reactions, protocol / key-distribution / pin / poll-vote events, calls: not messages
}
/** WhatsApp chats in the CRM: people and groups; never channels (@newsletter), broadcast lists or status. */
export function waChatKind(jid: string): 'private' | 'group' | 'skip' {
  if (!jid || jid.endsWith('@newsletter') || jid.endsWith('@broadcast')) return 'skip';
  if (jid.endsWith('@g.us')) return 'group';
  if (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid')) return 'private';
  return 'skip';
}
/** Telegram: stickers, video, documents… get a label instead of an empty bubble; null when there is nothing to show. */
export function tgContent(msg: any): { text: string; kind: 'voice' | 'photo' | null } | null {
  const text = String(msg?.message ?? '');
  const cap = text ? ` ${text}` : '';
  if (msg?.voice) return { text, kind: 'voice' };
  if (msg?.photo) return { text, kind: 'photo' };
  if (msg?.sticker) return { text: '[Стікер]', kind: null };
  if (msg?.videoNote) return { text: '[Відеоповідомлення]', kind: null };
  if (msg?.gif) return { text: `[GIF]${cap}`, kind: null };
  if (msg?.video) return { text: `[Відео]${cap}`, kind: null };
  if (msg?.audio) return { text: `[Аудіо]${cap}`, kind: null };
  if (msg?.document) return { text: `[Документ]${cap}`, kind: null };
  if (msg?.contact) return { text: '[Контакт]', kind: null };
  if (msg?.geo || msg?.venue) return { text: '[Геолокація]', kind: null };
  if (msg?.poll) return { text: '[Опитування]', kind: null };
  if (text) return { text, kind: null };
  return null;
}

/** Telegram login errors the owner can fix by typing again: the login goes on and asks for that field once more. */
export const TG_RETRY: Record<string, string> = {
  PHONE_CODE_INVALID: 'code_invalid', PHONE_CODE_EMPTY: 'code_invalid', PHONE_CODE_EXPIRED: 'code_expired',
  PASSWORD_HASH_INVALID: 'password_invalid', PHONE_NUMBER_INVALID: 'phone_invalid',
};
/** The auth callbacks for teleproto's client.start, kept apart so tests can drive them. */
export function telegramAuth(ctx: LiveCtx) {
  const { alive } = guard(ctx, 'telegram');
  const cancelled = () => !alive();
  let refused: string | null = null; // why the last answer was refused, shown with the next question
  const ask = async (field: 'phone' | 'code' | 'password', hint?: string): Promise<string> => {
    if (cancelled()) throw new Error(LOGIN_CANCELLED);
    const error = refused; refused = null;
    return waitField(ctx, 'telegram', field, { error, hint: hint || null }, cancelled);
  };
  return {
    cancelled,
    phoneNumber: () => ask('phone'),
    phoneCode: () => ask('code'),
    password: (hint?: string) => ask('password', hint),
    onError: async (e: Error & { errorMessage?: string }) => {
      if (cancelled()) return true;
      const why = e.errorMessage ? TG_RETRY[e.errorMessage] : undefined;
      if (why) { refused = why; log('tg_login_retry', { err: e.errorMessage }); return false; }
      setLogin(ctx.db, 'telegram', 'error', ctx.now(), { error: String(e.errorMessage ?? e.message ?? errCode(e)).slice(0, 80) });
      return true;
    },
  };
}

// ---------------- Telegram
const teleproto = async (): Promise<any> => ({ ...(await import('teleproto')), ...(await import('teleproto/sessions')), ...(await import('teleproto/events')) });
export async function startTelegram(base: LiveCtx, lib: () => Promise<any> = teleproto): Promise<ChannelAdapter | null> {
  const { alive, live: ctx, close } = guard(base, 'telegram');
  const { cancelled: _, ...auth } = telegramAuth(ctx);
  const { TelegramClient, StringSession, NewMessage } = await lib();
  const row = ctx.db.prepare("SELECT session_enc FROM channels WHERE id = 'telegram'").get() as { session_enc: string | null };
  const wantLogin = loginRow(ctx.db, 'telegram')?.step === 'start';
  if (!row.session_enc && !wantLogin) return null;
  const session = new StringSession(row.session_enc ? decrypt(row.session_enc, ctx.key) : '');
  const client = new TelegramClient(session, ctx.config.telegramApiId, ctx.config.telegramApiHash, { connectionRetries: 5 });
  let me: any;
  try {
    await client.start(auth as any);
    if (alive()) me = await client.getMe();
    if (!alive()) { // given up while Telegram was checking the last answer, which it accepted
      if (wantLogin) await client.logOut();
      throw new Error(LOGIN_CANCELLED);
    }
  } catch (e) { await client.destroy().catch(() => {}); throw alive() ? e : new Error(LOGIN_CANCELLED); }
  ctx.db.prepare("UPDATE channels SET session_enc = ? WHERE id = 'telegram'").run(encrypt(String((client.session as any).save()), ctx.key));
  setLogin(ctx.db, 'telegram', 'done', ctx.now());
  const selfId = String(me?.id ?? '');

  const map = async (msg: any, chat: any): Promise<IncomingMessage | null> => {
    if (!msg || msg.className !== 'Message') return null;
    const kind0 = tgChatKind(chat, selfId);
    if (kind0 === 'skip') return null; // channels, bots, Telegram's service account, Saved Messages: never ingested
    const chatId = String(msg.chatId ?? msg.peerId?.userId ?? '');
    if (!chatId || chatId === selfId) return null;
    const content = tgContent(msg);
    if (!content) return null;
    let media: IncomingMessage['media'] = null; const kind: IncomingMessage['mediaKind'] = content.kind;
    // no files from a hidden or erased chat; ingest() drops its new messages and still applies an edit of one kept before
    if (!keepsMessages(ctx.db, 'telegram', chatId)) { /* nothing to download */ }
    else if (kind === 'voice') { try { const b = await client.downloadMedia(msg, {}); if (Buffer.isBuffer(b)) media = { data: b, ext: 'ogg' }; } catch { /* keep text */ } }
    else if (kind === 'photo') { try { const b = await client.downloadMedia(msg, {}); if (Buffer.isBuffer(b)) media = { data: b, ext: 'jpg' }; } catch { /* ignore */ } }
    return {
      chatExternalId: chatId, chatTitle: tgTitle(chat), isGroup: kind0 === 'group', externalId: String(msg.id), direction: msg.out ? 'out' : 'in',
      sender: msg.out ? 'Ви' : '', text: content.text, sentAt: Number(msg.date) * 1000, mediaKind: kind, media,
      editedAt: msg.editDate ? Number(msg.editDate) * 1000 : null, phone: msg.sender?.phone ?? null, handle: msg.sender?.username ?? null,
    };
  };
  const chatOf = async (msg: any) => { try { return await msg.getChat(); } catch { return null; } };

  client.addEventHandler(async (ev: any) => {
    try { const m = await map(ev.message, await chatOf(ev.message)); if (m) ctx.ingest('telegram', m, false); } catch (e) { log('tg_event_error', { err: errCode(e) }); }
  }, new NewMessage({}));

  const { backfillFrom } = ctx.connected('telegram');
  void (async () => {
    try {
      const dialogs: any[] = await (client as any).getDialogs({ limit: 300 });
      for (const d of dialogs) {
        if (!alive()) return;
        // a channel or bot stored before this filter existed is erased like any chat the owner erases
        if (tgChatKind(d.entity, selfId) === 'skip') { ctx.forget('telegram', String(d.id)); continue; }
        const msgs: any[] = await client.getMessages(d.entity, { limit: 300 } as any);
        for (const msg of msgs) {
          if (Number(msg.date) * 1000 < backfillFrom) break;
          const m = await map(msg, d.entity); if (m) ctx.ingest('telegram', m, true);
        }
        await sleep(300);
      }
    } catch (e) { if (alive()) log('tg_backfill_error', { err: errCode(e) }); }
  })();

  const info = BUILTIN.find((b) => b.id === 'telegram')!;
  return {
    info,
    sendPolicy: () => ({ allowed: true }),
    async send(chat, text) { const r: any = await client.sendMessage(chat as any, { message: text }); return { externalId: String(r?.id ?? Date.now()), sentAt: Date.now() }; },
    close() { close(); void client.destroy().catch(() => {}); },
    async sendToSelf(text) { await client.sendMessage('me', { message: text }); },
  };
}

// ---------------- WhatsApp
export async function startWhatsApp(base: LiveCtx, lib: () => Promise<any> = () => import('baileys')): Promise<ChannelAdapter | null> {
  const { alive, live: ctx, close } = guard(base, 'whatsapp');
  const baileys: any = await lib();
  const makeWASocket = baileys.default ?? baileys.makeWASocket;
  const { initAuthCreds, BufferJSON, DisconnectReason, Browsers, downloadMediaMessage } = baileys;
  const row = ctx.db.prepare("SELECT session_enc FROM channels WHERE id = 'whatsapp'").get() as { session_enc: string | null };
  const wantLogin = loginRow(ctx.db, 'whatsapp')?.step === 'start';
  if (!row.session_enc && !wantLogin) return null;

  // Auth state stored encrypted in the DB (spec §3.21), not in plain files.
  const state: { creds: any; keys: Record<string, Record<string, any>> } = row.session_enc
    ? JSON.parse(decrypt(row.session_enc, ctx.key), BufferJSON.reviver) : { creds: initAuthCreds(), keys: {} };
  // keys of a QR nobody finished scanning: a new login starts clean
  if (wantLogin && !state.creds.me) { state.creds = initAuthCreds(); state.keys = {}; }
  // a closed connection must not write its old account over the next login
  const save = () => !alive() || ctx.db.prepare("UPDATE channels SET session_enc = ? WHERE id = 'whatsapp'").run(encrypt(JSON.stringify(state, BufferJSON.replacer), ctx.key));
  const keys = {
    get: async (type: string, ids: string[]) => Object.fromEntries(ids.map((id) => [id, state.keys[type]?.[id]]).filter(([, v]) => v !== undefined)),
    set: async (data: Record<string, Record<string, any>>) => {
      for (const [type, entries] of Object.entries(data)) {
        state.keys[type] ??= {};
        for (const [id, v] of Object.entries(entries)) { if (v === null) delete state.keys[type][id]; else state.keys[type][id] = v; }
      }
      save();
    },
  };
  let sock: any;
  const titles = new Map<string, string>();
  const map = async (m: any, backfill: boolean): Promise<IncomingMessage | null> => {
    const jid: string = m.key?.remoteJid ?? '';
    const chatKind = waChatKind(jid);
    if (chatKind === 'skip') return null;
    const content = waContent(m.message);
    if (!content) return null;
    const text = content.text; const kind: IncomingMessage['mediaKind'] = content.kind; let media: IncomingMessage['media'] = null;
    if (kind && !backfill && keepsMessages(ctx.db, 'whatsapp', jid)) { try { media = { data: await downloadMediaMessage(m, 'buffer', {}), ext: kind === 'voice' ? 'ogg' : 'jpg' }; } catch { /* keep text */ } }
    if (m.pushName && !m.key.fromMe && chatKind === 'private' && !titles.has(jid)) titles.set(jid, m.pushName);
    return {
      chatExternalId: jid, chatTitle: titles.get(jid) ?? '', isGroup: chatKind === 'group', externalId: String(m.key.id),
      direction: m.key.fromMe ? 'out' : 'in', sender: m.key.fromMe ? 'Ви' : m.pushName ?? '', text, sentAt: Number(m.messageTimestamp) * 1000,
      mediaKind: kind, media, phone: await waPhone(jid, m.key),
    };
  };
  // a @lid chat (WhatsApp's hidden id) has no number in its id: the key's alternate id or the LID→number map gives it
  const pnOf = (x: unknown) => (typeof x === 'string' && x.endsWith('@s.whatsapp.net') ? '+' + x.split('@')[0].split(':')[0] : null);
  const waPhone = async (jid: string, key?: any): Promise<string | null> => {
    const direct = pnOf(jid) ?? pnOf(key?.remoteJidAlt) ?? pnOf(key?.senderPn);
    if (direct || !jid.endsWith('@lid')) return direct;
    try { return pnOf(await sock?.signalRepository?.lidMapping?.getPNForLID(jid)); } catch { return null; }
  };
  /** chats stored before: a nameless @lid chat gets its number */
  const fillLidNumbers = async () => {
    const rows = ctx.db.prepare("SELECT id, external_id FROM chats WHERE channel = 'whatsapp' AND erased = 0 AND title = '' AND external_id LIKE '%@lid'").all() as { id: number; external_id: string }[];
    for (const r of rows) {
      const phone = await waPhone(r.external_id);
      if (phone) ctx.db.prepare("UPDATE chats SET phone = COALESCE(phone, ?), title = CASE WHEN title = '' THEN ? ELSE title END WHERE id = ?").run(phone, phone, r.id);
    }
  };
  let backfillFrom = 0;
  const connect = () => {
    if (!alive()) return;
    sock = makeWASocket({ auth: { creds: state.creds, keys }, browser: Browsers.ubuntu('Abelinha CRM'), markOnlineOnConnect: false, syncFullHistory: false, printQRInTerminal: false });
    sock.ev.on('creds.update', (c: any) => { Object.assign(state.creds, c); save(); });
    sock.ev.on('connection.update', (u: any) => {
      if (!alive()) return;
      if (u.qr) setLogin(ctx.db, 'whatsapp', 'qr', ctx.now(), { qr: u.qr });
      if (u.connection === 'open') { setLogin(ctx.db, 'whatsapp', 'done', ctx.now()); backfillFrom = ctx.connected('whatsapp').backfillFrom; setTimeout(() => { if (alive()) void fillLidNumbers(); }, 5000);
        // names as in the owner's phone (owner 2026-12-14: «зачем ты показываешь номера телефонов вместо имен?»): WhatsApp sends
        // the address book only at linking, so it is asked for again on every connect; names are applied to chats, the book is not kept
        setTimeout(() => { if (!alive()) return; void keys.set({ 'app-state-sync-version': { critical_unblock_low: null } }); /* no saved version → WhatsApp sends the full contact list, not just changes */ sock?.resyncAppState?.(['critical_unblock_low'], true).catch((e: Error) => log('wa_contacts_resync_failed', { err: errCode(e) })); }, 3000); }
      if (u.connection === 'close') {
        const code = u.lastDisconnect?.error?.output?.statusCode;
        if (code === DisconnectReason.loggedOut) { ctx.db.prepare("UPDATE channels SET session_enc = NULL WHERE id = 'whatsapp'").run(); ctx.lost('whatsapp', 'logged_out'); close(); }
        else setTimeout(connect, 5000);
      }
    });
    sock.ev.on('messages.upsert', async (ev: any) => {
      for (const m of ev.messages ?? []) {
        try {
          const proto = m.message?.protocolMessage;
          if (proto?.type === 0 && proto.key?.id) { ctx.ingest('whatsapp', { chatExternalId: m.key.remoteJid, chatTitle: '', externalId: String(proto.key.id), direction: 'in', text: '', sentAt: Date.now(), deleted: true }, false); continue; }
          if (proto?.editedMessage && proto.key?.id) {
            const t = proto.editedMessage.conversation ?? proto.editedMessage.extendedTextMessage?.text ?? '';
            ctx.ingest('whatsapp', { chatExternalId: m.key.remoteJid, chatTitle: '', externalId: String(proto.key.id), direction: 'in', text: t, sentAt: Date.now(), editedAt: Date.now() }, false); continue;
          }
          const im = await map(m, ev.type !== 'notify'); if (im) ctx.ingest('whatsapp', im, ev.type !== 'notify');
        } catch (e) { log('wa_event_error', { err: errCode(e) }); }
      }
    });
    // names: the phone's contacts and group subjects; a chat stored without a name gets it as soon as it is known
    const named = (list: any[]) => {
      for (const c of list ?? []) {
        // a contact's name in the phone or a group's subject is authoritative; a self-chosen name only fills a gap
        const own = String(c?.name ?? c?.subject ?? '').trim();
        const self = String(c?.notify ?? c?.verifiedName ?? '').trim();
        if (!own && !self) continue;
        for (const id of [c?.id, c?.lid, c?.jid, c?.phoneNumber].filter((x) => typeof x === 'string' && x.includes('@'))) {
          if (waChatKind(id) === 'skip') continue;
          if (own) { titles.set(id, own); ctx.retitle('whatsapp', id, own, true); }
          else if (!titles.has(id)) { titles.set(id, self); ctx.retitle('whatsapp', id, self, false); }
        }
      }
    };
    sock.ev.on('contacts.upsert', named);
    sock.ev.on('contacts.update', named);
    sock.ev.on('chats.upsert', named);
    sock.ev.on('groups.upsert', named);
    sock.ev.on('groups.update', named);
    sock.ev.on('messaging-history.set', async (h: any) => {
      named(h.contacts ?? []); named(h.chats ?? []);
      for (const m of h.messages ?? []) {
        if (Number(m.messageTimestamp) * 1000 < backfillFrom) continue;
        const im = await map(m, true); if (im) ctx.ingest('whatsapp', im, true);
      }
    });
  };
  connect();
  const info = BUILTIN.find((b) => b.id === 'whatsapp')!;
  return {
    info,
    sendPolicy: () => ({ allowed: true }),
    close() { close(); try { sock?.end?.(undefined); } catch { /* already closed */ } },
    async send(chat, text) { const r = await humanSend(sock, chat, text, getSettings(ctx.db)); return { externalId: r.externalId, sentAt: r.sentAt }; },
  };
}
