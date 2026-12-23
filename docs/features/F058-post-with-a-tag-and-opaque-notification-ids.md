# F058 + F062: Post with a tag, and opaque notification ids

Status: **shipped** (`bc39e71`, 2026-12-23; specced against main `797e78a`). Size: **M** (two S items in one round: backend, frontend, desktop verification). Engine: none.

Two small items that share no files:
- **F058 (Part A, frontend only):** a tag page's Posts section gets a `Post with #{tag}` link in its head (signed in, tags that can be #tags only). It opens your own Posts section with the composer already holding `#{tag} ` and the caret after it, through a new `?tag=` parameter. There is no backend change.
- **F062 (Part B, the ROADMAP follow-up "opaque notification ids"):** `Notification.id` stops being the global AUTOINCREMENT rowid. Each notification gets a random 24-character public id, which the API returns as `id`. The list cursor and the mark-read request use it. The response shape is the same (`id: string`), so clients built before this round keep working. Ids and cursors from the old decimal form are still accepted during a transition.

Size breakdown:
- **backend (Part B only):**
  - migration `0044_f062.sql`: one column, a backfill, one unique index, a backstop trigger, and the page index rebuilt under the same name;
  - `src/notifications.rs`: inserts, the page statement and cursor, mark-read, prune;
  - `src/routes/notifications.rs`: id parsing;
  - `src/cursor.rs`: doc comment only;
  - tests: `tests/f062.rs` (new) with a plan test, the ignored `tests/f062/cost.rs` (new), and existing suites updated where they assumed decimal ids.
- **frontend:**
  - Part A: `posts.ts` (`TAG_PARAM`, `parseTagParam`, `postWithTagPath`, `prefillTag`), `hashtags.ts` (exports `asciiLower`), `tags.ts` (texts), `TagPosts.tsx` (the head link), `PostComposer.tsx` (`initialTag`), `ProfileSections.tsx` (passes the parameter), the Help answer, and styles (this also closes DESIGN gap G15);
  - Part B: the `Notification.id` doc comment and regression tests only. No behaviour change.
- **desktop:** one verification test covering both parts. No source changes.

Contracts:
- `docs/API.md` § F058 additions and § F062 additions;
- `docs/ARCHITECTURE.md` § F058 + F062 additions;
- `docs/GAME_FORMAT.md`: none.

Depends on: F030 (`?attach=`, the composer), F038/F039 (drafts), F051 (`?screenshot=`, the pattern this copies), F054 (the grammar, `TagPosts`), F007/F018 (notifications), review 18 + F054 (`src/cursor.rs`, the notification keyset). All shipped.

**Migration: `0044_f062.sql`.** `0041` is F060's (not merged yet), `0042` F054's and `0043` F047's. The next free number becomes `0045`.

**Why this round:** the standing direction is posts, pages and UI. F054 made tag pages list posts, but joining a tag's conversation still means remembering the tag, finding your profile and typing it. F058 makes that one click from where people browse. F062 closes the last global-sequence leak that review 18 found in the API: a user can read site-wide notification volume from the gaps between their own notification ids. Both are S, and **neither touches F060's areas** (`routes/games.rs`, `src/net/`, the player, examples). Part B only imports `limit_user` and `fetch_visible_game` from `routes/games.rs`, as today, and doesn't change them.

**Not folded in:**
- **Free text in the URL** (`?text=`, the original pitch). See § 0.1.
- **Opaque feed item ids.** `FeedItem.id` and the feed cursor are the global `activity` rowid, the same class of leak. It's a separate API and its own keyset, so it's proposed as a follow-up (ROADMAP F063).
- **Removing the legacy decimal forms.** They stay accepted this round (§ 0.9). Removing them is a parser-only change for a later cleanup round.
- **F059** (follow tags, M) is the next round.

## 0. Decisions (read first)
Tests assert the texts, orders, ids and attributes below verbatim. `✎` is U+270E. Texts use the ASCII apostrophe `'`. Changed and new UI files stay ASCII-only where they already are (`TagPosts.tsx`, `hashtags.ts`, `posts.ts`, `PostComposer.tsx`): build any other character with `String.fromCodePoint`. "A" is the signed-in viewer.

## Part A: F058 post with a tag

### 0.1 `?tag=`, not `?text=` (changed from the pitch)
- The pitch proposed `?text=`, any text. That lets a crafted link put words into someone's composer, which they might then post without reading. Asking for only a tag keeps the feature and removes that risk: a link can prefill nothing but one valid #tag.
- **`TAG_PARAM = "tag"`**. `parseTagParam(v)` returns the tag when `v` is a string and `isHashtag(asciiLower(v))` holds, else `null`. `asciiLower` lowercases `A`–`Z` only, so `Puzzle` gives `puzzle`. `#puzzle`, `tower defense`, `1`, `x`, an empty value and anything with non-ASCII letters give `null`. The parser is the F054 one, so the prefilled tag always links and is always listed on its tag page.
- `postWithTagPath(username, tag)` = `/u/{encodeURIComponent(username)}/posts?tag={encodeURIComponent(tag)}`.

### 0.2 The link on the tag page (`components/TagPosts.tsx`)
- **Who sees it:** signed-in viewers, on tag pages whose tag is a valid #tag. `TagPosts` already renders nothing for other tags. Signed-out visitors see no link, as with `Post about this`.
- **When:** in every state where the section shows: loaded with posts, loaded and empty, and the first-page error state. It isn't shown while the first page loads, because the section itself is hidden then. It isn't shown on a 404 from an older server either, because the section stays hidden.
- **Markup:** the heading moves into a head row, which is a direct child of the section, so the 720 px post-list cap (DESIGN § 4.4) also applies to the head:
  ```html
  <div class="pf-shelf__head pf-tag-posts__head">
    <h2 id="pf-tag-posts-title" class="pf-section-title" tabindex="-1">Posts with #puzzle</h2>
    <a class="pf-btn pf-btn--ghost pf-btn--sm pf-tag-posts__compose" href="/u/mia/posts?tag=puzzle">
      <span aria-hidden="true">✎</span> Post with #puzzle
    </a>
  </div>
  ```
  The link is a router `Link`. Its accessible name is **`Post with #{tag}`**. Every existing id, class and `aria-labelledby` on the section and heading stays as it is.
- **Not a per-item action:** this is a section-level link, like `See all →` on shelves. The F056 rule (per-item actions go in the `⋯` menu) doesn't apply, and no post, reply or comment row changes.
- **Empty text:**
  - signed in: **`No posts with #{tag} yet.`** The head link is the invitation, so the empty text doesn't repeat it;
  - signed out: unchanged (`No posts with #{tag} yet. Add #{tag} to a post to show it here.`).

### 0.3 The composer prefill (`components/PostComposer.tsx`, `initialTag`)
- **Prop:** `initialTag?: string | null`, already validated by `parseTagParam`. `ProfilePostsTab` passes it only on your own profile. On someone else's profile, or when signed out, the parameter is ignored.
- **Timing:** once the signed-in user is known, after the draft has been restored. Declare the effect after the draft-restore effect, with the dependencies `[userId, initialTag]`. It runs once per tag value, with a ref guard like `shotHandled`.
- **What it does:**
  1. Compute `prefillTag(latest.current.text, tag)` (§ 0.4). When the result isn't `null`, set the text to `result.text` (and `latest.current`).
  2. Focus the textarea and put the caret at `result.caret`, or at the end of the text when the result is `null`. Scroll the form into view with `scrollBehavior()` (the `?attach=` rule).
  3. Remove `tag` from the URL, replacing the history entry, so a reload or Back doesn't add it again.
- **Drafts:** the prefill doesn't save a draft by itself. The draft is written on the next edit, through the normal change path, so a visit without typing leaves no draft of `#puzzle `. A restored draft keeps its `Draft restored.` line.
- **With `?attach=` and `?screenshot=`:** the three parameters are independent, and each is applied by its own rule in the same visit.
- **Focus and F048:** the textarea must end up focused after the route change, as `?screenshot=` does. If Layout's route focus would take focus to the `h1` after the effect, `ProfilePostsTab` calls `useRouteFocusOptOut(true)` while a valid `?tag=` is present on your own profile. A `WebGameApp`-level test covers this (§ 6).

### 0.4 `prefillTag(body, tag)` (`posts.ts`, pure)
It returns `{ text, caret }` (UTF-16 caret), or `null` for "leave the body as it is":
1. `body === ""` → `{ text: "#" + tag + " ", caret: tag.length + 2 }`.
2. The body already uses the tag: some token from `findHashtagTokens(body)` has `asciiLower(name) === tag`. This checks every distinct tag, with no cap of 5. → `null`.
3. The body already has 5 or more distinct tags (`distinctHashtagCount(body) >= HASHTAGS_MAX`) → `null`, because a sixth tag wouldn't link.
4. Otherwise, append: `sep` is `""` when the body ends with U+0020 or U+000A, else `" "`. `text = body + sep + "#" + tag + " "`. If `postLength(text) > POST_BODY_MAX` (500), return `null`. Otherwise return `{ text, caret: text.length }`.

The appended `#` always follows a space or a newline (rule 2) and the start of a new word (rule 5), so the tag always parses. This is "never over typed text" from the pitch: a draft is never replaced, only extended, and is left as it is when it can't take the tag.

### 0.5 Help (`pages/HelpPage.tsx`, topic `posts`)
`HASHTAG_HELP_ANSWER` gains one sentence at the end: **`On a tag's page, Post with #tag opens your composer with the tag already typed.`**

### 0.6 Styles (`styles.css`)
- `.pf-tag-posts__head` (inside `.pf-tag-posts`): `align-items: center`. Inside it the heading has `margin: 0`, and the head row keeps the section title's bottom spacing (`margin-bottom: var(--pf-space-3)`).
- `.pf-tag-posts__compose`: no new look. It's the ghost `--sm` button and stays on one line (`white-space: nowrap`). On narrow screens the row wraps the link under the heading. Under 640 px its hit area reaches 44 px (DESIGN § 5.5, the `::after` technique).
- **Closes G15:** delete the `.pf-tag-collections …[aria-disabled="true"]` and `.pf-tag-posts …[aria-disabled="true"]` overrides (`opacity: 0.7; cursor: progress`, two blocks of about 4 lines each, right before and inside the F054 block). The base `.5` / `not-allowed` rule then applies (DESIGN § 4.1).
- Existing tokens only.

## Part B: F062 opaque notification ids

### 0.7 What changes for clients
- **Shape:** none. `Notification.id` is still a `string`. Clients have always been told to treat it as opaque, and every shipped client does: the web client and the desktop app (the same `@webgame/ui`) use it only as a React key, a dedupe key in `mergeNotifications`, a `data-notif-id` attribute, a DOM id suffix (`pf-notif-text-{id}`) and a value sent back in `POST /api/notifications/read`. `isKnownNotification` checks only `typeof id === "string"`.
- **Format:** 24 lowercase hex characters (`[0-9a-f]{24}`, 96 random bits), for example `"3f9a0c1e5b7d24680ace1357"`. It's valid in a DOM id and in a quoted attribute selector. It is assigned when the row is created and **stable for the notification's life**. Coalescing (a new event joining an unread group) keeps it, as the rowid was kept before.
- **Order:** unchanged in practice: `updatedAt desc`, then `id desc`, where `id` is now the public id compared as a string. Only rows that share the same millisecond `updatedAt` order differently than before. That tie order was never visible as anything but a tie-break.
- **What disappears:** the id no longer tells a user anything about other users' notifications. The cursor carries `(updatedAt, public id)` of the caller's own last row (review 18 already moved it to the shared encoder).

### 0.8 Storage
- New column `notifications.public_id TEXT`, unique (`idx_notifications_public_id`). Both production writers set it in their `INSERT`s with `lower(hex(randomblob(12)))`: `insert_sql()` in `try_notify`, and the `gamePublished` fan-out in `fan_out_chunk`. Upserts (`ON CONFLICT … DO UPDATE SET updated_at`) don't touch it.
- **Backstop trigger** `notifications_public_id_ai` (`AFTER INSERT … WHEN NEW.public_id IS NULL`) fills it for any other writer, such as test fixtures, `seed.rs` or future code. It does nothing on the production paths.
- **Backfill:** the migration gives every existing row a random public id. That's one table rewrite. At 1,000,000 rows it should take a few seconds (measured in § 6).
- **The page index keeps its name** and changes its last column: `idx_notifications_recipient_updated (recipient_id, updated_at DESC, public_id DESC)`. Every `INDEXED BY idx_notifications_recipient_updated` stays valid, including `blocks::PURGE_EVENTS_SQL` (still a covering `(recipient_id=?)` search: it needs only `recipient_id` and the rowid).
- **Internals keep the rowid.** `notification_events.notification_id`, the dedupe, retraction, pruning batches and the per-page detail queries still use `notifications.id`. Only the API and the keyset use `public_id`.
- **Collisions:** 96 random bits. The unique index turns a collision into a failed insert, which is logged and best effort, as every notification write already is. The fan-out chunk is retried. Neither will happen in practice.

### 0.9 Legacy decimal forms (transition)
Some sessions span the deploy: a tab with a page loaded before it, or the desktop app left open. So the server still accepts the old forms this round:
- **Mark read:** an `ids` entry that is a canonical positive decimal (1–19 digits, no leading zero, at most `i64::MAX`) is matched against the old `notifications.id`, filtered by the caller as always. It can only ever mark the caller's own rows.
- **Cursor:** a cursor whose key is a canonical positive decimal is accepted. It continues strictly before its `updatedAt` stamp, binding the public-id half to `""`. Rows sharing that exact millisecond stamp may be skipped once. There's no lookup, so no oracle.
- Everything else is rejected, as below. New responses never contain the decimal form.
- A later cleanup round removes both legacy branches (ROADMAP note on F062).

### 0.10 Validation messages
- `GET /api/notifications?cursor=`: unchanged, 400 `bad_request` `Invalid cursor` for anything `cursor::decode` rejects, or whose key is neither 24 lowercase hex characters nor a canonical positive decimal.
- `POST /api/notifications/read` `ids`: the 422s are unchanged (not an array of strings, empty, more than 100). An entry that is neither form → **400 `bad_request` `Each id must be a notification id`**. This replaces `Each id must be a positive integer`. Ids that don't exist or aren't the caller's are still ignored silently.

### 0.11 Prune
The per-recipient cap ranks by the list order: `ORDER BY updated_at DESC, public_id DESC`. The delete boundary becomes `updated_at < ?2 OR (updated_at = ?2 AND public_id <= ?3)`, so the 200 a user keeps are the 200 they see first. `delete_ids` takes the boundary's third bind as a string. The age and read-retention prunes are unchanged.

## 1. Goal and user stories
**Goal:** joining a tag's conversation takes one click, and notification ids stop leaking platform volume, with no client-visible break.

- As a player browsing `#puzzle`, I press `Post with #puzzle` and land in my composer with `#puzzle ` already typed and the caret ready, so I just write.
- As a player with a half-written draft, the tag is added to the end of my draft instead of replacing it.
- As a player on an empty tag page, I see that nobody has posted yet and a clear way to be first.
- As a privacy-minded user, my notification ids no longer reveal how many notifications the whole site sends.
- As a desktop user who leaves the app open over a server update, my notifications keep working: Load more continues and clicking an item still marks it read.

## 2. UX notes
- Existing visual language only: `pf-shelf__head`, `pf-btn--ghost pf-btn--sm`, the `✎` glyph of `Post about this` (decorative, `aria-hidden`), `pf-section-title`.
- The link sits on the right of the Posts heading, the place of `See all →` on shelves. It wraps under the heading on narrow screens.
- On arrival, the composer behaves like `Post about this` (`?attach=`): the textarea is focused and the form scrolled into view. The difference is that the text is typed for you.
- There is no confirmation, toast or announcement. The focused textarea with its value is the feedback, and screen readers read the value on focus.
- Part B has no UX change.

## 3. Contract changes (summary; normative text lives in docs/)
- **API.md § F058 additions:** the `?tag=` web route parameter, the tag page link and the empty text. No endpoint changes.
- **API.md § F062 additions:** the `Notification.id` format and stability, the order's tie-break, the `ids` validation message, and the legacy forms.
- **ARCHITECTURE.md § F058 + F062 additions:** migration `0044_f062.sql` (verbatim), the changed statements (verbatim), the plan and cost tests, UI modules, ownership.

## 4. Per-area tasks

### backend-dev (`backend/**`)
1. **Migration** `migrations/0044_f062.sql`: copy ARCHITECTURE § F058 + F062 "Migration" verbatim. Never edit `0001`–`0043`. `0041_f060.sql` may still be absent when you start: use `0044` anyway, because sqlx applies by version order and gaps are fine.
2. **`src/notifications.rs`:**
   - `insert_sql()` and the `fan_out_chunk` insert add `public_id` with `lower(hex(randomblob(12)))` (ARCHITECTURE, verbatim). Upserts don't set it.
   - `pub const PUBLIC_ID_LEN: usize = 24`. `pub fn is_public_id(s: &str) -> bool` checks exactly 24 bytes of `[0-9a-f]`. `pub fn parse_legacy_id(s) -> Option<i64>` is the existing `parse_positive_id` plus the canonical check (`id.to_string() == s`). Keep `parse_positive_id` only if something else still uses it.
   - `pub enum NotificationRef { Public(String), Legacy(i64) }` and `pub fn parse_notification_ref(s) -> Option<NotificationRef>`, used by the cursor and by mark-read.
   - `Cursor { updated_at: String, key: NotificationRef }`. `encode` writes the public id (always `Public`, because `list_page` builds cursors from `public_id`). `decode` takes a public or legacy key. `FIRST_PAGE = ("~", "~")`. A legacy key binds `""` as the public-id half (§ 0.9).
   - `notifications_page_sql()`: selects `n.public_id`, keyset `(n.updated_at, n.public_id) < (?3, ?4)`, `ORDER BY n.updated_at DESC, n.public_id DESC` (ARCHITECTURE, verbatim). `Base` gains `public_id`. `Notification.id = public_id`. `next_cursor` comes from the last row's `(updated_at, public_id)`. The batch detail queries keep using the rowids.
   - `mark_read(db, recipient, ids: Option<&[NotificationRef]>, up_to, now)`: `None` runs `MARK_READ_ALL_SQL`. Otherwise, split the ids into public and legacy and run `MARK_READ_PUBLIC_SQL` and/or `MARK_READ_LEGACY_SQL` (ARCHITECTURE, verbatim), each with its JSON array, and return the summed `rows_affected`. Use one transaction when both run.
   - `prune`: § 0.11. The excess read selects `public_id`. `delete_ids`'s `b3` becomes `Option<&str>`, or a small enum if another caller binds an integer there; keep the other callers' behaviour.
   - Doc comments that say "`Notification.id` is the rowid" or "decimal" are updated.
   - Unit tests: `is_public_id` (24 lowercase hex is ok; 23, 25, uppercase, `g` and non-ASCII are not); `parse_notification_ref` (hex → `Public`; `"12"` → `Legacy(12)`; `"012"`, `"0"`, `"-1"`, `"1.0"`, 20 digits and `9223372036854775808` → `None`); `Cursor` round trip with a public key; a legacy cursor decodes to `Legacy`; junk is rejected (replace the current decimal-only cursor test).
3. **`src/routes/notifications.rs`:** `parse_ids` returns `Vec<NotificationRef>`. A bad entry → 400 `Each id must be a notification id` (§ 0.10). The cursor branch is unchanged apart from the type.
4. **`src/cursor.rs`:** doc comment only ("notification ids are 24 lowercase hex characters; legacy decimal keys are accepted by `notifications::Cursor`"). `KEY_MAX` and the charset are unchanged.
5. **Existing tests:** update every assertion that parses `Notification.id` as an integer, compares ids numerically, or sends a made-up decimal id expecting it to be matched. Read the id from a response instead, or keep the decimal on purpose as a legacy test. Update the `Each id must be a positive integer` message. Update the notification plan expectations in `tests/notifications_keyset.rs` to the new keyset (`(updated_at,public_id)<(?,?)` or `updated_at<?`). `tests/f018.rs`'s index list and `tests/f042.rs`'s purge plan keep the index name. Say in the hand-off which files changed and why. Never weaken an assertion to make it pass.
6. **`backend/README.md`:** one line under notifications: "ids are opaque 24-character strings; the decimal ids of older servers are still accepted for mark-read and cursors."
7. **`tests/f062.rs`** and the ignored **`tests/f062/cost.rs`** (§ 6). Don't touch `routes/games.rs`, `src/net/` or anything F060 owns.

**Acceptance:** from `backend/`, chained with `&&`:
1. `CARGO_INCREMENTAL=0 cargo test -j 2` (every suite);
2. `cargo clippy --all-targets -- -D warnings`;
3. `cargo fmt --check`;
4. `cargo test --release --test f062 -- --ignored --nocapture f062_cost`.

Put the baseline and after tables of the cost test in the hand-off. No new crates.

### frontend-dev (`packages/ui/**`, `apps/web/**`)
1. **`hashtags.ts`** (ASCII-only): export the existing private `asciiLower`. Nothing else changes there except the Help text (item 7). `posts.ts` already imports `hashtags.ts`, so `hashtags.ts` must not import `posts.ts`.
2. **`posts.ts`:** `TAG_PARAM = "tag"`, `parseTagParam(v: string | null | undefined): string | null` (§ 0.1), `postWithTagPath(username, tag)`, and `prefillTag(body, tag): { text: string; caret: number } | null` (§ 0.4; it uses `findHashtagTokens`, `distinctHashtagCount`, `HASHTAGS_MAX`, `postLength` and `POST_BODY_MAX`).
3. **`tags.ts`:** `postWithTagLabel(tag)` returns `` `Post with #${tag}` `` and `tagPostsEmptyTextSignedIn(tag)` returns `` `No posts with #${tag} yet.` ``. `tagPostsEmptyText` is unchanged.
4. **`components/TagPosts.tsx`:** the head row and link (§ 0.2), visible in the loaded and first-error states when `useAuth().user` is set. It uses the signed-in empty text when signed in. The link's `to` is `postWithTagPath(user.username, tag)`. Build the glyph with `String.fromCodePoint(0x270e)`. Keep every existing focus rule (heading focus targets are unchanged).
5. **`components/PostComposer.tsx`:** `initialTag?: string | null` (§ 0.3). Set the caret after the render that applies the text, with `setSelectionRange` in a layout effect or a `requestAnimationFrame` guarded by `alive`. Every F030/F038/F039/F051/F053 composer test keeps passing.
6. **`pages/ProfileSections.tsx` `ProfilePostsTab`:** `const tag = isMe ? parseTagParam(params.get(TAG_PARAM)) : null`, passed as `initialTag`. Add `useRouteFocusOptOut(focusHeading || tag !== null)` if the route focus test (§ 6) needs it.
7. **`hashtags.ts` Help text:** `HASHTAG_HELP_ANSWER` § 0.5.
8. **`api/types.ts`:** the `Notification.id` comment becomes "opaque; 24 lowercase hex characters since F062 (older servers: a decimal string). Never parse, sort or compare it except for equality." No type change.
9. **Styles** (`styles.css`): § 0.6, including the G15 deletions.
10. **Exports** (`index.ts`): `parseTagParam`, `postWithTagPath`, `TAG_PARAM`, `prefillTag`, `postWithTagLabel`, `tagPostsEmptyTextSignedIn`. The desktop test gates on `"postWithTagPath" in ui`.
11. **README** (`packages/ui/README.md`): one line about `?tag=`.
12. **Tests** (§ 6). Don't weaken any F054 or F051 assertion. The `TagPosts.test.tsx` empty-text test splits into signed-in and signed-out cases: say so in the hand-off.

**Acceptance** (from the repo root, chained with `&&`): `npm test -w @webgame/ui && npm run typecheck -w @webgame/ui && npm run build:ui && npm run build:web && npm test -w @webgame/desktop`.

### desktop-dev (`apps/desktop/**`)
Runs after frontend-dev, because the test needs the built `@webgame/ui`. No source or capability changes. The Rust side (`notify.rs`) receives only a title and a body, never notification ids, and the OS-notification watermark is a timestamp, so nothing changes there.
1. **`src/__tests__/f058.desktop.test.tsx`** (new; `describe.skipIf(!("postWithTagPath" in ui))`). Follow `f054.desktop.test.tsx`: the real `App`, the hash router, `SERVER_STORAGE_KEY` = `http://192.168.1.5:8080`, mocked `fetch` and Tauri, signed in as `mia`.
   - On `#/tags/puzzle`, with a mocked Posts page, `main section.pf-tag-posts a.pf-tag-posts__compose` has the name `Post with #puzzle`. Clicking it lands on `#/u/mia/posts` (the hash loses `tag`), and `form.pf-post-composer textarea` has the value `#puzzle ` and is focused.
   - **Opaque ids:** the bell panel lists a mocked notification with `id: "3f9a0c1e5b7d24680ace1357"`. Activating it sends `POST http://192.168.1.5:8080/api/notifications/read` with the JSON body `{"ids":["3f9a0c1e5b7d24680ace1357"],"upTo":"<its updatedAt>"}`. On `#/notifications`, `li.pf-notif[data-notif-id="3f9a0c1e5b7d24680ace1357"]` exists. `Load more` sends the mocked `nextCursor` back verbatim, and an overlapping item with the same id is shown once.
2. **`README.md`:** no change.

**Acceptance:** `npm run build -w @webgame/desktop && npm test -w @webgame/desktop`.

### engine-dev
None. Not dispatched.

### Docs (project-manager, after the round)
- README "Features": the tag pages bullet gains "`Post with #tag` opens your composer with the tag".
- DESIGN.md: § 7 gains the desktop selector `section.pf-tag-posts a.pf-tag-posts__compose`; § 4.4 notes that the tag Posts section has a head row with a section action; G15 is closed.
- ROADMAP: F058 and F062 → shipped.

### Sequencing
- backend-dev and frontend-dev run in parallel. Part A has no backend dependency, and Part B has no frontend behaviour change. desktop-dev runs after frontend-dev.
- **F060 overlap:** none. Part B is in `notifications.rs`, `routes/notifications.rs`, `cursor.rs` and a new migration. `routes/mod.rs` is unchanged. If F060 merges first with `0041`, nothing changes (version order).

## 5. Edge cases and security
- **Crafted links (A):** `?tag=` can only prefill one valid tag, never words. A user still has to press `Post`.
- **`?tag=` on someone else's profile or signed out:** ignored. The composer exists only on your own profile.
- **Malformed `?tag=`** (`#x`, `tower defense`, 25 characters, `%00`): ignored. The URL keeps the parameter, which is harmless, and the composer behaves as if it were absent. Only a valid tag is removed from the URL after use.
- **Draft already has the tag, or 5 tags, or would go over 500 code points:** left as it is; focus and scroll still happen (§ 0.4).
- **Repeat visits:** the parameter is removed after use, so Back or a reload doesn't add the tag twice. A second `Post with #x` click from another tag page adds that tag (a new value).
- **Blocked users or the tag's content:** irrelevant. Posting is unchanged, and the server parses tags as before.
- **Ids are input only (B):** mark-read matches public ids and legacy rowids **only among the caller's rows**, so a guessed or stale id can't touch anyone else. The response is the caller's unread count, as before, which gives no oracle.
- **Legacy cursor:** no lookup, no error oracle. A rowid in a cursor only sets the stamp position of the caller's own list.
- **Enumeration:** public ids are random, so nothing can be inferred from them, and they're never looked up across users.
- **Old desktop builds against a new server:** work unchanged (§ 0.7). **New clients against an older server:** decimal ids are still strings, so they also work.
- **Injection:** id lists go through `json_each` and every value is bound.
- **Query plans:** every changed statement names its index, and the plan test runs with statistics present.
- **Migration on a large table:** one rewrite plus two index builds under the migration lock at startup. The cost test measures it, and the hand-off reports it.

## 6. Test expectations

### Backend: `tests/f062.rs` (plus the unit tests in § 4)
- **Format and stability:**
  - every listed `id` matches `^[0-9a-f]{24}$`;
  - a coalesced notification (two replies in one thread while unread) keeps its id, and its `updatedAt` moves;
  - after it's read, the next event creates a new row with a different id;
  - `gamePublished` fan-out rows (3 followers) get distinct ids;
  - a row inserted without `public_id` (a raw `INSERT` like the fixtures') gets one from the trigger;
  - `SELECT COUNT(*) FROM notifications WHERE public_id IS NULL` is 0 after each scenario.
- **No volume signal:** user U gets a notification, then 50 notifications go to other users, then U gets another. U's two ids aren't decimal and don't differ by 51 (they aren't numbers at all), and neither the ids nor the cursor (base64url-decoded) contain the rowid of either row as a substring. Read the rowids from the table to check.
- **Order and paging:**
  - 45 notifications for one user, including 5 that share one `updated_at` (set by SQL), paged with `limit=7` and `unread=false/true`. The concatenated pages equal the full list (`limit=50`) exactly, with no duplicates or gaps, ordered by `(updatedAt desc, id desc)` comparing `id` as a string;
  - a group bumped between pages moves to the top and is deduped by id (the existing rule).
- **Legacy forms:**
  - `POST /api/notifications/read` with `ids: ["{rowid}"]` (the caller's row, read from the table) marks it read;
  - the same with another user's rowid changes nothing, and `unread` is unchanged;
  - a mixed list (one public id and one legacy rowid) marks both;
  - a legacy cursor built with `cursor::encode(updated_at, "{rowid}")` returns the rows strictly older than that stamp.
- **Validation:** `ids: ["xyz"]`, `["3F9A0C1E5B7D24680ACE1357"]` (uppercase), `["012"]` and a 23-character hex string → 400 `Each id must be a notification id`; `[]`, 101 ids and `[5]` → 422 (unchanged); a cursor with a 25-character hex key → 400 `Invalid cursor`.
- **Mark read by public id:** `ids: [id]` marks exactly that row; another user's public id is ignored; `upTo` older than `updatedAt` leaves it unread (the race guard is unchanged).
- **Prune:** with `PER_RECIPIENT_CAP` + 5 visible rows, including ties at the boundary stamp, the prune keeps exactly the first 200 rows of the list order.
- **Mutes, blocks, retraction:** the existing suites cover them (F018, F040, F042), and they must pass unchanged apart from id handling.
- **Plan test `f062_query_plans_with_statistics`** (populate as `notifications_keyset.rs` does, `analyze_full`, connections opened before and after `ANALYZE`, real binds):
  - `notifications_page_sql()`, first page and a deep cursor: `SEARCH n USING INDEX idx_notifications_recipient_updated (recipient_id=? AND updated_at<?)` or `… (recipient_id=? AND (updated_at,public_id)<(?,?))`, and no `TEMP B-TREE`;
  - `MARK_READ_PUBLIC_SQL`: `SEARCH notifications USING INDEX idx_notifications_public_id (public_id=?)`;
  - `MARK_READ_LEGACY_SQL`: `SEARCH notifications USING INTEGER PRIMARY KEY (rowid=?)`;
  - `MARK_READ_ALL_SQL`: unchanged from today (assert today's plan, whatever `EXPLAIN QUERY PLAN` gives on main, and put it in the hand-off);
  - the prune excess read: `idx_notifications_recipient_updated (recipient_id=?)`, no `TEMP B-TREE`;
  - `blocks::PURGE_EVENTS_SQL`: still `SEARCH n USING COVERING INDEX idx_notifications_recipient_updated (recipient_id=?)`;
  - no `SCAN notifications` in any of them.
- **Cost test `f062_cost`** (`#[ignore]`, `tests/f062/cost.rs`):
  - **Scale:** 5,000 recipients with 200 visible notifications each (1,000,000 rows, 1,300,000 events, mixed kinds as in `f040/cost.rs`), one heavy recipient whose 200 rows include 20 at a single shared stamp.
  - **Method:** the F049 method (`F062_BASELINE=1` prints the baseline on main's code where a statement exists there). Medians of 50 runs after 5 warm-ups. The limiter is reset between runs.
  - **Budgets (median, absolute; each at least 3× the expected cost):**

    | Request | Budget |
    |---|---|
    | `GET /api/notifications?limit=20` (heavy recipient) | 10 ms |
    | `GET /api/notifications?limit=50` | 15 ms |
    | `GET /api/notifications?limit=20&cursor=` at row 180 | 10 ms |
    | `GET /api/notifications?unread=true&limit=20` | 10 ms |
    | `GET /api/notifications/unread-count` | 5 ms |
    | `POST /api/notifications/read` with 100 public ids | 8 ms |
    | `POST /api/notifications/read` with 100 legacy ids | 8 ms |
    | `POST /api/notifications/read` (all, `upTo` now) on 100 unread | 15 ms |
    | one `try_notify` insert (new group) | 3 ms |
    | one `fan_out_chunk` of 500 followers | 250 ms (was 60; raised at gate: the random-key unique index on `public_id` makes each chunk ~95 ms vs 24 ms before; background job, off the request path) |
    | `prune` with 50 recipients 5 over the cap | 1000 ms (was 250; the new candidate query took prune from 8.9 s to ~0.29 s; hourly maintenance) |
    | **migration replay:** drop `idx_notifications_public_id` and the page index, set `public_id = NULL`, then time the migration's `UPDATE` + two `CREATE INDEX` on the 1,000,000 rows (one run, not a median) | 20 s |

    Every request also stays under the existing 1 s guard. **If a baseline median is already above half its budget, report it in the hand-off and propose a number.** Never pass by raising a budget silently, and never use a ratio of the baseline.

### Frontend (vitest, `packages/ui/src/__tests__/`)
- **`posts.f058.test.ts`:**
  - `parseTagParam`: `puzzle` → `puzzle`; `Puzzle` → `puzzle`; `#puzzle`, `tower defense`, `1`, `x`, `""`, `null`, a 25-character run, `caf\u00e9` and `\u212aart` (Kelvin sign) → `null`;
  - `postWithTagPath("mia", "puzzle")` → `/u/mia/posts?tag=puzzle`, and a username needing encoding is encoded.
- **`posts.f058.test.ts` `prefillTag`** (same file):
  - `""` → `#puzzle ` with caret 8;
  - `hello` → `hello #puzzle `;
  - `hello ` and `hello\n` → no extra space;
  - a body with `#Puzzle` or `#puzzle-` → `null`;
  - a body with 5 distinct tags → `null`;
  - a 495-code-point body → `null`, and a 490-code-point body is appended;
  - the result always parses: `hashtagCandidates(text)` includes the tag;
  - an emoji body counts in code points, and the caret is UTF-16.
- **`TagPosts.test.tsx` (extend):**
  - signed in: the head row with the link (`Post with #puzzle`, href `/u/mia/posts?tag=puzzle`) in the loaded, empty and first-error states;
  - signed out: no link, and the old empty text;
  - signed in and empty: `No posts with #puzzle yet.`;
  - no section and no link for `tower defense`;
  - the heading keeps `id`/`tabindex`, and its focus rules still pass.
- **`PostComposer.f058.test.tsx`:**
  - `initialTag="puzzle"` with no draft: the value is `#puzzle `, `selectionStart === selectionEnd === 8`, the textarea is focused, `tag` is removed from the URL (replace), and no draft key is written until an edit;
  - with a restored draft `hello`: the value is `hello #puzzle ` and `Draft restored.` shows;
  - with a draft already holding `#puzzle`: unchanged, but focused;
  - with `?attach=game:g1` as well: both apply;
  - a StrictMode re-run doesn't append twice.
- **`ProfilePosts.f058.test.tsx`:** on someone else's profile `?tag=puzzle` is ignored (no composer), and a malformed value is ignored. In the full `WebGameApp` router, navigating from `/tags/puzzle` with the link ends with the textarea focused (F048 doesn't take it back).
- **Help:** the `posts` topic shows the new sentence.
- **`design.polish3.test.ts` or a new CSS test:** no `cursor: progress` remains under `.pf-tag-posts` or `.pf-tag-collections`.
- **Notifications (F062 regression), `notifications.f062.test.ts`:**
  - `mergeNotifications` with 24-hex ids dedupes, and the newer `updatedAt` wins;
  - `isKnownNotification` accepts a hex id and a decimal id;
  - the bell's `markRead` sends exactly `{ ids: [hexId], upTo }`;
  - `NotificationItem` renders `data-notif-id` and `pf-notif-text-{hexId}`, and `aria-describedby` resolves.

### Desktop
`f058.desktop.test.tsx` (§ 4).

### Manual end to end
1. Signed in as mia, open `/tags/puzzle`. The Posts head shows `Post with #puzzle`. Press it: your Posts section opens with `#puzzle ` typed and the caret after it. The URL has no `?tag=`. Write `great level`, post, and go back to `/tags/puzzle`: the post is listed first.
2. Type `draft text` in the composer, leave, then press `Post with #retro` on `/tags/retro`. You see `Draft restored.` and `draft text #retro `.
3. Sign out: the tag page has no link and the old empty text.
4. At 375 px, a 24-character tag wraps the link under the heading. The link is at least 44 px tall to touch.
5. Notifications: the bell and the page work as before, ids in devtools are 24 hex characters, and Load more continues across pages. With a tab opened before the deploy, Load more and clicking an item still work after it.
6. Desktop: the same flows against a configured server.
