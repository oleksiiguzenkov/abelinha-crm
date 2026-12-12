# Plan: «Приготування» — the recipe scaled to each cake

Goal: a «Приготування» list of the cakes to bake and a scaled-recipe page per order or merged bake (ticks kept on the server, an «Інша вага» what-if, Wake Lock), plus review fixes F1 (long product names) and F2 (price cap).
Spec: docs/compound-v/specs/2026-12-12-cooking-page.md · Stack: Node 22, TypeScript, Fastify 5, better-sqlite3, server-rendered HTML + `public/app.js` · Start: `npm run dev` (fakes: `scripts/e2e-server.sh`).

## Research

| DR# | Requirement (observable, testable) | Source | Acceptance row |
|---|---|---|---|
| DR1 | The screen is kept awake only through `navigator.wakeLock.request('screen')` in a try/catch; a refusal or a missing API changes nothing else on the page; the lock is re-requested on `visibilitychange` → visible, because it is released when the page is hidden | https://developer.mozilla.org/en-US/docs/Web/API/Screen_Wake_Lock_API | A16 |
| DR2 | `screen-wake-lock` has default allowlist `self`; our `Permissions-Policy` header must not list it as `()` | same MDN page | A16 |
| DR3 | Every tick and control is at least 24×24 CSS px (we use 44 px, DESIGN.md) | https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html | A17 |

No personal data is added: ticks hold an order or bake id, an ingredient key and a time. Client names shown on the page are the ones the order page already shows.

**Open owner facts (defaults assumed):**
- O1 Navigation: DESIGN.md fixes a five-item tab bar, so «Приготування» goes first in «Ще › Робота» (spec allows either).
- O2 Statuses "to bake": `new`, `prepaid`, `in_work` (the same set the shopping list uses). `ready`, `issued`, `closed`, `cancelled` are hidden. Past-due open cakes are shown in a «Прострочено» group above «Сьогодні» rather than hidden (R4: hiding work is a restriction the request did not ask for).
- O3 A merged bake's factor is the bake weight that the shopping list already uses (`bakes.weight_g`, kept as the sum of its orders by merge and by `syncBake`). If it differs from the sum of the live orders (weight edited on the bake page, or a cancelled line), the page shows both numbers in a note; the amounts follow the shopping list so the two never disagree.
- O4 Grams: shown as grams (e.g. «1 250 г»), not kilograms, because kitchen scales read grams.

No library is added or changed.

## Constraints

Rules map:
- Scaling: `quote()` multiplies each recipe line by `unitFactor()` — src/domain/pricing.ts:63, :88. Orders: `orderQuote()` src/domain/orders.ts:113 (uses `real_weight_g ?? weight_g`; returns no ingredients for a line of a shared bake, :116). Bakes: `bakeOnlyQuote()` src/domain/bakes.ts:299 (also takes a `weightG` override). The shopping list sums exactly these: src/domain/shopping.ts:159 and :175. **Cooking reads `.ingredients[].need` from these two functions only; the what-if passes the override (`orderQuote(..., { weightG })`, `bakeOnlyQuote(..., weightG)`; for a piece cake `quote()` through `orderQuote` with qty).** No second scaling formula.
- Statuses: src/domain/orderStates.ts (OPEN list); the shopping set `('new','prepaid','in_work')` src/domain/shopping.ts:156; merged bakes `mode != 'single' AND status = 'open'` :173.
- Weight caps: `MAX_ORDER_WEIGHT_G` 1 000 000 g, `MAX_QTY` 1000 — src/domain/orders.ts:16-17; `parseKgToGrams` src/lib/money.ts.
- Recipe notes: `recipes.summary`, `recipes.steps` (JSON array) src/db/migrations.ts:51-53.
- Product validation is one function, `productInput()` src/web/routes/catalog.ts:45 (name cap :65, price :61-62), used by `/prices`, `/prices/:id`, `/products/quick` and the recipe no-JS panel.

Operations map (what each existing operation does with ticks):
- delete order (src/domain/orders.ts:368) → its ticks go (FK `ON DELETE CASCADE`) — A11.
- merge (bakes.ts:355) deletes the old single bakes; the order's own ticks stay dormant (the order is now shown through its bake, which starts with no ticks) — A11.
- unmerge (bakes.ts:373) → each order is listed again with its own earlier ticks; the cancelled bake disappears from the list.
- cancel order / close / step to ready → leaves the list (A2); its page shows a "no longer to cook" banner and no tick buttons; a tick POST is refused 409 (A10).
- recipe edit → ticks are keyed by product id (or the free-text name) plus occurrence, so a re-saved recipe keeps the ticks of unchanged ingredients; a key no longer in the recipe is ignored on display.
- client erasure (src/domain/privacy.ts) → nothing to do: no personal data in ticks.
- backup/restore → the table rides in the same SQLite file.

Flows: tick POST re-reads the target and the current recipe keys inside the transaction (target gone → 404, not cookable → 409, unknown key → 400).

Guards map (sibling `/shopping/mark`, src/web/routes/catalog.ts:439, and `onRequest` src/web/app.ts:79): session required, `csrfOk` Origin / Sec-Fetch-Site check, `Cache-Control: no-store`, form body limit 256 KiB, DomainError → 4xx page or JSON. New routes get all of them by registering in the same app; JSON answers when `Accept: application/json`.

Branches: kg vs piece cake; single order vs shared bake (order URL of a shared-bake line redirects to the bake; bake URL of a single bake redirects to the order); JS vs no-JS (tick and what-if work as plain forms); open vs done/cancelled.

Existing tests stay green, except `quick_product_validation_boundaries`, whose 80/81 boundary moves to 200/201 because the spec changes that rule (F1).

## Acceptance

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| A1 | «Приготування» lists every open (new/prepaid/in_work) order not in a merged bake and every open merged bake once with its orders (client names, links), with cake, weight or quantity, due date and time | test: `cooking_list_contents` | spec §1 |
| A2 | Ready, issued, closed and cancelled orders, orders inside a merged bake (as separate rows), and cancelled bakes are not listed | test: `cooking_list_hides_done` | spec §1 |
| A3 | Rows are grouped: due yesterday → «Прострочено», today → «Сьогодні», tomorrow → «Завтра», the day after → «Пізніше» (Lisbon dates) | test: `cooking_list_groups_boundaries` | spec §1, O2 |
| A4 | For the same order, each scaled amount (`need`) equals the shopping-list amount for that product, and the shown whole grams equal the rounded shopping need | test: `cooking_matches_shopping` | spec §2 |
| A5 | A merged bake of 1,0 kg + 1,2 kg shows recipe qty × 2,2 for each line, equal to the shopping list; a bake whose weight differs from the order sum shows the note with both | test: `cooking_bake_sums_orders` | spec §2, O3 |
| A6 | Rounding: g/ml 9,94→«9,9 г», 9,95→«10 г», exactly 10→«10 г» (no exact line), 10,4→«10 г», 10,5→«11 г»; шт 2→«2 шт», 2,0000000001→«2 шт», 2,01→«3 шт»; the exact value appears in small text only when rounded | test: `cooking_rounding_rules` | spec §2 |
| A7 | «Інша вага» (GET `?w=`) rescales through the same quote; it writes nothing (orders, bakes, ticks unchanged); 0 and 1000,001 kg give an inline error with normal amounts, 0,001 and 1000 kg are accepted; a piece cake takes «Інша кількість» 1..1000 (0 and 1001 refused) | test: `cooking_whatif_saves_nothing`, `cooking_whatif_bounds` | spec §2 |
| A8 | Header shows cake, weight, due date and time and the client (order) or each merged order, linked; recipe summary and steps show below when present, nothing when absent | test: `cooking_header_and_notes` | spec §2 |
| A9 | No recipe or an empty recipe shows a clear message with a link to `/recipes/<cake>/edit` | test: `cooking_no_recipe` | spec §2 |
| A10 | Tick POST stores the tick per order or bake; read back after reload; `value=0` unticks; the same POST twice keeps one row; unknown ingredient → 400; unknown target → 404; cancelled/closed target → 409; a cross-origin POST → 403 and nothing stored; «Скинути» clears only that cake's ticks | test: `cooking_ticks_persist_and_guard` | spec §3, S5 |
| A11 | Deleting an order removes its ticks; ticks of one order never show on another order of the same cake with the same label; a merged bake starts with no ticks | test: `cooking_ticks_follow_target` | R3, D4 |
| A12 | The order page and the merged-bake page carry a «Приготування» button to the scaled view; «Ще» lists «Приготування» | test: `cooking_buttons_present` | spec §5, O1 |
| A13 | In a real browser: open the list, open a cake, tick an ingredient, reload — the tick is still there; «Скинути» clears it; typing «Інша вага» updates amounts live and a reload shows the stored weight again | live: `cooking.spec.ts › ticks persist and what-if is live` | spec §2–3 |
| A14 | No horizontal scroll on the list and the cake page at 360, 390, 430, 820 and 1280 px; screenshots saved for the design check | live: `cooking.spec.ts › cooking screens` | spec §4 |
| A15 | Shared-bake line URL `/cooking/order/:id` redirects to its bake; `/cooking/bake/:id` of a single bake redirects to the order; unknown id → 404 | test: `cooking_redirects` | U1 |
| A16 | The cake page carries `data-wakelock`; app.js requests the lock in a try/catch and re-requests on visible; `Permissions-Policy` does not deny `screen-wake-lock` | test: `cooking_wakelock_hook` | DR1, DR2 |
| A17 | Tick buttons are 44 px `button.check` with `aria-pressed` and an accessible name with the ingredient | test: `cooking_ticks_persist_and_guard` (markup asserts) | DR3, U3 |
| A18 | F1: a product name of 200 characters saves on `/prices`, `/prices/:id` and `/products/quick`; 201 is refused with a field error; a product whose stored name is 250 characters saves with the name unchanged (price edited), and changing it to another 201-char name is refused | test: `product_name_cap_200` | spec F1 |
| A19 | F2: a package price of 10 000,00 € saves; 10 000,01 € is refused with «Ціна упаковки — до 10 000 €» on the price field; nothing stored | test: `product_price_cap` | spec F2 |
| A20 | Existing GET routes stay action-free and every new route requires a session (route walk) | test: `all_routes_require_auth`, `csrf_rules` (existing) | S2, S4 |

## Checklists

- R1 applies → A1–A12, A18, A19. R2 applies → A3 (date groups), A6 (rounding), A7 (what-if bounds), A18 (200/201), A19 (10 000,00/10 000,01). R3 applies → A4, A5 (one scaling path), A11 (operations map), A18 (one `productInput`). R4 applies → O2 (past-due shown, not hidden); no new limits except the what-if bounds, which reuse the order caps. R5: no new jurisdiction duty (no personal data added); DR1–DR3 → A16, A17.
- D1 applies → ticks created/cleared by the operator (A10); recipes stay editable. D2 applies → A2, A10 (closed/cancelled refuse ticks), A15. D3 applies → A10 (explicit value, idempotent upsert). D4 applies → A11 (keys by product id, totals by order/bake id). D5 applies → A3 (Lisbon local date via `localDate`).
- V1 n.a. — no new personal field. V2 n.a. — ticks hold no personal data; cascade with the order (A11). V3 applies → pages send `no-store` from the global hook (A20); ticks never in URLs.
- S1 n.a. — no new secret or config. S2 applies → A20 (session on every route), allow-listed fields (A10). S3 n.a. — sessions unchanged. S4 applies → what-if is GET and writes nothing (A7); ticks and reset are POST (A20). S5 applies → A10, A13 (real browser fetch with Origin). S6 n.a. — authenticated single-owner tool, no public create or lookup. S7 applies → A7, A10, A18, A19. S8 applies → `html` tagged template escapes; parameterised SQL (A8 renders recipe text through it).
- U1 applies → A9 (empty recipe), list empty state (A1 test asserts it), A10/A15 (cancelled, gone). U2 applies → A7 inline what-if error, A18/A19 field errors with summary. U3 applies → A14, A17. U4 applies → A10: ticks are read from the server after every write; the what-if never pretends to save (A7).

## Tasks

**T1 Domain and storage.** Files: `src/db/migrations.ts` (migration 11: `cooking_ticks(id, order_id → orders ON DELETE CASCADE, bake_id → bakes ON DELETE CASCADE, item_key TEXT, at INTEGER, CHECK exactly one target)` with two partial unique indexes), `src/domain/cooking.ts` (`cookingList(db, today)`, `cookingView(db, target, { weightG?, qty? })`, `practical(need, unit)`, `setTick`, `resetTicks`, `ticksFor`). Rows A1–A11, A15. Tests in `tests/cooking.test.ts`: `cooking_list_contents`, `cooking_list_hides_done`, `cooking_list_groups_boundaries`, `cooking_matches_shopping`, `cooking_bake_sums_orders`, `cooking_rounding_rules`, `cooking_ticks_follow_target`. Done when `npm test` passes.

**T2 Routes and pages.** Files: `src/web/routes/cooking.ts` (GET `/cooking`, GET `/cooking/order/:id`, GET `/cooking/bake/:id`, POST `/cooking/order/:id/tick`, `/cooking/bake/:id/tick`, `/cooking/order/:id/reset`, `/cooking/bake/:id/reset`), registered in `src/web/routes/orders.ts`; buttons in `src/web/routes/orders.ts` and `src/web/routes/bakes.ts`; «Ще» item in `src/web/routes/core.ts`; `public/app.js` (tick via fetch JSON, debounced what-if fetch swapping `[data-cook-out]`, Wake Lock); `public/app.css` (`.cook` large type). Rows A7–A10, A12, A15–A17, A20. Tests: `cooking_whatif_saves_nothing`, `cooking_whatif_bounds`, `cooking_header_and_notes`, `cooking_no_recipe`, `cooking_ticks_persist_and_guard`, `cooking_buttons_present`, `cooking_redirects`, `cooking_wakelock_hook`. Done when `npm test` passes.

**T3 F1 and F2.** File: `src/web/routes/catalog.ts` (`productInput` gets `current?: { name, price }`; name cap 200 unless unchanged from the stored name; price cap 1 000 000 cents unless unchanged; `maxlength` = max(200, stored length)). `tests/recipeForm.test.ts` boundary moves 80/81 → 200/201. New tests in `tests/cooking.test.ts`: `product_name_cap_200`, `product_price_cap`. Rows A18, A19. Done when `npm test` passes.

**T4 Browser test, design and docs.** Files: `e2e/cooking.spec.ts` (`ticks persist and what-if is live`, `cooking screens` at 430/390/360/820/1280 into `test-results/design/`), `e2e/buttons.spec.ts` (add `/cooking`), `DESIGN.md` (Components: cooking list and `.cook` page), `OPERATOR.md` (routine: «Приготування», ticks, «Скинути»), README.md one line. Rows A13, A14. Done when `live_cmd` passes and screenshots are reviewed.

## Task → model

| Task | Model | Why |
|---|---|---|
| T1 | opus | scaling and rounding decisions |
| T2 | opus | routes, guards, JS behaviour |
| T3 | opus | boundary rules with an exception for stored values |
| T4 | opus | design review judgement |

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npx playwright test --reporter=line",
 "setup_cmd": "bash scripts/n22.sh npm ci",
 "is_web": true,
 "change_set": ["src/**", "public/**", "tests/**", "e2e/**", "DESIGN.md", "OPERATOR.md", "README.md"],
 "budget_usd": 7}
```
