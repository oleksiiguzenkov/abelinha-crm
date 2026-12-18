# Абелінья follow-ups: history deletion, reply draft, library voices

## Request (owner, verbatim)

«да». This was the answer to my proposal to fix three things in one small follow-up:
1. spoken replies are not deleted from ElevenLabs history;
2. the AI reply draft still suggests confirming a pick-up time;
3. a library voice can be picked in Налаштування, and on the free plan Абелінья then goes silent with no explanation.

## Facts found on production (2026-12-18)

- 13 Абелінья replies from 12:25 to 15:14 were still in the ElevenLabs history (voice Jessica, model eleven_multilingual_v2), and `tts_cleanup` was empty. So `deleteHistory` reported success without deleting anything. A manual `DELETE /v1/history/{history_item_id}` with the same key worked (200 for all 14 items).
- Suspected cause: `src/voice/speech.ts` `deleteHistory` counts `404` as done (`return d.ok || d.status === 404`). Right after the TTS call the item may not exist yet, so a 404 means "not yet", not "gone". The id from the `history-item-id` response header may also not match. The builder confirms the real cause against the ElevenLabs API docs before fixing it.
- The owner picked library voice «Vira - Natural and Young Storyteller» (`nCqaTnIbLdME87OuQaZY`). Every TTS call failed with `tts_http_402` (paid plan required), and she was silent. I set the voice back to premade Jessica (`cgSgspJ2msm6clMCkdW9`), keeping model `eleven_v3`.
- `src/ai/openai.ts:40` SYS_REPLY: «Confirm concrete wishes plainly: the cake they want, the weight, the pick-up day and time». Orders no longer have a time (run 20261218-153252-run).

## Decided by the owner (earlier rules that still apply)

- Each spoken reply is deleted from ElevenLabs history, and no audio is stored.
- The account stays on the free ElevenLabs plan.
- Orders have a date only.

## My calls

- **[call] Deletion.** A 404 right after generation is not success. It goes to the retry queue with the existing backoff, up to the existing give-up limit. Success means 2xx on DELETE, or the item is confirmed absent by a history lookup (by request id or by id). When the response header has no id, the item is found by request id as today. The worker's cleanup pass also sweeps: any history item older than 2 minutes, from the voice set in Налаштування and with source TTS, that is not in `tts_cleanup` and was created by this account's Абелінья is deleted. To stay safe for other uses of the account (the presentation video uses ElevenLabs too), the sweep only deletes items whose text exactly matches a reply Абелінья spoke. It keeps a short-lived in-memory or DB record of hashes of spoken texts with their times (no text stored), and drops hashes after 24 h. If the builder finds a cleaner safe way, that's fine, but nothing that Абелінья did not say may ever be deleted.
- **[call] Logging.** Every deletion attempt logs its outcome code (no text). `tts_cleanup_gave_up` stays.
- **[call] Reply draft.** The instruction becomes «the cake they want, the weight and the pick-up day». No time is asked for or confirmed. Order context sent to the model already has no time.
- **[call] Library voices.** In Налаштування, library candidates carry a note: «Голоси з бібліотеки ElevenLabs працюють лише на платному тарифі». Picking one first tries a short test generation (≤ 20 characters, deleted at once). On 402 the voice is not saved and the page says so in plain words. Premade voices (account voices, category premade) are offered first. The page also shows why she is silent now when the last TTS failed with 402 (stored as a reason code, no text), e.g. «Абелінья мовчить: обраний голос потребує платного тарифу ElevenLabs — оберіть інший». The text-only fallback is unchanged.

## Security, data, operations

No new routes unless the builder needs one for the voice test (then: session, Origin check and rate limit like its siblings). Nothing personal is stored. Text hashes are not reversible, and only hashes of Абелінья's own replies are kept, for ≤ 24 h. Deploy needs no migration, or an additive one only.

## Edge cases

- ElevenLabs is down during cleanup: retries continue, and nothing unrelated is deleted.
- The key lacks history permission (401/403): logged once per hour. Speech keeps working, and Налаштування shows a plain note.
- The same phrase is said twice: both items are deleted.
- A history item from the video session (not Абелінья's text): never deleted.

Parallel: no

## Added 2026-12-18: the client's language («Мова: —»)

Owner, with a screenshot of client «Мира» (Telegram, two orders) showing «Мова —»: «в чем проблема определить язык пользователя, если он сделал заказ через диалог и мы видели каким языком он пишет?»

Facts (production): `clients.lang` is copied once from `chats.lang` when the client is created (`src/domain/clients.ts:23`). Nothing ever writes `chats.lang`: 0 of 84 chats and 0 of 3 clients have it. Each incoming message does get its language (`messages.lang`: pt 13, ru 13, uk 10, null 28, '-' 2).

[call] The client's language is the language of their latest incoming message with a real code (ignore null and '-'), across all of their chats. It is shown on the client page as a readable Ukrainian name («португальська», «російська», «українська», «англійська»…; unknown codes shown upper-case). Keep `chats.lang`/`clients.lang` in step when a message's language is detected (so «Як у клієнта (авто)» in chats shows it too), and backfill existing rows at start-up from messages (idempotent). «—» only when the client has never written. Erased clients stay without a language.

## Added 2026-12-18 17:10: «червоний бархат» → «Червоний оксамит»

Owner, with a screenshot: «Створи замовлення на наступний вівторок для Марії, три кілограми червоного бархату» → «Торта «червоний бархат» немає в каталозі.» Owner: «Какого хера она не может сопоставить червонец бархат и червонец оксамит?»

Cause: the voice model (`src/voice/brain.ts` SYS_VOICE) never sees the catalogue and returns the cake «as said». `src/voice/match.ts` `findCakes` then compares spellings only, and «бархат» shares nothing with «оксамит». The chat-reading AI (`src/ai/openai.ts:17`) already matches «in any language or spelling» against the catalogue; the voice did not.

[call] Give the voice model the current catalogue: names of cakes that are not archived, at most 80, plus their PT names. Instruct it to return `cake` as the EXACT catalogue name when what she said means that cake: a synonym, a translation (Russian, Portuguese, English), a colloquial form, case endings («червоного бархату», «red velvet», «красный бархат», «наполеончик» → «Наполеон», if the catalogue has it). Otherwise return the name as said, never guessing between two different cakes. Same for edit (cake slot) and for free questions about cakes. The string matcher stays as it is and runs on the result. The card still needs the confirm tap, so a wrong match can be seen before anything changes. Tests:
- unit: the prompt includes the catalogue;
- fake brain: «червоного бархату» → «Червоний оксамит»;
- a property: no catalogue name is ever returned for an utterance that names no cake;
- smoke phrase in scripts/voice-smoke.ts.
Same treatment for products in order_extra and shopping: give the model the product names, at most 150. Its own extra call is fine if the prompt grows too big.

Also remove «time» from the order_create and order_edit action lists in SYS_VOICE. The slot can stay ignored.
