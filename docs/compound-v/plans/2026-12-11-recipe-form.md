# Plan: recipe form (unlimited rows, no minutes fields, photo picker with inline new product, long names)

Goal: the owner edits a recipe with any number of ingredient rows, picks products from a searchable photo list (or creates one inline), without the bake/assembly minute fields, and sees long names in full on a phone.
Spec: docs/compound-v/specs/2026-12-11-recipe-form.md · Stack: Node 22, TypeScript (tsx), Fastify 5 server-rendered HTML, better-sqlite3, vanilla `public/app.js`, Playwright. Start: `npm run dev` (fakes: `bash scripts/e2e-server.sh`).

## Research

| DR# | Requirement (observable, testable) | Source | Acceptance row |
|---|---|---|---|
| DR1 | The picker input has role `combobox`, `aria-expanded` true/false, `aria-controls` → a `listbox` of `option`s, `aria-autocomplete="list"`, `aria-activedescendant` → the active option (DOM focus stays in the input), `aria-selected` on the active option | https://www.w3.org/WAI/ARIA/apg/patterns/combobox/ | A9 |
| DR2 | Keyboard: ArrowDown opens/moves next, ArrowUp moves previous, Enter accepts and closes, Escape closes and keeps focus in the input | https://www.w3.org/WAI/ARIA/apg/patterns/combobox/ | A10 |
| DR3 | `field-sizing: content` is only in Chrome 123+, Safari/iOS 26.2+, Firefox 152+: older iPhones need a script fallback (grow to `scrollHeight`), and without either the textarea still wraps over 2 rows | https://caniuse.com/mdn-css_properties_field-sizing | A15, A16 |

No personal data is handled by this change (product and cake names only); privacy duties do not change. Accessibility: WCAG 2.2 AA items (U3) as rows A9–A12.

**Open (owner facts, safe default assumed):**
- O1 Store of an inline-created product: `Lidl` (the background lidl.pt photo search only looks at Lidl products, `src/domain/productPhotos.ts:178-181`; same default as «Новий продукт» page and the ChatGPT import). Changeable later on the product page.
- O2 Package size left empty: 1000 for г/мл, 10 for шт (the ChatGPT import's defaults, `src/domain/importChatgpt.ts:41`); a price without a package size is refused.
- O3 Reorder: rows keep their order (spec allows "or at least keep their order"); no drag.
- O4 Protective cap (builder's call, R4): 200 ingredient rows per recipe; cake name ≤ 200 chars; product name ≤ 80 (existing column use).

No library added or changed.

## Constraints

**Rules map**
- Recipe save: `saveRecipe` `src/domain/catalog.ts:70-82` (one transaction, replaces items, positions = array order). Product existence + qty 0 < q ≤ 100000 check in the route `src/web/routes/catalog.ts:91-96`. New behaviour goes through `saveRecipe`; it gains "minutes omitted = keep stored values" inside its transaction.
- Product create/edit validation: `pv` `src/web/routes/catalog.ts:164-171` (pack 0 < p ≤ 100000, price ≥ 0, name required); create path `createProduct` `src/domain/catalog.ts:94-104`. The inline create calls the same `pv` (extracted as `productInput`) and `createProduct`; no copy.
- Product delete refused while a recipe uses it: `deleteProduct` `src/domain/catalog.ts:124-131`.
- Photo search: `photoPass` `src/domain/productPhotos.ts:161-188` picks Lidl products with no photo, not `photo_off`, not checked in 7 days; run each minute by `src/worker.ts:86-90`, every 3 s in fakes mode `src/main.ts:46-50`. Inline products enter through that query (store Lidl, `photo_url` NULL) — no new search path.
- Only local `/media/` photos are shown: `productThumb` `src/web/ui.ts:91-94`, `localPhoto` `src/domain/productPhotos.ts:29`.

**Operations map (bake/assembly minutes — every reader)**
1. Recipe form fields + validation `src/web/routes/catalog.ts:71,98-99` → removed (A5).
2. `saveRecipe` writes both columns `src/domain/catalog.ts:73-77` → web edit keeps stored values (A6); ChatGPT import `src/domain/importChatgpt.ts:46` and demo `src/demo.ts:41` still write them.
3. `quote()` `src/domain/pricing.ts:76-78`: recipe bake minutes fill `ovenMinutes` when the order has none (oven electricity estimate for analytics, `OVEN_SURCHARGE_TO_CLIENT = false` so no price effect) and push «час випікання» into `missing` → `costIncomplete` → «Неповні ціни» chip on /recipes `catalog.ts:47` and «Неповна собівартість» on orders `src/web/views/orders.ts:117`. The owner can no longer enter it, so «час випікання» leaves `missing` (A7); the estimate keeps stored minutes.
4. `quote().workMinutes` `src/domain/pricing.ts:109` → analytics «Прибуток за годину роботи» `src/domain/analytics.ts:26,39,100`, `src/web/routes/analytics.ts:59`: keeps stored values; a cake without them has `work = 0` and is left out of that chart (graceful, A8). There is no calendar work-time reader (`src/domain/load.ts` does not read them).
5. `missingRecipes` reason «немає часу випікання» `src/domain/importChatgpt.ts:58` → removed, otherwise «Немає рецепта» shows forever (A7).
- Other operations on recipe items: ChatGPT import rows with `product_id NULL, raw_name` were silently dropped by the old edit form (`catalog.ts:68,91-92`). Rows now carry a hidden `raw` field; an unmatched imported row is kept on save until a product is chosen (A4).
- Product delete while used by a recipe stays refused (A20). Archive/unarchive unaffected.
- Multi-step flow: picker → inline create → save. Between steps a product can be deleted; save re-checks every product id inside the request before `saveRecipe` (A19).

**Guards map** (nearest sibling `POST /prices`, `/recipes/:id`): session required and CSRF origin check for every POST via the global hook `src/web/app.ts:79-97`; `Cache-Control: no-store` `app.ts:84`; body limit 256 KB `app.ts:49,67`; errors → 4xx via `DomainError` handler `app.ts:99-109`. New `POST /products/quick` registers in the same app, so it gets all of them; tests prove auth + CSRF (A13).

Branches: JS on / off (both paths are rows), phone / laptop widths, cake unit kg / piece (legend). Existing tests stay green.

## Acceptance

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| A1 | A recipe with 12 ingredients saves all 12 in order and the edit page shows 12 filled rows + 1 spare empty row (no fixed limit of rows) | test: `recipe_saves_many_rows_in_order`; live: `recipe-form.spec.ts › add and remove rows` | spec §1 |
| A2 | Row cap: 199 and 200 filled rows save; 201 is refused with «Не більше 200 інгредієнтів», nothing changes in the DB, input kept | test: `recipe_row_cap_boundary` | O4, R2 |
| A3 | Without JS: «+ Додати інгредієнт» (submit `op=addrow`) re-renders the form with every posted value and one more empty row, saving nothing; «×» (submit `remove=<i>`) re-renders without that row, saving nothing; «Зберегти рецепт» then saves | test: `recipe_nojs_add_remove_rows`; live: `recipe-form.spec.ts › works without JS` | spec §1 |
| A4 | An imported row with no product (`raw_name`) is kept on save and shown as «З імпорту: …» until a product is chosen | test: `recipe_keeps_unmatched_import_row` | R3 ops map |
| A5 | The edit form has no «Випікання» or «Збирання» field | test: `recipe_form_has_no_minutes_fields`; live: `recipe-form.spec.ts › add and remove rows` | spec §2 |
| A6 | Saving the form keeps the stored bake 46.6667 and assembly 30 minutes unchanged (read back from `recipes`) | test: `recipe_save_keeps_stored_minutes` | spec §2 |
| A7 | A recipe with no bake minutes is not «Неповні ціни» when all products have prices: `quote().missing` has no «час випікання», `missingRecipes` gives no «немає часу випікання» | test: `no_bake_time_not_incomplete` | spec §2, ops 3, 5 |
| A8 | Analytics profit per hour still uses stored assembly minutes; a cake without minutes has work 0 and is not in that chart (no NaN/∞) | test: `analytics_work_minutes_fallback` | spec §2, ops 4 |
| A9 | The picker input has role combobox with `aria-expanded`, `aria-controls` → listbox, `aria-autocomplete=list`, `aria-activedescendant` → active option with `aria-selected=true`; each row's combobox has an accessible name «Продукт N» | live: `recipe-form.spec.ts › picker keyboard and roles` | DR1, U3 |
| A10 | Typing «ман» filters to matching products (Ukrainian or Portuguese receipt name); ArrowDown/ArrowUp move, Enter picks and closes, Escape closes with focus kept | live: `recipe-form.spec.ts › picker keyboard and roles` | DR2, spec §3 |
| A11 | Each option shows the product's local photo, or the initials placeholder when there is none; never an outside URL | live: `recipe-form.spec.ts › picker keyboard and roles`; test: `picker_options_carry_photo_and_pt` | spec §3 |
| A12 | Options show the Ukrainian name and the Portuguese receipt name when known | test: `picker_options_carry_photo_and_pt`; live: `picker keyboard and roles` | spec §3 |
| A13 | `POST /products/quick` without a session → 401; with a foreign or missing Origin → 403; nothing is created | test: `quick_product_guarded` | S2, S5 |
| A14 | Quick create validates: empty name, name of 81 chars, unit «kg», pack 0 / 100001, price −1, price without pack, control character in name → 400 with a field error, no row created; name of 80 chars, pack 100000, price 0 → created | test: `quick_product_validation_boundaries` | S7, R2 |
| A15 | «+ Новий продукт "Manteiga nova"» in the picker opens the new-product panel prefilled, creates the product (store Lidl, price history if priced), puts it into that row; saving the recipe stores it | live: `recipe-form.spec.ts › inline new product gets a lidl photo`; test: `quick_product_creates_and_dedupes` | spec §3 |
| A16 | The same quick create sent twice (same name, any case/spaces, same unit) yields one product (the second answer returns the first id) | test: `quick_product_creates_and_dedupes` | D3 |
| A17 | The new product gets a lidl.pt photo from the existing background pass (photo appears in the picker / prices list without pressing «Знайти фото») | live: `recipe-form.spec.ts › inline new product gets a lidl photo`; test: `quick_product_enters_photo_pass` | spec §3 |
| A18 | Without JS, the «Новий продукт» panel inside the form (`op=newproduct`) creates the product through the same validation and re-renders the form with it in the first empty row and all other input kept; an invalid one shows field errors, creates nothing | test: `recipe_nojs_new_product` | spec §3 |
| A19 | A product deleted between picking and saving: save answers 400 «Продукт не знайдено» on the items field, rows kept, recipe unchanged | test: `recipe_save_rechecks_products` | U4 |
| A20 | Deleting a product used by a recipe is still refused | test: `recipe_save_rechecks_products` | R3 |
| A21 | Qty boundaries per row: 0 refused, 0,001 saved, 100000 saved, 100000,01 refused; error names the row | test: `recipe_qty_boundaries` | R2 |
| A22 | Two products with the same display name in different units stay two options with different ids; choosing one saves that id | test: `picker_same_name_different_ids` | D4 |
| A23 | «Назва» (recipe) is a full-width auto-growing field: a 90-char name is fully visible (no horizontal clipping, height grows) at 430, 390 and 360 px; newlines are saved as spaces; empty name is refused; 200 chars saved, 201 refused | test: `cake_name_rules`; live: `recipe-form.spec.ts › long names fit on phones` | spec §4 |
| A24 | Product name («Назва українською») on new and edit product pages and the order notes field grow the same way and are fully visible at 360 px | live: `recipe-form.spec.ts › long names fit on phones` | spec §4 |
| A25 | No page width scrolls sideways at 360/390/430 px and 1280 px on the recipe edit page; screenshots saved for review | live: `recipe-form.spec.ts › design shots` | design |
| A26 | Every touch target in a row (×, combobox, qty) is at least 24 px; focus is visible | live: `recipe-form.spec.ts › design shots` | U3 |

## Checklists

- R1 applies → A1–A24 (each spec line is a row).
- R2 applies → A2 (199/200/201), A14 (name 80/81, pack 100000/100001, price 0/−1), A21 (0, 0,001, 100000, 100000,01), A23 (200/201).
- R3 applies → A4, A6, A7, A8, A17, A20; validation goes through `productInput` + `createProduct` and `saveRecipe`; existing tests stay green.
- R4 applies → O4 caps marked builder's call (A2); nothing else is restricted.
- R5 n.a. — no new personal data, no client-facing pages; accessibility rows A9–A12, A26.
- D1 applies → products: create inline (A15), edit/delete on their page unchanged (A20); recipes keep past values (A6).
- D2 n.a. — no new state machine; recipe row add/remove are form states covered by A3.
- D3 applies → A16 (quick create twice = one product); recipe save is idempotent replace.
- D4 applies → A22 (ids, not names); A16 dedupe is by normalised name + unit, intended.
- D5 n.a. — no times.
- V1 n.a. — no personal fields. V2 n.a. V3 applies to new route only via global no-store (A13 asserts guard).
- S1 n.a. — no new config or secret.
- S2 applies → A13 (session required on the new route); single-owner app, no per-object ownership.
- S3 n.a. — sessions unchanged.
- S4 applies → `GET /products/quick` returns 405 (A13 checks it).
- S5 applies → A13 (Origin check), proved in a real browser by A15 (fetch from the page passes).
- S6 n.a. — sibling `/prices` has no limit; authenticated single owner; body limit 256 KB applies.
- S7 applies → A14, A2, A21, A23.
- S8 applies → names are escaped by `html``; the picker builds DOM with `textContent` (A22 fixture name contains `<b>`).
- U1 applies → empty picker result shows «Нічого не знайдено» + the «Новий продукт» option (A15); recipe without items shows one empty row (A1).
- U2 applies → A14, A18, A19, A21, A23 (error summary, inline message, input kept, `Помилка:` title).
- U3 applies → A9, A10, A26, A23 (reflow at 360).
- U4 applies → A19.

## Tasks

**T1 Minutes removed** — `src/domain/catalog.ts`, `src/domain/pricing.ts`, `src/domain/importChatgpt.ts`, `src/web/routes/catalog.ts`, `tests/recipeForm.test.ts`. `RecipeInput.bakeMinPerUnit/assemblyMinPerUnit` become optional (undefined = keep stored). Rows A5–A8. Tests: `recipe_form_has_no_minutes_fields`, `recipe_save_keeps_stored_minutes`, `no_bake_time_not_incomplete`, `analytics_work_minutes_fallback`. Done when `npm test` passes.

**T2 Unlimited rows (server)** — `src/web/routes/catalog.ts`, `tests/recipeForm.test.ts`. Rows come from the POST body on re-render; fields per row `product`, `qty`, `raw`; `op=addrow`, `remove=<i>`, `op=newproduct`; `MAX_ROWS = 200`; cake name rules. Rows A1–A4, A18, A19–A23(server). Tests: `recipe_saves_many_rows_in_order`, `recipe_row_cap_boundary`, `recipe_nojs_add_remove_rows`, `recipe_keeps_unmatched_import_row`, `recipe_nojs_new_product`, `recipe_save_rechecks_products`, `recipe_qty_boundaries`, `picker_same_name_different_ids`, `cake_name_rules`, `picker_options_carry_photo_and_pt`.

**T3 Quick product route** — `src/web/routes/catalog.ts` (`productInput()` shared with `/prices`, `quickProduct()`, `POST /products/quick` JSON), `tests/recipeForm.test.ts`. Rows A13, A14, A16, A17(unit). Tests: `quick_product_guarded`, `quick_product_validation_boundaries`, `quick_product_creates_and_dedupes`, `quick_product_enters_photo_pass`.

**T4 Picker + rows (client) and long names** — `public/app.js`, `public/app.css`, `src/web/ui.ts` (`field({ multiline })` textarea that auto-grows), `src/web/routes/catalog.ts`, `src/web/views/orders.ts`, `DESIGN.md` (Components: ingredient picker, auto-growing name field). Rows A9–A12, A15, A23–A26.

**T5 Real-browser test + design shots + operator note** — `e2e/recipe-form.spec.ts`, `e2e/recipes.spec.ts` (unchanged unless a label moved), `OPERATOR.md` (routine: recipe form, inline products, minutes kept). Tests: `add and remove rows`, `works without JS`, `picker keyboard and roles`, `inline new product gets a lidl photo`, `long names fit on phones`, `design shots` (430/390/360/1280 into `test-results/design/`, gitignored). Done when `live_cmd` passes and the shots are reviewed.

## Task → model

| Task | Model | Reason |
|---|---|---|
| T1–T5 | opus | each has decisions (data kept, validation, a11y); built in this context |

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npx playwright test --reporter=line",
 "setup_cmd": "bash scripts/n22.sh npm ci",
 "is_web": true,
 "change_set": ["src/**", "public/**", "tests/**", "e2e/**", "DESIGN.md", "OPERATOR.md", "README.md"],
 "budget_usd": 7}
```
