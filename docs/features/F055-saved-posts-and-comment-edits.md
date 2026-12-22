# F055 + F057: Saved posts and comment edits

Status: **specced** (2026-12-22). Size: **M** (one round: two S items; backend, frontend, desktop). Engine: none.

This round ships two items that each add **one entry to the F056 item actions menu**:

- **F055, saved posts.** Signed-in people can save any post privately (`Save post` / `Unsave post` in the post's `⋯` menu) and read their saved posts on a new page, **`/me/saved`** (`Saved posts`). It is linked from the account menu, the menu sheet and desktop View → Saved posts.
- **F057, edit comments.** Authors can edit a game comment or a comment reply for **24 hours** (`Edit` in the comment's `⋯` menu). The round mirrors F053 as shipped: `Edited` label, `baseEditedAt` conflict check, mention diff, report text snapshot, `Limit::PostEdit`. It also settles the comment-only questions: comment modes, slow mode, pins and thread locks.

Size breakdown:
- **backend:**
  - one migration, `0038_f055_f057.sql`, with the table `post_saves` and the column `comments.edited_at`;
  - F055: one new module `routes/saved_posts.rs` (`PUT`/`DELETE /api/posts/{id}/save`, `GET /api/users/me/saved-posts`), `Post.saved` (one batched probe in `posts_for`) and `Limit::PostSave`;
  - F057: `PATCH /api/comments/{id}`, `Comment.editedAt`/`canEdit`, the comment half of `mentions::restore_for_edit`, and `targetText`/`targetEditedAt` for comment reports;
  - two plan tests and two ignored cost tests.
- **frontend:**
  - F055: the `Save post` menu entry with `useSaveToggle`, the `SavedPostsPage`, nav links and a Help entry;
  - F057: the `Edit` menu entry, `CommentEditForm` (built on `CommentForm`), the `Edited` label on comments, comment report rows, and the Help entry rewritten.
- **desktop:** View → Saved posts (`menu.rs`, `nativeMenu.ts`, README), plus two verification tests.

Contracts: `docs/API.md` § F055 additions and § F057 additions, `docs/ARCHITECTURE.md` § F055 additions and § F057 additions. `docs/GAME_FORMAT.md`: none.

Depends on: F030/F031/F038 (posts), F006/F017/F018/F020 (comments, owner tools, thread mutes, comment modes), F042a/F042b (blocks), F043 (the private `/me/...` page pattern), F046 (mentions), F053 (edit window, `EditedLabel`, mention diff, report snapshot). All shipped. **And F056** ([spec](F056-item-actions-menu.md), [design](../design/F056-item-actions-menu.md)), which frontend-dev is implementing now.

**Migration: `0038_f055_f057.sql`.** The next free number becomes `0039`.

**Not folded in:**
- **Saving replies, comments, games or collections.** Games already have Favorites (F001), and collections have their own feature (F008). Replies and comments make sense only in their thread. Posts are the item worth coming back to.
- **Folders or notes on saves.** One flat list, newest first.
- **Save counts.** No item shows how many people saved it, and authors are never told (§ 0.2).
- **Comment edit history.** None, as in F053 § 0.5.

## 0. Decisions (read first)
Tests assert the texts, orders, ids and attributes below verbatim. `⋯` is U+22EF, `·` U+00B7, `…` U+2026 and `→` U+2192. Texts use the ASCII apostrophe `'`. New UI files are ASCII-only: build those characters with `String.fromCodePoint`. "A" is the author, "V" a viewer and "M" a mentioned user.

### 0.0 Sequencing: start after F056 merges
- F056 rewrites `PostCard`, `PostThread`, `CommentItem`, `Comments.tsx` and `styles.css`, and adds `ItemMenu`, `useMenuButton`, `useCopyLink` and `itemMenu.ts`. **This round starts only after F056 has merged.** It adds entries to `ItemMenu` groups. It never adds an inline button (F056 row rule, ARCHITECTURE § F056).
- backend-dev doesn't touch F056 files and could start earlier. The project manager dispatches the round as one unit after F056 merges, so the API and UI land together.
- **Locate code by the quoted snippets** and the F056 names (`ItemMenu`, `groups`, `moreRef`, `pendingFocus`, `more-btn-{id}`), not by line numbers.

---

## Part A: F055 saved posts

### 0.1 What can be saved, and by whom
- **Posts only** (not replies or comments). Any post the viewer can see, including your own and posts by people you blocked or who blocked you (§ 0.5).
- **Signed in only.** The menu entry isn't shown to signed-out visitors (unlike `Report`, it isn't a safety affordance).
- Saving is **idempotent**: saving a saved post changes nothing and keeps its place in the list. Unsaving an unsaved post (or a deleted one) also succeeds.

### 0.2 Privacy
- Saves are **private to the saver.** No endpoint returns another user's saves, and no item shows a save count. Authors aren't notified, and saving writes no feed or activity event. Admins see nothing about saves.
- `Post.saved` describes only the viewer, like `myHeart`.
- Handlers never log (user, post) save pairs.
- Account deletion removes the user's saves (cascade). Deleting a post removes every save of it (cascade).

### 0.3 The cap
- **1,000 saves per user.** Saving a new post at the cap → 422 `validation` **`You can save at most 1000 posts`** (the F042 block-cap wording). Re-saving a post that is already saved at the cap is still 200 (§ 0.1, idempotent).
- The client shows the server's message in the error toast (§ 0.8).

### 0.4 Order, paging and the cursor
- **Newest save first.** Each save row has an integer id (the `INTEGER PRIMARY KEY`), and the list is ordered by it, descending. Unsaving and saving again creates a new row, which moves the post to the top.
- **Cursor paging** (DESIGN § 4.14 "Load more"), not page numbers. Removing an item while reading never shifts the next page:
  - `limit`: 1–50, clamped, default 20; a non-integer → 400 `bad_request` `limit must be an integer` (the feed's rule and parser);
  - `cursor`: absent or blank → the first page; otherwise a positive decimal integer, else 400 `bad_request` `cursor must be a positive integer` (the feed's parser). It is opaque to clients;
  - `nextCursor`: the save id of the page's last **row** as a decimal string when more rows exist (fetch `limit + 1`), else `null`. A post deleted between the page read and the post read is skipped, and `nextCursor` doesn't change (the feed rule). Such a page can be short.
- Each item is `SavedPost { post, savedAt }`. The UI doesn't show `savedAt` (the card already shows the post's time); it is returned so the order is explainable and for later use.

### 0.5 Blocks
- **Saving is never refused by a block** in either direction. Like favorites and ratings, it isn't an interaction: the author never learns of it (API § F042 "Never refused by a block").
- **The Saved posts list isn't filtered.** A post by someone **you** blocked is listed and renders as the F042 `BlockedItem` placeholder (`Hidden: you blocked @{u}.` + `Show post`), as everywhere else (`PostCard` does this). After `Show post`, its menu has `Unsave post` (and no `Block`, F056 § 0.1 item 5). A post by someone who blocked **you** renders normally (reads are unchanged by blocks).
- Blocking someone keeps your saves of their posts. Unblocking changes nothing.

### 0.6 Deleted posts and users
- A deleted post disappears from every Saved posts list at once (`ON DELETE CASCADE`). The saver isn't told.
- A deleted account's posts cascade, so their saves go too. A deleted saver's rows cascade.
- An open `Saved posts` page keeps showing a card whose post was just deleted, until it reloads. Its menu still works: `Unsave post` gets 200 (§ 0.1); `Copy link` copies a link that now 404s. No special handling.

### 0.7 The menu entry (on the F056 `PostCard` menu, § 0.3 there)
A new row in the **You** group, **after `Edit` and before `Mute post`**:

| Group | Visible text | Shown when | `aria-label` | Other attributes | Action |
|---|---|---|---|---|---|
| You | `Save post` / `Unsave post` | `!!user && typeof post.saved === "boolean"` | `Save post by {name}` / `Unsave post by {name}` | class `pf-post__save` | `toggle(!saved)` from `useSaveToggle` (§ 0.8) |

- So the You group reads `Edit`, `Save post`, `Mute post`, `Pin to profile`, each under its own rule.
- `ItemMenuEntry`: `{ key: "save", text, ariaLabel, className: "pf-post__save", onSelect }`. No `busy`: the toggle is optimistic (§ 0.8). F056 rules apply (no `aria-pressed`/`aria-checked`; the text carries the state).
- The entry is on **every** `PostCard`: feed, profile (including the pinned card), game and collection posts, tag pages, the permalink and the Saved posts page. Replies and comments get nothing.
- **Focus:** F056 `choose` puts focus on `⋯` before the action, so focus stays on `⋯` (except on the Saved posts page, § 0.9).

### 0.8 The toggle (`useSaveToggle`, the F018 `useMuteToggle` pattern)
`useSaveToggle(post: Post, opts?: { onChange?: (post: Post, saved: boolean) => void })` returns `{ saved: boolean | undefined; toggle: (next: boolean) => Promise<void> }`:
- `saved` starts as `post.saved` (`undefined` when it isn't a boolean, so the entry is hidden). A new `post.id` or a new server value of `post.saved` replaces local state and drops in-flight responses.
- **Optimistic:** `toggle(next)` flips `saved` at once, then calls `PUT` or `DELETE /api/posts/{id}/save`. Only the newest call's response is applied (a sequence number, as in `useMuteToggle`).
  - **On success:** `saved` = the response's `saved`. `opts.onChange?.(post, saved)` is called, then the toast is shown.
  - **On failure:** `saved` reverts, and the error toast shows.
- **Toasts** (DESIGN § 4.12):
  - saved → `toast.show({ kind: "success", title: "Post saved", action: { label: "View saved posts", onClick: () => navigate("/me/saved") } })`. When the current path is already `/me/saved`, there is no action;
  - unsaved → `toast.show({ kind: "success", title: "Removed from saved posts", action: { label: "Undo", onClick: undo } })`;
  - errors → `toast.error("Couldn't save the post", errorMessage(e))` or `toast.error("Couldn't remove the post from saved posts", errorMessage(e))`.
- **`undo`** must work after the card has unmounted (the Saved posts page removes it, § 0.9). It calls `api.savePost(post.id)` directly, captures `onChange` from the time of the unsave, and never sets state on an unmounted hook (an alive ref). On success it calls `onChange?.(post, true)` and shows `Post saved` (without an action). On failure it shows the save error toast.
- No `Limit::PostSave` handling beyond the error toast: a 429's message is shown like any other.

### 0.9 The Saved posts page (`/me/saved`, `pages/SavedPostsPage.tsx`, ASCII-only)
**Route:** `me/saved` behind `RequireAuth`, after `me/history` in `WebGameApp.tsx`. Document title `Saved posts`.

**Layout** (the F043 Play history page pattern, with `Load more` instead of numbered pages):
- `div.pf-container.pf-page.pf-saved-page`.
- `PageHeader`: title **`Saved posts`**, description **`Posts you saved, newest first. Only you can see this list.`**, no actions.
- `div.pf-saved-page__list` with one `PostCard` per item, keyed by post id, in server order. The cards get no `pinControl`. Their `onDeleted` and `onSavedChange` are both wired to the removal below.
- Under the list: the `Load more` button (`pf-btn pf-btn--ghost`, `aria-busy` while loading, `<Spinner size={12} decorative />`), shown while `nextCursor !== null`, and an always-mounted `LoadMoreStatus`. Focus follows `applyLoadMoreFocus` with the card `article`s as targets (the ProfilePosts rules, review 14 L1 / review 16 L2).

**States:**
- **Loading** (first page): three `PostCardSkeleton`s, plus a `pf-sr-only` `role="status"` line `Loading saved posts`.
- **Error** (first page): `ErrorState headingLevel={2}` with `Try again`. Load more failures use `LoadMoreStatus` (`Couldn't load more posts.` + `Retry`).
- **Empty:** `EmptyState headingLevel={2}` with icon 🔖 (U+1F516), title **`No saved posts yet`**, body **`Save a post from its More actions menu (⋯) to read it here later.`**, and action `Link.pf-btn.pf-btn--primary` **`Go to your feed`** → `/feed`.
- **Unreadable** (the server sent items but none pass `isValidSavedPost`): `ErrorState` with `Couldn't read your saved posts.` (the F043 rule).

**Removing from the list:**
- Each card's `useSaveToggle` gets the page's `onChange`.
- On a confirmed unsave (`saved === false`), the page removes the item. It remembers the item's index in a `removed` map (post id → index) for Undo.
- **Focus** (DESIGN § 5.1, "item removed from a list"): the `⋯` button (`.pf-itemmenu__btn`) of the card that took its place, else of the previous card, else the page `h1`. It runs in a layout effect after the removal.
- **Undo** (`onChange(post, true)`): the item is put back at its remembered index, clamped to the list's length, unless it is already in the list. Focus moves to the restored card's `⋯`. The server now has a new save id for it, so after a reload it is at the top. This is accepted: Undo restores the screen, not the history.
- A post **deleted** from this page through its own `Delete` (the viewer is its author or an admin) is removed the same way. `PostCard`'s `onDeleted` is wired to the same removal, with the same focus rule.
- A card that a confirmed **save** brings back for any other reason is left where it is.
- Items are never re-fetched after a removal: the cursor is keyset-based, so `Load more` skips nothing.

**Dedupe:** `Load more` appends only items whose post id isn't already listed (a post saved again between pages could appear twice otherwise).

### 0.10 Navigation
- **`nav.ts` `ACCOUNT_ITEMS`:** `{ id: "saved", label: "Saved posts", to: "/me/saved" }`, directly after `history`. This adds it to the wide account menu and to the menu sheet's You group.
- **`accountLinkCurrent`:** `case "saved": return p === "/me/saved";`.
- **Desktop:** View → **`Sa&ved posts`** (id `"saved"`), directly after `Play h&istory` in the first View group, with no accelerator. It is forwarded, and `nativeMenu.ts` maps it to `/me/saved` (§ 4 desktop-dev).
- No link from profiles (saves are private) and none in the footer.

### 0.11 Rate limit
- **`Limit::PostSave`: 120 per 10 minutes, per user**, shared by `PUT` and `DELETE /api/posts/{id}/save`. It is a separate bucket: `Limit::Save` is cloud game saves, and `Limit::Heart` is hearts. 429 `rate_limited` with `Retry-After`.
- `GET /api/users/me/saved-posts`: no limit (like `GET /api/users/me/history`).

### 0.12 Help (`pages/HelpPage.tsx`, topic `posts`)
A new entry, last in the topic (after `Can I heart a reply?`), from constants in `savedPosts.ts`:
- **`How do I save a post for later?`** `Open the More actions menu (⋯) on a post and choose Save post. Find your saved posts under Saved posts in your account menu, newest first. Only you can see them, and the author isn't told. Choose Unsave post to remove one. You can save up to 1,000 posts.`

---

## Part B: F057 edit comments

### 0.13 Who can edit, and the window
- **Only the author** of the comment or comment reply. Neither the game owner nor an admin can edit someone else's comment: they delete it, as today. Signed out → 401. Anyone else → 403 `forbidden`.
- **The game must be visible to the author** (`published`, or the author owns it). Otherwise → 404 `Comment not found` (the heart rule: a hidden game reads as an unknown comment).
- **24 hours from `createdAt`**, on the server (`EDIT_WINDOW_HOURS`, `edit_cutoff` from `routes/posts.rs`). After that → 422 **`Comments can be edited for 24 hours after posting`**. The message is the same for replies: they are comments.
- **`canEdit`** is new on every `Comment` and viewer-dependent. It is `true` when all of these hold:
  - the viewer is the author;
  - `createdAt` is inside the window at response time;
  - the viewer is **exempt** (the game's current owner or an admin), or both the game's comment mode isn't `off` and the comment's thread isn't locked (§ 0.15).
  It is `false` when anonymous.
- The client shows `Edit` only when `canEdit === true`, and runs no timers. An editor opened just before the window closes gets the 422 in its alert.

### 0.14 Body rules and what can be edited
- **Only the text.** `parentId`, `replyTo`, the game, pins, locks and hearts can't change.
- **The create rules, unchanged:** the body is trimmed (Rust `str::trim`) and must be 1–2,000 code points, else 422 **`Comment must be 1-2000 characters`** (ASCII hyphen, the create message verbatim). Comments have no line cap and no plain-text check, and edits add none.
- **No-op:** a trimmed body equal to the stored body → 200 with the comment as stored. `editedAt` is unchanged, and nothing else happens. It still spends a `Limit::PostEdit` token. The conflict check runs first, so a stale editor gets 409 even when its text equals the stored text (F053 § 0.6).

### 0.15 Comment modes, slow mode, pins and locks (the F057-only decisions)
| Situation | Edit by a non-exempt author | Edit by the owner or an admin who wrote it | Why |
|---|---|---|---|
| Mode `on` | allowed | allowed | |
| Mode `repliesOnly` (F020) | **allowed**, top-level comments included | allowed | The mode stops **new** threads. Fixing a typo in an existing comment doesn't start one. |
| Mode `off` (F020) | **refused**: 422 `Comments are turned off for this game` | allowed | An owner turns comments off to stop the conversation. Rewriting text would keep it going. |
| Slow mode (F020) | **not applied**: edits neither wait nor reset the timer (`comment_post_times` is untouched) | not applied | Slow mode spaces out new messages. Edits are bounded by `Limit::PostEdit` and the window. |
| Pinned comment (F017) | allowed; **stays pinned** | allowed | The pin is the owner's choice about the thread, not about its wording. The author isn't notified again. |
| Locked thread (F017) | **refused for every comment in the thread**, the root included: 422 `This thread is locked` | allowed | A lock freezes a thread. Letting its root change after the lock would undo that. |

- "Exempt" is the F020/F017 rule: the game's **current** owner or an admin (`exempt()` in `comments.rs`).
- The mode is checked **before** the transaction only, as create does: an edit racing a settings change may land (API § F020 accepts the same race for posts). The **lock** is re-read **inside** the transaction, as F053 does for post locks.
- `canEdit` follows the table (§ 0.13), so the menu hides `Edit` in the refused cases.

### 0.16 Blocks
**Edits follow the create check** (API § F042 "Interaction rule"): 403 `forbidden` `You can't interact with this user` while a block exists in either direction between the caller and any of:
- **the game's owner**;
- for a reply, **the thread root's author**;
- for a reply, **the `replyTo` user** (the stored `reply_to_user_id`).

These are the create check's users. The parent's author at create time is either the root's author, the `replyTo` user or the caller, so nothing is lost.

Mentions of blocked users are stored and link, and they aren't notified (F046 § 0.7).

### 0.17 `editedAt` and concurrency
- **`editedAt: string | null`** is new on every `Comment`: the time of the last edit that changed the text (RFC3339 millis Z), `null` when never edited. `createdAt` and every order (new, top, replies oldest first, pinned first) are unchanged.
- **`baseEditedAt`** in the request is the optimistic check (F053 § 0.6). A mismatch inside the `BEGIN IMMEDIATE` transaction → 409 `conflict` **`This comment was changed somewhere else. Close the editor and try again.`** An absent `baseEditedAt` means `null`.
- **There is no grace period**, as in F053: every change shows `Edited`.

### 0.18 Mentions (the F053 diff, now for comments)
Only when the text changed. Inside the transaction, `mentions::restore_for_edit(tx, MentionItem::Comment(id), body)` now does for comments what F053 does for posts:
1. read the old ids (`COMMENT_MENTION_IDS_SQL`);
2. clear the rows (`COMMENT_MENTIONS_CLEAR_SQL`);
3. `store` the new body's mentions;
4. return the diff.

After the commit, `mentions::apply_edit` runs with:
- `NotifyItem::comment(game_id, root_id, comment_id, published)`, where `root_id` is the comment itself when it is top-level. The group key is the F046 `mention:comment:{id}`;
- **skip** = the create skip list: a top-level comment skips the game's owner; a reply skips the root's author and the `replyTo` user;
- for added users: `Dedupe::Group` (at most one `mention` notification per user and comment ever, and a withdrawn one is restored in place);
- for removed users: the unread notification is withdrawn;
- nothing on an unpublished game (`recipients` returns none);
- the F018 thread mute, the `mentions` setting, blocks and `Limit::MentionNotify` all apply through `try_notify`, unchanged.

No other notification is written about an edit: no `comment`, `reply`, `heart` or `pinned`. Logs never contain mention pairs.

### 0.19 Reports
- `POST /api/reports` with `targetType: "comment"` now stores **`targetText`**: the comment's whole stored body at report time. `targetPreview` (140 code points) is unchanged.
- **`targetEditedAt`** is now set for `comment` reports too: the comment's current `editedAt` while it exists. It comes from a third primary-key `LEFT JOIN` (`tc`, ARCHITECTURE § F057).
- **Admin row** (`AdminPage`, `comment` rows):
  - the quote shows `targetText` when it is a non-empty string, else `targetPreview` (the F053 `reportedText`);
  - the F053 note follows when `targetEditedAt` is later than the report's `createdAt`, with link text `View in context`: **`Edited after it was reported. The quote is the reported text; View in context shows the current one.`**
- Editing with an open report is allowed, and the author isn't told about reports.

### 0.20 The editor (`CommentEditForm`, new, `components/CommentEditForm.tsx`, ASCII-only)
**Built on `CommentForm`**, so the counter, `Ctrl`/`Cmd`+`Enter`, Escape (after the mention list), Cancel and the F046 autocomplete all behave like the reply form. Props: `{ comment: Comment; onSaved: (c: Comment) => void; onCancel: () => void; textareaRef?: Ref<HTMLTextAreaElement> }`.

It renders `CommentForm` with:

| Prop | Value |
|---|---|
| `inputId` | `comment-edit-{id}` |
| `formId` | `comment-edit-form-{id}` |
| `formLabel` | `Edit comment` (replies too) |
| `label` | `Comment text` |
| `submitLabel` | `Save` |
| `value` / `onChange` | local state, prefilled with `comment.body` |
| `onSubmit` | below |
| `busy`, `error` | local state |
| `onCancel` | `cancel` (ignored while a save is in flight) |
| `autoFocus` | `true` (focus in the textarea, caret at the end) |
| `className` | `pf-comment-edit` |
| `shortcutAction` | `save` (new prop, below) |

**`CommentForm` gains one optional prop:** `shortcutAction?: string`, default `"post"`. The hint reads `· {Ctrl+Enter|⌘+Enter} to {shortcutAction}`, so existing forms are unchanged and the editor says `to save`.

**Behaviour:**
- `onSubmit(body)` (already trimmed by `CommentForm`):
  - **`body === comment.body`:** close with `onCancel()`, no request and no toast;
  - **otherwise:** `PATCH` with `{ body, baseEditedAt: comment.editedAt ?? null }`.
- **Success:**
  - the response goes through `normalizeComment`; if it isn't a usable comment, the fallback is `{ ...comment, body, editedAt: new Date().toISOString() }`;
  - then `onSaved(saved)`, then the toast **`Comment updated`**.
- **Errors** (422, 403, 404, 409, 429, network): the server's sentence goes in the form's `Alert`, the text is kept, and **focus moves to the textarea**. `CommentForm` disables Save while busy, so focus can't stay there; the Alert is `role="alert"` and is read anyway.
- **Empty or over 2,000:** `CommentForm`'s existing rules (Save disabled when blank; `maxLength`).
- **No drafts.** Cancel discards without asking (the stored text is restored).

### 0.21 `CommentItem`: the menu entry, the editor swap and focus
**Menu entry** (on the F056 `CommentItem` menu, § 0.3 there): a new row, **first in the You group**, before `Mute thread`:

| Group | Visible text | Shown when | `aria-label` | Other attributes | Action |
|---|---|---|---|---|---|
| You | `Edit` | `!legacy && c.canEdit === true` | `Edit your comment` | class `pf-comment__edit` | `setEditing(true)` |

**While editing:**
- `CommentEditForm` replaces `CommentBody`.
- The actions row (heart, Reply, Delete, `⋯`) is hidden.
- The head (author, badges, time, `Edited`, "Replying to") stays.
- The thread's reply form, if open, is untouched.

**Focus** (the F056 § 0.8 rule for the F053 editor):
- opening puts focus in the textarea (`autoFocus`);
- Save, Cancel and Escape return focus to the item's `⋯` (`more-btn-{id}`, through `ItemMenu`'s `buttonRef`) once the row is back, in a layout effect;
- when the response says `canEdit: false`, or `⋯` isn't connected, focus goes to the `article#comment-{id}` (`tabIndex=-1`).
- `pendingFocus` values are `"more" | "article"`, as F056 makes them for posts and replies.

### 0.22 The Edited label on comments
In `.pf-comment__head`, directly after the time link and before the `Replying to` line: `<EditedLabel editedAt={c.editedAt} className="pf-comment__edited pf-small" />`. This is the F053 markup: ` · Edited`, with the tooltip `Edited {formatDateTime}` and the sr-only relative time. It isn't shown anywhere else (notifications, mutes list, admin rows).

### 0.23 State in the comment list
- `CommentItemProps` gains **`onUpdated?: (comment: Comment) => void`**. `CommentItemView` keeps the latest saved copy and renders `latestEdit(prop, saved)` (from `posts.ts`), so a newer parent copy wins.
- **`Comments.tsx`** passes `onUpdated: onCommentUpdated` through `itemProps`. `onCommentUpdated(c)` patches **only** `body`, `mentions`, `editedAt` and `canEdit` of the matching thread root or reply in `threads`, the way `onHeartChange` patches hearts. It doesn't move the comment, change counts or announce anything (the toast is enough).

### 0.24 Help (replaces the F053/F056 entry, `posts.ts`)
- `EDIT_HELP_QUESTION` → **`Can I edit a post, reply or comment?`**
- `EDIT_HELP_ANSWER` → **`Yes, for 24 hours after posting. Open the More actions menu (⋯) on your post, reply or comment and choose Edit. You can change the text, and the descriptions of a post's images. Edited items show Edited. To change a post's images or what's attached, delete it and post it again. A comment can't be edited while comments are turned off for the game or its thread is locked. If you mention someone new, they get a notification; if you remove a mention they haven't seen yet, it disappears from their notifications.`**

Build `⋯` with `MORE_ACTIONS_GLYPH`.

### 0.25 Rate limit
- **`Limit::PostEdit`** keeps its name and quota (30 per 10 minutes, per user). It is now shared by `PATCH /api/posts/{id}`, `PATCH /api/post-replies/{id}` **and `PATCH /api/comments/{id}`**. It is charged after the 403 author check, as in F053. Comment edits never spend `Limit::Comment`, and never touch slow mode.

### 0.26 Privacy (both parts)
- Saves: § 0.2.
- Comment edits: earlier versions are kept only in `reports.target_text` (admins). `editedAt` is public, like `createdAt`; `canEdit` describes only the viewer. Withdrawn mention notifications aren't announced to anyone.

### 0.27 Responsive behaviour
- **Saved posts page:** the cards are full width, like the profile Posts section, at every width. `Load more` is full width at 640 px and below (the existing `.pf-btn` 44 px rule).
- **Comment editor:** it is the reply form's layout, full width of the comment's main column. Its footer wraps as the reply form's does at 375 px.
- **Menu entries:** they follow F056 § 0.12. The You group can now have four entries on a post (`Edit`, `Save post`, `Mute post`, `Pin to profile`); the menu still fits at 320 px (it isn't width-bound).

## 1. Goal and user stories
**Goal (F055):** let players keep the posts they want to come back to (dev logs, tips, links) on one private page. Creators' posts get a second life beyond the feed. The page is built entirely from existing post cards.

- As a player, I save a creator's dev-log post from its `⋯` menu and read it next week under Saved posts.
- As a player on my phone, I open Saved posts from the menu sheet, read a post, and choose `Unsave post`. It disappears, and `Undo` brings it back.
- As a desktop user, I open View → Saved posts.
- As an author, I'm never told who saved my posts, and nobody can see a count.

**Goal (F057):** comments are where most players talk about games. Fixing a typo shouldn't mean losing hearts, replies or a pin. Threads stay honest (`Edited`) and moderation stays reliable (the reported text is kept).

- As a player, I fix `@sma` to `@sam` in my comment. Sam gets one mention notification, and the comment shows `Edited`.
- As a game owner, I lock a heated thread, and nobody can rewrite it afterwards. I can still fix my own comment.
- As a moderator, I see the comment text that was reported, and a note when it was edited afterwards.
- As a keyboard user, I choose `Edit` in the menu, type, press Ctrl+Enter, and focus returns to `⋯`.

## 2. UX notes
- **No new inline buttons.** Both features are F056 menu entries in the You group. Toggle text carries the state (`Save post` / `Unsave post`).
- **Toasts** are past-tense facts with one action at most (`Post saved` + `View saved posts`; `Removed from saved posts` + `Undo`; `Comment updated`).
- **The Saved posts page** is a private `/me/...` page like Play history: the same header copy pattern ("Only you can see this list."), skeletons, error and empty states (DESIGN § 4.10), and cursor `Load more` (§ 4.14).
- **The comment editor** looks exactly like the reply form, because it is `CommentForm`. Cancel comes before Save (DESIGN § 4.11).
- **Words** (DESIGN § 6.3): `Save post`, `Unsave post`, `Saved posts`, `Edit`, `Edited`. Don't use "Bookmark" or "Favorite" (favorites are games).
- **No new tokens, colours or animations.**

## 3. Contract changes (summary; normative text lives in docs/)
- **API.md § F055 additions:** `Post.saved`, `PostSaveResponse`, `SavedPost`, `SavedPostsPage`; `PUT`/`DELETE /api/posts/{id}/save`, `GET /api/users/me/saved-posts` with check orders, messages and limits; `Limit::PostSave`; privacy.
- **API.md § F057 additions:** `Comment.editedAt`/`canEdit`, `EditCommentRequest`; `PATCH /api/comments/{id}` with its check order and messages; mentions on comment edit; comment reports' `targetText`/`targetEditedAt`; `Limit::PostEdit` widened.
- **ARCHITECTURE.md § F055 additions:** migration `0038_f055_f057.sql` (verbatim, both parts), the save statements, `posts_for`'s new probe, plan and cost tests, UI modules, desktop menu, ownership.
- **ARCHITECTURE.md § F057 additions:** the `comment_select` columns, the edit statements, the comment mention statements, the transaction, the `REPORT_SELECT` change, plan and cost tests, UI modules, ownership.
- **GAME_FORMAT.md:** none.

## 4. Per-area tasks

### backend-dev (`backend/**`)
1. **Migration** `migrations/0038_f055_f057.sql`: copy ARCHITECTURE § F055 "Migration" verbatim. Never edit `0001`–`0037`.
2. **`src/ratelimit.rs`:**
   - `Limit::PostSave` with the doc `/// F055 post saves (`PUT`/`DELETE /api/posts/{id}/save`, shared): 120 per 10 min, per user` and the quota `(120, Duration::from_secs(600))`;
   - `Limit::PostEdit`'s doc gains `+ PATCH /api/comments/{id}` (the quota doesn't change).
3. **`src/routes/saved_posts.rs`** (new; F055):
   - the five statements of ARCHITECTURE § F055 (`SAVE_EXISTS_SQL`, `SAVE_COUNT_SQL`, `SAVE_INSERT_SQL`, `UNSAVE_SQL`, `SAVED_PAGE_SQL`) and `saved_posts_batch_sql()`, all `pub` for the plan test;
   - `pub const SAVES_MAX: i64 = 1000;`;
   - `save_post` (`PUT`): the API order. One `BEGIN IMMEDIATE` transaction runs exists → count → insert. Response `{ saved: true }`;
   - `unsave_post` (`DELETE`): `Limit::PostSave` → `UNSAVE_SQL` → `{ saved: false }`, always;
   - `list_saved_posts` (`GET /api/users/me/saved-posts`): `feed::parse_cursor` and `feed::parse_feed_limit` (both already `pub`) → `SAVED_PAGE_SQL` with `limit + 1` (cursor absent → `i64::MAX`) → `saved_posts_batch_sql()` → `posts_for(viewer)` → items in page order, skipping missing posts → `nextCursor` from the last row of the page when a `limit + 1`th row exists.
4. **`src/routes/posts.rs`** (F055):
   - `pub const MY_SAVES_SQL` (ARCHITECTURE);
   - `Post` gains `saved: bool` after `my_heart` (doc: `F055: the viewer saved this post; false when anonymous`);
   - `posts_for` runs `MY_SAVES_SQL` once when signed in, with the distinct ids (next to the `MY_HEARTS_SQL` read), and sets `saved`.
5. **`src/routes/comments.rs`** (F057):
   - `comment_select()` gains the three columns of ARCHITECTURE § F057, verbatim, after `thread_muted`. Joins are unchanged;
   - **extract** the list statements into `pub fn comments_page_sql(sort)`, `pub fn pinned_comment_sql()`, `pub fn replies_page_sql()` and `pub fn comment_by_id_sql()` (pure refactor: the same strings) for the plan test;
   - `comment_from_row` (and `comments_from_rows`) take the viewer and the cutoff and set `edited_at` and `can_edit` per § 0.13: `viewer == a_id && created_at > cutoff && (viewer.admin || is_creator || (game_comment_mode != "off" && !thread_locked))`. `is_creator` means the author is the owner, and here the author is the viewer. No new query;
   - `EditCommentBody { body: String, #[serde(default)] base_edited_at: Option<String> }`;
   - `EDIT_COMMENT_ROW_SQL`, `UPDATE_COMMENT_SQL` (ARCHITECTURE), and the messages `COMMENT_EDIT_WINDOW` and `COMMENT_EDIT_CONFLICT`;
   - `edit_comment` (`PATCH /api/comments/{id}`): the API order. Pre-transaction: `EDIT_COMMENT_ROW_SQL` (404 + visibility, 403, `Limit::PostEdit`, window, `blocks::ensure_can_interact(actor, [owner, root author (replies), replyTo (replies)])`, mode `off` unless exempt, thread lock unless exempt, body rules). Transaction (`BEGIN IMMEDIATE`): the row again (404 / window 422 / lock 422) → `baseEditedAt` 409 → no-op → `UPDATE_COMMENT_SQL` → `mentions::restore_for_edit(Comment)` → commit. After it: `mentions::apply_edit` with the § 0.18 item and skip list, then `load_comment` with the caller's `Viewer`. `is_admin` is loaded at most once, through `exempt()`.
6. **`src/mentions.rs`** (F057):
   - `COMMENT_MENTION_IDS_SQL` and `COMMENT_MENTIONS_CLEAR_SQL` (ARCHITECTURE);
   - `restore_for_edit` handles `MentionItem::Comment` like the other two (remove the "comments can't be edited" early return and its doc sentence);
   - unit test: the comment arm returns the diff for (old, new) = ([mia, sam], [sam, kai]) against an in-memory database.
7. **`src/routes/reports.rs`** (F057):
   - `create_report` binds `target_text` = the comment's whole body for `comment`;
   - `REPORT_SELECT` gains the `tc` join and `tc.edited_at` in the `COALESCE` (ARCHITECTURE § F057, verbatim);
   - `Report.target_text`'s and `target_edited_at`'s docs name `comment` too.
8. **`src/models.rs`:** `Comment` gains `edited_at: Option<String>` and `can_edit: bool` (after `mentions`).
9. **`src/routes/mod.rs`:**
   - `.route("/posts/{id}/save", put(saved_posts::save_post).delete(saved_posts::unsave_post))`;
   - `.route("/users/me/saved-posts", get(saved_posts::list_saved_posts))`, next to `/users/me/history`;
   - `/comments/{id}` gains `.patch(comments::edit_comment)`.
10. **`backend/README.md`:** the `Limit::PostSave` row, the widened `Limit::PostEdit` row, a "Saved posts" note (private, 1,000 cap, cursor) and an "Editing comments" note (24 h, modes and locks, mention diff, report snapshot).
11. **Existing tests:**
    - add `"saved": false` (or `true` where the suite saved) where suites compare a whole `Post`;
    - add `"editedAt": null` and the right `"canEdit"` where suites compare a whole `Comment`;
    - `targetText` for comment reports where suites compare a whole `Report` (it was `null`; it is now the body);
    - `tests/f038.rs` and `tests/f053.rs` exact report plans gain the `tc` line;
    - every other plan test passes unchanged. Record any comment-list plan text that changes in the hand-off.
12. **`tests/f055.rs`**, **`tests/f057.rs`**, and the ignored **`tests/f055/cost.rs`** and **`tests/f057/cost.rs`** (§ 6).

**Acceptance:** from `backend/`, chained with `&&`:
1. `CARGO_INCREMENTAL=0 cargo test -j 2` (every suite);
2. `cargo clippy --all-targets -- -D warnings`;
3. `cargo fmt --check`;
4. `cargo test --release --test f055 -- --ignored --nocapture f055_cost`;
5. `cargo test --release --test f057 -- --ignored --nocapture f057_cost`.

Put the baseline and after tables of both cost tests in the hand-off. No new crates.

### frontend-dev (`packages/ui/**`, `apps/web/**`)
Start after F056 has merged (§ 0.0).
1. **Types** (`api/types.ts`, exported):
   - `Post.saved?: boolean` (doc: "F055. The viewer saved this post. Older servers omit it: no Save entry.");
   - `PostSaveResponse`, `SavedPost`, `SavedPostsPage`;
   - `Comment.editedAt?: string | null`, `Comment.canEdit?: boolean` (doc: "F057. Older servers omit them: no Edit, no label.");
   - `EditCommentRequest`.
2. **Client** (`api/client.ts`):
   - `savePost(id): Promise<PostSaveResponse>` → `PUT /api/posts/{id}/save`;
   - `unsavePost(id): Promise<PostSaveResponse>` → `DELETE /api/posts/{id}/save`;
   - `listSavedPosts(query: { cursor?: string | null; limit?: number } = {}, signal?): Promise<SavedPostsPage>` → `GET /api/users/me/saved-posts` (omit `cursor` when null or empty);
   - `editComment(id, req: EditCommentRequest): Promise<Comment>` → `PATCH /api/comments/{id}`.
   Ids are `encodeURIComponent`-ed.
3. **`savedPosts.ts`** (new, pure, ASCII-only):
   - `SAVED_POSTS_PATH = "/me/saved"`, `SAVED_POSTS_PER_PAGE = 20`;
   - `SAVE_POST_TEXT`, `UNSAVE_POST_TEXT`, `savePostLabel(saved, name)`;
   - the toast and error texts of § 0.8, and the page texts of § 0.9;
   - `isValidSavedPost(x)` (an object with `isValidPost(x.post)` and a string `savedAt`);
   - `SAVED_HELP_QUESTION`, `SAVED_HELP_ANSWER` (§ 0.12).
4. **`components/useSaveToggle.ts`** (new): § 0.8.
5. **`components/PostCard.tsx`:** the § 0.7 entry in the You group. Call `useSaveToggle(post, { onChange: onSavedChange })` in `PostCardView`. `PostCardProps` gains `onSavedChange?: (post: Post, saved: boolean) => void`.
6. **`pages/SavedPostsPage.tsx`** (new): § 0.9. **`WebGameApp.tsx`:** the `me/saved` route.
7. **`nav.ts`:** § 0.10 (`ACCOUNT_ITEMS`, `accountLinkCurrent`).
8. **`api/comments.ts`:**
   - `normalizeComment` keeps `editedAt` (a non-empty string, else `null`) and sets `canEdit: c.canEdit === true`;
   - `COMMENT_UPDATED_TOAST = "Comment updated"`.
9. **`components/CommentForm.tsx`:** the `shortcutAction` prop (§ 0.20).
10. **`components/CommentEditForm.tsx`** (new, exported): § 0.20.
11. **`components/CommentItem.tsx`:** the `Edit` entry, the editor swap, focus, `onUpdated` and the local copy, and `EditedLabel` (§ 0.21–0.23).
12. **`components/Comments.tsx`:** `onCommentUpdated` and the `itemProps` entry (§ 0.23).
13. **`pages/AdminPage.tsx`:** `comment` rows use `reportedText` and `<EditedAfterReport report={report} linkText="View in context" />` (§ 0.19).
14. **`posts.ts`:** the § 0.24 Help texts. **`pages/HelpPage.tsx`:** the § 0.12 entry.
15. **Styles** (`styles.css`): `.pf-saved-page__list` (the profile posts list's gap), `.pf-comment__edited` and `.pf-comment-edit` (top margin, like the reply form). Existing tokens and breakpoints only. No rules for `.pf-post__save` or `.pf-comment__edit` beyond the F056 menu-item rules.
16. **Exports** (`index.ts`):
    - `SavedPostsPage`, `CommentEditForm`, `useSaveToggle`;
    - everything in `savedPosts.ts`;
    - the new types and `COMMENT_UPDATED_TOAST`.
    The desktop tests gate on `"SavedPostsPage" in ui` and `"CommentEditForm" in ui`.
17. **README** (`packages/ui/README.md`): a "Saved posts" note and an "Editing comments" note.
18. **Tests** (§ 6). Don't weaken any F006/F017/F018/F020/F030/F046/F053/F056 assertion. The F056 menu-order tests gain `Save post` and the comment `Edit` in their places.

**Acceptance** (from the repo root, chained with `&&`): `npm test -w @webgame/ui && npm test -w @webgame/ui && npm run typecheck -w @webgame/ui && npm run build:ui && npm run build:web && npm test -w @webgame/desktop`.

### desktop-dev (`apps/desktop/**`)
Runs after frontend-dev (the tests need the built `@webgame/ui`).
1. **`src-tauri/src/menu.rs`:**
   - `"saved"` in `FORWARDED`, after `"history"`;
   - `("saved", "Sa&ved posts")` in the first `VIEW_GROUPS` group, after `("history", "Play h&istory")`. No accelerator;
   - the module doc lists `"saved"` (View → Saved posts, F055, `/me/saved`);
   - tests: the first-group id assertion becomes `["home", "browse", "search", "profile", "history", "saved"]`. Add a test `saved_is_forwarded_without_an_accelerator`, the F043 history test's shape (forwarded, no accelerator, directly after `history`). `view_mnemonics_are_unique` passes (`v` is unused in View).
2. **`src/nativeMenu.ts`:** `saved: "/me/saved"` in the id → path map, with a doc line.
3. **`README.md`:** the View line gains `Saved posts (`#/me/saved`, F055)` after Play history.
4. **`src/__tests__/f055.desktop.test.tsx`** (new; `describe.skipIf(!("SavedPostsPage" in ui))`), following `f043.desktop.test.tsx` (the real `App`, the hash router, `SERVER_STORAGE_KEY` = `http://192.168.1.5:8080`, mocked `fetch` and Tauri, signed in as `mia`):
   - **View → Saved posts** (the `app-menu` event `"saved"`) from `#/` sets `#/me/saved`, requests `GET http://192.168.1.5:8080/api/users/me/saved-posts?limit=20`, and shows the h1 `Saved posts` and the mocked post's text;
   - the account menu contains `Saved posts` → `#/me/saved`;
   - on `#/p/p1` (post by `kai`, `saved: false`): open `More actions for post by Kai`, choose `Save post by Kai` → `PUT http://192.168.1.5:8080/api/posts/p1/save`; the toast `Post saved` appears, and the menu reopened shows `Unsave post`.
5. **`src/__tests__/f057.desktop.test.tsx`** (new; `describe.skipIf(!("CommentEditForm" in ui))`), on `#/games/g1` with a mocked comment list where `c1` is by `mia`, has `canEdit: true` and `editedAt: null`:
   - open `More actions for comment by Mia` and choose `Edit your comment`: a textarea labelled `Comment text` holds the body and has focus;
   - change the text and press `Save`: `PATCH http://192.168.1.5:8080/api/comments/c1` with JSON `{ "body": "…", "baseEditedAt": null }`. The mocked response has `editedAt`, and the comment shows the new text and `Edited`. The toast `Comment updated` appears, and focus is on `#more-btn-c1`;
   - a 409 response shows `This comment was changed somewhere else. Close the editor and try again.` in the form's alert, and the editor stays open.
6. No capability changes.

**Acceptance:** `npm run build -w @webgame/desktop && npm test -w @webgame/desktop`, then `cd apps/desktop/src-tauri && cargo test && cargo clippy --all-targets -- -D warnings`.

### engine-dev
None. Not dispatched.

### Docs (project-manager, after the round)
- README "Features": the Social bullet gains "save posts to a private Saved posts page" and "edit comments for 24 hours".
- ROADMAP: F055 and F057 → shipped.

### Sequencing
- After F056 merges: backend-dev and frontend-dev run in parallel against API § F055/§ F057. The frontend mocks the endpoints and fields.
- desktop-dev runs after frontend-dev.

## 5. Edge cases and security
**F055**
- **Blocked authors:** § 0.5. The list shows placeholders for posts by people you blocked. Reveal, then `Unsave post`, works.
- **Deleted posts:** § 0.6 (cascade). A delete racing a list read is skipped, and `nextCursor` is unaffected.
- **Save racing a post delete:** the insert's `EXISTS` runs inside the transaction. A post deleted first → 404 `Post not found`, and nothing is written. A save committed first is then cascaded.
- **Two tabs:** both toggles are idempotent. The server state is whatever was sent last. Each card shows its own last response until reload.
- **The same post twice on one page** (for example the profile's pinned card and its list entry): each card has its own toggle state. The other card catches up on reload. Accepted.
- **Cap racing:** exists, count and insert run in one `BEGIN IMMEDIATE` transaction, so two saves can't pass 1,000.
- **Undo after unsave at the cap:** if another save filled the slot meanwhile, Undo gets 422, and the error toast shows the message.
- **Pagination with removals:** keyset cursor; nothing is skipped or repeated, and `Load more` dedupes by id (§ 0.9).
- **Rate limits:** `Limit::PostSave` bounds toggling. The list is unlimited but scoped to the caller and capped at 1,000 rows.
- **Enumeration:** `PUT` on an unknown id → 404, as hearts do (posts are public, so this reveals nothing). `DELETE` never reveals anything (always 200).
- **Older servers:** no `saved` → no menu entry. `/me/saved` against an older server gets 404 `No such API endpoint` → the page's `ErrorState`.
- **Signed out on `/me/saved`:** `RequireAuth` redirects to log in, with `next`.
- **Injection:** ids and the cursor are bound; the cursor is parsed as an integer before use.

**F057**
- **Deleted while editing:** 404 `Comment not found` from the in-transaction read. An edit never resurrects a comment.
- **The root deleted while a reply is being edited:** its replies cascade, and the edit gets 404.
- **Lock racing an edit:** the lock is re-read inside the transaction (§ 0.15). Mode changes race as create does (accepted).
- **Ownership transfer:** none exists; "exempt" is the current owner (F020).
- **Game unpublished after commenting:** an author who isn't the owner gets 404, like reads.
- **Bait-and-switch:** `Edited`, the 24-hour window, the lock rule, the report snapshot and the admin note bound it.
- **Mention spam through edits:** group dedupe (one `mention` per user and comment ever), `Limit::MentionNotify` and `Limit::PostEdit`.
- **Thread mute:** a muted thread suppresses added-mention notifications through `try_notify` (F018), as on create.
- **Unpublished game:** an owner editing their comment on their unpublished game writes no mention notifications (F046 § 0.6 step 3).
- **Two tabs:** 409 for the second save.
- **Window boundary:** decided by the server clock inside the transaction.
- **Legacy (pre-F006) servers:** no `canEdit` → no `Edit`.
- **Admins and owners:** 403 on someone else's comment. They delete.
- **Injection:** texts are bound and rendered as text nodes (`CommentBody`); comments still never linkify URLs.
- **Query plans:** every new statement names its index (`INDEXED BY`) or fixes join order (`CROSS JOIN`), and both plan tests run with statistics present.

## 6. Test expectations

### Backend: `tests/f055.rs` (plus unit tests in `routes/saved_posts.rs`)
- **Unit:** the cursor and limit parsing reuse (`""` → first page, `"0"`, `"-1"` and `"x"` → 400, `"51"` → 50) and the `nextCursor` rule (with exactly `limit` rows → `null`).
- **Save and unsave:**
  - `PUT` → 200 `{ "saved": true }`; a second `PUT` → 200 and no new row (the row count and id are unchanged);
  - `DELETE` → 200 `{ "saved": false }`; `DELETE` again, and `DELETE` on an unknown id → 200;
  - anonymous → 401 on both; `PUT` on an unknown id → 404 `Post not found`;
  - your own post → 200; a post by a user you blocked → 200; a post by a user who blocked you → 200;
  - the cap: insert 1,000 rows for `mia`; a new `PUT` → 422 `You can save at most 1000 posts`; a `PUT` of an already-saved post → 200;
  - rate limit (`ManualClock`): the 121st toggle in 10 minutes → 429 with `Retry-After`; `Limit::Heart` and `Limit::Save` aren't spent (a heart and a cloud save still work).
- **`Post.saved`:**
  - `true` for the saver on `GET /api/posts/{id}`, the profile list, the pinned post, the game and collection lists, the feed `postCreated` item and the edit/lock/pin responses;
  - `false` for everyone else and when anonymous.
- **List:**
  - order newest save first; unsave and re-save → the post moves to the top;
  - `limit=2` paging: three pages, the right `nextCursor` values, and `null` at the end;
  - deleting a post removes it from the list; deleting its author removes it; deleting the saver removes the rows;
  - another user's saves never appear;
  - a post whose attachment game was unpublished is listed, with `attachment.game: null`;
  - items carry `savedAt`, and `post.saved: true`.
- **Plan test `f055_query_plans_with_statistics`**, following `f053`:
  - **Data:** 5,000 users, 20,000 posts, 60,000 saves (`mia` with 1,000; the rest spread over 2,000 users).
  - **Setup:** `analyze_full`, with connections opened before and after `ANALYZE`, and real binds.
  - **Assertions:**
    - `SAVE_EXISTS_SQL`: `COVERING INDEX sqlite_autoindex_post_saves_1 (user_id=? AND post_id=?)`;
    - `SAVE_COUNT_SQL`: `COVERING INDEX idx_post_saves_user_id (user_id=?)`;
    - `SAVE_INSERT_SQL`: the `EXISTS` probe by `sqlite_autoindex_posts_1 (id=?)`;
    - `UNSAVE_SQL`: `sqlite_autoindex_post_saves_1 (user_id=? AND post_id=?)`;
    - `MY_SAVES_SQL`: `json_each` outer, then `s` by `sqlite_autoindex_post_saves_1 (user_id=? AND post_id=?)`;
    - `SAVED_PAGE_SQL`: `idx_post_saves_user_id (user_id=? AND rowid<?)` (or `id<?`), with **no** `TEMP B-TREE`;
    - `saved_posts_batch_sql()`: `p` by `sqlite_autoindex_posts_1 (id=?)`;
    - the cascade statement `DELETE FROM post_saves WHERE post_id = ?1`: `idx_post_saves_post (post_id=?)`;
    - `user_posts_page_sql()` and the feed's post batch keep their plans.
  - **Every statement:** no `SCAN` of `post_saves` or `posts`.
- **Cost test `f055_cost`** (`#[ignore]`, `tests/f055/cost.rs`):
  - **Scale:** the `f053_cost` scale (300,000 posts), plus 200,000 saves: `mia` has 1,000, and 2,000 users have 99 each.
  - **Method:** the F049 § 0.12 method (release; the first run reported separately; median and mean of the next 20; `F055_BASELINE=1` prints without asserting and skips the F055 rows, run first on unchanged code). Both tables go in the hand-off.
  - **Budgets (median, absolute, each at least 3× the expected cost):**

    | Request | Budget |
    |---|---|
    | `PUT /api/posts/{id}/save` (a new save, removed again between runs outside the timing; the user has 998) | **≤ 5 ms** |
    | `PUT /api/posts/{id}/save` (already saved) | **≤ 3 ms** |
    | `DELETE /api/posts/{id}/save` | **≤ 3 ms** |
    | `GET /api/users/me/saved-posts` (first page, 1,000 saves) | **≤ 15 ms** |
    | `GET /api/users/me/saved-posts?cursor=…` (980 rows deep) | **≤ 15 ms** |
    | `GET /api/users/me/saved-posts?limit=50` | **≤ 25 ms** |
    | `GET /api/users/{u}/posts?perPage=20` (signed in) | **≤ 10 ms** |
    | `GET /api/posts/{id}` (signed in) | **≤ 5 ms** |
    | `GET /api/feed?limit=50` | **≤ 60 ms** (the F053 budget) |

    Every request also stays under the existing 1 s guard. **If a baseline median is already above half its budget, report it in the hand-off and propose a number.** Never pass by raising a budget silently, and never use a ratio of the baseline.

### Backend: `tests/f057.rs` (plus the `mentions.rs` unit test)
- **Unit:** `can_edit` for comments: the window at 23 h 59 m and 24 h 00 m 01 s; mode `off`, non-exempt → false; owner → true; locked thread for a reply and for the root → false; admin author → true.
- **Edits:**
  - 200: the body changes and `editedAt` is set; `createdAt`, `hearts`, `pinned`, `locked`, `parentId` and `replyTo` are unchanged; the game's comment list, `GET /api/comments/{id}` and `GET /api/comments/{id}/replies` show the new body;
  - a no-op (only surrounding spaces differ) → 200, `editedAt` still `null`;
  - `""` or whitespace → 422 `Comment must be 1-2000 characters`; 2,001 code points → the same; 2,000 → 200;
  - anonymous → 401; another user → 403; the game owner on someone's comment → 403; an admin → 403; an unknown id → 404 `Comment not found`; a comment on an unpublished game by a non-owner author → 404;
  - 24 h + 1 s → 422 `Comments can be edited for 24 hours after posting`; 23 h 59 m → 200;
  - `baseEditedAt` stale → 409 with the exact message; absent on an edited comment → 409;
  - `Limit::PostEdit` is shared: 20 post edits, then the 11th comment edit → 429; `Limit::Comment` isn't spent;
  - **modes:** `repliesOnly` → a top-level edit is 200; `off` → 422 `Comments are turned off for this game` for a non-exempt author, 200 for the owner editing their own comment; `canEdit` is false/true to match;
  - **slow mode:** with a 3600 s slow mode, an edit right after posting → 200, and `comment_post_times` is unchanged (the next post still waits as before);
  - **pins:** editing a pinned comment → 200, still pinned, and no new `pinned` notification;
  - **locks:** a locked thread → the root's author and a reply's author get 422 `This thread is locked`; the owner editing their own reply → 200; lock after the pre-check (lock between two requests) → the in-transaction 422;
  - **blocks:** a block either way with the game's owner, the root's author or the `replyTo` user → 403 `You can't interact with this user`; with an unrelated mentioned user → 200;
  - **`canEdit`** on every comment response: list, pinned, previews, replies page, context and create.
- **Mentions:**
  - `Hi @mia` → `Hi @mia and @sam`: Sam gets one `mention` (`mentionIn: "comment"`, the thread's ids), Mia nothing new;
  - removed before read → Mia's unread one is withdrawn; restored when `@mia` comes back; read → untouched; toggling 5 times → one notification;
  - a top-level edit adding the game's owner, and a reply edit adding the root's author or the `replyTo` user → no `mention`;
  - a muted thread, the `mentions` setting off, or a block → nothing written; an unpublished game → nothing written;
  - an empty `Limit::MentionNotify` → 200, nobody notified.
- **Reports:**
  - a comment report stores `targetText` = the whole body (300 code points, not truncated) while `targetPreview` is 140;
  - `targetEditedAt` is `null`, then set after an edit, then `null` after the comment is deleted;
  - post and reply reports are unchanged.
- **Plan test `f057_query_plans_with_statistics`:**
  - **Data:** 5,000 users, 2,000 games (100 with mode `off`), 80,000 comments (30,000 replies, 10,000 edited, 300 locked roots, 100 pinned), 30,000 `comment_mentions`, 3,000 reports (1,000 on comments).
  - **Setup:** `analyze_full`, with connections before and after `ANALYZE`, and real binds.
  - **Assertions:**
    - `EDIT_COMMENT_ROW_SQL`: `c` by `sqlite_autoindex_comments_1 (id=?)`, then `g` by `sqlite_autoindex_games_1 (id=?)`, then `rt` by `sqlite_autoindex_comments_1 (id=?)`;
    - `UPDATE_COMMENT_SQL`: `sqlite_autoindex_comments_1 (id=?)`;
    - `COMMENT_MENTION_IDS_SQL` and `COMMENT_MENTIONS_CLEAR_SQL`: `sqlite_autoindex_comment_mentions_1 (comment_id=?)`;
    - `comments_page_sql(New)`, `comments_page_sql(Top)` (still `idx_comments_game_hearts`, no `TEMP B-TREE`, the review 6 rule), `pinned_comment_sql()`, `replies_page_sql()` and `comment_by_id_sql()`: their pre-F057 plans plus one `SEARCH pr USING INDEX sqlite_autoindex_comments_1 (id=?)` under a correlated scalar subquery; no new `SCAN` or `TEMP B-TREE`. Record before and after in the hand-off;
    - `report_by_id_sql()` and `admin_reports_page_sql()`: the F053 plans plus `SEARCH tc USING INDEX sqlite_autoindex_comments_1 (id=?)`.
  - **Every statement:** no `SCAN` of `comments`, `comment_mentions`, `games`, `notifications` or `reports`.
- **Cost test `f057_cost`** (`#[ignore]`, `tests/f057/cost.rs`):
  - **Scale:** the `f053_cost` scale (including the F049 comment scale), plus 50,000 edited comments, a 200-reply locked thread on the busiest game, and 10,000 comment reports.
  - **Method:** as `f055_cost`, with `F057_BASELINE=1`.
  - **Budgets (median, absolute):**

    | Request | Budget |
    |---|---|
    | `PATCH /api/comments/{id}` (body change, alternating between two texts so every run changes it; 2 mentions added, 1 removed with an unread notification; `baseEditedAt` from the previous response) | **≤ 10 ms** |
    | `PATCH /api/comments/{id}` (no-op) | **≤ 3 ms** |
    | `PATCH /api/comments/{id}` (a reply in the 200-reply thread, owner) | **≤ 10 ms** |
    | `GET /api/games/{id}/comments?perPage=20` (busiest game, signed in) | **≤ 15 ms** |
    | `GET /api/games/{id}/comments?perPage=20&sort=top` (signed in) | **≤ 15 ms** |
    | `GET /api/comments/{id}/replies?perPage=50` (the 200-reply thread) | **≤ 15 ms** |
    | `GET /api/comments/{id}` (a reply) | **≤ 5 ms** |
    | `GET /api/admin/reports?status=open&perPage=24` | **≤ 15 ms** |

    The same rules as `f055_cost`: under 1 s, report any baseline above half its budget, no ratio budgets.

### Frontend (vitest, `packages/ui/src/__tests__/`)
- **`savedPosts.test.ts`:** `savePostLabel`, `isValidSavedPost`, the texts.
- **`useSaveToggle.test.tsx`:**
  - optimistic flip, then confirm; revert and error toast on failure; newest response wins;
  - the toasts, actions and labels; `View saved posts` navigates and is absent on `/me/saved`;
  - `onChange` is called after confirmation;
  - Undo after unmount calls `savePost`, then `onChange(post, true)`, and sets no state.
- **`PostCard.f055.test.tsx`:**
  - `Save post` only when signed in and `saved` is a boolean;
  - the You order is `Edit`, `Save post`, `Mute post`, `Pin to profile` (each when its rule holds);
  - choosing it sends `PUT`, shows `Post saved`, leaves focus on `⋯`, and reads `Unsave post by Kai` on the next open;
  - class `pf-post__save`, and no `aria-pressed`/`aria-checked`.
- **`SavedPostsPage.test.tsx`:**
  - the first request (`limit=20`, no cursor); the header texts; skeletons with `Loading saved posts`; error with `Try again`; the empty state's texts and link; unreadable;
  - `Load more` sends `cursor`, appends, dedupes, and hides at `nextCursor: null`; the `LoadMoreStatus` failure shows `Retry`;
  - unsave from a card's menu removes it after the response, with focus on the next card's `⋯`, else the previous one's, else the h1;
  - Undo puts it back in place, with focus on its `⋯`;
  - a blocked author's post shows the placeholder;
  - `Delete` on your own saved post removes the card.
- **`nav.f055.test.ts`:** `ACCOUNT_ITEMS` order (`Saved posts` after `Play history`); `accountLinkCurrent("saved", "/me/saved")`.
- **`CommentForm.test.tsx`:** `shortcutAction` changes the hint; the default is unchanged.
- **`CommentEditForm.test.tsx`:**
  - prefilled text, label and form name; focus with the caret at the end;
  - no-op closes without a request; the request body (`body` trimmed, `baseEditedAt`);
  - success calls `onSaved` and toasts `Comment updated`; 409/422/429 messages in the Alert, text kept, focus in the textarea;
  - Ctrl/Cmd+Enter saves; Escape cancels, but not while the mention list is open; Cancel is ignored while busy; the hint says `to save`.
- **`CommentItem.f057.test.tsx`:**
  - `Edit` is first in the You group (before `Mute thread`), with `aria-label="Edit your comment"` and class `pf-comment__edit`, only with `canEdit: true` and not `legacy`;
  - opening hides the body and the row; Save shows the new body and `Edited` (label markup per F053), and focus returns to `more-btn-{id}`; with `canEdit: false` in the response, focus goes to the article;
  - Escape returns focus to `⋯`; replies get the same.
- **`Comments.f057.test.tsx`:** an edited reply and an edited root are patched in place (body, mentions, `editedAt`), with order and counts unchanged; a later heart change keeps the edited body.
- **`AdminPage.f057.test.tsx`:** a comment report quotes `targetText` (longer than the preview); falls back to `targetPreview`; shows the note with `View in context` only when `targetEditedAt` is later than `createdAt`.
- **`HelpPage.test.tsx`:** the § 0.12 and § 0.24 texts verbatim and in place. **`ApiClient.f055.test.ts`** and **`ApiClient.f057.test.ts`:** method, path, encoding, query and body.
- **Updated, not weakened:** the F056 `PostCard`/`CommentItem` menu-order tests gain the new entries; the F053 Help test follows the new question and answer.

### Desktop
As listed in § 4 desktop-dev: `menu.rs` unit tests, `f055.desktop.test.tsx` and `f057.desktop.test.tsx`.

### Manual end to end
1. As Mia, on the feed, open a post's `⋯` and choose `Save post`. The toast `Post saved` has `View saved posts`, which opens `/me/saved` with the post. Reopen the menu: it reads `Unsave post`.
2. Save four more posts, including Mia's own and one by Kai. Saved posts lists five, newest first. Block Kai: his post shows `Hidden: you blocked @kai.`; `Show post`, then `Unsave post`, works.
3. On `/me/saved`, unsave the second post. It disappears, and focus is on the next card's `⋯`. `Undo` puts it back.
4. As Sam, delete one of the posts Mia saved. Reload `/me/saved` as Mia: it is gone.
5. At 375 px, open Saved posts from the menu sheet's You group. The cards fit, `Load more` works with 25 saved posts, and focus lands on the first new card.
6. As Mia, comment `Grat game @sma` on Kai's game. Open `⋯` → `Edit`, change it to `Great game @sam`, and press Ctrl+Enter. It shows `Edited`; Sam gets `Mia mentioned you in a comment`; focus is on `⋯`. Edit again to remove `@sam` before Sam reads it: his notification disappears.
7. As Kai (owner), lock that thread. As Mia, `Edit` is gone after reload, and a stale editor gets `This thread is locked`. Kai can still edit his own reply in it.
8. As Kai, set comments to `Replies only`: Mia can still edit her top-level comment. Set `Off`: her `Edit` disappears.
9. As Sam, report Mia's comment. As Mia, edit it. As an admin, the row quotes the reported text and shows the "Edited after it was reported" note with `View in context`.
10. Open the comment editor in two tabs and save in both: the second shows the 409 message.
11. On desktop: View → Saved posts opens the page against the LAN server; steps 1 and 6 work in the shell.

## Implementation notes (as shipped, 2026-12-22)

- **Backend:** `0038_f055_f057.sql` (verbatim), `routes/saved_posts.rs`, `Post.saved` via `MY_SAVES_SQL`, `Limit::PostSave` (120 / 10 min), `PATCH /api/comments/{id}` with `canEdit`/`editedAt`, the comment arm of `mentions::restore_for_edit`, comment `target_text` and the `tc` join. `tests/f055.rs` (9) and `tests/f057.rs` (17, incl. the report page order test), plan tests and ignored `f055_cost` / `f057_cost`.
- **Extra: admin reports page** (migration `0039_reports_page_order.sql`): two statement forms on new ascending indexes; no temp B-tree in the page subquery. 14.1 -> 1.35 ms (f057 scale), 9.6 -> 1.24 ms (f053 scale). See ARCHITECTURE "Reports page indexes".
- **Frontend:** `savedPosts.ts`, `useSaveToggle`, `SavedPostsPage` (`/me/saved`, behind `RequireAuth`), `CommentEditForm` on `CommentForm` (`shortcutAction` prop), menu entries in PostCard and CommentItem, AdminPage comment report text, Help, nav `ACCOUNT_ITEMS`. 12 new test files (UI 2683).
- **Desktop:** View -> `Sa&ved posts` (`menu.rs`, `nativeMenu.ts`), `f055.desktop.test.tsx`, `f057.desktop.test.tsx` (232 desktop, 55 Rust tests).

**Departures**
1. `edit_comment` decides the owner/admin exemption before the transaction (at most one `is_admin` lookup; keeps the single-connection test pool out of the transaction).
2. `PUT /save` is charged after the 404 lookup (like hearts); `DELETE /save` before (it never 404s).
3. A comment edit that removes a mention withdraws it if unread, including one that is unread only because the thread was muted (the F053 rule).
4. Saved posts page: Load more is hidden while a Load more error shows (Retry replaces it); a card restored by Undo gets `savedAt` = now on the client; the page waits for auth before its first request.
5. `CommentEditForm` wraps `CommentForm` in `div.pf-comment-edit-wrap` to reach the textarea (CommentForm has no ref prop).
6. The `Comments.f057` list-patch tests remount items through a pin so only the patched list can show the new text (mutation-checked: both fail with the patch removed).

**Measured** (release, medians, ms): save 0.60, re-save 0.16, unsave 0.25, saved page 0.62 (1,000 saves, also 980 deep), limit 50 1.04; PATCH comment 1.72, no-op 0.52, owner reply in a locked 200-reply thread 0.82; game comments 2.07; admin reports 1.35. Feed 45.8 against 60 is the one row over half its budget (pre-existing).
