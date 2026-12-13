# F036: Tag pages (with F045 pinned posts)

Status: **shipped**. Size: **M** (two S items folded into one round). Areas: backend, frontend, desktop (verification only). Engine: none.

Size breakdown:
- **backend:** migration `0031_f036.sql` (`posts.pinned_at` with a unique partial index per author, and a covering `collection_games(game_id, collection_id)` index that replaces the F008 one). One public list, `GET /api/tags/{tag}/collections`, in `routes/tags.rs`. Two pin endpoints, `PUT`/`DELETE /api/posts/{id}/pin`, in `routes/posts.rs`. `Post.pinned` and `UserProfileResponse.pinnedPost`. A plan test with statistics present, and an ignored cost test.
- **frontend:** a new **tag page** at `/tags/{tag}` (header with breadcrumbs, count and Copy link, sort toggles, the game grid, a **Collections with #tag games** section), tag links moved from `/browse?tag=` to the tag page in four places, **Pin to profile** / **Unpin** on your own posts in your profile's Posts section, a **Pinned** card first in the Posts section and the Overview shelf, and one Help entry.
- **desktop:** one verification test. No source changes.

Contracts: `docs/API.md` § F036 additions, `docs/ARCHITECTURE.md` § F036 additions, `docs/GAME_FORMAT.md` § F036 additions (none).

Depends on: F003/F032 (`GET /api/games?tag=&sort=`, `BROWSE_SORTS`), F008 (`COLLECTION_SELECT`, `summaries_for`, `CollectionGrid`), F017 (the pin pattern), F028 (profile shell, `CopyLinkButton`, `appShareUrl`), F030/F031 (`posts`, `POST_SELECT`, `posts_for`, `PostCard`, `ProfilePosts`), F033 (`TAGS_INDEX_PATH`, `tagCountText`, tag tiles), F034 (`PageHeader`, `Breadcrumbs`, `EmptyState headingLevel`), F043 (the plan helpers in `tests/common/mod.rs`). All shipped.

**Folded in: F045 (Pin a post).** F036 adds a page and F045 adds a profile control. Each needs one small schema change and at most two endpoints, and they share one migration. Together they fill one backend round (a migration, three endpoints, two response fields) and one frontend round (a page, a section, card and list props).

**Migration: `0031_f036.sql`.** The next free number becomes `0032` (renumbered: review 14 took `0030_review14.sql`).

## 0. Decisions on ambiguities (read first)
Tests assert the texts, orders, ids and attributes below verbatim. `→` is U+2192, `›` is U+203A, `🏷` is U+1F3F7 and `📌` is U+1F4CC. "Narrow" means `HEADER_COLLAPSE_QUERY` = `(max-width: 860px)` matches; where `window.matchMedia` is missing (jsdom) the layout is wide.

### 0.1 Scope
- **Tag page:** `/tags/{tag}` is a public page per tag. It has a header with the game count, the sortable game grid for the tag (the F032 Browse sorts and paging) and the public collections that contain the tag's published games.
- **Tag links:** tag chips on game pages, the home "Browse by tag" chips, and the F033 search tag tiles and tag chips now go to the tag page. The Browse page's tag chips stay as in-page filters, and `/browse?tag=` keeps working unchanged.
- **Pinned post:** an author pins one of their own posts. It shows first, with a `Pinned` label, in their profile's Posts section and in the Overview's Posts shelf. Pinning another post replaces it after a confirmation (the F017 pattern). Only the author can pin or unpin, not admins. An admin who deletes the post removes the pin with it.
- Out of scope this round:
  - tag descriptions, tag following, related tags and tag moderation;
  - a `/tags/{tag}` Open Graph card (that's F041);
  - pin controls on the permalink, the feed or the game/collection posts sections;
  - a `Pinned` label anywhere outside the author's profile;
  - pinning several posts;
  - notifications or feed events for pins.

### 0.2 Tag normalisation and paths
- A tag is compared the way F003 stores tags: trimmed, then lowercased (`normalise_tags`: Rust `to_lowercase`, JS `toLowerCase`). The client's `normaliseTag(raw)` = `raw.trim().toLowerCase()`.
- `tagPath(tag, { sort, page } = {})` = `/tags/{encodeURIComponent(tag)}`, plus a query with keys in this order: `sort` (omitted for `new` or absent) and `page` (omitted when ≤ 1 or not an integer). For example, `tagPath("tower defense", { sort: "top", page: 2 })` = `/tags/tower%20defense?sort=top&page=2`.
- React Router 7 decodes `%2F` in a param back to `/`, so tags containing `/`, `%`, `?`, `#` or spaces round-trip. The tests cover `c++`, `tower defense` and `a/b`.
- **Canonical URL:** when the decoded `:tag` param differs from `normaliseTag(param)` (case or surrounding spaces), the page renders `<Navigate replace to={tagPath(normalised, { sort, page })} />` and keeps the current `sort` and `page`. When the normalised tag is empty, it renders `<Navigate replace to="/search?type=tags" />` (`TAGS_INDEX_PATH`).
- The server applies the same trim and lowercase to `{tag}` in `GET /api/tags/{tag}/collections`. `GET /api/games?tag=` already lowercases.

### 0.3 Tag page layout (`pages/TagPage.tsx`, route `tags/:tag`)
- Public. `useDocumentTitle("#" + tag)`, so the title is `#puzzle · Pixelforge Arcade`. Root: `<div className="pf-container pf-page pf-tag-page">`.
- **Header:** `PageHeader` with:
  - `breadcrumbs={[{ label: "Tags", to: TAGS_INDEX_PATH }, { label: "#" + tag }]}`, which renders `Tags › #puzzle`;
  - `title={"#" + tag}` and `headingRef` (so the h1 is focusable);
  - `description`: `tagGamesText(total, sort)` once the games request has loaded without an error, otherwise none. That is `1 game`, `12 games` or `1,234 games` (the F033 `tagCountText`), and for `sort=updated` `1 updated game` or `3 updated games`;
  - `actions`: `<CopyLinkButton url={appShareUrl(config, tagPath(tag))} />`. The link never carries `sort` or `page`.
- **Sort:** directly under the header, `<ToggleGroup label="Sort games" items={…BROWSE_SORTS} value={sort} onChange={…} className="pf-tag-page__sorts" />`. These are the six F032 sorts in the Browse order (New, Trending, Popular, Top rated, Most favorited, Recently updated). `?sort=` is parsed like Browse: an unknown value shows New. A change writes `sort` (deleted for `new`), drops `page` and leaves focus on the pressed toggle.
- **Games:** `api.listGames({ tag, sort, page, perPage: TAG_PAGE_PER_PAGE })` with `TAG_PAGE_PER_PAGE = 24`, so the request is `GET /api/games?tag=puzzle&sort=new&page=1&perPage=24`. `page` comes from `?page=` through the existing `parsePage`. While loading, `GameGrid loading` shows; then `GameGrid games={items} highlight={sort === "trending" ? "trending" : undefined}`.
- **Paging:** `Pagination` under the grid when the list has loaded without an error. `onPage` writes `page` (deleted for 1), then focuses the h1 with `preventScroll` and calls `scrollIntoView({ block: "start" })` when it is available. This is the F043 history-page rule.
- **Collections:** `<TagCollections key={tag} tag={tag} />` after the pagination, on every page of the grid (§ 0.4). It hides itself when there is nothing to show.
- **States:** see § 0.10.

### 0.4 Collections section (`components/TagCollections.tsx`)
- **Request:** `api.listTagCollections(tag, { page: 1, perPage: TAG_COLLECTIONS_PER_PAGE })` with `TAG_COLLECTIONS_PER_PAGE = 6`, so the URL is `/api/tags/puzzle/collections?page=1&perPage=6`. It runs after auth has settled (`useAuth().loading` false), with deps `[api, tag, user?.id]`, because `gameCount` and `coverUrls` follow the F008 viewer rule.
- **Hidden:** while the first page loads (no skeleton; the section sits below the grid), on any first-load error (logged with `console.warn`, which covers older servers that answer 404), and when the first page has no valid item. An item is valid when `isValidTagCollection(x)` holds (§ 0.11).
- **Markup:**
  ```html
  <section class="pf-shelf pf-tag-collections" aria-labelledby="pf-tag-collections-title">
    <div class="pf-shelf__head">
      <h2 id="pf-tag-collections-title" class="pf-section-title" tabindex="-1">Collections with #puzzle games <span class="pf-muted pf-section-title__count">{formatCount(total)}</span></h2>
    </div>
    <!-- CollectionGrid collections={items} showOwner -->
    <div class="pf-tag-collections__more"><button type="button" class="pf-btn pf-btn--sm">Show more collections</button></div>
  </section>
  ```
  So the heading's accessible name is, for example, `Collections with #puzzle games 8`.
- **Show more collections:** shown while `items.length < total`. It loads page `loadedPages + 1` (same `perPage`), appends, and drops duplicates by id. While it loads, the button shows a `Spinner` (size 12) before the text and has `aria-disabled="true"`, and clicks are ignored. Afterwards, focus moves to the `.pf-collection-card__link` of the first newly added card. If the page adds nothing new, `total` is clamped to `items.length`, so the button can't loop. A failure keeps the loaded cards and shows `LoadError` with `Couldn't load more: {errorMessage}` and a retry that repeats the same load.
- Nothing is announced on load.

### 0.5 Tag links that move to the tag page
| Where | Before | After |
|---|---|---|
| Game page tag chips (`GamePage.tsx`) | `browsePath({ tag })` | `tagPath(tag)` |
| Home "Browse by tag" chips (`HomeSections.tsx` `TagsSection`) | `browsePath({ tag })` | `tagPath(tag)` |
| Search Tags tab tiles (`SearchPage.tsx` `ResultList`) | `browsePath({ tag })` | `tagPath(tag)` |
| Search "Try a popular tag" and "Popular tags" chips (`NoResults`, `StartState`) | `browsePath({ tag })` | `tagPath(tag)` |
- The Browse page tag chips stay `button`s that filter the grid in place (`aria-pressed`). `browsePath`, `/browse?tag=` and the F032 legacy `/?tag=` redirect are unchanged.
- The `TagsSection` doc comment changes to say the chips link to tag pages.

### 0.6 Pinned post: server rules
- `posts.pinned_at` is NULL (not pinned) or an RFC 3339 millisecond time. A unique partial index allows at most one pinned post per author.
- **`PUT /api/posts/{id}/pin`** checks, in order: auth → 401; unknown post → 404 `Post not found`; the caller isn't the author → 403 `forbidden` (admins too); `Limit::ThreadTools` → 429. Then one `BEGIN IMMEDIATE` transaction:
  1. unpin the author's other pinned post, if any;
  2. pin this one, keeping the first `pinned_at` when it is already pinned.

  If the post was deleted between the check and the transaction, the second statement changes no row, the transaction rolls back (so the earlier pin is kept) and the response is 404 `Post not found`.
- **`DELETE /api/posts/{id}/pin`**: the same check order, then `pinned_at = NULL` on this post. If the post isn't pinned, nothing changes.
- Both return 200 with the `Post` as the caller sees it (`pinned` true or false). Both are idempotent, ignore any request body, and write no notifications and no feed events.
- **`Post.pinned`** (every `Post` the API returns) is `pinned_at IS NOT NULL`.
- **`UserProfileResponse.pinnedPost`**: the user's pinned post as the viewer sees it (`posts_for`), or `null`. It is the same post for every viewer, because posts are public.
- **`GET /api/users/{u}/posts`** keeps its order and `total`. The pinned post stays in its chronological place, with `pinned: true`. Clients lift it to the top (§ 0.7).
- Deleting the post (author, admin or a report `delete`) removes the pin with the row. `clearProfile` doesn't touch posts or pins.

### 0.7 Pinned post: profile UI
`ProfilePosts` (`components/ProfilePosts.tsx`) gains two props:
```ts
/** F045: UserProfileResponse.pinnedPost. undefined = the server has no pins (no pinned slot, no Pin buttons); null = none pinned. */
pinned?: Post | null;
/** F045: show Pin to profile / Unpin on the viewer's own posts (your own profile's Posts section only). */
pinControls?: boolean;
```
- **Shown pinned post:** the last pin or unpin result made in this component, until the `pinned` prop changes identity (the F029 `saved.base` pattern in `ProfileFeatured`). Otherwise it is `pinned` when `isValidPost(pinned)`, else none.
- **Order:** when there is a shown pinned post, it renders first as `<PostCard post={shown} pinned … />`. It is followed by the loaded items without that id. The raw `items` and `total` are unchanged, so offsets, `Load more` and `pagesForOffset` keep working.
- **Overview shelf** (`preview` = `PROFILE_POSTS_PREVIEW` = 3): the pinned card, then the first `preview - 1` of the other items (no pinned post: the first `preview` items, as before). The request is unchanged (`perPage = 3`). `See all {total} posts →` is unchanged.
- **Empty rule:** the list counts as empty only when it has no items **and** no shown pinned post.
- **Who passes what:**
  - `ProfileOverview` passes `pinned={profile.pinnedPost}`.
  - `ProfilePostsTab` passes `pinned={profile.pinnedPost}` and `pinControls={isMe}`.
  - The F044 `AttachedPosts`, the feed and `PostPage` are unchanged.
- **Pinned label** (`PostCard` `pinned` prop): the article gets the extra class `pf-post--pinned`, and its first child is `<p class="pf-post__pinned pf-muted pf-small"><span aria-hidden="true">📌</span> Pinned</p>`.
- **Pin controls** (`PostCard` `pinControl` prop, § 0.8) are passed to every card in the list, pinned or not, but only when `pinControls` is true and `pinned !== undefined`.
- **After a successful pin:**
  - the shown pinned post becomes the returned `Post`;
  - focus moves to the pinned card's `article.pf-post` (the first card), after render;
  - `onChanged` runs (the profile shell reloads, so `pinnedPost` catches up).
- **After a successful unpin:**
  - the shown pinned post becomes none;
  - focus moves to that post's card in the list (`article[data-post-id="{id}"]`) when it is loaded, else the first card, else `focusFallback`, else the heading;
  - `onChanged` runs.
- **Delete of the pinned card:** the shown pinned post becomes none and the item is removed from `items`. Focus follows the existing delete rule, with the pinned card counting as index 0. `onChanged` runs.

### 0.8 `PostCard` changes (`components/PostCard.tsx`)
New optional props. Without them, the output is unchanged apart from the `data-post-id` attribute.
```ts
/** F045: the card is the profile's pinned post (the "Pinned" label and class). */
pinned?: boolean;
/** F045: author-only Pin/Unpin. `replaces`: another post is pinned now (pinning asks first). */
pinControl?: { replaces: boolean; onChange: (post: Post, pinned: boolean) => void };
```
- Every `article.pf-post` gets `data-post-id="{post.id}"`.
- **Button:** rendered when `pinControl` is set and the viewer is the author (`isAuthor`). It sits in `.pf-post__actions` after the replies link and before Delete:
  - not pinned: `<button type="button" class="pf-btn pf-btn--ghost pf-btn--sm pf-post__pin">Pin to profile</button>`, plus `aria-haspopup="dialog"` when `pinControl.replaces`;
  - pinned (`pinned` prop true): `<button type="button" class="pf-btn pf-btn--ghost pf-btn--sm pf-post__pin">Unpin</button>`.
  
  While the request runs, the button has `aria-disabled="true"` and ignores clicks. The actions row now renders whenever this button shows, even for an older server without F031 fields.
- **Pin when `replaces` is true:** a `ConfirmDialog` with `title="Replace your pinned post?"`, `confirmLabel="Pin this post"` (not `danger`) and `busy` while the request runs. Its body is `Your profile shows one pinned post. This post will take its place, and the other one goes back to its spot in your posts.` When `replaces` is false, the request is sent at once.
- **Requests:** `api.pinPost(id)` / `api.unpinPost(id)`.
  - On success: close the dialog, `toast.success("Post pinned to your profile")` / `toast.success("Post unpinned")`, then `pinControl.onChange(returnedPost, true | false)`.
  - On failure: close the dialog, then `toast.error("Couldn't pin the post", errorMessage(e))` / `toast.error("Couldn't unpin the post", errorMessage(e))`. Nothing else changes.

### 0.9 Help (`pages/HelpPage.tsx` `HELP_TOPICS`)
- Topic `posts`: a new entry directly after `Who sees my posts?`:
  - q: `Can I keep a post at the top of my profile?`
  - a: `Yes. In the Posts section of your profile, choose Pin to profile on one of your posts. It shows first on your profile with a Pinned label until you unpin it. You can pin one post at a time.`
- Topic `playing`: the answer to `How do I find games?` gains a last sentence: `Select a tag on a game page or in Search to see every game with that tag and the collections that feature them.`

### 0.10 Empty, error and edge states
| Situation | Shows |
|---|---|
| Tag page, `page` 1, `total` 0, sort not `updated` | `EmptyState` `headingLevel={2}`, icon `🏷`, title `No games tagged #{tag} yet`, text `Games appear here when their creators add the #{tag} tag.`, action `<Link class="pf-btn pf-btn--primary" to="/search?type=tags">See all tags</Link>`. No pagination. The header has the description `0 games`. |
| Tag page, `page` 1, `total` 0, `sort=updated` | `EmptyState` `headingLevel={2}`, icon `🏷`, title `No updated #{tag} games yet`, text `Games show up here after their creators publish an update.`, action `<button type="button" class="pf-btn">Show all #{tag} games</button>` (clears `sort` and `page`) |
| Tag page, `page > 1` with no items | `EmptyState` `headingLevel={2}` title `No more games.` with `<Link to={tagPath(tag, { sort })}>Back to the first page</Link>` |
| Tag page, games request fails | `ErrorState` `headingLevel={2}` with `onRetry={reload}` (a network error shows F034's `Can't reach the server`). No description. |
| Collections section: none, an error, or an older server | no section |
| `/tags/Puzzle` or `/tags/%20puzzle%20` | replaced by `/tags/puzzle` (with `sort`/`page` kept) |
| `/tags/%20` | replaced by `/search?type=tags` |
| A tag used only by unpublished games | the `No games tagged …` state (also for the owner: `GET /api/games?tag=` lists published games only) |
| Profile without a pinned post, or an older server | Posts section and shelf exactly as before |
| Another user's profile with a pinned post | the pinned card first with `Pinned`, and no Pin buttons |
| Your own profile, Overview shelf | the pinned card first, no Pin buttons (pin from the Posts section) |
| Pinned post deleted by an admin | `pinnedPost` is `null` on the next load; nothing else changes |
| The pinned post is older than the loaded pages | it shows at the top; when it is unpinned, it leaves the top and reappears in its place once that page is loaded |

### 0.11 Validation helpers (`tags.ts`)
- `isValidTagCollection(x)`: an object with a string `id`, a string `title` and an `owner` object with a string `username`. Anything else is dropped.
- `tagGamesText(total, sort)`: `sort === "updated"` → `1 updated game` / `{n} updated games` (with `toLocaleString("en-US")`); otherwise `tagCountText(total)`.
- `tagCollectionsTitle(tag)` = `Collections with #{tag} games`.

### 0.12 Responsive behaviour
- Tag page header: the F034 `pf-pagehead--row` rules. Copy link wraps under the title when narrow.
- Sort toggles (`.pf-tag-page__sorts`): `margin: 8px 0 16px; max-width: 100%; overflow-x: auto; scrollbar-width: none`, with `.pf-tag-page__sorts .pf-tab { white-space: nowrap }`. This is the F035 creators rule, so six sorts scroll sideways on phones instead of wrapping.
- Grid and collections: the existing `.pf-grid` and `.pf-collection-grid` rules. `.pf-tag-collections { margin-top: 32px }`, and `.pf-tag-collections__more { display: flex; justify-content: center; margin-top: 16px }`.
- `.pf-post__pinned`: `margin: 0 0 6px; display: flex; gap: 6px; align-items: center`.
- At `(max-width: 480px)`, `.pf-post__actions` wraps (it already uses flex). The Pin button is at least 44 px tall, like the other action buttons there.
- No animation anywhere.

### 0.13 Desktop
- No menu item: tag pages are reached through links. Under the hash router the route is `#/tags/{tag}`, and the Copy link button gives `{serverBase}/tags/{tag}` (the F028 `appShareUrl` rule).

## 1. Goal and user stories
Goal: tags become browsable places with clean, shareable URLs, and authors choose which post greets visitors on their profile.

- As a player, I select `#puzzle` on a game page and land on a page with every puzzle game, sortable, plus the collections people made around them.
- As a player, I share `/tags/puzzle` with a friend and it opens the same page.
- As a curator, my collection of puzzle games appears on the `#puzzle` page.
- As a creator, I pin my "Start here" dev log so it's the first thing visitors see under Posts, and I can replace it with a newer one.
- As a visitor, I see a creator's pinned post first, marked `Pinned`.
- As a desktop user, tag links and Copy link work the same way.

## 2. UX notes
- Existing visual language only: `pf-pagehead`, `pf-breadcrumbs`, `pf-tabs`, `pf-grid`, `pf-shelf`, `pf-collection-grid`, `pf-post`, `pf-btn`, `pf-muted`, `pf-small`, `pf-section-title__count`.
- The tag page looks like Browse with a real header. It has no tag chip row, because the page *is* the tag.
- The `Pinned` label sits above the author line, like the common social pattern. It is muted text with a pin icon, not a coloured badge, so it doesn't compete with the `Creator`/`Curator` badges.
- `Pin to profile` sits among the quiet actions (ghost button), never as a primary call to action.

## 3. Contract changes (summary; normative text lives in docs/)
- **API.md § F036 additions:** `Post.pinned`, `UserProfileResponse.pinnedPost`; endpoints `PUT`/`DELETE /api/posts/{id}/pin` and `GET /api/tags/{tag}/collections`; the changed `GET /api/users/{username}`; web route `/tags/{tag}`; rate limits; privacy.
- **ARCHITECTURE.md § F036 additions:** migration `0031_f036.sql` verbatim, the pin transaction, the tag collections SQL with its join forms, the plan and cost tests, the UI modules and ownership.
- **GAME_FORMAT.md § F036 additions:** none.

## 4. Per-area tasks

### backend-dev (`backend/**`)
1. **Migration `migrations/0031_f036.sql`**, verbatim from ARCHITECTURE § F036 additions. No other schema change.
2. **`src/routes/posts.rs`:**
   - `POST_SELECT` gains `p.pinned_at` (after `p.locked_at`). `Post` gains `pub pinned: bool` (`/// F045: …`), set in `posts_for` from `pinned_at.is_some()`.
   - `pub fn pinned_post_sql() -> String` and `pub const UNPIN_OTHERS_SQL`, `PIN_SQL`, `UNPIN_SQL` per ARCHITECTURE.
   - `pub(crate) async fn load_pinned_post(state, author_id, viewer) -> AppResult<Option<Post>>`: runs `pinned_post_sql()`, then `posts_for`.
   - Handlers `pin_post` and `unpin_post` (`AuthUser`, `ApiPath<String>`). The check order is § 0.6: `post_meta` (404) → `meta.author_id != user.id` → `AppError::forbidden()` → `limit_user(…, Limit::ThreadTools, …)`. The pin runs in `begin_with("BEGIN IMMEDIATE")`: `UNPIN_OTHERS_SQL`, then `PIN_SQL`. If `PIN_SQL` affects 0 rows → `Err(AppError::not_found(NOT_FOUND))`, and dropping `tx` rolls back. Unpin is a single `UNPIN_SQL`. Both return `Json(load_post(&state, &id, Some(&user.id)).await?)`.
3. **`src/routes/users.rs`:** `UserProfile` gains `pub pinned_post: Option<Post>` (serialised as `pinnedPost`, `null` when none), filled with `posts::load_pinned_post(&state, &id, viewer.id())` in `get_user`.
4. **`src/routes/tags.rs`:**
   - `pub const TAG_COLLECTIONS_PER_PAGE_DEFAULT: i64 = 12;` `pub const TAG_COLLECTIONS_PER_PAGE_MAX: i64 = 48;`
   - `pub fn tag_collections_page_sql()`, `pub fn tag_collections_total_sql()` per ARCHITECTURE.
   - Handler `list_tag_collections` (`MaybeAuthUser`, `ApiPath<String>`, `ApiQuery<posts::PostsQuery>`):
     1. `parse_paging(…, 12)`, then clamp to 1–48.
     2. `tag = path.trim().to_lowercase()`. If it is empty or has more than `games::TAG_LEN_MAX` characters, return an empty page (`total` 0) with no query.
     3. Run the page SQL. Skip the total when `page == 1` and the page is short (`total` = the row count); otherwise run the total SQL.
     4. Load the rows with `{COLLECTION_SELECT} WHERE c.id IN (SELECT value FROM json_each(?1))`, put them back in page order (skip ids that vanished), and return `summaries_for(…, viewer.id())`.
5. **`src/routes/mod.rs`:**
   - `.route("/posts/{id}/pin", put(posts::pin_post).delete(posts::unpin_post))` next to the lock route;
   - `.route("/tags/{tag}/collections", get(tags::list_tag_collections))` next to `/tags`.
6. **`tests/f008.rs`:** the migration test (around line 1610) counts F008 indexes on the fully migrated database. Change `'idx_collection_games_game'` there to `'idx_collection_games_game_coll'`; the expected count stays 3.
7. **Tests `tests/f036.rs`** (§ 6). Use the plan helpers in `tests/common/mod.rs`.
8. **README** (`backend/README.md`): add the three endpoints to the endpoint list, and note that `GET /api/users/{u}` has `pinnedPost`.

**Acceptance:** from `backend/`: `CARGO_INCREMENTAL=0 cargo test -j 2` (all suites), `cargo clippy --all-targets -- -D warnings`, `cargo fmt --check`. One migration (`0031`), no new crates, no new rate-limit bucket. Report the `f036_cost` timings (release) in the hand-off.

### frontend-dev (`packages/ui/**`, `apps/web/**`)
1. **`src/api/types.ts`:** `Post.pinned?: boolean` (`/** F045. Older servers omit it. */`); `UserProfileResponse.pinnedPost?: Post | null`.
2. **`src/api/client.ts`:**
   - `pinPost(id)` → `PUT /api/posts/{id}/pin`;
   - `unpinPost(id)` → `DELETE /api/posts/{id}/pin`;
   - `listTagCollections(tag: string, query: PageQuery = {}, signal?)` → `GET /api/tags/{encodeURIComponent(tag)}/collections`, with query keys in the order `page`, `perPage`.
   
   Ids and tags are encoded.
3. **`src/tags.ts`** (new, pure): `TAG_PAGE_PER_PAGE = 24`, `TAG_COLLECTIONS_PER_PAGE = 6`, `normaliseTag`, `tagPath`, `tagGamesText`, `tagCollectionsTitle`, `isValidTagCollection` (§ 0.2, § 0.11).
4. **`src/pages/TagPage.tsx`** (new): § 0.3 and § 0.10. **`src/WebGameApp.tsx`:** `<Route path="tags/:tag" element={<TagPage />} />`, directly after the `tags` redirect route.
5. **`src/components/TagCollections.tsx`** (new): § 0.4.
6. **Link changes:** § 0.5 in `pages/GamePage.tsx`, `components/HomeSections.tsx` and `pages/SearchPage.tsx` (three places). Drop `browsePath` imports that are no longer used.
7. **`src/components/PostCard.tsx`:** § 0.8. **`src/components/ProfilePosts.tsx`:** § 0.7. **`src/pages/ProfileSections.tsx`:** pass the props (§ 0.7).
8. **`src/pages/HelpPage.tsx`:** § 0.9.
9. **Styles** (`styles.css`): `.pf-tag-page`, `.pf-tag-page__sorts`, `.pf-tag-collections`, `.pf-tag-collections__more`, `.pf-post--pinned`, `.pf-post__pinned` and `.pf-post__pin` (§ 0.12). Use existing tokens only.
10. **Exports** (`src/index.ts`): `TagPage`, `TagCollections`, every `tags.ts` export.
11. **README** (`packages/ui/README.md`): a routes table row for `/tags/{tag}`, the pinned post on profiles, and the new exports.
12. **Tests** (§ 6). Update the suites whose expectations move:
    - `GamePage*`, `HomePage.f032.test.tsx` and `SearchPage*`: tag links now point to `/tags/{tag}`;
    - `HelpPage.test.tsx`: the new `posts` entry and the `playing` sentence;
    - any `ProfilePage*`/`ProfileSections*` suite whose `fetch` mock returns a profile: it still passes without `pinnedPost` (older-server path), and one case adds it;
    - suites that snapshot `PostCard` markup: the new `data-post-id`.

**Acceptance:** `npm test -w @webgame/ui` (twice), `npm run typecheck -w @webgame/ui`, `npm run build:ui`, `npm run build:web`, `npm test -w @webgame/desktop`.

### desktop-dev (`apps/desktop/**`)
1. **`src/__tests__/f036.desktop.test.tsx`** (the `f043.desktop.test.tsx` pattern: real `App`, hash router, `SERVER_STORAGE_KEY` = `http://192.168.1.5:8080`, mocked `fetch`, signed in as `mia`). Assert:
   - `#/tags/puzzle` requests `GET {server}/api/games?tag=puzzle&sort=new&page=1&perPage=24` and `GET {server}/api/tags/puzzle/collections?page=1&perPage=6`, and shows the h1 `#puzzle`, the breadcrumb `Tags` → `#/search?type=tags`, and the h2 `Collections with #puzzle games`;
   - `#/tags/Puzzle` ends at `#/tags/puzzle`;
   - on `#/games/g1`, the tag chip `#puzzle` links to `#/tags/puzzle`;
   - on `#/u/mia/posts` with a `pinnedPost`, the pinned card comes first with `Pinned`. Pressing `Unpin` sends `DELETE {server}/api/posts/{id}/pin`.
2. No source, menu or README changes.

**Acceptance:** `npm run build -w @webgame/desktop`, `npm test -w @webgame/desktop`, `cd apps/desktop/src-tauri && cargo test` and `cargo clippy --all-targets -- -D warnings`.

### engine-dev
None. Not dispatched.

### Docs (project-manager, after the round)
- README "Features":
  - the Search line gains "every tag has its own page (`/tags/{tag}`) with its games and collections";
  - the Posts line gains "pin one post to the top of your profile".
- ROADMAP: F036 → shipped; F045 → shipped (folded into F036).

### Sequencing
- backend-dev and frontend-dev run in parallel. API § F036 is complete, and the frontend tests mock the server.
- desktop-dev runs after frontend-dev: `f036.desktop.test.tsx` needs the built `@webgame/ui`.

## 5. Edge cases and security
- **Authorisation:** only the author can pin or unpin (403 for everyone else, admins included). Every pin statement is scoped by `author_id = caller`, so a forged id can't touch another author's pin.
- **One pin per author:** the unique partial index enforces it. The unpin-others and pin statements run in one `BEGIN IMMEDIATE` transaction, so concurrent pins serialise and the last one wins. Clearing comes first, so the index never sees two pinned rows.
- **Deleted posts:** the pin goes with the row. A delete racing a pin gives 404, and the previous pin stays.
- **No new exposure:**
  - Pinned posts are already public.
  - `pinnedPost` is assembled by `posts_for`, so `attachment` follows the viewer's visibility (null for an unpublished game or private collection) and `canDelete`/`myHeart` are per viewer.
  - The tag collections list shows only public collections with at least one published game carrying the tag. It never reveals private collections, drafts, or tags used only on drafts.
- **Tag input:** `{tag}` is bound as a value (an exact `=` match, never `LIKE`), so `%`, `_` and quotes are literal. Over-long values short-circuit to an empty page without a query. Client links encode with `encodeURIComponent`, and React renders tag text as text.
- **Rate limits:** pins share `Limit::ThreadTools` (60 per 10 min per user). The tag collections list is public with no limit, like `GET /api/games?tag=`. The ignored cost test bounds it at a realistic scale (§ 6).
- **Query plans (the review-13 lesson):**
  - The tag collections list fixes its join order with `CROSS JOIN` (tag index → games by key → the new covering `collection_games` index → collections by key) and names both secondary indexes with `INDEXED BY`, so `ANALYZE` can't flip it into a walk over `idx_games_pub_*` or `idx_collections_public_updated`.
  - The pinned-post lookup and the unpin-others update name `idx_posts_author_pinned` with `INDEXED BY`.
  - A plan test runs with statistics present on connections opened before and after `ANALYZE`.
- **Old servers:**
  - Without `pinnedPost`, the client shows no pinned slot and no Pin buttons.
  - Without the tag collections endpoint (404), the collections section stays hidden. The tag page itself only needs `GET /api/games?tag=`, which every server has.
- **Index swap:** `idx_collection_games_game_coll (game_id, collection_id)` covers everything the F008 `idx_collection_games_game (game_id)` served: the game page shelf, its count and the game-delete cascade. The plan test checks the shelf.

## 6. Test expectations

### Backend (`tests/f036.rs`)
- **Pin:**
  - `PUT` → 200 with `pinned: true`. `GET /api/users/{u}` has `pinnedPost.id` = it. The profile post list keeps its order and `total`, with `pinned: true` on that item and `false` on the others.
  - Pinning a second post → the first reads `pinned: false`, and `pinnedPost` is the second.
  - `PUT` twice is idempotent (the same `pinned_at`).
  - `DELETE` → `pinned: false`, and `pinnedPost` is `null`. `DELETE` on an unpinned post → 200, unchanged.
  - 401 without a token; unknown id → 404 `Post not found` (before 403); another user → 403; an admin on someone else's post → 403.
  - Rate limit: the 61st pin/lock call in the window → 429 (shared `Limit::ThreadTools`), with `RATE_LIMIT` on.
  - Deleting the pinned post → `pinnedPost: null`, and the author can pin another one.
  - Two concurrent `PUT`s on two posts of one author → both 200, and exactly one row has `pinned_at` set.
  - `pinnedPost` for an anonymous viewer: `canDelete: false`, `myHeart: false`; its attachment to a game that has since been unpublished → `attachment.game: null`.
  - `Post.pinned` is present on `GET /api/posts/{id}`, the feed's `postCreated` items and `GET /api/games/{id}/posts`.
- **Tag collections:**
  - Only public collections with at least one published game carrying the tag. Excluded: a private collection, a public collection whose only tagged game is unpublished, and a collection with only other tags.
  - Order: more tagged games first, then `updatedAt` desc, then `id` desc.
  - `/api/tags/PUZZLE/collections` and `/api/tags/%20puzzle%20/collections` equal `/api/tags/puzzle/collections`.
  - `a/b` (as `a%2Fb`) and `100%` match exactly.
  - A 25-character tag → an empty page with no query.
  - An unknown tag → 200 `total` 0.
  - `perPage` default 12, clamped at 48; `page=x` → 400 `page must be an integer`.
  - `total` is right both when the count is skipped (short first page) and when it runs (page 2).
  - `gameCount` follows the viewer rule (the owner sees their draft counted).
- **Game page shelf after the index swap:** `GET /api/games/{id}/collections` still returns the same items and `total`, and deleting a game still cascades its `collection_games` rows.
- **Plan test** `f036_query_plans_with_statistics`, following `f043`. Populate at least 30,000 games with tags (one tag on about 10% of them), 20,000 collections with about 10 games each, 30,000 posts with 1,000 pinned, and some unpublished games and private collections. Run `ANALYZE` with STAT4. For a connection opened before `ANALYZE` and one opened after, with real binds:
  - **tag collections page and total:** the plan has `SEARCH t USING COVERING INDEX idx_game_tags_tag_game (tag=?)`, `g` searched by primary key, `SEARCH cg USING COVERING INDEX idx_collection_games_game_coll (game_id=?)` and `c` searched by primary key. There is no `SCAN` of `t`, `g`, `cg` or `c` (a `SCAN` of the materialised subquery `m` is allowed). `USE TEMP B-TREE` is allowed for the `GROUP BY` and `ORDER BY` only;
  - **the rows load** (`COLLECTION_SELECT … json_each`): `c` and `u` are searched by primary key;
  - **pinned post:** `SEARCH p USING INDEX idx_posts_author_pinned (author_id=?)` and `users` by primary key. The unpin-others `UPDATE` searches `posts` through `idx_posts_author_pinned`;
  - **regressions:** `user_posts_page_sql()` still searches `idx_posts_author_created (author_id=?)` with no temp B-tree (the new partial index must not be chosen). The game page shelf (`list_game_collections`) searches `cg` through `idx_collection_games_game_coll (game_id=?)`.
- **Cost test** `f036_cost` (`#[ignore]`; `cargo test --release --test f036 -- --ignored --nocapture f036_cost`). Scale: 20,000 users, 30,000 games (8 tags each from 200, with the top tag on about 10% of games), 40,000 collections with 10 games each (400,000 rows), and 300,000 posts with 5,000 pinned. Statistics present. Print the mean of 20 runs for:
  - the tag collections page and total, for the top tag and for a rare tag;
  - `GET /api/tags/{tag}/collections?perPage=6` end to end;
  - `GET /api/users/{u}` for a user with a pinned post;
  - `PUT /api/posts/{id}/pin`.
  
  As a guard against plan blow-ups, assert each is under 1 s. Record the timings in the spec's implementation notes. If the top-tag page is over 150 ms in a release build, say so in the hand-off. A snapshot would then be a follow-up, not part of this round.

### Frontend (vitest)
- **`tags.test.ts`:**
  - `normaliseTag` (` Puzzle ` → `puzzle`);
  - `tagPath` (encoding of `tower defense`, `c++` and `a/b`; `sort` omitted for `new`; `page` omitted for 1; key order);
  - `tagGamesText` (`1 game`, `1,234 games`, `3 updated games`, `1 updated game`);
  - `tagCollectionsTitle`;
  - `isValidTagCollection`.
- **`ApiClient.f036.test.ts`:** `pinPost("a/b")` → `PUT /api/posts/a%2Fb/pin`; `unpinPost` → `DELETE`; `listTagCollections("a/b", { page: 2, perPage: 6 })` → `/api/tags/a%2Fb/collections?page=2&perPage=6`.
- **`TagPage.test.tsx`:**
  - the h1 `#puzzle`, the breadcrumb `Tags` → `/search?type=tags`, and the document title `#puzzle · Pixelforge Arcade`;
  - the request `/api/games?tag=puzzle&sort=new&page=1&perPage=24`, and the description `12 games`;
  - the sort toggle writes `?sort=top` and drops `page`; `?sort=bogus` shows New;
  - Pagination writes `?page=2` and focuses the h1;
  - Copy link copies `{origin}/tags/puzzle` without the query;
  - the two zero states, the page past the end and `ErrorState` with retry;
  - `/tags/Puzzle?sort=top` → `/tags/puzzle?sort=top`; `/tags/%20` → `/search?type=tags`;
  - `/tags/a%2Fb` requests `tag=a%2Fb`.
- **`TagCollections.test.tsx`:**
  - hidden while loading, when empty and on error or 404;
  - the heading `Collections with #puzzle games 8` and the request `page=1&perPage=6`;
  - `Show more collections` loads page 2, appends, drops duplicates and focuses the first new card link; a failure shows `Couldn't load more: …` with a retry;
  - it reloads on sign-in.
- **Link moves:** the game page chip, the home tag chip, the search tag tile and both search chip lists link to `/tags/{tag}`. Browse chips are still `button`s with `aria-pressed`.
- **`PostCard.f036.test.tsx`:**
  - `data-post-id` is present;
  - `pinned` → the `Pinned` label and the class;
  - `pinControl` shows `Pin to profile` only for the author;
  - `replaces: false` → `PUT` at once, the toast `Post pinned to your profile`, and `onChange(post, true)`;
  - `replaces: true` → the dialog texts, then confirm → `PUT`;
  - `Unpin` → `DELETE`, the toast `Post unpinned`, and `onChange(post, false)`;
  - a failure → the error toast, and `onChange` isn't called;
  - without the new props, no pin button.
- **`ProfilePosts.f036.test.tsx`:**
  - the pinned post first and not repeated in the list;
  - the shelf shows the pinned post plus 2;
  - `pinControls` gives every own card a Pin/Unpin button, and other profiles get none;
  - pinning moves the card to the top, focuses it and calls `onChanged`; the second pin asks first;
  - unpinning focuses that card in the list;
  - deleting the pinned card;
  - `pinned` undefined → exactly the F030 behaviour.
- **`HelpPage.test.tsx`:** § 0.9.
- **Updated suites:** as listed in § 4 frontend-dev 12.

### Desktop
As listed in § 4 desktop-dev.

### Manual end to end
1. On a game page, select the `#puzzle` chip. `/tags/puzzle` shows `Tags › #puzzle`, `N games`, the grid, and **Collections with #puzzle games** if any public collection holds a puzzle game.
2. Switch to Top rated and go to page 2. Copy link gives `/tags/puzzle` without the query. Open `/tags/PUZZLE`: the URL becomes `/tags/puzzle`.
3. Make your collection with a puzzle game private: it disappears from the tag page for everyone, including you.
4. From the Search Tags tab and the home tag chips, tiles open tag pages. On `/browse`, tag chips still filter in place.
5. On your profile's Posts section, select `Pin to profile` on an older post. It moves to the top with `Pinned` and gets focus, and the Overview shelf shows it first. Pin another post: the dialog appears, then the new post replaces it.
6. As another user, the pinned post shows first with no Pin buttons. Delete the pinned post as an admin: the author's profile has no pinned post.
7. At 375 px: the sort toggles scroll sideways, Copy link wraps under the title, and the pin button is at least 44 px tall.
8. Desktop: `#/tags/puzzle` works and Copy link uses the server address.

## Review-fix additions (REVIEW-2026-12-13-15)
- **L2: collections section on a tag page.**
  - **404 (older server):** the section is hidden.
  - **503 with `Retry-After`:** retried once automatically after `min(retryAfter, 5 s)`.
  - **Error line:** shown with the h2 (no count), "Couldn't load collections: {message}" and a Retry button. It appears after the retry fails, and straight away for any other error (a 500, a network failure, or a 503 without `Retry-After`).
  - **While Retry runs:** the button is `aria-disabled` and the line reads "Loading collections".
  - **After Retry succeeds:** focus moves to the first card. If there are no collections, the section is hidden and focus goes to the page h1.
