# «Приготування»: the recipe scaled to each order's weight

> **Superseded 2026-12-12 (owner: «Какие нахуй галочки? … Может это просто должно быть внутри самого заказа?»):** there is no separate page, no ticks, no what-if and no Wake Lock. The scaled ingredients are a read-only block «Інгредієнти на N кг» on the order page and the merged-bake page. Built in run 20261212-225149.

Date: 2026-12-12 · Depth: light · Builds on: docs/compound-v/specs/2026-12-11-abelinha-crm.md (orders, recipes, merge, shopping), docs/compound-v/specs/2026-12-11-recipe-form.md

## Request (owner, verbatim)
«Согласно заказа у нас формируется список закупок, но нужно еще одну проблему решить: жена постоянно спрашивает чатЖПТ, сколько конкретно каждого ингредиента нужно на конкретный вес конкретного торта. Может нам нужна отдельная страница "Приготовление", где есть список заказов и нажав на конкретный заказ жена увидит сколько конкретно каждого ингредиента нужно взять для этого количества торта - то есть производим калькуляцию под конкретный вес»

## What it is
1. **The «Приготування» page** is reachable from the bottom navigation or «Ще», whichever fits DESIGN.md. It lists the upcoming physical cakes to bake, grouped by due date (today, tomorrow, later):
   - every open order that is not merged;
   - every merged bake shown once, with its orders.

   Each row shows the cake, the total weight (or quantity), the due date and time, and for a merged bake the orders it holds. Done and cancelled orders are hidden.
2. **Tapping a row opens the scaled recipe:** each ingredient of the cake's recipe, multiplied by the factor for that weight. This uses the same scaling the price and the shopping list already use, so the numbers can never disagree.
   - **Amounts** are in practical units: г/мл rounded to whole grams (to 0.1 g under 10 g), шт rounded up to whole pieces (for example eggs), with the exact value in small text when it was rounded.
   - **Merged bake:** the factor is the sum of the orders' weights.
   - **Header:** the cake, weight, due date and time, and the client or the merged orders, linked.
   - **Recipe notes or steps:** if the recipe has them, they show below. If not, nothing.
   - **«Інша вага» field:** recalculates live for a quick what-if, for example making more. It saves nothing.
   - **No recipe or empty recipe:** show a clear message with a link to the recipe form.
3. **Ticking off while cooking:** each ingredient has a big tick (the honey checkbox). Ticks are remembered per cake (order or bake) on the server, so they survive a reload or a switch between phone and tablet. «Скинути» clears them.
4. **Phone and tablet first:** large type and big touch targets, no horizontal scroll at 360 px, readable on a tablet standing on the kitchen counter, with the screen kept awake while the page is open where the browser allows (Wake Lock API, optional).
5. **The order page and the bake page** get a «Приготування» button that opens the same scaled view.

## Out of scope
Recipe sub-sections (корж/крем) unless the recipe model already has them. Timers.

## Also in this run (review findings of run 20261211-210718)
- **F1 (medium):** existing product names longer than 80 characters can no longer be saved. Accept long names, with a cap of 200 characters, and never block editing a product whose stored name is already longer.
- **F2 (low):** the product price has no upper bound. Add a sane cap, for example 10 000 € per package, with a clear field error.
