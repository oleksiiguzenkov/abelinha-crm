# Plan: the ChatGPT import goes; price, pack and unit always come from one source

**Goal:** no trace of the recipe import on screen or in code; on the product form the price, pack and unit belong to one source and to the chosen shop.
**Spec:** docs/compound-v/specs/2026-12-17-remove-chatgpt-import.md. Findings F1–F7: docs/compound-v/runs/20261217-094140-run-review-1.json.

## Research

No new requirement, dependency or external source: one part removes a feature, the other follows the owner's rule from the spec. Less personal text leaves for OpenAI than before. Old AI usage rows hold sums only.

**Open:** none that changes what gets built.

## Constraints

**Rules map**
- What a tapped card fills in: `takeCard`, `keepCard` (src/domain/lidlCards.ts). What happens to the price, pack and unit when the shop and the price's source no longer match: the new `settlePrice` there, in place of `strayShop` and `backFrom`. It also gives the line under the field.
- On save `strayFound` (src/web/routes/catalog.ts) calls `settlePrice`. The page has the same function in public/app.js, between two marker comments; the table test runs both on every row and compares them. It works on the sources the server gives the page.
- A card's price beside another pack: also `settlePrice`; the separate `strayPrice` goes.
- One spelling per shop: `storeFor` (src/domain/stores.ts).
- Recipes: `saveRecipe` (src/domain/catalog.ts); cakes without a recipe: `missingRecipes`, moved there.

**Operations map**
- Removed: GET and POST /more/import, `importChatgpt`, the AI method `recipes` with its schema, prompt and fake.
- Stays: stored recipes, «З імпорту: …» rows of stored recipes, videos, usage rows with the task `import` (they count in the budget and in «разові задачі»).
- Price: tap on a card (first, second, after a shop change), shop change (several times, also typed letter by letter), tag photo, save with and without JavaScript, second pick in the Lidl search of a new product.

**Between the steps** the form travels with `net` (what came from the card) and `lidl_gone` (`1:shop` = the app emptied the price for that shop; `own` or `photo` = the app put that price back). Other values count as empty. Saving works the rule out again.

**Guards map:** no new route. Login, CSRF and limits stay on the routes that remain.

**Decisions**
- A price that stood in the form when she picked another shop, before any card, is her choice and stays (pinned by `own_price_comes_back`).
- A price the app filled in stands only with its own shop and its own pack. When she types another pack, the price goes at once; with the right pack typed again it returns.
- A photo that names its shop gives its price only to that shop; one that names none gives it to any.
- Back at Lidl after another shop: the product's own price if Lidl is its own shop (F1), else the tapped card's price with its pack. Otherwise the marked card and an empty price would contradict each other.
- A new shop's name is checked while she types it, not on leaving the field: the page then no longer moves under the first click on «Зберегти» (F7).

## Acceptance

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| A1 | No item on «Ще», no button on «Рецепти», no «ChatGPT» or «імпорт» there or in settings | test: `chatgpt_import_is_gone`; live: `no-import.spec.ts › no import on More and Recipes` | spec 1 |
| A2 | GET and POST /more/import answer with the usual not-found page | test: `chatgpt_import_is_gone` | spec 1 |
| A3 | Old `import` usage rows still count and show in the cost overview | test: `chatgpt_import_is_gone`, `one_off_separate` | spec 1 |
| A4 | Cakes without a recipe, ingredients or a price are still marked, with the reason | test: `missing_recipe_reasons` | spec 1 |
| A5 | A recipe saved without a word about videos keeps them | test: the existing test in tests/videos.test.ts | spec 1 |
| A6 | A malformed upload is a 400 with a field error, nothing saved | test: `receipt_upload_malformed_multipart_is_400` | kept protection |
| A7 | A file is judged by its content, not its name | test: the 415 check in tests/security.test.ts, on /receipts | kept protection |
| P1 | Every combination of own shop × card × change × listed or new: one source, the chosen shop, a true line; page and server agree | test: `price_source_table` | spec 2 |
| P2 | F1: own shop Lidl, 1,50 for 250 g; card, Auchan, Lidl → 1,50, 250 g; also without JavaScript | test: `own_lidl_price_comes_back`; live: `photo-lidl.spec.ts › the price follows the shop` | F1 |
| P3 | F2: second pick without a price in the Lidl search: the first one's price goes, typed values return | live: `photo-lidl.spec.ts › a second Lidl product without a price` | F2 |
| P4 | F3: card price equal to the stored one is taken as Lidl's: pack and shop change with it | test: `equal_card_price_is_taken` | F3 |
| P5 | F4: the own price does not return beside another pack; the line says what it was for | test: `own_price_comes_back`, `price_source_table`; live: as P2 | F4 |
| P6 | F5: with another shop picked before the card, the line names the shop as the reason | test: `price_source_table` | F5 |
| P7 | F6: a returned price leaves with its shop; the line names the current shop | test: `returned_price_leaves_with_its_shop`; live: as P2 and `photo-lidl-iphone.spec.ts › the price follows the shop` | F6 |
| P9 | The card's price leaves as soon as another pack is typed, and returns with the right one; the first save goes through | test: `price_source_table`, `lidl_typed_values_stay`; live: as P2 | spec 2 |
| P10 | Without JavaScript: shop changed and a card tapped again → the old shop's price is not put under the new one | test: `old_price_not_under_a_third_shop` | spec 2 |
| P8 | F7: the first click on «Зберегти» after typing a new shop saves, without Lidl's price | live: `photo-lidl.spec.ts › first click on save after a new shop`, the same on iPhone | F7 |

## Checklists

- R1 → A1–A7, P1–P10. R2 → P2, P7 (saved forms are checked again). R3 → A3–A7. R4 n.a. — no number limit. R5 n.a. — no personal data added.
- D1 n.a. — no migration. D2 → P7. D3 → P1. D4, D5 n.a. — nothing erased.
- V1–V3 n.a. — nothing new is collected or sent.
- S1–S8 → A2, A6, A7; no new route or key; `net` and `lidl_gone` are checked, texts are escaped.
- U1 → A1. U2 → P5. U3 → P1 (`role="status"`). U4 → P2.

## Removed and changed tests

| Test | Why | Protection kept in |
|---|---|---|
| tests/import.test.ts: `import_matches_and_missing` | tests the import | `missing_recipe_reasons` |
| tests/import.test.ts: `reimport_keeps_manual` | tests the import | none needed: nothing overwrites recipes by itself now |
| tests/import.test.ts: `import_size_limit` | limit of the import file | receipts and photos have their own limit tests |
| tests/web.test.ts: `chatgpt_import_malformed_multipart_is_400` | route gone | `receipt_upload_malformed_multipart_is_400` |
| tests/openai.test.ts: the `recipes` call | method gone | the other tasks, same assertions |
| tests/videos.test.ts: the import step | function gone | the same step through `saveRecipe` |
| tests/security.test.ts: the 415 check | route gone | the same on /receipts |
| tests/lidlCards.test.ts: `own_price_comes_back`, case of a pack changed to 300 | expected 2,00 beside 300 g, which F4 calls wrong | now expects an empty price and the reason |
| the same test, photo's price under Auchan | the photo was taken at Continente; the spec ties a price to its shop | Continente gets it back, Auchan stays empty |
| tests/lidlCards.test.ts: `lidl_typed_values_stay`, the `strayPrice` lines | function folded into `settlePrice` | the same cases through `settlePrice` |
| e2e/photo-lidl.spec.ts: «typed values, the tag and another pack» | expected save to refuse the price beside 400 g | the price is gone, with the reason, before save; the refusal without JavaScript stays in `card_price_of_another_pack` |

## Tasks

**T1. Removal.** src, OPERATOR.md, README.md and the tests above. Rows A1–A7. Tests: `tests/web.test.ts`, `tests/recipeForm.test.ts`, `tests/videos.test.ts`, `tests/security.test.ts`, `tests/openai.test.ts`, `e2e/no-import.spec.ts`. The last one also takes the screenshots at 390 and 1280 px.

**T2. One decision on the server.** `src/domain/lidlCards.ts`, `src/web/routes/catalog.ts`. Rows P1, P2, P4–P7. Tests: `tests/lidlCards.test.ts`.

**T3. The same in the page.** `public/app.js`. Rows P1–P3, P5, P7, P8. Tests: `tests/lidlCards.test.ts`, `e2e/photo-lidl.spec.ts`, `e2e/photo-lidl-iphone.spec.ts`. Done when they and the whole `test_cmd` pass.

| Task | Model |
|---|---|
| T1–T3 | the builder itself |

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npm run e2e",
 "is_web": true,
 "change_set": ["src/web/routes/core.ts", "src/web/routes/catalog.ts", "src/web/views/common.ts", "src/domain/importChatgpt.ts", "src/domain/catalog.ts",
                "src/domain/lidlCards.ts", "src/ai/client.ts", "src/ai/openai.ts", "src/ai/budget.ts", "public/app.js", "public/app.css",
                "OPERATOR.md", "README.md", "tests/import.test.ts", "tests/recipeForm.test.ts", "tests/videos.test.ts", "tests/web.test.ts",
                "tests/openai.test.ts", "tests/budget.test.ts", "tests/security.test.ts", "tests/lidlCards.test.ts",
                "e2e/no-import.spec.ts", "e2e/photo-lidl.spec.ts", "e2e/photo-lidl-iphone.spec.ts",
                "docs/compound-v/specs/2026-12-17-remove-chatgpt-import.md", "docs/compound-v/plans/2026-12-17-remove-chatgpt-import.md", "docs/compound-v/runs/**"],
 "budget_usd": 7, "timeout_s": 1800}
```
