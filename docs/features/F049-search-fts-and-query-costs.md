# F049: Full-text search indexes, with the tag collections snapshot (F050) and the feed and comments costs (F052)

Status: **specced**. Size: **M** (three S items in one backend round). Areas: backend only. Frontend, desktop and engine: none (not dispatched).

A quality round, with no new features and no API shape changes:
- **F049:** FTS5 trigram indexes for games and collections, so searching no longer scans every published game and every public collection. Results and orders stay identical to today's `LIKE` matching.
- **F050:** the top-tag collections list (about 265 ms per request, and one search permit per tag page view) is served from a snapshot.
- **F052:** the two costliest pages measured at the F046 scale. The 50-item feed (83 ms) gets a covering index and a tighter branch filter. The comments page (16.9 ms warm; 36.5 ms reported) gets counts read from existing indexes.

Size breakdown (backend):
- migration `0035_f049.sql`: two FTS5 tables with backfill, eleven sync triggers, and one replaced `activity_events` index;
- `src/fts.rs` (new): the match expressions, the eligibility rule, and the startup consistency check and repair;
- `routes/games.rs` (`list_filter` and `list_page`) and `routes/search.rs` (counts and collections): the FTS statement forms;
- `src/tag_collections_snapshot.rs` (new) and `routes/tags.rs`: the hot-tag snapshot;
- `routes/feed.rs` (`FEED_SQL`) and `routes/comments.rs` (the counts statement);
- `tests/f049.rs` (new): equivalence, trigger, snapshot, plan and cost tests, plus index-name updates in four existing suites.

Contracts: `docs/API.md` § F049 additions, `docs/ARCHITECTURE.md` § F049 additions, `docs/GAME_FORMAT.md` § F049 additions (none).

Depends on: F033 (search), F036 (tag collections), review 14/15 (search gate, `published_games`, tags snapshot), F002/F015/F021/F030 (feed), F006/F017 (comments), F046 (cost harness). All shipped.

**Migration: `0035_f049.sql`.** The next free number becomes `0036`.

**Not in this round:**
- **People search on FTS.** It measures 0.3–6.6 ms at 20,000 users (§ 0.6), so an index would add triggers on every rename for no visible gain.
- **Filtered tag search on FTS.** Broad tag queries got slower with every FTS form tried (§ 0.6). It stays on `LIKE` and is still gated.
- **Relaxing the search gate or `Limit::Search`** (§ 0.8).

## 0. Decisions on ambiguities (read first)
Every number in this section marked *scratch* comes from a scratch reproduction. It applied the real migrations `0001`–`0034` to a file database:
- 20,000 users;
- 30,000 games (90% published), with titles of 1–4 words and descriptions of 10–60 words from a 71-word list;
- 8 tags per game: `tag0` on every game, plus 7 from a skewed set of 200;
- 40,000 collections (75% public) of 10 games each;
- a viewer following 5,000 users;
- 300,000 posts with `postCreated` events and 27,000 `gamePublished` events;
- 300,000 comments on 100 games;
- full `ANALYZE`.

It timed statements only, with Python's `sqlite3` (SQLite 3.50.4), as the median of 8–20 warm runs. These numbers set the targets. The Rust budgets in § 0.13 are what the tests assert.

### 0.1 One round, backend only
- F049, F050 and F052 are each S, and they share the plan-test and cost-test harness. Together they make one M backend round.
- **No client-visible behaviour changes**, apart from the F050 staleness rules in § 0.9, which no UI shows. So **frontend-dev and desktop-dev are not dispatched**. If a later change makes frontend work necessary, its acceptance includes `npm test -w @webgame/desktop`.

### 0.2 The FTS tables
- **Two FTS5 tables:**
  - `games_fts(title, description, tags)`;
  - `collections_fts(title, description)`.
- **Tokenizer:** `tokenize = 'trigram case_sensitive 0'` (SQLite ≥ 3.34; the bundled 3.46 has `SQLITE_ENABLE_FTS5`). Use the default `detail = full`, because trigram phrase matching needs positions.
- **Content:** regular FTS5 tables that store their own copy of the text, not external-content or contentless tables. So a row can be updated or deleted by `rowid` alone, and the startup check (§ 0.3) can compare text.
  - Size (*scratch*): about 33 MB for 30,000 games, and less for collections. The backfill takes 2–3 s at that scale.
- **Row identity:** `games_fts.rowid = games.rowid` and `collections_fts.rowid = collections.rowid`.
  - Both base tables are rowid tables with `TEXT` primary keys. Joining on `rowid` is a primary-key probe, while an `UNINDEXED` id column would need a full scan to delete a row.
  - The risk is that `VACUUM` may renumber the rowids of tables without an `INTEGER PRIMARY KEY`. The app never runs `VACUUM`, and the startup check (§ 0.3) repairs the mapping if an operator does.
- **`games_fts.tags`** holds the game's tags joined by one space, in `tag` order (`group_concat(tag, ' ' ORDER BY tag)`, SQLite ≥ 3.44), or `''` when there are none.
  - Tags are in the same table because `GET /api/games?q` also matches tags. With a separate table, the candidate set becomes a `UNION`, which is materialised before the first row. *Scratch* capped count for the broad `tag`: 95 ms for the `UNION` form against 3.4 ms for a single-table join.

### 0.3 Keeping them in sync
- **Triggers** (normative SQL in ARCHITECTURE § F049):
  - `games`: `AFTER INSERT`, `AFTER UPDATE OF title, description`, `AFTER DELETE`;
  - `game_tags`: `AFTER INSERT`, `AFTER DELETE`, `AFTER UPDATE OF game_id, tag` (each rewrites `games_fts.tags` of the affected game);
  - `collections`: `AFTER INSERT`, `AFTER UPDATE OF title, description`, `AFTER DELETE`.

  That is eleven triggers. Plays, ratings, `updated_at`, visibility and `published_games` updates fire none of them.
- **Tag rewrite cost:** saving tags deletes and re-inserts up to 8 rows (`games.rs` `set_tags`). That fires up to 16 trigger runs, and each one re-indexes the whole FTS row.
  - *Scratch:* 5.6 ms with a 250-character description, 17.7 ms with 1,000 and 66 ms with 5,000 (the maximum).
  - It's accepted: tag saves are rare owner edits. It is budgeted in § 0.13.
- **Game delete:** the `games` delete trigger removes the FTS row, and the cascade on `game_tags` fires its delete trigger. That trigger finds no game row, or no FTS row, and updates nothing. Every order ends consistent, and a test covers it.
- **Startup check** (`fts::check_and_repair`, run by `AppState::new` after the migrations and before the snapshots):
  - The tables are in sync when, for each table, the row counts are equal and every base row has an FTS row with the same `rowid`, `title` and `description`.
  - *Scratch:* about 60 ms for 30,000 games.
  - When a table is out of sync, it is rebuilt in one `BEGIN IMMEDIATE` (`DELETE FROM …_fts`, then the backfill `INSERT`; *scratch*: about 3.4 s for games), and a `warn` names the table and the counts.
  - A failed check or rebuild is logged at `error` and doesn't stop the server. Searches still return correct results for rows the FTS table does have, because of the recheck (§ 0.4), but they can miss rows.
  - The check doesn't compare `tags`. Only the triggers write them.

### 0.4 Results are identical to today
The FTS table only produces **candidates**. Every candidate row is then checked against **today's `LIKE` predicate, unchanged**: same patterns, `ESCAPE '\'` and binds. So the result set equals today's exactly, provided the candidates are a superset of today's matches:
- **Why it's a superset:** today's `LIKE` matches when the text contains `q`, with ASCII letters compared case-insensitively and every other character compared exactly. The trigram tokenizer folds both the text and the query with one fixed per-character function, which maps each ASCII letter to its lowercase. So if `LIKE` matches, the folded text contains the folded query, and every trigram of the phrase occurs at consecutive positions.
- **Games match expression** (bound as one parameter, built by `fts::games_match(q)`):
  ```text
  {title description} : "<q>" OR tags : "<lower(q)>"
  ```
  - `<x>` is `x` with every `"` doubled.
  - `lower(q)` is Rust `str::to_lowercase`, the same function that builds today's tag pattern (`pat.to_lowercase()`).
  - **The tags branch must use `lower(q)`, not `q`.** For `İSTANBUL`, Rust lowercases to `i̇stanbul` (with U+0307), which today's tag `LIKE` matches against the stored tag `i̇stanbul`. The trigram fold of `İ` doesn't produce that sequence, so the single phrase `"İSTANBUL"` misses the game. This was verified in *scratch*, and it is a test vector.
- **Collections match expression:** `"<q>"` (both columns).
- **Verified in *scratch*:** for 23 queries, including `écho`, `ÉCHO`, `straße`, `STRASSE`, `kelvin K` (U+212A), `100%`, `a_b`, `"quoted"`, `café`, `İstanbul`, `ΣΑΣ` and `e t`, every result set was equal to the `LIKE` set for both games and collections.
- **Orders:** every `ORDER BY` (the F033 relevance tiers, `new`, `popular`, `top`, `favorites`, `trending`, `updated`, and the collections tiers) is unchanged, and so are all tie-breaks. Equal sets give equal pages.
- **Totals and capped counts:** they come from the same filtered set, so they are equal.

### 0.5 Short queries and the fallback rule
- **Eligibility** (`fts::eligible(term)`): the term has **at least 3 code points** and doesn't contain U+0000.
  - Trigram matching needs 3 characters.
  - A NUL would end the FTS query string early and give a syntax error, so a 500.
- **The term:**
  - games: the trimmed `q` (`list_filter`'s `q`);
  - collections search and the collections count: the trimmed `q`.
- **Not eligible:** today's `LIKE` statements run unchanged, with today's plans and costs, under the gate.
- **No client hint.** Short queries return exactly what they return today, so there is nothing to explain. The search page and `/browse` are unchanged.

### 0.6 Where FTS is used, and where it isn't
| Statement | Uses FTS when eligible | Why |
|---|---|---|
| `GET /api/games?q=` page and `total` (any `sort`, any `tag`/`owner` combination) | yes | *Scratch* no-match page 2: 57 → 0.1 ms; narrow (`dragon castle`): 59 → 14 ms; broad (`pixel`): 60 → 42 ms. Full count, broad: 42 → 15 ms. |
| `GET /api/search` games count (capped) | yes (same filter) | No match: 53 → 0.1 ms. Narrow: 56 → 6 ms. Broad: 2.7 → 0.7 ms. Worst broad (`tag`, every game): 1.1 → 3.4 ms. |
| `GET /api/search` collections count (capped), `/api/search/collections` page and `total` | yes | No match: 15 → 0.1 ms. Narrow: 17 → 2.4 ms. Broad full count: 15 → 11 ms. Broad capped: 1.3 → 0.7 ms. |
| People search (`/api/search/people`, the people count) | **no** | 0.3–6.6 ms at 20,000 users, including the F042 block probe. |
| Filtered tag search (`/api/search/tags?q`, the tags count) | **no** | With the `tags` column it measured 0.06 ms for no match but 68–108 ms for broad queries (`tag1`, `tag`), against 51–95 ms with `LIKE`. With a per-tag FTS table, broad queries took 173 ms. Today's 36–100 ms `LIKE` scan stays, gated. |
| Mention suggestions, tags index, `/api/tags` | no | They use the username index range and the tags snapshot. |

### 0.7 Statement shape (plan stability)
- **Games:** the FTS form drives from the FTS table:
  ```sql
  FROM games_fts f CROSS JOIN games g NOT INDEXED ON g.rowid = f.rowid CROSS JOIN users u ON u.id = g.owner_id
  ```
  `games_fts MATCH ?` is the first `WHERE` term, followed by today's `list_filter` terms and `q` `LIKE` terms, unchanged.
  - `CROSS JOIN` fixes the order.
  - `NOT INDEXED` keeps every `games` index, including the tag `IN` and owner terms, out of the plan. A rowid lookup is still allowed, so the plan is always `SCAN f VIRTUAL TABLE INDEX 0:M…`, then `SEARCH g USING INTEGER PRIMARY KEY (rowid=?)`, then `u` by primary key.
  - **Why a join, not `g.rowid IN (SELECT rowid FROM games_fts …)`:** the join streams, so capped counts stop at 1,001 rows. The `IN` form materialises every candidate first. *Scratch* capped count for `tag1`: 11.9 ms (`IN`) against 3.8 ms (join).
- **Collections:** the same, with `collections_fts f CROSS JOIN collections c NOT INDEXED ON c.rowid = f.rowid CROSS JOIN users u ON u.id = c.owner_id`.
- **The `LIKE` fallback** keeps today's SQL text exactly.

### 0.8 The search gate and `Limit::Search` stay as they are
- These still cost 40–110 ms per request in *scratch*, and 1–2 character searches can still be broad scans:
  - the `LIKE` fallback;
  - filtered tag search;
  - broad relevance pages, which still sort every candidate.
- So the gate is still the backstop that keeps search off the write path's connections. `SEARCH_CONCURRENCY` (default 3), the per-key cap of 2, the 250 ms wait and `Limit::Search` (120 per minute) are all unchanged.
- **Revisit** once `f049_cost` shows every search request under 20 ms. That is not expected this round.
- **The one change:** tag collections served from the F050 snapshot take no search permit (§ 0.9). They still take a `Limit::Search` token, so 429 behaviour is unchanged.

### 0.9 F050: a snapshot, not a fix to connections
- **Diagnosis:**
  - **The pool-only slowdown wasn't reproduced.** In *scratch*, the top-tag total statement took **228–255 ms on every connection**:
    - a fresh connection with full `ANALYZE` statistics;
    - a connection opened after the server's startup `PRAGMA analysis_limit = 1000; PRAGMA optimize = 0x10002`;
    - the connection that ran `optimize`;
    - an old connection opened before it;
    - `cache_size` 2, 16 or 64 MiB.

    `temp_store = MEMORY` was slower, at 325 ms. The plans were identical everywhere.
  - **The cost is intrinsic.** It is linear in the tag's (published game × collection) pairs (*scratch*: about 360,000 for `tag0`), plus the `GROUP BY` sorter. The page statement costs about the same (248 ms), because it must aggregate everything to order by `matches`.
  - The F036 note's "about 50 ms on a fresh connection" most likely measured a smaller aggregate or a warmer page cache. backend-dev records a fresh-connection and a pool-connection timing in `f049_cost` (§ 6). The result doesn't block the round.
  - So no connection setting fixes it, and the list is moved to a snapshot.
- **What the snapshot holds** (`TagCollectionsSnapshot`): for each **hot tag**, the first **480** collection ids in list order and the exact `total`.
  - **Hot tags:** the **16** tags with the most `game_tags` rows, ties broken by `tag` ascending (`HOT_TAGS_SQL`, a covering scan of `idx_game_tags_tag_game`). The count includes unpublished games, but only the published ones affect the lists.
  - 480 ids are 40 pages of 12 or 80 pages of 6 (the tag page's `Show more` step), and they cost about 20 KB per tag.
- **Build:** one statement per hot tag, in sequence on the pool. It is the F036 page statement with `COUNT(*) OVER () AS total` and `LIMIT 480`.
  - *Scratch* for `tag0`: 271 ms, against 248 ms for the page alone.
  - A whole refresh must stay within 3 s at the F036 scale (§ 0.13). A failed statement keeps the previous snapshot (the `SnapshotCache` rules).
- **Cadence:**
  - It is built at startup, after the tags snapshot.
  - The creators background loop refreshes it on every **5th** tick (default every 300 s; `TAG_COLLECTIONS_EVERY = 5`).
  - With `CREATORS_TTL_SECS = 0` (tests and development), every read rebuilds it inline, like the other snapshots.
- **Serving** `GET /api/tags/{tag}/collections`. The check order up to the limit is unchanged: `page` → `perPage` → a blank or over-long tag gives an empty page → `Limit::Search` (429). Then:
  1. Take the snapshot: `current()` when the TTL is above 0, `read()` (inline rebuild) when it is 0. If there is none, or the read fails, go to step 4.
  2. If the tag is hot, let `end = min(offset + perPage, total)`. The snapshot covers the request when `offset ≥ total` or `end ≤ ids.len()`.
  3. When it covers the request, there is **no search permit**:
     - slice `ids[offset..end]` (empty when `offset ≥ total`);
     - load the rows with `TAG_SNAPSHOT_ROWS_SQL` (public and `published_games > 0`, re-checked now);
     - put them back in slice order;
     - call `summaries_for`;
     - `total` = the snapshot `total`.
  4. Otherwise, run today's live path under the gate (503 rules unchanged).
- **Staleness, all stated in API § F049:**
  - For a hot tag, `total` and the order are up to one refresh old: 5 × `CREATORS_TTL_SECS` plus the refresh time.
  - A collection that turns private, is deleted, or has no published games left disappears at once. Its page can then be shorter than `perPage`.
  - A collection that newly qualifies appears at the next refresh.
  - Non-hot tags and pages past the 480th entry are live, as today.

### 0.10 F052: the feed
- **The dominant statement is `FEED_SQL` itself.** The batches after it are small. *Scratch* at 5,000 follows: 104 ms for the statement. Per branch:
  - **(a) followed creators, 70.8 ms.** Its `e.kind IN (json_each(?4))` includes `postCreated` and `collectionUpdated`. `idx_activity_actor_id (actor_id, id DESC)` has no `kind`, so it reads every followed user's events, mostly posts, from the table just to reject them on `g.id = e.game_id`.
  - **(c) collections, 45.4 ms.** It does the same table reads to find the rare `collectionUpdated` rows.
  - **(d) posts, 9.7 ms.**
- **Fix:**
  - Migration `0035` replaces `idx_activity_actor_id` with `idx_activity_actor_kind_id ON activity_events(actor_id, kind, id DESC)`. The new index serves the actor-only lookups too: the user-delete cascade and the `activity.rs` coalescing deletes.
  - Branches (a), (c) and (d) name it with `INDEXED BY`, so each seeks `(actor, kind)` ranges.
  - Branch (a) binds a new `?5`: the requested kinds intersected with `FEED_GAME_KINDS` = `gamePublished`, `gameUpdated`, `personalBest`, `achievementUnlocked`, `screenshotPosted`, as a JSON list in `activity::KINDS` order. It replaces `e.kind IN (SELECT value FROM json_each(?4))` in that branch only.
  - **This is identical:** (a) joins `games` on `e.game_id`, and `collectionUpdated` and `postCreated` rows have `game_id` NULL, so they never passed it. A unit test asserts that `KINDS` = `FEED_GAME_KINDS` ∪ {`collectionUpdated`, `postCreated`}.
- ***Scratch* result:** 104 → **41 ms** (all kinds, page 1 and page 2), Posts tab 11 ms, Games tab 28 ms.
  - Adding `game_id` to the index gave only 41 → 37.5 ms, so it isn't added.
  - The redundant `e.post_id IS NOT NULL` in (d) stays. It is the remaining table read of (d) and costs about 2 ms.

### 0.11 F052: the comments page
- **The dominant statement is the counts query**, `SELECT COALESCE(SUM(parent_id IS NULL AND pinned_at IS NULL), 0), COUNT(*) FROM comments WHERE game_id = ?`.
  - It reads every comment row of the game from the table, because `idx_comments_game_created` has neither `parent_id` nor `pinned_at`.
  - *Scratch* for a game with 6,000 comments: **12.7 ms of about 13 ms**. The page, previews, reply counts, pinned row and F046 mentions batch together take 0.4 ms.
- **Fix, with no migration:** `COMMENT_COUNTS_SQL` (ARCHITECTURE § F049) reads three existing indexes:
  - `idx_comments_game_top` (partial `parent_id IS NULL`): the top-level count;
  - minus the pinned top-level count through `idx_comments_game_pinned` (at most one row);
  - `idx_comments_game_created` (covering): `totalAll`.

  The values are identical (*scratch*: `(2999, 6000)` both ways). Time: **12.7 → 0.29 ms**.
- **The F046 "with mentions" gap is a measurement artefact.**
  - The mentions batch costs 0.05 ms (*scratch*: 27 rows through the primary keys).
  - `f046_cost` measured the "with mention rows" pages first, as the mean of 20 runs that included a cold first run. It measured the "without" pages second, warm.
  - The 200-reply thread's 9.8 against 1.8 ms has the same cause.
  - § 0.12 fixes the method. No mention change is needed.

### 0.12 How costs are measured
- **Build:** release (`cargo test --release`).
- **Requests:** each request runs through the router.
- **Reported:** the first run (cold), then the **median** and the mean of the next 20. **Budgets apply to the median.**
- **Comparisons** (with/without, before/after on one database) run in ABAB order: 10 runs of A, 10 of B, 10 of A, 10 of B, with medians of the pooled runs.
- **Before numbers:** backend-dev writes `f049_cost` first and runs it on unchanged code with `F049_BASELINE=1`. In baseline mode it prints and doesn't assert. Both tables go into the spec's implementation notes and the hand-off.

### 0.13 Targets (release, `f049_cost` scale, median)
| Request | Before (notes; baseline re-measured) | Budget after | *Scratch* statement after |
|---|---|---|---|
| `GET /api/search?q=zqxj` (no match) | about 191 ms | **≤ 60 ms** (the filtered tags count remains, about 36 ms) | games 0.1, collections 0.1, people 3.5, tags 37 ms |
| `GET /api/search?q=dragon%20castle` | baseline | **≤ 60 ms** | |
| `GET /api/search?q=ra` (2 chars, `LIKE`) | baseline | ≤ baseline × 1.1 | unchanged |
| `GET /api/games?q=zqxj&sort=relevance&page=2` | about 200 ms | **≤ 5 ms** | 0.1 ms |
| `GET /api/games?q=dragon%20castle&sort=relevance&page=2` | baseline | **≤ 30 ms** | 14 ms |
| `GET /api/games?q=pixel&sort=relevance&page=2` (broad) | baseline | ≤ baseline × 1.1 | 60 → 42 ms |
| `GET /api/games?q=pixel&tag=tag3&sort=new` | baseline | ≤ baseline × 1.1 | |
| `/api/search/collections?q=zqxj` | baseline | **≤ 3 ms** | 0.1 ms |
| `/api/search/collections?q=pixel&page=2` (broad) | about 42 ms | ≤ 45 ms | |
| `/api/search/people?q=user12` | baseline | ≤ baseline × 1.1 | unchanged |
| `/api/tags/tag0/collections?perPage=6` (snapshot) | about 265 ms | **≤ 5 ms** | |
| `/api/tags/tag0/collections?page=100&perPage=6` (live) | baseline | ≤ baseline × 1.1 | |
| `/api/tags/rare/collections` (live) | about 2 ms | ≤ 5 ms | |
| Tag collections snapshot refresh (all hot tags) | none | **≤ 3 s**, each tag ≤ 600 ms | 271 ms (`tag0`) |
| `GET /api/feed?limit=50` (5,000 follows) | 83 ms | **≤ 45 ms** | 104 → 41 ms |
| `GET /api/games/g6/comments` | 16.9 ms warm (36.5 ms reported) | **≤ 6 ms** | 13 → 0.7 ms |
| `GET /api/posts/p3/replies?perPage=200` | 1.8 ms warm (9.8 ms reported) | ≤ 12 ms (report only) | unchanged |
| `PATCH /api/games/{id}` with 8 new tags and a 5,000-character description | baseline | **≤ 150 ms** | 66 ms of triggers |
| Startup `fts::check_and_repair` (in sync) | none | **≤ 300 ms** | about 60 ms for games |

Every request also stays under the existing 1 s guard.

### 0.14 Migration and numbering
- `0035_f049.sql` (verbatim in ARCHITECTURE § F049). The next free number becomes `0036`.
- No rebuild of any table, and no change to `games`, `collections`, `game_tags` or `comments` columns.
- The new index replaces one index of `activity_events`.

### 0.15 Plan stability with statistics present
Every new or changed statement is pinned:
- **FTS forms:** `CROSS JOIN` with `NOT INDEXED` on the base table (§ 0.7).
- **Feed:** `INDEXED BY idx_activity_actor_kind_id` in (a), (c) and (d), with branch (b) unchanged.
- **Comment counts:** `INDEXED BY` on all three subqueries.
- **Snapshot statement:** the F036 `CROSS JOIN`/`INDEXED BY` form.
- **Hot tags:** `INDEXED BY idx_game_tags_tag_game`.
- **Snapshot rows:** `json_each` `CROSS JOIN collections c INDEXED BY sqlite_autoindex_collections_1 CROSS JOIN users u`.

The plan test (§ 6) checks each one on connections opened before and after `analyze_full`.

## 1. Goal and user stories
**Goal:** search, tag pages, the feed and game comments stay fast as the catalogue and the social graph grow. Search results don't change.

- As a **player**, a search for something that doesn't exist answers at once, and the search page no longer says `Search is busy` because someone else is searching.
- As a **player browsing a popular genre**, the tag page's collections load at once and never fail with 503.
- As a **player who follows many people**, my feed loads in about half the time.
- As a **creator with a busy game**, the comments section loads quickly however many comments there are.
- As an **operator**, a `VACUUM` or a restored backup can't silently break search, because the server checks and repairs the indexes at start.

## 2. UX notes
- No visible change. Search results, orders, counts, `1k+` labels, tab counts, empty states, the gate's 503 text and the rate limits are all unchanged.
- Tag pages: for the 16 busiest tags, the collections list can lag by up to about 5 minutes when a collection newly qualifies or its match count changes. Collections that turn private or are deleted disappear at once, as today. No UI text mentions this.

## 3. Contract changes (summary; normative text lives in docs/)
- **API.md § F049 additions:**
  - the `q` matching rule for games and collections, now normative and unchanged;
  - the short-query rule (none visible);
  - the tag collections snapshot (hot tags, 480 entries, staleness, no permit, unchanged 429);
  - the gate and limits, unchanged;
  - the feed and comments, unchanged.
- **ARCHITECTURE.md § F049 additions:**
  - migration `0035_f049.sql` (verbatim);
  - `src/fts.rs`, the FTS statement forms and the match expressions;
  - the startup check;
  - `src/tag_collections_snapshot.rs` and its statements;
  - the new `FEED_SQL` branches and `COMMENT_COUNTS_SQL`;
  - the plan and cost tests;
  - ownership.
- **GAME_FORMAT.md § F049 additions:** none.

## 4. Per-area tasks

### backend-dev (`backend/**`)
0. **Baseline first.**
   - Write `tests/f049.rs` `f049_cost` (§ 6) against the current code. Only its harness and requests are needed at this point.
   - Run `cargo test --release --test f049 -- --ignored --nocapture f049_cost` with `F049_BASELINE=1`.
   - Keep the printed table. It is the "before" column.
1. **Migration** `migrations/0035_f049.sql`: copy ARCHITECTURE § F049 "Migration" verbatim. Never edit `0001`–`0034`.
2. **`src/fts.rs`** (new; `pub mod fts;` in `lib.rs`):
   - `pub const FTS_MIN_CHARS: usize = 3;`
   - `pub fn eligible(term: &str) -> bool` (§ 0.5).
   - `pub fn phrase(s: &str) -> String`: `"` + `s` with `"` doubled + `"`.
   - `pub fn games_match(q: &str) -> String`: `{title description} : {phrase(q)} OR tags : {phrase(&q.to_lowercase())}`.
   - `pub fn collections_match(q: &str) -> String`: `phrase(q)`.
   - `GAMES_FTS_FROM`, `COLLECTIONS_FTS_FROM`, the check and rebuild SQL constants (ARCHITECTURE § F049).
   - `pub async fn check_and_repair(db: &SqlitePool) -> FtsRepair` (`FtsRepair { games: bool, collections: bool }` = rebuilt). It logs as in § 0.3 and never returns an error.
   - Unit tests: `phrase` (quotes, backslash, `%`), `games_match` (`İSTANBUL` gives `… OR tags : "i̇stanbul"`), `eligible` (`ab`, `abc`, `a\0bc`, `ééé`, two emoji, three emoji).
3. **`src/lib.rs` `AppState::new`:** call `fts::check_and_repair(&db)` after `db::connect` and before the startup snapshot builds.
4. **`routes/games.rs`:**
   - `list_filter` returns `ListFilter { fts: bool, where_sql: String, binds: Vec<String> }`. When `q` is eligible, the first condition is `games_fts MATCH ?` (bind `games_match(q)`), followed by today's conditions in today's order. Otherwise it is exactly today's output.
   - `ListFilter::from_sql()` → `"games g"` or `GAMES_FTS_FROM`. (As shipped: `page_sql()` / `page_binds()` build the deferred-join page; `select_sql()` and `GAME_SELECT_FTS` were removed in the review-17 fixes.)
   - `list_page` uses them for the page and the count. Update every other caller of `list_filter` (`search::games_capped_sql` and any others the compiler finds).
5. **`routes/search.rs`:**
   - `games_capped_sql` uses `from_sql()`.
   - Collections:
     - `collections_page_sql(fts)` (FTS: `?6` = `collections_match(q)`);
     - `collections_total_sql(fts)` and `collections_capped_sql(fts)` (FTS: `?4` = match);
     - binds as in ARCHITECTURE § F049.
   - `collections()` and `counts()` choose by `fts::eligible(&q)`.
   - People and tags are unchanged.
6. **`src/tag_collections_snapshot.rs`** (new):
   - `TagCollectionsSnapshot { tags: HashMap<String, HotTag> }` and `HotTag { ids: Vec<String>, total: i64 }`.
   - `impl Snapshot` (`NAME = "tag collections"`), whose `load` runs `HOT_TAGS_SQL` and then `tag_collections_snapshot_sql()` per tag.
   - `pub fn window(&self, tag, offset, per_page) -> Option<(&[String], i64)>` (§ 0.9 step 2).
   - Constants `HOT_TAGS = 16`, `SNAPSHOT_IDS = 480` and `TAG_COLLECTIONS_EVERY = 5`.
   - `AppState.tag_collections: TagCollectionsCache`, built at startup after `tags`. `creators_snapshot::spawn_refresh` refreshes it on every 5th tick (count ticks; a failure counts like the others).
7. **`routes/tags.rs` `list_tag_collections`:** the § 0.9 serving order. The snapshot path uses `TAG_SNAPSHOT_ROWS_SQL` and skips `search::gated`. The live path is unchanged.
8. **`routes/feed.rs`:**
   - `pub const FEED_GAME_KINDS: [&str; 5]`;
   - `FEED_SQL` per ARCHITECTURE § F049 (`INDEXED BY idx_activity_actor_kind_id` ×3, `?5` in branch (a));
   - `get_feed` binds `?5` = the intersection as a JSON list;
   - update the doc comment.
9. **`routes/comments.rs` `list_comments`:** `COMMENT_COUNTS_SQL` (`pub const`, so the plan test can explain it).
10. **Existing tests:**
    - `tests/review2.rs`, `tests/f021.rs`, `tests/f030.rs` and `tests/f042.rs` expect `idx_activity_actor_kind_id (actor_id=? AND kind=? AND id<?)` instead of `idx_activity_actor_id (actor_id=? AND id<?)`.
    - `tests/f036.rs` `tag_collections_saturated_gate`: `puzzle` is a hot tag, so with every permit held it now answers **200**. `nothing-here?page=3` (not hot) still answers 503. Add a page past 480 of a hot tag, which also answers 503.
    - No other assertion is weakened, and every other plan test passes unchanged.
11. **`tests/f049.rs`** (§ 6).
12. **`backend/README.md`:**
    - a "Search indexes" note: the two FTS tables, the triggers, the startup check, and "don't `VACUUM` without restarting";
    - the tag collections snapshot cadence.
13. **Hand-off:** the before and after tables (§ 0.12), the fresh and pool connection timings of the F036 total (§ 0.9), and the snapshot refresh time.

**Acceptance:** from `backend/`:
1. `CARGO_INCREMENTAL=0 cargo test -j 2` (every suite);
2. `cargo clippy --all-targets -- -D warnings`;
3. `cargo fmt --check`;
4. `cargo test --release --test f049 -- --ignored --nocapture f049_cost`, which must pass every § 0.13 budget, with the before and after numbers in the hand-off;
5. `cargo test --release --test f036 -- --ignored --nocapture f036_cost` and `--test f046 … f046_cost`, both still passing.

No new crates.

### frontend-dev
Not dispatched (§ 0.1).

### desktop-dev
Not dispatched (§ 0.1).

### engine-dev
Not dispatched.

### Docs (project-manager, after the round)
- ROADMAP: F049, F050 and F052 → shipped. Add the measured tables to this spec's implementation notes and replace the ARCHITECTURE "Cost" lines that cite the old figures (F033, F036 and F046 notes).
- README: none. No user-facing change.

### Sequencing
One specialist. Do task 0 (baseline) before anything else.

## 5. Edge cases and security
- **FTS query injection:** the match expression is built only by `fts::phrase`, which wraps the text in `"` and doubles `"` inside it. Inside a phrase, FTS5 operators (`OR`, `NEAR`, `*`, `^`, `:`, `-`, parentheses) are literal text. The expression is bound as a parameter, never interpolated into SQL. A NUL makes the term ineligible (§ 0.5), so no FTS syntax error can reach a 500.
- **Every other character, including emoji, combining marks, RTL marks and U+FFFD,** is literal text inside the phrase, and the `LIKE` recheck decides the result.
- **Results never widen:** the recheck is today's predicate, so FTS can only lose rows, never add them. Lost rows would be a bug, which the superset argument (§ 0.4) and the equivalence tests rule out.
- **Hidden data:** unpublished games and private collections are in the FTS tables, but every statement keeps today's `published`/`visibility`/`published_games` terms, so they never appear. Matching and counts can't reveal them: a count only counts visible rows.
- **Out-of-sync tables:**
  - **After a `VACUUM` or a restored backup:** the startup check repairs them.
  - **During a run:** only the triggers write the FTS tables, inside the writer's transaction, so a crash can't leave half an update.
  - **Direct `UPDATE`s to `games.rowid`** don't exist.
- **Rebuild under load:** the startup repair runs before the server accepts requests.
- **Snapshot privacy:** the snapshot holds ids only. Every served row is re-read and re-checked (`public`, `published_games > 0`) at request time, so a private or deleted collection is never shown.
- **Snapshot cost and abuse:**
  - Serving costs one primary-key batch of at most 48 rows plus `summaries_for`, with no permit. `Limit::Search` still applies, so an anonymous loop is bounded as today.
  - The refresh runs at most 17 statements every 5 TTL ticks on one connection at a time.
- **Feed `?5` empty** (for example `kinds=postCreated`): branch (a) does 5,000 empty `IN` probes over an empty list and returns nothing. *Scratch*: the Posts tab takes 11 ms.
- **Comment counts:** a pinned **reply** can't exist (F017 pins top-level comments only), but the statement subtracts only pinned top-level rows, so it matches the old `SUM` even if one did.
- **Tag rewrites under `BEGIN IMMEDIATE`:** the triggers run inside the existing edit transaction, and the 66 ms worst case is within budget.
- **Query plans:** § 0.15. No statement relies on the planner's choice.

## 6. Test expectations

### Backend: `tests/f049.rs` (plus unit tests in `src/fts.rs`, `src/tag_collections_snapshot.rs` and `routes/feed.rs`)
- **Equivalence (the core of F049).**
  - **Setup:** a catalogue of about 300 games and 200 collections with these texts and tags:
    - `Écho Ñandú Straße`; `KELVIN K` with U+212A in the description; `100% a_b "quoted" a\b`;
    - a tag `i̇stanbul` (with U+0307); a tag `σας` and the description `ΣΑΣ`;
    - `Café`, a collection `Café Ünïcode` and `İstanbul ǅ`;
    - generated word texts, 30% unpublished games and 30% private collections.
  - **Oracle:** the pre-F049 statements, kept verbatim in the test file as `LIKE_*` constants.
  - **Queries:** `zqxj`, `pixel`, `Pixel Peaks`, `e t`, `100%`, `a_b`, `a\b`, `"quoted"`, `écho`, `ÉCHO`, `straße`, `STRASSE`, `kelvin K` (U+212A), `kelvin k`, `İSTANBUL`, `istanbul`, `ΣΑΣ`, `σας`, `café`, `CAFÉ`, `tag1`, `ag1`, `ﬁle` (U+FB01), `ab`, `a`, `ra`, `a` + U+0000 + `bc`, a 100-character query, and `OR`, `NEAR(a b)`, `a*`, `title:x` and `-x` (FTS syntax as text).
  - **For each query, assert equality** of the item ids in order and `total`, compared with the oracle, for:
    - `GET /api/games?q=` with `sort=relevance` (pages 1 and 2, `perPage=5`), `new`, `trending`, `updated`, and `tag=` with `q`, and `owner=me` with `q`;
    - `GET /api/search` (all four counts);
    - `/api/search/collections` (pages 1 and 2).
- **Triggers.**
  - After creating a game, its `games_fts` row equals `(title, description, '')`.
  - After `PATCH` with tags `b,a`: `tags = 'a b'`.
  - After a title and description edit, the FTS row follows.
  - After a tag removal, the tags follow.
  - After deleting the game, there is no FTS row, and `SELECT COUNT(*)` is equal on both sides.
  - Collections get the same checks (create, edit, visibility change leaves the FTS row untouched, delete).
  - A user delete cascades their games and collections out of both FTS tables.
- **Startup check:**
  - delete one `games_fts` row, swap two rowids' texts, and insert an orphan row;
  - a new `AppState` on the same files reports `FtsRepair { games: true, … }`, and the tables equal a fresh backfill;
  - a consistent database reports `{ false, false }` and runs no rebuild (the counter or the log).
- **Short queries:** `ab` and `a` give the same responses as the oracle, and their explained plans contain no `_fts`.
- **Tag collections snapshot:**
  - **Identical lists:** for every hot tag, pages 1–3 (`perPage` 6 and 12) through the snapshot equal the live statements' ids and `total`.
  - **No permit:** with every permit held, a hot tag's page 1 → 200, a non-hot tag → 503, and a hot tag's page past entry 480 → 503.
  - **Private or deleted:** a collection made private or deleted disappears at once. Use a TTL above 0 with a manual `refresh_now`, so the snapshot is stale. `total` is unchanged until refresh, and the page is short.
  - **Newly qualifying:** a new collection appears only after `refresh_now`.
  - **`Limit::Search`:** a hot-tag request still spends a token; the 121st in a minute → 429.
  - **Hot-tag order:** count desc, then tag asc, 16 at most. The `window` unit tests cover the edges (`offset ≥ total`, `end = ids.len()`, `total > 480`).
- **Feed equivalence:** the new `FEED_SQL` against the F046 `FEED_SQL` (kept in the test file) gives identical rows for:
  - viewers following 0, 3 and 500 users, one of whom favorited games, with a blocked actor in branch (b);
  - `kinds` = all, `postCreated`, `gamePublished,gameUpdated`, `collectionUpdated` and `screenshotPosted`;
  - cursors: none, mid-list and past the end.
  
  `FEED_GAME_KINDS` ∪ {`collectionUpdated`, `postCreated`} = `KINDS` (unit test).
- **Comment counts:** `COMMENT_COUNTS_SQL` equals the old statement for games with no comments, only replies, a pinned root, and roots with replies (sort `new` and `top`, pages 1 and 2 of the response).
- **Plan test `f049_query_plans_with_statistics`.** It follows `f046`:
  - **Data:** 2,000 users, 5,000 games with 8 tags each, 5,000 collections, 20,000 comments on 50 games, 30,000 activity events and a viewer following 500 users.
  - **Setup:** `analyze_full`, then connections opened before and after `ANALYZE`, with real binds. Assert that `sqlite_version()` is ≥ 3.44 and `sqlite_compileoption_used('ENABLE_FTS5')` is 1.
  - **Games FTS page** (`relevance`, `new`, with `tag`, with `owner`), count and capped count: the plan starts `SCAN f VIRTUAL TABLE INDEX 0:M`, then `SEARCH g USING INTEGER PRIMARY KEY (rowid=?)`, then (page only) `u` by `sqlite_autoindex_users_1`. There is no `SCAN g` and no `idx_games_` index on `g`.
  - **Collections FTS page, total and capped count:** `SCAN f VIRTUAL TABLE INDEX 0:M`, then `SEARCH c USING INTEGER PRIMARY KEY (rowid=?)`, with no `SCAN c`.
  - **`LIKE` fallback (`ab`):** the plan text equals the pre-F049 statement's plan on the same connection.
  - **Feed:** branches (a), (c) and (d) show `idx_activity_actor_kind_id (actor_id=? AND kind=? AND id<?)`, branch (b) keeps `idx_activity_game_kind`, and no plan names `idx_activity_actor_id`.
  - **`COMMENT_COUNTS_SQL`:** `idx_comments_game_top (game_id=?)`, `idx_comments_game_pinned (game_id=?)` and `COVERING INDEX idx_comments_game_created (game_id=?)`, with no `SCAN comments`.
  - **Snapshot statement:** the F036 page plan. **`HOT_TAGS_SQL`:** `SCAN game_tags USING COVERING INDEX idx_game_tags_tag_game`, with no temp B-tree for `GROUP BY` (one for `ORDER BY` is allowed). **`TAG_SNAPSHOT_ROWS_SQL`:** `c` and `u` by primary key.
  - The check SQL may scan, because it runs at startup only. Assert only that it runs.
- **Cost test `f049_cost`** (`#[ignore]`, release, § 0.12 method).
  - **Scale:** the F036 scale (20,000 users, 30,000 games with 8 tags each: `tag0` on every game plus 7 from `tag1`–`tag199` skewed towards low numbers, and on 50 games `rare` replaces one of the 7; 40,000 collections of 10 games, 300,000 posts with `postCreated` events), plus the F046 additions (300,000 comments on games `g0`–`g99`, 300,000 replies and a viewer following 5,000 users). Game titles and descriptions use 1–4 and 10–60 words picked deterministically (word `k` of game `i` is `(i × 31 + k × 7) mod 71`) from a fixed 71-word list in the test file. The list includes `pixel`, `peaks`, `dragon`, `castle` and `ninja`, and never `zqxj`. Collection titles (1–4 words) and descriptions (0–30 words) use the same scheme with `i × 37`.
  - **Requests:** every row of § 0.13.
  - **Also prints:** the F036 total statement timed on a fresh `stats_conn` and on a pool connection (§ 0.9), the snapshot refresh per tag, and `check_and_repair`.
  - **Assertions:** with `F049_BASELINE` set, it prints only. Otherwise it asserts every § 0.13 budget, with the baseline medians given as `F049_BEFORE_*` constants copied from the baseline run into the test file.

### Frontend and desktop
None (not dispatched). Existing suites are unaffected because no response shape changes.

### Manual end to end
1. Search `zqxj` on `/search`: the four tabs show 0 at once, and `/browse?q=zqxj` shows the empty state.
2. Search `Écho`, `écho` and `100%` and compare with production: the same results and order.
3. Open `/tags/{busiest tag}` and click `Show more collections` several times. The list is instant, and it matches the live list after the next refresh.
4. Make one listed collection private in another tab. Reload: it's gone, and the count stays the same until the next refresh.
5. Open `/feed` as a user following many creators. Open a game with thousands of comments.
6. Stop the server, run `VACUUM` on the database, start it, and check that the log shows any repair and that search still finds games.

## Implementation notes (as shipped, 2026-12-21)

Backend only. New: `migrations/0035_f049.sql`, `src/fts.rs`, `src/tag_collections_snapshot.rs`, `tests/f049.rs` (10 tests plus the ignored `f049_cost`). Changed: `src/db.rs`, `src/lib.rs`, `src/creators_snapshot.rs`, `routes/{games,search,tags,feed,comments}.rs`, `backend/README.md`, and the plan tests in `review2`, `f021`, `f030`, `f042`, `f036`, `f008`, `f032`, `f033`, `review_fixes` (signatures and index names only; assertions unchanged).

**Measured** (release, `f049_cost`, median of 20 after one cold run; "before" is `F049_BASELINE=1` on the unchanged code):

| Request | Before ms | After ms | Budget ms |
|---|---|---|---|
| `/api/search?q=zqxj` | 300.19 | 38.69 | 60 |
| `/api/search?q=dragon castle` | 299.23 | 59.56 | 60 |
| `/api/search?q=ra` (LIKE) | 50.65 | 39.63 | 55.72 |
| games `zqxj` relevance p2 | 295.32 | 0.73 | 5 |
| games `dragon castle` relevance p2 | 297.21 | 18.45 | 30 |
| games `pixel` relevance p2 | 196.76 | 35.42 | 216.44 |
| games `pixel` + `tag3` | 41.02 | 12.30 | 45.12 |
| search/collections `zqxj` | 14.71 | 0.20 | 3 |
| search/collections `pixel` p2 | 43.49 | 13.03 | 45 |
| search/people `user12` | 4.76 | 4.61 | 5.24 |
| tag0 collections (snapshot) | 805.79 | 0.36 | 5 |
| tag0 collections p100 (live) | 797.48 | 373.67 | 877.23 |
| `rare` collections (live) | 8.08 | 2.26 | 5 |
| feed, limit 50 | 114.73 | 43.15 | 45 |
| comments `g6` | 28.12 | 1.46 | 6 |
| PATCH game (8 tags, 5,000 chars) | 1.03 | 9.92 | 150 |
| startup `check_and_repair` | n/a | 87.81 | 300 |
| snapshot refresh (16 tags) | n/a | 701.60 | 3,000 |

Statement-level ABAB on one database (isolates the F049 gains from the mmap change below): games `pixel` p2 page 47.7 → 35.8, `pixel` count 22.0 → 10.9, `zqxj` capped count 36.2 → 0.4, collections `pixel` total 7.6 → 4.2, comment counts `g6` 11.0 → 0.3, feed (5,000 follows) 96.9 → 44.6.

**Departures from the spec**
1. **`PRAGMA mmap_size` = 256 MiB** on file databases (`db::MMAP_SIZE`). The "pool connections are slower" effect was reproduced after all: after a large sort (a snapshot or trending refresh) the pool connection handed out first stayed about 3x slower (tag0 total 570 vs 210 ms; startup check 400 vs 60 ms). WAL, `analysis_limit`, temp store and plans were ruled out; memory-mapped reads remove it. Without it the feed, `pixel`+`tag3`, collections `pixel` p2, `rare` and the startup check missed their budgets.
2. **Games FTS page is a deferred join**: an inner statement sorts narrow rows with `COUNT(*) OVER ()`, the outer one loads the page's full rows by rowid. The separate count runs only for an empty page past the end. `dragon castle` p2: 36.5 → 18.5 ms. The short-query (`LIKE`) statement text is unchanged.
3. **Internal API additions:** `ListFilter::page_sql` / `page_binds` with `PageBind`, `AppState.fts_repair`, `TagCollectionsSnapshot.order`, `hot_tags`, `load_hot_tag`; `TAG_SNAPSHOT_ROWS_SQL` is a `LazyLock<String>`.
4. **Tests:** `f036_cost` runs its server with a 300 s snapshot TTL (TTL 0 rebuilt the snapshot per request); the `tag_collections_busy_refunds` 503 loop uses a non-hot tag; the `f008` migration-upgrade test excludes the 0035 triggers.
5. **Cost data:** tags are inserted before games in one transaction (deferred FK checks), otherwise the per-tag triggers made population take minutes. `dragon castle` is planted on every 150th game.

**Watch:** `search dragon castle` (59.6 of 60 ms; ~36 ms is the unchanged LIKE tag count) and the feed (43.2 of 45 ms) have almost no headroom; run-to-run noise can tip them.
