# Jev gate, messages linked to orders, reply language, translations, dictation, ingredients in the order

Goal: a cheap Jev decision gate in front of OpenAI agreement extraction, with chat messages owned by orders; replies in the client's latest language with Ukrainian translations of incoming messages and dictation in any language; the separate «Приготування» page replaced by an ingredients block inside the order and merged-cake pages.

Specs: `docs/compound-v/specs/2026-12-11-jev-agreement-gate.md`, `docs/compound-v/specs/2026-12-12-reply-language.md`, plus the coordinator's owner decision of 2026-12-12 (below, "Owner change C1").
Stack: Node 22, TypeScript (tsc --noEmit), Fastify 5 server-rendered pages, better-sqlite3, zod 4, node:test, Playwright. Started with `npm start` (web) and `npm run worker`; tests run the web process in fakes mode (`scripts/e2e-server.sh`).

### Owner change C1 (coordinator, 2026-12-12, overrides the spec's cooking items)
«Какие нахуй галочки? И может нам вообще не нужно отдельное "Приготування"? Может это просто должно быть внутри самого заказа?» — decided yes:
- remove the «Приготування» list page, its «Ще» entry, the cake page, ticks (routes, UI, storage, POST) and the Wake Lock / what-if; a migration drops `cooking_ticks`;
- the order page shows «Інгредієнти на <вага>» with the scaled amounts (same scaling and rounding, `src/domain/cooking.ts` keeps the calculation);
- a merged bake page shows the block for the bake's total weight; each merged order's page shows the block for the whole bake with «спільний торт: N кг» and a link to the bake;
- read-only, phone-readable.
- Of the five cooking lows, only two still apply and are fixed: the 200-character name cap counted by code point (emoji-safe), and tiny amounts («0 г» / contradicting «точно»). Lows 1 (doubled «Помилка:» title on the what-if), 4 (bad `?w=`) and 5 (orphan ticks) disappear with the page.

## Research

### Domain requirements (Jev, official docs only; jevai.net and defapi.org never used)

| DR# | Requirement (observable, testable) | Source (opened 2026-12-12) | Acceptance row |
|---|---|---|---|
| DR1 | The gate calls `POST https://api.typesafe.ai/v1/systemone` with `Authorization: Bearer <TYPESAFE_API_KEY>`, JSON body `{model:"jev-latest", state, questions}`; no other host | https://docs.typesafe.ai/api/system-one.md | A1 |
| DR2 | Each question is `{type:"noul", instructions, criteria:{true,false}}`; the answer is `answers.<name>.noul` ∈ [0,1], probability of yes; a missing or out-of-range value is a failure (fallback) | https://docs.typesafe.ai/primitives/noul.md | A1, A9 |
| DR3 | Usage `usage.input_tokens` is billable at $0.042 per million input tokens, output free; the cost lands in the AI budget in € | https://docs.typesafe.ai/models.md | A13 |
| DR4 | 64k tokens per request, 32k per question (default context): the state is capped (≤ 30 messages × ≤ 2000 chars, ≈ 60k chars ≪ 64k tokens) | https://docs.typesafe.ai/models.md | A4 |
| DR5 | 429 (rate limit) and 529 (overloaded) are retried later, never immediately; `retry-after` honoured when present, else a 60 s back-off; 400/401/413/415/422 are request faults (fallback, status «помилка») | https://docs.typesafe.ai/api/errors.md | A10, A11 |
| DR6 | Phrase each noul so high = yes; one question per noul; several nouls in one request | https://docs.typesafe.ai/primitives/noul.md | A1 |
| DR7 | `jev-latest` alias may move; the response's `model` (e.g. `jev-1.14.0`) is recorded with the usage row | https://docs.typesafe.ai/models.md | A13 |
| DR8 | Personal data minimisation to the processor: the state holds only message text, voice transcripts, date/time, direction and open-order cake/date/status; never the chat title, client name, phone or handle | spec §3 State; https://docs.typesafe.ai/models.md (not trained on requests; retention not stated) | A3 |
| DR9 | OpenAI transcription without a `language` field auto-detects the spoken language | prior plan `2026-12-11-openai-lidl-photos-slices.md` (developers.openai.com speech-to-text, read 2026-12-11) | A31 |

### Open owner facts (safe default assumed)
- O1 Jev retention / GDPR terms (DPA on typesafe.ai not checked): default = minimised state (DR8), key optional; the owner reads the DPA before setting the key.
- O2 Jev quality on Portuguese/Ukrainian chats is undocumented: default threshold 0.35 (owner's call), daily OpenAI safety net, «Перевірити ще раз»; live check at deploy is open real-world row A44.
- O3 Retry-after on 429/529 is in the spec but not in the errors page: default = honour it when present, else 60 s.
- O4 Translations run only for chats that may go to AI (`chatAllowsAi`: not hidden, not erased, prefilter hit or linked client), as all background AI does (A33/A34 of the base plan).

### Libraries
No dependency added or changed. Jev is called with the built-in `fetch`.

## Constraints

### Rules map
- Chats that may go to AI: `chatAllowsAi` `src/domain/sync.ts:94`. The gate, the window and translations go through it.
- The proposal write path and dedupe: `runChat` insert/fingerprint `src/domain/proposals.ts:80-97`; negatives `:84`; history → `maybe_existing` `:98-101`; A19 closed order note `:108-113`. The gate is added in front of `ai.agreement` inside `runChat`, never beside it.
- Order creation and linking: `createOrder` `src/domain/orders.ts:170`, link today at `:210-213` (links ALL unlinked messages). Changed to "up to" an anchor id; still the single place for create-links.
- Change confirm: `applyChange` `src/domain/proposals.ts:174`; reject: `rejectProposal` `:165`; snooze `:158`.
- Ingest auto-links new messages to the latest order `src/domain/sync.ts:60-62` — removed (spec: messages belong to an order only on create/confirm/manual link). Edit/delete flags of linked messages stay `:45-53`.
- Delete order unlinks messages `src/domain/orders.ts:373`; cancel dismisses open proposals `:361`.
- Settings validated by zod `src/domain/settings.ts:8`; saved via `saveSettings` `:79`; form `src/web/routes/core.ts:162-215`.
- Budget ledger `recordUsage` `src/ai/budget.ts:35` (soft, warns at 80/100 %).
- Config fails closed `src/config.ts:59`; API-key placeholder check `:42`.
- Reply language default today: sticky `chat.lang` `src/domain/reply.ts:22-27` — no longer decides the default.
- Scaling: `orderQuote` `src/domain/orders.ts:113`, `bakeOnlyQuote` (`src/domain/bakes.ts`), rounding `practical` `src/domain/cooking.ts:25`.
- Product name cap `PRODUCT_NAME_MAX` `src/web/routes/catalog.ts:45`, checks `:71`, `:188`; HTML maxlength `:121,:131,:263`.

### Operations map (what each existing operation does with the new data)
- Ingest new message: no auto link (A16). Edit of a message: its stored translation is cleared and re-made (A27).
- Erase chat / erase client `src/domain/privacy.ts:14`: messages (with translations, links, handled marks) are deleted; `chats.jev_last` and `gate_skipped_on` cleared (A35). Ledger re-apply after restore clears them too (same function).
- Export client `src/domain/privacy.ts:99`: messages include `translation_uk` and `order_id` (A36).
- Hide chat: no gate, no translation, recheck refused (A34).
- Delete order: its messages become unlinked again (existing `:373`, A20). Cancel order: links kept (the conversation was about it) (A21).
- Confirm new proposal / manual order from chat: link up to the anchor / creation moment (A17, A18). Apply change: link up to anchor (A19). Paid proposal «Підтвердити оплату»: accepted + link up to anchor (A19). Reject: handled up to anchor (A22). Snooze: nothing changes.
- Background pass `src/pipeline.ts:17`: gate → OpenAI; translations; daily safety net in worker `daily()` `src/worker.ts:64` (A14).
- Migration of existing data (A23); drop `cooking_ticks` (A40).
- Merge / unmerge bake: the ingredients block follows the current bake (A38, A39).
- Budget page/settings: Jev and translation costs counted (A13, A28).

Multi-step flows and re-checks: proposal card → confirm: `confirmProposal` already re-reads the proposal in its transaction; linking uses the proposal's stored anchor inside the same transaction, and only messages still unlinked are linked (a message the owner linked elsewhere meanwhile is not stolen) (A17). Manual link: the order must still belong to this chat at commit (A24).

### Guards map (nearest sibling: `POST /chats/:id/hide`, `/proposals/:id/reject`)
Session hook + CSRF hook in `src/web/app.ts:79-97` apply to every route; `idParam` 404 on bad ids `app.ts:159`; Cache-Control no-store on all pages `app.ts:84`. New routes `POST /chats/:id/recheck`, `POST /chats/:id/messages/:mid/link`, `POST /chats/:id/messages/:mid/unlink`, `POST /proposals/:id/paid`, `POST /more/connections/jev/check` get the same (A25, A26). GETs never change state.

### Branches
Key set / not set (A2, A12); fakes mode uses the in-process fake Jev server (A43); live vs backfill (history keeps OpenAI, no gate) (A15); chat allowed / hidden / erased (A34); draft language auto / manual / Ukrainian (A29, A30); order single vs merged bake, open / closed / cancelled (A37–A39).

## Acceptance

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| A1 | With a key, a live chat update sends one POST to `https://api.typesafe.ai/v1/systemone` with `Bearer` key, `model: jev-latest`, two noul questions `agreed` and `change_or_paid` each with instructions and criteria | test: `jev_request_shape` | DR1, DR2, DR6, spec §3 |
| A2 | Without `TYPESAFE_API_KEY` no Jev call is made and OpenAI decides exactly as before | test: `gate_off_without_key` | spec §1 |
| A3 | The Jev state is plain lines `[YYYY-MM-DD HH:MM] клієнт:` / `ми:` with text and voice transcripts plus open orders (cake, date, status); it contains no chat title, client name or phone | test: `jev_state_minimised` | DR8, spec §3 |
| A4 | The window is the unlinked, unhandled, not-deleted messages, at most the latest 30: 29 → 29 sent, 30 → 30, 31 → the latest 30; OpenAI gets the same window | test: `window_30_boundary` | spec §2 Window, DR4 |
| A5 | No unlinked unhandled messages → neither Jev nor OpenAI is called | test: `window_empty_skips_both` | spec §2 |
| A6 | Score ≥ threshold routes to OpenAI: threshold 0.35, agreed 0.34 & change 0.34 → OpenAI skipped; agreed 0.35 → OpenAI runs; 0.36 → runs; change_or_paid 0.35 alone → runs | test: `gate_threshold_boundaries` | spec §3 Routing, §4 |
| A7 | A proposal created after the gate shows «впевненість N%» (the routing score, rounded) on the chat card | test: `proposal_card_confidence` | spec §3 |
| A8 | «Поріг Jev» is editable in Settings → ШІ: −0,01 refused, 0 ok, 1 ok, 1,01 refused; the new value applies to the next update without restart; default 0,35 | test: `jev_threshold_setting` | spec §4, D1 |
| A9 | Jev failure (network error, 500, 401, malformed answer, timeout) → OpenAI runs for that update; the log line holds the error code only (no key, no message text) | test: `gate_failure_falls_back` | spec §6, DR2, V3 |
| A10 | Timeout is 5 s: an answer after 30 ms with a 50 ms timeout is used; after 70 ms it falls back; the default timeout is 5000 ms | test: `jev_timeout_5s` | spec §6 |
| A11 | 429/529 with `retry-after: 30`: no Jev call before 30 s (29 s still skipped, OpenAI runs), Jev is called again at 30 s; without the header the pause is 60 s | test: `jev_retry_after` | DR5, O3 |
| A12 | Підключення shows a Jev row: «не задано» without a key, «працює» after a success, «помилка» with the code after a failure — one warning, not one per failure; «Перевірити ключ» sends one harmless request and shows the result | test: `connections_jev_row`; live: `jev.spec.ts › connections row and key check` | spec §6, §8 |
| A13 | Jev usage counts in the AI budget: 120 input tokens at $0.042/M × usdToEur is stored as one `gate` usage row with the response model; the price per million is editable in Settings (default 0,042) | test: `jev_cost_in_budget` | DR3, DR7, spec §7 |
| A14 | Daily safety net: a chat gated "no" gets the normal OpenAI check in the worker's daily pass, and its gated mark is cleared; a chat not gated is not re-checked | test: `daily_safety_net` | spec §5 |
| A15 | History import (backfill) is not gated and still only proposes `maybe_existing` | test: `history_not_gated` | spec §2 Kept |
| A16 | A new incoming message is not linked to any order automatically, even when the chat has an open order | test: `ingest_no_autolink` | spec §2 |
| A17 | Confirming a new-order proposal links the chat's unlinked messages with id ≤ the proposal's anchor to the new order; a message after the anchor stays unlinked; a message the owner had linked to another order stays there | test: `confirm_links_up_to_anchor` | spec §2 Link on create |
| A18 | «Замовлення» from a chat (manual) links every unlinked message existing at creation; later ones stay unlinked | test: `manual_order_links_existing` | spec §2 |
| A19 | Applying a change proposal, and «Підтвердити оплату» on a paid proposal, link unlinked messages ≤ anchor to that order; the paid proposal becomes accepted and the owner lands on the order's payment card | test: `change_and_paid_link` | spec §2 Link on confirmed change |
| A20 | Deleting an order (created by mistake) unlinks its messages so they enter the window again | test: `delete_order_unlinks` | R3 |
| A21 | Cancelling an order keeps its links | test: `cancel_keeps_links` | R3 |
| A22 | Rejecting a proposal («Це не замовлення») marks unlinked messages ≤ anchor handled; the next update with no new messages proposes nothing and Jev/OpenAI see only later messages | test: `reject_marks_handled` | spec §2 Link on reject |
| A23 | Migration: for every order with a chat, the chat's messages up to its created_at belong to the earliest such order; messages after the last order are unlinked; old auto-links after creation are undone | test: `migration_relinks_existing` | spec §2 Existing data |
| A24 | Message menu «Привʼязати до замовлення…» links a message to one of this chat's orders; an order of another chat → 400, a message of another chat → 404; «Відвʼязати» unlinks, clears handled and lets the AI look again | test: `manual_link_unlink`; live: `jev.spec.ts › link and unlink a message` | spec §2 Owner control |
| A25 | All new POST routes refuse without a session (401) and cross-site (403); GET on them → 405 | test: `new_routes_guarded` | S2, S4, S5 |
| A26 | «Перевірити ще раз» forces the OpenAI check for this chat even when the gate said no, refuses a hidden chat (409) and says «Нічого нового» when the window is empty | test: `recheck_forces_openai`; live: `jev.spec.ts › recheck` | spec §5 |
| A27 | Incoming non-Ukrainian messages in allowed chats get «Переклад: …» under the bubble; the fast model is called once per message and the translation stored; Ukrainian or Russian text (local check or model answer) is not translated; an edited message is translated again | test: `incoming_translation_once` | reply spec §3 |
| A28 | Translation cost is a `translate` usage row in the budget; hidden or erased chats are never sent | test: `translation_privacy_and_cost` | reply spec §3 |
| A29 | Reply language: the default selector value is «Як у клієнта (авто)»; the draft is written in the language of the client's messages after our last outgoing (pt after an earlier en conversation) and the old `chat.lang` no longer decides; a manual pick overrides it for that draft | test: `reply_lang_auto_latest` | reply spec §1 |
| A30 | The draft shows the Ukrainian translation under it, except when the draft is Ukrainian | test: `draft_uk_translation_rule` | reply spec §2 |
| A31 | Dictation: the transcription request carries no language (auto-detect); the transcript is translated into the reply language (auto from the client's messages, or the picked one); transcript, draft and Ukrainian back-translation are shown; the mic button sits beside «Згенерувати відповідь» | test: `dictation_any_language`; live: `chat.spec.ts › generate and send reply` | reply spec §4, DR9 |
| A32 | Fakes mode shows translations, auto language, the gate scores in the chat's AI details and the Jev row (demo) | live: `jev.spec.ts › demo shows gate and translations` | reply spec §5 |
| A33 | Order page lists «Переписка щодо замовлення» with its linked messages (direction, time, text) | test: `order_page_conversation`; live: `jev.spec.ts › link and unlink a message` | spec §2 |
| A34 | Hidden chat: no Jev call, no OpenAI call, no translation | test: `hidden_chat_never_sent` | spec §3, reply §3 |
| A35 | Erasing a chat removes its messages, translations, links and handled marks and clears `jev_last` / `gate_skipped_on`; a restore that re-applies the ledger does the same | test: `erase_clears_new_data` | V2 |
| A36 | Client export includes each message's Ukrainian translation and order link | test: `export_includes_translation` | V2, GDPR 15 |
| A37 | Order page shows «Інгредієнти на 1,5 кг» with the same amounts as the old cooking calculation (`practical` of `orderQuote`); a cake without a recipe shows a «Додати рецепт» link; a cancelled order shows no block | test: `order_ingredients_block` | C1 |
| A38 | Merged bake page shows the block for the bake's total weight | test: `bake_ingredients_block` | C1 |
| A39 | A merged order's page shows the block for the whole bake with «спільний торт: N кг» and a link to `/bakes/<id>`; after unmerge it shows its own weight | test: `merged_order_shows_bake_block`; live: `cooking.spec.ts › ingredients inside the order` | C1 |
| A40 | `/cooking`, `/cooking/order/:id`, `/cooking/bake/:id` and their tick POSTs are gone (404); «Ще» has no «Приготування» entry; the `cooking_ticks` table no longer exists after migration | test: `cooking_page_removed` | C1 |
| A41 | Tiny amounts: need 0,049 г → «менше 0,1 г» with «точно 0,049 г»; 0,05 → «0,1 г»; 0,051 → «0,1 г» «точно 0,051 г»; 0,0004 г → «точно 0,0004 г» never «0» | test: `tiny_amounts_rounding` | spec lows 3 |
| A42 | Product name cap counts code points: 199 and 200 emoji accepted, 201 refused with «Назва до 200 символів»; the HTML field does not cut 200 emoji | test: `name_cap_code_points` | spec lows 2 |
| A43 | The app starts without `TYPESAFE_API_KEY`; in production a placeholder key (`your-key`, `xxxx…`, `changeme`) refuses to start; fakes mode uses the in-process fake Jev server, never the network | test: `config_typesafe_key` | S1 |
| A44 | Live check at deploy: with the owner's key, a few real chats are gated and compared with OpenAI's decision | open real-world row (deploy) | spec §9 |
| A45 | Existing tests stay green; the screenshot check of chat, order and connections pages passes | test: whole `test_cmd`; live: `design.spec.ts` | R3, DESIGN.md |

## Checklists

- R1 applies → A1–A33 (each spec rule is a row; C1 rows A37–A42). Spec item 6 "single warning" read as one status in Підключення (A12).
- R2 applies → A4 (30), A6 (0.35, ≥), A8 (0..1), A10 (5 s), A11 (retry-after), A41 (rounding), A42 (200).
- R3 applies → A16–A23, A20, A21, A35, A36, A45; gate inside `runChat`, links inside `createOrder`/`applyChange`/`rejectProposal`.
- R4 applies → threshold and timeout are spec values; the 60 s back-off without retry-after is the builder's call (O3) and never blocks OpenAI (A11).
- R5 applies → DR1–DR9 rows; privacy of the new processor A3, A34; retention open O1.
- D1 applies → A8, A13 (threshold and price editable, no restart); links editable by the owner A24.
- D2 applies → proposal states open/snoozed/accepted/rejected; paid proposal new transition open→accepted (A19); message link states unlinked → linked / handled → unlinked (A22, A24).
- D3 applies → A17 (double confirm still one order, existing `double_confirm_one_order`), link by anchor inside the confirm transaction.
- D4 applies → links by message id and order id, never by text (A17, A24).
- D5 applies → Jev state lines in Lisbon local time via `localDate/localTime` (A3); daily safety net by Lisbon date (A14).
- V1 applies → new fields: `messages.translation_uk` (purpose: owner reads foreign messages; retention = the message's), `messages.handled`, `chats.jev_last` (scores only, no text), `proposals.confidence`. OPERATOR.md lists them. → A35, A36.
- V2 applies → A35, A36.
- V3 applies → A3, A9 (no key or content in logs), pages already no-store.
- S1 applies → A43.
- S2 applies → A24 (order must belong to the chat), A25.
- S3 n.a. — sessions unchanged.
- S4 applies → A25, A40.
- S5 applies → A25.
- S6 n.a. — no public route; all new routes are behind the owner's session; Jev check is a single owner action.
- S7 applies → A24 (ids validated), A8 (range), translations capped at 4000 chars.
- S8 applies → translations and scores rendered through `html` escaping; SQL parameterised (A27 asserts escaped `<b>`).
- U1 applies → A26 («Нічого нового»), A37 (no recipe), A12 (status states).
- U2 applies → A8 (settings error summary), A24 (bad order id error).
- U3 applies → mic button with label and 44 px target, menu keyboard-reachable (`details/summary`) → A31, A24 live.
- U4 applies → A7 (confidence shown is the stored one), A19, A26.

## Tasks

### T1 Jev client, fake server, config, settings, budget
Files: `src/ai/jev.ts` (new: `JevClient`, `JevHttp`, `JevError`, `gateQuestions`), `src/ai/jevFake.ts` (new: `fakeJev()` in-process HTTP-shaped fake: checks auth, schema → 422, scripted statuses/delays/retry-after, keyword scores), `src/config.ts` (`typesafeKey: string | null`), `src/domain/settings.ts` (`jevThreshold` 0..1 default 0.35, `jevUsdPerMTok` default 0.042), `src/ai/budget.ts` (Task `gate`), `.gitignore` unchanged (already covers outputs).
Rows: A1, A9, A10, A11, A13, A43, A8 (schema part).
Tests (`tests/jev.test.ts`, `tests/config.test.ts`): `jev_request_shape`, `gate_failure_falls_back` (client part: each failure → `JevError` code), `jev_timeout_5s`, `jev_retry_after`, `jev_cost_in_budget`, `config_typesafe_key`.
Done when: `bash scripts/n22.sh npm test` green.

### T2 Messages belong to orders; gate in runChat; safety net; migration
Files: `src/db/migrations.ts` (12: columns + relink; 13: drop `cooking_ticks`), `src/domain/sync.ts` (no auto link; edit clears translation), `src/domain/messageLinks.ts` (new: `linkUpTo`, `markHandled`, `linkMessage`, `unlinkMessage`, `windowMessages`), `src/domain/orders.ts` (`createOrder` ctx `linkUpTo`), `src/domain/proposals.ts` (window, gate, confidence, change/paid/reject links, `acceptPaid`, `recheckGated`, force), `src/ai/client.ts` (Agreement `orderId`; fake reads cake from open-order context), `src/ai/openai.ts` (prompt lists open orders), `src/pipeline.ts`, `src/worker.ts`, `src/main.ts`, `src/web/app.ts` (`jev` in deps), `src/domain/privacy.ts`.
Rows: A2–A7, A14–A23, A34, A35, A36.
Tests (`tests/gate.test.ts`, `tests/links.test.ts`, existing `tests/proposals.test.ts` updated only where the link rule changed by spec): `gate_off_without_key`, `jev_state_minimised`, `window_30_boundary`, `window_empty_skips_both`, `gate_threshold_boundaries`, `daily_safety_net`, `history_not_gated`, `hidden_chat_never_sent`, `ingest_no_autolink`, `confirm_links_up_to_anchor`, `manual_order_links_existing`, `change_and_paid_link`, `delete_order_unlinks`, `cancel_keeps_links`, `reject_marks_handled`, `migration_relinks_existing`, `erase_clears_new_data`, `export_includes_translation`.
Done when: `test_cmd` green.

### T3 Chat UI: confidence, AI details, recheck, message menu, paid confirm, order conversation, Підключення and Settings
Files: `src/web/routes/chats.ts`, `src/web/routes/orders.ts`, `src/web/routes/core.ts`, `src/web/ui.ts` (if a small helper is needed), `public/app.css`, `public/app.js`.
Rows: A7, A8, A12, A24, A25, A26, A33.
Tests (`tests/gateWeb.test.ts`): `proposal_card_confidence`, `jev_threshold_setting`, `connections_jev_row`, `manual_link_unlink`, `new_routes_guarded`, `recheck_forces_openai`, `order_page_conversation`.

### T4 Reply language, incoming translations, dictation
Files: `src/ai/client.ts` (`ReplyInput.lang` may be `auto`; `translate(text, lang|'auto', ctx)` returns `lang`; `translateIn(text)`), `src/ai/openai.ts`, `src/domain/reply.ts` (`latestClientLines`, auto), `src/domain/translate.ts` (new: `translateIncoming`), `src/pipeline.ts`, `src/web/routes/chats.ts`, `public/app.js` (mic beside the generate button, labels), `public/app.css`, `src/demo.ts` (demo messages in pt/en).
Rows: A27–A32.
Tests (`tests/replyLang.test.ts`): `incoming_translation_once`, `translation_privacy_and_cost`, `reply_lang_auto_latest`, `draft_uk_translation_rule`, `dictation_any_language`.

### T5 Ingredients inside the order (C1) and the two cooking lows
Files: delete `src/web/routes/cooking.ts`; `src/domain/cooking.ts` (keep `practical` with the tiny-amount rule; `ingredientsFor(db, order|bake)`; drop list, ticks, what-if), `src/web/views/orders.ts` or `src/web/ui.ts` (`ingredientsBlock()` shared by order and bake pages), `src/web/routes/orders.ts`, `src/web/routes/bakes.ts`, `src/web/routes/core.ts` (Ще entry gone), `src/web/routes/catalog.ts` (code-point cap, maxlength 400), `public/app.js` (tick/what-if/wakelock code removed), `public/app.css`, `tests/cooking.test.ts` (rewritten for C1: the tick/what-if/list tests are removed by the owner's decision, not loosened).
Rows: A37–A42.
Tests: `order_ingredients_block`, `bake_ingredients_block`, `merged_order_shows_bake_block`, `cooking_page_removed`, `tiny_amounts_rounding`, `name_cap_code_points`.

### T6 Browser tests, DESIGN.md, screenshot check, operator guide
Files: `e2e/jev.spec.ts` (new), `e2e/chat.spec.ts`, `e2e/cooking.spec.ts` (rewritten), `e2e/design.spec.ts`, `e2e/buttons.spec.ts` (drop `/cooking`), `DESIGN.md` (Components: chat message menu, AI details, translation line, mic button, ingredients block; «Приготування» entry replaced), `OPERATOR.md` (TYPESAFE_API_KEY, threshold, safety net, links, translations, data inventory), `README.md` (feature line).
Rows: A12, A24, A26, A31, A32, A33, A39, A45.
Done when: `bash scripts/n22.sh npx playwright test --reporter=line` green, screenshots at 1280×800 and 390×844 reviewed.

## Task → model

| Task | Model | Reason |
|---|---|---|
| T1 | opus | error and retry semantics |
| T2 | opus | data ownership and migration decisions |
| T3 | opus | guards and UI states |
| T4 | opus | language routing |
| T5 | opus | removal with data migration |
| T6 | opus | browser assertions and design review |

All built sequentially by the builder (no lanes).

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npx playwright test --reporter=line",
 "is_web": true,
 "setup_cmd": "bash scripts/n22.sh npm ci",
 "change_set": ["src/**", "public/**", "tests/**", "e2e/**", "scripts/**", "DESIGN.md", "OPERATOR.md", "README.md",
                ".gitignore", "playwright.config.ts", "docker-compose.yml", "package.json", "package-lock.json"],
 "budget_usd": 12}
```
