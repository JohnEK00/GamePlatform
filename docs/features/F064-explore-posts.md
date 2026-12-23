# F064: Explore posts

Status: **specced** (2026-12-23, against main `f413051`). Size: **M** (one item, one round: backend, frontend, desktop). Engine: none.

A public **Posts** page at `/posts` where anyone, signed in or not, can read what the community is posting:
- **Popular** (the default tab): the posts with the most hearts and replies from the last 7 days, at most 2 per author, up to 100 posts.
- **Latest:** every post, newest first, with `Show more posts`.

The home page gets a **Popular posts** section (3 posts and `See all posts →`). The header, the menu sheet, the footer and the desktop View menu get a `Posts` link. There's one new endpoint, `GET /api/posts?sort=popular|latest`. Blocks filter both lists in both directions, as followed-tag items in the feed do (F059).

**Why this round, and why it beats the queued candidates:**
- **The gap:** fifteen rounds went into posts (F030 to F059: images, replies, hearts, mentions, #tags, edits, saves, follow tags), but a post still reaches only the author's followers, the followers of its tags, and people who already visit a profile, game, collection or tag page. Signed-out visitors and new accounts (no follows, so an empty feed) never see the conversation at all. The home page shows only games. One public page plus a home section puts every earlier posts feature in front of everyone, and gives new posters an audience on their first day.
- **The standing direction** is "more pages, UI, public profiles, posts". This is a new page and new post discovery. Every card links to a public profile.
- **Against F027 (featured screenshots, S):** it's a curation tool on the game page for creators. That's useful, but it reaches fewer people and it's a smaller step for the platform. It stays next in line.
- **Against F026 (record beaten notifications, S):** notification plumbing, which the direction puts at the bottom.
- **Against the legacy id forms cleanup (S):** too early. The F062 and F063 legacy forms shipped today, and open tabs and 7-day sessions still use them. ROADMAP now gives it a start condition (not before 2027-01-06, two token lifetimes after the F063 deploy).
- **Why it's one M and not two S:** the page, the home section and the nav links all need the same endpoint and list component, so splitting them would ship half a feature.

Size breakdown:
- **backend:**
  - migration `0049_f064.sql`: one index;
  - `src/popular_posts_snapshot.rs` (new): the Popular snapshot, refreshed with the other discover snapshots;
  - `src/routes/explore_posts.rs` (new): `GET /api/posts`;
  - one-line changes in `src/routes/mod.rs` (the route), `src/lib.rs` (the module, the cache in `AppState` and the startup build) and `src/creators_snapshot.rs` (the refresh loop);
  - tests: `tests/f064.rs`, and the ignored `tests/f064/cost.rs`.
- **frontend:**
  - an `ExplorePostsPage` at `/posts`;
  - a `PopularPostsSection` on the home page;
  - `Posts` links in three nav surfaces;
  - a list-state hook extracted from `TagPosts` and shared;
  - one Help answer updated;
  - tests.
- **desktop:** View → `Posts` (Rust menu plus `nativeMenu.ts`), one Rust unit test and one vitest.

Contracts:
- `docs/API.md` § F064 additions;
- `docs/ARCHITECTURE.md` § F064 additions;
- `docs/GAME_FORMAT.md`: none.

Depends on: F030/F031/F038 (posts, hearts, replies, images), F042a (blocks), F054 (the tag posts keyset list this mirrors), F059 (the both-ways block rule for strangers' posts) and the review 12–14 snapshot machinery (`src/snapshot.rs`). All shipped.

**Migration: `0049_f064.sql`.** `0041` is reserved by F060, which is in flight in another session. `0042`–`0048` are taken. The next free number becomes `0050`.

**Overlap with F060** (online multiplayer: `routes/games.rs`, `src/net/`, examples, the player): this round edits none of those. Shared files:
- `src/lib.rs` (`AppState` gains one field) and `src/routes/mod.rs` (one route line). F060 may also add an `AppState` field and routes, so expect a trivial rebase.
- On the frontend, `nav.ts`, `HomePage.tsx` and `WebGameApp.tsx` get small, local additions. F060's UI is the game page and the player.

**Not folded in:**
- **Searching posts** (a Posts tab on `/search`, with a posts FTS index and cost tests) is proposed as **F065**. It's a second backend cost round of its own.
- **F041 link previews for `/posts`:** the page has no single subject. The unchanged `index.html` is served, as for every unmatched route.
- **A "Following" tab** on `/posts`: that's the feed (`/feed`).
- **Trending #tags on the Posts page:** later, and it can reuse the snapshot.
- **Hiding a single post from Popular** (an admin "unfeature"): moderation deletes posts today. That's enough while Popular is computed from hearts and replies.

## 0. Decisions (read first)
Tests assert the texts, formats, orders and statuses below verbatim. Texts use the ASCII apostrophe `'`. UI source files built or changed here stay ASCII-only: build `→` (U+2192) and `✎` (U+270E) with `String.fromCodePoint`, or reuse the existing constants (`ARROW` in `HomeSections.tsx`, `PENCIL` in `TagPosts.tsx`). "V" is the viewer.

### 0.1 Two lists, one endpoint
`GET /api/posts?sort=&cursor=&limit=` (public, no rate limit, no search gate) returns `{ items: Post[], nextCursor: string | null }`, the F054 `TagPostsPage` shape.
- `sort=popular` (the default for absent or blank) or `sort=latest`. Anything else gets 400 `bad_request` `Unknown sort '{value}' (expected popular or latest)`, with the echoed value cut to 40 characters (the F035 pattern).
- `limit` is 1–50, clamped, default 20. A non-integer gets 400 `limit must be an integer` (the feed parser).
- `Post` objects are as the caller sees them (`myHeart`, `saved`, `canEdit`, `canDelete`, attachment visibility), built by the existing `posts_for`.
- **Why one endpoint with `sort`, not two paths:** it matches `/api/creators?sort=` and `/api/games?sort=`, and the page's tabs are one list with two orders. `GET /api/posts` is free: `/posts` has only `POST` today.

### 0.2 Latest
- **What:** every post, ordered by `createdAt` desc, then post id desc. That's the F054 tag posts order and keyset, over all posts.
- **Cursor:** the opaque `src/cursor.rs` keyset of the last row's `(createdAt, postId)`, exactly as the tag posts list encodes it, and parsed with the same rule (`parse_tag_cursor`: a key with `_` is rejected). A bad cursor gets 400 `cursor is invalid`.
- **Edits** never move a post, because the order is by `createdAt`. A post deleted between the two reads of one request is skipped without changing `nextCursor`, so a page can be shorter than `limit`.
- **Index:** a new covering index, `idx_posts_created (created_at DESC, id DESC, author_id)`. `author_id` is included so the block probes don't need table lookups, and it never changes, so hearts and replies never write to this index.

### 0.3 Popular
- **Score:** `hearts + replyCount`, the two counters every card already shows.
  - Authors can't heart their own posts (F031). Their own replies count, the same as on the card. F031's reply caps and rate limits bound reply flooding, and the per-author cap below limits what any one author can take.
- **Window:** posts whose `createdAt` is within the 7 days before the snapshot was built (`createdAt >= stamp(builtAt − 7 days)`), with score ≥ 1. Posts with no hearts and no replies are never in Popular.
- **Order:** score desc, then `createdAt` desc, then post id desc.
- **Per-author cap:** at most **2** posts per author, so the most prolific poster can't fill the page. The snapshot reads the top **1,000** candidates in that order, keeps each author's first 2, and stops at **100** posts.
- **A snapshot, not a per-request query:** `src/popular_posts_snapshot.rs` uses the review 12–14 machinery (`src/snapshot.rs`). It refreshes in the creators loop every `CREATORS_TTL_SECS` (default 60 s), is built at startup, and with TTL 0 rebuilds inline on every read (tests). If no snapshot was ever built, the read gets 503 `unavailable` with `Retry-After` and the message `The popular posts list is temporarily unavailable; try again in {n} seconds` (the review 13 L3 rule, `NAME = "popular posts"`).
- **Live fields:** the snapshot holds only `(postId, authorId)` in order, plus `builtAt`. Every response builds the posts fresh, so hearts, reply counts, edits and images are current, and deleted posts are skipped. The order and membership can be up to one TTL stale.
- **Cursor:** `cursor::encode(builtAt, "{offset}")`, where `offset` is the decimal number of posts the client has already been given (1–100).
  - Parsing: `cursor::parse`, then the key must be 1–3 ASCII digits with a value of 1–100. Anything else gets 400 `cursor is invalid`.
  - `builtAt` is validated as a stamp and otherwise ignored. If the snapshot was rebuilt in between, the offset applies to the new snapshot, so a post may repeat or be skipped across that page boundary. Clients already dedupe by id (§ 0.7).
  - The cursor reveals nothing beyond the client's own position and the build time.
- **Paging:** `nextCursor` is set when `offset + limit` is less than the number of posts V can see in the snapshot. Otherwise it's `null`.

### 0.4 Blocks: both lists filter, in both directions
- For a signed-in V, both lists leave out posts whose author V has blocked **or** who has blocked V. That's the F059 rule for strangers' posts pushed into a stream, and the F042a rule "the server filters what it pushes or ranks".
- **Latest** filters in SQL, with two primary-key probes per row (`blocks::not_blocked_either`). The walk stops at `limit + 1` rows that pass.
- **Popular** filters the snapshot in Rust. One statement returns which of the snapshot's distinct authors (at most 100) have a block either way with V. Offsets count the filtered list, so paging is per viewer and exact.
- V's own posts are included in both lists.
- Anonymous requests aren't filtered.
- **Clients still collapse** posts by users V blocks (F042a). That only matters after V blocks someone from a card on the page (F042b), and it's already built into `PostCard`.
- **Unchanged:** every other post list (profile, game, collection, tag and saved posts) keeps "blocks don't filter; clients collapse".

### 0.5 The `/posts` page
- **Route:** `/posts`, public. `?sort=latest` selects Latest, and anything else shows Popular. The tab links are `/posts` and `/posts?sort=latest`. The document title is `Posts`.
- **Header:** `PageHeader` with the title `Posts` and the description `What players and creators are posting.` The tabs are a `nav.pf-tabs` with `aria-label="Sort posts"` and two `Link`s, `Popular` and `Latest` (`pf-tab`, with `is-active` and `aria-current="page"` on the current one), the same markup as `/creators`.
- **Under the tabs:**
  - Popular only: a muted line, `The most hearted and replied-to posts of the last 7 days.`
  - Signed in only, on both tabs: `<p className="pf-feed__compose"><Link to="/u/{me}/posts">{PENCIL} Write a post</Link></p>`, the F030 feed pattern, with the pencil `aria-hidden`.
- **List:** `PostCard`s with their attachment cards, 20 per page, `Show more posts` (`pf-btn pf-btn--sm` in `.pf-posts__more`), and the always-mounted `LoadMoreStatus`. When a later page brings nothing new, the status reads `No more posts.` The list follows the `TagPosts` list rules exactly: dedupe by id, a run that skips empty pages, the stall guard, focus after Show more, Retry and delete. They live in one shared hook (§ 4, frontend task 3).
- **Loading:** a `pf-sr-only` `role="status"` line, `Loading posts`, and 3 post skeletons (`aria-hidden`; reuse the existing post skeleton if there is one, otherwise `.pf-post--skeleton` blocks with tokens only).
- **Errors:** a first-page error (including 404 from an older server, and 503) shows `ErrorState` with Retry. A Show more error shows the `LoadMoreStatus` error with Retry. The loaded cards stay.
- **Empty states** (`EmptyState`, icon `✎`):
  - Popular: title `No popular posts yet`, text `Posts with hearts and replies from the last 7 days show up here.`, and an action link `See the latest posts` to `/posts?sort=latest`.
  - Latest, signed in: title `No posts yet`, text `Be the first to post something.`, and an action `Write a post` (primary, to `/u/{me}/posts`).
  - Latest, signed out: title `No posts yet`, text `Be the first to post something.`, and an action `Log in to post` (to the login route with the usual return path).
- **Switching tabs** is a navigation (new location key), so F048 route focus applies, as on `/creators`. The list reloads when the viewer signs in or out (per-viewer fields), as `TagPosts` does.
- **The F056 rule:** cards keep their single `⋯` menu, and nothing new is added inline per item. `Write a post` is a page action.

### 0.6 The home section
- `PopularPostsSection` (in `components/HomeSections.tsx`), placed right after `CreatorSpotlightSection` and before `Recently updated`.
- It requests `GET /api/posts?limit=3` once on mount (Popular is the default, and the client omits `sort`).
- **Markup:** `<section className="pf-shelf pf-home-posts" aria-labelledby="pf-home-posts-title">`, a `.pf-shelf__head` with `<h2 id="pf-home-posts-title" className="pf-section-title">Popular posts</h2>` and `<Link className="pf-shelf__more" to="/posts">See all posts {ARROW}</Link>`, then `.pf-posts` with up to 3 `PostCard`s.
- It's **hidden** (renders nothing) while loading, on any error (404, 503, network) and when there are no valid posts. That's the `CollectionsShelf` rule, so the home page never shows a broken section.
- It reloads when the viewer changes (`myHeart` and `saved` are per viewer).
- Deleting a post from the home card removes it from the section. If none are left, the section disappears.
- It's not shown on the empty-platform home page (it sits inside the existing non-empty branch).

### 0.7 Navigation
- **`nav.ts`:**
  - `MAIN_NAV`: Browse, Creators, **Posts** (`{ id: "posts", label: "Posts", to: "/posts" }`), Feed, Studio;
  - `SHEET_GROUPS` Explore: Browse, Creators, **Posts**, Feed;
  - `FOOTER_COLUMNS` Play: Browse, Creators, **Posts** (`exact: true`), Tags.
  - Posts is shown signed out too.
- `/p/{id}` permalinks are a different route and don't mark the Posts nav item current.
- **Desktop:** View → `P&osts` (id `posts`, no accelerator), directly after `Crea&tors`. It forwards `posts`, and `nativeMenu.ts` navigates to `/posts`. `o` is unused in View, and the existing mnemonic test enforces uniqueness.
- **Help:** the answer to `Who sees my posts?` becomes: `Posts are public: they show on your profile, in your followers' feeds and on the Posts page. A post about a game or a collection also appears on that game's or collection's page.`

### 0.8 What the client sends
- Popular: `GET /api/posts?limit={n}` (no `sort`), with `&cursor={nextCursor}` for later pages.
- Latest: `GET /api/posts?sort=latest&limit={n}`, with `&cursor=` likewise.
- The cursor is sent verbatim and never parsed. A cursor is only valid for the sort that issued it. Sending one to the other sort gets 400 or an arbitrary position, and the client never does that.

## 1. Goal and user stories
- **As a visitor who isn't signed in,** I can read what people are saying on the platform, the popular posts and the newest ones, without an account. That shows me the arcade is alive before I sign up.
- **As a new player with no follows,** I have something to read and people to discover. Every card links to a profile I can follow.
- **As someone who posts,** a good post can reach people beyond my followers, through Popular, which rewards hearts and replies.
- **As a creator,** my dev log shows up next to the games on the home page when people engage with it.
- **As someone who blocked a user,** they don't appear in these lists, and I don't appear in theirs.

## 2. UX notes
- The page is a reading page: tabs on top, one column of the existing post cards, and the same `Show more posts` pattern as tag pages. It has no new components beyond the section and the page, and no new per-item controls.
- Popular is the default because it's the best first impression. Latest is one click away and is the honest firehose.
- The home section is deliberately short (3 posts) and hides itself when there's nothing to show, so a quiet platform's home page looks the same as today.
- The `Posts` header link sits between Creators and Feed: discovery first, then your own feed. On narrow widths it's in the menu sheet's Explore group. The ux-designer owns `docs/DESIGN.md`, and project-manager adds the nav change there after the round (§ 4, Docs).

## 3. Contract changes (summary; normative text lives in docs/)
- **API.md § F064 additions:** the `ExplorePostsPage` type, `GET /api/posts` (checks in order, both sorts, cursors, the block rule, snapshot freshness and the 503), the web routes, the Help text, privacy notes, and the clarification of the F042/F054 sentence "blocks don't filter post lists".
- **ARCHITECTURE.md § F064 additions:** migration `0049_f064.sql` (verbatim), the four statements (verbatim), the snapshot module, the handler flow, the plan and cost tests with absolute budgets, the UI modules and ownership.

## 4. Per-area tasks

### backend-dev (`backend/**`)
1. **Migration** `migrations/0049_f064.sql`: copy ARCHITECTURE § F064 "Migration" verbatim. Never edit `0001`–`0048`. `0041_f060.sql` may be absent; use `0049` anyway (sqlx applies by version, and gaps are fine).
2. **`src/popular_posts_snapshot.rs`** (new; `pub mod popular_posts_snapshot;` in `lib.rs`), per ARCHITECTURE "Popular snapshot":
   - the constants `POPULAR_WINDOW_DAYS = 7`, `POPULAR_CANDIDATES = 1000`, `POPULAR_PER_AUTHOR = 2` and `POPULAR_POSTS_MAX = 100`;
   - `POPULAR_POSTS_SQL`;
   - `PopularPostsSnapshot { built_at: String, rows: Vec<PopularRow> }`, with `PopularRow { post_id: String, author_id: String }`;
   - `pub async fn build(db, now) -> sqlx::Result<PopularPostsSnapshot>`, which takes `now` so the cost test can set the window;
   - `impl Snapshot` (`NAME = "popular posts"`, `load` = `build(db, Utc::now())`), and `pub type PopularPostsCache = SnapshotCache<PopularPostsSnapshot>`;
   - a pure `pick(rows, per_author, max)` for the cap, with unit tests.
3. **`src/lib.rs`:** `AppState.popular_posts: PopularPostsCache`, `new()` in the constructor, and `state.popular_posts.refresh_now(&state.db).await` in the startup block guarded by `creators_ttl > 0`, after the tags snapshot. Update the module doc lists in `snapshot.rs` and `creators_snapshot.rs`.
4. **`src/creators_snapshot.rs` `spawn_refresh`:** refresh `popular_posts` every tick, after `tags`, folded into `ok` like the others.
5. **`src/routes/explore_posts.rs`** (new; `pub mod explore_posts;` in `routes/mod.rs`): `ExplorePostsQuery { sort, cursor, limit }`, `PostSort::parse`, `parse_popular_cursor`, `EXPLORE_LATEST_SQL`, `BLOCKED_AUTHORS_SQL`, and `list_posts` with the check order and flow in ARCHITECTURE "Handler". Reuse:
   - `cursor::{encode, parse}` and `routes::tags::parse_tag_cursor` for Latest;
   - `routes::feed::parse_feed_limit`;
   - `hashtags::FIRST_PAGE_AT`;
   - `posts::{posts_by_ids_sql, posts_for}`.
   The response type is the existing `TagPostsPage` struct, or a new `ExplorePostsPage` struct with the same serde shape (your call; say which).
6. **`src/routes/mod.rs`:** `.route("/posts", get(explore_posts::list_posts).post(posts::create_post))`, replacing the post-only line. Nothing else moves.
7. **Existing plan tests must pass unedited.** If, with statistics, the planner now picks `idx_posts_created` for an existing posts statement (`user_posts_page_sql`, `game_posts_page_sql`, `collection_posts_page_sql`, the 24-hour cap count), pin that statement to its current index with `INDEXED BY` instead of editing a test, and list it in the hand-off.
8. **`backend/README.md`:** one line under posts: "`GET /api/posts?sort=popular|latest`: the public Posts page. Popular is a snapshot refreshed every `CREATORS_TTL_SECS`."
9. **New tests:** `tests/f064.rs` and the ignored `tests/f064/cost.rs` (§ 6). Don't touch `routes/games.rs`, `src/net/` or anything F060 owns.

**Acceptance:** from `backend/`, chained with `&&`:
1. `CARGO_INCREMENTAL=0 cargo test -j 2`;
2. `cargo clippy --all-targets -- -D warnings`;
3. `cargo fmt --check`;
4. `cargo test --release --test f064 -- --ignored --nocapture f064_cost`;
5. `cargo test --release --test f054 -- --ignored --nocapture f054_cost` (the `POST post` row, for the new index's write cost).

Put the § 6 cost table in the hand-off: baseline from `main` at `f413051` for the re-run rows, and after. No new crates.

### frontend-dev (`packages/ui/**`, `apps/web/**`)
1. **`api/types.ts`:** `export type PostSort = "popular" | "latest";` and `export type ExplorePostsPage = { items: Post[]; nextCursor: string | null };` with comments from API § F064.
2. **`api/client.ts`:** `listPosts(query: { sort?: PostSort; cursor?: string | null; limit?: number } = {}, signal?: AbortSignal): Promise<ExplorePostsPage>`. It sends `sort` only when it's `"latest"`, and `cursor` only when it's non-empty (the `listTagPosts` pattern). Public.
3. **`components/usePostCursorList.ts`** (new): extract the list state machine of `TagPosts.tsx` into a hook.
   - Its signature is `usePostCursorList({ fetchPage: (cursor: string | null, limit: number, signal?) => Promise<{ items?: unknown; nextCursor?: unknown }>, pageSize: number, resetKey: string })`. It returns the state, `loadMore`, `retryFirst`, `onDeleted`, and the refs and pending-focus effect inputs the JSX needs.
   - It covers everything from `INITIAL` to the focus effect: dedupe, `runFrom`, the stall guard, the refill effect, the viewer and auth reload, and the 404-hides rule as an option (`hideOn404: boolean`).
   - `TagPosts` uses it with `hideOn404: true`, with no behaviour change. **`TagPosts.test.tsx`, `TagPage.f054.test.tsx`, `TagPage.f059.test.tsx` and `ProfilePosts.f058.test.tsx` pass unedited.**
   - Export the stall error under its existing name, `TAG_POSTS_STALLED`, re-exported from `TagPosts.tsx`, and add an alias `POST_LIST_STALLED`.
4. **`explorePosts.ts`** (new, pure): every text from § 0.5–0.7 as named constants. Also `EXPLORE_POSTS_PATH = "/posts"`, `explorePostsPath(sort: PostSort)` (`/posts` or `/posts?sort=latest`), `parsePostSort(v)` (`"latest"` → latest, anything else → popular), `POST_SORTS = ["popular", "latest"]`, `POST_SORT_LABELS`, `EXPLORE_POSTS_PER_PAGE = 20` and `HOME_POSTS_SIZE = 3`.
5. **`pages/ExplorePostsPage.tsx`** (new): § 0.5. Route `posts` in `WebGameApp.tsx`, public, next to `creators`.
6. **`components/HomeSections.tsx`:** `PopularPostsSection` (§ 0.6). **`pages/HomePage.tsx`:** render it after `<CreatorSpotlightSection />`.
7. **`nav.ts`:** the three additions (§ 0.7). Update `Layout`, `MenuSheet` and footer tests that assert the exact item lists. Add the new items to the expected arrays; never delete an assertion.
8. **`pages/HelpPage.tsx`:** the new `Who sees my posts?` answer. Update the test that asserts the old text, if there is one.
9. **`styles.css`:** only if needed: `.pf-home-posts` spacing and the skeletons, tokens only. No new colours.
10. **`index.ts`:** export `ExplorePostsPage`, `PopularPostsSection`, `listPosts` (through `ApiClient`), the types `PostSort` and `ExplorePostsPage` (the type; give the component export a distinct name if TypeScript complains, for example export the type as `ExplorePostsPageData`, and say which), and the `explorePosts.ts` constants the desktop test uses (`EXPLORE_POSTS_PATH`).
11. **Tests** (§ 6). Don't weaken any F030/F034/F042/F054/F056/F058 assertion.

**Acceptance** (from the repo root, chained with `&&`): `npm test -w @webgame/ui && npm test -w @webgame/ui && npm run typecheck -w @webgame/ui && npm run build:ui && npm run build:web && npm test -w @webgame/desktop`.

### desktop-dev (`apps/desktop/**`)
Runs after frontend-dev, because the vitest needs the built `@webgame/ui`.
1. **`src-tauri/src/menu.rs`:**
   - `FORWARDED` gains `"posts"` after `"creators"`;
   - `VIEW_GROUPS`' second group gains `("posts", "P&osts")` directly after `("creators", "Crea&tors")`;
   - no accelerator;
   - the module doc lists `"posts"` (View → Posts, F064, opens the public `/posts`).
   - Add the unit test `posts_is_forwarded_without_an_accelerator`: it's forwarded, it has no accelerator, and it comes directly after `creators` in View. `view_mnemonics_are_unique` must still pass.
2. **`src/nativeMenu.ts`:** `posts: "/posts"` in the route map, with the doc comment line.
3. **`src/__tests__/f064.desktop.test.tsx`** (new; `describe.skipIf(!ui.EXPLORE_POSTS_PATH)`). Follow `f061.desktop.test.tsx`: the real `App`, the hash router, `SERVER_STORAGE_KEY` = `http://192.168.1.5:8080`, mocked `fetch` and Tauri.
   - **Menu:** a `posts` menu event navigates to `#/posts`. The page requests `GET http://192.168.1.5:8080/api/posts?limit=20` (no `sort`) and renders the mocked post's text.
   - **Tabs:** activating `Latest` navigates to `#/posts?sort=latest` and requests `…/api/posts?sort=latest&limit=20`. `Show more posts` sends the mocked `nextCursor` verbatim as `cursor=`.
   - **Header:** the wide header has a `Posts` link to `#/posts`, signed out.
   - **Home:** on `#/`, a mocked popular page of 2 posts renders the `Popular posts` section, and its `See all posts` link goes to `#/posts`. A 404 for `/api/posts` renders no section and no error.
4. **README:** add `Posts` to the View menu list if the README lists the menu items.

**Acceptance:** `npm run build -w @webgame/desktop && npm test -w @webgame/desktop && cd apps/desktop/src-tauri && cargo test && cargo clippy --all-targets -- -D warnings && cargo fmt --check`.

### engine-dev
None. Not dispatched.

### Docs (project-manager, after the round)
- README "Features": the Posts bullet gains "a public Posts page (`/posts`: Popular this week and Latest) and a Popular posts section on the home page". The Navigation bullet's header list becomes Browse, Creators, Posts, Feed, Studio. The Desktop bullet's menu list gains Posts.
- Ask the ux-designer to record the nav addition and `.pf-home-posts` in `docs/DESIGN.md` (don't edit it while they're working on it).
- ROADMAP: F064 → shipped, with the cost table's headline numbers.

### Sequencing
- backend-dev and frontend-dev run in parallel. The frontend works against the contract and needs no backend build. desktop-dev runs after frontend-dev.
- Inside the frontend, do the hook extraction (task 3) first and run the four `TagPosts` test files before building the page on it.
- **F060 overlap:** see the top. If F060 merges first, rebase `lib.rs` and `routes/mod.rs` (additive lines only).

## 5. Edge cases and security
- **Blocks:** both directions, both lists (§ 0.4). A block made between two page loads takes effect on the next request. Already-loaded cards collapse through the existing `PostCard` block state. Blocks never leak through Popular: the snapshot is viewer-independent, and filtering happens per request.
- **Deleted posts and users:** they're skipped at read time (`posts_by_ids_sql` returns no row). A deleted user's posts cascade away. Popular may return a short page until the next refresh. `nextCursor` still follows the snapshot offsets, so paging never stalls (the client's stall guard covers a pathological server).
- **Moderation:** a report `delete` removes the post everywhere at once. Popular drops it at the next read (skipped) and the next build (gone).
- **Edits:** they never change position. An edit made after the snapshot shows up at once, because fields are live.
- **Posts attached to unpublished or private targets:** the post is public, and its attachment follows `posts_for`'s visibility (`null` game or collection → "no longer available"), as on every list.
- **Gaming Popular:** self-hearts are impossible, there are at most 2 posts per author, and the score is visible on the card (hearts and replies), so manipulation shows. Reply flooding is bounded by F031's caps and `Limit::PostReply`. Mass accounts are a moderation problem, as for ratings and trending today.
- **Cost:** Latest is an index walk that stops at `limit + 1` qualifying rows. The pathological case is a viewer who blocked the authors of the newest posts, and it's budgeted (§ 6). Popular reads ≤ 100 snapshot rows, plus one block probe statement over ≤ 100 authors. The snapshot build runs off the request path once per TTL.
- **Cursors:** they're validated strictly and bound, never spliced. A Popular cursor holds only an offset of 1–100 and a build stamp. A Latest cursor holds the last row's own `createdAt` and id, which the client already has. Neither reveals rowids or totals.
- **No `total`:** neither list reveals how many posts exist.
- **Anonymous access:** both lists are public, like profiles and tag pages, which already show every post. No rate limit, like the other public post lists. Every request is bounded by `limit ≤ 50`.
- **Old clients:** they never call the endpoint. **Old servers:** the page shows its error state, and the home section stays hidden on 404.
- **ASCII rule:** new UI source is ASCII-only (§ 0). A test checks the new files.

## 6. Test expectations

### Backend: `tests/f064.rs` (plus unit tests in the new modules)
- **Unit:**
  - `PostSort::parse`: `None`, `""` and `"popular"` → Popular; `"latest"` → Latest; `"top"` → 400 `Unknown sort 'top' (expected popular or latest)`; a 100-character value is echoed cut to 40 characters.
  - `parse_popular_cursor`: blank → `None`. `encode(stamp, "1")`, `"20"` and `"100"` → offsets. `"0"`, `"101"`, `"1000"`, `"-1"`, `"a"`, a Latest cursor (UUID key) and non-base64 → `cursor is invalid`.
  - `pick`: an author with 5 top posts keeps their first 2 in order; the result stops at `max`; a stable order with ties.
- **Latest:**
  - order: `createdAt` desc, then id desc, including two posts with the same `createdAt`;
  - paging is exact against a brute-force reference (every post, limit 1, 2, 7 and 50, walked to the end): no gaps and no repeats;
  - an edited post keeps its position;
  - a post deleted between pages doesn't break paging;
  - `limit=0` → 1 item, `limit=500` → at most 50, `limit=x` → 400 `limit must be an integer`;
  - a tampered cursor → 400 `cursor is invalid`.
- **Popular:**
  - with `CREATORS_TTL_SECS = 0` (inline builds), the order is the score, then `createdAt`, then id;
  - a post with 0 hearts and 0 replies is absent;
  - a post 8 days old (by `createdAt`) is absent, and one 6 days old is present;
  - an author with 3 qualifying posts appears twice (their top 2);
  - with more than 100 qualifying posts, paging stops at 100 in total;
  - `nextCursor` is `null` on the last page;
  - heart counts in the response are live: heart a listed post and the next request shows the new count;
  - a deleted post is skipped.
  - **Snapshot unavailable:** with a TTL > 0 and the startup build forced to fail (the review 13 L3 test pattern), you get 503 `unavailable` with `Retry-After` and the message `The popular posts list is temporarily unavailable; try again in {n} seconds`.
- **Blocks (both sorts):**
  - V blocked B → B's posts are absent for V, present for anonymous requests and for a third user;
  - B blocked V → B's posts are absent for V;
  - after V unblocks, they're back;
  - with V's blocks covering some of the snapshot's authors, Popular's offsets count the filtered list: pages of limit 1 walk exactly the visible posts;
  - V's own posts are present.
- **Viewer fields:** `myHeart`, `saved`, `canEdit` and `canDelete` are correct for the author, an admin, another user and anonymous.
- **Errors:** `sort=top` → 400, checked before `cursor` and `limit` (a request with all three bad reports the sort).
- **Route:** `POST /api/posts` is unchanged (an existing create test passes), and `GET /api/posts/{id}` still works.
- **Plan test** `f064_query_plans_with_statistics` (populate, `analyze_full`, real binds):
  - `EXPLORE_LATEST_SQL` (anonymous and signed in) → `SEARCH p USING COVERING INDEX idx_posts_created` with a `created_at` range, no `USE TEMP B-TREE`, and both `user_blocks` probes as `SEARCH … USING COVERING INDEX sqlite_autoindex_user_blocks_1 (blocker_id=? AND blocked_id=?)`;
  - `POPULAR_POSTS_SQL` → `SEARCH p USING INDEX idx_posts_created (created_at>?)`, and no `SCAN p` (the temp B-tree for the score order is expected);
  - `BLOCKED_AUTHORS_SQL` → the `json_each` scan plus the two primary-key probes, and no `SCAN user_blocks`.
  - The existing posts plan tests pass unedited (§ 4, backend task 7).

### Cost (`tests/f064/cost.rs`, `#[ignore]`, release, the F049 method, medians)
**Scale:** the `f054_cost` scale (300,000 posts from `2026-04-01T00:00:00Z` at 1-second steps, 300,000 replies on `p0`–`p1499`, mia = `u000000` with 1,000 blocks), plus:
- `hearts = n % 17` on posts `p{n}` with `n % 3 = 0` (set directly; the cost test doesn't need `post_hearts` rows for the score);
- **bea**, a new user who blocked the 1,000 distinct authors of the newest 1,000 posts.
Popular builds bind `now` explicitly.

| Row | Budget (absolute median) |
|---|---|
| `GET /api/posts?sort=latest&limit=20`, anonymous | ≤ 15 ms |
| `GET /api/posts?sort=latest&limit=20`, mia | ≤ 15 ms |
| `GET /api/posts?sort=latest&limit=50`, mia | ≤ 30 ms |
| `GET /api/posts?sort=latest&limit=20`, mia, cursor 100,000 deep | ≤ 15 ms |
| `GET /api/posts?sort=latest&limit=20`, bea (the newest 1,000 authors blocked) | ≤ 20 ms |
| `EXPLORE_LATEST_SQL` alone, bea, limit 21 | ≤ 6 ms |
| `GET /api/posts?limit=20` (Popular, warm snapshot), mia | ≤ 15 ms |
| `GET /api/posts?limit=3` (Popular, warm snapshot), anonymous | ≤ 6 ms |
| `popular_posts_snapshot::build`, window covering all 300,000 posts | ≤ 400 ms |
| `popular_posts_snapshot::build`, window covering the newest 50,000 posts | ≤ 80 ms |
| Migration `0049` replay (`CREATE INDEX` over 300,000 posts) | ≤ 3 s |
| `f054_cost` `POST post (5 tags, 2 mentions)` (re-run) | ≤ 15 ms (unchanged) |

- **No slower rule:** for the `POST post` row, report baseline (`main` at `f413051`, from `git archive`) and after medians from the same session. The after median must be within **+1.0 ms or +15%, whichever is larger,** of the baseline.

### Frontend (vitest, `packages/ui/src/__tests__/`)
- **`explorePosts.test.ts`:** `parsePostSort`, `explorePostsPath`, the constants verbatim.
- **`ApiClient.f064.test.ts`:** `listPosts()` → `/api/posts?limit=…` without `sort`. `listPosts({ sort: "latest", cursor: "abc" })` → `sort=latest&cursor=abc`. An empty cursor is omitted.
- **`ExplorePostsPage.test.tsx`:**
  - heading `Posts` and the description;
  - the two tab links with the right `href`s, `aria-current` on the active one, and `?sort=bogus` showing Popular;
  - the Popular hint only on Popular;
  - `Write a post` only when signed in, linking to `/u/{me}/posts`;
  - the cards render;
  - `Show more posts` sends `nextCursor` verbatim, dedupes an overlapping id, shows `No more posts.` when a page brings nothing new, and keeps cards on a Show more error with Retry;
  - the first-page error shows `ErrorState` with Retry;
  - the three empty states verbatim, with their actions;
  - deleting a card moves focus as in `TagPosts`;
  - signing in reloads the list.
- **`usePostCursorList.test.tsx`:** the shared hook with a fake `fetchPage`: the empty-page run, the stall guard (`POST_LIST_STALLED`), the refill after deleting the last card, and `hideOn404`.
- **`HomePage.f064.test.tsx`:**
  - the section renders after the creator spotlight and before `Recently updated`, with 3 cards, the heading `Popular posts` and the `See all posts` link to `/posts`;
  - it's hidden on 404, 503, a network error and an empty page, and while loading;
  - it isn't rendered on the empty-platform home;
  - deleting the only card removes the section.
- **Nav:** `Layout`/`MenuSheet`/footer tests include `Posts` in the expected order, signed in and signed out.
- **Help:** the new answer verbatim.
- **Source rule:** a test asserts that `ExplorePostsPage.tsx`, `explorePosts.ts`, `usePostCursorList.ts` and the changed parts of `HomeSections.tsx` contain no non-ASCII characters (the existing design-test pattern).
- **Unchanged:** the four `TagPosts` test files (§ 4, frontend task 3).

### Desktop
`f064.desktop.test.tsx` and the Rust `posts_is_forwarded_without_an_accelerator` (§ 4).

### Manual end to end
1. Signed out, open `/`. With some hearted posts from this week, `Popular posts` shows 3 cards. `See all posts` opens `/posts` on Popular.
2. Switch to `Latest`. The newest post is first. `Show more posts` until the end shows `No more posts.`
3. Sign in as V and block one author from a card's `⋯` menu. Their cards collapse. Reload: they're gone from both tabs. Sign in as the blocked user: V's posts are gone for them too.
4. Heart a post on Latest, then reload Popular after the refresh interval: it moves up.
5. Desktop: View → Posts opens the page against the configured server.
