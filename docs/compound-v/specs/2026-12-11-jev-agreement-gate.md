# Jev decision model as the "договорились?" gate

Date: 2026-12-11 · Depth: light · Builds on: docs/compound-v/specs/2026-12-11-abelinha-crm.md (AI proposals), docs/compound-v/specs/2026-12-11-openai-lidl-photos-slices.md (OpenAI)

## Request (owner, verbatim)
- «ИИ должен по сообщениям определять готов ли заказ. JEV, например может помочь определить, договорились уже или нет»
- «Изучи блядь что такое Решающая модель и что такое JEV»
- After my proposal: «У меня даже ключ для него есть»

## Facts (research, 2026-12-11)
- **What Jev is:** a "System One" decision model from TypeSafe AI.
- **Docs and auth:** docs at https://docs.typesafe.ai. Auth is `Authorization: Bearer <key>`.
- **Endpoint:** `POST https://api.typesafe.ai/v1/systemone`.
- **Request:** `{ "model": "jev-latest", "state": <string|object|array of strings>, "questions": { "<name>": { "type": "noul", "instructions": "<yes/no question>", "criteria"?: ... } } }`.
- **Response:** `{ "model": "jev-1.14.0", "answers": { "<name>": { "type": "noul", "noul": 0.98 } }, "usage": {...} }`.
- **Limits and errors:**
  - limits are 64k tokens per request and 32k per question;
  - 429 means rate limited and 529 means overloaded; both carry `retry-after`.
- **Pricing:** $0.042 per million input tokens; output is free.
- **Data:** not trained on customer requests. The DPA is on typesafe.ai. Retention and GDPR are not yet checked.
- **Language support is not documented.** It is known to be weak with numbers and dates. jevai.net is an unofficial third-party site and must not be used.

## Design (my calls)
1. **Optional:** a new env var `TYPESAFE_API_KEY`.
   - Without it, the pipeline works exactly as now, with OpenAI deciding and extracting.
   - With it, Jev runs first on each chat update.
2. **Messages belong to orders (owner, 2026-12-11).** Asked «А если в 30 последних сообщениях будут предыдущие заказы?», the owner said: «Нужно исключать все сообщения, которые относились к предыдущему заказу. Для этого, когда формируется заказ, сообщения должны быть связаны с заказом, чтобы заново не попадать в новые переписки».
   - **Link on create:** when an order is created from a chat, either by confirming an AI proposal or by hand with «Замовлення» in the chat, every not-yet-linked message of that chat up to and including the moment of creation (the proposal's anchor message) is linked to that order. This is a new nullable messages.order_id.
   - **Link on confirmed change or payment:** when the owner confirms a change or payment proposal for an order, the not-yet-linked messages up to that proposal's anchor are linked to that order too.
   - **Link on reject:** when the owner rejects a proposal («Ні»), the messages up to its anchor are marked as handled (no order), so the same conversation is not proposed again.
   - **Window:** Jev and OpenAI see only **unlinked, unhandled** messages, at most the last 30. If there are none, both are skipped. The chat's still-open orders go in as context (cake, date, status), so "change or paid" can refer to them.
   - **Owner control:**
     - On a message in the chat, the menu has «Привʼязати до замовлення…» and «Відвʼязати», for when the AI or the timing is wrong.
     - The order page shows «Переписка щодо замовлення» with its linked messages.
   - **Existing data:** for orders that already exist with a chat_id, link the messages of that chat up to the order's created_at (migration). Messages after the last order stay unlinked.
   - **Kept:** the existing fingerprint dedupe and the "maybe_existing" kind.
3. **Gate:**
   - **State sent:** the unlinked window from item 2 (≤ 30 messages), as plain lines `[дата час] клієнт:`/`ми:` with the text and voice transcripts. No names, phones or other client fields beyond the message text.
   - **Questions:** two noul questions are sent in one request, the main one "agreed" and a second one "change or paid".
     - agreed: did the customer and the baker agree on a specific order (product, and a date or time)?
     - change_or_paid: does the customer change an already agreed order, or say she has paid?
   - **Routing:**
     - If either score is ≥ the threshold, OpenAI extraction runs as now and the proposal card gets an «впевненість N%» hint.
     - If both are below it, OpenAI is skipped for this update.
4. **Threshold:** it lives in Settings → ШІ («Поріг Jev», default 0.35, low on purpose so real orders are not missed) and is editable.
5. **Safety net against missed orders:**
   - Once a day, the worker runs the normal OpenAI check on chats that had new messages that day and were gated "no".
   - The chat page has a «Перевірити ще раз» button that forces the OpenAI check.
6. **Failure:** if Jev fails (network, 4xx/5xx, timeout 5 s), the chat falls back to OpenAI for that update, the error is logged without the key or content, and a single warning shows in Підключення. A rate limit honours `retry-after`.
7. **Cost:** Jev usage counts in the AI budget in € (input tokens × price, editable, default $0.042 per million).
8. **Підключення:** a Jev row shows the status (not set / working / error), the last scores for debugging in the chat's AI drawer, and a live «Перевірити ключ» button that sends one harmless request.
9. **Tests:** a fake Jev server. No live calls in tests. The live check at deploy uses the owner's key on a few real chats, comparing the gate with OpenAI's decision.

## Out of scope
Replacing OpenAI extraction or translation with Jev.

## Also in this run (review findings of run 20261212-220946, cooking page; all low)
1. **Doubled title:** the page title reads «Помилка: Помилка: …» on a what-if error.
2. **Name cap and emoji:** the 200-character name cap counts UTF-16 code units, so 150 emoji are refused. Count by grapheme or code point.
3. **Very small amounts:** they show as «0 г», and the «точно» value can contradict the rounding.
4. **Bad ?w= with no recipe:** on a cake with no recipe it returns 400 with an error title but no visible message.
5. **Ticks on removed ingredients:** a tick on an ingredient later removed from the recipe cannot be unticked, and it comes back if the ingredient is re-added. Drop orphan ticks.
