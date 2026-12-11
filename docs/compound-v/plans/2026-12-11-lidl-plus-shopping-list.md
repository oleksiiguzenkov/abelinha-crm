# Plan: send the shopping list to the Lidl Plus app

**Goal.** A «Відправити в Lidl Plus» button on «Закупи» puts the CRM's still-needed Lidl items into the owner's Lidl Plus «Lista de compras», without duplicates, never deleting or touching what the CRM did not create or what is checked (CRM-created items no longer needed are removed, O4).
**Spec:** docs/compound-v/specs/2026-12-11-lidl-plus-shopping-list.md (builds on docs/compound-v/specs/2026-12-11-abelinha-crm.md).
**Stack:** Node 22, TypeScript (tsx), Fastify server-rendered HTML, better-sqlite3. Started by `src/main.ts` (web) and `src/worker.ts`; in fakes mode (`NODE_ENV=test ABELINHA_FAKES=1`, `scripts/e2e-server.sh`) every outside service is faked in-process.

## Research

### Shopping-list API (unofficial; read from the PR's code)
Source: PR https://github.com/Przemko92/home-assistant-lidlplus/pull/5, head `KifKick/home-assistant-lidlplus@f7638e5d93b073aa7a39a048a4559085fe897cd0`, state **open, not merged**, updated 2026-10-15 (GitHub API, read 2026-12-11). Files read: `custom_components/lidl_plus/{api.py,todo.py,const.py,extras.py,coordinator.py}`.
- `const.py:40` base `https://shopping-list.lidlplus.com/api`; `const.py:21-24` `App-Version 17.11.6`, `App com.lidl.eci.lidlplus`, `OS-Version 14`; stores base `https://stores.lidlplus.com/api`.
- `api.py:242-254` every request carries `User-Agent`, `App`, `App-Version`, `Operating-System`, `OS-Version`, `Accept-Language`, `Accept: application/json`, `Authorization: Bearer <access>`. `api.py:264-277`: a 401 triggers one refresh and one retry, then is an auth error; `≥400` is an API error; `204` is empty.
- `api.py:471-479` `GET /v4/lists` with `Country`; answer `{lists:[{id,title,eTag,itemsCount}]}`.
- `api.py:481-508` `PATCH /v5/lists/{listId}` with `Country` and `Store-Id`; body `{items:[…], list:{itemIds:[…], deletedItems:[…]}}`. **`itemIds` is the list's full order after the change; the server requires it** (`api.py:492`). Empty `items` downloads the list.
- `todo.py:136-143` a new item: `{id: uuid4, type: "FreeText", title, quantity, isChecked, lastUpdate}`; `todo.py:61-67` `lastUpdate` is **local wall time without zone, milliseconds** (`%Y-%m-%dT%H:%M:%S.mmm`); `todo.py:147` new item → `itemIds = [...current ids, new id]`; `todo.py:159-163` an update sends the whole stored item with changed fields and a new `lastUpdate`.
- `coordinator.py:341-379` **the sync answer echoes what was sent even when the server drops it, so the list is read back** (second PATCH with empty items) and the change is checked; not saved → error.
- `extras.py:564-574` the answer is `{items:[…], list:{itemIds:[…]}}`; items are ordered by `list.itemIds`.
- `api.py:434-443` `GET {stores}/v1/users/me/favorite/{country}` → `{storeKey}` (e.g. `PL2338`); `api.py:426-427` a store id is prefixed with the country when it is digits only.

### Domain requirements

| DR# | Requirement (observable, testable) | Source (a URL you opened) | Acceptance row |
|---|---|---|---|
| DR1 | Every write to the list sends `itemIds` = the full order (current ids + new ids); an item the CRM did not create keeps its place and is never in `deletedItems` | https://github.com/Przemko92/home-assistant-lidlplus/pull/5 (api.py:481-508 at f7638e5) | A9, A10 |
| DR2 | After the write, the list is read back and every sent item is checked; a missing one is an error, not a success message | same PR, coordinator.py:341-379 | A13 |
| DR3 | `lastUpdate` is Lisbon wall time `YYYY-MM-DDTHH:MM:SS.mmm`, correct in winter (UTC+0) and summer (UTC+1) | same PR, todo.py:61-67 | A16 |
| DR4 | Requests carry the app headers, `Country: PT` and, on PATCH, `Store-Id` | same PR, api.py:242-254, 503-506 | A8 |
| DR5 | The refresh token rotates: two processes refreshing with the same token must not lock the owner out; the access token is cached and shared, and a refused refresh re-reads the stored token once before reporting «увійдіть знову» | https://auth0.com/docs/secure/tokens/refresh-tokens/refresh-token-rotation | A19, A20 |
| DR6 | Only product names and pack counts go to Lidl: no client name, phone, order id or note in any request body | GDPR 5(1)(c) data minimisation; Lidl PT Lidl Plus privacy policy https://www.lidl.pt/static/assets/dt_Politica-de-Protecao-de-Dados_LidlPlus_janeiro2026-1969265.pdf (search result, title only) | A24 |

**Open (owner facts / unverifiable now), with the default assumed:**
- **O1 (changes what is built: nothing; changes whether it works):** the real API accepts these shapes for Portugal. Not callable now (no token). Default: the PR's shapes. **Live row L1** at deploy: with her token, list her lists, send 1 test item, read it back, delete only that test item.
- **O2:** the Store-Id format for Portugal (`PT` + digits assumed, as `PL2338`). Default: normalise digits-only input to `PT<digits>`, accept `^[A-Z]{2}[A-Z0-9]{1,12}$`; pre-fill from the Lidl Plus favourite store when the owner loads her lists.
- **O3:** maximum title length on Lidl's side is unknown. Default (builder's call): titles cut to 100 characters.
- **O4 (answered by the owner «да», built in run 20261211-183635):** items the CRM created that are no longer needed are **removed** on the next send via `deletedItems`; the owner's own items and items she ticked in the app are never touched.
- **O5:** Lidl's terms of use may not allow unofficial clients; the owner accepted the risk by asking for it ("да" after research). The feature is off until she saves a token and a list.

### Libraries
No new dependency. `node:crypto.randomUUID` (Node 22 built-in) for item ids; `AbortSignal.timeout` (Node ≥17.3 built-in) for the 10 s timeout. Nothing to version-check.

## Constraints

**Rules map** (each rule and the one place that enforces it; new behaviour goes through it):
- Which items the list holds, their need, packs, store, PT name, and the bought / «Є вдома» marks: `shoppingList()` `src/domain/shopping.ts:24-78` (packs `:63`, marks `:65-66`, store group `:69`, PT name `:36`). The send **calls `shoppingList()`** and filters its result; it never re-computes.
- The period: `periodRange()` `src/domain/shopping.ts:18-22`; the period key format check `setMark()` `src/domain/shopping.ts:81`. The send route takes the same `period/from/to` the page uses and goes through `periodRange()`.
- The Lidl Plus token: stored encrypted with `secretGet/secretSet` `src/domain/kv.ts:13-21`; refreshed in `LidlPlusHttp.token()` `src/integrations/lidlPlus.ts:18-30`. This is **extracted** into one exported `lidlAccessToken()` that both the receipts client and the new shopping client use (no second copy of the refresh).
- Outbound rate limit: `LidlSite.slot()` `src/integrations/lidlSite.ts:108-118` (shared through SQLite between web and worker). Its body is **extracted** into `claimSlot(db, kvKey, clock, gapMs)`; `LidlSite.slot()` calls it with `lidl_site_slot`; the shopping client with `lidl_plus_slot`.
- Auth, CSRF, no-store, error pages: the global `onRequest` hook `src/web/app.ts:71-89` and error handler `src/web/app.ts:91-101` (DomainError → its status, `src/domain/catalog.ts` DomainError).
- Expired-token notice and status: `syncLidl()` `src/integrations/lidlPlus.ts:62-67` writes `kv lidl.status = 'expired'` and the notification «Lidl Plus: увійдіть знову». The send uses the same status key and wording.

**Operations map** (each existing operation on what this touches, and what it must now do):
- Save a new refresh token, `POST /more/connections/lidl` `src/web/routes/core.ts:312-317` → also drops the cached access token, so the next request uses the new login (A21).
- Delete a product, `deleteProductWithPhoto` (`src/domain/productPhotos.ts`) → its mapping rows go with it (`ON DELETE CASCADE`) (A22).
- Edit a product (name, pack size) `src/web/routes/catalog.ts` → the next send updates the mapped Lidl item's title / quantity, no duplicate (A11).
- Tick «Куплено» / «Є вдома» `POST /shopping/mark` `src/web/routes/catalog.ts:313-320` → excluded from the next send; its Lidl item is left as is (A6, A12).
- Daily receipts sync `src/worker.ts:72` → keeps working through the shared token function (A20).
- Backup / restore (`src/jobs/maintenance.ts`, `scripts/restore.ts`) copy the whole SQLite file → the mapping table rides along; it holds no personal data. No change.
- Client erasure (`src/domain/privacy.ts`) → n.a.: the mapping holds product ids and Lidl item ids only.
- Change the target list in Settings → mappings are per list; the new list gets fresh items, the old list is untouched (A14).

**Multi-step flows and what can change between steps:**
- *Send (download → write → read back):* the owner may edit the list in the app between the download and the write, or delete the list. The write sends the downloaded order plus new ids; the read-back checks every sent item (A13); a deleted list answers 404 → «Список Lidl Plus не знайдено — оберіть інший у Підключення» (A15). The mapping is written only after the read-back confirms, inside one transaction.
- *Settings (load lists → choose list):* the chosen list id must be one of the lists loaded last (A26); a list deleted later is caught at send (A15).
- *Double press:* a send lock (kv row claimed in an IMMEDIATE transaction, 60 s expiry) refuses a second concurrent send with «Уже надсилається»; a second send after the first finished updates, never duplicates (A17, A18).

**Guards map** (nearest siblings `POST /shopping/mark`, `POST /more/connections/lidl`): session required (`app.ts:85-88`), CSRF `Sec-Fetch-Site`/Origin (`app.ts:77-80`), `Cache-Control: no-store` (`app.ts:76`), form body limit 256 KiB (`app.ts:45,59`), DomainError → 4xx page. The three new routes (`POST /shopping/lidl`, `POST /more/connections/lidl/lists`, `POST /more/connections/lidl/shopping`) are registered inside the same app and get all of these (A27, A28). Input limits: list id ≤ 100 chars and in the loaded set; store id ≤ 16 chars, pattern above.

**Branches:** token absent / saved / expired; list not chosen (default first list) / chosen / deleted; store set / empty with a favourite store / empty without; Lidl group empty / all bought / some checked in Lidl. One user (owner), one locale (uk), Lisbon time.

**What existing users could lose:** nothing: the shopping page, marks and receipts sync keep working when Lidl Plus fails (A4); existing tests stay green.

**Other MUSTs:** ≤ 1 request/s to Lidl, 10 s timeout (spec §5); no live Lidl calls in tests (spec §6); never delete or touch checked items (spec §4).

## Acceptance

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| A1 | «Закупи» shows «Відправити в Lidl Plus» when the period has a Lidl item that is not ticked and not «Є вдома»; it is absent when there is none | test: `lidl_button_shown_only_with_sendable_items` | spec §1 |
| A2 | Pressing it adds to the chosen Lidl Plus list exactly the Lidl items not ticked and not «Є вдома» of the chosen period, as FreeText items; Continente items and other periods are not sent; the page then says how many were added | test: `send_adds_only_open_lidl_items`; live: `lidl-plus.spec.ts › send to Lidl Plus` | spec §1 |
| A3 | Title = PT receipt name if known, else the Ukrainian name, then ` ×<packs>` (e.g. «MANTEIGA S/SAL 250G ×2»); `quantity` = packs; a product without pack size gets no `×` and quantity 1; packs 1 → «×1», quantity 1; packs 2 → «×2», quantity 2 | test: `title_and_quantity_rules` | spec §1 |
| A4 | Without a token, the send gives the banner «Lidl Plus: увійдіть знову» with a link to Підключення, and the page, marks and totals still work (status 200, list rendered) | test: `send_without_token_shows_login_again` | spec §5 |
| A5 | A token the server refuses (refresh 400/401, or 401 on the list after one retry) gives the same banner, sets `kv lidl.status = 'expired'`, and nothing is written to the mapping | test: `send_expired_token` | spec §5 |
| A6 | A product ticked «Куплено» or «Є вдома» is not sent | test: `send_adds_only_open_lidl_items` | spec §1 |
| A7 | Network failure, timeout, or a 5xx gives «Lidl Plus не відповідає — спробуйте пізніше» with status 303 → 200 page, never a 500; the mapping is unchanged | test: `send_network_and_5xx_errors_no_500` | spec §5 |
| A8 | Every request carries `Authorization: Bearer`, `App: com.lidl.eci.lidlplus`, `App-Version`, `Operating-System`, `OS-Version`, `Accept-Language`, `Accept: application/json`, `Country: PT`; the PATCH also carries `Store-Id` with the configured store | test: `requests_carry_app_headers` | DR4 |
| A9 | The write's `list.itemIds` = the downloaded order followed by the new ids; `deletedItems` holds only CRM-created stale items (never the owner's or ticked items; see run 20261211-183635) | test: `write_sends_full_order_never_deletes` | DR1, spec §4 |
| A10 | Items the CRM did not create, and items checked in Lidl Plus, are byte-for-byte unchanged on the fake server after a send (also when a checked item is one the CRM created and still needs: it is skipped and counted «вже відмічено») | test: `foreign_and_checked_items_untouched` | spec §4 |
| A11 | A second send after the need changed (pack count 2 → 3, or renamed product) updates the same Lidl item (same id) instead of adding one; a second send with no change sends no item | test: `resend_updates_no_duplicates` | spec §2 |
| A12 | An item the CRM sent that the owner deleted in the app is re-added (new id) only when it is still needed and she presses send again; nothing re-adds it otherwise (no background job sends) | test: `deleted_in_app_readded_only_on_send` | spec §2 |
| A13 | If the read-back lacks a sent item, the send reports «Lidl Plus не зберіг список — спробуйте ще раз» and stores no mapping for the missing item | test: `readback_missing_item_is_error` | DR2 |
| A14 | Mappings are per list: after switching to another list, a send adds fresh items there and the first list is unchanged | test: `mapping_is_per_list` | spec §2, §3 |
| A15 | A chosen list deleted in the app (PATCH 404) gives «Список Lidl Plus не знайдено — оберіть інший у Підключення», no 500 | test: `deleted_list_404_message` | U4 |
| A16 | `lastUpdate` is Lisbon wall time with ms: at 2026-12-11T12:00:00.000Z → `2026-12-11T12:00:00.000`; at 2026-07-01T10:00:00.000Z → `2026-07-01T11:00:00.000`; on 2026-03-29 at 00:59:59.999Z → `2026-03-29T00:59:59.999`, at 01:00:00.000Z → `2026-03-29T02:00:00.000` | test: `last_update_is_lisbon_wall_time` | DR3, D5 |
| A17 | Two sends at once: the second is refused with «Уже надсилається» while the first holds the lock; exactly one set of items exists afterwards | test: `concurrent_send_one_wins` | D3 |
| A18 | The send lock expires: a lock older than 60 000 ms is taken over (59 999 ms → refused, 60 000 ms → taken) | test: `send_lock_expiry_boundary` | D3, R2 |
| A19 | Requests to Lidl Plus (token, lists, store, sync) are ≤ 1 per second across web and worker: a request 999 ms after the previous waits 1 ms; at 1 000 ms it waits 0 | test: `rate_slot_boundary` | spec §5 |
| A20 | The access token is cached until 60 s before its `expires_in` and shared by the receipts sync and the send; a refused refresh first re-reads the stored refresh token and retries once if another process rotated it; receipts sync still imports tickets through it | test: `shared_access_token_cache`, `refresh_race_rereads_rotated_token`, `receipts_sync_uses_shared_token` | DR5, R3 |
| A21 | Saving a new refresh token in Підключення drops the cached access token (the next request refreshes) | test: `new_refresh_token_drops_cached_access` | R3 |
| A22 | Deleting a product deletes its mapping rows | test: `product_delete_cascades_mapping` | R3 |
| A23 | A request that takes longer than the timeout is aborted and reported as A7; the default timeout is 10 000 ms | test: `timeout_aborts_request` | spec §5 |
| A24 | Request bodies sent to Lidl contain only product titles, packs, uuids, flags and times: no client name, phone or order id from the orders in the period | test: `no_personal_data_sent` | DR6, V3 |
| A25 | Settings → Підключення → Lidl Plus: «Завантажити списки» fetches the lists and pre-fills the store from the favourite store; the page shows the lists as radio chips with the first selected by default, and a store field; saving stores `{listId, listTitle, storeId}`; reload shows the saved choice | test: `settings_load_lists_and_save`; live: `lidl-plus.spec.ts › choose list and store` | spec §3 |
| A26 | Saving a list id not in the loaded lists, an empty / malformed store id (`PT` → refused, `1234` → stored as `PT1234`, `PT1234` ok, 17 chars refused, 16 accepted) gives the error summary, `Помилка:` title, inline message, status 400, input kept | test: `settings_validation` | S7, U2 |
| A27 | The three new routes refuse a cross-site POST (403) and a POST without session (401); GET on them answers 405 | test: `new_routes_guards` | S2, S4, S5 |
| A28 | Pages and new routes answer with `Cache-Control: no-store` | test: `new_routes_guards` | V3 |
| A29 | When no list is chosen, the send uses the first list from `GET /v4/lists`; with no lists at all it says «У Lidl Plus немає жодного списку — створіть його в застосунку»; with no store and no favourite store it says «Вкажіть магазин Lidl у Підключення» | test: `default_list_and_missing_store` | spec §3 |
| A30 | The title is cut to 100 characters (99 → kept, 100 → kept, 101 → cut to 100) and control characters are removed | test: `title_length_and_control_chars` | O3, S7 |
| A31 | The send result banner on the page reads the stored result (`kv lidl_shopping_last`), so a reloaded or bookmarked `?lidl=1` URL shows the last real result, and without a stored result shows nothing | test: `result_banner_reads_stored_state` | U4 |
| A32 | Existing test suites stay green and the screenshots of «Закупи» and Підключення follow DESIGN.md (one honey primary per screen, no layout break at 390 px) | test: full `npm test`; live: `lidl-plus.spec.ts › screenshots` | R3, design |
| L1 | Live at deploy (owner's token, real API): list her lists, send 1 test item, read it back, then delete only that test item | live (deploy): `npx tsx scripts/lidl-shopping-probe.ts` run by the operator — **open real-world row, not run in this build** | spec §7, O1 |

## Checklists

- **R1** applies → every spec call is a row: choice A2/A6, title A3, quantity A3, no duplicates A11/A12, target list A25/A29, store A25/A29, never delete A9/A10, errors A4/A5/A7/A15, rate & timeout A19/A23, fake server (all tests), live check L1.
- **R2** applies → rate gap A19 (999/1000 ms, `≥ 1000` allowed without wait), lock expiry A18 (59 999 / 60 000 ms, takeover at `≥ 60 000`), title length A30 (99/100/101, `≤ 100` kept), store id length A26 (16/17), packs A3 (0/1/2), timeout default A23, DST rows A16.
- **R3** applies → token refresh and rate slot extracted, not copied (A19, A20); operations map rows A11, A12, A14, A21, A22; existing tests green A32.
- **R4** applies → the send lock (A17/A18) and the 100-char cut (A30) are the builder's calls; neither refuses a send the rules allow (a second send after the first works, A11).
- **R5** applies → DR1–DR6 are rows; privacy: only product names go to Lidl (A24); no consumer notice (owner-only tool); accessibility via U3 → A25/A32.
- **D1** applies → the Lidl settings (list, store) are editable in Підключення without a code change (A25); mappings are deleted with their product (A22); token replaced in the UI (A21).
- **D2** applies → send states: idle → locked → (saved | error) → idle; forbidden: locked → locked (A17); mapping written only after confirmed read-back (A13). Revisiting `?lidl=1` shows the stored state (A31).
- **D3** applies → A17, A18, A11 (repeat send is idempotent).
- **D4** applies → mapping keyed by product id and list id, never by display name; two products with the same PT name stay two Lidl items (A11 fixture pair: two products, same name, different ids).
- **D5** applies → `lastUpdate` Lisbon wall time incl. DST transition (A16); timestamps stored as UTC ms.
- **V1** applies → the mapping table holds product id, Lidl list id, Lidl item id, quantity, title, time: no personal data; the token stays encrypted (existing). Recorded in OPERATOR.md (Task 5).
- **V2** n.a. — no personal data is added; client erasure is unaffected (mapping holds no client data).
- **V3** applies → A24 (no personal data to the third party), A28 (no-store); logs record only error codes (`errCode`), never the token or titles.
- **S1** applies → the fake Lidl server is installed only in fakes mode (`cfg.fakes`, `NODE_ENV=test` enforced by config); production uses the real base URL; no default token exists (A4).
- **S2** applies → single-owner app; every new route requires the session (A27); list id must be one the owner loaded (A26); only allow-listed fields read from the form.
- **S3** n.a. — no session change; existing session handling covers the new routes.
- **S4** applies → A27 (GET → 405, no state change on GET).
- **S5** applies → A27 (cross-site POST 403), and the live test submits the forms in a real browser.
- **S6** applies → outbound throttle A19 protects Lidl; inbound: owner-only routes behind login, the send lock A17 bounds repeated sends.
- **S7** applies → A26, A30.
- **S8** applies → all output through the `html` tagged template (escaping); SQL parameterised; titles sent as JSON.
- **U1** applies → empty state (no Lidl items → no button, A1), error states (A4, A5, A7, A13, A15, A29), stale link (A31).
- **U2** applies → A26.
- **U3** applies → buttons are real `<button>`s in forms, radio chips are labelled (`chipRadios`), focus ring from DESIGN.md, 390 px screenshot (A32).
- **U4** applies → A13 (no success claim without read-back), A15, A31.

## Tasks

### Task 1 — Lidl Plus HTTP core: shared token, slot, shopping-list client, fake server
Files: `src/integrations/lidlPlus.ts` (extract `lidlAccessToken(db, key, fetchFn, now)` with access-token cache in secret `lidl_access_token` `{token, exp}`; `dropAccessToken(db)`; `LidlPlusHttp` uses it), `src/integrations/lidlSite.ts` (extract `claimSlot(db, kvKey, clock, gapMs)`), new `src/integrations/lidlShopping.ts` (`LidlShoppingApi` with `lists()`, `favoriteStore()`, `sync(listId, storeId, items, itemIds)`, errors `LidlShoppingError(kind: 'auth'|'network'|'api'|'not_found'|'not_saved')`, `lidlStamp(ms)`, timeout option default `LIDL_TIMEOUT_MS = 10_000`), new `src/integrations/lidlShoppingFake.ts` (`fakeLidlShopping()` → `{ fetch, state, log }`: token endpoint, `/v4/lists`, `PATCH /v5/lists/:id` with the PR's echo + read semantics, favourite store; switches to simulate 401/5xx/404/hang/drop-on-write), `src/db/migrations.ts` (migration 7: `lidl_list_items(list_id TEXT, product_id INTEGER REFERENCES products(id) ON DELETE CASCADE, item_id TEXT, quantity INTEGER, title TEXT, sent_at INTEGER, PRIMARY KEY(list_id, product_id))`).
Rows: A8, A16, A19, A20, A22, A23.
Tests (`tests/lidlShopping.test.ts`): `requests_carry_app_headers`, `last_update_is_lisbon_wall_time`, `rate_slot_boundary`, `shared_access_token_cache`, `refresh_race_rereads_rotated_token`, `receipts_sync_uses_shared_token`, `timeout_aborts_request`, `product_delete_cascades_mapping`.
Done when: `bash scripts/n22.sh npm test` passes.

### Task 2 — Send domain
Files: new `src/domain/lidlSend.ts` (`lidlItemsFor(list: ShopList)`, `sendToLidl(db, api, { from, to, now })` → `{ added, updated, unchanged, checked, error? }`, the send lock, the result in `kv lidl_shopping_last`, config in `kv lidl_shopping`).
Rows: A2, A3, A5, A6, A7, A9–A15, A17, A18, A24, A29, A30.
Tests (`tests/lidlSend.test.ts`): `send_adds_only_open_lidl_items`, `title_and_quantity_rules`, `send_expired_token`, `send_network_and_5xx_errors_no_500` (domain half), `write_sends_full_order_never_deletes`, `foreign_and_checked_items_untouched`, `resend_updates_no_duplicates`, `deleted_in_app_readded_only_on_send`, `readback_missing_item_is_error`, `mapping_is_per_list`, `deleted_list_404_message`, `concurrent_send_one_wins`, `send_lock_expiry_boundary`, `no_personal_data_sent`, `default_list_and_missing_store`, `title_length_and_control_chars`.
Done when: `bash scripts/n22.sh npm test` passes.

### Task 3 — Routes and pages
Files: `src/web/app.ts` (`AppDeps.lidlPlusFetch?`; `Ctx.lidlPlus: () => LidlShoppingApi`), `src/web/routes/catalog.ts` (button on «Закупи», `POST /shopping/lidl`, result banner), `src/web/routes/core.ts` (Lidl Plus card: lists, store, `POST /more/connections/lidl/lists`, `POST /more/connections/lidl/shopping`; saving a token drops the cached access token), `src/main.ts` (fakes mode installs `fakeLidlShopping()`), `src/demo.ts` (`GET /__test/lidl-plus` returns the fake state), `tests/webkit.ts` (`lidlPlusFetch` option).
Rows: A1, A4, A7, A21, A25–A28, A31.
Tests (`tests/lidlWeb.test.ts`): `lidl_button_shown_only_with_sendable_items`, `send_without_token_shows_login_again`, `send_network_and_5xx_errors_no_500`, `new_refresh_token_drops_cached_access`, `settings_load_lists_and_save`, `settings_validation`, `new_routes_guards`, `result_banner_reads_stored_state`.
Done when: `bash scripts/n22.sh npm test` passes.

### Task 4 — Browser test and screenshots
Files: new `e2e/lidl-plus.spec.ts` (`choose list and store`, `send to Lidl Plus`, `screenshots` into `.tmp/shots/`), `DESIGN.md` (Components: the Lidl Plus send button and the list-choice chips).
Rows: A2, A25, A32.
Done when: `bash scripts/n22.sh npx playwright test --reporter=line` passes and the screenshots are checked.

### Task 5 — Operator guide and deploy probe
Files: `OPERATOR.md` (Lidl Plus shopping list: setup, store id, what it never does, the live check L1, the data it sends), new `scripts/lidl-shopping-probe.ts` (operator-run L1: lists, adds one item titled `ABELINHA TESTE <time>`, reads back, deletes only that item by id; never run in tests).
Rows: L1 (prepared, not run), V1.
Done when: `bash scripts/n22.sh npm test` passes (type-check covers the probe).

## Task → model

| Task | Model | Reason |
|---|---|---|
| 1 | opus | token sharing, rate slot and API semantics are decisions |
| 2 | opus | the no-duplicate / never-delete merge is the core logic |
| 3 | opus | routes, validation and error states |
| 4 | opus | browser flow and design judgement |
| 5 | opus | the probe must delete only its own item |

## Lanes
None: built sequentially by one builder (spec says `Parallel: no`).

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npx playwright test --reporter=line",
 "is_web": true,
 "setup_cmd": "bash scripts/n22.sh npm ci",
 "change_set": ["src/**", "tests/**", "e2e/**", "scripts/lidl-shopping-probe.ts", "public/**", "OPERATOR.md", "DESIGN.md"],
 "budget_usd": 7}
```
