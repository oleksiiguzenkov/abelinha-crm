// «Знайти фото в інтернеті» and «Схоже в Lidl»: cards with pictures (DESIGN.md › Components). Every control belongs to the product
// form (form="pform"), so the cards work as plain form posts; app.js puts the same pieces in place without a reload.
import { html, raw, type Raw } from '../../lib/html.ts';
import { eur } from '../../lib/money.ts';
import { button, icon } from '../ui.ts';
import { fmtNeed } from './orders.ts';
import { QUERY_MAX, type Found } from '../../domain/photoSearch.ts';
import { packFromText } from '../../integrations/lidlShopping.ts';
import type { LidlCandidate } from '../../integrations/lidlSite.ts';

export const FORM = 'form="pform"';
const post = (to: 'search' | 'take') => `${FORM} formaction="/prices/photo/${to}" formnovalidate`;
export const BACK = 'Повернути моє фото';
const card = (o: { key: string; img: string; alt: string; title?: string; meta: string; on: boolean; bad?: boolean }) => html`<li><button type="submit" ${raw(post('take'))} name="take" value="${o.key}" class="pcard${o.on ? ' on' : ''}${o.bad ? ' bad' : ''}" aria-pressed="${o.on ? 'true' : 'false'}" ${o.bad ? raw('aria-disabled="true"') : ''}>
<span class="pcard-pic"><img src="${o.img}" alt="${o.alt}"><span class="pcard-on">${icon('check', 18)}</span></span>${o.title ? html`<span class="pcard-t" lang="pt">${o.title}</span>` : ''}<span class="pcard-m">${o.bad ? 'Фото недоступне' : o.meta}</span></button></li>`;

/** The picture in the form beside the one it replaces. Shown only while a found one is taken. */
export function photoPair(o: { mine: string | null; mineLabel: string; back: string; taken: string; save: boolean }): Raw {
  const pic = (src: string, label: string, on: boolean) => html`<figure class="${on ? 'on' : ''}"><img src="${src}" alt="${label}" data-zoom="${label}"><figcaption>${on ? icon('check', 16) : ''}${label}</figcaption></figure>`;
  return html`<div class="pics">${o.mine ? pic(o.mine, o.mineLabel, false) : ''}${pic(`/prices/web-pick/${o.taken}`, 'Нове фото', true)}
${o.save ? button('Зберегти', { kind: 'primary', attrs: FORM }) : ''}${button(o.back, { name: 'take', value: 'mine', attrs: `${post('take')} data-photo-back` })}</div>`;
}

export const SAYS = {
  running: 'Шукаю фото в інтернеті… Можна не чекати.',
  none: 'За цими словами фото не знайшлося. Змініть слова й шукайте ще раз.',
  words: 'Напишіть, що шукати: марку й назву товару.',
  key: html`Пошук фото зараз недоступний. Причину видно на сторінці <a href="/more/connections#photo-search">«Підключення»</a>.`,
  quota: 'Безкоштовні пошуки на цей місяць закінчилися. Залиште своє фото або сфотографуйте ще раз.',
  busy: 'Забагато пошуків за годину. Спробуйте трохи пізніше.',
  failed: 'Не вдалося знайти фото. Спробуйте ще раз.',
  bad: 'Це фото не завантажилося. Оберіть інше.',
  stale: 'Ці фото вже змінилися. Оберіть ще раз.',
} as const;
export const foundSays = (f: Found | undefined): string | Raw => !f ? '' : f.state === 'running' ? SAYS.running : f.state === 'none' ? SAYS.none : f.state === 'failed' ? SAYS[f.why ?? 'failed'] : 'Торкніться фото, яке взяти.';

/** The button, or the words of the search with its pictures under them. `taken` = the card whose picture is in the form: the rest is folded then. */
export function photoFindBody(o: { of: string; found: Found | undefined; taken: string | null; bad: string[]; words?: string }): Raw {
  const { found: f } = o;
  if (!f) return button(html`${icon('search', 18)} Знайти фото в інтернеті`, { attrs: `${post('search')} data-find-go` });
  const inner = html`<div class="find-q"><label for="f-photo-q">Що шукати</label><input id="f-photo-q" name="photo_q" type="search" ${raw(FORM)} value="${o.words ?? f.q}" maxlength="${QUERY_MAX}" autocomplete="off" enterkeyhint="search">${button('Шукати', { attrs: `${post('search')} data-find-go` })}</div>
${f.items.length ? html`<ul class="pcards" aria-label="Знайдені фото">${f.items.map((x, i) => { const key = `${f.tries}.${i}`; return card({ key, img: `/prices/photo/small/${o.of}/${key}`, alt: x.title || x.site, meta: x.site, on: o.taken === key, bad: o.bad.includes(key) }); })}</ul>` : ''}`;
  return f.items.length ? html`<details class="found" ${o.taken?.startsWith(`${f.tries}.`) ? '' : raw('open')}><summary>Фото з інтернету (${f.items.length})</summary>${inner}</details>` : inner;
}
/** `small`: the address of the picture through our server. */
export function lidlCards(cards: LidlCandidate[] | undefined, taken: string, small: (u: string) => string): Raw | '' {
  if (!cards?.length) return '';
  return html`<h3 class="find-h">Схоже в Lidl</h3><p class="small muted" style="margin:0">Торкніться свого товару: фото, упаковка й ціна впишуться самі.</p>
<ul class="pcards" aria-label="Схоже в Lidl">${cards.map((c, i) => { const pk = packFromText(c.pack); return card({ key: `l${i}`, img: small(c.image), alt: '', title: c.title, meta: [pk ? fmtNeed(pk.qty, pk.unit) : c.pack, c.priceCents ? eur(c.priceCents) : ''].filter(Boolean).join(' · '), on: taken === String(i) }); })}</ul>`;
}
