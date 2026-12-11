# Remove the separate «Продаж шматочками»: small orders are merged real orders

Date: 2026-12-11 · Depth: standard · Changes: docs/compound-v/specs/2026-12-11-abelinha-crm.md §3 item 31

## Request (owner, verbatim)
«Я вообще не понимаю, зачем ті отдельно создал Продаж шматочками? Нужно обединять реальные заказы - это и есть шматочки, если клиент заказывает мало»

## Decision
- **Remove the separate slice-sale flow.** This covers the «Продаж шматочками» screen and its entry points, the slice bake mode, slice lines, slice weight 150/200/250, reserve slices, the «Оголошення в чат» announcement, the AI «додати до розпродажу» proposal (kind `slice`) and its analytics format.
- **A small order is an ordinary order** with its own weight (from 200 g), its own price by weight × the cake's price per kg, packaging and prepayment, exactly like any order.
- **Merging real orders stays the only way** to bake one cake for several clients: «Об'єднати замовлення» with manual selection and an optional AI hint.
  - The merge screen has only one mode: one physical cake whose weight is the sum of the selected orders' weights. The «Шматочками» mode and the reserve are removed.
  - Each order keeps its own price, payment, packaging and status.
  - The cost price is computed once per bake (ingredients for the total weight) and split between the orders by weight, as now for merges.
  - **Close weigh-in:** if the real cake weighs more or less than the sum, the price of each order stays as quoted, and only the cost per order is recomputed by its weight share. This is the existing merge rule.
- **AI hint:** when a new small order (for example below 1 kg; the threshold is in Settings, default 1 kg) is for a cake and date that already have open orders, the proposal card offers «Обʼєднати з #N» next to «Створити». The owner decides; nothing merges by itself. Without AI, the order list marks such orders «можна обʼєднати».
- **Data:**
  - There is no production data yet, since the app is not deployed.
  - A migration drops or ignores the slice-only tables and columns safely.
  - Demo and seed data must not contain slice sales.
- **Copy:** no «шматочок» or «шматочками» anywhere in the UI.

## Out of scope
Anything else on the merge screen beyond removing the slice mode.
