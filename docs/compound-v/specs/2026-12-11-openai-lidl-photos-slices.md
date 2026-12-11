# OpenAI instead of Anthropic · Lidl product photos · slices priced by weight

Date: 2026-12-11 · Depth: standard · Parallel: no (owner) · Builds on: docs/compound-v/specs/2026-12-11-abelinha-crm.md

## Requests (verbatim, owner)
1. "Anthropic API нахуй оно надо? Там цены ебучие. Добавим Openai ключ"
2. "Картинки из Лидла - это круто. Обязательно нужно сделать. Продолжай работу"
3. "Что за "Ціна шматочка, €"? Цена только за вес!"

## 1. AI provider: OpenAI
- **Decided by the owner:** every AI call goes to OpenAI through one key, `OPENAI_API_KEY`. The Anthropic key is no longer required.
  - The AI calls are: order agreement detection, reply generation with exact Ukrainian back-translation, translation, receipt reading (images and PDF), ChatGPT recipe import, and the slice announcement.
- **My call:** speech-to-text also goes to OpenAI's transcription endpoint, so one key covers everything and the Groq/STT key is dropped. `STT_BASE_URL`/`STT_MODEL` may stay as overrides.
- **Keep:** the `AiClient` interface, the zod-validated structured outputs (use OpenAI structured outputs / JSON schema), and usage recording.
  - Keep the monthly budget, 15 €, warn-only, never stop. Use OpenAI prices verified at build time from the official pricing page, in USD converted at a configurable rate.
  - Keep the prefilter, so private chats are not sent out.
- **Models:**
  - a cheap model for agreement detection (the frequent, small task);
  - a stronger one for replies, translation, receipts and import.
  - Defaults are chosen by the builder from current OpenAI models, verified against the docs, and both are editable in Settings by the owner.
- **Remove:** the Anthropic SDK dependency, if nothing else uses it.
- **Update:** README (env table) and OPERATOR.md (processing record: OpenAI as processor, data sent, retention per OpenAI API policy).
- **Fakes mode** keeps working (the deterministic fake AI).

## 2. Lidl product photos (mandatory)
- **Decided by the owner:** shopping list and price items for Lidl products show the real Lidl product photo.
- **Facts:**
  - The Lidl Plus API is unofficial and needs a refresh token that is awkward to obtain.
  - The public site lidl.pt shows product pages with images without login. The builder must verify how to search it (endpoint or HTML) on the real site at build time.
- **My calls:**
  - **Primary source: the public lidl.pt.**
    - For each product bought at Lidl (or a product the owner marks as a Lidl product), find the best matching product on lidl.pt from the Portuguese receipt name (`product_names.pt_name`) or the Ukrainian name.
    - Store `photo_url` plus the matched Lidl product URL and title.
    - Download the image once to `/media` (served locally), so the app does not hotlink.
  - **Owner control:**
    - On the product (Prices) page, show the matched Lidl product with «Це не той товар» (pick another candidate from a short list of up to 6 search results) and «Без фото».
    - The owner can also upload her own photo, which always wins.
  - **Timing:** matching runs in the worker after a receipt is applied and on demand with the button «Знайти фото на lidl.pt».
    - It is rate-limited (≤ 1 request/s), with a polite User-Agent naming the app generically and no personal data.
    - It caches negative results for 7 days.
  - **Failure:** if lidl.pt changes or blocks, the product keeps its current photo or placeholder, and a quiet notice appears in Settings → Підключення. Nothing else breaks.
  - **Lidl Plus e-receipts** stay an optional second source (unchanged). When connected, their `imageUrl` also fills an empty photo.
- **Acceptance:** a live probe against the real lidl.pt for 3 real items (for example "MANTEIGA S/SAL 250G", "FARINHA T65 1KG", "OVOS L 10UN") finds plausible matches with images. This is recorded in the plan as a real-world check. The unit tests use recorded fixtures.

## 3. Slices priced by weight only
- **Decided by the owner:** there is no per-slice price.
  - The line total is N slices × slice weight (g) / 1000 × the cake's €/kg, with no rounding.
  - The «Ціна шматочка, €» field is removed from the create and edit slice-sale forms.
  - `slice_price_cents` is no longer an input. Drop it, or derive it, in a migration that keeps existing rows consistent.
- After weighing the cake, a slice line's total does not change: the client ordered N × slice_g and pays for that.
- Analytics: unsold slices are valued at slice weight × €/kg.
- The AI slice announcement states the price per kg and the slice weight (for example "200 г — 7,00 €" computed by weight), never a separate slice price.
- Spec §3 item 31 is already updated.

## Out of scope
Deploy (separate step); design changes beyond the touched fields and the photo controls.

## 4. HEIC receipt photos (owner: «сделай», 2026-12-11)
The wife uses an iPhone, which saves photos as HEIC/HEIF by default. OpenAI image input does not accept HEIC.
- The server converts any HEIC/HEIF upload (receipts, product photos, recipe images) to JPEG before storing it and before sending it to OpenAI.
- Detection is by content (magic bytes), not by extension. The size limits stay as they are.
- If conversion fails, the receipt shows a clear field error «Не вдалося прочитати фото HEIC — сфотографуйте ще раз або збережіть як JPEG». No 500.
