# Plan: two cakes in one chat are two orders and two correct cards

**Goal:** one agreement with several cakes gives one correct card per cake, and each card becomes its own order.
**Spec:** docs/compound-v/specs/2026-12-16-several-cakes.md. **Stack:** Node 22, TypeScript, Fastify, better-sqlite3, zod 4, OpenAI Responses API. **Start:** `npm run dev`; browser tests start it through `scripts/e2e-server.sh` (port 3999).

## Research

| DR# | Requirement (observable, testable) | Source | Acceptance row |
|---|---|---|---|
| DR1 | The answer schema's root is an object (not an array), every field required, and the list of cakes fits the enum limit (1000 values per schema) | https://developers.openai.com/api/docs/guides/structured-outputs.md (read 2026-12-16) | A1 |
| DR2 | Personal data stay accurate: a wrong card (glued cakes) is withdrawn when the right reading arrives, not kept beside it | GDPR art. 5(1)(d), https://www.legislation.gov.uk/eur/2016/679/article/5/data.html | A9 |
| DR3 | Only what is needed goes to the processor: the new context sent to OpenAI (waiting cards) holds cake, weight and date, no name or phone | GDPR art. 5(1)(c), same page | A15 |

**Open.** None blocks. Assumed: identical twice-returned entries are one cake unless the model numbers them as separate cakes (`copy`). No new dependency; zod 4 is already installed (number-literal lists become `enum`, checked locally).

## Constraints

Rules map
- One validation and write path for orders: `validateOrderInput` / `createOrder` (src/domain/orders.ts:90, :200). The agreed price goes through it, not beside it. `unit_price_cents` exists; `updateOrder` keeps it unless the cake changes.
- Proposals are made only in `runChat` (src/domain/proposals.ts:88), confirmed only in `confirmProposal`.
- «Never again» (reject): `negative_examples.fingerprint`; accepted cards are not proposed again (same fingerprint). Fingerprint = cake id or name + date: kept, so old rows stay recognised.
- The AI reads only free messages, at most 30: `windowMessages` (src/domain/messageLinks.ts:11). Linking: `linkUpTo`; rejecting: `markHandled`.
- The form is parsed by `inputFromBody` (src/web/views/orders.ts:60); notes ≤ 2000, control characters refused (`cleanText`).

Operations map
- Create from card 1 links all the messages to order 1 → card 2 must survive, and order 2 shows its quote from its own proposal.
- Reject card 1 marks the messages handled → card 2 survives. Snooze: per card, unchanged.
- Delete an order → its accepted card goes by cascade, its messages are free again (unchanged).
- Erase / retention: `DELETE FROM proposals WHERE chat_id` (src/domain/privacy.ts:19) covers the new payload fields; notes are cleared by `anonymiseOrders`.
- History import (`maybe_existing`), daily safety net `recheckGated`, forced check (src/web/routes/chats.ts:231): all go through `runChat`.
- Archive a cake: it leaves the enum; an old card with it opens with «оберіть торт» (as now).
- The AI call is asynchronous: an order may be created while it runs, so open orders, cards and links are re-read in one transaction after the answer.

Guards map: no new route in production. The confirm route keeps its token, origin check and error page; the test hook `/__test/agreements` exists only in fakes mode, like its siblings.

Decisions of the builder
- `Agreements = { orders: Agreement[] }`; new fields `wishes`, `agreedPriceEur` (per kg, or per piece), `copy` (1, 2… for identical cakes). The request schema has the id enum; the reply is parsed leniently so one unknown id does not lose the whole answer.
- The server guards the price: kept only when the number stands in one of OUR messages that is not a price list (4 or more amounts) and differs from the list price.
- A card remembers the messages it was made from (`src` inside the payload JSON; no migration). It is replaced only when the new reading produced at least one other card, none of its messages has been linked or handled since, and its quoted sentence is still in the window. An empty reading withdraws nothing.
- Cards whose messages already belong to an order are passed to the model as «Waiting» so that «make it 2 kg» updates them.
- The agreed price is bound to its cake: choosing another cake hides the field and the list price applies.

## Acceptance

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| A1 | The request schema is an object with a list; cakeId is an enum of exactly the current ids, or null; an archived cake is absent; an empty catalogue gives null only; every field required | test: `agreement_schema_enum_of_current_cakes` | spec 2, DR1 |
| A2 | The prompt says: one cake per entry, weight applies to each cake, names in any language map to the list, a variation is a wish, price only from the owner's words | test: `agreement_prompt_rules` | spec 1, 2, 4 |
| A3 | The owner's chat gives exactly two cards: «Червоний оксамит» and «Медовик», 1.5 kg each, 2026-12-19; the first has 45 €/kg and the cherry wish; two notifications naming one cake each | test: `two_cakes_two_cards` | spec 3, 9 |
| A4 | The same chat five minutes later with one more message: still two cards, no new notification | test: `reading_again_adds_nothing` | spec 6 |
| A5 | Three cakes give three cards; a kg cake plus macarons in pieces gives both, the second in pieces; two dates give two dates | test: `three_cakes_pieces_and_dates` | edge cases |
| A6 | Server check: unknown or archived id → no id; a name equal to a listed cake gets its id; a glued name of two listed cakes becomes two entries; only a completely equal entry is dropped; two identical numbered cakes stay two | test: `server_checks_entries` | spec 2, edge |
| A7 | 10 entries give 10 cards, 11 give 10 | test: `entries_cut_at_ten` | edge, R2 |
| A8 | A card matches when the date is equal or one is missing; another date is another card; a cake not in the list matches by normalised name; a known date is not lost | test: `card_matching_rules` | spec 6 |
| A9 | Two old glued cards (payload without new fields) disappear when the correct two arrive; a cake the client dropped disappears; an empty reading withdraws nothing | test: `glued_cards_replaced`, `dropped_cake_replaced`, `empty_reading_keeps_cards` | spec 6, 11, DR2 |
| A10 | Create the first order → the next reading neither dismisses the second card nor makes it a change nor a new card; then the second is created; two orders, one chat | test: `confirm_first_read_again_confirm_second` | spec 7 |
| A11 | The second order's page shows its quote and a link to the same chat | test: `second_order_shows_quote_and_chat` | spec 7 |
| A12 | Rejecting one cake leaves the other open and confirmable; the rejected one does not return; snoozing one leaves the other | test: `reject_and_snooze_per_cake` | spec 6 |
| A13 | Price 45 when the list says 40 is kept; equal to the list, zero or negative → dropped; only in the client's words, only in a price list, a prepayment → kept as «check the price», never applied by itself | test: `agreed_price_guard` | spec 4, review F3 |
| A14 | The form starts with 45, names the list price 40, the price can be changed; the order stores it; the catalogue price stays; emptied → list price; 0 → error; another cake → its list price; an edit of the order keeps the price | test: `agreed_price_form` | spec 4 |
| A15 | «Медовик 2 кг» after the first order exists updates the waiting card; only a «change» moves its day; what is sent about it is only cake, weight, date | test: `waiting_card_updated_not_change` | spec 7, DR3, review F2 |
| A16 | No time in the chat: 12:00 and plain words that it was not agreed; with a time, no such words | test: `time_not_agreed_note` | spec 5 |
| A17 | The wish is on both cards (home, chat) in Ukrainian and in the order's notes | test: `wish_on_card_and_notes` | spec 3 |
| A18 | One reading with a change to order 1 and a new cake gives one change card and one new card; changes to two orders give two change cards, each on its order | test: `change_and_new_cake_together` | spec 8 |
| A19 | A payment with two open orders gives one paid card, also when the model returns two | test: `one_paid_card` | spec 8 |
| A28 | «Оплатила» while two cards are open and no order exists yet changes nothing: both cards, messages and notifications stay as they were | test: `paid_without_order_changes_nothing` | spec 8, lead |
| A20 | A cake added after the first order is a new card even without the model's «separate» flag | test: `cake_added_after_first_order` | edge |
| A21 | A card stored before this release opens and is confirmed | test: `old_payload_confirms` | spec 10 |
| A22 | History import of two future cakes gives two «можливо, вже замовлення» cards | test: `history_two_cakes` | edge |
| A23 | The same form sent twice gives one order; a card replaced while its form was open answers 409 with plain words and creates nothing; its old link leads to the chat | test: `double_submit_and_replaced_card` | edge, U4 |
| A24 | An order created while the AI was reading: its cake is not proposed again, the other card stays | test: `order_created_during_reading` | D3 |
| A25 | Browser, laptop and iPhone: two cards → create the first → the second is still right → create the second | live: `several-cakes.spec.ts › two cakes, two orders`, `several-cakes-iphone.spec.ts › two cakes, two orders` | spec Checks |
| A26 | Browser: choosing another cake hides the agreed price and the price block uses the list price | live: `several-cakes.spec.ts › agreed price belongs to its cake` | spec 4 |
| A27 | Existing proposal, link, gate, privacy tests pass unchanged; nothing is sent to the client | test: whole suite, `change_never_autosends` | R3, spec 9 |
| A29 | Two cakes of one kind that differ in wish, recipient, time, decor or packaging are two numbered cards, also when read again in another order; the very same entry twice is one | test: `same_cake_different_details_two_cards` | review F1 |
| A30 | A wish worded differently on every reading gives no second card and no second notification | test: `reworded_wish_same_card` | review F1 |
| A31 | One more cake of the same kind for another day, with or without the «separate» flag, leaves the waiting card as it was and gets its own card and notification; read again: no third | test: `separate_order_keeps_waiting_card` | review F2 |
| A32 | «Instead of Medovyk, Esterházy» about a waiting card makes a card of its own, no change of another order | test: `waiting_cake_replaced_by_another` | review F2 |
| A33 | Total, prepayment, box, delivery amounts and several named cakes do not make a price list: 45 is applied; those amounts are never applied; a doubtful price never replaces a clear one | test: `totals_are_not_a_price_list` | review F3 |
| A34 | The form shows a doubtful price as «Перевірте ціну» with both prices; saved untouched, the catalogue price counts | test: `doubtful_price_is_shown` | review F3 |
| A35 | A card whose sentence was not found stays when any of its messages left the window; with all in view it is withdrawn | test: `card_kept_when_messages_left_window` | review F4 |
| A36 | «Not an order» in one chat does not hide the same cake and day in another; it still holds in its own | test: `rejection_stays_in_its_chat` | review F5 |
| A37 | A card is not withdrawn when its replacement was suppressed | test: `suppressed_entry_keeps_old_card` | review F5 |
| A38 | The same cake for the same day after the first order (copy 2, «separate», or both) is a new card, the first order is untouched; read again: no copy | test: `same_cake_same_day_after_first_order` | review F6 |
| A39 | A cake not in the catalogue after the first order is a new card without the flag, with the same or another weight | test: `unlisted_cake_after_first_order` | review F7 |
| A40 | The confirm form's dark banner: channel and client on their own line, the hint in the light tone | test: `form_banner_readable`, live: `several-cakes.spec.ts › two cakes, two orders` | review, visual |

## Checklists

R1 → A1–A24. R2 → A7, A8, A13. R3 → A10, A12, A21, A22, A27. R4 n.a. — only limit is the spec's 10 entries → A7. R5 → A9, A15; no new public page.
D1 → A14 (catalogue price unchanged, order keeps its own). D2 → A9, A12, A23. D3 → A23, A24. D4 → A6, A8 (ids, not names). D5 n.a. — dates are stored as before, no clock rule changes.
V1 → wishes and price live in the proposal and the order, same purpose and retention. V2 n.a. new copies — the proposal row is erased with the chat (existing test `erase_clears_new_data`). V3 → A15; no new logs.
S1 n.a. — no secret. S2 n.a. — one owner, no new object access. S3 n.a. S4 n.a. — no new route. S5 → confirm keeps its token (existing `create_requires_form_token`). S6 n.a. S7 → A14 (price), A6 (model output). S8 → html`` escapes everything, queries parameterised.
U1 → A23. U2 → A14. U3 → A25 (labels), shared `field()`. U4 → A14, A23, A24.

## Tasks

1. **Contract.** `src/ai/client.ts` (fields, `Agreements`, `agreement(): Promise<AgreementT[]>`, `FakeAi.agreements` queue), `src/ai/openai.ts` (prompt, `agreementSchema`, request schema), `tests/openai.test.ts` (answer shape only). A1, A2.
2. **Reading.** `src/domain/agreementEntries.ts` (pure: normalise, match, price guard), `src/domain/proposals.ts` (routing, matching, replacing). `tests/severalCakes.test.ts`. A3–A10, A12, A13, A15, A18–A22, A24.
3. **Form, cards, order.** `src/domain/orders.ts` (`unitPriceCents`, link event), `src/web/views/orders.ts`, `src/web/routes/orders.ts`, `src/web/routes/chats.ts`, `public/app.js` (hide the price for another cake). `tests/severalCakesWeb.test.ts`. A11, A14, A16, A17, A23.
4. **Browser and docs.** `src/demo.ts` hook, `e2e/several-cakes*.ts`, screenshots at 390 and 1280 px in `.tmp/shots/`, short lines in `DESIGN.md` and `OPERATOR.md`. A25, A26.

Done when `test_cmd` and the two new browser specs pass.

## Task → model

| Task | Model | Why |
|---|---|---|
| 1–4 | opus | one context, decisions in each |

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npm run e2e",
 "is_web": true,
 "change_set": ["src/ai/client.ts", "src/ai/openai.ts", "src/domain/agreementEntries.ts", "src/domain/proposals.ts", "src/domain/orders.ts",
                "src/web/views/orders.ts", "src/web/routes/orders.ts", "src/web/routes/chats.ts", "src/demo.ts", "public/app.js",
                "tests/openai.test.ts", "tests/severalCakes.test.ts", "tests/severalCakesWeb.test.ts",
                "e2e/several-cakes-kit.ts", "e2e/several-cakes.spec.ts", "e2e/several-cakes-iphone.spec.ts", "DESIGN.md", "OPERATOR.md"],
 "budget_usd": 7, "timeout_s": 1800}
```
