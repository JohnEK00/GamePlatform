# F040 + F042b: Post mutes, hearts on replies, and blocking from content

Status: **specced** (2026-12-21). Size: **M** (two S items, one round). Areas: backend, frontend, desktop (verification only). Engine: none.

This round finishes two threads of earlier work:
- **F040 (post threads 2):** any signed-in player can **mute a post**, which stops every notification about that post (replies, hearts, reply hearts and mentions). Post replies get **hearts**, with a `postReplyHeart` notification.
- **F042b (block users, part 2):** a **`Block`** action on posts, post replies and comments. Blocked curators' collections leave Explore collections and collection search, and are collapsed on tag pages and the game page shelf. Follower and following lists get **Follow buttons**, which show `Blocked` for people you blocked.

Size breakdown:
- **backend:**
  - migration `0036_f040.sql`: `post_mutes`, `post_reply_hearts`, `post_replies.hearts` and two triggers;
  - two reply heart endpoints and the kind `postReplyHeart`;
  - two post mute endpoints, the post branch of the shared mute check in `try_notify`, post rows in the mutes list and the shared 500 cap;
  - `Post.notificationsMuted` on the permalink and `PostReply.hearts`/`myHeart` on threads;
  - the F042b read filters: the Explore collections exclusion over its snapshot, and the collection search filter;
  - `isFollowing` on follower and following list rows;
  - a plan test with statistics present, and an ignored cost test with budgets.
- **frontend:**
  - hearts on post replies;
  - `Mute post` on the permalink, `Mute this post` on notification rows, and post rows in Settings → Muted;
  - the notification kind `postReplyHeart` (text, icon, mute action);
  - a shared block action (one dialog host) wired into `PostCard`, `PostReplyItem` and `CommentItem`;
  - collapsed collection cards;
  - Follow buttons with the `Blocked` badge on follow lists;
  - Help text updates.
- **desktop:** one verification test. No source changes.

Contracts: `docs/API.md` § F040 additions, `docs/ARCHITECTURE.md` § F040 additions, `docs/GAME_FORMAT.md` (none).

Depends on: F018 (mutes), F030/F031/F036/F038 (posts, replies, hearts, locks, pins), F042a (blocks, the block store, `BlockDialog`, `BlockedItem`), F046 (mentions), F032/review 13 (the explore collections snapshot), F033/F049 (collection search and its FTS form), F036/F050 (tag collections and their snapshot). All shipped.

**Migration: `0036_f040.sql`.** The next free number becomes `0037`.

**Not folded in:**
- **F053** (edit posts and replies) runs next. It edits the same two components (`PostCard`, `PostReplyItem`), so it waits for this round.
- **An item actions menu (`⋯`).** This round adds `Block` inline, next to `Report`. A menu that groups Report, Block, Mute and Pin is proposed as **F056**.

## 0. Decisions on ambiguities (read first)
Tests assert the texts, orders, ids and attributes below verbatim. `·` is U+00B7, `…` is U+2026 and `“ ”` are U+201C/U+201D. Texts use the ASCII apostrophe `'`. "A" is the viewer or blocker, "B" a blocked user, and "P" a post.

### 0.1 Scope
- **In (F040):**
  - post mutes: `PUT`/`DELETE /api/notifications/mutes/posts/{postId}`, `Post.notificationsMuted`, post rows in `GET /api/notifications/mutes`, and the mute check on write;
  - reply hearts: `PUT`/`DELETE /api/post-replies/{id}/heart`, `PostReply.hearts`/`myHeart`, and the kind `postReplyHeart`;
  - the UI for both.
- **In (F042b):**
  - the `Block` action on posts, post replies and game comments (top-level and replies);
  - Explore collections (`GET /api/collections`) and collection search (`/api/search/collections` and the collections count of `GET /api/search`) leave out collections whose owner the viewer blocked, with correct totals;
  - collection cards by a blocked owner are collapsed in the client wherever they appear (tag pages and the game page shelf, plus the session-block case on the server-filtered lists);
  - follower and following lists: a `Follow` button per row (new), which shows `Blocked` for users in the block store.
- **Out:**
  - muting a user (hiding without blocking);
  - a `Block` action on collection cards, collection pages, game pages or screenshot tiles. You block from the profile or from a post, reply or comment;
  - gating the collection page `/c/{id}` of a blocked curator (it is reached by a link; its posts section already collapses);
  - an "Edited" state, an actions menu, and hearts on collections.

### 0.2 Changed from the pitches
- **Tag pages and the game page shelf are collapsed in the client, not filtered on the server.**
  - F042a's rule (spec § 0.6) is that the server filters what the platform *recommends or ranks* for A, and the client collapses what A *reads* in a list that someone else's content defines.
  - Explore collections and collection search are recommendation and ranking surfaces, so the server filters them, like Explore creators and people search.
  - The tag page's collections and the game page's "Featured in collections" shelf are defined by a tag or a game, like the game page's posts, which F042a already collapses. Filtering them on the server would also make the F050 hot-tag snapshot viewer-dependent, or force blocked viewers onto the gated live path.
  - Their `total` and counts stay viewer-independent.
- **Reply hearts reuse the `postHearts` setting.** There is no new switch: the switch label stays `Hearts on my posts`, and its hint becomes `Someone hearts a post or a post reply you wrote.`
- **Follow lists get Follow buttons.** The pitch assumed they existed; they don't. A `Blocked` state needs a button to replace, and a Follow button on every person row is a platform improvement on its own.

### 0.3 Post mutes: the target and its scope
- **Target:** one post, by id. Any signed-in user can mute any post: the author, repliers, people mentioned, and people who just want to step away. Blocks don't matter (a mute isn't an interaction).
- **Storage:** a new table `post_mutes (user_id, post_id, created_at)`, not a new `notification_mutes` column. `notification_mutes.game_id` is `NOT NULL` and backs every F018 statement, so changing it would mean a table rebuild and rewriting F018's plans.
- **Scope:** while A has muted P, no new notification is written for A whose `notifications.post_id` is P. That is exactly:

| Kind | When it has `postId` = P |
|---|---|
| `postReply` | a reply on P (A is the author or the `replyTo` user) |
| `postHeart` | a heart on P (A is the author) |
| `postReplyHeart` (new) | a heart on A's reply on P |
| `mention` with `mentionIn: "post"` | P's body mentions A |
| `mention` with `mentionIn: "postReply"` | a reply on P mentions A |

  Comment mentions, follows and every game kind are never affected. F018 game and thread mutes don't affect post kinds (unchanged).
- **On write:** the check runs inside `try_notify`, with the F018 mute check (after the F042 block check, together with the kind's setting). Like F018:
  - a muted notification is neither inserted nor joined to an existing unread group;
  - a retracted event isn't restored while muted (a heart re-toggle stays silent).
- **At mute time:** every **unread** notification of A with `postId` = P is marked read, in the same transaction. The response carries the new unread count (`MuteState`).
- **Unmuting** restores nothing and marks nothing unread.
- **Lifetime:** a mute lasts until it is removed, or until the post or the user is deleted (cascades).
- **Cap:** mutes share **one cap of 500** per user: visible game and thread mutes (the review 6 rule) plus post mutes. Posts are always visible, so every post mute counts. The 501st mute of any kind gets 422 **`You can mute at most 500 games, threads and posts; unmute some in Settings`**. This message **replaces** the F018 text for game and thread mutes too.

### 0.4 `Post.notificationsMuted`
- Returned by **`GET /api/posts/{id}` only** (the permalink). `true` when the viewer muted the post; `false` when not, and when anonymous.
- It is **absent** (not `false`) on every other response that returns a `Post`: lists, the feed, pinned posts, create, lock and unlock, and pin and unpin. This keeps list reads free of a per-item probe.
- Clients treat a missing field as "muting not supported here" and hide the button (the F018 rule).

### 0.5 Post rows in the mutes list
- `GET /api/notifications/mutes` lists game, thread **and post** mutes in one `items` array: newest first by `createdAt`. On a tie, game and thread mutes come before post mutes; within each group the existing tie-breaks apply (insertion order desc, or `postId` desc).
- A post row: `target: "post"`, `game: null`, `threadId: null`, `post: { id, author }`, `excerpt` = the first 80 code points of the post body (`null` when the body is empty, as for an image-only post), `path: "/p/{postId}"`.
- `total` = `items.length`, as today.
- **Older clients** drop rows whose `target` isn't `game` or `thread` (`MutedList` `toRow` already does), so the new rows are safe for them.

### 0.6 Hearts on post replies
- **Rule:** one heart per (user, reply). You can't heart your own reply (422 `You can't heart your own reply`). Hearting is allowed on a locked post, like post hearts.
- **Count:** `post_replies.hearts`, kept by triggers, as `posts.hearts` is. Deleting a user removes their hearts and lowers counts (F031 rule).
- **Blocks (F042a):** `PUT /api/post-replies/{id}/heart` is refused with the shared 403 `You can't interact with this user` while a block exists either way between the caller and **the reply's author**. The post's author isn't checked: hearting someone's reply isn't an interaction with the post's author. `DELETE` is never refused.
- **Rate limit:** `Limit::Heart` (shared with post and comment hearts).
- **Response fields:** `PostReply.hearts` (number, ≥ 0) and `PostReply.myHeart` (false when anonymous), on the thread list and the create response (a new reply: `hearts: 0`, `myHeart: false`).
- **Notification `postReplyHeart`:**
  - **Recipient:** the reply's author. **Actor:** the hearter.
  - **Group:** `reply:{replyId}`, one per reply, actor dedupe (F031 `postHeart` rules): coalesces while unread, a re-heart restores a retracted event without re-notifying, and an un-heart retracts the actor's unread event.
  - **Stored:** `notifications.post_id` = the reply's post; `notification_events.post_reply_id` = the reply. Deleting the reply (or its post) deletes the notification through the existing cascades and the `notification_events_last_gone` trigger.
  - **Setting:** `postHearts` (no new column).
  - **Response:** `actors`, `actorCount`, `eventCount` = `actorCount`, `game: null`, `postId` = the post, `commentId`/`threadId` null, `excerpt` = the reply body's first 140 code points, `path` = `/p/{postId}?reply={replyId}`, `mentionIn: null`.
  - **Summary text:** `{who} hearted your reply`, where `{who}` is the shared actor phrase (`Mia`, `Mia and Sam`, `Mia and 2 others`).
  - **Icon:** the `postHeart` icon.
  - **OS notifications (desktop):** the summary only, never the excerpt.
  - **Mute action:** `Mute this post` (§ 0.8).

### 0.7 The Mute post button (permalink only)
- **Where:** `PostCard` with `inThread` (the `/p/{id}` page), signed in, when `post.notificationsMuted` is a boolean. It is never on cards in lists.
- **Markup:** `button.pf-btn.pf-btn--ghost.pf-btn--sm.pf-post__mute` with the visible text `Mute post` or `Unmute post`. The `aria-label` is `Mute post by {name}` or `Unmute post by {name}` (it starts with the visible text, WCAG 2.5.3). There is no `aria-pressed` (the F018 review 6 L1 rule).
- **Order in the actions row:** heart, replies link (not on the permalink), **Mute post**, Pin/Unpin, **Block** (§ 0.10), then Delete or `⚑ Report`.
- **Behaviour:** the F018 `useMuteToggle` (optimistic, the newest response wins, reverts with an error toast).
  - Muted toast: **`Post muted. Replies, hearts and mentions in it won't notify you.`** with `Undo`.
  - Unmuted toast: **`Post unmuted.`**
  - Errors: `Couldn't mute notifications` / `Couldn't unmute notifications` with the server message (existing texts).
  - The bell adopts `MuteState.unread`.

### 0.8 Mute from `/notifications`
- `muteActionFor` returns `{ target: "post", id: postId, label: "Mute this post" }` for `postReply`, `postHeart`, `postReplyHeart`, and `mention` with `mentionIn` `post` or `postReply`, when `postId` is a non-empty string; otherwise `null`. Comment mentions keep their thread action.
- The page uses the § 0.7 toasts for `target: "post"`, with Undo, and refetches the first page (the existing flow).

### 0.9 Settings → Muted (`MutedList`)
- **Post rows** (`li.pf-muted-list__row`):
  - a 24 px avatar of the post's author (decorative);
  - a link `Post by {name}` to `/p/{postId}` (`a.pf-muted-list__post`);
  - when `excerpt` is non-empty, a muted small line `“{excerpt}”`;
  - `Muted <time>{date}</time>`;
  - a ghost small `Unmute` with `aria-label="Unmute post by {name}"`.
  - Unmuting toasts `Post unmuted.`, and focus follows the existing row-removal rule.
- **Changed texts** (the list now covers three kinds):
  - load error: `Couldn't load muted games, threads and posts.`;
  - spinner label: `Loading muted games, threads and posts`;
  - empty: `You haven't muted any games, threads or posts.`
- The count line `{total} of 500` from 400 is unchanged and now counts post rows.

### 0.10 Block from a post, a reply or a comment
- **Who sees it:** signed in, the block store is `supported`, the item isn't yours, and its author isn't already blocked (a revealed item of a blocked author shows no `Block`). Admins and owners see it too.
- **Markup and order:**
  - **`PostCard`:** `button.pf-btn.pf-btn--ghost.pf-btn--sm.pf-post__block`, text `Block`, right before Delete or `⚑ Report`.
  - **`PostReplyItem`:** `button.pf-linkbtn`, text `Block`, after Delete and before `Report`.
  - **`CommentItem`:** `button.pf-linkbtn.pf-comment__block`, text `Block`, after the owner tools and before `Report`.
  - All three: `aria-label="Block @{u}"` and `aria-haspopup="dialog"`.
- **The dialog:** the F042a `BlockDialog`, unchanged except for point 3 (below), hosted once per app by `BlockActionProvider`. Items can't host it, because the item unmounts when it collapses.
- **After a successful block:**
  - the toast `Blocked @{u}.`, the follow store update and the bell refresh happen as on the profile (F042a § 0.12);
  - every item by B on the page collapses at once (the store changed);
  - **focus** goes, in order of preference, to:
    1. the `Show` button of the placeholder that replaced the item the action was on (`[data-blocked-item="{kind}:{id}"] button`);
    2. the first `Show` button of any placeholder for B (`[data-blocked-user="{username lowercased}"] button`), for example when blocking a reply's author who also wrote the post on the permalink (the whole post and thread become one placeholder);
    3. `#pf-main`.
  - Focus moves after the collapse has rendered (the next animation frame), with `preventScroll`.
- **Cancel, Escape and the backdrop** close the dialog and return focus to the `Block` button that opened it.
- **Errors** stay inside the dialog (F042a).
- **`BlockedItem`** gains two attributes on its root: `data-blocked-item="{kind}:{id}"` (when the caller passes `itemKey`) and `data-blocked-user="{username lowercased}"`. The `PostPage` combined placeholder uses `itemKey` `post:{postId}`.
- **Dialog point 3** becomes: `Their posts, replies, comments, screenshots and collections will be hidden from you, and you won't get notifications from them.` (It was `Their posts, replies, comments and screenshots will be hidden from you, and you won't get notifications from them.`)

### 0.11 Collections by blocked curators
| Surface | Handling | Statement change |
|---|---|---|
| `GET /api/collections` (Explore collections; the home "Player collections" shelf) | collections whose owner A blocked are left out; `total` = snapshot size minus A's blocked owners' entries | none per request: the snapshot keeps owner ids; Rust exclusion (the F042a creators pattern) |
| `GET /api/search/collections`, and the `collections` count of `GET /api/search` | left out; `total` and the count agree | `NOT EXISTS (… user_blocks INDEXED BY sqlite_autoindex_user_blocks_1 …)` on `c.owner_id`, in both the `LIKE` and FTS forms |
| `GET /api/tags/{tag}/collections` (tag page, F036/F050) | unchanged on the server; client collapse | none |
| `GET /api/games/{id}/collections` (game page shelf) | unchanged on the server; client collapse | none |
| `GET /api/users/{u}/collections`, `/c/{id}` | unchanged | none |

- **Client collapse:** `CollectionCard` renders the F042a placeholder (`data-kind="collection"`, `Hidden: you blocked @{u}.`, `Show collection`, `aria-label="Show collection by @{u}"`) when the owner is in the block store, outside a `BlockRevealProvider`, and not yours. The placeholder fills the card's grid cell (centred, like the screenshot tile). `Show collection` reveals the card for the rest of the component's life and focuses its title link.
- **Counts stay as served:** the tag page's `total`, the shelf's `Featured in collections {n}` and the Explore shelf's paging don't change on the client.
- **Anonymous viewers** and viewers with no blocks take today's path. The explore exclusion loads the viewer's blocked ids (≤ 1,000) only when signed in.

### 0.12 Follow lists (`/u/{u}/followers`, `/u/{u}/following`)
- **Server:** both endpoints accept an optional viewer. Each item gains `isFollowing` (the viewer follows that user; `false` when anonymous and for the viewer's own row). One batched `IS_FOLLOWING_SQL` per page. The order, `total` and paging are unchanged, and rows aren't filtered by blocks.
- **Row** (`li.pf-userlist__row`): the existing avatar and name link and `@{u}`, then on the right:
  - **your own row:** a muted small `You` (no button);
  - **anyone else:** `FollowButton` (`variant="compact"`, with `userId`), which renders the F042a `Blocked` badge for users in the block store and the usual signed-out behaviour for visitors.
- **Older servers** omit `isFollowing`: the button starts as `Follow` and the follow store corrects it after a toggle (the `FollowButton` default).
- At 375 px the button stays on the right of the row; the name truncates with an ellipsis. Touch targets follow DESIGN § 5.5.

### 0.13 Hearts on replies (UI)
- `PostReplyItem` shows the F031 `HeartButton` first in its actions row (before `Reply`) when `reply.hearts` is a number. Older servers omit it, so no heart is shown.
  - `subject="reply"`: the existing fixed-label toggle with `aria-pressed`, so the aria-label is `Heart reply by {name}`, plus `, {n} heart(s)` when the count is above 0 (for example `Heart reply by Sam, 2 hearts`).
  - It is interactive when signed in and not your own reply; otherwise it shows the count only when it is above 0 (the F031 rule).
  - `onToggle` calls `api.setPostReplyHeart(id, on)`. It is optimistic, rolls back on error with the server message, and a 403 shows `You can't interact with this user`.
- No `Creator` heart mark on replies.

### 0.14 Notification settings and Help
- **Settings:** the `postHearts` hint becomes `Someone hearts a post or a post reply you wrote.` The label and order are unchanged.
- **Help** (`pages/HelpPage.tsx`):
  - topic `posts`, a new last entry: **`How do I stop notifications from one post?`** `Open the post and choose Mute post, or choose Mute this post on one of its notifications. You won't get notifications about replies, hearts or mentions in that post. Unmute it on the post, or in Settings under Notifications, Muted.`
  - topic `posts`, a new entry after it: **`Can I heart a reply?`** `Yes. Press the heart under any reply that isn't yours. The person who wrote it gets a notification unless they've turned off Hearts on my posts.`
  - topic `reporting`, `How do I block someone?` becomes: `Open their profile and choose Block, or choose Block on one of their posts, replies or comments. You can see and unblock everyone you've blocked in Settings → Blocked users.`
  - topic `reporting`, `What happens when I block someone?` becomes: `You stop following each other, and neither of you can follow, reply to, heart or comment on the other's posts, replies, comments and games. Their posts, replies, comments and collections are hidden from you (you can still choose Show), and you won't get notifications from them. They aren't notified. Blocking doesn't remove anything they already posted; report it if it breaks the rules.`

### 0.15 Privacy
- Post mutes are private: only the muter's own list and `notificationsMuted` expose them. Nobody is told that a post was muted, and mutes never appear in reports, admin rows or previews.
- Reply hearts are public counts, like post hearts. No endpoint lists who hearted a reply.
- `isFollowing` is the viewer's own data.
- The collection filters never reveal who blocked whom: the filter is one-way (A's blocks only), as for people search.

### 0.16 Desktop
- No source, menu or capability changes. OS notifications for `postReplyHeart` come from the shared provider and use `osNotificationText` (summary only).

### 0.17 Responsive behaviour
- The post card actions row wraps as today; `Mute post` and `Block` wrap with it.
- Reply and comment link buttons keep the 44 px hit area at 640 px and below (UI-POLISH-1).
- The collapsed collection card keeps the card's cell size at every grid width.
- The Settings → Muted post row stacks like the thread rows (at 520 px).

## 1. Goal and user stories
**Goal:** let people control busy conversations (mute a post, appreciate a reply) and act on someone at the moment they misbehave (block from the item), and make follow lists a place to find people to follow.

- As a creator whose dev-log post went viral, I mute it, so I stop getting a notification for every reply and heart, and I can still read the thread.
- As someone mentioned in a long thread, I choose `Mute this post` on the mention notification and get no more notifications from it.
- As a player, I heart a helpful reply, and its author gets `Mia hearted your reply`.
- As a player harassed in my replies, I press `Block` under the offending reply, confirm, and every reply by that person on the page collapses at once, with focus on the placeholder I was at.
- As a creator, I block someone, and their collections stop showing up in Explore and search, and are collapsed next to my game and on tag pages.
- As a visitor browsing someone's followers, I follow people straight from the list. People I blocked show `Blocked`.

## 2. UX notes
- Every new control reuses an existing pattern: the F018 mute toggle and toasts, the F031 heart, the F042a block dialog and placeholder, and the F035/F033 compact Follow button. There are no new components with new visuals, no new tokens and no animations beyond the existing heart pop (already under `prefers-reduced-motion: no-preference`).
- Secondary actions stay secondary (DESIGN § 1.3): `Mute post` and `Block` are ghost small buttons on cards, and link buttons in replies and comments. `Report` stays last.
- Mute is a toggle whose label changes; it has no `aria-pressed` (DESIGN § 4.2).
- New UI files keep ASCII-only source (`String.fromCodePoint` for `“ ”`).

## 3. Contract changes (summary; normative text lives in docs/)
- **API.md § F040 additions:**
  - types: `PostReply.hearts`/`myHeart`, `PostReplyHeartResponse`, `Post.notificationsMuted`, `NotificationKind` `postReplyHeart`, `MuteTarget` `post`, `MutedPost`, `NotificationMute.post` (with `game` nullable for post rows), `FollowListUser`;
  - endpoints: `PUT`/`DELETE /api/post-replies/{id}/heart`, `PUT`/`DELETE /api/notifications/mutes/posts/{postId}`;
  - the post mute scope, the shared 500 cap and its new message;
  - the changed reads (thread, permalink, mutes list, follow lists, Explore collections, collection search and count);
  - the 403 rule on the new heart endpoint; privacy.
- **ARCHITECTURE.md § F040 additions:** migration `0036_f040.sql` (normative SQL), the statements with their index forms, the `try_notify` mute change, the explore snapshot owner ids, the plan and cost tests, the UI modules and ownership.
- **GAME_FORMAT.md:** none.

## 4. Per-area tasks

### backend-dev (`backend/**`)
1. **Migration** `migrations/0036_f040.sql`: copy ARCHITECTURE § F040 "Migration" verbatim. Never edit `0001`–`0035`.
2. **`src/notifications.rs`:**
   - `Kind::PostReplyHeart` (`"postReplyHeart"`, setting column `post_hearts`) in `ALL` (12 kinds), and `pub fn reply_heart_group(reply_id) -> String` (`reply:{id}`).
   - `MUTED` becomes the ARCHITECTURE § F040 fragment (F018 game/thread mutes **or** a post mute of `?11`), wrapped in parentheses. The restore statement in `try_notify` gains the binds `?10` (`collection_id`, unused there) and `?11` (`post_id`), so both statements use `?11`. Update the doc comments.
   - `MUTES_PER_USER` stays 500. New `MUTE_CAP_MESSAGE: &str = "You can mute at most 500 games, threads and posts; unmute some in Settings"`, used by all three mute routes. The game and thread insert guards become `({VISIBLE_MUTE_COUNT}) + ({POST_MUTE_COUNT_SQL}) < ?4`.
   - `mute_post(db, user, post, now) -> MuteResult` (one `BEGIN IMMEDIATE`: `POST_MUTED_SQL` → `POST_MUTE_INSERT_SQL` → 0 rows: post exists ? `CapReached` : `Gone` → `MUTE_POST_MARK_READ_SQL`), `unmute_post`, `post_muted(db, user, post) -> bool`.
   - `NotificationMute` gains `post: Option<MutedPost>` (`MutedPost { id, author: UserRef }`), and `game` becomes `Option<NotificationGame>`. `list_mutes` merges `POST_MUTES_LIST_SQL` rows by the § 0.5 order.
   - `list_page`: `PostReplyHeart` joins the newest-live-reply batch (for `path` and `excerpt`). `post_id` is returned for it. `event_count` = `actor_count`. `thread_id`, `comment_id`, `game` and `mention_in` are null.
3. **`src/routes/notifications.rs`:** `put_post_mute` and `delete_post_mute` (§ API order); 422 uses `MUTE_CAP_MESSAGE`; routes in `mod.rs`: `.route("/notifications/mutes/posts/{postId}", put(…).delete(…))`. The existing game and thread routes use `MUTE_CAP_MESSAGE`.
4. **`src/routes/post_replies.rs`:**
   - `PostReply` gains `hearts: i64` and `my_heart: bool`. `REPLY_SELECT` gains `r.hearts`. `replies_from_rows` takes the viewer's hearted set (`HashSet<String>`), filled by one `MY_REPLY_HEARTS_SQL` per response when signed in.
   - `heart_post_reply` (`PUT`) and `unheart_post_reply` (`DELETE`): the API order. The 404 message is `Reply not found`. A new heart notifies the reply's author (`Kind::PostReplyHeart`, `Dedupe::Actor`, `post_id` = the reply's post, `event_post_reply_id` = the reply, `group_key` = `reply_heart_group(id)`). A removed heart calls `retract_pool` with the same group.
   - Routes: `.route("/post-replies/{id}/heart", put(…).delete(…))`.
5. **`src/routes/posts.rs`:** `Post` gains `notifications_muted: Option<bool>` with `#[serde(skip_serializing_if = "Option::is_none")]`. `get_post` sets it (`post_muted` when signed in, else `Some(false)`). `posts_for` leaves it `None`.
6. **`src/collections_snapshot.rs` and `routes/collections.rs`:**
   - New `pub fn explore_rows_sql()`: `explore_ids_sql()` with `c.owner_id` as the second column. `explore_ids_sql()` stays as it is (review 13 tests use it).
   - `ExploreSnapshot` stores `owners: Vec<String>` parallel to `ids`, from `explore_rows_sql`. New `page_excluding(offset, limit, &HashSet<String>) -> Vec<String>` and `count_owned_by(&HashSet<String>) -> usize` (one pass each, no allocation beyond the page), with unit tests like the creators ones.
   - `list_collections`: when signed in, `blocks::blocked_ids`; when non-empty, page with `page_excluding` and `total = len - count_owned_by`. Otherwise today's path.
7. **`src/routes/search.rs`:** `COLLECTIONS_WHERE` becomes `fn collections_where(viewer_param: &str) -> String` (today's text `AND blocks::not_blocked_by(viewer_param, "c.owner_id")`). Viewer binds: the `LIKE` page `?6`, the FTS page `?7`; the `LIKE` total and capped count `?4`, the FTS total and capped count `?5`. `collections` and `counts` bind the viewer id or `NULL`.
8. **`src/routes/follows.rs`:** `list_followers`/`list_following` take `MaybeAuthUser`. Items become `FollowListUser { #[serde(flatten)] user: UserRef, is_following: bool }`; one `creators::IS_FOLLOWING_SQL` batch per non-empty page when signed in; your own row is `false`.
9. **`backend/README.md`:** a "Post mutes" note (one table, shared cap) and the `Limit::Heart` row mentions reply hearts.
10. **Existing tests:**
    - add `"hearts": 0, "myHeart": false` where suites compare a whole `PostReply`, and `"isFollowing": false` where they compare follow list items;
    - `Kind::ALL` length 12;
    - the F018 cap message in `tests/f018.rs` and `tests/review6.rs` becomes `MUTE_CAP_MESSAGE`;
    - the F018 `NotificationMute` comparisons tolerate `"post": null`;
    - `tests/f049.rs` collection plan assertions gain the block probe (§ 6). (As shipped: the `f033` collection plan tests gain the block probe too.)
11. **`tests/f040.rs`** (§ 6).

**Acceptance:** from `backend/`: `CARGO_INCREMENTAL=0 cargo test -j 2` (every suite), `cargo clippy --all-targets -- -D warnings`, `cargo fmt --check`, then `cargo test --release --test f040 -- --ignored --nocapture f040_cost` with the baseline and after tables in the hand-off. No new crates.

### frontend-dev (`packages/ui/**`, `apps/web/**`)
1. **Types** (`api/types.ts`, exported):
   - `PostReply.hearts?: number`, `PostReply.myHeart?: boolean` (doc: "F040. Older servers omit them: no heart.");
   - `PostReplyHeartResponse`;
   - `Post.notificationsMuted?: boolean` (doc: "F040. `GET /api/posts/{id}` only; absent = muting not supported here.");
   - `NotificationKind` gains `"postReplyHeart"`;
   - `MuteTarget = "game" | "thread" | "post"`, `MutedPost`, `NotificationMute.game: NotificationGame | null`, `NotificationMute.post?: MutedPost | null`;
   - `FollowListUser = UserRef & { isFollowing?: boolean }`; `listFollowers`/`listFollowing` return `Page<FollowListUser>`.
2. **Client** (`api/client.ts`): `setPostReplyHeart(id, on)` → `PUT`/`DELETE /api/post-replies/{id}/heart`; `mutePost(id)`/`unmutePost(id)` → `PUT`/`DELETE /api/notifications/mutes/posts/{id}`. Ids are `encodeURIComponent`-ed.
3. **`notifications.ts`:** `"postReplyHeart"` in `NOTIFICATION_KINDS`; its summary (§ 0.6); `MuteAction.target` gains `"post"`; `muteActionFor` per § 0.8.
4. **`components/muteSupport.ts`:** `muteToastText.postMuted` and `postUnmuted` (§ 0.7); `useSetMute` handles `"post"`.
5. **`components/MutedList.tsx`:** post rows and the changed texts (§ 0.9). `toRow` accepts `target: "post"` with a `post.id`.
6. **`components/PostCard.tsx`:** `MutePostButton` (new, in `components/MutePostButton.tsx`, on the F018 `useMuteToggle`) on the permalink; the `Block` button (§ 0.10).
7. **`components/PostThread.tsx`** (`PostReplyItem`): the heart (§ 0.13) and the `Block` link button.
8. **`components/CommentItem.tsx`:** the `Block` link button.
9. **`components/HeartButton.tsx`:** `subject` gains `"reply"`.
10. **`components/Block.tsx`:**
    - `BlockActionProvider` (inside `BlocksProvider` in `WebGameProviders`) renders one `BlockDialog` and exposes `useBlockAction(): (user: UserRef, item: { kind: BlockedItemKind; id: string }) => void`. On success it moves focus per § 0.10.
    - `BlockItemButton({ user, kind, id, variant: "button" | "link", className? })` renders the § 0.10 button, or nothing when it shouldn't show.
    - `BlockDialog` gains an optional `returnFocus` prop (default: today's notice heading).
    - `BlockedItem` gains `itemKey` and the two `data-` attributes. `BlockedItemKind` gains `"collection"`.
    - `PostCard`, `PostReplyItem`, `CommentItem` and `PostPage` pass `itemKey`.
11. **`blocks.ts`:** the new dialog point 3 text; `blockActionLabel(u)` (`Block @{u}`).
12. **`components/CollectionCard.tsx`:** the collapse (§ 0.11) through `useBlockedCollapse(c.owner.id)`.
13. **`pages/FollowListPage.tsx`:** the § 0.12 row actions.
14. **`components/NotificationItem.tsx`:** the `postReplyHeart` icon; **`components/NotificationSettings.tsx`:** the hint; **`pages/NotificationsPage.tsx`:** the `post` toasts.
15. **`pages/HelpPage.tsx`:** § 0.14.
16. **Styles** (`styles.css`): `.pf-post__mute`, `.pf-post__block`, `.pf-comment__block`, `.pf-blocked-item[data-kind="collection"]` (fills and centres in the grid cell), `.pf-muted-list__post`, and the follow list row actions (`.pf-userlist__actions`). Existing tokens only; no new breakpoints.
17. **Exports** (`index.ts`): `MutePostButton`, `BlockActionProvider`, `useBlockAction`, `BlockItemButton`, new types and helpers.
18. **README** (`packages/ui/README.md`): the "Blocking" note gains the block action and collection collapse; a "Post mutes" note.
19. **Tests** (§ 6). Don't weaken any F018/F030/F031/F042/F046/F048 assertion. The changed F042a dialog point, Help entries, Muted list texts and `postHearts` hint are updated to the new verbatim texts.

**Acceptance:** `npm test -w @webgame/ui` (twice), `npm run typecheck -w @webgame/ui`, `npm run build:ui`, `npm run build:web`, `npm test -w @webgame/desktop`.

### desktop-dev (`apps/desktop/**`)
1. **`src/__tests__/f040.desktop.test.tsx`**, following `f046.desktop.test.tsx` (real `App`, hash router, `SERVER_STORAGE_KEY` = `http://192.168.1.5:8080`, mocked `fetch` and Tauri, signed in as `mia`). Skip it with `HAS_F040_UI = "useBlockAction" in ui` until the built UI has it. Assert:
   - **`#/p/p1`** (a post by `kai` with `notificationsMuted: false`, and a reply `r1` by `sam` with `hearts: 2, myHeart: false`):
     - the button `Heart reply by Sam, 2 hearts` sends `PUT http://192.168.1.5:8080/api/post-replies/r1/heart`, and the count shows 3;
     - `Mute post` (aria-label `Mute post by Kai`) sends `PUT …/api/notifications/mutes/posts/p1`, the toast `Post muted. Replies, hearts and mentions in it won't notify you.` appears, and the button reads `Unmute post`;
     - `Block @sam` opens the dialog with the h2 `Block @sam?`; `Block` sends `PUT …/api/users/sam/block`; the reply shows `Hidden: you blocked @sam.` and focus is on `Show reply`;
   - **`#/settings`** (the mutes list returns one post row for `p1` by Kai): `Post by Kai` and an `Unmute` labelled `Unmute post by Kai`; clicking it sends `DELETE …/api/notifications/mutes/posts/p1`;
   - **OS notifications:** a `postReplyHeart` notification from Sam produces the body `Sam hearted your reply`, with no excerpt.
2. No source, menu or README changes.

**Acceptance:** `npm run build -w @webgame/desktop`, `npm test -w @webgame/desktop`, `cd apps/desktop/src-tauri && cargo test` and `cargo clippy --all-targets -- -D warnings`.

### engine-dev
None. Not dispatched.

### Docs (project-manager, after the round)
- README "Features": the Social bullet gains "mute a post's notifications, hearts on post replies, and Block straight from a post, reply or comment".
- ROADMAP: F040 and F042b → shipped.

### Sequencing
- backend-dev and frontend-dev run in parallel against API § F040. The frontend mocks the new endpoints and fields.
- desktop-dev runs after frontend-dev, because its test needs the built `@webgame/ui`.

## 5. Edge cases and security
- **Post deleted:** its mutes, reply hearts, replies and their notifications cascade away. A mute `PUT` racing a delete gets 404 (the guarded insert's `EXISTS`).
- **Reply deleted:** its hearts cascade, and its `postReplyHeart` notification goes with its events (`post_reply_id` cascade, `notification_events_last_gone`).
- **User deleted:** their post mutes and reply hearts cascade (indexes on `user_id`), and the counts drop through the triggers.
- **Mute while a notification is being written:** both take the write lock (`BEGIN IMMEDIATE`), so a notification is either written before the mute (then marked read by it) or suppressed after it.
- **Hearting during a block race:** the pre-check rule of F042a § 0.3 applies. A heart that commits in the same instant as a block can land, and its notification is then dropped by `try_notify`'s block check.
- **Muting your own post:** allowed; you get nothing about it until you unmute.
- **Cap accounting:** game mutes on games that are hidden now don't count (review 6 L3) and come back over the cap if republished, as before. Post mutes always count.
- **Self-heart:** 422 before the block check, so a blocked author can't use it to probe.
- **Probing:** the reply heart 403 comes after 401, 404 and 429, like F042a, so it reveals nothing about missing replies.
- **Blocking from content as a weapon:** the same as blocking from a profile (F042a § 5); the item stays reportable from the placeholder after `Show`.
- **Session blocks:** server-filtered lists that were loaded before a block still contain B's collections until refetched; the client collapse covers them.
- **Explore snapshot staleness:** owner ids come from the snapshot (up to one TTL old). Collection owners never change, so the exclusion is exact for rows in the snapshot.
- **Older clients:** they ignore `hearts`, `myHeart`, `notificationsMuted` and `isFollowing`, drop `postReplyHeart` notifications (unknown kind) and post rows in the mutes list (unknown target). They see the new 422 message through their existing error path.
- **Older servers:** reply hearts and `Mute post` are hidden (fields absent). The post mute endpoints and follow list `isFollowing` are absent: the client never calls them without the fields. `muteActionFor` returns a post action only for kinds with `postId`, which only F040 servers can mute: against an older server a `PUT` there 404s, and the existing error toast shows. That's accepted (servers and the web client ship together; the desktop test pins the new server).
- **Injection:** ids are bound, never interpolated. Excerpts are rendered as text.
- **Query plans:** every new or changed statement names its index (`INDEXED BY`) or fixes the join order (`CROSS JOIN`), and the plan test runs with statistics present.

## 6. Test expectations

### Backend (`tests/f040.rs`, plus unit tests in `src/collections_snapshot.rs` and `src/notifications.rs`)
- **Unit:**
  - `ExploreSnapshot::page_excluding` and `count_owned_by` against a hand-built snapshot: offsets across excluded rows, the last page, everything excluded, an empty set;
  - `reply_heart_group("r1")` = `reply:r1`; `Kind::PostReplyHeart` round-trips with column `post_hearts`; `Kind::ALL.len()` = 12;
  - the `MUTED` fragment text contains both branches and is parenthesised.
- **Reply hearts:**
  - `PUT` → 200 `{ hearted: true, hearts: 1 }`; again → 200, still 1, and no second notification; `DELETE` → `{ hearted: false, hearts: 0 }`; `DELETE` again → 200;
  - unknown reply → 404 `Reply not found`; own reply → 422 `You can't heart your own reply`; anonymous → 401; the first request past the `Limit::Heart` quota (with a `ManualClock`, the bucket shared with post hearts) → 429 with `Retry-After`;
  - a block either way with the reply's author → 403 `You can't interact with this user`; a block with only the post's author → 200;
  - a locked post: hearting a reply still works;
  - the thread list: `hearts` and `myHeart` per reply for the viewer, `myHeart` false when anonymous; the create response has `hearts: 0, myHeart: false`;
  - deleting a hearting user lowers `hearts`.
- **`postReplyHeart` notifications:**
  - Mia and Sam heart Kai's reply: one notification, `actorCount` 2, `postId`, `excerpt` (the reply's first 140), `path` `/p/{postId}?reply={rid}`;
  - un-heart retracts while unread; a re-heart restores without bumping `updatedAt`;
  - `postHearts: false` suppresses it;
  - deleting the reply deletes the notification, read or unread;
  - a block purge removes it (F042a rule).
- **Post mutes:**
  - `PUT` → `{ muted: true, unread }` and marks every unread notification with that `postId` read (postReply, postHeart, postReplyHeart, post and reply mentions) and nothing else (a comment mention and a follow stay unread); again → 200 with `createdAt` unchanged;
  - while muted, nothing new is written for the muter about P (a new reply, a heart, a reply heart, a reply that mentions them; a post mention can only come from P's own creation, before any mute), and other users still get theirs; another post's notifications are unaffected;
  - un-heart then re-heart while muted restores nothing;
  - `DELETE` → `{ muted: false, unread }`, also when not muted and for unknown ids; after it, new notifications arrive again and old ones stay read;
  - unknown or 65-byte `postId` → 404 `Post not found`; anonymous → 401; `Limit::Notifications` → 429;
  - **cap:** 499 game/thread mutes + 1 post mute = 500, then a post mute, a game mute and a thread mute each → 422 with `MUTE_CAP_MESSAGE`; unmuting one makes room; a mute on a game unpublished later doesn't count;
  - `GET /api/posts/{id}`: `notificationsMuted` true/false for the viewer, false anonymous; absent from `GET /api/users/{u}/posts` items, the feed's `postCreated` posts and the lock response;
  - **the list:** game, thread and post rows merged newest first with the § 0.5 tie rule; a post row's `game: null`, `threadId: null`, `post.author`, `excerpt` (80), `null` excerpt for an image-only post, and `path`; deleting the post removes the row.
- **Explore collections:** A blocked 3 curators (owning 5 eligible collections): pages skip them, `total` = all − 5, the last page is right; anonymous and B get the full list.
- **Collection search:** A searching a term that matches B's collection: absent from the page, and `total` and the `GET /api/search` collections count agree, for a 2-character (`LIKE`) term and a 3+ character (FTS) term. B searching: present. Anonymous: present.
- **Tag and game shelves:** unchanged for A (B's collection is still returned; the client collapses it).
- **Follow lists:** `isFollowing` true for followed rows, false for others, for your own row and when anonymous; order and `total` unchanged; a user A blocked still appears in a third user's followers with `isFollowing: false`.
- **Plan test `f040_query_plans_with_statistics`**, following `f046`:
  - **Data:** 5,000 users, 30,000 follows, 20,000 posts, 40,000 replies, 60,000 reply hearts, 20,000 post mutes (one user with 250), 2,000 game/thread mutes, 20,000 notifications with events (5,000 with a `post_id`), 2,000 blocks, 6,000 collections (3,000 public and eligible).
  - **Setup:** `analyze_full`, then connections opened before and after `ANALYZE`, with real binds.
  - **Assertions:**
    - `POST_MUTED_SQL` and the `try_notify` post branch: `post_mutes` searched through `sqlite_autoindex_post_mutes_1 (user_id=? AND post_id=?)`;
    - `POST_MUTE_COUNT_SQL`: `sqlite_autoindex_post_mutes_1 (user_id=?)`, covering;
    - `POST_MUTE_INSERT_SQL`: the count probes above and `posts` by `sqlite_autoindex_posts_1 (id=?)`;
    - `MUTE_POST_MARK_READ_SQL`: `idx_notifications_post (post_id=?)`;
    - `POST_MUTES_LIST_SQL`: `pm` through `idx_post_mutes_user_created (user_id=?)`, `p` through `sqlite_autoindex_posts_1 (id=?)`, `u` through `sqlite_autoindex_users_1 (id=?)`, and no temp B-tree;
    - `REPLY_HEART_INSERT_SQL`: `post_replies` by `sqlite_autoindex_post_replies_1 (id=?)`; `MY_REPLY_HEARTS_SQL`: `json_each` first, then `sqlite_autoindex_post_reply_hearts_1 (reply_id=? AND user_id=?)`;
    - `post_replies_page_sql()` keeps the F031 plan (`idx_post_replies_post_created`, no temp B-tree) with the new column;
    - `IS_FOLLOWING_SQL` (follow lists): `sqlite_autoindex_follows_1 (follower_id=? AND followee_id=?)`; (as shipped: with statistics SQLite may pick `idx_follows_followee_follower (followee_id=? AND follower_id=?)`, the same point lookup; the test accepts either)
    - `explore_rows_sql()`: the same plan as `explore_ids_sql()` (review 13); (as shipped: same plan, but no longer covering, since `owner_id` is read from the row)
    - the collection search page, total and capped count, `LIKE` and FTS forms: today's plans (F049), plus `bl` through `sqlite_autoindex_user_blocks_1 (blocker_id=? AND blocked_id=?)`.
  - **Every statement:** no `SCAN` of `post_mutes`, `post_reply_hearts`, `post_replies`, `notifications`, `follows` or `user_blocks`.
- **Cost test `f040_cost`** (`#[ignore]`):
  - **Scale:** the `f049_cost` scale (the F036 scale plus the F046 additions), plus 300,000 reply hearts, 100,000 post mutes (a viewer with 250 post mutes and 250 game/thread mutes), 100,000 blocks (a viewer with 1,000, of whom 300 own public collections), and a post with 200 replies and 5,000 hearts on them.
  - **Method:** the F049 § 0.12 method: release build; the first run reported separately; the median and mean of the next 20; ABAB order for comparisons. `F040_BASELINE=1` prints without asserting, run first on unchanged code. Both tables go into the implementation notes and the hand-off.
  - **Budgets (median):**

    | Request | Budget |
    |---|---|
    | `GET /api/posts/{id}/replies?perPage=200` (signed in, with reply hearts) | **≤ 15 ms**, and ≤ baseline × 1.2 |
    | `GET /api/posts/{id}` (signed in, with `notificationsMuted`) | ≤ baseline × 1.1 |
    | `PUT /api/post-replies/{id}/heart` (new heart, with the notification) | **≤ 10 ms** |
    | `POST /api/posts/{id}/replies` (the post muted by its author) | ≤ baseline × 1.1 |
    | `PUT /api/notifications/mutes/posts/{id}` (with 50 unread notifications to mark) | **≤ 10 ms** |
    | `GET /api/notifications/mutes` (500 rows) | **≤ 30 ms** |
    | `GET /api/notifications?limit=50` (50 `postReplyHeart` items) | **≤ 10 ms** |
    | `GET /api/collections` pages 1 and last (viewer with 1,000 blocks) | **≤ 5 ms** each |
    | `GET /api/collections` page 1 (anonymous) | ≤ baseline × 1.1 |
    | `/api/search/collections?q=pixel&page=2` (viewer with 1,000 blocks) | **≤ 45 ms** (the F049 budget) |
    | `/api/search/collections?q=zqxj` (signed in) | **≤ 3 ms** |
    | `GET /api/search?q=dragon%20castle` (signed in) | **≤ 60 ms** (the F049 budget) |
    | `GET /api/users/{u}/followers?perPage=24` (signed in) | **≤ 5 ms** |

    Every request also stays under the existing 1 s guard.

### Frontend (vitest)
- **`notifications.f040.test.ts`:** the `postReplyHeart` summaries (`Mia hearted your reply`, `Mia and Sam hearted your reply`, `Mia and 2 others hearted your reply`); `osNotificationText` equals the summary and never contains the excerpt; `muteActionFor` for the five post kinds (with `postId`) → `{ target: "post", id, label: "Mute this post" }`, `null` without `postId`, and comment mentions still → thread.
- **`MutePostButton.test.tsx`:** hidden signed out and when `notificationsMuted` is absent; label and aria-label per state; optimistic toggle, toasts verbatim with Undo, rollback with `Couldn't mute notifications`; the bell adopts `unread`.
- **`PostCard.f040.test.tsx`:** `Mute post` only with `inThread`; the action order (heart, Mute post, Pin, Block, Delete/Report); `Block` hidden on your own post, signed out, unsupported, and for a revealed blocked author.
- **`PostThread.f040.test.tsx`:** the reply heart (label `Heart reply by Sam` and `Heart reply by Sam, 2 hearts`, `aria-pressed`, count, non-interactive on your own reply, hidden when `hearts` is absent, rollback on error); `Block` order (Reply, Delete, Block, Report).
- **`CommentItem.f040.test.tsx`:** `Block` before `Report`, hidden on your own comment.
- **`BlockAction.test.tsx`:** one dialog for the app; blocking from a reply collapses every item by that author; focus lands on that item's `Show reply`; when the item's placeholder is gone (post author on the permalink), on the first placeholder for the user; Cancel returns focus to `Block`; an error stays in the dialog; the new point 3 text.
- **`CollectionCard.f040.test.tsx`:** a blocked owner's card collapses with the exact texts, `Show collection` reveals and focuses the title link, your own card and cards inside `BlockRevealProvider` never collapse.
- **`MutedList.f040.test.tsx`:** post rows (link text, excerpt with curly quotes, no excerpt line when null, aria-label), the three changed texts, unmute and focus, game and thread rows unchanged.
- **`FollowListPage.f040.test.tsx`:** a Follow button per row with `isFollowing`; `You` on your own row; the `Blocked` badge for a blocked user; signed-out rows.
- **`NotificationSettings.f040.test.tsx`:** the new `postHearts` hint. **`HelpPage.test.tsx`:** the four § 0.14 entries verbatim and in order. **`ApiClient.f040.test.ts`:** the four methods (method, path, encoding).
- **Updated, not weakened:** `BlockDialog.test.tsx` (point 3), `MutedList`/`NotificationsPage.f018` texts, `HelpPage.test.tsx` (two changed entries).

### Desktop
As listed in § 4 desktop-dev.

### Manual end to end
1. As Kai, post. As Mia and Sam, reply. As Mia, heart Sam's reply: Sam gets `Mia hearted your reply`, and opening it lands on the reply.
2. As Kai, open the post and choose `Mute post`: the bell drops by the post's unread notifications. Sam replies again, and Kai gets nothing. `Unmute post`, and the next reply notifies.
3. As Mia, on `/notifications`, choose `Mute this post` on a `mention` from the post: the toast has Undo, and Settings → Muted shows `Post by Kai` with the excerpt.
4. As Mia, press `Block` under one of Sam's replies and confirm: all of Sam's replies on the page collapse, and focus is on `Show reply`. Repeat from a comment on a game page.
5. With Sam blocked, Sam's collection is gone from Explore (home "Player collections") and from search, and is collapsed on the tag page and the game page shelf with `Show collection`.
6. Open Kai's followers: every row has Follow, Mia's own row says `You`, and Sam (if listed) shows `Blocked`.
7. Keyboard only: steps 2 and 4, with focus visible throughout. At 375 px, the post actions row wraps and the follow list rows keep the button on the right.
8. On desktop, steps 1, 2 and 4 against a LAN server; the OS notification for the reply heart shows no reply text.

## Implementation notes (as shipped, 2026-12-21)

- **Backend:** migration `0036_f040.sql` (verbatim from ARCHITECTURE), `notifications.rs`, `routes/{notifications,post_replies,posts,collections,search,follows}.rs`, `collections_snapshot.rs`. Tests: `tests/f040.rs` (17 tests plus `f040_query_plans_with_statistics`) and the ignored `tests/f040/cost.rs`; f018/review6 cap message, f049/f033 collection plans gain the block probe, f043 whole-object comparison, f008 trigger list.
- **Frontend:** `MutePostButton`, `BlockActionProvider`/`useBlockAction`/`BlockItemButton`/`ProfileBlockScope` in `Block.tsx`, reply hearts in `PostThread`/`HeartButton`, collapse in `CollectionCard`, Follow buttons on `FollowListPage`, `postReplyHeart` in `notifications.ts`, post rows in `MutedList`, Help entries. 13 new test files.
- **Desktop:** `f040.desktop.test.tsx` (5 tests); `WebGameProviders` already includes `BlockActionProvider`, so no source change.

**Departures**
1. **Profile pages:** items written by the profile's user show no per-item `Block` (`ProfileBlockScope`); the header's Block covers them. Items by others keep theirs.
2. **Focus after a block from content** runs from an effect after the dialog's closing commit, then one animation frame (found by the desktop test). Order: that item's placeholder, any placeholder for the user, `#pf-main`.
3. **`Post.notificationsMuted`** is a column of the permalink's own row query (`post_permalink_sql()`), not a separate `POST_MUTED_SQL` probe; `post_muted` is gone.
4. **`PostPage`** keeps `notificationsMuted` across the lock toggle (the lock response doesn't carry it).
5. **Reply link buttons** get the 44 px target at <= 640 px (missed by UI-POLISH-1).
6. **`MutePostButton`** hides when the notifications API is unsupported (the F018 rule). Its visible text on `/notifications` is `Mute this post`.
7. **Plans:** `IS_FOLLOWING_SQL` may use `idx_follows_followee_follower` with statistics (same point lookup). `explore_rows_sql()` keeps the `explore_ids_sql()` plan but is no longer covering.
8. **Extra (review 17 follow-up):** the filtered tag `total`/capped count now find matching tags from the `(tag, game_id)` index and probe for one published game each. `search dragon castle` 60.4 -> 34.2 ms (budget 60 kept); results proven equal on 15 terms.

**Measured** (release, `f040_cost`, medians of 20): reply heart 1.11 ms (budget 10); mute post with 50 unread 0.83 (10); mutes list of 500 2.57 (30); notifications limit 50 1.77 (10); collections with 1,000 blocks p1 / last 2.35 / 2.84 (5); search/collections `pixel` p2 with 1,000 blocks 19.9 (45); followers page 0.38 (5); permalink 0.25 vs baseline 0.24. The baselines in `cost.rs` are hard-coded medians from this machine, and the permalink budget (baseline x 1.1) has about 24 us of headroom; expect it to need re-baselining on other hardware.
