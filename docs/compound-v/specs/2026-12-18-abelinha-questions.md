# Абелінья: honest «не вмію», payments question, free questions, name spelling

Date: 2026-12-18 · Follow-up to `2026-12-18-abelinha-voice-assistant.md` (deployed ffa431b) · Parallel: no

## Request

> [screenshot: she said «Сьогодні отримала передоплату. Скільки вона складала?», Абелинья answered «Не розчула, повторіть, будь ласка.»] Как это не розчула? Нихуя не работает

> Делай все три. И ее зовут "Абелінья" - исправь

«Все три» = the three points proposed to the owner:
1. When a request is understood as speech but is not something she can do, she says so honestly: «Почула: „…“. Такого я поки не вмію» plus what she can do. «Не розчула» only for real silence/noise (empty or meaningless transcript).
2. A new question about payments received: «Скільки передоплат сьогодні / за тиждень?», «Скільки заплатила Міра?» — sums and which orders.
3. Free questions: any question about orders, payments and shopping without a fixed list («хто ще не доплатив за грудень?», «скільки медовиків цього місяця?»), answered from the CRM's data with a link; may sometimes be imprecise (owner accepted).

## Facts found (2026-12-18, on the server)

- iPhone installed app: the microphone reopened by itself («Слухаю…»), transcription was correct. Open item O4 of the first run is answered: it works.
- `OpenAiBrain.understand` returned `kind: unclear` for her phrase because no `q_*` matches «payments received»; `engine.ts:102` maps `unclear` to «Не розчула». Other phrases are understood correctly (`order_prepay` Міра 20 €; `q_due` weekday 6).

## Decided by the owner

- All three points above.
- The name is spelled **«Абелінья»** (Ukrainian «і») everywhere she is named: UI, spoken and written replies, settings, the order-history marker, the ElevenLabs voice name, docs.

## My calls (marked)

- **[call] Free questions are read-only and answer only from CRM data**: orders (all states, dates, clients' names, cakes, weights, prices, prepayments, balances, status), payments, bakes, products and prices, the shopping list, monthly analytics. **Not** chat message text (client messages are data an attacker controls — prompt injection — and hidden chats store nothing); not erased/anonymised clients beyond what orders already show. The model never gets tools that write. Nothing changes from a free question; there is no card to confirm.
- **[call] How:** the builder decides (e.g. the model picks from a set of safe read-only query functions with parameters and then phrases the answer from their results; or a compact data summary for a period). Requirements: numbers in the answer come from the CRM's own computation, not the model's arithmetic where avoidable; the answer is short (spoken ≤ ~2 sentences, details on the card), in pure Ukrainian, with a link to the most relevant page; when the data does not answer the question she says so instead of guessing.
- **[call] Routing:** the five fixed questions and the new payments question keep their fixed answers; anything else that is a question about the business goes to the free-question path; a request to *do* something she cannot do gets the honest «Такого я поки не вмію» with 3–4 examples of what she can do; «outside» (weather etc.) stays as is.
- **[call] Payments question («q_paid»):** money received in a period (default today; «сьогодні», «вчора», «за тиждень», «за грудень») and/or from one client: prepayments and final payments, with sum, per order (client, cake, date) — counted from the same stored payment fields the orders/analytics use. Lisbon days.
- **[call] Cost:** free questions use the existing AI budget (task «voice»); per-session voice rate limits stay.
- **[call] Old history entries** written «через Абелинью» before the rename: shown as «через Абелінью» if the marker is a code rendered at display time; if it is stored text, the builder migrates it or renders it — no history row may keep the old spelling visible.

## Edge cases

- Empty transcript / noise → «Не розчула…». Clear transcript, unknown → honest reply quoting what she heard (the quote is shown on the card; spoken reply may shorten it).
- A free question naming a client with two matches → answer for both or ask which (builder's choice, never silently pick one).
- A free question about a hidden chat's person: answers from orders only; never from chat text.
- Zero results («сьогодні оплат не було») is an answer, not «не вмію».
- Model down → the existing «can't understand now» path.

## Added by the owner during the build (2026-12-18)

> Кстати на моем ноутбуке кнопка с Абелиньей стала поверх кнопки создания заказа

The floating bee button covers the «new order» button on the laptop (desktop width). Fix: the bee must never cover any page's own buttons (especially the primary «+ / Нове замовлення» action) at desktop and phone widths; a browser test asserts the bee does not overlap the page's action buttons on the orders page at desktop and iPhone sizes.

> «Клієнт: без клієнта» - такого никогда не должно быть. Сам поставь "Марія" - заказ закрыт и нихуя уже не отредактируешь

Order №6 (Київський, 2026-12-18, closed) was fixed by hand on the server: new client «Марія» (id 6) linked, history event «Клієнт: Марія (додано після закриття)», DB copy `/data/backups/before-order6-client-20261218.sqlite`.

Owner decision: an order must never be without a client.
- **Client is required** wherever an order is created or edited: the new-order form, the edit form, order from a chat proposal (the chat's client), and Абелінья's `order_create`/`order_edit` (she asks «Для кого замовлення?» when missing). The error text is plain Ukrainian on the field. «без клієнта» never appears as a choice.
- **[call] A closed (or issued) order's client can still be set or corrected**: a small «Клієнт» edit on the order page that changes only the client, with a history event; prices, weights and payments of a closed order stay locked.
- **[call] Existing orders without a client** (none left on the server after the fix above; tests/demo may have some): they show «Клієнт не вказано — додати» linking to that client edit, not «без клієнта».

## Out of scope

Write actions from free questions; reading chat text; charts.

## Constraints

The owner's rule from approval of the first run stays: nothing that works today may break. All existing unit and browser tests stay green; existing voice tests change only where they assert the old spelling or the old «не розчула» on an understood phrase.
