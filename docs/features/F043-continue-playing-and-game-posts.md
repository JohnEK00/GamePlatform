# F043: Continue playing and play history (with F044 posts on game and collection pages)

Status: **shipped**. Size: **M** (two S items folded into one round). Areas: backend, frontend, desktop. Engine: none.

Size breakdown:
- **backend:** migration `0029_f043.sql` (a `play_history` table backfilled from `play_events`, and two `posts` indexes that replace the F030 ones), a new `routes/history.rs` with three endpoints (`GET`/`DELETE /api/users/me/history`, `DELETE /api/users/me/history/{gameId}`), a history write in `POST /api/games/{id}/play`, and two public post lists (`GET /api/games/{id}/posts`, `GET /api/collections/{id}/posts`) in `routes/posts.rs`. A plan test with statistics present covers every new query.
- **frontend:** a signed-in **Continue playing** shelf at the top of `/`, a private **Play history** page at `/me/history` (remove one game, clear all), a history mode for `GameCard` ("Played 2 days ago", a "New version" badge), an account-menu link, a **Posts about this game** section on game pages and a **Posts about this collection** section on public collection pages (with `Creator`/`Curator` badges), and two Help entries.
- **desktop:** View → Play History (forwarded id `"history"`, no accelerator) and one desktop test.

Contracts: `docs/API.md` § F043 additions, `docs/ARCHITECTURE.md` § F043 additions, `docs/GAME_FORMAT.md` § F043 additions (none).

Depends on: F003 (`play_events` with `user_id`, the play dedupe), F004 (`lastUpdatedAt`), F030/F031 (`posts`, `POST_SELECT`, `posts_for`, `PostCard`), F032 (`GameShelf` look, `HOME_SHELF_SIZE`), F034 (`PageHeader`, `ACCOUNT_ITEMS`, `EmptyState headingLevel`), F008 (`load_collection`). All shipped.

**Folded in: F044 (Posts about this game).** Both items add one section to existing pages from data the platform already has, each needs one list endpoint and one index, and together they fill one backend and one frontend round. F044's collection half ships too.

**Migration: `0029_f043.sql`.** The next free number becomes `0030`.

## 0. Decisions on ambiguities (read first)
Tests assert the texts, orders, ids and attributes below verbatim. `→` is U+2192. "Narrow" means `HEADER_COLLAPSE_QUERY` = `(max-width: 860px)` matches; where `window.matchMedia` is missing (jsdom) the layout is wide.

### 0.1 Scope
- **Play history** is a per-user list of games with the time of the user's most recent play. It is **private**: only the signed-in user reads it, through `/api/users/me/history`. It never appears on profiles, in the feed, in search, in admin views or in any other user's response.
- It is recorded only for signed-in plays, from `POST /api/games/{id}/play` (the call the player already makes when a game starts). Anonymous plays record nothing, and a sign-in later doesn't adopt them.
- It is a new table, `play_history`, **not** `play_events`. Removing a game from history or clearing it never changes plays, the 30-day stats, trending, scores, achievements or saves.
- **Your own games count.** A creator who plays their own game (published or draft) gets it in their history like anyone else, and can remove it.
- **Posts about this game / collection** list the public posts that have the game or collection attached (F030), newest first. Posts are already public on profiles, in feeds and at `/p/{id}`, so these lists expose nothing new.
- Out of scope this round: a setting to pause history, history on other devices for anonymous players, "Played N times", play time, inline post composing on game pages (the existing `✎ Post about this` stays the way to post), and a `?section=posts` deep link.

### 0.2 How a play updates history (server)
- After `record_play` has passed `Limit::Play` and `fetch_visible_game`, and the caller is signed in, the server upserts `(user_id, game_id, last_played_at = now)`.
- This happens on **both** paths: a counted play and a play deduplicated by the 10-minute F003 window. So "play A, play B, play A again within 10 minutes" puts A first again, while the play count is still deduplicated.
- The upsert never moves `last_played_at` backwards (`WHERE excluded.last_played_at > play_history.last_played_at`).
- It is **best effort.** It runs after the play transaction (counted path) or after the dedupe check (deduplicated path). A failure is logged with `tracing::warn!` and never changes the play response (status, body or count).
- `now` is the server's `now_rfc3339()` format (RFC 3339, milliseconds, `Z`), the same format as `games.last_updated_at`, so the two compare correctly as strings.

### 0.3 Visibility rules
- **History reads:** an item is listed when its game is published, **or** the viewer owns it. Rows for games that were unpublished by someone else stay in the table, are hidden from the list and from `total`, and reappear if the game is published again. A deleted game's rows cascade.
- **`updatedSincePlayed`:** `true` when `game.lastUpdatedAt` is set and is later than `lastPlayedAt` (string comparison, § 0.2). Otherwise `false`.
- **Game posts:** `GET /api/games/{id}/posts` follows `GET /api/games/{id}`: 404 `Game not found` unless the game is published or the viewer owns it. Every post with `posts.game_id = id` is listed. Posts whose game was deleted have `game_id` NULL (F030 `ON DELETE SET NULL`) and so belong to no list.
- **Collection posts:** `GET /api/collections/{id}/posts` follows `GET /api/collections/{id}` (F008 `load_collection`): 404 `Collection not found` unless the collection is public, or the viewer owns it, or the viewer is an admin. Every post with `posts.collection_id = id` is listed. The **client** shows the section only on public collections (§ 0.9).
- Each `Post` is assembled by the existing `posts_for`, so `attachment`, `canDelete`, `hearts`, `myHeart`, `replyCount` and `locked` follow F030/F031 unchanged.

### 0.4 Endpoints, limits and check order
| Endpoint | Auth | Query | Success | Check order |
|---|---|---|---|---|
| `GET /api/users/me/history` | 🔒 | `page` (default 1), `perPage` (default **24**, clamped **1–48**) | 200 `Page<PlayHistoryItem>` | 401 → `page` → `perPage` |
| `DELETE /api/users/me/history/{gameId}` | 🔒 | none | 204 (also when nothing was there, and for unknown ids) | 401 |
| `DELETE /api/users/me/history` | 🔒 | none | 204 (also when already empty) | 401 |
| `GET /api/games/{id}/posts` | 🔓 | `page` (default 1), `perPage` (default **20**, clamped **1–50**) | 200 `Page<Post>` | 404 game → `page` → `perPage` |
| `GET /api/collections/{id}/posts` | 🔓 | as above | 200 `Page<Post>` | 404 collection → `page` → `perPage` |
- `page`/`perPage` use the existing `parse_paging` messages: non-integer → 400 `bad_request` `page must be an integer` / `perPage must be an integer`. `page` is clamped to 1–1,000,000.
- **Orders:** history `lastPlayedAt` desc, then `game.id` asc. Posts `createdAt` desc, then `id` asc (the F030 profile order).
- **No new rate limit.** History reads and deletes are signed-in, index-backed and scoped to the caller. The post lists match the unlimited `GET /api/users/{username}/posts`.
- `DELETE /api/users/me/history/{gameId}` never says whether a game exists: it deletes the caller's row if there is one and returns 204 either way.

### 0.5 `GameCard` history mode (`components/GameCard.tsx`)
New optional props, all ignored when absent, so every existing card is unchanged:
```ts
lastPlayedAt?: string;        // F043: shows "Played {timeAgo}" and switches the badge rule below
updatedSincePlayed?: boolean; // F043: with lastPlayedAt, shows the "New version" badge
actions?: ReactNode;          // F043: rendered last in the card body (the history page's Remove button)
```
- **Badge rule**, when `lastPlayedAt` is a parseable date:
  1. `showStatus && !game.published` → `Draft` (unchanged; Draft still wins);
  2. else `updatedSincePlayed === true` → `<span class="pf-badge pf-badge--updated pf-card__badge" aria-hidden="true" title="…">New version</span>`. Its `title` is `Updated {timeAgo(game.lastUpdatedAt)}, after you last played`, or `Updated after you last played` when `lastUpdatedAt` is missing or unparseable;
  3. else **no badge** (the 7-day F004 `Updated` badge is not shown in history mode: the player already played that version).
- **Link label** (`pf-card__link` `aria-label`): `Play {title}, draft` / `Play {title}, updated since you last played` / `Play {title}` for the three cases.
- **Played line**, directly after the owner link: `<p class="pf-card__played pf-muted pf-small"><time dateTime="{lastPlayedAt}" title="{formatDate(lastPlayedAt)}">Played {timeAgo(lastPlayedAt)}</time></p>`. Examples: `Played just now`, `Played 2 days ago`. Not rendered when `lastPlayedAt` doesn't parse (and then the card uses the normal badge rule).
- **Actions:** when `actions` is given, `<div class="pf-card__actions">{actions}</div>` is the last child of `.pf-card__body`, after `.pf-card__meta`.

### 0.6 Continue playing shelf (`components/ContinuePlaying.tsx`, on `/`)
- **Signed-in only.** It renders nothing while auth is loading, when signed out, while its request is loading (no skeleton, so new players never see a heading flash at the top of the page), on any error (including 404 from an older server), and when no valid item comes back.
- **Request:** `api.listPlayHistory({ page: 1, perPage: CONTINUE_PLAYING_SIZE })` with `CONTINUE_PLAYING_SIZE = 4`. Deps `[api, user?.id]`, so signing in or out reloads it.
- **Position:** the first section after the hero, before `Featured`. It is not rendered in the empty-platform state (`No games yet`).
- **Markup:**
  ```html
  <section class="pf-shelf pf-home-shelf pf-home-continue" aria-labelledby="pf-home-continue-title">
    <div class="pf-shelf__head">
      <h2 id="pf-home-continue-title" class="pf-section-title">Continue playing</h2>
      <a class="pf-shelf__more" href="/me/history">Play history →</a>
    </div>
    <div class="pf-grid"><!-- up to 4 GameCard with lastPlayedAt + updatedSincePlayed, no actions, no showStatus --></div>
  </section>
  ```
  The `Play history →` link always shows (it is also where history is managed).
- Items that fail `isValidPlayHistoryItem` are dropped. At most 4 cards, in server order.

### 0.7 Play history page (`pages/PlayHistoryPage.tsx`, route `me/history`)
- `RequireAuth` (signed-out visitors go to login with `next=/me/history`, the existing behaviour). `useDocumentTitle("Play history")`. Root `<div className="pf-container pf-page pf-history-page">`.
- **Header:** `PageHeader` with `title="Play history"`, `headingRef` (so the h1 is focusable), and `description="Games you've played while signed in, most recent first. Only you can see this list."`. Its `actions` hold **Clear history** only after a page has loaded with `total > 0`:
  `<button type="button" class="pf-btn pf-btn--ghost pf-btn--sm pf-btn--danger-text" aria-haspopup="dialog">Clear history</button>`.
- **Request:** `api.listPlayHistory({ page, perPage: PLAY_HISTORY_PER_PAGE })` with `PLAY_HISTORY_PER_PAGE = 24`; `page` from `?page=` through the existing `parsePage`. While loading: `GameGrid loading skeletons={8}`.
- **List:** `<div class="pf-grid">` with one `GameCard` per item: `game`, `showStatus` (your own drafts show `Draft`), `lastPlayedAt`, `updatedSincePlayed`, and `actions`:
  `<button type="button" class="pf-btn pf-btn--ghost pf-btn--sm pf-history__remove" aria-label="Remove {title} from play history">Remove</button>`.
- **Remove:** while a request runs the button has `aria-disabled="true"` and ignores clicks. On 204:
  - the card is removed locally and `total` drops by 1;
  - the polite status region (`<p class="pf-sr-only" role="status" aria-live="polite">` at the end of the page) reads `Removed {title} from your play history.`;
  - focus moves to the Remove button of the card now at the same index, else the previous card's Remove button. If the page is now empty:
    - `page > 1` → navigate to `page - 1` (replace);
    - `page` 1 and `total > 0` → reload;
    - otherwise → the empty state, and focus the h1.
  
  On failure: `toast.error("Couldn't remove the game", errorMessage(e))`, and the card stays.
- **Clear history:** a `ConfirmDialog` with `title="Clear your play history?"`, `confirmLabel="Clear history"`, `danger`, `busy` while the request runs, and the body `This removes every game from your play history and from Continue playing on the home page. Your plays, scores, achievements and saves are kept.`
  - On 204: close the dialog, `toast.success("Play history cleared")`, show the empty state (total 0), drop `?page` (replace) and focus the h1.
  - On failure: close the dialog and `toast.error("Couldn't clear your play history", errorMessage(e))`.
- **Paging:** `Pagination` under the grid when loaded without error. `onPage` writes `page` (deleted for 1), then focuses the h1 with `preventScroll` and calls `scrollIntoView({ block: "start" })` when available.
- **States:** see § 0.11.

### 0.8 Links and Help
- **Account menu** (`nav.ts` `ACCOUNT_ITEMS`, which also feeds the menu sheet's "You" group): insert `{ id: "history", label: "Play history", to: "/me/history" }` directly after `favorites`. The new order is Profile, My games, Favorites, Play history, Collections, Settings, Moderation.
- `accountLinkCurrent("history", pathname, username)` is true only for the pathname `/me/history` (case-insensitive like the others). `profile` stays false there: `/me/history` is not `/me` and not under `/u/{username}`.
- **Help** (`pages/HelpPage.tsx` `HELP_TOPICS`):
  - topic `playing`, a new entry directly after `Can other people see what I searched for?`:
    - q: `Where are the games I played?`
    - a: `When you're signed in, the games you play appear under Continue playing on the home page and in <Link to="/me/history">Play history</Link>. Only you can see them, and you can remove a game or clear the list there.`
  - topic `posts`, the answer to `Who sees my posts?` becomes `Posts are public on your profile and appear in your followers' feeds. A post about a game or a collection also appears on that game's or collection's page.`

### 0.9 Posts sections (`components/AttachedPosts.tsx`)
One component serves both pages:
```ts
type AttachedPostsProps = {
  target: { type: "game" | "collection"; id: string };
  ownerId: string;                    // game.owner.id / collection.owner.id
};
```
| | Game page | Collection page |
|---|---|---|
| Placement | in `.pf-gamepage__main`, after `GameCollections`, before `Comments` | after the `pf-collection-games` section, before the dialogs |
| Rendered when | always (the component hides itself per the rules below) | only when `c.visibility === "public"` |
| Heading text | `Posts about this game` | `Posts about this collection` |
| Owner badge | `Creator` | `Curator` |
| Emptied text | `No posts about this game yet.` | `No posts about this collection yet.` |
| Request | `api.listGamePosts(id, { page, perPage: 5 })` | `api.listCollectionPosts(id, { page, perPage: 5 })` |

- **Page size** `ATTACHED_POSTS_PER_PAGE = 5` (in `posts.ts`).
- **Loading:** the first page loads after auth has settled (`useAuth().loading` false), with deps `[api, target.type, target.id, user?.id]` (`canDelete`/`myHeart` are per viewer). Nothing is rendered until it loads (the section sits below the fold; no skeleton).
- **Hidden:** on any first-load error (logged with `console.warn`; covers 404 and older servers), and when the first page has no valid post.
- **Markup:**
  ```html
  <section class="pf-shelf pf-attached-posts" aria-labelledby="{titleId}">
    <h2 id="{titleId}" class="pf-section-title" tabindex="-1">Posts about this game <span class="pf-muted pf-section-title__count">{formatCount(total)}</span></h2>
    <div class="pf-posts"><!-- PostCard per post --></div>
    <div class="pf-posts__more"><button type="button" class="pf-btn pf-btn--sm">Show more posts</button></div>
  </section>
  ```
  So the heading's accessible name is, for example, `Posts about this game 3`.
- **Cards:** `PostCard` with `hideAttachment` (every post here is attached to this page's target) and `authorBadge={post.author.id === ownerId ? "Creator" | "Curator" : undefined}`.
- **Show more posts:** shown while `items.length < total`. It loads the rows from offset `items.length` with `pagesForOffset(items.length, total, 5)` (the `ProfilePosts` rule, so a local delete never skips a post) and drops duplicates by id. While it loads, the button shows a `Spinner` (size 12) before the text and has `aria-disabled="true"`. Afterwards, focus moves to the first newly added `article.pf-post`. A failure keeps the loaded cards and shows `LoadError` with `Couldn't load more: {errorMessage}` and a retry that repeats the same load.
- **Delete** (from a card's existing Delete): remove the card locally, `total - 1`. Focus moves to the card now at that index, else the previous card. If none is left, the section stays with `<p class="pf-muted">{emptied text}</p>` in place of the list, and focus goes to the h2.
- Nothing is announced on load.

### 0.10 `PostCard` changes (`components/PostCard.tsx`)
New optional props, both defaulting to the current behaviour:
```ts
/** F043/F044: don't render the attachment card (lists on the attached game's or collection's own page). */
hideAttachment?: boolean;
/** F043/F044: a badge after the author's name, e.g. "Creator" on the game page. */
authorBadge?: string;
```
- `authorBadge` renders inside `.pf-post__who`, directly after the author link: `<span class="pf-badge pf-badge--creator">{authorBadge}</span>`. This is the F006 comment badge class, so the styling is shared.
- `hideAttachment` skips `PostAttachmentCard` entirely.

### 0.11 Empty, error and edge states
| Situation | Shows |
|---|---|
| History page, `total` 0 | `EmptyState` `headingLevel={2}`, icon `🕹` (U+1F579), title `No games played yet`, text `Games you play while signed in appear here, so you can jump back in.`, action `<Link class="pf-btn pf-btn--primary" to="/browse">Browse games</Link>`. No Clear button, no Pagination. |
| History page, a page past the end (`page > 1`, no items, no error) | `EmptyState` `headingLevel={2}` title `No more games.` with `<Link to="/me/history">Back to the first page</Link>` |
| History page, request fails | `ErrorState` `headingLevel={2}` with `onRetry={reload}` (a network error shows F034's `Can't reach the server`) |
| History page, `total > 0` but no item passes `isValidPlayHistoryItem` | `ErrorState` with `new Error("Couldn't read your play history.")` |
| History item whose game is your own draft | the card with `Draft` (from `showStatus`); its link opens the game page, which the owner can see |
| Home, signed in, empty history or any error | no Continue playing section |
| Game or collection with no posts, or the list fails | no posts section |
| A post whose author is the game owner | `Creator` badge (collections: the curator, `Curator`) |
| Private collection, owner viewing | no posts section (the server would answer for the owner, but the section is for public collections) |
| Game page of a draft, owner viewing | the section shows posts attached while the game was published, if any |

### 0.12 Responsive behaviour
- Shelf and history grid: the existing `.pf-grid` rules (auto-fill cards; two columns on phones).
- `.pf-card__played`: one line, `white-space: nowrap; overflow: hidden; text-overflow: ellipsis`.
- `.pf-card__actions`: `display: flex; justify-content: flex-end; margin-top: 8px`. At `(max-width: 480px)` the Remove button is full width (`.pf-card__actions .pf-btn { flex: 1 }`) and at least 44 px tall.
- History header: the F034 `pf-pagehead--row` rules (actions wrap under the title when narrow).
- Posts sections: the existing `.pf-posts` column; `.pf-attached-posts` gets `margin-top: 32px` like `.pf-gamecollections`.
- No animation anywhere.

### 0.13 Desktop
- View menu: `Play H&istory` (id `"history"`) directly after `My &Profile` in the first group. Forwarded, **no accelerator**, and the `&I` mnemonic is unique within View. `nativeMenu.ts` `ROUTES.history = "/me/history"`.

## 1. Goal and user stories
Goal: returning players get back to their games in one click, and game and collection pages show what people are saying about them in posts.

- As a returning player, the top of the home page shows the 4 games I played most recently, so I can jump straight back in.
- As a player, a "New version" badge tells me a game was updated since I last played it, so the creator's changelog gives me a reason to replay.
- As a player, I can see my whole play history, remove a game I don't want there, or clear it all, and nobody else can see it.
- As a player deciding whether to play, I see the creator's dev-log posts (marked `Creator`) and other players' posts about the game on its page.
- As a creator, my "✎ Post about this" updates show up on my game's page automatically.
- As a curator, posts sharing my collection appear on its page, with my own marked `Curator`.
- As a desktop user, View → Play History opens the page.

## 2. UX notes
- Existing visual language only: `pf-shelf`, `pf-grid`, `pf-card`, `pf-badge`, `pf-posts`, `pf-post`, `pf-btn`, `pf-muted`, `pf-small`, `pf-section-title`, `pf-section-title__count`.
- `New version` reuses the `pf-badge--updated` colours; it sits where `Updated` sits today.
- The played line reads as secondary metadata, under the owner and above the plays/rating row.
- The posts sections look exactly like the profile Posts list: the same cards, without the attachment card, which would repeat the page's own game.

## 3. Contract changes (summary; normative text lives in docs/)
- **API.md § F043 additions:** type `PlayHistoryItem`; endpoints `GET`/`DELETE /api/users/me/history`, `DELETE /api/users/me/history/{gameId}`, `GET /api/games/{id}/posts`, `GET /api/collections/{id}/posts`; the changed `POST /api/games/{id}/play`; web route `/me/history`; privacy.
- **ARCHITECTURE.md § F043 additions:** migration `0029_f043.sql` verbatim, the history write, the SQL with its join forms, the plan test, the UI modules, the desktop menu id, ownership.
- **GAME_FORMAT.md § F043 additions:** none.

## 4. Per-area tasks

### backend-dev (`backend/**`)
1. **Migration `migrations/0029_f043.sql`**, verbatim from ARCHITECTURE § F043 additions. No other schema change.
2. **`src/routes/history.rs`** (new; `pub mod history;` in `routes/mod.rs`):
   - `pub const HISTORY_PER_PAGE_DEFAULT: i64 = 24;` `pub const HISTORY_PER_PAGE_MAX: i64 = 48;`
   - `pub async fn record_history(state: &AppState, user_id: &str, game_id: &str, now: &str)`: the upsert from ARCHITECTURE. On error it calls `tracing::warn!` and returns `()`.
   - `list_history` (`AuthUser`, `ApiQuery<posts::PostsQuery>`, the existing string `page`/`perPage` struct): `parse_paging(…, 24)` then clamp to 1–48. Run the page SQL. Load the games with `{GAME_SELECT} WHERE g.id IN (SELECT value FROM json_each(?1))` and map them back in page order. If a game vanished in between, skip it. Compute `updated_since_played`. Get `total` from the count SQL, skipping the count when `page == 1` and the page returned fewer than `perPage` rows (then `total` = rows).
   - `remove_history_item` (`AuthUser`, `ApiPath<String>`): `DELETE FROM play_history WHERE user_id = ?1 AND game_id = ?2` → 204.
   - `clear_history` (`AuthUser`): `DELETE FROM play_history WHERE user_id = ?1` → 204.
   - Response struct `PlayHistoryItem { game: GameSummary, last_played_at: String, updated_since_played: bool }` with `#[serde(rename_all = "camelCase")]`.
3. **`src/routes/games.rs` `record_play`:** when `viewer.id()` is `Some(uid)`, call `history::record_history(&state, uid, &id, &now)` in two places: on the deduplicated path before returning, and on the counted path after the transaction commits (only when it succeeded). Generate `now` once with `now_rfc3339()` on both paths. The play response and the play-counting code are otherwise unchanged.
4. **`src/routes/posts.rs`:**
   - `pub fn game_posts_page_sql()` / `pub fn collection_posts_page_sql()` per ARCHITECTURE;
   - handlers `list_game_posts` and `list_collection_posts` (`MaybeAuthUser`, `ApiPath<String>`, `ApiQuery<PostsQuery>`).
   - Check order: visibility first (`fetch_visible_game(&state, &id, viewer.id())`; or `load_collection(&state, &id, viewer.id(), is_admin(&state, viewer.id()).await?)`), then `parse_paging(…, POSTS_PER_PAGE_DEFAULT)` clamped to 1–`POSTS_PER_PAGE_MAX`.
   - `total` = `SELECT COUNT(*) FROM posts WHERE game_id = ?1` (or `collection_id`). Items come from `posts_for`.
5. **`src/routes/mod.rs`:**
   - `.route("/users/me/history", get(history::list_history).delete(history::clear_history))` and `.route("/users/me/history/{gameId}", delete(history::remove_history_item))`, next to the other `/users/me/*` routes (static, so they win over `/users/{username}`);
   - `.route("/games/{id}/posts", get(posts::list_game_posts))`;
   - `.route("/collections/{id}/posts", get(posts::list_collection_posts))`.
6. **Tests `tests/f043.rs`** (§ 6). Move the plan helpers (`B`, `bind_all`, `stats_conn`, `plan_of`, `has`) from `tests/f033.rs` into `tests/common/mod.rs` and use them from both files.
7. **README** (`backend/README.md`): add the five endpoints to the endpoint list. Extend the Plays/stats line: signed-in plays also update the private play history, even when deduplicated.

**Acceptance:** from `backend/`: `CARGO_INCREMENTAL=0 cargo test -j 2` (all suites), `cargo clippy --all-targets -- -D warnings`, `cargo fmt --check`. One migration (`0029`), no new crates.

### frontend-dev (`packages/ui/**`, `apps/web/**`)
1. **`src/api/types.ts`:** `PlayHistoryItem = { game: GameSummary; lastPlayedAt: string; updatedSincePlayed: boolean }`.
2. **`src/api/client.ts`:**
   - `listPlayHistory(query: PageQuery = {}, signal?)` → `GET /api/users/me/history`;
   - `removeFromPlayHistory(gameId: string)` → `DELETE /api/users/me/history/{gameId}` (encoded);
   - `clearPlayHistory()` → `DELETE /api/users/me/history`;
   - `listGamePosts(gameId: string, query: PageQuery = {}, signal?)` → `GET /api/games/{id}/posts`;
   - `listCollectionPosts(collectionId: string, query: PageQuery = {}, signal?)` → `GET /api/collections/{id}/posts`.
   
   Query keys go in the order `page`, `perPage`, and only present ones are sent.
3. **`src/history.ts`** (new, pure):
   - constants `PLAY_HISTORY_PATH = "/me/history"`, `CONTINUE_PLAYING_SIZE = 4`, `PLAY_HISTORY_PER_PAGE = 24`, `PLAY_HISTORY_LINK_LABEL = "Play history →"`;
   - `isValidPlayHistoryItem(x)`: an object whose `game` has string `id` and `title` and an `owner` with a string `username`, plus a string `lastPlayedAt`. A non-boolean `updatedSincePlayed` reads as `false`;
   - `playedText(iso)`: `Played {timeAgo(iso)}`, or `""` when `iso` doesn't parse;
   - `removedText(title)`: `Removed {title} from your play history.`
4. **`src/posts.ts`:** `ATTACHED_POSTS_PER_PAGE = 5`; `attachedPostsTitle(type)` (`Posts about this game` / `Posts about this collection`); `attachedPostsEmptyText(type)`; `ownerBadgeLabel(type)` (`Creator` / `Curator`).
5. **`src/components/GameCard.tsx`:** § 0.5.
6. **`src/components/PostCard.tsx`:** § 0.10.
7. **`src/components/ContinuePlaying.tsx`** (new): § 0.6. **`src/pages/HomePage.tsx`:** render `<ContinuePlaying />` first inside the non-empty branch, before `<Featured />`.
8. **`src/pages/PlayHistoryPage.tsx`** (new): § 0.7 and § 0.11. **`src/WebGameApp.tsx`:** `<Route path="me/history" element={<RequireAuth><PlayHistoryPage /></RequireAuth>} />`, next to `me`.
9. **`src/components/AttachedPosts.tsx`** (new): § 0.9. **`src/pages/GamePage.tsx`:** `<AttachedPosts target={{ type: "game", id: game.id }} ownerId={game.owner.id} />` between `GameCollections` and `Comments`. **`src/pages/CollectionPage.tsx`:** `{isPublic && <AttachedPosts target={{ type: "collection", id: c.id }} ownerId={c.owner.id} />}` after the games section.
10. **`src/nav.ts`:** `ACCOUNT_ITEMS` and `accountLinkCurrent` (§ 0.8).
11. **`src/pages/HelpPage.tsx`:** § 0.8.
12. **Styles** (`styles.css`): `.pf-card__played`, `.pf-card__actions`, `.pf-home-continue`, `.pf-history-page`, `.pf-history__remove`, `.pf-attached-posts`; the 480 px rule of § 0.12. Use existing tokens only.
13. **Exports** (`src/index.ts`): `PlayHistoryPage`, `ContinuePlaying`, `AttachedPosts`, every `history.ts` export, the new `posts.ts` exports, and the type `PlayHistoryItem`.
14. **README** (`packages/ui/README.md`): a routes table row for `/me/history`, the home Continue playing shelf, the game and collection Posts sections, and the new exports.
15. **Tests** (§ 6). Update the suites whose expectations move:
    - `nav.test.ts`, `Layout.f034.test.tsx` and `MenuSheet.test.tsx`: account items are now `Profile, My games, Favorites, Play history, Collections, Settings[, Moderation]`, and `ACCOUNT_ITEMS.map(i => i.to)` includes `/me/history` after `/favorites`;
    - `HelpPage.test.tsx`: the `playing` topic's links include `Play history` → `/me/history`;
    - `HomePage.f032.test.tsx`, `GamePage*`/`CollectionPage.test.tsx` and any other suite whose `fetch` mock fails on unknown URLs: answer the new requests (`/api/users/me/history…` when signed in, `/api/games/{id}/posts…`, `/api/collections/{id}/posts…`), or assert that the section stays hidden when they fail.

**Acceptance:** `npm test -w @webgame/ui` (twice), `npm run typecheck -w @webgame/ui`, `npm run build:ui`, `npm run build:web`, `npm test -w @webgame/desktop`.

### desktop-dev (`apps/desktop/**`)
1. **`src-tauri/src/menu.rs`:**
   - `("history", "Play H&istory")` directly after `("profile", "My &Profile")` in the first `VIEW_GROUPS` group;
   - `"history"` in `FORWARDED`, with no `ACCELERATORS` entry;
   - a unit test `history_is_forwarded_without_an_accelerator`: in `FORWARDED`, `accelerator("history") == None`, and `view_mnemonics_are_unique` still passes.
2. **`src/nativeMenu.ts`:** `ROUTES.history = "/me/history"`, and a doc comment line (View → Play History, F043).
3. **`src/__tests__/nativeMenu.test.ts`:** `"history"` → `#/me/history`.
4. **`src/__tests__/f043.desktop.test.tsx`** (the `f033.desktop.test.tsx` pattern: real `App`, hash router, `SERVER_STORAGE_KEY` = `http://192.168.1.5:8080`, mocked `fetch`, signed in as `mia`). Assert:
   - `#/` requests `GET {server}/api/users/me/history?page=1&perPage=4` and shows the h2 `Continue playing`, a card with `Played …`, and `Play history →` → `#/me/history`;
   - `#/me/history` requests `GET {server}/api/users/me/history?page=1&perPage=24`; pressing `Remove Kiln Clash from play history` sends `DELETE {server}/api/users/me/history/g1` and removes the card;
   - `#/games/g1` requests `GET {server}/api/games/g1/posts?page=1&perPage=5` and shows `Posts about this game`, with a `Creator` badge on the owner's post;
   - the `app-menu` event `"history"` navigates to `#/me/history`;
   - the user menu contains `Play history` → `#/me/history`.
5. **`apps/desktop/README.md`:** the View menu line gains `Play History (#/me/history)`.

**Acceptance:** `npm run build -w @webgame/desktop`, `npm test -w @webgame/desktop`, `cd apps/desktop/src-tauri && cargo test` and `cargo clippy --all-targets -- -D warnings`.

### engine-dev
None. Not dispatched.

### Docs (project-manager, after the round)
- README "Features": a line for Continue playing and Play history (private, removable). The posts line gains "posts about a game or collection appear on its page". The Desktop line gains Play History.
- ROADMAP: F043 → shipped; F044 → shipped (folded into F043).

### Sequencing
- backend-dev and frontend-dev in parallel: API § F043 is complete, and the frontend tests mock the server.
- desktop-dev can start `menu.rs`/`nativeMenu.ts` at once. `f043.desktop.test.tsx` needs the built `@webgame/ui`.

## 5. Edge cases and security
- **Privacy:**
  - History is readable only through `/api/users/me/history` with the caller's own token. Every statement is scoped to `user_id = caller`, so there is no IDOR: a `DELETE …/history/{gameId}` can only ever touch the caller's row.
  - Nothing about history is added to `User`, `UserProfileResponse`, `GameSummary`, the feed, search, notifications or admin endpoints.
  - The server request log already omits query strings; history adds no logging.
- **No existence oracle:** removing an unknown or invisible game id returns 204, like removing a known one.
- **Unpublished and deleted games:** hidden from history (unless you own them) at read time and kept for a republish; deleted games cascade (`ON DELETE CASCADE`, indexed by `idx_play_history_game`). The same applies to the account (`users` cascade).
- **Write volume:** the upsert runs at most once per accepted `POST /play`, so `Limit::Play` (30/min per user) bounds it. It is one primary-key upsert. Making it best effort means a locked or failing write never breaks a play.
- **Ordering races:** two plays at nearly the same time keep the later timestamp (the monotonic `WHERE`).
- **Backfill:** the migration copies each signed-in user's latest play per game from `play_events`, so existing players see a shelf on day one. Rows whose `user_id` was nulled by an account deletion are skipped. This is one scan of `play_events` at migration time.
- **Query plans (the review-13 lesson):**
  - Every history query drives from `play_history` through `idx_play_history_user_last`, named with `INDEXED BY`, and probes `games` by primary key through `CROSS JOIN`. So the plan can't flip to a `games` index walk once `ANALYZE` has run.
  - The post lists use `POST_SELECT`'s `CROSS JOIN` and the new per-target indexes.
  - A plan test runs with statistics present (§ 6).
- **Posts lists:** they expose only posts that are already public. A game's posts list doesn't reveal a draft game (404 for non-owners), and a private collection's list doesn't reveal the collection (404). Post bodies keep the F030 plain-text rendering and link rules.
- **Old servers:** a server without these endpoints answers 404. The shelf and both posts sections then stay hidden, and `/me/history` shows the `ErrorState` with Retry. A history write on an old server simply doesn't happen.
- **Clock skew:** `Played …` uses `timeAgo`, which clamps future times to `just now`. `updatedSincePlayed` is computed by the server, so the client clock can't flip it.

## 6. Test expectations

### Backend (`tests/f043.rs`)
- **Migration backfill:** a fixture with `play_events` for two users and an anonymous row, migrated from `0028`. `play_history` holds one row per (user, game) with the latest `created_at`, and nothing for the anonymous row. (If the harness can't migrate in steps, insert the events, run the migration's backfill statement directly and compare.)
- **Recording:**
  - a signed-in `POST /play` creates the row, and a second play 1 s later (deduplicated, count unchanged) still moves `last_played_at` forward;
  - an anonymous play writes nothing;
  - a play of an invisible game (404) writes nothing;
  - an older timestamp never overwrites a newer one (call `record_history` directly with an older `now`).
- **List:**
  - order `lastPlayedAt` desc, then id; `perPage` default 24 and clamped at 48; `page=x` → 400 `page must be an integer`; 401 without a token;
  - another user's unpublished game is hidden and not counted, your own draft is listed with `published: false`;
  - republishing brings the row back; deleting a game removes it;
  - `updatedSincePlayed` is true only after a bundle replace of a published game made after the play;
  - `total` is right both when the count query is skipped (short first page) and when it runs.
- **Remove and clear:** remove → 204 and gone; removing again → 204; removing an unknown id → 204; another user's rows are untouched by both; clear → 204 and the list is empty, while `play_events`, `games.plays`, `GET /api/games/{id}/stats` and scores are unchanged.
- **Game posts:**
  - newest first with the id tiebreak; `perPage` default 20, clamped at 50;
  - only posts attached to that game, not collection posts and not other games' posts;
  - a draft → 404 for others and 200 for the owner; an unknown game → 404 `Game not found` before a bad `page` is reported;
  - `canDelete`, `myHeart` per viewer; a post deleted → gone from the list and the count.
- **Collection posts:** the same rules; a private collection → 404 for others, 200 for the owner and for an admin.
- **Plan test** `f043_query_plans_with_statistics` (the `f033` pattern: populate users, games with some unpublished, at least 20,000 `play_history` rows and 20,000 posts split between game and collection attachments, then `ANALYZE` with STAT4). For both a connection opened before `ANALYZE` and one opened after, with real binds:
  - history page and count: the first `SEARCH` is `h USING … INDEX idx_play_history_user_last (user_id=?)`, `games` is searched by primary key, there is no `SCAN` and no `USE TEMP B-TREE`;
  - the history games load (`GAME_SELECT … json_each`): `g` and `u` are searched by primary key, with no `SCAN g` and no `SCAN u`;
  - game posts page: `SEARCH p USING INDEX idx_posts_game_created (game_id=?)`, `users` by primary key, no temp B-tree. The collection page is the same with `idx_posts_collection_created (collection_id=?)`;
  - deleting a game with posts sets their `game_id` to NULL (the FK action still works after the index swap).

### Frontend (vitest)
- **`history.test.ts`:** `isValidPlayHistoryItem` (missing game, missing owner username, non-string `lastPlayedAt` → false; a non-boolean `updatedSincePlayed` accepted); `playedText` (`Played just now`, `Played 2 days ago`, `""` for junk); `removedText`.
- **`ApiClient.f043.test.ts`:** URLs, methods and key order for the five methods (`listPlayHistory({ page: 1, perPage: 4 })` → `/api/users/me/history?page=1&perPage=4`, `removeFromPlayHistory("a/b")` encodes the id, `clearPlayHistory()` → `DELETE /api/users/me/history`, `listGamePosts("g1", { page: 2, perPage: 5 })`, `listCollectionPosts`).
- **`GameCard.f043.test.tsx`:**
  - without the new props, the output is unchanged (`Updated` badge within 7 days);
  - with `lastPlayedAt`: `Played 2 days ago` in a `time` element with `dateTime`;
  - `updatedSincePlayed` → `New version`, with its title and the link label `Play X, updated since you last played`;
  - recently updated but not since played → no badge;
  - `showStatus` draft wins;
  - `actions` render last in the body.
- **`PostCard.f043.test.tsx`:** `hideAttachment` hides the attachment card; `authorBadge="Creator"` renders `pf-badge pf-badge--creator` after the author link; both absent → unchanged.
- **`ContinuePlaying.test.tsx`:**
  - signed out → no request and nothing rendered;
  - signed in → one request with `page=1&perPage=4`, h2 `Continue playing`, `Play history →` → `/me/history`, at most 4 cards, invalid items dropped;
  - empty, error or 404 → nothing rendered;
  - signing in triggers the load.
- **`HomePage.f043.test.tsx`:** the shelf is the first section after the hero, before `Featured`; it is absent in the empty-platform state.
- **`PlayHistoryPage.test.tsx`:**
  - h1 `Play history`, the description, document title `Play history · Pixelforge Arcade`;
  - cards with `Played …` and Remove buttons named `Remove {title} from play history`;
  - Remove → `DELETE`, the card disappears, the status text is `Removed {title} from your play history.`, and focus goes to the next card's Remove button (and to the previous one when the last card goes);
  - removing the only item on page 2 navigates to page 1;
  - a Remove failure → toast and the card stays;
  - Clear history → dialog texts → `DELETE` → toast `Play history cleared`, empty state, focus on the h1; no Clear button when empty;
  - the empty state's texts and `Browse games`; a page past the end; `ErrorState` with retry; the unreadable error;
  - Pagination writes `?page=2` and focuses the h1;
  - signed out → login redirect with `next=/me/history`.
- **`AttachedPosts.test.tsx`** (both target types):
  - hidden while loading, when empty and on error;
  - the heading text with its count (`Posts about this game 3`), and the request `page=1&perPage=5`;
  - cards without attachment cards, and `Creator`/`Curator` only on the owner's posts;
  - `Show more posts` loads the next rows and focuses the first new card, with a failure showing `Couldn't load more: …` and retry;
  - deleting the last post leaves the emptied text and focuses the h2;
  - reloads on sign-in.
- **`GamePage` / `CollectionPage`:** the section sits between the collections shelf and Comments on the game page; on collection pages it is present only when public.
- **Updated suites:** as listed in § 4 frontend-dev 15.

### Desktop
As listed in § 4 desktop-dev, plus the `menu.rs` unit test.

### Manual end to end
1. Sign in and play two games. `/` shows Continue playing with the most recent first and `Played just now`. Play the first one again: it stays first.
2. As the creator of one of them, upload a new version. As the player, the card shows `New version`.
3. Open the user menu and choose Play history. Remove one game: focus lands on the next Remove button, and the home shelf no longer shows the game. Clear history: the empty state appears, and the game's play count and your scores are unchanged.
4. Sign out: no Continue playing on `/`, and `/me/history` asks you to log in.
5. On a game page, use `✎ Post about this` and post. Back on the game page, `Posts about this game 1` shows your post without the repeated game card. As the creator, your post shows `Creator`.
6. Make 7 posts about one game: 5 show, and `Show more posts` loads the other 2.
7. Post about a public collection: it appears on the collection page with `Curator` for the owner. Make the collection private: the section is gone for the owner and the page is 404 for others.
8. At 375 px: two-column cards, a full-width Remove button, and the Clear history button wraps under the title.
9. Desktop: View → Play History opens the page.

## Implementation notes (as shipped)
- **Backend:**
  - **Counted plays:** the history write reuses the play's `play_events.created_at` string, so one `now` covers both.
  - **Deduplicated plays:** the write runs straight after the dedupe check.
  - **Plan test:** `f043_query_plans_with_statistics` passes on connections opened both before and after `ANALYZE`. The plan helpers now live in `tests/common/mod.rs`.
  - **Cost:** release build, 20,000 users, about 600,000 history rows, 300,000 posts.

    | Request | Time |
    |---|---|
    | History page | 0.6–2.1 ms |
    | History, past the end | 7.5 ms |
    | Game or collection posts | about 0.6 ms |
    | `record_history` upsert | about 0.2 ms |

  - **Skipped count:** when the count query is skipped, `total` is the number of rows on the page. If a game is deleted between the page read and loading the games, that response can return one item fewer than `total`.
- **Frontend:**
  - **Play history page states,** in order: error, then `page > 1` with no raw items gives "No more games.", then `total > 0` with no valid items gives "Couldn't read your play history.", otherwise the empty state.
  - **Focus after a removal:** focus moves to the h1 when a removal empties a later page, or when more items remain and the page reloads.
  - **Clear history from `?page=2`:** shows the empty state without reloading page 1.
  - **"Show more posts":** if the list shrinks, `total` is clamped to the loaded count so the button can't loop.

## Review-fix additions (REVIEW-2026-12-11-14)
- **Load-more status (L1).** AttachedPosts, ScreenshotGallery, ProfilePosts and ProfileScreenshots share `LoadMoreStatus`, a `role="status"` paragraph in `common.tsx`. It stays mounted, and only its text changes.
  - **Failure:** if focus was on Load more (or on `<body>`), it moves to Retry. Retry hands focus back to the Load more button while it loads.
  - **Nothing new:** focus moves to the last item, and the status reads "No more posts." or "No more screenshots.". `total` is capped at the number loaded.
  - **Focus elsewhere** on the page is never moved.
  - **Shared helpers:** `loadMoreHasFocus` and `applyLoadMoreFocus`.
- **Play history refill (L2).** After a Remove, if rows exist past the current page, that page quietly reloads, so paging forward doesn't skip a game.
  - Only the latest refill is applied.
  - A refill is dropped if the page changes or Clear history runs first.
  - Games already removed are filtered out of a late response.
  - Focus after a Remove is chosen by game id.
