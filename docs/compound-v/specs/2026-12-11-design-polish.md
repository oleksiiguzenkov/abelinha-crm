# Design polish — bring the built app up to the approved design

Date: 2026-12-11 · Depth: standard · Parallel: no (owner) · Builds on: docs/compound-v/specs/2026-12-11-abelinha-crm.md

## Request (verbatim)
"Desktop/1.png - дизайн поправляй. Что блядь за кнокпка загрузки? Доработай весь дизайн страницы. Он выглядит сырсм. используй скиллы"

(Desktop/1.png: the chat page on a laptop, showing a native "Choose File / No file chosen" input, a message with an "1." list number and an empty top area in the bubble, a bare `<select>`, and action buttons that look scattered and unequal.)

## Intent
The owner opened the running app for the first time and found it raw next to the approved design (canvas https://claude.ai/artifact/Wh6RkgmG39fK8BewGZvdS7, files in docs/compound-v/design/). The app must look like that design on every screen, at phone (390), tablet (820) and laptop (1440) widths. Behaviour, routes and data stay unchanged. This is a visual and UX pass only.

## Decided by the owner
- The approved canvas design is the reference (approved earlier in this project).
- No browser-default controls may show: file inputs, checkboxes, radios, selects, date and time pickers must be styled. In the owner's words: "Что за кнопка загрузки?".
- "используй скиллы": the builder uses the design skills (compound-v:design, apple-design, modern-web-guidance; dataviz for charts).

## My calls
1. Scope is **every screen**, not only the chat page. The screenshots at /tmp/claude-1000/s/034061615795/scratchpad/shots/ show the same rawness on the order, receipt, merge, analytics and new-order pages. "Весь дизайн" is read that way.
2. Defects found by me (screenshots in the folder above, `<size>-<page>.png`). Each one must be fixed:
   - **Chat** (`/chats/:id`):
     - Messages render as an `<ol>` with visible "1." numbers and an empty top area in the bubble.
     - The composer has a native file input ("Choose File / No file chosen"), a bare `<select>` for the language, and loose buttons ("Записати голос", "Голосом українською", "Перекласти", "Позначити прочитаним", "Стерти чат") scattered under and beside the card.
     - Target: the Chat design. Chat bubbles in/out with time; a sticky composer card. AI actions (Згенерувати / Тепліше / Коротше) as one chip row. Voice as a mic button; attach as an icon button with a styled hidden input; language as a styled segmented control or styled select. Secondary actions (mark read, hide, delete) in a header overflow menu.
     - Laptop/tablet: the chat list and the conversation side by side (TabletChats design).
   - **Order** (`/orders/:id`):
     - The action buttons (Записати передоплату, Змінити, Закрити, Скасувати, Об'єднати, Видалити) wrap into an uneven pile.
     - Target: the Order design. A hero card with photo, a status pill, then a clear primary action and secondary actions in one consistent row or menu. Delete is destructive and sits apart. The prepayment input is inline with its button.
   - **New order** (`/orders/new`):
     - The cake picker cards are cramped ("33,00 € /кг" wraps under the name) and have uneven heights.
     - The packaging chips wrap badly.
     - Native date and time pickers.
     - The live summary card sits under the form on phone. Target: the NewOrder design. On tablet/laptop the summary sits beside the form (TabletNewOrder).
   - **Receipt upload** (`/receipts/new`):
     - A native file input. Target: the Receipt design, with a large drop zone and camera/file choice, a preview of the chosen file, and the store and online switch as designed.
   - **Merge** (`/bakes/merge`):
     - Native checkboxes. Target: the Merge design, with selectable rows using a custom check and a selected state.
   - **Analytics**:
     - The legend text overlaps the colour swatches ("Виручка" and "Собівартість" written on the coloured bars).
     - The period line "2026-12 · без податків" is raw.
     - Target: the Analytics design. Use the dataviz skill rules: legend swatch beside the text, never under it.
   - **All pages:**
     - Native controls must be styled.
     - On phone, the fixed tab bar must not cover the last content. Add a bottom padding equal to the bar height plus the safe-area inset.
     - Spacing, radius, shadows and type scale follow DESIGN.md and the canvas.
     - Empty states look designed.
3. DESIGN.md stays the single source of tokens. Add a token there when one is needed.

## Non-goals
No change to routes, forms' field names, server behaviour or data. No new features.

## Acceptance (for the plan)
- Every page has a screenshot at 390, 820 and 1440 in the browser test, checked against the canvas reference. No native file input, checkbox, radio, select or date/time control is visible in its default browser look (an automated check: computed `appearance` is `none`, or the input is visually hidden behind a styled label).
- The existing 147 unit tests and 21 browser tests still pass. The no-dead-buttons test still passes.
- Keyboard focus is visible on every control, and every target is at least 44 px.

Identity: unchanged (Abelinha Feliz, logo, palette in DESIGN.md).
