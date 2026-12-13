# Close modal with real weight and unexpected costs

Goal: closing an order (or weighing a merged cake) happens in one accessible modal that takes the real weight and «Непередбачені витрати, €», which raise the cost only; plus the Jev retry-after cap.
Spec: docs/compound-v/specs/2026-12-12-close-modal.md (builds on docs/compound-v/specs/2026-12-11-abelinha-crm.md §closing, re-weighed price).
Stack: Node 22 + TypeScript (type-stripping), Fastify, better-sqlite3, server-rendered HTML, `public/app.js` progressive enhancement, Playwright. Started with `bash scripts/e2e-server.sh` (tests) / `npm start`.

## Research

Web search was refused in this session, so no outside source was opened; the requirements below come from the spec and the existing code, and the standards-based ones are listed under Open with the default assumed.

| DR# | Requirement (observable, testable) | Source (a URL you opened) | Acceptance row |
|---|---|---|---|
| DR1 | The close dialog is a modal: the page behind is inert, focus starts inside, Esc closes it without saving | Open (not sourced in this session; native `<dialog>.showModal()` behaviour) | A1 |
| DR2 | A 429/529 retry-after (seconds or HTTP-date) never pauses Jev longer than 1 h | Spec «Also in this run» | A18 |

Open owner facts (default assumed):
- O1: real-weight minimum on close. Spec says «uses the existing validation (from 200 g, cap 1000 kg)»: a single-cake order's real weight is 200 g … 1 000 kg; a merged cake keeps its existing bake check (1 g … 50 kg).
- O2: a shared (merged) line's own close modal asks no weight and no unexpected costs; they belong to the bake (spec §2 Merged bake). The modal says so and links to the bake.
- O3: the cap on the Jev pause is exactly 1 h (spec «for example at 1 h»).

No library added or changed.

## Constraints

Rules map:
- Close of an order: `src/domain/orders.ts:385` `closeOrder` (status via `canClose`, method in `PAY_METHODS`, real weight, balance range, version check `checkVersion` at :236). New fields go through it.
- Order weight bounds: `src/domain/orders.ts:15-17` (`MIN_ORDER_WEIGHT_G`, `MAX_ORDER_WEIGHT_G`), enforced at :76-79 for create/update; close reuses the same constants and messages.
- Merged-cake weigh-in: `src/domain/bakes.ts:180` `closeBake`; bake weight check `checkBakeWeight` at :91.
- Cost split by weight: `src/domain/bakes.ts:46` `splitByWeight` (largest remainder, sums exactly); bake cost and shares: `bakeSummary` :60.
- Single-cake bake mirrors its order: `src/domain/orders.ts:240` `syncBake`.
- Money parsing: `src/lib/money.ts:14` `parseEur` (comma or dot, ≤ 2 decimals).
- Jev pause: `src/ai/jev.ts:51` `retryAfterMs`, written at :79-80.
- One new checker `checkExtraCost(cents)` in `src/domain/orders.ts`, used by both `closeOrder` and `closeBake`: integer, 0 ≤ c ≤ 1 000 000 cents (`≤ 10 000 €`), else DomainError field `extraCost`.

Operations map (what each does with `extra_cost_cents`):
- create order / bake: column default 0 (`orders.ts:196-204`, `bakes.ts:146`).
- edit (`updateOrder` :288), cancel (:346), delete (:370), merge, unmerge: only on open orders/bakes, where extra is always 0; nothing changes.
- close order: stores extra, `final_cost_cents = quote cost + extra`, `final_price_cents` unchanged; snapshot carries `extraCostCents`; event text names it.
- close bake: stores extra on the bake, `final_cost_cents = bake cost + extra`; `bakeSummary` adds it to the cost and to the per-line shares by weight.
- `syncBake` single: mirrors `extra_cost_cents` to the one-line bake.
- analytics rows (`analytics.ts:14-42`): order cost + own extra (single cakes), bake row cost includes bake extra; `Money.extra` totals both; CSV cost column includes it.
- order page (`routes/orders.ts:203`), bake page (`routes/bakes.ts:89`): show the line.
- migration 14: both columns, default 0; old rows keep their cost.
- backup / restore: whole-file SQLite copy, column included; no personal data added.
Multi-step flow modal open → submit: the order or bake can change in between; `closeOrder`/`closeBake` re-check version and state inside their transaction (409 stale / closed).

Guards map: every route sits behind the global `onRequest` hook (`src/web/app.ts:82-99`): `Cache-Control: no-store`, CSRF Origin check, session required; body limit `FORM_LIMIT` (:60). The new `GET /bakes/:id/close` gets the same by being a normal route; it writes nothing.

Branches: order unit kg / piece; single vs merged; JS on / off; open vs closed status.

## Acceptance

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| A1 | «Закрити замовлення» on the order page opens a modal `<dialog>` (`:modal`), focus is inside it, Esc closes it, nothing is saved and the order stays open | live: `close-modal.spec.ts › order close modal` | spec §1, DR1 |
| A2 | The modal has «Реальна вага, кг» prefilled with the ordered weight, «Непередбачені витрати, €» with the hint «напр. коржі не вдалися й довелося переробити», the payment method and balance fields, and the buttons «Закрити» and «Скасувати» | test: `close_dialog_markup`; live: `order close modal` | spec §1 |
| A3 | Closing with extra 12,50 € leaves `final_price_cents` equal to the re-weighed price, stores `extra_cost_cents` = 1250, sets `final_cost_cents` = quote cost + 1250 and the profit drops by exactly 1250 versus the same close with 0; the one-line bake mirrors the extra | test: `close_extra_cost_only` | spec §2 |
| A4 | An empty extra field stores 0 | test: `close_extra_validation` | spec §1 |
| A5 | −0,01 € is refused (400, field `extraCost`, order still open); 0 is accepted | test: `close_extra_validation` | spec §1 |
| A6 | «12,50» and «12.50» both store 1250 | test: `close_extra_validation` | spec §1 |
| A7 | 10 000,00 € accepted; 10 000,01 € and «abc» refused and nothing is written | test: `close_extra_validation` | spec §1 |
| A8 | Real weight on a single-cake close: 199 g refused, 200 g accepted, 1 000 kg accepted, 1 000,001 kg refused | test: `close_real_weight_bounds` | spec §1, O1 |
| A9 | Real weight re-prices price and cost by the existing rules | test: existing `tests/orders.test.ts` close tests | spec §2 |
| A10 | A merged cake closes from its modal with weight and extra; the bake stores the extra, its cost grows by it, each line's share grows by its weight share, the shares add up exactly to the bake cost, and no order price changes | test: `bake_close_extra_split` | spec §2 |
| A11 | The bake modal refuses −0,01 and 10 000,01 € and accepts empty (0) through the same checker | test: `bake_close_extra_validation` | spec §1 |
| A12 | A merged line's close modal has no weight and no extra field and says they are entered when the shared cake is weighed, with a link to it | test: `close_dialog_shared_line` | O2 |
| A13 | The closed order page shows «Непередбачені витрати» with the amount when it is above 0 and no such line when 0; a closed merged line shows its share | test: `closed_page_extra_line` | spec §3 |
| A14 | Analytics totals carry `extra` (orders + bakes), cost and profit include it, the overview shows «Непередбачені витрати», and the CSV cost column includes it | test: `analytics_extra_total` | spec §2 |
| A15 | Migration 14 adds `extra_cost_cents` (default 0) on orders and bakes; an order closed before it keeps its cost | test: `migration_extra_cost_default` | spec §2 |
| A16 | Without JS, «Закрити замовлення» goes to `/orders/:id/close`, which shows the same form as a normal page; submitting closes the order; an error re-shows the form with the values kept, an error summary and «Помилка:» in the title | live: `close-modal.spec.ts › no-JS close`; test: `close_page_nojs_errors` | spec §4 |
| A17 | The evening push link `/orders/:id/close` (unchanged) opens the order page with the modal already open when JS runs; the bake's Today row opens `/bakes/:id/close` the same way | live: `close-modal.spec.ts › push link opens modal`; test: `close_links_point_to_close` | spec §1 |
| A18 | Jev retry-after: 3599 s pauses 3599 s; 3600 s pauses 3600 s; 3601 s pauses 3600 s; an HTTP-date 2 h ahead pauses 1 h | test: `jev_retry_after_cap` | spec «Also», DR2 |
| A19 | A stale version or an already closed order/bake is refused (409) and nothing changes | test: existing stale tests + `bake_close_extra_validation` (closed twice) | R3 |
| A20 | The close and bake modals at 430, 390, 360 px and 1280 px show no sideways scroll; screenshots reviewed | live: `close-modal.spec.ts › close modal screens` | design |

## Checklists

- R1 applies → A1–A13, A16, A17. R2 applies → A5, A7 (0 / −0,01, 10 000,00 / 10 000,01, `0 ≤ c ≤ 1 000 000` cents), A8 (199/200, 1 000 000/1 000 001 g), A18 (3599/3600/3601 s, `min(ms, 3 600 000)`). R3 applies → one `checkExtraCost` for both closes, close goes through `closeOrder`/`closeBake`; operations map rows A3, A10, A13–A15. R4 applies → the only new limit is the spec's 10 000 € cap and its 200 g minimum (O1). R5: no new jurisdiction duty (no personal data); DR1 → A1, DR2 → A18.
- D1 applies → extras are entered by the operator on close; past closes keep their values (A15). D2 applies → open → closed only, closed twice refused (A19). D3 applies → version check makes a double submit close once (A19); app.js blocks a second submit. D4 n.a. — no identifiers. D5 n.a. — no new time rule (Jev pause is an instant in ms).
- V1 n.a. — no personal field. V2 n.a. — nothing personal stored. V3 applies → global `no-store` (guards map); no amount in URLs.
- S1 n.a. — no new secret. S2 applies → session required on every route via the global hook; only allow-listed fields are read from the form. S3 n.a. — sessions unchanged. S4 applies → `GET /orders/:id/close` and `GET /bakes/:id/close` write nothing (A16, A17). S5 applies → POST closes keep the global Origin check; the live test submits in a real browser (A1, A16). S6 n.a. — single authenticated owner, no public create. S7 applies → A5–A8, A11 (type, range, 4xx with field message). S8 applies → `html` template escapes; parameterised SQL.
- U1 applies → closed or cancelled order: `/orders/:id/close` redirects to the order (existing); closed bake shows no close button. U2 applies → A16 (summary focused, inline message, values kept, `Помилка:` title), `inputmode="decimal"`. U3 applies → A1, A20 (native dialog keyboard, labels, 24 px targets, reflow). U4 applies → the close re-checks version and state in its transaction (A19); the modal shows the stored ordered weight.

## Tasks

**T1 Domain, storage and Jev cap.** Files: `src/db/migrations.ts` (migration 14), `src/domain/orders.ts` (`checkExtraCost`, `MAX_EXTRA_COST_CENTS`, `withExtra(q, extra)`, `closeOrder` extra + 200 g minimum, `syncBake` mirror), `src/domain/bakes.ts` (`closeBake` extra, `bakeSummary` extra, `extraShares`), `src/domain/analytics.ts` (`Money.extra`, costs), `src/ai/jev.ts` (`JEV_MAX_PAUSE_MS`). Rows A3–A11, A14, A15, A18. Tests: `tests/closeModal.test.ts` (`close_extra_cost_only`, `close_extra_validation`, `close_real_weight_bounds`, `bake_close_extra_split`, `bake_close_extra_validation`, `analytics_extra_total`, `migration_extra_cost_default`), `tests/jev.test.ts` (`jev_retry_after_cap`). Done when `test_cmd` passes.

**T2 Modal, no-JS page, pages.** Files: `src/web/ui.ts` (`formDialog()`), `src/web/views/orders.ts` (`quotePanel` extra line), `src/web/routes/orders.ts` (order page renderer shared by `/orders/:id` and `/orders/:id/close`, close dialog, Today bake row link), `src/web/routes/bakes.ts` (bake dialog, `GET /bakes/:id/close`, extra line), `src/web/routes/analytics.ts` (line and row), `public/app.js` (open/auto-open/cancel), `public/app.css` (`.dlg`). Rows A2, A12, A13, A16, A17. Tests in `tests/closeModal.test.ts`: `close_dialog_markup`, `close_dialog_shared_line`, `closed_page_extra_line`, `close_page_nojs_errors`, `close_links_point_to_close`. Done when `test_cmd` passes.

**T3 Browser test, design, docs.** Files: `e2e/close-modal.spec.ts` (`order close modal`, `no-JS close`, `push link opens modal`, `merged cake modal`, `close modal screens`), updated labels in `e2e/orders.spec.ts`, `e2e/bakes.spec.ts`; `DESIGN.md` (`formDialog()` component), `OPERATOR.md` (closing with unexpected costs). Rows A1, A16, A17, A20. Done when `live_cmd` passes and screenshots are reviewed.

## Task → model

| Task | Model | Why |
|---|---|---|
| T1 | opus | cost rules and split |
| T2 | opus | progressive-enhancement decisions |
| T3 | opus | design review judgement |

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npx playwright test --reporter=line",
 "setup_cmd": "bash scripts/n22.sh npm ci",
 "is_web": true,
 "change_set": ["src/**", "public/**", "tests/**", "e2e/**", "DESIGN.md", "OPERATOR.md", "docs/compound-v/specs/**", "docs/compound-v/design/**"],
 "budget_usd": 7}
```
