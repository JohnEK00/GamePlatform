# F054: #tags in posts

Status: **shipped** (2026-12-22, 00c0e17). Size: **M** (backend, frontend, desktop verification). Engine: none.

`#puzzle` in a post or a post reply becomes a link to the tag page `/tags/puzzle` (F036). Posts (not replies) that use a tag are listed in a new **Posts** section on that tag page, newest first, 5 at a time. Composers suggest existing game tags after `#`, the way they suggest people after `@` (F046).

Size breakdown:
- **backend:**
  - one migration, `0042_f054.sql`, with the tables `post_tags` and `backfills`;
  - one new module `src/hashtags.rs`: the grammar (shared vectors with the client), the write hook for create and edit, and a one-time startup backfill of existing posts;
  - `GET /api/tags/{tag}/posts` (cursor paging) and `GET /api/tag-suggestions` (from the tags snapshot), with `Limit::TagSuggest`;
  - one plan test and one ignored cost test.
- **frontend:**
  - `hashtags.ts` (the grammar, the composer trigger, the texts);
  - hashtag links in `linkifyPost` / `PostBody` (posts and replies);
  - `#` suggestions in `useMentionAutocomplete`;
  - a `TagPosts` section on `TagPage`, and a Help entry.
- **desktop:** one verification test. No source changes.

Contracts: `docs/API.md` § F054 additions, `docs/ARCHITECTURE.md` § F054 additions. `docs/GAME_FORMAT.md`: none.

Depends on: F030/F031/F038 (posts and replies), F036 (tag pages), F042a (collapsed posts), F046 (the mention grammar and autocomplete), F053 (post edits), F055 (`Post.saved`; the cursor page shape), F056 (the post card's menu). All shipped.

**Migration: `0042_f054.sql`** (`0040` is the review-18 saved-posts cursor index). The next free number becomes `0043`.

**Not folded in:**
- **#tags in game comments.** Comments are already scoped to one game, they never link URLs, and listing them on tag pages would put a game's conversation somewhere else. `CommentBody` and `CommentForm` are unchanged.
- **Listing replies on tag pages.** Replies only make sense in their thread. A `#tag` in a reply links to the tag page, but the reply isn't listed there (§ 0.3).
- **Non-ASCII tags** (`#パズル`, `#rätsel`). The grammar is ASCII-only in v1, so the server and every client agree exactly and look-alike tags can't exist (§ 0.1). Game tags with other characters still have their tag pages; posts just can't link to them.
- **Post-only tags in the tags index and search.** `GET /api/tags`, `/api/search/tags` and the search tags count still count games only. A tag that only posts use has a tag page (with an empty game grid and its posts), but isn't listed in the index.
- **"Post with #tag" from the tag page** (a prefilled composer) and **following tags.** Proposed as F058 and F059 (ROADMAP).
- **A count in the Posts heading.** The list is keyset-paged and has no `total` (§ 0.5).

## 0. Decisions (read first)
Tests assert the texts, orders, ids and attributes below verbatim. `⋯` is U+22EF and `…` U+2026. Texts use the ASCII apostrophe `'`. New UI files are ASCII-only (build any other character with `String.fromCodePoint`). "A" is the author and "V" a viewer.

### 0.1 The grammar (normative; the server and every client implement it identically)
Tags are parsed from the **stored** body of a **post** or a **post reply**. Comments, alt text, bios, titles, descriptions and notes are never parsed. A token is `#` + a name, where:
1. **Run:** the maximal run of `[A-Za-z0-9_-]` directly after the `#`.
2. **Left boundary:** the `#` is at index 0, or follows U+0020, U+000A, U+00A0, U+3000, `(`, `[`, `{`, `<`, `"` or `'` (the F046 set). So `C#`, `a#b` and `##tag` are never tokens.
3. **Right boundary:** the character after the run, if any, isn't `#` or `@`, and isn't a Latin letter outside ASCII: U+00C0–U+024F except U+00D7 and U+00F7. So `#café` and `#rätsel` aren't cut short into `#caf` and `#r`. Emoji, punctuation and other scripts end a run normally (`#puzzle😀` is `puzzle`).
4. **Name:** the run with its trailing `-` and `_` characters removed. It must be **2–24 characters** long and contain **at least one ASCII letter**. So `#1`, `#12` and `#2048` aren't tags (issue numbers and "#1 fan" stay text), and `#2d` is.
5. **Not in a URL:** the word containing the `#` (a maximal run of characters other than U+0020, U+000A, U+00A0 and U+3000) doesn't contain `://`. So `https://x.io/#tag` has no token.

- **The tag** is the name in ASCII lowercase. It always satisfies the F003 game tag rules (trimmed, lowercase, 1–24 characters, no comma or control character), so `#Pixel-Art` and the game tag `pixel-art` are the same tag page.
- **Candidates:** the distinct tags in order of first appearance, **at most 5 per post or reply** (`HASHTAGS_MAX`). Later distinct tags are ignored. Every occurrence of a candidate is a token (`#puzzle … #Puzzle` links twice).
- **Never an error:** parsing never rejects or changes a body. There is no 422 for "too many tags".
- **Indices:** the server works in `char`s and the client in UTF-16 code units. Every character the rules inspect is in the BMP, so both find the same tokens (the shared vectors include emoji).

**Shared vectors** (Rust `hashtags::tests::shared_vectors` and `hashtags.test.ts`; candidates):

| Body | Candidates |
|---|---|
| `#puzzle games` | `puzzle` |
| `Love #Puzzle and #PUZZLE` | `puzzle` |
| `#pixel-art #tower_defense` | `pixel-art`, `tower_defense` |
| `#rpg. #rpg- #rpg_` | `rpg` |
| `#rpg--x` | `rpg--x` |
| `#1 fan, issue #12, #2048` | (none) |
| `#2d` | `2d` |
| `#a #-- #__` | (none) |
| `#` + 24 letters | that name |
| `#` + 25 letters | (none) |
| `#` + 24 letters + `--` | the 24 letters |
| `C# and F#, a#b ##tag` | (none) |
| `#tag#two #mia@example.com` | (none) |
| `https://x.io/#tag (https://x.io)#tag` | (none) |
| `(#one) "#two" '#three' [#four] {#five} <#six>` | `one`, `two`, `three`, `four`, `five` |
| `#café #rätsel #パズル` | (none) |
| `#puzzle😀` | `puzzle` |
| `😀 #puzzle` | `puzzle` (char index 2 in Rust, UTF-16 index 3 in JS) |
| `line\n#tag` and `a\u{A0}#tag` and `a\u{3000}#tag` | `tag` |
| `a\t#tag` | (none: tab isn't a boundary; bodies are normalised to LF) |
| `@mia #mia` | `mia` (mentions and tags are independent) |
| `#aa #bb #cc #dd #ee #ff #aa` | `aa`, `bb`, `cc`, `dd`, `ee` |

### 0.2 Where tags link
- **Post bodies and post reply bodies** (`PostBody`, used by `PostCard` and the thread's replies). Every token whose tag is one of the item's candidates becomes an in-app link to **`/tags/{tag}`** (`tagPath(tag)`), with the text as typed (`#Puzzle` links to `/tags/puzzle`). Other `#` text stays text.
- **Linking is computed by the client from the body** with § 0.1. There is no new response field: the grammar is deterministic, the cap is the same, and the backfill (§ 0.7) makes the stored rows match every body. So a post's linked tags are exactly the tag pages that list it.
- A tag links **whether or not a game carries it.** The tag page exists for every tag (F036).
- **Links, mentions and tags never overlap:** a URL word has no tokens (rule 5), and `#` and `@` tokens can't share characters (rule 2).
- **Not linked anywhere else:** comments, notification excerpts, mute lists, admin report quotes and F041 link previews show the text as typed.

### 0.3 What is stored and listed
- **Posts only.** Each post has one `post_tags` row per candidate (0–5 rows), written in the post's create transaction, replaced in its edit transaction (§ 0.4), and removed by cascade with the post (author delete, admin delete, report `delete`, account deletion).
- **Replies are never stored or listed.** Their tags link (§ 0.2), and the Help entry says that only posts are listed (§ 0.12).
- Each row carries a copy of the **post's `created_at`**, which never changes. The tag page orders by it, so **editing a post never moves it** on a tag page, and adding a tag by an edit doesn't bump an old post to the top.

### 0.4 Edits (F053)
- When `PATCH /api/posts/{id}` **changes the body**, the post's tags are re-parsed **inside the edit transaction**: its rows are deleted and the new body's candidates inserted (`hashtags::restore_for_edit`). A removed tag drops the post from that tag page at once; an added one lists it in its `createdAt` place.
- An alt-only edit and a no-op don't touch `post_tags`.
- Reply edits (`PATCH /api/post-replies/{id}`) write nothing: replies aren't stored.
- No notification, feed item or other effect.

### 0.5 The tag posts list (`GET /api/tags/{tag}/posts`)
- **Public** (anonymous allowed), **no rate limit and no search gate**: it is one index range plus the `posts_for` batch, like `GET /api/games/{id}/posts`.
- **The tag** is the percent-decoded path segment, trimmed and lowercased (the F036 rule). If it isn't a valid hashtag name (§ 0.1: `hashtags::is_tag(tag)`, which holds exactly when parsing `#` + tag gives `[tag]`), the response is **200 `{ items: [], nextCursor: null }` at once**, with no query. Examples: `tower defense`, `é`, `1`, `#puzzle`, a 25-character tag.
- **Order:** the post's `createdAt` desc, then post id desc.
- **Keyset cursor**, so a post deleted or edited while someone reads never shifts the next page:
  - `limit`: 1–50, clamped, default 20; a non-integer → 400 `bad_request` `limit must be an integer` (the feed's parser);
  - `cursor`: absent or blank → the first page. Otherwise (as shipped) an opaque base64url keyset cursor from the shared saved-posts encoder; bad → 400 `cursor is invalid`. Originally specced as `{createdAt}_{postId}`: exactly 24 characters of RFC3339 millis `Z` (`YYYY-MM-DDTHH:MM:SS.mmmZ`, digits checked), `_`, then 1–64 characters of `[0-9A-Za-z-]`. Anything else → 400 `bad_request` `cursor is invalid`. Clients treat it as opaque;
  - `nextCursor`: built from the page's last **row** when more rows exist (fetch `limit + 1`), else `null`. A post deleted between the page read and the post read is skipped, and `nextCursor` doesn't change (the F055 rule). Such a page can be short;
  - check order: `cursor` → `limit` → tag validity → the list.
- **Items** are `Post`s as the viewer sees them (`posts_for`: attachments resolved per viewer, `myHeart`, `saved`, `canEdit`, `canDelete`).
- **Blocks don't filter the list** (API § F042 "Unchanged": every post list). Posts by someone V blocked are returned, and the client collapses them (`PostCard` already does).
- **Deleted posts** drop out at once (cascade).
- **No `total`.** Counting a hot tag's posts on every request is the cost the keyset avoids.

### 0.6 Suggestions after `#` (`GET /api/tag-suggestions`)
- **Signed in only** (composers are), like mention suggestions.
- **`q`:** one optional leading `#`, then 1–24 characters of `[A-Za-z0-9_-]`. Missing or anything else → 400 `bad_request` `q must be 1-24 letters, digits, hyphens or underscores` (ASCII hyphen in `1-24`).
- **Source: the tags snapshot** (review 14 M1: every tag of a published game, with its game count, up to `CREATORS_TTL_SECS` stale). No SQL per request. A snapshot that was never built → the snapshot's 503; the client closes the list silently.
- **Matches:** tags that start with lowercased `q` **and are valid hashtag names** (`is_tag`; `tower defense` is never suggested, since it couldn't link).
- **Order:** the exact match first, then `count` desc, then `tag` asc. **At most 8.**
- **Response:** `{ items: TagCount[] }` (the existing `{ tag, count }`).
- **`Limit::TagSuggest`: 120 per minute, per user** (its own bucket; separate from `Limit::MentionSuggest` and `Limit::Search`). Check order: auth (401) → limit (429) → `q` (400) → snapshot (503) → 200.
- Tags used only in posts aren't suggested (open question 3).

### 0.7 The backfill (posts written before F054)
- At startup, `hashtags::spawn_backfill` runs once in the background (the F009 `controls_backfill` pattern), unless `backfills` has the row `f054_post_tags`.
- It walks every post in primary-key order, 200 at a time, and for each body containing `#` inserts its candidates with `INSERT OR IGNORE … WHERE p.body = ?` (ARCHITECTURE). The body guard means a post edited meanwhile keeps the rows its edit wrote. Each batch is one `BEGIN IMMEDIATE` transaction, with a `yield_now` between batches.
- When the walk ends, it inserts `('f054_post_tags', now)` into `backfills`. A crash or error stops it (logged at `warn`); the next start walks again from the beginning, which is idempotent.
- Until it finishes, older posts link but may not be listed yet. New posts and edits are listed at once.
- It logs one `info` line with the number of posts it tagged. Logs never contain bodies or tags.

### 0.8 Feed, search, previews, notifications
- **Feed:** unchanged. Posts appear in followers' feeds as before; tags add no feed items.
- **Search:** unchanged. `GET /api/tags`, `/api/search/tags`, the `#` tags count of `GET /api/search` and the tags snapshot still count published games only.
- **F041 previews:** unchanged. `/tags/{tag}` previews only tags that a published game carries; a post-only tag gets the static defaults.
- **Notifications:** none. Nobody is notified when a post uses a tag.

### 0.9 The Posts section on the tag page (`TagPosts`, new, `components/TagPosts.tsx`, ASCII-only)
**Placement:** on `TagPage`, after the game grid and its `Pagination`, before `TagCollections`. It isn't rendered at all (and makes no request) when `isHashtag(tag)` is false (for example `/tags/tower%20defense`).

**Markup:**
- `section.pf-shelf.pf-tag-posts[aria-labelledby=pf-tag-posts-title]`;
- `h2#pf-tag-posts-title.pf-section-title[tabIndex=-1]`: **`Posts with #{tag}`** (`tagPostsTitle(tag)`), no count;
- `div.pf-posts` with one `PostCard` per item, keyed by post id, in server order. Cards get `onDeleted` (below), and no `hideAttachment`, `authorBadge` or `pinControl`;
- the always-mounted `LoadMoreStatus`, then `div.pf-posts__more` with `button.pf-btn.pf-btn--sm` **`Show more posts`** (`aria-busy` and `aria-disabled` while loading, `<Spinner size={12} decorative />`) while `nextCursor !== null` and there is no Load more error.

**Requests:** `api.listTagPosts(tag, { limit: 5 })`, then `{ cursor: nextCursor, limit: 5 }` (`TAG_POSTS_PER_PAGE = 5`). The first page waits for the session to settle and reloads when the viewer changes (per-viewer fields), like `AttachedPosts`.

**States:**
- **Loading** (first page): nothing is rendered (the AttachedPosts and TagCollections rule: no layout jump under the grid).
- **Empty** (first page, no valid posts): the section shows with the muted text **`No posts with #{tag} yet. Add #{tag} to a post to show it here.`** (`tagPostsEmptyText(tag)`), so people learn how to join in.
- **404** (an older server without the endpoint): hidden, `console.warn`.
- **Other first-load errors:** the TagCollections pattern: the heading, then `p.pf-load-error.pf-muted.pf-small[role=status]` with **`Couldn't load posts: {message}`** and a `Retry` link button (`Loading posts` while retrying).
- **Show more failure:** `LoadMoreStatus` with `Couldn't load more: {message}` and `Retry`.
- **Unreadable items:** items failing `isValidPost` are dropped. (As shipped:) a page that adds nothing new but has a `nextCursor` fetches on automatically; a repeated cursor stops with the Show more failure and Retry (`TAG_POSTS_STALLED`); the empty text and `No more posts.` show only when `nextCursor` is null.

**Dedupe:** `Show more posts` appends only posts whose id isn't listed yet.

**Focus** (DESIGN § 5.1, the AttachedPosts rules with `cellFocusTargets(list, "article.pf-post")`):
- after Show more: the first new card (or, when nothing new came, the last card);
- a failed Show more: its `Retry`; a Retry that starts a load: the Show more button;
- a delete (the card's own `Delete`): the card now at that index, else the previous card, else the `h2`. The deleted post is removed from the list.

### 0.10 The composer suggestions (`useMentionAutocomplete` gains `#`)
- **Option:** `tags?: boolean` (default `false`). `PostComposer`, `PostEditForm` (posts and replies) and the reply form in `PostThread` pass `tags: true`. `CommentForm` doesn't.
- **Trigger** (`hashtagQueryAt(text, caret)`, pure): the text before a collapsed caret ends with `#` + 1–24 characters of `[A-Za-z0-9_-]`, that `#` passes rules 2 and 5, and the character after the caret isn't in `[A-Za-z0-9_-]`. A bare `#` opens nothing. The IME, focus and selection checks are the hook's, as for `@`. At most one trigger holds at a caret, so one list shows at a time.
- **Requests:** `api.tagSuggestions(q, signal)` with the typed text after `#`, with the same 150 ms debounce, per-lowercased-query cache, sequencing, abort, and silent close on errors. A 404 turns **tag** suggestions off for the session (a separate `WeakSet`; mentions keep working).
- **The list** reuses the listbox markup and keyboard model (`ul.pf-mention-list[role=listbox]`; ArrowUp/ArrowDown, Enter, Escape, Tab). For tags:
  - `aria-label` **`Suggested tags`**;
  - each option `li.pf-mention-list__option.pf-mention-list__option--tag` holds `span.pf-mention-list__name` **`#{tag}`** and `span.pf-mention-list__handle` **`1 game`** / **`{n} games`** (`toLocaleString("en-US")`), with no avatar and no badge;
  - the live region reads **`1 tag found. Press Enter to insert.`** / **`{n} tags found. Use the up and down arrow keys to choose, and Enter to insert.`**
- **Insert** (`applyHashtag`): `#{typed}` is replaced with `#{tag} ` (the space skipped when the next character is already whitespace), and the caret goes after it. The suggestion's lowercase form is inserted.
- **Cap hint:** with more than 5 distinct candidates in the text (`distinctHashtagCount(value) > 5`), `p.pf-mention-hint.pf-small` (id `{uid}-tag-hint`) reads **`Only the first 5 #tags are linked.`** It shows next to the mention hint when both apply. `hint` renders both, and `hintId` is their ids joined by one space (the existing `describedBy` accepts it).

### 0.11 Link styling and accessibility
- `PostBody` renders a tag as `<Link to={tagPath(tag)} className="pf-hashtag">{text as typed}</Link>`. `.pf-hashtag` uses the `.pf-mention` rules (one selector list), so tags and mentions look the same: link colour, underline on hover and focus, the shared focus ring.
- The accessible name is the visible text (`#Puzzle`). There's no `title` and no extra screen-reader text: the destination is clear from the text.
- Under the desktop hash router the link is `#/tags/{tag}`, through the router as usual.

### 0.12 Help (`pages/HelpPage.tsx`, topic `posts`)
A new entry directly **after `How do @mentions work?`**, from constants in `hashtags.ts`:
- **`How do #tags work in posts?`** `Type # and a word in a post or reply, like #puzzle, and it links to that tag's page. Posts with #tags are listed under Posts on the tag's page, newest first; replies aren't listed. A tag has 2 to 24 letters, digits, hyphens or underscores, with at least one letter. Only the first 5 different #tags in each post or reply are linked. While you type, game tags that match are suggested.`

### 0.13 Responsive behaviour
- The Posts section is full width at every size, like `AttachedPosts`. `Show more posts` follows the existing `.pf-posts__more` rules (full width at 640 px and below).
- Tag links wrap like any inline text. A long `#tag` (24 characters) can break inside the word at 320 px (the post body's existing `overflow-wrap: anywhere`).
- The suggestion list is the mention list's layout. Tag options have no avatar, so they're shorter; the 44 px touch row height still applies at 640 px and below.

## 1. Goal and user stories
**Goal:** posts join the genre conversation. A tag page shows what people say about puzzle games next to the games and collections, and creators reach players browsing their genre, not only their followers.

- As a creator, I post `New level pack for Gridlock! #puzzle #pixel-art`. Both tags link, and the post shows at the top of Posts with #puzzle.
- As a player on `/tags/puzzle`, I scroll past the games and read what people are posting, 5 at a time.
- As a writer, I type `#puz` and pick `#puzzle` (`214 games`) from the list, so I use the tag people browse.
- As an author, I edit a typo in `#puzle` within 24 hours. The post moves to Posts with #puzzle in its original place, and leaves the misspelt tag's page.
- As a player who blocked someone, their posts on a tag page are collapsed, as everywhere else.
- As a keyboard user, I use `Show more posts` and focus lands on the first new post.

## 2. UX notes
- **Tags are text links** (`.pf-hashtag` = `.pf-mention`), never chips inside a post. They read naturally in a sentence.
- **The Posts section** is a shelf like Collections: `h2` + cards + `Show more posts` (DESIGN § 4.14, nested lists). It sits before Collections because posts change daily and collections rarely do.
- **The empty text** teaches the feature in one line. There's no button: the composer lives on the feed and profile.
- **Suggestions** behave exactly like `@`. Words (DESIGN § 6.3): `tag`, `#tag`, `Posts with #{tag}`. Don't say "hashtag" in UI text (the tag pages already say "tag").
- **No new tokens, colours or animations.**

## 3. Contract changes (summary; normative text lives in docs/)
- **API.md § F054 additions:** the grammar, linking, storage and edit rules; `TagPostsPage`, `TagSuggestions`; `GET /api/tags/{tag}/posts` and `GET /api/tag-suggestions` with check orders, messages and limits; `Limit::TagSuggest`; unchanged feed, search and previews; privacy.
- **ARCHITECTURE.md § F054 additions:** migration `0042_f054.sql` (verbatim), the statements, the write hook in create and edit, the backfill, the snapshot prefix lookup, plan and cost tests, UI modules, ownership.
- **GAME_FORMAT.md:** none.

## 4. Per-area tasks

### backend-dev (`backend/**`)
1. **Migration** `migrations/0042_f054.sql`: copy ARCHITECTURE § F054 "Migration" verbatim. Never edit `0001`–`0041`.
2. **`src/hashtags.rs`** (new; `pub mod hashtags;` in `lib.rs`), the shape of `mentions.rs`:
   - `pub const HASHTAGS_MAX: usize = 5;`, `TAG_MIN = 2`, `TAG_MAX = 24` (= `routes::games::TAG_LEN_MAX`; assert it in a unit test);
   - `pub fn tokens(body) -> Vec<(usize, usize, String)>` (`char` indices of the `#` and one past the name, the name as typed), `pub fn parse(body) -> Vec<String>` (§ 0.1, at most 5), `pub fn is_tag(tag) -> bool` (`parse(&format!("#{tag}")) == [tag]`);
   - the statements of ARCHITECTURE § F054 (`POST_TAGS_INSERT_SQL`, `POST_TAGS_CLEAR_SQL`, `TAG_POSTS_PAGE_SQL`, `BACKFILL_BATCH_SQL`, `POST_TAGS_BACKFILL_SQL`, `BACKFILL_DONE_SQL`, `BACKFILL_MARK_SQL`), all `pub` for the plan test;
   - `pub async fn store(tx, post_id, body)` (skipped when `parse` is empty) and `pub async fn restore_for_edit(tx, post_id, body)` (clear, then `store`);
   - `pub async fn backfill(state) -> anyhow::Result<usize>` and `pub fn spawn_backfill(state)` (§ 0.7);
   - unit tests: `shared_vectors` (the § 0.1 table, verbatim), boundaries (emoji indices, `\t`, U+00D7 `×` after a run ends it: `#rpg×` → `rpg`), `is_tag` (`puzzle`, `pixel-art`, `2d` true; `tower defense`, `Puzzle`, `rpg-`, `1`, `a`, `é`, 25 letters false).
3. **`src/routes/posts.rs`:**
   - `create_post`: `hashtags::store(&mut tx, &id, &body)` right after `mentions::store`, inside the transaction;
   - `edit_post`: when `body_changed`, `hashtags::restore_for_edit(&mut tx, &id, &body)` right after `mentions::restore_for_edit`;
   - `pub fn posts_by_ids_sql()` = the current `saved_posts_batch_sql()` string. `saved_posts.rs` calls it (pure refactor; keep `saved_posts_batch_sql` as a thin alias or update its plan-test reference).
4. **`src/routes/tags.rs`:**
   - `TagPostsQuery { cursor: Option<String>, limit: Option<String> }`, `parse_tag_cursor(v) -> AppResult<Option<(String, String)>>` (§ 0.5; message `cursor is invalid`), and `TagPostsPage { items: Vec<Post>, next_cursor: Option<String> }` (camelCase);
   - `list_tag_posts` (`GET /api/tags/{tag}/posts`): § 0.5 order. `TAG_POSTS_PAGE_SQL` with `limit + 1` (first page: `?2 = "9999-12-31T23:59:59.999Z"`, `?3 = ""`) → `posts_by_ids_sql()` → `posts_for(viewer)` → items in page order, skipping missing posts → `nextCursor` = `cursor::encode(created_at, post_id)` (as shipped, the shared opaque encoding in `src/cursor.rs`) of the `limit`th row when a `limit + 1`th row exists;
   - `tag_suggestions` (`GET /api/tag-suggestions`): § 0.6 order, `TagSuggestions { items: Vec<TagCount> }`.
5. **`src/tags_snapshot.rs`:** `pub fn suggest(&self, prefix: &str, limit: usize) -> Vec<TagCount>`: the `by_name` range starting with `prefix` (`partition_point`), filtered by `hashtags::is_tag`, sorted exact first, then count desc, tag asc, first `limit`. Unit test with ties, the exact match, a non-hashtag tag in the range, and an empty prefix range.
6. **`src/ratelimit.rs`:** `Limit::TagSuggest` with the doc `/// F054 tag suggestions (`GET /api/tag-suggestions`): 120 per min, per user` and the quota `(120, Duration::from_secs(60))`.
7. **`src/routes/mod.rs`:** `.route("/tags/{tag}/posts", get(tags::list_tag_posts))` after the collections route (public, no limit); `.route("/tag-suggestions", get(tags::tag_suggestions))` next to `/mention-suggestions`.
8. **`src/main.rs`:** `let _tags_backfill = webgame_server::hashtags::spawn_backfill(&state);` after the F009 backfill line, with a one-line comment.
9. **`backend/README.md`:** the `Limit::TagSuggest` row and a "Tags in posts" note (grammar summary, posts only, 5 per post, cursor list, startup backfill).
10. **Existing tests:** no response shape changes. Every existing suite passes unchanged. `tests/f055.rs`'s plan test keeps passing after the `posts_by_ids_sql` refactor.
11. **`tests/f054.rs`** and the ignored **`tests/f054/cost.rs`** (§ 6).

**Acceptance:** from `backend/`, chained with `&&`:
1. `CARGO_INCREMENTAL=0 cargo test -j 2` (every suite);
2. `cargo clippy --all-targets -- -D warnings`;
3. `cargo fmt --check`;
4. `cargo test --release --test f054 -- --ignored --nocapture f054_cost`.

Put the baseline and after tables of the cost test in the hand-off. No new crates.

### frontend-dev (`packages/ui/**`, `apps/web/**`)
1. **Types** (`api/types.ts`, exported): `TagPostsPage = { items: Post[]; nextCursor: string | null }`, `TagSuggestions = { items: TagCount[] }`.
2. **Client** (`api/client.ts`):
   - `listTagPosts(tag, query: { cursor?: string | null; limit?: number } = {}, signal?): Promise<TagPostsPage>` → `GET /api/tags/{encodeURIComponent(tag)}/posts` (omit `cursor` when null or empty);
   - `tagSuggestions(q, signal?): Promise<TagSuggestions>` → `GET /api/tag-suggestions?q=…`.
3. **`hashtags.ts`** (new, pure, ASCII-only), mirroring `mentions.ts`:
   - `HASHTAGS_MAX = 5`, `HASHTAG_MIN = 2`, `HASHTAG_MAX = 24`, `TAG_SUGGEST_LIMIT = 8`;
   - `isHashtagNameChar(code)`, `findHashtagTokens(body): { start; end; name }[]` (UTF-16, no cap), `hashtagCandidates(body)` (the server's `parse`), `distinctHashtagCount(body)`, `isHashtag(tag)`;
   - `hashtagQueryAt(text, caret): { start; query } | null` and `applyHashtag(text, start, caret, tag)` (§ 0.10);
   - texts: `TAG_CAP_HINT`, `TAG_LIST_LABEL`, `tagsFoundText(n)`, `tagSuggestionCountText(n)` (`1 game` / `{n} games`), `HASHTAG_HELP_QUESTION`, `HASHTAG_HELP_ANSWER`;
   - `isValidTagSuggestion(x)` (a non-empty string `tag` that `isHashtag`, and a finite `count`).
4. **`posts.ts` `linkifyPost`:** a new segment `{ type: "tag"; text: string; tag: string }`. Tokens of `findHashtagTokens` whose lowercased name is among `hashtagCandidates(body)` become `tag` segments, unless they overlap a link (defensive; rule 5 already prevents it). Update the doc comment ("#tags stay text" goes). Always on: no option.
5. **`components/PostCard.tsx` `PostBody`:** render `tag` segments as § 0.11. Replies get it through `PostThread`'s use of `PostBody`.
6. **`components/MentionAutocomplete.tsx`:** the `tags` option, the `#` trigger, requests, list variant, insert, the second hint and `hintId` (§ 0.10). The `@` behaviour must not change (every F046 test passes untouched).
7. **`PostComposer.tsx`, `PostEditForm.tsx`, `PostThread.tsx`:** pass `tags: true`.
8. **`tags.ts`:** `TAG_POSTS_PER_PAGE = 5`, `tagPostsTitle(tag)`, `tagPostsEmptyText(tag)`.
9. **`components/TagPosts.tsx`** (new, exported): § 0.9. **`pages/TagPage.tsx`:** `<TagPosts key={`posts:${tag}`} tag={tag} />` (a distinct key, since the sibling `TagCollections` already uses `key={tag}`)` before `TagCollections`.
10. **`pages/HelpPage.tsx`:** the § 0.12 entry.
11. **Styles** (`styles.css`): add `.pf-hashtag` to the `.pf-mention` selector lists (`:hover` and `:focus-visible`; there are no forced-colours rules for mentions); `.pf-tag-posts` gets the shelf spacing of `.pf-tag-collections`; `.pf-mention-list__option--tag` (no avatar gap). Existing tokens only.
12. **Exports** (`index.ts`): `TagPosts`, everything in `hashtags.ts`, the new types. The desktop test gates on `"TagPosts" in ui`.
13. **README** (`packages/ui/README.md`): a "Tags in posts" note.
14. **Tests** (§ 6). Don't weaken any F030/F036/F046/F053 assertion. The F030 linkify vector that kept `#tags` as text changes to the new segment: say so in the hand-off.

**Acceptance** (from the repo root, chained with `&&`): `npm test -w @webgame/ui && npm run typecheck -w @webgame/ui && npm run build:ui && npm run build:web && npm test -w @webgame/desktop`.

### desktop-dev (`apps/desktop/**`)
Runs after frontend-dev (the test needs the built `@webgame/ui`). No source or capability changes.
1. **`src/__tests__/f054.desktop.test.tsx`** (new; `describe.skipIf(!("TagPosts" in ui))`), following `f055.desktop.test.tsx` (the real `App`, the hash router, `SERVER_STORAGE_KEY` = `http://192.168.1.5:8080`, mocked `fetch` and Tauri, signed in as `mia`):
   - on `#/p/p1` (post body `New levels! #Puzzle`): a link with the text `#Puzzle` and `href` `#/tags/puzzle`; clicking it sets `#/tags/puzzle`;
   - the tag page requests `GET http://192.168.1.5:8080/api/tags/puzzle/posts?limit=5` and shows the h2 `Posts with #puzzle` and the mocked post's text;
   - with a mocked `nextCursor`, `Show more posts` requests `…/api/tags/puzzle/posts?cursor=…&limit=5` (cursor URL-encoded) and appends.
2. **`README.md`:** no change (no menu item).

**Acceptance:** `npm run build -w @webgame/desktop && npm test -w @webgame/desktop`.

### engine-dev
None. Not dispatched.

### Docs (project-manager, after the round)
- README "Features": the Social bullet gains "#tags in posts link to tag pages, which list the posts".
- ROADMAP: F054 → shipped.

### Sequencing
backend-dev and frontend-dev run in parallel against API § F054 (the frontend mocks both endpoints). desktop-dev runs after frontend-dev.

## 5. Edge cases and security
- **Tag spam:** at most 5 tags per post (more are text and unlisted), the existing 25 posts per 24 hours per author and `Limit::Post`, and reports with admin delete (which cascades the rows). One author can put at most 25 posts a day on any tag page.
- **Look-alikes:** the alphabet is ASCII-only, so `#рuzzle` (Cyrillic `р`) is never a tag (its run is empty).
- **Case and canonical URLs:** links always use the lowercase tag. `/tags/Puzzle` keeps redirecting to `/tags/puzzle` (F036). The API lowercases the path too.
- **Kelvin sign and friends:** Unicode lowercasing of the path can turn `K` (U+212A) into `k`. The page is then a valid ASCII tag, as F036 already allows. Harmless.
- **Tags with spaces or non-ASCII letters** (`tower defense`, `é`): the page works as before, the Posts section isn't rendered, and the API returns an empty page without a query.
- **Edit races:** edits rewrite the rows inside `BEGIN IMMEDIATE`. The backfill's insert is guarded by the body it parsed, so it can't add stale tags after an edit (§ 0.7).
- **Delete races:** a post deleted between the two reads of a page is skipped; `nextCursor` is unaffected.
- **Cursor tampering:** the cursor is parsed strictly and only bound as values (never spliced). A forged cursor just starts the range elsewhere; every post is public anyway.
- **Unpublished attachments:** `posts_for` resolves the attachment per viewer (`attachment.game: null` for others), as on every list.
- **Blocks:** not filtered; collapsed by the client (§ 0.5). Suggestions are game tags, so blocks don't apply.
- **Privacy:** posts are public, and a tag page reveals nothing that the author's profile doesn't. No endpoint lists the tags of replies or comments. Logs never contain bodies or tags.
- **Older servers:** the client links tags anyway (the tag pages exist since F036). The Posts section hides on 404, and tag suggestions turn off for the session.
- **Snapshot staleness:** a newly published game's tags are suggested at the next refresh (up to `CREATORS_TTL_SECS`).
- **Injection:** the tag and cursor are bound. Tag links are router links built with `encodeURIComponent` (ASCII-only anyway).
- **Query plans:** every new statement names its index, and the plan test runs with statistics present.

## 6. Test expectations

### Backend: `tests/f054.rs` (plus unit tests in `hashtags.rs`, `tags.rs` and `tags_snapshot.rs`)
- **Unit:** the shared vectors; `is_tag`; `parse_tag_cursor` (blank → first page; `2026-12-22T10:00:00.000Z_abc-1` ok; a missing `_`, a 23-character time, `2026-13-…` letters in digit places, an empty id, a 65-character id, `_` or `%` in the id → 400 `cursor is invalid`); `TagsSnapshot::suggest`.
- **Storage:**
  - creating `#puzzle #Pixel-Art #puzzle` stores `puzzle`, `pixel-art` with the post's `created_at`; 7 distinct tags store the first 5; no tags store nothing; a reply with tags stores nothing;
  - editing the body from `#puzzle #rpg` to `#rpg #arcade` leaves `rpg`, `arcade` (the post leaves the `puzzle` list and joins `arcade` at its `createdAt` place, not at the top); an alt-only edit and a no-op leave the rows untouched;
  - deleting the post, deleting its author, and a report `delete` remove the rows.
- **List:**
  - order newest post first, ties by post id desc; a post edited later keeps its place;
  - `limit=2` paging over 5 posts: three pages, the right `nextCursor`s, `null` at the end; `limit` 0 → 1, 51 → 50, `x` → 400 `limit must be an integer`; a bad cursor → 400 `cursor is invalid`;
  - `/api/tags/PUZZLE/posts` and `/api/tags/%20puzzle%20/posts` list `puzzle`; `tower%20defense`, `%C3%A9`, `1` and a 25-letter tag → 200 empty with `nextCursor: null`;
  - anonymous → 200 with `myHeart`, `saved` and `canEdit` false; signed in → per-viewer fields; a post by a user the viewer blocked is listed; a post with an unpublished game attached shows `attachment.game: null` for others;
  - no rate limit: 300 requests in a minute all 200.
- **Suggestions:**
  - 401 anonymous; `q` missing, `""`, `#`, 25 characters, `a b`, `é` → 400 with the exact message; `#puz` and `PUZ` → the same items;
  - order: exact first, then count desc, tag asc; at most 8; `tower defense` and `rpg-` (stored game tags that aren't hashtag names) never appear; tags of unpublished games never appear;
  - the 121st request in a minute → 429 with `Retry-After`; `Limit::MentionSuggest` and `Limit::Search` aren't spent.
- **Backfill:**
  - posts inserted directly (pre-F054 style, no rows) are tagged by `hashtags::backfill`; a second run adds nothing and returns 0 when `backfills` has the row (it returns early);
  - a post whose body changed after the batch read (simulate: update the body between the read and the insert) gets no stale rows;
  - posts created after the migration keep exactly their rows (no duplicates: `OR IGNORE`).
- **Plan test `f054_query_plans_with_statistics`**, following `f055`:
  - **Data:** 5,000 users, 40,000 posts (16,000 with tags, 2,000 distinct tags; `puzzle` on 4,000 posts), 2,000 games with tags.
  - **Setup:** `analyze_full`, with connections opened before and after `ANALYZE`, and real binds.
  - **Assertions:**
    - `POST_TAGS_INSERT_SQL` and `POST_TAGS_BACKFILL_SQL`: `json_each` outer, then `p` by `sqlite_autoindex_posts_1 (id=?)`;
    - `POST_TAGS_CLEAR_SQL` and the cascade statement `DELETE FROM post_tags WHERE post_id = ?1`: `sqlite_autoindex_post_tags_1 (post_id=?)`;
    - `TAG_POSTS_PAGE_SQL`: `COVERING INDEX idx_post_tags_tag_created (tag=? AND created_at<?)` (SQLite prints `<` for `<=`), with **no** `TEMP B-TREE`;
    - `posts_by_ids_sql()`: `p` by `sqlite_autoindex_posts_1 (id=?)`;
    - `BACKFILL_BATCH_SQL`: `posts` by `sqlite_autoindex_posts_1 (id>?)`, no `TEMP B-TREE`;
    - `user_posts_page_sql()`, `game_posts_page_sql()` and the feed's post batch keep their plans.
  - **Every statement:** no `SCAN` of `post_tags` or `posts` (the backfill batch's index walk is a `SEARCH`).
- **Cost test `f054_cost`** (`#[ignore]`, `tests/f054/cost.rs`):
  - **Scale:** the `f053_cost` scale (300,000 posts), plus `post_tags` for 120,000 of them (about 240,000 rows over 2,000 tags; `puzzle` on 30,000 posts), and a tags snapshot built from 20,000 distinct game tags (`CREATORS_TTL_SECS > 0`).
  - **Method:** the F049 § 0.12 method (release; the first run reported separately; median and mean of the next 20; `F054_BASELINE=1` prints without asserting and skips the F054-only rows, run first on unchanged code). Both tables go in the hand-off.
  - **Budgets (median, absolute; each at least 3× the expected cost):**

    | Request | Budget |
    |---|---|
    | `GET /api/tags/puzzle/posts?limit=5` (signed in) | **≤ 10 ms** |
    | `GET /api/tags/puzzle/posts?cursor=…&limit=5` (29,000 rows deep) | **≤ 10 ms** |
    | `GET /api/tags/puzzle/posts?limit=50` | **≤ 25 ms** |
    | `GET /api/tags/nosuchtag/posts?limit=5` | **≤ 3 ms** |
    | `GET /api/tags/tower%20defense/posts` (no query) | **≤ 2 ms** |
    | `POST /api/posts` (5 tags, 2 mentions) | **≤ 15 ms** |
    | `PATCH /api/posts/{id}` (body change alternating between two texts; 3 tags replaced) | **≤ 10 ms** (the F053 budget) |
    | `GET /api/tag-suggestions?q=p` (20,000 tags) | **≤ 5 ms** |
    | `GET /api/tag-suggestions?q=puz` | **≤ 3 ms** |
    | `GET /api/posts/{id}` (signed in) | **≤ 5 ms** |
    | `GET /api/feed?limit=50` | **≤ 60 ms** (the F053 budget) |
    | `hashtags::backfill` over the whole scale (rows deleted first; one run, not a median) | **≤ 60 s** total; each batch transaction **≤ 50 ms** at the median and **≤ 200 ms** at the max |

    Every request also stays under the existing 1 s guard. **If a baseline median is already above half its budget, report it in the hand-off and propose a number.** Never pass by raising a budget silently, and never use a ratio of the baseline.

### Frontend (vitest, `packages/ui/src/__tests__/`)
- **`hashtags.test.ts`:** the § 0.1 vectors verbatim (UTF-16 indices for the emoji case); `isHashtag`; `hashtagQueryAt` (`#` alone → null; `#pu|` → `{ start, query: "pu" }`; caret before a name character → null; `C#pu|` → null; inside a URL word → null; 25 characters → null); `applyHashtag` (space added or skipped, caret); the texts; `isValidTagSuggestion`.
- **`posts.f054.test.ts` (`linkifyPost`):** tag segments with text as typed and lowercase `tag`; the 6th distinct tag stays text while a repeat of the 1st links; mention + tag + URL in one body; a URL fragment stays inside its link; output without `#` is unchanged.
- **`PostCard.f054.test.tsx`:** `#Puzzle` renders `a.pf-hashtag[href="/tags/puzzle"]` with text `#Puzzle`; a reply in `PostThread` links too; `CommentItem` doesn't link `#tags`.
- **`MentionAutocomplete.f054.test.tsx`:**
  - with `tags: true`, typing `#pu` requests `tagSuggestions("pu")` after 150 ms; options read `#puzzle` and `214 games`; the label is `Suggested tags`; Enter inserts `#puzzle ` with the caret after it; Escape closes; the live text;
  - without `tags`, `#pu` requests nothing; `@` still works with `tags: true`;
  - a 404 turns tag suggestions off but leaves mentions on; other errors close silently;
  - 6 distinct tags show `Only the first 5 #tags are linked.`, and with 6 mentions too both hints show and `aria-describedby` lists both ids.
- **`TagPosts.test.tsx`:**
  - the first request (`limit=5`, no cursor) after auth settles; the heading `Posts with #puzzle`; cards in order;
  - the empty text verbatim; hidden on 404; the error line with `Retry`; not rendered for `tower defense`;
  - `Show more posts` sends `cursor`, appends, dedupes, hides at `nextCursor: null`, and focus goes to the first new card; a failure shows `Retry`, and `No more posts.` when nothing new came;
  - deleting a card removes it and moves focus per § 0.9; a blocked author's post shows the placeholder; a viewer change reloads.
- **`TagPage.f054.test.tsx`:** the section order is grid, Posts, Collections.
- **`HelpPage.test.tsx`:** the § 0.12 entry verbatim, directly after the mentions entry. **`ApiClient.f054.test.ts`:** both methods' paths, encoding and query.

### Desktop
As listed in § 4 desktop-dev: `f054.desktop.test.tsx`.

### Manual end to end
1. As Mia, post `New level pack! #Puzzle #pixel-art #1`. `#Puzzle` and `#pixel-art` link; `#1` doesn't.
2. Open `#Puzzle`: `/tags/puzzle` shows the games, then **Posts with #puzzle** with Mia's post first, then the collections.
3. In the composer, type `#puz`: the list shows `#puzzle` with its game count; Enter inserts `#puzzle `.
4. Edit the post within 24 hours to replace `#Puzzle` with `#arcade`: it leaves the puzzle page and shows on `/tags/arcade` in its original time position.
5. Post 7 different tags: the composer shows `Only the first 5 #tags are linked.`, and only the first 5 link and list.
6. Reply to a post with `#puzzle`: the reply's tag links, and the reply isn't on the tag page.
7. As Sam, block Mia, then open `/tags/puzzle`: her post is collapsed with `Show post`.
8. With 12 tagged posts, `Show more posts` twice reaches the end, and focus lands on each first new card.
9. Open `/tags/tower%20defense`: no Posts section, no request.
10. Restart a server that has posts from before the upgrade: once the backfill has run, their tags are listed.
11. On desktop: click a tag in a post; the tag page opens against the LAN server with its Posts section.

## Implementation notes (as shipped, 2026-12-22)

- **Backend:** `0042_f054.sql` (renumbered: F060 reserved `0041`) (verbatim), `src/hashtags.rs` (grammar, `store` / `restore_for_edit`, startup backfill), `src/cursor.rs` (shared opaque keyset cursor, also used by saved posts and notifications), `list_tag_posts`, `tag_suggestions` (`Limit::TagSuggest` 120/min), `TagsSnapshot::suggest`, `posts_by_ids_sql()`. `tests/f054.rs` (14 tests incl. the plan test) and the ignored `f054_cost`.
- **Frontend:** `hashtags.ts` (the shared vectors verbatim), `tag` segments in `linkifyPost` rendered as `.pf-hashtag`, the `#` trigger in `useMentionAutocomplete` (`tags` option, on in the post composer, PostEditForm and the reply form), `TagPosts` on `TagPage`, Help entry. 7 new test files (UI 2780).
- **Desktop:** `f054.desktop.test.tsx` (3 tests).

**Departures**
1. **Cursor:** the tag-posts cursor is the shared opaque base64url keyset (`cursor::encode(created_at, post_id)`), not the plain `{createdAt}_{postId}`; anything else is 400 `cursor is invalid`.
2. **Plan test:** strict (covering index, no temp B-tree) for tags with rows; a tag with no rows may be planned with an empty sort (STAT4), 0.13 ms.
3. **`is_tag`** is a non-allocating check proven equivalent to the parser by an exhaustive unit test.
4. **TagPosts** follows empty pages that still have a cursor (loop guard with `TAG_POSTS_STALLED` + Retry), like the review-18 Saved posts fix; `<TagPosts key={`posts:${tag}`}>`; focus moves to a new card only when it was on Show more or nowhere.
5. **`.pf-posts__more`** buttons are full width at 640 px and below (every post list).
6. **Notifications cursor** (follow-up from review 18) moved to the shared encoder with a row-value keyset; see ARCHITECTURE "Review 18 fix notes".

**Measured** (release, medians, ms): tag page 0.37, 29,000 deep 0.34, limit 50 0.81, unknown tag 0.13, non-hashtag 0.05; create with 5 tags 2.30; edit 0.86; suggestions `p` 0.26, `puz` 0.05; backfill of 120,022 posts 20.3 s (batch median 7.8, max 69). Feed 47.5 of 60 (pre-existing, above half its budget).
