# F051 + F047: Share a screenshot as a post, and curated home picks

Status: **shipped** (2026-12-23, db234b9). Size: **M** (two S items in one round: backend, frontend, desktop verification). Engine: none.

Two small platform items that share no files on the backend and only `api/` files on the frontend:
- **F051 (Part A):** your F015 screenshots become post images in one step. The composer gets `From screenshots` next to `Add images`, and the screenshot lightbox gets `Share as a post`, which opens your composer with the image already added (and the game attached). The server copies the stored screenshot into a pending F038 post image, so the rest of the post flow (alt text, posting, expiry, the pending cap) is unchanged.
- **F047 (Part B):** admins choose up to 4 games for the home page's **Featured** block, in order. Empty places fill with the top-rated games, as today. Admins manage picks on a new `/admin/home-picks` page and with a `Feature on home` toggle in an admin panel on game pages.

Size breakdown:
- **backend:**
  - Part A: one endpoint, `POST /api/post-images/from-screenshot` (JSON), in `routes/post_images.rs`, reusing `process_post_image`, the image slots, the refunds and the review-16 pending eviction. No migration.
  - Part B: migration `0043_f047.sql` (one table), a new module `routes/home.rs` with three endpoints (`GET /api/home/featured`, `GET`/`PUT /api/admin/home-picks`).
  - one plan test and one ignored cost test (`tests/f051.rs`, `tests/f051/cost.rs`) covering both parts.
- **frontend:**
  - Part A: screenshot tiles in `usePostImageUploads`, `ScreenshotPickerDialog` (new), the `From screenshots` composer button, `?screenshot=` on your Posts section, `Share as a post` in `ScreenshotLightbox`, a Help entry.
  - Part B: the home `Featured` block reads `GET /api/home/featured` (with a fallback for older servers) and shows `Staff pick` badges; `HomePicksPage` (new, `/admin/home-picks`); `HomePickPanel` (new) on game pages for admins; a `Home picks` link in the Moderation header.
- **desktop:** one verification test. No source changes.

Contracts: `docs/API.md` § F051 additions and § F047 additions; `docs/ARCHITECTURE.md` § F051 + F047 additions. `docs/GAME_FORMAT.md`: none.

Depends on: F005/F015 (screenshots and the user gallery), F038 (post images, pending uploads, the composer tiles), review 16 M1 (pending eviction), F030 (`?attach=`), F032 (the home Featured block), F029 (`validate_featured_ids`), F034 (`PageHeader`, breadcrumbs). All shipped.

**Migration: `0043_f047.sql`.** `0041` is F060's and `0042_f054.sql` is F054's. The next free number becomes `0044`.

**Why this round:** the standing direction is posts, pages and UI. F051 turns the F005 📷 button into a way to talk to followers (download, then upload, is the only path today), and F047 gives the platform a voice on the first screen everyone sees. Both are small, both are visible, and **neither touches the code F060 is changing** (games, rooms, the player, `routes/games.rs`, examples): Part A lives in `post_images.rs` and the composer, Part B in a new module and new pages. `GamePage.tsx` gets a one-line insertion in its sidebar only (see § 4 Sequencing).

**Not folded in:**
- **A notification for the creator when their game is picked** ("Your game is a staff pick"). It needs a notification kind and a setting; proposed as a follow-up (ROADMAP).
- **Scheduling picks** (start and end dates) and a pick history. Admins change picks by hand.
- **`Share as a post` from the screenshot tray** (right after capture). The tray posts to the game page first; the lightbox of the posted screenshot has the action. The tray's `Posted` toast keeps its `View` action.
- **Sharing someone else's screenshot.** Only the author can (§ 0.2). Others can link the game or the post.
- **F058** (post with a tag) and **F059** (follow tags): next rounds.

## 0. Decisions (read first)
Tests assert the texts, orders, ids and attributes below verbatim. `⋯` is U+22EF and `…` U+2026. Texts use the ASCII apostrophe `'`. New UI files are ASCII-only (build any other character with `String.fromCodePoint`). "A" is the author, "V" a viewer.

## Part A: F051 share a screenshot as a post

### 0.1 The server copies, then re-encodes (changed from the pitch)
- The pitch said "copy the stored file, no decode". That doesn't fit: screenshots are stored at up to 4,096 px per side with 480 px thumbnails, and post images must be at most 2,048 px with 960 px thumbnails (F038 § 0.2). So the server **reads the stored full-size screenshot file and runs it through `process_post_image`**, exactly as if it had been uploaded. The result is an ordinary pending post image (`PostImageUpload`) with a new id and its own files.
- Because it decodes, it uses the F005 **image slots** (503 when both are busy, token refunded) and the same 422/5xx charge rules as `POST /api/post-images`.
- **A copy, not a link.** The post image is independent of the screenshot: deleting the screenshot later (by its author, the game owner or an admin) doesn't touch the post, and deleting the post doesn't touch the screenshot. Nothing stores which screenshot an image came from.

### 0.2 Who can share which screenshot
- **Only the screenshot's author**, signed in.
- **Only screenshots whose game is published, or owned by the author** (the F015 profile gallery rule for the author's own view). So a creator can share shots of their own unpublished work in progress, and nobody can lift a shot of someone else's unpublished game out of hiding.
- Anything else (unknown id, someone else's screenshot, a game unpublished by someone else, a deleted game) → **404 `Screenshot not found`**. One message for all, so the endpoint can't probe for screenshots or games.
- **Blocks don't apply.** The image is the author's own picture and names nobody. (The optional game attachment, § 0.4, keeps its F042 check at post time.)

### 0.3 `POST /api/post-images/from-screenshot`
Body `{ "screenshotId": string }` (JSON). Checked in this order:
1. Auth → 401.
2. `Limit::PostImage` → 429 with `Retry-After` (the shared F038 bucket: 30 per hour, per user).
3. Body: not JSON or not an object → the JSON extractor's 400/422 as elsewhere; `screenshotId` missing, not a string, empty or longer than 100 characters → 422 `validation` `screenshotId is required`.
4. The screenshot (`SCREENSHOT_SHARE_SQL`, § 0.2) → 404 `not_found` `Screenshot not found`. The token stays spent (a 4xx, the F038 rule). Review 19 L1: the row's `bytes` over `SHARE_SCREENSHOT_MAX_BYTES` (16 MiB) → 422 `validation` `Screenshot is too large to share`, token kept, before the sweep, the slot and the read.
5. Up to 20 expired pending images (anyone's) are swept, as in F038. Never fails the request.
6. An image slot → 503 `unavailable` `The server is busy, try again in a few seconds` with `Retry-After: 5`; the token is refunded.
7. Read `{screenshotsDir}/{id}.{ext}`. A missing or unreadable file → 404 `Screenshot not found` (logged at `warn` with the id only); the token is **refunded** (the user did nothing wrong). The read stops at 16 MiB + 1 byte; a file over 16 MiB (a stale row) → the step 4 422, token kept.
8. `process_post_image(bytes)` off the runtime (`spawn_blocking`). A 422 keeps the token (can't happen for a stored screenshot, but the rule is the F038 one); a 5xx refunds it.
9. Write the files (`write_image_set` into `post_images_dir`) → 5xx refunded; then the review-16 `insert_evicting` transaction (the user's oldest pending images beyond the newest 7 are evicted; the new row is inserted) → 5xx refunded, files removed; evicted files removed after commit.
10. **201 `ScreenshotPostImage`**: the `PostImageUpload` fields plus:
    - `alt`: the screenshot's caption when it passes the F038 alt rules (`validate_alt(Some(caption))`), else `""`. The server doesn't store it: alt is set when the post is created (the client puts it in the tile, § 0.6).
    - `gameId`: the screenshot's game id **when that game is published now**, else `null` (an unpublished own game can't be attached, F030).

- Steps 5–9 are the F038 upload steps 5–10 with the decode input replaced. Refactor the shared tail (`slot → process → files → insert_evicting → evicted files`) into one private function used by both handlers, so the two can't drift.
- **Route:** `.route("/post-images/from-screenshot", post(post_images::share_screenshot))`, **before** `/post-images/{id}`. It has no multipart layer (the default JSON body limit applies). A `DELETE /api/post-images/from-screenshot` is a 405 (the static route wins); harmless.
- **No new rate-limit bucket.** Sharing a screenshot costs the same decode as an upload, so it shares `Limit::PostImage`.

### 0.4 The game attachment
- **Only from `Share as a post`** (the `?screenshot=` entry, § 0.7): when the response has a `gameId`, the composer has no attachment, and the URL has no `?attach=`, the composer attaches that game the way `?attach=game:{id}` does (it loads `GET /api/games/{id}`). If that load fails, nothing is attached and no message shows.
- **Not from the picker** (§ 0.5): someone writing a post who adds a screenshot keeps their attachment choice. They can attach the game with `Attach`.
- The post-time F042 check is unchanged: if the game's owner and the author have blocked each other, `POST /api/posts` answers 403 `You can't interact with this user`, the composer shows it, and `Remove` on the attachment fixes it.

### 0.5 The picker (`ScreenshotPickerDialog`, new, `components/ScreenshotPickerDialog.tsx`, ASCII-only)
**Opener:** a third button in the composer's tools row, after `Attach`: `button.pf-btn.pf-btn--ghost.pf-btn--sm[aria-haspopup=dialog]` with a decorative camera glyph (U+1F4F7 in `span[aria-hidden]`) and the text **`From screenshots`**. When the composer already has 4 tiles it is `aria-disabled="true"`, and pressing it shows the existing `POST_IMAGES_FULL_MESSAGE` (the `Add images` rule).

**Dialog markup** (`useModal`, DESIGN § 4.8; `.pf-modal.pf-modal--wide.pf-shot-picker`):
- `h2#pf-shot-picker-title` **`Add from your screenshots`**;
- `p.pf-muted.pf-small#pf-shot-picker-room[aria-live=polite]`: **`You can add 1 more image.`** / **`You can add {n} more images.`** (`n` = 4 − tiles − selected; `shotPickerRoomText(n)`), or **`No more images fit in this post.`** at 0;
- `ul.pf-shot-picker__grid[aria-label="Your screenshots"]` of `li` items, each one `button.pf-shot-picker__item[aria-pressed]` holding `img[alt=""]` (the screenshot's `thumbUrl`, `loading=lazy`) and `span.pf-shot-picker__label.pf-small` (the game title). Its accessible name (`aria-label`) is **`Screenshot of {game title}`**, plus **`: {caption}`** when there is a caption (`shotPickerItemLabel(s)`);
  - a screenshot already in the composer (same id as a tile's source) is `aria-disabled="true"` with a visible `span.pf-badge` **`Added`**;
  - when nothing more fits, unselected items are `aria-disabled="true"` (selected ones can still be unselected);
- the always-mounted `LoadMoreStatus`, then **`Load more`** (`button.pf-btn.pf-btn--sm`) while more pages exist;
- `.pf-modal__actions`: **`Cancel`** (ghost) and the primary **`Add 1 screenshot`** / **`Add {n} screenshots`** (`shotPickerAddLabel(n)`), `disabled` with 0 selected (text `Add screenshots`).

**Data:** `api.listUserScreenshots(me.username, { page, perPage: 24 })` (`SHOT_PICKER_PER_PAGE = 24`). This is exactly the set the server lets you share (§ 0.2): the F015 rule shows the author their own screenshots of published games and of their own games. `Load more` requests the next page and appends items whose id isn't listed yet. Items failing a shape check (string `id`, `thumbUrl`, and `game.title`) are dropped.

**States:**
- **Loading** (first page): `Spinner` with the label `Loading your screenshots`.
- **Empty:** `p.pf-muted` **`You haven't shared any screenshots yet. Press the camera button under a game while you play, then post the shot to the game page.`**
- **Error** (first page): `LoadError` **`Couldn't load your screenshots.`** with `Retry`. Load more failures: `LoadMoreStatus` `Couldn't load more: {message}` with `Retry`.

**Keyboard and focus:** the items are toggle buttons in DOM order (Tab moves between them; no grid arrow keys). Initial focus: the first enabled item, else `Cancel`. `Add` closes the dialog and focus returns to `From screenshots` (the opener). Cancel and Escape return focus there too.

**Selection order:** tiles are added in the order the items were selected.

### 0.6 Screenshot tiles in the composer (`usePostImageUploads`)
- `PostImageTile` gains `source: { kind: "file"; file: File } | { kind: "screenshot"; screenshotId: string; thumbUrl: string | null }`. The existing `file` field stays (a `File` for file tiles, `null` for screenshot tiles) so other readers keep compiling; new code reads `source`.
- `PostImageUploads` gains **`addScreenshots(items: { id: string; thumbUrl: string | null }[]): string | null`**: the `add` rules (room, `POST_IMAGES_FULL_MESSAGE` for the ones that don't fit), queued in order.
- **The queue** treats both kinds the same, one at a time in order. A screenshot tile calls `api.postImageFromScreenshot(screenshotId)` instead of `uploadPostImage`. It has no progress: its `uploading` state reads **`Adding…`** (no percent, no progress bar).
- **Ready:** as for files (pending ids in `postPending.ts`, `heldIds`, the heartbeat, pagehide, keepalive deletes, eviction). If the tile's `alt` is still `""`, it becomes the response's `alt`, so the caption is the default description (`ALT` badge, `Edit description`).
- **Preview:** a screenshot tile shows `api.url(source.thumbUrl)` until ready, then the upload's `thumbUrl`. With no `thumbUrl` (the `?screenshot=` entry) it shows no image until ready.
- **Failed:** the error and `Retry` as for files (`Retry` calls the endpoint again). **Expire** (`Image {k} is no longer available`) works the same: the tile goes back to failed with `Retry`.
- **Pagehide and restore:** restored tiles re-run their source (a screenshot tile calls the endpoint again).
- **Drafts:** unchanged. Images, including screenshot tiles, are never kept in drafts.

### 0.7 `Share as a post` (`ScreenshotLightbox`) and `?screenshot=`
- **The action:** in the lightbox's action row, after `View on game page` and before `Open image`, a router `Link` `a.pf-btn.pf-btn--sm` **`Share as a post`**, shown only when the viewer is signed in and is the screenshot's author (`user.id === s.author.id`). It goes to **`/u/{me}/posts?screenshot={id}`** (`postShareScreenshotPath(username, id)`). The navigation closes the lightbox (it unmounts with the page; on your own profile's Screenshots section it moves to the Posts section).
- **`?screenshot=`** (`parseScreenshotParam(v)`: a non-empty string of at most 100 characters, else null) is read by `ProfilePostsTab` on your own profile only and passed to `PostComposer` as `initialScreenshot`.
- **The composer, once the signed-in user is known** (the draft rule's wait):
  1. if 4 tiles are already there (a restored session can't have tiles, so only in theory): `POST_IMAGES_FULL_MESSAGE`; else `addScreenshots([{ id, thumbUrl: null }])`;
  2. remove `screenshot` from the URL (`setParams(..., { replace: true })`), so a reload or Back doesn't add it twice;
  3. focus the textarea and scroll the form into view (the `?attach=` rule);
  4. when the tile is ready, apply § 0.4 (attach the game).
- `?attach=` and `?screenshot=` can be combined; `?attach=` wins over § 0.4.
- A failed `?screenshot=` tile shows its error (`Screenshot not found`) with `Retry` and `Remove image 1`, like any tile.

### 0.8 Help (`pages/HelpPage.tsx`, topic `screenshots`)
A second entry after `How do I take a screenshot?`, from constants in `screenshotShare.ts`:
- **`Can I share a screenshot in a post?`** `Yes. Open one of your screenshots and choose Share as a post, or choose From screenshots in the post composer. Its caption becomes the image description, which you can change before posting. The post gets a copy: deleting the screenshot later doesn't change the post.`

### 0.9 Privacy (Part A)
- Only the author's own visible screenshots can be shared. The image is re-encoded again (no metadata, like every post image).
- A shared screenshot is as public as its post. A screenshot of the author's own unpublished game becomes public through the post: that is the author's choice, and the game itself stays unpublished (an unpublished game can't be attached).

## Part B: F047 curated home picks

### 0.10 What a pick is
- An admin-chosen game, in one of **4 ordered places** (positions 0–3). Picks are global: every visitor sees the same block.
- Stored in `home_picks` (one row per game, `UNIQUE (position)`), with who picked it and when. A pick keeps its `pickedAt` and `pickedBy` when the list is reordered.
- **Deleting a game removes its pick** (cascade). Deleting the admin who picked it keeps the pick, with `pickedBy: null`.
- **Unpublishing hides a pick** (not removed): it disappears from the home page at once and comes back if the game is republished. The admin list shows it as hidden.

### 0.11 The home block (`GET /api/home/featured`)
- **Public**, no rate limit, the same for every viewer (no block filtering, like `GET /api/games`, today's source).
- **Items, at most 4:**
  1. the picks whose game is **published now**, in position order, `source: "pick"`;
  2. then the top-rated published games (the `sort=top` order: `rating_score` desc, `rating_count` desc, `created_at` desc, `id`), skipping games already listed, `source: "topRated"`, until there are 4 items or no games are left.
- With no picks the response equals today's block (`GET /api/games?sort=top&perPage=4`), item for item.
- An empty platform → `{ items: [] }` (the client hides the block, as today).

### 0.12 The admin endpoints
- **`GET /api/admin/home-picks`** (admin): every saved pick in position order, **unpublished ones included** with `visible: false`, each with its `GameSummary`, `position`, `pickedAt` and `pickedBy`.
- **`PUT /api/admin/home-picks`** (admin), body `{ gameIds: string[] }` in display order, checked in this order (the first failure wins; nothing is written on any error):

  | Check | Status, code, message |
  |---|---|
  | signed out | 401 `unauthorized` |
  | not an admin | 403 `forbidden` `Administrator access required` |
  | body isn't an object with a `gameIds` array of strings | 422 `validation` (the JSON extractor's message) |
  | more than 4 items | 422 `validation` `gameIds must have at most 4 items` |
  | an id equal to an earlier one (`{i}` = the later index, 0-based) | 422 `validation` `gameIds[{i}] is a duplicate` |
  | an id that isn't a published game **and isn't already a saved pick of an existing game**, in order | 422 `validation` `gameIds[{i}] is not a published game` |

  - The count and duplicate checks are `users::validate_featured_ids` (the F029 messages, reused as is).
  - **Kept hidden picks:** an id that is already saved may stay in the list while its game is unpublished, so reordering never fails because one pick is hidden. A new id must be published now. Unknown and unpublished new ids get the same message.
  - **Replace, atomically:** in one `BEGIN IMMEDIATE` transaction: read the saved picks, check, delete all, insert in order. Ids that were already saved keep their `pickedAt` and `pickedBy`; new ones get now and the caller. `[]` clears every pick.
  - **Response:** 200 `AdminHomePicks` (the GET shape, after the write).
  - **Concurrency:** the last write wins. Admins are few, and the game page panel re-reads the list right before writing (§ 0.15).
- **No rate limit** on the three endpoints (admin writes, like `PUT /api/users/me/featured`; the public read is three small indexed reads).

### 0.13 The home Featured block (`pages/HomePage.tsx` `Featured`)
- **Source:** `api.homeFeatured()`. **A 404** (an older server) falls back to today's `api.listGames({ sort: "top", perPage: 4 })`, every item treated as `topRated`. Other errors: the block hides (today's rule for an empty result).
- **Layout unchanged:** the first item is the hero, the other up to 3 are side items. Heading `Featured`, the same skeleton.
- **Badges** (`span.pf-badge`, never interactive):
  - hero: **`Staff pick`** when `source === "pick"`, else **`#1 top rated`** (it is #1: a top-rated hero means there are no visible picks);
  - side items: **`Staff pick`** (`span.pf-badge.pf-badge--pick.pf-featured__badge`) on picks; nothing on top-rated ones (today's look).
- Items failing the shape check (`game` with a string `id` and `title`, `source` one of the two values) are dropped; the block hides when none are left.

### 0.14 The Home picks page (`/admin/home-picks`, `pages/HomePicksPage.tsx`, new, ASCII-only)
- **Route:** `admin/home-picks` under `RequireAuth`. Non-admins see the AdminPage's `Admins only` empty state (shared component or the same markup: `h1` inside it per DESIGN § 4.5).
- **Header:** `PageHeader` with `breadcrumbs` `[{ label: "Moderation", to: "/admin" }, { label: "Home picks" }]`, title **`Home picks`**, description **`Choose up to 4 games for the Featured block on the home page. Empty places show the top-rated games.`**
- **The list** (`section[aria-labelledby=pf-home-picks-title]`, `h2#pf-home-picks-title.pf-section-title` **`Picks`** + `.pf-section-title__count` `{n} of 4`):
  - `ol.pf-home-picks` of rows `li.pf-home-picks__row`: the thumbnail, the title as a link to `/games/{id}`, `by {owner}`, `Picked {timeAgo} by @{admin}` (or `Picked {timeAgo}` when `pickedBy` is null), a `span.pf-badge` **`Hidden: unpublished`** when `visible` is false;
  - row actions (all `pf-btn--sm`, ghost): **`Move up`**, **`Move down`** (`aria-disabled` at the ends), **`Remove`**; accessible names **`Move {title} up`**, **`Move {title} down`**, **`Remove {title} from home picks`**;
  - empty: `p.pf-muted` **`No picks. The Featured block shows the top-rated games.`**
- **Add a game** (`section[aria-labelledby=pf-home-picks-add-title]`, `h2` **`Add a game`**): a search field (`input[type=search]`, label `Search published games`, the AttachDialog debounce of 300 ms and `attachQuery` trimming) over `api.listGames({ q, sort: "relevance", perPage: 10 })`, results as rows with **`Add`** (accessible name **`Add {title} to home picks`**), or **`Added`** (`aria-disabled`) for games already picked. With 4 picks every `Add` is `aria-disabled` and `p.pf-muted.pf-small` reads **`Remove a pick to add another.`** Unpublished results are dropped. Search errors use the AttachDialog texts (`Search is busy; try again in a moment.` on 503).
- **Saving:** every action (move, remove, add) sends the whole new list with `PUT` at once. While it runs, the row actions are `aria-disabled` and the acted-on button shows a decorative `Spinner`. Success replaces the list with the response and announces (polite live region `#pf-home-picks-status`): **`{title} moved to place {k}.`**, **`{title} removed from home picks.`**, **`{title} added to home picks.`** Failure: `toast.error("Couldn't save home picks", message)` and the list stays as it was (re-read with `GET`).
- **Focus** (DESIGN § 5.1): after a move, the same button on the moved row (or the row's other move button when it reached an end); after a remove, the `Remove` button now at that index, else the previous one, else the search field; after an add, focus stays on the result's (now `Added`) button.
- **Moderation header link:** `AdminPage`'s `PageHeader` gains `actions`: a `Link` `a.pf-btn.pf-btn--ghost.pf-btn--sm` **`Home picks`** to `/admin/home-picks`.

### 0.15 The game page panel (`HomePickPanel`, new, `components/HomePickPanel.tsx`, ASCII-only)
- Rendered in `GamePage`'s sidebar after `OwnerActions` (or first, for non-owners), **only for admins and only for published games**. Hidden while the list loads and on load errors (`console.warn`).
- `section.pf-panel[aria-label="Home page"]` with `h2.pf-panel__title` **`Home page`** and:
  - not picked, room left: `button.pf-btn.pf-btn--sm` **`Feature on home`**;
  - not picked, 4 picks: the same button `aria-disabled="true"`, and `p.pf-muted.pf-small` **`Home picks are full.`** + a `Link` **`Manage home picks`** to `/admin/home-picks`;
  - picked: `p.pf-small` **`Staff pick, place {k} of 4.`** and `button.pf-btn.pf-btn--sm.pf-btn--ghost` **`Remove from home`**;
  - always: the `Manage home picks` link.
- **Writing:** on press, `GET /api/admin/home-picks` again, then `PUT` that list with this game appended (feature) or removed (remove). Toasts: **`Featured on the home page`** / **`Removed from the home page`**; failures `toast.error("Couldn't save home picks", message)`. Focus stays on the button, which changes text (DESIGN § 4.9's toggle rule: no `aria-pressed`).

### 0.16 Responsive behaviour
- **Picker:** the grid is `repeat(auto-fill, minmax(140px, 1fr))` (2 columns at 375 px); items keep 44 px minimum height; the dialog scrolls inside itself (`--wide` rule). Thumbnails are 16:9 `object-fit: cover`.
- **Composer tools row** wraps (DESIGN § 4.1); at 375 px `Add images`, `Attach`, `From screenshots` take two lines.
- **Home picks rows:** the actions wrap under the title at 640 px and below; buttons are 44 px tall there (§ 5.5).
- **Featured badges:** the side-item badge sits above the title and never widens the item.

### 0.17 Privacy (Part B)
- Picks show only published games. Hidden picks, `pickedBy` and `pickedAt` are visible to admins only.
- Unknown and unpublished new ids get one message, so the PUT can't be used to probe for unpublished games (admins can see them anyway).
- Picking sends no notification (see "Not folded in").

## 1. Goal and user stories
**Goal:** screenshots become something you can share with your followers in one step, and the home page gets a curated front row.

- As a player, I take a great shot, post it to the game page, open it, choose `Share as a post`, type a line and post: the image (with my caption as its description) and the game card go to my followers.
- As a creator writing a dev log, I press `From screenshots`, pick three shots of my unpublished game, and post them without attaching the game.
- As a player, I open someone else's screenshot: no `Share as a post` for me.
- As an admin, I open `Home picks`, search for the jam winner, `Add` it, and `Move up` it to place 1. The home page shows it first with `Staff pick`.
- As an admin on a game page, I press `Feature on home`; later `Remove from home`.
- As a visitor, the home page's Featured block shows staff picks first and the top-rated games after them.
- As a creator whose picked game I unpublish to fix a bug, it leaves the home page and comes back when I republish.

## 2. UX notes
- **`From screenshots`** is a sibling of `Add images`, not a tab in `Attach`: screenshots become images, and `Attach` is for the game or collection card.
- **`Share as a post`** is the lightbox's way out to the composer; it is an action in a dialog, not an item row, so the F056 item-menu rule doesn't apply.
- **The caption as alt** is a default the author sees (`ALT` badge, `Edit description`), never a hidden value.
- **`Staff pick`** (DESIGN § 6.3 gains the row: concept "admin-curated home games", use `Staff pick` / `Home picks`, don't use "Editor's choice", "Featured" (taken by F029 and the block heading)).
- **No new tokens, colours or animations.** `.pf-badge--pick` uses the existing accent badge tint.

## 3. Contract changes (summary; normative text lives in docs/)
- **API.md § F051 additions:** `ScreenshotPostImage`; `POST /api/post-images/from-screenshot` with its check order, messages, refunds and rate limit; the web routes `?screenshot=` and the lightbox action; privacy.
- **API.md § F047 additions:** `HomeFeaturedItem`, `HomeFeatured`, `HomePick`, `AdminHomePicks`, `HomePicksRequest`; `GET /api/home/featured`, `GET`/`PUT /api/admin/home-picks` with check orders and messages; web routes `/admin/home-picks`; privacy.
- **ARCHITECTURE.md § F051 + F047 additions:** migration `0043_f047.sql` (verbatim), the statements, the shared upload tail, module ownership, plan and cost tests, UI modules.
- **GAME_FORMAT.md:** none.

## 4. Per-area tasks

### backend-dev (`backend/**`)
1. **Migration** `migrations/0043_f047.sql`: copy ARCHITECTURE § F051 + F047 "Migration" verbatim. Never edit `0001`–`0042`. (If `0041_f060.sql` hasn't merged yet when you start, still use `0043`; sqlx applies by version order and gaps are fine.)
2. **Part A, `src/routes/post_images.rs`:**
   - `pub const SCREENSHOT_SHARE_SQL` (ARCHITECTURE, verbatim);
   - `ShareScreenshotBody { screenshot_id: Option<serde_json::Value> }` (camelCase) so a missing or non-string value gives the § 0.3 step 3 message rather than the extractor's;
   - `ScreenshotPostImage` = `#[serde(flatten)] PostImageUpload` + `alt: String` + `game_id: Option<String>` (camelCase);
   - refactor: `async fn finish_pending_image(state, user_id, refund, bytes) -> AppResult<(String, Processed, DateTime)>` (or similar) holding the slot → `process_post_image` → files → `insert_evicting` → evicted files tail; `upload_post_image` calls it (behaviour and every F038/review-16 test unchanged);
   - `pub async fn share_screenshot` (`POST /api/post-images/from-screenshot`): § 0.3 steps in order. The file path is `state.storage.screenshots_dir().join(format!("{id}.{ext}"))` read through `tokio::fs::File::take(SHARE_SCREENSHOT_MAX_BYTES + 1)` (review 19 L1); `ext` comes from the row (`png`/`jpg`, CHECK-constrained), never from input.
   - unit tests: `ScreenshotPostImage` serialises camelCase with the flattened fields; the default alt (`validate_alt` ok → caption; a caption with a forbidden character → `""`).
3. **Part B, `src/routes/home.rs`** (new; `pub mod home;` in `routes/mod.rs`):
   - constants `HOME_PICKS_MAX = 4` (assert `== users::FEATURED_GAMES_MAX` in a unit test), `HOME_TOP_FILL = 8`;
   - the statements of ARCHITECTURE (`HOME_PICKS_SQL`, `HOME_TOP_IDS_SQL`, `games_by_ids_sql()`, `HOME_PICKS_PUBLISHED_SQL`, `HOME_PICKS_CLEAR_SQL`, `HOME_PICKS_INSERT_SQL`), all `pub` for the plan test;
   - types (camelCase): `HomeFeaturedItem { game: GameSummary, source: &'static str }`, `HomeFeatured { items }`, `HomePick { game: GameSummary, position: i64, visible: bool, picked_at: String, picked_by: Option<UserRef> }`, `AdminHomePicks { items }`, `HomePicksBody { game_ids: Vec<String> }`;
   - `pub async fn load_home_featured(state) -> AppResult<Vec<HomeFeaturedItem>>` (§ 0.11: picks → by-ids batch → keep published, in position order → `HOME_TOP_IDS_SQL` with 8 → skip listed → by-ids batch → order by the id list → take 4 total);
   - handlers `get_home_featured` (`MaybeAuthUser` not needed: public, no extractor), `admin_get_home_picks` (`AdminUser`), `admin_put_home_picks` (`AdminUser`, `ApiJson<HomePicksBody>`, § 0.12 in order; `validate_featured_ids` reused; one `BEGIN IMMEDIATE`);
   - unit test of the fill merge as a pure function (`merge_featured(picks, top, 4)`): no picks; 2 picks + fill skipping a pick that is also top-rated; 4 picks (no fill used); a hidden pick skipped.
4. **`src/routes/mod.rs`:**
   - `.route("/post-images/from-screenshot", post(post_images::share_screenshot))` right before `/post-images/{id}`;
   - `.route("/home/featured", get(home::get_home_featured))` next to `/creators/spotlight`;
   - `.route("/admin/home-picks", get(home::admin_get_home_picks).put(home::admin_put_home_picks))` after `/admin/reports/{id}/resolve`.
5. **`backend/README.md`:** the new endpoints under post images and a short "Home picks" note (admin-only writes, 4 places, top-rated fill).
6. **Existing tests:** no response shape changes. Every suite passes unchanged (F038 and review-16 tests prove the refactor).
7. **`tests/f051.rs`** and the ignored **`tests/f051/cost.rs`** (§ 6). Don't touch `routes/games.rs`, `src/net/` or anything F060 owns.

**Acceptance:** from `backend/`, chained with `&&`:
1. `CARGO_INCREMENTAL=0 cargo test -j 2` (every suite);
2. `cargo clippy --all-targets -- -D warnings`;
3. `cargo fmt --check`;
4. `cargo test --release --test f051 -- --ignored --nocapture f051_cost`.

Put the baseline and after tables of the cost test in the hand-off. No new crates.

### frontend-dev (`packages/ui/**`, `apps/web/**`)
1. **Types** (`api/types.ts`, exported): `ScreenshotPostImage = PostImageUpload & { alt: string; gameId: string | null }`; `HomeFeaturedSource = "pick" | "topRated"`; `HomeFeaturedItem = { game: GameSummary; source: HomeFeaturedSource }`; `HomeFeatured = { items: HomeFeaturedItem[] }`; `HomePick = { game: GameSummary; position: number; visible: boolean; pickedAt: string; pickedBy: UserRef | null }`; `AdminHomePicks = { items: HomePick[] }`.
2. **Client** (`api/client.ts`): `postImageFromScreenshot(screenshotId, signal?)` → `POST /api/post-images/from-screenshot` JSON `{ screenshotId }`; `homeFeatured(signal?)` → `GET /api/home/featured`; `adminHomePicks(signal?)` → `GET /api/admin/home-picks`; `putAdminHomePicks(gameIds)` → `PUT /api/admin/home-picks` `{ gameIds }`.
3. **`screenshotShare.ts`** (new, pure, ASCII-only): `SHOT_PICKER_PER_PAGE = 24`, `SCREENSHOT_PARAM = "screenshot"`, `parseScreenshotParam(v)`, `postShareScreenshotPath(username, id)` (`/u/{enc(username)}/posts?screenshot={enc(id)}`), `isValidScreenshotPostImage(x)`, `isPickableScreenshot(x)`, `shotPickerRoomText(n)`, `shotPickerAddLabel(n)`, `shotPickerItemLabel(s)`, `SHOT_PICKER_TITLE`, `SHOT_PICKER_EMPTY`, `SHOT_PICKER_ERROR`, `SHARE_AS_POST_LABEL`, `SCREENSHOT_SHARE_HELP_QUESTION`, `SCREENSHOT_SHARE_HELP_ANSWER`.
4. **`homePicks.ts`** (new, pure, ASCII-only): `HOME_PICKS_MAX = 4`, `isValidHomeFeaturedItem(x)`, `isValidHomePick(x)`, `featuredBadge(item, index)` (§ 0.13), the § 0.14/0.15 texts (`homePicksMovedText(title, k)`, `homePicksRemovedText(title)`, `homePicksAddedText(title)`, `homePickPlaceText(k)`, …), `HOME_PICKS_PATH = "/admin/home-picks"`.
5. **`components/PostComposer.tsx`:** § 0.6 (tile `source`, `addScreenshots`, the queue branch, `Adding…`, alt default, preview), the `From screenshots` button and the picker (§ 0.5), and `initialScreenshot?: string | null` (§ 0.7, including the § 0.4 game attach). Every F038/F039/review-16 test keeps passing.
6. **`components/ScreenshotPickerDialog.tsx`** (new, exported): § 0.5.
7. **`pages/ProfileSections.tsx` `ProfilePostsTab`:** pass `initialScreenshot={isMe ? parseScreenshotParam(params.get("screenshot")) : null}`.
8. **`components/ScreenshotLightbox.tsx`:** the `Share as a post` link (§ 0.7).
9. **`pages/HelpPage.tsx`:** the § 0.8 entry.
10. **`pages/HomePage.tsx` `Featured`:** § 0.13.
11. **`pages/HomePicksPage.tsx`** (new, exported) and the route `admin/home-picks` in `WebGameApp.tsx` (under `RequireAuth`, next to `admin`); **`pages/AdminPage.tsx`:** the `Home picks` header link (§ 0.14).
12. **`components/HomePickPanel.tsx`** (new, exported) and one line in **`pages/GamePage.tsx`**'s `aside` (§ 0.15). Keep the GamePage change to that insertion and its import (F060 is editing this file; see Sequencing).
13. **Styles** (`styles.css`): `.pf-shot-picker`, `.pf-shot-picker__grid`, `__item` (`[aria-pressed=true]` uses the accent border and a check mark drawn with CSS; forced colours: `Highlight` border), `__label`; `.pf-badge--pick`; `.pf-featured__badge`; `.pf-home-picks`, `__row`. Existing tokens only. § 0.16.
14. **Exports** (`index.ts`): `ScreenshotPickerDialog`, `HomePicksPage`, `HomePickPanel`, everything in `screenshotShare.ts` and `homePicks.ts`, the new types. The desktop test gates on `"HomePicksPage" in ui`.
15. **README** (`packages/ui/README.md`): one line each.
16. **Tests** (§ 6). Don't weaken any F005/F015/F032/F038 assertion. The F032 home tests that mock `listGames({ sort: "top" })` for Featured move to `homeFeatured` (keep one test of the 404 fallback): say so in the hand-off.

**Acceptance** (from the repo root, chained with `&&`): `npm test -w @webgame/ui && npm run typecheck -w @webgame/ui && npm run build:ui && npm run build:web && npm test -w @webgame/desktop`.

### desktop-dev (`apps/desktop/**`)
Runs after frontend-dev (the test needs the built `@webgame/ui`). No source or capability changes.
1. **`src/__tests__/f051.desktop.test.tsx`** (new; `describe.skipIf(!("HomePicksPage" in ui))`), following `f054.desktop.test.tsx` (the real `App`, the hash router, `SERVER_STORAGE_KEY` = `http://192.168.1.5:8080`, mocked `fetch` and Tauri, signed in as `mia`):
   - the home page requests `GET http://192.168.1.5:8080/api/home/featured` and shows `Staff pick` on a mocked pick;
   - on `#/u/mia/posts?screenshot=s1`, the composer sends `POST http://192.168.1.5:8080/api/post-images/from-screenshot` with the JSON body `{"screenshotId":"s1"}`, the hash loses `screenshot`, and the tile shows the mocked `thumbUrl` resolved against the server;
   - signed in as an admin, `#/admin/home-picks` shows the h1 `Home picks` and the mocked pick's title.
2. **`README.md`:** no change (no menu item).

**Acceptance:** `npm run build -w @webgame/desktop && npm test -w @webgame/desktop`.

### engine-dev
None. Not dispatched.

### Docs (project-manager, after the round)
- README "Features": the Posts bullet gains "share your screenshots as post images"; the Home bullet gains "Featured shows staff picks"; the Moderation bullet gains "home picks".
- ROADMAP: F051 and F047 → shipped.

### Sequencing
- backend-dev and frontend-dev run in parallel against API § F051/F047 (the frontend mocks every endpoint). desktop-dev runs after frontend-dev.
- **F060 overlap:** none in the backend (`routes/mod.rs` gets three route lines in other blocks; rebase if F060 merges first). In the frontend, only `GamePage.tsx` is shared: one import and one JSX line in the `aside`. If F060 is still open there, land this round's line after it merges, or resolve the trivial conflict.

## 5. Edge cases and security
- **Path safety:** the screenshot file path is built from the row's id (a UUID the server generated) and its CHECK-constrained `ext`, never from the request. `screenshotId` is only bound as a value.
- **Enumeration:** one 404 message for every "can't share" reason (§ 0.2), after the rate limit, so probing costs tokens.
- **Decode cost:** shares the F005 slots and `Limit::PostImage` (30/hour), so sharing can't be used to burn CPU faster than uploading. The 4,096 px worst case is the F038 upload worst case.
- **Pending cap:** sharing creates pending images under the review-16 eviction; 8 at most per user, 24-hour expiry, swept as usual. An abandoned `Share as a post` leaves a pending image that the client deletes on unmount/pagehide or the sweep removes.
- **Deleted between pick and post:** the screenshot is copied at pick time, so a later delete of the screenshot doesn't affect the composer or the post.
- **Duplicate shares:** the picker marks screenshots already in the composer `Added`; the server allows sharing one screenshot twice (two independent images).
- **Unpublished own game:** shareable; `gameId: null`, so no attachment is offered (§ 0.3).
- **Home picks races:** last write wins (§ 0.12). A game deleted between the check and the insert: the insert's foreign key fails → 5xx, nothing written (one transaction); a retry succeeds without it.
- **A pick unpublished by its owner:** hidden at once; kept; reorderable (§ 0.12).
- **Admin demoted:** `pickedBy` keeps naming them; their picks stay.
- **Older servers:** the Featured block falls back to `sort=top` on 404. `From screenshots` and `Share as a post` show the server's error on the tile. The Home picks page shows its load error.
- **Injection:** every id is bound; JSON arrays go through `json_each`.
- **Query plans:** every new statement names its index; the plan test runs with statistics present.

## 6. Test expectations

### Backend: `tests/f051.rs` (plus unit tests in `post_images.rs` and `home.rs`)
- **Part A, share:**
  - 401 anonymous; `{}`, `{"screenshotId": 5}`, `""` and a 101-character id → 422 `screenshotId is required`;
  - another user's screenshot, an unknown id, and A's screenshot of B's game after B unpublishes it → 404 `Screenshot not found`; A's screenshot of A's own unpublished game → 201 with `gameId: null`; of a published game → `gameId` = the game;
  - 201 body: `PostImageUpload` fields with `/media/post-images/` URLs, `expiresAt` = now + 24 h, `alt` = the caption; a 1600×900 PNG screenshot → `width` 1600, a PNG `imageUrl`; a 4096×2304 JPEG screenshot → 2048×1152, the thumbnail fits 960; the files exist and differ from the screenshot's files (new id);
  - the result can be posted (`POST /api/posts` with `images: [{ id, alt }]`) and appears in `Post.images`; deleting the screenshot afterwards leaves the post image (and its files) intact; deleting the post leaves the screenshot;
  - the rate limit: 30 shares in an hour, the 31st → 429; shares and uploads share the bucket; a 404 keeps the token; a missing file (delete it on disk) → 404 and refunds; a busy 503 (hold both slots) refunds;
  - the pending cap: 9 shares keep 8 pending, the oldest evicted (row and files);
  - `DELETE /api/post-images/{id}` works on a shared image; `DELETE /api/post-images/from-screenshot` → 405.
- **Part B, picks:**
  - `GET /api/home/featured`: no picks → equals `GET /api/games?sort=top&perPage=4` ids in order, all `topRated`; 2 picks (one of them the #1 top-rated) → the 2 picks, then the top-rated games skipping it, 4 items; an unpublished pick is skipped and comes back after republish; a deleted pick's row is gone; an empty platform → `[]`; anonymous and signed in are identical;
  - `GET`/`PUT /api/admin/home-picks`: 401, 403 `Administrator access required` for a non-admin; every § 0.12 message in order (5 items; a duplicate at index 2; an unknown id; an unpublished new id at index 1 → `gameIds[1] is not a published game`); a hidden saved pick can be kept and moved; `[]` clears; `pickedAt`/`pickedBy` kept for kept ids and set for new ones; deleting the picking admin → `pickedBy: null`; nothing written on any error (the list is unchanged after each failure).
- **Plan test `f051_query_plans_with_statistics`**, following `f054`:
  - **Data:** 3,000 users, 30,000 games (ratings spread), 200,000 screenshots, 4 picks.
  - **Setup:** `analyze_full`, connections opened before and after `ANALYZE`, real binds.
  - **Assertions:**
    - `SCREENSHOT_SHARE_SQL`: `s` by `sqlite_autoindex_screenshots_1 (id=?)`, then `g` by `sqlite_autoindex_games_1 (id=?)`;
    - `HOME_PICKS_SQL`: `home_picks` by `idx_home_picks_position`, `u` by its primary key, no `TEMP B-TREE`;
    - `HOME_TOP_IDS_SQL`: `INDEX idx_games_pub_top (published=?)` (not covering: `rating_score` is a VIRTUAL generated column), no `TEMP B-TREE`;
    - `games_by_ids_sql()`: `g` by `sqlite_autoindex_games_1 (id=?)`;
    - `HOME_PICKS_PUBLISHED_SQL`: `json_each` outer, then `g` by `sqlite_autoindex_games_1 (id=?)`;
    - the F038 pending statements keep their plans.
  - **Every statement:** no `SCAN` of `games`, `screenshots` or `users`.
- **Cost test `f051_cost`** (`#[ignore]`, `tests/f051/cost.rs`):
  - **Scale:** the plan-test data at the F036 cost scale (30,000 games, 200,000 screenshots), 4 picks, and stored screenshot files for the request rows (a 1280×720 PNG, a 1920×1080 JPEG and a 4096×2304 JPEG, generated once).
  - **Method:** the F049 § 0.12 method (release; the first run reported separately; median and mean of the next 20; `F051_BASELINE=1` prints without asserting and skips the new-endpoint rows, run first on unchanged code). Both tables go in the hand-off.
  - **Budgets (median, absolute; each at least 3× the expected cost):**

    | Request | Budget |
    |---|---|
    | `SCREENSHOT_SHARE_SQL` alone (200,000 screenshots) | **≤ 1 ms** |
    | `POST /api/post-images/from-screenshot`, unknown id (404) | **≤ 3 ms** |
    | `POST /api/post-images/from-screenshot`, 1280×720 PNG | **≤ 150 ms** |
    | `POST /api/post-images/from-screenshot`, 1920×1080 JPEG | **≤ 150 ms** |
    | `POST /api/post-images/from-screenshot`, 4096×2304 JPEG (scaled to 2,048) | **≤ 500 ms** |
    | `POST /api/post-images` (multipart, the same 1280×720 PNG; reference) | report only |
    | `GET /api/home/featured` (4 visible picks) | **≤ 5 ms** |
    | `GET /api/home/featured` (no picks; all fill) | **≤ 5 ms** |
    | `GET /api/home/featured` (2 picks, 1 hidden; fill) | **≤ 5 ms** |
    | `GET /api/games?sort=top&perPage=4` (today's source; reference) | report only |
    | `GET /api/admin/home-picks` | **≤ 5 ms** |
    | `PUT /api/admin/home-picks` (4 ids, alternating two orders) | **≤ 10 ms** |

    Every request also stays under the existing 1 s guard. Image rows run with the slots free (sequential), and the limiter is reset between runs so 429s never enter the sample. **If a baseline median is already above half its budget, report it in the hand-off and propose a number.** Never pass by raising a budget silently, and never use a ratio of the baseline.

### Frontend (vitest, `packages/ui/src/__tests__/`)
- **`screenshotShare.test.ts`:** `parseScreenshotParam` (null, `""`, 101 characters → null; `s1` → `s1`); `postShareScreenshotPath` encoding; the texts verbatim (1 and n forms, 0 room); `isValidScreenshotPostImage`; `shotPickerItemLabel` with and without a caption.
- **`homePicks.test.ts`:** validators; `featuredBadge` (pick hero, top-rated hero, pick side item, top-rated side item → none); the texts.
- **`ScreenshotPickerDialog.test.tsx`:** the first request (`perPage=24`, your username); grid items with accessible names; selecting toggles `aria-pressed`; the room text updates; at room 0 unselected items are `aria-disabled`; screenshots already added show `Added`; `Add 2 screenshots` calls back in selection order and closes; focus returns to the opener; Cancel/Escape; empty text; error with `Retry`; `Load more` appends and dedupes.
- **`PostComposer.f051.test.tsx`:**
  - `From screenshots` opens the picker; adding 2 creates 2 tiles that call `postImageFromScreenshot` in order (one at a time), read `Adding…`, then show the thumbnail; the caption becomes the alt (`ALT` badge, `Edit description` name); a typed alt isn't overwritten;
  - posting sends `images` with the shared ids and alts; a failure shows `Retry`, which calls the endpoint again; with 4 tiles the button is `aria-disabled` and shows the full message;
  - unmount deletes ready shared uploads (as for files); the pending store records them;
  - `initialScreenshot`: one tile, the `screenshot` param removed with replace, the textarea focused; with `gameId` and no attachment the game is loaded and attached; with `?attach=` or an existing attachment it isn't; with `gameId: null` nothing is attached; a failed game load shows no message.
- **`ScreenshotLightbox.f051.test.tsx`:** `Share as a post` links to `/u/mia/posts?screenshot=s1` for the author only (absent for others and signed out); its position in the row.
- **`ProfilePostsTab.f051.test.tsx`:** `?screenshot=` reaches the composer on your own profile only.
- **`HomePage.f047.test.tsx`:** `homeFeatured` drives the block; hero badge `Staff pick` vs `#1 top rated`; side `Staff pick` badges; invalid items dropped; empty hides; a 404 falls back to `listGames({ sort: "top", perPage: 4 })`; other errors hide.
- **`HomePicksPage.test.tsx`:** admins-only state; breadcrumbs and texts; rows with `Hidden: unpublished`; `Move up`/`Move down` send the reordered `gameIds`, announce, and keep focus per § 0.14; ends are `aria-disabled`; `Remove` sends the shorter list and moves focus; search after 300 ms, `Add`, `Added`, the full rule and text; a failed PUT toasts and re-reads.
- **`HomePickPanel.test.tsx`:** hidden for non-admins and unpublished games; the three states; feature re-reads then PUTs with the game appended; remove; toasts; focus stays on the button.
- **`AdminPage.f047.test.tsx`:** the `Home picks` header link. **`HelpPage.test.tsx`:** the § 0.8 entry verbatim, after the screenshot entry. **`ApiClient.f051.test.ts`:** the four methods' paths, verbs and bodies.

### Desktop
As listed in § 4 desktop-dev: `f051.desktop.test.tsx`.

### Manual end to end
1. As Mia, play Kiln Clash, take a shot with a caption, post it to the game page.
2. Open it in the gallery: `Share as a post` is there. Choose it: your Posts section opens with the image (`ALT` set from the caption) and Kiln Clash attached. Post: the feed and the post show the image and the game card.
3. In the composer, `From screenshots`: pick 3, `Add 3 screenshots`; each tile reads `Adding…` and fills in; post.
4. As Sam, open Mia's screenshot: no `Share as a post`.
5. With a screenshot of your own unpublished game, `Share as a post`: the image is added, no attachment.
6. As an admin, open Moderation → `Home picks`, search, `Add` two games, move the second up. Visit `/`: Featured shows both with `Staff pick`, then two top-rated games.
7. On a picked game's page, the Home page panel says `Staff pick, place 1 of 4.`; `Remove from home` → the home page no longer shows it.
8. Unpublish a picked game: it leaves the home page and shows `Hidden: unpublished` on `Home picks`; republish: it's back.
9. On desktop: the home page and `Share as a post` work against the LAN server.
