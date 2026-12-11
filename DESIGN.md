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
---

## Overview

Abelinha CRM is the private back office of Abelinha Feliz, a home bakery of Ukrainian cakes in Setúbal. It takes its look from abelinhafeliz.pt and the approved canvas in `docs/compound-v/design/`: warm cream paper, cocoa ink, honey accents, a serif for names of cakes and a friendly sans for everything else. It is a tool used on an iPhone between batches, so the day's work comes first and every screen has one obvious action. The canvas wins on look and copy; the spec wins on behaviour.

## Colors

Cream is the page, the warm white card sits on it with a thin sand line. Cocoa is all text; muted cocoa (#76625A) is secondary text and passes AA on cream and card. Honey marks the primary action and the AI's suggestions; the dark cocoa AI panel holds what the assistant found. Berry is for money not received, errors and danger; sage for done and paid. Channel colours appear as a dot or a left line and are always accompanied by the channel name written in the darker "ink" shade (Telegram, WhatsApp, Instagram), because Instagram magenta and berry are close for colour-blind readers. Charts: cost #9A4A2A, profit #D99412.

## Typography

Lora 600 for page titles (26 px), cake names and big numbers; Manrope for UI and body (16 px body, 13 px secondary, 13 px uppercase 800 section labels with 0.06em tracking). Numbers that line up use tabular figures. Fonts are self-hosted from `public/fonts` (no third-party font requests).

## Layout

Phone (390 px): one column, 20 px side padding, a five-item bottom tab bar (Сьогодні, Чати, Замовлення, Закупівлі, Ще) and a honey floating "+" for a manual order. Tablet (≥ 900 px): a 92 px left rail replaces the tab bar, screens split into two or three columns (chat list | conversation | AI and order). Laptop (1440 px): the same layout with wider columns, max content width 1320 px. No horizontal scroll at 320 px.

## Elevation & Depth

Flat cards with a 1 px sand line. Only popovers, the bell list, dialogs and the FAB carry a soft cocoa shadow (0 12px 28px rgba(46,30,26,.12)).

## Shapes

Cards 20 px radius, controls 14 px, chips fully rounded, the AI panel 22 px, photos of cakes 14 px.

## Components

All markup comes from `src/web/ui.ts`; pages never paste markup from each other.
- `page()` shell: head, top bar, tab bar / rail, banners, toasts (`src/web/ui.ts`).
- `button()` primary / secondary / danger / ghost; `fab()`.
- `card()`, `section()` with an uppercase label, `chip()` ok / warn / alert / neutral.
- `channelTag()` dot plus channel name; `cakeThumb()` photo with placeholder.
- `field()` label + input + inline error; `errorSummary()` focused on load; `moneyRow()` for price and cost lines.
- `orderCard()` for lists; `aiPanel()` for proposals; `stepper()` for weight ±.
- `dialogPage()` renders modals (new order, change, close, cancel) as a sheet on phone and a centred dialog on tablet.
- Charts are inline SVG from `src/web/charts.ts` (bars, stacked bars, scatter, heatmap) with a table beside every chart.

## Do's and Don'ts

- Do keep one primary (honey) button per screen.
- Do write money as `1 234,50 €` and dates in Ukrainian, Lisbon time.
- Do label every channel colour with its name.
- Don't use emoji as icons; icons are the 1.8 px stroke set from the canvas.
- Don't add gradients, glass or purple; don't put every element in a card.
- Don't let the AI send or change anything without a visible button press.
