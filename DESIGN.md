---
name: Abelinha CRM
colors:
  cream: "#FBF6EC"
  card: "#FFFDF9"
  cocoa: "#2E1E1A"
  muted: "#76625A"
  line: "#EADFCB"
  line-soft: "#F1E8D8"
  honey: "#E9A825"
  honey-light: "#F2C55C"
  honey-tint: "#FCEFC9"
  honey-ink: "#7A5206"
  berry: "#A8323E"
  berry-tint: "#F8E3E3"
  berry-ink: "#8F2733"
  sage: "#2F5C3E"
  sage-tint: "#E3EFE4"
  sand: "#F1E8D8"
  sand-ink: "#5C4A40"
  telegram: "#2B7BB9"
  telegram-ink: "#1E5F92"
  whatsapp: "#1F8A4C"
  whatsapp-ink: "#1A6E3D"
  instagram: "#C13584"
  instagram-ink: "#9C2468"
  instagram-tint: "#F9E1EE"
  chart-cost: "#9A4A2A"
  chart-profit: "#D99412"
  dark-panel: "#2E1E1A"
  on-dark: "#FBF6EC"
  on-dark-muted: "#D9C9B8"
  control-line: "#A08C7C"
typography:
  display:
    fontFamily: Lora
    fontSize: 26px
    fontWeight: 600
    lineHeight: 1.15
  title:
    fontFamily: Lora
    fontSize: 19px
    fontWeight: 600
    lineHeight: 1.25
  body:
    fontFamily: Manrope
    fontSize: 16px
    fontWeight: 500
    lineHeight: 1.45
  label:
    fontFamily: Manrope
    fontSize: 13px
    fontWeight: 800
    letterSpacing: 0.06em
  small:
    fontFamily: Manrope
    fontSize: 13px
    fontWeight: 500
    lineHeight: 1.4
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 20px
  xxl: 32px
rounded:
  chip: 999px
  control: 14px
  card: 20px
  panel: 22px
components:
  button-primary:
    backgroundColor: "{colors.honey-light}"
    textColor: "{colors.cocoa}"
    rounded: "{rounded.control}"
    height: 44px
  button-secondary:
    backgroundColor: "{colors.card}"
    textColor: "{colors.cocoa}"
    rounded: "{rounded.control}"
    height: 44px
  button-danger:
    backgroundColor: "{colors.berry-tint}"
    textColor: "{colors.berry-ink}"
    rounded: "{rounded.control}"
    height: 44px
  card:
    backgroundColor: "{colors.card}"
    textColor: "{colors.cocoa}"
    rounded: "{rounded.card}"
    padding: 12px
  ai-panel:
    backgroundColor: "{colors.dark-panel}"
    textColor: "{colors.on-dark}"
    rounded: "{rounded.panel}"
    padding: 18px
  chip-ok:
    backgroundColor: "{colors.sage-tint}"
    textColor: "{colors.sage}"
    rounded: "{rounded.chip}"
  chip-warn:
    backgroundColor: "{colors.honey-tint}"
    textColor: "{colors.honey-ink}"
    rounded: "{rounded.chip}"
  chip-alert:
    backgroundColor: "{colors.berry-tint}"
    textColor: "{colors.berry-ink}"
    rounded: "{rounded.chip}"
  chip-neutral:
    backgroundColor: "{colors.sand}"
    textColor: "{colors.sand-ink}"
    rounded: "{rounded.chip}"
  fab:
    backgroundColor: "{colors.honey}"
    textColor: "{colors.cocoa}"
    rounded: "{rounded.card}"
    size: 60px
  control:
    backgroundColor: "{colors.card}"
    textColor: "{colors.cocoa}"
    rounded: "{rounded.control}"
    height: 48px
  check:
    backgroundColor: "{colors.cocoa}"
    textColor: "{colors.on-dark}"
    rounded: "{rounded.control}"
    size: 24px
  tab-bar:
    backgroundColor: "{colors.card}"
    textColor: "{colors.muted}"
    height: 64px
---

## Overview

Abelinha CRM is the private back office of Abelinha Feliz, a home bakery of Ukrainian cakes in Setúbal. It takes its look from abelinhafeliz.pt and the approved canvas in `docs/compound-v/design/`: warm cream paper, cocoa ink, honey accents, a serif for names of cakes and a friendly sans for everything else. It is a tool used on an iPhone between batches, so the day's work comes first and every screen has one obvious action. The canvas wins on look and copy; the spec wins on behaviour.

## Colors

Cream is the page, the warm white card sits on it with a thin sand line. Cocoa is all text; muted cocoa (#76625A) is secondary text and passes AA on cream and card. Honey marks the primary action and the AI's suggestions; the dark cocoa AI panel holds what the assistant found. Berry is for money not received, errors and danger; sage for done and paid. Channel colours appear as a dot or a left line and are always accompanied by the channel name written in the darker "ink" shade (Telegram, WhatsApp, Instagram), because Instagram magenta and berry are close for colour-blind readers. Charts: cost #9A4A2A, profit #D99412.

## Typography

Lora 600 for page titles (26 px), cake names and big numbers; Manrope for UI and body (16 px body, 13 px secondary, 13 px uppercase 800 section labels with 0.06em tracking). Numbers that line up use tabular figures. Fonts are self-hosted from `public/fonts` (no third-party font requests).

## Layout

Phone (390 px): one column, 20 px side padding, a five-item bottom tab bar (Сьогодні, Чати, Замовлення, Закупівлі, Ще) and a honey floating "+" for a manual order. Tablet (≥ 900 px): a 92 px left rail replaces the tab bar, screens split into two or three columns (chat list | conversation | AI and order). Laptop (1440 px): the same layout with wider columns, max content width 1320 px. No horizontal scroll at 320 px. The tab bar is 64 px plus the bottom safe-area inset; `main` reserves that height (and the FAB) with padding and `scroll-padding-bottom`, so nothing focused or last on the page sits under it. Touch targets are at least 44 × 44 px (month-calendar event links excepted).

## Elevation & Depth

Flat cards with a 1 px sand line. Controls (inputs, selects, date and time fields, checkboxes) use a stronger control line (#A08C7C, 3:1 on card) so their edges are visible; focus is a 3 px honey ring. Only popovers, the bell list, dialogs and the FAB carry a soft cocoa shadow (0 12px 28px rgba(46,30,26,.12)).

## Shapes

Cards 20 px radius, controls 14 px, chips fully rounded, the AI panel 22 px, photos of cakes 14 px.

## Components

All markup comes from `src/web/ui.ts`; pages never paste markup from each other.
- `page()` shell: head, top bar, tab bar / rail, banners, toasts (`src/web/ui.ts`).
- `button()` primary / secondary / danger / ghost; `fab()`.
- `card()`, `section()` with an uppercase label, `chip()` ok / warn / alert / neutral.
- `channelTag()` dot plus channel name; `cakeThumb()` photo with placeholder. `productThumb()` product packshot: only a local `/media/` file, `object-fit: contain` on white with a hairline border (never cropped), initials tile when there is none; shown on phone too. Product page «Фото» card: thumb + lidl.pt title link, «Знайти фото на lidl.pt», «Без фото», a `<details>` «Це не той товар» with candidate pick-cards (`.cands`, text only — no outside images), and a `photoShot()` for the own photo.
- `field()` label + input + inline error; `errorSummary()` focused on load; `moneyRow()` for price and cost lines.
- «Продукти не за рецептом» in the order form (`extrasField()` in `src/web/views/productRows.ts`, owner 2026-12-17): the recipe's product rows (picker, amount, «×»), but the list may be empty and the unit is the product's own, as text. The amount is for the whole order. Everywhere the order is named, «+ Вишня заморожена» (`.plus-extra`) follows the cake; its ingredient row says «не за рецептом, лише для цього замовлення». Such an order is not offered for merging.
- «У яких тортах» on the product page (owner 2026-12-17): `section()` with a `.list`, one row per cake: `cakeThumb()`, name, the amount «на 1 кг» / «на 1 шт», the whole row opens the recipe; archived cakes last with a chip. A row of «Ціни продуктів» says it in one sub-line: up to two names, or one «і ще N»; «Немає в рецептах» when none.
- `field({ multiline: true })` for names (cake, product, new product): a full-width `textarea.grow1[data-oneline]` that grows with its content (`field-sizing: content`, app.js fallback for older Safari), so a long name is always fully visible on a phone; Enter adds no line break. Order notes are `textarea.grow1` too.
- Recipe ingredients (`ol.ings`, `src/web/routes/catalog.ts`): any number of rows, each = product picker + quantity + unit + «×»; «+ Додати інгредієнт» below; without JS «×» and «+» are form submits the server answers with every value kept. The picker (`.picker`, built by app.js from `select[data-picker]` and its option data-attributes) is an APG combobox: a text input with the chosen product's thumb, a listbox of options with `productThumb`-style photo (or initials), the Ukrainian name, the Portuguese receipt name and unit; the last option «+ Новий продукт «…»» opens the `details.newprod` panel (name, unit chips, optional pack and price) inside the same form.
- Recipe videos: `videoBlock()` (`src/web/ui.ts`), a `section.videos` with one `.video` per YouTube video: the player (16:9, a Short 9:16) and the honey text link «Відкрити на YouTube» (44 px). Below 768 px the player runs from screen edge to screen edge with square corners (negative `--gutter`, the side padding of `main`); from 768 px it fills the content width with 14 px corners, and a Short is centred and no taller than the window. With videos the recipe page is `.cols.withvideo`: photo | price and buttons, the videos across, ingredients | steps. On order and merged-cake pages the same block follows «Інгредієнти на …» (edge to edge on a phone, the column's width from 768 px). Nothing is ever drawn over the player; offline a sand panel with one line replaces it. In the form the «Відео» block is `ol.vids`: one link field and «×» per row, «+ Додати відео» below.
- Order form (new, edit, AI confirm): no «Порахувати» button; the price block (`quotePanel()` in `.sumcol[data-quote-out]`, a polite live region) is re-rendered by the server as you type (`POST /orders/quote`, debounced 300 ms by app.js) and on every submit without JS. `field({ cls: 'wide-m' })` spans both columns of a `.grid2` at ≤ 640 px (the date and the client field: under the full-width weight stepper they stand side by side on a laptop and one under the other on a phone). Orders have a date only (owner 2026-12-18): no time field, no time in tiles, lists, calendar, bakes or Абелінья's cards; the «Видача» tile shows the date as «Сб, 19 грудня». Packaging is one price field «Упаковка, €».
- AI cards: one card = one cake («Медовик · 1,5 кг»), under it the client's wish («Побажання: з вишнею»), then the quote. The confirm form adds «Домовлена ціна за 1 кг, €» only when the chat has another price than the catalogue (one sentence names both; the field is hidden for another cake). There is no time on any order form.
- `orderCard()` for lists; `aiPanel()` for proposals; `stepper()` for weight ±.
- `dialogPage()` renders modals (new order, change, close, cancel) as a sheet on phone and a centred dialog on tablet.
- `formDialog()` (`src/web/ui.ts`, styles `dialog.dlg`): a form in a native `<dialog>` opened with `showModal()` by a link carrying `data-dialog="<id>"` (the page behind is inert, Esc and «Скасувати» close it). A bottom sheet at ≤ 640 px, a centred 520 px card above. Rendered open (its own URL `/…/close`, the push link, an error answer) app.js turns it into the modal on load; without JS it is an in-page card at the top of the page. Used for «Закрити замовлення» (real weight, «Непередбачені витрати, €», payment) and «Зважити й закрити» on a merged cake; actions are one primary «Закрити» and «Скасувати» side by side.
- No native browser controls are shown. `select` gets a chevron (and `appearance: base-select` with a styled picker where supported); date and time inputs get the calendar or clock icon and a 48 px field; checkboxes, radios and `role=switch` are drawn in CSS.
- One tick component for every selection list (merge, shopping, settings, receipt lines): a 26 px honey rounded square, filled honey with a white tick when selected; the whole row is the target and turns honey tint with a honey border while selected. Switches (`role=switch`) stay for on/off settings.
- Static CSS and JS are linked as `/static/app.css?v=<content hash>` (`src/web/assets.ts`); the service worker cache is named after the same build hash, so a deploy never shows new HTML with old styles.
- `fileDrop()` is the file picker of forms with a submit button (receipts, cakes, chats): a dashed drop zone with a camera choice and a file choice, file name and image preview; the native input is visually hidden.
- `photoShot()` (`src/web/ui.ts`, styles `.shot`) is for a photo that is sent by itself: one camera button («Сфотографувати …», the rear camera in one tap) and a ghost «Обрати з галереї»; while it works, an 88 px preview with a spinning line («Читаю упаковку…») in place, never a window; a failure keeps the shot with a primary «Спробувати ще раз». It is the primary button on «Ціни», secondary everywhere else (the product form's primary is «Зберегти»). A form filled from a photo has the snapshot on top (`.shot-top`) with one bold line and what to check in plain words: an unread field is empty and named. «Схоже, це вже є: …» is a page with two buttons, never a silent merge.
- Cards with pictures (`src/web/views/photoFind.ts`, `.pcards` / `.pcard`): «Схоже в Lidl» (at most four: picture, title, size, price) and «Знайти фото в інтернеті» (at most twelve: picture and site name), two in a row on a phone, more on a laptop. Each card is one button; the taken one has the honey border, honey tint and a tick. Above the cards the pair `.pics` shows the photo being replaced and «Нове фото», with «Повернути моє фото» under it; the found cards then fold into a `<details>`. The words of the search are a field with «Шукати», a status line says in words what happens. Nothing changes without a tap; an internet card changes only the picture. A picture that does not load says «Фото недоступне» on its card.
- Shop picker (`src/web/views/storePicker.ts`, `.store-pick`): a `select` like «Одиниця», her shops first, then the common ones, last «Інший магазин…», which shows a field for the new name under it (CSS only). Used wherever a shop is set.
- `chipRadios()` radio chips (language, period, packaging, the Lidl Plus list in Підключення) in one scrolling row or a wrapping grid; `stepperField()` weight − / + around the input.
- «Закупи»: «Відправити в Lidl Plus» is a secondary `postButton()` with one muted line beside it (`.lidl-send`), shown only when a Lidl item is still to buy; its result is a `banner()` (ok / warn / alert) read from the stored result.
- «Інгредієнти на <вага>» (`ingredientsBlock()` in `src/web/views/orders.ts`): a read-only `section()` + card inside the order page and the merged-cake page (owner, 2026-12-12: no separate «Приготування» page, no ticks). Rows `ul.ings-ro`: `productThumb()`, the name at 17 px, the amount at 20 px bold tabular figures on the right, «точно …» as a muted sub-line only when the shown amount is rounded, «менше 0,1 г» instead of «0 г». An order of a merged cake shows the whole cake with «Спільний торт: N кг» linking to the bake.
- Chat AI pieces (`src/web/routes/chats.ts`): an incoming message's Ukrainian translation is the bubble's `.tr` line («Переклад: …», dashed rule, sand ink); each bubble's time row ends with the shared `menu()` («Дії з повідомленням»: «Привʼязати до замовлення…» select + button, «Відвʼязати») and «замовлення #N» when linked; a proposal card's label carries «впевненість N%» (`.conf`, honey ink); the aside has `details.aidetails` «ШІ в цьому чаті» (free messages, the last Jev scores, «Перевірити ще раз»); the paid card's primary is «Підтвердити оплату».
- Composer language chips start with «Як у клієнта (авто) · XX»; the dictation button `.btn.mic.dictate` («Надиктувати», honey tint, icon-only at ≤ 420 px) sits right after «Згенерувати відповідь»; the write row keeps attach, text and send.
- Order page «Переписка щодо замовлення»: `ol.ordermsgs` in a card, client lines plain, our lines with a honey-tint left rule, translations as `.tr`.
- Підключення: the channel cards are one per row on a phone (`.grid-cards.conn`); a «ШІ» section holds the Jev card (status chip не підключено / підключено / працює / помилка, one error line, «Перевірити звʼязок»).
- Internal codes are never shown or asked for: the Lidl shop in Підключення is a searchable list of names and addresses (`select[data-store-picker]`, the `.picker` look; the address under the field). When names cannot be loaded the page says so in words and keeps the chosen shop.
- `details.tech` «Для налаштування» (Підключення): tokens, ids, webhook addresses, key names and error codes live only here, folded; the card outside says the state and what to do in plain words. It opens by itself only for an error in one of its fields.
- `menu()` overflow menu: an icon button with a popover that is a bottom sheet on phone and a dropdown at ≥ 768 px; danger items last, after a rule.
- Installed iPhone app (`src/web/pwa.ts`, `public/app.js`): `pwaHead()` is the one head fragment of the main shell and the login page; launch images are the logo on cream without text. Pull to refresh is the `.ptr` pill at the top: a ring that fills with honey as the finger moves, sage when armed, one short line beside it; a refusal is the same pill with the reason. With reduced motion it neither slides nor spins.
- `installHint()` on «Сьогодні» is a compact card with a honey border: heading, one line of why, one «×» and «Як встановити», a native `details` closed by default (at most 160 px high at 390 px). `installSteps()` inside it is the same text as under `details` in «Налаштування». It is served only while no allowed device has opened the Home Screen app in the last 60 days (`appInstalled`; the app reports itself with `POST /installed`); inside the app the steps in «Налаштування» are hidden too.
- A link that gives a file carries `data-file`: inside the installed app app.js hands the file to the phone's share sheet, because a file opened as a page there has no way back. Its label says what the file is, not its format.
- Dates and times: `field({ type: 'date' | 'time' })` (time only in Налаштування's reminder times) is shown by app.js as `дд.мм.рррр` / `гг:хх` with our own calendar (from Monday) and hour/minute panel; the hidden native input keeps the posted value. Never show the browser's own control: its format follows the browser's language.
- «Назад» leads to the screen the user came from (app.js, the trail); the server's `back` link is only the fallback for a page opened directly. A form that returns somewhere uses `seeBack`.
- Analytics: no block without data (say «Немає даних.») and nothing the app does not ask for; «Канали» names the orders that are not closed yet.
- `empty()` has an icon tile, a serif title, a line of text and at most one action.
- Chat: list | conversation | aside at ≥ 1200 px, list | conversation at ≥ 768 px; the composer (language chips, generate / warmer / shorter, one mic, one attach, text, send) sticks above the tab bar.
- Charts are inline SVG from `src/web/charts.ts` (bars, stacked bars, scatter, heatmap) with a table beside every chart.
- Абелінья (the voice assistant): a 56 px round button with the bee picture (`/static/abelinha-96.webp`, a soft honey-tint disc, the only radial gradient in the app) fixed bottom right on every signed-in page — above the tab bar and 72 px above the «+» on phones, 28 px from the corner on laptops and 16 px above the «+» where a page has one; she never covers a page's own buttons (a sticky action bar scrolled to the end stops above her; checked by `e2e/bee-overlap.spec.ts` at 1280, 1024 and 390 px); labelled «Абелінья — голосовий помічник». Listening = a honey ring that pulses; speaking = the bee bobs; no motion at all with reduced motion. Her panel is a card-coloured sheet above the tab bar on phones (full width minus 8 px) and a 400 px panel bottom right on laptops: bee + «Абелінья» + one-line state («Слухаю…», «Думаю…», «Говорю…») + «×»; then her messages (honey-tint bubbles left, the owner's sand bubbles right), her card, the choices; then «Говорити» (only when the mic could not reopen, pulsing) and a text field «Або напишіть…». The card: title, plain lines, «Підтвердити» (honey) and «Скасувати»; a deletion or a message to a client has a berry edge and a solid berry «Так, видалити» / «Так, надіслати». Her details card (answers about payments and orders) is the same card without buttons: title and plain lines, card background, at most 12 lines then «і ще N»; it is shown, not spoken. Choices are full-width tappable rows (name, then a muted line). Esc and «×» close; all her text is set with textContent.
- «Інше» in «Закупівлі»: always the first list, in every period: a tick box, the text, the amount muted, «Змінити» (a closed `details` with the form), «Видалити»; a ticked row is crossed out until midnight. Under it one add form: «Що купити» · «Скільки» · «Додати».

## Do's and Don'ts

- Do keep one primary (honey) button per screen.
- Do write money as `1 234,50 €` and dates in Ukrainian, Lisbon time.
- Do label every channel colour with its name.
- Don't use emoji as icons; icons are the 1.8 px stroke set from the canvas.
- Don't add gradients, glass or purple; don't put every element in a card.
- Don't let the AI send or change anything without a visible button press (Абелінья too: her card's button).
