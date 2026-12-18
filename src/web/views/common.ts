// Page shell with live counts, banners and toasts.
import type { DB } from '../../db/index.ts';
import { html, type Raw } from '../../lib/html.ts';
import { page, banner, button, type FieldErr } from '../ui.ts';
import { channelInfo } from '../../channels/registry.ts';
import { unreadChats } from '../../domain/unread.ts';
import { DomainError } from '../../domain/catalog.ts';
import { asset } from '../assets.ts';

export const TOASTS: Record<string, string> = {
  photo_found: 'Фото знайдено на lidl.pt', photo_none: 'На lidl.pt такого товару не знайшлося', photo_error: 'lidl.pt не відповідає — спробуйте пізніше',
  photo_chosen: 'Фото замінено', photo_off: 'Фото прибрано', photo_own: 'Своє фото збережено', photo_kept: 'Знайдено на lidl.pt — ваше фото залишилось',
  saved: 'Збережено', voice_picked: 'Голос обрано', voice_failed: 'ElevenLabs зараз не відповідає — спробуйте пізніше', voice_none: 'Українських голосів не знайдено', voice_paid: 'Цей голос з бібліотеки ElevenLabs працює лише на платному тарифі — його не збережено. Оберіть інший.', created: 'Замовлення створено', updated: 'Замовлення оновлено', closed: 'Замовлення закрито', cancelled: 'Замовлення скасовано',
  deleted: 'Видалено', nothing_selected: 'Нічого не вибрано', nothing_deleted: 'Нічого не видалено', queued: 'Повідомлення надсилається', prepaid: 'Передоплату записано', status: 'Статус змінено', snoozed: 'Сховано до нового повідомлення', nothing_new: 'Нічого нового: усі повідомлення вже належать замовленням', rechecked_found: 'ШІ знайшов домовленість — перевірте пропозицію', rechecked_none: 'ШІ перевірив: домовленості поки немає', linked: 'Повідомлення привʼязано до замовлення', unlinked: 'Повідомлення відвʼязано', paid_ack: 'Оплату підтверджено — запишіть суму', jev_ok: 'Jev: ключ працює', jev_fail: 'Jev: ключ не працює',
  rejected: 'Позначено: це не замовлення', applied: 'Ціни оновлено', draft: 'Чек розпізнано — перевірте й застосуйте', merged: 'Клієнтів обʼєднано',
  erased: 'Дані клієнта стерто', revoked: 'Пристрій відʼєднано', password: 'Пароль змінено', synced: 'Lidl Plus перевірено',
  hidden: 'Чат приховано, нові повідомлення не зберігаються', shown: 'Чат знову видно', added: 'Додано', read: 'Усе прочитано', login_sent: 'Код надіслано', connected: 'Підключення збережено',
  merged_bake: 'Обʼєднано в один торт', sent: 'Надіслано', lidl_lists: 'Списки Lidl Plus завантажено',
  added_no_photo: 'Додано, але знімок не зберігся — сфотографуйте товар ще раз', saved_no_photo: 'Збережено, але фото не зберіглося — оберіть або зробіть його ще раз',
  added_my_photo: 'Додано. Обране фото вже недоступне, тому збережено ваш знімок', saved_my_photo: 'Збережено. Обране фото вже недоступне, тому збережено ваш знімок',
  photo_search_on: 'Пошук фото підключено', photo_search_off: 'Пошук фото вимкнено',
};

export interface Shell { title: string; active: string; body: Raw | Raw[]; toast?: string; error?: boolean; fab?: boolean; banners?: Raw[] }

export function counts(db: DB) {
  const notes = (db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE read_at IS NULL').get() as { n: number }).n;
  return { chats: unreadChats(db), notes };
}

export function shell(db: DB, s: Shell): string {
  const c = counts(db);
  const lost = db.prepare("SELECT id FROM channels WHERE status = 'lost'").all() as { id: string }[];
  const banners = [
    ...lost.map((l) => banner('alert', `${channelInfo(l.id).label}: зʼєднання втрачено. Нові повідомлення не надходять.`, { href: '/more/connections', label: 'Підключити' })),
    ...(s.banners ?? []),
  ];
  return page({
    title: s.title, nav: { active: s.active, unreadChats: c.chats, unreadNotes: c.notes }, body: Array.isArray(s.body) ? html`${s.body}` : s.body,
    banners, toast: s.toast ? TOASTS[s.toast] ?? null : null, error: s.error, fab: s.fab,
  });
}

/** A standalone error page (works without a session). */
export function errorPage(status: number, title: string, text: string, link?: { href: string; label: string }): string {
  return '<!doctype html>' + html`<html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Помилка: ${title} · Abelinha CRM</title><link rel="stylesheet" href="${asset('app.css')}"></head>
<body><main id="main" class="narrow" style="padding-top:48px;max-width:520px"><img src="/static/logo-160.png" alt="Abelinha Feliz" width="96" height="72" style="object-fit:contain">
<div class="card pad stack" role="alert"><span class="label">Помилка ${status}</span><h1>${title}</h1><p class="muted" style="margin:0">${text}</p>
<div class="hstack">${link ? button(link.label, { href: link.href, kind: 'primary' }) : ''}${button('На головну', { href: '/' })}</div></div></main></body></html>`.s;
}

/** Turns a DomainError into field errors for inline display; anything else is rethrown. */
export function fieldErrors(e: unknown, fallbackField = 'form'): { errors: FieldErr[]; status: number } {
  if (e instanceof DomainError) return { errors: [{ field: e.field ?? fallbackField, message: e.message }], status: e.status };
  throw e;
}
