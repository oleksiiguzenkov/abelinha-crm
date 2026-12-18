# Абелінья follow-ups: history deletion, reply draft, library voices — plan

Goal: spoken replies really leave the ElevenLabs history (and nothing else does), the AI reply draft no longer confirms a pick-up time, a paid-only library voice can no longer silently mute Абелінья, (added 2026-12-18) the client page shows the client's language, and (added 17:10) Абелінья maps synonyms and translations to the exact catalogue cake or product.
Spec: `docs/compound-v/specs/2026-12-18-voice-followups.md`. Stack: Node 22 + TypeScript (tsx), Fastify, better-sqlite3, server-rendered HTML, Playwright. Started by `bash scripts/n22.sh npm start` (web) and the worker (`src/worker.ts`); tests use the fake ElevenLabs server in `src/voice/speech.ts`.

## Research

| DR# | Requirement (observable, testable) | Source (opened) | Acceptance row |
|---|---|---|---|
| DR1 | A history item counts as deleted only on a 2xx from `DELETE /v1/history/{history_item_id}` (docs list 200 `{status:"ok"}` and 422; nothing says 404 means gone) | https://elevenlabs.io/docs/api-reference/history/delete | A1, A2 |
| DR2 | Items are found with `GET /v1/history` (`page_size` ≤ 1000, `date_after_unix` inclusive, `voice_id`, `source=TTS`, `start_after_history_item_id`, `has_more`); each item carries `history_item_id`, `request_id`, `voice_id`, `text`, `date_unix`, `source` | https://elevenlabs.io/docs/api-reference/history/list | A3, A5, A6 |
| DR3 | The TTS response's `history-item-id` header is not in the convert reference (only a blog post); the request id is the stable key, so a header id that 404s is followed by a lookup by request id | https://elevenlabs.io/docs/api-reference/text-to-speech/convert ; https://elevenlabs.io/blog/history-api-updates | A2, A4 |
| DR4 | `enable_logging=false` (zero retention) is enterprise-only; on the free plan history is always kept, so deletion is the only way to honour «no audio stored» | https://elevenlabs.io/docs/api-reference/text-to-speech/convert | A1 |
| DR5 | Account premade voices are listed with `GET /v2/voices?category=premade` (fields `voice_id`, `name`, `category`, `labels`, `description`, `preview_url`) | https://elevenlabs.io/docs/api-reference/voices/search | A11 |
| DR6 | Data minimisation and storage limitation: only HMACs of her own replies, no text, kept < 24 h (GDPR 5(1)(c),(e)) | https://gdpr-info.eu/art-5-gdpr/ | A7, A8 |

Open (owner facts, safe default assumed):
- O1 Whether ElevenLabs ever returns 402 for a premade voice on the free plan: assumed no; every pick is test-spoken anyway, so a 402 on any voice is caught.
- O2 Whether a library voice added to the account by a failed pick should be removed again: assumed **no** (we never delete account objects we cannot prove we created; it costs nothing on the free plan). The voice is just not saved in Налаштування.
- O3 How long ElevenLabs takes to show a new item in history: unknown; assumed under 10 minutes (absence counts as «gone» only after 10 min, and the hash sweep is the safety net for 24 h).

Libraries: no dependency added or changed.

## Constraints

Rules map:
- Deleting a spoken item: only `ElevenLabs.deleteHistory` `src/voice/speech.ts:49-62`; today `d.ok || d.status === 404` (`:61`) is the production bug (404 right after generation counted as done, so `tts_cleanup` stayed empty). New code keeps one deletion path (`deleteHistory` → outcome), used by `speak` (`:119`), `cleanupPass` (`:134`), the pick test and the sweep.
- Retry queue and give-up: `cleanupPass` `src/voice/speech.ts:128-141`, backoff `min(2^n min, 6 h)`, `CLEANUP_MAX_ATTEMPTS = 24` (`:19`), log `tts_cleanup_gave_up` (`:137`) — unchanged.
- Silence rules: `silentReason` `src/voice/speech.ts:99-106` (no key, off, no voice, budget) — unchanged; the text-only fallback stays.
- Voice pick: `/more/voice/pick` `src/web/routes/voice.ts:128-136` saves `voiceId/voiceName/voiceSource` through `saveSettings`; candidates from `/more/voice/voices` (`:121-127`) stored in kv `voice_candidates`.
- Settings card: `voiceSection` `src/web/routes/core.ts:172-186`; toasts in `src/web/views/common.ts:13`.
- Reply draft prompt: `SYS_REPLY` `src/ai/openai.ts:40`.
- Hash key: from `deriveKey(cfg.appSecret, purpose)` `src/lib/crypto.ts:3` (web `src/web/app.ts:80`, worker `src/worker.ts:38`); no default key: without a key nothing is hashed and the sweep deletes nothing.

Operations map (what each existing operation does with the new data):
- `speak` (web, `/voice/say`): records the HMAC of the spoken text + voice id in `tts_spoken`; deletes at once; queues on any outcome other than deleted.
- `cleanupPass` (worker, every 60 s): retries the queue; then prunes `tts_spoken` (age ≥ 24 h) and, at most every 5 min while hashes exist, sweeps.
- `/more/voice/voices`: premade account voices first, then library ones (marked).
- `/more/voice/pick`: test-speaks before saving; the test item goes through the same deletion/queue/hash path.
- `POST /more/settings` with a typed voice id: unchanged (no test; operator field), the paid-voice note is tied to the voice id so a new id hides it.
- Backups: `tts_spoken` rows (HMACs only, < 24 h) are in the DB backup; nothing reversible.
- Migration: additive (`CREATE TABLE tts_spoken`), no data change.
Multi-step flow «list candidates → pick»: between the steps the candidate list may be replaced (index points elsewhere) or the plan may change; the pick re-reads the list and test-speaks the exact voice before any write.

Client language (spec §«Added 2026-12-18»): `clients.lang` is copied once from `chats.lang` in `clientForChat` `src/domain/clients.ts:23`; nothing writes `chats.lang`; `messages.lang` is written only by `translateIncoming` `src/domain/translate.ts:21,28` (codes, `'-'` for no language). The page shows `c.lang ?? '—'` raw `src/web/routes/chats.ts:280`. Operations: translateIncoming → sync chat + client; `clientForChat`, `mergeClients` `src/domain/clients.ts:29-38` and the order link `src/domain/orders.ts:290` → sync; erasure `src/domain/privacy.ts:23` nulls `chats.lang` and deletes the client: erased chats are never re-synced; start-up `src/main.ts` → idempotent backfill; the «авто» hint `src/domain/reply.ts:42` (`latestClientLang`) prefers the detected code.

Voice catalogue (spec §«Added 2026-12-18 17:10»): `SYS_VOICE` `src/voice/brain.ts:15-20` returned the cake «as said»; `OpenAiBrain.understand`/`query` `src/voice/brain.ts:25-33` sent only today and her words; `findCakes`/`pickCake` (`src/voice/match.ts`, `src/voice/actions/*`) compare spellings and stay unchanged, running on the result. The chat AI already matches names against the catalogue (`src/ai/openai.ts:17`). Catalogue: `cakes(name, name_pt, archived)`, `products(name)` `src/db/migrations.ts:37-46`; the seeded catalogue contains «Червоний оксамит». The card still needs the confirm tap (`src/voice/engine.ts`), so a wrong match is visible before any change.

Review 1 (sweep F1): a phrase row is one-to-one with its generation (`tts_spoken.request_id/history_item_id`, migration 27 not yet deployed so it is amended in place) and used up by the immediate, queued or swept deletion; an item matches only an unused row with the same voice and HMAC and `at − 5 s ≤ date_unix·1000 ≤ at + 120 s`.

Guards map: `/more/voice/*` sit behind the app's session hook and Origin check (same as `/more/settings`), redirect with 303; no new route is added. Logs carry codes only (`src/lib/log.ts`).

Branches: key set / not set; history permission granted / denied (401/403); premade vs library candidate; old stored candidate lists without `kind` (treated as library). Existing users lose nothing: the stored voice stays; the queue table is unchanged.

## Acceptance

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| A1 | After a spoken reply the item is gone from the (fake) ElevenLabs history and `tts_cleanup` is empty; outcome `deleted` is logged without text | test: `followup_delete_now_ok` | spec call Deletion, DR1, DR4 |
| A2 | Production replay: the item is not in history right after TTS (DELETE 404, list empty) → not counted done: one `tts_cleanup` row; after the item appears, the next `cleanupPass` deletes it (history empty, queue empty) | test: `followup_404_then_appears` | spec Facts, DR1 |
| A3 | Absent-confirm boundary: an item never seen is kept in the queue at age 9 min 59 s and counted gone (row removed, outcome `absent`) at exactly 10 min and at 10 min 1 s | test: `followup_absent_after_10min_boundary` | spec call Deletion, DR2 |
| A4 | The header id does not match any item: the item is found by request id and deleted (history empty) | test: `followup_wrong_header_id` | DR3 |
| A5 | Sweep: an item of her voice with source TTS, not in the queue, whose text HMAC matches a reply she spoke, is deleted when older than 2 min: kept at 119 s and 120 s, deleted at 121 s | test: `followup_sweep_age_boundary` | spec call Deletion |
| A6 | Sweep never deletes others' items: same text but another voice; same voice but other text (the video's); her voice and text but source `STS`; all stay. The same phrase spoken twice: both items deleted | test: `followup_sweep_only_hers` | spec Edge cases |
| A7 | `tts_spoken` holds only `hash`, `voice_id`, `at` (no text; hash is HMAC, differs from plain SHA-256 of the text); a hash is still used at 23 h 59 m 59 s and pruned at 24 h 0 m 0 s and at 24 h 0 m 1 s | test: `followup_hash_retention_boundary` | DR6, spec Security |
| A8 | Without a hash key nothing is recorded and the sweep deletes nothing | test: `followup_no_hash_key_no_sweep` | S1, DR6 |
| A9 | ElevenLabs down (5xx/timeout) during cleanup: queue rows stay with attempts+1, nothing is deleted; after 24 failures `tts_cleanup_gave_up` once (existing behaviour kept) | test: `speech_history_deleted_and_retried` (existing), `followup_down_deletes_nothing` | spec Edge cases |
| A10 | History permission denied (401/403): speech still returns audio; `tts_history_denied` logged once in an hour (second at +59 min 59 s not logged, at +60 min logged); Налаштування shows «Ключ ElevenLabs не має дозволу на історію…»; the note disappears after a successful deletion | test: `followup_history_denied` | spec Edge cases |
| A11 | «Підібрати голос» lists premade account voices first (no note), then library voices with the note «Голоси з бібліотеки ElevenLabs працюють лише на платному тарифі» | test: `followup_candidates_premade_first`; live: `voice-followups.spec.ts › paid voice warned` | spec call Library voices, DR5 |
| A12 | Picking a library voice on the free plan: a test of ≤ 20 characters is spoken, gets 402, the voice is **not** saved (settings unchanged), the page says «…працює лише на платному тарифі — його не збережено…»; no add-then-save happens | test: `followup_pick_paid_refused`; live: `voice-followups.spec.ts › paid voice warned` | spec call Library voices |
| A13 | Picking a premade voice: no `/v1/voices/add` call, test spoken (≤ 20 chars) and its history item deleted, voice saved with its name | test: `followup_pick_premade_ok` | spec call Library voices |
| A14 | The last TTS failed with 402 for the current voice: Налаштування shows «Абелінья мовчить: обраний голос потребує платного тарифу ElevenLabs — оберіть інший»; after another voice is picked, or a successful reply, the note is gone; the turn still shows her text | test: `followup_silent_paid_note`; live: `voice-followups.spec.ts › paid voice warned` | spec call Library voices |
| A15 | The reply-draft system prompt asks to confirm the cake, the weight and the pick-up day, and mentions no pick-up time | test: `followup_reply_prompt_no_time` | spec call Reply draft |
| A16 | No reply text in any log line across A1–A14; every deletion attempt logs `tts_delete` with an outcome code | test: `followup_logs_no_text` | spec call Logging, V3 |
| A18 | The client's language is the latest incoming message's real code across all their chats (null and '-' ignored, outgoing ignored); `chats.lang` and `clients.lang` follow each detection, and a merge | test: `client_lang_follows_latest_message` | spec Added 2026-12-18 |
| A19 | The client page shows a readable Ukrainian name («російська», «португальська», …), an unknown code upper-case, «—» only when the client never wrote (or nothing is detected yet) | test: `client_lang_on_client_page`, `client_lang_names`; live: `voice-followups.spec.ts › client language shown` | spec Added 2026-12-18 |
| A20 | Start-up backfill fills chats and clients from messages; a second run changes nothing; an erased chat stays without a language | test: `client_lang_backfill_idempotent` | spec Added 2026-12-18 |
| A21 | An erased client stays without a language | test: `client_lang_erased_client_none` | spec Added 2026-12-18, V2 |
| A22 | The chat's «Як у клієнта (авто)» hint uses the detected language (a Portuguese message the local guess reads as English shows PT) | test: `client_lang_auto_hint_uses_detected`; live: `voice-followups.spec.ts › client language shown` | spec Added 2026-12-18 |
| A23 | The voice intent and free-question schemas are built per call with `cakeId`/`productId` as an enum of exactly the current non-archived cake ids (≤ 80) and product ids (≤ 150), or null; an archived or unknown id is rejected; the prompt lists id → name (with PT names); SYS_VOICE/SYS_QUERY tell the model to pick the id by meaning (synonym, translation, colloquial form, case ending), null when none is named or it could be two | test: `voice_schema_enum_is_catalogue`, `voice_prompt_has_catalogue`, `voice_catalogue_limits` | spec 17:10, owner «tools с ограниченным списком» |
| A24 | «Створи замовлення … три кілограми червоного бархату» → the fake brain returns the id of «Червоний оксамит», the card shows it, never «немає в каталозі»; an id outside the enum is a schema mismatch (nothing changes) | test: `voice_red_velvet_becomes_catalogue_cake`; smoke phrase in `scripts/voice-smoke.ts` (`voiceSmoke` count 21) | spec 17:10 |
| A25 | `cake`/`said` stay the words heard; with cakeId null the old string matcher runs unchanged (found, or «немає в каталозі»); the id is re-checked in the DB (not archived) and kept only when her words for it are in the utterance — property: an utterance naming no cake never ends with a catalogue cake | test: `voice_no_id_old_matcher_path`, `voice_no_cake_named_no_catalogue_id` | spec 17:10 |
| A26 | «time» is gone from the order_create and order_edit action lists in SYS_VOICE | test: `voice_prompt_has_catalogue` | spec 17:10 |
| A27 | Sweep one-to-one and bounded (review F1): another project's older same-voice same-text item stays; an item made after hers was deleted stays; the same phrase said twice removes exactly 2 even with a third copy in the window; window edges −5 s in, −6 s out, +120 s in, +121 s out; the immediate and the queued deletion use the phrase up | test: `followup_sweep_one_to_one`, `followup_queue_retry_uses_phrase_up` | review 1 F1 |
| A28 | A chat with no coded message left gets `lang` NULL; the client falls back to their other chat (review F2) | test: `client_lang_falls_back_when_coded_message_deleted` | review 1 F2 |
| A29 | `/more/voice/pick` accepts only `^\d{1,2}$` (else 400, nothing spoken or saved) (review F3) | test: `followup_pick_index_strict` | review 1 F3 |
| A17 | The existing voice and speech tests stay green (old candidate lists without kind are treated as library) | test: whole `test_cmd`; live: whole `live_cmd` | R3 |

## Checklists

- R1 applies → A1–A15 (each spec call is a row). R2 applies → A3, A5, A7, A10, A27 (match window), A23 (80/150 limits) (all time rules with −1/exact/+1; seconds/ms, UTC instants). R3 applies → one deletion path, A9, A17. R4 applies: no new limits; the 5-min sweep throttle and 10-min absent grace are builder's calls that refuse nothing the owner asked for. R5 applies → DR6 → A7, A8; OPERATOR.md privacy line updated.
- D1 n.a. — no new owner-editable entity (the client's language is derived, never typed); `tts_spoken` is an internal, self-expiring record. D2 applies (queue row: queued → deleted/absent/gave-up) → A2, A3, A9. D3 applies: a double pick re-tests and saves the same voice (idempotent) → A12/A13. D4 applies: the client's language joins chats by `client_id`, never by name (A18); items matched by stable ids (`request_id`, `history_item_id`) and (voice id, HMAC), never by display names → A4, A6. D5 applies: instants in ms UTC, ElevenLabs `date_unix` seconds compared in UTC → A5.
- V1 applies: `tts_spoken.hash` (HMAC of her reply, may stem from a client name), purpose «delete her own items», retention < 24 h → A7. V2 applies: an erased client or chat gets no language back (A20, A21); the hash is not reversible and expires within 24 h, backups age out with it; the ElevenLabs copy is what this change erases → A1–A6. V3 applies → A16.
- S1 applies → A8 (no default hash key). S2 n.a. — single-owner app, routes unchanged behind the session. S3 n.a. — sessions untouched. S4 applies: no GET changes state (settings GET only reads kv) → A14 reads only. S5 applies: `/more/voice/pick` keeps the Origin check (existing `security.test.ts`); no new route. S6 n.a. — no public create, no lookup by code. S7 applies: `pick` index validated against the stored list (unknown → redirect, nothing saved) → A12 test sends `pick=9`. S8 applies: candidate names/notes rendered via `html` escaping → A11.
- U1 applies: «—» when the client never wrote (A19); no candidates / no key states exist; new notes for paid voice and denied history → A10, A14. U2 n.a. — no new form fields. U3 applies: notes are text in the card, buttons unchanged; checked in the live test at 390 px → A11. U4 applies: the pick saves only a voice that just spoke; the note shows only for the current voice → A12, A14.

## Tasks

### T1 Deletion that is real (speech.ts, migration, worker, fake server)
Files: `src/voice/speech.ts`, `src/db/migrations.ts` (27: `CREATE TABLE tts_spoken(id INTEGER PRIMARY KEY, hash TEXT NOT NULL, voice_id TEXT NOT NULL, at INTEGER NOT NULL)` + index on `at`), `src/worker.ts`, `src/web/app.ts` (pass `deriveKey(cfg.appSecret,'tts-spoken')`), `tests/voiceFollowups.test.ts`, `tests/speech.test.ts` (only where the fake's shape changes).
- `deleteHistory(x) → Promise<'deleted'|'absent'|'not_yet'|'denied'|'error'>`: DELETE by header id → 2xx deleted; 401/403 denied; 404 → lookup by request id (or id) over ≤ 3 pages since `since−120 s` → DELETE the found id; not found → `absent` when `now − since ≥ 10 min` else `not_yet`.
- `speak` and `cleanupPass` treat `deleted|absent` as done; `tts_delete` log with `{outcome, via}`; denied → kv `tts_history_denied` + hourly log; 2xx clears it.
- `recordSpoken(db, hashKey, text, voiceId, at)`; `sweepHistory(db, el, now)` (pages ≤ 5, source TTS, age > 120 s, (voice, HMAC) ∈ `tts_spoken`, not in queue); `cleanupPass` prunes `tts_spoken` at age ≥ 24 h and sweeps when kv `tts_sweep_at` ≥ 5 min old.
- Fake server: items carry `text`, `date_unix`, `source`; `lagging` (new items invisible to GET and DELETE until `settle()`), `wrongHeaderId`, `historyStatus` (forces 401/403 on history calls), `clock` for `date_unix`.
Rows: A1–A10, A16. Tests: `followup_delete_now_ok`, `followup_404_then_appears`, `followup_absent_after_10min_boundary`, `followup_wrong_header_id`, `followup_sweep_age_boundary`, `followup_sweep_only_hers`, `followup_hash_retention_boundary`, `followup_no_hash_key_no_sweep`, `followup_down_deletes_nothing`, `followup_history_denied`, `followup_logs_no_text`.
Done when: `bash scripts/n22.sh npm test` green.

### T2 Voices: premade first, test before saving, paid-voice notes
Files: `src/voice/speech.ts` (`candidates()` = `/v2/voices?category=premade` female first, then library; `VoiceCandidate.kind`; `testVoice(voiceId, s)` → `'ok'|'paid'|'error'`; kv `tts_last_fail` on 402 in `speak`, cleared on success), `src/web/routes/voice.ts` (pick), `src/web/routes/core.ts` (notes), `src/web/views/common.ts` (toast `voice_paid`), `src/demo.ts` (`/__test/voice` accepts `elevenFreePlan`), `tests/voiceFollowups.test.ts`, `tests/speech.test.ts` (candidate list now starts with premade), `e2e/voice-followups.spec.ts`, `OPERATOR.md`.
Rows: A11–A14, A17. Tests: `followup_candidates_premade_first`, `followup_pick_paid_refused`, `followup_pick_premade_ok`, `followup_silent_paid_note`; live `voice-followups.spec.ts › paid voice warned` (pick a library voice on the free plan → message, voice unchanged after reload; a premade pick works; screenshot `test-results/design/voice-paid-390.png` at 390 × 844 and 1280 × 800).
Done when: `test_cmd` and `live_cmd` green; screenshots looked at.

### T4 The client's language
Files: `src/domain/clients.ts` (`chatLangFromMessages`, `clientLangFromMessages`, `syncLangs`, `backfillLangs`, `langName`), `src/domain/translate.ts`, `src/domain/orders.ts`, `src/domain/reply.ts`, `src/web/routes/chats.ts`, `src/main.ts`, `src/demo.ts` (`/__test/ingest` `client: true`), `tests/clientLang.test.ts`, `e2e/voice-followups.spec.ts`.
Rows: A18–A22. Tests: `client_lang_follows_latest_message`, `client_lang_backfill_idempotent`, `client_lang_erased_client_none`, `client_lang_names`, `client_lang_on_client_page`, `client_lang_auto_hint_uses_detected`; live `voice-followups.spec.ts › client language shown`.
Done when: `test_cmd` and `live_cmd` green.

### T5 The voice knows the catalogue
Files: `src/voice/catalogue.ts` (new: `voiceCatalogue`, `guardCatalogue`, `saidIn`), `src/voice/brain.ts` (SYS_VOICE, `catalogueLines`, FakeBrain id contract), `src/voice/types.ts` (`said`, `cakeId`, `productId`, `intentSchemaFor`, `BrainContext.catalogue`), `src/voice/free.ts` (`querySchemaFor`, filters by id), `src/voice/engine.ts` (ids → `d.picks`, re-checked by `pickCake`/`pickProduct`), `scripts/voice-smoke.ts`, `tests/voiceCatalogue.test.ts`, `tests/voiceSmoke.test.ts` (phrase count 20 → 21).
Rows: A23–A26. Done when: `test_cmd` green.

### T3 Reply draft without a time
Files: `src/ai/openai.ts:40`, `tests/voiceFollowups.test.ts`. Row A15. Test `followup_reply_prompt_no_time`. Done when: test green.

Operator guide: OPERATOR.md voice paragraph gains: premade voices first, library voices need a paid plan (the pick refuses them on 402), history permission needed (note in Налаштування), her items are deleted within minutes and a 24 h safety sweep removes only her own phrases.

## Task → model

| Task | Model | Reason |
|---|---|---|
| T1 | opus | deletion semantics and safety for another project's items |
| T2 | opus | flow and UI decisions |
| T3 | opus | one line, done inline |
| T4 | opus | data rule across chats, backfill |
| T5 | opus | prompt contract and a server-side guard |

Notes: `video/**` and `docs/abelinha-voice-catalogue.md` are another session's untracked files; they are listed in `change_set` only so the scope check passes. This build does not touch them.

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npx playwright test --reporter=line",
 "is_web": true,
 "change_set": ["src/**", "tests/**", "e2e/**", "scripts/voice-smoke.ts", "public/app.js", "public/app.css", "DESIGN.md", "OPERATOR.md",
                "docs/compound-v/plans/2026-12-18-voice-followups.md", "docs/compound-v/runs/**", "video/**", "docs/abelinha-voice-catalogue.md"],
 "setup_cmd": "bash scripts/n22.sh npm ci",
 "budget_usd": 7, "timeout_s": 2400}
```
