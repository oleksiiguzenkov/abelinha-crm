# Plan: YouTube videos in a recipe

Goal: a recipe carries up to 10 YouTube videos, added in its form and played on the recipe page, edge to edge on a phone.
Spec: docs/compound-v/specs/2026-12-15-recipe-videos.md · Stack: Node 22, TypeScript, Fastify 5, better-sqlite3, server-rendered HTML + `public/app.js` · Start: `npm run dev` (fakes: `scripts/e2e-server.sh`)

## Research

| DR# | Requirement (observable, testable) | Source | Acceptance row |
|---|---|---|---|
| DR1 | The player request carries an HTTP Referer, or YouTube blocks playback with error 153; recommended policy `strict-origin-when-cross-origin` | https://developers.google.com/youtube/terms/required-minimum-functionality , https://support.google.com/youtube/answer/171780 | A13 |
| DR2 | Player viewport at least 200 × 200 px; nothing is drawn over the player; no more than one player autoplays | https://developers.google.com/youtube/terms/required-minimum-functionality | A9, A11, A12 |
| DR3 | `playsinline=1` plays inside the page on iOS, `start` is whole seconds, the fullscreen button is on by default, `autoplay` defaults to 0 | https://developers.google.com/youtube/player_parameters | A12 |
| DR4 | Privacy-enhanced mode is the `www.youtube-nocookie.com` embed host: views do not personalise YouTube or ads | https://support.google.com/youtube/answer/171780 | A13, A21 |
| DR5 | Each iframe has a `title` describing its content | https://www.w3.org/WAI/WCAG22/Techniques/html/H64.html | A12 |
| DR6 | One tap on iPhone: iOS Safari blocks audible playback when the YouTube iframe is created after a tap | https://github.com/paulirish/lite-youtube-embed/blob/main/readme.md | A12 |

**One tap or no early request (spec asks to choose).** Both cannot be had (DR6: a picture that creates the player on tap needs a second tap on iPhone). Chosen: the real player with `loading="lazy"`: one tap. Cost: YouTube is contacted when the video comes near the screen, before play. Written in the operator guide.

**Open**
- **The cooking page does not exist.** Decision 4 wants the videos in the «Як готувати» block of the cooking page. The owner had that page removed on 2026-12-12 (migration 13, `src/db/migrations.ts:234`; `tests/cooking.test.ts:103` asserts 404), and no «Як готувати» exists in the code. What she cooks from now is «Інгредієнти на <вага>» on the order and merged-cake pages, and the spec puts videos on order pages out of scope. Safe default: nothing is added there and the page is not resurrected. `videoBlock()` is shared, so adding it to the order page is one line once the owner says so.
- Playback on a real iPhone and with a video whose author forbids embedding cannot be proved here.

Libraries: none added.

## Constraints

**Rules map**
- Form checks and messages: `src/web/routes/catalog.ts:215-263` (`DomainError` with a field → `fieldErrors` → the form with every value kept). Videos are checked there before the first write.
- Recipe write path: `saveRecipe()` `src/domain/catalog.ts:71`, one transaction, the only writer. Videos are written inside it. `videos: undefined` keeps the stored ones.
- The form's product, cake and recipe writes are separate transactions today (`catalog.ts:257-261`); they become one, so a failure saves nothing.
- `recipePage()` `catalog.ts:112` renders both the page and the form; no-JS row edits re-render without saving (`:195-214`).
- Unsaved-changes rule: `changed()` `public/app.js:1031` compares all controls; added or removed ones count.

**Operations map**
- Save recipe: replaces the videos by the submitted list. A request with no `video` key (a form opened before the deploy) keeps them.
- ChatGPT import `src/domain/importChatgpt.ts:46` and demo `src/demo.ts:42` call `saveRecipe` without videos: kept. Catalogue seed `catalog.ts:18` writes cakes only.
- Archive / restore cake `catalog.ts:57`: kept. Delete cake `catalog.ts:61`: cascade from `recipes`.
- Backup `src/jobs/maintenance.ts` copies the whole database: included. Order snapshot and pricing read `recipe_items` only: untouched. Erase and export concern clients: no link.
- Service worker `public/sw.js:50` ignores other origins and keeps the page HTML, so an offline copy holds the player markup: app.js replaces it.

**Guards map** (no new route): the same POST `/recipes/:id` with session, CSRF (`src/web/app.ts` onRequest), 256 KB form limit, `no-store`. CSP at `src/web/security.ts:62` gains `frame-src https://www.youtube-nocookie.com` only. `Permissions-Policy` stays: fullscreen is allowed to `self` by default and delegated by the iframe's `allow`.

Multi-step flow: none (one form, one POST).

## Acceptance

| # | Behaviour (observable) | Check | Source |
|---|---|---|---|
| A1 | Ordinary, `m.`, `music.`, `youtu.be`, Shorts, `/live/`, `/embed/`, no-scheme links, spaces around and extra parameters give the right id and Short flag | test: `video_links_accepted` | spec 1, edges |
| A2 | `t=90`, `t=90s`, `t=1m30s`, `t=1h2m3s`, `start=90` and `#t=90` give the start second; a nonsense time is ignored | test: `video_start_times` | spec edges |
| A3 | Refused: other and look-alike hosts, `youtube.com.evil.example`, userinfo, a port, `javascript:`, other schemes, playlist, channel, search, `/embed/videoseries`, `/embed/live_stream`, ids of 10 and 12 characters, text over 2000 characters | test: `video_links_refused` | spec Security |
| A4 | 9 and 10 different videos save, 11 is refused with 400 and nothing is saved | test: `video_limit_ten` | spec 1, R2 |
| A5 | The same video twice is kept once, at its first place; 11 fields with one repeat are 10 videos; empty fields are ignored | test: `video_repeats_and_empties` | spec calls |
| A6 | A wrong link: 400, message at its own field and in the summary, every typed value kept, and cake, recipe, products and videos unchanged in the database | test: `video_error_saves_nothing`; live: `recipe-videos.spec.ts › wrong link keeps what was typed` | spec 5 |
| A7 | Saving stores the order of the form; the edit form shows each as its link; saving it untouched changes nothing; changing, reordering and removing all work | test: `video_save_edit_remove` | spec 1, D1 |
| A8 | Videos survive: a POST without video fields, the ChatGPT import, archiving; a deleted cake takes its own only; another cake with the same video keeps it | test: `video_lifecycle` | spec lifecycle |
| A9 | On a phone (320, 390 px) the player's left edge is 0 and its width is the screen's; no sideways scroll; it sits right under the photo card | live: `recipe-videos.spec.ts › edge to edge on a phone`, `recipe-videos-iphone.spec.ts › add and save, edge to edge` | spec 2 |
| A10 | At 1280 px the player has the full width of the page content, under the photo, several one under another in form order | live: `recipe-videos.spec.ts › full content width on a computer` | spec 2 |
| A11 | A Short is 9:16; on a computer it is not taller than the window, on a phone it fills the width | live: `recipe-videos.spec.ts › full content width on a computer`, `› edge to edge on a phone` | spec calls |
| A12 | The player: nocookie host, `playsinline=1`, start second, no `autoplay`, fullscreen available inside the frame, name «Відео N: <торт>», `loading=lazy`, and a link «Відкрити на YouTube» under each | test: `video_markup`; live: `recipe-videos.spec.ts › player request and rights` | spec 3 |
| A13 | The request to YouTube carries the site's origin only as referrer, never the recipe address; CSP allows frames only from the nocookie origin and `script-src` stays `'self'`; other headers unchanged | live: `recipe-videos.spec.ts › player request and rights`; test: `video_headers` | spec calls |
| A14 | No videos: no block on the page and the layout is as before | test: `video_markup` | spec calls |
| A15 | Form: «+ Додати відео» adds a focused field, «×» removes one and names renumber; at 10 fields no eleventh is added and the reason is shown | live: `recipe-videos.spec.ts › add, remove and save`, `recipe-videos-iphone.spec.ts › add and save, edge to edge` | spec 1 |
| A16 | Without JavaScript adding and removing work, keep every value and save nothing | test: `video_rows_without_js`; live: `recipe-videos.spec.ts › works without JS` | spec edges |
| A17 | Pull to refresh keeps the form when a video field was added, changed or removed, and reloads a recipe page with a video | live: `recipe-videos-iphone.spec.ts › pull to refresh` | spec edges |
| A18 | Opened offline: a plain message and the link, no frame; back online the player returns; a player already loaded is left alone when the connection drops | live: `recipe-videos.spec.ts › offline` | spec edges |
| A19 | Changing only videos leaves ingredients, product units and prices as they were | test: `video_save_edit_remove` | spec edges |
| A20 | The migration from version 21 keeps recipes as they were and adds an empty table; the table refuses a bad id; videos are in a restored backup | test: `video_migration_and_backup` | spec lifecycle |
| A21 | The operator guide names YouTube (Google), what it receives and when, and how to add videos | test: `operator_guide_names_youtube` | spec jurisdiction |
| A22 | A video field cannot put markup into the page | test: `video_error_saves_nothing` | S8 |
| A23 | The removed cooking page stays removed | test: `cooking_page_removed` (existing) | Open |

## Checklists

- R1 applies → A1–A18. R2 applies → A4 (`≤ 10`), A3 (11-character id at −1/+1). R3 applies → A8, A19 (one write path). R4 applies → 2000 characters per link is the builder's cap, A3. R5 applies → A21, A12.
- D1 applies → A7, A8. D2 n.a. — a video has no states. D3 applies → the save replaces the list, so a double submit gives the same list, A7. D4 applies → A1, A5 (the id is the identity). D5 n.a. — no times of day.
- V1 applies → no client data; the owner's device contacts Google, A21. V2 n.a. — nothing personal stored. V3 applies → A13.
- S1 n.a. — no configuration. S2 applies → same session guard, no new route, A13 (`video_headers`). S3 n.a. — sessions untouched. S4 applies → row edits are POST and save nothing, A16. S5 applies → A7 saves from a real browser, A15. S6 n.a. — signed-in owner only. S7 applies → A3, A6. S8 applies → A22.
- U1 applies → A14, A18. U2 applies → A6. U3 applies → A9, A12, A15. U4 applies → A18 (the message is true), A5.

## Tasks

**T1. Links and storage.** Create `src/domain/videos.ts` (`parseVideo`, `parseVideos`, `watchUrl`, `embedUrl`, `loadVideos`, `MAX_VIDEOS = 10`); migration 22 `recipe_videos(cake_id, position, video_id, start_s, is_short)` in `src/db/migrations.ts`; `RecipeInput.videos?` in `src/domain/catalog.ts`. Tests in `tests/videos.test.ts`. Rows A1–A5, A8, A19, A20.

**T2. Form and page.** `src/web/ui.ts` (`videoBlock()`), `src/web/routes/catalog.ts` (form block, no-JS `addvideo` / `rmvideo`, page layout), `src/web/security.ts`, `public/app.js` (rows, offline), `public/app.css`. Tests in `tests/videos.test.ts`. Rows A6, A7, A12–A16, A18, A22.

**T3. Browser tests, look, guide.** `e2e/recipe-videos.spec.ts`, `e2e/recipe-videos-iphone.spec.ts` (YouTube is intercepted), screenshots into `test-results/design/`, `DESIGN.md`, `OPERATOR.md`. Rows A6, A9–A18, A21. Done when `live_cmd` passes and `git status` shows no test output.

## Task → model

| Task | Model | Why |
|---|---|---|
| T1–T3 | opus (this builder, in one context) | small, overlapping files, layout and link-safety decisions |

```compound-v-plan
{"test_cmd": "bash scripts/n22.sh npm test",
 "live_cmd": "bash scripts/n22.sh npm run e2e",
 "setup_cmd": "bash scripts/n22.sh npm ci",
 "is_web": true,
 "change_set": ["src/domain/videos.ts", "src/domain/catalog.ts", "src/db/migrations.ts", "src/web/ui.ts", "src/web/security.ts", "src/web/routes/catalog.ts",
                "public/app.js", "public/app.css", "tests/**", "e2e/**", "DESIGN.md", "OPERATOR.md"],
 "timeout_s": 1800,
 "budget_usd": 7}
```
