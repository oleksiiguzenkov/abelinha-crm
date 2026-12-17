# Plan: the price tag and the Lidl search follow the one price rule

**Goal:** a photographed price tag is one more source for `settlePrice`, and the Lidl search form uses the same function.
**Spec:** docs/compound-v/specs/2026-12-17-remove-chatgpt-import.md, part 2. Findings F1–F8: docs/compound-v/runs/20261217-100542-chatgpt-chatgpt-review-1.json.

## Research

No new requirement, dependency or external source: the rule and its priorities are the coordinator's.

**Open:** none that changes what gets built.

## Constraints

**Rules map**
- The one decision: `settlePrice` (src/domain/lidlCards.ts), copied in public/app.js and compared by `price_source_table`.
- What a tag fills in: `fillForm` (src/domain/photoProduct.ts): only fields she has not typed, and no price beside another pack. Unchanged.
- What a card fills in: `takeCard`, `keepCard`. On save: `strayFound` (src/web/routes/catalog.ts). Shop spellings: `storeFor`.

**Operations map:** tag photo before and after a card, before and after a shop change, with and without JavaScript; a card after a tag; save; the Lidl search: first pick, second pick, another pack, another shop, back to Lidl, web find after a pick.

**Between the steps** the form carries `net`, `lidl_gone` (now also `tag`) and the new `lidl_off`: the sources whose price she emptied before a card or tag. All three are checked by the server. The notes of a waiting snapshot get an optional `tag`; notes without it still open.

**Guards map:** no new route. /prices/tag keeps its login, CSRF, size and rate limits.

**Decisions**
- Coordinator: a readable tag's price, pack and shop win over the card and the stored values unless she typed; an unreadable tag changes nothing; a price she emptied stays empty.
- Follows from the rule: a tag of another shop than the one she typed gives no price, and the status says so. A tag that shows only a shop changes the shop, and the price is settled for it, also on a listed product.
- Unchanged: a tag for another pack than the photographed one is refused, as `tag_other_pack_refused` says.
- A shop typed in another spelling is recognised on save: the form comes back once with the right price.

## Acceptance

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| T1 | Tag price equal to the stored one, for another pack: stays and is saved | test: `tag_price_equal_to_the_stored_one` | F1 |
| T2 | Card, another shop, unreadable tag, home: the own price returns | test: `unreadable_tag_changes_nothing`; live: `photo-lidl.spec.ts › an unreadable tag changes nothing`, the same on iPhone | F2 |
| T3 | Card, home, unreadable tag, another shop: the own price leaves | as T2 | F3 |
| T4 | Lidl search: another pack typed → Lidl's price goes at once and returns with the right pack or back at Lidl | live: `photo-lidl.spec.ts › Lidl search: the price follows pack and shop` | F4 |
| T5 | The line never says «Ціна з Lidl.» under a tag's price | test: `tag_line_names_the_tag`, `price_source_table_tag` | F5 |
| T6 | A listed product's unit is never emptied | test: `tag_keeps_the_unit`, `price_source_table_tag` | F6 |
| T7 | Own shop or Lidl typed in another spelling: the first save stores no empty price, the form shows the right one | test: `shop_in_another_spelling`; live: `photo-lidl.spec.ts › own shop in another spelling` | F7 |
| T8 | A price she emptied before a card does not come back by itself | test: `emptied_price_stays_empty`; live: `photo-lidl.spec.ts › back to the own shop: its own price returns` | F8 |
| T9 | Own shop × card × tag (price with shop, price only, shop only, unreadable) × before or after the card × shop change: one source, the chosen shop, a true line, saved as seen; page and server agree | test: `price_source_table_tag` | coordinator |

## Checklists

- R1 → T1–T9. R2 → T2, T3, T7. R3 → the existing tag tests stay. R4 n.a. — no number limit. R5 n.a. — no personal data.
- D1 n.a. — no migration; the notes' new field is optional. D2 → T9. D3 → T8. D4, D5 n.a.
- V1–V3 n.a. — nothing new is collected or sent.
- S1–S8 n.a. — no new route; hidden fields are checked against fixed forms, texts are escaped.
- U1 → T5. U2 → T4, T8. U3 → T9 (`role="status"`). U4 → T7.

## Changed tests

| Test | Why |
|---|---|
| tests/lidlCards.test.ts `own_price_comes_back`, the new product whose photo price was emptied before the card | expected 1,80 back; F8: what she emptied stays empty |
| e2e «back to the own shop: its own price returns» (laptop and iPhone), last step | it emptied the price and expected 2 back after the next card; now empty, and the saved return is checked on a form opened again |

## Tasks

**T1. Server.** `src/domain/lidlCards.ts`, `src/domain/photoProduct.ts`, `src/web/routes/catalog.ts`. Tests: `tests/lidlCards.test.ts`.

**T2. Page.** `public/app.js`. Tests: `tests/lidlCards.test.ts`, `e2e/photo-lidl.spec.ts`, `e2e/photo-lidl-iphone.spec.ts`. Done when they and the whole `test_cmd` pass.

| Task | Model |
|---|---|
| T1, T2 | the builder itself |

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npm run e2e",
 "is_web": true,
 "change_set": ["src/domain/lidlCards.ts", "src/domain/photoProduct.ts", "src/web/routes/catalog.ts", "public/app.js",
                "tests/lidlCards.test.ts", "tests/photoProduct.test.ts", "e2e/photo-lidl.spec.ts", "e2e/photo-lidl-iphone.spec.ts",
                "docs/compound-v/plans/2026-12-17-price-tag-source.md", "docs/compound-v/runs/**"],
 "budget_usd": 7, "timeout_s": 1800}
```
