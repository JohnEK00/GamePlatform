# Roadmap

Owned by the `product-planner` agent. Items are listed in priority order (highest first). Sizes: S (one specialist, under a day), M (several specialists, one round). Anything L gets split before it's specced.
Status values: `proposed`, `specced` (spec in `docs/features/`), `in progress`, `shipped`, `retired` (merged into another item or dropped; kept for history).

**Direction (2026-11-17, set by the user):** new work should improve the **platform itself**: more pages, UI improvements, public profile pages, and letting people post. Platform items (profiles, posts, home and discovery, navigation and search, new pages) come first. Engine-only and notification-plumbing items (F025, F026) move to the bottom. Creation tools (F011, F014) and the desktop library (F010) sit in between.

**Interjected (2026-12-22, set by the user): F060 online multiplayer** ([spec](features/F060-online-multiplayer.md)): an engine + platform relay for online co-op and PvP, plus two example games (Volt Arena, Lantern Link). It takes migration `0041`, so F054 moves to **`0042_f054.sql`** and the next free number becomes `0043`.

**Cycle plan (2026-12-23, ninth round):** F061 + F063 shipped (`f413051`). The next round is **F064** (explore posts) as one M round ([spec](features/F064-explore-posts.md)). It covers backend, frontend and desktop: a menu item plus tests. It has one migration, **`0049_f064.sql`**, which adds one index (`0041` is reserved by F060, `0042`–`0048` are taken). The next free number becomes `0050`.
- **Why now:** the standing direction is more pages, UI, profiles and posts.
  - Fifteen rounds built posts (F030–F059), but a post still reaches only followers, tag followers, and people already on a profile, game, collection or tag page.
  - Signed-out visitors and new accounts (an empty feed) never see the conversation, and the home page shows only games.
  - A public `/posts` page (Popular this week, and Latest) and a `Popular posts` home section put every earlier posts feature in front of everyone.
- **Why F064 beats the queued candidates (a new item, proposed and specced in one step):**
  - **F027** (featured screenshots, S) is game-page curation for creators: useful, but it reaches fewer people. It's next.
  - **F026** (record beaten notifications, S) is notification plumbing, the bottom of the direction.
  - **The legacy id forms cleanup** is too early. The F062 and F063 legacy forms shipped today, so it now has a start condition (see its entry).
  - Splitting F064 into two S items would ship half a feature, because the page, the home section and the nav all need the same endpoint and list.
- **Why it's safe while F060 is in flight:** it touches none of `routes/games.rs`, `src/net/`, the player or examples. Shared files are `src/lib.rs` (one `AppState` field) and `src/routes/mod.rs` (one route line), so expect at most a trivial rebase.
- **Decisions:**
  - **One endpoint:** `GET /api/posts?sort=popular|latest&cursor=&limit=` → `{ items, nextCursor }` (the F054 shape). It's public, with no rate limit and no `total`.
  - **Latest:** every post by `(createdAt desc, id desc)`, the F054 keyset cursor, over a new covering `idx_posts_created (created_at DESC, id DESC, author_id)`.
  - **Popular:**
    - score `hearts + replyCount ≥ 1`, over posts from the last 7 days;
    - at most 2 posts per author and 100 in total;
    - a snapshot on the creators refresh loop (`CREATORS_TTL_SECS`), with live post fields;
    - an offset cursor (1–100);
    - 503 when it has never been built.
  - **Blocks:** both lists filter both directions for signed-in viewers (the F059 rule for strangers' posts). Other post lists still collapse on the client.
  - **UI:**
    - `/posts` with `Popular` / `Latest` tabs (the `/creators` markup), `Write a post` when signed in, `Show more posts`, and three empty states;
    - a `Popular posts` home section (3 posts, hidden when empty or on error) after the creator spotlight;
    - `Posts` in the header (between Creators and Feed), the menu sheet, the footer and desktop View;
    - the `TagPosts` list logic extracted into a shared hook, with its tests unedited.
  - **Query costs:** plan tests (pinned indexes, no sort on Latest) and absolute budgets: Latest ≤ 15 ms (limit 20), a blocked-heavy viewer ≤ 20 ms, Popular ≤ 15 ms, the snapshot build ≤ 80 ms for 50,000 posts in the window (≤ 400 ms for 300,000), and the post create row unchanged (≤ 15 ms, no slower).
- **Next after this cycle:** **F027** (featured screenshots, S), then **F065** (search posts, S/M) and **F026** ("your record was beaten" notifications, S). The **legacy id forms cleanup** (S) starts once its condition holds (not before 2027-01-06), and it can join any round.

**Earlier plan (2026-12-23, eighth round; shipped `f413051`):** F059 shipped (`9124357`), and the feed cost round followed (`9ecfef2`). The next round is **F061 + F063** (staff pick notifications, and opaque feed ids) as one M round: two S items with one spec ([spec](features/F061-staff-pick-notifications-and-opaque-feed-ids.md)). It has backend, frontend and a desktop verification test, and one migration, **`0047_f061_f063.sql`** (`0041` is reserved by F060, `0042`–`0046` are taken). `0048_tag_activity_kind.sql` is taken by the review 20 M1 fix (the feed's Games tab with followed tags, [ARCHITECTURE § Feed cost round](ARCHITECTURE.md#feed-cost-round)). The next free number becomes `0049`.
- **Why now:**
  - F061 is the creator-facing half of F047: the platform promotes someone's game, and today they never find out.
  - F063 closes the last known global rowid in an API response (the F062 class of leak). The feed cost round left a lot of room (feed about 7 of 15 ms, 50-tag feed about 15 of 32 ms), and the chosen design doesn't touch the feed statements at all.
- **Why this pair, and why not F061 + F027:** each item is S, and they share only the migration file. F027 brings a new surface with its own design work, and would leave the leak open another round.
- **Why it's safe while F060 is in flight:** Part A is in `routes/home.rs`, `notifications.rs` and `routes/notifications.rs`; Part B is in `routes/feed.rs` and a new `feed_ids.rs`. Neither touches `routes/games.rs`, `src/net/`, the player or examples, and `routes/mod.rs` is unchanged.
- **Decisions:**
  - **F063, a keyed encoding instead of a stored random id (changed from the pitch and the F059 note):**
    - `FeedItem.id` and `nextCursor` are a deterministic, authenticated encryption of the event rowid: 40 lowercase hex characters, SIV-style, using HMAC-SHA256 under a key derived from `JWT_SECRET`. The server decrypts the cursor back to the rowid.
    - So `FEED_SQL`, `feed_tags_sql` and `merge_feed_rows` stay byte-identical, the plan tests pass unedited, and nothing is stored or written per event.
    - A stored random `public_id` (the F062 approach) would put a random unique-index insert on every event write, including the coalescing re-inserts on score submission (F062's fan-out got about 4× slower from exactly this). It would also leave cursors dangling when coalescing deletes their row, and it would change both feed statements.
    - The cost accepted: rotating `JWT_SECRET` rotates feed ids (sessions already reset then).
  - **F063, cursor:** still the per-viewer event-id keyset, not `(createdAt, id)` through `src/cursor.rs`, because the feed is ordered by event id.
  - **F063, legacy cursors:** decimal cursors are accepted, clamped to the highest event id issued before the migration (`feed_legacy_cursor`). Without the clamp they would be an oracle for any item's rowid. A bad cursor gets 400 `cursor is invalid`.
  - **F061, no actor stored:** `homePicked` is the first platform kind. Its event's actor is the recipient, so blocks, block purges and the admin's account deletion can't reveal or remove anything, and `pickedBy` stays admin-only. `actors: []`.
  - **F061, rules:** newly added ids only, once per game (group dedupe), withdrawn while unread when removed, restored on a re-pick. A `homePicks` setting, and F018 game mutes apply. An admin picking their own game isn't notified. Path `/`.
  - **F061, UI:** `{title} is a staff pick on the home page`, the game thumbnail in the avatar slot, a `★` kind icon, no Mute action, and the settings switch after `collections`. The Home picks page says creators are notified.
  - **Query costs:** the five feed cost rows keep their absolute budgets, plus a "no slower" rule (+1 ms or +15%) against `main` with the review 20 M1 fix. The encoder has its own budgets.
- **Next after this cycle:** **F027** (featured screenshots, S), then a **legacy-forms cleanup** (S: remove the F062 and F063 legacy branches) and **F026** ("your record was beaten" notifications, S).

**Earlier plan (2026-12-23, seventh round; shipped `9124357`, feed cost round `9ecfef2`):** F058 + F062 shipped (`bc39e71`). The next round is **F059** (follow tags) as one M round ([spec](features/F059-follow-tags.md)): backend, frontend and a desktop verification test, with one migration, **`0045_f059.sql`** (`0041` is reserved by F060, `0042` is F054's, `0043` F047's, `0044` F062's). The next free number becomes `0046`.
- **Why now:**
  - The standing direction is posts and pages. F054 and F058 made tag pages a place to read and join a genre's conversation, but you still have to remember to visit them.
  - Following a tag brings its new posts and games to the feed. Players get a feed about genres, not only people, and creators reach players who never followed them.
- **Why it's safe while F060 is in flight:** it touches none of F060's areas (`routes/games.rs`, `src/net/`, the player, examples).
  - The `gamePublished` hook lives in `src/activity.rs`, which `routes/games.rs` already calls.
  - Game tag edits are handled at read time.
  - `routes/mod.rs` gains three routes, which may need a trivial rebase.
- **F063 stays out (decided):** opaque feed ids would change the keyset of every `FEED_SQL` branch (four then; two since the feed cost round: the merged follows branch and the favorites branch), the statement this round keeps byte-identical to protect the feed budget (about 47 of 60 ms then; 7 of 15 ms since the feed cost round). Together the round would be L. F059 keeps the event id as the one keyset, shared by both feed statements, so F063 changes a single encoding point later.
- **Decisions:**
  - **Sources:** new posts whose `post_tags` include a followed tag (edits included, at the post's original position), and `gamePublished` events of games that carried the tag at first publish and still carry it. No updates, scores, screenshots, collections or replies.
  - **Filters:** not your own; no block in either direction; the game is published now; the `kinds` filter applies.
  - **Followable tags:** valid #tag names only (the F054 grammar), whether in use or not. Game-only tags like `tower defense` show no Follow button.
  - **Cap 50 (the pitch said 100):** the feed reads up to `limit + 1` rows per followed tag, so the cap bounds the added cost.
  - **No `kinds=tags` (changed from the pitch):** `kinds` stays item kinds. Tag items show in Everything, Posts and New games, and unfollowing is the off switch.
  - **Reason:** `FeedItem.reason` gains `"tag"`, with `FeedItem.tag`. The precedence is following > favorite > tag, and an item is listed once. Old clients show tag items like followed ones, with no label.
  - **Storage:** `followed_tags`, and `tag_activity` (event id × tag, covering index `(tag, activity_id DESC, kind, actor_id, game_id)`), written by the activity writers and the F054 edit and backfill paths. The migration backfills.
  - **Feed read:** `FEED_SQL` is untouched. A second statement, with one `LIMIT`ed arm per followed tag (bucketed to 1/2/4/8/16/32/50 arms), runs only for viewers who follow tags and is merged in Rust by event id. That keeps paging exact.
  - **UI:** `Follow` / `Following` on tag page headers (the `FollowButton` look; signed out → login). Settings → `Followed tags` with `Unfollow`. `From #{tag}` on feed items. Feed texts mention tags. The round also closes DESIGN gap G14 (Feed `Load more` uses `aria-disabled` while busy).
  - **Query costs:** plan tests (pinned indexes, no arm sorts) and absolute budgets: the existing `feed limit 50` row stays ≤ 60 ms; mia with 50 tags ≤ 75 ms; the tag statement ≤ 12 ms; a blocked-heavy tag ≤ 25 ms; the backfill replay ≤ 15 s.
- **Next after this cycle:** **F061** (staff pick notifications, S), then **F063** (opaque feed ids, S) and **F027** (featured screenshots, S).

**Earlier plan (2026-12-23, sixth round; shipped `bc39e71`):** F051 + F047 shipped (`db234b9`, review 19 fixes in `797e78a`). The next round is **F058 + F062** (post with a tag, and opaque notification ids) as one M round: two S items with one spec ([spec](features/F058-post-with-a-tag-and-opaque-notification-ids.md)). It has backend (Part B only), frontend and a desktop verification test, and one migration, **`0044_f062.sql`** (`0041` is F060's, `0042` F054's, `0043` F047's). The next free number becomes `0045`.
- **Why now:**
  - The standing direction is posts and pages. F054 made tag pages list posts, but joining a tag's conversation still means finding your composer and typing the tag. F058 makes it one click from the tag page.
  - F062 is the last global-sequence leak review 18 found in an API response. Users can read site-wide notification volume from the gaps between their own notification ids.
- **Why this pair while F060 is in flight:** neither touches F060's areas (`routes/games.rs`, `src/net/`, the player, examples).
  - Part A is frontend only: `TagPosts`, the composer, `posts.ts`.
  - Part B is `notifications.rs`, `routes/notifications.rs` and a migration.
  - F059 (follow tags, M) rewrites the feed statement and is better done on its own.
- **Decisions:**
  - **F058, `?tag=` instead of `?text=` (changed from the pitch):** a link can prefill only one valid #tag, never free text, so a crafted link can't put words in someone's composer.
  - **F058, prefill rules:**
    - an empty field gets `#{tag} `;
    - a draft or typed text gets the tag appended;
    - nothing changes when the tag is already there, when there are already 5 tags, or when the post would go over 500 code points;
    - the parameter is removed after use, and the prefill alone writes no draft.
  - **F058, the link:** `Post with #{tag}` (ghost `--sm`, `✎`) in the Posts section head, signed in only. It's a section action, so the F056 per-item menu rule doesn't apply. The signed-in empty text becomes `No posts with #{tag} yet.` The round also closes DESIGN gap G15 (the tag sections' `.7` / `progress` overrides).
  - **F062, a stored random id, not a keyed permutation:** `notifications.public_id` holds 24 lowercase hex characters, unique and set by the inserts, with a backstop trigger. The page index keeps its name and ends in `public_id DESC`, so the order and the keyset still match one index. There's no server secret to manage or rotate.
  - **F062, no client break:**
    - `Notification.id` stays a string;
    - every shipped client already treats it as opaque (web and desktop, the same `@webgame/ui`);
    - no client persists notification ids;
    - the legacy decimal forms (mark-read ids and cursors) stay accepted for sessions that span the deploy, and a later round removes them.
  - **F062, query costs:** plan and cost tests with absolute budgets, including a 1,000,000-row migration replay (20 s).
- **Next after this cycle:** **F059** (follow tags, M), then **F061** (staff pick notifications, S) and **F063** (opaque feed ids, S).

**Earlier plan (2026-12-23, fifth round; shipped):** F054 shipped. The next round is **F051 + F047** (share a screenshot as a post, and curated home picks) as one M round: two S items with one spec ([spec](features/F051-screenshot-posts-and-home-picks.md)), backend, frontend and a desktop verification test, and one migration, **`0043_f047.sql`** (`0041` is F060's, `0042` F054's; the next free number becomes `0044`).
- **Why now:** the standing direction is posts, pages and UI. F051 turns the F005 📷 button into a way to post to followers (today it's download, then upload), and F047 gives the platform a voice on the first screen every visitor sees. Both were queued as the next round after F054.
- **Why this pair while F060 is in flight:** neither touches F060's areas (`routes/games.rs`, `src/net/`, the player, examples). Part A lives in `routes/post_images.rs` and the composer; Part B in a new `routes/home.rs` and new pages. `GamePage.tsx` gets one line in its sidebar. F059 (follow tags, M) would rewrite the feed statement and is better done on its own.
- **Decisions:**
  - **F051, re-encode instead of copy (changed from the pitch):** stored screenshots are up to 4,096 px with 480 px thumbnails, post images at most 2,048 px with 960 px thumbnails, so the server runs the stored file through `process_post_image` (the F005 slots, `Limit::PostImage`, the F038 refunds, the review-16 eviction). The result is an ordinary pending post image, an independent copy.
  - **F051, who and what:** the author only, for screenshots of published games or their own games (the F015 gallery rule); everything else is one 404 `Screenshot not found`. The caption becomes the default alt. The response's `gameId` (published games only) lets `Share as a post` attach the game.
  - **F051, entry points:** `From screenshots` in the composer (a multi-select picker, not a tab in `Attach`) and `Share as a post` in the screenshot lightbox (author only), through `/u/{me}/posts?screenshot={id}`.
  - **F047, endpoints:** `GET /api/home/featured` (visible picks, then the `sort=top` fill; the same for every viewer) and `GET`/`PUT /api/admin/home-picks` (the F029 messages; an already saved pick may stay while unpublished, so reordering never fails).
  - **F047, UI:** `Staff pick` badges in the Featured block (a 404 falls back to `sort=top`), a `/admin/home-picks` page linked from the Moderation header, and an admin-only `Home page` panel on game pages. No notification to the creator (proposed as F061).
- **Next after this cycle:** **F058** (post with a tag, S) with the **opaque notification ids** follow-up (S), then **F059** (follow tags, M).

**Earlier plan (2026-12-22, fourth round; shipped):** F056, F055 and F057 shipped; review 18's fixes take migration `0040`. The next round is **F054** (#tags in posts) as one M round: backend, frontend and a desktop verification test ([spec](features/F054-hashtags-in-posts.md)), with migration `0042_f054.sql` (renumbered: F060 took `0041`). It can start once the review-18 fixes have merged (both touch `saved_posts.rs`: F054 only moves its post batch statement into `posts::posts_by_ids_sql()`).
- **Why now:** the standing direction is posts and pages. Tag pages (F036) show games and collections but none of the conversation, and posts reach only followers. F054 links the two: `#puzzle` in a post links to `/tags/puzzle`, which lists the posts. No new inline buttons, no new response fields.
- **Decisions:**
  - **Grammar:** the F046 pattern for `#`: ASCII `[A-Za-z0-9_-]`, 2–24 characters with at least one letter (so `#1` and issue numbers stay text), trailing `-`/`_` dropped, lowercased, never in a URL, a run cut short by an accented Latin letter isn't a tag. Every hashtag is a valid F003 game tag. At most 5 per item. Non-ASCII tags are out of scope.
  - **Linking:** any tag, whether or not a game carries it, in **posts and post replies**; computed by the client from the body (no response field). Comments are out.
  - **Storage:** `post_tags` for **posts only**, written in the create and edit transactions (an edit replaces them; the row keeps the post's `createdAt`, so editing never bumps a post). A one-time startup backfill tags older posts.
  - **Tag page:** `Posts with #{tag}` between the games and the collections, newest first, 5 at a time, keyset cursor, no count; blocked authors collapsed (not filtered); hidden for tags that can't be hashtags (`tower defense`).
  - **Suggestions:** game tags from the tags snapshot after `#`, `Limit::TagSuggest`. Feed, search, the tags index and previews are unchanged.
- **Next after this cycle:** **F051** (share a screenshot as a post, S) with **F047** (curated home picks, S), then **F059** (follow tags, M). F058 (post with a tag from the tag page, S) can join any round.

**Earlier plan (2026-12-22, third round; shipped):** F056 (item actions menu) is being implemented. The next round is **F055 + F057** (saved posts, and edit comments) as one M round, with one spec ([spec](features/F055-saved-posts-and-comment-edits.md)) and one migration (`0038_f055_f057.sql`). **It starts after F056 merges**: each item adds one entry to the F056 `⋯` menu, never an inline button.
- **Why now:** the standing direction is platform pages, posts and profiles. F055 adds a new personal page (`/me/saved`) built from existing post cards. F057 closes the last edit gap: comments are where most players talk, and F053 already covers posts and replies. The backend files don't overlap (post saves against comment edits), so one round fits.
- **Decisions:**
  - **F055:**
    - posts only;
    - private: no counts, no notifications, never refused by blocks, and the list isn't filtered (blocked authors collapse);
    - 1,000 saves per user, a keyset cursor with `Load more`, and `Undo` on removal;
    - its own bucket, `Limit::PostSave` (`Limit::Save` is cloud game saves);
    - `Save post` / `Unsave post` in the post menu's You group, after Edit;
    - account menu, menu sheet and desktop View → Saved posts.
  - **F057:**
    - mirrors F053: 24 h window, `baseEditedAt` 409, mention diff with group dedupe, `reports.target_text` and `targetEditedAt` for comments, `Limit::PostEdit` shared;
    - mode `repliesOnly` allows edits, and mode `off` refuses them (owner and admin exempt);
    - slow mode doesn't apply; a pinned comment stays pinned;
    - a locked thread freezes every comment in it, the root included (owner and admin exempt);
    - edits mirror create's block check (game owner, root author, `replyTo`);
    - the editor is `CommentForm`.
- **Next after this cycle:** **F054** (#tags in posts, M), then **F051** (share a screenshot as a post, S) with **F047** (curated home picks, S).

**Previous plan (2026-12-22, second round; F056 in progress):** F053 shipped. UI-POLISH-2 ([design](design/UI-POLISH-2.md)) is being implemented. The next round is **F056** (item actions menu) as one S round, frontend plus desktop test updates ([spec](features/F056-item-actions-menu.md), [design](design/F056-item-actions-menu.md)). **It starts after UI-POLISH-2 merges**, because both edit `PostCard`, `PostThread`, `CommentItem`, `Report` and `styles.css`.
- **Why now:** AUDIT-2026-12-21-2 M1 (rows of six to eight equal-weight controls, two to three rows on phones), M2 (Block + Report split at 375 px), M6 (heart and Reply order) and L7 all close with it. F053 just added one more inline button, and F055 and F057 would each add another. Doing F056 first means they add a menu item instead.
- **Decisions (the design's open questions):**
  - **Delete stays inline for moderators** too: one rule, `canDelete` means inline.
  - **Copy link** on replies and comments is in scope; it's always present, so every item has the same row.
  - **F053's Edit moves into the menu** (first in the You group); the editor returns focus to `⋯`.
  - **Report** has one rule everywhere: not yours (so signed-out visitors now see `Report comment`, with the log-in toast).
  - **No Unblock in the menu**; one model at every width; no API change.
- **Next after this cycle:** **F055 + F057** as one M round (two S items; each adds one menu item, and their backend files don't overlap: post saves vs comment edits), then **F054** (#tags in posts, M).

**Earlier cycle (2026-12-22):** F040 + F042b shipped. That round was **F053** (edit posts and replies) as one S round ([spec](features/F053-edit-posts-and-replies.md)). **Shipped 2026-12-22.**
- **Why now:** it is the most common request on any posting platform, and the last missing basic of posts and replies. F040 + F042b were waiting on the same components (`PostCard`, `PostReplyItem`) and have shipped.
- **Decisions:**
  - **Who and when:** the author only (admins delete, as today), for 24 hours after `createdAt`. `Post.canEdit`/`PostReply.canEdit` tell the client.
  - **What:** post text and image descriptions (alt); reply text. Images and attachments can't change (delete and repost).
  - **`editedAt` and `Edited`:** set by every change (alt-only too), no grace period, no history.
  - **Concurrency:** `baseEditedAt` in the request; a mismatch is 409 (no `If-Match`).
  - **Mentions:** re-resolved on save. Added users are notified with group dedupe (at most one mention notification per user and item, ever); removed users lose an unread one (F018 withdraw).
  - **Replies mirror create:** the block check (post author, `replyTo` user) and the lock rule apply to edits.
  - **Moderation:** reports store the whole reported body (`targetText`), and admins see when the item was edited after it was reported.
  - **Rate limit:** a new `Limit::PostEdit` (30 per 10 minutes), so edits don't use up posting.
  - **Comments not folded in:** comment modes, slow mode, owner tools and a separate component make it more than "trivially analogous". Proposed as F057.
- **Query plans:** every new statement names its index; a plan test with `analyze_full`, and an ignored `f053_cost` test with budgets (edit ≤ 10 ms, no-op ≤ 3 ms, alt-only ≤ 5 ms, thread and feed within the F040/F049 budgets, admin reports ≤ 10 ms).
- **Migration:** `0037_f053.sql`. The next free number becomes `0038`.
- **Next after this cycle:** F054 (#tags in posts), then F055 (saved posts) and F056 (item actions menu). F057 (edit comments) is proposed.

**Earlier cycle (2026-12-21):** the F049 quality round shipped. This round goes back to the platform: **F042b** (block users, part 2) with **F040** (post threads 2) as one M round ([spec](features/F040-post-mutes-reply-hearts-and-blocks-2.md)).
- **Why now:**
  - F046 made threads busier (mentions pull people in), and there is still no way to step out of one post's notifications. F018 mutes only cover games and comment threads.
  - Replies are the only content without a heart, so the quickest "+1" in a thread is missing.
  - F042a's only entry point is the profile. Blocking where the harm happens (the reply, the comment) is the most-requested half of F042b.
  - Both items are S, touch the same components (`PostCard`, `PostReplyItem`, notifications) and share one migration, so together they make one M round. F053 edits the same components and waits.
- **Decisions:**
  - **Post mutes:** a new `post_mutes` table (not a `notification_mutes` rebuild), checked in `try_notify` next to the F018 check. A mute silences every notification whose `postId` is the post: `postReply`, `postHeart`, the new `postReplyHeart`, and post and reply `mention`. Any signed-in user can mute any post. `Mute post` on the permalink, `Mute this post` on notification rows, post rows in Settings → Muted.
  - **One shared mute cap of 500** (games, threads and posts), with the message `You can mute at most 500 games, threads and posts; unmute some in Settings` for all three.
  - **Reply hearts:** `post_reply_hearts` with a trigger-kept `post_replies.hearts`, `PUT`/`DELETE /api/post-replies/{id}/heart`, and a new kind `postReplyHeart` (per reply, actor dedupe) under the existing `postHearts` switch. The block check is against the reply's author only.
  - **Block from content:** `Block` next to `Report` on posts, replies and comments, opening the F042a dialog from one app-level host. After a block, every item by that user on the page collapses and focus lands on the placeholder.
  - **Collections, changed from the pitch:** Explore collections and collection search are filtered on the server (correct totals), like Explore creators and people search. Tag pages and the game page shelf collapse cards in the client instead, so the F050 snapshot and shelf totals stay viewer-independent.
  - **Follow lists, changed from the pitch:** they had no Follow buttons. Rows gain `FollowButton` (with `isFollowing` from the server), which shows `Blocked` for blocked users and `You` on your own row.
- **Query plans:** every new statement names its index; a plan test with `analyze_full`, and an ignored `f040_cost` test with explicit budgets (thread with hearts ≤ 15 ms, reply heart ≤ 10 ms, post mute ≤ 10 ms, mutes list ≤ 30 ms, Explore with 1,000 blocks ≤ 5 ms, collection search within the F049 budgets).
- **Migration:** `0036_f040.sql`. The next free number becomes `0037`.
- **Next after this cycle:** F053 (edit posts and replies), then F054 (#tags in posts). New proposals: F055 (saved posts) and F056 (item actions menu).

**Earlier cycle (2026-12-18):** F046 (@mentions) shipped. That round was the quality round: **F049** (FTS5 search indexes), **F050** (tag collections snapshot) and a new **F052** (feed and comments costs). The three S items make one M round, backend only ([spec](features/F049-search-fts-and-query-costs.md)). **Shipped 2026-12-21:** every § 0.13 budget met; no-match search 300 → 39 ms, top-tag collections 806 → 0.4 ms, feed 115 → 43 ms, comments 28 → 1.5 ms. Also adds `PRAGMA mmap_size` (the pool slowdown was reproduced after all).
- **Why now:**
  - **Search:** the no-match search (about 191 ms), the games count (up to about 330 ms) and the top-tag collections list (about 265 ms) are the platform's costliest reads. They are why the search gate turns players away with `Search is busy`.
  - **Feed and comments:** the F046 cost run flagged the 50-item feed (83 ms) and the comments page (36.5 ms) as the costliest social pages.
  - All three share one harness, so plan and cost tests are written once.
- **Why it stays backend only:** results and orders are identical, so the frontend and desktop aren't dispatched.
- **Decisions:**
  - **FTS as a candidate filter:**
    - `games_fts(title, description, tags)` and `collections_fts(title, description)` (trigram, `case_sensitive 0`), keyed by the base rowid and kept in sync by eleven triggers. A startup check repairs them after a `VACUUM` or restore.
    - Every candidate is re-checked with today's `LIKE` predicate, so result sets, orders and counts are identical.
    - The tags branch matches the lowercased `q`, because today's tag pattern is lowercased (`İSTANBUL`).
  - **Short queries** (1–2 code points, or a NUL) keep today's `LIKE` statements. There is no hint and no new 400.
  - **Not on FTS:** people search (0.3–6.6 ms) and filtered tag search (broad queries got slower with FTS).
  - **The gate and `Limit::Search` are unchanged.** Short queries, tag search and broad relevance pages still cost 40–110 ms.
  - **F050 is a snapshot.** The pool-only slowdown wasn't reproducible: every connection type took 228–255 ms in the scratch run, so the cost is intrinsic.
    - The 16 hottest tags keep their first 480 collection ids and `total`, refreshed every 5 creators ticks (300 s).
    - Rows are re-checked at request time, and no search permit is taken.
  - **F052 feed:** `idx_activity_actor_kind_id (actor_id, kind, id DESC)` replaces `idx_activity_actor_id`. Branch (a) gets its own game-kinds bind, so it stops reading every followed user's posts. Scratch: 104 → 41 ms.
  - **F052 comments:** the counts come from the three existing comment indexes. Scratch: 12.7 → 0.3 ms, with no migration.
  - **The F046 "with mentions" gap was measurement order** (a cold first run in the mean), not mentions. The new method reports cold, median and mean, with ABAB comparisons and a baseline run before any change.
- **Query plans:** the FTS forms are `games_fts f CROSS JOIN games g NOT INDEXED ON g.rowid = f.rowid`; the feed and comment statements use `INDEXED BY`. A plan test uses `analyze_full`, and the ignored `f049_cost` test checks explicit budgets (no-match search ≤ 60 ms, games no-match page ≤ 5 ms, top-tag page ≤ 5 ms, feed ≤ 45 ms, comments ≤ 6 ms), with before and after tables.
- **Migration:** `0035_f049.sql`. The next free number becomes `0036`.
- **Next after this cycle (back to platform):** F042b with F040 as one round (blocking from content, post mutes and reply hearts), then F053 (edit posts and replies), then F054 (#tags in posts).

**Earlier cycle (2026-12-15):** F042a (block users) shipped. That round shipped **F046** (@mentions) as one M round ([spec](features/F046-mentions.md)).
- **Why F046 now:**
  - Posts, replies and comments are where players talk, but there is no way to pull someone into a conversation.
  - F042a shipped first on purpose, so blocks cover mentions from day one.
  - It reuses the F007/F018 notification plumbing, the F031 thread permalinks and the F042 block checks.
- **Why F042b doesn't fold in:** both areas are full. The backend has a migration, three write hooks, three read batches, a kind, an endpoint and plan and cost tests. The frontend has the autocomplete, the largest single UI piece since the F034 menu sheet. F042b would also edit `PostCard` and `CommentItem` in the same round.
- **Decisions:**
  - **Where:** post, post reply and comment bodies. Not captions, alt text, bios or titles.
  - **Grammar:**
    - `@` + 3–24 `[A-Za-z0-9_]`, after the start, a space, LF, NBSP, U+3000 or `( [ { < " '`, and not followed by `@`;
    - never inside a word containing `://`, so emails and URLs never count;
    - case-insensitive;
    - the first 5 distinct names per item.
  - **Resolved and stored at write time** in three tables, returned as `mentions: UserRef[]`, and linked by the client. Deleted users become plain text. There is no backfill.
  - **Notifications:** kind `mention` with a `Mentions of me` switch.
    - One per (recipient, item), never coalesced, and never for yourself.
    - Skipped when the user already gets `postReply`/`comment`/`reply` for the same item.
    - Deleting the item withdraws it through the foreign keys.
    - F018 game and thread mutes apply to comment mentions.
    - OS text is the summary only.
  - **Blocks:** the body is accepted and links, but no notification is written either way. Autocomplete leaves out blocks in both directions. The item stays collapsed for a blocker.
  - **Autocomplete:**
    - a new `GET /api/mention-suggestions` (a username prefix range: the exact match, then followed users, then others; 8 at most; no search gate);
    - a 150 ms debounce;
    - an ARIA listbox with `aria-activedescendant` on a textarea that keeps its textbox role;
    - Enter inserts, Escape closes, and Tab is never hijacked;
    - docked under the field on mobile.
  - **Limits:** `Limit::MentionNotify` (50 per hour per author, silent) and `Limit::MentionSuggest` (120 per minute).
  - **F041 previews** are unchanged.
- **Query plans:** eight new statements in the review-13 forms (`CROSS JOIN` from `json_each`, `INDEXED BY` on the primary keys and `sqlite_autoindex_users_2`). The plan test uses `analyze_full`, and an ignored `f046_cost` test runs at the F036 scale plus 600,000 mention rows.
- **Migration:** `0034_f046.sql`. The next free number becomes `0035`.
- **Next after this cycle:** F049 with F050 as one quality round, then F042b, then F040 (post mutes, now covering `mention` too).

**Earlier cycle (2026-12-14):** F038 (with F039) shipped. That round shipped **F042a**, the first half of F042 (block users), as one M round ([spec](features/F042-block-users.md)).
- **Why F042 now:**
  - Posts, replies, hearts and image posts (F030/F031/F038) let players reach each other directly, and the only defence today is a report that waits for an admin. A personal block is the basic safety tool every social platform needs.
  - It must land before F046, so mentions are covered by blocks from their first day.
- **Why it is split:** blocking plus hiding the user on every surface is L. Every list on the platform shows authored content.
  - **F042a (this round):** the block; every refused write, in both directions; follow and notification cleanup; server filters on what is pushed or recommended (feed, notifications, people search, Explore creators, spotlight, suggestions); client-side collapsing in threads and galleries; the blocked profile view; Settings → Blocked users.
  - **F042b (S, later):** blocking from content, hiding blocked curators' collections, and a `Blocked` state on follower lists.
- **Decisions:**
  - **Two rules.** No interaction **both ways** (follow, reply, heart, comment on the other's games, screenshots to them, collection adds, post attachments, notifications, F046 mentions). Hiding **one way**: only the blocker's view changes.
  - **At block time:** follows are removed both ways, and the blocked user's events in the blocker's inbox are deleted (read or unread). Hearts, counts and existing content are kept. Unblock restores nothing.
  - **One generic 403**, `You can't interact with this user`, the same for both directions and every endpoint, after the 404 and 429 checks. The blocked user is never notified, and nothing exposes "blocked by", admins included.
  - **Where hiding happens:**
    - The server filters what it pushes or ranks for the blocker. The creators snapshot stays viewer-independent, with the exclusion applied per request and a correct `total`.
    - The client collapses posts, replies, comments and screenshot tiles (`Hidden: you blocked @sam.` with `Show`), so thread and list statements, plans and paging are untouched.
    - F041 previews never depend on a viewer.
  - **Admins** can block and be blocked, and blocks never limit moderation. Owners keep their F017/F020 tools.
  - **Limits:** 1,000 blocks per user and `Limit::Block` (60 per 10 minutes, shared by block and unblock). The two reads have no limit.
  - **Profile flow:** a `Block` button, a confirm dialog that states both directions honestly, then a notice with `View profile`. Unblock needs no confirmation.
  - **Desktop:** a verification test only.
- **Query plans:** ten new statements and three changed read statements (feed branch (b), suggestions, people search), all in the review-13 forms (`INDEXED BY` on the primary key or the two new indexes, `CROSS JOIN`). The plan test uses `analyze_full`, and an ignored `f042_cost` test runs at the F036 scale plus 100,000 blocks.
- **Migration:** `0033_f042.sql`. The next free number becomes `0034`.
- **Next after this cycle:** F046 (@mentions, with the F042 rules in spec § 0.18), then F049 with F050 as one quality round, then F042b.

**Earlier cycle (2026-12-13, second update):** F041 (with F048) shipped. That round shipped **F038** (S) with **F039** (S) folded in, as one M round ([spec](features/F038-images-in-posts-and-composer-2.md)).
- **Why F038 now:** posts are the platform's main way to talk, but they're text only. Creators can't show work in progress, and players can't share a moment. The image pipeline (F005 re-encode, decode budget, image slots, busy refund, sandboxed media) already exists, so images cost one table, two endpoints and a card grid. F041 previews immediately make an image post's link show its image.
- **Why F039 folds in:** both change the same form. F038 adds `Add images`, and F039 adds `Attach` and drafts. Doing them apart would rewrite `PostComposer` twice. F039 needs no server change, so the backend round stays the F038 work.
- **Why not F042 or F046 first:** F042 (block users) touches every social write path and read filter, and F046 (@mentions) should follow it, so blocks apply to mentions from day one. Both are M on their own. F038 + F039 is what players will see most.
- **Why F049 and F050 stay out:** both are backend quality work with their own plan and cost tests. The backend round already has a migration, a pipeline, two endpoints, sweeps and a plan test. They run together as the next quality round.
- **Decisions:**
  - **Two-step upload.** `POST /api/post-images` returns an id; `POST /api/posts` takes `images: [{ id, alt }]`. Errors show per image, uploads overlap with typing, and the post endpoint stays JSON.
  - **Limits:** 0–4 images per post; PNG, JPEG or WebP; ≤ 2 MB; 64–4,096 px. Unposted uploads expire after 24 h, with at most 8 per user, swept on upload and at startup.
  - **Re-encoding** reuses `decode_rgb` and adds the EXIF orientation. The longer side is scaled to ≤ 2,048, with a 960 px JPEG thumbnail. No metadata is kept.
  - **Rate limit:** an own bucket, `Limit::PostImage` (30/hour), so posting never locks out avatar and banner changes (`Limit::Image`). It uses the F005 slot and refund rules.
  - **Storage:** `data/post-images/` at `/media/post-images` with the screenshot media headers.
  - **Alt text** is optional: one line, ≤ 400 code points, the shared forbidden set. The composer nudges with `Add description` and an `ALT` badge.
  - **Image-only posts** are allowed (an empty body with at least one image).
  - **Moderation** is per post: delete removes the files, and admin report rows show the first image.
  - **Previews:** the first image wins over the attachment and the avatar.
  - **Drafts** (`localStorage`, per user, in try/catch) keep the text and the attachment, never images. They are removed on post, discard and logout.
- **Query plans:** nine new statements plus one report-row join, all in the review-13 forms (`INDEXED BY` on the partial and primary-key indexes, `CROSS JOIN` from `json_each`), a plan test with statistics present, and an ignored `f038_cost` test at the F036 scale.
- **Migration:** `0032_f038.sql`. The next free number becomes `0033`.
- **Next after this cycle:** F042 (block users), then F046 (@mentions), then F049 with F050 (search and tag collection costs) as one quality round.

**Earlier cycle (2026-12-13):** F036 (with F045) shipped. That round shipped **F041** (S) with **F048** (S) folded in, as one M round ([spec](features/F041-link-previews-and-route-focus.md)).
- **Why F041 now:** every page added since F028 has a Copy link or Share button, but a pasted link still unfurls as a bare "Pixelforge Arcade". Previews are how a small platform's links get clicked outside it. They make every profile, post, collection and tag page we've built more valuable at no UI cost.
- **Why F048 folds in:** with this many pages and the F034 menu sheet, keyboard and screen-reader users lose their place after every link. F048 is all frontend (`Layout` plus four opt-outs), and F041 is mostly backend (one module plus an `index.html` marker block). They share no files, so the round stays balanced.
- **Why not F038 or F042 first:** both need a migration and touch the posting write paths. F041 + F048 needs no migration and finishes the "more pages" work with sharing and accessibility polish.
- **Decisions:**
  - The server swaps a marker region (`<!-- pf:meta -->` … `<!-- /pf:meta -->`) in `index.html`.
  - Unknown and hidden targets get `index.html` byte-identical to today, so a link reveals neither a hidden title nor whether the target exists. Responses never depend on the viewer.
  - Previews reuse `PUBLIC_ORIGIN` (not a new `PUBLIC_BASE_URL`). Without it there are no URLs or images, and the origin is never taken from `Host`.
  - Six fixed-plan statements, plus the tags snapshot for counts. A 60 s cache that is cleared when targets are unpublished, deleted or moderated.
  - Injected pages are `no-cache` with no validators. No script or style is added, so a future CSP is unaffected.
  - F048 focuses the new page's `h1` after the first `PUSH`/`POP`. It waits up to 5 s for it, gives way to user input, dialogs and autofocused fields, and announces the title when focus can't land on the `h1`.
  - A keyed `Outlet` guarantees a fresh page. Profile sections keep focus and announce instead. Four pages opt out (Help topic, reply and comment permalinks, the Posts heading after a delete).
- **Query plans:** six new statements in the review-13 forms (`CROSS JOIN`, `INDEXED BY`, `+column`), a plan test with statistics present, and an ignored `f041_cost` test at the F036 scale.
- **Migration:** none. The next free number stays `0032`.
- **Next after this cycle:** F038 (images in posts) with F039 (composer 2) folded in, then F042 (block users), then F046 (@mentions).

**Earlier cycle (2026-12-11, second update):** F043 (with F044) shipped. That round shipped **F036** (S) with **F045** (S) folded in, as one M round ([spec](features/F036-tag-pages-and-pinned-posts.md)).
- **Why F036 now:** F033 made tags searchable, but every tag link still lands on the Browse grid with a filter chip. There's no page that belongs to a genre and could be shared, and collections never appear next to the genre they cover. It is the last open "more pages" item. It reuses the Browse grid and the F008 collection cards, so the cost is one endpoint and one page.
- **Why F045 folds in:** pinning is the cheapest profile and posting improvement left: one column, two endpoints and a card action. It shares the migration with F036. Together they make one backend round (a migration, three endpoints, two response fields) and one frontend round (a page, a section, card and list props).
- **Why not F048 as well:** it touches `Layout` and every page that manages focus, so it needs its own careful round. It pairs naturally with F041, which is backend-only.
- **Decisions:**
  - Tag pages live at `/tags/{tag}` (lowercased, `encodeURIComponent`), with canonical-case redirects. They use the F032 sorts and `GET /api/games?tag=` unchanged.
  - The collections list is `GET /api/tags/{tag}/collections`: public collections with at least one published tagged game, ordered by how many such games they hold.
  - Browse's tag chips stay in-page filters, and `/browse?tag=` keeps working.
  - A pin is `posts.pinned_at` with a unique partial index per author (the F017 pattern), not a `users` column. Only the author can pin; admins can't.
  - The profile post list keeps its order. `UserProfileResponse.pinnedPost` feeds a pinned-first slot, and the client drops that post from the list by id.
  - Pin controls appear only in your own profile's Posts section. The `Pinned` label shows only on profiles.
- **Query plans:** every new query uses the review-13 forms (`CROSS JOIN`, `+column`, `INDEXED BY`), there is a plan test with statistics present, and an ignored `f036_cost` test runs at 30,000 games and 400,000 collection rows. A covering `collection_games(game_id, collection_id)` index replaces the F008 one.
- **Migration:** `0030_f036.sql`. The next free number becomes `0031`.
- **Next after this cycle:** F041 (link previews, backend) with F048 (route-change focus, frontend) as one round, then F038 (images in posts), then F042 (block users).

**Earlier cycle (2026-12-11):** F033 shipped. That round shipped **F043** (S) with **F044** (S) folded in, as one M round ([spec](features/F043-continue-playing-and-game-posts.md)).
- **Why F043 now:** the home page is the same for a returning player as for a first-time visitor. The play log has had `user_id` since v2, but nothing gives it back to the player. A Continue playing shelf and a private Play history page turn every return visit into one click. The "New version" badge turns F004 bundle updates into a reason to replay.
- **Why F044 folds in:** both items add a section to existing pages from data the platform already has. Each needs one list endpoint and one index. Today `✎ Post about this` is a dead end: the post never shows on the game page. Together the two make one backend round (a migration, five read/delete endpoints, a write hook) and one frontend round (a shelf, a page, a section component, two card props).
- **Decisions:**
  - History is a new private table (`play_history`), not deletes from `play_events`, so "Remove" and "Clear" never touch plays, stats or trending.
  - There is one history endpoint for both the shelf and the page, not a separate `/recent`.
  - A deduplicated play still moves the game to the front.
  - Your own games count as history.
  - The posts sections reuse `PostCard` without the attachment card, with `Creator`/`Curator` badges for the owner, and show 5 posts at a time.
  - Collection pages show the section only when the collection is public.
- **Scope kept to one round:** no pause-history setting, no play counts or play time, no inline composer on game pages, and no `?section=posts` deep link.
- **Query plans:** every new query uses the review-13 forms (`CROSS JOIN`, plus `INDEXED BY` for history), and a plan test runs with statistics present.
- **Migration:** `0029_f043.sql`. The next free number becomes `0030`.
- **Next after this cycle:** F036 (tag pages), F045 (pin a post), F041 (link previews).

**Earlier cycle (2026-12-10):** F034 (with F037) shipped. That round shipped **F033** (M) with the **index half of F036** folded in.
- **Why F033 now:** every page has a header search box, but it only finds games and drops you on the Browse grid. People (including players who post but never publish), collections and tags can't be searched at all, and the footer still has no tags link because there is no tags page. Search is the biggest remaining navigation gap after F034.
- **Why the F036 index folds in:** the Tags tab of the search page with an empty query *is* the tags index (every tag with its game count, by size or A–Z). `/tags` redirects there, and the footer and home page link to it. It costs one endpoint that the Tags tab needs anyway. Tag *pages* (`/tags/{tag}`) stay in F036.
- **Why not F043 as well:** F043 adds three endpoints, a home shelf and a history page. With four search endpoints, a migration and a new page, the backend and frontend rounds are already full.
- **Scope kept to one round:** `LIKE` matching (no FTS5), no match highlighting, no search suggestions while typing, recent searches on the device only.
- **Migration:** `0028_f033.sql` (`users.followers_count` and two triggers). The next free number becomes `0029`.
- **Next after this cycle:** F043, F044, F041.

**Earlier cycle (2026-11-19, third update):** F032 (with F029) shipped. That round shipped **F034** (M) with **F037** folded in.
- **Why F034 now:** after F028–F035 the site has many pages but the chrome hasn't kept up. The header nav and the user menu still duplicate four links. Below 860 px a dropdown hangs off the header with no focus handling. The footer has five links, and there is no About or Help page.
- **Why F037 folds in:** the new footer and the desktop Help menu link to `/about` and `/help`, and both pages are static content in the UI package.
- **Scope kept to one round:**
  - shared states adopt on a fixed list of pages (spec § 0.8);
  - breadcrumbs go on three pages only (Edit, Stats, Followers/Following);
  - route-change focus and announcements move to **F048**.
- **Migration:** none (the next free number stays `0028`). Backend is not dispatched.
- **Next after this cycle:** F043, F033, F041. F042 follows.

**Earlier cycle (2026-11-19, second update):** F031 and F035 shipped. That round shipped **F032** (M) with **F029** folded in.
- **Why F032 now:** with `/creators` live, the home page is the biggest visible gap: one Featured block, one shelf and a long grid. F032 makes `/` a discover page (trending, new, recently updated, a daily creator spotlight, player collections, tags) and gives the grid its own `/browse` page.
- **Why F029 folds in:** the spotlight shows each creator's featured games first, so featured games are the creator's control over how the home page presents them. F029 adds one table, one endpoint and one dialog to a round that already touches the profile shell's neighbours.
- **What moved out:** admin-curated home picks (the original F032 pitch's `PUT /api/admin/featured`) become **F047**, so F032 stays one round. The home "Featured" block keeps its top-rated source until then.
- **Migration:** `0027_f032.sql`.
- **Next after this cycle:** F034 (with F037 folded into its footer), F043, F033. F041 and F042 follow.

**Earlier cycle (2026-11-19):** F031 (M) and F035 (S) shipped together; F031 also carried the backend half of review 11. F041–F046 were added.

### Platform audit (2026-11-17)
- **Pages today:**
  - Home/browse `/` (hero, "Featured" top 4, Trending shelf, a sorted and tag-filtered grid; search reuses `/?q=`);
  - game `/games/{id}` (+ edit, stats), upload, dashboard, favorites, feed, notifications, settings, studio, docs ("Make a game"), admin;
  - collection `/c/{id}`;
  - profile `/u/{u}` with `/collections`, `/followers` and `/following`;
  - login, register, 404.
- **Profile:** a small header (avatar, name, `@username`, join date, bio, counts), then achievements, a paged games grid, screenshots and collections on one long page.
  - It has no banner, no links, no featured games and no sections or clean URLs per section, no Copy link and no `/me`.
  - The "plays" stat vanishes past 24 games.
  - Non-creators' main content is an empty games grid.
  - Profiles can't be reported (avatar and bio are unmoderated).
- **Rough UI:**
  - Search covers games only and has no page of its own.
  - There is no way to find people other than feed suggestions, no tag index, and no About/Help page.
  - The footer has four links.
  - The header nav and the user menu duplicate each other, and Collections and Notifications are reachable only from the menu or bell.
  - The home page is one "Featured" block + one shelf + a grid: no new-this-week, recently updated, collections or creator spotlight.
  - Empty and loading states are consistent within pages, but each page hand-rolls them.
- **Posting:** users can only comment on games, post game screenshots and curate collections. There is no standalone post, status or update, and no way to talk to followers that isn't tied to a game.

## Shipped (v1 + v2): do not re-propose
- **Accounts and profiles**: register/login (JWT), display name, bio, avatar, profile page with the user's games.
- **Games**: zip bundle upload, replace bundle (versioned), thumbnail, publish/unpublish, delete, owner preview tokens.
- **Discovery**: search, tag filter, sort by new/popular/top/favorites, top tags.
- **Social**: 1–5 star ratings, comments (author or owner can delete), favorites plus a favorites page.
- **Leaderboards (basic)**: an all-time list with each user's best score, descending only, via `engine.platform.submitScore`.
- **Achievements**: declared in game.json, unlocked via `engine.platform.unlockAchievement`, shown on game pages and profiles.
- **Cloud saves**: `engine.storage` synced per user per game (256KB), with a localStorage fallback.
- **Game Studio**: in-browser editor, templates, sandboxed live preview (`/play/studio`), publish or export .zip, open a local folder (desktop + `webkitdirectory`).
- **Creator analytics**: totals and a 30-day plays chart, overall and per game.
- **Moderation**: reports on games/comments, an admin queue, `ADMIN_USERNAMES`.
- **Security/ops**: sandboxed iframes, CSP sandbox on files, rate limits, Docker, CI.
- **Engine**: WebGL2 batching, input (keyboard/mouse/touch/gamepad), audio, scenes, tilemaps, physics, particles, tweens, in-memory files, F3 debug overlay; three example games.
- **Ember Garden** (`examples/ember-garden`): a fourth example and showcase game, added by the user after F017.
- **Desktop**: native menu, F11 fullscreen, native open/save dialogs, configurable server, offline banner.

## Backlog

| Id | Title | Size | Status |
|---|---|---|---|
| F001 | Leaderboards 2.0: daily/weekly boards, time/ascending scores, in-game leaderboard API | M | shipped |
| F002 | Follow creators and an activity feed | M | shipped |
| F003 | Trending and "More like this" discovery | S | shipped |
| F004 | Version changelogs and an "Updated" badge | S | shipped |
| F013 | Studio: publish updates to an existing game | M | shipped |
| F005 | Screenshot capture and share | M | shipped |
| F009 | Controls overlay and key remapping | M | shipped |
| F006 | Comment replies and reactions | M | shipped |
| F007 | In-app notifications | M | shipped |
| F012 | Engine bitmap fonts, 9-slice and UI widgets | M | shipped |
| F017 | Creator comment tools: pin, lock and "top" sort | S | shipped |
| F008 | Collections (curated game lists) | M | shipped |
| F018 | Notification controls: mutes, shared polling, "pinned" notifications | M | shipped |
| F021 | Collection activity: feed items and "added to a collection" notifications | M | shipped |
| F016 | Gamepad remapping, synced control bindings and device-aware prompts | M | shipped |
| F019 | Engine UI widgets 2: slider, toggle, text field and vertical list | M | shipped |
| F020 | Game comment settings: comments on / replies only / off, slow mode | S | shipped |
| F015 | Screenshots in the feed and on profiles | S | shipped |
| F023 | Engine on-screen keyboard for `ui.textField` (touch and gamepad) | S | shipped |
| F024 | "Screenshot of your game" notifications for creators | S | shipped |
| F028 | Public profiles 2: banner, links, profile sections and sharing | M | shipped |
| F030 | User posts: short text posts on profiles and in followers' feeds | M | shipped |
| F031 | Post replies and hearts, with notifications | M | shipped |
| F035 | Explore creators page | S | shipped |
| F032 | Home and discover 2: sectioned home page, `/browse` and creator spotlight (with F029) | M | shipped |
| F029 | Featured games on profiles (folded into F032) | S | shipped |
| F034 | Navigation and UI polish: header, mobile menu sheet, footer, breadcrumbs, shared states (with F037) | M | shipped |
| F037 | About and Help pages (folded into F034) | S | shipped |
| F033 | Search page: games, people, collections and tags, with the tags index (index half of F036) | M | shipped |
| F043 | Continue playing and play history, with posts on game and collection pages (F044) | M | shipped |
| F044 | Posts about this game, on game pages (folded into F043) | S | shipped (folded into F043) |
| F036 | Tag pages (`/tags/{tag}`), with pinned posts (F045); the tags index ships in F033 | M | shipped |
| F045 | Pin a post to your profile (folded into F036) | S | shipped (folded into F036) |
| F041 | Link previews: Open Graph and Twitter cards for shared links, with route-change focus (F048) | M | shipped |
| F048 | Route-change focus and page announcements (folded into F041) | S | shipped (folded into F041) |
| F038 | Images in posts (up to 4, with alt text), with composer 2 (F039): attachment picker and drafts | M | shipped |
| F039 | Post composer 2: attachment picker and drafts (folded into F038) | S | shipped (folded into F038) |
| F042 | Block users, part 1 (F042a): block and unblock, no interaction both ways, follow and notification cleanup, filtered feed and discovery, collapsed posts and comments, Settings → Blocked users | M | shipped (F042a) |
| F046 | @mentions in posts, replies and comments: links, `mention` notifications, username suggestions in composers | M | shipped |
| F049 | Full-text search: FTS5 trigram candidate indexes for games and collections, results identical to today (with F050 and F052 in one quality round) | S | shipped |
| F050 | Tag collections cost: the 16 hottest tags' collection lists from a snapshot (folded into F049) | S | shipped |
| F052 | Feed and comments cost: an (actor, kind, id) index for the feed, comment counts from existing indexes (folded into F049) | S | shipped |
| F042b | Block users, part 2: block from posts, replies and comments; hide blocked curators' collections; `Blocked` on follower lists (F042 follow-up; one round with F040) | S | shipped |
| F040 | Post threads 2: mute a post's notifications and hearts on replies (with F042b) | S | shipped |
| F053 | Edit posts and replies: a 24-hour edit window with an `Edited` label, mentions re-resolved | S | shipped |
| F056 | Item actions menu: one `⋯` menu for Report, Block, Mute and Pin on posts, replies and comments | S | shipped |
| F055 | Saved posts: bookmark posts privately and read them on a `/me/saved` page (one round with F057) | S | shipped |
| F057 | Edit comments: the F053 edit window, label and mention diff for game comments and comment replies (one round with F055) | S | shipped |
| F054 | #tags in posts: link `#tag` to tag pages, and a Posts section on tag pages | M | shipped |
| F051 | Share a screenshot as a post: pick one of your F015 screenshots in the composer, or `Share as a post` from the lightbox (F038 follow-up; one round with F047) | S | shipped |
| F047 | Curated home picks: admin-chosen Featured games on the home page (one round with F051) | S | shipped |
| F058 | Post with a tag: `Post with #{tag}` on tag pages opens the composer prefilled with the tag (F054 follow-up; one round with F062) | S | shipped |
| F062 | Opaque notification ids: `Notification.id` becomes a random public id instead of the global rowid (review 18 / F054 follow-up; one round with F058) | S | shipped |
| F059 | Follow tags: follow `#puzzle` and get its new posts and games in your feed; Settings → Followed tags (F054 follow-up) | M | shipped |
| F061 | Staff pick notifications: tell a creator when their game becomes a home pick (F047 follow-up; one round with F063) | S | shipped |
| F063 | Opaque feed ids: `FeedItem.id` and the feed cursor stop exposing the global `activity` rowid (F062 follow-up; one round with F061) | S | shipped |
| F064 | Explore posts: a public `/posts` page (Popular this week, Latest), a Popular posts home section and `Posts` nav links | M | specced |
| F065 | Search posts: a Posts tab on `/search` (F064 follow-up) | S | proposed |
| F027 | Featured screenshots: owners pin up to 3 shots on the game page | S | proposed |
| F011 | Studio sprite tools (sheet slicer and pixel editor) | M | proposed |
| F014 | Desktop Studio: save to local folder and watch for changes | S | proposed |
| F010 | Desktop offline library | M | proposed |
| F026 | "Your record was beaten" leaderboard notifications | S | proposed |
| F025 | On-screen keyboard 2: symbols page and accented letters | S | proposed |
| F022 | Announce a collection when it goes public | S | retired (merged into F030) |

### F001: Leaderboards 2.0 (M, shipped → [spec](features/F001-leaderboards-2.md))
- **Pitch**: daily and weekly boards next to all-time ones, ascending/time-based scoring for speedruns, and an API so games can show leaderboards and "new personal best!" in-game.
- **User value**: players get a fresh, winnable board every day and week, and see their rank without leaving the game. Creators can build time trials and in-game high-score screens, which drives replays.
- **Areas**: engine (+ examples), backend, frontend (player, Leaderboard panel, Studio), desktop (verification only).

### F002: Follow creators and an activity feed (M, shipped → [spec](features/F002-follow-and-feed.md))
- **Pitch**: follow any user, then see their new games, bundle updates, personal bests (F001) and achievement unlocks in a `/feed` page, plus updates to games you favorited. Follower counts and lists on profiles, and creator suggestions for an empty feed.
- **User value**: a reason to come back, and creators build an audience.
- **Areas**: backend (follows, activity events, feed and suggestions), frontend (follow button, feed page, profile counts and lists), desktop (View → Feed). No engine changes.
- **Depends on**: F001 backend (`personalBest`) for the personal-best events only.

### F003: Trending and "More like this" (S, shipped → [spec](features/F003-trending-and-related.md))
- **Pitch**:
  - A `sort=trending` option that ranks games by distinct players per day over the last 7 UTC days, with recent days weighted higher. It is built on the deduplicated `play_events`, with owner plays excluded.
  - A "Trending this week" home shelf, and a `playsWeek` count on every game card.
  - A "More like this" shelf on each game page, ranked by shared tags (rarer tags weigh more) and filled with trending games.
- **User value**: it surfaces active games beyond the all-time "popular" list, and keeps players browsing after a session.
- **Areas**: backend (migration `0006_f003.sql`, `trending.rs` snapshot, `/related`), frontend (sort tab, shelves, card highlights), desktop (verification only). No engine changes.
- **Depends on**: the review-fix play dedupe and rate limit (R2) for the `viewer_key` write; everything else is independent of F002.

### F004: Version changelogs and an "Updated" badge (S, shipped → [spec](features/F004-version-changelogs.md))
- **Pitch**:
  - Bundle uploads and replacements take an optional plain-text "What's new" note (up to 1000 chars), which the owner can edit later.
  - The game page shows a "What's new" panel and the version history.
  - Cards show an "Updated" badge for 7 days after a replace of a published game.
  - F002 `gameUpdated` feed items quote the notes of every version they cover, including versions merged by the 24h coalescing.
  - Replace forms send `expectedVersion`, so a stale tab gets a clear 409 on top of the R1 per-game claim.
- **User value**: players see why to replay, and creators can talk to their players.
- **Areas**: backend (migration `0007_f004.sql`: `game_versions`, `games.last_updated_at`, `activity_events.from_version`; `/versions` endpoints; feed `update` field), frontend (notes fields, `VersionHistory`, badge, feed notes), desktop (verification only). No engine changes.
- **Depends on**: F002 (shipped) and the R1 bundle replace serialisation. Lands after F003's `0006` migration.

### F013: Studio: publish updates to an existing game (M, shipped → [spec](features/F013-studio-publish-updates.md))
- **Pitch**:
  - The Studio's Publish dialog gains "Update an existing game": it replaces the bundle with F004 release notes and `expectedVersion`, and asks for confirmation when the project isn't linked to that game's current version.
  - "Open in Studio" (owner) loads the current bundle through a new owner-only `GET /api/games/{id}/bundle`. The Studio's Open menu adds ".zip file…" and "My game…", and a project remembers its linked game.
  - The edit page gets "Download current bundle". On desktop, "↻ Reload folder" re-reads a local folder after edits on disk.
- **User value**: today Studio creators can only create new games, and zip-uploaded games can't be opened in the Studio at all. This closes the edit → ship loop and makes changelogs part of it.
- **Areas**: backend (export endpoint, `Limit::BundleDownload`, CORS expose headers; no migration), frontend (zip reader, Open menu/dialog, Publish modes, link/dirty state, entry points), desktop (session folder registry + `reload_project_folder`).
- **Depends on**: F004 (`notes`/`expectedVersion`, `ReleaseNotesField`).

### F005: Screenshot capture and share (M, shipped → [spec](features/F005-screenshots.md))
- **Pitch**:
  - The engine captures a frame at a fixed point (after the game's draw calls, before the debug and pause overlays), at a predictable resolution, without `preserveDrawingBuffer`.
  - It is exposed three ways: a 📷 button in the player (parent request), `engine.platform.shareScreenshot()` (game offers a shot to the player), and `engine.captureFrame()` (the game keeps the Blob).
  - A screenshot tray offers download (native save on desktop), copy, "Post to game page" with a caption, and "Set as thumbnail" for owners.
  - Each game page gets a Screenshots gallery. Screenshots can be reported and deleted by the author, owner or admin.
  - The server re-encodes every upload, which strips metadata.
- **User value**: real thumbnails for creators in one click, shareable moments for players, and community content on game pages.
- **Areas**: engine (`capture.ts`, messages, examples), backend (migration `0009_f005.sql`: `screenshots` + `reports` CHECK rebuild; `image` crate; `Limit::Screenshot`), frontend (tray, dialogs, gallery, admin), desktop (View → Take Screenshot, Pictures default in `save_file`).
- **Depends on**: nothing unshipped. It reuses `validate_image`, the N5 `Limit::Image` pattern, the F001 request/reply pattern, `useModal` and `platform.saveFile`.

### F006: Comment replies and reactions (M, shipped → [spec](features/F006-comment-replies-and-reactions.md))
- **Pitch**:
  - One level of replies under each top-level comment, oldest first, with a 3-reply preview and "Show N more replies". Replying to a reply stays in the thread and records "Replying to @name".
  - A heart on any comment or reply (not your own), with a public count and a "♥ Creator" mark when the game owner hearts it. A "Creator" badge on the owner's comments.
  - Permalinks `/games/{id}?comment={commentId}` (thread shown, scrolled and focused), which F007 notifications will link to.
  - Moderation: admins can delete any comment; deleting a thread removes its replies and resolves open reports on everything removed; "View in context" from `/admin`.
- **User value**: real conversations between players and creators, "+1" without noise, and creator answers that stand out.
- **Areas**: backend (migration `0012_f006.sql`: `comments.parent_id`, `comments.reply_to_user_id`, `comment_hearts`; replies/heart/context endpoints; `Limit::Heart`; delete cascade + report resolution), frontend (threaded `Comments` split into `CommentItem`/`CommentForm`/`HeartButton`, permalinks, admin link, accessibility), desktop (verification only). No engine changes.
- **Depends on**: nothing unshipped. Writes no F002 activity events; F007 consumes its hook points.

### F007: In-app notifications (M, shipped → [spec](features/F007-in-app-notifications.md))
- **Pitch**:
  - A header bell with an unread count and a panel of the latest 10, plus a `/notifications` page (All/Unread, paging, "Mark all as read").
  - Five kinds: comments on your games, replies in your threads or to you, hearts on your comments, new followers, and first publishes by creators you follow. Items link to F006 permalinks, the followers list or the game.
  - Coalescing while unread ("Mia and 3 others hearted your comment"); hearts and follows notify once per actor, and an un-heart or unfollow retracts.
  - Per-kind switches in Settings. Visibility is checked at read time, deletes cascade, and old rows are pruned (30 days after read, 90 days max, 200 per user).
  - The client polls a small count endpoint (`pollAfterSecs`, default 60 s; paused in hidden tabs). No websockets.
  - Desktop: opt-in native OS notifications (no comment text) via `tauri-plugin-notification`, used from Rust only and behind a default-on Cargo feature. View → Notifications.
- **User value**: creators notice feedback quickly, F006 conversations get answered, and players hear about new games from creators they follow.
- **Areas**: backend (migration `0013_f007.sql`: `notifications`, `notification_events`, `notification_settings`; `notifications.rs`; five endpoints; `Limit::Notifications`; hooks in comments/hearts/follows/publish; pruning), frontend (provider + poll loop, bell, page, settings, `OsNotifications` host contract), desktop (`notify.rs` commands, feature-gated plugin, settings toggle, menu item). No engine changes.
- **Depends on**: F006 (hook points, permalinks). Fan-out on write per recipient, unlike the F002 feed (see ARCHITECTURE § F007).

### F015: Screenshots in the feed and on profiles (S, shipped → [spec](features/F015-screenshots-in-feed-and-profiles.md))
- **Pitch**:
  - A F002 feed kind `screenshotPosted`: "Mia posted 3 screenshots of Kiln Clash", with up to 4 thumbnails that open the F005 lightbox. One item per author, game and UTC day, for the author's followers, which includes owners posting shots of their own games. A **Screenshots** tab on `/feed`.
  - A **Screenshots** section on every profile (`GET /api/users/{username}/screenshots`): a personal gallery across games, labelled with each game, showing published games only (plus the viewer's own games), with "Load more" and delete from the lightbox.
  - Everything is evaluated at read time (the event stores no screenshot ids), so deletes and unpublishing apply at once. `?section=screenshots` deep-links the game page gallery.
- **User value**: followers see what their friends play and make, creators' promo shots reach their audience, and every player gets a personal gallery. It turns the six examples' 📷 button into social content.
- **Areas**: backend (migration `0022_f015.sql` with one index, writer, one branch (a) predicate, batched assembly, profile endpoint), frontend (`ScreenshotLightbox` extraction, feed item and tab, `ProfileScreenshots`, game page section link), desktop (verification only). No engine changes.
- **Depends on**: F002, F005, F021 (all shipped). No `activity_events` rebuild. Follow-up: F024.

### F008: Collections (M, shipped → [spec](features/F008-collections.md))
- **Pitch**:
  - Users create ordered lists of up to 100 games ("Best platformers") with a title, a description and a one-line note per game. A collection is public or private ("play later").
  - **+ Collection** on every game page opens a checklist of your collections (add/remove in place, or create one with the game already in it).
  - Public collections appear on the owner's profile, in a "Featured in collections" shelf on the pages of their games, and at a shareable `/c/{id}` with **Copy link**.
  - Owners reorder with Move up / Move down (keyboard and screen-reader friendly, no drag-and-drop required), edit notes and remove games. Games that become unavailable are hidden from visitors and shown to the owner as removable placeholders.
  - Collections can be reported; admins can view and delete them. `reports` is rebuilt once (no `target_type` CHECK, nullable `target_game_id`), so later report targets need no rebuild.
- **User value**: curation becomes a discovery channel driven by people rather than algorithms, players get shareable lists and a private play-later list, and creators can group a series.
- **Areas**: backend (migration `0016_f008.sql`: `collections`, `collection_games`, `reports` rebuild; `routes/collections.rs` with ten endpoints; `Limit::Collections`; report changes; seed collection), frontend (collection page, add dialog, cards, profile section, game shelf, admin rows, `/collections` route), desktop (View → Collections menu item, share-link verification). No engine changes.
- **Depends on**: nothing unshipped. Follow-up: F021 (feed and notifications for collections, after F018).

### F009: Controls overlay and key remapping (M, shipped → [spec](features/F009-controls-and-remapping.md))
- **Pitch**:
  - game.json declares named `actions` with default keys (up to 3) and gamepad buttons (up to 2), validated on upload (422) and exposed as `Game.actions`. The free-text `controls` string that bundles already carry becomes `Game.controlsHint` (lenient, never 422).
  - The engine adds `input.actionDown/actionPressed/actionReleased(id)`, `input.actionLabel(id)` for prompts, and `input.axis()` that follows `left/right/up/down` actions.
  - A ⌨ controls panel in the player and Studio preview: remap keys with live apply (`webgame:controls`), conflict warnings, reset, saved per game on the device. A game-page "Controls" section and a one-time first-play hint.
  - The Studio game.json form gets a Controls fieldset. Desktop gets View → Controls (`CmdOrCtrl+Shift+K`).
- **User value**: accessibility and non-QWERTY layouts, and controls players can discover. Existing games get a visible controls hint with no re-upload (startup backfill).
- **Areas**: engine (`actions.ts`, `input.ts`, message, examples), backend (migration `0010_f009.sql`: `games.actions_json`, `games.controls_hint`; strict/lenient parsing; player page injection; startup backfill; no new crates), frontend (`controls.ts`, `ControlsPanel`, `KeyCaptureButton`, `ControlsSummary`, Studio form, templates), desktop (menu item).
- **Depends on**: nothing unshipped. Follow-ups: gamepad remapping and account sync of bindings (see F016).

### F010: Desktop offline library (M, proposed)
- **Pitch**: "Download for offline" on desktop caches a game's bundle and the engine locally, and plays it from a local player when the server is unreachable.
- **User value**: play on planes and trains, which is the desktop app's clearest advantage.
- **Areas**: desktop (Rust cache plus a local protocol), frontend (download toggle, offline library view), backend (none beyond the existing files).

### F011: Studio sprite tools (M, proposed)
- **Pitch**: an in-Studio pixel editor for small PNGs and a sprite-sheet slicer that previews frames and shows the `loadSpriteSheet` call to use.
- **User value**: creators can make art without leaving the browser.
- **Areas**: frontend only.

### F012: Engine bitmap fonts, 9-slice and UI widgets (M, shipped → [spec](features/F012-bitmap-fonts-and-ui-widgets.md))
- **Pitch**:
  - Bitmap fonts through the existing `drawText`/`measureText`: `assets.loadBitmapFont` (AngelCode BMFont text `.fnt` or JSON, with kerning), `assets.gridFont` for fixed-cell glyph sheets, and a built-in crisp 5×7 `pixel` font that needs no asset.
  - `NineSlice` + `renderer.drawNineSlice` (with a pixel-art `scale` and a shrink rule) and `assets.loadNineSlice`.
  - `engine.ui`: an immediate-mode `panel`/`label`/`button` helper with a theme. It takes mouse, touch, keyboard and gamepad input; menu navigation follows the game's F009 `up`/`down`/`confirm` actions, so remaps apply. Widgets are drawn before the F005 capture point.
  - `.fnt` becomes an allowed bundle extension (text). There is a "Menu & HUD" Studio template, a docs section, and Pixel Peaks gets a crisp HUD, a kerned title font, a 9-slice message box and a navigable title menu.
- **User value**: pixel-art games get sharp text at native resolution. Creators can use fonts from any BMFont exporter and get menus that work with mouse, touch, keys and controllers without hand-rolled code.
- **Areas**: engine (`bmfont.ts`, `pixelfont.ts`, `nineslice.ts`, `ui.ts`, renderer/assets/engine hooks, Pixel Peaks), frontend (`.fnt` as a Studio text type, template, docs page), backend (allowlist + MIME + tests only), desktop (folder opener allowlist). No migration, no endpoints, no new dependencies.
- **Depends on**: nothing unshipped (reuses F009 actions and the F005 capture point).

### F014: Desktop Studio: save to local folder and watch for changes (S, proposed; after F013)
- **Pitch**: for a project opened from a local folder (F013 `localFolder`), "Save to folder" writes Studio edits back to disk through a Rust command limited to the registered folder, and an optional file watcher auto-reloads on external changes.
- **User value**: desktop creators can mix Studio edits and their own editor without exporting zips or losing edits on reload.
- **Areas**: desktop (write command scoped to the F013 folder registry, `notify` watcher), frontend (Save button, auto-reload toggle). No backend changes.

### F016: Gamepad remapping, synced control bindings and device-aware prompts (M, shipped → [spec](features/F016-gamepad-remapping-and-sync.md))
- **Pitch**:
  - The F009 controls panel's gamepad column becomes two capture slots per action. The parent page captures the button through its own Gamepad API (standard-mapping controllers, with a baseline so held or "wake-up" presses never count). Changes apply to the running game at once through an optional `gamepad` field on `webgame:controls`.
  - Signed-in players' bindings (keys and gamepad) sync per user per game through `GET`/`PUT /api/games/{id}/controls`, so they follow the account between the web and desktop apps. The account copy wins on load unless this device has an unsynced change. Device-only bindings from F009 are uploaded on first sign-in. Anonymous players keep device storage.
  - Engine: `input.lastDevice` and `actionLabel(id, "auto")`, so prompts say "Space" or "A" depending on what the player last touched, plus a resume latch so a button held when the game resumes never fires `pressed`.
  - Migration `0020_f016.sql` (`control_bindings`), `Limit::Controls` (60 `PUT`/min), a 16 KiB body limit, strict validation and read-time filtering against the current actions.
- **User value**: controller players get the same accessibility as keyboard players, bindings survive a device or app switch, and games can show the right button in prompts. This is the first engine capability since F012.
- **Areas**: engine (gamepad overrides, `lastDevice`, label option, latch, examples), backend (table, two endpoints, limit), frontend (`gamepadCapture.ts`, `GamepadCaptureButton`, panel, sync hook, store extension), desktop (verification only).
- **Depends on**: F009 (shipped). The opt-in switch from the original pitch is dropped: sync is automatic for signed-in players, like cloud saves, and the panel footer says where bindings are saved.

### F017: Creator comment tools: pin, lock and "top" sort (S, shipped → [spec](features/F017-creator-comment-tools.md))
- **Pitch**:
  - The game owner (and admins) can pin one top-level comment, shown above all threads in every sort with a "Pinned" badge; pinning another replaces it after a confirmation.
  - Owners and admins can lock a thread: only they can still reply, hearts/delete/report keep working, and the thread says "Replies are turned off".
  - Anyone can sort threads by "Top" (hearts on the top-level comment, then newest); the choice is remembered per device.
  - No notifications for pins or locks in this round (the `pinned` kind moves to F018, which owns the notification table rebuild).
- **User value**: creators can keep an FAQ or known-issues answer visible and stop a thread that has gone off the rails, and the most useful tips surface first.
- **Areas**: backend (migration `0015_f017.sql`: `comments.pinned_at`, `comments.locked_at`, one partial unique index; `sort=top`; four pin/lock endpoints; `Limit::ThreadTools`; lock check in the guarded reply insert), frontend (sort toggle, pinned slot, Pin/Lock buttons, locked-thread UI), desktop (verification only). No engine changes.
- **Depends on**: F006 and F007 (shipped).

### F018: Notification controls: mutes, shared polling and "pinned" notifications (M, shipped → [spec](features/F018-notification-controls.md))
- **Pitch**:
  - "Mute notifications" for a game (game page) and "Mute thread" (top-level comments and `/notifications` items), stored server-side in `notification_mutes` and checked in the F007 write path next to the per-kind settings. Muting marks existing unread notifications in scope as read. A "Muted" list with Unmute in Settings (cap 500).
  - One polling tab per browser: tabs of the same user and server elect a leader with the Web Locks API, and only the leader polls `unread-count`, sharing results over `BroadcastChannel`. Without those APIs every tab polls as before.
  - A `pinned` kind ("Mia pinned your comment on Space Dodge") from F017's hook: once per comment, withdrawn if unpinned while unread, with a `pins` setting.
  - Migration `0017_f018.sql` rebuilds `notifications` and `notification_events` once, FK- and trigger-safe, without the `kind` CHECK, so later kinds (F021) need no rebuild.
- **User value**: creators of popular games keep the bell useful, players leave long threads behind, heavy users with many tabs make far fewer requests, and players learn when a creator featured their comment.
- **Areas**: backend (migration, five mute endpoints, write-path mute check and group dedupe, `pinned` kind, `threadId`, `Game.notificationsMuted`, `Comment.threadMuted`), frontend (tab coordinator, mute buttons, item mute action, Muted list, `pins` switch, `pinned` text), desktop (verification only). No engine changes.
- **Depends on**: F007 and F017 (shipped). Unblocks F021.

### F019: Engine UI widgets 2: slider, toggle, text field and list (M, shipped → [spec](features/F019-ui-widgets-2.md))
- **Pitch**:
  - `ui.slider` (drag, or left/right with hold repeat), `ui.toggle` (a labelled switch), a single-line `ui.textField` (caret, paste, `maxLength`, an `allow` filter) and `ui.list` (rows with a cursor, wheel and drag scrolling, and keyboard/gamepad movement that leaves the list at its ends). All follow the F012 theme, phase and navigation rules; the focused widget decides what each navigation intent does.
  - Value in, value out (`v = ui.slider(id, v, …)`), plus `ui.changed(id)` / `ui.committed(id)` so games save once per drag or per name entry.
  - `input.textEvents` (typed and pasted text, editing keys with repeat) and `input.keyboardCaptured`: while a field is editing, actions and `axis()` ignore the keyboard, so typing a name never moves the player or opens the pause menu.
  - The Menu & HUD template gets a SETTINGS screen with all four widgets; Ember Garden's settings use toggles and a new volume slider.
- **User value**: settings and name-entry screens without custom code, completing the F012 menu toolkit; controller and keyboard players get the same settings screens as mouse players.
- **Areas**: engine (`ui.ts`, new pure `uitext.ts`, `input.ts` capture, Ember Garden settings), frontend (template, docs subsection), backend and desktop (verification only). No migration, endpoints or messages.
- **Depends on**: F012, F009, F016 (all shipped). Resized from S to M: text input and keyboard capture are most of the work. Follow-up: F023 (on-screen keyboard).

### F021: Collection activity: feed items and notifications (M, shipped → [spec](features/F021-collection-activity.md))
- **Pitch**:
  - A F002 feed kind `collectionUpdated`: "Mia added 3 games to *Cozy games*", with up to 4 of the added games and the curator's notes. One item per collection per UTC day, for followers of the curator, plus a **Collections** tab on `/feed`.
  - A F007 notification kind `addedToCollection` for creators: "Mia added Space Dodge to *Cozy games*", linking to `/c/{id}`. Once per collection and game (F018 group dedupe), withdrawn if the game is removed while unread, with a `collections` setting; F018 game mutes apply.
  - Private collections never produce activity: adds to them write nothing, and making a collection private hides its items and notifications at read time. Events store the announced game ids, so games added while private never surface later.
  - Migration `0019_f021.sql` rebuilds `activity_events` once without the `kind` CHECK (nullable `game_id`, new `collection_id`/`game_ids`), so F015 and later feed kinds need no rebuild; `notifications` gains `collection_id`.
- **User value**: curators reach their followers, creators learn when players champion their games, and the feed gets people-driven discovery.
- **Areas**: backend (migration, `record_collection_added`, a third feed branch, notification kind, read-time collection filter, hooks in the add/remove endpoints), frontend (feed item and tab, notification text, OS text without the title, setting), desktop (verification only). No engine changes.
- **Depends on**: F002, F007, F008, F018 (all shipped).

### F020: Game comment settings: comments on / replies only / off, slow mode (S, shipped → [spec](features/F020-game-comment-settings.md))
- **Pitch**:
  - Per-game "Who can comment": everyone (default), replies only (no new threads; F017 locks still apply) or off. Existing comments always stay visible; hearts, delete, report, pin and lock keep working.
  - Optional slow mode: one comment or reply per user per game every 30 s, 1 min, 5 min, 15 min or 1 h. A rejected post never uses the slot, deleting a comment never resets it, and concurrent posts can't both get through.
  - The game owner and admins are exempt from both, like the F017 lock bypass, and can change the settings on the edit page ("Comments" panel) or from a ⚙ Settings dialog in the game page's Comments header.
  - Players see "Comments off", "Replies only" or "Slow mode · 5 min" badges, a closed note instead of the form, and a slow-mode countdown on their forms.
  - `PUT /api/games/{id}/comment-settings` (shares `Limit::ThreadTools`), `Game.commentSettings`, `CommentListPage.settings` (`canManage`, `waitSecs`), and a new 429 error code `slow_mode` with `Retry-After`.
- **User value**: creators of small or controversial games can pause discussion without deleting it, jam entries can close comments after the jam, admins can stop a pile-on, and busy games get calmer threads.
- **Areas**: backend (migration `0021_f020.sql`: two `games` columns without CHECK and `comment_post_times` with a backfill; mode and slow-mode steps in `create_comment` inside one transaction; the settings endpoint; `AppError::SlowMode`), frontend (`CommentSettingsForm`, `CommentSettingsDialog`, edit page panel, comment form states and countdown), desktop (verification only). No engine changes.
- **Depends on**: F006 and F017 (shipped).

### F022: Announce a collection when it goes public (S, retired: merged into F030)
- **Retired 2026-11-17.** A post with a collection attachment (F030) is the explicit way to share a collection with followers. It reaches the feed, can say why the list exists, and covers the "curate privately, then publish" flow without a hidden automatic announcement. The original pitch is kept below for history.
- **Pitch**: when a collection changes from private to public with at least one published game, followers get one `collectionShared` feed item ("Mia shared *Cozy games*: 8 games") instead of nothing, and creators of the games in it get the F021 `addedToCollection` notification (deduped per collection and game, so re-toggling never re-notifies).
- **User value**: the common "curate privately, then publish" flow reaches followers, which F021 deliberately skips.
- **Areas**: backend (one more activity kind, no rebuild; hook in `PATCH /api/collections/{id}`; a once-per-collection guard), frontend (feed item). No engine or desktop changes.

### F023: Engine on-screen keyboard for `ui.textField` (S, shipped → [spec](features/F023-on-screen-keyboard.md))
- **Pitch**:
  - An engine-drawn keyboard (a 10×5 grid: digits, QWERTY letters with caps-lock `SHIFT`, `' - _ .`, `SPACE`, `DEL`, `OK`) that is part of the field being edited, not a separate widget.
  - It opens when editing starts and `input.lastDevice` is `"touch"` or `"gamepad"`. Fields can set `keyboard: "auto" | "always" | "never"`. It hides as soon as the player types on a physical keyboard.
  - Gamepad: D-pad, `A` key, `B` cancel, `X` delete, `Y` space, `LB` shift, `Start` OK. Touch: tap keys (fire on release).
  - Keys the field's `allow` filter or `maxLength` reject are dimmed. It is sized and docked from the game resolution (top when the field is low), and drawn with the theme on top of the UI layer.
  - `ui.keyboardRect` lets games avoid it. Its events never reach `input.textEvents` or actions.
- **User value**: phone and controller players can enter names in every game that uses `ui.textField`, with no code changes. The Menu & HUD template drops its "Type your name with a keyboard" hint.
- **Areas**: engine (new pure `osk.ts`, `ui.ts` wiring, README, two test files), frontend (template hint removal, docs subsection, two tests; desktop tests in acceptance), desktop (verification only). Backend not dispatched. No migration (the next free number stays `0023`), no messages, no example changes.
- **Depends on**: F019, F016, F012 (all shipped). Follow-up: F025.

### F024: "Screenshot of your game" notifications for creators (S, shipped → [spec](features/F024-screenshot-notifications.md))
- **Pitch**:
  - A F007 kind `screenshotPosted` for the game owner: "Mia posted 2 screenshots of Space Dodge", with a 48 px preview of the newest shot, linking to `/games/{id}?section=screenshots`.
  - One unread notification per game; every screenshot is one event.
  - Written only for posts to published games by someone other than the owner.
  - A `screenshots` setting ("Screenshots of my games", default on). F018 game mutes apply.
- **Deletes**: each event references its screenshot (`ON DELETE CASCADE`), so deleting a screenshot removes it from the notification, read or unread. A notification left empty is deleted by the `0014` trigger, the F007 comment rule. This replaces the earlier "withdrawn while unread" idea.
- **User value**: creators notice community shots quickly, can thank players, set a good one as the thumbnail, or remove an inappropriate one.
- **Areas**:
  - backend: migration `0023_f024.sql` with `notification_events.screenshot_id`, the dedupe index swap and `notification_settings.screenshots`; the kind; the hook in `create_screenshot`; the batched `screenshot` read; `tests/f018.rs` normalisation.
  - frontend: summary, thumbnail, 📷 icon, switch.
  - desktop: one verification test, no source changes.
  - No engine changes.
- **Depends on**: F005, F007, F015, F018, F021 (all shipped).

### F026: "Your record was beaten" leaderboard notifications (S, proposed; after F024)
- **Pitch**: a F007 kind `recordBeaten` for the player who held **#1** on a game's all-time board (F001, per board direction) when another player takes the top spot: "Mia beat your best on Space Dodge (12,400)", linking to the game's leaderboard. One notification per (game, board) while unread, with the newest challenger. It has a `records` setting and F018 game mutes apply. Daily and weekly boards never notify, to avoid churn.
- **User value**: brings competitive players back to defend their spot, the strongest re-engagement loop leaderboards offer, and composes with F001 and F007 with no new UI surfaces beyond one notification text.
- **Areas**: backend (hook in the score-submit path after the F001 best update, kind, setting column), frontend (summary, setting switch). No engine changes.
- **Priority (2026-11-17)**: notification plumbing; moved below the platform items.

### F027: Featured screenshots (S, proposed; after F024)
- **Pitch**: game owners "Feature" up to 3 screenshots from their gallery (any author). Featured shots show first in the gallery with a "Featured" badge, and as a strip on the game page header. The author gets a F007 `screenshotFeatured` notification (once per screenshot, the F018 pin pattern).
- **User value**: creators curate the best community shots as their storefront, and players get recognition, which closes the loop F024 opens.
- **Areas**: backend (`screenshots.featured_at`, PUT/DELETE feature endpoints, kind), frontend (gallery badge and button, header strip, notification text). No engine changes.

### F025: On-screen keyboard 2: symbols page and accented letters (S, proposed; after F023)
- **Also (review 10, L2):** a way for touch players to cancel an edit (a ✕ key that reverts), and gamepad caret movement (for example LT/RT). Today OK and a tap outside both commit, and the caret can only be moved by pointer or physical keys.
- **Pitch**: a `?123` key switching the F023 keyboard to a symbols page (`! ? , : ; ( ) & @ # + = / *`), and a long-press or `RB` accent row for the letter under the cursor (é, ñ, ü…), shown only for glyphs the theme font has.
- **User value**: names and short messages beyond plain ASCII for phone and controller players, without bloating the default layout.
- **Areas**: engine (`osk.ts` pages, `ui.ts`), frontend (docs table). No backend or desktop changes.
- **Priority (2026-11-17)**: engine-only; moved to the bottom under the platform-first direction.

### F028: Public profiles 2: banner, links, profile sections and sharing (M, shipped → [spec](features/F028-public-profiles-2.md))
- **Pitch**:
  - A 3:1 profile banner (re-encoded server-side, `PUT`/`DELETE /api/users/me/banner`) and up to 3 validated links.
  - A redesigned header with plays and achievements totals.
  - Profile sections with clean URLs: Overview, `/u/{u}/games`, `/u/{u}/screenshots` and `/u/{u}/collections`.
  - Copy link, `/me`, and canonical-case URLs.
  - Profile reports with an admin "Clear profile" action. Desktop gets View → My Profile.
- **User value**: creators get a real public page with an identity and links to their other work. Every section is shareable, and non-creators get a meaningful Overview. Profiles become moderatable.
- **Areas**: backend (migration `0024_f028.sql`, banner pipeline, link rules, stats, `user` reports), frontend (profile shell, header, sections, settings, admin), desktop (menu item, test). No engine changes.
- **Depends on**: F002, F005, F008, F015 (all shipped). It is the foundation for F029 and F030.

### F029: Featured games on profiles (S, shipped inside F032 → [spec](features/F032-home-and-discover-2.md) § 0.12–0.15)
- **Folded into F032 (2026-11-19):** the creator spotlight shows a creator's own featured games first. Final shape: `PUT /api/users/me/featured` (`gameIds`, max 4, published at write time), `UserProfileResponse.featured` (published now, saved order, same for every viewer), a Featured row first on the Overview and a `FeaturedGamesDialog` picker (own published games + favorites, ↑/↓/Remove). The original pitch is kept below.
- **Pitch**: users feature up to 4 published games, their own or anyone's, as a "Featured" row at the top of their profile Overview, in their chosen order. A "Feature on profile" picker in the profile's Overview (own games + favorites, with Move up/down) and `PUT /api/users/me/featured` (`gameIds`, max 4, published at write time; unpublished or deleted games are hidden at read time). `UserProfileResponse.featured: GameSummary[]`.
- **User value**: creators lead with their best work instead of their newest. Players who don't make games can show their favourites. It composes with the F028 shell.
- **Areas**: backend (one table `profile_featured`, one endpoint, read-time filter), frontend (Overview row, picker dialog). No engine changes.

### F030: User posts (M, shipped → [spec](features/F030-user-posts.md))
- **Pitch**:
  - **Posts:** short text posts, optionally attached to one published game or one public collection, which is shown as a card. Bodies are 1–500 code points and up to 12 lines of plain text, using the F028 forbidden-character set. URLs that pass the F028 link rule are linked.
  - **Where they appear:**
    - a **Posts** section in the F028 profile shell (`/u/{u}/posts`, with the composer on your own profile);
    - a 3-post shelf on the Overview;
    - a permalink page `/p/{id}` with Copy link;
    - a `postCreated` feed kind and a Posts tab, for followers only.
  - **✎ Post about this** on game and collection pages opens the composer with the attachment prefilled (`?attach=`). This absorbs F022.
  - **Moderation:** authors delete their own posts and admins any post. Reports use `targetType: "post"` with `dismiss`/`delete`.
  - **Caps:** `Limit::Post` (10 per 10 min) and at most 25 posts in any 24 hours (guarded insert).
- **Decisions (2026-11-18)**:
  - Replies and hearts stay in **F031**: two tables, two notification kinds with settings and mutes, and a thread UI make a second M.
  - **F029 stays separate:** it is a clean S and should run next.
  - The composer has no attachment picker; that is **F039**.
  - F030 writes no notifications.
- **User value**: the first way to talk to followers that isn't tied to a game: dev logs, "new level coming", "check out this list". It makes profiles and the feed social.
- **Areas**:
  - backend: migration `0025_f030.sql` with `posts` and an `activity_events` rebuild for a `post_id` column (the F021 CHECK requires a game or collection), four endpoints, feed branch (d), report target, `stats.posts`;
  - frontend: composer, post card, Posts section and shelf, permalink, feed tab, entry points, admin rows;
  - desktop: verification test only.
  - No engine changes.

### F031: Post replies and hearts (M, shipped → [spec](features/F031-post-replies-and-hearts.md))
- **Pitch**:
  - Hearts on posts (public count, the viewer's state, not on your own post).
  - One flat thread of replies per post (oldest first, at most 200; "Replying to @name" for answers to a reply), shown on the permalink `/p/{id}` with `?reply={rid}` deep links. Cards everywhere else get the heart and a `💬 N replies` link.
  - "Turn off replies" for the author and admins (the F017 lock). Reply delete by its author, the post's author or an admin; `postReply` reports with "View in context".
  - Notifications `postReply` (post author and the `replyTo` user) and `postHeart` (author, actor dedupe, retract on un-heart), with `postReplies`/`postHearts` switches.
- **Decisions (2026-11-19)**:
  - The thread lives on the permalink only (no inline threads in the feed or profiles); it loads in one request (`perPage` max = cap = 200), so there is no paging UI.
  - No hearts on replies and no post mutes: both move to **F040**. Post mutes need a new mute target because `notification_mutes.game_id` is `NOT NULL`.
  - F029 is not folded in: this round already fills one frontend round; F029 runs next.
  - Migration `0026_f031.sql` adds tables, columns and triggers only (no rebuild), plus `reports.target_post_id` for the admin link.
- **Drift check (2026-11-19)**, after F030 and the review 11 fixes. Every code anchor in the spec still holds. Three additions:
  - **The server half of review 11 L1/L2** (spec § 0.20, API § "Review-fix additions (REVIEW-2026-11-18-11)"):
    - the shared forbidden set gains U+061C, U+115F, U+1160, U+180E, U+2028, U+2029, U+3164 and U+FFA0, so replies can't bypass the line cap;
    - `displayName` and `bio` get character checks.
  - **Review 11 L5**, the banner upload race (409 `conflict`).
  - **Per-post accessible names** on post Delete/Report.
- **User value**: posts become conversations, and creators hear back from their audience.
- **Areas**: backend (review 11 carry-over in `users.rs`, migration, `routes/post_replies.rs`, heart and lock handlers, two kinds, `Limit::PostReply`, report target, `remove_post` cascade), frontend (`HeartButton` generalised, `PostCard`, `PostThread`, `ReportButton.ariaLabel`, notification texts and switches, admin), desktop (verification test). No engine changes.

### F032: Home and discover 2 (M, shipped → [spec](features/F032-home-and-discover-2.md); F029 folded in)
- **Pitch**:
  - `/` becomes a sectioned discover page: hero, Featured (top rated, unchanged), Trending this week, New releases, Creator spotlight, Recently updated, Player collections and Browse by tag. Every section hides on error or when empty; an empty platform shows one "No games yet" state.
  - The full sortable grid moves to `/browse`, with a new "Recently updated" sort. Legacy `/?q=`, `?tag=`, `?sort=` and `?page=` URLs redirect there; the header search, the `Browse` links and game tag chips point there.
  - Creator spotlight: one F035 creator per UTC day (`day mod N` over creators by id), with up to 3 of their own games, featured ones first.
  - Player collections: public collections with at least 3 published games, most recently updated first.
  - F029 featured games on profiles (see F029).
- **Decisions (2026-11-19)**:
  - No carousel and no motion anywhere.
  - Admin curation moves to **F047**; the Featured block keeps its top-rated source.
  - "Popular collections" became "Player collections" (recently updated, ≥ 3 published games): collections have no popularity signal yet.
  - "New this week" became "New releases" (newest first, no time window), so the shelf is never empty on a quiet week.
  - No "Home" nav link: the logo is home, and F034 regroups the header.
- **User value**: visitors see variety and people, not one grid. Creators get a daily chance to be spotlighted and choose what leads their profile, and new and updated games get exposure.
- **Areas**: backend (migration `0027_f032.sql`, `sort=updated`, `GET /api/collections`, `GET /api/creators/spotlight`, `PUT /api/users/me/featured`, `UserProfileResponse.featured`), frontend (home sections, `/browse`, link moves, Featured row and picker), desktop (View → Home and Browse games). No engine changes.

### F033: Search page (M, shipped → [spec](features/F033-search-page.md); index half of F036 folded in)
- **Pitch**:
  - `/search?q=&type=` with link tabs **Games, People, Collections, Tags**, each with a result count (capped at "1k+"). The header search (and the menu sheet's) submits there, keeping the tab when already on `/search`.
  - **Games:** `GET /api/games?q=&sort=relevance` (new sort: title match, then tag, then description; ties by plays), with a link to sort and filter the same query in Browse.
  - **People:** every account, not just creators, by username or display name (`@` optional), ranked exact → prefix → substring, then by followers. Rows with Follow.
  - **Collections:** public collections with at least one published game, by title or description.
  - **Tags:** tags of published games with counts; with an empty query this is the **tags index** (by size or A–Z). `/tags` redirects to it, and the footer (`Tags`) and the home tag section (`All tags`) link to it.
  - Recent searches on the device (8, removable), popular tags in the start state, and no-result states that point to the tabs that do have results.
  - Desktop View → Search.
- **Decisions (2026-12-10)**:
  - Endpoints live under `/api/search/*` (`GET /api/search` counts, `/people`, `/collections`, `/tags`) instead of overloading `GET /api/users` and the F032 `GET /api/collections` explore list, whose rules (≥ 3 games, no `q`) stay as they are.
  - "Creators" became "People": players who post but never publish need to be findable too.
  - `LIKE` matching with ASCII case folding, `q` ≤ 100 characters, a shared `Limit::Search` (120/min per user or IP) and counts capped by `LIMIT 1001`. FTS5 is a later, contract-free swap.
  - People ranking reads a new trigger-maintained `users.followers_count` (migration `0028_f033.sql`) instead of a `COUNT` per matching user (the review 12 M1 lesson).
  - Tag tiles link to `/browse?tag=` until F036 ships tag pages.
- **User value**: people, lists and genres become findable from the box every page already has. Today search only covers games and lands on the Browse grid.
- **Areas**: backend (migration, `routes/search.rs` with four endpoints, `Limit::Search`, `sort=relevance`), frontend (`SearchPage`, `PersonRow`, `search.ts`, header search, `/tags` redirect, three links), desktop (View → Search, test). No engine changes.

### F034: Navigation and UI polish (M, shipped → [spec](features/F034-navigation-and-ui-polish.md); F037 folded in)
- **Pitch**:
  - **Header:** one home per link. The wide nav is Browse, Creators, Feed (signed in) and Studio. The user menu holds Profile, My games, Favorites, Collections, Settings, Moderation and Log out, and gains APG arrow-key navigation. `Make a game`, `Admin` and the doubled Feed, Studio and Upload entries go.
  - **Mobile menu sheet** (≤ 860 px): a right-docked `role="dialog"` with search and the groups Explore, Create, You and Pixelforge Arcade. It traps focus (`useModal`), closes on Escape, ✕, a backdrop tap or navigation, returns focus to ☰, locks page scroll, and doesn't animate under reduced motion.
  - **Footer:** a brand block and three columns: Play (Browse, Creators), Create (Studio, Docs, Upload), Arcade (About, Help, Report a problem).
  - **Shared building blocks:**
    - `PageHeader` with `Breadcrumbs`, on Edit game, Game stats and Followers/Following;
    - `PageError` (404 → not found, otherwise the error state) and `PageLoading`;
    - an `EmptyState`/`ErrorState` `headingLevel` prop and a "Can't reach the server" state for network errors;
    - adoption on a fixed list of pages.
  - **F037:** `/about` and `/help`, with ten FAQ topics deep-linkable as `?topic=`. Desktop Help → Help and FAQ and Help → About open them; About shows the desktop version and server.
- **Decisions (2026-11-19)**:
  - Tags stay out of the footer until F036 ships `/tags`.
  - Help deep links use `?topic=`, not `#`, because the desktop's HashRouter owns the fragment.
  - The native About dialog is replaced by `/about` (`PlatformConfig.aboutExtra`), so no Tauri permission is needed for the version.
  - Route-change focus management is split out as **F048**.
- **User value**: less hunting for pages, especially on phones. A consistent, accessible feel across the app, and newcomers can find out what the site is and how it works.
- **Areas**:
  - frontend: `nav.ts`, Layout, `MenuSheet`, `PageHeader`, `PageStates`, two pages, migrations, styles;
  - desktop: Help menu, `DesktopAbout`, tests.
  - No backend, migration or engine changes.

### F048: Route-change focus and page announcements (S, shipped inside F041 → [spec](features/F041-link-previews-and-route-focus.md) § 0.9–0.14; added 2026-11-19; split out of F034)
- **Folded into F041 (2026-12-13).** The final shape:
  - After the first `PUSH`/`POP`, a page change focuses the new page's first `#pf-main h1`. It waits up to 5 s, and is cancelled by a key or pointer press or the next navigation. It waits for open dialogs to close. With no `h1`, it focuses `#pf-main`.
  - `#pf-route-announcer` politely reads the title (without ` · Pixelforge Arcade`) whenever focus doesn't land on the `h1`.
  - Query-only changes are untouched. Profile-section changes keep focus on the section link and announce.
  - `<Outlet key={routeOutletKey(pathname)}>` makes every page change a fresh mount.
  - `useRouteFocusOptOut` on Help (topic), PostPage (reply), GamePage (comment) and ProfilePostsTab (after a delete). Autofocused fields keep focus.
- **Original pitch** (kept for history): on every client-side navigation, move focus to the new page's h1 (or `#pf-main` when there is none) and announce the document title through a polite live region, except for in-page query changes (sort, page, tabs) and Back/Forward scroll restoration. Pages that already manage focus (F031 reply links, F028 sections, the creators and notifications headings) opt out through a small `useRouteFocus` contract.
- **User value**: screen-reader and keyboard users hear where they landed after every link, instead of staying on the link they pressed or falling back to the top of the document.
- **Areas**: frontend (`Layout`, a hook, opt-outs on the pages that already focus). Desktop verification only.

### F035: Explore creators page (S, shipped → [spec](features/F035-explore-creators.md); ships with F031)
- **Pitch**:
  - `/creators` lists every user with at least one published game, as cards. Each card shows a banner, avatar, name, a 160-character bio excerpt, `games · plays · followers` and a Follow button.
  - Three sorts: "Popular" (followers, then plays), "Recently active" (latest first publish or bundle update) and "New creators" (first publish).
  - 24 per page, with numbered pages.
  - Backed by `GET /api/creators?sort=&page=&perPage=`. It is public, with no migration and no rate limit; `isFollowing` is per viewer.
  - Linked from the header, the footer, the feed's suggestions ("Explore all creators →") and desktop View → Creators.
- **User value**: a way to discover people to follow beyond the six feed suggestions, open to signed-out visitors too, and the F028 banners give it visual weight.
- **Areas**: backend (`routes/creators.rs`), frontend (`creators.ts`, `CreatorCard`, `CreatorsPage`, Layout and Feed links), desktop (menu item + test). No engine changes.
- **Decisions**:
  - Activity means making games: publishing and bundle updates. Posts, comments and screenshots don't count.
  - No game thumbnails on the cards.
  - Search stays in F033 and the spotlight in F032.

### F036: Tag pages (M with F045, shipped → [spec](features/F036-tag-pages-and-pinned-posts.md); the index half ships in F033)
- **Specced 2026-12-11, with F045 folded in.** The final shape:
  - `/tags/{tag}` has a `Tags › #tag` header with the count and Copy link, the six Browse sorts, a 24-per-page grid from `GET /api/games?tag=`, and **Collections with #tag games** (6 at a time).
  - Game page chips, home tag chips and the Search tag tiles and chips link there. Browse chips stay filters.
  - New endpoint `GET /api/tags/{tag}/collections`. Migration `0030_f036.sql` (with a covering `collection_games` index).
- **Narrowed 2026-12-10:** the tags index (every tag with its count, by size or A–Z) is the Tags tab of the F033 search page, served by `GET /api/search/tags`, and `/tags` redirects there. What remains is below.
- **Pitch**: `/tags/{tag}` is a tag page with its own header (`#puzzle · 12 games`), the sortable game grid for that tag, and the public collections that feature its games. Tag chips, F033 tag tiles and game page tags link there instead of `/browse?tag=`; `/browse?tag=` keeps working.
- **User value**: browsable genres with shareable, clean URLs, and collections surface next to the genre they belong to.
- **Areas**: backend (`GET /api/tags/{tag}/collections`), frontend (one page, link changes). No engine changes.

### F037: About and Help pages (S, specced inside F034 → [spec](features/F034-navigation-and-ui-polish.md) § 0.10–0.13)
- **Folded into F034 (2026-11-19):** `/about` (four sections and a host "This app" section) and `/help` (ten topics, `?topic=` deep links). Desktop Help → About opens `/about` instead of the native dialog. The original pitch is kept below.
- **Pitch**: `/about` (what Pixelforge Arcade is, how to play, make and share, and links to the Studio and docs) and `/help` (an FAQ on accounts, uploading, controls, screenshots, collections, reporting and desktop), with anchors that the footer and empty states link to. Static content in the UI package. The desktop's Help → About opens `/about`.
- **User value**: new visitors understand the site, and common questions stop being dead ends.
- **Areas**: frontend (two pages, footer links), desktop (menu wiring).

### F038: Images in posts (M with F039, shipped → [spec](features/F038-images-in-posts-and-composer-2.md); after F030)
- **Specced 2026-12-13, with F039 folded in.** The final shape:
  - Up to **4** images per post (not one), uploaded first through `POST /api/post-images` (PNG/JPEG/WebP ≤ 2 MB, 64–4,096 px, `Limit::PostImage` 30/hour, F005 slots and refunds). `POST /api/posts` then takes `images: [{ id, alt }]`. Unposted uploads expire after 24 h, with at most 8 per user, and `DELETE /api/post-images/{id}` discards one.
  - Re-encoded with the EXIF orientation applied, the longer side scaled to ≤ 2,048, a 960 px thumbnail, and no metadata. Stored in `data/post-images/` and served at `/media/post-images` with the screenshot headers.
  - Optional one-line alt text (≤ 400). Image-only posts are allowed.
  - Every `PostCard` shows a 1–4 grid with a lightbox. Admin post report rows show the first image, and deleting a post deletes its files. F041 post previews use the first image.
  - Migration `0032_f038.sql` (`post_images` and three indexes).
  - "Attach a screenshot from your gallery" moved to **F051**.
- **Original pitch** (kept for history): one optional image per post (the F005 re-encode pipeline, a thumbnail in the feed, the lightbox on the permalink), or "attach a screenshot" from your own F015 gallery.
- **User value**: dev-log posts with work-in-progress art, and sharing a favourite moment with followers.
- **Areas**: backend (post image column + storage), frontend (composer attach, card image). No engine changes.

### F039: Post composer 2: attachment picker and drafts (S, shipped inside F038 → [spec](features/F038-images-in-posts-and-composer-2.md) § 0.11, § 0.13–0.14)
- **Folded into F038 (2026-12-13).** The final shape:
  - `📎 Attach` opens a dialog with **Games** (your published games and favorites, or a search through `GET /api/games?q=&sort=relevance`) and **Collections** (your public collections, or a search through `GET /api/search/collections`) tabs.
  - Drafts live in `localStorage["webgame.posts.draft.{userId}"]` (in try/catch), holding the text and attachment but never images. They are restored with `Draft restored. Discard draft`, `?attach=` wins over them, they're dropped after 30 days, and they're removed on post, discard and logout.
- **Original pitch** (kept for history):
  - An **Attach** button in the F030 composer opens a dialog with two tabs:
    - **Games:** search published games by title through `GET /api/games?q=`, plus your favorites;
    - **Collections:** your public collections from `GET /api/users/me/collections`.
  - The unsent text and attachment are kept as a draft per device, restored when you come back, and cleared after posting.
- **User value**: attaching no longer requires visiting the game or collection page first, and a half-written dev log survives a page change.
- **Areas**: frontend only (dialog, composer, local draft). No backend changes: F030's `POST /api/posts` already takes either id.

### F040: Post threads 2: mute a post and hearts on replies (S, shipped 2026-12-21 → [spec](features/F040-post-mutes-reply-hearts-and-blocks-2.md); one M round with F042b)
- **Specced 2026-12-21.** The shape:
  - **Post mutes:** a new `post_mutes` table, `PUT`/`DELETE /api/notifications/mutes/posts/{postId}`, and `Post.notificationsMuted` on `GET /api/posts/{id}` only. A mute silences every notification whose `postId` is the post (`postReply`, `postHeart`, `postReplyHeart`, post and reply `mention`) and marks the unread ones read. Post rows join `GET /api/notifications/mutes`, and one cap of 500 now covers games, threads and posts.
  - **Reply hearts:** `post_reply_hearts`, `post_replies.hearts`, `PUT`/`DELETE /api/post-replies/{id}/heart` (`Limit::Heart`, 403 on a block with the reply's author), `PostReply.hearts`/`myHeart`, and the kind `postReplyHeart` (per reply, actor dedupe) under the existing `postHearts` switch.
  - **UI:** `Mute post` on the permalink, `Mute this post` on notification rows, post rows in Settings → Muted, and a heart on every reply.
  - Migration `0036_f040.sql`.
- **Original pitch** (kept for history): "Mute notifications" on a post (permalink and `/notifications` items), stored as a new post mute target and listed in Settings → Muted, suppressing `postReply`/`postHeart` (and, after F046, `mention` in that post and its replies) for that post. Hearts on post replies (`post_reply_hearts`, a heart on each reply, a `postReplyHeart` notification or a merge into `postHeart`, decided in the spec).
- **User value**: participants in a busy thread can step away, and replies get the same "+1" as comments.
- **Areas**: backend (mute target: `notification_mutes` needs a nullable `game_id` or a separate table, plus `NotificationMute` gaining a post variant; reply hearts), frontend (mute buttons, Muted list rows, reply hearts). No engine changes.

### F041: Link previews: Open Graph and Twitter cards for shared links (M with F048, shipped → [spec](features/F041-link-previews-and-route-focus.md); added 2026-11-19)
- **Specced 2026-12-13, with F048 folded in.** The final shape:
  - `src/previews.rs` matches `/games/{id}`, `/u/{u}` (and its four sections), `/p/{id}`, `/c/{id}` and `/tags/{tag}`. It swaps an escaped `<title>`/`<meta>`/canonical block into `index.html` between `<!-- pf:meta -->` markers. Unknown and hidden targets get the file unchanged.
  - Absolute URLs and images use the existing `PUBLIC_ORIGIN` (not a new `PUBLIC_BASE_URL`). Without it there are no URLs or images.
  - Six fixed-plan statements and the tags snapshot. A 60 s cache, cleared on unpublish, delete and moderation.
  - Post images come from a visible attachment, else the author's avatar. Tag images come from the newest published tagged game with a thumbnail.
  - No migration and no endpoints.
- **Original pitch** (kept for history):
  - When the server serves the SPA (`WEB_DIST` set), it injects `<title>`, `og:title`, `og:description`, `og:image`, `og:url` and `twitter:card` meta tags into `index.html` for these routes:
    - `/games/{id}`: title and description, with the thumbnail as the image;
    - `/u/{u}`: name and bio, with the banner or else the avatar as the image;
    - `/p/{id}`: the author and the first 200 characters of the body, with the attachment's image;
    - `/c/{id}`: title and description, with the cover as the image;
    - `/tags/{tag}` (after F036): `#tag · N games`, with the top game's thumbnail as the image.
  - Unknown or private targets (unpublished games, private collections) get the default site tags, so nothing leaks.
  - Absolute URLs come from a new `PUBLIC_BASE_URL` setting (no tags when it is unset).
  - Values are HTML-escaped, there is a small in-memory cache, and the SPA itself is unchanged.
- **User value**: every Copy link and Share button added in F008/F028/F030 produces a rich card in chat apps and social sites instead of a bare URL, which is the main way a small platform grows.
- **Areas**: backend (an SPA fallback handler with per-route lookups, config, tests). There are no API endpoints, no frontend changes beyond a static default `og:` set in `apps/web/index.html`, and no desktop changes (desktop share links already point at the server).

### F042: Block users (M as F042a, shipped → [spec](features/F042-block-users.md); added 2026-11-19; after F031)
- **Specced 2026-12-14, split into F042a (this round) and F042b.** The F042a shape:
  - `PUT`/`DELETE /api/users/{username}/block`, `GET /api/users/me/blocks` (20 per page) and `GET /api/users/me/blocks/ids`, plus `UserProfileResponse.blocked`. Migration `0033_f042.sql` (`user_blocks`).
  - **No interaction, both ways:** follow, post and comment hearts, post replies, comments on the other's games or in their threads, screenshots to their games, collection adds, and post attachments. All get 403 `You can't interact with this user`. No notifications of any kind are written either way.
  - **At block time:** follows are removed both ways, and the blocked user's events are purged from the blocker's inbox. Hearts and counts are kept. Unblock restores nothing.
  - **Hiding, one way:**
    - the server filters feed branch (b), suggestions (both ways), people search, Explore creators (with a correct `total`) and the spotlight;
    - the client collapses posts, replies, comments and screenshot tiles with `Show`, and a blocked profile sits behind `View profile`.
  - Admins can block and be blocked, and moderation is never limited. 1,000 blocks at most, with `Limit::Block` (60 per 10 minutes).
  - **Changed from the pitch:**
    - blocking from post, reply and comment menus moves to F042b;
    - followers lists aren't filtered (F042b shows `Blocked` there);
    - the cap of 1,000 is kept;
    - the 403 is one shared message instead of per-endpoint texts.
- **Original pitch** (kept for history):
  - **Block** on any profile, or from a post, reply or comment menu. While A has blocked B:
    - B can't follow A (an existing follow is removed);
    - B can't reply to A's posts or comment threads, or heart A's posts and comments;
    - B can't mention A (F046);
    - A never gets notifications caused by B;
    - B's posts, replies and comments are collapsed for A ("Hidden: you blocked @b · Show");
    - B is filtered out of A's feed, followers lists and Explore creators.
  - Settings → Blocked lists blocked users (cap 1,000) with Unblock. Blocking is private: B is never told and sees generic 403 `forbidden` texts.
- **User value**: with posts and replies (F030/F031) players talk to each other directly. A personal block is the basic safety tool every social platform needs, and it doesn't wait for an admin.
- **Areas**: backend (`user_blocks` table, `PUT`/`DELETE /api/users/{u}/block`, `GET /api/users/me/blocks`; checks in the follow, reply, comment, heart and notification write paths and read-time filters), frontend (block buttons, collapsed items, Settings list), desktop (verification). No engine changes.

### F042b: Block users, part 2 (S, shipped 2026-12-21 with F040 → [spec](features/F040-post-mutes-reply-hearts-and-blocks-2.md) § 0.10–0.12; added 2026-12-14; split out of F042)
- **Specced 2026-12-21, as one round with F040.** The shape:
  - `Block` (`Block @{u}`) next to `Report` on posts, post replies and comments, opening the F042a dialog from one app-level host (`BlockActionProvider`). After a block, every item by that user on the page collapses, and focus lands on the placeholder's `Show`.
  - Explore collections (a per-request exclusion over the snapshot, which now keeps owner ids) and collection search (a `NOT EXISTS` on the owner, `LIKE` and FTS forms) leave out blocked curators, with correct totals.
  - **Changed from the pitch:**
    - tag pages and the game page shelf collapse the cards in the client (`Show collection`) instead of filtering, so the F050 snapshot and the shelf totals stay viewer-independent;
    - follow lists had no Follow buttons, so rows gain them (`isFollowing` from the server), showing `Blocked` for blocked users and `You` on your own row.
- **Original pitch** (kept for history):
  - A `Block @name` action next to `Report` on posts, post replies and comments (the F042a dialog; hidden on your own items).
  - Blocked curators' collections are left out of Explore collections (a per-request exclusion over the snapshot, like F042a creators), collection search, tag pages and the game page "Featured in collections" shelf, with correct totals.
  - Rows for blocked users in follower and following lists show `Blocked` instead of `Follow`.
- **User value:** you can block straight from the reply that upset you, and a blocked user's lists stop appearing next to your games.
- **Areas:** backend (three collection read filters in the review-13 forms, the explore exclusion, a plan test), frontend (an action on three item components, the follow list rows), desktop (verification). No engine changes.
- **Depends on:** F042a.

### F043: Continue playing and play history (M, shipped → [spec](features/F043-continue-playing-and-game-posts.md); F044 folded in)
- **Specced 2026-12-11.** The final shape:
  - A signed-in **Continue playing** shelf, the first section after the hero. It shows 4 games with "Played 2 days ago", a "New version" badge when the game was updated since your last play, and `Play history →`.
  - A private `/me/history` page (24 per page) with Remove per game and Clear history, linked from the account menu (`Play history`) and desktop View → Play History.
  - Endpoints: `GET`/`DELETE /api/users/me/history` and `DELETE /api/users/me/history/{gameId}`. There is no separate `/recent`: the shelf uses `perPage=4`.
  - History lives in a new `play_history` table, upserted on every signed-in `POST /play` (also when deduplicated) and backfilled from `play_events`. Removing history never touches plays or stats.
  - Migration `0029_f043.sql`.
- **Original pitch** (kept for history):
  - Signed-in players get a "Continue playing" shelf at the top of the home page: up to 8 games they played most recently, from the existing F003 `play_events` with `user_id`. Each card shows "Played 2 days ago" and an "Updated since you played" badge when `lastUpdatedAt` is later (F004).
  - A `/me/history` page lists everything played, with "Remove from history".
  - `GET /api/users/me/recent?limit=8`, `GET /api/users/me/history?page=` and `DELETE /api/users/me/history/{gameId}`, plus a `play_events(user_id, created_at)` index.
  - Unpublished games are hidden unless you own them.
- **User value**: returning players are one click from their game, and the updated badge turns F004 changelogs into a reason to come back.
- **Areas**: backend (migration with an index, three endpoints), frontend (home shelf, history page), desktop (verification). No engine changes.

### F044: Posts about this game, on game pages (S, shipped inside F043 → [spec](features/F043-continue-playing-and-game-posts.md) § 0.9–0.10)
- **Folded into F043 (2026-12-11).** The final shape:
  - **Where it shows:** "Posts about this game {n}" on game pages, between the collections shelf and Comments, and "Posts about this collection {n}" on public collection pages, after the games.
  - **Cards:** 5 posts at a time with `Show more posts`. They are `PostCard`s without the repeated attachment card, with a `Creator`/`Curator` badge on the owner's posts. The section is hidden when there are no posts.
  - **Endpoints:** `GET /api/games/{id}/posts` and `GET /api/collections/{id}/posts`. They follow the target's visibility rule (404 when hidden), use per-target `(…, created_at DESC, id)` indexes, and have no rate limit.
- **Original pitch** (kept for history):
  - A "Posts" section on every game page lists public posts with that game attached (F030), newest first, 5 at a time with "Show more". It uses the F030 `PostCard`, with F031 hearts and reply links.
  - The owner's own posts get a "Creator" badge, so dev-log posts read as news.
  - Collection pages get the same section for posts that attach the collection.
  - `GET /api/games/{id}/posts` and `GET /api/collections/{id}/posts`, which follow the target's visibility rules (404 when it is hidden).
- **User value**: "✎ Post about this" stops being a dead end. Players see the creator's updates and other players' takes where they decide to play, and creators get a news feed on their game page for free.
- **Areas**: backend (two list endpoints and an index on `posts(game_id, created_at)` / `posts(collection_id, created_at)`), frontend (a section on two pages). No engine changes.

### F045: Pin a post to your profile (S, shipped inside F036 → [spec](features/F036-tag-pages-and-pinned-posts.md) § 0.6–0.8)
- **Folded into F036 (2026-12-11).** The final shape:
  - `posts.pinned_at` with a unique partial index per author (not `users.pinned_post_id`), and `PUT`/`DELETE /api/posts/{id}/pin` (author only, shared `Limit::ThreadTools`).
  - `Post.pinned` and `UserProfileResponse.pinnedPost`.
  - The pinned card shows first, labelled `Pinned`, in the Posts section and the Overview shelf. `Pin to profile`/`Unpin` appear only in your own Posts section, and replacing a pin asks first.
  - The post list order is unchanged.
- **Original pitch** (kept for history):
  - Authors pin one of their posts. It shows first in their Posts section and the Overview shelf, with a "Pinned" badge.
  - Pinning another post replaces it after a confirmation (the F017 pin pattern).
  - `PUT`/`DELETE /api/posts/{id}/pin` (author only), `Post.pinned`, and `UserProfileResponse.pinnedPost`.
- **User value**: creators keep an introduction, an FAQ or their best dev log at the top, which composes with F029 featured games.
- **Areas**: backend (`users.pinned_post_id` with `ON DELETE SET NULL`, two endpoints, list ordering), frontend (pin action in the card menu, badge, ordering). No engine changes.

### F046: @mentions in posts, replies and comments (M, shipped → [spec](features/F046-mentions.md); added 2026-11-19; after F031 and F042a)
- **Specced 2026-12-15.** The final shape:
  - The grammar is shared by the server and the client (3–24 name characters, explicit left boundaries, no `@` after the name, and never in a word containing `://`). Matching is case-insensitive, with 5 distinct names per item.
  - Mentions are resolved at write time into `post_mentions`, `post_reply_mentions` and `comment_mentions` (migration `0034_f046.sql`) and returned as `mentions: UserRef[]` on every `Post`, `PostReply` and `Comment`. There is no backfill.
  - The kind `mention` has `Notification.mentionIn` and a `mentions` setting. There is one notification per item, skipped for users who already get `postReply`/`comment`/`reply` for it and for comments on unpublished games. Deletes withdraw it through cascades.
  - `GET /api/mention-suggestions` (a username prefix match: exact first, then followed users; both-way block filter; 8 at most), with `Limit::MentionSuggest` (120 per minute) and `Limit::MentionNotify` (50 notifications per hour per author, silent).
  - **Changed from the pitch:** the cap of 5 bounds candidates, not notifications only. Captions are out. Post and reply mentions can't be muted until F040.
- **Original pitch** (kept for history):
  - `@username` in post bodies, F031 replies and F006 comments is linked to the profile when the user exists. The client parses it, and the server returns the resolved `mentions: UserRef[]`, so renamed or deleted users stay plain text.
  - Mentioned users get a `mention` notification ("Mia mentioned you in a post"), at most 5 per item, never for edits (there are none), with a `mentions` setting. F042 blocks and F018 mutes apply.
  - **F042 rules (fixed by the F042 spec § 0.18):**
    - mentions go through `try_notify`, so no `mention` is written when a block exists either way;
    - text mentioning a blocked user is still accepted and still links;
    - the autocomplete leaves out users the author blocked and users who blocked the author.
  - The composer suggests usernames after `@` (people you follow first).
- **User value**: people can pull a friend or a creator into a conversation, which makes posts and threads social rather than broadcast.
- **Areas**: backend (a mention parser shared by three write paths, `post_mentions`/`comment_mentions` tables, a notification kind and setting), frontend (linkify extension, notification text, autocomplete), desktop (verification). No engine changes.

### F047: Curated home picks (S, shipped db234b9 → [spec](features/F051-screenshot-posts-and-home-picks.md), Part B; one round with F051; added 2026-11-19; split out of F032)
- **Specced 2026-12-23.** Changes from the pitch:
  - **Endpoints:** `GET /api/home/featured` (not `/api/featured`, which reads like F029's profile featured games) returns `{ items: [{ game, source: "pick" | "topRated" }] }`; `GET`/`PUT /api/admin/home-picks` (not `/api/admin/featured`) with the F029 count and duplicate messages.
  - **Hidden picks stay saved:** an unpublished pick is hidden on the home page, shown as `Hidden: unpublished` to admins, and may stay in a PUT, so reordering never fails because of it. New ids must be published.
  - **Admin list:** a `/admin/home-picks` page (search, `Add`, `Move up`/`Move down`, `Remove`, saved on each action), linked from the Moderation header, instead of a section inside the reports queue.
  - **Game page:** an admin-only `Home page` panel in the sidebar (`Feature on home` / `Remove from home`, `Manage home picks`).
  - **Badges:** `Staff pick` on picks (hero and side items), `#1 top rated` on a top-rated hero. A 404 falls back to `sort=top`. No notification (F061).
  - Migration `0043_f047.sql` (`home_picks`).
- **Pitch**:
  - Admins choose up to 4 games for the home page's Featured block, in order: `GET /api/featured` (public) and `PUT /api/admin/featured` (`gameIds`, published at write time; hidden at read time when unpublished). Empty slots fill with the current top-rated games, skipping duplicates.
  - An admin-only "Feature on home" / "Remove from home" button on game pages, and a "Home picks" list with ↑/↓/Remove on `/admin`.
  - The block's badge reads "Staff pick" for curated games and "#1 top rated" for the fallback.
- **User value**: the platform can promote jam winners, new creators and seasonal games instead of whatever rates highest, which keeps the top of the home page fresh.
- **Areas**: backend (one table, two endpoints, `AdminUser`), frontend (`Featured` source, game page button, admin list), desktop (verification). No engine changes.
- **Depends on**: F032.

### F051: Share a screenshot as a post (S, shipped db234b9 → [spec](features/F051-screenshot-posts-and-home-picks.md), Part A; one round with F047; added 2026-12-13; split out of F038)
- **Specced 2026-12-23.** Changes from the pitch:
  - **Its own path:** `POST /api/post-images/from-screenshot` with `{ screenshotId }` (JSON), not a JSON variant of the multipart upload.
  - **Re-encoded, not copied byte for byte:** screenshots can be 4,096 px with 480 px thumbnails, and post images are at most 2,048 px with 960 px thumbnails, so the stored file goes through `process_post_image` (the F005 slots and the F038 refund rules). The image is an independent copy.
  - **Rules:** the author only; screenshots of published games or their own games; one 404 otherwise. The response adds `alt` (the caption, when it passes the alt rules) and `gameId` (published games only).
  - **UI:** `From screenshots` next to `Add images` (a multi-select picker), not a tab in the attach dialog; `Share as a post` in the lightbox opens `/u/{me}/posts?screenshot={id}` and attaches the game.
  - No migration and no new rate-limit bucket (`Limit::PostImage` is shared).
- **Pitch**: a **Screenshots** tab in the F039 attach dialog (or `Add images → From my screenshots`) lists your F015 screenshots. Picking one creates a pending post image server-side by copying the stored file (`POST /api/post-images` with `{ screenshotId }` instead of a file; no decode, the same `Limit::PostImage` and pending cap), with the caption as the default alt text. The lightbox gains `Share as a post`, which opens your composer with the image added.
- **User value**: the F005 📷 button becomes a one-step way to share a moment with followers, instead of download-then-upload.
- **Areas**: backend (a JSON variant of the upload endpoint, a file copy), frontend (picker tab, lightbox action), desktop (verification). No engine changes.
- **Depends on**: F038.

### F049: Full-text search indexes (S, shipped 2026-12-21 → [spec](features/F049-search-fts-and-query-costs.md); added 2026-12-11 from review 14; F050 and F052 folded in)
- **Specced 2026-12-18.** The shape:
  - **Tables:** `games_fts(title, description, tags)` and `collections_fts(title, description)`, FTS5 with `trigram case_sensitive 0`, keyed by the base rowid. Eleven triggers keep them in sync, and a startup check repairs them.
  - **Used for:** `GET /api/games?q`, the games and collections counts of `GET /api/search`, and `/api/search/collections`, for terms of 3 or more code points.
  - **Results identical:** every candidate is re-checked with today's `LIKE` predicate, and orders are unchanged. Short queries keep today's statements.
  - **Not used for:** people and filtered tag search, which were measured and stay on `LIKE`.
  - **Gate and limits:** unchanged.
- **User value**: searches that find nothing, or little, answer at once instead of scanning the catalogue, so the search page stops showing `Search is busy` under load. Nothing changes for the results players see.
- **Areas**: backend only (migration `0035_f049.sql`, `src/fts.rs`, `routes/games.rs`, `routes/search.rs`, plan and cost tests).

### F050: Tag collections cost (S, shipped 2026-12-21 with F049 → [spec](features/F049-search-fts-and-query-costs.md) § 0.9; added 2026-12-11 as an F036 follow-up)
- **Specced 2026-12-18 as a snapshot.**
  - **Diagnosis:** the "pool connections are 4× slower" observation couldn't be reproduced. The top-tag total took 228–255 ms on every connection type in a scratch reproduction, so the cost is intrinsic to aggregating the tag's (game, collection) pairs.
  - **The snapshot:** the 16 tags with the most games keep their first 480 collection ids and the exact `total`, refreshed every 5 creators ticks (300 s by default).
  - **Serving:** rows are re-checked at request time, so private or deleted collections vanish at once. No search permit is taken.
  - **Live path:** other tags and deeper pages stay live and gated.
- **User value**: popular tag pages load their collections at once and never fail with 503. A tag page view no longer competes with searches for a permit.
- **Areas**: backend only (`src/tag_collections_snapshot.rs`, `routes/tags.rs`, the refresh loop).

### F052: Feed and comments cost (S, shipped 2026-12-21 with F049 → [spec](features/F049-search-fts-and-query-costs.md) § 0.10–0.11; added 2026-12-18 from the F046 cost run)
- **Pitch:** at the F046 scale, the 50-item feed took 83 ms and the comments page 36.5 ms (16.9 ms warm).
  - **Feed:** `FEED_SQL` dominates. Branch (a) read every followed user's posts from the table to reject them. The fix is an `(actor_id, kind, id DESC)` index that replaces `(actor_id, id DESC)`, plus a game-kinds bind for branch (a). Target ≤ 45 ms; scratch 104 → 41 ms.
  - **Comments:** the counts query dominates. It read every comment row of the game. Counts now come from the three existing comment indexes. Target ≤ 6 ms; scratch 12.7 → 0.3 ms for the statement.
  - **Mentions:** the "with mentions" difference was measurement order, not mentions.
- **User value**: the feed of a player who follows many people, and the comments of a busy game, load in a fraction of the time.
- **Areas**: backend only (`routes/feed.rs`, `routes/comments.rs`, the index in `0035_f049.sql`, four plan-test index names).

### F053: Edit posts and replies (S, shipped 2026-12-22 → [spec](features/F053-edit-posts-and-replies.md); added 2026-12-18)
- **Specced 2026-12-22.** Changes from the pitch:
  - **Own bucket:** `Limit::PostEdit` (30 per 10 min, shared by post and reply edits) instead of `Limit::Post`/`Limit::PostReply` tokens, so editing never uses up posting.
  - **Concurrency:** `baseEditedAt` in the request, 409 on a mismatch.
  - **Mentions:** added users are notified with group dedupe, so an edit can never notify someone twice about one item; removed users' unread notifications are withdrawn (tombstoned), and restored if the name comes back.
  - **Replies:** edits follow the create block check and lock rule. `canEdit` on `Post` and `PostReply`.
  - **Moderation:** `reports.target_text` keeps the whole reported body; `Report.targetEditedAt` flags edits after the report.
  - **Comments:** left out (F057).
- **Pitch**:
  - Authors can edit a post's body (and alt texts) or a reply's body for **24 hours** after posting, through `PATCH /api/posts/{id}` and `PATCH /api/post-replies/{id}`. The same validation as create applies, with `Limit::Post`/`Limit::PostReply` tokens.
  - Edited items show `Edited` with the edit time as a tooltip, and `Post.editedAt`/`PostReply.editedAt` are returned. There is no edit history.
  - F046 mentions are re-resolved on save. Only names that weren't mentioned before notify, and removed names withdraw their unread `mention` notification.
  - Attachments and images can't be changed (delete and repost).
  - Admins can't edit. They delete, as today.
- **User value**: typos and wrong links no longer mean deleting a post and losing its hearts and replies. It is the most common request on any posting platform.
- **Areas**: backend (two endpoints, `edited_at` columns, mention diff), frontend (an `Edit` action on `PostCard` and the reply item, an inline editor reusing `PostComposer`'s field and autocomplete), desktop (verification). No engine changes.
- **Depends on**: F030, F031, F038, F046.

### F062: Opaque notification ids (S, shipped bc39e71 → [spec](features/F058-post-with-a-tag-and-opaque-notification-ids.md), Part B; one round with F058; proposed 2026-12-22 as "Follow-up: opaque notification ids", from review 18 / F054)
- **Specced 2026-12-23.** Decisions:
  - **A stored random id:** `notifications.public_id` holds 24 lowercase hex characters (96 bits), unique. It's set by both production inserts, with a backstop `AFTER INSERT` trigger, and backfilled by migration `0044_f062.sql`. Coalescing keeps it. Internals keep the rowid.
  - **Order and keyset:** `updatedAt desc, id desc` with the public id as the tie-break. `idx_notifications_recipient_updated` is rebuilt under the same name, ending in `public_id DESC`. The cursor is `(updatedAt, public id)` through `src/cursor.rs`.
  - **No client break:** the shape is unchanged (`id: string`), and shipped web and desktop builds treat it as opaque.
  - **Transition:** legacy decimal ids in `POST /api/notifications/read` and legacy cursors are still accepted. They match only the caller's rows, and a legacy cursor needs no lookup. A bad id now gets 400 `Each id must be a notification id`.
  - **Tests:** a plan test and a cost test (1,000,000 rows, absolute budgets, a 20 s migration replay).
  - **Later:** remove the legacy branches (parser only) in a cleanup round.
- **Pitch:** `Notification.id` is the AUTOINCREMENT rowid, so a user can infer site-wide notification volume from their own ids. Make it an opaque per-row id (API change for `Notification.id` and the cursor key), keeping order and paging. Small backend + client round.

### Follow-up: feed cost headroom (S, done 2026-12-23, committed `9ecfef2` → [ARCHITECTURE § Feed cost round](ARCHITECTURE.md#feed-cost-round); added 2026-12-23 at the F059 gate)
- **Status (2026-12-23):** done, backend only, with no response change. `f049_cost` `feed limit 50` 43.8 → 7.0 ms (budget 45 → 15). F059 no-tags feed 46.7 → 7.0 ms (60 → 15), `feed_tags_sql(50)` 7.9 → 3.9 ms (15 → 8), 50-tag feed 60.7 → 15.4 ms (80 → 32).
  - **Migration `0046_feed_cost.sql`:** `idx_activity_actor_feed (actor_id, id DESC, kind, game_id, post_id)` replaces `idx_activity_actor_kind_id`.
  - **`FEED_SQL`:** the followed branches (a), (c) and (d) are one branch with a per-kind `CASE`, giving one seek per followed user, kind filtering in the index and `EXISTS` probes (no Bloom filter). It now has **two** branches, which matters for F063.
  - **`feed_tags_sql`:** the arms are a `UNION` merge that stops at `limit + 1` distinct ids, with `via_tag` recomputed per picked row.
  - **Review 20 M1 (2026-12-23, after `97f3f80`):** the Games tab with followed tags walked every post of each followed tag. Migration `0048_tag_activity_kind.sql` adds a partial `gamePublished` index, and game-only requests now use `feed_tag_games_sql`. `f059_cost` Games tab: tia 6.5 → 3.1 ms (new budget 6), bea 3.2 → 0.7 ms (1.5). The other feed rows are unchanged.
  - Found on the way: with statistics, the old branch (d) scanned the whole `follows` table (`SCAN f`). Both followed-user seeks now pin `sqlite_autoindex_follows_1`.
- **Problem:** `f049_cost` `feed limit 50` measures 42.8 ms against its 45 ms budget (95%), and the F059 cost test's no-tags feed is 44.8 of 60 ms. With 50 followed tags the feed is 60.4 ms and the tag statement 10.3 ms; their budgets were raised at the gate to 80 and 15 ms.
- **Pitch:** a backend-only performance round on `FEED_SQL` and `feed_tags_sql` (per-branch limits, fewer per-row probes, or a narrower covering index) with the existing plan tests kept, aiming for the old budgets with at least 30% headroom. Do it before or with F063, which changes the same keyset.

### F063: Opaque feed ids (S, shipped f413051 → [spec](features/F061-staff-pick-notifications-and-opaque-feed-ids.md), Part B; one round with F061; added 2026-12-23 as an F062 follow-up)
- **Specced 2026-12-23.** Decisions (changes from the pitch and the F059 note below):
  - **Keyed encoding, not a stored `public_id`:** the token is `hex(tag ‖ (id XOR pad))`, 40 characters, where `tag = HMAC(K, 1‖id)[..12]`, `pad = HMAC(K, 2‖tag)[..8]` and `K` is derived from `JWT_SECRET`. The server decodes it back to the rowid, so both feed statements and `merge_feed_rows` stay byte-identical, no event write pays for a random index key, and a cursor whose row was coalesced away still pages exactly.
  - **The keyset stays the event id** (not `(createdAt, id)` through `src/cursor.rs`): the feed is ordered by event id.
  - **Legacy decimal cursors** are clamped to the pre-migration high-water mark (`feed_legacy_cursor`, migration `0047`), so they can't be used as an oracle. Bad cursors get 400 `cursor is invalid`.
  - **Tests:** RFC 4231 vectors, tamper and cross-key tests, the coalesced-cursor case, statement hashes pinned to the text after the review 20 M1 fix (including `feed_tag_games_sql`), the feed plan tests unedited, and absolute budgets plus a "no slower" rule.
  - **Later:** remove the legacy branch and drop the table, in the same cleanup round as the F062 legacy forms.
- **Pitch:** `FeedItem.id` ("opaque cursor value (decimal string)") and the `GET /api/feed` cursor are the global `activity` rowid, so the gaps between them show platform-wide activity volume. Give the feed the F062 treatment: a per-user keyset cursor through `src/cursor.rs` over the item's own `(createdAt, id)`, and an opaque item id. Coalesced items and the `kinds` filter keep their order, and legacy decimal cursors are accepted during a transition. Do it after or with F059, which rewrites the feed statement anyway.
- **User value:** the feed stops leaking platform volume, which closes the last known rowid in an API response.
- **Areas:** backend (the feed cursor and id, plan and cost tests), frontend (regression tests only), desktop (verification).
- **Depends on:** F002, F062, ideally F059.
- **Note (2026-12-23, F059 spec):**
  - F063 is not in the F059 round: it changes the keyset of every `FEED_SQL` branch (four at the time), which F059 keeps byte-identical to protect the feed budget. (Since the feed cost round, `FEED_SQL` has two branches: the merged follows branch and the favorites branch; see ARCHITECTURE "Feed cost round".)
  - F059 adds a second feed statement (the per-tag arms) that keys on the same event id and binds the cursor the same way (`?2`). F063 must convert both, and `merge_feed_rows`.
  - `activity_events` is now referenced by `tag_activity` (`ON DELETE CASCADE`). A migration that rebuilds `activity_events` must rebuild `tag_activity` too.
  - A design that avoids rebuilding the branch indexes: give each event a random `public_id`. `FeedItem.id` becomes it, and the cursor carries `(createdAt, public_id)` of the last row. The server resolves it to the internal event id through a unique index, and falls back to the stamp when the row was coalesced away. Plan and cost tests as in F062.

### Follow-up: legacy id forms cleanup (S, proposed; added 2026-12-23 with the F061 + F063 spec)
- **Start condition (2026-12-23, F064 planning):** not before **2027-01-06**, and only once production has run `f413051` (F061 + F063) or later for at least 14 days. That's two session lifetimes (`TOKEN_TTL_SECS` = 7 days), so no signed-in tab can still hold a decimal notification id or cursor, or a decimal feed cursor. F062's forms (`bc39e71`) pass the same date. It's a small backend-only item that can join any round once the condition holds.
- **Pitch:** remove the transition branches once a release has passed: F062's legacy decimal notification ids and cursors, and F063's legacy decimal feed cursor. The migration drops `feed_legacy_cursor`. After that, old decimal forms get 400 like any other malformed value.
- **User value:** less code on every hot path, and no remaining way to use pre-upgrade rowids.
- **Areas:** backend (parsers, one migration, tests). No client changes: no shipped client sends decimal forms it didn't receive.
- **Depends on:** F062, F063.

### F054: #tags in posts (M, shipped 2026-12-22 → [spec](features/F054-hashtags-in-posts.md); added 2026-12-18)
- **Specced 2026-12-22.** Changes from the pitch:
  - **Grammar pinned:** `[A-Za-z0-9_-]`, 2–24 characters, at least one ASCII letter (`#1`, `#2048` stay text), trailing `-`/`_` dropped, and a run followed by an accented Latin letter isn't a tag (`#café` never links `#caf`). ASCII-only, so every hashtag is a valid game tag and look-alikes can't exist.
  - **Linking is client-side** from the body (no `Post.tags` field). Replies link but aren't listed; comments are out.
  - **Storage:** `post_tags` keeps the post's `createdAt`, so an edit never bumps a post. A one-time startup backfill (`backfills` table) tags older posts, so linked tags always equal listed tags.
  - **List:** `GET /api/tags/{tag}/posts`: keyset cursor (`{createdAt}_{postId}`), no `total`, no rate limit. Tags that can't be hashtags get an empty page without a query.
  - **Suggestions:** `GET /api/tag-suggestions` from the tags snapshot (no SQL), with its own `Limit::TagSuggest` (120 per minute). Post-only tags aren't suggested or indexed.
  - **Migration:** `0042_f054.sql`.
- **Pitch**:
  - `#tag` in post and reply bodies links to `/tags/{tag}`. The grammar mirrors F046: a left boundary, then `#` + 2–24 characters from the tag alphabet, lowercased; at most 5 per item; never inside a URL. A tag links whether or not a game carries it.
  - Tags are stored at write time (`post_tags`). Tag pages (F036) gain a **Posts** section, newest first, 5 at a time, with blocked authors collapsed (F042a).
  - The composer suggests existing tags after `#` (from the tags snapshot).
- **User value**: posts join the genre conversation. A tag page shows what people are saying about puzzle games next to the games and collections, and creators reach players browsing their genre, not only their followers.
- **Areas**: backend (a parser shared with the client, one table, a tag posts endpoint with plan tests), frontend (linkify extension, tag page section, `#` suggestions reusing the F046 autocomplete), desktop (verification). No engine changes.
- **Depends on**: F030, F036, F046.

### F055: Saved posts (S, shipped 2026-12-22 → [spec](features/F055-saved-posts-and-comment-edits.md), Part A; one round with F057; added 2026-12-21)
- **Specced 2026-12-22.** Changes from the pitch:
  - **A menu entry, not a button:** `Save post` / `Unsave post` in the F056 You group, after `Edit`. Toasts: `Post saved` (with `View saved posts`) and `Removed from saved posts` (with `Undo`).
  - **API:**
    - `PUT`/`DELETE /api/posts/{id}/save` → `{ saved }`;
    - `GET /api/users/me/saved-posts?cursor=&limit=` → `{ items: SavedPost[], nextCursor }`, where `SavedPost = { post, savedAt }`;
    - `Post.saved` on every post response (`false` when anonymous).
  - **Own bucket:** `Limit::PostSave` (120 per 10 min). `Limit::Save` is cloud game saves.
  - **Table:** `post_saves` has an integer id as the cursor (re-saving moves a post to the top), `UNIQUE (user_id, post_id)`, and a post-delete index. Migration `0038_f055_f057.sql`.
  - **Rules:** never refused by blocks, and the list isn't filtered. On the page, unsaving removes the card, and focus goes to the next card's `⋯`.
- **Pitch**:
  - A `Save` / `Saved` toggle on every post card (signed in), and a private **`/me/saved`** page listing your saved posts, newest save first, 20 at a time with `Load more`, each with `Remove`. Linked from the account menu (`Saved posts`), the menu sheet's You group and desktop View → Saved Posts.
  - `PUT`/`DELETE /api/posts/{id}/save` (idempotent, `Limit::Heart`-sized bucket), `GET /api/users/me/saved?cursor=` (`Post` items as the viewer sees them), and `Post.saved` (signed in; absent elsewhere when anonymous). One table `post_saves (user_id, post_id, created_at)` with a `(user_id, created_at DESC)` index; 1,000 saves at most.
  - Saves are private: no counts, no notifications, never visible to the author. Blocked authors' saved posts stay listed and collapse (F042a). Deleted posts drop out by cascade.
- **User value**: players keep dev logs, tips and links to come back to, and creators' posts get a second life beyond the feed. It's a new personal page built entirely from existing post cards.
- **Areas**: backend (one table, three endpoints, a plan test), frontend (toggle on `PostCard`, one page, nav links), desktop (menu item, verification). No engine changes.
- **Depends on**: F030, F038, F042a, F056.
- **Note (2026-12-22, F056):** under the F056 row rule the toggle is a `Save post` / `Unsave post` entry in the post's More actions menu (You group), not an inline button.

### F056: Item actions menu (S, shipped 2026-12-22 → [spec](features/F056-item-actions-menu.md), [design](design/F056-item-actions-menu.md); added 2026-12-21; follow-up to F040/F042b)
- **Specced 2026-12-22.** Changes from the pitch:
  - **Edit moves in too:** F053 shipped an inline `Edit`; it becomes the first item of the You group, and the editor returns focus to `⋯`.
  - **Moderate group:** the comment owner tools (`Pin`, `Lock replies`) move into the menu; `Mute thread` joins `Mute post`.
  - **Comments:** the heart now comes before `Reply` (audit M6). The post thread heading becomes `Replies` + a muted count (audit L7).
  - **Report** is shown on every item that isn't yours, signed out included (the log-in toast).
  - **Shared pieces:** `useMenuButton` (extracted from the user menu), `useCopyLink` (extracted from `CopyLinkButton`), `useBlockItemAction` and `useReportPrompt`.
  - **Starts after UI-POLISH-2 merges.**
- **Pitch**:
  - Posts, post replies and comments get one **`⋯`** menu button (`More actions for post by {name}`) at the end of their actions row, following the APG menu-button pattern already used by the F034 user menu (arrow keys, Escape, focus return, 44 px rows on touch).
  - It holds the secondary actions that F040 and F042b added inline: `Report`, `Block @{u}`, `Mute post` (permalink), `Pin to profile`/`Unpin` (your own posts), plus `Copy link`. The row keeps only the heart, replies, `Reply` and `Delete`.
  - Dialogs opened from the menu (report, block, pin confirm) return focus to the `⋯` button.
- **User value**: cards stop growing a button for every feature, so the heart and replies stand out (DESIGN § 1.3), and phones get room in the actions row. One consistent place for safety actions.
- **Areas**: frontend (a shared `ItemMenu` component, three item components, styles, DESIGN.md pattern), desktop (verification). No backend or engine changes.
- **Depends on**: F040/F042b.

### F057: Edit comments (S, shipped 2026-12-22 → [spec](features/F055-saved-posts-and-comment-edits.md), Part B; one round with F055; added 2026-12-22 as an F053 follow-up)
- **Specced 2026-12-22.** Decisions:
  - **Comment modes:** `repliesOnly` allows edits, top-level included (it stops new threads only). `off` refuses them with `Comments are turned off for this game`. Owner and admin are exempt.
  - **Locks, slow mode, pins:** a locked thread refuses edits of every comment in it, the root included (`This thread is locked`; owner and admin exempt; re-checked in the transaction). Slow mode doesn't apply to edits. A pinned comment stays pinned.
  - **Blocks** mirror create: the game owner, the root author, and the `replyTo` user.
  - **Mentions** use the F053 diff (now implemented for `comment_mentions`) with the create skip list.
  - **Reports:** comment reports store `targetText` and get `targetEditedAt` (a third `LEFT JOIN`).
  - **UI:** `Edit` first in the comment menu's You group. The editor is `CommentForm` (new `shortcutAction` prop). Focus returns to `more-btn-{id}`. The Help entry becomes `Can I edit a post, reply or comment?`.
- **Pitch**:
  - Authors edit a game comment or comment reply for **24 hours** through `PATCH /api/comments/{id}` (`body`, `baseEditedAt`), with the comment body rules (2,000 code points), `Limit::PostEdit`, `Comment.editedAt`/`canEdit`, and the `Edited` label (F053's `EditedLabel`).
  - Mentions are re-resolved with the F053 diff (`comment_mentions`; group dedupe; unread withdrawals). Reports keep `targetText`.
  - Decides what F053 didn't need to: edits under comment mode `off` or `repliesOnly` (F020), slow mode (edits don't count), a pinned comment (stays pinned) and a thread lock (F017; refused, like replies on locked posts).
- **User value**: comments are where most players talk about games; fixing a typo shouldn't mean losing hearts, replies or a pin.
- **Areas**: backend (one endpoint, `comments.edited_at`, the mention diff for comments, plan test), frontend (`CommentItem` Edit and an inline editor on the F053 pattern), desktop (verification). No engine changes.
- **Depends on**: F006, F017, F020, F046, F053, F056.
- **Note (2026-12-22, F056):** `Edit` is the first entry of the comment's More actions menu (You group), as F056 does for posts and replies; the editor returns focus to `⋯`.

### F058: Post with a tag (S, shipped bc39e71 → [spec](features/F058-post-with-a-tag-and-opaque-notification-ids.md), Part A; one round with F062; added 2026-12-22 as an F054 follow-up)
- **Specced 2026-12-23.** Changes from the pitch:
  - **`?tag=` instead of `?text=`:** only one valid #tag can be prefilled, never free text.
  - **Drafts:** a draft is extended, never replaced. The tag is appended unless it's already there, there are already 5 tags, or it would go over 500 code points.
  - **The link:** in the section head, signed in only, in the loaded, empty and error states.
  - **Empty text:** the signed-in empty text drops its instruction, because the link sits right above it.
  - **Also closes:** DESIGN gap G15.
- **Pitch**:
  - Tag pages get a `Post with #{tag}` link (signed in; only for tags that can be hashtags) in the Posts section's head. It opens your profile's Posts section with the composer prefilled with `#{tag} ` and the caret after it, through a new `?text=` parameter that works like F030's `?attach=` (the draft rule: `?text=` wins over an empty field, never over typed text).
  - The F054 empty text then gains the link, so an empty tag page invites the first post.
- **User value**: joining a genre's conversation takes one click from where people browse it, instead of remembering the tag and finding the composer.
- **Areas**: frontend (`TagPosts`, `PostComposer` `?text=`, `posts.ts` path helper), desktop (verification). No backend or engine changes.
- **Depends on**: F030, F054.

### F059: Follow tags (M, shipped 2026-12-23 → [spec](features/F059-follow-tags.md); added 2026-12-22 as an F054 follow-up)
- **Specced 2026-12-23.** Changes from the pitch:
  - **Cap 50, not 100:** the feed reads up to `limit + 1` rows per followed tag. 50 tags × 51 rows bounds the added feed cost.
  - **No `kinds=tags`:** `kinds` stays item kinds, and unfollowing is the off switch.
  - **Followable tags:** valid #tag names only (the F054 grammar). Game-only tags such as `tower defense` can't be followed.
  - **Both block directions:** blocks filter tag items both ways, like follows. Tag pages only collapse blocked authors.
  - **Games:** first-publish events of games that still carry the tag. Tags added after publishing aren't backfilled.
  - **Feed shape:** `reason: "tag"` with `FeedItem.tag`, and the precedence following > favorite > tag.
  - **Storage and cost:** `followed_tags` plus `tag_activity` (migration `0045_f059.sql`, with a backfill). `FEED_SQL` stays byte-identical, and a per-tag-arm statement is merged in Rust. The plan and cost tests use absolute budgets.
  - **Also closes:** DESIGN gap G14 (Feed `Load more`).
- **Pitch**:
  - A `Follow #{tag}` toggle in the tag page header (signed in; the F002 follow button's look). `PUT`/`DELETE /api/tags/{tag}/follow` with a cap (100 tags per user) and its own bucket; `GET /api/users/me/followed-tags` for a Settings → Followed tags list with `Unfollow`.
  - The feed (`GET /api/feed`) gains posts that use a followed tag (from F054 `post_tags`) and newly published games carrying it, deduplicated against items already there from followed people. Blocked authors are left out, as for follows. A `kinds` filter value `tags` turns them off.
  - Private: no follower counts on tags, nobody is notified.
- **User value**: players get a feed about the genres they love, not only the people they know, and creators reach players who never followed them. It's the step that makes tag pages a reason to come back.
- **Areas**: backend (two tables, three endpoints, the feed source with plan and cost tests), frontend (toggle, Settings list, feed item labels), desktop (verification). No engine changes.
- **Depends on**: F002, F036, F042a, F054.

### F061: Staff pick notifications (S, shipped f413051 → [spec](features/F061-staff-pick-notifications-and-opaque-feed-ids.md), Part A; one round with F063; added 2026-12-23 as an F047 follow-up)
- **Specced 2026-12-23.** Decisions (changes from the pitch):
  - **No actor stored:** the event's actor is the recipient, and the response has `actors: []`. So the picking admin can't be learned through blocks, block purges or account deletion, and blocks don't suppress it.
  - **Own game:** an admin picking their own game isn't notified.
  - **Restore:** a withdrawn notification comes back, with its original position, when the game is picked again (F018 group dedupe). A read one is never changed.
  - **UI:** the game thumbnail replaces the avatar, there's a `★` kind icon and no Mute action. Setting `homePicks` (`My games picked for the home page`). The Home picks page says creators are notified.
- **Pitch**: a F007 kind `homePicked` for the game's owner when an admin adds their game to the home picks ("Space Dodge is a staff pick on the home page"), linking to `/`. Once per game (F018 group dedupe), never for removals or reorders, withdrawn if the pick is removed while unread. A `homePicks` setting (default on); F018 game mutes apply. Written by `PUT /api/admin/home-picks` for ids that weren't saved before.
- **User value**: creators learn when the platform promotes their work, which encourages them to keep shipping and to share the moment.
- **Areas**: backend (a kind, a setting column, the hook in the PUT), frontend (summary text, icon, setting switch), desktop (verification). No engine changes.
- **Depends on**: F007, F018, F047.

### F064: Explore posts (M, specced 2026-12-23 → [spec](features/F064-explore-posts.md); added 2026-12-23)
- **Pitch:**
  - A public **`/posts`** page with two tabs:
    - **Popular:** the most hearted and replied-to posts of the last 7 days, at most 2 per author, up to 100;
    - **Latest:** every post, newest first, with `Show more posts`.
  - A **Popular posts** section on the home page (3 posts, `See all posts →`).
  - **`Posts`** in the header (between Creators and Feed), the menu sheet, the footer and desktop View.
  - One endpoint, `GET /api/posts?sort=popular|latest`. Blocks filter both lists in both directions.
- **User value:** posts stop being visible only to followers. Signed-out visitors and new players with an empty feed can read the community, discover people to follow, and see that the arcade is alive. Posters reach an audience beyond their followers.
- **Decisions:** see the ninth-round cycle plan above and spec § 0. In short:
  - Popular: score `hearts + replyCount`, a snapshot on the creators refresh loop, an offset cursor;
  - Latest: the F054 keyset over a new covering index (`0049_f064.sql`);
  - no `total` and no rate limit;
  - the `TagPosts` list logic becomes a shared hook.
- **Areas:**
  - backend: one index, a snapshot module, one endpoint, plan and cost tests;
  - frontend: a page, a home section, nav, a shared list hook, Help text;
  - desktop: View → Posts, and tests.
  - No engine changes.
- **Depends on:** F030, F031, F038, F042a, F054, F059 (all shipped).

### F065: Search posts (S, proposed; added 2026-12-23 as an F064 follow-up)
- **Pitch:**
  - A **Posts** tab on `/search` (after People): posts whose body matches `q`, newest first, with the F064 list and `Show more posts`.
  - `GET /api/search/posts?q=&cursor=&limit=` and a `posts` count in `GET /api/search`.
  - Matching mirrors F049: a `posts_fts` trigram candidate index (kept by triggers, with the startup repair check), re-checked with the `LIKE` predicate. Short queries use `LIKE` under the search gate.
  - Blocks filter both directions (the F064 rule).
- **User value:** players can find what was said about a game, a bug or a tip. Search covers games, people, collections and tags today, but not the conversation.
- **Areas:** backend (a migration with the FTS table and triggers, one endpoint, the count, plan and cost tests with absolute budgets at the 300,000-post scale), frontend (the tab on the search page), desktop (verification). No engine changes.
- **Size note:** S if it reuses `search.rs`' FTS helpers unchanged. If it needs a new gate or a `search.rs` refactor, split the count off.
- **Depends on:** F033, F049, F064.
