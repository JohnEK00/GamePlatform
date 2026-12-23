# F059: Follow tags

Status: **shipped** (2026-12-23). Size: **M** (backend, frontend, desktop verification). Engine: none.

Players follow a #tag from its tag page. New posts that use the tag, and newly published games that carry it, then show in their feed, labelled `From #puzzle`. Settings gets a **Followed tags** panel listing the tags with `Unfollow`. Following a tag is private: no counts, no lists anyone else can read, and nobody is notified.

Size breakdown:
- **backend:**
  - migration `0045_f059.sql`: two tables, one index, and a backfill from the existing events;
  - `src/activity.rs`: the `postCreated` and `gamePublished` writers also write `tag_activity` rows, plus two shared statements for post edits and the F054 backfill;
  - `src/hashtags.rs`: the edit path and the F054 backfill batch keep `tag_activity` in sync;
  - `src/routes/tag_follows.rs` (new): three endpoints;
  - `src/routes/feed.rs`: a second, per-tag statement merged in Rust. **`FEED_SQL` is not changed by a single byte**;
  - `src/routes/mod.rs` (three routes) and `src/ratelimit.rs` (`Limit::TagFollow`);
  - tests: `tests/f059.rs` (new) with a plan test, and the ignored `tests/f059/cost.rs` (new).
- **frontend:** API types and client, a followed-tags store and `FollowTagButton` (`components/FollowTag.tsx`), the Settings panel (`components/FollowedTags.tsx`), the tag page header, feed labels (`FeedItem.tsx`, `PostCard.tsx` `fromTag`), feed page texts plus the DESIGN gap G14 fix (`FeedPage.tsx` `Load more`), Help, styles and tests.
- **desktop:** one verification test. No source changes.

Contracts:
- `docs/API.md` § F059 additions;
- `docs/ARCHITECTURE.md` § F059 additions;
- `docs/GAME_FORMAT.md`: none.

Depends on: F002 (follows and the feed), F036 (tag pages), F042a (blocks), F049/F052 (the feed statement and its plan tests), F054 (`post_tags`, the #tag grammar, the backfill), F056 (the `⋯` rule). All shipped.

**Migration: `0045_f059.sql`.** `0041` is reserved by F060 (not merged yet), `0042` is F054's, `0043` F047's and `0044` F062's. The next free number becomes `0046`.

**Why this round:** the standing direction is posts, pages and profiles. F054 made tag pages list posts and F058 made posting to a tag one click, but a tag page is still something you have to remember to visit. Following a tag brings it to the feed, so players get a feed about the genres they like, not only the people they know, and creators reach players who never followed them. **Nothing here touches F060's areas** (`routes/games.rs`, `src/net/`, the player, examples): the game publish writer lives in `src/activity.rs`, which `routes/games.rs` already calls, and game tag edits are handled at read time (§ 0.5).

**F063 (opaque feed ids) is not in this round.** It would change the feed's keyset for every `FEED_SQL` branch (four when this was written; two since the feed cost round: the merged follows branch and the favorites branch, ARCHITECTURE § Feed cost round), the statement this round deliberately leaves byte-identical to protect the 60 ms budget. Doing both would make the round L-sized and put the existing feed's cost at risk. F059 keeps the activity rowid as the only keyset (§ 0.7), so F063 later changes one encoding point that both feed statements share. See the ROADMAP note on F063.

## 0. Decisions (read first)
Tests assert the texts, orders, ids, classes and attributes below verbatim. Texts use the ASCII apostrophe `'`. New and changed UI files stay ASCII-only (`followedTags.ts`, `FollowTag.tsx`, `FollowedTags.tsx`, `TagPage.tsx`, `FeedItem.tsx`, `FeedPage.tsx`). This round needs no non-ASCII glyph: `+` and `#` are ASCII. "A" is the signed-in viewer.

### 0.1 What a followed tag brings into the feed
For each tag A follows, the feed gains:
- **posts** (`postCreated` items) whose F054 `post_tags` include the tag. Post edits that add or remove the tag are followed (§ 0.5). Replies and comments never count (F054 doesn't list them either);
- **newly published games** (`gamePublished` items) whose game carried the tag when it was first published and **still carries it**. Games that gain the tag later aren't added (the event is in the past). Updates (`gameUpdated`), scores, achievements, screenshots and collections never come from tags.

Each candidate must also pass every rule the existing sources apply:
- the actor isn't A;
- the actor hasn't blocked A, and A hasn't blocked the actor. **Both directions** apply, as for follows, which a block empties both ways;
- for games: the game is published now, and carries the tag now;
- the requested `kinds` include the item's kind.

### 0.2 Which tags can be followed, and how many (cap changed from the pitch)
- Only tags that are valid #tag names under the F054 grammar (`hashtags::is_tag` / `isHashtag`): 2–24 characters of `[a-z0-9_-]`, at least one letter, not ending in `-` or `_`. These are the tags posts can use. Game-only tags such as `tower defense` can't be followed. Their tag page shows no Follow button, as it shows no Posts section (F054) and no `Post with #tag` (F058).
- A tag doesn't need to be in use yet: following `#speedrun` before anyone posts with it is fine.
- **At most 50 tags per user (the pitch said 100).** The feed reads up to `limit + 1` rows per followed tag (§ 0.6), so the cap bounds the added feed cost: 50 × 51 = 2,550 index rows at `limit=50`. 100 would double that against a feed that already runs at about 47 of its 60 ms (§ 6 budgets).

### 0.3 No `kinds=tags` filter (changed from the pitch)
The pitch added a `kinds` value `tags` to turn tag items off. `kinds` lists **item kinds**. A source in that list would make `kinds=tags` alone meaningless, and every client parser would need a special case. Tag items are ordinary `postCreated` and `gamePublished` items: they show in the feed's Everything, Posts and New games tabs, and **unfollowing** is how a user stops them. `kinds` is unchanged, and an unknown value is still a 400.

### 0.4 Reason, label and precedence
- `FeedItem.reason` gains `"tag"`, and `FeedItem` gains `tag: string | null`. `tag` holds the followed tag, lowercase, without `#`, when `reason` is `"tag"`, and is `null` otherwise.
- **Precedence:** `following` > `favorite` > `tag`. An item that the existing sources would show anyway keeps its existing reason and appears **once**. Only items that come from a followed tag alone get `"tag"`.
- **Several followed tags on one item:** `tag` is the alphabetically first (byte order) of the followed tags it matches.
- **Older clients** (any shipped web or desktop build) render `reason: "tag"` items like followed ones, with no label. `FeedItem.tsx` only checks `=== "favorite"`, and the item kinds are already known. Nothing breaks.

### 0.5 Storage (`0045_f059.sql`; ARCHITECTURE § F059 additions has the SQL verbatim)
- **`followed_tags (user_id, tag, created_at)`**, primary key `(user_id, tag)`. Private. Removed with the user.
- **`tag_activity (activity_id, tag, kind, actor_id, game_id)`**: one row per (feed event, tag) for `postCreated` and `gamePublished` events. Primary key `(activity_id, tag)`. It references `activity_events(id) ON DELETE CASCADE`, so it disappears with its event: a deleted post, a deleted game or a deleted user. The covering index `idx_tag_activity_tag_id (tag, activity_id DESC, kind, actor_id, game_id)` serves the feed's per-tag scan with no table read.
  - `kind`, `actor_id` and `game_id` are copies of the event's columns, which never change.
  - Game rows store every game tag, including ones that can't be followed (`tower defense`). Those rows are simply never read.
- **Writers:**
  - `activity::record_post_created` inserts the event, then copies the post's `post_tags` into `tag_activity` (`TAG_ACTIVITY_POST_FILL_SQL`, keyed by the post id), in the same savepoint. `posts.rs` already calls `hashtags::store` before it, so the tags exist. Best effort, like every event writer.
  - `activity::record_game_published` inserts the event with `RETURNING id`, then copies the game's `game_tags`. Both callers in `routes/games.rs` already write the tags first, inside the same transaction. **`routes/games.rs` is not edited.**
  - `hashtags::restore_for_edit` (the post edit transaction) clears and refills the post's `tag_activity` rows after it rewrites `post_tags`, so an edit that adds `#puzzle` makes the post appear for `#puzzle` followers at its original place (its event id, that is, its creation order). An edit never moves a post to the top.
  - `hashtags::tag_batch` (the F054 startup backfill) fills `tag_activity` for each post it tags, in its transaction. Deployments whose F054 backfill hasn't finished still end up complete.
- **Game tag edits after publication** aren't written to `tag_activity`, because that would mean editing `routes/games.rs`. A removed tag is handled at read time: the per-tag scan checks `game_tags (game_id, tag)` with one primary-key probe. An added tag isn't backfilled (§ 0.1).
- **Backfill:** the migration copies every existing `postCreated` event's `post_tags` and every `gamePublished` event's current `game_tags`.
- **For future migrations:** `activity_events` now has a referencing table. A rebuild of `activity_events` (as `0019` and `0025` did) with foreign keys on would cascade-delete every `tag_activity` row. Such a migration must rebuild `tag_activity` as well. ARCHITECTURE records this for F063.

### 0.6 The feed read (`src/routes/feed.rs`)
- **`FEED_SQL` stays byte-identical.** `tests/f049.rs` `feed_statement_equals_the_f046_statement` already pins its text and must pass unchanged. A viewer who follows no tags runs exactly today's statement, plus one primary-key read of `followed_tags` (a few microseconds).
- **The tag source is a second statement, `feed_tags_sql(arms)`, merged in Rust.** It runs only when:
  1. the requested kinds include `postCreated` or `gamePublished` (its `?4` is that intersection, in `KINDS` order); and
  2. A follows at least one tag (`FOLLOWED_TAGS_OF_SQL`, ordered by tag).
- **Per-tag arms:** one `UNION ALL` arm per followed tag. Each arm scans `idx_tag_activity_tag_id` for its tag, below the cursor, newest first, applies every § 0.1 filter **inside the arm**, and stops after `limit + 1` passing rows (`ORDER BY t.activity_id DESC LIMIT ?3`). The arms are grouped by id (`MIN(tag)` for § 0.4), and the newest `limit + 1` ids are joined to `activity_events` and `users` with the same columns as `FEED_SQL`'s outer select, plus `p.tag AS via_tag`.
  - Why arms: SQLite can't merge several index ranges in order. A single `followed_tags CROSS JOIN tag_activity … ORDER BY … LIMIT` would read every row of every followed tag before the cursor: 30,000 for `#puzzle` at the cost scale. The arms read at most `followedTags × (limit + 1)` passing rows, whatever the tags' sizes.
  - **Arm counts are bucketed** to bound the prepared-statement variants: the smallest of `1, 2, 4, 8, 16, 32, 50` that is ≥ the number of followed tags. Unused arms bind the tag `''`, which no row has: one empty index seek each.
- **Exactness:** every source returns its own newest `limit + 1` rows below the cursor with all filters applied. The newest `limit + 1` of their union is therefore exactly the newest `limit + 1` of the whole feed. Paging stays gap-free and duplicate-free (tested in § 6).
- **Merge (`merge_feed_rows`, pure, unit-tested):** take `FEED_SQL`'s rows and the tag rows (each newest first), merge by event id descending, and keep the `FEED_SQL` row when an id appears in both, which gives the § 0.4 precedence. Then truncate to `limit + 1`. `has_more` and `nextCursor` follow the existing rule (the last *row* of the page) on the merged list. Everything after the page query (games, collections, notes, screenshots and posts batches) is unchanged and runs on the merged rows.
- **Labels:** a row that came only from the tag statement gets `reason: "tag"` and `tag: via_tag`. Every other row keeps today's reason and gets `tag: null`.

### 0.7 Cursor and ids: unchanged
`FeedItem.id` and the cursor stay the activity event id (decimal string), as F002 defined. Both statements key on it, so the merge is exact. F063 replaces this encoding later in one place.

### 0.8 The tag page button (`pages/TagPage.tsx`, `components/FollowTag.tsx`)
- **Where:** in the tag page header's `actions`, **before** `Copy link`. It's shown only for tags that are valid #tag names (`isHashtag(tag)`).
- **Markup** (the `FollowButton` look and behaviour; DESIGN § 4.1):
  ```html
  <button type="button" class="pf-btn pf-btn--primary pf-follow pf-follow-tag" aria-label="Follow #puzzle" data-following="false">
    <span aria-hidden="true" class="pf-follow__plus">+</span><span>Follow</span>
  </button>
  ```
  - When following: `pf-btn--ghost` instead of `--primary`, plus `is-following`, `data-following="true"`, no plus. The text is `Following`, or `Unfollow` while hovered or focused. The `aria-label` is `{text} #{tag}`, so it reads `Following #puzzle` or `Unfollow #puzzle`.
  - It's the header's one primary action (DESIGN § 4.1). `Copy link` stays as it is.
- **Signed out:** the button shows (not following). Pressing it goes to `/login?next={current path and search}`, as `FollowButton` does.
- **Signed in:** the state comes from the followed-tags store (§ 0.10). Until the list has loaded, the button isn't rendered. It also isn't rendered when the list fails to load, or on a 404 from an older server. The rest of the page works without it.
- **Toggling:** optimistic. `aria-busy="true"` while the request runs, and repeat presses are ignored (a ref guard). It is never `disabled`, so focus stays.
  - **Follow succeeds:** a success toast, title **`Following #{tag}`**, message **`New posts and games with #{tag} will show in your feed.`**
  - **Unfollow succeeds:** no toast. The button's text is the feedback.
  - **Errors:** revert, then an error toast titled `Couldn't follow #{tag}` or `Couldn't unfollow #{tag}`, with `errorMessage(e)` as the message. For the cap, that's the server's `You can follow at most 50 tags`. A 429 shows the follow wording, `Slow down — try again in {n}s` or `Slow down — try again in a moment`.
- **Not a per-item action:** it's a page header action, like `Copy link`. The F056 rule doesn't apply.

### 0.9 Settings → Followed tags (`components/FollowedTags.tsx`)
- **Placement:** a panel between **Muted** and **Blocked users**. `SETTINGS_SECTIONS` gains `{ id: "pf-followed-tags-title", label: "Followed tags" }` between those two.
- **Markup:** `section#pf-followed-tags.pf-panel.pf-followed-tags` with `h2#pf-followed-tags-title.pf-panel__title` (`tabIndex=-1`) **`Followed tags`**.
  - The intro is `p.pf-muted`: **`Posts and new games with these tags show in your feed. Only you can see this list.`**
  - With tags, the count line is `p.pf-small.pf-muted.pf-followed-tags__count` **`{n} of 50 tags`** (`1 of 50 tags` too; `50` comes from the response's `max`).
  - The list is `ul.pf-followed-tags__list`, newest follow first. Each row is `li.pf-followed-tags__row[data-tag="{tag}"]` with:
    - `a.pf-followed-tags__tag` **`#{tag}`**, linking to `tagPath(tag)`;
    - `span.pf-small.pf-muted` **`Followed {formatDate(followedAt)}`**;
    - `button.pf-btn.pf-btn--ghost.pf-btn--sm.pf-followed-tags__unfollow` **`Unfollow`**, with the name **`Unfollow #{tag}`**.
- **Empty:** `p.pf-muted` **`You don't follow any tags yet. Follow one from its tag page, and its new posts and games will show in your feed.`**, followed by a `Link` **`See all tags`** to `/tags` (the tags index, the TagPage empty-state wording).
- **Loading:** a `Spinner` with `Loading followed tags` (`role="status"`). **Error:** `LoadError` with **`Couldn't load followed tags.`** and `Retry`. **404 (older server):** renders nothing, and `OnThisPage` leaves its link out (the BlockedUsers rule).
- **Unfollow:** not optimistic. The button is `aria-busy` while the request runs and ignores repeat presses. On success the row is removed and the toast **`Unfollowed #{tag}`** shows (no action). Focus goes by DESIGN § 5.1, "Item removed from a list": the `Unfollow` of the row that took its place, else the previous row's, else the panel heading. On error the row stays and the error toast is `Couldn't unfollow #{tag}`.
- The panel and the tag page button share the store (§ 0.10), so unfollowing in Settings and going back to the tag page shows `Follow`.

### 0.10 The followed-tags store (`components/FollowTag.tsx`)
- `FollowedTagsProvider` is mounted in `WebGameProviders` inside `FollowProvider`. It is reset when the signed-in user changes, like `FollowProvider`.
- It loads `GET /api/users/me/followed-tags` **lazily**, the first time a consumer mounts (the tag page button or the Settings panel), and once per user. It doesn't load on other pages or when signed out. `reload()` retries after an error.
- **State:** `status: "idle" | "loading" | "ready" | "error" | "unsupported"` (404), `items`, `max`, `isFollowing(tag)`, `isPending(tag)`, and `setFollowing(tag, follow) → Promise<boolean>`. The promise resolves `true` when the server confirmed. A follow puts `{ tag, followedAt: now }` first in `items`, and an unfollow removes it. On failure the state reverts.
- `useFollowedTags()` returns `null` outside the provider. Components then behave as for `"unsupported"`.

### 0.11 Feed labels (`components/FeedItem.tsx`, `components/PostCard.tsx`)
- **Game items** with `reason === "tag"` and a valid `tag` (`isHashtag`): the meta row's `span.pf-feeditem__tag` reads **`From #{tag}`**, where `#{tag}` is a `Link` to `tagPath(tag)`. It's the slot `From your favorites` uses.
- **Post items** with `reason === "tag"`: `PostCard` gets the new prop `fromTag?: string`. When set, the first child of the `article` is `p.pf-post__context.pf-muted.pf-small` **`From #{tag}`**, with `#{tag}` a `Link` (`a.pf-post__context-tag`) to `tagPath(tag)`. That's the slot of `.pf-post__pinned`. A post can't be both pinned and from a tag in one place, because `fromTag` is only passed by the feed.
- A `tag` that is missing, `null` or invalid gives no label. Other reasons are unchanged.

### 0.12 Feed page texts and G14 (`pages/FeedPage.tsx`)
- **Header description:** **`Posts, new games, collections and screenshots from people and tags you follow.`**
- **Empty states:**
  - Everything: the title `Your feed is empty` is unchanged. The body becomes **`Follow creators or tags to see their new games, posts and high scores here.`**
  - Posts tab: **`Posts from people and tags you follow appear here.`**
  - New games tab title: **`No new games from people or tags you follow yet`**.
  - Collections and Screenshots are unchanged (tags never bring those kinds).
- **Closes G14:** `Load more` stops using `disabled` while busy. It gets `aria-disabled="true"` and `aria-busy="true"` while loading, its handler ignores presses while a load runs (a ref guard), and focus stays on it (DESIGN § 4.1, § 5.1 "Load more"). The spinner is unchanged.

### 0.13 Help (`hashtags.ts`)
`HASHTAG_HELP_ANSWER` gains one sentence at the end: **`Follow a tag on its page to see new posts and games with it in your feed; Settings lists the tags you follow.`**

### 0.14 Styles (`styles.css`)
- `.pf-follow-tag`: no new look, because it's `.pf-follow`. In the header actions row it keeps one line (`white-space: nowrap`). The row wraps on narrow screens (DESIGN § 4.1 action rows).
- `.pf-followed-tags__row`: a flex row (`gap: var(--pf-space-3)`, `align-items: center`, wrapping). The tag link has weight 600, the date is muted, and `Unfollow` sits at the end (`margin-left: auto`). Under 640 px, the row's buttons reach 44 px hit areas (DESIGN § 5.5, the `::after` technique).
- `.pf-post__context`: the `.pf-post__pinned` spacing (margin `0 0 var(--pf-space-2)`).
- `.pf-feeditem__tag a`, `.pf-post__context-tag`: inherit the colour, underline on hover and focus-visible, weight 600.
- Existing tokens only. No `[aria-disabled]` restyling (DESIGN § 4.1).

## 1. Goal and user stories
**Goal:** a player can follow the genres they care about and see what's new in them in their feed, without following anyone.

- As a puzzle fan, I press `Follow` on `/tags/puzzle`. New `#puzzle` posts and new puzzle games then show in my feed with `From #puzzle`, even from people I don't follow.
- As a new player who follows nobody yet, following three tags gives me a feed that isn't empty.
- As a creator, my post with `#roguelike` reaches players who follow `#roguelike` without following me.
- As a player who follows both a creator and `#puzzle`, their `#puzzle` post shows once, as a post from someone I follow.
- As a player, I review and unfollow my tags in Settings → Followed tags, and nobody else can see them.
- As someone who blocked a user, I never see their posts through a tag either.

## 2. UX notes
- Existing visual language only: `FollowButton`'s look (`pf-follow`, the `+`, `Following` / `Unfollow` on hover), the `From your favorites` chip, the `Pinned` line, Settings panels (`BlockedUsers`).
- The Follow button sits in the tag page header, where Follow sits on a profile. The chip text reads like `From your favorites`, so the two reasons look like one family.
- Following shows a teaching toast once per action. Unfollowing is quiet, as for users.
- The Settings list is short (at most 50), so there's no paging.
- Words (DESIGN § 6.3 addition, written by the project manager after the round): button `Follow` / `Following` / `Unfollow` (names `Follow #{tag}` …); panel `Followed tags`; label `From #{tag}`; toasts `Following #{tag}`, `Unfollowed #{tag}`. Don't use: Subscribe, Watch, Track.

## 3. Contract changes (summary; normative text lives in docs/)
- **API.md § F059 additions:**
  - the types `TagFollowResponse`, `FollowedTag` and `FollowedTagsResponse`, and `FeedItem.reason` `"tag"` + `FeedItem.tag`;
  - `PUT`/`DELETE /api/tags/{tag}/follow` and `GET /api/users/me/followed-tags`, with check orders, messages and the cap;
  - the feed source rules and precedence, and `Limit::TagFollow`;
  - privacy, and what is unchanged (`kinds`, the cursor).
- **ARCHITECTURE.md § F059 additions:** migration `0045_f059.sql` (verbatim), the writer and sync statements (verbatim), `feed_tags_sql` (verbatim), the merge, plan and cost tests, UI modules and ownership.

## 4. Per-area tasks

### backend-dev (`backend/**`)
1. **Migration** `migrations/0045_f059.sql`: copy ARCHITECTURE § F059 additions "Migration" verbatim. Never edit `0001`–`0044`. `0041_f060.sql` may still be absent: use `0045` anyway, because sqlx applies by version order and gaps are fine.
2. **`src/activity.rs`:**
   - `pub const TAG_ACTIVITY_POST_FILL_SQL`, `TAG_ACTIVITY_POST_CLEAR_SQL` and `TAG_ACTIVITY_GAME_SQL` (ARCHITECTURE, verbatim).
   - `record_post_created`: after the event insert, `TAG_ACTIVITY_POST_FILL_SQL` runs with the post id, inside the existing nested transaction. A failure still rolls back only the event write and is logged.
   - `record_game_published`: the insert gets `RETURNING id`, then `TAG_ACTIVITY_GAME_SQL` runs (`?1` event id, `?2` owner, `?3` game), inside the existing nested transaction.
   - `pub async fn sync_post_tag_activity(conn, post_id) -> sqlx::Result<()>` runs CLEAR then FILL. It doesn't open its own transaction: the caller's applies.
   - The module doc gains a paragraph on `tag_activity`.
3. **`src/hashtags.rs`:**
   - `restore_for_edit` calls `activity::sync_post_tag_activity` after `store`. It runs in the edit transaction, and a failure fails the edit, as the `post_tags` write already does.
   - `tag_batch` calls `TAG_ACTIVITY_POST_FILL_SQL` for each post it tagged, in its transaction.
   - `posts.rs` doesn't change.
4. **`src/routes/tag_follows.rs`** (new; register it in `routes/mod.rs` as `pub mod tag_follows`):
   - `pub const FOLLOWED_TAGS_MAX: i64 = 50`;
   - `fn parse_followed_tag(raw) -> AppResult<String>`: trim, ASCII-lowercase (`A`–`Z` only), then `hashtags::is_tag`. Otherwise 422 `validation` with the API message;
   - `put_tag_follow`, `delete_tag_follow` and `list_followed_tags`, in the API § F059 check orders. The PUT uses `TAG_FOLLOW_INSERT_SQL` (guarded by the cap in the same statement). With 0 rows affected it re-reads: already following → 200, else 422 for the cap;
   - statements verbatim from ARCHITECTURE.
5. **`src/routes/mod.rs`:**
   - `.route("/tags/{tag}/follow", put(tag_follows::put_tag_follow).delete(tag_follows::delete_tag_follow))` next to the other `/tags/{tag}/…` routes;
   - `.route("/users/me/followed-tags", get(tag_follows::list_followed_tags))` with the other static `/users/me/…` routes, before `/users/{username}`.
   - F060 may also add routes here: if it merges first, rebase. The two sets are disjoint.
6. **`src/ratelimit.rs`:** `Limit::TagFollow` = `(60, 600 s)`, with a doc line ("F059 tag follow + unfollow (`PUT`/`DELETE /api/tags/{tag}/follow`, shared): 60 per 10 min, per user").
7. **`src/routes/feed.rs`:**
   - `FEED_SQL` **is not edited**;
   - `pub const FOLLOWED_TAGS_OF_SQL`;
   - `pub const FEED_TAG_KINDS: [&str; 2] = [KIND_GAME_PUBLISHED, KIND_POST_CREATED]` and `pub fn feed_tag_kinds(kinds) -> Vec<&'static str>` (the intersection, in `KINDS` order);
   - `pub const FEED_TAG_ARM_BUCKETS: [usize; 7] = [1, 2, 4, 8, 16, 32, 50]` and `pub fn feed_tag_arms(n: usize) -> usize`, which returns `0` for `n == 0` and panics in debug above 50. The cap makes that unreachable;
   - `pub fn feed_tags_sql(arms: usize) -> String` (ARCHITECTURE, verbatim). Arm `k` (0-based) binds `?{5 + k}`;
   - `pub fn merge_feed_rows<R>(main: Vec<R>, tags: Vec<R>, id: impl Fn(&R) -> i64, keep: usize) -> Vec<(R, bool)>`, where the `bool` is "from tags only". Or an equivalent pure function the unit tests can drive with integers;
   - `FeedItem` gains `pub tag: Option<String>` (serialized as `tag`, always present: `null` or the tag). `reason` gains `"tag"`;
   - `get_feed` follows § 0.6: run the tag statement only when `feed_tag_kinds` isn't empty and A follows a tag. Bind the tags in tag order, padding with `''`. The `postCreated` branch sets `reason`/`tag` by the same rule as game items.
   - Unit tests: `feed_tag_kinds` (all, none, mixed, order); `feed_tag_arms` (0→0, 1→1, 3→4, 17→32, 33→50, 50→50); `feed_tags_sql(n)` has exactly `n` occurrences of `INDEXED BY idx_tag_activity_tag_id` and binds `?5`…`?{4+n}`; `merge_feed_rows` (interleave, duplicates keep main and are counted once, truncation, an empty side).
8. **`backend/README.md`:** one line under the feed: "followed tags (`/api/tags/{tag}/follow`) add `postCreated`/`gamePublished` items with `reason: "tag"`".
9. **Tests:** `tests/f059.rs` and the ignored `tests/f059/cost.rs` (§ 6). Existing suites must pass unchanged. In particular `tests/f049.rs` `feed_statement_equals_the_f046_statement` and `tests/review2.rs` `n1_feed_plan_is_index_driven` prove `FEED_SQL` didn't change. Existing feed tests that compare whole `FeedItem` JSON objects gain `"tag": null`. Say in the hand-off which files changed and why. Never weaken an assertion.

Don't touch `routes/games.rs`, `src/net/` or anything F060 owns.

**Acceptance:** from `backend/`, chained with `&&`:
1. `CARGO_INCREMENTAL=0 cargo test -j 2` (every suite);
2. `cargo clippy --all-targets -- -D warnings`;
3. `cargo fmt --check`;
4. `cargo test --release --test f059 -- --ignored --nocapture f059_cost`.

Put the baseline and after tables of the cost test in the hand-off. No new crates.

### frontend-dev (`packages/ui/**`, `apps/web/**`)
1. **`api/types.ts`:**
   - `FeedItem.reason: "following" | "favorite" | "tag"`;
   - `FeedItem.tag?: string | null` ("F059: the followed tag when reason is "tag"; null otherwise; older servers omit it");
   - the `FeedItem.id` comment is unchanged;
   - new types `TagFollowResponse`, `FollowedTag` and `FollowedTagsResponse` (API § F059).
2. **`api/client.ts`:** `setTagFollowing(tag: string, follow: boolean): Promise<TagFollowResponse>` (PUT/DELETE `/api/tags/{encodeURIComponent(tag)}/follow`) and `getFollowedTags(): Promise<FollowedTagsResponse>`.
3. **`followedTags.ts`** (new, ASCII-only):
   - `FOLLOWED_TAGS_MAX = 50`, `FOLLOWED_TAGS_SECTION_ID = "pf-followed-tags"`, `FOLLOWED_TAGS_TITLE_ID = "pf-followed-tags-title"`, `FOLLOWED_TAGS_TITLE = "Followed tags"`, `FOLLOWED_TAGS_INTRO`, `FOLLOWED_TAGS_EMPTY` and `FOLLOWED_TAGS_LOADING = "Loading followed tags"`;
   - `followedTagsCountText(n, max)` → `{n} of {max} tags`;
   - `followTagLabel(text, tag)` → `{text} #{tag}`;
   - `followingTagToast(tag)` → `{ title: "Following #" + tag, message: "New posts and games with #" + tag + " will show in your feed." }`;
   - `unfollowedTagToast(tag)`, `followTagErrorTitle(follow, tag)` and `fromTagText(tag)` → `From #{tag}` (for tests; the UI renders `From ` + a link);
   - `isValidFollowedTag(x)` (an object with `tag` passing `isHashtag` and a string `followedAt`). Invalid entries are dropped.
4. **`components/FollowTag.tsx`** (new, ASCII-only): `FollowedTagsProvider`, `useFollowedTags`, `FollowTagButton({ tag })` (§ 0.8, § 0.10). The 429 texts reuse `toastFollowError`'s wording: export a small helper from `Follow.tsx` or duplicate the two strings with a test.
5. **`components/FollowedTags.tsx`** (new, ASCII-only): § 0.9. Model the focus handling on `BlockedUsers.tsx` (`pendingFocus`).
6. **`WebGameApp.tsx`:** mount `FollowedTagsProvider` inside `FollowProvider`.
7. **`pages/TagPage.tsx`:** `actions={<>{isHashtag(tag) && <FollowTagButton tag={tag} />}<CopyLinkButton … /></>}`. The rest is unchanged.
8. **`pages/SettingsPage.tsx`:** `<FollowedTags />` between `NotificationSettingsSection` (which holds Muted) and `<BlockedUsers />`, and the `SETTINGS_SECTIONS` entry (§ 0.9).
9. **`components/FeedItem.tsx`:** § 0.11 for game items. `PostFeedItem` passes `fromTag={item.reason === "tag" && typeof item.tag === "string" && isHashtag(item.tag) ? item.tag : undefined}`.
10. **`components/PostCard.tsx`:** the `fromTag` prop (§ 0.11). Nothing else changes.
11. **`pages/FeedPage.tsx`:** the texts and the G14 fix (§ 0.12).
12. **`hashtags.ts`:** the Help sentence (§ 0.13).
13. **Styles** (`styles.css`): § 0.14.
14. **Exports** (`index.ts`): `FollowTagButton`, `FollowedTagsProvider`, `useFollowedTags`, `FollowedTags`, and the `followedTags.ts` helpers. The desktop test gates on `"FollowTagButton" in ui`.
15. **README** (`packages/ui/README.md`): one line about followed tags.
16. **Tests** (§ 6). Text assertions that change because of § 0.12 are updated to the new texts: `FeedPage.f030.test.tsx` (the Posts body), `FeedPage.test.tsx` (the games title) and any test reading the header description. Say so in the hand-off. Don't weaken other assertions.

**Acceptance** (from the repo root, chained with `&&`): `npm test -w @webgame/ui && npm run typecheck -w @webgame/ui && npm run build:ui && npm run build:web && npm test -w @webgame/desktop`.

### desktop-dev (`apps/desktop/**`)
Runs after frontend-dev, because the test needs the built `@webgame/ui`. No source, menu or capability changes.
1. **`src/__tests__/f059.desktop.test.tsx`** (new; `describe.skipIf(!("FollowTagButton" in ui))`). Follow `f058.desktop.test.tsx`: the real `App`, the hash router, `SERVER_STORAGE_KEY` = `http://192.168.1.5:8080`, mocked `fetch` and Tauri, signed in as `mia`.
   - **Tag page:** `GET …/api/users/me/followed-tags` returns `{ "items": [], "max": 50 }`. On `#/tags/puzzle`, `main .pf-pagehead button.pf-follow-tag` has the name `Follow #puzzle`. Clicking it sends `PUT http://192.168.1.5:8080/api/tags/puzzle/follow`. The button then has `data-following="true"`, focus stays on it, and its name is `Unfollow #puzzle` (it's focused). The toast `Following #puzzle` shows.
   - **Settings:** on `#/settings`, `section#pf-followed-tags` lists `li.pf-followed-tags__row[data-tag="puzzle"]` with `a.pf-followed-tags__tag` `#puzzle`. Its `Unfollow #puzzle` button sends `DELETE …/api/tags/puzzle/follow`, the row goes away, and focus moves to the panel heading (it was the only row).
   - **Feed:** `#/feed` with one mocked `postCreated` item (`reason: "tag"`, `tag: "puzzle"`) and one `gamePublished` item (`reason: "tag"`, `tag: "retro"`) shows `p.pf-post__context` and `.pf-feeditem__tag`. Their links point to `#/tags/puzzle` and `#/tags/retro`.
   - **Signed out:** on `#/tags/puzzle` the button shows `Follow #puzzle`, and clicking it lands on the login route with `next=/tags/puzzle`.
2. **`README.md`:** no change.

**Acceptance:** `npm run build -w @webgame/desktop && npm test -w @webgame/desktop`.

### engine-dev
None. Not dispatched.

### Docs (project-manager, after the round)
- README "Features": the tag pages bullet gains "follow a tag to see its new posts and games in your feed".
- DESIGN.md:
  - § 6.3 gains the "following tags" row (§ 2);
  - § 7 gains the desktop selectors `button.pf-follow-tag`, `section#pf-followed-tags`, `li.pf-followed-tags__row[data-tag]`, `p.pf-post__context` and `.pf-feeditem__tag a`;
  - § 4.1: G14 closed (Feed `Load more` is `aria-disabled` while busy);
  - § 4.7: the Tag page header has two actions;
  - § 8: G14 closed.
- ROADMAP: F059 → shipped.

### Sequencing
- backend-dev and frontend-dev run in parallel. The frontend mocks the API from API § F059. desktop-dev runs after frontend-dev.
- **F060 overlap:** none in files F060 owns. `routes/mod.rs` may conflict textually, with disjoint routes. If F060 merges first with `0041`, nothing changes (version order).

## 5. Edge cases and security
- **Privacy:** followed tags are readable only by their owner (`/users/me/…`). No count of followers per tag exists in any response, and no notification is sent. The feed label tells only the viewer why an item is there.
- **Blocks:** tag items are filtered both ways (§ 0.1). This is stricter than tag pages, which collapse blocked authors: the feed is a personal stream, and follows already work this way. A block made after a page loaded applies from the next page.
- **Spam via tags:** a tag follower sees new posts with the tag from anyone. The existing limits bound the volume: posts are capped per day (`POSTS_PER_DAY_MAX`), there are at most 5 tags per post, the per-tag read stops at `limit + 1`, and blocking or reporting works as anywhere. Unfollowing removes the source at once.
- **Own items:** never shown through a tag (`actor_id <> viewer`), as for every source.
- **Edits:** an edit that adds a followed tag makes the post appear at its creation position, not on top. An edit that removes the tag drops it from tag sourcing on the next request. A post that is also from a followed user stays (reason `following`).
- **Unpublished or deleted games, removed tags:** filtered at read time (published, `game_tags` probe). Deleted posts, games and users cascade out of `tag_activity`.
- **Game tag added after publishing:** no item (§ 0.1). A later round could add one if creators ask.
- **Cap races:** the insert is guarded in one statement, so two concurrent PUTs at 49 tags can't end above 50.
- **Path input:** `{tag}` is percent-decoded by the router, trimmed, ASCII-lowercased and checked with `is_tag`. Anything else is a 422 with no query. Tags are always bound, never spliced into the SQL. The dynamic part of `feed_tags_sql` is the **number** of arms, from a fixed bucket list, never data.
- **Statement cache:** at most 7 tag statement variants (the buckets).
- **Older servers:** `FollowTagButton` and the Settings panel hide on a 404, and `reason`/`tag` are absent (no label).
- **Older clients:** § 0.4.
- **Query plans:** every new read statement names its indexes and is asserted with statistics present (§ 6). `FEED_SQL` is byte-identical.
- **Migration on a large database:** two `INSERT … SELECT`s and one index build at startup, measured in the cost test.

## 6. Test expectations

### Backend: `tests/f059.rs` (plus the unit tests in § 4)
- **Endpoints:**
  - PUT and DELETE return `{ tag, following }` and are idempotent. `Puzzle` and ` puzzle ` (trimmed) store `puzzle`;
  - each of `tower defense`, `#puzzle` (sent as `%23puzzle`), `1`, `x`, a 25-character run, `caf%C3%A9`, `puzzle-` and an empty segment → 422 with the API message, on PUT and DELETE;
  - no token → 401. The 61st write in 10 minutes → 429 (`Limit::TagFollow`, shared by PUT and DELETE);
  - **cap:** 50 follows succeed, the 51st → 422 `You can follow at most 50 tags`, and a PUT of an already followed tag at 50 → 200;
  - the list is newest follow first, with ties broken by tag ascending. It holds only the caller's tags. `max` is 50;
  - deleting the user removes the rows.
- **Writers:**
  - a post with `#puzzle #retro` gives two `tag_activity` rows with its event id, `kind = 'postCreated'` and `game_id` NULL;
  - an edit to `#retro #arcade` leaves exactly `retro` and `arcade` rows, with the same `activity_id`;
  - deleting the post removes them;
  - a game created published with tags `puzzle,tower defense` gives two `gamePublished` rows, and the same through `PATCH` unpublished → published (first publish);
  - re-publishing writes nothing new;
  - `hashtags::tag_batch` on a post without `post_tags` (inserted raw) writes both `post_tags` and `tag_activity`;
  - after each scenario: `SELECT COUNT(*) FROM tag_activity t LEFT JOIN activity_events e ON e.id = t.activity_id WHERE e.id IS NULL` is 0.
- **Feed sourcing (viewer V follows `puzzle` and `retro`, follows user F, favorited game G):**
  - a `#puzzle` post by stranger S → `reason: "tag"`, `tag: "puzzle"`;
  - a post with `#retro #puzzle` → listed once, with `tag: "puzzle"` (byte order);
  - a `#puzzle` post by F → once, `reason: "following"`, `tag: null`;
  - a published game tagged `puzzle` by S → `gamePublished`, `reason: "tag"`;
  - G's publish event when G is also tagged `puzzle` → `reason: "favorite"`;
  - V's own `#puzzle` post → absent;
  - a post by a user V blocked → absent, and a post by a user who blocked V → absent;
  - the game unpublished → absent, republished → present again;
  - the game's `puzzle` tag removed by `PATCH` → absent; a tag added by `PATCH` after publishing → absent (documented);
  - a post edited to add `#retro` → present, at its original position;
  - `kinds=postCreated` → the tag posts and no tag games; `kinds=gamePublished,gameUpdated` → the tag games; `kinds=collectionUpdated` and `kinds=screenshotPosted` → no tag items (and the tag statement isn't run: assert through a counter or by a `tag_activity` table that is temporarily renamed);
  - a viewer following no tags gets exactly the same items as on main (compare with `FEED_SQL` run directly).
- **Paging exactness:** V follows 3 users and 5 tags, with 300 mixed events by 20 users, including overlaps, blocks and unpublished games. Paging with `limit=7` until `nextCursor` is `null`, for every `kinds` value used by the client tabs and for no `kinds`, concatenates to exactly the reference list: computed in the test by brute force over the tables with the § 0.1 rules plus the F002 rules, newest event id first. No duplicates and no gaps. `limit=50` gives the same list.
- **Merge unit tests** (in `feed.rs`) cover the tie and truncation rules.
- **Plan test `f059_query_plans_with_statistics`** (populate the scale of `f049`'s plan tests plus tag rows, `analyze_full`, connections opened before and after `ANALYZE`, real binds):
  - **`feed_tags_sql(1)` and `feed_tags_sql(50)`**, first page and a deep cursor:
    - every arm reads `SEARCH t USING COVERING INDEX idx_tag_activity_tag_id (tag=? AND activity_id<?)`;
    - the block probes use `sqlite_autoindex_user_blocks_1`, the tag probe `sqlite_autoindex_game_tags_1` and the games probe its primary key;
    - there's no `SCAN` of `tag_activity`, `activity_events`, `games`, `game_tags`, `user_blocks` or `users`;
    - **the number of `TEMP B-TREE` lines is the same for 1 and 50 arms and at most 2**, which proves no arm sorts.
  - **`FOLLOWED_TAGS_OF_SQL`:** `SEARCH followed_tags USING COVERING INDEX sqlite_autoindex_followed_tags_1 (user_id=?)` with no `TEMP B-TREE`.
  - **`FOLLOWED_TAGS_LIST_SQL`:** `SEARCH … sqlite_autoindex_followed_tags_1 (user_id=?)`. A `TEMP B-TREE FOR ORDER BY` is allowed: at most 50 rows.
  - **`TAG_FOLLOW_INSERT_SQL`'s count:** `(user_id=?)` on the primary key.
  - **`TAG_ACTIVITY_POST_CLEAR_SQL`:** `idx_activity_post (post_id=?)` and `sqlite_autoindex_tag_activity_1 (activity_id=?)`. **`TAG_ACTIVITY_POST_FILL_SQL`** and **`TAG_ACTIVITY_GAME_SQL`:** the primary-key autoindexes of `post_tags` and `game_tags` with `(post_id=?)` / `(game_id=?)`.
  - **`FEED_SQL`:** `tests/review2.rs` and `tests/f049.rs` stay green, unchanged.
- **Cost test `f059_cost`** (`#[ignore]`, `tests/f059/cost.rs`):
  - **Scale:** the `f054_cost` scale (it reuses `populate_f049_scale`, `populate_f040`, `populate_f053` and `populate_f054`: 300,000 posts with `postCreated` events, 120,000 tagged, `puzzle` on 30,000, 30,000 games with `gamePublished` events, about 20,000 game tags). Then the migration's two backfill `INSERT`s, timed. Then:
    - mia (`u000000`: 5,000 follows, 1,000 blocks) follows 50 tags: `puzzle` and 49 `pt…` tags;
    - "tia", a new user following nobody, follows the same 50;
    - "bea", a new user, follows only `puzzle` and has blocked the 50 authors of the newest 2,000 `#puzzle` posts (set by SQL).
  - **Method:** the F049 method. With `F059_BASELINE=1`, run on main's code, it prints the rows that exist there (the feed without tags, post create and edit). Medians of 50 runs after 5 warm-ups. The limiter is reset between runs.
  - **Budgets (median, absolute; no ratios of the baseline):**

    | Row | Budget |
    |---|---|
    | `GET /api/feed?limit=50` (mia, **no followed tags**; the existing row) | 60 ms (unchanged) |
    | `FOLLOWED_TAGS_OF_SQL` (mia, 50 tags), statement | 0.5 ms |
    | `feed_tags_sql(50)`, mia, `limit + 1` = 51, statement | 15 ms (was 12; raised at gate: measured 10.3 ms) |
    | `GET /api/feed?limit=50` (mia, 50 followed tags) | 80 ms (was 75; raised at gate: measured 60.4 ms) |
    | `GET /api/feed?limit=20` (tia, 50 tags) | 15 ms |
    | `GET /api/feed?limit=20&cursor=` 10,000 rows deep (tia) | 15 ms |
    | `GET /api/feed?limit=20&kinds=postCreated` (tia) | 15 ms |
    | `GET /api/feed?limit=20` (bea: one tag, newest 2,000 blocked) | 25 ms |
    | `PUT /api/tags/{tag}/follow` (new, at 49) | 5 ms |
    | `DELETE /api/tags/{tag}/follow` | 5 ms |
    | `GET /api/users/me/followed-tags` (50) | 3 ms |
    | `POST /api/posts` (5 tags, 2 mentions) | 15 ms (the F054 budget) |
    | `PATCH /api/posts/{id}` (body; 3 tags replaced) | 10 ms (the F054 budget) |
    | `record_game_published` with 8 tags (insert + `TAG_ACTIVITY_GAME_SQL`) | 3 ms |
    | **migration backfill replay:** delete every `tag_activity` row, then time both `INSERT`s once (not a median) | 15 s |

  - **"No slower" rule:** the first row runs the byte-identical `FEED_SQL` plus `FOLLOWED_TAGS_OF_SQL`. The hand-off prints its baseline and after medians side by side. If the after median exceeds the baseline median by more than 2 ms, investigate and report, even under 60 ms.
  - Every request also stays under the existing 1 s guard. **If a baseline median is already above half its budget, report it in the hand-off and propose a number.** The feed's existing row is known to be (about 47 of 60). Never pass by raising a budget silently.

### Frontend (vitest, `packages/ui/src/__tests__/`)
- **`followedTags.f059.test.ts`:** every text helper verbatim. `isValidFollowedTag` accepts `{ tag: "puzzle", followedAt }` and rejects `tower defense`, `Puzzle` (not lowercase), a missing `followedAt` and non-objects.
- **`FollowTag.f059.test.tsx`:**
  - signed out: `Follow #puzzle` navigates to `/login?next=%2Ftags%2Fpuzzle`;
  - signed in, before the list loads: no button; after: `Follow #puzzle`;
  - click: PUT, then optimistic `data-following="true"`; on focus the name is `Unfollow #puzzle`, on blur `Following #puzzle`, and the success toast shows title and message verbatim;
  - unfollow: DELETE, no toast;
  - error 422: reverts, and the error toast shows the server message; 429 shows the `Slow down` wording;
  - presses during the request are ignored, and the button is never `disabled`;
  - list 404 or error: no button;
  - two buttons for the same tag stay in sync (the store).
- **`TagPage.f059.test.tsx`:** the header has the Follow button before `Copy link` for `puzzle`, and none for `tower defense`.
- **`FollowedTags.f059.test.tsx`:**
  - texts, order, `data-tag`, the count line `2 of 50 tags`, and the link hrefs;
  - empty: the empty text and `See all tags`;
  - Unfollow removes the row, toasts `Unfollowed #puzzle`, and moves focus to the next row's `Unfollow` / the previous row's / the heading (three cases);
  - error: the row stays, with the error toast;
  - a 404 renders nothing, and `SETTINGS_SECTIONS` has the entry in order;
  - after an unfollow in Settings, a `FollowTagButton` for that tag in the same provider shows `Follow`.
- **`FeedItem.f059.test.tsx`:**
  - a game item with `reason: "tag"`, `tag: "puzzle"` shows `From #puzzle` with a link to `/tags/puzzle`;
  - a post item shows `p.pf-post__context` as the article's first child, with the link;
  - `reason: "favorite"` is unchanged;
  - `tag` missing, `null` or `Tower Defense` → no label.
- **`FeedPage.f059.test.tsx`:**
  - the new description and empty texts (§ 0.12);
  - **G14:** while `Load more` loads, it has `aria-disabled="true"` and `aria-busy="true"`, is not `disabled`, keeps focus, and a second press doesn't send a second request;
  - items from both reasons render in server order.
- **Help:** the `posts` topic shows the new sentence.

### Desktop
`f059.desktop.test.tsx` (§ 4).

### Manual end to end
1. Signed in as mia, open `/tags/puzzle` and press `Follow`. The toast explains it, and the button reads `Following`.
2. As another user, post `new level #puzzle`. In mia's feed (Everything and Posts) it shows with `From #puzzle`. Mia follows that user: the next load shows it once, without the label.
3. Publish a game tagged `puzzle` as a third user. It shows in mia's New games tab with `From #puzzle`. Remove the tag: it disappears from tag sourcing.
4. Block the poster: their tag posts disappear from mia's feed.
5. Settings → Followed tags lists `#puzzle` with the date. `Unfollow` removes it, and the tag page shows `Follow` again.
6. Follow 50 tags: the 51st shows `You can follow at most 50 tags`.
7. At 375 px the tag header wraps `Follow` and `Copy link`, and the Settings rows have 44 px targets.
8. Feed `Load more`: pressing it twice quickly loads one page, and focus stays.
9. Desktop: the same flows against a configured server.
