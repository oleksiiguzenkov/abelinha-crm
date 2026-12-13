# Closing an order: modal with real weight and unexpected costs

Date: 2026-12-12 · Depth: light · Builds on: docs/compound-v/specs/2026-12-11-abelinha-crm.md (lines 19, 68, 98, 199–200, 245–246: evening weight question, closing, re-weighed price)

## Request (owner, verbatim)
«Закрытие заказа должно запускать модальное окно в котором жена ввожит реальный вес торта + непредвиденные затраты (типа коржи не получились и их нужно было переделывать). Эти затраты она вводит самосточтельно в евро путем ввода цифры в инпут»

## What changes
1. **One modal for closing.** «Закрити замовлення» on the order page, the evening push link and any other close entry point all open one modal (a native <dialog>, accessible, with focus trapped and Esc to cancel). It has these fields:
   - **«Реальна вага, кг»:** required for weight orders, prefilled with the ordered weight. It uses the existing validation (from 200 g, cap 1000 kg).
   - **«Непередбачені витрати, €»:** optional, a number ≥ 0 with a comma or a dot, cap 10 000 €, and empty means 0. Its hint reads: «напр. коржі не вдалися й довелося переробити».
   - **The rest of the existing close fields:** whatever the close already asks for (the remaining payment and payment method), unchanged.
   - **«Закрити» and «Скасувати».**
2. **Effect:**
   - The real weight recalculates the price and cost by the existing rules (the client pays the re-weighed price; merged orders keep their quoted prices).
   - The unexpected costs are added to the **cost price only**, never to the client price, and are stored separately on the order, so analytics can show them («Непередбачені витрати») and the margin drops by that amount.
   - **Merged bake:** the modal closes the bake. The unexpected costs belong to the bake and are split between its orders by weight, like the rest of the bake's cost.
3. **The closed order page** shows the cost lines including «Непередбачені витрати: X €» when it is above 0.
4. **Without JS:** the close goes to a normal page with the same form.

## Out of scope
A free-text reason for the costs (the owner asked for a number only).

## Also in this run
- **Low finding of run 20261212-225149:** a 429 with a huge retry-after can pause Jev indefinitely. Cap the pause, for example at 1 h, in src/ai/jev.ts.
