// Shared UI components (DESIGN.md › Components). Pages build only from these.
import { html, raw, type Raw } from '../lib/html.ts';
import { channelInfo } from '../channels/registry.ts';
import { eur } from '../lib/money.ts';
import { cakePhoto } from '../domain/catalog.ts';
import { embedUrl, watchUrl, type Video } from '../domain/videos.ts';
import { STATUS_LABEL, type Status } from '../domain/orderStates.ts';
import { asset } from './assets.ts';
import { pwaHead } from './pwa.ts';

const P = (d: string) => `<path d="${d}"></path>`;
const ICONS: Record<string, string> = {
  today: '<rect x="3.5" y="5" width="17" height="15" rx="3"></rect>' + P('M3.5 10h17M8 3v4M16 3v4') + '<circle cx="12" cy="15" r="1.6"></circle>',
  chats: P('M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.2A8 8 0 1 1 20 12Z'),
  orders: P('M4 18h16M5.5 18v-5a6.5 6.5 0 0 1 13 0v5M12 6.5V4M9 4h6'),
  shop: P('M4 8h16l-1.5 11a2 2 0 0 1-2 1.7h-9a2 2 0 0 1-2-1.7Z') + P('M9 11V6a3 3 0 0 1 6 0v5'),
  more: '<rect x="4" y="4" width="6.5" height="6.5" rx="2"></rect><rect x="13.5" y="4" width="6.5" height="6.5" rx="2"></rect><rect x="4" y="13.5" width="6.5" height="6.5" rx="2"></rect><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="2"></rect>',
  bell: P('M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15Z') + P('M10 20.5a2 2 0 0 0 4 0'),
  spark: P('M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8Z') + P('M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8Z'),
  plus: P('M12 5v14M5 12h14'),
  chev: P('m9 6 6 6-6 6'),
  search: '<circle cx="11" cy="11" r="6.5"></circle>' + P('m16 16 4.5 4.5'),
  back: P('m15 6-6 6 6 6'),
  scale: P('M5 20h14l-2-11H7Z') + '<circle cx="12" cy="6" r="2.2"></circle>',
  card: '<rect x="3" y="6" width="18" height="13" rx="2.5"></rect>' + P('M3 10h18M7 15h3'),
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"></rect>' + P('M5 11a7 7 0 0 0 14 0M12 18v3'),
  chart: P('M4 20V10M10 20V4M16 20v-7M22 20H2'),
  book: P('M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3Z') + P('M5 17a3 3 0 0 1 3-3h11'),
  people: '<circle cx="9" cy="8" r="3.2"></circle>' + P('M3 20a6 6 0 0 1 12 0M16 4.5a3 3 0 0 1 0 6M18 20a6 6 0 0 0-3-5.2'),
  receipt: P('M6 3h12v18l-3-2-3 2-3-2-3 2Z') + P('M9 8h6M9 12h6'),
  link: P('M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1'),
  dots: '<circle cx="5" cy="12" r="1.6"></circle><circle cx="12" cy="12" r="1.6"></circle><circle cx="19" cy="12" r="1.6"></circle>',
  send: P('M5 12h14M13 6l6 6-6 6'),
  camera: P('M4 8.5A2.5 2.5 0 0 1 6.5 6h1.8l1.4-2h4.6l1.4 2h1.8A2.5 2.5 0 0 1 20 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5Z') + '<circle cx="12" cy="13" r="3.5"></circle>',
  upload: P('M12 15V4M7.5 8.5 12 4l4.5 4.5M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3'),
  clip: P('M20 11.5 12.2 19.3a5 5 0 0 1-7.1-7.1l8-8a3.4 3.4 0 0 1 4.8 4.8l-8 8a1.7 1.7 0 0 1-2.4-2.4l7.3-7.3'),
  edit: P('M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16Z') + P('M13.5 6.5l4 4'),
  trash: P('M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13M10 11v5M14 11v5'),
  check: P('m5 12.5 4.5 4.5L19 7.5'),
  eye: P('M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z') + '<circle cx="12" cy="12" r="2.8"></circle>',
  merge: P('M6 4v4a4 4 0 0 0 4 4h4a4 4 0 0 1 4 4v4M18 4v4a4 4 0 0 1-4 4') + P('m3.5 18 2.5 2.5L8.5 18'),
  x: P('M6 6l12 12M18 6 6 18'),
  user: '<circle cx="12" cy="8" r="3.6"></circle>' + P('M4.5 20a7.5 7.5 0 0 1 15 0'),
  gear: '<circle cx="12" cy="12" r="3"></circle>' + P('M19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2Z'),
};
export function icon(name: string, size = 20): Raw {
  return raw(`<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] ?? ''}</svg>`);
}

export interface Nav { active: string; unreadChats?: number; unreadNotes?: number }
const NAV: [string, string, string, string][] = [
  ['today', '/', 'Сьогодні', 'today'], ['chats', '/chats', 'Чати', 'chats'], ['orders', '/orders', 'Замовлення', 'orders'], ['shop', '/shopping', 'Закупівлі', 'shop'], ['more', '/more', 'Ще', 'more'],
];
function navLinks(n: Nav): Raw[] {
  return NAV.map(([id, href, label, ic]) => html`<a href="${href}" ${raw(n.active === id ? 'aria-current="page"' : '')}><span class="ic">${icon(ic, 22)}${id === 'chats' && n.unreadChats ? html`<span class="badge">${n.unreadChats}</span>` : ''}</span>${label}</a>`);
}

export interface PageOpts {
  title: string; nav: Nav; body: Raw; banners?: Raw[]; toast?: string | null; error?: boolean; fab?: boolean; csp?: string; scripts?: string[]; bodyClass?: string;
}
export function page(o: PageOpts): string {
  return '<!doctype html>' + html`<html lang="uk"><head><meta charset="utf-8">
<title>${o.error ? 'Помилка: ' : ''}${o.title} · Abelinha CRM</title>
${pwaHead()}
<link rel="preload" href="/static/fonts/manrope-cyrillic-400-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${asset('app.css')}"><script src="${asset('app.js')}" defer></script></head>
<body class="${o.bodyClass ?? ''}"><a class="skip" href="#main">До змісту</a><div class="app">
<nav class="rail" aria-label="Основна навігація"><img class="logo" src="/static/logo-160.png" alt="Abelinha Feliz">${navLinks(o.nav)}<span class="sp"></span>
<a href="/notifications"><span class="ic">${icon('bell', 22)}${o.nav.unreadNotes ? html`<span class="badge">${o.nav.unreadNotes}</span>` : ''}</span>Сповіщення</a></nav>
<main id="main" tabindex="-1">${o.banners ?? []}${o.body}</main>
${o.fab ? html`<a class="fab" href="/orders/new" aria-label="Нове замовлення вручну">${icon('plus', 26)}</a>` : ''}
<nav class="tabbar" aria-label="Основна навігація">${navLinks(o.nav)}</nav></div>
${beePanel()}
${o.toast ? html`<div class="toast" role="status">${o.toast}</div>` : ''}</body></html>`.s;
}

/** Абелінья (spec 2026-12-18): the round bee on every signed-in page and her panel. Hidden until app.js can run her. */
function beePanel(): Raw {
  return html`<button class="bee" type="button" hidden data-bee data-action="bee" aria-label="Абелінья — голосовий помічник" aria-haspopup="dialog" aria-controls="bee-panel" aria-expanded="false"><img src="/static/abelinha-96.webp" alt="" width="56" height="56" decoding="async"></button>
<section class="bee-panel" id="bee-panel" role="dialog" aria-labelledby="bee-title" hidden data-bee-panel>
<header class="bee-head"><img src="/static/abelinha-96.webp" alt="" width="44" height="44"><div class="grow"><h2 id="bee-title">Абелінья</h2><p class="bee-state" data-bee-state aria-live="polite">Слухаю…</p></div>
<button class="iconbtn" type="button" data-bee-close data-action="bee-close" aria-label="Закрити Абелінью">${icon('x', 20)}</button></header>
<div class="bee-log" data-bee-log aria-live="polite"></div>
<div class="bee-foot"><button class="btn bee-talk" type="button" data-bee-talk data-action="bee-talk" hidden>Говорити</button>
<div class="bee-type" data-bee-type><label class="vh" for="bee-text">Написати Абеліньї</label><input id="bee-text" maxlength="1000" placeholder="Або напишіть…" enterkeyhint="send" autocomplete="off"><button class="btn sm" type="button" data-action="bee-send">Надіслати</button></div></div>
</section>`;
}

export function topbar(title: string, opts: { back?: string; sub?: string | Raw; right?: Raw; logo?: boolean } = {}): Raw {
  return html`<header class="topbar">${opts.back ? html`<a class="back" href="${opts.back}" aria-label="Назад">${icon('back')}</a>` : ''}
${opts.logo ? html`<img class="logo" src="/static/logo-160.png" alt="Abelinha Feliz">` : ''}
<div class="grow">${opts.sub ? html`<div class="date">${opts.sub}</div>` : ''}<h1>${title}</h1></div>${opts.right ?? ''}</header>`;
}

export function chip(text: string, kind: '' | 'ok' | 'warn' | 'alert' = ''): Raw { return html`<span class="chip ${kind}">${text}</span>`; }
export function channelTag(id: string | null, extra?: string): Raw {
  const c = channelInfo(id);
  const ink = c.id === 'telegram' ? '#1E5F92' : c.id === 'whatsapp' ? '#1A6E3D' : c.id === 'instagram' ? '#9C2468' : '#5C4A40';
  return html`<span class="chan" style="color:${ink}" data-channel="${c.id}"><i style="background:${c.color}"></i>${c.label}${extra ? html` · <span class="muted">${extra}</span>` : ''}</span>`;
}
export function cakeThumb(url: string | null | undefined, alt: string, cls = ''): Raw {
  return html`<img class="thumb ${cls}" src="${cakePhoto(url)}" alt="${alt}" loading="lazy" referrerpolicy="no-referrer">`;
}
/** The small copy of a product photo, for lists (lib/smallPhoto.ts); app.js opens the full one on a tap. */
export const smallSrc = (url: string) => (url.startsWith('/media/products/') ? `${url}?small` : url);
/** A product photo: only a downloaded local file is shown (never an outside URL); otherwise the initials tile. */
export function productThumb(url: string | null | undefined, name: string, cls = 'sm'): Raw {
  // data-zoom: app.js shows it big (hover on a mouse, tap opens a lightbox; owner 2026-12-13)
  if (url && url.startsWith('/media/')) return html`<img class="thumb prod ${cls}" src="${cls === 'lg' ? url : smallSrc(url)}" alt="" loading="lazy" width="56" height="56" data-zoom="${name}">`;
  return html`<span class="thumb ini ${cls}" aria-hidden="true">${name.slice(0, 2).toUpperCase()}</span>`;
}
/** A recipe's YouTube videos, one under another: edge to edge on a phone, the whole content width on a computer, a Short upright.
 *  The real player (one tap; a picture that creates the player on tap needs a second one on iPhone), fetched only when it
 *  comes near the screen. The site's Referrer-Policy would send YouTube no referrer (error 153): the frame sends the origin only.
 *  Offline app.js puts a line of text in its place. */
export function videoBlock(videos: Video[], cakeName: string): Raw {
  if (!videos.length) return html``;
  return html`<section class="block videos"><h2 class="label">Відео</h2>${videos.map((v, i) => html`<div class="video${v.short ? ' short' : ''}">
<iframe src="${embedUrl(v)}" title="Відео ${i + 1}: ${cakeName}" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allow="fullscreen; picture-in-picture; encrypted-media" allowfullscreen></iframe>
<a class="video-link" href="${watchUrl(v)}" target="_blank" rel="noopener">${icon('link', 18)} Відкрити на YouTube${videos.length > 1 ? html`<span class="sr-only">: відео ${i + 1}</span>` : ''}</a></div>`)}</section>`;
}
export function statusChip(s: Status): Raw {
  const kind = s === 'closed' || s === 'ready' || s === 'issued' ? 'ok' : s === 'cancelled' ? 'alert' : s === 'prepaid' ? 'warn' : '';
  return chip(STATUS_LABEL[s], kind);
}
export function section(label: string, body: Raw | Raw[], extra?: Raw): Raw {
  return html`<section class="block"><div class="between"><h2 class="label">${label}</h2>${extra ?? ''}</div>${body}</section>`;
}
export function empty(title: string, text: string, action?: Raw, ic = 'spark'): Raw {
  return html`<div class="card empty"><span class="empty-ic" aria-hidden="true">${icon(ic, 26)}</span><strong>${title}</strong><span class="empty-t">${text}</span>${action ? html`<div class="empty-a">${action}</div>` : ''}</div>`;
}

/** A styled file chooser: the real input is visually hidden behind a drop zone and one or two choice buttons (labels).
 *  `camera` adds «Сфотографувати» (sets capture) next to «Обрати файл» (clears it); app.js shows the chosen name and an image preview. */
export function fileDrop(o: { id: string; name: string; accept: string; title: string; text: string; camera?: string; choose: string; errors?: FieldErr[]; field?: string; ic?: string }): Raw {
  const err = o.errors?.find((e) => e.field === (o.field ?? o.name));
  return html`<div class="field filedrop" id="f-${o.field ?? o.name}" data-filedrop>
<input class="vh" id="${o.id}" type="file" name="${o.name}" accept="${o.accept}" ${o.camera ? raw('capture="environment"') : ''} ${err ? raw(`aria-invalid="true" aria-describedby="e-${o.field ?? o.name}"`) : ''}>
<label class="drop" for="${o.id}"><span class="drop-ic" aria-hidden="true">${icon(o.ic ?? 'receipt', 28)}</span><strong>${o.title}</strong><span class="small muted">${o.text}</span>
<span class="drop-file" data-file-name hidden></span><img class="drop-preview" data-file-preview alt="" hidden></label>
<div class="drop-actions">${o.camera ? html`<label class="btn primary block" for="${o.id}" data-capture="environment">${icon('camera', 18)} ${o.camera}</label>` : ''}
<label class="btn block ${o.camera ? '' : 'primary'}" for="${o.id}" data-capture="">${icon('upload', 18)} ${o.choose}</label></div>
${err ? html`<span class="err" id="e-${o.field ?? o.name}">${err.message}</span>` : ''}</div>`;
}

/** «Сфотографувати»: one tap opens the rear camera, the second, quiet action takes a picture from the gallery. app.js sends the
 *  shot by itself (made smaller first), shows it with a status line and keeps it for «Спробувати ще раз»; without JS it is a
 *  file field with a button. `own` = a photo for this product, `new` = read it into a form, `tag` = a price tag, which lives
 *  inside the product form (a block, not a form of its own: the page gives its no-JS button). */
export function photoShot(o: { id: string; kind: 'new' | 'own' | 'tag'; action: string; name: string; camera: string; gallery?: string; busy: string; primary?: boolean; errors?: FieldErr[]; /** the product form has its own no-JS file field, so what is typed there goes along */ jsOnly?: boolean }): Raw {
  const err = o.errors?.find((e) => e.field === o.name);
  const inner = html`<input class="vh" id="${o.id}" type="file" name="${o.name}" accept="image/*" capture="environment" aria-label="${o.camera}" aria-describedby="e-${o.name}" ${err ? raw('aria-invalid="true"') : ''}>
<div class="shot-pick"><label class="btn ${o.primary ? 'primary' : ''}" for="${o.id}" data-capture="environment">${icon('camera', 20)} ${o.camera}</label><label class="btn ghost" for="${o.id}" data-capture="">${o.gallery ?? 'Обрати з галереї'}</label></div>
<div class="shot-work"><img data-shot-img alt="Ваш знімок" hidden><p data-shot-status aria-live="polite"></p></div>
<span class="err" id="e-${o.name}" data-shot-err>${err?.message ?? ''}</span><button type="button" class="btn primary" data-action="shot-retry" data-shot-retry hidden>Спробувати ще раз</button>`;
  const attrs = html`class="shot${o.jsOnly ? ' js-only' : ''}" id="f-${o.name}" data-shot="${o.kind}" data-url="${o.action}" data-busy-text="${o.busy}"`;
  return o.kind === 'tag' ? html`<div ${attrs}>${inner}</div>`
    : html`<form ${attrs} method="post" action="${o.action}" enctype="multipart/form-data">${inner}${o.jsOnly ? '' : html`<noscript>${button('Надіслати фото')}</noscript>`}</form>`;
}

/** How to put the CRM on an iPhone's Home Screen, in the words of Apple's Ukrainian interface. One text for the card on «Сьогодні» and for «Налаштування». */
export function installSteps(): Raw {
  return html`<ol class="isteps"><li>У Safari торкніть ${icon('upload', 18)} «Поширити». Якщо цієї кнопки не видно, спершу торкніть «Меню сторінки» поруч з адресою.</li>
<li>Прокрутіть список і торкніть «На Початковий екран».</li>
<li>Якщо є перемикач «Відкрити як вебпрограму», увімкніть його. Торкніть «Додати».</li></ol>
<p class="small muted">Далі відкривайте CRM з іконки «Abelinha». Можливо, доведеться ще раз увійти. Сповіщення й число непрочитаних чатів на іконці вмикаються вже там: «Ще» → «Налаштування» → «Увімкнути сповіщення».</p>`;
}
/** The one-time card, two lines and folded steps: hidden until app.js finds an iPhone browser without the installed app; closing it hides it on this device for good. */
export function installHint(): Raw {
  return html`<section class="card pad install" data-install-hint aria-labelledby="install-h" hidden><div class="between"><h2 class="serif" id="install-h">Встановіть CRM на iPhone</h2>
<button type="button" class="iconbtn ghost" data-action="install-close" aria-label="Закрити підказку">${icon('x', 20)}</button></div>
<p class="small muted">Відкриватиметься з іконки на весь екран.</p><details><summary>Як встановити</summary>${installSteps()}</details></section>`;
}

/** One-of-many choice as a row of chips (radios hidden behind styled labels). */
export function chipRadios(o: { name: string; legend: string; options: [string, string | Raw, string?][]; selected: string; id?: string; scroll?: boolean; form?: string }): Raw {
  return html`<fieldset class="field chips-f" ${o.id ? html`id="${o.id}"` : ''}><legend>${o.legend}</legend><div class="seg ${o.scroll ? 'scroll' : 'wrap'}">
${o.options.map(([v, l, sr]) => html`<label><input type="radio" name="${o.name}" value="${v}" ${v === o.selected ? raw('checked') : ''} ${o.form ? html`form="${o.form}"` : ''}><span>${l}${sr ? html`<span class="sr-only"> ${sr}</span>` : ''}</span></label>`)}</div></fieldset>`;
}

/** An overflow menu: an icon button that toggles a popover (a sheet from the bottom on phones, a dropdown under the button on wider screens). */
export function menu(id: string, label: string, items: Raw | Raw[]): Raw {
  return html`<button type="button" class="iconbtn" popovertarget="${id}" aria-label="${label}" aria-haspopup="true">${icon('dots', 22)}</button>
<div id="${id}" class="menu" popover="auto" aria-label="${label}"><div class="menu-h"><strong>${label}</strong><button type="button" class="iconbtn ghost" popovertarget="${id}" popovertargetaction="hide" aria-label="Закрити">${icon('x', 20)}</button></div>${items}</div>`;
}
export function moneyLine(label: string | Raw, cents: number | null, opts: { sub?: string; total?: boolean; sign?: boolean } = {}): Raw {
  return html`<div class="line ${opts.total ? 'total' : ''}"><span>${label}${opts.sub ? html` <span class="muted">${opts.sub}</span>` : ''}</span><span class="num">${cents === null ? '—' : eur(cents, { sign: opts.sign })}</span></div>`;
}
export function button(label: string | Raw, o: { kind?: 'primary' | 'dark' | 'danger' | 'ghost' | ''; href?: string; type?: 'submit' | 'button'; name?: string; value?: string; attrs?: string; block?: boolean; sm?: boolean; formaction?: string; cls?: string } = {}): Raw {
  const cls = `btn ${o.kind ?? ''} ${o.block ? 'block' : ''} ${o.sm ? 'sm' : ''} ${o.cls ?? ''}`;
  if (o.href) return html`<a class="${cls}" href="${o.href}" ${raw(o.attrs ?? '')}>${label}</a>`;
  return html`<button class="${cls}" type="${o.type ?? 'submit'}" ${o.name ? raw(`name="${o.name}"`) : ''} ${o.value !== undefined ? html`value="${o.value}"` : ''} ${o.formaction ? html`formaction="${o.formaction}"` : ''} ${raw(o.attrs ?? '')}>${label}</button>`;
}
/** A one-button POST form (state changes never ride on GET links). */
export function postButton(action: string, label: string | Raw, o: { kind?: 'primary' | 'dark' | 'danger' | 'ghost' | ''; fields?: Record<string, string | number>; confirm?: string; block?: boolean; sm?: boolean } = {}): Raw {
  return html`<form class="inline" method="post" action="${action}" ${o.confirm ? html`data-confirm="${o.confirm}"` : ''}>${Object.entries(o.fields ?? {}).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}${button(label, { kind: o.kind, block: o.block, sm: o.sm })}</form>`;
}

/** A form in a native <dialog> (close order, weigh a merged cake). Closed: app.js opens it with showModal() from a link
 *  carrying data-dialog="<id>". `open`: rendered open, so without JS it is a normal in-page form (the no-JS page) and
 *  app.js turns it into a modal on load. «Скасувати» is a link back to `back`, which app.js turns into closing the dialog. */
export function formDialog(o: { id: string; title: string; action: string; back: string; body: Raw; submit: string; open?: boolean; errors?: FieldErr[] }): Raw {
  return html`<dialog id="${o.id}" class="dlg" aria-labelledby="${o.id}-h" data-back="${o.back}" ${o.open ? raw('open data-autoopen') : ''}>
<form method="post" action="${o.action}" class="stack"><h2 class="serif" id="${o.id}-h">${o.title}</h2>${errorSummary(o.errors ?? [])}${o.body}
<div class="dlg-actions">${button(o.submit, { kind: 'primary' })}${button('Скасувати', { href: o.back, attrs: 'data-dialog-cancel' })}</div></form></dialog>`;
}

export interface FieldErr { field: string; message: string }
export function errorSummary(errors: FieldErr[]): Raw {
  if (!errors.length) return html``;
  return html`<div class="errsum" role="alert" tabindex="-1" data-autofocus><h2>Помилка: перевірте форму</h2><ul>${errors.map((e) => html`<li><a href="#f-${e.field}">${e.message}</a></li>`)}</ul></div>`;
}
/** `multiline`: a one-line text (a name) shown as a full-width textarea that grows with its content (CSS field-sizing, app.js fallback),
 *  so a long name is fully visible on a phone; line breaks are not typed (Enter) and the server folds any into spaces. */
export function field(o: { name: string; label: string; value?: string | number | null; type?: string; errors?: FieldErr[]; optional?: boolean; attrs?: string; inputmode?: string; hint?: string; autocomplete?: string; cls?: string; wrap?: string; multiline?: boolean }): Raw {
  const err = o.errors?.find((e) => e.field === o.name);
  const aria = err ? raw(`aria-invalid="true" aria-describedby="e-${o.name}"`) : '';
  return html`<div class="field${o.cls ? ` ${o.cls}` : ''}" ${raw(o.wrap ?? '')}><label for="f-${o.name}">${o.label}${o.optional ? html` <span class="opt">· необовʼязково</span>` : ''}</label>
${o.multiline ? html`<textarea id="f-${o.name}" name="${o.name}" rows="1" class="grow1" data-oneline autocomplete="${o.autocomplete ?? 'off'}" ${aria} ${raw(o.attrs ?? '')}>${o.value ?? ''}</textarea>`
    : html`<input id="f-${o.name}" name="${o.name}" type="${o.type ?? 'text'}" value="${o.value ?? ''}" ${o.inputmode ? html`inputmode="${o.inputmode}"` : ''} autocomplete="${o.autocomplete ?? 'off'}" ${aria} ${raw(o.attrs ?? '')}>`}
${o.hint ? html`<span class="small muted">${o.hint}</span>` : ''}${err ? html`<span class="err" id="e-${o.name}">${err.message}</span>` : ''}</div>`;
}
/** A number field with − / + buttons (app.js steps it by `step`); the field still accepts typed values and posts the same name. */
export function stepperField(o: { name: string; label: string; value?: string; errors?: FieldErr[]; inputmode?: string; hint?: string; step: number; unit: string; wrap?: string }): Raw {
  const err = o.errors?.find((e) => e.field === o.name);
  const st = String(o.step).replace('.', ',');
  return html`<div class="field stepf" ${raw(o.wrap ?? '')}><label for="f-${o.name}">${o.label}</label><div class="stepper">
<button type="button" class="btn" data-action="step" data-step="-${o.step}" data-for="f-${o.name}" aria-label="Менше на ${st} ${o.unit}">−</button>
<input id="f-${o.name}" name="${o.name}" type="text" value="${o.value ?? ''}" ${o.inputmode ? html`inputmode="${o.inputmode}"` : ''} autocomplete="off" ${err ? raw(`aria-invalid="true" aria-describedby="e-${o.name}"`) : ''}>
<button type="button" class="btn" data-action="step" data-step="${o.step}" data-for="f-${o.name}" aria-label="Більше на ${st} ${o.unit}">+</button></div>
${o.hint ? html`<span class="small muted">${o.hint}</span>` : ''}${err ? html`<span class="err" id="e-${o.name}">${err.message}</span>` : ''}</div>`;
}
export function banner(kind: 'warn' | 'alert' | 'ok' | 'ig', text: string | Raw, link?: { href: string; label: string }): Raw {
  return html`<div class="banner ${kind}" role="${kind === 'alert' ? 'alert' : 'status'}"><span>${text}</span>${link ? html`<a href="${link.href}">${link.label}</a>` : ''}</div>`;
}
export function initials(name: string): string {
  // whole characters only (an emoji is never cut in half); words without a letter or digit are skipped
  return name.split(/\s+/).map((w) => Array.from(w).find((c) => /[\p{L}\p{N}]/u.test(c)) ?? '').filter(Boolean).slice(0, 2).map((c) => c.toUpperCase()).join('') || '?';
}
