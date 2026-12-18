# Plan: orders and cakes have a date only, no time

**Goal:** nobody enters, sees or is asked for a pickup time anywhere: forms, order screens, calendar, «Сьогодні», bakes, merge, push, Абелінья, AI suggestions.
**Spec:** docs/compound-v/specs/2026-12-18-no-order-time.md. Stack: Node 22 + TypeScript (tsx), Fastify, SQLite, server-rendered HTML + public/app.js. Started with `bash scripts/n22.sh npm start`; tests via `scripts/n22.sh`.

## Research

| DR# | Requirement (observable, testable) | Source | Acceptance row |
|---|---|---|---|
| DR1 | Data minimisation: the app stops collecting a field it does not need; no new value is written to `due_time` (empty string), and no screen or AI request carries the old value | https://gdpr-info.eu/art-5-gdpr/ (Art. 5(1)(c)) | A2, A3, A19, A21 |
| DR2 | Reflow: the order form, order page and calendar keep one-direction scrolling at 390 px (and 320 px), no empty grid cell or overlap where the time field was | https://www.w3.org/WAI/WCAG22/Understanding/reflow.html (SC 1.4.10) | A22 |

No dependency changes. No new personal data, routes or retention.

**Open (owner facts):** none that changes what gets built. Assumed: the privacy export (`src/domain/privacy.ts:105`) still lists the stored `due_time` of old orders, because the access duty covers what is stored; it is an export file, not a screen.

## Constraints

**Rules map** (where each rule lives; the change goes through it)
- Order validation: `validateOrderInput` src/domain/orders.ts:123; the time rule at :152 goes. Write paths: `createOrder` :297–307 (bake + order insert), `updateOrder` :389–423 (EDITABLE list :323, `orderToInput` :325), `syncBake` :342 (single bake mirrors the order's `due_time`).
- Bakes: `updateBake` src/domain/bakes.ts:107 (runs `isValidTime` on the stored value at :115 — an empty stored value would be refused: the time check goes), `mergeCheck` :141/:148 (sort by date + time; earliest), `mergeOrders` :159, `unmergeBake` :180.
- AI agreement: schema `Agreement` src/ai/client.ts:7–34 (`dueTime` :18), prompt src/ai/openai.ts:15,21,23, fake :150/:160; cleaning src/domain/agreementEntries.ts:99, duplicate key :124, `Details`/`conflicts` :142–144, `fit` score :168, `saysNothing` :184, `mergeEntry` :190; `proposalInput` src/domain/proposals.ts:342–357 (`timeAgreed`, default 12:00), `details` :266; AI context strings :44, :79 and src/domain/reply.ts:55.
- Voice: create asks time src/voice/actions/orders.ts:34–35, card/say :48/:50, `lines` :19, `editField` :149, edit :183/:186/:191/:194; proposal change/confirm src/voice/actions/bakes.ts:47, :64; merge card :117; answers src/voice/questions.ts:22,25,32,76; ask hint src/voice/engine.ts:70; slot sort src/voice/engine.ts:111, free.ts:76, flow.ts:107; brain prompt src/voice/brain.ts:19.
- Screens: form field src/web/views/orders.ts:114 (+ FormVals :21, :40, :51, :72, :80, `timeHint` :97); `orderRow` sub-line :190; Today sort src/web/routes/orders.ts:56; calendar :122/:128; list sort :134; new form default :195; tile :279; change proposal :438, :468; confirm hint :425; bakes src/web/routes/bakes.ts:41, :51, :101.
- Push: src/jobs/reminders.ts:53–54. Demo seed: src/demo.ts:47–48.
- Columns `orders.due_time TEXT NOT NULL`, `bakes.due_time NOT NULL`, `bakes.due_time_end` (src/db/migrations.ts:66, :121) stay; new writes put `''` (spec call). No migration.

**Operations map**
- Create order (form, AI confirm, voice, demo): writes `''` to order and its bake.
- Edit order (form, AI change, voice): writes `''` (an old time is cleared on save); history before/after has no time key.
- Status steps, prepay, close, cancel, delete, client change: untouched (they do not read the time).
- Merge / unmerge / bake weight edit: `''`; merge picks the earliest date, ties by order id.
- Lists (Today, orders list, calendar, voice lists, reminders): sort by `due_date, id`.
- Erasure and export: unchanged (export keeps the stored column, see Open).

**Between steps:** AI proposal → confirm: an old stored payload with `dueTime` loads, the time is dropped. Voice card → confirm: the card's input has no time. Merge preview → commit: `mergeCheck` re-runs inside the transaction, unchanged.

**Guards map:** no new route; existing routes keep session, Origin check, form token and limits.

**Rollback (previous image 1d9717d):** reads `''` without error (no `isValidTime` on read paths: only in `validateOrderInput` and `updateBake`). On the old image, editing an order made by the new code asks for a time (field shown, she can type one), and a shared cake's weight edit is refused until a roll-forward. Checked by a probe (A23) and written in OPERATOR.md.

## Acceptance

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| A1 | The new-order, edit and AI-confirm forms have no time field and no «час» hint | test: `order_form_has_no_time`; live: `no-time.spec.ts › the order form holds the date alone` | spec 1 |
| A2 | A form save without a time creates the order; stored `orders.due_time` and its bake's `due_time` are `''` | test: `create_without_time_stores_empty` | spec call Storage, DR1 |
| A3 | A body that still sends `dueTime=15:00` or `dueTime=xx` is not refused and stores `''` | test: `posted_time_is_ignored` | spec call Storage |
| A4 | Editing an old order that has `14:00` stored saves without a time and stores `''` | test: `edit_old_order_clears_time` | spec call Storage |
| A5 | An old order with `14:00` stored: «Сьогодні», list, calendar, order page tile, edit form and change proposal show no `14:00`, no « · » left dangling, no «о» | test: `no_time_on_order_screens` | spec edge 1, 5 |
| A6 | Two orders on one day, the first created with an old later time: lists (Today, orders, calendar, voice) show them by creation | test: `same_day_orders_by_id` | spec call Order within a day |
| A7 | Bake page, merge screen and bake list show the date alone; merge picks the earliest date; merged bake stores `''` | test: `bake_without_time` | spec call Bakes |
| A8 | Shared cake weight edit works when the stored time is `''` or old; unmerge gives single bakes with `''` | test: `bake_without_time` | spec call Bakes |
| A9 | «Сьогодні видача: N» push body lists cake and weight, no time | test: `today_push_has_no_time` | spec call Reminders |
| A10 | The AI agreement schema and prompt carry no time (strict schema has no `dueTime`, prompt has no «time») | test: `agreement_schema_has_no_time` | spec call AI |
| A11 | A proposal stored before the deploy with `dueTime: '15:00'` opens without a time field or «час не домовлено», confirms, and stores `''` | test: `old_proposal_with_time_confirms_without_time` | spec edge 3 |
| A12 | Two AI entries for the same cake and day that differ only in an old time are not two cards | test: `time_does_not_split_cards` | spec call AI |
| A13 | Voice «новий медовик 1,5 кг на суботу для Міри» → the card at once, no «На котру годину?»; card and speech carry the date alone | test: `voice_create_never_asks_time` | request, spec 1 |
| A14 | A time said in a voice create is ignored, not stored, not shown | test: `voice_create_never_asks_time` | spec 1 |
| A15 | Voice «перенеси на 15:00» → «Час у замовленнях не ведемо — лише дату.», no card, no question, order unchanged | test: `voice_time_edit_is_refused_honestly` | spec call Voice edit |
| A16 | Voice «Що змінити…» lists дату, вагу, начинку чи побажання — no «час» | test: `voice_time_edit_is_refused_honestly` | spec call Voice edit |
| A17 | Voice answers about a day and an order have no «о HH:MM» | test: `voice_answers_have_no_time` | spec 1 |
| A18 | Voice proposal and merge cards have no time and no «(час не домовлено)» | test: `voice_proposal_and_merge_cards_have_no_time` | spec 1 |
| A19 | Text sent to OpenAI about open orders (reply draft, chat reading) has no time | test: `ai_context_has_no_time` | DR1 |
| A20 | Demo orders are created without a time | test: `no_code_reads_due_time` (demo.ts is in the scan) | spec 1 |
| A21 | No source file under src/ reads `due_time`/`dueTime` except the column definitions, the `''` writes, the export and the voice refusal | test: `no_code_reads_due_time` | spec 2 («check other places») |
| A22 | At 390 and 1280 px: weight and date share a row, the client field spans the full row, no empty cell; order page tiles, list, calendar, Today and a bake page have no gap; no sideways scroll | live: `no-time.spec.ts › layout at 390 and 1280`; screenshots in test-results/design/ | spec 3, DR2 |
| A23 | The previous image reads a DB with `''` times: Today, list, calendar, order and bake pages answer 200 | manual: rollback probe (worktree at 1d9717d against a copy of a test DB) | spec Security |
| A24 | Reminder times in Налаштування still use the Ukrainian clock picker (the only time fields left) | live: `datetime.spec.ts › typed the way people write; a wrong date says so; keyboard only` | kept behaviour |

## Checklists

- R1 → A1–A21. R2 n.a. — no number rule; the removed time rule leaves no boundary. R3 → A2–A9 (every operation listed in the Operations map has a row; existing tests updated, not deleted). R4 n.a. — nothing new is refused; an old `dueTime` is ignored (A3). R5 → A22 (DR2), A2/A19 (DR1).
- D1 → A4 (old orders keep their stored value, edits clear it). D2 n.a. — no state added. D3 n.a. — the form token is unchanged. D4 → A6 (order by id, not by a display field). D5 n.a. — the time is removed; dates stay Lisbon local dates.
- V1 → DR1, no new field. V2 n.a. — erasure unchanged. V3 → A19.
- S1 n.a. — no config. S2 n.a. — no new object access. S3 n.a. S4 n.a. — no new route. S5 n.a. — routes unchanged. S6 n.a. S7 → A3 (an unknown field is ignored, not a 500). S8 n.a. — markup still escaped by `html`.
- U1 n.a. — no new page. U2 → A1 (the date error stays beside the date). U3 → A22 (reflow). U4 → A11, A13 (the card shows exactly what is saved: no time).

## Tests changed (to the date-only behaviour, not deleted)

Every unit test that passes `dueTime` to `createOrder`/`validateOrderInput` drops it (the type no longer has it). Tests that assert a time in output are changed to assert its absence; each is listed in the report: expected in tests/web.test.ts, tests/voiceActions.test.ts, tests/voiceQuestions.test.ts, tests/voiceLoops.test.ts, tests/scheduler.test.ts, tests/proposals.test.ts, tests/openai.test.ts, tests/orders.test.ts, tests/bakes.test.ts, e2e/datetime.spec.ts (the clock picker cases move to the settings time field).

## Tasks

**T1. Domain and storage.** src/domain/orders.ts, bakes.ts, agreementEntries.ts, proposals.ts, reply.ts, src/ai/client.ts, src/ai/openai.ts, src/jobs/reminders.ts, src/demo.ts, src/lib/time.ts (keep `isValidTime` only if still used). Rows A2–A4, A6–A12, A19–A21. Tests: `create_without_time_stores_empty`, `posted_time_is_ignored`, `edit_old_order_clears_time`, `same_day_orders_by_id`, `bake_without_time`, `today_push_has_no_time`, `agreement_schema_has_no_time`, `old_proposal_with_time_confirms_without_time`, `time_does_not_split_cards`, `ai_context_has_no_time`, `no_code_reads_due_time` in tests/noTime.test.ts; all existing tests adjusted. Done when `test_cmd` passes.

**T2. Screens.** src/web/views/orders.ts, src/web/routes/orders.ts, src/web/routes/bakes.ts, public/app.css, DESIGN.md, OPERATOR.md. Rows A1, A5, A22. The client field gets a full-row class at all widths. Tests: `order_form_has_no_time`, `no_time_on_order_screens`. Done when `test_cmd` passes.

**T3. Абелінья.** src/voice/actions/orders.ts, actions/bakes.ts, questions.ts, engine.ts, free.ts, flow.ts, brain.ts, types.ts. Rows A13–A18. Tests: `voice_create_never_asks_time`, `voice_time_edit_is_refused_honestly`, `voice_answers_have_no_time`, `voice_proposal_and_merge_cards_have_no_time` in tests/noTimeVoice.test.ts. Done when `test_cmd` passes.

**T4. Browser and layout.** e2e/no-time.spec.ts (form at 390/1280, order page, list, calendar, Today, bake page, voice card; screenshots to test-results/design/), e2e/datetime.spec.ts updated. Rows A1, A22, A24; then the rollback probe A23. Done when `live_cmd` passes and the screenshots are checked.

| Task | Model |
|---|---|
| T1–T4 | the builder itself (Parallel: no) |

Note (verify): `video/**` and `docs/abelinha-voice-catalogue.md` belong to another session (presentation video, voice catalogue) and stay untracked in the shared tree; this run neither touches nor commits them.

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npm run e2e",
 "is_web": true,
 "change_set": ["src/**", "public/app.js", "public/app.css", "tests/**", "e2e/**", "DESIGN.md", "OPERATOR.md",
                "docs/compound-v/plans/2026-12-18-no-order-time.md", "docs/compound-v/runs/**", "video/**", "docs/abelinha-voice-catalogue.md"],
 "setup_cmd": "bash scripts/n22.sh npm ci",
 "budget_usd": 7, "timeout_s": 2400}
```
