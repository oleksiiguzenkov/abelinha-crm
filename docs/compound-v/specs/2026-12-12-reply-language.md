# Reply language, Ukrainian translations, dictation

Date: 2026-12-12 · Depth: light · Builds on: docs/compound-v/specs/2026-12-11-abelinha-crm.md (chat replies), docs/compound-v/specs/2026-12-11-jev-agreement-gate.md

## Request (owner, verbatim)
- «Там где можно сгенерировать ответ заказчику на его месседж - язык должен браться тот, на котором пришло сообщение от заказчика и отдельно всегда даваться перевод на украинский, чтобы жена могла понять, что написано»
- «При генерации ответа нужно дать возможность надиктовать ответ, а ИИ переведет его на язык пользователя»
- On using Jev for the language: I advised against it, because OpenAI returns the language in the same call for free and Jev's language support is undocumented. The owner made no objection.

## What changes
1. **Reply language** is the language of the client's latest incoming message or messages, those after our last outgoing message. OpenAI detects it in the same reply or translate call.
   - The language selector gets «Як у клієнта (авто)» as its default, and a manual pick still overrides it for that draft.
   - The old sticky chat-level language guess no longer decides the default.
2. **The draft always shows a Ukrainian translation** under it (this already exists, so keep it), so the owner sees exactly what will be sent. If the draft is in Ukrainian, no translation is shown.
3. **Incoming client messages not in Ukrainian** get a grey «Переклад: …» line under them.
   - The fast model translates each message once, and the translation is stored, so it is not translated again.
   - A message already in Ukrainian or Russian, by a cheap local check or the model's own answer, is not translated.
   - Hidden or erased chats are never sent.
   - The cost counts in the AI budget.
4. **Dictation:**
   - The mic button sits next to «Згенерувати відповідь» and is prominent.
   - The owner may dictate in any language: the transcription auto-detects instead of forcing 'uk'.
   - The result is translated into the reply language from item 1, with the Ukrainian back-translation and the transcript shown.
   - Typed Ukrainian text can be translated the same way, as now.
5. **Fakes mode** shows all of this in the demo.
