// The shop is picked, not typed (owner 2026-12-16): her shops first, then the common ones, last «Інший магазин…» with a field for a
// new name (app.css shows it only then, so it needs no script). The server turns any name into the one stored spelling.
import { html, raw, type Raw } from '../../lib/html.ts';
import type { DB } from '../../db/index.ts';
import { storeChoices, OTHER_STORE, STORE_MAX } from '../../domain/stores.ts';
import type { FieldErr } from '../ui.ts';

/** `value` shows as chosen also when it is new to the list; '' shows «Оберіть». */
export function storePicker(db: DB, o: { value: string; typed?: string; errors?: FieldErr[]; disabled?: boolean }): Raw {
  const err = o.errors?.find((e) => e.field === 'store'); const list = storeChoices(db);
  const options = !o.value || o.value === OTHER_STORE || list.includes(o.value) ? list : [o.value, ...list];
  return html`<div class="field store-pick"><label for="f-store">Магазин</label><select id="f-store" name="store" ${o.disabled ? raw('disabled') : ''} ${err ? raw('aria-invalid="true" aria-describedby="e-store"') : ''}>${o.value ? '' : html`<option value="" selected>Оберіть</option>`}${options.map((s) => html`<option value="${s}" ${s === o.value ? raw('selected') : ''}>${s}</option>`)}<option value="${OTHER_STORE}" ${o.value === OTHER_STORE ? raw('selected') : ''}>Інший магазин…</option></select>
<input id="f-store-new" name="store_new" type="text" value="${o.typed ?? ''}" maxlength="${STORE_MAX}" autocomplete="off" placeholder="Назва магазину" aria-label="Назва нового магазину" ${o.disabled ? raw('disabled') : ''}>${err ? html`<span class="err" id="e-store">${err.message}</span>` : ''}</div>`;
}
