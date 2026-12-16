# Plan: AI only reads the snapshot; pictures from an ordinary image search on a button; free Lidl cards; the shop is picked

- Goal: replace a poor iPhone picture by one tap on a found one, without AI; fill a Lidl product by one tap; one spelling per shop.
- Spec: `docs/compound-v/specs/2026-12-16-photo-lookup-lidl-similar.md` (decisions 1–7, owner's fourth message). Run `20261216-211606-run`.
- Stack: Node 22, Fastify 5, better-sqlite3, server-rendered HTML, `public/app.js`. No new library.

## Research

| DR# | Requirement (observable, testable) | Source (a URL opened) | Acceptance row |
|---|---|---|---|
| DR1 | The request is `GET https://serpapi.com/search` with `engine=google_images`, `q`, `api_key`, `gl=pt`, `hl=pt`, `safe=active`; pictures are `images_results[]` with `thumbnail`, `original`, `original_width`, `original_height`, `source`, `title` | https://serpapi.com/google-images-api | A10 |
| DR2 | An empty result is HTTP 200 with `error` «Google hasn't returned any results for this query.»: said as «nothing found», not as a failure | https://serpapi.com/api-status-and-error-codes | A11 |
| DR3 | 401 (and 403) = key refused; 429 = out of searches («run out of searches») or the hourly limit: two different sentences | https://serpapi.com/api-status-and-error-codes | A12, A13 |
| DR4 | The key is checked with `GET https://serpapi.com/account.json`, which is free and not counted | https://serpapi.com/account-api | A20 |
| DR5 | Free plan: 250 searches a month, 50 an hour; the guide says both | https://serpapi.com/pricing | A46 |
| DR6 | «Шукаю фото…» and «нічого не знайшлося» are status messages: in a `role="status"` region, no focus move | https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html | A17 |
| DR7 | Choosing «Інший магазин…» only reveals a field: no focus jump, no page change | https://www.w3.org/WAI/WCAG22/Understanding/on-input.html | A42 |

**Open** (safe default taken): the owner's SerpApi key (nobody has it yet: no key, no button). Whether SerpApi's free plan limits business use: its pricing page says nothing (told in the report). Picture copyright: the pictures stay in her private catalogue (told in OPERATOR.md). GDPR: the request holds only a product's name, no personal data.

## Constraints

**Rules map** (each rule stays in its one place)
- Typed values win, what a search filled gives way: `photoProduct.ts:102 fillForm`, `:134 netOf`, `:141 typedIn`. The Lidl card goes through `net` like the old offer did.
- One product per snapshot: `catalog.ts:756 saveFromShot`, `photoProduct.ts:186 shotProduct`.
- Own photo: `productPhotos.ts:233 preparePhoto` (gate), `:255 storeOwnPhoto`; own photo added meanwhile stays: `catalog.ts:790 shotPhotoFor`.
- Lidl link: `productPhotos.ts:196 adoptPlusCandidate`; catalogue: `:55 plusSearcher`, pack text: `lidlShopping.ts:80 packFromText`.
- Server-side downloads: `webShop.ts:29 safeGet` (https, public host on every hop, 15 s, size); pictures by content: `lidlSite.ts:98 sniffImage`.
- Shop spelling: `catalog.ts:109 canonicalStore` (only «lidl» today), `receipts.ts:21 ensureStore` (case only), `photoProduct.ts:61 knownStore` (case only), raw at `catalog.ts:841`, `domain/catalog.ts:142` (history «· вручну»). All go to one function.
- Secrets: `kv.ts:13,17` (encrypted); log fields are allow-listed: `lib/log.ts:6`.

**Operations map**

| Operation | Must now do | Row |
|---|---|---|
| create from a snapshot (`catalog.ts:825`) | save the shown photo, the Lidl link when a card was taken, the one shop spelling | A7, A28, A36 |
| edit (`:845`) | the same; without a snapshot also a found photo | A8, A9 |
| price tag (`:726`) | a tag price replaces the card's, the rest of the card stays | A30 |
| retake (`:688`) | nothing of the old cards in the new form | A18 |
| delete / bulk delete (`productPhotos.ts:223`) | the kept result of that product goes too | A19 |
| clean-up (`photoProduct.ts:175`), image cache trim (`catalog.ts:815`) | kept results and their pictures leave after a day, are not trimmed as cache | A19 |
| receipts draft / edit / apply (`receipts.ts:68,123,161`), Lidl sync, ChatGPT import | one shop spelling | A37 |
| snapshots stored by the version before | open, without the old rows | A3 |

What can change between steps: the key is removed or the month is used up (A13), another search replaced the cards (A15), the picture is gone (A16), an own photo was added elsewhere (A9), the pack was edited after a Lidl card (A29), the product was deleted.

**Guards map**: sibling `POST /prices/shot` (`catalog.ts:688`): session and same-origin checks and `no-store` are global hooks (`web/app.ts`), the form body limit 256 KB, snapshot name by `SHOT` regex, JSON 410 for a gone snapshot. `GET /prices/lidl-img` (`:800`): `nosniff`, private cache, bytes sniffed. The new routes get the same (A23).

Existing tests stay green except those named in «Tests removed or changed».

## Acceptance

| # | Behaviour | Check | Source |
|---|---|---|---|
| A1 | A shot, reload, return, photo search, Lidl cards and save make no AI call beyond one reading | test: `no_ai_beyond_reading`; live: `photo-find.spec.ts › take, give back, take, save` | D1 |
| A2 | The AI search is gone: no `webOffers` in `src`, `public`, `tests`, `e2e`; the voice/text search still works | test: `ai_search_is_deleted`, `tests/webFind.test.ts` | D1 |
| A3 | A snapshot stored by the version before (old `web` notes, also «running») opens with its reading and can be saved | test: `old_snapshot_still_opens` | D1 |
| A4 | «Знайти фото в інтернеті» is on the form after a shot and in the photo block of a listed product; only its tap searches | test: `button_places`; live: `photo-find.spec.ts › listed product without a snapshot` | D2 |
| A5 | Up to 12 cards (11 → 11, 12 → 12, 13 → 12) with picture and site name, two in a row at 390 px, more at 1280 px | test: `cards_up_to_12`; live: `photo-find-iphone.spec.ts`, `photo-find.spec.ts › screenshots` | D3 |
| A6 | A tap marks the card and shows the picture beside hers; «Повернути моє фото» gives hers back; another card replaces it; name, size, price and shop do not change | test: `only_the_picture_changes`; live: both photo-find specs | D3 |
| A7 | «Зберегти» saves what is shown: the taken picture, or hers after giving back | test: `saves_what_is_shown`; live: `photo-find.spec.ts › take, give back, take, save` | D3 |
| A8 | Listed product without a snapshot: tap, then «Зберегти», replaces the photo; before that nothing is written | test: `listed_without_snapshot`; live: `photo-find.spec.ts › listed product without a snapshot` | D3, edge |
| A9 | An own photo added elsewhere meanwhile is not overwritten | test: `own_photo_added_meanwhile_stays` | edge |
| A10 | The request has exactly the documented parameters; the query is the Portuguese name as read + « Portugal», a listed product's Portuguese name, else its name; she can correct it and search again | test: `request_shape`, `query_words` | D4, D5, DR1 |
| A11 | Nothing found: one plain sentence, the field stays | test: `search_answers` | D4, DR2 |
| A12 | A refused key (401, 403): «Пошук фото зараз недоступний…» for her and the reason on «Підключення» | test: `search_answers`, `connection_block` | D5, DR3 |
| A13 | Used-up month, hourly limit, network or 5xx, time limit, removed key: each one plain sentence; used-up month also on «Підключення» | test: `search_answers`; live: `photo-find.spec.ts › used-up month` | D5, edge, DR3 |
| A14 | One tap = one request: a double tap, a reload, the same words again use the kept result; other words search again; a listed product's result is kept 24 h (−1 ms kept, exactly 24 h gone) | test: `one_request_per_tap`, `listed_result_kept_a_day` | D5 |
| A15 | A card of an earlier search, a position outside the list, a URL or rubbish as a position take nothing (4xx, plain words) | test: `card_by_position_only` | security, U4 |
| A16 | A picture that does not download, is not PNG/JPEG/WebP, has a longest side under 300 px (299 no, 300 yes) or is over 8 MB: said, the shown one stays, the card is marked as unavailable | test: `bad_pictures`; live: `photo-find.spec.ts › unavailable picture` | edge |
| A17 | Progress and results are said in a `role="status"` region; the form stays usable during the search | test: `button_places`; live: `photo-find.spec.ts › take, give back, take, save` | DR6 |
| A18 | Another shot during a search: the old cards never land in the new form | test: `another_shot_meanwhile` | edge |
| A19 | Kept results and unused pictures go with the saved form, with the deleted product and after a day | test: `kept_files_leave` | operations |
| A20 | «Підключення» has the block: state in words, one field, steps with a link, «Зберегти» (checks the key with the free account request; a refused or unchecked key is not stored), «Прибрати»; the key is never shown again | test: `connection_block`; live: `photo-find.spec.ts › key on and off` | D5, DR4 |
| A21 | The key is in no log line, error, page or stored file | test: `key_stays_secret` | D5 |
| A22 | Without a key there is no button and no block on the product pages | test: `button_places`; live: `photo-find.spec.ts › key on and off` | D5 |
| A23 | New routes: session, same-origin, GET changes nothing, oversized words refused; small pictures come through our server with the guards (https, public host on each hop, size, content) | test: `route_guards`, `small_pictures_through_our_server` | security |
| A24 | Only the query goes out: no snapshot, no bakery name, no client data | test: `request_shape` | D5 |
| A25 | Titles, site names and the query are cleaned and escaped | test: `texts_are_cleaned` | security |
| A26 | The five measured answers: the named Lidl product is first; oil, cookies, yogurt and butter show no other brand; for «Royal» nothing; at most 4 (3, 4, 5) | test: `lidl_measured` | D6 |
| A27 | Second shorter query only when the first brings nothing that fits; brand and a word of the kind must match, whole words without case and accents; best overlap, then the size in hand | test: `lidl_rules` | D6 |
| A28 | A tap on a Lidl card fills unit, pack (`4x125g` = 500 g), price and shop not typed by her, takes the photo, and saving links the product to Lidl; untapped cards do nothing | test: `lidl_card_taken`; live: `photo-lidl.spec.ts`, `photo-lidl-iphone.spec.ts` | D6 |
| A29 | Typed values stay before and after a card; a card's price is never saved beside another pack: nothing saved, the form comes back without the price and keeps the unit | test: `lidl_typed_values_stay`, `card_price_of_another_pack` | D6, edge |
| A30 | A tag price stays against a card and replaces a card's price | test: `tag_price_wins` | D6 |
| A31 | Lidl not connected, no shop, expired, slow (10 s) or nothing fitting: no block, no message, the form opened at once | test: `lidl_silent_failures` | D6 |
| A32 | A Lidl card, then an internet picture: that picture, the Lidl values and link stay | test: `lidl_then_found_picture` | edge |
| A33 | A validation error keeps the cards, the choice and the values | test: `validation_error_keeps_choice` | edge |
| A34 | Without JavaScript the button, cards, choice and giving back work by form posts; Enter saves | test: `photo_find_no_js`; live: `photo-find.spec.ts › without JavaScript` | edge |
| A35 | A phone locked or a page reloaded during the search gets the result without a second request; a search lost by a restart can be repeated | test: `search_survives`; live: `photo-find-iphone.spec.ts` | edge |
| A36 | The spec's spellings give one shop: case, accents, spaces, punctuation, legal tails, Cyrillic, branch words, split names with a branch («Mini Preço Setúbal»), a leading generic word («Loja Lidl») | test: `one_spelling_per_shop` | D7 |
| A37 | Every write uses it: product create and edit, price history, receipt draft, edit and apply, Portuguese names, web-find answer | test: `every_write_uses_one_spelling` | D7 |
| A38 | «Lidlinho», «Aldina», «Makrofoto», «Continental» stay their own; a new shop keeps the typed spelling; its second spelling joins it | test: `lookalikes_stay_apart` | D7 |
| A39 | The picker: used shops first, most used on top, then the common ones, each once, last «Інший магазин…» | test: `picker_order` | D7 |
| A40 | A shop from a photo, a card or a receipt shows as chosen, also when new to the list | test: `picker_shows_the_filled_shop`; live: `shop-picker.spec.ts` | D7 |
| A41 | A new shop typed once is in the list next time; a known one typed there is that shop; an empty name is refused in words | test: `new_shop_once` | D7 |
| A42 | Product form, product page, receipt check, laptop and iPhone; works without JavaScript | test: `picker_everywhere`; live: `shop-picker.spec.ts`, `shop-picker-iphone.spec.ts` | D7, DR7 |
| A43 | Photo reading, tag, voice/text search, Lidl search and receipts work as before | test: `tests/photoProduct.test.ts`, `tests/lidlSearch.test.ts`, `tests/receipts.test.ts`; live: `photo-product.spec.ts`, `photos.spec.ts` | R3 |
| A44 | No codes, service names or technical words on the product pages | test: `plain_words` | owner |
| A45 | Screenshots at 390 and 1280 px looked at | live: `photo-find.spec.ts › screenshots` | spec |
| A46 | OPERATOR.md: what goes to SerpApi, free limit, how to get and change the key; the AI search cost is gone. DESIGN.md names the new parts | test: `guide_names_the_search` | D1, DR5 |
| A47 | «Milbona Estilo Griego com Fruta Morango»: the card «Milbona Iogurte Grego de Morango» comes before «Milbona Iogurte Líquido Sabores Morango»; words of 5+ letters that differ by one letter are equal (never in a brand), and a one-word match asks two shorter questions; Royal gives nothing, oil, Sondey and butter ask nothing more | test: `griego_is_grego` | coordinator, production check 2026-12-16 |
| A48 | A web ending is part of a shop's name: Amazon.es, Amazon.com and Amazon stay three shops; only a known chain drops its ending («lidl.pt») | test: `web_shops_stay_apart` | review 1 F1 |
| A49 | A value she emptied after a Lidl card stays empty after a price tag that does not say it, also asked twice; a tap on a card fills it | test: `deleted_value_stays_deleted`; live: `photo-lidl.spec.ts`, `photo-lidl-iphone.spec.ts` | review 1 F3 |
| A50 | Deleting a product removes its kept search, also one still running; the next product with the same id never shows it | test: `deleted_product_search_is_dropped` | review 1 F4 |
| A51 | The taken picture is gone at save: her snapshot is saved and a plain sentence says so; an own photo a listed product already had stays | test: `gone_picture_saves_snapshot`; live: `photo-find.spec.ts`, `photo-find-iphone.spec.ts` | review 1 F5 |

### Tests removed or changed because of the owner's decision
- `tests/photoWeb.test.ts`, `e2e/photo-web.spec.ts`, `e2e/photo-web-iphone.spec.ts`: removed with the AI search. Rules that outlive it (picture guards, tag price, typed values, price of another pack, clean-up) are tested again in the new files; `deleted_value_stays_deleted` was missed at first and came back for the Lidl cards in review round 1.
- `tests/stores.test.ts` (new in this run): «partyval.pt» no longer joins «Partyval», by the coordinator's ruling on review finding F1.
- `tests/receipts.test.ts`: «Continente Modelo» is now «Continente» and «Minipreço Setúbal» is «Minipreço» (decision 7).
- `tests/photoKit.ts`, `e2e/photo-kit.ts` and tests that typed into the shop field: the field is a picker.

Stored data is left alone: production holds only Lidl, Continente and Partyval, all already in the one spelling; any other old spelling is corrected when its product is next saved.

## Checklists

- R1 → A1–A51. R2 → A5, A14, A16, A26. R3 → A43. R4: 12 cards and 4 Lidl cards are the spec's; 300 px, 30 s and 150 characters are the builder's calls. R5 → A21, A24, A46.
- D1 → A20 (key), A41 (shops). D2 → A14, A35 (none → running → found / nothing / failed). D3 → A14, A7. D4 → A36, A38. D5 → A14 (instants only).
- V1 n.a. — no personal data. V2 → A19. V3 → A21, A24.
- S1 → A22 (no default key). S2 → A15, A23 (one account). S3 n.a. — untouched. S4 → A23. S5 → A23. S6 n.a. — no public route; SerpApi's own hourly limit → A13. S7 → A15, A23. S8 → A25.
- U1 → A11, A13, A16. U2 → A33, A41. U3 → A17, A42. U4 → A15, A29.

## Tasks

**T1. One spelling per shop and the picker.** `src/domain/stores.ts` (new: `canonicalStore`, `storeFor(db, name)`, `storeChoices(db)`, `postedStore(b)`), `src/domain/catalog.ts`, `src/domain/receipts.ts`, `src/domain/photoProduct.ts`, `src/web/views/storePicker.ts`, `src/web/routes/catalog.ts`, `public/app.js`, `public/app.css`. Rows A36–A42. Tests: `tests/stores.test.ts`. Done when they and the receipt tests pass.

**T2. Delete the AI search.** `src/domain/webOffers.ts`, `src/web/views/webOffers.ts` (deleted), `src/ai/client.ts`, `src/ai/openai.ts`, `src/demo.ts`, `src/web/routes/catalog.ts`, `public/app.js`, `public/app.css`, the old tests. Rows A1–A3. Tests: `tests/photoFind.test.ts`.

**T3. Image search.** `src/integrations/imageSearch.ts` (interface, SerpApi client, fake), `src/domain/photoSearch.ts` (job, kept result, taken picture), `src/lib/imageMeta.ts` (picture size), `src/web/views/photoFind.ts`, `src/web/routes/catalog.ts`, `src/web/routes/core.ts` (block on «Підключення»), `src/web/app.ts`, `src/main.ts`. Rows A4–A25, A33–A35, A44. Tests: `tests/photoFind.test.ts`, `tests/imageSearch.test.ts`.

**T4. Lidl cards.** `src/domain/lidlCards.ts` (rules, lookup, `takeCard`), `src/integrations/lidlShopping.ts` (brand of a candidate), `src/integrations/lidlShoppingFake.ts` (measured answers), routes and views above. Rows A26–A32. Tests: `tests/lidlCards.test.ts`.

**T5. Browser tests, look, guide.** `e2e/photo-find.spec.ts`, `e2e/photo-find-iphone.spec.ts`, `e2e/photo-lidl.spec.ts`, `e2e/photo-lidl-iphone.spec.ts`, `e2e/shop-picker.spec.ts`, `e2e/shop-picker-iphone.spec.ts`, `DESIGN.md`, `OPERATOR.md`. All live rows, A45, A46. Done when `live_cmd` is green and the screenshots in `test-results/design/` were looked at.

## Task → model

| Task | Model | Why |
|---|---|---|
| T1–T5 | opus | one context, each holds decisions |

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npm run e2e",
 "is_web": true,
 "change_set": ["src/domain/stores.ts", "src/domain/catalog.ts", "src/domain/receipts.ts", "src/domain/photoProduct.ts", "src/domain/productPhotos.ts", "src/domain/webOffers.ts", "src/domain/photoSearch.ts", "src/domain/lidlCards.ts",
  "src/integrations/imageSearch.ts", "src/integrations/webShop.ts", "src/integrations/lidlSite.ts", "src/integrations/lidlShopping.ts", "src/integrations/lidlShoppingFake.ts", "src/lib/imageMeta.ts",
  "src/ai/client.ts", "src/ai/openai.ts", "src/web/routes/catalog.ts", "src/web/routes/core.ts", "src/web/views/webOffers.ts", "src/web/views/photoFind.ts", "src/web/views/storePicker.ts", "src/web/views/common.ts", "src/web/app.ts", "src/main.ts", "src/demo.ts",
  "public/app.js", "public/app.css", "DESIGN.md", "OPERATOR.md", "tests/**", "e2e/**"],
 "setup_cmd": "bash scripts/n22.sh npm ci",
 "timeout_s": 1800,
 "budget_usd": 12}
```
