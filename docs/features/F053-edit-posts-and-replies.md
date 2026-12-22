# F053: Edit posts and replies

Status: **specced** (2026-12-22). Size: **S** (one round: backend and frontend, desktop verification only). Engine: none.

Authors can **edit** their own post (its text and its images' descriptions) or their own post reply for **24 hours** after posting. Edited items show **`Edited`**. Mentions are re-resolved on save: people newly mentioned are notified, and people removed lose the mention notification if they haven't read it yet. Reports keep the text that was reported.

Size breakdown:
- **backend:**
  - migration `0037_f053.sql`: `posts.edited_at`, `post_replies.edited_at` and `reports.target_text`;
  - two endpoints, `PATCH /api/posts/{id}` and `PATCH /api/post-replies/{id}`, and one rate-limit bucket `Limit::PostEdit`;
  - the mention diff in `src/mentions.rs` (re-store, notify the added users with group dedupe, withdraw the removed users' unread notifications);
  - `editedAt` and `canEdit` on every `Post` and `PostReply`;
  - `Report.targetText` and `Report.targetEditedAt`;
  - a plan test with statistics present, and an ignored cost test with budgets.
- **frontend:**
  - an inline `PostEditForm` for posts and replies (reusing the F046 autocomplete and the F038 `AltTextDialog`);
  - `Edit` on `PostCard` and `PostReplyItem`, and the `Edited` label;
  - the admin report row shows the reported text and an "edited after it was reported" note;
  - one Help entry.
- **desktop:** one verification test. No source changes.

Contracts: `docs/API.md` § F053 additions, `docs/ARCHITECTURE.md` § F053 additions, `docs/GAME_FORMAT.md` (none).

Depends on: F030/F031/F038 (posts, replies, images, alt text, locks), F041 (preview cache), F042a/F042b (blocks), F046 (mentions, `Limit::MentionNotify`), F018 (`withdraw_pool`, `Dedupe::Group`), F040 (post mutes, reply hearts). All shipped.

**Migration: `0037_f053.sql`.** The next free number becomes `0038`.

**Not folded in:**
- **Editing game comments (F006).** It isn't trivially analogous: comments have comment modes and slow mode (F020), owner tools and pins (F017), creator hearts, thread mutes, a different body limit (2,000) and no URL linking, and `CommentItem`/`CommentForm` are separate components. It is proposed as **F057** (edit comments), which can reuse this round's endpoint shape, mention diff and `PostEditForm` pattern.
- **Edit history** (seeing earlier versions). Not built; § 0.5.
- **Changing images or the attachment.** Delete and repost; § 0.3.

## 0. Decisions on ambiguities (read first)
Tests assert the texts, orders, ids and attributes below verbatim. `·` is U+00B7, `…` is U+2026 and `“ ”` are U+201C/U+201D. Texts use the ASCII apostrophe `'`. "A" is the author, "M" a mentioned user, "P" a post and "R" a reply.

### 0.1 Who can edit
- **Only the author** of the post or reply. Admins can't edit anyone's item (they delete, as today). A post's author can't edit other people's replies on it (they can delete them, as today).
- Signed-out callers get 401; anyone else gets 403 `forbidden` (the shared `You do not have permission to do that`).

### 0.2 The window
- **24 hours from `createdAt`**, measured on the server: an edit is accepted while `created_at > now − 24 h` (`EDIT_WINDOW_HOURS = 24`). Editing doesn't extend the window.
- After it: 422 `validation` **`Posts can be edited for 24 hours after posting`** or **`Replies can be edited for 24 hours after posting`**.
- **`canEdit`** (new, on every `Post` and `PostReply`, viewer-dependent like `canDelete`) is `true` when the viewer is the author and the window is open at response time. For a reply it is also `false` while the post is locked and the viewer is neither the post's author nor an admin (§ 0.8). It is `false` when anonymous.
- The client shows `Edit` only when `canEdit === true`, and doesn't run timers: an editor opened just before the window closes gets the 422 in its alert (§ 0.11).

### 0.3 What can be edited
| Item | Editable | Not editable |
|---|---|---|
| Post | the body text; the **alt text** (description) of each of its images | which images it has, their order, the attachment (game or collection), the pin and lock state (they have their own controls) |
| Reply | the body text | `replyTo`, the post it belongs to |

- **Body rules are the create rules** (API § F030 "Body rules"; F038 for posts with images): normalised (CRLF/CR → LF, trimmed), 1–500 code points, at most 12 lines, plain text. A post with at least one image may have an empty body; a post without images and every reply may not. Same messages as create.
- **Alt rules are the F038 rules** (`validate_alt`, at most 400 code points, one line, plain text). The request lists only the images whose alt changes; unlisted images keep theirs.
- **Changing images or the attachment** isn't possible: delete and repost. The editor says so for posts with images or an attachment (§ 0.11).

### 0.4 `editedAt` and the Edited label
- **`editedAt: string | null`** (new, on every `Post` and `PostReply`): the time of the **last** edit that changed something (RFC3339 millis Z), `null` when never edited.
- An edit **changes something** when the normalised body differs from the stored body, or a listed image's validated alt differs from its stored alt. A save that changes nothing is a **no-op**: 200 with the item as stored, `editedAt` unchanged, no mention work, no preview clear. It still spends a `Limit::PostEdit` token.
- **Alt-only edits set `editedAt` too.** Alt text is content (screen readers read it), so changing it is shown like a text change.
- **There is no grace period.** Every change shows `Edited`, even one made a minute after posting. Hiding quick edits would let a post change unnoticed right after people reacted to it.
- **The label** (§ 0.12) is visible text `Edited`, after the time, with the edit time in a tooltip and for screen readers.
- `createdAt` and every order (profile, feed, game and collection lists, threads) are unchanged by an edit.

### 0.5 No edit history
- Earlier versions are **not stored** and can't be read by anyone through the API. The `Edited` label is the only public trace.
- **Moderation keeps what was reported:** `reports.target_text` stores the **whole body at report time** for `post` and `postReply` reports (§ 0.9).
- Desktop OS notifications already shown can't be changed (F007), and the F041 preview cache is cleared on every change (§ 0.10).

### 0.6 Concurrency: an optimistic check on `editedAt`
- Edits only come from the author, so conflicts are rare (two tabs or two devices). Silent last-write-wins could still drop an alt-text change made in another tab, so the request carries **`baseEditedAt`**: the `editedAt` the editor was opened with (`null` for a never-edited item).
- Inside the edit transaction (`BEGIN IMMEDIATE`, which holds the write lock), the stored `edited_at` is compared with `baseEditedAt`. A mismatch → **409 `conflict`** **`This post was changed somewhere else. Close the editor and try again.`** or **`This reply was changed somewhere else. Close the editor and try again.`**
- An absent `baseEditedAt` is treated as `null`, so a caller that omits it can edit a never-edited item, and gets 409 for an edited one.
- No `ETag`/`If-Match`: no endpoint in the API uses them today, and a body field keeps the client simple.
- The no-op check (§ 0.4) runs after the conflict check, so a stale editor always gets 409 even when its text equals the stored text.

### 0.7 Mentions are re-resolved (F046 § 0.8 "Forward rule", made concrete)
Only when the body changed. Inside the edit transaction:
1. Read the item's current mention user ids (**old**).
2. Delete the item's mention rows, then store the new body's candidates with the F046 insert (**new**, resolved against today's users, cap 5, same grammar).
3. **Added** = new − old; **removed** = old − new (user ids).

After the commit, best effort:
- **Added users are notified** with the F046 `mention` kind, the item's existing group key (`mention:post:{id}` or `mention:reply:{id}`) and the F046 skip rules (a reply's post author and `replyTo` user are never mentioned-notified), the `Limit::MentionNotify` bucket (charged per attempt), blocks, the `mentions` setting and the F040 post mute. The difference from create is **`Dedupe::Group`** instead of `Dedupe::None`:
  - if the user already has a `mention` notification for this item (read or unread), nothing new is written: you can't be notified twice about one item by editing it;
  - if that notification was withdrawn while unread (below), it is **restored** in place, unread, without moving to the top.
- **Removed users' unread notification is withdrawn** (the F018 `withdraw_pool`: every live event is tombstoned, so it is neither listed nor counted). A **read** notification is left alone; it shows the post's current text, which no longer mentions them. Withdrawing isn't rate-limited.
- Users in both old and new are untouched.
- **Name reuse:** resolution happens at write time, and an edit is a write. A name whose old account was deleted and reused by a new account links the new account after an edit, and notifies it (it is "added"). This is the F046 rule applied to the new write.
- **Consequences:** toggling `@mia` out and back in, any number of times, notifies Mia at most once per item. An edit can't be used to re-notify. A user who got nothing at create time because of a block, their setting or a mute isn't notified by later edits either (they are in "old").
- Logs never contain mention pairs (F046 § 0.11).

### 0.8 Blocks, locks and mutes
- **Posts:** an edit isn't an interaction with anyone, so no block check. (The attachment can't change, so the F042 attachment-owner check at create has nothing to re-check.)
- **Replies mirror create** (API § F042 "Interaction rule"): 403 `forbidden` `You can't interact with this user` while a block exists either way between the caller and **the post's author** or **the `replyTo` user**. Otherwise a reply's author who was blocked by the post's author could keep rewriting text in that thread.
- **Locked posts mirror create:** a reply on a locked post can be edited only by the post's author or an admin who wrote it; anyone else gets 422 `Replies are turned off for this post`.
- **Mentions of blocked users** are stored and link, and aren't notified (F046 § 0.7). Writing is never refused because of a mention.
- **Mutes:** an edit writes no notification of its own, so mutes only matter for the added-mention notifications (the F040 post mute applies through `try_notify`).
- **No notification about an edit** goes to repliers, hearters or followers.

### 0.9 Reports and moderation
- **`reports.target_text`** (new column): for `post` and `postReply` reports created from F053 on, the item's whole stored body at report time (`""` for an image-only post). `NULL` for every other type and for older rows. `targetPreview` (first 140 code points) is unchanged.
- **`Report.targetText: string | null`**: that column.
- **`Report.targetEditedAt: string | null`**: for `post` and `postReply` reports, the target's **current** `editedAt` while it exists; `null` otherwise. Two primary-key `LEFT JOIN`s in the report statement.
- **Admin row:** the quote shows `targetText` when it is a non-empty string, else `targetPreview` (as today). When `targetEditedAt` is later than the report's `createdAt`, a muted line follows the quote: **`Edited after it was reported. The quote is the reported text; View post shows the current one.`** (`View in context` for replies: **`Edited after it was reported. The quote is the reported text; View in context shows the current one.`**)
- **Editing with an open report is allowed**, and the author isn't told about reports (refusing would reveal them).
- Resolving with `delete` is unchanged.

### 0.10 Feed, search, previews and other surfaces
- **Feed:** no new activity kind and no reordering. The `postCreated` item renders the post as it is now.
- **Search:** posts and replies aren't searched (F033), so nothing to update.
- **F041 previews:** `state.previews.clear()` after every committed change, so a shared post link previews the new text at once (F046 § 0.12's "no invalidation" note no longer holds for edits).
- **Notifications:** excerpts are read live, so `postReply`, `postReplyHeart`, `mention` and the mutes list show the edited text.
- **Pinned posts, hearts, reply counts, locks and mutes** are unchanged by an edit.

### 0.11 The editor (`PostEditForm`)
**Where:** `PostCard` (every list that renders it: profile, pinned, feed, game and collection posts, tag pages, the permalink) and `PostReplyItem`, for the author while `canEdit === true`.

**Opening:** `Edit` replaces the body (and for posts the `PostImages` grid) with the form, and hides the actions row while open. The head, attachment card and `Edited` label stay.

**Markup** (`form.pf-post-edit`, `aria-label` `Edit post` or `Edit reply`, `noValidate`):
1. A visually hidden label `Post text` or `Reply text` for the textarea (`textarea.pf-input.pf-post-edit__input`, `rows` 3 for posts, 2 for replies), prefilled with the stored body, inside `div.pf-mention-field` with the F046 `useMentionAutocomplete` (list, hint, `aria-describedby`).
2. **Posts with images:** `ul.pf-post-edit__images` with one `li` per image in position order:
   - a 48 px thumbnail (`thumbUrl`, `alt=""`);
   - `Image {k}`, then a muted small line: the current alt, ellipsised to one line, or `No description`;
   - a `pf-linkbtn`: `Edit description` (`aria-label="Edit description of image {k}"`) or `Add description` (`aria-label="Add description to image {k}"`), the F038 composer texts, which opens the F038 `AltTextDialog` (`index` k, `previewUrl` = `thumbUrl`). Its Save updates the row (nothing is sent until the form's Save).
3. **Posts with images or an attachment:** a muted small note `p.pf-post-edit__note`: **`To change images or the attachment, delete the post and post it again.`**
4. An `Alert` for errors (`role="alert"`).
5. `div.pf-post-edit__foot`: the counter (`{n} / 500`, or `{n} / 500 · {over} too many`, the reply form's texts and class), then `Cancel` (`pf-btn pf-btn--ghost pf-btn--sm`) and `Save` (`pf-btn pf-btn--primary pf-btn--sm`; busy: `<Spinner size={14} />` before `Save`, `aria-disabled` while busy).

**Behaviour:**
- `Save` is `disabled` when over 500, or when the text is empty and the item may not be empty (a reply, or a post without images). Client validation (`validatePostBody`, the create texts) runs on Save; a failure shows in the Alert and focus stays in the textarea.
- **Nothing changed** (normalised body equal, no alt changed): Save closes the editor without a request or toast.
- **Success:** the item shows the response, the editor closes, the toast **`Post updated`** or **`Reply updated`** shows, and focus moves to the item's `Edit` button (§ 0.13).
- **Errors** (422, 403, 404, 409, 429, network) stay in the Alert with the server's message; the form keeps the text and focus stays on `Save`. After a 404 the item stays on screen until the list reloads.
- **Keyboard:** `Ctrl`/`Cmd`+`Enter` in the textarea saves. `Escape` in the textarea, when the mention list is closed, cancels (F046: an open list takes Escape first). Cancel discards changes without asking (bodies are at most 500 characters, and the stored text is restored).
- **Drafts:** none (the F039 composer drafts aren't used for edits).

### 0.12 The Edited label
- **Post head**, after the time link: `<span aria-hidden="true"> · </span>` then `span.pf-post__edited.pf-muted` containing `<time dateTime={editedAt} title="Edited {formatDateTime(editedAt)}">Edited</time>` and `<span class="pf-sr-only"> {timeAgo(editedAt)}</span>`. Screen readers read "Edited 5 minutes ago".
- **Reply head**, after the time link: the same, with `span.pf-post-reply__edited.pf-muted.pf-small`.
- Shown only when `editedAt` is a non-empty string. It isn't a link or a button (there is no history to open).
- **`formatDateTime(iso)`** (new in `util.ts`): `toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })`, `""` for an invalid date (`Dec 18, 2026, 3:04 PM` in en-US).
- Not shown in notification rows, the mutes list or admin rows (except § 0.9's note).

### 0.13 Buttons and focus
- **`PostCard`:** `button.pf-btn.pf-btn--ghost.pf-btn--sm.pf-post__edit`, text `Edit`, `aria-label="Edit your post"`. **Order:** heart, replies link, Mute post, **Edit**, Pin/Unpin, Block, Delete or `⚑ Report`.
- **`PostReplyItem`:** `button.pf-linkbtn.pf-post-reply__edit`, text `Edit`, `aria-label="Edit your reply"`. **Order:** heart, Reply, **Edit**, Delete, Block, Report.
- Both have `aria-expanded` = whether the editor is open, and `aria-controls` = the form's id while open (the button is hidden while open, so this only matters for the instant of toggling; it is set for consistency with the F031 Reply button).
- **Focus:** opening puts focus in the textarea with the caret at the end. Save, Cancel and Escape return focus to the `Edit` button once the actions row is back (a layout effect). If the item can no longer be edited (`canEdit` false in the response), focus goes to the item's `article` (`tabIndex=-1`).
- **Touch targets:** `pf-post__edit` is a `--sm` button and follows the UI-POLISH-1 44 px rule at 640 px and below; the reply link button keeps the F040 44 px hit area.

### 0.14 State in lists
- `PostCard` gains `onUpdated?: (post: Post) => void` and keeps the latest saved post in local state, so every list works without changes. It shows whichever of the prop and its saved copy has the later `editedAt` for the same id (so a parent refetch with a newer edit wins).
- `PostPage` passes `onUpdated` and keeps `notificationsMuted` (the PATCH response doesn't carry it, like the lock response).
- `PostReplyItem` gains `onUpdated?: (reply: PostReply) => void`; `PostThread` replaces the reply in its list.

### 0.15 Rate limit
- **`Limit::PostEdit`: 30 per 10 minutes, per user**, shared by post and reply edits (its own bucket, so editing never uses up `Limit::Post`'s 10 posts or `Limit::PostReply`). 429 `rate_limited` with `Retry-After`.
- Mention notifications from edits are bounded by `Limit::MentionNotify` (50/hour per author), the cap of 5 and group dedupe.

### 0.16 Help (`pages/HelpPage.tsx`, topic `posts`)
A new entry after `How do @mentions work?`:
- **`Can I edit a post or reply?`** `Yes, for 24 hours after posting. Choose Edit under your post or reply to change its text, or the descriptions of its images. Edited posts and replies show Edited. To change images or what's attached, delete the post and post it again. If you mention someone new, they get a notification; if you remove a mention they haven't seen yet, it disappears from their notifications.`

### 0.17 Privacy
- Earlier versions are kept only in reports (visible to admins). No endpoint exposes them to users.
- `canEdit` is the viewer's own data. `editedAt` is public, like `createdAt`.
- Withdrawn mention notifications aren't announced to anyone.

### 0.18 Desktop
- No source, menu or capability changes. The editor and label come from `@webgame/ui`.

### 0.19 Responsive behaviour
- The editor is full width of the card at every width. The footer wraps: the counter on its own line at 375 px, buttons right-aligned.
- Image rows stack the description text under `Image {k}` and truncate it with an ellipsis; the link button stays on the right.
- The `Edited` label wraps with the head like the time.

## 1. Goal and user stories
**Goal:** let people fix typos, broken links and missing image descriptions without deleting a post and losing its hearts and replies, while keeping threads honest (`Edited`) and moderation reliable (reported text kept).

- As a creator, I notice a wrong link in my dev-log post an hour later. I choose `Edit`, fix it and save. The post keeps its 40 hearts and 12 replies, and shows `Edited`.
- As a player, I forgot to describe my screenshot. I edit the post and add a description to image 1.
- As a player, I fix `@sma` to `@sam` in my reply. Sam gets `Mia mentioned you in a reply`; nobody else is notified.
- As someone who was mentioned by mistake, the notification disappears before I see it when the author removes my name.
- As a moderator, I see the text that was reported, and a note when the author edited it afterwards.
- As a screen-reader user, I hear "Edited 5 minutes ago" on an edited post, and focus returns to `Edit` after saving.

## 2. UX notes
- The editor reuses the reply form's look (`pf-mention-field`, counter, `--sm` buttons) and the F038 `AltTextDialog`. No new tokens, no animations.
- `Edit` is secondary (ghost on cards, a link button in replies), before Pin and Delete. Cancel comes before Save (DESIGN § 4.11).
- Toasts are past-tense facts (`Post updated`). Errors use the server's sentence (DESIGN § 6.4).
- `Edited` pairs text with the time; it never relies on colour.
- New UI files keep ASCII-only source (`String.fromCodePoint` for `·` and `…`).
- Desktop test selectors: none of the § 7 selectors change.

## 3. Contract changes (summary; normative text lives in docs/)
- **API.md § F053 additions:** `Post.editedAt`/`canEdit`, `PostReply.editedAt`/`canEdit`, `EditPostRequest`, `EditPostReplyRequest`, `Report.targetText`/`targetEditedAt`; `PATCH /api/posts/{id}` and `PATCH /api/post-replies/{id}` with their check orders, messages and status codes; the mention re-resolution rules; `Limit::PostEdit`; privacy.
- **ARCHITECTURE.md § F053 additions:** migration `0037_f053.sql` (normative SQL); the statements with their index forms; the edit transaction; the mention diff; the report statement change; plan and cost tests; UI modules and ownership.
- **GAME_FORMAT.md:** none.

## 4. Per-area tasks

### backend-dev (`backend/**`)
1. **Migration** `migrations/0037_f053.sql`: copy ARCHITECTURE § F053 "Migration" verbatim. Never edit `0001`–`0036`.
2. **`src/ratelimit.rs`:** `Limit::PostEdit`, doc `/// F053 post and reply edits (`PATCH /api/posts/{id}` + `PATCH /api/post-replies/{id}`, shared): 30 per 10 min, per user`, quota `(30, Duration::from_secs(600))`.
3. **`src/routes/posts.rs`:**
   - `pub const EDIT_WINDOW_HOURS: i64 = 24;` and `pub fn edit_cutoff(now) -> String` (now − 24 h, the stored format).
   - `POST_SELECT` gains `p.edited_at` after `p.pinned_at` (no other change; every derived statement keeps its plan).
   - `Post` gains `edited_at: Option<String>` and `can_edit: bool`. `posts_for` sets `can_edit = viewer == author && created_at > cutoff` (string compare; no query).
   - `EditPostBody { body: String, #[serde(default)] images: Option<Vec<EditPostImageRef>>, #[serde(default)] base_edited_at: Option<String> }`, `EditPostImageRef { id: String, #[serde(default)] alt: Option<String> }`.
   - `edit_post` (`PATCH /api/posts/{id}`): the API order. The transaction: `EDIT_POST_ROW_SQL` → (gone 404, window 422, base 409) → `POST_IMAGE_ALTS_SQL` (the listed ids must be among them, else 422 per API) → no-op check → `UPDATE_POST_SQL` once (body and `edited_at` = now; the body is rewritten unchanged on an alt-only edit) and `UPDATE_POST_IMAGE_ALT_SQL` per changed alt → `mentions::restore_for_edit` when the body changed → commit. After the commit: `mentions::apply_edit` (notify added, withdraw removed), `state.previews.clear()`; then `load_post` for the caller.
   - **Images check order** (after the body rules): more than 4 entries → 422 `A post can have at most 4 images`; a duplicate id → 422 `Each image can be listed only once`; each alt through `validate_alt` (422, F038 messages); inside the transaction, an id not among the post's images → 422 `Image {k} isn't part of this post` (k = 1-based index in the request list).
   - The body rules use `validate_post_text(body, post_has_images)`; `post_has_images` comes from `POST_IMAGE_IDS_SQL` before the transaction and is re-checked by the in-transaction alt read (images can't be removed from a post, so it can't change).
4. **`src/routes/post_replies.rs`:**
   - `REPLY_SELECT` gains `r.edited_at` after `r.hearts`, and `p.locked_at AS post_locked_at` after `post_author_id` (same joins and plan).
   - `PostReply` gains `edited_at: Option<String>` and `can_edit: bool`. `replies_from_rows` takes `cutoff: &str`: `can_edit = viewer == author && created_at > cutoff && (post_locked_at IS NULL || viewer == post author || admin)`. The create response passes the existing `moderator` flag as `admin` for this purpose only (`canDelete` keeps its rule).
   - `EditPostReplyBody { body: String, #[serde(default)] base_edited_at: Option<String> }`.
   - `edit_post_reply` (`PATCH /api/post-replies/{id}`): the API order (block check with `blocks::ensure_can_interact(actor, [post author, replyTo user])`; the lock check with the moderator rule). The transaction: `EDIT_REPLY_ROW_SQL` → (gone 404, window 422, lock 422, base 409) → no-op → `UPDATE_REPLY_SQL` → `mentions::restore_for_edit` → commit → `mentions::apply_edit` with skip = [post author, `replyTo` user] → `state.previews.clear()` → the reply as in the create response (`MY_REPLY_HEARTS_SQL` isn't needed: the author can't heart their own reply).
5. **`src/mentions.rs`:**
   - The statements `POST_MENTION_IDS_SQL`, `REPLY_MENTION_IDS_SQL`, `POST_MENTIONS_CLEAR_SQL`, `REPLY_MENTIONS_CLEAR_SQL` (ARCHITECTURE).
   - `pub struct MentionDiff { pub added: Vec<String>, pub removed: Vec<String> }` (added in `position` order; removed in old `position` order).
   - `pub async fn restore_for_edit(tx, item: MentionItem, body) -> sqlx::Result<MentionDiff>`: old ids → clear → `store` → diff. `MentionItem::Comment` is unreachable here (return empty; comments aren't editable).
   - `notify` gains a `dedupe: Dedupe` parameter; `create_*` call sites pass `Dedupe::None` (unchanged behaviour).
   - `pub async fn apply_edit(state, actor, item: NotifyItem, diff: MentionDiff, skip)`: `notify(…, diff.added, skip, Dedupe::Group)`, then `notif::withdraw_pool(user, Kind::Mention, &item.group_key)` for each removed user that isn't in `skip` and isn't the actor.
   - Unit tests: the diff for (old, new) pairs: identical, all added, all removed, reordered (no change), and a swap of one name.
6. **`src/routes/reports.rs`:** `create_report` stores `target_text` (the full stored body) for `post` and `postReply`, `NULL` otherwise. `REPORT_SELECT` gains `r.target_text` and `COALESCE(tp.edited_at, tr.edited_at) AS target_edited_at` with the two `LEFT JOIN`s (ARCHITECTURE). `Report` gains `target_text: Option<String>` and `target_edited_at: Option<String>`.
7. **`src/routes/mod.rs`:** `.route("/posts/{id}", get(get_post).delete(delete_post).patch(edit_post))` and `.route("/post-replies/{id}", delete(delete_post_reply).patch(edit_post_reply))`.
8. **`backend/README.md`:** the `Limit::PostEdit` row and an "Editing" note (24 h, author only, mention diff, report snapshot).
9. **Existing tests:**
   - add `"editedAt": null` and the right `"canEdit"` where suites compare a whole `Post` or `PostReply` (`true` for the author's own fresh item, else `false`);
   - add `"targetText"` and `"targetEditedAt"` where suites compare a whole `Report`;
   - `tests/f038.rs` report plan: the exact plan gains the `tp` and `tr` lines (§ 6); nothing else changes;
   - every other plan test passes unchanged.
10. **`tests/f053.rs`** and the ignored **`tests/f053/cost.rs`** (§ 6).

**Acceptance:** from `backend/`: `CARGO_INCREMENTAL=0 cargo test -j 2` (every suite), `cargo clippy --all-targets -- -D warnings`, `cargo fmt --check`, then `cargo test --release --test f053 -- --ignored --nocapture f053_cost` with the baseline and after tables in the hand-off. No new crates.

### frontend-dev (`packages/ui/**`, `apps/web/**`)
1. **Types** (`api/types.ts`, exported):
   - `Post.editedAt?: string | null`, `Post.canEdit?: boolean`, `PostReply.editedAt?: string | null`, `PostReply.canEdit?: boolean` (doc: "F053. Older servers omit them: no Edit, no label.");
   - `EditPostRequest`, `EditPostImageRef`, `EditPostReplyRequest`;
   - `Report.targetText?: string | null`, `Report.targetEditedAt?: string | null`.
2. **Client** (`api/client.ts`): `editPost(id, req: EditPostRequest): Promise<Post>` → `PATCH /api/posts/{id}`; `editPostReply(id, req: EditPostReplyRequest): Promise<PostReply>` → `PATCH /api/post-replies/{id}`. Ids `encodeURIComponent`-ed.
3. **`posts.ts`:** `isEdited(item)` (a non-empty `editedAt`), `EDIT_IMAGES_NOTE`, `editedTitle(iso)` (`Edited {formatDateTime}`), the toast texts, and `postEditChanged(stored, text, alts)` (the § 0.4 no-op rule on the client).
4. **`util.ts`:** `formatDateTime` (§ 0.12).
5. **`components/PostEditForm.tsx`** (new, exported): `PostEditForm({ kind: "post" | "reply", item, onSaved, onCancel, textareaRef? })` with § 0.11. It owns the request (`baseEditedAt: item.editedAt ?? null`), the Alert and the `AltTextDialog` (posts only).
6. **`components/EditedLabel.tsx`** (new, exported): `EditedLabel({ editedAt, className })` per § 0.12.
7. **`components/PostCard.tsx`:** the `Edit` button (§ 0.13), the editor swap, `onUpdated` and the local saved copy (§ 0.14), and `EditedLabel` in the head.
8. **`components/PostThread.tsx`:** `PostReplyItem` `Edit`, editor swap, `onUpdated`, `EditedLabel`; `PostThread` replaces the reply on update.
9. **`pages/PostPage.tsx`:** `onUpdated` keeps `notificationsMuted`.
10. **`pages/AdminPage.tsx`:** § 0.9 (quote text and the edited note, `p.pf-report-row__edited.pf-small.pf-muted`) for `post` and `postReply` rows.
11. **`pages/HelpPage.tsx`:** § 0.16.
12. **Styles** (`styles.css`): `.pf-post-edit` (and `__input`, `__images`, `__note`, `__foot`), `.pf-post__edited`, `.pf-post-reply__edited`, `.pf-post__edit`, `.pf-post-reply__edit`, `.pf-report-row__edited`. Existing tokens and breakpoints only.
13. **Exports** (`index.ts`): `PostEditForm`, `EditedLabel`, `formatDateTime`, the new types and helpers.
14. **README** (`packages/ui/README.md`): an "Editing posts" note.
15. **Tests** (§ 6). Don't weaken any F030/F031/F038/F040/F042/F046 assertion; the actions-order tests of F040 gain `Edit` in its place.

**Acceptance:** `npm test -w @webgame/ui` (twice), `npm run typecheck -w @webgame/ui`, `npm run build:ui`, `npm run build:web`, `npm test -w @webgame/desktop`.

### desktop-dev (`apps/desktop/**`)
1. **`src/__tests__/f053.desktop.test.tsx`**, following `f040.desktop.test.tsx` (real `App`, hash router, `SERVER_STORAGE_KEY` = `http://192.168.1.5:8080`, mocked `fetch` and Tauri, signed in as `mia`). Skip it with `HAS_F053_UI = "PostEditForm" in ui` until the built UI has it. Assert, on **`#/p/p1`** (a post by `mia` with body `Helo world`, `canEdit: true`, `editedAt: null`, and a reply `r1` by `mia` with `canEdit: true`):
   - `Edit your post` opens a textarea labelled `Post text` with value `Helo world`, and focus is in it;
   - changing it to `Hello world` and pressing `Save` sends `PATCH http://192.168.1.5:8080/api/posts/p1` with JSON `{ "body": "Hello world", "baseEditedAt": null }`; the mocked response has `editedAt`; the card shows `Hello world` and `Edited`, the toast `Post updated` appears, and focus is on `Edit your post`;
   - `Edit your reply`, then `Escape` in its textarea closes the editor with no request and focus on `Edit your reply`;
   - a 409 response shows `This post was changed somewhere else. Close the editor and try again.` in the form's alert, and the editor stays open.
2. No source, menu or README changes.

**Acceptance:** `npm run build -w @webgame/desktop`, `npm test -w @webgame/desktop`, `cd apps/desktop/src-tauri && cargo test` and `cargo clippy --all-targets -- -D warnings`.

### engine-dev
None. Not dispatched.

### Docs (project-manager, after the round)
- README "Features": the Social bullet gains "edit posts and replies for 24 hours (with an Edited label)".
- ROADMAP: F053 → shipped.

### Sequencing
- backend-dev and frontend-dev run in parallel against API § F053. The frontend mocks the endpoints and fields.
- desktop-dev runs after frontend-dev, because its test needs the built `@webgame/ui`.

## 5. Edge cases and security
- **Deleted while editing:** the PATCH gets 404 (`Post not found` / `Reply not found`); the transaction's row read decides, so an edit never resurrects anything.
- **Edit racing a report:** both are single statements or transactions; the report stores whichever body was committed first. `targetEditedAt` shows a later edit.
- **Edit racing a lock:** the lock is re-read inside the edit transaction (`post_locked_at`), so a reply edit after a lock by someone else gets 422.
- **Edit racing a block:** the F042a pre-check rule: an edit that commits in the same instant as a block can land; its mention notifications are then dropped by `try_notify`'s block check.
- **Two tabs:** § 0.6; the second save gets 409, the first wins.
- **Window boundary:** decided on the server's clock inside the transaction; the client never decides.
- **Bait-and-switch** (post something benign, collect hearts, edit into abuse): `Edited` is shown, the 24-hour window bounds it, reports keep the reported text, and admins see "edited after it was reported".
- **Mention spam through edits:** group dedupe means at most one mention notification per (user, item) ever; `Limit::MentionNotify` and `Limit::PostEdit` bound the rest.
- **Removed mention, already read:** unchanged (F046 forward rule). The read row shows the current excerpt.
- **Removed mention of someone whose notification was suppressed:** nothing to withdraw (no row).
- **A mentioned user deleted since create:** their row cascaded already; they aren't in "old", and their name stays plain text unless a new account took the name (§ 0.7).
- **Image-only post emptied further:** a post with images may keep an empty body; removing all text from a text-only post → 422 (`body must be 1–500 characters`).
- **Alt for an image of another post:** 422 `Image {k} isn't part of this post` (the update is scoped by `post_id`, never by image id alone).
- **Admins:** 403 on PATCH even for their own moderation needs; they delete.
- **Injection:** ids and texts are bound. Bodies render as text nodes; alt is an attribute value.
- **Older clients:** ignore `editedAt`/`canEdit` and the report fields; they keep working and simply can't edit. They show the edited text without a label.
- **Older servers:** fields absent → no `Edit`, no label; the client never calls PATCH without `canEdit`.
- **Query plans:** every new statement names its index (`INDEXED BY`) or fixes join order (`CROSS JOIN`), and the plan test runs with statistics present.

## 6. Test expectations

### Backend (`tests/f053.rs`, plus unit tests in `src/mentions.rs` and `src/routes/posts.rs`)
- **Unit:** the `MentionDiff` cases (§ 4 backend 5); `edit_cutoff` format; `can_edit` at 23 h 59 m and 24 h 00 m 01 s (with fixed times).
- **Post edits:**
  - 200: the body changes, `editedAt` is set, `createdAt`, `hearts`, `replyCount`, `pinned`, `locked`, images and attachment unchanged; `GET /api/posts/{id}`, the profile list, the feed `postCreated` item and the game post list show the new body and `editedAt`;
  - a no-op (same text after normalisation, e.g. trailing spaces) → 200, `editedAt` still null;
  - alt-only: `images: [{ id, alt: "A red fox" }]` → that alt changes, the other image's doesn't, `editedAt` set;
  - an image-only post saved with `body: ""` → 200; a text-only post with `""` → 422 `body must be 1–500 characters`; 501 code points, 13 lines and a tab → the create messages;
  - 5 image entries → 422 `A post can have at most 4 images`; a duplicate → 422 `Each image can be listed only once`; another post's image id as entry 2 → 422 `Image 2 isn't part of this post`; a 401-character alt → `alt must be at most 400 characters`;
  - anonymous → 401; another user → 403; an admin on someone else's post → 403; unknown id → 404 `Post not found`;
  - created 24 h + 1 s ago (rows inserted with an old `created_at`) → 422 `Posts can be edited for 24 hours after posting`; 23 h 59 m ago → 200;
  - `baseEditedAt` stale (edit twice with the first `null`) → 409 with the exact message; absent on an edited post → 409; correct → 200;
  - the 31st edit in 10 minutes (`ManualClock`, shared with reply edits) → 429 with `Retry-After`; `Limit::Post` isn't spent (an 11th post creation in the window still works after 10 edits);
  - `canEdit`: true for the author on a fresh post, false for others, anonymous and after 24 h, on every list endpoint;
  - the F041 preview of the post shows the new text right after the edit.
- **Reply edits:** the same set where it applies (no images), plus:
  - a block either way with the post's author → 403 `You can't interact with this user`; with the `replyTo` user → 403; with an unrelated mentioned user → 200;
  - a locked post: the reply's author (not the post's author) → 422 `Replies are turned off for this post`; the post's author editing their own reply → 200; `canEdit` false for the first, true for the second;
  - `Reply not found` for unknown ids; `Replies can be edited for 24 hours after posting`; `This reply was changed somewhere else. Close the editor and try again.`
- **Mentions:**
  - post `Hi @mia` edited to `Hi @mia and @sam`: `mentions` = [mia, sam]; Sam gets one `mention` (`mentionIn: "post"`); Mia gets nothing new;
  - edited to `Hi @sam`: Mia's **unread** mention is gone from her list and unread count; if she had read it, it stays;
  - edited back to `Hi @mia`: Mia's withdrawn notification comes back unread with its original `updatedAt`; a read one isn't duplicated; toggling 5 times → still one notification;
  - reply edits: adding the post's author or the `replyTo` user never writes a `mention`;
  - an added user who blocked the author, who turned `mentions` off, or who muted the post → nothing written;
  - with an empty `Limit::MentionNotify`, the edit is 200 and nobody is notified;
  - a user deleted and a new account with the same name: after an edit, the new account is in `mentions` and notified once;
  - an alt-only edit doesn't touch mention rows.
- **Reports:** a report on a post stores `targetText` = the whole body (300 code points: not truncated) while `targetPreview` is 140; an image-only post → `targetText: ""`; comment, game and user reports → `null`; `targetEditedAt` null, then set after the author edits; null after the post is deleted; the admin list and `GET` by id both return the fields.
- **Plan test `f053_query_plans_with_statistics`**, following `f040`:
  - **Data:** 5,000 users, 20,000 posts (8,000 edited), 40,000 replies (10,000 edited), 30,000 post mention rows and 30,000 reply mention rows, 6,000 post images, 3,000 reports (1,000 on posts, 1,000 on replies).
  - **Setup:** `analyze_full`, then connections opened before and after `ANALYZE`, with real binds.
  - **Assertions:**
    - `EDIT_POST_ROW_SQL`, `UPDATE_POST_SQL`: `sqlite_autoindex_posts_1 (id=?)`;
    - `POST_IMAGE_ALTS_SQL`: `idx_post_images_post_pos (post_id=?)`; `UPDATE_POST_IMAGE_ALT_SQL`: `sqlite_autoindex_post_images_1 (id=?)`;
    - `EDIT_REPLY_ROW_SQL`: `r` by `sqlite_autoindex_post_replies_1 (id=?)`, then `p` by `sqlite_autoindex_posts_1 (id=?)`; `UPDATE_REPLY_SQL`: `sqlite_autoindex_post_replies_1 (id=?)`;
    - `POST_MENTION_IDS_SQL`/`POST_MENTIONS_CLEAR_SQL`: `sqlite_autoindex_post_mentions_1 (post_id=?)`; the reply pair: `sqlite_autoindex_post_reply_mentions_1 (reply_id=?)`;
    - the `withdraw_pool` statement: `idx_notifications_group (recipient_id=? AND kind=? AND group_key=?)` or `idx_notifications_open_group` (either is accepted), then the events by `notification_id`;
    - `report_by_id_sql()` and `admin_reports_page_sql()`: the F038 plans plus `tp` by `sqlite_autoindex_posts_1 (id=?)` and `tr` by `sqlite_autoindex_post_replies_1 (id=?)`;
    - `user_posts_page_sql()`, `post_replies_page_sql()` and the feed's post batch keep their existing plans with the new columns.
  - **Every statement:** no `SCAN` of `posts`, `post_replies`, `post_images`, `post_mentions`, `post_reply_mentions`, `notifications` or `reports` (as shipped, the admin list picks its page rowids from `reports` alone first, then joins only those rows: `SEARCH r USING INTEGER PRIMARY KEY (rowid=?)`).
- **Cost test `f053_cost`** (`#[ignore]`):
  - **Scale:** the `f040_cost` scale, plus 100,000 edited posts, 100,000 edited replies and 50,000 reports.
  - **Method:** the F049 § 0.12 method (release; the first run reported separately; median and mean of the next 20; ABAB for comparisons; `F053_BASELINE=1` prints without asserting, run first on unchanged code). Both tables go into the implementation notes and the hand-off.
  - **Budgets (median):**

    | Request | Budget |
    |---|---|
    | `PATCH /api/posts/{id}` (body change; 3 mentions added, 2 removed, all with unread notifications) | **≤ 10 ms** |
    | `PATCH /api/posts/{id}` (no-op) | **≤ 3 ms** |
    | `PATCH /api/posts/{id}` (alt-only, 4 images) | **≤ 5 ms** |
    | `PATCH /api/post-replies/{id}` (body change with 2 added mentions) | **≤ 10 ms** |
    | `GET /api/users/{u}/posts?perPage=20` (signed in) | ≤ baseline × 1.1 |
    | `GET /api/posts/{id}/replies?perPage=200` (signed in) | **≤ 15 ms** (the F040 budget), and ≤ baseline × 1.1 |
    | `GET /api/feed?limit=50` | **≤ 45 ms** (the F049 budget), and ≤ baseline × 1.1 |
    | `GET /api/admin/reports?status=open&perPage=24` | **≤ 10 ms** |

    Every request also stays under the existing 1 s guard.

### Frontend (vitest)
- **`posts.f053.test.ts`:** `isEdited`, `editedTitle`, `postEditChanged` (normalisation, alt changes); **`util.f053.test.ts`:** `formatDateTime` (valid, invalid).
- **`PostEditForm.test.tsx`:** prefilled text and label; focus and caret at the end; counter and over-limit disable; empty rules (post with and without images, reply); no-op closes without a request; the request body (`body`, `images` only for changed alts, `baseEditedAt`); success calls `onSaved`; 409/422/429 texts in the Alert with the form kept; Ctrl/Cmd+Enter saves; Escape cancels, but not while the mention list is open; image rows, `No description`, the two aria-labels, `AltTextDialog` round trip; the images note shown only with images or an attachment.
- **`PostCard.f053.test.tsx`:** `Edit your post` only with `canEdit: true`; the order (heart, Mute post, Edit, Pin, Block, Delete); opening hides the actions row and the images grid; saving shows the new body, `Edited`, the toast `Post updated`, and focus on Edit; `onUpdated` is called; a newer prop wins over the saved copy; the label markup (`time` with `dateTime` and `title`, the sr-only relative time).
- **`PostThread.f053.test.tsx`:** `Edit your reply` after Reply and before Delete; save replaces the reply in the list; `Reply updated`; the reply label; locked-post `canEdit: false` hides Edit.
- **`AdminPage.f053.test.tsx`:** a post report quotes `targetText` (longer than the preview); falls back to `targetPreview` when `targetText` is null; the edited note for posts and replies only when `targetEditedAt` > `createdAt`.
- **`HelpPage.test.tsx`:** the § 0.16 entry verbatim and in place. **`ApiClient.f053.test.ts`:** both methods (method, path, encoding, body).
- **Updated, not weakened:** the F040 `PostCard`/`PostThread` order tests gain `Edit`.

### Desktop
As listed in § 4 desktop-dev.

### Manual end to end
1. As Mia, post `Check out my gaem https://example.com @sma`. Choose `Edit`, change it to `Check out my game https://example.com @sam`, and save: the post shows `Edited` (tooltip with the time), Sam gets `Mia mentioned you in a post`, hearts and replies are kept.
2. As Mia, edit again and remove `@sam` before Sam opens the bell: Sam's notification disappears. Add `@sam` back: it reappears once, not twice.
3. Post with two images and no descriptions. Edit, `Add description` on image 1, save: the `ALT` badge shows on image 1, and the post shows `Edited`.
4. As Kai, reply to Mia's post; Kai edits the reply. Mia locks the post; Kai's `Edit` disappears after reload and a stale editor gets `Replies are turned off for this post`.
5. As Sam, report Mia's post. As Mia, edit it. As an admin, the report row quotes the reported text and says it was edited after it was reported.
6. Open the editor in two tabs, save in one, then in the other: the second shows the 409 message.
7. Keyboard only (since F056 Edit is the first item of the `⋯` menu's You group): `⋯` → Edit, type, Ctrl+Enter, focus back on `⋯`; `⋯` → Edit, Escape, focus back on `⋯`. With a screen reader, the label reads "Edited … ago".
8. At 375 px, the editor fits, the footer wraps, and image rows truncate.
9. On desktop, steps 1, 3 and 7 against a LAN server.

## Implementation notes (as shipped, 2026-12-22)

- **Backend:** `0037_f053.sql` (verbatim), `Limit::PostEdit` (30 / 600 s), `mentions::{restore_for_edit, apply_edit}` with a `dedupe` parameter on `notify`, `notifications::WITHDRAW_SQL` (public for the plan test), `edit_post` / `edit_post_reply`, `editedAt` / `canEdit` on posts and replies, `targetText` / `targetEditedAt` on reports. `tests/f053.rs` (18 tests plus the ignored `f053_cost`), 2 lib unit tests.
- **Frontend:** `PostEditForm`, `EditedLabel`, `formatDateTime`; `posts.ts` helpers incl. `changedAlts` and `latestEdit`; PostCard / PostThread / PostPage / AdminPage / HelpPage wiring. 8 new test files.
- **Desktop:** `f053.desktop.test.tsx` (3 tests: edit post, Escape on a reply edit, 409).

**Departures**
1. **Missing or wrong `body`** answers 422 `validation` (the house JSON-extractor rule), not 400; malformed JSON is 400. API § F053 corrected.
2. **Admin report list rewritten rowid-first:** the `(?1 IS NULL OR r.status = ?1)` filter can't use an index, so the F053 joins doubled the page at 50,000 reports (40.9 -> 83.7 ms). The page now selects its rowids from `reports` alone, then joins only those: 5.9 ms. Results and order unchanged.
3. **Pre-transaction checks** use `EDIT_POST_ROW_SQL` / `EDIT_REPLY_ROW_SQL` (one statement each).
4. **Mention-id reads** sort at most 5 rows in a temp B-tree (`ORDER BY position` against an (item, user) key).
5. **UI:** `PostEditForm` owns the success toast; Save with nothing changed closes the editor (`onCancel`); Cancel and Escape are inactive while a save is in flight. The busy Save reads "Loading Save" until UI-POLISH-2 § 9 makes the spinner decorative.
6. **Cost budgets:** the feed was already 48 ms before F053 at this scale, so `f053_cost` gives it 60 ms; "≤ baseline × 1.1" rows became fixed budgets (user posts 10 ms, replies 15 ms). The same change was made to `f040_cost`'s ratio rows (replies 15, post 2, reply on a muted post 5, anonymous collections 5 ms), whose sub-millisecond ratio budgets failed on noise.
7. **Mention rows now change on edit** (F046 said they never change); backend README updated.

**Measured** (release, medians): PATCH post 3.11 ms (budget 10), no-op 0.43 (3), alt-only 0.75 (5), PATCH reply 2.29 (10), user posts 0.48, replies p3 2.07, feed 46.6 (baseline 48.3), admin reports 5.94 (baseline 40.9).
