# Plan: the product's own price comes back with its own shop

**Goal:** a tap on a Lidl card never costs her the price that stood there before it.
**Spec:** docs/compound-v/specs/2026-12-16-photo-lookup-lidl-similar.md (decision 6). Finding F10 in docs/compound-v/runs/20261216-231105-run-review-2.json.

## Research

No new requirement, dependency or external source: the rule is the coordinator's, from finding F10.

## Constraints

- Rules map: the values of a Lidl card are worked out in `takeCard`, `keepCard` and the new `backFrom` (src/domain/lidlCards.ts). On save `strayFound` (src/web/routes/catalog.ts) applies it; the page applies the same rule in `strayShop` (public/app.js) with values the server gives it (`data-back`, `card.back`). One spelling per shop: `storeFor` decides whether a shop is the product's own.
- `takeCard` replaces a price only when it is the stored one or the field is empty: a typed or photographed price stays, so only the stored price and a photo's price that was emptied can come back.
- Operations map: tap on a card; change of the shop, also twice (own → other → own); tag photo; save with and without JavaScript; the Lidl search of a new product (`pick`), which does overwrite a typed price.
- Between the steps the form travels: a hidden field `lidl_gone` says that the price is empty because Lidl's was taken away. A price typed or emptied by her clears it. No stored format changes.
- Guards map: no new route; the hidden field is compared with «1» and nothing else of it is shown.

## Acceptance

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| B1 | Listed product, Continente, 2,00 for 250 g: card tapped, shop back to Continente → 2,00, 250 g return and one sentence says so; saved as 2,00 | test: `own_price_comes_back`; live: `photo-lidl.spec.ts › back to the own shop: its own price returns`, `photo-lidl-iphone.spec.ts › back to the own shop: its own price returns` | F10 |
| B2 | The same on save without JavaScript: nothing is saved the first time, the form comes back with her price; saved again, it is kept; also by way of another shop | test: `own_price_comes_back` | F10 |
| B3 | Another shop: the photo's price with its pack, else no price; never Lidl's price nor the old shop's | test: `own_price_comes_back`, `lidl_price_gone_when_she_picks_another_shop` | F10 |
| B4 | A price she typed after the card stays; one she emptied stays empty; a pack she changed stays | test: `own_price_comes_back`; live: both files of B1 | F10 |
| B5 | Lidl search of a new product: the price and pack typed before the pick return with another shop | live: `photo-lidl.spec.ts › another shop after the Lidl search of a new product` | F10, same rule |
| B6 | Another shop picked before the card: the card brings no price, so a listed product keeps its pack too | test: `own_price_comes_back` | same rule |

## Checklists

- R1 → B1–B6. R2 → B2, B4. R3 → the earlier card tests stay unchanged. R4 n.a. — no number. R5 n.a. — no personal data.
- D1 n.a. — nothing stored. D2 → B2 (twice through the shops). D3 → B4. D4, D5 n.a.
- V1–V3 n.a. — nothing collected, published or sent out.
- S1–S8 n.a. — no new route or key; texts are escaped as before.
- U1 → B1. U2 → B4. U3 → B1 (`role="status"`). U4 → B2.

## Tasks

**T1. The rule on the server.** `src/domain/lidlCards.ts`, `src/web/routes/catalog.ts`. Rows B1–B4, B6. Tests: `tests/lidlCards.test.ts`.

**T2. The same in the page.** `public/app.js`. Rows B1, B4, B5. Tests: `e2e/photo-lidl.spec.ts`, `e2e/photo-lidl-iphone.spec.ts`. Done when they and the whole `test_cmd` pass.

| Task | Model |
|---|---|
| T1, T2 | the builder itself |

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npm run e2e",
 "is_web": true,
 "change_set": ["src/domain/lidlCards.ts", "src/web/routes/catalog.ts", "public/app.js", "tests/lidlCards.test.ts",
                "e2e/photo-lidl.spec.ts", "e2e/photo-lidl-iphone.spec.ts",
                "docs/compound-v/plans/2026-12-17-own-price-back.md", "docs/compound-v/runs/**"],
 "budget_usd": 7, "timeout_s": 1800}
```
