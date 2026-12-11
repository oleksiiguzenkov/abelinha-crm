# Plan: remove «Продаж шматочками», small orders are merged real orders

Goal: remove the separate slice-sale flow completely and keep merging real orders (one mode, «Один торт») as the only way to bake one cake for several clients, with an «Обʼєднати з #N» hint on proposals and a «можна обʼєднати» mark in the order lists (threshold in Settings, default 1 kg). Also: the no-JS «Порахувати» shows a weight error; the 1000 kg cap stays.

Spec: docs/compound-v/specs/2026-12-11-no-slice-sales.md (changes item 31 of docs/compound-v/specs/2026-12-11-abelinha-crm.md). Stack: Node 22 (scripts/n22.sh), TypeScript run by node, Fastify, better-sqlite3, server-rendered HTML + public/app.js, node:test, Playwright. Start: `bash scripts/n22.sh npm start` (e2e uses scripts/e2e-server.sh).

## Research

| DR# | Requirement (observable, testable) | Source (a URL opened) | Acceptance row |
|---|---|---|---|
| DR1 | A small order sold by weight shows the price per kg next to its total (unit price for goods sold by weight) | https://vlex.pt/vid/decreto-lei-33166099 (DL 138/90, consolidated 2023, art. on preço por unidade de medida) | A9 |
| DR2 | Dropping a slice column must not touch a column named in a CHECK of another column; `orders.sale_kind` and `bakes.mode` CHECKs keep the old value list and are ignored, only free-standing columns are dropped | https://www.sqlite.org/lang_altertable.html | A17 |

Open owner facts (safe default assumed):
- O1 Where several open orders of the same cake and date exist, which #N the hint names: the lowest id; the merge screen lists all of them to tick.
- O2 Threshold 0 turns the hint and the mark off (assumed; the spec gives only the default 1 kg).
- O3 The spec says the cost is "split between the orders by weight, as now for merges". The code had no per-order split (the bake carried the cost once). The plan adds the split as a display on the bake page and on a merged order's card; analytics keep counting the bake cost once (totals unchanged).
- O4 The mark is shown on the small order(s) only; an order already in a shared cake is not offered (the merge screen refuses re-merging; extending that is out of scope).

No library changes.

## Constraints

Rules map (each rule, its one enforcing place):
- Order weight 200 g … 1000 kg, line of a bake ≥ 1 g: `validateOrderInput` src/domain/orders.ts:64-76 (MIN 200 at :14, MAX_ORDER_WEIGHT_G 1 000 000 at :16). The no-JS preview calls this same validator (no copy).
- Merge rules (≥2, one cake, kg only, open and not issued, not already shared, different dates warn, earliest date): `mergeCheck` src/domain/bakes.ts:185-207; re-run inside `mergeOrders` transaction :213-230. The hint candidates reuse the same eligibility predicate (`mergeable`), not a copy.
- Bake cost once: `bakeSummary` src/domain/bakes.ts:59-87; analytics `bakeRows` src/domain/analytics.ts:31-42.
- Weigh-in of a shared bake keeps line prices: `closeBake` src/domain/bakes.ts:254-270; `lineQuote` src/domain/orders.ts:132-147.
- Settings validated by zod `SettingsSchema` src/domain/settings.ts:8-37, read on every use :75.
- Form token one-time create: `createOrder` src/domain/orders.ts:174-177; proposal confirm `confirmProposal` src/domain/proposals.ts:157-171.

Operations map (what each must do now):
- create order (orders.ts:172): no slice attach; `Attach.saleKind` only 'weight'; INSERT without slice_g/slices.
- edit order (orders.ts:289): `partOfBake` = sale_kind !== 'whole' unchanged; syncBake drops the slices branch.
- delete order (orders.ts:380): the bake goes with its last line in every mode.
- cancel / close order: unchanged; shared-line close keeps price.
- merge / unmerge / closeBake / updateBake: one mode; unmerge has no slice guard; updateBake edits weight and window only.
- proposals runChat (proposals.ts:56): no slice branch; AI input has no sliceSales.
- analytics (analytics.ts): no format/unsold.
- reminders weigh-in (jobs/reminders.ts:30-35): text without slices.
- shopping (shopping.ts:43): unchanged, comment only.
- migrations: new migration 10 for existing rows.
- privacy erase/export: untouched (no slice-only personal data).
Multi-step flows: merge preview → confirm (orders can change: cancelled, issued, merged elsewhere, cake changed) — `mergeOrders` re-checks in its transaction (A8). Proposal → «Обʼєднати з #N» → merge screen → confirm: the partner can change in between; the merge screen recomputes and confirm re-checks (A13).

Guards map: nearest siblings `/proposals/:id/confirm` and `/bakes/merge` (src/web/routes/orders.ts:345, bakes.ts:72) run behind the app-wide session check and Origin/Sec-Fetch-Site CSRF hook (src/web/app.ts, src/web/security.ts), `no-store` on HTML, body limits. No new route is added: the hint posts to the existing confirm route with one extra field `mergeWith` (integer, validated), and links to the existing GET `/bakes/merge`. Removed routes answer 404.

Branches: with AI (proposal cards) and without AI (list mark); JS and no-JS on the new-order form; phone 390 px and laptop 1280 px.
What users could lose: open slice sales and their buyer lines (none in production — app not deployed); migration 10 keeps each line as an ordinary weight line at its exact price.

## Acceptance

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| A1 | `/bakes/new`, `POST /bakes`, `POST /bakes/:id/lines`, `POST /bakes/:id/lines/:oid/slices`, `POST /bakes/:id/requests/...`, `POST /bakes/:id/announce` and `/announce/send` answer 404; /orders and /orders/new have no «Шматочками» entry point | test: `slice_routes_gone` | spec Decision 1 |
| A2 | No UI page contains «шматоч» (today, orders, new order, merge, merged bake page, migrated bake page, order card, analytics tabs, settings, chat with proposal); src/ and public/ contain no «шматоч», no announce, no slice-sale identifiers | test: `no_slice_copy_in_pages`, `no_slice_copy_in_source` | spec Copy |
| A3 | The merge screen has one mode: no mode or reserve controls; preview of 1,0 kg + 1,2 kg shows 2,2 kg, the earliest date and the cost; confirm makes one bake mode `shared` of 2 200 g; a posted `mode=slices&reserve=2` changes nothing (still 2 200 g) | test: `merge_one_mode`, `merge_one_mode_via_http` | spec Decision 3 |
| A4 | After a merge each order keeps its own price, prepayment, packaging and status; stepping one order's status leaves the other unchanged | test: `merge_keeps_each_order` | spec Decision 3 |
| A5 | Cost is computed once per bake (less than the two separate costs, oven once); revenue = sum of the lines; the per-order cost shares are proportional to weight (1 000 : 1 200) and add up exactly to the bake cost | test: `bake_cost_once`, `cost_share_by_weight` | spec Decision 3, O3 |
| A6 | Weigh-in of a merged cake lighter (2 150 g) or heavier (2 600 g) than the sum: each order's price stays as quoted; the bake cost is recomputed for the real weight and each order's cost share follows its weight share | test: `weigh_in_keeps_prices_reshare_cost` | spec Close weigh-in |
| A7 | Merge rules stay: 1 order refused, the same id twice refused, another cake 409, closed or issued refused, already-merged refused, different dates warn and use the earliest; unmerge gives each order its own bake back with history | test: `merge_rules`, `unmerge_keeps_history` | spec item 31 |
| A8 | An order cancelled between preview and confirm: confirm answers 409 with a fresh merge page, no bake is created and both orders keep their own bakes | test: `merge_confirm_rechecks` | U4 |
| A9 | A small order is an ordinary order: 200 g accepted, 199 g refused, price = weight × €/kg (0,3 kg × 35 €/kg = 10,50 €) plus packaging, prepayment by the % setting; the order card shows €/кг | test: `small_order_is_ordinary` | spec Decision 2, DR1 |
| A10 | Settings has «Підказка обʼєднати: замовлення менше ніж, кг», default 1; −0,001 refused with an inline error, 0 accepted (off), 1000 accepted, 1000,001 refused; the saved value is read back on the next page | test: `merge_hint_setting` | spec AI hint, R2 |
| A11 | A new proposal for 0,999 kg of a cake and date that already have an open order #N shows «Обʼєднати з #N» next to «Створити замовлення»; 1,000 kg and 1,001 kg show no hint (strict «менше») | test: `merge_hint_threshold` | spec AI hint, R2 |
| A12 | The hint names only an open, mergeable order of the same cake and the same date: the day after → none; another cake → none; cancelled, issued or already merged → none; of two clients with the same name the hint names the matching order's id | test: `merge_hint_candidates` | spec AI hint, D4 |
| A13 | «Обʼєднати з #N» merges nothing by itself: it opens the proposal form; submitting it creates exactly one order (also when submitted twice) and opens the merge screen with the new order and #N ticked and the preview shown; no shared bake exists until «Обʼєднати» is pressed | test: `proposal_merge_hint_flow`; live: `bakes.spec.ts › proposal merge hint` | spec AI hint, D3 |
| A14 | The hint appears on the Today proposal card, the chat proposal card and the proposal form; a `mergeWith` that is not an eligible order is ignored (order created, normal redirect) | test: `proposal_merge_hint_flow` | spec AI hint |
| A15 | Without AI the order list (and Today's days) marks «можна обʼєднати» on an open order below the threshold that has another open mergeable order of the same cake on the same date; not on 1,0 kg; not when the partner is on another date; gone after the merge; the order card's «Обʼєднати» opens the merge screen with the partner ticked | test: `list_marks_mergeable`; live: `bakes.spec.ts › merge marked orders` | spec AI hint |
| A16 | A threshold change applies at once: at 2 kg a 1,5 kg order is marked, at 0 nothing is marked or hinted | test: `list_marks_mergeable` | D1 |
| A17 | Migration 10 on a database with slice data: each slice line becomes an ordinary weight line at the same total (2 × 200 g at 35 €/kg stays 14,00 €; closed totals untouched); slice bakes with lines become `shared` with their status; empty slice sales become cancelled; open slice proposals are dismissed; columns `orders.slices`, `bakes.slice_g`, `bakes.reserve_slices`, `bakes.kg_price_cents` are gone; the slice settings rows are deleted; the migrated bake page renders without «шматоч» | test: `migration10_removes_slices` | spec Data, DR2 |
| A18 | Demo and seed data contain no slice sales (no bake in a mode other than single/shared, no slice proposal) | test: `demo_has_no_slices` | spec Data |
| A19 | The AI contract has no `slices` kind or field and no announcement call; the prompt has no slice-sale list; a chat «2 шматочки наполеону … combinado» becomes an ordinary new-order proposal | test: `ai_contract_has_no_slices`, `slice_words_make_ordinary_proposal` | spec Decision 1 |
| A20 | Analytics: no «Формат» or «Непродано» columns and no unsold line; a merged bake's cost is counted once in the month totals | test: `analytics_shared_bake_once` | spec Decision 1 |
| A21 | The evening weigh-in reminder for a merged cake asks once per bake, text without slices | test: `bake_weigh_in_reminder` | item 31 Closing |
| A22 | Deleting the last unpaid line of any bake deletes the bake; a paid line cannot be deleted | test: `single_order_is_one_bake` | operations map |
| A23 | Without JS, «Порахувати» with an invalid weight (`abc`, 0,199, 1000,001) answers 400 with «Помилка:» in the title, the error summary and the message under the weight field, input kept; 1000 kg shows the price without error | test: `noscript_preview_weight_error`; live: `new-order.spec.ts › no-JS preview shows weight error` | review low 1 |
| A24 | The 1000 kg technical cap stays: 1 000 000 g accepted, 1 000 001 g refused with «не більше 1000 кг» | test: `order_weight_cap_1000kg` | review low 2 |
| A25 | The changed confirm and merge routes keep their guards: without a session they redirect to login; a cross-site POST is refused 403 | test: `merge_hint_routes_guarded` | S2, S5 |
| A26 | Screenshots at 390 px and 1280 px of Today with a hint card, orders with the mark, the merge screen and the no-JS weight error look consistent with DESIGN.md, nothing cut off or scrolling sideways | live: `design.spec.ts › no-slice screens` | compound-v:design |
| A27 | The shopping list of a merged bake counts the summed weight once (no reserve) | test: `shared_bake_shopping_once` | operations map |

## Checklists

- R1 applies → A1–A16, A23, A24 (each spec rule its own row; "same rules as merge" → A7, A8).
- R2 applies → A10 (−0,001 / 0 / 1000 / 1000,001 kg), A11 (0,999 / 1,000 / 1,001 kg, strict <), A12 (same date vs +1 day), A9 (199/200 g), A24 (1 000 000 / 1 000 001 g), A23.
- R3 applies → rules map above; hint reuses `mergeable`; preview reuses `validateOrderInput`; operations rows A17, A20–A22, A27; existing tests kept except the slice tests the spec removes (listed in Tasks).
- R4 applies → no new limits; threshold 0 allowed (off), up to the existing 1000 kg cap → A10.
- R5 n.a. — no new personal data, notices or public pages; DR1 → A9.
- D1 applies → A10, A16 (threshold editable without restart); past records keep values → A17.
- D2 applies → merge states open → closed/cancelled(unmerged), forbidden: merge of closed/issued/shared → A7; old proposal link after acceptance → A13.
- D3 applies → A13 (double submit one order), A8.
- D4 applies → A12 (same client name, different ids).
- D5 n.a. — same-date comparison on stored local dates; no new time rules.
- V1 n.a. — no new personal fields. V2 n.a. — erasure paths untouched; migration only rewrites slice rows. V3 applies → no ids beyond order ids in URLs (as before) → A13.
- S1 n.a. — no new config or secrets. S2 applies → A25. S3 n.a. — sessions untouched. S4 applies → removed routes 404, GET never changes state (hint is a link) → A1, A13. S5 applies → A25. S6 n.a. — owner-only app, no new public create. S7 applies → `mergeWith` integer only, ignored otherwise → A14; threshold validated → A10. S8 applies → html`` encoding for all new text → A2 pages render.
- U1 applies → merge screen empty state kept; removed slice pages 404; migrated bake page → A17. U2 applies → A10, A23. U3 applies → new buttons are standard `button()` links, ≥24 px → A26. U4 applies → A8, A13 (hint commits nothing; merge confirm re-checks).

## Tasks

T1 — Remove slices from the domain, AI and data (opus)
- Files: src/domain/{bakes,orders,proposals,reply,analytics,settings,shopping}.ts, src/jobs/reminders.ts, src/ai/{client,openai}.ts, src/db/migrations.ts, src/demo.ts (check only), tests/{bakes,proposals,reply,openai,analytics,scheduler,shopping,db}.test.ts.
- Rows: A3–A9, A17–A22, A24, A27.
- Tests: `merge_one_mode`, `merge_keeps_each_order`, `bake_cost_once`, `cost_share_by_weight`, `weigh_in_keeps_prices_reshare_cost`, `merge_rules`, `unmerge_keeps_history`, `small_order_is_ordinary`, `order_weight_cap_1000kg`, `migration10_removes_slices`, `demo_has_no_slices`, `ai_contract_has_no_slices`, `slice_words_make_ordinary_proposal`, `analytics_shared_bake_once`, `bake_weigh_in_reminder`, `single_order_is_one_bake`, `shared_bake_shopping_once`. Removed with the feature (spec Decision 1): `slice_line_priced_by_weight`, `slice_sale_keeps_kg_price`, `weigh_in_keeps_slice_totals`, `slice_size_change_reprices_by_weight`, `unsold_valued_by_weight`, `announce_states_kg_price`, `merge_slices_uses_kg_price`, `slice_proposal_priced_by_weight`, `oversell_warns_not_blocks`, `close_bake` (replaced by A6 test), `cancel_slice_line`, `slice_line_under_200_allowed`, `slice_request_adds_to_sale`, `group_slice_requests`, `announcement_draft_only`, `slices_format_and_unsold`, `merge_and_slice_sale_via_http` (replaced by `merge_one_mode_via_http`), `slice_forms_no_price_field`. The migration-6 tests stop at version 6.
- Done when: `bash scripts/n22.sh npm test` passes.

T2 — Merge hint, list mark, setting, pages (opus)
- Files: src/domain/bakes.ts (`mergeable`, `mergeHint`, `mergeMarks`), src/domain/settings.ts (`mergeHintBelowG` default 1000), src/web/routes/{orders,bakes,chats,core,analytics}.ts, src/web/views/orders.ts, public/app.js, tests/web.test.ts.
- Rows: A1, A2, A10–A16, A25.
- Tests: `slice_routes_gone`, `no_slice_copy_in_pages`, `no_slice_copy_in_source`, `merge_one_mode_via_http`, `merge_confirm_rechecks`, `merge_hint_setting`, `merge_hint_threshold`, `merge_hint_candidates`, `proposal_merge_hint_flow`, `list_marks_mergeable`, `merge_hint_routes_guarded`.
- Done when: test_cmd passes.

T3 — No-JS «Порахувати» weight error (opus)
- Files: src/web/routes/orders.ts, tests/web.test.ts.
- Rows: A23, A24. Test: `noscript_preview_weight_error`. Done when test_cmd passes.

T4 — Browser tests, screenshots, docs (opus)
- Files: e2e/{bakes,new-order,photos,buttons,design}.spec.ts, README.md, OPERATOR.md, DESIGN.md (unchanged unless a component is added).
- Rows: A13, A15, A23, A26. Live: `bakes.spec.ts › proposal merge hint`, `bakes.spec.ts › merge marked orders`, `new-order.spec.ts › no-JS preview shows weight error`, `design.spec.ts › no-slice screens` (into test-results/design/, gitignored). Operator note: README/OPERATOR describe merging small orders and the threshold setting.
- Done when: `bash scripts/n22.sh npx playwright test --reporter=line` passes and the screenshots were reviewed.

## Task → model

| Task | Model | Reason |
|---|---|---|
| T1 | opus | data migration and cost rules |
| T2 | opus | new eligibility rule and flow |
| T3 | opus | validation path choice |
| T4 | opus | browser flows and visual review |

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npx playwright test --reporter=line",
 "is_web": true,
 "setup_cmd": "bash scripts/n22.sh npm ci",
 "change_set": ["src/**", "public/**", "tests/**", "e2e/**", "DESIGN.md", "OPERATOR.md", "README.md"],
 "budget_usd": 7}
```
