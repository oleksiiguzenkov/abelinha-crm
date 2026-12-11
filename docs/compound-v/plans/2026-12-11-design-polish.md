# Plan: design polish — bring the built app up to the approved canvas

Goal: every screen of Abelinha CRM looks like the approved canvas at 390, 820 and 1440 px, with no browser-default control left visible; routes, form field names and server behaviour stay unchanged.

Spec: docs/compound-v/specs/2026-12-11-design-polish.md (builds on docs/compound-v/specs/2026-12-11-abelinha-crm.md).
Stack: Node 22, Fastify 5, server-rendered TypeScript templates (`src/web/ui.ts`, `src/web/routes/*.ts`, `src/web/views/*.ts`), one stylesheet `public/app.css`, progressive-enhancement script `public/app.js`. Started by `bash scripts/e2e-server.sh` (Playwright `webServer`) or `npm start`.

## Research

Domain: a private back office (one operator), visual pass only. The duties that apply are accessibility and the owner's own UI rules.

| DR# | Requirement (observable, testable) | Source (a URL you opened) | Acceptance row |
|---|---|---|---|
| DR1 | A focused control is never entirely hidden by the fixed tab bar or the sticky composer; scroll padding keeps it in view | https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html (2.4.11, technique C43, failure F110) | A9, A10 |
| DR2 | Pointer targets are at least 24×24 CSS px except inline links in a sentence; the owner raises this to 44 px for controls | https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html (2.5.8) + spec §Acceptance | A11 |
| DR3 | Fixed bottom UI is padded by `env(safe-area-inset-bottom)` when the page uses `viewport-fit=cover` | modern-web-guidance `form-factor-adaptation` (retrieved 2026-12-11) | A9 |
| DR4 | A select is styled by `appearance: base-select` + `::picker(select)` where supported and degrades to the OS picker elsewhere; file inputs are hidden behind a styled label; checkboxes/radios use `appearance: none` with drawn states | modern-web-guidance `branded-select-styling`, `browser-ui-theming`, `brand-consistent-forms` (retrieved 2026-12-11) | A1, A2 |
| DR5 | An overflow menu is a popover opened by an invoker button, closes on Esc and outside click, returns focus to the trigger; positioning through anchor positioning is gated by `@supports` | modern-web-guidance `menu` (retrieved 2026-12-11) | A4 |
| DR6 | Two-series chart: legend swatch beside its text, text in text ink, a table view exists because honey #D99412 is under 3:1 on the card | dataviz skill validator run 2026-12-11 (`validate_palette.js "#D99412,#9A4A2A"` → all pass, contrast WARN) | A8 |

Open owner facts (safe default assumed):
- O1 Apple's 44 pt guidance could not be opened (page body not served); the 44 px floor comes from the owner's spec. Default: 44 px for every control; month-calendar event links (`.cal-ev`) keep 24 px (WCAG 2.5.8) because seven columns at 320 px cannot hold 44 px rows.
- O2 The receipt upload page has no store/online fields today and fields may not change; the store and online switch live on the receipt review page and get the global switch/checkbox styling. Default: no new fields.

Libraries: no dependency added or changed.

## Constraints

Rules map (what the change must not alter):
- Every page renders through `page()` / `shell()` (`src/web/ui.ts:45`, `src/web/views/common.ts:25`); new shared markup goes into `src/web/ui.ts` (DESIGN.md › Components).
- Form field names stay: chat composer `text`, `tone`, `lang`, `variant` (`src/web/routes/chats.ts:90-97`); voice `audio`, `lang` (`chats.ts:98-100`); receipt `file` (`src/web/routes/catalog.ts:178`); import `file` (`catalog.ts:274`); order form fields (`src/web/views/orders.ts:66-95`); prepaid `amount`, `version` (`src/web/routes/orders.ts:179`); merge `ids`, `mode`, `reserve`, `cake`, `op` (`src/web/routes/bakes.ts:50-61`).
- Routes and handlers unchanged: `/chats/:id/{read,hide,draft,voice,send,erase}` (`chats.ts:111-159`), `/orders/:id/{status,prepaid,delete,edit,close,cancel}` (`orders.ts:169-282`), `/bakes/merge` (`bakes.ts:66`), `/receipts` (`catalog.ts:181`), `/analytics` (`analytics.ts:33`).
- Destructive posts keep `data-confirm` (`public/app.js:12-30`); state changes stay POST forms (`ui.ts:96`).
- The chat page auto-marks read by finding `form[action$="/read"]` (`app.js:42-43`): the read form must stay in the DOM.
- CSP allows `img-src 'self' data: blob:` and `style-src 'unsafe-inline'`, `script-src 'self'` only (security header in `src/web/app.ts`): icons in CSS may be data: URIs, previews may be blob: URLs, no inline scripts.

Operations map (existing tests that pin markup, must stay green):
- `e2e/chat.spec.ts`: `.ai` proposal card, button named "Згенерувати відповідь", `#f-text`, `.draftuk`, button named "Надіслати", `.msg.out`.
- `e2e/orders.spec.ts`, `bakes.spec.ts`, `settings.spec.ts`: `label.cakeopt`, labels "Вага, кг", "Дата видачі" (fill ISO date → stays `type=date`), "Час", radio "Коробка ·", link "Закрити", `label.row … input` checkboxes, `#cake` select, `.quote`.
- `e2e/receipts.spec.ts`: `input[name=file]` + button "Розпізнати".
- `e2e/analytics.spec.ts`: role tab + `aria-selected`, `.seg a.on`.
- `e2e/layout.spec.ts`: no sideways scroll 320–1440, `nav.tabbar`/`nav.rail`, labels on every input, targets ≥ 24, button "Видалити" opens `dialog` on an order (so Delete stays a visible button).
- `e2e/buttons.spec.ts`: every `type=button` carries `popovertarget`, `commandfor`, `data-action` or sits in a dialog.

Guards map: no new route. New client behaviour (popover, file preview, drag-drop, stepper, mic) is script-only enhancement inside existing forms; every action still works as a plain form post without JS.

Branches: phone < 768 (tab bar, sheets from the bottom), tablet 768–1099 (rail, two columns), laptop ≥ 1100 (rail, three columns on chat); JS on/off; MediaRecorder present/absent; draft present/absent; chat connected/disconnected and Instagram window closed (send disabled).

Shared state: none new; the chat page additionally reads the recent chat list (same query shape as `/chats`, read-only) for the side list.

## Acceptance

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| A1 | On every page in the shot list, no file input, checkbox, radio, select, date or time input shows its browser-default look: computed `appearance` is `none`/`base-select`, or the input is visually hidden (opacity 0 or 1×1 clip) behind a styled label | live: `visual.spec.ts › no native controls` | spec §Acceptance, DR4 |
| A2 | Chat: the attach/voice control is an icon button (label) over a hidden `input[name=audio]`; no "Choose File / No file chosen" text renders | live: `visual.spec.ts › chat composer` | spec Chat |
| A3 | Chat: messages render as bubbles with no list numbers (`list-style: none`) and the first line of text starts within 16 px of the bubble top (no empty top area); in-bubble time shown | live: `visual.spec.ts › chat composer` | spec Chat |
| A4 | Chat: "Позначити прочитаним", "Приховати/Показати" and "Стерти чат" sit in a header overflow menu (popover) that opens from its button, closes on Esc and returns focus to the button; "Стерти чат" still asks for confirmation | live: `visual.spec.ts › chat menu` | spec Chat, DR5 |
| A5 | Chat: tone actions (Згенерувати / Тепліше / Коротше) are one chip row; language is a styled chip group of radios named `lang`; sending a draft still works (existing flow) | live: `visual.spec.ts › chat composer` + `chat.spec.ts › generate and send reply` | spec Chat |
| A6 | Chat at 767 px shows one column; at 768 and 769 px the chat list and the conversation sit side by side (list left of conversation, same top ±40 px) | live: `visual.spec.ts › chat split` | spec Chat (TabletChats) |
| A7 | Order card: one primary action, secondary actions in one equal-height row (same height ±1 px, no wrap onto more than one row at 390 px), Delete apart below; prepayment input and its button on one line (same row, top within 8 px) | live: `visual.spec.ts › order actions` | spec Order |
| A8 | Analytics: each legend swatch sits beside its text and does not overlap it (swatch right edge ≤ text left edge); the period reads as a month name ("Грудень 2026"), not "2026-12" | live: `visual.spec.ts › analytics legend`; test: `web.test.ts › analytics period label is a month name` | spec Analytics, DR6 |
| A9 | Phone 390×844: after scrolling to the bottom, the last child of `main` ends above the tab bar top (≤ tabbar.top); tab bar height includes the safe-area inset | live: `visual.spec.ts › tab bar never covers content` | spec All pages, DR3 |
| A10 | Phone: `html` has `scroll-padding-bottom` ≥ tab bar height, so a focused field is scrolled clear of the bar | live: `visual.spec.ts › tab bar never covers content` | DR1 |
| A11 | Every control in `main` (button, `.btn`, input, select, textarea, `.seg` choice, `.tabs a`, `a.chip`) and every nav link is ≥ 44 px tall and wide where its box is ≥ 1 px (43 px fails, 44 passes, 45 passes); exceptions: inline links in sentences, `.cal-ev` (24 px, O1) | live: `visual.spec.ts › targets 44` | spec §Acceptance, DR2 |
| A12 | Keyboard focus is visible on every control reached by Tab on /orders/new and /chats/:id: the element or (for a hidden input) its label shows an outline | live: `visual.spec.ts › focus visible` | spec §Acceptance |
| A13 | New order: cake cards have equal heights (±1 px) and price never wraps under the name ("33,00 € /кг" on one line); packaging chips sit in an even grid | live: `visual.spec.ts › new order layout` | spec New order |
| A14 | New order at ≥ 768 px: the summary card sits beside the form (its left > form's right); at 390 px it sits below | live: `visual.spec.ts › new order layout` | spec New order (TabletNewOrder) |
| A15 | Receipt upload: a drop zone label with camera and file choices over a hidden `input[name=file]`; choosing a file shows its name (and an image preview for images); upload still works | live: `visual.spec.ts › receipt drop zone` + `receipts.spec.ts` | spec Receipt |
| A16 | Merge: order rows show the honey tick; tapping the row text toggles it; a checked row is honey tint with a honey border and its box is honey filled, the other row keeps its look | live: `visual.spec.ts › merge rows` | spec Merge + owner-6 |
| A17 | Screenshots of 17 pages (merge with picked rows added) at 390, 820, 1440, 1750, 1920 are saved under `.tmp/shots-after/` (gitignored) and copied to `docs/compound-v/design/shots-after/` | live: `visual.spec.ts › screenshots` | spec §Acceptance |
| A18 | The 147 unit tests and 21 browser tests still pass, the no-dead-buttons test included | `test_cmd` + `live_cmd` | spec §Acceptance |
| A19 | Without JS every chat action still posts: the send, draft, voice (file + "Перекласти" button), read, hide and erase forms exist with unchanged actions and field names | test: `web.test.ts › chat page keeps every form and field name` | Non-goals |
| A20 | Empty states look designed: `.empty` has an icon tile, a serif title and text, centred in a card | live: `visual.spec.ts › screenshots` (reviewed by eye) + `layout.spec.ts › empty and gone states` | spec All pages |
| A22 | After a deploy, a browser that holds an older service worker and cache gets the new CSS on reload: the stylesheet is linked by content hash, the file input is hidden, the status steps have list-style none, and every older cache (including `abelinha-v1`) is deleted | live: `cache.spec.ts › a deploy replaces old css held by an old service worker` | owner-2..5 stale CSS |
| A23 | Every page links `/static/app.css?v=<sha256[:10]>` and `/static/app.js?v=…`; `/sw.js` is `no-cache`, names its cache from the build hash, precaches the hashed URLs, keeps skipWaiting and clients.claim | test: `web.test.ts › static css and js are linked by content hash and the service worker cache follows the build` | owner-2..5 stale CSS |
| A24 | Shopping: tapping the item name toggles the tick (whole row is the target), the box is the same 26 px honey tick, "Є вдома" stays its own button | live: `visual.spec.ts › shopping row tick` | owner-6 |
| A25 | Chat composer shows exactly one mic, one attach and one send; no "Перекласти аудіо" and no native file text with JS on | live: `visual.spec.ts › chat composer` | owner-2..5 |
| A21 | DESIGN.md lists the new tokens (tab height, focus ring) and components (fileDrop, chipRadio, menu sheet, check) and passes `npx @google/design.md@0.4.0 lint` | command: lint, 0 errors | design skill |

## Checklists

- R1 applies → every spec defect is a row: A2–A5 (chat), A6 (split), A7 (order), A13–A14 (new order), A15 (receipt), A16 (merge), A8 (analytics), A1/A9/A11/A12/A20 (all pages).
- R2 applies → 44 px at 43/44/45 (A11); split at 767/768/769 (A6); the bar-vs-content comparison is `≤` (A9).
- R3 applies → no rule is copied; markup goes through `ui.ts` components; every existing operation's test is listed in the Operations map and stays green (A18, A19).
- R4 applies → no restriction added; the menu only moves buttons (A4).
- R5 applies → accessibility rows DR1–DR6 → A1, A4, A8–A12. Privacy/consumer notices n.a. — no data or notice changes.
- D1 n.a. — no entity or data change.
- D2 n.a. — no state change; the order status strip only displays the existing FLOW.
- D3 applies → existing one-time form tokens untouched; the file-drop JS submits the same form once (A15, A18).
- D4 n.a. — no identifiers touched.
- D5 n.a. — the date/time inputs keep their ISO value format; only their look changes (A1, `orders.spec.ts`).
- V1 n.a. — no personal field added. V2 n.a. — no copy of data added; the file preview is a local `blob:` URL never sent anywhere. V3 applies → previews stay client-side; no personal data in new URLs (A15).
- S1 n.a. — no config. S2 n.a. — no new route; the side chat list reads the same table the logged-in owner already sees. S3 n.a. S4 applies → no GET gains a side effect; menu items stay POST forms (A19). S5 applies → unchanged forms keep their CSRF protection (A18). S6 n.a. S7 n.a. — no new input. S8 applies → all new markup goes through the `html` tagged template (escaped) (A19).
- U1 applies → empty states redesigned (A20); error/gone states unchanged (`layout.spec.ts`).
- U2 applies → error summary and inline errors keep their place in the restyled forms (A18, `orders.spec.ts`).
- U3 applies → keyboard, labels, visible focus, targets, reflow at 320 (A11, A12, `layout.spec.ts`).
- U4 n.a. — no confirmation step changes.

## Tasks

### T1 Tokens, global controls, shell (DESIGN.md, public/app.css, src/web/ui.ts)
- Files: `DESIGN.md`, `public/app.css`, `src/web/ui.ts`.
- Tokens: `--tab-h` 64px + safe area, focus ring; `main` bottom padding = tab + safe area + 24; `html { scroll-padding-bottom }`.
- Global styling: select (`appearance: none` + chevron, `@supports (appearance: base-select)` picker), date/time (`appearance: none`, calendar/clock icon, indicator overlay), checkbox/radio (`appearance: none`, drawn check/dot), switch for `role=switch`, 44 px controls, seg/tabs/chips 44 px, `.tabs a[aria-selected=true]`, press feedback (`:active` scale .97, reduced-motion off), empty state.
- Components in `ui.ts`: `fileDrop()`, `chipRadios()`, `menu()` (popover sheet), `empty()` with icon.
- Rows: A1, A9, A10, A11, A12, A20, A21.
- Done when: `npx @google/design.md@0.4.0 lint DESIGN.md` 0 errors; `test_cmd` green.

### T2 Chat page (src/web/routes/chats.ts, public/app.js, public/app.css)
- Bubbles (no list look, no empty top area, day separators), header with avatar + overflow menu (read, hide, erase), composer: language chips, tone chip row, mic/attach icon button over hidden `audio` input bound to the voice form by `form=`, dark send icon button; recording state in JS; chat list column ≥ 768.
- Rows: A2–A6, A19.
- Tests: `web.test.ts › chat page keeps every form and field name`; `visual.spec.ts › chat composer`, `› chat menu`, `› chat split`; `chat.spec.ts` unchanged.

### T3 Order card, new order form, merge (src/web/routes/orders.ts, src/web/views/orders.ts, src/web/routes/bakes.ts)
- Order: hero card (photo, status pill, status strip), info tiles, prepayment card with inline input+button, primary action, secondary actions in one even row, Delete apart.
- New order: cake cards fixed width and equal height, price on one line, packaging chip grid, weight stepper (JS, `data-action`), summary sticky beside on ≥ 768.
- Merge: `.pick` rows with custom check and selected state.
- Rows: A7, A13, A14, A16.
- Tests: `visual.spec.ts › order actions`, `› new order layout`, `› merge rows`; `orders.spec.ts`, `bakes.spec.ts`, `layout.spec.ts` unchanged.

### T4 Receipt drop zone, import, analytics (src/web/routes/catalog.ts, src/web/routes/analytics.ts, public/app.js)
- `fileDrop()` on `/receipts/new` and the import page: camera/file choices, filename + image preview, drag-and-drop.
- Analytics: legend scoped fix (`.chart svg .s1`), swatch beside text, month-name period header, tab active state.
- Rows: A8, A15.
- Tests: `web.test.ts › analytics period label is a month name`; `visual.spec.ts › analytics legend`, `› receipt drop zone`; `receipts.spec.ts`, `analytics.spec.ts` unchanged.

### T5 Visual spec, screenshots, review loop (e2e/visual.spec.ts, docs/compound-v/design/shots-after/)
- `e2e/visual.spec.ts`: seeds a chat and an order through the UI/test ingest, then all checks above and the 48 screenshots (viewport height set to the page height so the fixed bar is drawn at the real bottom) into `.tmp/shots-after/`.
- Copy to `docs/compound-v/design/shots-after/`; look at each against the canvas; fix and rerun until nothing is raw.
- Rows: A1, A9–A12, A17, A18.
- Done when: `live_cmd` all pass; `git status --porcelain` shows only change_set paths.

## Task → model

| Task | Model | Reason |
|---|---|---|
| T1 | opus | design-system decisions |
| T2 | opus | markup and JS restructure with no-JS fallbacks |
| T3 | opus | layout decisions per canvas |
| T4 | opus | drop-zone behaviour and chart fix |
| T5 | opus | visual judgement |

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npx playwright test --reporter=line",
 "is_web": true,
 "setup_cmd": "bash scripts/n22.sh npm ci",
 "change_set": ["public/**", "src/web/**", "e2e/**", "tests/**", "DESIGN.md", "docs/compound-v/design/shots-after/**", "docs/compound-v/design/shots-before/**", "docs/compound-v/specs/**"],
 "budget_usd": 7}
```
