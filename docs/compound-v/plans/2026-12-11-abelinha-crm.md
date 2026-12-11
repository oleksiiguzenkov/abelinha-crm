# Abelinha CRM — implementation plan

**Goal:** a private, mobile-first CRM for Abelinha Feliz that turns agreements in Telegram, WhatsApp and Instagram chats into confirmed orders with price, cost and a shopping list, helps reply in the client's language with a Ukrainian translation, closes orders with the real weight and shows monthly analytics.

- Spec: `docs/compound-v/specs/2026-12-11-abelinha-crm.md` (approved 2026-12-11) plus commit 0190e7f (Instagram Direct as third channel, §2, §3.2, §5, §6, Identity).
- Design: `docs/compound-v/design/*.dc.html` (look and copy win; spec wins on behaviour, §3.29).
- Stack: Node 22 LTS, TypeScript (type-checked with `tsc --noEmit`, run with `tsx`), Fastify 5, SQLite via better-sqlite3 (WAL), server-rendered HTML (escaping tagged templates) with small vanilla JS modules and native `<dialog>`, service worker + Web Push (VAPID). Separate `worker` process for live channel sessions, scheduler, retention and backups. Claude via `@anthropic-ai/sdk`.
- Start: `bash scripts/n22.sh npm run dev` (web) and `bash scripts/n22.sh npm run worker`; production `docker compose up -d` (services `web`, `worker`, shared volume `data/`).
- `scripts/n22.sh` runs its arguments with Node ≥ 22 (PATH, else nvm 22, else fails with a message) so `test_cmd` works on this machine where the default `node` is 18.

## Research

### Domain requirements

| DR# | Requirement (observable, testable) | Source | Acceptance row |
|---|---|---|---|
| DR1 | Erasing a client removes their messages, media, name, handles and phone from the live DB; orders keep only anonymous numbers. Anonymisation must be real (no name left in notes/recipient), not a reversible label | https://www.edpb.europa.eu/news/edpb-identifies-challenges-hindering-the-full-implementation-of-the-right-to-erasure_pt (EDPB CEF 2025: "inefficient anonymisation techniques"; backups a known gap) | A85 |
| DR2 | Erased data leaves backups by rotation within 30 days, and a restore re-applies erasures before the app serves data | same EDPB page (deletion in back-ups); spec §5 | A86, A101 |
| DR3 | Retention periods are defined and enforced: non-order chat messages 24 months, AI usage 12 months, backups 30 days | same EDPB page (retention periods); spec §3.28, §4 | A48, A88, A101 |
| DR4 | Web Push on iPhone works only for a Home Screen web app (manifest `display: standalone`), iOS 16.4+, and the permission request must run inside a user tap handler | https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/ | A65, A97 |
| DR5 | Badge count on the app icon may be set from the push handler (`setAppBadge`) | same WebKit page | A65 |
| DR6 | WhatsApp via an unofficial WhatsApp Web library risks bans; behaviour (bulk/automated sends) drives bans; install only the official `baileys` package (a malicious look-alike stole sessions in 2026) | https://whatsapp.checkleaked.cc/blog/avoid-whatsapp-ban ; https://github.com/kobie3717/baileys-antiban (community) | A40, A45 |
| DR7 | Logs carry ids only, never message text or phone numbers | spec §5; GDPR 5(1)(c) | A87 |
| DR8 | Prices shown to clients include all taxes (internal CRM: prices are final consumer prices, IVA included; no tax module) | https://www.madeira.gov.pt//Portals/35/Documentos/DSC/Conte%C3%BAdo%20informativo%20(1).pdf (regional summary of DL 138/90) | A1 |

### Open (owner facts, with the safe default assumed)

- **O1 Instagram API details.** Closed by the owner on 2026-12-11: the account is professional and connects through the official Instagram API with Instagram Login. Still unverified here (the Meta docs page did not render): the exact window rules. Assumed: Instagram API with Instagram Login, webhooks; standard send while the last client message is **< 24 h** old; `HUMAN_AGENT` tag while **< 7 days**; after that sending is disabled with an explanation. Window lengths are settings, not constants. Changes A39 if the owner's app review differs.
- **O2 Lidl Plus endpoints** are unofficial and unverified here. Assumed: refresh-token login and e-receipt list/detail as used by the community `lidl-plus` client; the adapter is isolated, a failure shows "увійти знову" and manual prices and receipt upload keep working (A56). Changes what "Оновити ціни з Lidl Plus" can do on day one.
- **O3 Oven charge to the client**: spec says oven work is in both cost and price but gives no client rate. Assumed: client oven line = electricity cost × multiplier setting (default 1,0). Visible in settings.
- **O4 STT provider**: assumed an OpenAI-compatible `/audio/transcriptions` endpoint (default Groq `whisper-large-v3`, base URL and model in settings/env); cost counted in the AI budget at a configurable €/min.
- **O5 Telegram api_id/api_hash, Anthropic key, STT key, VAPID keys, backup target** are entered by the owner at setup (OPERATOR.md); the app refuses to start without the env ones.
- **O6 Weight-question repeat time** "утром": assumed 08:30 (same setting as "Сьогодні видача").
- **O7 "Передоплата не надійшла через 24 часа"**: measured as an instant (created_at + 24 h), not a calendar day; spec §7's calendar-day rule is applied to the "> 3 days" cancel hint only.

### Libraries (versions from the npm registry, `time.modified`, checked 2026-12-11)

| Package | Version | Date | Use |
|---|---|---|---|
| fastify | 5.12.9 | 2026-12-11 | HTTP server |
| @fastify/formbody 9.0.2, @fastify/cookie 11.1.5, @fastify/multipart 10.1.9, @fastify/static 11.0.0 | | 2026-10…11 | forms, cookies, uploads, static |
| better-sqlite3 | 13.2.0 (engines node ≥ 22) | 2026-11-14 | DB, synchronous transactions |
| @node-rs/argon2 | 2.2.2 | 2026-10-06 | argon2id (prebuilt, no compiler) |
| web-push | 4.0.0 | 2026-11-06 | VAPID push |
| @anthropic-ai/sdk | 1.20.0 | 2026-12-10 | `messages.parse` + `output_config.format: zodOutputFormat()`; models `claude-haiku-5-5` (filter/extract), `claude-opus-5-5` (reply, translate, receipts, import) — from the bundled claude-api skill, cached 2026-11-03 |
| telegram (GramJS) | 2.26.22 | 2026-07-14 | MTProto user session |
| baileys | 7.2.1 (engines ≥ 20) | 2026-12-11 | WhatsApp Web linked device (official package name) |
| zod | 4.6.7 | 2026-10-12 | input validation, AI output schemas |
| qrcode | 1.5.4 | 2025-11-13 | WhatsApp QR as SVG |
| typescript | 7.0.2 | 2026-12-11 | `tsc --noEmit` |
| tsx | 4.23.15 | 2026-09-20 | run TS, test loader |
| @playwright/test | 1.66.0 | 2026-12-11 | live browser tests |

## Constraints

New project: no code in git yet, so the three maps name where each rule **will** live; every later route goes through these single places.

**Rules map (one enforcement point each)**
- Price, cost, oven, prepayment, rounding → `src/domain/pricing.ts` (`quoteOrder()`); every screen and the close step call it.
- Order input rules (decor ≥ min or 0, packaging, weight range, date not in the past on create, cake not archived) → `src/domain/orders.ts` `validateOrderInput()`; write path `createOrder()/updateOrder()/closeOrder()/cancelOrder()/deleteOrder()` in the same file, each in one transaction with a version check.
- Order states → `src/domain/orderStates.ts` (`canTransition(from,to)`).
- Bakes (spec §3.31): the physical cake that carries recipe, cost, shopping, oven time and the weigh-in → `src/domain/bakes.ts` (`bakeQuote()`, `createSliceBake()`, `addSliceLine()`, `mergeOrders()`, `unmergeBake()`, `closeBake()`). An order is a client line on a bake; `createOrder()` creates a one-line bake, so a normal order is a bake with one line and there is no parallel system. Cost, shopping and the weight question read bakes; revenue reads lines.
- Weekly load norm → `src/domain/load.ts` (`weekLoad()`).
- Time and DST → `src/lib/time.ts` (`zonedToUtc`, `localDate`, `daysBetweenLocal`).
- Money format → `src/lib/money.ts`.
- Channel rules (send windows, delays, colours) → `src/channels/registry.ts` + each adapter's `sendPolicy()`.
- AI budget → `src/ai/budget.ts` (`recordUsage`, `budgetState`).
- Receipt apply (newer-date rule, pack normalisation) → `src/domain/receipts.ts` `applyReceipt()` (Lidl Plus sync goes through it too).
- Shopping list → `src/domain/shopping.ts`.
- Erasure → `src/domain/privacy.ts` `eraseClient()` + `data/erasures.jsonl` ledger.
- Auth/session/CSRF/headers/rate limits → `src/web/security.ts` (one `onRequest` chain for all routes).

**Operations map (each is an acceptance row)**
- Cake: create, edit price, archive (A10), delete only without orders (A11), photo missing → placeholder (A61).
- Recipe edit → open orders recompute, closed keep snapshot (A9, A59); ChatGPT re-import keeps manual edits (A60).
- Product: create (A55), edit (A57), retire "не купується" (A58), delete only if unused (A58), price from receipts (A52).
- Client: create (from chat or manual), merge across channels (A41), erase (A85), export (A89), list groups by id (A70).
- Chat: sync (A32), hide (A33), erase-mark (A85), retention (A88), session loss (A37).
- Order: create AI/manual (A12, A13), change (A18), status (A21), prepayment (A22), delete (A23), cancel (A24), close (A27), anonymise on erase (A85), analytics (A66), shopping (A54), reminders (A62, A63).
- Bake: created with an order (A106), as a slice sale (A107), by merge (A109); edit weight/slice/price/reserve (A107, A108); unmerge (A110); close by weigh-in (A112); deleted with its last unpaid line (A106); a cancelled slice line frees its slices (A113); cost/shopping/analytics once per bake (A111).
- Settings: every value editable without restart (A104).
- Background jobs: scheduler (A62–A64), retention (A48, A88), backup (A101), Lidl sync (A56), channel sync (A32, A37).

**Multi-step flows and what is re-checked at commit (inside the transaction)**
- Proposal → confirm: proposal still `open` (else return the existing order), cake not archived, settings/prices re-quoted; if the quote differs from what the form showed → 409 with a fresh preview (A31).
- Change proposal → apply: order version unchanged, order not closed/cancelled (A19, A26).
- Receipt draft → apply: draft still `draft`, each product's latest purchase date re-read (A49, A52).
- Close: order still `Видано`/`Готово`, version unchanged (A27).
- Merge preview → merge: every order still open, same cake, not already in a shared bake, versions unchanged (A109).
- Slice sale: adding a buyer re-reads sold slices inside the transaction; overselling warns, never refuses (A108).
- Reply draft → send: chat not hidden/erased, channel connected, send window re-checked (A39, A45).

**Guards map (applied by one hook to every route; there is no older sibling)**
- Auth required except `/login*`, `/healthz`, `/webhooks/instagram` (signature), `/static/*`, `/sw.js`, `/manifest.webmanifest`.
- CSRF: non-GET needs `Sec-Fetch-Site: same-origin` or same `Origin`; `Origin: null` refused.
- Rate limits: login and device-code/recovery lookups (A74).
- Body limits 1 MB forms, 15 MB uploads, 30 MB ChatGPT export (413).
- `Cache-Control: no-store` on every authenticated response; CSP, `X-Content-Type-Options`, `Referrer-Policy: same-origin`, `frame-ancestors 'none'`.

**Branches:** auth state (anonymous / unconfirmed device / logged in); channel (telegram / whatsapp / instagram; all through the registry); unit (kg / piece); order status; online / offline PWA; locale fixed `uk`, money `pt-PT` grouping per spec format `1 234,50 €`.

**Existing users lose nothing:** no existing data or code.

**Cochange:** repository has no source files yet; `cochange` not applicable.

## Acceptance

Check names: `test: <file> › <name>` under `tests/`, `live: <file> › <name>` under `e2e/`.

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| A1 | Weight cake price = kg × €/kg + packaging + decor + oven line; 2 kg × 35 € + 4 + 20 + oven 0,35 = 94,35 € | test: pricing.test.ts › price_weight_cake | request; spec §2 |
| A2 | Piece item (macarons, zefir, mini pavlova) = qty × €/piece; no weight question is ever scheduled for it | test: pricing.test.ts › price_piece_item; test: scheduler.test.ts › no_weight_push_for_piece | spec §7 |
| A3 | Cost = Σ(recipe qty per kg × kg × unit price) + packaging cost + decor materials (default 30% of decor price, editable) + electricity | test: pricing.test.ts › cost_components | request; spec §3.10 |
| A4 | A recipe product without a price marks cost "неповна" and adds no invented amount | test: pricing.test.ts › cost_incomplete_when_price_missing | spec §3.10, §7 |
| A5 | Oven: hours = min per kg × kg / 60; cost = (0,3 + h × 0,9) × 0,207; order override of minutes is used | test: pricing.test.ts › oven_linear_in_weight; › oven_override | spec §2, §3.11 |
| A6 | Decor is 0 or ≥ 15 €: 14,99 refused; 15,00 and 15,01 accepted (≥) | test: orders.test.ts › decor_min_boundary | spec §2 |
| A7 | Packaging offers the settings' options (2/4/8 €) and accepts a hand-edited amount | test: orders.test.ts › packaging_options_and_manual | spec §2 |
| A8 | Prepayment shown = 50% (setting) of the estimate, rounded half-up to cents | test: pricing.test.ts › prepayment_half | spec §2 |
| A9 | Closing stores a snapshot of recipe and prices; later recipe/price edits change open orders' cost but not closed ones | test: orders.test.ts › closed_order_snapshot_frozen | spec §4 |
| A10 | An archived cake is not offered for new orders and refused on create; existing orders keep their €/kg | test: catalog.test.ts › archived_cake_not_offered | spec §4 |
| A11 | Deleting a cake with orders is refused; without orders it deletes it and its recipe | test: catalog.test.ts › delete_cake_rules | spec §4 |
| A12 | Manual order in a real browser: fill the form, confirm, see the order card with price, cost and products; reload keeps it | live: orders.spec.ts › manual order end to end | request |
| A13 | Confirming an AI proposal creates one order, links the chat's messages to it; a double submit (same token) yields the same single order | test: proposals.test.ts › confirm_creates_and_links; › double_confirm_one_order | request; spec §7 |
| A14 | After linking, new messages in that chat yield only change proposals, never a new-order proposal for the same agreement | test: proposals.test.ts › linked_chat_only_changes | request |
| A15 | A clearly separate agreement (other cake or other date) in a linked chat yields a new proposal flagged "ще одне замовлення від цього клієнта?" | test: proposals.test.ts › second_agreement_flagged | spec §3.6 |
| A16 | "Не зараз" hides the proposal until a newer message arrives; "Це не замовлення" never re-proposes it and stores a negative example used in the prompt | test: proposals.test.ts › snooze_until_new_message; › reject_stores_negative_example | spec §3.6, §7 |
| A17 | Backfilled history never creates proposals; future-dated agreements appear in "Можливо, це вже замовлення" | test: proposals.test.ts › history_import_no_proposals | spec §3.6 |
| A18 | A change proposal opens "Зміна замовлення" with було → стане and recalculation; applying writes one history event; a client confirmation is sent only by pressing "Надіслати" | test: proposals.test.ts › change_apply_writes_event; › change_never_autosends | request; spec §3.7 |
| A19 | A change request after the order is closed is not proposed; a note is shown on the order | test: proposals.test.ts › change_after_close_note_only | spec §7 |
| A20 | A message edited or deleted in the messenger leaves the order unchanged and flags "повідомлення змінено" | test: sync.test.ts › edited_message_flags_order | spec §7 |
| A21 | Status moves only forward one step (Нове→Передоплата→У роботі→Готово→Видано→Закрито), cancel from any open state; a backward or skipped move gets 409 and the stored status is unchanged; an old order link shows the current status | test: orders.test.ts › status_transitions | spec §4 |
| A22 | "Отримано" stores the prepayment amount and date and moves Нове → Передоплата | test: orders.test.ts › prepayment_received | spec §3.26 |
| A23 | An order in Нове without payment can be deleted ("створено помилково") and is absent from stats; after payment delete is refused | test: orders.test.ts › delete_only_new_unpaid | spec §3.27 |
| A24 | Cancel with keep / refund all / refund part (0 < part < prepaid; equal = "all"); kept amount is revenue and bought products are expense in the cancel month | test: orders.test.ts › cancel_options; test: analytics.test.ts › cancel_month_attribution | spec §3.13, §3.26 |
| A25 | Cancel hint compares calendar days to the due date in Lisbon: 4 days → "повернути", 3 → "залишити", 2 → "залишити" (> 3 is strict) | test: orders.test.ts › cancel_hint_boundary | spec §3.13, §7 |
| A26 | Saving with a stale version returns 409 "замовлення змінено на іншому пристрої" and keeps the other save | test: orders.test.ts › stale_version_conflict | spec §7 |
| A27 | Closing with the real weight recalculates price and cost, computes balance = final − prepaid, requires the payment method, stores status Закрито | test: orders.test.ts › close_recalculates; live: orders.spec.ts › close with real weight | request |
| A28 | Real or ordered weight must be > 0 and ≤ 50 kg (builder's guard): 0 and 50,001 refused, 0,001 and 50 accepted | test: orders.test.ts › weight_bounds | builder call (R4) |
| A29 | Weekly load (Mon–Sun, Lisbon) above 12 kg warns on create and in the calendar but never refuses: 12,000 no warning, 12,001 warning | test: load.test.ts › load_norm_boundary | spec §3.16 |
| A30 | Client notes appear on the order; "для кого" recipient is stored; a chat photo can be attached as reference | test: orders.test.ts › recipient_notes_reference | spec §3.17, §7 |
| A31 | If the cake was archived or prices changed between preview and confirm, confirm answers 409 with a fresh preview and writes nothing | test: proposals.test.ts › confirm_revalidates | checklist U4 |
| A32 | Sync stores each external message once (same id twice → one row) and reflects edits/deletes | test: sync.test.ts › idempotent_ingest; › edit_delete_reflected | spec §1 anti-goals |
| A33 | A hidden chat is not listed and is never sent to AI or STT | test: sync.test.ts › hidden_chat_never_to_ai | spec §5 |
| A34 | Local prefilter: a family chat without cake/order/price/date words is never sent to AI; "bolo de 2 kg para sábado" is | test: prefilter.test.ts › family_chat_stays_local; › order_words_pass | spec §3.24 |
| A35 | Channel marks: Telegram #2B7BB9, WhatsApp #1F8A4C, Instagram #C13584 on chat rows, orders and notifications, always with the channel name written next to the colour | test: channels.test.ts › channel_colours; live: chats.spec.ts › channel dots | owner; Identity |
| A36 | Channels are a registry: schema, UI filters and analytics iterate the registered channels; a test registers a fake 4th channel and it appears in filters and analytics with no schema change | test: channels.test.ts › fake_channel_plugs_in | spec §3.2 |
| A37 | A dropped channel session shows a banner and sends one push; re-link backfills missed messages | test: sync.test.ts › session_lost_banner_push | spec §3.2, §7 |
| A38 | First connection backfills one calendar month: a message exactly one month old is kept, one a minute older is not | test: sync.test.ts › backfill_one_month_boundary | spec §2 |
| A39 | Instagram: last client message 23:59:59 ago → normal send; 24:00:00 → send with HUMAN_AGENT; 6 d 23:59:59 → HUMAN_AGENT; 7 d → "Надіслати" disabled with the reason and, if the client has another known channel, a link to write there; the chat shows the time left in the window | test: channels.test.ts › instagram_window_boundaries; › instagram_closed_offers_other_channel | spec §3.2; O1 |
| A40 | WhatsApp sends one message per button press with a typing pause of 1–3 s; there is no bulk-send path | test: channels.test.ts › whatsapp_human_delay | spec §3.2; DR6 |
| A41 | Merging a Telegram and a WhatsApp client keeps both chats and all orders under one client | test: clients.test.ts › merge_clients | spec §3.17 |
| A42 | "Згенерувати відповідь": reply in the client's language by default (selectable), tone тепліше/коротше, "Інший варіант", editable, Ukrainian translation under each; nothing is sent until "Надіслати" | test: reply.test.ts › reply_language_and_translation; live: chat.spec.ts › generate and send reply | request; spec §3.8 |
| A43 | Voice reply: recorded Ukrainian → transcript → translation to the chosen language → re-record or send | test: reply.test.ts › voice_reply_flow | owner addition |
| A44 | Client voice messages are transcribed only in chats that passed the prefilter or belong to a client | test: sync.test.ts › voice_transcribed_only_when_allowed | spec §3.3, §3.24 |
| A45 | No code path sends to a client without an authenticated, same-origin POST from the UI | test: channels.test.ts › send_requires_user_post | anti-goal |
| A46 | AI usage is recorded per call; at 80% and 100% of the monthly budget one warning and one push each; above → "перевищено на N €" in settings and analytics; calls continue (79,99% none, 80,00% warn) | test: budget.test.ts › budget_thresholds | spec §3.5 |
| A47 | One-off tasks (ChatGPT import, history parse) count in the budget and are shown separately | test: budget.test.ts › one_off_separate | spec §3.5 |
| A48 | AI usage rows older than 12 months are purged | test: retention.test.ts › ai_usage_12_months | spec §4 |
| A49 | Receipt photo/PDF upload creates a draft with store and date (editable); nothing changes prices until "Оновити ціни" | test: receipts.test.ts › upload_creates_draft_only | spec §2 |
| A50 | Receipt lines map to products; a different pack is normalised (12 eggs 3,19 € → 2,66 € per 10) | test: receipts.test.ts › pack_normalisation | spec §2 |
| A51 | Non-ingredients go to "Пропущено"; "Це інгредієнт" moves a line back | test: receipts.test.ts › skipped_lines_restore | spec §2 |
| A52 | Current price changes only if the receipt date is newer than the product's last purchase (any store); same day or older → history only | test: receipts.test.ts › newer_date_rule_boundary | spec §2 |
| A53 | New products are added to the catalogue only when ticked | test: receipts.test.ts › new_products_only_ticked | spec §2 |
| A54 | Shopping list for "до неділі" (Sunday included) / week / custom dates sums open orders' products, rounds up to packs, groups by last store, shows photo and price; "Є вдома" removes from the total; ticks persist | test: shopping.test.ts › until_sunday_inclusive; › round_to_packs; › have_at_home_excluded; live: shopping.spec.ts › tick and have at home | request; spec §3.12 |
| A55 | A product not sold at Lidl can be added by hand with its own price and store | test: receipts.test.ts › manual_product | spec §3.12 |
| A56 | Lidl Plus sync imports e-receipts through the same draft/apply path; an expired token shows "увійти знову" and manual prices keep working | test: receipts.test.ts › lidl_sync_uses_apply; › lidl_token_expired_banner | spec §2, §7 |
| A57 | Prices page: filter by store, "давно не оновлювались" (> 60 days: 60 not stale, 61 stale), search, edit, price history, "+ Продукт" | test: receipts.test.ts › stale_boundary; live: prices.spec.ts › edit price and see history | spec §2 |
| A58 | A product used in a recipe cannot be deleted; it can be marked "не купується"; an unused one can be deleted | test: receipts.test.ts › product_delete_rules | spec §4 |
| A59 | Recipes page lists every cake; a recipe is stored per 1 kg; saving a recipe changes new/open orders' cost, not closed ones | test: catalog.test.ts › recipe_edit_scope; live: recipes.spec.ts › edit recipe | request; spec §4 |
| A60 | ChatGPT `conversations.json` import extracts recipes and matches them to the catalogue; unmatched go to "бракує складу"; re-import never overwrites manually edited items; > 30 MB → 413 | test: import.test.ts › import_matches_and_missing; › reimport_keeps_manual; › import_size_limit | spec §3.18 |
| A61 | Catalogue is seeded with the site's 26 cakes plus macarons and zefir with photo URLs; a cake without a photo shows a placeholder | test: catalog.test.ts › seed_catalogue | spec §3.19 |
| A62 | On the due day at 20:00 Lisbon (setting) one weight push; unanswered → one repeat at 08:30 next day; order is listed "Чекає ваги" and priced by ordered weight meanwhile | test: scheduler.test.ts › weight_push_and_repeat | request; spec §3.14 |
| A63 | "Сьогодні видача" at 08:30; "Передоплата не надійшла" once created_at + 24 h is reached (23:59:59 no, 24:00:00 yes); "Рік тому замовляли" 7 days before the anniversary; each can be switched off; each sent once | test: scheduler.test.ts › reminders_boundaries; › reminders_disable; › reminders_once | spec §3.15 |
| A64 | DST: 20:00 on 2027-03-28 = 19:00Z, on 2027-10-31 = 20:00Z; a non-existent local time moves forward, an ambiguous one takes the earlier instant | test: time.test.ts › dst_spring_autumn; › gap_and_overlap | spec §7 |
| A65 | Push subscription is requested only from a tap on "Увімкнути сповіщення"; stored; a 404/410 endpoint is deleted; the push handler sets the badge | test: push.test.ts › expired_subscription_removed; live: settings.spec.ts › push button present | DR4, DR5 |
| A66 | Monthly stats: revenue, cost, profit, orders, kg, average order; attributed to the due-date month (cancellations to the cancel month); deleted orders excluded | test: analytics.test.ts › month_totals | request; spec §3.26 |
| A67 | Analytics tabs Огляд / Гроші / Клієнти / Завантаження / Торти render for month / previous month / year with a table; channel split iterates the registry | test: analytics.test.ts › tabs_payloads; live: analytics.spec.ts › tabs render | request; spec §6 |
| A68 | CSV export opens in a spreadsheet; cells starting with = + - @ are prefixed with ' | test: analytics.test.ts › csv_formula_injection | checklist (thorough) |
| A69 | Profit per working hour, real vs ordered weight, electricity per month, and a raise-price hint when a price rise eats ≥ 5% (setting) of the cake's margin (4,99% none, 5,00% hint) | test: analytics.test.ts › price_rise_hint_boundary; › profit_per_hour | spec §6 |
| A70 | Totals group by client id: two clients named "Maria Santos" stay two | test: analytics.test.ts › same_name_two_clients | checklist D4 |
| A71 | The app refuses to start without APP_SECRET_KEY, SESSION_SECRET, ANTHROPIC_API_KEY, TELEGRAM_API_ID/HASH, VAPID keys, or with placeholder values ("change-me", "example", short keys) | test: config.test.ts › refuses_missing_or_placeholder | spec §3.21, §3.30 |
| A72 | Login: argon2id password; a new device must enter a 6-digit code sent to the owner's Telegram Saved Messages (10 min, single use); fallback: one-time recovery codes | test: auth.test.ts › new_device_needs_code; › recovery_code_single_use; live: auth.spec.ts › login with device code | spec §3.20, §3.25 |
| A73 | New session id at login; logout and device revoke end the session server-side at once; password change ends other sessions; cookie Secure, HttpOnly, SameSite=Lax; idle 30 days, absolute 180 days | test: auth.test.ts › session_lifecycle; › revoke_device_immediate | checklist S3 |
| A74 | Login limit: per /64 (IPv6) or /32 network and per account, progressive delay; the correct password from a network with no failures is never refused | test: auth.test.ts › rate_limit_by_network; › correct_password_other_network | checklist S6 |
| A75 | Every non-GET without same-origin `Sec-Fetch-Site`/`Origin` is refused 403; `Origin: null` refused; proved in a real browser | test: security.test.ts › csrf_rules; live: auth.spec.ts › forms work same-origin | checklist S5 |
| A76 | GET never changes state; an unsupported method gets 405 | test: security.test.ts › method_not_allowed | checklist S4 |
| A77 | Oversized body 413; malformed input 400 with a generic message; free text accepts Ukrainian, Portuguese, emoji and combining marks, rejects control characters | test: security.test.ts › body_limits_and_text_rules | checklist S7 |
| A78 | Chat text with `<script>` renders inert; queries are parameterised | test: security.test.ts › chat_text_escaped | checklist S8 |
| A79 | Authenticated responses carry `Cache-Control: no-store`; CSP, nosniff, `frame-ancestors 'none'`, `Referrer-Policy: same-origin` on all | test: security.test.ts › headers | checklist V3 |
| A80 | Every route except login, health, Instagram webhook and static assets requires a session (route table walk) | test: security.test.ts › all_routes_require_auth | checklist S2 |
| A81 | Instagram webhook verifies `X-Hub-Signature-256`; a bad signature gets 401 and stores nothing | test: channels.test.ts › instagram_webhook_signature | spec §3.2 |
| A82 | Channel sessions, Lidl token and API keys entered in the UI are stored encrypted (AES-256-GCM); the DB file holds no plaintext token | test: crypto.test.ts › secrets_encrypted_at_rest | spec §3.21 |
| A83 | Uploads accept only sniffed jpeg/png/webp/heic/pdf (json for import); others 415; stored outside static and served only to a session with no-store | test: security.test.ts › upload_type_sniffing | checklist (thorough) |
| A84 | Client IP is read from X-Forwarded-For only when the peer is the trusted proxy | test: security.test.ts › trusted_proxy_ip | checklist S6 |
| A85 | Erasing a client deletes their chat's messages and media, marks the chat "стерто" (sync stores nothing new until unmarked), and anonymises orders (name, notes, recipient, reference photos cleared) that stay in totals | test: privacy.test.ts › erase_client | spec §3.28, §5; DR1 |
| A86 | Backup → erase → restore: the erased client's data is absent after restore (ledger re-applied) | test: backup.test.ts › restore_reapplies_erasure | DR2 |
| A87 | Logs contain ids only: an ingest/send/AI flow with a phone and text leaves neither in the log output | test: privacy.test.ts › logs_redacted | DR7 |
| A88 | Messages of chats with no order older than 24 months are deleted daily; order-linked messages kept | test: retention.test.ts › messages_24_months | spec §3.28 |
| A89 | A client's data can be exported as JSON (access request) | test: privacy.test.ts › export_client | GDPR 15 |
| A90 | Data dir 0700, DB, media and backups 0600 | test: backup.test.ts › file_modes | checklist V3 |
| A91 | OPERATOR.md holds the record of processing (fields, purpose, retention), a ready PT/EN privacy note for clients, and the privacy-policy text for the Meta app settings | test: docs.test.ts › operator_privacy_section | checklist V1, R5; spec §5 |
| A92 | Layout: phone bottom tab bar (Сьогодні, Чати, Замовлення, Закупівлі, Ще), tablet/laptop side rail with multi-column views; no horizontal scroll at 320 px | live: layout.spec.ts › phone tablet laptop | request |
| A93 | Every list has an empty state; a deleted or cancelled order link shows "Замовлення скасовано/видалено"; 404 and error pages | live: layout.spec.ts › empty and gone states | checklist U1 |
| A94 | Form errors: summary that takes focus, inline messages, input kept, "Помилка:" in the title | live: orders.spec.ts › form errors | checklist U2 |
| A95 | Keyboard reachable, labelled controls, visible focus, ≥ 24 px targets, dialogs via `<dialog>` with focus return | live: layout.spec.ts › keyboard and targets | checklist U3 |
| A96 | Money as `1 234,50 €`, dates in Ukrainian, Lisbon time | test: money.test.ts › format | spec §3.1 |
| A97 | Installed PWA offline shows cached today/week orders read-only and says changes need the network | live: offline.spec.ts › offline read only | spec §3.23 |
| A98 | Every button on the main screens does something (no dead buttons) | live: buttons.spec.ts › no dead buttons | owner |
| A99 | Screenshots of the main screens at 390 and 1180/1440 match DESIGN.md | live: design.spec.ts › screenshots | design skill |
| A100 | `/healthz` returns 200 with db and worker heartbeat state, no personal data | test: security.test.ts › healthz | practice |
| A101 | Daily encrypted backup (DB + media); copies older than 30 days pruned (day 30 kept, day 31 deleted); optional upload to Storage Box | test: backup.test.ts › encrypted_and_pruned | spec §3.22 |
| A102 | `docker compose config` is valid; web and worker services; no host ports 80/443; Caddy snippet in OPERATOR.md | test: docs.test.ts › compose_valid_no_80_443 | spec §3.30 |
| A103 | Versioned migrations run at start; running twice is a no-op | test: db.test.ts › migrations_idempotent | practice |
| A104 | Settings (packaging, decor min, prepay %, oven, tariff, push times, kg norm, AI budget, stale days, price-rise threshold, IG windows) save from the UI and apply without restart | test: settings.test.ts › settings_apply_live; live: settings.spec.ts › change prepay percent | checklist D1 |
| A105 | Defaults: preheat 0,3 kWh, bake 0,9 kWh/h, tariff 0,207 €/kWh, packaging 2/4/8, decor from 15, prepay 50%, weight push 20:00, norm 12 kg, budget 15 € | test: settings.test.ts › defaults | spec §2 |
| A106 | A normal order creates a bake (Випічка) with exactly one line; editing the order's cake, weight or date updates that bake; deleting the last unpaid line deletes the bake | test: bakes.test.ts › single_order_is_one_bake | spec §3.31, §4 |
| A107 | Slice sale: slice weight 150/200/250 g (default 200), slice price default = €/kg × slice weight rounded to 0,50 € and editable; a buyer line of N slices = N × slice price and N × slice weight; payment defaults to full (setting); each line has its own channel and payment | test: bakes.test.ts › slice_price_default_and_lines | spec §3.31 |
| A108 | Overselling warns and offers the weight needed, never refuses: 12 slices of a 2,4 kg / 200 g bake no warning, 13 warning with 2,6 kg | test: bakes.test.ts › oversell_warns_not_blocks | spec §3.31 |
| A109 | Merge: ≥ 2 open orders of one cake into one bake; another cake → 409; one order → refused; different dates allowed with a warning and the bake due at the earliest; mode «Шматочками» with reserve 0/2/4/6 or «Один торт»; preview shows total weight, slices and cost | test: bakes.test.ts › merge_rules; live: bakes.spec.ts › merge and slice sale | spec §3.31 |
| A110 | Unmerge returns every line to its own one-line bake; bake and order history are kept | test: bakes.test.ts › unmerge_keeps_history | spec §3.31 |
| A111 | Cost once per bake (products, electricity, slice containers 0,30 € each, setting); shopping list and recipe once per bake; revenue = sum of lines; profit = revenue − bake cost; unsold slices shown separately; «Торти» shows slice sales as their own format | test: bakes.test.ts › bake_cost_once; shopping.test.ts › merged_bake_once; analytics.test.ts › slices_format_and_unsold | spec §3.31 |
| A112 | Weigh-in is asked once per bake; slice prices do not change after weighing; cost and the real slice count are recalculated; issue is marked per client | test: bakes.test.ts › close_bake; scheduler.test.ts › weight_push_per_bake | spec §3.31 |
| A113 | Cancelling a slice line returns its slices to free; prepayment rules as A24 | test: bakes.test.ts › cancel_slice_line | spec §3.31 |
| A114 | AI: a request referring to an active slice sale proposes «додати до розпродажу», not a new cake; found requests are grouped («ще N запити — додати»); ≥ 2 open orders of the same cake within 2 days produce a merge suggestion | test: proposals.test.ts › slice_request_adds_to_sale; › group_slice_requests; bakes.test.ts › merge_suggestion | spec §3.31 |
| A115 | «Оголошення в чат»: AI drafts the announcement in UA/PT/EN; it is sent only by «Надіслати» to one chosen chat | test: reply.test.ts › announcement_draft_only | spec §3.31 |
| A116 | Receipts come from any shop or an online order (PDF, screenshot, e-mail); delivery and service fees are stored as a separate expense (receipt fees, month «Доставка і збори»), never matched to a product and never in an ingredient price; un-skipping a fee line is refused | test: receipts.test.ts › online_fees_separate | spec §2 (receipts) |
| A117 | Every product keeps its Portuguese receipt names per store; a confirmed match is auto-applied on the next receipt with the same name; the PT name shows on the prices page (latest), in the price history (per purchase), in receipt parsing and in the shopping list (this store's name, else the latest) | test: receipts.test.ts › pt_names_remembered; live: receipts.spec.ts › pt names shown | spec §2 (receipts) |
| A118 | Shops are a reference table that grows from receipts (case-insensitive, no duplicates); prices filter by Lidl / Continente / Pingo Doce / «Інші й онлайн» | test: receipts.test.ts › stores_grow_from_receipts | spec §2 (receipts) |
| A119 | Merging is manual first: «Обʼєднати» on the Orders list and on the order card (phone and tablet) opens 1 · Торт chips with active-order counts → 2 · every active order of that cake, unticked (the card pre-ticks its own order) → 3 · how to merge; a cake with one active order says there is nothing to merge; the AI hint is optional, only pre-ticks via one «Обрати ці N» button and disappears once applied; viewing never merges | test: web.test.ts › merge_manual_first; live: bakes.spec.ts › merge and slice sale | spec §3.31 (0bb6bb4) |

## Checklists

- **R1** applies → each stated rule is its own row: A1–A8, A13–A19, A27, A42, A54, A59–A62, A66–A67.
- **R2** applies → A6, A25, A28, A29, A38, A39, A46, A52, A57, A63, A64, A69, A101.
- **R3** applies → one enforcement point each (Rules map); every operation has a row (Operations map); no existing tests.
- **R4** applies → builder's limits marked: A28 (50 kg), A74, A77 body limits; none refuses an allowed use.
- **R5** applies → A85, A86, A88, A89, A91; accessibility A95; no client-facing pages (internal tool).
- **D1** applies → A10, A11, A55, A57, A58, A59, A104.
- **D2** applies → A21 (state table in `orderStates.ts`), A93.
- **D3** applies → A13 (one-time form token + unique key), A26, A31.
- **D4** applies → A70; phones canonicalised to E.164 in `src/lib/phone.ts` (A41).
- **D5** applies → instants UTC, due date as local date + time + `Europe/Lisbon`: A64, A62, A63.
- **V1** applies → A91.
- **V2** applies → A85, A86, A89.
- **V3** applies → A79, A87, A90; no personal data in URLs (ids only).
- **S1** applies → A71.
- **S2** applies → A80; single account, allow-listed fields via zod schemas.
- **S3** applies → A73.
- **S4** applies → A76.
- **S5** applies → A75.
- **S6** applies → A74, A84.
- **S7** applies → A77.
- **S8** applies → A78.
- **U1** applies → A93.
- **U2** applies → A94.
- **U3** applies → A95, A92.
- **U4** applies → A31, A18 (preview = commit), A52.
- **Thorough:** open redirect → login `next` accepts only local paths (A80 test asserts); enumeration n.a. — single account; headers A79; unbounded lists → pagination 50 on chats/messages/orders (A67 test asserts cap); CSV A68; dependency audit → `npm audit --omit=dev` in OPERATOR.md and run once in T11; uploads A83; password rules: ≥ 12 chars, checked at setup (A72); logout on every page (A92 checks); operator guide, health, migrations A91, A100, A103; SFDIPOT/Interrupt on the main flow → A31, A26, A13.

## Tasks

### T1 Foundation: config, DB, security shell, design tokens
- Files: `package.json`, `package-lock.json`, `tsconfig.json`, `.gitignore`, `.nvmrc`, `scripts/n22.sh`, `src/config.ts`, `src/db/*.ts`, `src/lib/{time,money,crypto,log,phone,html}.ts`, `src/web/{server,security,auth,layout}.ts`, `public/{app.css,app.js,sw.js,manifest.webmanifest,icons/*}`, `DESIGN.md`.
- Rows: A64, A71, A72, A73, A74, A75, A76, A77, A78, A79, A80, A82, A84, A96, A100, A103, A104, A105.
- Tests: `config.test.ts`, `time.test.ts`, `money.test.ts`, `crypto.test.ts`, `db.test.ts`, `auth.test.ts`, `security.test.ts`, `settings.test.ts`.
- Done when: `bash scripts/n22.sh npm test` green.

### T2 Catalogue, recipes, products, pricing
- Files: `src/domain/{catalog,pricing,settings}.ts`, `seed/catalog.json`, `src/web/routes/{recipes,catalog}.ts`.
- Rows: A1–A5, A8, A10, A11, A59, A61.
- Tests: `pricing.test.ts`, `catalog.test.ts`.

### T3 Orders
- Files: `src/domain/{orders,orderStates,load}.ts`, `src/web/routes/orders.ts`, views.
- Rows: A6, A7, A9, A12, A21–A30.
- Tests: `orders.test.ts`, `load.test.ts`.

### T3b Bakes: slice sales and merging (spec §3.31)
- Files: `src/db/migrations.ts` (migration 4: `bakes`, `bake_events`, order line columns, proposal kinds), `src/domain/bakes.ts`, changes in `orders.ts`, `shopping.ts`, `analytics.ts`, `jobs/reminders.ts`, `proposals.ts`, `ai/client.ts`, routes and views (Merge, SliceSale; «Об'єднати» on Orders, «Продаж шматочками» on NewOrder).
- Rows: A106–A115, A119 (manual-first merge, 0bb6bb4).
- Tests: `bakes.test.ts`, additions to `shopping.test.ts`, `analytics.test.ts`, `scheduler.test.ts`, `proposals.test.ts`, `reply.test.ts`; live `bakes.spec.ts`.

### T4 Channels and sync
- Files: `src/channels/{registry,types,telegram,whatsapp,instagram,fake}.ts`, `src/domain/{sync,prefilter,clients}.ts`, `src/worker.ts`, `src/web/routes/{chats,webhooks,connections}.ts`.
- Rows: A20, A32–A41, A44, A45, A81.
- Tests: `sync.test.ts`, `prefilter.test.ts`, `channels.test.ts`, `clients.test.ts`.

### T5 AI: proposals, replies, voice, budget, ChatGPT import
- Files: `src/ai/{client,budget,proposals,reply,stt,importChatgpt,prompts}.ts`, `src/domain/proposals.ts`, routes.
- Rows: A13–A19, A31, A42, A43, A46, A47, A60.
- Tests: `proposals.test.ts`, `reply.test.ts`, `budget.test.ts`, `import.test.ts` (AI behind a fake `AiClient`).

### T6 Receipts, Lidl Plus, prices, shopping
- Files: `src/domain/{receipts,shopping}.ts`, `src/integrations/lidlPlus.ts`, routes and views.
- Rows: A49–A58, A54, A116–A118 (stores table, PT receipt names, online-order fees: migration 5).
- Tests: `receipts.test.ts`, `shopping.test.ts`.

### T7 Scheduler, push, retention, backup
- Files: `src/jobs/{scheduler,reminders,retention,backup}.ts`, `src/push.ts`, `scripts/restore.ts`.
- Rows: A2 (no push), A48, A62, A63, A65, A86, A88, A90, A101.
- Tests: `scheduler.test.ts`, `push.test.ts`, `retention.test.ts`, `backup.test.ts`.

### T8 Analytics
- Files: `src/domain/analytics.ts`, `src/web/routes/analytics.ts`, view with inline SVG charts.
- Rows: A24 (attribution), A66–A70.
- Tests: `analytics.test.ts`.

### T9 Privacy
- Files: `src/domain/privacy.ts`, routes on client card.
- Rows: A85, A87, A89.
- Tests: `privacy.test.ts`.

### T10 Screens, PWA and deployment
- Files: `src/web/views/**`, `public/**`, `Dockerfile`, `docker-compose.yml`, `.dockerignore`, `deploy/Caddyfile.snippet`, `README.md`, `OPERATOR.md`.
- Rows: A91, A92–A98, A102.
- Tests: `docs.test.ts`.

### T11 Live browser tests and screenshot check
- Files: `playwright.config.ts`, `e2e/*.spec.ts`, `e2e/fixtures.ts` (app started by `webServer` with `NODE_ENV=test`, fake channels and fake AI, temp data dir under `test-results/`).
- Rows: every `live:` row, A99.
- Done when: `bash scripts/n22.sh npx playwright test --reporter=line` green; screenshots reviewed.

## Task → model

| Task | Model | Reason |
|---|---|---|
| T1–T11, T3b | opus | built sequentially in this context; every task carries rules or security decisions |

## Lanes

None (spec: Parallel: no).

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npx playwright test --reporter=line",
 "is_web": true,
 "setup_cmd": "bash scripts/n22.sh npm ci",
 "change_set": ["src/**", "public/**", "tests/**", "e2e/**", "seed/**", "scripts/**", "deploy/**",
                "package.json", "package-lock.json", "tsconfig.json", "playwright.config.ts",
                ".gitignore", ".nvmrc", ".dockerignore", "Dockerfile", "docker-compose.yml",
                "README.md", "OPERATOR.md", "DESIGN.md", "docs/compound-v/design/**", "docs/compound-v/specs/**"],
 "budget_usd": 7}
```
