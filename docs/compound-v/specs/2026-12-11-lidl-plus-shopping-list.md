# Send the shopping list to the Lidl Plus app

Date: 2026-12-11 · Depth: standard · Parallel: no (owner) · Builds on: docs/compound-v/specs/2026-12-11-abelinha-crm.md

## Request (verbatim, owner)
"а это приблуда сможет составить список покупок прямо в приложении Lidl Plus?" → after research: "да" (build it).

## Decided by the owner
- The Portuguese Lidl Plus app has «Lista de compras» (owner confirmed: "есть конечно в приложении такое").
- Build a «Відправити в Lidl Plus» action on the shopping page («Закупи») that puts the Lidl items of the current CRM shopping list into the owner's Lidl Plus shopping list.
- Verification on the live account happens at deploy, with the owner's Lidl Plus token.

## Facts (from research, unofficial API)
Source: the open PR https://github.com/Przemko92/home-assistant-lidlplus/pull/5 (head f7638e5; custom_components/lidl_plus/{api,todo,const}.py). Not merged; reverse-engineered.
- **Base URL:** `https://shopping-list.lidlplus.com/api`.
- **Auth:** `Authorization: Bearer <access token>` from `https://accounts.lidl.com/connect/token` (client `LidlPlusNativeClient`, refresh_token grant). This is the same token the existing Lidl Plus receipts integration (`src/integrations/lidlPlus.ts`) stores encrypted.
- **App headers:** `App: com.lidl.eci.lidlplus`, `App-Version` (the PR uses `17.11.6`), `Operating-System: Android`, `OS-Version`, `Accept-Language`, `Accept: application/json`.
- **List the lists:** `GET /v4/lists` with header `Country: PT`. It returns `{ lists: [{ id, title, eTag, itemsCount }] }`.
- **Sync a list:** `PATCH /v5/lists/{listId}` with headers `Country: PT` and `Store-Id: <store key>`.
  - Body: `{ "items": [ { "id": uuid, "type": "FreeText", "title": string, "quantity": int, "isChecked": bool, "lastUpdate": "YYYY-MM-DDTHH:MM:SS.mmm" } ], "list": { "itemIds": [], "deletedItems": [ { "itemId", "lastUpdate" } ] } }`.
  - An empty items array downloads the list.
- **Items:** free text (`FreeText`). Catalog items (`ProductCatalog`) exist but are not needed.

## My calls
1. **Send:**
   - **Choice of items:** the owner picks the period on «Закупи» as now. The button sends only the not-ticked, not-"Є вдома" items whose store is Lidl.
   - **Title:** the Portuguese receipt name if known, else the Ukrainian name, followed by the quantity in packs. For example «MANTEIGA S/SAL 250G ×2».
   - **Quantity:** the Lidl `quantity` field carries the pack count.
2. **No duplicates:** items the CRM already sent are remembered (CRM product → Lidl item id, per list). Sending again updates their quantity instead of adding duplicates. An item the owner deleted in the app is not re-added unless it is still needed and she presses send again.
3. **Target list:**
   - If she has several lists, she picks one once in Settings → Підключення → Lidl Plus. The default is the first list.
   - **Store:** the Store-Id is entered or selected there once. It may be pre-filled from Lidl Plus receipts if a receipt carries the store key.
4. **Removal (owner decision «да», 2026-12-11):** on a send, the CRM removes the items **it created itself** that are no longer needed (bought or ticked in the CRM, «Є вдома», or out of the period). It never deletes or changes items the owner added by hand, and never items she ticked in the app.
5. **Errors:**
   - A missing or expired token gives «Lidl Plus: увійдіть знову» with a link to Підключення. The CRM shopping list keeps working.
   - Network or API errors give a plain error message. No 500.
   - All requests are rate-limited (≤ 1 request/s), with a timeout of 10 s.
6. **Tests:** a fake Lidl shopping-list server in tests. Recorded request and response fixtures are built from the PR's shapes. No live calls in tests.
7. **Live check at deploy:** with the owner's token, list her lists, send 1 test item, read it back, then delete only that test item.

## Out of scope
Pulling items from Lidl Plus into the CRM. Catalog (ProductCatalog) items. Coupons.
