# Spec: two cakes in one chat are two orders and two correct cards

## Request (owner, 2026-12-16; the LAST message decides)
1. With a screenshot of «Сьогодні»: two cards «ШІ знайшов домовленість» for one client, «Червоний оксамит і Медовик · 1,5 кг» and «Красный бархат с вишней и медовик · 1,5 кг»:
   > Ну и как обыграть такой случай? Человек заказывает два торта, и ИИ обнаруживает два заказа, но пишет в каждый хуйню, которую под потом не может распарсить. Неужели нельзя дать ограниченного количество названий тортов модели, чтобы она не терялась? Предусмотри такую ситуацию, что договоренность может состоять сразу на несколько тортов
2. With a screenshot of the confirm form: «ШІ не знайшов «Червоний оксамит і Медовик» у каталозі — оберіть торт»:
   > вот последствия
3. > Нет, это два разных торта и два разных заказа от одного человека. Я не буду пока оформлять их, пока ты не пофиксишь распознавание заказов. Как пофиксишь, я жду две карточки про найденные заказы, офромленные правильно и потом буду нажимать на кнопку создания. Сделай все правильно и отчитайся

Questions are waived; what the owner did not say is the lead's call.

## What was found (production, read only)
- The model gets the catalogue, but its answer has room for ONE cake (`Agreement.cakeId/cakeName/weightKg/qty`), so it glued the names, cakeId null, qty 2. Both cakes are in the catalogue: 12 «Червоний оксамит» (40 €/kg), 8 «Медовик» (33 €/kg).
- The second card is the same agreement read again five minutes later after one more OUT message: `fingerprint` hashes the free-text name, which came out in another language, so the open proposal was not recognised.
- The chat, in short (ru): client: can you make red velvet with cherry, if not then chocolate with cherry and white cream; owner sends the price list, then «Да, я готовлю красный бархат. С вишней стоимость будет 45€/кг»; client: «Муж говорит, ещё и медовик. Можно пожалуйста по 1.5 кг?»; owner: «Ок, я чуть позже напишу вам, сориентирую на какой день»; client: ❤️; owner: «…на 19.12 смогу подготовить тортики. Если вам подходит… предоплату на МВ?»; client: «Да, конечно, сколько и куда?»; owner: a phone number and «50€»; owner: a map link, the hand-over place.

## Decisions
1. **The answer is a list of orders, one cake in each.** Every entry carries all its own fields (cake, weight or pieces, packaging, decor, date, time, recipient, quote, wishes, agreed price per kg, kind, orderId…). «по 1,5 кг» means each cake. Two pieces of the same cake and weight stay one entry with qty when the catalogue unit is pieces; two kg cakes of the same kind are two entries. A chat with one cake gives a list of one; nothing agreed gives an empty list.
2. **The cake can only be picked from the list**: cakeId in the strict answer schema is an enum of the current, not archived catalogue ids (built per call) or null. null only for a cake really not in the list, then cakeName is its short Ukrainian name. A variation of a listed cake (with cherry, less sugar, another decor) is that cake plus the wish. The prompt says to map names in any language to the list. The server checks the id again. One entry never holds two cakes.
3. **One card per order**, each with the catalogue's Ukrainian name, weight, date: «Червоний оксамит · 1,5 кг», «Медовик · 1,5 кг», same date. The wish («з вишнею») is shown on the card in Ukrainian and goes into the order's notes. The quote on each card is the sentence that fits that cake when there is one.
4. **The agreed price**: when the owner named another price per kg in the chat for this cake (45 instead of 40), the form starts with it, shows plainly that it differs from the list price, lets her change it, and the order stores it (`unit_price_cents` exists). The catalogue price does not change. Never taken from the price list message or from the client's words alone.
5. **No time in the chat**: 12:00 may stay prefilled as now, but the form says in plain words that no time was agreed, so it must be checked.
6. **Reading again never multiplies cards.** For a chat, an entry matching an open card (same cake; for a cake not in the list the same normalised name; date equal or one of them missing) updates it without a new notification. Open cards made from the same still unlinked messages that the new reading no longer contains are replaced (dismissed), so a glued card disappears when the correct ones arrive. Cards she snoozed or rejected, and accepted ones, keep today's behaviour per order; rejecting one cake does not reject the other.
7. **Creating the first order must not spoil the second card**: confirming links the messages to the first order; the second card stays open with its data, can be confirmed, is not dismissed or turned into a «change» by the next reading, and its order also opens the same chat and shows its quote.
8. Changes and payments: each entry names the order it touches (as now through orderId); one message may hold a change to one order and a new cake. A payment for two open orders without saying which: one «paid» card is enough, as today, never two.
9. The notification texts name one cake each. Nothing is sent to the client by itself.
10. Old stored proposals (one cake in the payload) still open and can be confirmed.
11. A safe way to re-read one chat on production already exists (forced check button); after release the lead uses it for this chat, and the two wrong cards must become the two right ones.

## Edge cases
Three cakes; a kg cake plus macarons in pieces; different dates for two cakes; the client adds a cake after the first order exists; the client drops one of two cakes before confirmation; a cake not in the list beside a listed one; an archived cake; a history import; the Jev gate unchanged; the model returns a duplicate entry, an unknown id, or more than 10 entries (cut); form sent twice.

## Checks
Unit tests with this chat (names removed) through the fake AI and the schema builder: two cards 12 and 8, 1.5 kg each, 2026-12-19, 45 €/kg and the wish on the first; the five-minutes-later reading adds nothing; the two old glued cards disappear; confirm first, read again, confirm second. Playwright laptop and iPhone: two cards → create first → second still right → create second. Screenshots 390 and 1280 px. The existing AI tests adapted only where the answer's shape changed. The lead checks the prompt with the real model on production before release.

## Out of scope
Linking or grouping the two orders, common prepayment, several cakes in one form.

Parallel: no
