# Plan: OpenAI instead of Anthropic · Lidl product photos from lidl.pt · slices priced by weight

Goal: every AI call goes to OpenAI with one key, Lidl products show real lidl.pt photos stored locally, and slice sales are priced only by weight.
Spec: `docs/compound-v/specs/2026-12-11-openai-lidl-photos-slices.md` (builds on `docs/compound-v/specs/2026-12-11-abelinha-crm.md`).
Stack: Node 22, TypeScript (tsx), Fastify 5 server-rendered views, better-sqlite3, zod 4. Web process `src/main.ts`, worker `src/worker.ts`; fakes mode (`NODE_ENV=test ABELINHA_FAKES=1`) runs the worker loop in-process and is what `live_cmd` starts (`scripts/e2e-server.sh`).

## Research

### Domain requirements

| DR# | Requirement (observable, testable) | Source (opened 2026-12-11) | Acceptance row |
|---|---|---|---|
| DR1 | OpenAI API data is not used for training by default; abuse-monitoring logs are kept up to 30 days; `/v1/responses` keeps application state ≥ 30 days unless `store` is false; `/v1/audio/transcriptions` keeps none. The app sends `store: false`, and OPERATOR.md names OpenAI as processor with this retention. | https://developers.openai.com/api/docs/guides/your-data | A2, A15 |
| DR2 | Structured outputs: Responses API `text.format = {type:"json_schema", name, schema, strict:true}`; every property listed in `required`, `additionalProperties:false` on every object, nullable as a type union; a `refusal` content item and `status:"incomplete"` (`max_output_tokens`) must be treated as errors. | https://developers.openai.com/api/docs/guides/structured-outputs | A2, A3, A5 |
| DR3 | PDF input: `input_file` with `filename` and `file_data` (base64 data URL), each file and the whole request < 50 MB; images as `input_image` with `image_url` data URL (Responses API reference). | https://developers.openai.com/api/docs/guides/pdf-files · https://developers.openai.com/api/reference/resources/responses/methods/create | A4 |
| DR4 | Transcription: `POST /v1/audio/transcriptions`; `gpt-transcribe` is the recommended model; `whisper-1`, `gpt-4o-transcribe`, `gpt-4o-mini-transcribe` are deprecated and shut down 2027-02-26; files ≤ 25 MB in flac/mp3/mp4/mpeg/mpga/m4a/ogg/wav/webm; `gpt-transcribe` takes `languages[]` instead of `language`; `usage` is either `{type:"tokens"}` or `{type:"duration", seconds}`. | https://developers.openai.com/api/docs/guides/speech-to-text · https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create | A9 |
| DR5 | Prices (USD per 1 M tokens, input / cached input / output): gpt-6-luna 0.10 / 0.01 / 0.50; gpt-6.2-sol 2.00 / 0.10 / 10.00; gpt-6.1-terra 1.00 / 0.05 / 5.00; gpt-6.2-astra 8.00 / 0.40 / 40.00; gpt-5.4-mini 0.75 / 0.075 / 4.50; gpt-5.4-nano 0.20 / 0.02 / 1.25; gpt-transcribe 0.0045 USD/min. Models page: GPT-6 Luna for "cost-sensitive, high-volume", GPT-6.2 Sol to "balance intelligence and cost"; both take text and image. | https://developers.openai.com/api/docs/pricing · https://developers.openai.com/api/docs/models | A6, A7 |
| DR6 | lidl.pt robots.txt disallows `/q/search?id=*` only; `/q/search?q=` and `/assets/` are allowed, no crawl-delay. Search is the HTML page `https://www.lidl.pt/q/search?q=<words>` whose product tiles carry `data-grid-data` JSON (`fullTitle`, `canonicalUrl`, `image`, `price.packaging.text`); the JSON API `/q/api/search` answers 401 to anonymous clients. Images are `https://www.lidl.pt/assets/<id>.png` (image/png, ~45 KB). | https://www.lidl.pt/robots.txt · live probe below | A20, A26 |
| DR7 | ECB reference rate 11 Dec 2026: 1 EUR = 1.0820 USD → default `usdToEur` 0.92 (editable). | https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/eurofxref-graph-usd.en.html | A6, A10 |
| DR8 | GDPR Art. 13(1)(e),(f): the notice names the recipients (processors) and third-country transfers: the PT/EN privacy notice and the processing record say OpenAI (USA, DPA with SCCs) instead of Anthropic and Groq. | https://gdpr-info.eu/art-13-gdpr/ | A15 |

### Real-world check: live lidl.pt probe (2026-12-11)
Seven requests in total, each ≥ several seconds apart, User-Agent `Mozilla/5.0 (compatible; AbelinhaCRM/1.0)`, no cookies, no personal data:
- `GET /q/api/search?...q=manteiga sem sal 250g` → **401** (JSON API closed; not used).
- `GET /q/search?q=manteiga` → 200, 5 tiles: **NOVA AÇORES Manteiga** `/p/nova-acores-manteiga/p11511975` image `…/assets/gcp39818e1253c74b4782fd063cbd3cd2bb.png`; MIMOSA Manteiga Magra (Emb. 250 g); Matinal Manteiga Magra; plus 2 unrelated (batata, queijo).
- `GET /q/search?q=farinha t65` → 200, 5 tiles: **BRANCA DE NEVE Farinha Fina com Fermento** (plausible flour, not T65 — T65 is not in the online range), plus unrelated (açúcar, manteiga, queijo).
- `GET /q/search?q=ovos` → 200, 41 tiles: **Ovos Classe M/L** `/p/ovos-classe-m-l/p11523261` (Emb. 24 unid.) first.
- `GET /q/search?q=zzqxvkw` → 200 with 5 filler tiles: lidl.pt never answers "nothing", so a match needs the head word (A22).
- `GET /assets/gcp39818e…png` → 200 image/png 44 699 bytes.
Result: plausible matches with images for all 3 items (butter exact, eggs exact, flour = a flour, not T65). The online range is the current offer, not the full shop range, so many staples will get no photo; the owner can pick a candidate or upload her own. The recorded pages, trimmed to their product tiles, are the test fixtures `tests/fixtures/lidl/*.html`.

Re-run after the build with the shipped code (`scripts/lidl-probe.ts`, 3 requests at 1/s, 2026-12-11): «MANTEIGA S/SAL 250G» → «manteiga sem sal» → NOVA AÇORES Manteiga (`…/assets/gcp39818e…png`); «FARINHA T65 1KG» → «farinha t65» → BRANCA DE NEVE Farinha Fina com Fermento (`…/assets/gcp39e8687b…png`); «OVOS L 10UN» → «ovos» → Ovos Classe M/L (`…/assets/gcp156f646d…png`). **3/3 matched (A38).**

### Open owner facts (safe default assumed)
- **O1** lidl.pt lists only part of the Lidl range online: products not listed get no photo; negative results are cached 7 days; owner can upload a photo. *(changes what gets built: candidate list + own upload are the fallback, not an afterthought)*
- **O2** OpenAI project and key: the owner creates them; standard (global) endpoint, no EU data-residency (+10 % price). `OPENAI_BASE_URL` override is supported.
- **O3** A slice sale's €/kg is the cake's €/kg at the moment the sale is created; it is not edited per sale (owner: "Цена только за вес"). *(changes what gets built: no price field at all on slice forms)*
- **O4** USD→EUR rate 0.92 by default, editable in Settings.
- **O5** The exact host of Lidl Plus receipt images is not documented. Safe default: only Lidl's own domains (`lidl.com`, `lidlplus.com`, `lidl.net`, `lidl.pt`, `lidl.de`, and their subdomains) that resolve to public addresses. Any other Lidl Plus image link is dropped, and the product falls back to the lidl.pt search.
- **O6** «recipe images» (spec §4): the app has no recipe-image upload; the only image uploads are receipts and product photos, and both convert HEIC.

### Library verdicts
- No new dependency. OpenAI is called with `fetch` against the documented REST shapes (DR2–DR4); this avoids an SDK version guess and keeps the fake-fetch tests exact. JSON Schema comes from zod 4's `z.toJSONSchema` (zod `^4.6.7` already in `package.json:34`), post-processed to the strict subset.
- `@anthropic-ai/sdk` (`package.json:19`) is removed: its only importer is `src/ai/client.ts:2-3`.
- **HEIC (spec §4, review round 1):** `heic-convert` 2.1.0 (ISC; npm registry checked 2026-12-11, last publish 2023-11-30, stable API `convert({buffer, format:'JPEG', quality})`) → `heic-decode` 2.1.0 (ISC, 2025-07) → `libheif-js` 1.23.7 (LGPL-3.0, published 2026-12-07, actively maintained). It is pure JS/WebAssembly with no install script, so `npm ci --omit=dev` on `node:22-bookworm-slim` (Dockerfile:2-6) needs no native build. LGPL is fine here: an unmodified library used as a dependency in a private service. `sharp` was rejected because its prebuilt libvips does not decode HEVC-HEIC. Types: `@types/heic-convert` 2.1.1 (dev). OpenAI image input takes PNG/JPEG/WebP/GIF, not HEIC (DR3 source), so conversion happens before storage and before the AI. A decompression bomb is refused by the declared `ispe` size (≤ 50 MP) before decoding.

## Constraints

Rules map (each rule, its one enforcing place; new code calls it):
- Slice size ∈ {150, 200, 250}: `src/domain/bakes.ts:13`, checked at `:114`, `:166`, `:200`. Slices per line 1..100: `:132`, `:149`. Bake weight 1 g..50 kg: `:98-101`.
- Slice line price: `src/domain/orders.ts:126-131` (`lineQuote`) — the only place a slice line total is computed; analytics (`src/domain/analytics.ts:40`) and the bake page read it.
- Unsold value: `src/domain/bakes.ts:85` (`bakeSummary`).
- Price apply and photo fill from receipts: `src/domain/receipts.ts:133-168` (`applyReceipt`, photo fill `:152`, new product `:158`). Lidl Plus goes through it (`src/integrations/lidlPlus.ts:57-58`).
- Settings validation: `src/domain/settings.ts:80` (`saveSettings` → zod schema `:8`); unknown stored keys are ignored at `:76`.
- AI budget thresholds (80 % / 100 %, warn only): `src/ai/budget.ts:46-54`; cost from `PRICES` `:9`.
- Prefilter keeps private chats from the AI: `src/domain/prefilter.ts` via `src/pipeline.ts:11-24` (unchanged; existing tests stay green).
- Media containment and `no-store`: `src/web/routes/core.ts:318-328`.
- Config fails closed: `src/config.ts:32-38` (`need`), fakes only in test `:43`.

Operations map (every operation on what changes):
- Products: create `src/domain/catalog.ts:93`, edit route `src/web/routes/catalog.ts:158`, delete `:164` (must delete the photo file), receipt apply `receipts.ts:152,158`, Lidl Plus sync `lidlPlus.ts:57`, prices list `catalog.ts:118`, shopping list `src/domain/shopping.ts:36,52` + view `catalog.ts:253`, backup walks `dataDir` incl. media `src/jobs/maintenance.ts:59` (product photos are not personal data).
- Slice bakes: create `bakes.ts:105`, add buyer `:128`, change slices `:144`, edit `:158`, merge `:216`, unmerge `:236`, weigh-in `:257`, summary `:59`, AI slice proposal → `addSliceLine`, announcement `src/domain/reply.ts:63-67`, analytics `analytics.ts:40`, migration of existing rows (new migration 6).
- AI: real client built at `src/main.ts:24` and `src/worker.ts:32`; fake usage model name `src/ai/client.ts:167`; settings defaults `settings.ts:69-70` (stored `claude-*` values must be replaced by migration 6).
- Multi-step flow «Це не той товар» (list → choose): between the steps a new search may replace the candidates or the product may be deleted; the choose step re-reads the stored candidates inside its transaction and accepts only a URL in that list (else 400, nothing changes), missing product → 404.

Guards map (nearest sibling `POST /prices/:id`, `POST /receipts` upload): session auth + same-origin CSRF hook `src/web/app.ts:68-85`; `Cache-Control: no-store` `:73`; numeric id `idParam` `:148`; multipart limits `:57` (1 file, 31 MB); file type by magic bytes `sniff` `catalog.ts:185-187`; media served only with session and `no-store` `core.ts:326`. Every new route inherits the hook; the upload adds the sniff and an 8 MB cap.

Other MUSTs:
- Outbound lidl.pt traffic: ≤ 1 request/s across both processes (shared slot in SQLite `kv`), generic UA, no cookies, query = product words only (spec §2, DR6).
- Image download: https only, host `lidl.pt` or `*.lidl.pt` for site images (any https host for Lidl Plus `imageUrl`), no redirects, ≤ 5 MB, PNG/JPEG/WebP by magic bytes.
- Product photos render only from local `/media/…`; an external URL (legacy, Lidl Plus) shows the placeholder until the worker localises it (spec: no hotlinking).
- Tests that asserted the editable slice price (`tests/bakes.test.ts:40-66` `slice_price_default_and_lines`, `tests/web.test.ts:67-70`) are rewritten to the weight rule: request 3 removes that behaviour. No other existing test is loosened.
- Money stays integer cents: a slice line total is `round(N × slice_g × €/kg-cents / 1000)` — rounded once to the cent on the line total, never to 0,50 € and never per slice.

## Acceptance

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| A1 | The app refuses to start without `OPENAI_API_KEY` or with a placeholder/short one; it starts without `ANTHROPIC_API_KEY` and `STT_API_KEY` | test: `config.test.ts › openai_key_required_anthropic_not` | spec §1, S1 |
| A2 | Each AI task posts to `/v1/responses` with `Authorization: Bearer <OPENAI_API_KEY>`, `store:false`, strict `json_schema`; agreement uses the fast model, reply/translate/receipt/import/announce the smart model; output is zod-validated | test: `openai.test.ts › responses_request_shape_per_task` | spec §1, DR1, DR2 |
| A3 | Every schema sent has `additionalProperties:false` and all properties required on every object; nullable fields are a union with null | test: `openai.test.ts › strict_schema_all_required` | DR2 |
| A4 | An image receipt is sent as `input_image` data URL, a PDF as `input_file` with filename + base64 data URL, an e-mail as `input_text` | test: `openai.test.ts › receipt_parts_image_pdf_text` | DR3 |
| A5 | A refusal, an `incomplete` response, invalid JSON, a schema mismatch or HTTP 4xx/5xx throw an `ai_*` error and store no draft; usage is still recorded when the response reports it | test: `openai.test.ts › refusal_and_incomplete_throw` | DR2 |
| A6 | Cost = (uncached in × in-price + cached × cached-price + out × out-price) / 1e6 × usdToEur; 1 M in + 1 M out on gpt-6-luna at 0.92 = 0,552 € | test: `budget.test.ts › openai_prices_and_rate` | DR5, DR7 |
| A7 | A model missing from the price table is charged at the highest known rate, never 0 | test: `budget.test.ts › unknown_model_priced_conservatively` | spec §1 budget |
| A8 | The 15 € budget still warns at 80 % and 100 % and never stops a call | test: existing `budget.test.ts` suite stays green | spec §1 |
| A9 | Voice: POST `/audio/transcriptions` at `STT_BASE_URL` (default `https://api.openai.com/v1`) with model `gpt-transcribe`, `languages[]` for gpt-transcribe and `language` for other models, the OpenAI key; cost = seconds/60 × sttUsdPerMin × usdToEur with seconds from `usage.seconds`, else `duration`, else a size estimate | test: `openai.test.ts › transcribe_openai_request_and_cost` | DR4, spec §1 |
| A10 | Settings shows «Модель швидка», «Модель розумна» and «Курс USD→EUR»; a saved model is used by the next call without restart; an empty model or rate ≤ 0 is refused with a field error and nothing saved | test: `web.test.ts › settings_models_editable`, `openai.test.ts › model_from_settings_next_call` | spec §1, D1 |
| A11 | Migration 6 replaces stored `claude-*` model settings with the OpenAI defaults (gpt-6-luna / gpt-6.2-sol) and keeps any other stored model | test: `db.test.ts › migration6_resets_claude_models` | spec §1, R3 |
| A12 | Fakes mode keeps working and stays refused outside `NODE_ENV=test` | test: existing `config.test.ts` + `live_cmd` | spec §1 |
| A13 | Private (prefiltered) chats are still never sent to the AI | test: existing `prefilter.test.ts` suite stays green | spec §1 |
| A14 | `@anthropic-ai/sdk` is gone from `package.json`, the lockfile and every import | test: `docs.test.ts › no_anthropic_dependency` | spec §1 |
| A15 | README env table lists `OPENAI_API_KEY` (required) and no Anthropic/Groq key; OPERATOR.md and both privacy notices name OpenAI (USA, DPA + SCCs), `store:false`, no training, up to 30 days abuse logs | test: `docs.test.ts › docs_name_openai_processor` | DR1, DR8 |
| A20 | From a recorded lidl.pt search page the parser returns up to 6 candidates with title, absolute `https://www.lidl.pt/p/…` URL, `https://www.lidl.pt/assets/…` image and packaging text; a page without `id="search-results"` is reported as `layout` | test: `lidlSite.test.ts › parse_search_fixture` | DR6 |
| A21 | Query from a receipt name: «MANTEIGA S/SAL 250G» → «manteiga sem sal», «FARINHA T65 1KG» → «farinha t65», «OVOS L 10UN» → «ovos» | test: `lidlSite.test.ts › query_from_receipt_name` | spec §2 |
| A22 | The best match must contain the head word: manteiga → «NOVA AÇORES Manteiga», ovos → «Ovos Classe M/L», a filler page (batata, queijo) → no match | test: `lidlSite.test.ts › best_match_head_word` | spec §2, probe |
| A23 | A match stores lidl URL + title, downloads the image once into `media/products/`, sets `photo_url` to `/media/products/…`; a second pass makes no lidl.pt request | test: `photos.test.ts › photo_downloaded_once` | spec §2 |
| A24 | Downloads refuse non-https, a site image off `*.lidl.pt`, redirects, > 5 MB, and bytes that are not PNG/JPEG/WebP; the product keeps its photo | test: `photos.test.ts › image_download_guards` | spec §2 |
| A25 | lidl.pt requests are ≥ 1000 ms apart across processes: a request 999 ms after the last waits 1 ms, at exactly 1000 ms it goes at once | test: `lidlSite.test.ts › throttle_one_per_second` | spec §2 |
| A26 | Each lidl.pt request is `GET https://www.lidl.pt/q/search?q=<product words>` with the generic UA, no cookie, no other parameter | test: `lidlSite.test.ts › polite_request_no_personal_data` | spec §2, DR6, V3 |
| A27 | Negative cache: no match → not searched again before 7 days: at 7 d − 1 s skipped, at exactly 7 d and 7 d + 1 s searched again | test: `photos.test.ts › negative_cache_7_days` | spec §2, R2 |
| A28 | After a receipt is applied, the next worker pass matches Lidl products (store Lidl or a Lidl receipt name) without photo, at most 3 per pass; non-Lidl products are not searched automatically | test: `photos.test.ts › worker_matches_after_apply` | spec §2 |
| A29 | «Знайти фото на lidl.pt» on any product searches now, shows the match and photo, and clears «Без фото» | test: `web.test.ts › find_photo_button`; live: `photos.spec.ts › find, wrong item, no photo, own photo` | spec §2 |
| A30 | «Це не той товар» lists up to 6 candidates; choosing one sets photo, URL and title; a URL not in the stored list → 400, nothing changes; a deleted product → 404 | test: `web.test.ts › choose_candidate_only_from_list` | spec §2, U4 |
| A31 | «Без фото» removes the photo and its file and keeps it off: the worker never adds one again until «Знайти фото» is pressed | test: `photos.test.ts › no_photo_sticks` | spec §2 |
| A32 | An own photo (JPG/PNG/WebP ≤ 8 MB) always wins: worker, «Знайти фото» and a candidate choice update only the Lidl match, never the shown photo; a non-image → 415, 8 MB + 1 byte → 413, both with a field error and nothing changed; exactly 8 MB is accepted | test: `web.test.ts › own_photo_wins_and_upload_limits` | spec §2, S7 |
| A33 | A Lidl Plus `imageUrl` still fills only an empty photo, and the worker downloads it so the page shows `/media/products/…` | test: `photos.test.ts › lidlplus_image_localized` + existing `receipts.test.ts › lidl_sync_uses_apply` | spec §2 |
| A34 | lidl.pt 403/5xx/timeout/changed layout: product photo unchanged, lidl.pt work paused 6 h, quiet notice «lidl.pt не відповідає» in Підключення; receipt apply and pages work | test: `photos.test.ts › site_failure_quiet_notice`, `web.test.ts › connections_shows_lidl_site_notice` | spec §2 |
| A35 | Product thumbnails on Prices, product page and Shopping render only local `/media/` photos; an external URL renders the placeholder | test: `web.test.ts › no_hotlinked_product_photos` | spec §2 |
| A36 | The shopping list and the prices list show the product photo, on phone width too | live: `photos.spec.ts › photo on prices and shopping` | spec §2 |
| A37 | Deleting a product deletes its photo file | test: `photos.test.ts › delete_product_removes_photo` | D1 |
| A38 | Real lidl.pt finds plausible matches with images for «MANTEIGA S/SAL 250G», «FARINHA T65 1KG», «OVOS L 10UN» | probe: `scripts/lidl-probe.ts` run once, result in §Research | spec §2 acceptance |
| A40 | A slice line total = N × slice g / 1000 × €/kg, rounded once to the cent: 2 × 200 g at 35,00 €/kg = 14,00 €; 3 × 150 g at 36,67 €/kg = 16,50 €; 1 × 250 g at 33,33 €/kg = 8,33 € | test: `bakes.test.ts › slice_line_priced_by_weight` | request 3 |
| A41 | The create and edit slice-sale forms have no «Ціна шматочка» field; a posted `slicePrice` changes nothing | test: `web.test.ts › slice_forms_no_price_field`; live: `bakes.spec.ts › slice sale priced by weight` | request 3 |
| A42 | A slice sale takes the cake's €/kg at creation; a later cake price change does not change it | test: `bakes.test.ts › slice_sale_keeps_kg_price` | O3 |
| A43 | After weighing, every slice line total is unchanged | test: `bakes.test.ts › weigh_in_keeps_slice_totals` | spec §3 |
| A44 | Changing slice size or a buyer's count re-prices open lines by weight (N × new g) | test: `bakes.test.ts › slice_size_change_reprices_by_weight` | spec §3 |
| A45 | Unsold value = free slices × slice g / 1000 × €/kg, on the bake page and in analytics | test: `bakes.test.ts › unsold_valued_by_weight` | spec §3 |
| A46 | The announcement input carries €/kg and slice weight; the text says «200 г — 7,00 €» and «35,00 €/кг», no separate slice price | test: `bakes.test.ts › announce_states_kg_price` | spec §3 |
| A47 | Migration 6: an existing slice bake gets €/kg = round(old slice price × 1000 / slice g); its slice lines get the per-kg unit price; 700 at 200 g stays 14,00 € for 2 slices; the old column is gone | test: `db.test.ts › migration6_slices_to_kg` | spec §3, R3 |
| A48 | Merging orders into a slice sale sets the bake €/kg to the cake's €/kg | test: `bakes.test.ts › merge_slices_uses_kg_price` | R3 |
| A49 | An accepted AI slice request becomes a line priced by weight | test: `bakes.test.ts › slice_proposal_priced_by_weight` | R3 |
| A50 | New photo routes need a session (401 without), are refused cross-origin (403), and answer 404 for an unknown product; GET never changes state | test: `web.test.ts › photo_routes_guarded` | S2, S4, S5 |
| A51 | Product page, slice-sale forms and Settings pass the screenshot check at 1280 × 800 and 390 × 844 without layout regressions | live: `photos.spec.ts › design shots` | design |
| A60 | Review F1: a photo or receipt upload with a malformed multipart body (no boundary, garbage, cut off) answers 400 with a field error on `photo` / `file`, never 500; nothing is saved | test: `web.test.ts › malformed_multipart_is_a_field_error` | review F1, S7 |
| A61 | Review F2: a lidl.pt tile with null JSON, a non-string title/URL/image or a non-string packaging text is skipped; the other tiles still match and «Знайти фото» answers 303, never 500 | test: `lidlSite.test.ts › malformed_tiles_skipped`, `web.test.ts › malformed_lidl_tile_no_500` | review F2 |
| A62 | Review F3: migration 6 keeps every past slice line total exactly (20 × 150 g at 3,50 € = 70,00 €; 100 × 150 g at 1,01 € = 101,00 €; 3 × 200 g at 3,33 €), whether open, closed or cancelled; closed totals are untouched; a new line on a migrated sale costs the old slice price | test: `db.test.ts › migration6_keeps_past_slice_totals`, `migration6_slices_to_kg` | review F3, D1 |
| A63 | Review F4: image downloads are streamed and cut off just past 5 MB even without Content-Length; lidl.pt images only under `/assets/`; Lidl Plus images only from Lidl domains, never an IP literal or a host resolving to a private/loopback/link-local address | test: `lidlSite.test.ts › image_download_guards`, `photos.test.ts › lidlplus_image_localized` | review F4, S |
| A64 | Review F5: in production an `OPENAI_API_KEY`/`STT_API_KEY` that is a template after `sk-` (xxxx, your, replace, key-here, zeros, `<…>`) is refused at start; test/dev keys still work | test: `config.test.ts › placeholder_openai_key_refused_in_production` | review F5, S |
| A65 | Spec §4: a HEIC/HEIF photo (by magic bytes, not AVIF/MP4) uploaded as a receipt or product photo is converted to JPEG before it is stored and before OpenAI sees it (`image/jpeg`); the real fixture converts at its true 64 × 48 size | test: `heic.test.ts › heic_detected_by_magic_bytes`, `heic_converts_to_jpeg`, `web.test.ts › heic_uploads_become_jpeg`; live: `photos.spec.ts › heic photo from an iPhone` | spec §4 |
| A66 | Spec §4: a broken, truncated or oversized (> 50 MP declared) HEIC gives a field error (400), never a 500, saves nothing and never reaches the AI | test: `heic.test.ts › broken_heic_is_an_error_not_a_crash`, `web.test.ts › heic_uploads_become_jpeg` | spec §4 |

## Checklists

- **R1** applies → each request rule is a row: OpenAI key A1–A2, Lidl photos A23–A36, weight-only slices A40–A46.
- **R2** applies → A25 (999 / 1000 ms), A27 (7 d − 1 s / exact / + 1 s, "≥ 7 days" re-searches), A32 (8 MB exact / + 1 byte), A40 (cent rounding written out).
- **R3** applies → slice price only in `lineQuote` (A40), every bake operation A42–A49, migration A11/A47, Lidl Plus through `applyReceipt` (A33); existing tests stay green except the two rewritten for request 3 (named in Constraints).
- **R4** applies → limits are builder calls that refuse nothing the request allows: 3 products/pass, 6 h pause, 8 MB own photo, 5 MB download; on-demand search is never blocked by the negative cache.
- **R5** applies → DR1–DR8 rows: A2, A15 (processor + notices), A26 (no personal data to lidl.pt).
- **D1** applies → product photo create (A23, A32), change (A30), retire (A31), delete (A37); models and rate editable without restart (A10).
- **D2** applies → photo state: none → lidl (A23) → own (A32) → off (A31) → find again (A29); forbidden: automatic → over own/off (A31, A32). Slice line: open → priced by weight, frozen at weigh-in (A43).
- **D3** applies → candidate choice is idempotent (same URL twice = same state, A30); the photo job claims a product inside a transaction so web and worker never download twice (A23).
- **D4** applies → products keyed by id; two products with the same name match independently (A28 fixture pair).
- **D5** n.a. — only durations (7 days, 6 h) measured in UTC ms; no wall-time events added.
- **V1** n.a. for new data — product names, Lidl URLs and photos are not personal data; OpenAI processing of chats is recorded in OPERATOR.md (A15).
- **V2** n.a. — no new personal data store; erasure paths unchanged (existing privacy tests stay green).
- **V3** applies → A26 (lidl.pt gets product words only), A2 (`store:false`), media `no-store` (A35 via existing `/media` route).
- **S1** applies → A1.
- **S2** applies → A50 (single-owner app: session on every route; only allow-listed fields written).
- **S3** n.a. — sessions unchanged.
- **S4** applies → A50.
- **S5** applies → A50 (same-origin hook), live test posts the forms in a real browser (A29).
- **S6** n.a. — no new public route or code lookup; outbound throttle A25 is the abuse limit here.
- **S7** applies → A32 (type, size), A30 (URL only from list), A10 (model length 3–60).
- **S8** applies → titles from lidl.pt rendered through the escaping `html` tag (A30 fixture with `<b>` in a title).
- **U1** applies → product page states: no match yet / searching failed / no photo (A29, A31, A34).
- **U2** applies → upload and settings errors: summary, inline message, `Помилка:` title (A10, A32).
- **U3** applies → candidate list is radio rows with the product title as label, 48 px rows, keyboard reachable (A30, live A29).
- **U4** applies → the choose step re-validates against stored candidates (A30); the Підключення notice reflects stored status (A34).

## Tasks

### T1 — OpenAI client, config, prices, settings, docs
Files: `src/ai/openai.ts` (new: `OpenAiClient implements AiClient`, `strictSchema()`), `src/ai/client.ts` (interface, schemas, FakeAi; drop Claude), `src/ai/budget.ts`, `src/config.ts`, `src/domain/settings.ts`, `src/db/migrations.ts` (migration 6, settings part), `src/main.ts`, `src/worker.ts`, `src/web/routes/core.ts` (settings fields), `package.json`, `package-lock.json`, `README.md`, `OPERATOR.md`, `scripts/e2e-server.sh`, `tests/helpers.ts`, `tests/config.test.ts`, `tests/openai.test.ts` (new), `tests/budget.test.ts`, `tests/db.test.ts`, `tests/docs.test.ts`, `tests/web.test.ts`.
Rows: A1–A15.
Tests: `openai_key_required_anthropic_not`, `responses_request_shape_per_task`, `strict_schema_all_required`, `receipt_parts_image_pdf_text`, `refusal_and_incomplete_throw`, `transcribe_openai_request_and_cost`, `model_from_settings_next_call`, `openai_prices_and_rate`, `unknown_model_priced_conservatively`, `migration6_resets_claude_models`, `settings_models_editable`, `no_anthropic_dependency`, `docs_name_openai_processor`.
Done when: `bash scripts/n22.sh npm test` passes.

### T2 — Slices priced by weight
Files: `src/domain/bakes.ts`, `src/domain/orders.ts` (`lineQuote`), `src/db/migrations.ts` (migration 6, bakes part), `src/web/routes/bakes.ts`, `src/domain/reply.ts`, `src/ai/client.ts` (`AnnounceInput`, prompt, fake), `tests/bakes.test.ts`, `tests/db.test.ts`, `tests/web.test.ts`, `e2e/bakes.spec.ts`.
Rows: A40–A49, A41 live.
Tests: `slice_line_priced_by_weight`, `slice_sale_keeps_kg_price`, `weigh_in_keeps_slice_totals`, `slice_size_change_reprices_by_weight`, `unsold_valued_by_weight`, `announce_states_kg_price`, `migration6_slices_to_kg`, `merge_slices_uses_kg_price`, `slice_proposal_priced_by_weight`, `slice_forms_no_price_field`.
Done when: `npm test` passes.

### T3 — lidl.pt client and matcher
Files: `src/integrations/lidlSite.ts` (new: `searchQuery()`, `parseSearch()`, `bestMatch()`, `LidlSite.search()`, `downloadImage()`, shared throttle), `tests/lidlSite.test.ts`, `tests/fixtures/lidl/{manteiga,farinha,ovos,filler}.html`, `scripts/lidl-probe.ts`.
Rows: A20–A22, A24–A26, A38.
Tests: `parse_search_fixture`, `query_from_receipt_name`, `best_match_head_word`, `throttle_one_per_second`, `polite_request_no_personal_data`, `image_download_guards`.
Done when: `npm test` passes; probe printed once.

### T4 — Product photos: domain, worker job, pages
Files: `src/domain/productPhotos.ts` (new: `findPhoto`, `chooseCandidate`, `setNoPhoto`, `saveOwnPhoto`, `photoPass`, `removePhotoFile`), `src/db/migrations.ts` (product columns), `src/domain/catalog.ts`, `src/domain/shopping.ts`, `src/web/routes/catalog.ts`, `src/web/routes/core.ts` (Підключення notice), `src/web/ui.ts` (`productThumb`), `public/app.css`, `DESIGN.md`, `src/worker.ts`, `src/main.ts`, `src/demo.ts` (fixture fetch in fakes mode), `tests/photos.test.ts`, `tests/web.test.ts`.
Rows: A23, A27–A37, A50.
Tests: `photo_downloaded_once`, `negative_cache_7_days`, `worker_matches_after_apply`, `no_photo_sticks`, `lidlplus_image_localized`, `site_failure_quiet_notice`, `delete_product_removes_photo`, `find_photo_button`, `choose_candidate_only_from_list`, `own_photo_wins_and_upload_limits`, `connections_shows_lidl_site_notice`, `no_hotlinked_product_photos`, `photo_routes_guarded`.
Done when: `npm test` passes.

### T5 — Real-browser tests and screenshot check
Files: `e2e/photos.spec.ts` (new), `e2e/bakes.spec.ts`.
Rows: A29, A36, A41, A51.
Tests: `photos.spec.ts › find, wrong item, no photo, own photo`, `photos.spec.ts › photo on prices and shopping`, `photos.spec.ts › design shots` (into `test-results/design/`, gitignored), `bakes.spec.ts › slice sale priced by weight`.
Done when: `bash scripts/n22.sh npx playwright test --reporter=line` passes and the shots are reviewed.

### T6 — Review round 1 fixes and HEIC uploads (spec §4)
Files: `src/web/routes/catalog.ts` (`readUpload`, HEIC in receipts), `src/integrations/lidlSite.ts` (typed tiles, streamed capped download, host rules), `src/db/migrations.ts` (sub-cent €/kg), `src/config.ts` (`placeholderApiKey`), `src/lib/heic.ts` (new), `src/domain/productPhotos.ts` (async `saveOwnPhoto` with HEIC), `package.json`/`package-lock.json` (`heic-convert`, `@types/heic-convert`), `tests/fixtures/heic/small.heic` (real 64×48 HEIC made with libheif 1.12 via ImageMagick), `tests/heic.test.ts`.
Rows: A60–A66.
Tests: as named in the rows.
Done when: `test_cmd` and `live_cmd` pass.

Operator guide: README env table and OPERATOR.md (OpenAI key, models and rate in Settings, lidl.pt photos and their failure notice) are updated in T1/T4.

## Task → model

| Task | Model | Reason |
|---|---|---|
| T1 | opus | API shape and cost decisions |
| T2 | opus | money rule and migration |
| T3 | opus | matching heuristics |
| T4 | opus | state rules and guards |
| T5 | opus | browser flow judgement |
| T6 | opus | security fixes, migration precision, new dependency |

## Lanes
None: built sequentially by one builder (spec: Parallel: no).

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npx playwright test --reporter=line",
 "is_web": true,
 "setup_cmd": "bash scripts/n22.sh npm ci",
 "change_set": ["src/**", "public/**", "tests/**", "e2e/**", "scripts/**", "package.json", "package-lock.json",
                "playwright.config.ts", "README.md", "OPERATOR.md", "DESIGN.md", ".gitignore"],
 "budget_usd": 7}
```
