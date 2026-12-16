// The photographed product's offers from online shops on the product form (DESIGN.md › Components). Used for the page and for the
// pieces app.js puts in place when the search is over.
import { html, raw, type Raw } from '../../lib/html.ts';
import { eur } from '../../lib/money.ts';
import { button, icon } from '../ui.ts';
import { fmtNeed } from './orders.ts';
import type { WebFill, WebFound } from '../../domain/webOffers.ts';

const told = (o: WebFound['offers'][number]) => [fmtNeed(o.pack, o.unit), o.priceCents === null ? 'ціни немає' : eur(o.priceCents), o.store].join(' · ');
/** «Яка упаковка у вас?»: one tap fills size, price and shop. Without a list the settled offer travels as a hidden field. */
export function offersList(web: WebFound, f: WebFill): Raw {
  if (!f.rows.length) return html`<input type="hidden" name="offer" value="${f.mark ?? ''}">`;
  const oneSize = new Set(f.rows.map((i) => `${web.offers[i].pack} ${web.offers[i].unit}`)).size === 1 && f.rows.length > 1;
  return html`<fieldset class="field offers" id="web-offers"><legend>Яка упаковка у вас?</legend>${oneSize ? html`<span class="small muted">Розмір однаковий, оберіть магазин.</span>` : ''}
${f.rows.map((i) => html`<label class="pick"><input type="radio" name="offer" value="${i}" ${i === f.mark ? raw('checked') : ''}><span>${told(web.offers[i])}</span></label>`)}</fieldset>`;
}
/** Where the price is from, with the shop's page. It opens outside the installed app's page: that one has no way back. */
export function offerSource(web: WebFound, f: WebFill): Raw {
  if (f.rows.length && f.mark === null) return html`Розміри й ціни знайдено. <a href="#web-offers">Оберіть свою упаковку</a>`;
  const o = f.choice === null ? null : web.offers[f.choice];
  if (!o || !Object.keys(f.net).some((k) => k !== 'name')) return html``;
  return html`${f.net.price ? `Ціна з сайту ${o.store}, у магазині може бути інша.` : `Дані з сайту ${o.store}.`} <a href="${o.url}" target="_blank" rel="noopener noreferrer">Сторінка товару</a>`;
}
export const TAKE = 'Взяти фото з магазину'; export const BACK = 'Повернути моє фото';
/** Her photo and the shop's side by side. Hers stays the product's photo until she takes the other one. */
export function photoOffer(o: { at: number; mine: string; shop: string; taken: boolean }): Raw {
  const pic = (src: string, label: string, on: boolean) => html`<figure class="${on ? 'on' : ''}"><img src="${src}" alt="${label}" data-zoom="${label}"><figcaption>${icon('check', 16)}${label}</figcaption></figure>`;
  return html`<div class="pics${o.taken ? ' taken' : ''}" data-pics="${o.at}">${pic(o.mine, 'Ваше фото', !o.taken)}${pic(o.shop, 'Фото з магазину', o.taken)}
${button(o.taken ? BACK : TAKE, { type: 'button', attrs: `data-action="photo-swap" data-take="${TAKE}" data-back="${BACK}"` })}<span class="sr-only" role="status" data-pics-said></span></div>`;
}
