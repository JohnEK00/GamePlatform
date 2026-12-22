# F042a: Block users

Status: **shipped**. Size: **M**. Areas: backend, frontend, desktop (verification only). Engine: none.

F042 as pitched (block, plus hiding the blocked user everywhere they appear) is **L**: every list on the platform shows authored content. It is split in two:
- **F042a (this spec):** the block itself, every write it refuses (both directions), follow and notification cleanup, server-side filtering of what the platform *pushes or recommends* to the blocker (feed, notifications, people search, Explore creators, the spotlight, feed suggestions), and client-side collapsing of what the blocker *reads in threads and galleries* (posts, post replies, game comments, screenshots), a blocked-profile view, and Settings → Blocked users.
- **F042b (proposed, S):** a `Block @name` action on posts, replies and comments; hiding blocked curators' collections (Explore collections, collection search, tag pages, the game page shelf); and a `Blocked` state on follower and following lists. See ROADMAP.

Size breakdown:
- **backend:**
  - migration `0033_f042.sql` (`user_blocks` and two indexes);
  - a new `src/blocks.rs` (statements, `ensure_can_interact`, the block transaction) and `src/routes/blocks.rs` (four endpoints) with a new `Limit::Block`;
  - a 403 check in nine write paths, a guarded follow insert, and one check in the notification write path;
  - filters in four read paths (feed branch (b), feed suggestions, people search and its count, Explore creators and the spotlight) and `UserProfileResponse.blocked`;
  - a plan test with statistics present and an ignored cost test.
- **frontend:**
  - a block store (`BlocksProvider`), the profile `Block`/`Unblock` controls with a confirm dialog, and a blocked-profile notice;
  - collapsed placeholders for posts, post replies, comments and screenshot tiles by blocked users;
  - a `Blocked` state on follow buttons, Settings → Blocked users with pages, and two Help entries.
- **desktop:** one verification test. No source changes.

Contracts: `docs/API.md` § F042 additions, `docs/ARCHITECTURE.md` § F042 additions, `docs/GAME_FORMAT.md` § F042 additions (none).

Depends on: F002 (follows, feed), F006/F017/F020 (comments), F007/F018/F021/F024/F031 (notifications and mutes), F005/F015 (screenshots), F008 (collections), F028 (profiles), F030/F031/F036/F038/F043 (posts), F032/F035 (creators snapshot and spotlight), F033/review 14/review 15 (people search and its gate). All shipped.

**Migration: `0033_f042.sql`.** The next free number becomes `0034`.

**Not folded in:** F046 (@mentions) runs next and inherits the rules in § 0.18. F049/F050 stay the following quality round.

## 0. Decisions on ambiguities (read first)
Tests assert the texts, orders, ids and attributes below verbatim. `·` is U+00B7, `…` is U+2026 and `’` is never used (texts use the ASCII apostrophe `'`). `{u}` is the other user's `username` (as stored, not lowercased). "A" is the blocker and "B" the blocked user throughout.

### 0.1 Scope
- **In:** `PUT`/`DELETE /api/users/{username}/block`, `GET /api/users/me/blocks` (paged list), `GET /api/users/me/blocks/ids` (all ids, for the client), `UserProfileResponse.blocked`, the write refusals in § 0.3, the block-time cleanup in § 0.4, the server filters in § 0.6, and the UI in § 0.12–§ 0.16.
- **Out (F042b or later):**
  - blocking from a post, reply or comment (in F042a you block from the profile; every collapsed item links to it);
  - hiding B's collections anywhere (Explore collections, search, tag pages, the game page "Featured in collections" shelf);
  - a `Blocked` state on other people's follower and following lists;
  - "mute a user" (hide without blocking);
  - removing B's existing hearts, replies, comments, screenshots or collection entries.

### 0.2 The two rules
A block is one row `(A, B)`. It has two independent effects:
1. **No interaction, both directions.** While the row exists, neither A nor B can start a new interaction with the other: follow, reply, heart, comment, post a screenshot to the other's game, add the other's game to a collection, attach the other's game or collection to a post, and (F046) notify by mention. This is checked on the server for both users, whoever blocked whom.
2. **Hiding, one direction.** Only A's view changes. B's content is removed from what the platform pushes or recommends to A, and collapsed where A reads it. B's view of A is unchanged: everything A made is public, and B could see it signed out anyway.

| Effect | Direction | Where it is enforced |
|---|---|---|
| Can't follow | both | server (403; guarded insert) |
| Can't reply to posts, or answer the other's reply in any thread | both | server (403) |
| Can't heart posts or comments | both | server (403) |
| Can't comment on the other's games, start or reply in the other's comment thread, or answer the other's comment | both | server (403) |
| Can't post a screenshot to the other's game | both | server (403) |
| Can't add the other's game to a collection (add or create-with-game) | both | server (403) |
| Can't attach the other's game or collection to a post | both | server (403) |
| No notifications caused by the other (every kind, including F046 `mention`) | both | server (notification write path) |
| Existing follows removed | both | server, at block time |
| B's notifications in A's inbox deleted | A's inbox only | server, at block time |
| B's game events missing from A's feed | A only | server (feed branch (b)) |
| B missing from people search, Explore creators, the spotlight | A only | server |
| B missing from feed suggestions | both (A never sees B, B never sees A) | server |
| B's posts, post replies, comments and screenshots collapsed | A only | client (§ 0.13) |
| B's profile sections behind `View profile` | A only | client (§ 0.12) |

### 0.3 Writes refused
- **Response:** 403 `forbidden` with the message **`You can't interact with this user`**, identical for every endpoint and both directions. It never says who blocked whom.
- **Check:** `blocks::ensure_can_interact(state, actor_id, others)` runs `BLOCKED_EITHER_SQL` once per distinct other user (skipping the actor and `None`). The first blocked pair → 403.
- **Where in each handler** (after the existing 401/404/429 steps, so a blocked user learns nothing about targets that don't exist; before any write; endpoints that validated the body first keep that order, see the implementation notes):

| Endpoint | Others checked | Position |
|---|---|---|
| `PUT /api/users/{username}/follow` | the target | after `target_for` (rate limit, 404, self 422), before the already-following check. The insert is also guarded (`FOLLOW_INSERT_SQL`); 0 rows and still not following → 403. |
| `PUT /api/posts/{id}/heart` | the post's author | after the own-post 422 |
| `PUT /api/comments/{id}/heart` | the comment's author | after the own-comment 422 |
| `POST /api/posts/{id}/replies` | the post's author; the `replyToId` reply's author | after the `replyToId` lookup (404), before the lock check |
| `POST /api/games/{id}/comments` | the game's owner; for a reply also the thread root's author and the parent's author | after the parent lookup (404), before the F017 lock and F020 slow-mode steps. A new thread checks the owner only, after the F020 mode step. |
| `POST /api/games/{id}/screenshots` | the game's owner | after visibility and `Limit::Screenshot`, before the multipart body is processed |
| `POST /api/posts` | the attached game's owner, or the attached collection's owner | after the attachment is resolved (404/422), before the F038 image rules |
| `PUT /api/collections/{id}/games/{gameId}` | the game's owner | after the collection owner check and the game lookup |
| `POST /api/collections` with `gameId` | the game's owner | after the game lookup, before the insert |

- **Never refused:** un-follow, un-heart, deleting your own content, reporting, rating, favoriting, playing, scores, featuring a game on your profile (F029), viewing anything, and every owner or admin moderation tool (delete, pin, unpin, lock, unlock, comment settings, clear profile). A game owner can still delete, pin or lock B's comments on their game; the F018 `pinned` notification to B is suppressed (§ 0.5).
- **Races:** follows are race-free (the guarded insert and the block transaction both take the write lock). Other interactions use the pre-check: an interaction that commits in the same instant as the block can land, and is treated like one made before it.

### 0.4 What happens at block time (`PUT /api/users/{username}/block`)
One `BEGIN IMMEDIATE` transaction:
1. Already blocked (`BLOCKED_ONE_SQL`) → commit, 200 `{ blocked: true }`, nothing else changes.
2. `BLOCK_INSERT_SQL` (guarded by the 1,000 cap). 0 rows → rollback, 422 `You can block at most 1000 users`.
3. **Follows, both directions:** `UNFOLLOW_PAIR_SQL` for (A → B) and (B → A). The F033 triggers keep `followers_count` right. When (A → B) existed, A's `follow` event in B's inbox is retracted with the existing unfollow rule (`notif::retract`, unread only). (B → A)'s event goes in step 4.
4. **A's inbox:** `PURGE_EVENTS_SQL` deletes every `notification_events` row with actor B in A's notifications, read or unread, of every kind. The `notification_events_last_gone` trigger deletes notifications left empty. Coalesced ones keep their other actors.
5. Commit → 200 `{ blocked: true }`.

Not changed: hearts and their counts, `reply_count`, comment heart counts, posts, replies, comments, screenshots, collections and their entries, ratings, favorites, scores, activity events, F018 mutes, B's inbox (except the step 3 retraction).

### 0.5 Notifications and F018 mutes
- **Write path:** `try_notify` runs `BLOCKED_EITHER_SQL(recipient, actor)` as its first statement inside its `BEGIN IMMEDIATE`. When blocked it commits and returns: no insert and no restore of a retracted event. This covers every current kind and F046 `mention`.
- **`gamePublished` fan-out:** unchanged. It goes to followers only, and a block removes the follow in both directions in the same write lock.
- **Already sent:** removed from A's inbox at block time (§ 0.4 step 4). Desktop OS notifications already shown can't be withdrawn.
- **Unblock** restores nothing.
- **Mutes:** blocks and F018 mutes are independent. A block isn't a setting and has no switch. It is checked before the settings and mute checks, and the Muted list doesn't show blocks.

### 0.6 Where hiding happens, and why
Hiding is A's view preference, not access control: everything B made is public, and visible signed out. So:
- **The server filters** what it **pushes or recommends** to A, where a client can't fix paging or counts: the feed, notifications, people search and its count, Explore creators (with a correct `total`), the spotlight, and feed suggestions.
- **The client collapses** what A **reads** in a list or thread that someone else's content defines: post cards, post replies, comments and screenshot tiles. Thread structure, counts and paging stay intact, and A can press `Show`. Every thread and list statement, its plan and its viewer-independence stay as they are.

| Read surface | F042a handling | Statement change |
|---|---|---|
| `GET /api/feed` branches (a), (c), (d) | none needed: they go through `follows`, which a block empties both ways | none |
| `GET /api/feed` branch (b) (favorited games' publish/update events) | B's events dropped for A | `NOT EXISTS (… user_blocks INDEXED BY sqlite_autoindex_user_blocks_1 …)` on `e.actor_id` |
| `GET /api/feed/suggestions` (both queries) | users A blocked and users who blocked A dropped | two `NOT IN` subqueries, each `INDEXED BY` |
| `GET /api/search/people`, `GET /api/search` people count | users A blocked dropped (`total` and the count match) | `NOT EXISTS (… INDEXED BY sqlite_autoindex_user_blocks_1 …)` on `u.id` |
| `GET /api/creators` | users A blocked dropped; `total` = snapshot size minus A's blocked creators | none (Rust, after `BLOCKED_IDS_SQL`) |
| `GET /api/creators/spotlight` | the day's pick blocked by A → `creator: null, games: []` | none (`BLOCKED_ONE_SQL`) |
| Notifications (list, unread count) | purged at block time and suppressed on write | none |
| `GET /api/users/{u}` | adds `blocked` | `BLOCKED_ONE_SQL` |
| Posts (profile, game, collection, permalink, pinned, feed `postCreated`) | client collapse | none |
| Post replies, game comments and replies | client collapse | none |
| Game screenshot gallery | client collapse (tile placeholder) | none |
| Collections (all), tag pages, follower/following lists | unchanged in F042a (F042b) | none |

Anonymous viewers bind `NULL` as the viewer: `blocker_id = NULL` never matches, so the filter is a no-op.

### 0.7 Snapshots, caches and previews
- **Creators snapshot (F035/F032):** unchanged and viewer-independent. `list_creators` loads the viewer's blocked ids (≤ 1,000, `BLOCKED_IDS_SQL`) only when signed in, and pages over the snapshot's sort order skipping them (`CreatorsSnapshot::page_excluding`). Anonymous and block-free viewers take today's path.
- **Spotlight memo:** unchanged (one pick per UTC day for everyone). A viewer who blocked the pick gets no spotlight that day; the home section hides as it does for `creator: null`.
- **Explore collections and tags snapshots:** unchanged; blocks don't apply to them in F042a.
- **F041 previews and their 60 s cache:** unchanged and never viewer-dependent. A crawler has no viewer, so blocks never affect a preview, and a block doesn't clear the cache.

### 0.8 What B sees, and privacy
- B is **never notified**, and nothing in any response says that someone blocked B:
  - `UserProfileResponse.blocked` is only the **viewer's own** block of that profile;
  - the lists and ids endpoints return only the caller's own blocks;
  - no endpoint lists who blocked a user, admins included.
- B sees A's profile, posts, games and comments exactly as before (people search and Explore creators still list A for B).
- What B can notice, and the spec accepts: an interaction with A fails with the generic 403; B no longer follows A (and A no longer follows B); and A is missing from B's feed suggestions.
- Blocks are stored only in `user_blocks`. They aren't in reports, admin rows, logs at `info` or above, previews, exports or the feed.

### 0.9 Admins
- Anyone can block anyone except themselves, **including admins**, and admins can block.
- A block never limits moderation:
  - admins (and game owners on their games, F017/F020) keep every delete, pin, lock and settings tool on B's content;
  - reports are never refused;
  - `/admin` and its report rows are never filtered by the admin's own blocks.
- An admin's own social actions (follow, reply, heart, comment) follow the block rules like anyone's. The F020 owner and admin exemptions from comment modes don't bypass a block.

### 0.10 Limits
- **At most 1,000 blocks** per user (`BLOCKS_MAX`). The 1,001st → 422 `You can block at most 1000 users`.
- **`Limit::Block`: 60 per 10 minutes per user**, shared by `PUT` and `DELETE …/block` (the `Limit::Follow` shape). A 429 has `Retry-After`. It is charged before the user lookup, as follows do.
- The two reads (`GET /api/users/me/blocks`, `…/ids`) have no rate limit (own-data reads, like F043 history).

### 0.11 Unblocking (`DELETE /api/users/{username}/block`)
- Idempotent: 200 `{ blocked: false }` whether or not a block existed.
- It restores nothing: no follows, notifications or content changes. Both users can follow and interact again at once. Hidden content shows again in A's client.

### 0.12 Profile UI (`ProfileHeader`, `ProfilePage`)
- **Who sees the controls:** signed in, not your own profile, and the server supports blocks (the block store isn't `unsupported`, § 0.15).
- **Not blocked:** the actions row is `Follow`, `Copy link`, a ghost small button **`Block`**, then `⚑ Report` (order since UI-POLISH-2 § 7) (`aria-label="Block @{u}"`, `aria-haspopup="dialog"`).
- **Block dialog** (`BlockDialog`, `useModal`, `role="dialog"`, `aria-modal="true"`, labelled by its `h2`):
  - `h2`: **`Block @{u}?`**
  - a list of three points:
    1. `You'll stop following each other, and neither of you can follow the other.`
    2. `Neither of you can reply to, heart or comment on the other's posts, comments and games.`
    3. `Their posts, replies, comments and screenshots will be hidden from you, and you won't get notifications from them.`
  - a muted note: `They won't be notified, but they may notice they can't follow you or reply to you. You can unblock them at any time in Settings.`
  - buttons: **`Block`** (`pf-btn--danger`, primary position) and **`Cancel`**. Initial focus is on `Cancel`. Escape, `Cancel` and the backdrop close it, and focus returns to `Block`.
  - While the request runs, `Block` shows a spinner and both buttons ignore clicks. An error shows inside the dialog as an `Alert` with the server message (429: `Slow down — try again in {n}s`), and the dialog stays open.
- **After a successful block:**
  - the dialog closes and the toast `Blocked @{u}.` shows;
  - the follow store gets `following: false` for `{u}`, and the shown follower count drops by 1 if A was following;
  - the notifications provider runs `refresh()`, so the bell count drops at once;
  - the profile switches to the blocked view below, and focus moves to the notice heading.
- **Blocked view** (when `profile.blocked` or the store says blocked):
  - the actions row is `Unblock` (ghost, `aria-label="Unblock @{u}"`), `Copy link`, `⚑ Report`. There is no `Follow` and no `Block`;
  - between the header and the section tabs: a notice `section.pf-blocked-notice` (`aria-labelledby` its `h2`):
    - `h2` (`tabIndex={-1}`): `You blocked @{u}`;
    - `p`: `Their posts, replies and comments are hidden from you. Viewing their profile won't unblock them.`;
    - button `View profile`.
  - The section tabs and the outlet aren't rendered until `View profile` is pressed. After that they render inside `BlockRevealProvider` (§ 0.13), so nothing on this profile is collapsed. The choice lasts until you leave the profile (a new `username`).
- **Unblock** (no confirmation): `DELETE`, toast `Unblocked @{u}.`, the normal view returns, and focus moves to the `Block` button. An error toasts `Couldn't unblock` with the message.
- Signed-out visitors and B see no block controls and no notice.

### 0.13 Collapsed items (`BlockedItem`)
- **Rule:** an item whose author is in the viewer's block store, outside a `BlockRevealProvider`, renders a placeholder instead of the item:
  ```html
  <div class="pf-blocked-item" data-kind="post|reply|comment|screenshot">
    <p class="pf-muted pf-small">Hidden: you blocked @{u}.</p>
    <button type="button" class="pf-linkbtn" aria-label="Show {kind} by @{u}">Show {kind}</button>
  </div>
  ```
  `{kind}` is `post`, `reply`, `comment` or `screenshot`. Pressing `Show` renders the real item in place for the rest of the component's life and moves focus to the item's root (its `article`, or the tile button).
- **Where:**
  - `PostCard` (every use: profile, game and collection Posts sections, feed, pinned slot, permalink);
  - `PostReplyItem` (F031 threads);
  - `CommentItem` (top-level and replies). A collapsed top-level comment keeps its replies by other people visible below it;
  - `ScreenshotGallery` tiles (the tile keeps its grid cell; the placeholder fills it).
- **PostPage:** when the permalink post's author is blocked, the post **and its thread** are one placeholder (`kind` `post`). `Show post` reveals both. A `?reply=` deep link is honoured after the reveal.
- **Never collapsed:** your own content, games and game cards, collections, notifications (already purged), report rows on `/admin`, and anything inside `BlockRevealProvider`.
- Reply counts, heart counts, "Replying to @{u}" lines and paging are unchanged.

### 0.14 Settings → Blocked users (`BlockedUsers`)
- **Placement:** a `section.pf-panel#pf-blocked-users` after the Notifications section, `h2` `Blocked users` (`tabIndex={-1}`).
- **Intro text:** `People you block can't follow you or reply to, heart or comment on your posts, comments and games, and you won't see their posts, replies or comments. They aren't notified.`
- **List:** `GET /api/users/me/blocks?page={p}&perPage=20`, newest block first. Each row (`li.pf-blocked-list__row`) shows:
  - avatar (24 px), display name (a link to `/u/{u}`) and `@{u}`;
  - `Blocked <time>{date}</time>`, formatted with `formatDate`;
  - a ghost small button `Unblock`, `aria-label="Unblock @{u}"`.
- **Pages:** the shared `Pagination` when `total > 20`. Changing page focuses the heading.
- **States:**
  - loading: `Spinner` labelled `Loading blocked users`;
  - empty: `You haven't blocked anyone.`;
  - error: `LoadError` `Couldn't load blocked users.` with Retry;
  - 404 (an older server): the whole section isn't rendered.
- **Count line:** `{total} of 1,000` from 900 blocks on.
- **Unblock from the list:** no confirmation. The row is removed, `total` drops by 1, the store is updated and the toast `Unblocked @{u}.` shows. Focus moves to the next row's `Unblock`, else the previous one, else the heading (the F018 `MutedList` rule). When the last row of a page above 1 is removed, the previous page loads.

### 0.15 The block store and follow buttons
- **`BlocksProvider`** (inside `FollowProvider` in `WebGameProviders`):
  - When signed in, it loads `GET /api/users/me/blocks/ids` once per user.
  - A 404 sets `unsupported` (no block UI anywhere). Another error is retried on the next `block`/`unblock` or remount, and it never blocks rendering. While the ids are loading, nothing is collapsed.
  - Signing out or switching user clears it.
- **API:** `supported`, `isBlocked(userId)`, `block(user: UserRef)`, `unblock(user: UserRef)`, and `seed(userId, blocked)` (from `UserProfileResponse.blocked`). `block`/`unblock` call the API and then update the set (not optimistic: the dialog shows the request in progress).
- **`FollowButton`** gains an optional `userId`. When it is given and blocked, the button renders `<span class="pf-badge pf-follow-blocked">Blocked</span>` instead (not focusable).
  - Pass it from `PersonRow`, `CreatorCard`, `FeedPage` suggestions and the `GamePage` owner follow. These lists are already server-filtered; the badge covers blocks made in this session.
  - `ProfileHeader` doesn't use it: it has the blocked view.
- **Error toasts:** no new mapping is needed. A 403 shows the server message through the existing `errorMessage` paths (for example `Couldn't follow` with `You can't interact with this user`).

### 0.16 Help (`pages/HelpPage.tsx`, topic `reporting`)
Two entries are added after the existing ones:
- **`How do I block someone?`** `Open their profile and choose Block. You can see and unblock everyone you've blocked in Settings → Blocked users.`
- **`What happens when I block someone?`** `You stop following each other, and neither of you can follow, reply to, heart or comment on the other's posts, comments and games. Their posts, replies and comments are hidden from you (you can still choose Show), and you won't get notifications from them. They aren't notified. Blocking doesn't remove anything they already posted; report it if it breaks the rules.`

### 0.17 Desktop
- No source, menu or capability changes. The UI comes from `@webgame/ui`, and requests go to the configured server.
- OS notifications (F007) follow from the server: nothing is written for B's actions, so nothing is shown.

### 0.18 F046 forward rules (normative for the F046 spec)
- A `mention` notification is never written when a block exists either way. `try_notify` already guarantees this; F046 must route mentions through it.
- Text that mentions a user you blocked, or who blocked you, is still accepted and still links (mentions resolve public usernames). Only the notification is suppressed.
- The `@` autocomplete leaves out users the author blocked and users who blocked the author (the § 0.6 suggestions filter, both directions).
- A mention inside an item that is collapsed for the viewer stays collapsed with the item.

### 0.19 Responsive behaviour
- The profile actions row wraps as today. The `Block`/`Unblock` button is last before the wrap.
- The dialog is full width below 480 px (the existing `.pf-modal` rule).
- Placeholders are one line at any width, and the screenshot tile placeholder is centred in the cell.
- At 375 px the Blocked users rows stack the name and date under the avatar, with `Unblock` on the right.

## 1. Goal and user stories
**Goal:** give every player a personal safety tool that works at once, without an admin. It stops someone from reaching you and takes them out of your view, without telling them.

- As a player being harassed in my post replies, I block the harasser from their profile. They can no longer reply to me, heart my posts or follow me, and I stop getting notifications from them.
- As a creator, I block someone. They can't comment on my games or post screenshots there, and their old comments are collapsed for me, but I can still delete them.
- As a blocker, I can still open a hidden reply with `Show` when I need to report it.
- As a blocker, I see who I've blocked in Settings and can unblock them.
- As a blocked user, I'm not told. I can still see public content, but my attempts to interact fail with a neutral message.
- As an admin, blocks never stop me from moderating.

## 2. UX notes
- One entry point (the profile) keeps F042a small. Every collapsed item names the user, and the name is one click from their profile and its `Unblock`.
- The confirm dialog states both directions and says honestly that the other person may notice.
- Nothing is silently removed from a thread or gallery: a placeholder keeps the conversation readable and paging consistent.
- No new routes, no new icons and no animations. Existing tokens only.

## 3. Contract changes (summary; normative text lives in docs/)
- **API.md § F042 additions:**
  - types `BlockResponse`, `BlockedUser`, `BlockedIds`; `UserProfileResponse.blocked`;
  - endpoints `PUT`/`DELETE /api/users/{username}/block`, `GET /api/users/me/blocks`, `GET /api/users/me/blocks/ids`;
  - the 403 rule and its message on nine write endpoints;
  - the changed reads (feed, suggestions, people search and count, creators, spotlight, notifications);
  - `Limit::Block`; privacy.
- **ARCHITECTURE.md § F042 additions:** migration `0033_f042.sql` (normative SQL), `src/blocks.rs`, the statements with their index forms, the block transaction, the notification hook, the creators exclusion, the plan and cost tests, the UI modules and ownership.
- **GAME_FORMAT.md § F042 additions:** none.

## 4. Per-area tasks

### backend-dev (`backend/**`)
1. **Migration** `migrations/0033_f042.sql`: copy ARCHITECTURE § F042 "Migration" verbatim. Never edit `0001`–`0032`.
2. **`src/blocks.rs`** (new; `pub mod blocks;` in `lib.rs`):
   - constants `BLOCKS_MAX: i64 = 1000`, `BLOCKED_MESSAGE: &str = "You can't interact with this user"`;
   - the SQL constants from ARCHITECTURE § F042 (`BLOCKED_EITHER_SQL`, `BLOCKED_ONE_SQL`, `BLOCK_COUNT_SQL`, `BLOCK_INSERT_SQL`, `UNBLOCK_SQL`, `UNFOLLOW_PAIR_SQL`, `PURGE_EVENTS_SQL`, `BLOCKS_PAGE_SQL`, `BLOCKED_IDS_SQL`, `FOLLOW_INSERT_SQL`) and `pub fn not_blocked_by(viewer_param: &str, user_col: &str) -> String` (the `NOT EXISTS` fragment);
   - `pub async fn blocked_either(conn: &mut SqliteConnection, a: &str, b: &str) -> sqlx::Result<bool>` and a pool variant;
   - `pub async fn has_blocked(db, blocker: &str, blocked: &str) -> AppResult<bool>`;
   - `pub async fn blocked_ids(db, blocker: &str) -> AppResult<Vec<String>>`;
   - `pub async fn ensure_can_interact(state: &AppState, actor: &str, others: &[Option<&str>]) -> AppResult<()>`: distinct, skips `actor` and `None`, 403 `AppError::Forbidden(BLOCKED_MESSAGE.into())` on the first blocked pair;
   - `pub async fn block(state, blocker: &str, blocked: &str) -> AppResult<()>`: the § 0.4 transaction.
3. **`src/ratelimit.rs`:** `Limit::Block`, doc `/// F042 block + unblock (`PUT`/`DELETE …/block`, shared): 60 per 10 min, per user`, quota `(60, Duration::from_secs(600))`.
4. **`src/routes/blocks.rs`** (new; `pub mod blocks;`):
   - serde types `BlockResponse { blocked: bool }`, `BlockedUser { user: UserRef, blocked_at: String }`, `BlockedIds { ids: Vec<String> }` (camelCase);
   - `put_block` (🔒): auth → `limit_user(Limit::Block)` → `resolve_user_id` (404 `User not found`) → self → 422 `You can't block yourself` → `blocks::block` → 200;
   - `delete_block` (🔒): auth → limit → 404 → self 422 → `UNBLOCK_SQL` → 200 `{ blocked: false }`;
   - `list_blocks` (🔒): `parse_paging(page, perPage, 20)`, `perPage` clamped to 1–100 → `BLOCKS_PAGE_SQL` → total (`BLOCK_COUNT_SQL`, skipped when page 1 is short, the `total_from_page` rule) → `Page<BlockedUser>`;
   - `list_block_ids` (🔒): `BLOCKED_IDS_SQL` → `BlockedIds`.
5. **`src/routes/mod.rs`:**
   - `.route("/users/me/blocks", get(blocks::list_blocks))`;
   - `.route("/users/me/blocks/ids", get(blocks::list_block_ids))`;
   - `.route("/users/{username}/block", put(blocks::put_block).delete(blocks::delete_block))`.
6. **Write paths** (§ 0.3 table, positions verbatim):
   - `routes/follows.rs`: `put_follow` calls `ensure_can_interact`, then inserts with `FOLLOW_INSERT_SQL`. When that inserts 0 rows, re-check `is_following`: true → 200 as today; false → 403.
   - `routes/posts.rs`: `heart_post` and `create_post` (attachment owner: `game.owner_id`, `c.owner_id`).
   - `routes/post_replies.rs`: `create_post_reply` (post author, `reply_to_user`). Load the replied-to author even when it is the caller, and skip the caller in the check.
   - `routes/comments.rs`: `heart` (comment author) and `create_comment` (game owner; root author; parent author). Extend the parent lookup to return the root's `user_id`.
   - `routes/screenshots.rs`: `create_screenshot` (game owner).
   - `routes/collections.rs`: `put_collection_game` and `create_collection` with `gameId` (game owner).
7. **`src/notifications.rs` `try_notify`:** the first statement after `BEGIN IMMEDIATE` is `blocks::blocked_either(&mut tx, recipient, actor)`. When true, commit and return `Ok(())`. Doc comment names F042.
8. **Read paths:**
   - `routes/feed.rs` `FEED_SQL` branch (b): append `AND NOT EXISTS (SELECT 1 FROM user_blocks bl INDEXED BY sqlite_autoindex_user_blocks_1 WHERE bl.blocker_id = ?1 AND bl.blocked_id = e.actor_id)` after `AND e.actor_id <> ?1`. Update the doc comment.
   - `routes/feed.rs` `get_suggestions`: both inner queries gain the two `NOT IN` lines from ARCHITECTURE § F042.
   - `routes/search.rs`: `PEOPLE_WHERE` becomes `fn people_where(viewer_param: &str) -> String`: the `LIKE` condition `AND` `blocks::not_blocked_by(viewer_param, "u.id")`. `people_page_sql()` uses `?6`, and `people_total_sql()` and `people_capped_sql()` use `?4`. `people` binds the viewer id (or `NULL`). `counts` takes the viewer id and binds it for the people count. Other search types are unchanged.
   - `routes/creators.rs` `list_creators`: when signed in, `blocks::blocked_ids`. If it's non-empty, use `snap.page_excluding(sort, offset, per_page, &set)` and `total = snap.len() - snap.count_present(&set)`. Otherwise today's path.
   - `creators_snapshot.rs`: `page_excluding` and `count_present` (both O(snapshot) over the sort order, with no allocation beyond the page).
   - `routes/creators.rs` `get_spotlight`: when signed in and `has_blocked(viewer, creator.user.id)` → `creator: None`, `games: []` (same `day`).
   - `routes/users.rs` `get_user`: `blocked` = `has_blocked(viewer, id)` when signed in and not yourself, else `false`.
9. **`backend/README.md`:** the `Limit::Block` row and a "Blocks" note (one table, private, no admin view).
10. **Existing tests:** add `"blocked": false` wherever suites compare a whole `UserProfileResponse`. `tests/review2.rs` (feed plan) and `tests/f033.rs` (people plans) must keep passing unchanged, apart from the new bind for people statements.
11. **`tests/f042.rs`** (§ 6).

**Acceptance:** from `backend/`: `CARGO_INCREMENTAL=0 cargo test -j 2` (every suite), `cargo clippy --all-targets -- -D warnings`, `cargo fmt --check`, then `cargo test --release --test f042 -- --ignored --nocapture f042_cost` with its numbers in the hand-off. No new crates.

### frontend-dev (`packages/ui/**`, `apps/web/**`)
1. **Types** (`api/types.ts`, exported): `BlockResponse`, `BlockedUser`, `BlockedIds`; `UserProfileResponse.blocked?: boolean` (doc: "F042. Older servers omit it: not blocked.").
2. **Client** (`api/client.ts`): `blockUser(username)` → `PUT /api/users/{u}/block`; `unblockUser(username)` → `DELETE`; `listBlockedUsers({ page, perPage })`; `listBlockedIds()`. Usernames are `encodeURIComponent`-ed.
3. **Pure helpers** `blocks.ts` (new): `BLOCKS_MAX = 1000`, `BLOCKS_PER_PAGE = 20`, `BLOCKS_COUNT_FROM = 900`, `BLOCKED_SERVER_MESSAGE`, every § 0.12–§ 0.14 text as a constant or function (`blockDialogTitle(u)`, `BLOCK_DIALOG_POINTS`, `BLOCK_DIALOG_NOTE`, `blockedToast(u)`, `unblockedToast(u)`, `hiddenItemText(u)`, `showItemLabel(kind)`, `showItemAriaLabel(kind, u)`, `blockedNoticeTitle(u)`, `BLOCKED_NOTICE_TEXT`, `BLOCKED_USERS_INTRO`, …), `blocksCountText(total)` (`"{total} of 1,000"` with `formatCount`), and `isValidBlockedUser(x)`.
4. **Components:**
   - **`components/Block.tsx`** (new): `BlocksProvider`, `useBlocks()`, `BlockRevealProvider`, `useBlockedCollapse(authorId)` → `{ collapsed, show }`, `BlockedItem`, `BlockDialog`, `BlockControls` (the profile `Block`/`Unblock` button and the dialog).
   - **`components/BlockedUsers.tsx`** (new): § 0.14.
   - **`WebGameApp.tsx`:** `BlocksProvider` inside `FollowProvider`.
   - **`components/ProfileHeader.tsx`:** `BlockControls` and the blocked actions row (§ 0.12). It seeds the store from `profile.blocked`.
   - **`pages/ProfilePage.tsx`:** the notice and the `View profile` gate. The outlet goes inside `BlockRevealProvider` after `View profile`.
   - **`components/PostCard.tsx`, `components/PostThread.tsx` (`PostReplyItem`), `components/CommentItem.tsx`, `components/ScreenshotGallery.tsx`:** the § 0.13 placeholder through `useBlockedCollapse`.
   - **`pages/PostPage.tsx`:** the combined post-and-thread placeholder. The F048 opt-out for `?reply=` applies only once revealed.
   - **`components/Follow.tsx`:** the `userId` prop and the `Blocked` badge. Pass `userId` from `PersonRow`, `CreatorCard`, `FeedPage` and `GamePage`.
   - **`pages/SettingsPage.tsx`:** `BlockedUsers` after `NotificationSettingsSection`.
   - **`pages/HelpPage.tsx`:** § 0.16.
5. **Styles** (`styles.css`): `.pf-blocked-item` (with `[data-kind="screenshot"]` centred in the tile), `.pf-blocked-notice`, `.pf-blocked-list` (`__row`, `__text`, `__date`), `.pf-follow-blocked`, `.pf-block-dialog` (list spacing), and the § 0.19 375 px rule. Existing tokens only.
6. **Exports** (`index.ts`): the new components, hooks, `blocks.ts` exports and types.
7. **README** (`packages/ui/README.md`): a "Blocking" note (the store, the reveal provider, where items collapse).
8. **Tests** (§ 6). Don't weaken any F030/F031/F036/F038/F048 assertion. Update snapshots and fixtures that build `UserProfileResponse` only by adding `blocked: false` where a test needs it.

**Acceptance:** `npm test -w @webgame/ui` (twice), `npm run typecheck -w @webgame/ui`, `npm run build:ui`, `npm run build:web`, `npm test -w @webgame/desktop`.

### desktop-dev (`apps/desktop/**`)
1. **`src/__tests__/f042.desktop.test.tsx`**, following `f038.desktop.test.tsx` (real `App`, hash router, `SERVER_STORAGE_KEY` = `http://192.168.1.5:8080`, mocked `fetch` and Tauri, signed in as `mia`). Skip it with `HAS_F042_UI = "BlockedUsers" in ui` until the built UI has it. Assert:
   - on `#/u/sam` (`blocked: false`): a `Block` button labelled `Block @sam`. Clicking it opens a dialog with the `h2` `Block @sam?` and focus on `Cancel`. Clicking `Block` sends `PUT http://192.168.1.5:8080/api/users/sam/block`, the dialog closes, the `h2` `You blocked @sam` has focus, and `Unblock` is shown;
   - on `#/settings` (with `GET /api/users/me/blocks` returning one row for `sam`): the `h2` `Blocked users`, a row with `@sam` and `Unblock` labelled `Unblock @sam`. Clicking it sends `DELETE …/api/users/sam/block` and shows `You haven't blocked anyone.`;
   - on `#/p/p1` (a post by `sam`, with `sam` in `GET /api/users/me/blocks/ids`): `Hidden: you blocked @sam.` and a `Show post` button; clicking it shows the post body.
2. No source, menu or README changes.

**Acceptance:** `npm run build -w @webgame/desktop`, `npm test -w @webgame/desktop`, `cd apps/desktop/src-tauri && cargo test` and `cargo clippy --all-targets -- -D warnings`.

### engine-dev
None. Not dispatched.

### Docs (project-manager, after the round)
- README "Features": the Social bullet gains "block users (private; stops follows, replies, hearts, comments and notifications both ways, and hides their posts and comments from you; manage them in Settings)".
- ROADMAP: F042 → shipped (as F042a); F042b stays proposed.

### Sequencing
- backend-dev and frontend-dev run in parallel against API § F042 (the frontend mocks the endpoints).
- desktop-dev runs after frontend-dev, because its test needs the built `@webgame/ui`.

## 5. Edge cases and security
- **Privacy:** no endpoint returns another user's blocks or "blocked by". The 403 text is the same for both directions and all endpoints. Logs at `info` or above never contain block pairs.
- **Probing:** a user could try interactions to learn whether they're blocked. That is inherent to blocking and is accepted (§ 0.8). The 403 comes after 404/429, so a block can't be used to probe whether targets exist.
- **Abuse of block as a weapon:**
  - A blocks B, then posts about B: B can't reply to that post, but can report it, and admins act on it.
  - "Block, then reply to B's old post" is refused both ways, so A can't get the last word in B's threads.
- **Block churn:** block and unblock to force-remove a follower (a "soft block") is allowed. `Limit::Block` bounds it, and it never notifies anyone.
- **Follow invariant:** after a block commits, no `follows` row exists in either direction, and none can be inserted while the block exists (the guarded insert under the same write lock). The feed's branches (a), (c) and (d) rely on this.
- **Races:** an interaction pre-checked just before a block commits can land (§ 0.3). The notification it triggers then hits the `try_notify` check and is dropped, unless it committed first, in which case the block's purge removes it.
- **Deleted users:** both foreign keys cascade. `idx_user_blocks_blocked` supports the blocked-side cascade.
- **Self:** 422 on block and unblock. The `CHECK` makes self-blocks impossible in the table.
- **Existing content:** B's old hearts still count. B's old replies, comments, screenshots and collection entries stay, collapsed for A where § 0.13 applies. Moderation and owner tools still work on them.
- **Older clients:** they ignore `blocked` and have no block UI. Writes refused by a block show the 403 message through their existing error paths.
- **Older servers:** the ids endpoint 404s, so the client sets `unsupported` and shows no block UI. `blocked` is absent and treated as false.
- **Large block lists:** the ids payload is at most 1,000 UUIDs (about 40 KB). The creators exclusion walks the snapshot once per signed-in request only when the viewer has blocks.
- **Query plans:** every new or changed statement names its index (`INDEXED BY`) or fixes the order (`CROSS JOIN`), and the plan test runs with statistics present.

## 6. Test expectations

### Backend (`tests/f042.rs`, plus unit tests in `src/blocks.rs` and `src/creators_snapshot.rs`)
- **Unit:**
  - `not_blocked_by("?6", "u.id")` text;
  - `ensure_can_interact` skips the actor and `None`, and dedupes;
  - `page_excluding` and `count_present` against a hand-built snapshot (offsets across excluded rows, the last page, everything excluded).
- **Block endpoints:**
  - `PUT` → 200 `{ "blocked": true }`; again → 200 with no second row;
  - unknown user → 404 `User not found`; self → 422 `You can't block yourself`; anonymous → 401;
  - the 1,001st → 422 `You can block at most 1000 users`, and unblocking one makes room;
  - with a `ManualClock`, the 61st `PUT`/`DELETE` in 10 minutes → 429 with `Retry-After`;
  - `DELETE` → 200 `{ "blocked": false }`, also when there was no block.
- **Lists:**
  - `GET /api/users/me/blocks`: newest first, `blockedAt`, paging (`perPage` 1–100, 400 on garbage), `total`;
  - `…/ids`: every id, newest first;
  - another user's blocks never appear; anonymous → 401.
- **Block-time effects:**
  - both follows are removed, and `followers_count` of both users drops;
  - A's `follow` notification in B's unread inbox is retracted;
  - every B event in A's inbox (`follow`, `postReply`, `postHeart`, `comment`, `reply`, `heart`, `screenshotPosted`, `addedToCollection`) is gone, read or unread;
  - a coalesced notification with B and C keeps C, and one with only B is deleted;
  - hearts, `hearts` counts and `reply_count` are unchanged.
- **Refusals (each in both directions, with the exact 403 message):**
  - follow; post heart; comment heart;
  - reply to a post; reply to B's reply in C's post thread;
  - a new comment on B's game; a reply in B's thread on C's game; answering B's reply on C's game;
  - a screenshot to B's game; a post attaching B's game; a post attaching B's collection;
  - adding B's game to a collection; creating a collection with `gameId` of B's game.
- **Allowed:**
  - unfollow, un-heart, deleting your own content, and reports;
  - the owner A pins, locks and deletes B's comment on A's game (and B gets no `pinned` notification);
  - an admin blocked by B deletes B's post.
  - After unblock, a follow succeeds.
- **Ordering:** a blocked user's comment on an unknown game → 404 (not 403); a blocked user's 31st comment in the window → 429 before 403.
- **Notifications:** while blocked, none of the kinds above is written in either direction. After unblock they are again.
- **Feed:**
  - A favorited B's game: B's `gameUpdated` is in A's feed before the block and gone after;
  - B's posts and C's posts: only C's after (the follows are gone);
  - B's feed still shows A's updates to games B favorited.
- **Suggestions:** neither A nor B is suggested to the other while blocked.
- **People search:** A searching B's username: absent, and `total` and the `GET /api/search` people count agree. B searching A: present. Anonymous: present.
- **Creators:**
  - A blocked 3 creators: pages skip them, `total` = all − 3, and the last page is correct;
  - anonymous gets the full snapshot;
  - the spotlight for a viewer who blocked the pick → `creator: null`, `games: []`, the same `day`.
- **Profile:** `blocked` is true only for A viewing B; false for B viewing A, anonymous and self.
- **Plan test `f042_query_plans_with_statistics`**, following `f038`:
  - **Data:** 5,000 users, 20,000 blocks (one user with 1,000), 30,000 follows, the F030 feed data, and 2,000 notifications with events.
  - **Setup:** `analyze_full`, then connections opened before and after `ANALYZE`, with real binds.
  - **Assertions:**
    - `BLOCKED_EITHER_SQL`, `BLOCKED_ONE_SQL`, `FOLLOW_INSERT_SQL`: `user_blocks` searched through `sqlite_autoindex_user_blocks_1 (blocker_id=? AND blocked_id=?)`;
    - `BLOCK_COUNT_SQL` and `BLOCK_INSERT_SQL`'s subquery: `sqlite_autoindex_user_blocks_1 (blocker_id=?)`;
    - `BLOCKS_PAGE_SQL`: `b` through `idx_user_blocks_blocker_created (blocker_id=?)`, `u` through `sqlite_autoindex_users_1 (id=?)`, and no temp B-tree;
    - `BLOCKED_IDS_SQL`: `idx_user_blocks_blocker_created (blocker_id=?)`, with no temp B-tree;
    - `UNFOLLOW_PAIR_SQL`: `sqlite_autoindex_follows_1 (follower_id=? AND followee_id=?)`;
    - `PURGE_EVENTS_SQL`: `n` through `idx_notifications_recipient_updated (recipient_id=?)` and `e` through `idx_notification_events_dedupe (notification_id=? AND actor_id=?)`;
    - `FEED_SQL` (every kind, with and without a cursor): the review-2 assertions still hold, and branch (b)'s `bl` uses `sqlite_autoindex_user_blocks_1 (blocker_id=? AND blocked_id=?)`;
    - both suggestion queries: `user_blocks` through `sqlite_autoindex_user_blocks_1 (blocker_id=?)` and `idx_user_blocks_blocked (blocked_id=?)`;
    - the people page, total and capped statements: `bl` through `sqlite_autoindex_user_blocks_1 (blocker_id=? AND blocked_id=?)` (the `users` scan is expected, as in F033).
  - **Every statement:** no `SCAN` of `user_blocks`, `follows`, `notifications` or `notification_events`.
- **Cost test `f042_cost`** (`#[ignore]`):
  - **Scale:** the F036 scale (20,000 users, 300,000 posts), plus 100,000 blocks, a viewer with 1,000 blocks (300 of them creators) who follows 500 users and favorited 200 games, and a recipient with 200 notifications of 5 events each.
  - **Measure:** the mean of 20 runs of:
    - a feed page (50 items);
    - a broad people search page and `GET /api/search` counts;
    - Explore creators pages 1 and last;
    - the spotlight;
    - a blocks page of 100, and the ids;
    - one block (with the purge);
    - one comment post (with its check).
  - **Assert:** each is under 1 s. Report the numbers, and the feed and people timings against the same requests for a viewer with no blocks.

### Frontend (vitest)
- **`blocks.test.ts`:** every text function (exact strings), `blocksCountText(1000)` → `1,000 of 1,000`, and `isValidBlockedUser`.
- **`Block.test.tsx`:**
  - the provider: loads ids once per user, clears on logout, 404 → `supported: false`, and `seed`;
  - `useBlockedCollapse` inside and outside `BlockRevealProvider`;
  - `BlockedItem`: the text, the button label and aria-label per kind, and focus moving to the revealed item.
- **`BlockDialog.test.tsx`:**
  - the title, three points and note verbatim; initial focus on `Cancel`; Escape returns focus to `Block`;
  - success: the toast, the follow store seeded `following: false`, notifications `refresh` called, and focus on the notice `h2`;
  - an error keeps the dialog open with the `Alert`; a 429 shows the slow-down text.
- **`ProfileHeader.f042.test.tsx`:**
  - not blocked: `Block` before `Report` (UI-POLISH-2 § 7);
  - blocked: `Unblock`, no `Follow`;
  - hidden for yourself, signed out and `unsupported`;
  - Unblock: the toast and focus on `Block`.
- **`ProfilePage.f042.test.tsx`:** a blocked profile shows the notice and no section tabs; `View profile` shows them and posts inside aren't collapsed; navigating to another profile resets it.
- **`PostCard.f042.test.tsx`, `PostThread.f042.test.tsx`, `CommentItem.f042.test.tsx`, `ScreenshotGallery.f042.test.tsx`:** blocked authors collapse with the exact texts, `Show` reveals, own content never collapses, and a collapsed top-level comment keeps others' replies visible.
- **`PostPage.f042.test.tsx`:** the post and thread are one placeholder; `Show post` reveals both, and a `?reply=` target is then focused.
- **`Follow.f042.test.tsx`:** `userId` blocked → `Blocked` badge, not a button.
- **`BlockedUsers.test.tsx`:**
  - rows, dates and aria-labels; Pagination above 20; the count line from 900;
  - empty, error and Retry, and 404 → nothing rendered;
  - Unblock removes the row, moves focus by the § 0.14 rule, and loads the previous page when a page empties.
- **`HelpPage.test.tsx`:** the two § 0.16 entries in order.
- **`ApiClient.f042.test.ts`:** the four methods (method, path, encoding).

### Desktop
As listed in § 4 desktop-dev.

### Manual end to end
1. As Mia, follow Sam and have Sam follow, heart and reply to Mia's post. Then block Sam from his profile: both follows are gone, the bell count drops, and Sam's notifications are gone from `/notifications`.
2. As Sam: Follow Mia → `Couldn't follow` with `You can't interact with this user`. Replying to her post and commenting on her game fail the same way. Sam's view of Mia's profile is otherwise unchanged.
3. As Mia: Sam's old reply on her post shows `Hidden: you blocked @sam.`; `Show reply` reveals it and Report works.
4. Mia's feed has no Sam items. People search for `sam` shows nothing, and Explore creators skips him.
5. Visit `/u/sam`: the notice, then `View profile` shows his posts uncollapsed.
6. Settings → Blocked users lists Sam; Unblock; Sam can follow again, and nothing comes back.
7. At 375 px: the dialog is full width, and the Blocked users rows stack.
8. On desktop, repeat steps 1, 3 and 6 against a LAN server.

## Implementation notes (as shipped)
- **Backend:**
  - **Collection notes:** only adding a new collection entry for a blocked user's game is refused. Editing the note on an entry that existed before the block is allowed, consistent with "existing entries stay".
  - **Collection checks:** `put_collection_game` and `create_collection` run the block check (`blocks::ensure_can_interact_conn`) inside their existing `BEGIN IMMEDIATE`, so the check and the insert are atomic.
  - **Check order:** each endpoint keeps its existing validation order. A malformed post or reply body, or a comment-mode 422, can therefore come before the 403.
  - **Follow race:** if the guarded follow insert writes 0 rows while not already following, the response is 403. A concurrent follow-versus-block race test (25 rounds) shows no follow row survives a block.
  - **Suggestion SQL:** it moved into `suggestions_favored_sql()` and `suggestions_popular_sql()` so the plan test can check it.
  - **Cost:** release build, 100,000 blocks, viewer with 1,000 blocks:

    | Request | Time |
    |---|---|
    | Feed page | 23 ms (17 ms with no blocks) |
    | People search | 14 ms |
    | Search counts | 19 ms |
    | Explore page | about 1 ms |
    | Block (including the inbox purge) | 1.3 ms |
- **Frontend:**
  - **Blocked list count line:** uses `toLocaleString("en-US")`, so it reads `1,000 of 1,000`.
  - **Screenshot lightbox:** only steps through visible screenshots. Collapsed ones are skipped, and the position counts only visible items. A tile revealed with Show becomes navigable.
  - **Collapsed `PostCard`:** doesn't mount `PostImages`.
  - **Placeholder ids:** reply and comment placeholders keep the real item's `id`, with `tabIndex=-1`, so deep links still land.
  - **Known gap:** after Load more in a game's screenshot gallery, focus can land on the wrong tile when some are collapsed. Nothing hidden is revealed; left for review 16.

## Review-fix additions (REVIEW-2026-12-14-16)
- **L3 (amends § 0.14): Settings › Blocked users.** After an unblock, the current page quietly refills when more rows exist past it, so no blocked user is skipped or hidden. Focus stays on the same index, then falls back to the previous row, then to the heading.
