# Абелінья: honest «не вмію», payments question, free questions, name spelling (plan)

Goal: she says «Не розчула» only for noise; an understood request she cannot do gets an honest reply quoting what she heard; a new fixed payments question (`q_paid`); free read-only questions about orders, payments, products and cakes answered from CRM computations; her name spelled «Абелінья» everywhere.

Spec: `docs/compound-v/specs/2026-12-18-abelinha-questions.md` · Run `20261218-123245-run` · Follow-up to plan `2026-12-18-abelinha-voice-assistant.md`.
Stack: Node 22, TypeScript (tsx), Fastify 5, better-sqlite3, zod 4, server-rendered HTML + `public/app.js`; Playwright. Start: `npm start`; tests/e2e run in fakes mode (`scripts/e2e-server.sh`).

## Research

### Domain requirements

| DR# | Requirement (observable, testable) | Source (opened) | Acceptance row |
|---|---|---|---|
| DR1 | Data minimisation: a free question sends OpenAI only the owner's own words and today's date; no CRM row (client names, amounts, chat text) is sent to the model — the server runs the query and words the answer | https://gdpr-info.eu/art-5-gdpr/ (Art. 5(1)(c)) | A18, A19 |
| DR2 | The query answer is a strict structured output: every field required, optional values as `null` unions, `additionalProperties: false`; anything the server cannot use (bad date, unknown name) is normalised or refused by the server, never a 500 | https://developers.openai.com/api/docs/guides/structured-outputs | A20 |
| DR3 | ElevenLabs (already a listed recipient for her spoken replies with names, amounts and dates) now also speaks payment and free answers: OPERATOR.md says so | https://gdpr-info.eu/art-5-gdpr/ (5(1)(a) transparency) | A31 |

**Open (owner facts) and the safe default assumed**
- O1 «за тиждень» = the last 7 Lisbon days including today (not the calendar week). Changes what gets counted; stated in her answer («з 12 по 18 грудня»).
- O2 Payments = prepayments (on the day stored in `prepaid_at`) + balances paid on close (on `closed_at`); refunds of cancelled orders are not subtracted (the prepayment was received). A re-marked prepayment keeps only its latest amount/date (that is what the CRM stores).
- O3 «Скільки заплатила Міра?» without a period = all her payments ever; without a client and period = today.
- O4 The voice already added to ElevenLabs keeps its old account label «Абелинья (…)» until the owner picks a voice again (only visible in the ElevenLabs dashboard); new picks use «Абелінья (…)».

### Library verdicts
No new dependency. The query call reuses `OpenAiClient.voiceIntent` (src/ai/openai.ts:160, task «voice», same budget) with a second zod schema.

## Constraints

Rules map (each rule's one enforcing place; new behaviour goes through it):
- Balance still to pay: `orderQuote(...).priceCents - prepaid_cents` on open orders, today inline in `qOwes` src/voice/questions.ts:31 → extracted to `owedCents(db, o, s)` in questions.ts and used by `qOwes`, free questions and nothing else.
- Payment facts: `markPrepaid` src/domain/orders.ts:396 writes `prepaid_cents`,`prepaid_at`; `closeOrder` :453 writes `balance_paid_cents`,`closed_at`; merged cakes sum the same fields src/domain/bakes.ts:70. New `paymentsIn(db, from, to, clientIds|null)` reads only these.
- Lisbon days: `localDate(ms)` src/lib/time.ts:54 (TZ Europe/Lisbon), `addDays` :67, `monthEnd` :89, `isValidDate` :100.
- Client match: `findClients` src/voice/match.ts:56 / `pickClient` src/voice/flow.ts:43 (several matches → choice by id, never guessed). Cake match: `score` match.ts:33 against `orders.cake_name`. Product match: `findProducts` match.ts:64.
- Statuses: `OPEN`, `STATUS_LABEL` src/domain/orderStates.ts:6,9.
- Words: templates only (plan C2 of the first run); `NOT_UKRAINIAN` src/voice/words.ts:60.
- History marker: `viaText` src/domain/via.ts:13, written by src/domain/orders.ts:170, src/domain/bakes.ts:33,:39.

Operations map:
- Routing `voiceTurn` src/voice/engine.ts:93: `unclear` :102 → noise check; new kinds `free`, `cant`; `question` with no action → free. `q_due`, `q_owes`, `q_buy`, `q_month`, `q_order` unchanged.
- Dialogue: a free answer is a `say` step (clears the draft, like the fixed questions, engine.ts:86); no card, no token, nothing to confirm.
- Rate limit `v.store.hit` (routes/voice.ts:37): one free question = one turn (the query call is inside the turn).
- Erase client (src/domain/privacy.ts): erased clients are excluded by `findClients` (erased_at IS NULL); orders of erased clients show no name (clientName of anonymised row).
- Hidden chats: free questions never read `messages`/`chats`; only orders, clients(name), products, cakes.
- Migration 26: rewrites « — через Абелинью» to « — через Абелінью» in `order_events.text` and `bake_events.text`; nothing else changes; backups after it carry the new text.
- Multi-step flow: none new (free and paid answers are read-only, single step).

Guards map (sibling: `/voice/turn` src/web/routes/voice.ts:58): session, CSRF Origin, no-store, 1000-char text limit, 25 MB audio + sniff, per-session turn rate limit. No new route; the existing ones carry the new behaviour.

Other constraints:
- C1 Nothing that works may break: existing unit and browser tests stay green; changed only where they assert the old spelling.
- C2 The query model output is only a filter spec; numbers come from server sums over stored fields; the answer states the period and filters counted.
- C3 Spoken answer = `say` (≤ 2 sentences); details go into a read-only `info` card (title + up to 12 lines, «і ще N»).

## Acceptance

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| A1 | Empty, blank or one-word noise («ммм») → «Не розчула, повторіть, будь ласка.», listening again | test: `voiceQuestions.test.ts › noise still says не розчула` | spec §1 |
| A2 | A clear phrase (≥ 2 words) the model marks `unclear` → «Почула: «…». Такого я поки не вмію.» + examples; never «Не розчула»; no table changes | test: `voiceQuestions.test.ts › unclear but heard is honest` | spec §1, request |
| A3 | `cant` (a request to do something she cannot do) → the honest reply with 4 examples of what she can do | test: `voiceQuestions.test.ts › cant names what she can` | spec [call] Routing |
| A4 | A quote over 80 characters is cut with «…» in `say`; `heard` keeps the full text | test: `voiceQuestions.test.ts › long quote is cut` | spec §Edge |
| A5 | «Сьогодні отримала передоплату. Скільки вона складала?» (q_paid, today) → sum of today's prepayments, each order (client, cake, date) on the info card; numbers equal stored `prepaid_cents` | test: `voiceQuestions.test.ts › q_paid today prepayment` | request |
| A6 | Lisbon day: a payment at 23:59:59 yesterday is not today; 00:00:00 today and 23:59:59 today are | test: `voiceQuestions.test.ts › q_paid lisbon day boundaries` | R2 |
| A7 | DST: 2026-03-29 00:30 UTC counts on 29 March; 2026-03-29 23:30 UTC (00:30 WEST) counts on 30 March | test: `voiceQuestions.test.ts › q_paid dst day` | D5 |
| A8 | Week = last 7 days incl. today: day −6 in, day −7 out | test: `voiceQuestions.test.ts › q_paid week boundaries` | O1 |
| A9 | Month: 1st 00:00 in, last day 23:59 in, next month's 1st 00:00 out | test: `voiceQuestions.test.ts › q_paid month boundaries` | R2 |
| A10 | «вчора» (relDays −1) counts yesterday only | test: `voiceQuestions.test.ts › q_paid yesterday` | spec q_paid |
| A11 | Balances paid on close count on `closed_at`'s day; a zero balance is not listed; a cancelled order's prepayment counts on its prepaid day | test: `voiceQuestions.test.ts › q_paid counts final payments` | O2 |
| A12 | «Скільки заплатила Міра?» no period → all her payments; two clients «Міра» (different ids) → she asks which, by id | test: `voiceQuestions.test.ts › q_paid client two matches asks` | spec §Edge |
| A13 | No payments → «Сьогодні оплат не було.» (an answer, not «не вмію») | test: `voiceQuestions.test.ts › q_paid zero` | spec §Edge |
| A14 | Unknown client → «… немає серед клієнтів.» | test: `voiceQuestions.test.ts › q_paid unknown client` | flow.ts:77 |
| A15 | Free «хто ще не доплатив за грудень?» → open orders due in December with a balance (same `owedCents` as q_owes), names and sums on the card, total in `say`, period stated | test: `voiceQuestions.test.ts › free unpaid december` | spec §3 |
| A16 | Free «скільки медовиків цього місяця?» → count of not-cancelled orders of cake «Медовик» due this month; another cake is not counted | test: `voiceQuestions.test.ts › free count medovyk month` | spec §3 |
| A17 | Query says not answerable → «Почула: «…». На це в CRM даних немає — я не вгадуватиму.» | test: `voiceQuestions.test.ts › free not answerable` | spec [call] How |
| A18 | A free question writes nothing (all tables unchanged) and the query call gets only the utterance and today (no client name, no amount) | test: `voiceQuestions.test.ts › free sends only her words` | DR1 |
| A19 | A client with a hidden chat: answer from orders; no chat message text appears in any answer | test: `voiceQuestions.test.ts › free never reads chat text` | spec §Edge |
| A20 | Bad dates from the model (wrong format, from > to, span > 400 days) are normalised, never a 500 | test: `voiceQuestions.test.ts › free bad dates` | DR2 |
| A21 | Model down on the query call → 503 «Зараз не можу зрозуміти…» | test: `voiceQuestions.test.ts › free ai down` | spec §Edge |
| A22 | Free payments question gives the same sum as q_paid for the same period | test: `voiceQuestions.test.ts › free payments equals q_paid` | R3 |
| A23 | Free product price question lists matching products with pack and price; two clients with one display name are counted per id | test: `voiceQuestions.test.ts › free products and same names` | D4 |
| A24 | `question` with no action → free path | test: `voiceQuestions.test.ts › question without action goes free` | spec routing |
| A25 | The query call uses `voiceIntent` (task «voice», same budget) | test: `voiceQuestions.test.ts › query uses voice task` | spec [call] Cost |
| A26 | Existing fixed questions and actions unchanged | test: existing `voice.test.ts`, `voiceActions.test.ts`, `voiceReview1.test.ts` green | C1 |
| A27 | In the browser: the payments answer shows a read-only card with lines and no buttons; the honest reply shows the quote | live: `voice.spec.ts › payments question shows lines` | C3 |
| A28 | UI shows «Абелінья» (bee label, panel title, input label, greeting); no «Абелинья/Абелинью/Абелиньї» in src, public, scripts, README, OPERATOR, DESIGN | test: `voiceQuestions.test.ts › no old spelling` + live `voice.spec.ts` (renamed locators) | owner |
| A29 | Voice history marker is «— через Абелінью»; migration 26 rewrites old `order_events`/`bake_events` rows, other text untouched | test: `voiceQuestions.test.ts › migration renames via marker` | spec [call] Old history |
| A30 | A newly added ElevenLabs voice is named «Абелінья (…)» | test: `speech.test.ts` (updated assertion) | owner |
| A31 | OPERATOR.md describes payment/free questions, what goes to OpenAI and ElevenLabs | test: `voiceDocs.test.ts › free questions documented` | DR3 |
| A32 | Screenshot of the panel with an info card at 1280 and 390 px | live: `voice.spec.ts › design screenshots questions` | design |
| A33 | The bee covers none of a page's own visible buttons (the «+» new-order button, sticky action bars, tab bar) on `/`, `/orders`, `/shopping`, `/chats`, `/recipes`, `/prices`, `/clients`, `/analytics`, `/more`, at the top and scrolled to the end, at 1280×800, 1024×700 and 390×844; on laptops the bee sits 16 px above the «+» | live: `bee-overlap.spec.ts › bee covers no button · laptop`, `· laptop-small`, `· iphone` | owner (added during build) |
| A34 | Creating an order without a client (blank or spaces in «Клієнт», no chat) is refused with «Вкажіть клієнта — замовлення не може бути без клієнта» on the field, nothing stored; one rule `requireClient` (src/domain/orders.ts) is called by every person-facing create (the form, Абелінья; a proposal always carries its chat); `createOrder` itself stays permissive because 27 pre-existing tests use clientless fixtures (reported, not edited); with a name or a chat it is created | test: `orderClient.test.ts › client required on create` | owner (added during build) |
| A35 | The edit form refuses a blank client (client unchanged) and a changed name really changes the client, with a history event «клієнт: …» | test: `orderClient.test.ts › edit requires and changes the client` | owner |
| A36 | A closed order's client can be set or corrected on `/orders/:id/client`; status, prices, weights, payments, snapshot unchanged; event «клієнт: … (додано/змінено після закриття).»; a stale version writes nothing (409); blank refused (400); the rest of a closed order stays locked | test: `orderClient.test.ts › closed order client can be set` | owner [call] |
| A37 | A typed name links the existing client (case-insensitive, Cyrillic); two clients with that name → refused with a message, never guessed; the same client again writes nothing | test: `orderClient.test.ts › client by name links or asks` | D4 |
| A38 | No page says «без клієнта»; a clientless order shows «Клієнт не вказано — додати» linking to the client edit | test: `orderClient.test.ts › no clientless wording anywhere` | owner [call] |
| A39 | Абелінья asks «Для кого замовлення?» for a new order; `order_edit` with field client sets the client (closed orders too) only after the card's tap, via the same `setOrderClient` | test: `orderClient.test.ts › voice sets the client of a closed order`; updated `voice.test.ts` / `voice-iphone.spec.ts` phrase | owner |
| A40 | An order from a chat proposal always gets the chat's client (existing behaviour, `createOrder` with `chatId`) | test: existing `proposals.test.ts` green | owner |
| A41 | «Обіліня, що за торт ми сьогодні закрили.» is answered from the CRM (orders closed today, by closed day) and never asks «Чиє замовлення?»; «що сьогодні видали» and «які замовлення на завтра» are answered too; «Сьогодні отримала передоплату. Скільки вона складала?» says today's prepayments | test: `voiceLoops.test.ts › closed today is answered, never «Чиє замовлення?»`, `› what was issued today and what is due tomorrow are answered`, `› prepayment question today` | owner live report |
| A42 | No question loop: an answer that does not fill the asked slot never gets the same question; 1st miss → tappable candidates (open orders / recent clients / cakes) or a how-to hint; 2nd miss → she says what she can do and stops listening; a tapped candidate continues to the card | test: `voiceLoops.test.ts › no question loop: choices, then she stops`, `› a choice after a miss goes on to the card`, `› a missed amount gets a hint, not the same question` | owner |
| A43 | Without a client, exactly one order fitting the said day (due or closed) or cake is taken and named («Беру замовлення: …»); several → those to tap; never in an edit (there the day is the new value) | test: `voiceLoops.test.ts › one order fits the day: taken and named` | owner |
| A44 | Her name at the start («Обіліня», «Абеліня», «Абелінья,») is stripped before understanding; other first words stay | test: `voiceLoops.test.ts › her name at the start is stripped` | owner |
| A45 | `scripts/voice-smoke.ts` runs 20 phrases + the owner's dialogue through OpenAiBrain + routing, prints kind/action/reply, confirms nothing and leaves the database file unchanged | test: `voiceSmoke.test.ts › voice smoke script is read-only` | owner |
| A46 | Creating an order with a typed name (form, Абелінья) uses the client edit's rule: one non-erased match (case-insensitive, Cyrillic) → linked, none → new client, several → refused «Кілька клієнтів мають таке імʼя…» with nothing stored; an erased client never matches | test: `orderClient.test.ts › create links the existing client by name` | review 1 F1 |
| A47 | An erased client's (anonymised) open order shows «Клієнта видалено» (no «додати»), is edited with a blank client and closed, by the form and by Абелінья; a non-anonymised order still refuses a blank client | test: `orderClient.test.ts › erased client order still editable` | review 1 F2 |
| A48 | No loop through the list either: while her question or list is open, every reply that fills nothing (answer, unclear, cant, outside, confirm, a choice not on the list, the same request restated) is a miss; misses reset only when the step changes; the 2nd miss says what she can do and stops listening; an unrelated question is answered instead and ends the old question — for order_prepay «Чиє замовлення?» and q_owes «Кого саме?»; for any 5 non-filling replies no text is said twice before she stops, and she stops by the 2nd | test: `voiceLoops.test.ts › no loop · prepay/owes · second miss answer/unclear/question` (6), `› no loop · restating the request without the answer`, `› no loop · any 5 non-filling replies (property)` | review 1 F1 (high) |
| A49 | Prepayments count by their history: each change (after − before) on its own Lisbon day; 10 € on 1 Dec raised to 30 € today → 10 € on 1 Dec and 20 € today; old events without before/after use the amount in their text; no history → the stored prepayment on `prepaid_at`; q_paid and the free payments question agree | test: `voiceLoops.test.ts › prepayment changed later counts per day` | review 1 F2 |
| A50 | «хто ще не доплатив?» (q_owes without a client) is answered: every open order with a balance (owedCents), names and sums on the card, the total in her words; never «Про кого?» | test: `voiceLoops.test.ts › who has not paid: all open balances` | review 1 F3 |
| A51 | A form body whose %-escapes do not decode (e.g. `clientName=%E0%A4%A`) is refused with 400 by the shared parser for every form; nothing stored; valid bodies decode as before | test: `orderClient.test.ts › undecodable form body refused` | review 1 F4 |
| A52 | `/orders/:id/client`: PUT/DELETE/PATCH → 405 (Allow: GET, POST); no session → GET redirects to login, POST 401; no Origin or a foreign Origin → 403; nothing written by a refused request | test: `orderClient.test.ts › order client route guards` | review 1 F5 |

## Checklists

- R1 applies → A1–A5, A15–A17, A28. R2 applies → A6–A10. R3 applies → A15 (`owedCents` shared), A22, A26, A29. R4 applies — no new limit; existing rate limit unchanged (A26). R5 applies → A18, A31.
- D1 n.a. for free questions (read-only); the order's client becomes always-set and editable in every state → A34–A36. D2 n.a. — no state changes. D3 n.a. — nothing is written. D4 applies → A12, A23. D5 applies → A6, A7.
- V1 applies → A18 (no new stored data; nothing persisted). V2 applies → A29 (history text in DB/backups migrated); erased clients excluded (findClients). V3 applies → A18; responses keep `no-store` (existing).
- S1 n.a. — no new secret. S2 n.a. — single owner account; session required (existing). S3 n.a. — unchanged. S4 applies — new `GET/POST /orders/:id/client` (owner's client-only edit) carries the sibling order routes' guards: session (GET → login redirect, POST → 401), Origin/CSRF check (403), 405 for other verbs, version check (409), shared strict form parser (400 on an undecodable body) → A51, A52. S5 applies — existing Origin check on `/voice/turn` (existing tests). S6 applies — existing per-session limit (existing tests). S7 applies → A20, A4. S8 applies — answers set via textContent (A27); SQL parameterised.
- U1 applies → A13, A17. U3 also → A33 (no control hidden under the bee). U2 n.a. — no form. U3 applies → A27 (info card is a labelled group, list). U4 applies → A15, A16 (answer states what was counted).

## Tasks

1. **Name** — sed-rename «Абелин» → «Абелін» in `src/**`, `public/**`, `scripts/e2e-server.sh`, `README.md`, `OPERATOR.md`, `DESIGN.md`, `tests/**`, `e2e/**`; migration 26 in `src/db/migrations.ts`. Rows A28, A29, A30. Tests: `no old spelling`, `migration renames via marker`. Done when `test_cmd` green.
2. **Routing + honest reply** — `src/voice/types.ts` (kinds `free`,`cant`; action `q_paid`; slot `period`), `src/voice/brain.ts` (prompt lines; `query()`; FakeBrain `queries`), `src/voice/engine.ts` (noise check, honest reply, free routing, `info` in Out), `src/voice/flow.ts` (`tell` takes info), `src/demo.ts` (queue `queries`). Rows A1–A4, A17, A21, A24, A25.
3. **q_paid** — `src/voice/questions.ts` (`paymentsIn`, `qPaid`, `owedCents`, past-date resolve). Rows A5–A14.
4. **Free questions** — `src/voice/free.ts` (QuerySpec schema, `freeAnswer`). Rows A15, A16, A18–A20, A22, A23.
6. **Bee overlap (owner, added during build)** — `public/app.css` (laptop bee above the «+»: `calc(var(--tab) + 92px)`, its panel above it; sticky-bar pages get `main` padding so the bar scrolled to the end stops above the bee), `DESIGN.md`, `e2e/bee-overlap.spec.ts`. Row A33.
7. **Client required (owner, added during build)** — `src/domain/orders.ts` (`requireClient`, `clientByName`, `setOrderClient`), `src/web/routes/orders.ts` (edit route requires/changes the client; `GET/POST /orders/:id/client`; tile «Клієнт не вказано — додати»), `src/web/routes/bakes.ts`, `src/web/views/orders.ts` (wording), `src/voice/actions/orders.ts` («Для кого замовлення?», `order_edit` client card), `src/voice/engine.ts` (asked client2 answer). Rows A34–A40. Tests `tests/orderClient.test.ts`.
8. **No loops (owner live report)** — `src/voice/engine.ts` (`stripName`, misses → candidates → stop, q_order without client → free path, notes), `src/voice/flow.ts` (one order by day/cake), `src/voice/dialogue.ts`, `src/voice/free.ts` (dateBy closed), `src/voice/brain.ts` (prompt), `scripts/voice-smoke.ts`. Rows A41–A45. Tests `tests/voiceLoops.test.ts`, `tests/voiceSmoke.test.ts`.
5. **Panel card + docs + browser** — `public/app.js` (render `info`), `public/app.css`, `DESIGN.md` (info card), `OPERATOR.md`, `tests/voiceDocs.test.ts`, `e2e/voice.spec.ts`. Rows A27, A31, A32.

All new unit tests in `tests/voiceQuestions.test.ts`.

## Task → model

| Task | Model | Why |
|---|---|---|
| 1–5 | opus | built in this context, sequentially |

Note (verify, 2026-12-18): `video/**` is listed only because a parallel session (run 20261218-124449-remotion-elevenlabs, presentation video) keeps its untracked work in the shared working tree; `docs/abelinha-voice-catalogue.md` is likewise another session's untracked file. This run does not touch it; it is not committed or deployed with this run (deploy is `git archive HEAD`).

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npx playwright test --reporter=line",
 "is_web": true,
 "setup_cmd": "bash scripts/n22.sh npm ci",
 "change_set": ["src/**", "public/**", "tests/**", "e2e/**", "scripts/e2e-server.sh","scripts/voice-smoke.ts", "README.md", "OPERATOR.md", "DESIGN.md", "video/**", "docs/abelinha-voice-catalogue.md"],
 "budget_usd": 7}
```
