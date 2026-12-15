# PWA on iPhone: splash, icon badge, pull to refresh, install hint

**Goal:** the CRM opened from the iPhone Home Screen feels like an app: branded splash, unread-chat number on the icon, pull to refresh, and a one-time install hint.
**Spec:** docs/compound-v/specs/2026-12-15-pwa-iphone.md
**Stack:** Node 22, Fastify 5, TypeScript, server-rendered HTML, plain `public/app.js`, better-sqlite3, Playwright 1.66. No new dependency.
**Started by:** `bash scripts/n22.sh npm start`; tests start it through `scripts/e2e-server.sh`.

## Research

Four searches run 2026-12-15; pages opened are cited.

| DR# | Requirement (observable, testable) | Source | Acceptance row |
|---|---|---|---|
| DR1 | A launch image is a `<link rel="apple-touch-startup-image">`, and the page must be standalone-capable (`apple-mobile-web-app-capable`) | https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/SafariWebContent/ConfiguringWebApplications/ConfiguringWebApplications.html | A1, A2 |
| DR2 | Every current iPhone screen size has an image whose pixels equal points × scale | https://useyourloaf.com/blog/iphone-17-screen-sizes/ (points) and https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications (iPhone 18 Pro / Pro Max share the 17 sizes; iPhone Duo 1398×2034 and 2007×2853) | A3 |
| DR3 | The badge API exists only in an installed web app, shows only with notification permission, and works in the worker: feature-detect, swallow refusals | https://webkit.org/blog/14112/badging-for-home-screen-web-apps/ | A7, A8, A12 |
| DR4 | Each push still shows a visible notification; a badge alone is not enough | same WebKit page | A7, A8 |
| DR5 | A path-based gesture has a single-tap alternative (WCAG 2.5.1 A) | https://www.w3.org/WAI/WCAG22/Understanding/pointer-gestures.html | A28 |
| DR6 | The steps use Apple's Ukrainian labels: «Поширити», «Меню сторінки», «На Початковий екран», «Відкрити як вебпрограму», «Додати» | https://support.apple.com/uk-ua/guide/iphone/iphea86e5236/ios | A29, A32 |

**Open (safe default taken):**
- iPhone Duo's scale is not on Apple's page; 3 is assumed because its pixels divide evenly by 3 (466×678, 669×951 points). If wrong, that phone shows the plain background.
- Privacy of the dismissal flag: no source could be read. It holds no identifier (`1`), is set only by the owner's own tap and is never read by the server.
- Whether the owner's phone has notifications allowed: without it iOS shows no badge. Told in the operator guide.

No library changes.

## Constraints

**Rules map**
- The unread-chat number: `src/web/views/common.ts:23` (`unread > 0 AND hidden = 0 AND erased = 0`). It moves to `src/domain/unread.ts` so the worker can call it; `counts()`, the push payload and the new endpoint all use it.
- Who may read: the global `onRequest` hook, `src/web/app.ts:84-102` (session, `no-store`, CSRF, headers). The new GET goes through it and stays out of `PUBLIC_ROUTES` (`app.ts:52`).
- Push text and drop rules: `src/jobs/push.ts:18-36`. Only the value of `badge` changes.
- CSP `script-src 'self'`: `src/web/security.ts:62`. No inline script.
- `?t=` drives toasts: `src/web/views/common.ts:37`.

**Operations map** (what moves the number, and what each must do)
- message arrives, `src/domain/sync.ts:82`: payload carries the new count.
- chat opened, `POST /chats/:id/read` (`routes/chats.ts:166`, called from `app.js:142`): the badge syncs after that POST settles, not before.
- reply sent, `src/domain/outbox.ts:49`: next sync.
- chat hidden or shown, `sync.ts:109`; erased, `privacy.ts:23`: count excludes them, next sync.
- login, logout, revoke, expiry: `routes/core.ts:65-89`; the login page clears the badge. Logout's `Clear-Site-Data: "storage"` (`core.ts:87`) also deletes localStorage, so the dismissal flag needs a second home (a cookie the header does not touch).
- offline copy of a page, `public/sw.js:57-60`: carries an old number, so a page never uses its rendered number for the icon.
- the chat's own reload, `app.js:22-41`: waits while a pull is in progress.

**Flow pull → release → reload:** between release and reload the owner can type, open a dialog or lose the network. All guards run at release and again right before the reload.

**Guards map** (nearest sibling `GET /chats/stamp`, `routes/chats.ts:51`): session, `no-store`, security headers, 405 on other methods; same set for `GET /chats/unread`.

**Branches:** installed / browser; iPhone / other; signed in / login page; page from GET / page answered to a POST (`location.reload()` would send the form again: drafts, form errors); JS on / off; motion reduced.

**What existing users could lose:** typed text, a voice recording, a form being sent, offline copies. Rows A18–A25 guard them. `cochange` for `app.js`: `app.css`, `routes/core.ts`, `routes/chats.ts`, `routes/orders.ts`, `tests/web.test.ts`.

**Deviations from the spec's calls:** the dismissal flag is also mirrored in a cookie (reason above). `tests/push.test.ts:24` asserted the old meaning of `badge` (unread notifications = 1); the spec changes that meaning, so the expected value becomes 0 and a new test covers the new meaning.

## Acceptance

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| A1 | The main shell and the login page carry the identical PWA head: viewport with `viewport-fit=cover`, capable, title, manifest, icons, splash links | test: `pwa_head_same_on_shell_and_login` | spec 1, DR1 |
| A2 | Each splash link has a portrait media query with width, height and pixel ratio, and its file is served without a session | test: `splash_links_served_without_session` | DR1 |
| A3 | Each splash PNG's pixels equal points × scale, for all sizes in DR2 | test: `splash_files_match_sizes` | DR2 |
| A4 | A splash image is cream `#FBF6EC` at the corners with the logo in the middle | live: `pwa.spec.ts › splash art` | spec 1 |
| A5 | Splash images are neither precached nor kept by the service worker | test: `sw_ignores_splash` | spec 1 |
| A6 | The push payload's `badge` is the number of chats with unread messages: hidden, erased and read chats and unread notifications do not count; several messages in one chat count once | test: `push_badge_counts_unread_chats` | spec 2 |
| A7 | On push the worker shows the notification and sets the badge to the payload's number; 0 clears it | test: `sw_push_sets_badge` | spec 2, DR3, DR4 |
| A8 | Badge API missing, refusing or throwing, or a payload without a valid number: the notification still shows, and nothing is thrown | test: `sw_badge_failure_never_blocks_notification` | spec 2, DR3 |
| A9 | `GET /chats/unread` returns the same number as the «Чати» badge, `no-store`; without a session it redirects to login and shows no number; POST is 405 | test: `unread_endpoint_guarded` | spec Security |
| A10 | Every page load sets the icon to the current number, and at 0 clears it | live: `pwa.spec.ts › badge follows unread chats` | spec 2 |
| A11 | Opening an unread chat lowers the icon number after the chat is marked read; «Чати» shows the same number | live: `pwa.spec.ts › badge follows unread chats` | spec 2 |
| A12 | A refusing badge API leaves no page error or console error | live: `pwa.spec.ts › badge refusal is silent` | spec edge, DR3 |
| A13 | Returning to the app corrects a number changed elsewhere, without a reload | live: `pwa.spec.ts › badge syncs on return` | spec edge |
| A14 | A page opened from the offline cache does not touch the badge | live: `pwa.spec.ts › offline page leaves the badge alone` | spec 2 |
| A15 | After logout, and on a page whose session has ended, the badge is cleared | live: `pwa.spec.ts › logout and expiry clear the badge` | spec 2 |
| A16 | In the installed app, a pull at the top past the threshold reloads the page; progress is visible and announced | live: `pwa.spec.ts › pull reloads` (real touch), `pwa-iphone.spec.ts › pull reloads` | spec 3 |
| A17 | Threshold is ≥ 120 px of finger travel: 119 does not reload, 120 and 121 do | live: `pwa.spec.ts › pull threshold` | R2 |
| A18 | Not installed: no indicator and no reload | live: `pwa.spec.ts › pull is off in a browser tab` | spec 3 |
| A19 | No reload when the page is scrolled, the move is sideways or upward first, two fingers are used, the finger returns, or the touch is cancelled | live: `pwa.spec.ts › pull ignores other gestures` | spec 3 |
| A20 | No reload when the pull starts in a scrollable inner area, a horizontal row, a form control, or while a dialog or menu is open | live: `pwa.spec.ts › pull excluded areas` | spec 3 |
| A21 | Typed composer text or a changed field: no reload, text kept, the reason is shown; undoing the change allows the reload | live: `pwa.spec.ts › pull keeps unsaved text`, `pwa-iphone.spec.ts › pull keeps unsaved text` | spec 3 |
| A22 | An untouched recipe form (whose fields app.js builds) counts as unchanged; an added ingredient row counts as changed | live: `pwa.spec.ts › pull on the recipe form` | spec 3 |
| A23 | A page that answers a POST (form error, draft) is not reloaded and the form is not sent again | live: `pwa.spec.ts › pull never resends a form`; test: `posted_pages_are_marked` | spec 3 |
| A24 | While a form or a request is being sent: no reload, reason shown | live: `pwa.spec.ts › pull waits for a form on its way` | spec 3 |
| A25 | Offline, or the server not answering: no reload, reason shown, page kept | live: `pwa.spec.ts › pull offline` | spec 3 |
| A26 | A chat's own reload does not happen in the middle of a pull | live: `pwa.spec.ts › chat reload waits for the pull` | spec edge |
| A27 | Reduced motion: the indicator neither slides nor spins | live: `pwa.spec.ts › pull with reduced motion` | spec 3 |
| A28 | The same refresh is available by a tap: the current tab-bar item reloads the page | live: `pwa.spec.ts › tab bar tap reloads` | DR5 |
| A29 | On an iPhone browser «Сьогодні» shows a compact install card, at most 160 px high at 390 px; «Як встановити» opens the three steps in Apple's words; open steps do not stop pull to refresh | live: `pwa-iphone.spec.ts › install hint`, `pwa.spec.ts › install hint`, `› open install steps do not stop a pull` | spec 4, DR6 |
| A30 | Closing the card hides it for good: after a reload, and after logout and a new login | live: `pwa.spec.ts › install hint` | spec 4 |
| A31 | No card on desktop, Android, in the installed app, or without JavaScript; with localStorage refused the card still closes | live: `pwa.spec.ts › install hint stays away`, `› install hint without storage` | spec 4, edge |
| A32 | «Ще → Налаштування» always has the same steps beside the push button, also without JavaScript | test: `install_steps_shared`; live: `pwa.spec.ts › install hint stays away` | spec 4 |
| A33 | No sideways scroll at 320 px with the card; the close button is at least 44 px | live: `pwa.spec.ts › pwa screens` | U3 |
| A34 | Logout still wipes the offline pages; the older offline, cache and push checks pass | live: `cache.spec.ts`, `offline.spec.ts`; test: `expired_subscription_removed` | spec Security |
| A35 | The operator guide says how to install, what the number means and how to check on the phone | test: `operator_guide_covers_iphone_app` | spec Operations |

## Checklists

- R1 applies → A1–A35. R2 applies → A17 (the only number rule; `≥ 120` CSS px). R3 applies → A6, A9, A34 (one counting function). R4 applies → no limit added beyond the spec; A21–A25 are its guards. R5 applies → A28 (accessibility); privacy notice n.a. — no new personal data.
- D1 n.a. — no new entity. D2 applies → A16–A25 (pull states). D3 applies → A23, A24 (no form sent twice). D4 applies → A6 (counted by chat id; two chats with the same title count as two). D5 n.a. — no times.
- V1 applies → the only new stored value is the dismissal flag `1` (device, 400 days), A30. V2 n.a. — nothing personal stored; an erased chat leaves the count, A6. V3 applies → A9 (`no-store`, number only).
- S1 n.a. — no configuration or secret. S2 applies → A9. S3 applies → A15, A34. S4 applies → A9 (GET only reads, POST 405). S5 n.a. — no state-changing request added. S6 n.a. — no login, create or lookup. S7 n.a. — the endpoint takes no input; payload numbers are validated, A8. S8 applies → steps are static text through `html`, A32.
- U1 applies → A25, A15. U2 n.a. — no new form. U3 applies → A27, A28, A33. U4 applies → A11 (icon equals «Чати»), A21–A25 (the reason shown is the true one).

## Tasks

**T1. Shared head and splash.** Create `src/web/pwa.ts` (`SPLASH`, `pwaHead()`), `scripts/splash.ts` (Playwright, already a dev dependency), `public/splash/*.png`; modify `src/web/ui.ts`, `src/web/routes/core.ts`, `public/app.css` (login safe area), `public/sw.js`. Tests in `tests/pwa.test.ts`. Rows A1–A5. Done when `npm test` passes.

**T2. Badge.** Create `src/domain/unread.ts`; modify `src/web/views/common.ts`, `src/jobs/push.ts`, `src/web/routes/chats.ts`, `public/sw.js`, `public/app.js`, `tests/push.test.ts`. Worker tests run the real `sw.js` in `node:vm`. Rows A6–A15, A34.

**T3. Pull to refresh.** Modify `public/app.js`, `public/app.css`, `src/web/app.ts` (`sendHtml` marks answers to a POST). Rows A16–A28.

**T4. Install hint.** Modify `src/web/ui.ts` (`installSteps()`), `src/web/routes/orders.ts`, `src/web/routes/core.ts`, `public/app.js`, `public/app.css`. Rows A29–A33.

**T5. Browser tests, look, guide.** Create `e2e/pwa.spec.ts`, `e2e/pwa-iphone.spec.ts` (WebKit config); `package.json` script `e2e` runs both configs; `DESIGN.md` components; `OPERATOR.md` iPhone line and phone check list. Screenshots go to `test-results/design/`. Rows A4, A10–A33, A35. Done when `live_cmd` passes and `git status` shows no test output.

## Task → model

| Task | Model | Why |
|---|---|---|
| T1–T5 | opus (this builder, in one context) | gesture guards and badge ordering hold decisions; files overlap |

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npm run e2e",
 "setup_cmd": "bash scripts/n22.sh npm ci",
 "is_web": true,
 "change_set": ["src/web/**", "src/domain/unread.ts", "src/jobs/push.ts", "public/app.js", "public/app.css", "public/sw.js", "public/splash/**",
                "scripts/splash.ts", "tests/**", "e2e/**", "package.json", "playwright.iphone.config.ts", "DESIGN.md", "OPERATOR.md"],
 "timeout_s": 1800,
 "budget_usd": 7}
```
