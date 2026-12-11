# «Нове замовлення» form changes

Date: 2026-12-11 · Depth: light · Builds on: docs/compound-v/specs/2026-12-11-abelinha-crm.md (new order, pricing)

## Request (verbatim, owner)
На странице "Нове замовлення":
1) валидация веса - от 200 грамм и до бесконечности
2) инпут с клиентом на мобилке можно растянуть на всю ширину
3) Упаковка - инпут в который вводится ее цена
4) Духовка и Хто забере - нахуй не нужны
5) вместо кнопки Порахувати показывать уже посчитанное
6) из себестоимости убери "Електрика духовки"

## What changes
1. **Weight:** min 200 g, no upper limit. The −/+ step stays as it is. Below 200 gives a plain field error in Ukrainian.
2. **Client field:** on mobile (≤ 640 px) it spans the full width of the form. Keep the laptop layout as it is.
3. **Packaging:**
   - It becomes one optional price input («Упаковка, €») instead of the preset radios. Empty or 0 means no packaging.
   - The entered price is added to the client price as the «Упаковка» line.
   - **My call:** the packaging is passed through at cost, so the same amount also counts in the cost price.
   - The packaging presets in Settings are no longer used by this form. Remove them from the form only, and keep the stored data.
4. **Removed from the form:** the «Духовка» field (oven minutes) and «Хто забере» (recipient).
   - Existing orders keep their stored values. The order page may still show a stored recipient if one is set.
5. **No «Порахувати» button:**
   - The price block recalculates live as fields change, debounced, without a full reload.
   - Without JS, the server renders the calculation for the current values, and saving still works.
6. **Cost price:**
   - The «Електрика духовки» line is removed from the cost price, and oven electricity no longer counts in cost or margin for new calculations.
   - Orders already saved keep their stored numbers.
   - **Owner answer (2026-12-11, «Убирай конечно»):** the client-price line «Духовка» (the oven surcharge) also goes. Oven electricity is out of both the price and the cost of new calculations.
7. **Chat empty state (owner, same day):** «Коли домовитесь, натисніть «Замовлення» вгорі» was misleading, because the AI proposes orders itself. The new copy depends on whether AI is on for that chat.

## Out of scope
Other pages. Analytics recalculation of old orders.
