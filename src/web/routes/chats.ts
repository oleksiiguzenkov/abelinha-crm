// Chats (list with channel filters, conversation, proposals, reply drafts, voice, send, hide, erase) and clients.
import type { FastifyInstance } from 'fastify';
import { type Ctx, body, q, idParam, sendHtml, see, type Req, type Rep } from '../app.ts';
import { html, raw, type Raw } from '../../lib/html.ts';
import { shell, fieldErrors } from '../views/common.ts';
import { topbar, section, button, postButton, field, errorSummary, banner, chip, icon, channelTag, empty, initials, statusChip, menu, chipRadios, type FieldErr } from '../ui.ts';
import { chatById, chatMessages, setHidden, otherChats, chatAllowsAi, type Chat } from '../../domain/sync.ts';
import { openProposals, getProposal, proposalMergeHint, type Proposal } from '../../domain/proposals.ts';
import { draftReply, voiceReply, ukOf, latestClientLang, replyLangChoice, LANGS } from '../../domain/reply.ts';

/** «Мова відповіді» chips: only these (owner 2026-12-14: «оставь только PT EN FR»); «авто» still answers in the client's language. */
const REPLY_CHIPS = ['pt', 'en', 'fr'] as const;
import { runChat, acceptPaid, proposalFacts, type JevLast } from '../../domain/proposals.ts';
import { linkMessage, unlinkMessage, windowMessages } from '../../domain/messageLinks.ts';
import { queueSend } from '../../domain/outbox.ts';
import { channels, channelInfo, policyFor } from '../../channels/registry.ts';
import { getSettings } from '../../domain/settings.ts';
import { getClient, updateClient, mergeClients, clientForChat, clientLangFromMessages, langName } from '../../domain/clients.ts';
import { unreadChats } from '../../domain/unread.ts';
import { eraseClient, eraseChat, exportClient } from '../../domain/privacy.ts';
import { DomainError } from '../../domain/catalog.ts';
import { sniff, AUDIO, MIME } from '../security.ts';
import { orderRow } from '../views/orders.ts';
import type { Order } from '../../domain/orders.ts';
import { localDate, localTime, ukDayShort } from '../../lib/time.ts';
import { eur } from '../../lib/money.ts';
import { log, errCode } from '../../lib/log.ts';
import { readUpload } from '../upload.ts';

/** OpenAI speech-to-text takes files up to 25 MB. */
export const MAX_VOICE_BYTES = 25 * 1024 * 1024;

interface Draft { text: string; uk: string; lang: string; transcript?: string; auto?: boolean }

export function registerChats(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const privacy = { mediaDir: ctx.paths.mediaDir, ledger: ctx.paths.ledger };
  const when = (ms: number | null) => (ms ? (localDate(ms) === localDate(ctx.now()) ? localTime(ms) : ukDayShort(localDate(ms))) : '');

  // Live chats (owner 2026-12-14: «Ответ ушел, а тут на экране его нет»): the chat list and an open chat poll this
  // stamp every few seconds and reload when it changes; it moves on any new, edited or deleted message and on outbox changes.
  const liveStamp = (): string => {
    const m = db.prepare('SELECT COALESCE(MAX(id), 0) AS i, COALESCE(MAX(edited_at), 0) AS e, COALESCE(MAX(deleted_at), 0) AS d FROM messages').get() as { i: number; e: number; d: number };
    const o = db.prepare("SELECT COALESCE(MAX(id), 0) AS i, COUNT(*) FILTER (WHERE status IN ('pending', 'sending')) AS p, COUNT(*) FILTER (WHERE status = 'failed') AS f FROM outbox").get() as { i: number; p: number; f: number };
    const u = db.prepare('SELECT COALESCE(SUM(unread), 0) AS u FROM chats').get() as { u: number };
    // a new or answered order proposal refreshes the open chat too
    const pr = db.prepare("SELECT COALESCE(MAX(id), 0) AS i, COUNT(*) FILTER (WHERE status = 'open') AS n FROM proposals").get() as { i: number; n: number };
    return `${m.i}.${m.e}.${m.d}.${o.i}.${o.p}.${o.f}.${u.u}.${pr.i}.${pr.n}`;
  };
  const liveMark = () => html`<span hidden data-live-stamp="${liveStamp()}"></span>`;
  app.get('/chats/stamp', async (_req, reply) => { reply.header('cache-control', 'no-store'); return reply.send({ s: liveStamp() }); });
  // the number for the app's icon: pages ask for it, because a page kept for offline reading carries an old one
  app.get('/chats/unread', async (_req, reply) => { reply.header('cache-control', 'no-store'); return reply.send({ n: unreadChats(db) }); });
  app.get('/chats', async (req, reply) => {
    const qs = q(req);
    const ch = channels().some((c) => c.id === qs.channel) ? qs.channel : '';
    const term = (qs.q ?? '').trim().slice(0, 60);
    const hidden = qs.hidden === '1';
    const rows = db.prepare(`SELECT c.*, (SELECT text FROM messages m WHERE m.chat_id = c.id AND m.deleted_at IS NULL ORDER BY sent_at DESC, id DESC LIMIT 1) AS last_text,
      (SELECT COUNT(*) FROM orders o WHERE o.chat_id = c.id AND o.status NOT IN ('closed','cancelled')) AS open_orders,
      (SELECT COUNT(*) FROM proposals p WHERE p.chat_id = c.id AND p.status = 'open') AS props
      FROM chats c WHERE c.erased = 0 AND c.hidden = ? ${ch ? 'AND c.channel = ?' : ''} ${term ? 'AND c.title LIKE ?' : ''} ORDER BY c.last_message_at DESC LIMIT 200`)
      .all(hidden ? 1 : 0, ...(ch ? [ch] : []), ...(term ? [`%${term}%`] : [])) as (Chat & { last_text: string | null; open_orders: number; props: number })[];
    // «Приховати» right in the list (owner 2026-12-14: «в телеграме много есть не имеющего отношения к клиентам»): back to the same list
    const listQs = [ch ? `channel=${ch}` : '', hidden ? 'hidden=1' : '', term ? `q=${encodeURIComponent(term)}` : ''].filter(Boolean).join('&');
    const listUrl = `/chats${listQs ? `?${listQs}` : ''}`;
    const body = html`${liveMark()}${topbar('Чати', { right: button('Клієнти', { href: '/clients', sm: true }) })}
<form method="get" action="/chats" class="hstack" role="search"><label class="sr-only" for="cq">Пошук</label><input id="cq" name="q" value="${term}" placeholder="Пошук за імʼям">${ch ? html`<input type="hidden" name="channel" value="${ch}">` : ''}${button('Знайти', { sm: true })}</form>
<div class="seg wrap" role="group" aria-label="Канал"><a href="/chats" class="${!ch && !hidden ? 'on' : ''}">Усі</a>${channels().map((c) => html`<a href="/chats?channel=${c.id}" class="${ch === c.id ? 'on' : ''}" data-channel="${c.id}"><span class="chan" aria-hidden="true"><i style="background:${c.color}"></i></span>${c.label}</a>`)}<a href="/chats?hidden=1" class="${hidden ? 'on' : ''}">Приховані</a></div>
${rows.length ? html`<div class="list">${rows.map((c) => html`<div class="chatitem"><a class="chatrow row" href="/chats/${c.id}"><span class="avatar" data-channel="${c.channel}">${initials(c.title)}</span>
<span class="grow"><span class="between"><strong>${c.title}</strong><span class="small muted">${when(c.last_message_at)}</span></span>
<span class="sub">${(c.last_text ?? '').slice(0, 90)}</span><span class="hstack">${channelTag(c.channel)}${c.props ? chip('ШІ: пропозиція', 'warn') : ''}${c.open_orders ? chip(`${c.open_orders} зам.`, 'ok') : ''}</span></span>
${c.unread ? html`<span class="badge" aria-label="${c.unread} непрочитаних">${c.unread}</span>` : ''}</a>
<form method="post" action="/chats/${c.id}/hide" class="hidebtn"><input type="hidden" name="hidden" value="${hidden ? 0 : 1}"><input type="hidden" name="back" value="${listUrl}">
<button type="submit" class="iconbtn ghost" aria-label="${hidden ? 'Показати' : 'Приховати'} чат «${c.title}»" title="${hidden ? 'Показати чат' : 'Приховати чат — він зникне зі списку, нові повідомлення не зберігатимуться'}">${icon('eye', 20)}${hidden ? '' : html`<i class="slash" aria-hidden="true"></i>`}</button></form></div>`)}</div>` : empty(hidden ? 'Прихованих чатів немає' : 'Чатів поки немає', hidden ? 'Нові повідомлення прихованих чатів не зберігаються й не йдуть у ШІ.' : 'Підключіть Telegram, WhatsApp або Instagram у «Ще → Підключення».', hidden ? undefined : button('Підключення', { href: '/more/connections', kind: 'primary' }))}`;
    return sendHtml(reply, shell(db, { title: 'Чати', active: 'chats', body, toast: qs.t }));
  });

  const propCard = (p: Proposal) => {
    const a = proposalFacts(db, p);
    const label = p.kind === 'change' ? 'Клієнт хоче змінити замовлення' : p.kind === 'paid' ? 'Клієнт пише, що оплатив(ла)' : p.kind === 'maybe_existing' ? 'Можливо, це вже замовлення' : 'ШІ знайшов домовленість';
    const hint = proposalMergeHint(db, p);
    const primary = p.kind === 'paid' && p.order_id ? postButton(`/proposals/${p.id}/paid`, 'Підтвердити оплату', { kind: 'primary', sm: true })
      : button(p.kind === 'change' ? 'Переглянути зміну' : 'Створити замовлення', { href: `/proposals/${p.id}`, kind: 'primary', sm: true });
    return html`<div class="card pad ai stack" role="region" aria-label="${label}"><span class="label">${icon('spark', 16)} ${label}${p.confidence !== null && p.confidence !== undefined ? html` <span class="conf">впевненість ${Math.round(p.confidence * 100)}%</span>` : ''}</span>
<strong>${a.what}${a.dueDate ? ` · ${ukDayShort(a.dueDate)}` : ''}</strong>
${a.wishes ? html`<span class="small">Побажання: ${a.wishes}</span>` : ''}
${p.quote_text ? html`<blockquote class="small">«${p.quote_text}»</blockquote>` : ''}
<div class="hstack wrap">${primary}${hint ? button(`Обʼєднати з #${hint.id}`, { href: `/proposals/${p.id}?merge=${hint.id}`, sm: true }) : ''}${postButton(`/proposals/${p.id}/snooze`, 'Не зараз', { sm: true })}${postButton(`/proposals/${p.id}/reject`, 'Це не замовлення', { sm: true, kind: 'ghost' })}</div></div>`;
  };

  const chatPage = (req: Req, reply: Rep, id: number, o: { draft?: Draft; errors?: FieldErr[]; status?: number; text?: string; lang?: string } = {}) => {
    const c = chatById(db, id);
    if (!c || c.erased) throw new DomainError('chat_missing', 'Чат не знайдено', 404);
    const s = getSettings(db); const now = ctx.now();
    const msgs = chatMessages(db, id, 200);
    const props = openProposals(db, id);
    const orders = db.prepare('SELECT * FROM orders WHERE chat_id = ? ORDER BY id DESC LIMIT 10').all(id) as Order[];
    const pol = policyFor(c.channel, c, now, s);
    const others = otherChats(db, id);
    const st = db.prepare('SELECT status FROM channels WHERE id = ?').get(c.channel) as { status: string } | undefined;
    // «Як у клієнта (авто)» is the default; a manual pick stays for that draft (spec 2026-12-12 §1)
    const pick = o.draft ? (o.draft.auto ? 'auto' : o.draft.lang) : replyLangChoice(o.lang);
    const lang = o.draft?.lang ?? (pick !== 'auto' ? pick : latestClientLang(db, id) ?? '');
    const errors = o.errors ?? [];
    const igBanner = c.channel === 'instagram'
      ? !pol.allowed ? banner('alert', html`${pol.reason ?? 'Вікно Instagram закрите.'} ${others.length ? 'Напишіть в інший канал:' : 'Інших каналів для цього клієнта немає.'}`, others[0] ? { href: `/chats/${others[0].id}`, label: `${channelInfo(others[0].channel).label}: ${others[0].title}` } : undefined)
        : pol.remainingMs !== undefined ? banner(pol.tag ? 'warn' : 'ig', `Instagram: можна відповісти ще ${fmtLeft(pol.remainingMs)}${pol.tag ? ' (позначка HUMAN_AGENT)' : ''}.`) : ''
      : '';
    const canSend = pol.allowed && st?.status === 'connected';
    const recent = db.prepare(`SELECT c.id, c.title, c.channel, c.unread, c.last_message_at, (SELECT text FROM messages m WHERE m.chat_id = c.id AND m.deleted_at IS NULL ORDER BY sent_at DESC, id DESC LIMIT 1) AS last_text
      FROM chats c WHERE c.erased = 0 AND c.hidden = 0 ORDER BY c.last_message_at DESC LIMIT 40`).all() as { id: number; title: string; channel: string; unread: number; last_message_at: number | null; last_text: string | null }[];
    // «Привʼязати до замовлення…» / «Відвʼязати» (spec §2 Owner control): the shared menu() per message
    const msgMenu = (m: (typeof msgs)[number]) => (orders.length || m.order_id) && !m.deleted_at ? html`<span class="msgmenu">${menu(`msg-${m.id}`, 'Дії з повідомленням', html`
${orders.length ? html`<form method="post" action="/chats/${c.id}/messages/${m.id}/link" class="stack menuform"><label for="f-link-${m.id}">Привʼязати до замовлення…</label>
<select id="f-link-${m.id}" name="orderId">${orders.map((x) => html`<option value="${x.id}" ${x.id === m.order_id ? raw('selected') : ''}>#${x.id} ${x.cake_name} · ${ukDayShort(x.due_date)}</option>`)}</select>${button('Привʼязати', { sm: true })}</form>` : ''}
${m.order_id ? postButton(`/chats/${c.id}/messages/${m.id}/unlink`, html`${icon('x', 20)} Відвʼязати`) : ''}`)}</span>` : '';
    let lastDay = '';
    const today = localDate(now);
    const bubbles = msgs.map((m) => {
      const d = m.sent_at ? localDate(m.sent_at) : '';
      const sep = d && d !== lastDay ? html`<li class="day" aria-hidden="true">${d === today ? 'Сьогодні' : ukDayShort(d)}</li>` : '';
      lastDay = d || lastDay;
      return html`${sep}<li class="msg ${m.direction}" data-channel="${c.channel}" ${m.deleted_at ? raw('data-deleted') : ''}>${m.media_kind === 'photo' && m.media_path ? html`<img src="/media/${m.media_path}" alt="Фото від клієнта" loading="lazy">` : ''}${m.media_kind === 'voice' ? html`<span class="voice">${icon('mic', 14)} Голосове${m.transcript ? html`: «${m.transcript}»` : ''}</span>` : ''}${m.text || m.deleted_at ? html`<p class="tx">${m.deleted_at ? html`<s>${m.text}</s> <span class="small muted">видалено</span>` : m.text}</p>` : ''}${m.translation_uk && !m.deleted_at ? html`<p class="tr" lang="uk">Переклад: ${m.translation_uk}</p>` : ''}<span class="tm">${m.sent_at ? localTime(m.sent_at) : ''}${m.edited_at ? ' · змінено' : ''}${m.order_id ? html` · <a href="/orders/${m.order_id}">замовлення #${m.order_id}</a>` : m.handled ? ' · не замовлення' : ''}${msgMenu(m)}</span></li>`;
    });
    // replies queued from here: shown at once, «надсилається…» until the worker has sent them (then they are messages)
    const pending = (db.prepare("SELECT id, text, status FROM outbox WHERE kind = 'chat' AND chat_id = ? AND message_id IS NULL AND status IN ('pending', 'sending', 'failed') ORDER BY id").all(id) as { id: number; text: string; status: string }[])
      .map((r) => html`<li class="msg out pending" data-channel="${c.channel}"><p class="tx">${r.text}</p><span class="tm">${r.status === 'failed' ? html`<span class="err">не надіслано</span>` : 'надсилається…'}</span></li>`);
    const chatMenu = menu('chat-menu', 'Дії з чатом', html`
${c.client_id ? html`<a class="btn" href="/clients/${c.client_id}">${icon('user', 20)} Картка клієнта</a>` : ''}
${c.hidden ? '' : postButton(`/chats/${c.id}/recheck`, html`${icon('spark', 20)} Знайти замовлення в чаті`)}
${postButton(`/chats/${c.id}/read`, html`${icon('check', 20)} Позначити прочитаним`)}
${postButton(`/chats/${c.id}/hide`, html`${icon('eye', 20)} ${c.hidden ? 'Показати чат' : 'Приховати чат'}`, { fields: { hidden: c.hidden ? 0 : 1 } })}<hr aria-hidden="true">
${postButton(`/chats/${c.id}/erase`, html`${icon('trash', 20)} Стерти чат`, { kind: 'danger', confirm: 'Стерти всі повідомлення й медіа цього чату? Відновити не можна.' })}`);
    const body = html`${liveMark()}<header class="topbar chathead"><a class="back" href="/chats" aria-label="Назад до чатів">${icon('back')}</a><span class="avatar" data-channel="${c.channel}" aria-hidden="true">${initials(c.title)}</span>
<div class="who"><h1>${c.title}</h1><div class="date">${channelTag(c.channel)}${o.draft || lang ? html`<span class="muted">· ${LANGS[lang] ?? lang}</span>` : ''}</div></div>
${button(html`${icon('plus', 18)}<span class="lbl">Замовлення</span>`, { href: `/orders/new?chat=${c.id}`, sm: true, cls: 'neworder', attrs: 'aria-label="Нове замовлення з цього чату"' })}${chatMenu}</header>
${st?.status !== 'connected' ? banner('warn', `${channelInfo(c.channel).label} не підключено — повідомлення не надсилаються.`, { href: '/more/connections', label: 'Підключити' }) : ''}
${igBanner}${c.hidden ? banner('ok', 'Чат прихований: нові повідомлення не зберігаються в CRM і не йдуть у ШІ.') : ''}
<div class="chat"><nav class="chatlist list" aria-label="Інші чати">${recent.map((x) => html`<a class="chatrow row" href="/chats/${x.id}" ${x.id === c.id ? raw('aria-current="page"') : ''}><span class="avatar" data-channel="${x.channel}" aria-hidden="true">${initials(x.title)}</span><span class="grow"><span class="between"><strong>${x.title}</strong><span class="small muted">${when(x.last_message_at)}</span></span><span class="sub">${(x.last_text ?? '').slice(0, 60)}</span></span>${x.unread && x.id !== c.id ? html`<span class="badge" aria-label="${x.unread} непрочитаних">${x.unread}</span>` : ''}</a>`)}</nav>
<div class="convo">
${msgs.length || pending.length ? html`<ol class="msgs" aria-label="Повідомлення">${bubbles}${pending}</ol>` : c.hidden ? empty('Повідомлень немає', 'Поки чат прихований, переписка не зберігається. Щоб бачити нові повідомлення, натисніть «Показати чат» у меню.', undefined, 'chats') : empty('Повідомлень ще немає', 'Тут зʼявиться переписка з клієнтом.', undefined, 'chats')}
${props.map(propCard)}
<form method="post" action="/chats/${c.id}/send" class="composer" id="composer">${errorSummary(errors)}
${chipRadios({ name: 'lang', legend: 'Мова відповіді', selected: pick, scroll: true, id: 'f-lang', options: [['auto', html`<span class="auto-long">Як у клієнта (авто)</span><span class="auto-short" aria-hidden="true">Авто</span>${pick === 'auto' && lang ? `\u00a0· ${lang.toUpperCase()}` : ''}`, ''] as [string, Raw, string], ...REPLY_CHIPS.map((k) => [k, k.toUpperCase(), LANGS[k]] as [string, string, string])] })}
<div class="tones">${button(html`${icon('spark', 16)} Згенерувати відповідь`, { formaction: `/chats/${c.id}/draft`, name: 'tone', value: 'normal', kind: o.draft ? '' : 'primary' })}
<button type="button" class="btn mic dictate" data-action="record" aria-label="Надиктувати відповідь будь-якою мовою" aria-pressed="false" hidden>${icon('mic', 18)} <span class="lbl">Надиктувати</span></button>
${o.draft ? html`${button('Тепліше', { formaction: `/chats/${c.id}/draft`, name: 'tone', value: 'warmer' })}${button('Коротше', { formaction: `/chats/${c.id}/draft`, name: 'tone', value: 'shorter' })}` : ''}</div>
<div class="write">
<label class="iconbtn attach" for="f-voice" title="Додати аудіо (будь-якою мовою)" data-voice-file>${icon('clip', 20)}<span class="sr-only">Додати аудіо (будь-якою мовою)</span></label>
<input class="vh" id="f-voice" type="file" name="audio" accept="audio/*" capture required form="voice-form">
<label class="sr-only" for="f-text">Відповідь${o.draft ? ` (${LANGS[o.draft.lang] ?? o.draft.lang})` : ''}</label><textarea id="f-text" name="text" rows="1" maxlength="4000" placeholder="Напишіть відповідь або попросіть ШІ" data-ph-short="Відповідь або запит до ШІ|Відповідь" ${errors.some((e) => e.field === 'text') ? raw('aria-invalid="true"') : ''}>${o.text ?? o.draft?.text ?? ''}</textarea>
<button class="iconbtn send" type="submit" aria-label="Надіслати" title="Надіслати" ${canSend ? '' : raw('disabled aria-disabled="true"')}>${icon('send', 20)}</button>
${o.draft ? html`<div class="draftuk" lang="uk" data-uk-for="${o.draft.text}" data-uk-url="/chats/${c.id}/uk">${o.draft.lang !== 'uk' ? html`<span class="label">Що отримає клієнт — українською</span><p data-uk-text>${o.draft.uk}</p>
<p class="uk-stale small" hidden>Текст змінено — переклад вище вже не точний. <button type="button" class="btn sm" data-action="retranslate">Оновити переклад</button></p>` : html`<span class="label">Чернетка українською — перекладу не треба</span>`}${o.draft.transcript ? html`<p class="muted small">Ви сказали: «${o.draft.transcript}»</p>` : ''}</div>` : ''}</div>
<span class="rec-status" data-rec-status role="status" hidden></span>
${button(html`${icon('mic', 16)} Перекласти аудіо`, { attrs: 'form="voice-form"', cls: 'voice-go', sm: true })}
<input type="hidden" name="variant" value="${Number(q(req).v ?? 0) + 1}"></form>
<form method="post" action="/chats/${c.id}/voice" enctype="multipart/form-data" id="voice-form" data-voice><input type="hidden" name="lang" value="${pick}"></form>
</div><aside class="stack">
${c.client_id ? html`<a class="row card asidecard" href="/clients/${c.client_id}">${icon('user', 20)}<span class="grow"><strong>Картка клієнта</strong><span class="sub">Нотатки, замовлення, експорт</span></span>${icon('chev', 18)}</a>` : ''}
${section('Замовлення з цього чату', orders.length ? html`<div class="stack">${orders.map((x) => orderRow(db, x, { showDate: true }))}</div>` : html`<p class="small muted">${chatAllowsAi(c) ? 'Ще немає. Коли в чаті домовитесь, ШІ сам запропонує замовлення — ви лише підтвердите.' : 'ШІ для цього чату вимкнено — створіть замовлення кнопкою «Замовлення» вгорі.'}</p>`)}
${others.length ? section('Інші канали клієнта', html`<div class="list">${others.map((x) => html`<a class="row" href="/chats/${x.id}">${channelTag(x.channel)} ${x.title}</a>`)}</div>`) : ''}
</aside></div>`;
    return sendHtml(reply, shell(db, { title: (errors.length ? 'Помилка: ' : '') + c.title, active: 'chats', body, toast: q(req).t, error: errors.length > 0 }), o.status ?? (errors.length ? 400 : 200));
  };

  app.get('/chats/:id', async (req, reply) => chatPage(req, reply, idParam(req)));
  app.post('/chats/:id/read', async (req, reply) => {
    db.prepare('UPDATE chats SET unread = 0 WHERE id = ?').run(idParam(req));
    return see(reply, `/chats/${idParam(req)}`);
  });
  app.post('/chats/:id/hide', async (req, reply) => {
    const id = idParam(req); const b = body(req); const hide = b.hidden === '1';
    setHidden(db, id, hide);
    // from the list: back to that list (only a /chats list URL is accepted)
    const back = typeof b.back === 'string' && /^\/chats(\?[\w=&%.-]*)?$/.test(b.back) ? b.back : null;
    if (back) return see(reply, `${back}${back.includes('?') ? '&' : '?'}t=${hide ? 'hidden' : 'shown'}`);
    return see(reply, hide ? '/chats?t=hidden' : `/chats/${id}?t=shown`);
  });
  app.post('/chats/:id/draft', async (req, reply) => {
    const id = idParam(req); const b = body(req);
    const tone = b.tone === 'warmer' || b.tone === 'shorter' ? b.tone : 'normal';
    try {
      const d = await draftReply(db, ctx.ai, id, { lang: b.lang, tone, variant: Number(b.variant) || 1, now: ctx.now(), intent: tone === 'normal' && b.text?.trim() ? b.text : undefined });
      return chatPage(req, reply, id, { draft: d });
    } catch (e) {
      if (e instanceof DomainError) { const f = fieldErrors(e, 'text'); return chatPage(req, reply, id, { errors: f.errors, status: f.status, text: b.text, lang: b.lang }); }
      log('reply_draft_failed', { err: errCode(e) });
      return chatPage(req, reply, id, { errors: [{ field: 'text', message: 'ШІ зараз недоступний — напишіть відповідь самі або спробуйте ще раз.' }], status: 503, text: b.text });
    }
  });
  // the edited draft, back in Ukrainian (JSON for the composer script)
  app.post('/chats/:id/uk', async (req, reply) => {
    const id = idParam(req); const t = body(req).text;
    if (typeof t !== 'string' || t.length > 4000) return reply.code(400).header('cache-control', 'no-store').send({ error: 'bad_text' });
    try {
      return reply.header('cache-control', 'no-store').send({ uk: await ukOf(db, ctx.ai, id, t) });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status ?? 409).header('cache-control', 'no-store').send({ error: e.code });
      log('uk_failed', { err: errCode(e) });
      return reply.code(502).header('cache-control', 'no-store').send({ error: 'ai_failed' });
    }
  });
  app.post('/chats/:id/voice', async (req, reply) => {
    const id = idParam(req);
    const up = await readUpload(req, MAX_VOICE_BYTES);
    if ('error' in up) return chatPage(req, reply, id, { errors: [{ field: 'text', message: up.error === 413 ? 'Аудіо завелике — до 25 МБ' : 'Не вдалося прочитати аудіо — запишіть ще раз' }], status: up.error });
    const buf = up.buf;
    const kind = sniff(buf);
    if (!buf.length || !kind || !AUDIO.includes(kind)) return chatPage(req, reply, id, { errors: [{ field: 'text', message: 'Запишіть або оберіть аудіо (webm, ogg, m4a, wav)' }], status: 415 });
    const lang = up.fields.lang;
    try {
      const r = await voiceReply(db, ctx.ai, id, buf, MIME[kind], lang);
      return chatPage(req, reply, id, { draft: { text: r.text, uk: r.uk, lang: r.lang, transcript: r.transcript, auto: r.auto } });
    } catch (e) {
      if (e instanceof DomainError) { const f = fieldErrors(e, 'text'); return chatPage(req, reply, id, { errors: f.errors, status: f.status }); }
      log('voice_failed', { err: errCode(e) });
      return chatPage(req, reply, id, { errors: [{ field: 'text', message: 'Не вдалося розпізнати голос — спробуйте ще раз.' }], status: 503 });
    }
  });
  app.post('/chats/:id/send', async (req, reply) => {
    const id = idParam(req); const b = body(req);
    try {
      queueSend(db, id, b.text ?? '', ctx.now(), getSettings(db));
      ctx.onQueued?.();
      return see(reply, `/chats/${id}?t=queued`);
    } catch (e) { const f = fieldErrors(e, 'text'); return chatPage(req, reply, id, { errors: f.errors, status: f.status, text: b.text }); }
  });
  // «Перевірити ще раз» (spec §5): the full OpenAI check now, the gate skipped; a hidden chat never goes to AI
  app.post('/chats/:id/recheck', async (req, reply) => {
    const id = idParam(req);
    const c = chatById(db, id);
    if (!c || c.erased) throw new DomainError('chat_missing', 'Чат не знайдено', 404);
    if (c.hidden) throw new DomainError('chat_hidden', 'Прихований чат не надсилається в ШІ', 409);
    if (!windowMessages(db, id).length) return see(reply, `/chats/${id}?t=nothing_new`);
    try {
      const pid = await runChat(db, ctx.ai, id, { now: ctx.now(), mediaDir: ctx.paths.mediaDir, force: true });
      return see(reply, `/chats/${id}?t=${pid ? 'rechecked_found' : 'rechecked_none'}`);
    } catch (e) {
      log('recheck_failed', { err: errCode(e) });
      return chatPage(req, reply, id, { errors: [{ field: 'text', message: 'ШІ зараз недоступний — спробуйте ще раз пізніше.' }], status: 503 });
    }
  });
  app.post('/chats/:id/messages/:mid/link', async (req, reply) => {
    const id = idParam(req); const mid = idParam(req, 'mid');
    const orderId = Number(body(req).orderId);
    linkMessage(db, id, mid, Number.isInteger(orderId) && orderId > 0 ? orderId : 0);
    return see(reply, `/chats/${id}?t=linked`);
  });
  app.post('/chats/:id/messages/:mid/unlink', async (req, reply) => {
    const id = idParam(req); const mid = idParam(req, 'mid');
    unlinkMessage(db, id, mid);
    return see(reply, `/chats/${id}?t=unlinked`);
  });
  app.post('/chats/:id/erase', async (req, reply) => {
    eraseChat(db, idParam(req), privacy, ctx.now());
    return see(reply, '/chats?t=erased');
  });

  // ---------- Clients
  app.get('/clients', async (req, reply) => {
    const term = (q(req).q ?? '').trim().slice(0, 60);
    const rows = db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM orders o WHERE o.client_id = c.id) AS n, (SELECT MAX(due_date) FROM orders o WHERE o.client_id = c.id) AS last
      FROM clients c WHERE c.erased_at IS NULL ${term ? 'AND c.name LIKE ?' : ''} ORDER BY last DESC, c.name LIMIT 300`).all(...(term ? [`%${term}%`] : [])) as { id: number; name: string; n: number; last: string | null }[];
    const body = html`${topbar('Клієнти', { back: '/chats' })}
<form method="get" action="/clients" class="hstack" role="search"><label class="sr-only" for="clq">Пошук</label><input id="clq" name="q" value="${term}" placeholder="Імʼя">${button('Знайти', { sm: true })}</form>
${rows.length ? html`<div class="list">${rows.map((c) => html`<a class="row" href="/clients/${c.id}"><span class="avatar">${initials(c.name)}</span><span class="grow"><strong>${c.name}</strong><span class="sub">${c.n} зам.${c.last ? ` · останнє ${ukDayShort(c.last)}` : ''}</span></span>${icon('chev', 18)}</a>`)}</div>` : empty('Клієнтів немає', 'Клієнт зʼявляється з першим замовленням або чатом.')}`;
    return sendHtml(reply, shell(db, { title: 'Клієнти', active: 'chats', body, toast: q(req).t }));
  });
  const clientPage = (req: Req, reply: Rep, id: number, errors: FieldErr[] = [], status = 200) => {
    const c = getClient(db, id);
    if (!c || c.erased_at) throw new DomainError('not_found', 'Клієнта не знайдено', 404);
    const orders = db.prepare('SELECT * FROM orders WHERE client_id = ? ORDER BY due_date DESC LIMIT 50').all(id) as Order[];
    const chats = db.prepare('SELECT * FROM chats WHERE client_id = ? AND erased = 0').all(id) as Chat[];
    const spent = orders.filter((o) => o.status === 'closed').reduce((t, o) => t + (o.final_price_cents ?? 0), 0);
    const others = db.prepare('SELECT id, name FROM clients WHERE id != ? AND erased_at IS NULL ORDER BY name COLLATE NOCASE LIMIT 500').all(id) as { id: number; name: string }[];
    const body = html`${topbar(c.name, { back: '/clients' })}${errorSummary(errors)}
<div class="cols"><div class="stack">
<div class="grid3"><div class="stat"><span class="label">Замовлень</span><strong>${orders.length}</strong></div><div class="stat"><span class="label">Сплачено</span><strong>${eur(spent)}</strong></div><div class="stat"><span class="label">Мова</span><strong class="word" lang="uk">${langName(clientLangFromMessages(db, id) ?? c.lang)}</strong></div></div>
${section('Чати', chats.length ? html`<div class="list">${chats.map((x) => html`<a class="row" href="/chats/${x.id}">${channelTag(x.channel)} ${x.title}</a>`)}</div>` : html`<p class="small muted">Чатів немає.</p>`)}
${section('Замовлення', orders.length ? html`<div class="stack">${orders.map((o) => orderRow(db, o, { showDate: true }))}</div>` : html`<p class="small muted">Замовлень немає.</p>`)}
</div><div class="stack">
<form method="post" action="/clients/${id}" class="card pad stack">${field({ name: 'name', label: 'Імʼя', value: c.name, errors })}<div class="field"><label for="f-notes">Нотатки</label><textarea id="f-notes" name="notes" rows="3" maxlength="2000">${c.notes}</textarea></div>${button('Зберегти')}</form>
${others.length ? html`<form method="post" action="/clients/${id}/merge" class="card pad stack" data-confirm="Обʼєднати клієнтів? Замовлення й чати перейдуть сюди."><div class="field"><label for="f-merge">Це та сама людина, що й</label><select id="f-merge" name="mergeId">${others.map((x) => html`<option value="${x.id}">${x.name}</option>`)}</select></div>${button('Обʼєднати')}</form>` : ''}
<div class="card pad stack"><h2 class="serif">Дані клієнта (RGPD)</h2>${button('Зберегти дані клієнта у файл', { href: `/clients/${id}/export`, attrs: 'data-file' })}
${postButton(`/clients/${id}/erase`, 'Стерти клієнта', { kind: 'danger', confirm: 'Стерти імʼя, чати, повідомлення й медіа клієнта? Суми в замовленнях залишаться анонімно.' })}</div>
</div></div>`;
    return sendHtml(reply, shell(db, { title: c.name, active: 'chats', body, toast: q(req).t, error: errors.length > 0 }), status);
  };
  app.get('/clients/:id', async (req, reply) => clientPage(req, reply, idParam(req)));
  app.post('/clients/:id', async (req, reply) => {
    const id = idParam(req); const b = body(req);
    try { updateClient(db, id, { name: b.name, notes: b.notes }); return see(reply, `/clients/${id}?t=saved`); }
    catch (e) { const f = fieldErrors(e, 'name'); return clientPage(req, reply, id, f.errors, f.status); }
  });
  app.post('/clients/:id/merge', async (req, reply) => {
    const id = idParam(req); mergeClients(db, id, Number(body(req).mergeId));
    return see(reply, `/clients/${id}?t=merged`);
  });
  app.get('/clients/:id/export', async (req, reply) => {
    const id = idParam(req);
    const data = exportClient(db, id);
    return reply.header('content-disposition', `attachment; filename="client-${id}.json"`).type('application/json; charset=utf-8').send(JSON.stringify(data, null, 2));
  });
  app.post('/clients/:id/erase', async (req, reply) => {
    eraseClient(db, idParam(req), privacy, ctx.now());
    return see(reply, '/clients?t=erased');
  });
  void clientForChat; void getProposal; void statusChip;
}

function fmtLeft(ms: number): string {
  const h = Math.floor(ms / 3600_000);
  if (h >= 48) return `${Math.floor(h / 24)} дн.`;
  if (h >= 1) return `${h} год`;
  return `${Math.max(1, Math.floor(ms / 60_000))} хв`;
}
