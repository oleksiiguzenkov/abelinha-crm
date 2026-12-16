# Plan: «Сфотографувати товар»

Goal: one tap in the shop, one snapshot, and the «Новий продукт» form opens filled in; only «Зберегти» creates or changes anything.
Spec: docs/compound-v/specs/2026-12-16-photo-product.md · Stack: Node 22, TypeScript, Fastify 5, better-sqlite3, server-rendered HTML + `public/app.js` · Start: `npm run dev` (fakes: `scripts/e2e-server.sh`)

## Research

| DR# | Requirement (observable, testable) | Source | Acceptance row |
|---|---|---|---|
| DR1 | Personal data is limited to what is needed: location, device and time data in a photo are gone from the stored file and from what OpenAI receives | https://gdpr-info.eu/art-5-gdpr/ 5(1)(c) | A20–A23 |
| DR2 | Kept no longer than needed: a snapshot that was never saved is deleted by itself and is in no backup | https://gdpr-info.eu/art-5-gdpr/ 5(1)(e) | A26, A27 |
| DR3 | A shelf tag for packed food shows two prices, the pack price and the €/kg or €/L price; the form takes the pack price | https://simula.pt/noticias/preco-por-quilo-litro-etiqueta-2026/ (DL 138/90) | A8, A9 |
| DR4 | Loose goods show only the price per unit of measure: pack 1000 g at that price | same | A10 |
| DR5 | OpenAI reads PNG, JPEG, WebP only (no HEIC), ignores metadata, and may misread rotated pictures: HEIC is converted, and a photo stored rotated is sent with a hint how to turn it | https://developers.openai.com/api/docs/guides/images-vision | A5, A22 |
| DR6 | Safari converts photos to the first concrete type in `accept`; only `image/*` is used | https://bugs.webkit.org/show_bug.cgi?id=303803 | A1 |

**Open** (safe default taken)
- Card-only and quantity prices: no source on how tags must word them. Default: never filled in, said in one line (spec call 5).
- The store is rarely printed on a pack. Default: empty and named among the fields to fill, unless it is printed or the pack is a shop's own brand (Milbona is Lidl).
- Own photos saved before this change may still hold a location. They are visible only after login; not rewritten here.
- Live reading by the real model: no OpenAI key on this machine (checked), so not done.

Libraries: none added.

## Constraints

**Rules map** (new behaviour goes through these)
- Product fields: `productInput()` `src/web/routes/catalog.ts:58` (pack > 0 and ≤ 100 000, price ≤ 10 000 €, name ≤ 200, unit one of three). A value the AI gives outside those limits is left empty.
- Create: `createProduct()` `src/domain/catalog.ts:113`. Edit: `updateProduct()` `:126` (history row dated today only when price or pack changed). Own photo: `saveOwnPhoto()` `src/domain/productPhotos.ts:230` (8 MB, HEIC, sniff); metadata removal goes inside its shared preparation step.
- Shop names: `canonicalStore()` `src/domain/catalog.ts:109`, `listStores()`; the Portuguese name row `catalog.ts:524`.
- Temporary picture: `WEB_PICK` + `media/lidl-cache` `catalog.ts:442`; excluded from backups `src/jobs/maintenance.ts:73`.
- A receipt moves a product's shop to the shop of the purchase (`src/domain/receipts.ts:178`): the pre-filled edit does the same, visibly.
- AI calls: `parse()` `src/ai/openai.ts:94` (`store: false`, usage recorded, strict schema). Budget `src/ai/budget.ts`; there is no per-task breakdown on screen, so no label is needed.

**Operations map**
- Create product: takes the snapshot, then removes it. Edit product: may take it when the product has no own photo. Delete between steps: the match page and `/prices/:id` answer by current state (A15).
- «Знайти в інтернеті», Lidl pick, recipe «Новий продукт»: unchanged. The Lidl picture cache's 400-file trim must not delete a waiting snapshot.
- Daily retention `maintenance.ts:21`: also deletes waiting pictures older than 24 h. Backup: unchanged exclusion. Export/erase concern clients: no link.

**Between the steps** shot → form → save: the snapshot may be cleaned up, the matched product deleted or given an own photo, the form sent twice. The save re-checks each.

**Guards map** (nearest sibling `/prices/web-find`, `/prices/:id/photo/upload`): session and CSRF by the global hook `src/web/app.ts:84`; size by `readUpload()` `src/web/upload.ts`; sniffing; `no-store`; `nosniff` on the picture. The new routes are plain routes in the same app, so they get the same.

**Existing users could lose**: the second press «Завантажити фото» on the product card goes away by decision 7, so four steps in `e2e/photos.spec.ts` drop that click (assertions unchanged). Drag and drop onto the card stays.

## Acceptance

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| A1 | «Ціни» and «Новий продукт» show «Сфотографувати товар» (the page's only primary action on «Ціни») opening the rear camera, and a quiet «Обрати з галереї» without the camera; `accept="image/*"` | test: `shot_buttons_on_prices_and_new`; live: `photo-product.spec.ts › camera and gallery` | spec 1, DR6 |
| A2 | After the shot, with no second press: «Читаю упаковку…» is visible, then the form opens with name, unit, pack, price, shop and the snapshot | live: `photo-product.spec.ts › one shot fills the form and saves` | spec 2 |
| A3 | Nothing is written before «Зберегти»: products, prices and names are unchanged after a shot | test: `shot_creates_nothing_until_save` | spec Intent |
| A4 | Saving stores the product, price dated today, price history, own photo, and the Portuguese name for that shop; the snapshot file is gone | test: `shot_saved_as_product` | spec 2, lifecycle |
| A5 | HEIC is converted before OpenAI and storage; the AI receives `image/jpeg` | test: `shot_heic_converted` | spec 9, DR5 |
| A6 | Unread fields are empty and named in words; a pack without a price has an empty price | test: `unread_fields_stay_empty_and_named` | spec 3 |
| A7 | Bounds: price 0 → empty, 0,01 → kept, 10 000,00 → kept, 10 000,01 → empty; pack 0 → empty, 100 000 → kept, 100 000,01 → empty; pack with unknown unit → empty; name over 120 is cut, control characters removed | test: `reading_bounds` | spec security |
| A8 | Pack price, not €/kg: a tag with 2,59 and 10,36/kg on 250 g gives 2,59 | test: `pack_price_not_unit_price` | spec 5, DR3 |
| A9 | When the AI gives the €/kg value as the pack price, or the two contradict each other beyond any discount, the price stays empty | test: `pack_price_not_unit_price` | spec 5 |
| A10 | Loose goods: 1000 g at the €/kg price | test: `loose_goods_per_kilo` | spec 5, DR4 |
| A11 | Card or quantity price: the regular price is filled and one line says the cheaper one; with no regular price the field is empty and the line says why | test: `card_price_never_silent` | spec 5 |
| A12 | «Сфотографувати цінник» appears only while the price is empty; the second shot fills only empty fields, never the photo or typed values | test: `tag_fills_only_empty`; live: `photo-product.spec.ts › price tag second shot` | spec 4 |
| A13 | A tag for another pack or unit does not fill the price and says so | test: `tag_other_pack_refused` | spec 4 |
| A14 | A clear match shows «Схоже, це вже є: …» with two choices; opening it shows the new price (and shop) in the form, unsaved; «Додати як новий» gives the filled new form; nothing is merged silently | test: `match_offers_choice`; live: `photo-product.spec.ts › already there` | spec 6 |
| A15 | Match deleted meanwhile → treated as new; an id the AI invented → no match; a match in another unit fills no price | test: `match_rechecked` | spec 6, U4 |
| A16 | Saving the opened existing product writes the price dated today and the snapshot as photo when it had no own photo; an own photo (also one added meanwhile) is never replaced; the owner can untick the photo | test: `match_saved_price_and_photo` | spec 6 |
| A17 | Product card «Фото»: «Сфотографувати» and «Обрати з галереї» save at once; unsaved edits in the form beside it are kept | live: `photo-product.spec.ts › product card saves at once`; test: `own_photo_json` | spec 7 |
| A18 | AI failure, time limit, not a product: the form still opens with the snapshot and a plain sentence, and typing by hand saves it with the photo | test: `ai_failure_keeps_the_shot`, `ai_time_limit` | spec 8 |
| A19 | Upload failed (no network, 5xx): the shot stays with «Спробувати ще раз», which sends the same shot again | live: `photo-product.spec.ts › offline then retry` | spec 8 |
| A20 | JPEG: GPS, camera, time, XMP, comments, embedded second pictures and bytes after the end are absent from the stored photo and from the AI's input; the picture data is byte-identical | test: `jpeg_metadata_removed` | spec 10, DR1 |
| A21 | PNG text/EXIF/time chunks and WebP EXIF/XMP are removed; the pictures stay valid | test: `png_webp_metadata_removed` | spec 10 |
| A22 | Orientation stays right: a JPEG with orientation 6 keeps only that tag, and a browser shows it upright; the AI is told how to turn it | test: `orientation_kept`; live: `photo-product.spec.ts › rotated photo stays upright` | spec 10, DR5 |
| A23 | Every own-photo path strips: product card, web-find pick, snapshot | test: `every_own_photo_is_stripped` | spec 10 |
| A24 | Not an image 415, over 8 MB 413 (8 MB exactly accepted), broken image 400, each a plain sentence, no AI call, nothing left in the folder | test: `shot_refusals` | spec security |
| A25 | Not logged in, another origin, a bad picture name: refused; GET on the new POST routes is 404/405 | test: `shot_guards` | spec security |
| A26 | A snapshot waiting exactly 24 h stays, older goes; the Lidl cache trim never takes one | test: `waiting_shots_cleaned` | lifecycle, DR2 |
| A27 | Snapshots are not in the backup | test: `shots_not_in_backup` | lifecycle, DR2 |
| A28 | The same form saved twice gives one product; an edited second save shows the existing product with the edits unsaved; an old link opens the saved product; a cleaned-up one says so | test: `save_twice_one_product` | edge cases, D3 |
| A29 | Double tap uploads once; a cancelled camera changes nothing | live: `photo-product.spec.ts › double choice, one upload` | edge cases |
| A30 | A receipt photo: says so, links to «Завантажити чек» | test: `receipt_photo_links` | edge cases |
| A31 | Several products: the most prominent one, and the page says so | test: `several_products_said` | edge cases |
| A32 | Without JavaScript the same form posts and lands on the filled form; the tag shot keeps typed values, also after an error | test: `no_js_flow`; live: `photo-product.spec.ts › without JavaScript` | edge cases |
| A33 | One AI call per shot, recorded as `photo` in the budget; `store: false`; the prompt treats text in the photo as data; an instruction in a field is shown as escaped text only | test: `photo_call_shape_and_cost` | lifecycle, security |
| A34 | No names, file names or texts in the log | test: `nothing_private_in_log` | spec security |
| A35 | Typed values on «Новий продукт» survive a shot taken afterwards | test: `typed_values_win`; live: `photo-product.spec.ts › typed values survive` | spec Intent |
| A36 | A 4000 px photo is uploaded at most 2048 px wide or high; when the browser cannot read it the original is sent | live: `photo-product.spec.ts › large photo is shrunk` | spec 9 |
| A37 | 390 px and 1280 px without sideways scroll; iPhone WebKit runs the main flow; no technical words on screen | live: `photo-product.spec.ts › design shots`, `photo-product-iphone.spec.ts` | Checks |
| A38 | A validation error on save keeps the snapshot and every value | test: `validation_error_keeps_the_shot` | U2 |
| A39 | OPERATOR.md names shop photos among what OpenAI receives | test: `operator_names_shop_photos` | Jurisdiction |

## Checklists

- R1 → A1–A19. R2 → A7, A24, A26. R3 → A4, A16, A23, A26 and the unchanged suites. R4 n.a. — no new limit on use; the 40 s AI limit and 24 h wait are the builder's calls and lose nothing typed. R5 → A20, A26, A39; the only user is the owner.
- D1 n.a. — no new entity; product operations unchanged. D2 → A28 (waiting → saved / expired). D3 → A28, A29. D4 → A14, A15 (match by id, names compared normalised). D5 → A4 (date today, Lisbon, existing function), A26 (instants).
- V1 → A20, A39. V2 → A26, A27. V3 → A25, A34 (no text in URLs: only a server-made picture name).
- S1 n.a. — no secret added. S2 → A25 (one account). S3 n.a. — sessions untouched. S4 → A25. S5 → A25. S6 n.a. — no login or public route. S7 → A7, A24. S8 → A33.
- U1 → A28. U2 → A38, A24. U3 → A1, A37. U4 → A14–A16, A28.

## Tasks

**T1. Metadata removal.** `src/lib/imageMeta.ts` (`stripMetadata(bytes): { bytes, orientation }`, throws `ImageError` for a broken file), `src/domain/productPhotos.ts` (`preparePhoto(upload)` used by `saveOwnPhoto`). Rows A20–A23. Tests in `tests/imageMeta.test.ts`. Done: those tests and `tests/photos.test.ts` pass.

**T2. Reading the photo.** `src/ai/client.ts` (`ProductPhotoOut`, `productPhoto(...)`, fake), `src/ai/openai.ts` (prompt, call), `src/ai/budget.ts` (task `photo`), `src/domain/photoProduct.ts` (`readingFrom`, `fillForm`, match, waiting files). Rows A6–A11, A13, A15, A31, A33. Tests in `tests/photoProduct.test.ts`.

**T3. Routes and pages.** `src/web/routes/catalog.ts` (`POST /prices/shot`, `POST /prices/tag`, `GET /prices/new?shot=`, `GET /prices/:id?shot=`, both saves), `src/web/ui.ts` (`photoShot()`), `src/web/upload.ts` (fields kept on error), `src/web/app.ts` (time limit for tests), `src/web/views/common.ts`, `src/jobs/maintenance.ts`, `src/demo.ts` (test hook for the fake's next answer). Rows A1, A3–A5, A12, A14–A18, A24–A28, A30, A32, A34, A35, A38.

**T4. Browser side and look.** `public/app.js`, `public/app.css`, `DESIGN.md` (`photoShot()`). Rows A2, A12, A17, A19, A29, A35, A36.

**T5. Browser tests, screenshots, guide.** `e2e/photo-product.spec.ts`, `e2e/photo-product-iphone.spec.ts`, `e2e/photos.spec.ts` (four clicks), `OPERATOR.md`. Rows A37, A39 and every live row. Done: `live_cmd` green, screenshots looked at.

## Task → model

| Task | Model | Why |
|---|---|---|
| T1–T5 | opus | one context, each holds decisions (formats, price rules, copy) |

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npm run e2e",
 "is_web": true,
 "change_set": ["src/lib/imageMeta.ts", "src/domain/productPhotos.ts", "src/domain/photoProduct.ts", "src/ai/client.ts", "src/ai/openai.ts", "src/ai/budget.ts",
  "src/web/routes/catalog.ts", "src/web/ui.ts", "src/web/upload.ts", "src/web/app.ts", "src/web/views/common.ts", "src/jobs/maintenance.ts", "src/demo.ts",
  "public/app.js", "public/app.css", "DESIGN.md", "OPERATOR.md", "tests/**", "e2e/**"],
 "setup_cmd": "bash scripts/n22.sh npm ci",
 "timeout_s": 1800,
 "budget_usd": 12}
```
