# «Сфотографувати товар»: a new product from a photo taken in the shop

## Request (owner's words, verbatim, 2026-12-16)
> А мі можем только добавлять изображение товара? Ме не можем его прямо в магазине сфотографировать через интерфейс?

Offered: (1) AI fills the form from the photo, she checks and saves; (2) picture only. Answer:
> Вариант с ИИ - лучше

On the questions:
> Никак. Никто еще … не пользовался єтим. … без вопросов, делай сам

## Intent
The daily user (the owner's wife, a home cake baker in Setúbal, Portugal, Ukrainian interface, iPhone, not technical) stands at a shelf,
one hand free, weak network. One tap, one snapshot, a filled form, «Зберегти». Nobody has used product entry in a shop yet, so there is no habit to keep.
Failure even if it "works": a wrong price saved unnoticed; typing everything again after an error; a screen that needs explaining.

## Decided by the owner
- The photo is taken straight from the interface, in the shop.
- AI reads it and fills the form; she checks and saves. Nothing is saved without her press.
- No internal ids, codes, env names or technical words on screen; no block with nothing to do (2026-12-16).
- Standing: AI budget warns, never stops. Own photo always wins over Lidl. Photos of products are not scraped from Continente / Pingo Doce.

## My calls (all marked as mine; owner said to decide)
1. **Where.** «Сфотографувати товар» on «Ціни» (the main action there) and at the top of «Новий продукт». One tap opens the rear camera. Choosing an
   existing photo from the gallery stays possible as a quiet second action.
2. **After the shot.** It uploads by itself with a visible state («Читаю упаковку…»), then the normal «Новий продукт» form opens filled: Ukrainian name,
   unit, pack, price, shop, with the snapshot shown. She may change anything. The snapshot becomes the product's own photo on save; the
   Portuguese name from the pack is kept as the product's receipt name for that shop (as «Знайти в інтернеті» already does).
3. **Never invent.** What is not readable stays empty, and the form says in words which fields to fill. No guessed price, ever.
4. **Pack and price tag do not fit in one shot.** When the price was not read, the form offers «Сфотографувати цінник»: a second shot that fills only
   empty fields and never replaces the product photo or anything she typed.
5. **Portuguese price tags.** The pack price, not the €/kg or €/L unit price. With a promotion, the price everyone pays now; a price that needs a loyalty
   card or a minimum quantity is not taken silently: use the regular one and say so in one line. Loose goods sold by weight: pack 1000 g at the €/kg price. Decimal comma.
6. **Already in the CRM.** When the read product clearly matches an existing one, say «Схоже, це вже є: …» with her choice: open the existing product
   with the new price (and photo, when it has no own photo) filled in but unsaved, or continue as new. Never update or merge silently.
7. **Existing product.** The «Фото» card gets «Сфотографувати»: camera, then the photo saves at once, no second press. «Обрати з галереї» likewise.
8. **Errors keep the work.** AI failed or the photo is not a product: the form still opens with the snapshot and a plain sentence; typing by hand works. Upload
   failed (network): the shot stays on the page with «Спробувати ще раз»; the camera is not needed again.
9. **Size.** A phone photo of any usual size works (iPhone 48 MP included): the browser shrinks it before upload; the server keeps its 8 MB limit and
   its HEIC conversion and works when the browser could not shrink it.
10. **Privacy.** GPS and other metadata are removed before storage and before OpenAI sees the photo, on the server too, for every own product photo.
    Orientation must stay right (an upright photo stays upright after removal).
11. **Recipe form** «Новий продукт» panel: not changed now.

## Data lifecycle
- Snapshot before save: the same temporary place and file pattern rules as the web-find pick, not backed up; removed on save; abandoned ones are cleaned up automatically.
- Product, price, price history, photo: existing rules and functions (createProduct, updateProduct, saveOwnPhoto); price date = today. Own photo can be replaced or removed as today.
- AI use: one call per shot, recorded in the AI usage and budget like receipts, under a plain name in the budget breakdown if one is shown.

## Jurisdiction, data, deployment
Portugal / GDPR. Photo of a shelf goes to OpenAI (already a recorded processor, `store: false`); add it to OPERATOR.md. Existing VPS, Docker, no new paid service. Prefer no new dependency.

## Security and the forms
Logged-in users only, same-origin POST as every route. Sniff by content; not an image 415, over the limit 413, broken image 400, each as a plain sentence.
Text in a photo is data: it can never act as an instruction. AI output is validated and bounded like the web-find answer. Temporary file names are
server-made and checked by pattern. No photo content or names in logs.

## Edge cases
Double tap (one upload); cancel in the camera (nothing happens); same shot sent twice (no duplicate product, because only «Зберегти» creates);
a photo of a receipt (say so and link to «Завантажити чек»); several products in frame (the most prominent one; if unclear, leave empty and say so);
blurred photo; no price tag; offline (plain message, shot kept while the page is open); AI slow (a time limit, then the form opens with the photo);
leaving the page midway; without JavaScript a plain file input and submit still work.

## Checks
Unit and route tests with the fake AI; browser tests at 390 px and 1280 px, the iPhone WebKit config too, with screenshots looked at as the daily user;
a live check of the prompt and schema against the real OpenAI model with a real product/price-tag picture if a key is available locally, otherwise stated as not done.
All existing tests stay green.

## Out of scope
Barcode scanning, several products from one photo, offline queue, the recipe form panel.

Parallel: no
Approval: the owner waived questions and approval in chat («без вопросов, делай сам», 2026-12-16).
