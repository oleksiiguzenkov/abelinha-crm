# YouTube videos in a recipe

## Request (verbatim)

«Добавь к рецепту возможность добавить видео из Ютуба или несколько видео. Видео показываем тут же на всю ширину экрана»

The owner was then shown the decisions below and answered «делай».

## Intent and users

One owner account, mostly on an iPhone (installed Home Screen app), often while baking. A recipe can carry the YouTube videos
it is cooked from, and they play right there instead of in another app.

## Decided by the owner (shown and approved)

1. **Adding.** «Змінити рецепт» gets a «Відео» block: paste a link, «+ Додати відео» adds another field, «×» removes one.
   Accepted: ordinary YouTube links, `youtu.be`, Shorts, links with a time mark. Up to 10 videos per recipe (10 is allowed,
   11 is refused). Shown in the same order as in the form.
2. **Showing.** On the recipe page, right under the cake's photo and description. On a phone the video runs edge to edge of the
   screen, no side margins; on a computer it takes the full width of the page content (not one column of two). Several videos
   go one under another. Shorts are shown vertically.
3. **Playing.** Inside the CRM, on tap; never by itself. Under each one a link «Відкрити на YouTube», for videos whose author
   forbids embedding.
4. **Cooking page.** The same videos in its «Як готувати» block.
   Correction 2026-12-15: that page no longer exists (removed at the owner's request, 2026-12-12); Claude had proposed it from an
   old screenshot. Nothing is built for this item; whether order pages should show the videos is asked after the release.
5. **Errors.** A link that is not a YouTube video is refused with a clear message, and everything else typed is kept.
7. **Deleting** (added by the owner during the build: «Предусмотри также удаление видео»): «×» beside each link in «Змінити
   рецепт», then «Зберегти рецепт»; one, several or all. Nothing else in the recipe changes.
6. After it is built and checked, it is deployed to the live site (done by the main session, not by the builder).

## My calls (Claude's)

- Store the video id, the start second and whether it is a Short, not the pasted URL; build every URL from those. A link to a
  playlist, a channel or a search without a video id is refused. The same video twice in one recipe is kept once.
- Embed from `https://www.youtube-nocookie.com`. CSP gains only `frame-src` for that origin; `script-src` stays `'self'`
  (no YouTube API script). `Permissions-Policy` and the other headers stay as strict as now, except what fullscreen needs.
- The site sends `Referrer-Policy: same-origin`, and YouTube's player refuses to play without a referrer (error 153): the iframe
  needs its own `referrerpolicy` that sends the origin only. Verify against YouTube's current documentation.
- No request to YouTube or Google until the owner taps play is preferred (several embedded players are heavy on a phone), but
  it must not cost a second tap on iPhone. If both cannot be had, one tap to play wins; say which was chosen and why.
- `playsinline`, with full screen available from the player.
- A Short in a tall frame must not be taller than the visible screen on a computer; on a phone it may fill the width.
- No title is fetched from YouTube; the frame's accessible name is «Відео N: <cake name>».
- In the edit form each saved video shows as its link, so it can be recognised and changed.
- A recipe with no videos shows no empty block on either page.

## Data lifecycle

Created, changed, reordered by retyping and deleted in the recipe form, in the same transaction as the rest of the recipe. An archived
cake keeps its videos. A re-import of recipes (ChatGPT import, catalogue load) must not wipe them. Included in the ordinary
database backup. Existing recipes are untouched by the migration. A validation error saves nothing.

## Jurisdiction, data, deployment

Portugal, GDPR; interface in Ukrainian. No client data goes to YouTube: the referrer is the origin only, never the recipe URL. Add
YouTube (Google) to the operator guide where outside services are listed. One additive migration, safe on the live database.

## Security and forms

The existing recipe form and its session, CSRF and size rules. Host check is exact (`youtube.com.evil.example`, `javascript:`,
userinfo tricks and look-alike hosts are refused). The video id is validated by a strict pattern before it reaches markup.

## Edge cases

- Pasted text with spaces around it, `m.youtube.com`, `music.youtube.com`, `/live/`, `/embed/`, no scheme, extra parameters
  (`si`, `list`, `index`), time as `t=90`, `t=1m30s`, `start=90`.
- Empty video fields are ignored. Without JavaScript adding and removing rows still works, as ingredient rows do.
- Pull to refresh, unsaved-changes detection and the bottom bar of the installed app keep working with the new fields and
  with a playing video; full-width video causes no sideways scroll at 320 px.
- Offline: the page opens from the saved copy, with a plain message or the link in place of the video and no broken frame.
- Removing or adding videos must not touch ingredients, units or prices.

## Verification

Unit tests for the link parser and saving; browser tests on Chromium and the WebKit iPhone profile for adding, removing, errors, edge-to-edge
width, the cooking page and headers. Tests must not depend on YouTube being reachable (intercept it). Playing on a real iPhone cannot
be proved here: say so.

## Out of scope

Other video sites, uploading own video files, videos on order or client pages, titles or search through YouTube, drag-and-drop order.

## Left to the builder

Table or column layout, file layout, exact look within `DESIGN.md`.

Parallel: no
