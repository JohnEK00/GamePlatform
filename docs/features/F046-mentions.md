# F046: @mentions in posts, replies and comments

Status: **shipped**. Size: **M**. Areas: backend, frontend, desktop (verification only). Engine: none.

`@username` in a post, a post reply (F031) or a game comment or comment reply (F006) links to that user's profile, and the user gets a `mention` notification. The composer suggests usernames after `@`. Blocks (F042a), notification settings and F018 mutes apply from day one.

Size breakdown:
- **backend:**
  - migration `0034_f046.sql`: three mention tables and `notification_settings.mentions`;
  - a new `src/mentions.rs` (the parser, the statements, the write hook and the read batches);
  - the hook in three write paths (`create_post`, `create_post_reply`, `create_comment`), inside their existing `BEGIN IMMEDIATE` transactions;
  - `mentions` on every `Post`, `PostReply` and `Comment` response, in one batched statement per response;
  - the notification kind `mention` with its setting, read assembly and thread-mute scope;
  - one endpoint, `GET /api/mention-suggestions`, and two rate-limit buckets;
  - a plan test with statistics present, and an ignored cost test.
- **frontend:**
  - a pure `mentions.ts` (the parser mirroring the server, the composer token logic and texts);
  - mention links in post, reply and comment bodies;
  - a `MentionAutocomplete` for the three composers;
  - the notification text, icon, mute action and settings switch;
  - one Help entry.
- **desktop:** one verification test. No source changes.

Contracts: `docs/API.md` § F046 additions, `docs/ARCHITECTURE.md` § F046 additions, `docs/GAME_FORMAT.md` § F046 additions (none).

Depends on: F006/F017/F020 (comments), F007/F018/F031 (notifications, mutes, kinds), F030/F031/F038 (posts and replies), F033 (people search, for comparison), F042a (blocks; § 0.18 of that spec is normative here). All shipped.

**Migration: `0034_f046.sql`.** The next free number becomes `0035`.

**Not folded in:**
- **F042b** (block from content, collection filters, `Blocked` on follower lists). Both of this round's areas are full: the backend has a migration, three write hooks, three read batches, a kind, an endpoint and two tests; the frontend has the autocomplete, which is the largest single UI piece since the F034 menu sheet. F042b shares no files with the mention work except `PostCard`/`CommentItem`, where it would collide. It stays after the F049 + F050 quality round.
- **Post mutes** for `mention` on posts and replies: F040 (post mutes) adds them for `postReply`, `postHeart` and `mention` together.

## 0. Decisions on ambiguities (read first)
Tests assert the texts, orders, ids and attributes below verbatim. `·` is U+00B7 and `…` is U+2026. Texts use the ASCII apostrophe `'`. "Author" is whoever writes the item, and "M" is a mentioned user.

### 0.1 Where mentions are allowed
| Text | Mentions? |
|---|---|
| Post bodies (F030, F038) | **yes** |
| Post reply bodies (F031) | **yes** |
| Game comment bodies, top-level and replies (F006) | **yes** |
| Screenshot captions (F005) | **no**: captions are short labels that are never shown in notifications (F024 § 0.8), and they aren't conversation |
| Post image alt text (F038) | **no**: it describes an image for screen readers, and a link inside alt text isn't possible |
| Bios, display names, collection titles, descriptions and notes, game texts, release notes | **no** |
| "Replying to @name" (F006/F031 `replyTo`) | **not a mention**: it is metadata, rendered as today. It already notifies through `reply`/`postReply`. |

In the "no" places, `@name` stays plain text, exactly as today.

### 0.2 Grammar (normative; server and client implement the same algorithm)
The input is the **stored** body (after the server's normalisation: CRLF/CR → LF, trimmed). A **mention token** starts at a `@` at index `i` when all of these hold:
1. **Name:** the characters after the `@` form a maximal run of `[A-Za-z0-9_]` of length **3–24** (the `validate_username` alphabet and length). A run of 1–2 or 25+ characters is not a token. It is never truncated.
2. **Left boundary:** `i = 0`, or the character before the `@` is one of: U+0020 space, U+000A line feed, U+00A0 no-break space, U+3000 ideographic space, `(`, `[`, `{`, `<`, `"`, `'`.
3. **Right boundary:** the character after the run is not `@` (end of text is fine). Because the run is maximal, the next character is never a name character either.
4. **Not inside a URL:** the **word** containing the `@` doesn't contain the substring `://`. A word is a maximal run of characters other than the four whitespace characters in rule 2.

Consequences (all in the test vectors, § 6):
- `mia@example.com`: not a token (rule 2: `a` precedes the `@`).
- `@mia@example.com`: not a token (rule 3).
- `https://example.com/@mia`, `https://x.io/(@mia)` and `(https://x.io)@mia`: not tokens (rule 4, and rule 2 for the first).
- `@mia.`, `@mia,`, `@mia's`, `(@mia)`, `"@mia"` and `@mia!`: tokens for `mia`.
- `@mia_2` is a token for `mia_2`; `@mia-2` is a token for `mia` (`-` ends the run).
- `#@mia`, `x@mia`, `@@mia` and `.@mia`: not tokens (rule 2).
- `@ab` and `@abcdefghijklmnopqrstuvwxyz`: not tokens (rule 1).
- `@mia` on a new line: a token (LF is a boundary).

**Case:** usernames are matched case-insensitively (ASCII lowercase against `users.username_lower`). The link text keeps the case as typed (`@MIA`), and the link goes to `/u/{stored username}`.

**The cap: 5 per item.** The **candidates** are the distinct lowercased token names in order of first appearance, and only the **first 5** are considered. Later distinct names stay plain text, even when they exist. Repeats of a considered name are linked every time. A candidate that doesn't resolve still uses its slot, so the rule never depends on which accounts exist. Going over 5 is not an error: the body is accepted, and the composer shows a hint (§ 0.10).

Parsing never rejects a body and never changes the stored text.

### 0.3 Resolution, storage and what links
- **At write time,** inside the item's existing `BEGIN IMMEDIATE` transaction, the candidates are resolved against `users.username_lower`. A row is stored for each one that matches: `post_mentions`, `post_reply_mentions` or `comment_mentions`, with `(item, user, position)`, where `position` is the candidate's 0–4 index.
- **Resolution is fixed at write time:**
  - a user created later with a typed name isn't linked in old items;
  - a deleted user's rows cascade away, so their mention becomes plain text everywhere;
  - a later account that reuses a freed name is **not** linked to the old item.
- **Your own name** is stored and links, but never notifies (§ 0.6).
- **Blocked users** (either direction) are stored and link like anyone (F042 § 0.18). Only the notification is suppressed (§ 0.7).
- **Existing content:** there is no backfill. Posts, replies and comments written before F046 have no rows, so their `@name` text stays plain, and nobody is notified about old content.
- **Responses:** every `Post`, `PostReply` and `Comment` gains `mentions: UserRef[]`: the resolved users in `position` order (at most 5, with no duplicates; `[]` when none). This applies to every endpoint that returns them, including the feed's `postCreated` items, pinned posts, permalinks, game and collection post lists, threads, `GET /api/comments/{id}` and create responses. It is one batched statement per response, never one per item.
- **Client linking rule:** a token (§ 0.2, without the cap) is linked when its lowercased name equals the lowercased `username` of an entry in `mentions`. Everything else stays text. Every matching name is among the first 5 candidates, so the client never re-applies the cap for linking.
- **Usernames can't change today.** If a rename feature ships, it must decide how old mention text maps to the renamed user; F046 links only names that match `mentions`.

### 0.4 Interaction with `linkifyPost` and comment bodies
- **Posts and post replies:** `linkifyPost(body, mentions = [])` returns `text`, `link` (URL) and `mention` segments: `{ type: "mention"; text: string; username: string }`. Here `text` is the token as typed, including the `@`, and `username` is the stored username from `mentions`.
  - URLs are found exactly as today (F030 § 0.4). Mention tokens are found on the whole body with § 0.2. They never overlap: rule 4 excludes every word that contains a URL.
  - Segments come in body order, and adjacent text is merged.
  - Called without `mentions` (older servers, existing callers), the output is identical to today's.
- **Comments:** comments have never linked URLs, and F046 doesn't change that. `CommentItem` renders `linkifyMentions(body, mentions)`, which returns `text` and `mention` segments only.
- **Rendering a mention:** `<Link to="/u/{username}" className="pf-mention">{text}</Link>` (a React Router link: in-app, the same tab, no `rel`, and it works under the desktop HashRouter). There is no title, hover card or extra accessible name: the link text is `@name`.
- **Never as HTML:** bodies stay React text nodes.
- **Excerpts:** notification excerpts, admin report previews and F041 previews show the text as typed (`@mia`), with no links.

### 0.5 The `mention` notification
- **Kind** `mention`, setting **`mentions`** (default on). Switch label: `Mentions of me`. Hint: `Someone mentions your @username in a post, reply or comment.` It goes after `Hearts on my posts`.
- **Group:** one notification per (recipient, item). The group keys are `mention:post:{postId}`, `mention:reply:{replyId}` and `mention:comment:{commentId}`. `Dedupe::None`: an item is written once and never edited, so a group has exactly one event and nothing ever coalesces. Five mentions of you in five posts are five notifications.
- **Stored columns:**

| Item | `notifications` | `notification_events` |
|---|---|---|
| post | `post_id` = the post; `game_id`, `comment_id` NULL | no item column |
| post reply | `post_id` = the reply's post | `post_reply_id` = the reply |
| comment (top-level or reply) | `game_id` = the game; `comment_id` = the thread root (the comment itself when top-level) | `comment_id` = the mentioning comment |

- **Response** (`Notification`, kind `mention`):
  - `actors` = [the author], `actorCount` 1, `eventCount` 1, `ownsThread` false, `creatorHeart` false.
  - New field **`mentionIn`**: `"post"`, `"postReply"` or `"comment"` (null for other kinds). It is derived from the group key prefix.
  - post: `postId` = the post, `game` null, `commentId` null, `threadId` null, `excerpt` = the post body's first 140 code points, `path` `/p/{postId}`.
  - postReply: `postId` = the post, `excerpt` = the reply body's first 140, `path` `/p/{postId}?reply={replyId}`.
  - comment: `game` = the game, `commentId` = the mentioning comment, `threadId` = the thread root, `excerpt` = the comment body's first 140, `path` `/games/{gameId}?comment={commentId}`.
- **Summary texts** (`notificationParts`). The actor is a `name` part and the game title a `title` part:
  - post: `{actor} mentioned you in a post`
  - postReply: `{actor} mentioned you in a reply`
  - comment: `{actor} mentioned you in a comment on {title}`
  - a missing or unknown `mentionIn`: `{actor} mentioned you`
- **Icon:** `@` in `span.pf-notif__kind.pf-notif__kind--mention` (`aria-hidden="true"`), after the existing kind icons.
- **OS notifications (desktop, F007):** the body is the summary only. It never includes the excerpt or any body text. Game titles appear as for the `comment` kind. `osNotificationText` returns `notificationText` for `mention`, and a test pins that no excerpt reaches it.
- **Mute action** (`muteActionFor`): comment → `{ target: "thread", id: threadId, label: "Mute thread on {title}" }`; post and postReply → `null`. Post mutes are F040.

### 0.6 Who is notified
The mention notifications are written **after the item's transaction commits**, best effort, after the item's existing notifications, through `notifications::notify_pool`. Candidates come from the rows just inserted, in `position` order. A mentioned user M is **skipped** when:
1. M is the author (no self-mention; `notify` already skips actor = recipient);
2. M already receives a more specific notification for the same item, **whether or not that notification is then suppressed by M's settings or mutes**:
   - **post reply:** M is the post's author or the `replyTo` user (they get `postReply`);
   - **top-level comment:** M is the game's owner (they get `comment`);
   - **comment reply:** M is the thread root's author or the `replyTo` user (they get `reply`);
3. **comment on an unpublished game:** comments there are only possible by the owner (and admins). The mention is stored and links, but nothing is written, because the F007 visibility rule would hide it until a later publish;
4. the author's **`Limit::MentionNotify`** bucket is empty (§ 0.9). That mention and the rest of the item's are skipped silently;
5. then `try_notify` applies, in order:
   - a block in either direction (§ 0.7);
   - M's `mentions` setting being off;
   - an F018 game or thread mute (comment mentions only: `game_id` and `thread_id` = root are set; post and reply mentions have neither).

Two items written by different requests are never merged. An admin's mentions follow the same rules.

### 0.7 Blocks (F042 § 0.18, made concrete)
- **No notification in either direction.** `try_notify`'s first statement is the block check, so no `mention` is written while A has blocked M or M has blocked A. At block time, F042's purge already deletes every event by B in A's inbox, `mention` included. Unblocking restores nothing.
- **Writing is never refused.** A body that mentions someone you blocked, or someone who blocked you, is accepted (201). It is stored and links for everyone.
- **What each side sees** (A = author, M = mentioned):

| Situation | A's view | M's view | Everyone else |
|---|---|---|---|
| M blocked A | `@m` links to M's profile | A's item is collapsed (`Hidden: you blocked @a.`), so the mention is too (F042 § 0.13). `Show` reveals the item, with the link. No notification. | normal link |
| A blocked M | normal link, and M's profile behind `View profile` (F042 § 0.12) | normal link; no notification | normal link |

- **Autocomplete** leaves out users the author blocked **and** users who blocked the author (server, both directions), plus anyone in the client's block store (blocks made in this session).
- **Accepted leak:** B can notice that A is missing from B's suggestions while A appears in people search. F042 § 0.8 accepts the same for feed suggestions.

### 0.8 Deletion and edits
- **Deleting an item withdraws its mention notifications, read or unread**, through the foreign keys. No new code is needed:
  - post: `notifications.post_id` cascades, and its reply mentions go with the replies;
  - reply: `notification_events.post_reply_id` cascades, and `notification_events_last_gone` deletes the notification;
  - comment: `notification_events.comment_id` cascades (with the trigger); a deleted thread root also cascades its replies and `notifications.comment_id`.
  - This covers author deletes, owner deletes (F017) and admin deletes.
  - Desktop OS notifications already shown can't be withdrawn (F007).
- **Mention rows** cascade with their item and with the mentioned user.
- **Edits:** posts, replies and comments can't be edited, so a mention is evaluated exactly once. **Forward rule:** if editing ships, only users newly added by the edit may be notified, and removed ones are withdrawn only while unread. This is not built now.

### 0.9 Rate limits and abuse
- **Writes:** no new limit on posting. Mentions ride on `Limit::Post` (10 per 10 min), the F030 25-posts-in-24-hours cap, `Limit::PostReply` (30 per 10 min), `Limit::Comment` (30 per 10 min) and F020 slow mode.
- **`Limit::MentionNotify`: 50 per hour, per author.** It is charged once per mention notification attempt that survives § 0.6 steps 1–3. When it is empty, the remaining mentions of that item and of later items aren't notified until it refills. **There is no 429:** the item is still stored and links. This bounds a spammer to 50 mention notifications an hour across all their targets.
- **`Limit::MentionSuggest`: 120 per minute, per user,** for `GET /api/mention-suggestions` (429 `rate_limited` with `Retry-After`). It is its own bucket, so typing never uses up `Limit::Search`. The endpoint is a bounded index range, so it doesn't take the F033 search gate.
- **Targeted harassment:** the target blocks (F042a) or turns `mentions` off. Reports work as today.

### 0.10 Composer autocomplete (`MentionAutocomplete`)
**Where:** the post composer (`PostComposer`), the post reply form (`PostThread`) and `CommentForm` (top-level, reply and moderator forms). Not in alt text, captions or any other field.

**Endpoint:** `GET /api/mention-suggestions?q={prefix}` (🔒). This is a new endpoint, not people search:
- people search ranks by substring and follower count over a full `users` scan behind the search gate;
- its block filter is one way only;
- suggestions need a prefix match on usernames only, people you follow first, both-way block filtering and no gate.

The rules:
- **`q`:** 1–24 characters of `[A-Za-z0-9_]`, with one optional leading `@` stripped. Anything else → 400 `bad_request` `q must be 1-24 letters, digits or underscores`.
- **Matching:** `username_lower` starts with `lower(q)`. Display names aren't matched (a mention is a username).
- **Order:**
  1. an exact match first;
  2. then users the caller follows, by `username_lower`;
  3. then everyone else, by `username_lower`.
- **Size and exclusions:** at most **8** items. The caller is excluded, and so are blocks both ways.
- **Response:** `{ items: MentionSuggestion[] }`, where `MentionSuggestion = { user: UserRef; following: boolean }`.

**Trigger (client):** the list is open while all of these hold:
- the caret is collapsed (`selectionStart === selectionEnd`) and no IME composition is active;
- the text before the caret ends with `@` + 1–24 name characters;
- that `@` passes § 0.2 rules 2 and 4 (left boundary, not in a URL word);
- the character after the caret isn't a name character.

The query is those name characters. Just `@` opens nothing.

**Requests:**
- **Debounce 150 ms** after the last input.
- Results are cached per lowercased query for the life of the composer.
- A response for an older query is ignored (a sequence number); the request is also aborted.
- No spinner. While a request runs, the previous list stays.
- An error, 429 or empty result closes the list silently.
- A 404 (older server) turns autocomplete off for the session.
- The client also drops users in its block store.

**List markup:**
- `ul#{id}` `role="listbox"` `aria-label="Suggested people"`, rendered right after the textarea, full width of the field.
- Each `li` is `role="option"` with `id="{id}-opt-{i}"` and `aria-selected` on the active one. It contains:
  - the avatar (24 px);
  - the display name;
  - `@username`;
  - `Following` as a `pf-badge` when `following`.

**Textarea attributes** (it keeps its native textbox role, see below):
- always: `aria-autocomplete="list"`;
- while open: `aria-controls="{id}"` and `aria-activedescendant="{id}-opt-{active}"`;
- both are removed when the list closes.

**Keyboard** (only while the list is open; otherwise every key behaves as today):
- `ArrowDown` / `ArrowUp`: move the active option, wrapping. The first option is active when the list opens or its results change.
- `Enter`: insert the active option. `preventDefault`, so no newline and no submit.
- `Escape`: close the list only (`preventDefault` and `stopPropagation`, so a reply form isn't cancelled and a dialog doesn't close). It stays closed until the query text changes.
- `Tab` and `Shift+Tab`: close the list and move focus as usual (never hijacked).
- `Home`/`End`, `ArrowLeft`/`ArrowRight` and typing: normal textarea behaviour. The query is then re-evaluated.

**Insert:**
- `@{typed}` before the caret is replaced with `@{username}` (the stored case) followed by one space. The space is skipped when the next character is already whitespace.
- The caret goes after the insertion and focus stays in the textarea.
- The change goes through the component's normal `onChange` path, so drafts, the counter and validation update.

**Pointer and touch:**
- `pointerdown` on an option calls `preventDefault` (focus and the on-screen keyboard stay), and `click` inserts.
- Options are at least 44 px tall.
- Blur closes the list.

**Announcements:** a polite live region in the component reads the following when the list opens or its count changes:
- `{n} people found. Use the up and down arrow keys to choose, and Enter to insert.`;
- `1 person found. Press Enter to insert.` for one.

Nothing is read on close.

**Why not `role="combobox"` on the textarea:**
- it would replace the multi-line textbox semantics that screen readers rely on in a composer;
- `aria-expanded` isn't allowed on a textbox.

The APG combobox keyboard model, `aria-activedescendant`, `aria-autocomplete`, `aria-controls` and the live region give the same information.

**Mobile (≤ 480 px):**
- the list shows at most 5 rows, then scrolls (`max-height`), and stays docked under the textarea, not at the caret;
- the `Following` badge and the display name truncate with an ellipsis.

**Cap hint:** when the text has more than 5 distinct candidates (§ 0.2), a muted line appears under the field: `Only the first 5 people you mention are linked and notified.` (`p.pf-mention-hint`, referenced from the textarea's `aria-describedby`). It isn't an error, and posting stays enabled.

### 0.11 Privacy
- **There are no private profiles on the platform,** so every username, display name and avatar is already public at `/u/{u}` and in people search.
- A mention reveals only that public `UserRef`, and that the author wrote `@name`.
- **Signed-out visitors** see mention links like everyone. `mentions` doesn't depend on the viewer.
- **The suggestions endpoint is signed-in only** and returns only `UserRef` plus the caller's own `following` flag. That flag is the caller's own data, already shown by `isFollowing` elsewhere. It returns no follower counts or emails.
- **Mention rows aren't exposed** as a list: there is no "mentions of me" page or endpoint in F046. The `/notifications` list is the only way to find your mentions.
- **Logs** at `info` or above never contain mention pairs.

### 0.12 F041 previews
They are unchanged. A post preview's description is the first 200 characters of the body as typed (`@mia` stays text), and previews never depend on a viewer or on `mentions`. No cache invalidation is needed: mention rows only change by cascade, when the post itself is removed, which already clears the cache.

### 0.13 Help (`pages/HelpPage.tsx`, topic `posts`)
One entry after the existing ones:
- **`How do @mentions work?`** `Type @ and the start of a username in a post, reply or comment, then choose a person from the list. They get a notification unless they've turned off Mentions of me in Settings, and the name links to their profile. Only the first 5 people you mention in each post, reply or comment are linked and notified. People who blocked you, or whom you blocked, aren't notified and aren't suggested.`

### 0.14 Desktop
- No source, menu or capability changes.
- OS notifications come from the shared provider and use `osNotificationText` (§ 0.5).
- Mention links are in-app router links, so they work under the HashRouter.

### 0.15 Responsive behaviour
- The suggestion list is as wide as the textarea at every width, with its rows truncated (§ 0.10).
- Mention links wrap like text (`overflow-wrap: anywhere` is inherited from the body).
- The cap hint wraps under the counter at 375 px.

## 1. Goal and user stories
**Goal:** let people bring someone into a conversation by name, so posts and threads become social rather than broadcast, with safety rules from day one.

- As a creator, I write `Thanks @mia for the level ideas!` in a dev-log post. Mia gets `Creator mentioned you in a post`, and her name links to her profile.
- As a player replying in a thread, I type `@sa`, see `sam` (whom I follow) first, press Enter, and `@sam ` is inserted.
- As a mentioned player, I open the notification and land on the exact reply or comment.
- As a player who blocked someone, I never get their mentions, and they can't find me in their suggestions.
- As a player who gets too many mentions, I turn off `Mentions of me`, or mute the game thread.
- As a screen-reader user, I hear how many people were found, move with the arrows and insert with Enter, without losing the textarea.

## 2. UX notes
- Mention links use the accent link colour and `font-weight: 600` (`.pf-mention`), with no underline until hover or focus. Existing tokens only.
- The list looks like the F034 user menu items (`pf-menu` tokens): a panel shadow, the active row with `--pf-surface-2` and an outline that stays visible in forced colours.
- No new routes, no new pages and no animations.
- The `Following` badge is the existing `pf-badge`.

## 3. Contract changes (summary; normative text lives in docs/)
- **API.md § F046 additions:**
  - `mentions` on `Post`, `PostReply` and `Comment`;
  - the kind `mention`, `Notification.mentionIn` and `NotificationSettings.mentions`;
  - `MentionSuggestion` and `GET /api/mention-suggestions`;
  - the grammar and cap, the notification rules and the block rules;
  - `Limit::MentionNotify` and `Limit::MentionSuggest`; privacy.
- **ARCHITECTURE.md § F046 additions:**
  - migration `0034_f046.sql` (normative SQL) and `src/mentions.rs`;
  - the statements with their index forms, the write hook and the read batches;
  - the notification read and mute changes;
  - the plan and cost tests, the UI modules and ownership.
- **GAME_FORMAT.md § F046 additions:** none.

## 4. Per-area tasks

### backend-dev (`backend/**`)
1. **Migration** `migrations/0034_f046.sql`: copy ARCHITECTURE § F046 "Migration" verbatim. Never edit `0001`–`0033`.
2. **`src/mentions.rs`** (new; `pub mod mentions;` in `lib.rs`):
   - `pub const MENTIONS_MAX: usize = 5;`
   - `pub fn parse(body: &str) -> Vec<String>`: § 0.2 exactly. It returns the distinct lowercased candidates in first-appearance order, at most 5. It works on `char`s (not bytes) for the boundary and word rules.
   - The SQL constants from ARCHITECTURE § F046: `POST_MENTIONS_INSERT_SQL`, `REPLY_MENTIONS_INSERT_SQL`, `COMMENT_MENTIONS_INSERT_SQL`, `POST_MENTIONS_FOR_SQL`, `REPLY_MENTIONS_FOR_SQL`, `COMMENT_MENTIONS_FOR_SQL`, `SUGGEST_FOLLOWED_SQL`, `SUGGEST_OTHERS_SQL`.
   - `pub enum MentionItem<'a> { Post(&'a str), Reply(&'a str), Comment(&'a str) }`.
   - `pub async fn store(tx: &mut SqliteConnection, item: MentionItem<'_>, body: &str) -> sqlx::Result<Vec<String>>`: `parse`, then nothing when empty, else the insert with `json(candidates)`. It returns the inserted user ids in `position` order (`RETURNING user_id, position`, sorted in Rust).
   - `pub async fn for_posts / for_replies / for_comments(db, ids: &[String]) -> AppResult<HashMap<String, Vec<UserRef>>>`: one statement each, sorted by `position`. Empty `ids` → no query.
   - `pub async fn notify(state, actor: &str, item: NotifyItem, mentioned: Vec<String>, skip: &[&str])`: § 0.6 steps 1, 2 (the `skip` list), 4 and 5. `NotifyItem` carries the group key, the post, reply, game, root and comment ids per item type, and `publishedGame: bool` for step 3.
3. **`src/ratelimit.rs`:**
   - `Limit::MentionNotify`, doc `/// F046 mention notifications written per author (no 429; skipped when empty): 50 per hour, per user`, quota `(50, Duration::from_secs(3600))`;
   - `Limit::MentionSuggest`, doc `/// F046 GET /api/mention-suggestions: 120 per minute, per user`, quota `(120, Duration::from_secs(60))`.
   - `MentionNotify` uses `limiter.check` and treats `Err` as "skip"; nothing is refunded.
4. **`src/blocks.rs`:** `pub fn not_blocked_either(viewer_param: &str, user_col: &str) -> String`: the two `NOT EXISTS` fragments from ARCHITECTURE § F046, both `INDEXED BY sqlite_autoindex_user_blocks_1`. Unit-test its text.
5. **Write paths:**
   - **`routes/posts.rs` `create_post`:** inside the transaction, after the guarded insert and the F038 image attach, call `mentions::store(MentionItem::Post(id), &body)`. After the commit, call `mentions::notify` (no skip list; `publishedGame` n/a).
   - **`routes/post_replies.rs` `create_post_reply`:** `store(Reply(id))` after the guarded insert, before the commit. After the existing `postReply` notifications, call `notify` with skip = [post author, `replyTo` user].
   - **`routes/comments.rs` `create_comment`:** `store(Comment(id))` after the insert, before the commit. After `notify_new_comment`:
     - top-level: skip = [game owner];
     - reply: skip = [root author, `replyTo` user].
     - `notifications.comment_id` = root (or the comment itself), the event comment = the new comment, and `publishedGame` = `game.published`.
   - A failure in `store` fails the request, like any statement in the transaction. `notify` is best effort.
6. **Read paths** (every response that returns these types; add `pub mentions: Vec<UserRef>` to each struct, serde camelCase):
   - `Post`: `posts_for` (profile, game, collection, pinned, permalink, feed `postCreated`, create) calls `for_posts` once, next to `images_for`;
   - `PostReply`: `list_post_replies` and the create response call `for_replies`. `replies_from_rows` stays sync and takes the map;
   - `Comment`: `into_threads` (roots and previews in one call), `list_replies`, `load_comment` and `get_comment` call `for_comments`. `comments_from_rows` stays sync and takes the map.
7. **`src/notifications.rs`:**
   - `Kind::Mention` (`"mention"`, setting column `mentions`) in `ALL`. `mention_post_group(id)`, `mention_reply_group(id)` and `mention_comment_group(id)`.
   - `NotificationSettings.mentions`, `SettingsPatch.mentions`, `load_settings` and `update_settings` (`?13`), and `routes/notifications.rs` parsing `mentions`.
   - `list_page`:
     - `mention` with a reply group joins the existing newest-live-reply batch;
     - with a comment group, it joins the existing newest-comment batch;
     - with a post group, it uses the existing post excerpt batch.
     - `mentionIn`, `excerpt`, `commentId`, `threadId`, `postId` and `path` follow § 0.5.
     - `Notification.mention_in: Option<&'static str>`.
   - `mute_thread`'s mark-read: `kind IN ('reply', 'pinned', 'mention')`. `mute_game` is unchanged (it is scoped by `game_id`).
8. **`src/routes/mentions.rs`** (new; `pub mod mentions;`) with `suggest`:
   1. auth (401);
   2. `limit_user(Limit::MentionSuggest)` (429);
   3. parse `q` (400);
   4. `SUGGEST_FOLLOWED_SQL` with limit 8, then `SUGGEST_OTHERS_SQL` with limit 16;
   5. merge in Rust: an exact match first (from either list), then followed, then others not already listed. Truncate to 8.

   Route: `.route("/mention-suggestions", get(mentions::suggest))`.
9. **`backend/README.md`:** the two limit rows and a "Mentions" note (three tables, write-time resolution, no backfill).
10. **Existing tests:**
    - add `"mentions": []` where suites compare a whole `Post`, `PostReply` or `Comment`;
    - add `"mentions": true` and `"mentionIn": null` where suites compare whole settings or notifications (`tests/f007.rs`, `f018.rs`, `f031.rs`);
    - `Kind::ALL` length tests.
    - Every existing plan test must pass unchanged.
11. **`tests/f046.rs`** (§ 6).

**Acceptance:** from `backend/`: `CARGO_INCREMENTAL=0 cargo test -j 2` (every suite), `cargo clippy --all-targets -- -D warnings`, `cargo fmt --check`, then `cargo test --release --test f046 -- --ignored --nocapture f046_cost` with its numbers in the hand-off. No new crates.

### frontend-dev (`packages/ui/**`, `apps/web/**`)
1. **Types** (`api/types.ts`, exported):
   - `Post.mentions?`, `PostReply.mentions?` and `Comment.mentions?: UserRef[]` (doc: "F046. Older servers omit it: no links.");
   - `NotificationKind` gains `"mention"`, and `Notification.mentionIn?: "post" | "postReply" | "comment" | null`;
   - `NotificationSettings.mentions?: boolean`;
   - `MentionSuggestion`, `MentionSuggestions`.
2. **Client** (`api/client.ts`): `mentionSuggestions(q: string, signal?: AbortSignal)` → `GET /api/mention-suggestions?q={encodeURIComponent(q)}`.
3. **Pure helpers** `mentions.ts` (new, ASCII-only like `posts.ts`):
   - `MENTIONS_MAX = 5`, `MENTION_SUGGEST_DEBOUNCE_MS = 150`, `MENTION_SUGGEST_LIMIT = 8`;
   - `findMentionTokens(body): { start: number; end: number; name: string }[]` (§ 0.2 rules 1–4, in UTF-16 indices; no cap);
   - `mentionCandidates(body): string[]` (distinct lowercased, capped at 5, the server's `parse`);
   - `linkifyMentions(body, mentions)`;
   - `mentionQueryAt(text, caret): { start: number; query: string } | null` (§ 0.10 trigger);
   - `applyMention(text, start, caret, username): { text: string; caret: number }`;
   - texts: `MENTION_CAP_HINT`, `MENTION_LIST_LABEL`, `mentionsFoundText(n)`, `MENTION_HELP_*`;
   - `isValidMentionSuggestion`.
4. **`posts.ts`:** `linkifyPost(body, mentions?)` with the `mention` segment (§ 0.4). `PostSegment` gains the variant. Existing outputs are unchanged without `mentions`.
5. **Rendering:**
   - `PostBody` takes `mentions` and renders mention segments as `Link.pf-mention`. `PostCard` passes `post.mentions`, and `PostReplyItem` passes `reply.mentions`.
   - `CommentItem` renders `linkifyMentions(c.body, c.mentions ?? [])` inside `p.pf-comment__body`.
6. **`components/MentionAutocomplete.tsx`** (new): `useMentionAutocomplete({ textareaRef, value, onChange })` → `{ textareaProps, list, hint }`, with the § 0.10 behaviour.
   - Wire it into `PostComposer`, `PostThread`'s reply form and `CommentForm`.
   - In `CommentForm` and the reply form, the existing Escape-to-cancel runs only when the list is closed.
7. **Notifications:**
   - `notifications.ts`: `"mention"` in `NOTIFICATION_KINDS`, the § 0.5 parts, `muteActionFor`, and `osNotificationText` (summary only);
   - `NotificationItem`: the `@` icon;
   - `NotificationSettings`: the `mentions` field after `postHearts`, hidden when the server omits it (the F031 rule).
8. **`pages/HelpPage.tsx`:** § 0.13.
9. **Styles** (`styles.css`):
   - `.pf-mention`;
   - `.pf-mention-list` (`__option`, `__option[aria-selected="true"]`, `__name`, `__handle`), with forced-colours outlines and the ≤ 480 px `max-height`;
   - `.pf-mention-hint`.
   - Existing tokens only.
10. **Exports** (`index.ts`): `mentions.ts` exports, `useMentionAutocomplete`, types.
11. **README** (`packages/ui/README.md`): a "Mentions" note.
12. **Tests** (§ 6). Don't weaken any F030/F031/F038/F042/F048 assertion. Fixtures only gain `mentions: []` where a test needs it.

**Acceptance:** `npm test -w @webgame/ui` (twice), `npm run typecheck -w @webgame/ui`, `npm run build:ui`, `npm run build:web`, `npm test -w @webgame/desktop`.

### desktop-dev (`apps/desktop/**`)
1. **`src/__tests__/f046.desktop.test.tsx`**, following `f042.desktop.test.tsx` (real `App`, hash router, `SERVER_STORAGE_KEY` = `http://192.168.1.5:8080`, mocked `fetch` and Tauri, signed in as `mia`). Skip it with `HAS_F046_UI = "useMentionAutocomplete" in ui` until the built UI has it. Assert:
   - **`#/p/p1`** (a post by `sam` with body `Hi @mia and @nobody` and `mentions: [mia]`): a link `@mia` with `href` `#/u/mia`, and `@nobody` as plain text;
   - **`#/u/mia/posts`** (typing in the composer):
     - typing `Hey @sa` sends `GET http://192.168.1.5:8080/api/mention-suggestions?q=sa` after the debounce (fake timers);
     - the mock returns `sandra` then `sam`; the listbox `Suggested people` shows both, with `sandra` active;
     - `ArrowDown` then `Enter` makes the textarea value `Hey @sam ` and keeps focus in the textarea;
   - **OS notifications:** a `mention` notification produces an OS notification body `Sam mentioned you in a post` (the F007 desktop path), with no excerpt text.
2. No source, menu or README changes.

**Acceptance:** `npm run build -w @webgame/desktop`, `npm test -w @webgame/desktop`, `cd apps/desktop/src-tauri && cargo test` and `cargo clippy --all-targets -- -D warnings`.

### engine-dev
None. Not dispatched.

### Docs (project-manager, after the round)
- README "Features": the Social bullet gains "@mentions in posts, replies and comments (linked, with notifications and username suggestions)".
- ROADMAP: F046 → shipped.

### Sequencing
- backend-dev and frontend-dev run in parallel against API § F046. The frontend mocks the endpoint and the new fields.
- desktop-dev runs after frontend-dev, because its test needs the built `@webgame/ui`.

## 5. Edge cases and security
- **Injection:** candidates are bound as one JSON array (`json_each`), never interpolated. `parse` accepts only `[A-Za-z0-9_]` names. Bodies are still rendered as text nodes, and a mention link's `to` is built from the server's stored `username` (`encodeURIComponent`), never from the typed text.
- **Spoofing:** the typed case is shown (`@MIA`), but it links only when the server resolved it. A display name never makes a link.
- **Look-alikes:** usernames are ASCII-only, so homoglyph usernames can't exist. A Cyrillic `@міа` isn't a token.
- **Notification storms:** bounded by `Limit::MentionNotify` (50/hour per author), the per-item cap of 5 and the existing posting limits.
- **Probing:** "does user X exist" is already public at `/u/{x}` and in people search; suggestions add nothing. "Did X block me": accepted, § 0.7.
- **Deleted users:** their mention rows cascade (`idx_*_mentions_user`), so their name becomes plain text. Their own items cascade as today.
- **Thread locks, comment modes, slow mode, caps and blocks on the item:** a refused item stores nothing and notifies nobody (the transaction rolls back, or never starts).
- **Races:** the mention rows are inserted in the item's transaction. Notifications come after the commit, so a reader never sees a notification for an item that doesn't exist. An item deleted between commit and notify gets its notification inserted and then cascaded on the delete, or the insert fails on its foreign key and is logged at `warn` (best effort).
- **Comments on unpublished games:** stored, no notification (§ 0.6 step 3). If the game is unpublished later, existing comment mentions are hidden by the F007 visibility rule and come back on publish.
- **Hidden attachments:** a post attaching a later-unpublished game still shows its mentions (posts are public).
- **Older clients:** they ignore `mentions` and `mentionIn`, and drop the unknown kind `mention` (F007 rule). Their users simply see plain `@name`.
- **Older servers:** `mentions` is absent, so there are no links. The suggestion endpoint 404s, so autocomplete is off for the session. `mentions` is missing from settings, so the switch is hidden.
- **Long bodies:** comments are up to 2,000 code points. Parsing is one linear pass, and the cap of 5 bounds the statement.
- **Query plans:** every new statement names its index (`INDEXED BY`) and fixes join order (`CROSS JOIN`), and the plan test runs with statistics present (§ 6).

## 6. Test expectations

### Shared parser vectors (both `src/mentions.rs` unit tests and `mentions.test.ts`; identical tables)
| Body | Candidates |
|---|---|
| `@mia hi` | `["mia"]` |
| `hi @Mia and @MIA` | `["mia"]` |
| `mia@example.com` | `[]` |
| `@mia@example.com` | `[]` |
| `see https://example.com/@mia` | `[]` |
| `https://x.io/(@mia)` | `[]` |
| `(https://x.io)@mia` | `[]` |
| `(@mia) "@sam" '@kai'` | `["mia","sam","kai"]` |
| `@mia. @sam, @kai's` | `["mia","sam","kai"]` |
| `@mia-2 @mia_2` | `["mia","mia_2"]` |
| `#@mia x@mia @@mia .@mia` | `[]` |
| `@ab @abcdefghijklmnopqrstuvwxyz` | `[]` |
| `@abcdefghijklmnopqrstuvwx` (24) | `["abcdefghijklmnopqrstuvwx"]` |
| `line\n@mia` | `["mia"]` |
| `a @mia b　@sam` | `["mia","sam"]` |
| `@a1b @b2c @c3d @d4e @e5f @f6g` | `["a1b","b2c","c3d","d4e","e5f"]` |
| `@mia @mia @sam` | `["mia","sam"]` |

### Backend (`tests/f046.rs`, plus unit tests in `src/mentions.rs` and `src/blocks.rs`)
- **Storage and responses:**
  - a post `Hi @Mia and @nobody and @SAM`: `mentions` = [mia, sam] in that order on the create response, the permalink, the profile list, the feed `postCreated` item and the game post list;
  - the same for a reply (thread list and create response) and a comment (game list, `GET /api/comments/{id}`, replies list, create response);
  - 6 distinct names: only the first 5 are considered, and a 6th existing user isn't in `mentions`;
  - self-mention: in `mentions`, no notification;
  - a pre-F046 row (inserted directly, no mention rows): `mentions: []`.
- **Deleted user:** delete M, and the item's `mentions` no longer contains M. A user registered later with M's name isn't added.
- **Notifications:**
  - a post mention: one `mention` with `mentionIn: "post"`, the excerpt, `postId` and path `/p/{id}`;
  - a reply mention: `mentionIn: "postReply"`, path `/p/{postId}?reply={rid}`;
  - a comment mention: `mentionIn: "comment"`, `game`, `commentId`, `threadId` = root, path `/games/{g}?comment={c}`;
  - two posts mentioning M: two notifications (no coalescing).
- **Skips (§ 0.6):**
  - a reply mentioning the post author or the `replyTo` user: only their `postReply`, no `mention`;
  - a top-level comment mentioning the owner: only `comment`;
  - a comment reply mentioning the root author or the `replyTo` user: only `reply`;
  - the same when that user has turned off `postReplies`/`comments`/`replies`: still no `mention`;
  - a comment by the owner on an unpublished game: stored, `mentions` returned, no notification.
- **Settings and mutes:**
  - `mentions: false` suppresses only `mention`;
  - a game mute and a thread mute suppress comment mentions;
  - `PUT` thread mute marks an unread comment `mention` in that thread read;
  - post and reply mentions ignore game mutes.
- **Blocks:**
  - M blocked A and A blocked M: in both cases, no `mention` is written, and the item is still created (201) with M in `mentions`;
  - after unblock, a new mention notifies;
  - an existing mention from B in A's inbox is deleted at block time.
- **Deletion:**
  - deleting the post (author, admin), the reply (reply author, post author) or the comment (author, owner, admin) deletes the mention notification, read or unread;
  - a thread root delete removes the mentions in its replies.
- **`Limit::MentionNotify`** (with a `ManualClock`): the author's 51st mention notification in an hour isn't written, the item is still 201 with `mentions`, and it is written again after the window.
- **Suggestions:**
  - 401 when anonymous; 400 for `q` empty, 25 characters, `mi-a`, `mi a` or `ü`; `@mi` works like `mi`;
  - order: exact first, then followed by name, then others by name; at most 8; never the caller;
  - users either side blocked are absent;
  - with a `ManualClock`, the 121st request in a minute → 429 with `Retry-After`;
  - `following` is correct.
- **Settings endpoint:** `GET` includes `mentions: true`, and `PUT { mentions: false }` persists.
- **Plan test `f046_query_plans_with_statistics`**, following `f042`:
  - **Data:** 5,000 users, 30,000 follows (one viewer with 2,000), 20,000 posts, 40,000 replies, 40,000 comments, 30,000 mention rows per table, and 2,000 blocks.
  - **Setup:** `analyze_full`, then connections opened before and after `ANALYZE`, with real binds.
  - **Assertions:**
    - the three inserts: `json_each` first, then `SEARCH u USING INDEX sqlite_autoindex_users_2 (username_lower=?)`;
    - the three `*_FOR_SQL` statements: `SEARCH m USING INDEX sqlite_autoindex_{post|post_reply|comment}_mentions_1 ({post_id|reply_id|comment_id}=?)`, then `SEARCH u USING INDEX sqlite_autoindex_users_1 (id=?)`;
    - `SUGGEST_FOLLOWED_SQL`: `SEARCH f USING INDEX sqlite_autoindex_follows_1 (follower_id=?)`, `u` by `sqlite_autoindex_users_1 (id=?)`, and both block probes by `sqlite_autoindex_user_blocks_1 (blocker_id=? AND blocked_id=?)`. A temp B-tree for `ORDER BY` is allowed here (bounded by the viewer's follows);
    - `SUGGEST_OTHERS_SQL`: `SEARCH u USING INDEX sqlite_autoindex_users_2 (username_lower>? AND username_lower<?)`, the same block probes, and **no** temp B-tree;
    - the `mute_thread` mark-read statement keeps its plan.
  - **Every statement:** no `SCAN` of `users`, `follows`, `user_blocks`, `post_mentions`, `post_reply_mentions` or `comment_mentions`.
- **Cost test `f046_cost`** (`#[ignore]`):
  - **Scale:** the F036 scale (20,000 users, 300,000 posts), plus 300,000 replies, 300,000 comments, 600,000 mention rows over the three tables, and a viewer following 5,000 users.
  - **Measure:** the mean of 20 runs of:
    - suggestions for `a` and for `mia`;
    - a profile posts page (20);
    - a 200-reply thread;
    - a comments page;
    - the feed page (50);
    - creating a post with 5 mentions (store and notify);
    - a notifications page of 50 `mention` items.
  - **Assert:** each is under 1 s. Report the numbers, and the posts, thread and comment pages against the same requests on a database without mention rows.

### Frontend (vitest)
- **`mentions.test.ts`:**
  - the shared vectors;
  - `findMentionTokens` indices with emoji (surrogate pairs) before the token;
  - `linkifyMentions`: only names in `mentions` link, case-insensitive, with the text as typed;
  - `mentionQueryAt`: open and closed cases (a caret mid-word, after `x@`, inside a URL word, a 25th character, `@` alone);
  - `applyMention`: spacing rules and caret;
  - `mentionsFoundText(1)` and `(3)` verbatim.
- **`posts.test.ts`:** `linkifyPost` without `mentions` is unchanged (all existing cases); with `mentions`, a URL plus a mention in one body gives `text`/`link`/`mention` segments in order; `https://x.io/@mia` stays one link.
- **`PostCard.f046.test.tsx`, `PostThread.f046.test.tsx`, `CommentItem.f046.test.tsx`:**
  - `@mia` is a link to `/u/mia`, and an unknown name stays text;
  - comments still don't link URLs;
  - a collapsed (blocked) item shows no link until `Show`.
- **`MentionAutocomplete.test.tsx`** (fake timers; a mocked client):
  - no request before 150 ms, and one after; a stale response is ignored; a cached query doesn't refetch;
  - the listbox label, the options and the `Following` badge; `aria-autocomplete`, `aria-controls` and `aria-activedescendant` set and removed;
  - ArrowDown/Up wrap; Enter inserts (no newline, no submit); Escape closes without cancelling a reply form, and doesn't reopen until the query changes; Tab moves focus and closes;
  - pointerdown keeps focus; click inserts;
  - live region texts; blocked ids from the store are dropped; 404 disables it, and 429 closes it silently;
  - the cap hint appears with 6 distinct names and is in `aria-describedby`.
- **`PostComposer.f046.test.tsx`, `CommentForm.f046.test.tsx`:** the autocomplete is wired in. Drafts and the counter see the inserted text.
- **`notifications.test.ts`:**
  - the three `mention` summaries and the fallback;
  - `osNotificationText` for `mention` equals the summary and never contains the excerpt;
  - `muteActionFor`: comment → thread, post → null.
- **`NotificationItem.test.tsx`:** the `@` icon. **`NotificationSettings.test.tsx`:** the `Mentions of me` switch after `Hearts on my posts`, and hidden when the field is absent.
- **`HelpPage.test.tsx`:** the § 0.13 entry. **`ApiClient.f046.test.ts`:** the method, path and encoding.

### Desktop
As listed in § 4 desktop-dev.

### Manual end to end
1. As Mia, post `Thanks @sam and @Kai! See https://example.com/@sam`. `@sam` and `@Kai` link, and the URL stays one link.
2. As Sam: the bell shows `Mia mentioned you in a post`, and opening it lands on `/p/{id}`.
3. As Kai, reply `@mia agreed`: Mia gets `postReply` only (no `mention`).
4. Comment on a game with `@sam`, and Sam gets `Mia mentioned you in a comment on {game}`. Mute the thread from `/notifications`, and the next one doesn't arrive.
5. Sam blocks Mia. Mia mentions Sam again: the post is created, `@sam` links, and Sam gets nothing. Sam sees the post collapsed. Mia's `@s` suggestions no longer show Sam.
6. Delete the first post, and Sam's notification is gone.
7. Keyboard only: `@s`, then ArrowDown, then Enter inserts, and Escape in a reply form closes only the list. With a screen reader, the count is announced.
8. At 375 px the list is full width with at most 5 rows. Tapping inserts without closing the on-screen keyboard.
9. On desktop, steps 1, 2 and 7 against a LAN server, and the OS notification shows no post text.

## Implementation notes (as shipped)
- **Backend:**
  - **Comment mentions** are attached after the rows are built, by `attach_mentions`. It is still one batched statement per response.
  - **Thread mute:** `MUTE_THREAD_MARK_READ_SQL` is public, so the plan test can check it. Muting a thread also marks its unread mention notifications as read, including mentions in its top-level comment.
  - **Suggestions:** they return 401 before any rate-limit token is spent, and they match usernames only, never display names.
  - **Letters after a name:** a name followed by a letter outside `[A-Za-z0-9_]` still counts, so `@miaé` mentions `mia`. The grammar only rejects a following `@`. The server and client parsers share this rule.
  - **Cost** (release; 600,000 mention rows; viewer following 5,000):

    | Request | Time |
    |---|---|
    | Suggestions | about 2 ms |
    | Notifications page | 2 ms |
    | Post with 5 mentions | 3.8 ms |
    | Profile posts | 0.9 ms |
    | Thread of 200 replies | 9.8 ms (1.8 ms without mentions) |
    | Comments page | 36.5 ms (16.9 ms without) |
    | Feed of 50 | 83 ms |

    The comments page and the feed are the costliest; review 17 will look at them.
- **Frontend:**
  - **The suggestion list** opens only while the textarea has focus. A plain Enter inserts the name; Ctrl/Cmd+Enter still submits and Shift+Enter still adds a newline.
  - **Session-wide off switch:** if `/api/mention-suggestions` returns 404, suggestions stay off for that API client for the rest of the session.
  - **Mute action:** only `mentionIn: "comment"` with a `threadId` gets a thread mute.
  - **Markup:** the textarea and the list sit in `div.pf-mention-field`, and the cap hint is `p.pf-mention-hint` after that wrapper.
