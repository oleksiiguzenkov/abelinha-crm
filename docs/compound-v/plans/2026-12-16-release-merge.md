# Plan: one release of the photo search and the two-cakes recognition

**Goal:** the merged tree holds both features whole, and two remaining faults of the Lidl card beside a price tag are fixed.
**Spec:** docs/compound-v/specs/2026-12-16-several-cakes.md. Plans of the two parts: docs/compound-v/plans/2026-12-16-several-cakes.md, docs/compound-v/plans/2026-12-16-photo-lookup-lidl-similar.md (committed, ab90b35).

## Research

No new requirement, dependency or stored format. DR1–DR3 of docs/compound-v/plans/2026-12-16-several-cakes.md hold.

## Constraints

- Rules map: the values of a Lidl card are worked out only in `takeCard` / `keepCard` (src/domain/lidlCards.ts); the page only puts them in place (`putCard`, public/app.js).
- Operations map: a card tap, a tag photo with and without JavaScript, the save (`strayPrice`, `sameAsCard`). Between sending a tag photo and its answer she can type, empty a field, pick a shop or tap another card: the answer is compared with the form as it was sent.
- Guards map: no new route.
- The cake recognition code is not changed here.

## Acceptance

Rows A1–A40 of docs/compound-v/plans/2026-12-16-several-cakes.md hold by reference, with the same ids and checks: A1, A2, A3, A4, A5, A6, A7, A8, A9, A10, A11, A12, A13, A14, A15, A16, A17, A18, A19, A20, A21, A22, A23, A24, A25, A26, A27, A28, A29, A30, A31, A32, A33, A34, A35, A36, A37, A38, A39, A40.

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| A1–A40 | As in docs/compound-v/plans/2026-12-16-several-cakes.md | the checks named there | that plan |
| M1 | Unit, pack, price or shop typed or emptied while the tag is being read stays as she left it; a pack and a price are never mixed from two sources; untouched fields may be filled | live: `photo-lidl.spec.ts › what she types while the tag is being read stays`, `photo-lidl-iphone.spec.ts › what she types while the tag is being read stays` | review 2 of 20261216-211606-run, F3 |
| M2 | A tag that names only another shop takes the Lidl card's price away and says so in one sentence; a price she typed stays; nothing is saved at Lidl's price or with a Lidl link under that shop | test: `lidl_price_not_under_another_shop`; live: `photo-lidl.spec.ts › another shop on the tag takes the Lidl price away`, `photo-lidl-iphone.spec.ts › another shop on the tag takes the Lidl price away` | review 2, note |
| M3 | A rejection hides only that agreement; a new one always gets a card (review F1) | test: `rejection_is_for_that_agreement_only` | review 1 of this run |
| M4 | One more cake of the same kind and day gets its own card, after an order or beside a waiting card, with or without the model's flag (F2, F3) | test: `second_cake_with_other_details_without_flag`, `one_more_beside_waiting_card` | review 1 |
| M5 | A card is withdrawn only when every one of its messages was read again (F4) | test: `card_withdrawn_only_when_all_was_seen` | review 1 |
| M6 | An agreed price is not lost by a later reading; prepayments and totals are never a clear price (F5, F6) | test: `agreed_price_survives_next_reading`, `price_words_on_both_sides` | review 1 |
| M7 | Lidl's price is never kept or saved under another shop, also by the background lookup, unless she typed it (F7) | test: `lidl_price_gone_when_she_picks_another_shop`; live: `photo-lidl.spec.ts`, `photo-lidl-iphone.spec.ts` | review 1 |
| M8 | A client's new words never disappear, and reading the same words again adds nothing | test: `new_words_never_disappear` | lead |

## Checklists

- R1 → A1–A40, M1, M2. R2 → M1 (emptied field). R3 → A27 and the whole suite. R4 n.a. — no new number. R5 n.a. — no personal data touched.
- D1 n.a. — nothing new stored. D2, D3 → M1 (an answer that comes late). D4, D5 n.a. — no migration, no dates.
- V1–V3 n.a. — nothing new is collected, shown publicly or sent out.
- S1–S8 n.a. — no new route, key or input; the sentence of M2 is escaped like the others.
- U1 → M2. U2 → M1. U3 → M2 (the line is a `role="status"` region). U4 → M1.

## Tasks

**T1. Her edits during the reading.** `public/app.js`. Row M1. Tests: `e2e/photo-lidl.spec.ts`, `e2e/photo-lidl-iphone.spec.ts`. Done when both pass.

**T2. Another shop on the tag.** `src/domain/lidlCards.ts`, `src/web/routes/catalog.ts`. Row M2. Tests: `tests/lidlCards.test.ts` and the two browser files. Done when they and the whole `test_cmd` pass.

| Task | Model |
|---|---|
| T1, T2 | the builder itself |

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npm run e2e",
 "is_web": true,
 "change_set": ["src/ai/client.ts", "src/ai/openai.ts", "src/domain/agreementEntries.ts", "src/domain/proposals.ts", "src/domain/orders.ts",
                "src/web/views/orders.ts", "src/web/routes/orders.ts", "src/web/routes/chats.ts", "src/demo.ts", "public/app.js",
                "tests/openai.test.ts", "tests/severalCakes.test.ts", "tests/severalCakesWeb.test.ts",
                "e2e/several-cakes-kit.ts", "e2e/several-cakes.spec.ts", "e2e/several-cakes-iphone.spec.ts", "DESIGN.md", "OPERATOR.md",
                "src/domain/lidlCards.ts", "src/domain/productPhotos.ts", "src/web/routes/catalog.ts", "tests/lidlCards.test.ts", "e2e/photo-lidl.spec.ts", "e2e/photo-lidl-iphone.spec.ts",
                "docs/compound-v/plans/2026-12-16-several-cakes.md", "docs/compound-v/plans/2026-12-16-release-merge.md",
                "docs/compound-v/specs/2026-12-16-several-cakes.md", "docs/compound-v/runs/**"],
 "budget_usd": 7, "timeout_s": 1800}
```
