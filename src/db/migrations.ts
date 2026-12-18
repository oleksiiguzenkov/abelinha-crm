// Versioned migrations; each runs once inside a transaction (A103).
export const MIGRATIONS: string[] = [
  /* 1 */ `
CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE account(id INTEGER PRIMARY KEY CHECK(id = 1), password_hash TEXT NOT NULL, created_at INTEGER NOT NULL, password_changed_at INTEGER NOT NULL);
CREATE TABLE recovery_codes(id INTEGER PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, used_at INTEGER);
CREATE TABLE devices(id_hash TEXT PRIMARY KEY, label TEXT NOT NULL DEFAULT '', trusted_at INTEGER, created_at INTEGER NOT NULL, revoked_at INTEGER);
CREATE TABLE sessions(
  id_hash TEXT PRIMARY KEY, device_hash TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL,
  revoked_at INTEGER, user_agent TEXT NOT NULL DEFAULT '', confirmed INTEGER NOT NULL DEFAULT 0,
  code_hash TEXT, code_expires INTEGER, code_attempts INTEGER NOT NULL DEFAULT 0);
CREATE TABLE login_failures(id INTEGER PRIMARY KEY, net TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX login_failures_net ON login_failures(net, at);
CREATE TABLE form_tokens(token TEXT PRIMARY KEY, created_at INTEGER NOT NULL, used_at INTEGER, result TEXT);

CREATE TABLE channels(id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'disconnected', session_enc TEXT, last_error TEXT,
  connected_at INTEGER, lost_at INTEGER, backfill_from TEXT, self_id TEXT);

CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', lang TEXT,
  erased_at INTEGER, created_at INTEGER NOT NULL);
CREATE TABLE chats(
  id INTEGER PRIMARY KEY, channel TEXT NOT NULL REFERENCES channels(id), external_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '', is_group INTEGER NOT NULL DEFAULT 0, phone TEXT, handle TEXT,
  client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL, hidden INTEGER NOT NULL DEFAULT 0,
  erased INTEGER NOT NULL DEFAULT 0, prefilter_hit INTEGER NOT NULL DEFAULT 0,
  last_message_at INTEGER, last_inbound_at INTEGER, unread INTEGER NOT NULL DEFAULT 0,
  ai_checked_upto INTEGER NOT NULL DEFAULT 0, lang TEXT,
  UNIQUE(channel, external_id));
CREATE TABLE messages(
  id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE, external_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK(direction IN ('in','out')), sender TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '',
  media_kind TEXT, media_path TEXT, transcript TEXT, sent_at INTEGER NOT NULL, edited_at INTEGER, deleted_at INTEGER,
  order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL, backfill INTEGER NOT NULL DEFAULT 0,
  UNIQUE(chat_id, external_id));
CREATE INDEX messages_chat ON messages(chat_id, sent_at);

CREATE TABLE cakes(
  id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, name_pt TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '', photo_url TEXT, unit TEXT NOT NULL CHECK(unit IN ('kg','piece')),
  price_cents INTEGER NOT NULL CHECK(price_cents >= 0), archived INTEGER NOT NULL DEFAULT 0, site_url TEXT,
  created_at INTEGER NOT NULL);
CREATE TABLE products(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, base_unit TEXT NOT NULL CHECK(base_unit IN ('g','ml','pcs')),
  pack_qty REAL NOT NULL CHECK(pack_qty > 0), store TEXT NOT NULL DEFAULT 'Lidl', price_cents INTEGER,
  price_date TEXT, photo_url TEXT, group_name TEXT NOT NULL DEFAULT 'Інше', not_bought INTEGER NOT NULL DEFAULT 0,
  aliases TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL);
CREATE TABLE price_history(
  id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  price_cents INTEGER NOT NULL, pack_qty REAL NOT NULL, store TEXT NOT NULL, purchased_at TEXT NOT NULL,
  receipt_id INTEGER, created_at INTEGER NOT NULL);
CREATE TABLE recipes(
  cake_id INTEGER PRIMARY KEY REFERENCES cakes(id) ON DELETE CASCADE, summary TEXT NOT NULL DEFAULT '',
  bake_min_per_unit REAL, assembly_min_per_unit REAL NOT NULL DEFAULT 0, steps TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT '', manual INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL);
CREATE TABLE recipe_items(
  id INTEGER PRIMARY KEY, cake_id INTEGER NOT NULL REFERENCES recipes(cake_id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id), raw_name TEXT NOT NULL DEFAULT '', qty REAL NOT NULL CHECK(qty > 0),
  manual INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL DEFAULT 0);

CREATE TABLE orders(
  id INTEGER PRIMARY KEY, client_id INTEGER REFERENCES clients(id), chat_id INTEGER REFERENCES chats(id) ON DELETE SET NULL,
  channel TEXT, cake_id INTEGER REFERENCES cakes(id), cake_name TEXT NOT NULL, cake_photo TEXT,
  unit TEXT NOT NULL CHECK(unit IN ('kg','piece')), weight_g INTEGER, qty INTEGER, real_weight_g INTEGER,
  unit_price_cents INTEGER NOT NULL, packaging_label TEXT NOT NULL DEFAULT '', packaging_cents INTEGER NOT NULL DEFAULT 0,
  packaging_cost_cents INTEGER NOT NULL DEFAULT 0, decor_label TEXT NOT NULL DEFAULT '', decor_cents INTEGER NOT NULL DEFAULT 0,
  decor_cost_cents INTEGER NOT NULL DEFAULT 0, oven_minutes REAL, due_date TEXT NOT NULL, due_time TEXT NOT NULL,
  recipient TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK(status IN ('new','prepaid','in_work','ready','issued','closed','cancelled')),
  prepaid_cents INTEGER NOT NULL DEFAULT 0, prepaid_at INTEGER, balance_paid_cents INTEGER, balance_method TEXT,
  final_price_cents INTEGER, final_cost_cents INTEGER, cost_incomplete INTEGER NOT NULL DEFAULT 0, snapshot TEXT,
  cancel_kind TEXT, refund_cents INTEGER, cancelled_at INTEGER, cancel_month TEXT, spent_cents INTEGER NOT NULL DEFAULT 0,
  closed_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'manual', form_token TEXT UNIQUE, proposal_id INTEGER, reference_media TEXT NOT NULL DEFAULT '[]',
  anonymized INTEGER NOT NULL DEFAULT 0, weight_asks INTEGER NOT NULL DEFAULT 0, message_flag TEXT);
CREATE INDEX orders_due ON orders(due_date);
CREATE TABLE order_events(id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  at INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', before_json TEXT, after_json TEXT);

CREATE TABLE proposals(
  id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('new','change','maybe_existing','paid')), order_id INTEGER REFERENCES orders(id) ON DELETE CASCADE,
  payload TEXT NOT NULL, quote TEXT, status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','snoozed','rejected','accepted','dismissed')),
  anchor_message_id INTEGER, snoozed_upto INTEGER, fingerprint TEXT NOT NULL, another INTEGER NOT NULL DEFAULT 0,
  quote_text TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, decided_at INTEGER);
CREATE TABLE negative_examples(id INTEGER PRIMARY KEY, fingerprint TEXT NOT NULL, excerpt TEXT NOT NULL, created_at INTEGER NOT NULL);

CREATE TABLE receipts(
  id INTEGER PRIMARY KEY, source TEXT NOT NULL DEFAULT 'upload', external_id TEXT UNIQUE, store TEXT NOT NULL DEFAULT '',
  purchased_at TEXT, file_path TEXT, status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','applied','cancelled')),
  total_cents INTEGER, created_at INTEGER NOT NULL, applied_at INTEGER);
CREATE TABLE receipt_lines(
  id INTEGER PRIMARY KEY, receipt_id INTEGER NOT NULL REFERENCES receipts(id) ON DELETE CASCADE, raw TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '', product_id INTEGER REFERENCES products(id), price_cents INTEGER NOT NULL,
  pack_qty REAL, base_unit TEXT, skipped INTEGER NOT NULL DEFAULT 0, add_new INTEGER NOT NULL DEFAULT 0, photo_url TEXT);

CREATE TABLE shopping_marks(product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE, period TEXT NOT NULL,
  bought INTEGER NOT NULL DEFAULT 0, at_home INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(product_id, period));
CREATE TABLE extra_shopping(id INTEGER PRIMARY KEY, name TEXT NOT NULL, store TEXT NOT NULL DEFAULT 'Інше', price_cents INTEGER, period TEXT NOT NULL, bought INTEGER NOT NULL DEFAULT 0);

CREATE TABLE push_subscriptions(endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE notifications(id INTEGER PRIMARY KEY, dedupe TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '', link TEXT NOT NULL DEFAULT '/', channel TEXT, created_at INTEGER NOT NULL, read_at INTEGER, pushed INTEGER NOT NULL DEFAULT 0);
CREATE TABLE ai_usage(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, month TEXT NOT NULL, task TEXT NOT NULL, model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, cost_microeur INTEGER NOT NULL, one_off INTEGER NOT NULL DEFAULT 0);
CREATE TABLE heartbeats(name TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE secrets(key TEXT PRIMARY KEY, value_enc TEXT NOT NULL, updated_at INTEGER NOT NULL);
`,
  /* 2 */ `
CREATE TABLE outbox(id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('chat','self')), channel TEXT NOT NULL, chat_id INTEGER REFERENCES chats(id) ON DELETE CASCADE,
  text TEXT NOT NULL, tag TEXT, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','failed')),
  error TEXT, created_at INTEGER NOT NULL, sent_at INTEGER, message_id INTEGER);
CREATE TABLE channel_login(channel TEXT PRIMARY KEY, step TEXT NOT NULL, phone_enc TEXT, code_enc TEXT, password_enc TEXT, qr TEXT, error TEXT, updated_at INTEGER NOT NULL);
`,
  /* 3 */ `
CREATE TABLE kv(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
`,
  /* 4 */ `
CREATE TABLE bakes(
  id INTEGER PRIMARY KEY, cake_id INTEGER REFERENCES cakes(id), cake_name TEXT NOT NULL, unit TEXT NOT NULL CHECK(unit IN ('kg','piece')),
  mode TEXT NOT NULL DEFAULT 'single' CHECK(mode IN ('single','shared','slices')),
  weight_g INTEGER, qty INTEGER, real_weight_g INTEGER, due_date TEXT NOT NULL, due_time TEXT NOT NULL, due_time_end TEXT,
  slice_g INTEGER NOT NULL DEFAULT 200, slice_price_cents INTEGER NOT NULL DEFAULT 0, reserve_slices INTEGER NOT NULL DEFAULT 0,
  oven_minutes REAL, status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed','cancelled')),
  final_cost_cents INTEGER, snapshot TEXT, closed_at INTEGER, weight_asks INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1);
CREATE INDEX bakes_due ON bakes(due_date);
CREATE TABLE bake_events(id INTEGER PRIMARY KEY, bake_id INTEGER NOT NULL REFERENCES bakes(id) ON DELETE CASCADE, at INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL DEFAULT '');
ALTER TABLE orders ADD COLUMN bake_id INTEGER REFERENCES bakes(id);
ALTER TABLE orders ADD COLUMN sale_kind TEXT NOT NULL DEFAULT 'whole' CHECK(sale_kind IN ('whole','weight','slices'));
ALTER TABLE orders ADD COLUMN slices INTEGER;
CREATE INDEX orders_bake ON orders(bake_id);
INSERT INTO bakes(id, cake_id, cake_name, unit, mode, weight_g, qty, real_weight_g, due_date, due_time, oven_minutes, status, created_at, updated_at)
  SELECT id, cake_id, cake_name, unit, 'single', weight_g, qty, real_weight_g, due_date, due_time, oven_minutes,
    CASE status WHEN 'closed' THEN 'closed' WHEN 'cancelled' THEN 'cancelled' ELSE 'open' END, created_at, updated_at FROM orders;
UPDATE orders SET bake_id = id;
CREATE TABLE proposals_v4(
  id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('new','change','maybe_existing','paid','slice')), order_id INTEGER REFERENCES orders(id) ON DELETE CASCADE,
  payload TEXT NOT NULL, quote TEXT, status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','snoozed','rejected','accepted','dismissed')),
  anchor_message_id INTEGER, snoozed_upto INTEGER, fingerprint TEXT NOT NULL, another INTEGER NOT NULL DEFAULT 0,
  quote_text TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, decided_at INTEGER, bake_id INTEGER REFERENCES bakes(id) ON DELETE CASCADE);
INSERT INTO proposals_v4(id, chat_id, kind, order_id, payload, quote, status, anchor_message_id, snoozed_upto, fingerprint, another, quote_text, created_at, decided_at)
  SELECT id, chat_id, kind, order_id, payload, quote, status, anchor_message_id, snoozed_upto, fingerprint, another, quote_text, created_at, decided_at FROM proposals;
DROP TABLE proposals;
ALTER TABLE proposals_v4 RENAME TO proposals;
`,
  /* 5 */ `
CREATE TABLE stores(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, online INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
INSERT INTO stores(name, online, created_at) VALUES ('Lidl',0,0),('Continente',0,0),('Pingo Doce',0,0),('Mercadona',0,0),('Auchan',0,0);
INSERT OR IGNORE INTO stores(name, online, created_at) SELECT DISTINCT store, 0, 0 FROM products WHERE store NOT IN ('', 'Інше');
INSERT OR IGNORE INTO stores(name, online, created_at) SELECT DISTINCT store, 0, 0 FROM price_history WHERE store NOT IN ('', 'Інше');
CREATE TABLE product_names(product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE, store TEXT NOT NULL COLLATE NOCASE, pt_name TEXT NOT NULL COLLATE NOCASE,
  last_seen TEXT, PRIMARY KEY(product_id, store, pt_name));
CREATE INDEX product_names_lookup ON product_names(store, pt_name);
INSERT OR IGNORE INTO product_names(product_id, store, pt_name, last_seen) SELECT p.id, p.store, j.value, p.price_date FROM products p, json_each(p.aliases) j WHERE j.value != '';
ALTER TABLE price_history ADD COLUMN pt_name TEXT;
ALTER TABLE receipts ADD COLUMN online INTEGER NOT NULL DEFAULT 0;
ALTER TABLE receipts ADD COLUMN fees_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE receipt_lines ADD COLUMN is_fee INTEGER NOT NULL DEFAULT 0;
`,
  /* 6: OpenAI instead of Anthropic · lidl.pt product photos · slices priced by weight */ `
DELETE FROM settings WHERE key IN ('modelFast', 'modelSmart') AND value LIKE '"claude-%';
DELETE FROM settings WHERE key = 'sttEurPerMin';
-- €/kg of a past slice sale is kept at sub-cent precision (a REAL value), so every existing line total
-- round(weight_g × €/kg / 1000) equals its old slices × slice price exactly, open, closed or cancelled (review F3)
ALTER TABLE bakes ADD COLUMN kg_price_cents INTEGER NOT NULL DEFAULT 0;
UPDATE bakes SET kg_price_cents = CASE
  WHEN mode = 'slices' AND slice_price_cents > 0 AND slice_g > 0 THEN slice_price_cents * 1000.0 / slice_g
  ELSE COALESCE((SELECT price_cents FROM cakes WHERE cakes.id = bakes.cake_id), 0) END;
UPDATE orders SET unit_price_cents = unit_price_cents * 1000.0 * slices / weight_g
  WHERE sale_kind = 'slices' AND slices > 0 AND weight_g > 0;
ALTER TABLE bakes DROP COLUMN slice_price_cents;
ALTER TABLE products ADD COLUMN photo_source TEXT CHECK(photo_source IN ('lidl','own','lidlplus'));
ALTER TABLE products ADD COLUMN photo_off INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN lidl_url TEXT;
ALTER TABLE products ADD COLUMN lidl_title TEXT;
ALTER TABLE products ADD COLUMN lidl_candidates TEXT NOT NULL DEFAULT '[]';
ALTER TABLE products ADD COLUMN lidl_checked_at INTEGER;
`,
  /* 7: items the CRM put into a Lidl Plus shopping list, per list (no duplicates, never touch others) */ `
CREATE TABLE lidl_list_items(list_id TEXT NOT NULL, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL, quantity INTEGER NOT NULL, title TEXT NOT NULL, sent_at INTEGER NOT NULL, PRIMARY KEY(list_id, product_id));
`,
  /* 8: an item id is stored before its write (pending until the read-back confirms), so a lost answer never duplicates */ `
ALTER TABLE lidl_list_items ADD COLUMN pending INTEGER NOT NULL DEFAULT 0;
`,
  /* 9: the client «Духовка» surcharge is gone for new orders (owner, 2026-12-11); orders still open at the
     cut-over keep the price they were quoted, surcharge included (review F1). Closed orders keep their snapshot. */ `
ALTER TABLE orders ADD COLUMN oven_surcharge INTEGER NOT NULL DEFAULT 0;
UPDATE orders SET oven_surcharge = 1 WHERE status NOT IN ('closed', 'cancelled');
`,
  /* 10: no separate slice sales any more (owner, 2026-12-11): small orders are ordinary orders merged by hand.
     A buyer line keeps its weight and €/kg (migration 6) and loses what a slice price never had (the oven surcharge
     migration 9 flagged on every open order, packaging, decor), so its total stays exactly as quoted; it keeps the
     full prepayment it was quoted with (prepay_full, review F1);
     a sale with lines becomes one merged cake, an empty one is cancelled. The old values stay allowed by the CHECKs
     of sale_kind, mode and kind (SQLite cannot drop them without a table rebuild); nothing writes them. */ `
UPDATE proposals SET status = 'dismissed' WHERE kind = 'slice' AND status IN ('open', 'snoozed');
ALTER TABLE orders ADD COLUMN prepay_full INTEGER NOT NULL DEFAULT 0;
UPDATE orders SET oven_surcharge = 0, packaging_cents = 0, decor_cents = 0,
  prepay_full = CASE WHEN COALESCE((SELECT value FROM settings WHERE key = 'slicePrepayFull'), 'true') = 'false' THEN 0 ELSE 1 END
  WHERE sale_kind = 'slices';
UPDATE orders SET sale_kind = 'weight' WHERE sale_kind = 'slices';
UPDATE bakes SET status = 'cancelled' WHERE mode = 'slices' AND NOT EXISTS (SELECT 1 FROM orders WHERE orders.bake_id = bakes.id);
UPDATE bakes SET mode = 'shared' WHERE mode = 'slices';
ALTER TABLE orders DROP COLUMN slices;
ALTER TABLE bakes DROP COLUMN slice_g;
ALTER TABLE bakes DROP COLUMN reserve_slices;
ALTER TABLE bakes DROP COLUMN kg_price_cents;
DELETE FROM settings WHERE key IN ('sliceGDefault', 'sliceContainerCents', 'slicePrepayFull');
`,
  /* 11: «Приготування» ticks, per physical cake: an order that is its own cake, or a merged bake. No personal data;
     they go with their order or bake. item_key = p<product id> or n<free-text name>, with #2… for a repeated line. */ `
CREATE TABLE cooking_ticks(id INTEGER PRIMARY KEY,
  order_id INTEGER REFERENCES orders(id) ON DELETE CASCADE, bake_id INTEGER REFERENCES bakes(id) ON DELETE CASCADE,
  item_key TEXT NOT NULL, at INTEGER NOT NULL, CHECK ((order_id IS NULL) <> (bake_id IS NULL)));
CREATE UNIQUE INDEX cooking_ticks_order ON cooking_ticks(order_id, item_key) WHERE order_id IS NOT NULL;
CREATE UNIQUE INDEX cooking_ticks_bake ON cooking_ticks(bake_id, item_key) WHERE bake_id IS NOT NULL;
`,
  /* 12: messages belong to orders (owner, 2026-12-11): a message is linked only when an order is created from the chat,
     a change or payment is confirmed, or the owner links it; «Ні» marks it handled. Jev gate scores per chat, the
     proposal's confidence, and the stored Ukrainian translation of an incoming message (spec 2026-12-12).
     Existing data: each message belongs to the earliest order of its chat created at or after it; later ones are free. */ `
ALTER TABLE messages ADD COLUMN handled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN translation_uk TEXT;
ALTER TABLE messages ADD COLUMN lang TEXT;
ALTER TABLE chats ADD COLUMN jev_last TEXT;
ALTER TABLE chats ADD COLUMN gate_skipped_on TEXT;
ALTER TABLE proposals ADD COLUMN confidence REAL;
UPDATE messages SET order_id = (SELECT o.id FROM orders o WHERE o.chat_id = messages.chat_id AND o.created_at >= messages.sent_at
  ORDER BY o.created_at, o.id LIMIT 1);
CREATE INDEX messages_order ON messages(order_id);
`,
  /* 13: no separate «Приготування» page and no ticks (owner, 2026-12-12): the ingredients live inside the order. */ `
DROP TABLE cooking_ticks;
`,
  /* 14: «Непередбачені витрати» entered on close (owner, 2026-12-12): cost only, never the client price. Stored apart so
     analytics can show them; a merged cake carries its own, split between its orders by weight. Old rows: 0. */ `
ALTER TABLE orders ADD COLUMN extra_cost_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bakes ADD COLUMN extra_cost_cents INTEGER NOT NULL DEFAULT 0;
`,
  /* 15: grams by default in the recipe (owner, 2026-12-13) only for products whose unit was guessed: a receipt line with no
     unit created them as «1 шт». A unit the owner chose (product page, recipe row) clears it. Existing «1 шт» products that
     came from a receipt are marked guessed. */ `
ALTER TABLE products ADD COLUMN unit_guessed INTEGER NOT NULL DEFAULT 0;
UPDATE products SET unit_guessed = 1 WHERE base_unit = 'pcs' AND pack_qty = 1 AND EXISTS (SELECT 1 FROM product_names n WHERE n.product_id = products.id);
`,
  /* 16: no oven anywhere (owner, 2026-12-13: «Убери полностью все, что связано с духовкой. Не будем ее учитывать»). The
     oven_minutes / oven_surcharge columns stay unused (no orders existed yet); the oven settings go. */ `
DELETE FROM settings WHERE key IN ('ovenPreheatKwh', 'ovenKwhPerHour', 'tariffEurPerKwh', 'ovenClientMultiplier');
UPDATE orders SET oven_surcharge = 0, oven_minutes = NULL;
UPDATE bakes SET oven_minutes = NULL;
`,
  /* 17: «Є вдома» takes an amount (owner, 2026-12-13: «А что если есть только часть?»): kept per product until changed;
     ALL_HOME (1e9) = «усе є». A «Куплено» tick remembers how much was left to buy then. */ `
ALTER TABLE products ADD COLUMN home_qty REAL;
ALTER TABLE shopping_marks ADD COLUMN bought_need REAL;
`,
  /* 18: a Lidl branch name from a receipt is the chain «Lidl» (owner, 2026-12-13: «Відправити в Lidl Plus» was missing because
     products said «LIDL & Cia - Setubal - Sao Juliao»); a g/ml product with a 1 g/ml pack (left from a unit change) gets 1 kg/l. */ `
INSERT OR IGNORE INTO stores(name, online, created_at) SELECT 'Lidl', 0, 0 WHERE EXISTS (SELECT 1 FROM stores WHERE name LIKE '%lidl%');
DELETE FROM stores WHERE name LIKE '%lidl%' AND name <> 'Lidl';
UPDATE OR IGNORE product_names SET store = 'Lidl' WHERE store LIKE '%lidl%';
DELETE FROM product_names WHERE store LIKE '%lidl%' AND store <> 'Lidl';
UPDATE products SET store = 'Lidl' WHERE store LIKE '%lidl%';
UPDATE receipts SET store = 'Lidl' WHERE store LIKE '%lidl%';
UPDATE price_history SET store = 'Lidl' WHERE store LIKE '%lidl%';
UPDATE products SET pack_qty = 1000 WHERE base_unit IN ('g', 'ml') AND pack_qty = 1;
`,
  /* 19: photos from the Lidl Plus catalog (owner, 2026-12-13: «Подтяни изображения для всех существующих… впредь… из Лидл плюс»):
     every product is checked once in Lidl Plus (plus_checked_at), the matched Lidl Plus product id is kept. */ `
ALTER TABLE products ADD COLUMN lidl_plus_id TEXT;
ALTER TABLE products ADD COLUMN plus_checked_at INTEGER;
`,
  /* 20: Telegram login (owner, 2026-12-14: «ввод кода из пяти цифр ничего не дает»): the 2FA password hint Telegram returns,
     shown above the password field. */ `
ALTER TABLE channel_login ADD COLUMN hint TEXT;
`,
  /* 21: empty bubbles (owner 2026-12-14: «что за пиздец с Вотсап-сообщениями»): service events stored as messages with no
     text and no media (reactions, protocol, stickers before they got a label) are dropped; a chat with no name shows its number. */ `
DELETE FROM messages WHERE text = '' AND media_kind IS NULL AND deleted_at IS NULL AND order_id IS NULL
  AND chat_id IN (SELECT id FROM chats WHERE channel IN ('whatsapp', 'telegram'));
UPDATE chats SET title = phone WHERE title = '' AND phone IS NOT NULL AND erased = 0;
`,
  /* 22: YouTube videos of a recipe (owner, 2026-12-15): the id, the start second and «Short», in the order of the form. */ `
CREATE TABLE recipe_videos(
  cake_id INTEGER NOT NULL REFERENCES recipes(cake_id) ON DELETE CASCADE, position INTEGER NOT NULL,
  video_id TEXT NOT NULL CHECK(length(video_id) = 11 AND video_id NOT GLOB '*[^A-Za-z0-9_-]*'),
  start_s INTEGER NOT NULL DEFAULT 0 CHECK(start_s >= 0), is_short INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(cake_id, position), UNIQUE(cake_id, video_id));
`,
  /* 23: the installed app reports itself (owner, 2026-12-16: «установил как PWA на Айфоне и мне все еще предлагает установить»):
     Safari and the Home Screen app keep separate storage, so only the server can tell Safari that the app is there. */ `
ALTER TABLE devices ADD COLUMN installed_at INTEGER;
`,
  /* 24: products outside the recipe, for one order only (owner, 2026-12-17: «Красный бархат, но с вишней»): qty is for the whole
     order, in the product's unit; name and base_unit keep the line readable after the product is deleted. */ `
CREATE TABLE order_items(
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL, name TEXT NOT NULL, base_unit TEXT NOT NULL CHECK(base_unit IN ('g','ml','pcs')),
  qty REAL NOT NULL CHECK(qty > 0), position INTEGER NOT NULL);
CREATE INDEX order_items_order ON order_items(order_id);
CREATE INDEX order_items_product ON order_items(product_id);
`,
  /* 25: Абелінья (spec 2026-12-18): free shopping items (undated text, ticked = crossed out until the end of that Lisbon day,
     then purged); ElevenLabs history items still to delete (ids only, never text); the stored USD→EUR rate is dropped so the
     daily ECB rate takes over (a row under that key is from now on only the owner's fixed override). */ `
CREATE TABLE shopping_free(
  id INTEGER PRIMARY KEY, text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 120), amount TEXT NOT NULL DEFAULT '' CHECK(length(amount) <= 40),
  created_at INTEGER NOT NULL, bought_day TEXT, form_token TEXT UNIQUE);
CREATE TABLE tts_cleanup(
  id INTEGER PRIMARY KEY, history_item_id TEXT, request_id TEXT, voice_id TEXT, created_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL);
DELETE FROM settings WHERE key = 'usdToEur';
`,
  /* 26: her name is «Абелінья» (owner 2026-12-18): the history marker already stored with the Russian-style «и» is rewritten;
     the old spelling is written with an escape so no source file shows it. */ `
UPDATE order_events SET text = replace(text, ' — через Абел\u0438нью', ' — через Абелінью') WHERE instr(text, ' — через Абел\u0438нью') > 0;
UPDATE bake_events SET text = replace(text, ' — через Абел\u0438нью', ' — через Абелінью') WHERE instr(text, ' — через Абел\u0438нью') > 0;
`,  /* 27: her own ElevenLabs phrases for the safety sweep (spec 2026-12-18 follow-ups): an HMAC of the text with its voice and
     time and the generation's ids, never the text; a row is used up when its item is deleted and goes at 24 h. Additive only. */ `
CREATE TABLE IF NOT EXISTS tts_spoken(id INTEGER PRIMARY KEY, hash TEXT NOT NULL, voice_id TEXT NOT NULL, at INTEGER NOT NULL,
  request_id TEXT, history_item_id TEXT);
CREATE INDEX IF NOT EXISTS tts_spoken_at ON tts_spoken(at);
`,
];
