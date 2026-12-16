# Plan: the photographed product is found on the internet

Goal: the photo says which product it is; a web search with that photo fills the size, price, shop, names, offers the shop's picture, and one tap settles what the photo cannot show.
Spec: docs/compound-v/specs/2026-12-16-photo-web-details.md · Stack: Node 22, TypeScript, Fastify 5, better-sqlite3, server-rendered HTML + `public/app.js` · Start: `npm run dev` (fakes: `scripts/e2e-server.sh`)

## Research

| DR# | Requirement (observable, testable) | Source | Acceptance row |
|---|---|---|---|
| DR1 | Where web results are shown, the source is a visible, clickable link | https://developers.openai.com/api/docs/guides/tools-web-search.md | A13 |
| DR2 | The search may be skipped by the model (`tool_choice: auto`): an answer without a search is not a search result | same | A24 |
| DR3 | `user_location` is `approximate` with ISO country and city | same | A24 |
| DR4 | «Шукаю…» and the result are announced without moving the focus (a live region) | https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html | A27 |
| DR5 | Automated clients honour robots.txt: shops' search pages are never requested by the server, also not after a redirect | https://www.rfc-editor.org/rfc/rfc9309.txt | A17 |
| DR6 | Data no longer needed is removed: the result and the shop's picture go with the snapshot and are in no backup | https://gdpr-info.eu/art-5-gdpr/ 5(1)(e) (opened for the preceding plan) | A22 |

**Open** (safe default taken)
- The shop's catalogue picture is the shop's. Default: it is stored only behind the login, as «Знайти в інтернеті» already does.
- A request on a locked iPhone is cut off and there is no background fetch for Home Screen apps: the job runs on the server and the page asks again. Not provable without a phone.
- Live behaviour of the real model: no key on this machine; the spec holds the measurements.

Libraries: none added.

## Constraints

**Rules map**
- Reading bounds: `readingFrom()` `src/domain/photoProduct.ts:38` (`cents`, pack bound, `clean`, `knownStore`). Offers use the same helpers.
- «Typed values are never replaced, a price never lands beside another pack»: `fillForm()` `photoProduct.ts:111`; what counts as typed: `typedIn()` `:152`. Web values get their own provenance (hidden field `net`), so that a photo price wins over a web price and not the other way.
- Product write path: `productInput()` `src/web/routes/catalog.ts:59`, `createProduct`/`updateProduct`; one product per snapshot: `saveFromShot()` `:608`, `shotPhotoFor()` `:633`.
- Photo gate: `preparePhoto()` / `storeOwnPhoto()` `src/domain/productPhotos.ts`. Download guards: `safeGet()` `src/integrations/webShop.ts:29`.
- AI: `parse()` `src/ai/openai.ts` (`store: false`, usage and search calls billed).

**Operations map**
- Save (new): may take the shop's picture; removes snapshot, notes and pictures. Save (existing): unchanged, price only. Second shot: values the web filled give way. Tag shot: replaces a web price, size and unit, never a typed one. Retention: the snapshot takes its notes and pictures along. Backup: `lidl-cache` is excluded already. Lidl cache trim skips `web-`/`shot-`.
- «Знайти в інтернеті» by voice or text: unchanged.

**Between the steps** shot → search → choice → save: snapshot saved, expired or replaced; server restarted; values typed; the tag read. The result is written only while the snapshot still waits; every answer is computed from the values in the form at that moment; the page re-asks when they changed meanwhile.

**Guards map** (sibling `/prices/shot`): session, origin, `no-store` by the global hooks `src/web/app.ts:84`; the picture name pattern `SHOT`; form limit 256 KB. The browser names an offer by its position, never by URL.

**Existing users could lose**: nothing; a search adds about 9 cents per shot.

## Acceptance

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| A1 | After the shot the form opens as today and by itself shows «Шукаю цей товар в інтернеті…»; the form is usable and can be saved meanwhile, and the late result changes nothing and leaves no file | live: `photo-web.spec.ts › save without waiting`; test: `saved_during_the_search` | spec 1 |
| A2 | Size unknown: nothing about size, price or shop is filled; «Яка упаковка у вас?» lists rows «113 г · 2,34 € · Continente»; one tap fills unit, pack, price, shop; saving stores them | test: `size_unknown_is_never_guessed`; live: `photo-web.spec.ts › size unknown, one tap, saved` | spec 2 |
| A3 | Another tap replaces all four together | test: `switching_offers`; live: same | spec 2 |
| A4 | Rows by size, big supermarkets before small shops, then price; 5, 6 and 7 offers give 5, 6 and 6 rows, and no size disappears while there is room | test: `rows_sorted_and_at_most_six` | spec 2 |
| A5 | Rows are at least 48 px high | live: `photo-web.spec.ts › design shots` | spec 2 |
| A6 | Size read: only that size and unit; one offer left fills by itself; the shop read keeps that shop's; several shops fill unit and pack and wait for a tap | test: `known_size_fills_by_itself`; live: `photo-web.spec.ts › size known` | spec 3 |
| A7 | A size the search saw on the pack (`likely`) counts as read only when the photo reading has none; a single offer with unknown size is not taken by itself | test: `likely_size` | spec 3, 2 |
| A8 | A price read in the photo stays, whatever is tapped; the tag shot replaces a web price and, when it shows another size, the size; never a typed price | test: `price_tag_wins` | spec 4 |
| A9 | Typed values before, during and after the search stay; a price never stands beside a typed size it is not for | test: `typed_values_stay`; live: `photo-web.spec.ts › typed values survive` | spec 1 |
| A10 | A size typed after the choice clears or replaces the web price | test: `typed_size_after_choice`; live: `photo-web.spec.ts › typed values survive` | edge |
| A11 | An offer without a price fills everything else; all prices missing: no source line, the tag button stays | test: `offers_without_price` | spec 5, edge |
| A12 | Name: the web name replaces the photo-read one only when untouched, without a size; the Portuguese name is saved for the shop | test: `web_names` | spec 6 |
| A13 | «Ціна з сайту Continente, у магазині може бути інша» with a link that opens outside the app's page; gone when the price is no longer from there | test: `price_source_line`; live: `photo-web.spec.ts › size unknown, one tap, saved` | spec 5, DR1 |
| A14 | The shop's picture is only offered: both pictures side by side with one button «Взяти фото з магазину»; untouched, her snapshot is saved; after the tap the shop's one is marked as the product photo and saved; «Повернути моє фото» brings hers back; no picture → no offer | test: `shop_picture_is_offered`; live: `photo-web.spec.ts › shop photo offered, taken, given back` and `photo-web-iphone.spec.ts › shot, offer, save` | spec 7 (owner) |
| A15 | Product in the list: always searched. Without a price in the photo: only offers of the stored unit and pack, the old and new price are said. With one: that price stays, no size list and no web price on screen, only the photo offer. Nothing written before «Зберегти» | test: `existing_product_price`, `listed_with_photo_price_gets_only_the_photo`; live: `photo-web.spec.ts › product already there`, `› design shots`, iPhone run | spec 8 |
| A16 | No search for a receipt, no product, an unread photo, loose goods; a listed product with a photo price is searched (spec 8 as rewritten) | test: `when_not_to_search`, `listed_with_photo_price_gets_only_the_photo` | spec 8, 9 |
| A17 | The server requests only pages the search returned, never a search page, also not through a redirect; https and public hosts only | test: `only_returned_product_pages` | spec 7, DR5 |
| A18 | Not found, failure, time limit: one sentence and «Шукати ще раз»; the form unchanged; the repeat works | test: `search_failures`; live: `photo-web.spec.ts › not found, failure, again` | spec 10 |
| A19 | One paid search: reload, double request, request cut off, match page → new; a repeat pressed twice pays once | test: `one_paid_search`; live: `photo-web.spec.ts › reload does not search again` | spec 11 |
| A20 | A search lost by a server restart shows as failed with the repeat, and is not repeated by itself | test: `search_lost_by_restart` | spec 11 |
| A21 | Another shot during the search: the old result never lands in the new form | test: `another_shot_meanwhile` | edge |
| A22 | Result and picture leave with the snapshot: after saving, after 24 h (exactly 24 h stays) and never in a backup (existing test) | test: `result_goes_with_the_snapshot`; test: `shots_not_in_backup` | spec 11, DR6 |
| A23 | Without JavaScript a button searches and returns the form with the same choice; another applies it | test: `web_no_js`; live: `photo-web.spec.ts › without JavaScript` | spec 12 |
| A24 | The call: smart model, effort low, `web_search` with PT/Setúbal, high detail, 8000 tokens, `store: false`, task `websearch`, search fee counted; an answer without a search is a failure | test: `offers_call_shape_and_cost` | spec 13, DR2, DR3 |
| A25 | Bounds: price 0 → none, 0,01, 10 000 kept, 10 000,01 → none; pack 0 → dropped, 100 000 kept, 100 000,01 dropped; http, junk and IP links dropped; duplicates removed; links cut out of names; markup escaped | test: `offers_bounds` | Security |
| A26 | Not logged in, another origin, bad picture name, position −1, n, «x», an URL: refused or ignored, nothing is fetched or paid | test: `web_guards` | Security |
| A27 | The status is in a live region; the focus stays; no names in the log | test: `web_guards`; live: `photo-web.spec.ts › typed values survive` | DR4, Security |
| A28 | Validation error keeps the offers, the choice, and the source | test: `validation_error_keeps_the_offers` | edge |
| A29 | Pull to refresh: a list that merely arrived does not block it, chosen values do | live: `photo-web-iphone.spec.ts › refresh rules` | edge |
| A30 | A request cut off (locked phone) is asked again and shows the finished result without paying again | live: `photo-web.spec.ts › request cut off` | spec 11, edge |
| A31 | 390 and 1280 px without sideways scroll, no technical words; the main flow in iPhone WebKit | live: `photo-web.spec.ts › design shots`, `photo-web-iphone.spec.ts › shot, offer, save` | Checks |
| A32 | OPERATOR.md: what goes to OpenAI for the search, about 9 cents | test: `operator_names_the_search` | Checks |
| A34 | She took the shop's photo, then picks another size or shop: the photo follows to the new offer's picture; while it loads, or when there is none, the taken one stays shown; what is shown is always what is saved | test: `taken_photo_follows_the_offer`; live: `photo-web.spec.ts › taken photo follows the size`, iPhone run | spec 7 (owner) |
| A35 | A validation error on save keeps the taken photo, shown and saved by the next «Зберегти» | test: `validation_error_keeps_the_offers`; live: `photo-web.spec.ts › taken photo survives an error`, iPhone run | spec 7 (owner) |
| A36 | The same offer on a product already in the list, also one with her own photo: replaced only after her tap; an own photo added elsewhere meanwhile is kept | test: `existing_product_photo_offer`; live: `photo-web.spec.ts › product already there` | spec 7 (owner) |
| A37 | The picture never blocks: size, saving and the form work while it loads | test: `taken_photo_follows_the_offer`; live: `photo-web.spec.ts › taken photo follows the size` | spec 7 (owner) |
| A38 | F1: a picture address named by a product page may carry `?q=`; its search path, a redirect to a page, http and private hosts are still refused | test: `shop_picture_address_with_query` | review 1 |
| A39 | F2: another size typed and «Зберегти» pressed at once: when the found price or shop is taken away, nothing is saved, the page says so with the size list in view; when nothing is taken away, one press saves | live: `photo-web.spec.ts › another size typed, then save at once`, iPhone run | review 1 |
| A40 | F3: the server does not save a found price beside a size or row it is not for; the form comes back recomputed (new and listed product) | test: `found_price_of_another_size_is_not_saved` | review 1 |
| A41 | F4: the found name or Portuguese name is a listed product's: said with a button to it; typed values, a tag price, the taken photo and the paid result go along | test: `found_name_is_in_the_list_already`; live: `photo-web.spec.ts › found name is in the list already` | review 1 |
| A42 | F6: a deleted value stays deleted, also after a validation error, until a row is tapped | test: `deleted_value_stays_deleted`; live: `photo-web.spec.ts › deleted price stays deleted after an error`, iPhone run | review 1 |
| A43 | F7: a price from the tag shot is called a photo price on a listed product too, and stays also when it equals the stored one | test: `tag_price_on_listed_product` | review 1 |
| A33 | All earlier photo and web-find tests pass unchanged | test: `tests/photoProduct.test.ts`, `tests/webFind.test.ts`; live: `photo-product.spec.ts` | R3 |

`e2e/close-modal.spec.ts` is in the change set only for a test race that HEAD has too: the address is replaced in the dialog's `close` event, a moment after the dialog is hidden, so the test now waits for the same address.

## Checklists

- R1 → A1–A20, A34–A43. R2 → A4, A22, A25. R3 → A33. R4 n.a. — no limit on use; 90 s and 6 rows are the spec's. R5 → A13, A22, A27, A32.
- D1 n.a. — no new entity. D2 → A18–A20 (none → running → found / none / failed; repeat only from none or failed). D3 → A19. D4 → A25 (shop names through `knownStore`). D5 n.a. — only the instant of the file.
- V1 → A32. V2 → A22. V3 → A26, A27.
- S1 n.a. — no secret added. S2 → A26 (one account). S3 n.a. — untouched. S4 → A26. S5 → A26. S6 n.a. — no public route. S7 → A25, A26. S8 → A25.
- U1 → A18, A21, A22. U2 → A28, A35. U3 → A5, A27, A31. U4 → A9, A10, A13, A15, A34, A36.

## Tasks

**T1. Search call.** `src/ai/client.ts` (`WebOffersOut`, `webOffers()`, fake), `src/ai/openai.ts`. Rows A24. Tests in `tests/photoWeb.test.ts`.

**T2. Rules.** `src/domain/webOffers.ts`: `offersFrom(db, answer)`, `webFill(from, net, shot, web, choice, stored)`, `rowsOf()`, the job (`searchOffers`, `offerPicture`, kept in the snapshot's notes); `src/domain/photoProduct.ts` (notes, `typedIn` with `net`, clean-up); `src/integrations/webShop.ts` (`allow` on every hop). Rows A2–A4, A6–A12, A16, A17, A19–A22, A25.

**T3. Routes and pages.** `src/web/routes/catalog.ts` (`POST /prices/shot/web`, `POST /prices/shot/photo`, form, tag, saves), `src/web/views/webOffers.ts`, `src/web/app.ts` (limits for tests), `src/demo.ts` (test hook). Rows A13–A15, A18, A23, A26–A28, A34–A37.

**T4. Browser side, look, guide.** `public/app.js`, `public/app.css`, `DESIGN.md`, `OPERATOR.md`. Rows A1, A5, A29, A30, A32.

**T5. Browser tests and screenshots.** `e2e/photo-web.spec.ts`, `e2e/photo-web-iphone.spec.ts`, `e2e/photo-kit.ts`. Every live row. Done: `live_cmd` green, screenshots looked at.

## Task → model

| Task | Model | Why |
|---|---|---|
| T1–T5 | opus | one context, each holds decisions |

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npm run e2e",
 "is_web": true,
 "change_set": ["src/domain/webOffers.ts", "src/domain/photoProduct.ts", "src/integrations/webShop.ts", "src/ai/client.ts", "src/ai/openai.ts",
  "src/web/routes/catalog.ts", "src/web/views/webOffers.ts", "src/web/app.ts", "src/demo.ts", "public/app.js", "public/app.css", "DESIGN.md", "OPERATOR.md", "tests/**", "e2e/**", "e2e/close-modal.spec.ts"],
 "setup_cmd": "bash scripts/n22.sh npm ci",
 "timeout_s": 1800,
 "budget_usd": 12}
```
