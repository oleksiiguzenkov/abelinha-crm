# Plan: «Нове замовлення» form changes

Goal: make the six owner changes to the order form (weight ≥ 200 g with no upper limit, full-width client field on phone, one packaging price input passed through at cost, no oven / recipient fields, live server-rendered price block instead of «Порахувати», no oven electricity in cost).
Spec: docs/compound-v/specs/2026-12-11-new-order-form.md · Stack: Node 22, TypeScript (type-stripped), Fastify, server-rendered views, node:test, Playwright · Start: `bash scripts/n22.sh npm start` (e2e via `scripts/e2e-server.sh`).

## Research

| DR# | Requirement (observable, testable) | Source | Acceptance row |
|---|---|---|---|
| DR1 | The recalculated price block is a live region (`aria-live="polite"` / status) so its update is announced without moving focus | https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html | A17 |
| DR2 | A superseded recalculation request is aborted (AbortController) so an older answer never overwrites a newer one | https://developer.mozilla.org/en-US/docs/Web/API/AbortController | A17 |

Internal staff tool for one bakery; no new personal data, no consumer price display rules touched (the form is not client-facing). No library added or changed.

**Answered (owner, relayed by the coordinator 2026-12-11):** the client-price surcharge «Духовка» goes too («убрать»). `OVEN_SURCHARGE_TO_CLIENT = false` in `src/domain/pricing.ts` (one line to restore). The surcharge multiplier is hidden from Settings (it affects nothing now; the stored value stays). Tariff and kWh settings stay visible: they still feed the analytics «Електрика духовки» estimate. The spec file is outside this builder's write rules; the coordinator records the answer there.

## Constraints

Rules map
- Weight rule lives in `validateOrderInput` (src/domain/orders.ts:61-72), used by `createOrder` (:172) and `updateOrder` (:262), which serve the new form, edit form, AI proposal confirm and change-apply (src/domain/proposals.ts:195). The new minimum goes there, once (`MIN_ORDER_WEIGHT_G = 200`).
- `createOrder` with `attach` (slice / shared lines, src/domain/bakes.ts) also passes `validateOrderInput`: slice lines can weigh < 200 g, so the minimum applies to whole orders only (no `attach`).
- Update keeps an unchanged old value allowed (same pattern as the past date, orders.ts:81-82): an order stored under 200 g can still be edited if the weight is not changed.
- Upper bound: only `Number.isSafeInteger` (builder's call, protective, never refuses a real weight). Close weigh-in (orders.ts:363) gets the same "no upper limit" so a > 50 kg order can be closed. `MAX_WEIGHT_G` stays for the bakes pages (out of scope).
- Packaging price limit 0…100 000 cents (orders.ts:77-78) stays; the error field is `packaging`.
- Price and cost are computed only in `quote()` (src/domain/pricing.ts:56-95); the oven change is made there.

Operations map
- create (form, AI confirm): packaging label «Упаковка», cents = cost = entered price; no oven/recipient in input → recipe bake time, empty recipient.
- edit (`POST /orders/:id`), change-apply (`/proposals/:id/apply`): oven/recipient not in the patch → stored values kept; packaging unchanged price → stored label and cost kept.
- close: snapshot keeps old numbers (orders.ts:105); real weight has no upper limit.
- open orders recalculated after the change lose oven cost (spec: new calculations). Analytics page untouched (out of scope).
- Order card still shows a stored recipient (routes/orders.ts:201).
- Settings packaging presets stay stored and editable; only the form stops using them.

Guards map
- Every POST passes the global CSRF check (`csrfOk`, src/web/security.ts:30, hook src/web/app.ts:85), auth hook and `Cache-Control: no-store` (app.ts:84). New `POST /orders/quote` and `POST /orders/:id/quote` inherit all of it; they change no state.

Branches: kg vs piece cake (weight vs qty field, toggled client-side by the cake's `data-unit`, server-rendered for the selected cake); JS on / off; new vs edit vs proposal form.

## Acceptance

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| A1 | A whole order of 199 g is refused with the field error «Вага від 200 г» on `weight`; nothing is stored | test: `weight_min_200` | spec 1 |
| A2 | 200 g and 201 g are accepted and stored | test: `weight_min_200` | spec 1 |
| A3 | 50 001 g and 1 000 000 g are accepted; a non-safe-integer weight is refused | test: `weight_no_upper_limit` | spec 1 |
| A4 | Editing an order stored at 150 g without changing its weight saves; changing it to 199 g is refused | test: `edit_keeps_old_small_weight` | R3 |
| A5 | A slice line under 200 g on a slice sale is still created | test: `slice_line_under_200_allowed` | R3 |
| A6 | Closing with a real weight above 50 kg works; 0 g is refused | test: `weight_no_upper_limit` | R3 |
| A7 | Via the form, weight «0,199» returns 400 with the error beside the weight field; «0,2» creates the order | test: `form_weight_boundary` | spec 1 |
| A8 | At 390 px the client field is as wide as the form row; at 1280 px it keeps half width | live: `new-order.spec.ts › client field full width on phone` | spec 2 |
| A9 | Packaging «4,50» adds «Упаковка 4,50 €» to the client price and 4,50 € to the cost; stored packaging_cents = packaging_cost_cents = 450, label «Упаковка» | test: `packaging_price_passes_to_cost`, `packaging_input_via_form` | spec 3 |
| A10 | Packaging empty or «0» stores 0 / 0 / '' | test: `packaging_input_via_form` | spec 3 |
| A11 | Packaging «abc», «-1», «1000,01» → 400 with the error on the packaging field; «1000» accepted | test: `packaging_input_via_form` | S7 |
| A12 | The form shows no packaging preset radios; the presets stay in Settings | test: `new_order_form_fields` | spec 3 |
| A13 | Saving the edit form of an order with a preset packaging, price unchanged, keeps its label and cost | test: `edit_keeps_stored_extras` | spec 3, R3 |
| A14 | The form has no «Духовка» (oven) and no «Хто забере» (recipient) field | test: `new_order_form_fields`; live: `new-order.spec.ts › live price` | spec 4 |
| A15 | Saving the edit form keeps a stored recipient and oven minutes; the order card still shows «забере: …» | test: `edit_keeps_stored_extras` | spec 4 |
| A16 | New, edit and proposal-confirm forms have no «Порахувати» button | test: `new_order_form_fields`; live: `new-order.spec.ts › live price` | spec 5 |
| A17 | Changing weight, packaging or cake updates the price block without a page load, debounced (five quick keystrokes → at most two requests), the block is a polite live region | live: `new-order.spec.ts › live price` | spec 5, DR1, DR2 |
| A18 | `POST /orders/quote` returns the rendered price block; with a cross-site Origin it is refused 403; garbage input returns the empty-state fragment (200), never 500 | test: `quote_endpoint` | S5, S7 |
| A19 | Without JS: `/orders/new?cake=<id>` renders a price block; a no-JS browser creates an order with the save button | test: `quote_endpoint`; live: `new-order.spec.ts › works without JS` | spec 5 |
| A20 | The cost has no «Електрика духовки» line and costCents excludes oven electricity | test: `cost_components`; test: `new_order_form_fields` | spec 6 |
| A21 | New calculations have no «Духовка» line in the client price (ovenClientCents 0, price = cake + decor + packaging); the multiplier field is gone from Settings; switching the surcharge back on restores it | test: `price_weight_cake`, `oven_surcharge_switch`, `new_order_form_fields` | owner answer 2026-12-11 |
| A22 | A closed order keeps its stored snapshot cost after the change | test: `closed_order_keeps_snapshot` | spec 6 |
| A23 | The live block on the edit page uses the order's stored unit price and oven minutes, not the catalogue price | test: `edit_quote_uses_stored_order` | U4 |
| A24 | Screenshots of the new-order page at 390 and 1280 px pass the design check | live: `new-order.spec.ts › screenshots` | design |
| A25 | All existing unit and e2e tests pass (fixtures adjusted only where they used < 200 g or the removed controls) | test_cmd, live_cmd | R3 |
| A26 | Chat page, no orders yet: an AI-allowed chat says «Ще немає. Коли в чаті домовитесь, ШІ сам запропонує замовлення — ви лише підтвердите.»; a chat with AI off (`chatAllowsAi` false) says «ШІ для цього чату вимкнено — створіть замовлення кнопкою «Замовлення» вгорі.» | test: `chat_orders_empty_state` | owner request (coordinator, 2026-12-11) |

## Checklists

- R1 applies → A1–A23 (one row per request item). R2 applies → A1, A2, A3 (199 / 200 / 201 g, `<` 200 refused), A11 (packaging 1000,00 / 1000,01). R3 applies → A4, A5, A6, A13, A15, A22, A25. R4 applies → A3 (only a safe-integer guard, marked builder's call). R5 applies → DR1 → A17; no new personal-data duty.
- D1 applies → A12 (presets stay editable in Settings), A22. D2 n.a. — no state change to order statuses. D3 applies → existing form token kept (`manual_order_via_form` same form twice). D4 n.a. — no identifiers touched. D5 n.a. — no time rules.
- V1 n.a. — no new personal field (recipient field removed from the form; column kept). V2 n.a. — erasure of recipient unchanged (privacy.ts:31). V3 applies → A18 (fragment sent with `no-store` by the global hook; no personal data in the URL).
- S1 n.a. — no config. S2 applies → A18 (quote routes behind the global auth hook). S3 n.a. S4 applies → quote is POST (body), state-free; GET unchanged. S5 applies → A18. S6 n.a. — authenticated owner-only route, no lookup. S7 applies → A7, A11, A18. S8 applies → fragment built with `html` escaping.
- U1 applies → A18 (empty state when nothing to quote). U2 applies → A1, A7, A11 (error beside field, input kept). U3 applies → A8, A17 (labels, live region, layout at 390). U4 applies → A23 (the shown price matches what save stores).

## Tasks

### T1 Domain: weight rule, oven out of cost, edit preview
Files: src/domain/orders.ts, src/domain/pricing.ts, tests/orders.test.ts, tests/pricing.test.ts, tests/load.test.ts, tests/bakes.test.ts.
Rows: A1–A6, A9, A20–A23.
- `MIN_ORDER_WEIGHT_G = 200` in `validateOrderInput` (whole orders; ctx `attach`, `currentWeightG`); safe-integer upper guard; close without upper limit.
- `quote()`: `costCents` without `ovenCostCents`; `OVEN_SURCHARGE_TO_CLIENT` constant.
- `previewEditQuote(db, o, patch)` sharing the merge with `updateOrder`.
Tests: `weight_min_200`, `weight_no_upper_limit` (replaces `weight_bounds`), `edit_keeps_old_small_weight`, `slice_line_under_200_allowed`, `cost_components`, `oven_surcharge_switch`, `packaging_price_passes_to_cost`, `closed_order_keeps_snapshot`, `edit_quote_uses_stored_order`; `load_norm_boundary` fixture uses 201 g instead of 1 g.
Done when: `bash scripts/n22.sh npm test` passes.

### T2 Form, quote endpoint, live JS, styles, docs
Files: src/web/views/orders.ts, src/web/routes/orders.ts, src/web/routes/core.ts (Settings: hide surcharge multiplier), src/web/ui.ts, public/app.js, public/app.css, DESIGN.md, OPERATOR.md, tests/web.test.ts.
Rows: A7–A19, A21, A23, A26.
- One `packaging` input; no oven / recipient / preset radios; both weight and qty fields rendered, the one for the other unit `hidden`; client field `wide` (full width ≤ 640 px).
- No «Порахувати»; `POST /orders/quote`, `POST /orders/:id/quote` return the `.sumcol` fragment; GET `/orders/new` renders the quote for preset values.
- app.js: debounce 300 ms, abort the previous request, replace `[data-quote-out]`; toggle weight/qty on cake change.
- Edit and apply routes drop an unchanged packaging from the patch.
- DESIGN.md Components line; OPERATOR.md note on packaging and oven.
- Chat page empty-state copy (src/web/routes/chats.ts) by `chatAllowsAi` (A26).
Tests: `packaging_input_via_form`, `form_weight_boundary`, `new_order_form_fields`, `edit_keeps_stored_extras`, `quote_endpoint`, `chat_orders_empty_state`; `manual_order_via_form` uses the packaging input.
Done when: `bash scripts/n22.sh npm test` passes.

### T3 Browser test and screenshot check
Files: e2e/new-order.spec.ts (new), e2e/orders.spec.ts, e2e/settings.spec.ts, e2e/visual.spec.ts.
Rows: A8, A14, A16, A17, A19, A24, A25.
Tests: `new-order.spec.ts › live price`, `› client field full width on phone`, `› works without JS`, `› screenshots` (390 × 844 and 1280 × 800 into test-results/design/, gitignored); existing specs drop the «Порахувати» click and preset radio.
Done when: `bash scripts/n22.sh npx playwright test --reporter=line` passes and the screenshots are reviewed.

## Task → model

| Task | Model | Reason |
|---|---|---|
| T1 | opus | validation and pricing decisions |
| T2 | opus | form, routes and client behaviour |
| T3 | opus | browser assertions |

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npx playwright test --reporter=line",
 "is_web": true,
 "setup_cmd": "bash scripts/n22.sh npm ci",
 "change_set": ["src/**", "public/**", "tests/**", "e2e/**", "DESIGN.md", "OPERATOR.md"],
 "budget_usd": 7}
```
