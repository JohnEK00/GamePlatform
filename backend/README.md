# webgame-server

Rust backend for WebGameApp: the REST API (`docs/API.md`), game bundle upload/validation, static game hosting and the `/play/{id}` player page (`docs/GAME_FORMAT.md`).

Stack: axum 0.8, tokio, sqlx 0.8 (SQLite, runtime queries), argon2, jsonwebtoken (HS256; session tokens 7 days, preview tokens 10 minutes), zip, tower-http.

## Run

```sh
cd backend
cargo run                      # http://localhost:8080
curl http://localhost:8080/api/health
```

Migrations in `migrations/` are embedded and applied at startup. The data dir and the SQLite file are created on first run.

Startup tasks (`serve`), in order:
- apply `ADMIN_USERNAMES` roles and refresh the F003 trending snapshot;
- sweep stale upload/staging dirs, orphan game dirs and orphan screenshot files (F005);
- **F009 controls backfill** (`src/controls_backfill.rs`, spawned in the background): games whose `actions_json` is still `NULL` (stored before `0010_f009.sql`) get `actions_json` / `controls_hint` from their current `game.json`, in batches of 200. A stored `actions` that fails the strict rules becomes `[]` (logged at `info`), a missing or > 1 MiB file becomes `[]` / `""`. Idempotent and version-guarded; failures are logged and retried at the next start. Until a row is processed it reports `actions: []`, `controlsHint: ""`;
- the periodic trending/`PRAGMA optimize` maintenance task.

`/runtime/engine.js` is served from `ENGINE_DIST`. Build the engine first with `npm run build:engine` from the repo root. Until you do, that route returns 503 with a message telling you how to fix it.

## Environment

| Var | Default | Notes |
|---|---|---|
| `PORT` | `8080` | |
| `DATABASE_URL` | `sqlite://data/webgame.db?mode=rwc` | |
| `DATA_DIR` | `data` | `games/{id}/v{version}/…`, `thumbnails/`, `avatars/`, `screenshots/` (F005), `banners/` (F028), `post-images/{id}.png` or `.jpg` + `{id}_t.jpg` (F038) |
| `JWT_SECRET` | random per process (logs a warning) | **set in production**. When unset, a random 256-bit secret is generated at every start, so sessions, preview tokens and anonymous play-dedup keys do not survive a restart (everyone has to log in again). There is no fixed fallback secret. Use a long random value, e.g. `openssl rand -hex 32` |
| `ENGINE_DIST` | `../packages/engine/dist` | must contain `engine.js` |
| `WEB_DIST` | unset | if set, serves the SPA: any GET not matched by a backend route falls back to `index.html`, including `/games/{id}` and `/games/{id}/edit` (only `/games/{id}/files/*` is backend-owned under `/games`). F041: matched routes (`/games/{id}`, `/u/{username}` and its sections, `/p/{id}`, `/c/{id}`, `/tags/{tag}`) get link preview tags (Open Graph, Twitter cards) between the `<!-- pf:meta -->` markers; unknown, unpublished and private targets, and an `index.html` without the markers, get the file unchanged |
| `CORS_ORIGINS` | `http://localhost:5173,http://localhost:1420,http://tauri.localhost,tauri://localhost` | applies to `/api/*` only; hosting routes use `*` |
| `PUBLIC_ORIGIN` | unset (logs a warning) | e.g. `https://arcade.example.com`; **recommended in production**. When set, `/play` uses it as `{ORIGIN}` (import URLs and CSP) and ignores `Host`/`X-Forwarded-Proto`. Must be `http(s)://host[:port]` with no path, query, fragment or user info; one trailing slash is stripped. An invalid value stops the server at startup with an error. Also used for absolute URLs and images in link previews (none when unset; previews never use `Host`) |
| `ADMIN_USERNAMES` | unset | comma list, case-insensitive. Applied at startup (listed users become `admin`, everyone else `user`) and on register. **A listed username that is not registered yet becomes admin for whoever registers it first**: register the admin accounts before listing them, and list only existing accounts |
| `RATE_LIMIT` | on | `off` / `0` / `false` disables the in-memory token buckets (tests run with it off) |
| `TRUST_PROXY` | off | number of trusted reverse-proxy hops in front of the server (`true` = 1, `off`/`0` = none; other values stop startup with an error). With `n` hops the client IP for rate limiting is the `n`-th `X-Forwarded-For` entry counted from the right (entries further left are client-controlled and ignored); if the header has fewer than `n` entries the connection address is used. `X-Real-IP` is used only when there is no `X-Forwarded-For`. Leave off unless every request passes through a proxy that appends to `X-Forwarded-For`, otherwise clients can spoof it |
| `TRENDING_TTL_SECS` | `600` | non-negative integer (anything else stops startup with an error). The trending snapshot (`sort=trending`, `/related`) is refreshed at startup and then by a background task every TTL seconds, which also runs `PRAGMA optimize`; requests only read the snapshot. A failed refresh keeps the old snapshot and is retried after `min(TTL, 60s)`. `0` disables the background task: every `sort=trending` / `/related` read refreshes inline first (skipped for 60 s after a failure). Meant for tests and development |
| `CREATORS_TTL_SECS` | `60` | F032 / reviews 12-14: non-negative integer (anything else stops startup). Three snapshots use it: the creators snapshot behind `GET /api/creators` and `GET /api/creators/spotlight`, the explore-collections snapshot (eligible ids in list order) behind `GET /api/collections`, and (review 14) the tags snapshot (every tag of a published game with its count) behind `GET /api/tags`, the tags index (`GET /api/search/tags` without `q`) and the `GET /api/search` tags count for a bare `#`. All are built at startup and then refreshed every TTL seconds by one background task; requests only read them (plus a live `isFollowing`, the spotlight's games, and the collection rows re-checked by id). A failed refresh keeps the old snapshot and retries after `min(TTL, 60s)`. If a snapshot was never built (failed startup build), a read tries one inline build outside the 60 s backoff and otherwise answers 503 `unavailable` with `Retry-After`. The spotlight pick is remembered per UTC day in memory, so a restart may pick again. An admin `clearProfile` patches the creators snapshot at once. `0` rebuilds inline on every read (tests and development; concurrent reads queue, so don't use it in production) |
| `NOTIFICATION_POLL_SECS` | `60` | F007: integer 15-600 (anything else stops startup with an error), returned as `pollAfterSecs` by `GET /api/notifications/unread-count`. Notification pruning (API.md § F007 retention) runs at most hourly inside the `TRENDING_TTL_SECS` maintenance task, so it does not run when that is `0` |
| `SEARCH_CONCURRENCY` | `3` | Review 14: integer from 1 to 7, one less than the pool's 8 connections (anything else stops startup with an error). At most this many search requests (`/api/search`, `/api/search/people`, `/api/search/collections`, a filtered `/api/search/tags`, `GET /api/games` with a non-empty `q`, and `GET /api/tags/{tag}/collections`) run their statements at once. Review 15: each client key (`user:{id}` and/or `ip:{bucket}`) may have at most 2 searches in flight, and the default of 3 is one more than that, so a single client can never hold every slot (keep it at 3 or more). A search over its key's cap or without a free slot waits up to 250 ms in arrival order, then gets 503 `unavailable` with `Retry-After: 1`; each charged `Limit::Search` bucket gets its token back at most once per second. A search keeps its slot until its statements finish, even if the client disconnects. The rest of the pool always stays free for ordinary pages |
| `RUST_LOG` | `info,webgame_server=debug,tower_http=info` | |

## Docker

The repo-root `Dockerfile` builds the engine, UI and web app (node 24), the backend (release), and a slim non-root runtime image that serves everything from one process on port 8080 (`WEB_DIST=/app/web`, `ENGINE_DIST=/app/engine`, data and SQLite in the `/data` volume).

```sh
# from the repo root
JWT_SECRET=$(openssl rand -hex 32) PUBLIC_ORIGIN=http://localhost:8080 docker compose up --build
# or without compose
docker build -t webgame-app .
docker run -p 8080:8080 -e JWT_SECRET=... -e PUBLIC_ORIGIN=https://arcade.example.com -v webgame-data:/data webgame-app
```

`docker-compose.yml` requires `JWT_SECRET` and passes through `PUBLIC_ORIGIN`, `ADMIN_USERNAMES`, `TRUST_PROXY` and `RATE_LIMIT`. CI (`.github/workflows/ci.yml`) runs the node build + engine/ui tests, backend fmt/clippy/test, a Docker image build (no push), and a Windows desktop `cargo build`.

## Seed demo data

```sh
cargo run -- seed path/to/game1.zip path/to/game2.zip
cargo run -- seed --dir ../examples/dist          # every *.zip in a folder
```

This creates the user `demo` / `demo12345` (if it doesn't already exist) and uploads each bundle as a published game tagged `demo`. Invalid bundles are skipped and a warning is printed.

## Test & lint

```sh
cargo test
cargo clippy --all-targets -- -D warnings
cargo fmt --check
```

`tests/api.rs` covers v1, `tests/v2.rs` the v2 additions (favorites, achievements, saves, stats, reports/admin, rate limits, `/play/studio`).

The integration tests in `tests/` drive `webgame_server::app(state)` with `tower::ServiceExt::oneshot`. Each test gets its own temporary SQLite DB and data dir, and builds its zip bundles in code.

## Layout

```
src/main.rs        CLI: serve | seed | healthcheck
src/lib.rs         AppState, app(state) -> Router
src/config.rs      env config
src/db.rs          pool + migrations
src/error.rs       AppError -> {error:{code,message}}
src/extract.rs     Json/Query/Path/Multipart wrappers mapping rejections to AppError
src/auth.rs        argon2, JWT, AuthUser / MaybeAuthUser extractors
src/models.rs      camelCase DTOs + row mapping
src/bundle.rs      zip validation & extraction
src/storage.rs     data dir layout, image sniffing
src/seed.rs        demo seeding
src/ratelimit.rs   token buckets, play dedupe, client IP extractor
src/locks.rs       per-game bundle-replace claims
src/routes/        auth, users, games, comments, scores, tags, play, files,
                   favorites, achievements, saves, controls, stats, reports (+ admin),
                   posts, history (F043), ...
```

## Behaviour notes

- **Bundles**: the upload must be at most 50MB compressed and 200MB uncompressed, with at most 2000 files. Absolute paths, `..`, symlinks and encrypted entries are rejected, as are extensions outside the allowlist. A single top-level folder is stripped. `__MACOSX/`, `.DS_Store` and `Thumbs.db` are ignored. Each upload is extracted to a unique staging dir, then moved to `v{n}`. The previous version dir is deleted only after the DB update succeeds (see R1 below).
- **Sorting**: `top` orders by `(rating_sum + 3·2) / (rating_count + 2)` (a Bayesian average with prior 3.0 and weight 2), then by rating count, then by newest.
- **Search**: `q` matches with a case-insensitive `LIKE` on title, description and tags. `%`, `_` and `\` in the query are escaped. F033 (`src/routes/search.rs`) adds `GET /api/search?q=` (counts per type, each capped at 1000), `GET /api/search/people`, `GET /api/search/collections` and `GET /api/search/tags` (the tags index when `q` is empty), all public and sharing `Limit::Search`, plus `sort=relevance` on `GET /api/games`. People are ranked by `users.followers_count`, kept by triggers (`0028_f033.sql`). Joins whose order matters are `CROSS JOIN`s so plans stay put once SQLite has statistics; `tests/f033.rs` checks the plans and has an ignored cost test (`cargo test --test f033 -- --ignored --nocapture search_cost`).
- **Play history and posts about a game or collection (F043 + F044)**: `src/routes/history.rs` and `src/routes/posts.rs`, migration `0029_f043.sql`. Endpoints:
  - `GET 🔒 /api/users/me/history?page=&perPage=` (default 24, max 48): the caller's played games, `lastPlayedAt` desc, as `Page<PlayHistoryItem>` (`game`, `lastPlayedAt`, `updatedSincePlayed`). Games unpublished by someone else are hidden but kept.
  - `DELETE 🔒 /api/users/me/history/{gameId}`: 204, also for unknown ids.
  - `DELETE 🔒 /api/users/me/history`: 204, clears the list. Plays, stats, scores, achievements and saves are never touched.
  - `GET /api/games/{id}/posts?page=&perPage=` (default 20, max 50): posts with the game attached, newest first; 404 unless the game is visible to the caller.
  - `GET /api/collections/{id}/posts?page=&perPage=`: the same for a collection (public, owner or admin).

  History is private: only `/api/users/me/history` exposes it. `tests/f043.rs` checks the plans with statistics and has an ignored cost test (`cargo test --release --test f043 -- --ignored --nocapture f043_cost`).
- **Tag pages and pinned posts (F036 + F045)**: `src/routes/tags.rs` and `src/routes/posts.rs`, migration `0031_f036.sql` (`posts.pinned_at` with the unique partial index `idx_posts_author_pinned`, and `idx_collection_games_game_coll (game_id, collection_id)`, which replaces the F008 `idx_collection_games_game`). Endpoints:
  - `GET /api/tags/{tag}/collections?page=&perPage=` (public; default 12, max 48): public collections holding at least one published game with the tag (trimmed and lowercased, exact match), ordered by how many such games they hold, then `updatedAt` desc, then `id` desc, as `Page<CollectionSummary>`. Checks run in order: `page`/`perPage` (400); a blank tag or one over 24 characters is an empty page with no query and no token; then a token from the shared `Limit::Search` bucket (429); then the statements run under a search permit (`SEARCH_CONCURRENCY`; 503 `Search is busy; try again in a moment` with `Retry-After: 1`, and the token is given back). The top tag's list sorts every matching collection (about 265 ms end to end at 30,000 games and 400,000 collection rows in release), so it is bounded like search.
  - `PUT 🔒 /api/posts/{id}/pin`: the author (only; admins get 403) pins the post to their profile, replacing any other pin. Clearing and setting run in one `BEGIN IMMEDIATE` transaction; a post deleted meanwhile gives 404 and keeps the old pin. Shares `Limit::ThreadTools` with the lock endpoints.
  - `DELETE 🔒 /api/posts/{id}/pin`: unpins (idempotent).

  Every `Post` has `pinned`, and `GET /api/users/{username}` has `pinnedPost` (`Post | null`, assembled for the viewer like any post). The profile post list keeps its order. `tests/f036.rs` checks the plans with statistics and has an ignored cost test (`cargo test --release --test f036 -- --ignored --nocapture f036_cost`).
- **Images in posts (F038)**: `src/routes/post_images.rs`, `src/routes/posts.rs` and `process_post_image` in `src/screenshots.rs`, migration `0032_f038.sql` (`post_images` with `idx_post_images_post_pos`, and the partial indexes `idx_post_images_pending` and `idx_post_images_expiry`). Endpoints:
  - `POST 🔒 /api/post-images` (multipart field `image`, PNG/JPEG/WebP up to 2 MB, `Limit::PostImage`): 201 `PostImageUpload` (`id`, `imageUrl`, `thumbUrl`, `width`, `height`, `expiresAt`). The F005 decode rules and image slots apply (503 + `Retry-After: 5` when both are busy). The EXIF orientation is applied, the longer side is scaled down to 2,048 (`imageops::thumbnail`), and the image is re-encoded: PNG stays PNG unless that PNG is over 4 MiB, everything else becomes JPEG q90; the thumbnail is JPEG q80 within 960×960. No metadata survives (no EXIF, so no GPS; no XMP, text chunks or ICC).
  - `DELETE 🔒 /api/post-images/{id}`: the uploader discards one of their pending images (204); anything else is 404 `Image not found`.
  - `POST /api/posts` takes `images: [{ id, alt? }]` (0–4; alt trimmed, at most 400 code points, one line of plain text). With images the body may be empty. Each image is attached in the post's `BEGIN IMMEDIATE` transaction; an unknown, foreign, posted or expired id gives 422 `Image {k} is no longer available; upload it again` and rolls the whole post back (the images stay pending, the 25-per-day cap is unchanged).

  An upload is pending until posted. Pending images expire after 24 hours, each user may have 8 unexpired ones, each upload deletes up to 20 expired ones (anyone's), and the startup sweep deletes the rest plus files in `data/post-images` without a row. Files are served at `/media/post-images/` with the screenshot headers (`public, max-age=3600`, `nosniff`, `CSP: sandbox`). Every `Post` carries `images` (one extra statement per page), deleting a post deletes its image files after the commit, post report rows show the first image, and `/p/{id}` previews use the first image (`summary_large_image`, its alt or the title as `og:image:alt`; an image-only post's description is `{N} shared an image.` / `{N} shared {n} images.`). `tests/f038.rs` checks the plans with statistics and has an ignored cost test (`cargo test --release --test f038 -- --ignored --nocapture f038_cost`).
- **Blocks (F042a)**: `src/blocks.rs` (statements, `ensure_can_interact`, the block transaction) and `src/routes/blocks.rs`, migration `0033_f042.sql` (one table, `user_blocks`, with `idx_user_blocks_blocker_created` and `idx_user_blocks_blocked`). Endpoints: `PUT`/`DELETE 🔒 /api/users/{username}/block` (`Limit::Block`; 404, then 422 for yourself; at most 1,000 blocks), `GET 🔒 /api/users/me/blocks` (newest first, 20 per page, 1–100) and `GET 🔒 /api/users/me/blocks/ids`.
  - Blocks are private: every statement reads only the caller's own blocks, nothing lists who blocked a user (there is no admin view), and block pairs are never logged.
  - A block removes the follows both ways, retracts the blocker's unread `follow` notification and deletes every event of the blocked user in the blocker's inbox, in one `BEGIN IMMEDIATE` transaction. The follow insert is guarded in the same statement, so no follow can exist while a block does.
  - While a block exists either way, nine write endpoints answer 403 `You can't interact with this user` (after their own 401/404/429 checks), and `notifications::try_notify` writes nothing. Moderation, reports, unfollow and un-heart are never refused.
  - The blocker's feed (favorited-games branch), feed suggestions (both ways), people search and its count, Explore creators (skipped per request over the unchanged snapshot, with a matching `total`) and the spotlight leave the blocked user out. Thread and list reads are unchanged; clients collapse them.
  - `tests/f042.rs` checks the plans with statistics and has an ignored cost test (`cargo test --release --test f042 -- --ignored --nocapture f042_cost`).
- **Mentions (F046)**: `src/mentions.rs` (the grammar `parse`, the statements, `store`, the read batches and `notify`) and `src/routes/mentions.rs` (`GET 🔒 /api/mention-suggestions`), migration `0034_f046.sql` (three tables, `post_mentions`, `post_reply_mentions` and `comment_mentions`, plus `notification_settings.mentions`).
  - `@name` tokens in post, post reply and comment bodies are resolved **at write time**, inside the item's `BEGIN IMMEDIATE` transaction: the first 5 distinct names (an unknown name still uses a slot) are matched case-insensitively against `username_lower` and stored with their position. Rows change only when the item's body is edited (F053, below); they cascade with the item and with the mentioned user. A later account reusing a name is not linked to old items until an edit re-resolves them. There is **no backfill**: items written before F046 have `mentions: []`.
  - Every `Post`, `PostReply` and `Comment` carries `mentions: UserRef[]` (one batched statement per response).
  - `mention` notifications (setting `mentions`) are written after the commit, best effort: never to the author, never to someone who already gets `postReply`/`comment`/`reply` for the same item, never for comments on unpublished games, and charged to `Limit::MentionNotify`. `try_notify` applies blocks, the setting and (comment mentions) the F018 game and thread mutes; a thread mute also marks the thread's unread mentions read. Deleting the item deletes its notifications through the existing cascades.
  - Suggestions: username prefix only, an exact match first, then people the caller follows, then everyone else (by name), at most 8, without the caller and without blocks either way.
  - `tests/f046.rs` checks the plans with statistics and has an ignored cost test (`cargo test --release --test f046 -- --ignored --nocapture f046_cost`).
- **Search indexes, tag collections snapshot, feed and comments costs (F049 + F050 + F052)**: `src/fts.rs`, `src/tag_collections_snapshot.rs`, migration `0035_f049.sql`. No response changes.
  - Two FTS5 tables with the `trigram case_sensitive 0` tokenizer, `games_fts(title, description, tags)` and `collections_fts(title, description)`, keyed by the base table's `rowid` and kept in sync by eleven triggers (games: insert, title/description update, delete; `game_tags`: insert, update, delete, each rewriting the game's space-joined tags; collections: insert, title/description update, delete).
  - They only narrow the candidates. `GET /api/games?q=`, the `GET /api/search` games and collections counts and `/api/search/collections` drive from them when the trimmed `q` has at least 3 code points and no NUL, and every candidate is re-checked with the unchanged F033 `LIKE` predicate, so results, orders, totals and capped counts are identical. Shorter queries, people search and filtered tag search run today's `LIKE` statements. Every one of these, `GET /api/games?q=` included (review 17 M1), answers 400 `q must be at most 100 characters` for a trimmed `q` over 100 code points, and `fts::eligible` also refuses longer terms.
  - **Startup check**: `AppState::new` compares row counts, rowids, titles and descriptions of both tables with their base tables (`fts::check_and_repair`, about 120 ms at 30,000 games and 40,000 collections) and rebuilds an out-of-sync table in one `BEGIN IMMEDIATE`, with a `warn`. Failures are logged and never stop the server. A `VACUUM` can renumber the rowids, so **don't `VACUUM` without restarting the server**; a restored backup is repaired the same way.
  - **Tag collections snapshot**: for the 16 tags with the most games, the first 480 collection ids of `GET /api/tags/{tag}/collections` and its `total`, built at startup and refreshed every 5th `CREATORS_TTL_SECS` tick (every 300 s by default; with `0` it is never built and every request runs live under the search gate, review 17 L1). Pages it covers take no search permit but still spend the `Limit::Search` token; their rows are re-checked on every request (public, and still holding a published game with the tag, review 17 L2), so hidden or deleted collections and collections whose last matching game was unpublished, untagged or removed drop out at once, while `total`, the order and newly qualifying collections lag by up to one refresh. Other tags and pages past entry 480 run live under the search gate.
  - The feed's followed-actor branches seek `idx_activity_actor_kind_id (actor_id, kind, id DESC)` (it replaces `idx_activity_actor_id`), and the comments page counts from the three comment indexes.
  - File databases open every connection with `PRAGMA mmap_size = 268435456` (`db::MMAP_SIZE`, address space backed by the OS page cache). With only the 2 MiB per-connection page cache, a pool connection that had just run a large sorting statement (a snapshot or trending refresh) stayed about 3× slower on random-access statements, and the pool hands that connection out first: this was the F036 "pool connections are slower" effect.
  - On a full `GET /api/games?q=` FTS page, `total` comes from a `COUNT(*) OVER ()` column of the page statement (the page sorts every match anyway), so the match runs once; the count statement runs only for an empty page past the end.
  - `tests/f049.rs` has the equivalence, sync, repair, snapshot, feed and comment-count tests and the plan test, plus an ignored cost test (`cargo test --release --test f049 -- --ignored --nocapture f049_cost`; `F049_BASELINE=1` prints without asserting).
- **Post mutes, reply hearts and blocked curators (F040 + F042b)**: migration `0036_f040.sql`.
  - **Post mutes**: one table, `post_mutes (user_id, post_id)`, cascading with the user and the post. `PUT`/`DELETE 🔒 /api/notifications/mutes/posts/{postId}` (`Limit::Notifications`; `PUT` 404s an unknown post, `DELETE` never does) answer `MuteState`. Muting marks the caller's unread notifications about the post read (`idx_notifications_post`); while muted, `try_notify` writes nothing about the post for the caller (`postHeart`, `postReply`, `postReplyHeart`, post and reply mentions), and re-hearts restore nothing. The **cap is shared**: visible game and thread mutes plus post mutes, at most 500 together (`notifications::MUTE_CAP_MESSAGE`, the same 422 on all three `PUT`s). `GET /api/notifications/mutes` merges post rows (`target: "post"`, `post`, an 80-code-point excerpt, `path: /p/{id}`) into the game and thread rows, newest first, game and thread rows first on equal times. `GET /api/posts/{id}` carries `notificationsMuted` (only there).
  - **Reply hearts**: `post_reply_hearts` with `post_replies.hearts` kept by two triggers. `PUT`/`DELETE 🔒 /api/post-replies/{id}/heart` (404, then `Limit::Heart`, then 422 for your own reply, then 403 on a block either way with the reply's author; `DELETE` is never refused); `PostReply` gains `hearts` and `myHeart` (one batch per page). The `postReplyHeart` notification (setting `postHearts`) groups per reply, like `postHeart`.
  - **Blocked curators**: the explore snapshot keeps each collection's owner, so a signed-in viewer's pages skip blocked owners' collections with a right `total`; the collection search statements (LIKE and FTS, page, total and capped count) add a `NOT EXISTS` block probe on `user_blocks`. Tag and game shelves are unchanged (the client collapses them).
  - Follow lists (`/api/users/{username}/followers` and `/following`) carry `isFollowing` for the viewer (one batch per page; false anonymously and on your own row).
  - The filtered tag counts (`GET /api/search` tags and the `/api/search/tags` `total`) now take the distinct tags matching the `LIKE` from the covering `(tag, game_id)` index and keep those with a published game (an `EXISTS` against the published id list, stopping at the first hit). Same numbers as the F033 `GROUP BY` form (a test compares them), which SQLite ran with statistics by walking every published id: `search dragon castle` went from about 60 ms to 34 ms at the f049_cost scale.
  - `tests/f040.rs` has the behaviour tests and the plan test; the ignored cost test lives in `tests/f040/cost.rs` (`cargo test --release --test f040 -- --ignored --nocapture f040_cost`; `F040_BASELINE=1` prints without asserting).
- **Editing posts and replies (F053)**: migration `0037_f053.sql` (`posts.edited_at`, `post_replies.edited_at`, `reports.target_text`). `PATCH 🔒 /api/posts/{id}` (`posts::edit_post`) and `PATCH 🔒 /api/post-replies/{id}` (`post_replies::edit_post_reply`).
  - **Author only, for 24 hours** (`created_at > now − 24 h`, `posts::EDIT_WINDOW_HOURS`; editing doesn't extend it). Admins and a post's author can't edit other people's items (they delete). Reply edits mirror create: 403 on a block either way with the post's author or the `replyTo` user, 422 on a locked post unless the caller is the post's author or an admin. Post edits change the body and the listed images' alt text only (no images, order or attachment changes).
  - Every `Post` and `PostReply` carries `editedAt` (the last edit that changed something, else null) and `canEdit` (computed from the row; no extra query). An edit that changes nothing is a 200 no-op (rolled back, `editedAt` unchanged). `baseEditedAt` is an optimistic check inside the `BEGIN IMMEDIATE` edit transaction: a mismatch (absent = null) is 409 `conflict`, before the no-op check.
  - **Mention diff** (`mentions::restore_for_edit` in the transaction, `mentions::apply_edit` after the commit), only when the body changed: the rows are re-resolved against today's users; added users get a `mention` under the F046 rules with `Dedupe::Group` (at most one per user and item ever; a withdrawn one is restored unread in place); removed users' **unread** one is withdrawn (`notifications::withdraw_pool`), a read one is kept. The F041 preview cache is cleared after every committed change.
  - **Report snapshot**: `post` and `postReply` reports store the whole body at report time in `target_text` (`Report.targetText`; null for other types and older rows); `Report.targetEditedAt` is the target's current `editedAt` (two primary-key `LEFT JOIN`s in the report statement). The admin list picks its page's rowids first and joins only those rows (`reports::admin_reports_page_sql`): its status filter can't use an index, and with the joins before the sort every matching report was probed (41 ms before F053, 84 ms with its joins, about 6 ms now at 50,000 reports).
  - `tests/f053.rs` has the behaviour tests and the plan test; the ignored cost test lives in `tests/f053/cost.rs` (`cargo test --release --test f053 -- --ignored --nocapture f053_cost`; `F053_BASELINE=1` prints without asserting). It reuses the `tests/f040/cost.rs` scale helpers.
- **Tokens**: JWTs carry a `scope` claim. Session tokens (`scope: "session"`, from register/login) are the only ones `AuthUser`/`MaybeAuthUser` accept on `/api`. `POST /api/games/{id}/preview-token` (owner only) mints `{scope: "preview", gid, sub}` valid for 10 minutes. It is accepted **only** by `/play/{id}?token=` for an unpublished game, and only when `gid` matches the id and `sub` is the owner. Session tokens are rejected there, so the owner's real JWT never enters the untrusted iframe. Tokens without a `scope` (from before this change) are rejected, so you have to log in again.
- **Player page**: the origin is `PUBLIC_ORIGIN` when set. Otherwise it comes from `Host` plus `X-Forwarded-Proto` (`http` by default), and a client-controlled `Host` decides which origin the page imports from, so set `PUBLIC_ORIGIN` in production. Behind the web dev server proxy (`Host: localhost:5173`), the player loads the engine and game files through the proxy, which is intended. Values are escaped for a JS string inside `<script>`. The page's CSP includes `sandbox allow-scripts allow-pointer-lock`, so game code keeps an opaque origin even if someone opens the page top-level.
- **Game files**: served with `Cache-Control: no-cache`, `nosniff` and `Content-Security-Policy: sandbox`. Files are also served for unpublished games, because the owner-preview iframe has no credentials to send.

## v2 notes

- **Roles**: `User.role` is `"user"` or `"admin"`, driven only by `ADMIN_USERNAMES`. `/api/admin/*` returns 401 without a token and 403 for non-admins.
- **Achievements**: definitions come from `achievements` in game.json (max 50; id `^[a-z0-9_-]{1,32}$`, unique; name 1-60 chars after trimming; description up to 200 and optional; icon optional, must be a png/jpg/jpeg/webp/gif/svg path that exists in the bundle). They're stored per game and synced on every upload. On a bundle replace, unlocks of ids that still exist are kept and unlocks of removed ids are deleted. `iconUrl` is `/games/{id}/files/{icon}` (percent-encoded).
- **User achievements** (`GET /api/users/{username}/achievements`) list unlocks on published games only, plus games the viewer owns.
- **Control bindings (F016)**: `GET`/`PUT 🔒 /api/games/{id}/controls` (`src/routes/controls.rs`, table `control_bindings` from `0020_f016.sql`) store one `ControlBindings` (`{keys, gamepad}`) per user per game. Visibility follows the cloud-save rule (unpublished → 404 unless owner). `PUT` validates strictly against the F009 tables in `src/bundle.rs` (first violation → 422 naming the path, e.g. `bindings.gamepad.jump[0] "Home" can't be bound`), then normalises against the game's current actions (undeclared ids and entries equal to the defaults dropped, manifest order) before storing; `GET` re-applies the normalisation, so a bundle replace filters stale entries without rewriting rows. An empty result is still a row (`{"keys":{},"gamepad":{}}`). Bodies over 16 KiB → 413. Rows cascade on game and user deletion. `tests/f016.rs` covers it.
- **Saves**: `data` must be a JSON object (anything else → 422). The size limit (256KB) applies to its compact serialization (→ 413). Key order is not preserved.
- **Plays/stats**: each `POST /play` also inserts a `play_events` row (UTC day, user id when authed). F043: a signed-in play also updates the caller's private play history (`play_history`), even when the play is deduplicated; the write is best effort and never changes the play response. `daily` always has 30 entries ending today (UTC), oldest first, zero-filled. Totals `plays` use the game counters, which include plays from before v2.
- **Reports**: `targetPreview` is captured when the report is created, so it survives deletion of the target. Resolving an already-resolved report → 409. `unpublish` on a comment report → 422. Resolving applies the action, then resolves every open report on the same target with the same resolution. Acting on a target that's already gone is a no-op.
- **Rate limits**: in-memory token buckets (`src/ratelimit.rs`), keyed `user:{id}` (signed-in endpoints) or `ip:{addr}` (login/register, and anonymous callers of the public reads). Every attempt counts, including failed ones. Over the limit → `429 rate_limited` with `Retry-After` (seconds until one token is available). All of them follow `RATE_LIMIT`.

  | Bucket | Endpoints | Quota | Key |
  |---|---|---|---|
  | Auth | `POST /api/auth/login`, `/register` | 10/min | IP |
  | Upload | `POST /api/games`, `PUT /api/games/{id}/bundle` | 20/hour | user |
  | Comment | `POST …/comments` | 30 per 10 min | user |
  | Report | `POST /api/reports` | 10/hour | user |
  | Score | `POST …/scores` | 60/min | user |
  | Save | `PUT …/save` | 60/min | user |
  | Controls | `PUT …/controls` (F016; `GET` is not limited) | 60/min | user |
  | Leaderboard | `GET …/leaderboard` | 120/min | user, else IP |
  | ScoreList | `GET …/scores` (own bucket) | 120/min | user, else IP |
  | Play | `POST …/play` | 30/min | user, else IP |
  | Follow | `PUT`/`DELETE /api/users/{username}/follow` (shared) | 60 per 10 min | user |
  | Feed | `GET /api/feed`, `/api/feed/suggestions` (shared) | 60/min | user |
  | VersionNotes | `PATCH …/versions/{version}` | 30 per 10 min | user |
  | BundleDownload | `GET …/bundle` | 30/hour | user |
  | Image | `PUT /api/games/{id}/thumbnail`, `PUT /api/users/me/avatar` (shared) | 20/hour | user |
  | Screenshot | `POST /api/games/{id}/screenshots` (own bucket, separate from Image) | 10/hour | user |
  | Search | `GET /api/search`, `/api/search/people`, `/api/search/collections`, `/api/search/tags` (F033), `GET /api/games` with a non-empty `q` (review 14 H1) and `GET /api/tags/{tag}/collections` (F036; snapshot pages too) — all shared | 120/min | user, else IP |
  | PostImage | `POST /api/post-images` (F038; own bucket, separate from Image and Screenshot; refunded on a busy 503 and on 5xx, kept on 4xx) | 30/hour | user |
  | Block | `PUT`/`DELETE /api/users/{username}/block` (F042, shared; charged before the user lookup) | 60 per 10 min | user |
  | Heart | `PUT`/`DELETE /api/posts/{id}/heart` and, since F040, `PUT`/`DELETE /api/post-replies/{id}/heart` (shared; a reply heart is charged after the 404 lookup) | 120 per 10 min | user |
  | MentionSuggest | `GET /api/mention-suggestions` (F046; own bucket, separate from Search; no search gate) | 120/min | user |
  | MentionNotify | `mention` notifications written per author (F046; **never a 429**: when empty, the item is still stored and linked and the remaining mentions aren't notified) | 50/hour | user |
  | PostEdit | `PATCH /api/posts/{id}` and `PATCH /api/post-replies/{id}` (F053, shared; own bucket, separate from Post and PostReply; charged after the 403 author check; a no-op save spends a token) | 30 per 10 min | user |
- **Studio player** (`/play/studio`): same headers/CSP as `/play/{id}`. Errors are posted as `{type:"webgame:error", message, file?, line?, column?}`. Only the first `webgame:studio-load` is accepted; reload the iframe to run again.

## Review-fix notes (REVIEW-2026-11-14-1)

- **Bundle replace (R1)**: replaces are serialised per game by an in-process claim. A replace that finds another one running for the same game, or whose game version changed after the request read it, gets `409 conflict` and leaves the live files alone. The upload is extracted to a unique `.staging-{uuid}` dir and moved to `v{n+1}` only by the claim holder. The old `v{n}` is deleted only after the DB commit. (Single process only. Running several server processes on one `DATA_DIR` is not supported.)
- **Plays (R2)**: `POST /api/games/{id}/play` is rate limited at 30/min per user (when authed) or per IP (anonymous), giving `429 rate_limited` + `Retry-After`. At most one play per (game, viewer) is counted per 10 minutes, where the viewer is `user:{id}` or `ip:{addr}`. A deduplicated call still returns `200 {"plays": <current count>}`, but it neither bumps `games.plays` nor writes a `play_events` row. The dedupe window is in memory, so it resets on restart. The rate limit follows `RATE_LIMIT`. The dedupe always applies.
- **Studio modules (R3)**: `/play/studio` links every JS module reachable from the entry. Relative specifiers (`./`, `../`) in `import … from`, `export … from`, `import "…"` and `import("…")` with string literals are rewritten to blob URLs, dependencies first. Cycles, missing or non-JS targets and paths escaping the project give `webgame:error` with `file` set to the importing file. Load errors map blob URLs back to `file`. Import-like text inside comments, string/template literal text and regex literals is ignored (a small tokenizer masks those first; see N9 below).
- **Shutdown (R5)**: the server drains on Ctrl+C and, on Unix, SIGTERM. Before listening, `serve` deletes `games/*/.staging-*` and game dirs that have no DB row, which an interrupted upload or create leaves behind.
- **Game/runtime files (R6)**: these are streamed, not buffered. Each response has a strong `ETag` (`"v{version}-{size}-{mtimeNs}"` for game files, `"rt-{size}-{mtimeNs}"` for `/runtime`). `If-None-Match` (`*`, lists and `W/` all accepted) gives `304` with the same `ETag`/CSP/`nosniff`/CORS headers. `Cache-Control: no-cache` stays, so clients revalidate on every load.
- **Listing indices (R7)**: migration `0004_perf_indices.sql` adds a trigger-maintained `games.favorites_count` and a generated `games.rating_score`, plus listing indices that end in `id`. `new`, `popular`, `top`, `favorites`, `owner=<name>` and `owner=me` are now index-ordered with no temp B-tree. `tag=` is driven from `game_tags(tag, game_id)` and only sorts that tag's games. The `COUNT(*)` is skipped when the page already shows the total. `q=` was still a `LIKE` scan over the filtered rows (superseded by F049: a `q` of 3 or more code points now drives from `games_fts`).
- **Bundles (R8)**: a path that is both a file and a folder (`x` and `x/y`, case-insensitive) is rejected with `422`.
- **Profile (R12)**: `GET /api/users/{username}?page=&perPage=` (default 24, max 100, `400` on non-integers) returns one page of `games`, newest first, plus `gamesTotal`.
- **Score retention (R12)**: after each submit, that user's scores for the game are pruned. A score is kept if it is in the user's best 20, or if it is less than 8 days old and the best of its UTC day or ISO week. All-time, today's and this week's bests always survive, so every leaderboard window is unchanged.
- **Health (R13)**: `webgame-server healthcheck` GETs `http://127.0.0.1:$PORT/api/health` and exits 0 on `200`. The Docker `HEALTHCHECK` uses it. MSRV is 1.89 (`rust-version`).

## Review-fix notes (REVIEW-2026-11-14-2)

- **Feed (N1)**: `GET /api/feed` is a `UNION` of two index-driven branches (followed creators via `idx_activity_actor_id`, superseded by F052: migration 0035 drops it and the branch seeks `idx_activity_actor_kind_id`; favorited games' publish/update events via `idx_favorites_user_game` + `idx_activity_game_kind`), each `ORDER BY id DESC LIMIT n+1` with all filters inside, then merged. `CROSS JOIN` / `INDEXED BY` pin the plan, so it never depends on statistics; `tests/review2.rs` asserts it. `PRAGMA optimize=0x10002` runs after migrations, and `PRAGMA optimize` on the trending cadence.
- **Leaderboards (N2)**: migration `0008_review2.sql` adds `score_bests` (one row per game, period `all`/`day`/`week`, period start and user), kept in sync by triggers on `scores` insert/delete and on `games.score_order` changes, and backfilled from the retained scores. Boards are `LIMIT n` index walks; ranks and totals are index counts. Results are identical to the old window-function query. `GET …/scores` is rate limited (ScoreList, 120/min).
- **Trending (N3)**: refreshed off the request path (see `TRENDING_TTL_SECS`). The `viewer_key` purge runs in its own short transaction through the partial index `idx_play_events_viewer_key_day`, so it only touches rows that still hold a key.
- **Images (N5)**: thumbnail and avatar uploads share the Image bucket (20/hour per user).
- **Screenshots (F005)**: `GET/POST /api/games/{id}/screenshots`, `DELETE /api/screenshots/{id}`. Uploads are decoded and re-encoded (`src/screenshots.rs`, `image` crate, png/jpeg/webp only): PNG stays PNG, JPEG/WebP become JPEG q90, alpha is flattened on black, no metadata is kept, plus a JPEG q80 thumbnail that fits 480×480. At most 2 decodes run at once (`503` + `Retry-After: 5`), 20 screenshots per user per game. Files live in `data/screenshots/{id}.{png|jpg}` + `{id}_t.jpg`, served at `/media/screenshots/` with `Cache-Control: public, max-age=3600` (no `immutable`, so a moderation delete reaches caches within an hour; 404s are `no-store`), `nosniff` and `CSP: sandbox`. Memory: each decode is budgeted at 80 MiB of pixel + decoder buffers, estimated from the header before decoding (16-bit 4096² PNGs, large progressive JPEGs etc. are refused with 422); with 2 slots that is ~160 MiB plus encoded outputs. A 503 (slots busy) or a server-side 5xx failure (decode task, file write, database) refunds the screenshot rate-limit token; a 422 (invalid, undecodable or over-budget image) stays charged. Reports carry `targetImageFullUrl` (the full image) next to `targetImageUrl` (the thumbnail). Migration `0009_f005.sql` rebuilds `reports` to allow `targetType: "screenshot"` (rows and indices preserved). `tests/f005.rs` covers it.
- **Notifications write path (F007, review 4)**: every notification write runs in its own `BEGIN IMMEDIATE` transaction with the dedupe folded into the upsert, so concurrent WAL writers can't make it fail with a stale snapshot. Un-heart / unfollow tombstones the event (`notification_events.retracted_at`); a re-heart / re-follow restores it without bumping `updated_at`, so toggling never re-notifies. `gamePublished` is queued in `notification_fanouts` inside the first-publish transaction and fanned out in the background (`AppState.fan_out`, chunks of 500 followers per transaction, each committing its cursor; retried up to 5 times, resumed at startup and by the maintenance task). A notification is deleted by trigger when its last event goes; pruning reads candidate ids first and deletes them in batches of 500 (per recipient for the 200 cap). Migration `0014_review4.sql`; `tests/review4.rs` covers it.
- **Review 3**: migration `0011_review3.sql` (L4): a `leaderboard.order` change only marks the game in `score_bests_stale`; boards of a stale game are computed from `scores` (`src/bests.rs` fallback) until a background rebuild (batches of 250 users, one short transaction each; restarted if the order flips again) clears the mark. The rebuild runs after the replace commits, at startup and on each maintenance tick. M2: the rate limiter takes an injectable `Clock` (`AppState::with_clock`); tests use a frozen `ManualClock` and advance it explicitly.
- **Studio linker (N9)**: see R3 above. A commented-out import of a missing file no longer fails the preview.
- **Bundle replace (N10)**: `published` is read inside the replace transaction (`UPDATE … RETURNING published`), so an unpublish that lands while an upload is in flight neither sets `last_updated_at` nor writes `gameUpdated`.
