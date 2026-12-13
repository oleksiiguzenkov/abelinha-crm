# Operator guide

## 1. Deploy on the Hetzner VPS

The VPS already runs Caddy on ports 80/443. This app does **not** publish 80/443: the web container listens on `127.0.0.1:3010` and Caddy proxies to it.

1. Copy the repository to the server, create `.env` from the table in README.md (real random secrets: `openssl rand -base64 36`).
2. Off-site backups: put an SSH key for the Storage Box in `./secrets/ssh/` (`id_ed25519`, `known_hosts`), set `BACKUP_TARGET=uXXXX@uXXXX.your-storagebox.de:abelinha`.
3. `docker compose build && docker compose up -d`
4. `docker compose run --rm web npm run setup-account` — set the password, write the 10 recovery codes down offline.
5. Add `deploy/Caddyfile.snippet` to the Caddyfile and `caddy reload`. DNS: `crm.abelinhafeliz.pt` → the VPS.
6. Open the site, log in, then **Ще → Підключення**: Telegram (QR code or phone code), WhatsApp (QR in Linked devices), Instagram (paste the long-lived token of the professional account; set the webhook URL `https://crm.abelinhafeliz.pt/webhooks/instagram` and the verify token in the Meta app).
7. **Ще → Налаштування → Увімкнути сповіщення** on each phone (on iPhone: first "Add to Home Screen").

Caddy snippet (also in `deploy/Caddyfile.snippet`):

```
crm.abelinhafeliz.pt {
	encode zstd gzip
	request_body {
		max_size 25MB
	}
	reverse_proxy 127.0.0.1:3010
}
```

Health: `curl -s https://crm.abelinhafeliz.pt/healthz` → `{"ok":true,"db":"ok","worker":"ok",...}`. `worker: stale` means the worker has not written a heartbeat for 3 minutes: `docker compose logs worker`.

## 2. Backups and restore

- Once a day (the first worker pass after midnight, Lisbon time) the worker writes an encrypted copy (AES-256-GCM, key derived from `APP_SECRET_KEY`) of the database and media to `/data/backups`, keeps 30 days locally and uploads it with the erasure ledger to `BACKUP_TARGET`; copies older than 30 days are removed there too.
- Restore: `docker compose stop web worker`, then `docker compose run --rm web npm run restore -- /data/backups/backup-YYYY-MM-DD.abk`, then `docker compose up -d`. The restore re-applies every erasure recorded since (`/data/erasures.jsonl`) before the app serves anything.
- Keep `APP_SECRET_KEY` in a password manager: without it the backups cannot be decrypted.

## 3. Record of processing (GDPR art. 30)

| | |
|---|---|
| Controller | Abelinha Feliz (sole trader), Portugal — contact: the owner's e-mail on abelinhafeliz.pt |
| Purpose | Taking and fulfilling cake orders agreed in chats; costing and pricing; bookkeeping of the owner's own business |
| Lawful basis | Contract (art. 6(1)(b)) for clients' order data; legitimate interest (art. 6(1)(f)) for keeping the conversation history that documents an order |
| Data subjects | Clients and people who write to the business; the owner's personal contacts whose chats sync from her own Telegram/WhatsApp (shown only to her; the owner can hide or turn off any chat) |
| Data | Name, phone or messenger handle, chat messages and media, clients' voice notes as received; the owner's own voice replies are transcribed and the recording is not stored, orders (cake, weight, date, price, payments) |
| Recipients / processors | TypeSafe AI, only when `TYPESAFE_API_KEY` is set (Jev decision model: message text and transcripts of free chat messages, without names or contacts; not trained on requests; retention per its DPA, to be checked), OpenAI (AI reading of chats, drafts, translations of incoming messages into Ukrainian, receipts, and speech-to-text of the owner's own voice replies — only chats not hidden or turned off; API data is not used for training; requests are sent with `store: false`; OpenAI keeps API abuse-monitoring logs for up to 30 days, transcriptions are not retained), Meta (Instagram messages, official API), Telegram and WhatsApp (the messengers themselves), Hetzner (hosting and Storage Box, EU) |
| Transfers outside the EU | OpenAI (USA) under its Data Processing Addendum with Standard Contractual Clauses |
| Retention | Chat messages not linked to an order: 24 months, then deleted. Orders and the messages linked to them: kept for bookkeeping (anonymised on erasure). AI usage records: 12 months. Login failures: 2 days. Sessions: 30 days idle / 180 days maximum. Backups: 30 days rolling. Application logs: no message text or phone numbers, only ids. |
| Security | Single owner account: argon2id password + device code sent to her Telegram; recovery codes; HTTPS only; CSRF and rate limits; encrypted backups; data volume private to the containers |
| Rights | Access/export: **Клієнт → Експорт** (JSON). Erasure: **Клієнт → Стерти** or **Чат → Стерти** — removes messages and media, anonymises orders, records the erasure so a restored backup is erased again; backups age out in 30 days |

## 4. Privacy notice for clients (send or pin in chats; also on the website)

**Português**

> **Privacidade — Abelinha Feliz.** Para preparar a sua encomenda guardamos o seu nome, o contacto da conversa (Telegram, WhatsApp ou Instagram), as mensagens sobre o bolo e os dados da encomenda. Usamos um assistente de IA (OpenAI, EUA, com cláusulas contratuais-tipo) para ler as mensagens e preparar respostas; nada é enviado para publicidade. As mensagens sem encomenda são apagadas após 24 meses; os dados das encomendas ficam para a contabilidade. Pode pedir uma cópia dos seus dados ou que os apaguemos a qualquer momento, por mensagem. Pode também reclamar junto da CNPD (www.cnpd.pt).

**English**

> **Privacy — Abelinha Feliz.** To prepare your order we keep your name, the chat contact (Telegram, WhatsApp or Instagram), the messages about the cake and the order details. An AI assistant (OpenAI, USA, under Standard Contractual Clauses) reads the messages and drafts replies; nothing is used for advertising. Messages without an order are deleted after 24 months; order records are kept for bookkeeping. You can ask for a copy of your data or for it to be erased at any time, just send us a message. You may also complain to the CNPD (www.cnpd.pt).

## 5. Privacy policy text for the Meta app (Instagram API)

Paste at a public URL (for example `https://abelinhafeliz.pt/privacidade`) and enter that URL in the Meta app settings → Basic → Privacy Policy URL.

> **Privacy Policy — Abelinha Feliz CRM**
>
> Abelinha Feliz is a small cake kitchen in Portugal. Our private CRM connects to our own Instagram professional account through the Instagram API to receive and answer direct messages sent to us.
>
> **What we receive:** the Instagram-scoped user id, username/name, and the messages and attachments you send to our account, and our replies.
> **Why:** to answer you and to take and deliver your cake order. We do not use the data for advertising and do not sell or share it with third parties, except the processors that run the service: Hetzner (hosting, EU) and OpenAI (AI reading of messages to draft replies and order summaries, USA, under a Data Processing Addendum with Standard Contractual Clauses; not used to train models).
> **How long:** messages without an order are deleted after 24 months; order records are kept for bookkeeping; backups are kept 30 days.
> **Your rights:** you can ask for a copy of your data or for its deletion by sending us a direct message or writing to the e-mail on abelinhafeliz.pt. Data deletion requests are carried out within 30 days, including backups as they rotate. You may complain to the Portuguese data protection authority, CNPD (www.cnpd.pt).
> **Contact:** the e-mail address on abelinhafeliz.pt.

## 6. Routine

- Monthly: glance at **Ще → Підключення** (channel status) and `/healthz`.
- Telegram or WhatsApp logged out (new phone, long offline): reconnect from **Підключення**; messages missed while disconnected are fetched on reconnect where the messenger allows.
- OpenAI: create a project key at platform.openai.com → API keys, put it in `OPENAI_API_KEY`, restart. Spending shows in **Ще → Налаштування → ШІ та канали** (warns at 80 % and 100 % of the monthly budget, never stops). Models and the USD→EUR rate are edited there too, no restart; prices are in `src/ai/budget.ts` (an unknown model is counted at the dearest known price).
- Lidl product photos: the worker looks up Lidl products on the public lidl.pt search (at most 1 request per second, no login, only product words are sent) after each receipt, and **Ціни → продукт → «Знайти фото на lidl.pt»** does it on demand. «Це не той товар» picks another of up to 6 results, «Без фото» removes it for good, «Своє фото» uploads a photo that always wins. lidl.pt shows only part of the range online, so some products get no photo (tried again after 7 days). If lidl.pt changes or blocks, **Підключення → Фото з lidl.pt** shows it and nothing else is affected.
- Lidl Plus shopping list («Відправити в Lidl Plus» on **Закупи**): uses the same Lidl Plus refresh token as the receipts (unofficial API, may change without notice). Setup once: **Підключення → Lidl Plus** → save the token → «Завантажити списки з Lidl Plus» → pick the list and check the store (Store-Id like `PT1234`; pre-filled from the favourite store in the app; digits alone get `PT` added) → «Зберегти список і магазин». Without a choice the first list and the favourite store are used. What it sends: only Lidl items not ticked and not «Є вдома», titled with the Portuguese receipt name (else the Ukrainian name) and `×<packs>`, quantity = packs; no client data. It remembers what it sent per list (table `lidl_list_items`), so pressing again updates quantities instead of adding duplicates; an item deleted in the app comes back only if still needed and pressed again. It removes items it added itself once they are no longer needed (bought, «Є вдома», or out of the period); it never touches items you added by hand or ticked in the app. At most 1 request per second, 10 s timeout. Errors show on **Закупи**: «Lidl Plus: увійдіть знову» → paste a new token; «не відповідає» → try later. A new token saved in **Підключення** is used at once.
- Lidl Plus live check at deploy (once, with the owner's token, on the server): `docker compose exec web npx tsx scripts/lidl-shopping-probe.ts` lists the lists, adds one item «ABELINHA TESTE <time>» to the chosen (or first) list, reads it back and deletes only that item. If it fails, the shopping list in the CRM keeps working; send the output (it contains no token) to the developer.
- Instagram token: long-lived tokens last 60 days. Before it expires (or when the connection shows an error), generate a new one in the Meta app and paste it in **Підключення**.
- New order form: weight from 0,2 kg, no upper limit (orders saved earlier under 0,2 kg can still be edited if the weight is not changed). Packaging is one price «Упаковка, €»: the amount goes into the client price and the same amount into the cost. The packaging presets in **Налаштування** are kept but the form no longer uses them. The price block updates by itself as you type; there is no «Порахувати». Oven electricity is no longer in the price or the cost of new calculations (closed orders keep their stored numbers); the oven kWh and tariff settings only feed the analytics electricity estimate. To bring back the client «Духовка» surcharge, set `OVEN_SURCHARGE_TO_CLIENT = true` in `src/domain/pricing.ts`.
- Recipe form (**Рецепти → торт → Змінити рецепт**): as many ingredient rows as needed («+ Додати інгредієнт», «×» removes a row; up to 200). The product field is a search with photos: type a few letters of the Ukrainian or Portuguese receipt name. If the product is missing, choose «+ Новий продукт «…»», pick грами / мілілітри / штуки, optionally the package size and price, and «Створити продукт»: it is saved as a Lidl product (package 1000 г/мл or 10 шт if left empty) and the worker finds its lidl.pt photo within a few minutes; change the store or price later in **Ціни**. Typing an existing name with the same unit picks the existing product instead of making a copy. «Випікання» and «Збирання» are no longer on the form: values saved earlier (and from the ChatGPT import) are kept and still feed the analytics electricity estimate and «Прибуток за годину роботи»; a cake without them is simply left out of that chart, and a missing bake time no longer marks a recipe «Неповні ціни».
- Ingredients: the order page shows «Інгредієнти на <вага>» — the recipe scaled to the order with exactly the numbers the shopping list uses (whole grams, 0,1 г under 10 г, «менше 0,1 г» for tiny amounts, pieces rounded up, the exact value in small text when rounded). A merged cake's page shows it for the cake weight, and each of its orders shows the whole cake with «Спільний торт: N кг» and a link. There is no separate «Приготування» page and no ticks any more (owner, 2026-12-12; migration 13 drops the old tick table).
- Closing an order: «Закрити замовлення» (and the evening push «… видано?») opens one window: «Реальна вага, кг» (filled with the ordered weight; 0,2 … 1000 кг) re-prices the order; «Непередбачені витрати, €» (empty = 0, comma or dot, up to 10 000 €), e.g. layers that failed and were baked again, goes into the cost only, never into the client price, so the profit drops by that amount; it shows on the closed order and in **Аналітика** («Непередбачені витрати»). A merged cake is closed from its page with «Зважити й закрити»: its unexpected costs are split between its orders by weight; its orders are then closed for payment only. Without JavaScript the same form opens as a page. Old orders keep 0 (migration 14).
- Jev: a «too many requests» answer pauses Jev for what the server asks, but never longer than 1 hour.
- Jev gate («договорились?»): optional. Put the TypeSafe key in `.env` as `TYPESAFE_API_KEY=…` and restart (`docker compose up -d`); the worker then asks Jev (`https://api.typesafe.ai/v1/systemone`, model `jev-latest`) two yes/no questions about each chat update — "agreed an order?" and "changes an order or says she paid?" — and calls OpenAI only when either score is at or above **Налаштування → ШІ → Поріг Jev** (default 0,35; lower = fewer missed orders, higher = cheaper). Without the key everything works as before with OpenAI alone. What Jev receives: only the free messages' text and voice transcripts with date, time and «клієнт»/«ми», plus the open orders' cake, date and status — never names, phones or handles. Jev's price (default $0,042 per million input tokens) is editable there; its cost is in the AI budget. If Jev fails (no answer in 5 s, error, rate limit) OpenAI checks that update; a rate limit pauses Jev for its `retry-after` (60 s without it). **Підключення → ШІ** shows не задано / працює / помилка (one line with the last error code) and «Перевірити ключ» (one tiny request). Safety net: once a day the worker runs the normal OpenAI check on chats Jev turned down; in a chat, «ШІ в цьому чаті» shows the last scores and «Перевірити ще раз» forces the OpenAI check. Before relying on it, read TypeSafe's DPA on typesafe.ai (retention not yet checked) and, at deploy, compare the gate with OpenAI on a few real chats.
- Messages belong to orders: when an order is created from a chat (confirming an AI proposal, or «Замовлення» in the chat), the chat's free messages up to that moment are linked to it; confirming a change or «Підтвердити оплату» links the messages up to that proposal; «Це не замовлення» marks them as handled. The AI only ever looks at free, unhandled messages (the latest 30). Fix it by hand in the chat: a message's «…» menu → «Привʼязати до замовлення…» or «Відвʼязати». The order page lists «Переписка щодо замовлення». Deleting an order created by mistake frees its messages again; cancelling keeps them.
- Reply language and translations: the language chips default to «Як у клієнта (авто)» — the draft is written in the language of the client's messages since your last reply; pick a language to override it for that draft. Under a non-Ukrainian draft the exact Ukrainian translation is shown. Incoming client messages not in Ukrainian or Russian get a grey «Переклад: …» line (the fast model, once per message, stored with the message; erased and exported with it; hidden or never-flagged chats are never sent). «Надиктувати» (next to «Згенерувати відповідь»): speak in any language; the transcript is translated into the reply language with the Ukrainian back-translation shown. New stored fields: `messages.translation_uk`, `messages.lang`, `messages.handled`, `chats.jev_last` (scores only), `proposals.confidence`.
- Product names: up to 200 characters, counted as people count them (an emoji is one; a product saved earlier with a longer name stays editable as long as the name is not changed). Package price: up to 10 000 €.
