# @webgame/ui — Pixelforge Arcade GUI

Pure-GUI React 19 library: every page, the reusable components, the typed REST client (`docs/API.md`) and the
sandboxed game player (`docs/GAME_FORMAT.md`). It does **no bootstrapping** — hosts (`apps/web`, `apps/desktop`)
mount `<WebGameApp>`.

```
npm run build -w @webgame/ui   # vite lib build → dist/ui.js + dist/ui.css, then tsc → dist/types/*.d.ts
npm test -w @webgame/ui        # vitest + jsdom
npm run typecheck -w @webgame/ui
```

`react`, `react-dom` and `react-router-dom` are **externals** (not bundled); the host app provides them, so there is
exactly one React instance.

## Quick start

```tsx
import { WebGameApp } from "@webgame/ui";
import "@webgame/ui/style.css";

<WebGameApp config={{ apiBaseUrl: "http://localhost:8080", routerMode: "hash" }} />;
```

### `WebGameConfig`

| field | type | notes |
|---|---|---|
| `apiBaseUrl` | `string` | API origin. `""` = same origin. All server-relative URLs (`thumbnailUrl`, `avatarUrl`, `playUrl`) are resolved against it. |
| `routerMode` | `"browser" \| "hash"` | `BrowserRouter` for the web, `HashRouter` for Tauri / file-like origins. |
| `basename?` | `string` | Router basename. |
| `platform?.name` | `string` | Shown in the footer (e.g. `"Desktop"`). |
| `platform?.pickFile` | `(accept: string) => Promise<File \| null>` | Native file picker used by every file field (bundle, thumbnail, avatar, Studio "Open → .zip file…"). `accept` is an `<input accept>` string such as `".zip,application/zip"`. Return `null` on cancel. If absent, a hidden `<input type=file>` is used. Drag-and-drop always works. |
| `platform?.extraSettings` | `ReactNode` | Rendered as an extra panel on `/settings` (rendered inside the router + providers, so it may use `useAuth`, `useApi`, `useToast`, `Link`). |
| `platform?.aboutExtra` | `ReactNode` | F034: body of the "This app" section on `/about` (desktop: version and server). Nothing is rendered when absent. Trusted host content, rendered inside the router + providers. |
| `platform?.openLocalProject` | `() => Promise<LocalProject \| null>` | Studio "Open → Local folder…" (desktop). May return `localFolder: { id, name }`, an opaque session-scoped handle that enables "Reload folder". Without it the Studio uses `<input webkitdirectory>`. |
| `platform?.reloadLocalProject` | `(folderId: string) => Promise<LocalProject \| null>` | F013: re-reads a folder picked earlier in the session (no dialog). Reject with an Error when the folder is gone; the Studio then hides "Reload folder". |
| `platform?.saveFile` | `(suggestedName: string, data: Blob) => Promise<boolean>` | Native "Save as" (desktop): Studio export, bundle download and screenshot download. Resolve `true` when saved, `false` on cancel. Without it an `<a download>` link is used. |
| `platform?.osNotifications` | `OsNotifications` | F007, desktop only: OS notifications for new in-app notifications (see below). Absent on the web. |

### `platform.osNotifications` (F007)

```ts
type OsNotifications = {
  isEnabled(): boolean;                                   // the user opted in on this device; read before every use
  show(n: { title: string; body: string }): Promise<void>; // best effort; must never reject
};
```

`NotificationsProvider` calls it from the unread-count poll:
- Only while `isEnabled()` is true. While it is, polling continues when the window is hidden, at 2 × `pollAfterSecs`.
- Never while the window has focus: the user can see the bell. The watermark still advances, so these are not shown later.
- On the first enabled poll, or after it is switched on, it only stores a watermark (`localStorage`
  `OS_WATERMARK_PREFIX + userId`). Notifications older than that never burst out.
- New items: one `show()` per item, oldest first, for up to `OS_NOTIFICATION_MAX` (3). Above that, a single summary.
  Only the summary text is sent (`osNotificationsFor`), never comment excerpts. The title is `OS_NOTIFICATION_TITLE`.
- The opt-in switch is the host's own UI (e.g. in `platform.extraSettings`). The UI never asks for OS permission itself.

`<WebGameApp>` also accepts `client?: ApiClient` (custom fetch / tests) and `extraRoutes?: ReactNode`
(extra `<Route>` elements rendered inside the main layout, e.g. a desktop-only page).

### Provider order

`WebGameProviders` mounts, outermost first: `ConfigProvider` → `AuthProvider` → `ToastProvider` →
`NotificationsProvider` → `FavoritesProvider` → `FollowProvider`. If you build your own tree, keep
**`NotificationsProvider` inside `AuthProvider` and `ToastProvider`**:
- It reads `useAuth()` (user, token, `refresh`). It restarts the poll when the user or token changes. On a 401 it
  calls `refresh()`, and stops only if that signs the user out.
- It reads `usePlatform().osNotifications`.
- Mount exactly one per tab: it owns the single poll timer and the polite live region.

Outside the provider, `useNotifications()` returns an inert, unsupported state, so `NotificationBell` renders nothing.

F042: `BlocksProvider` sits inside `FollowProvider` (innermost). It reads `useAuth()` and `useApi()`; the block
dialog it backs also uses `useFollows()`, `useNotifications()` and `useToast()`.

### Blocking (F042a)

- **The store:** `BlocksProvider` loads `GET /api/users/me/blocks/ids` once per signed-in user and clears on sign-out
  or a user switch. A 404 marks the server unsupported (no block UI anywhere); another error never holds up rendering
  and is retried on the next block/unblock or remount. While the ids load nothing is collapsed. `useBlocks()` gives
  `supported`, `isBlocked(userId)`, `peek(userId)`, `block(user)`, `unblock(user)` (not optimistic) and
  `seed(userId, blocked)`; outside the provider it is inert. A fresh `UserProfileResponse.blocked` is seeded by the
  profile header, and a block or unblock in the session wins over the ids list.
- **Where items collapse:** `PostCard` (every use), `PostReplyItem`, `CommentItem` (top-level and replies; a thread's
  other replies stay visible) and `ScreenshotGallery` tiles render `BlockedItem` ("Hidden: you blocked @{u}." with
  `Show {kind}`) through `useBlockedCollapse(authorId)`. `Show` reveals the item for the component's life and focuses
  its root. Reply and comment placeholders keep the item's `id` (focusable), so deep links still land.
  `PostPage` shows one placeholder for a blocked author's post and its thread.
- **The reveal provider:** nothing inside `BlockRevealProvider` collapses; with `userId` only that user is revealed
  (the permalink after `Show post`); `enabled={false}` passes the outer state through. The profile renders its
  sections inside it after `View profile`.
- **Profile:** `BlockControls` (Block with `BlockDialog`, or Unblock with no confirmation) and `BlockedNotice`;
  `useProfileBlocked(profile, isMe)` decides the blocked view.
- **Elsewhere:** `FollowButton` takes `userId` and shows a `Blocked` badge for a blocked user; Settings has
  `BlockedUsers` (`#pf-blocked-users`); the texts live in `blocks.ts`.
- **Block from content (F042b):** `BlockActionProvider` (inside `BlocksProvider` in `WebGameProviders`) hosts the
  app's one `BlockDialog`; `useBlockAction()(user, { kind, id })` opens it. `BlockItemButton` renders `Block`
  (`aria-label="Block @{u}"`) on `PostCard` (ghost small, `.pf-post__block`), `PostReplyItem` and `CommentItem` (link
  buttons), or nothing signed out, unsupported, on your own item, for an already-blocked author, or on that author's
  own profile page (`ProfilePage` wraps its sections in `ProfileBlockScope`; the header's Block covers them). After a block,
  every item by that user collapses and focus moves on the next frame to the `Show` button of the placeholder that
  replaced the item (`[data-blocked-item="{kind}:{id}"]`), else the first placeholder for the user
  (`[data-blocked-user]`), else `#pf-main`. `BlockedItem` takes `itemKey`; `BlockDialog` takes `returnFocus`.
- **Collections (F042b):** `CollectionCard` collapses a blocked owner's card (`data-kind="collection"`, `Show
  collection`, which focuses the title link) wherever it appears (tag pages, the game page shelf, and lists loaded
  before a session block). Explore and search are filtered by the server. Follow lists (`FollowListPage`) show a
  compact `FollowButton` per row (`isFollowing` from the server) and `You` on your own row.

### Post mutes and reply hearts (F040)

- **Mute post:** the `Mute post` item menu entry (F056; `PostCard` uses `useMuteToggle("post", ...)`, and
  `MutePostButton` is still exported) shows on the permalink card only (`PostCard` with `inThread`), signed in, when `Post.notificationsMuted` is a boolean (only `GET /api/posts/{id}` sends it;
  `PostPage` keeps it when the lock toggle replaces the post). `/notifications` offers `Mute this post` on post
  kinds with a `postId` (`muteActionFor`), and Settings -> Muted lists post rows (`Post by {name}`). Game, thread and
  post mutes share one cap of 500.
- **Reply hearts:** `PostReplyItem` shows `HeartButton` (`subject="reply"`) first in its actions row when
  `PostReply.hearts` is a number; it toggles with `api.setPostReplyHeart(id, on)`. The `postReplyHeart` notification
  kind (`{who} hearted your reply`) uses the post heart icon and the `postHearts` setting.

### Mentions (F046)

- **Parsing:** `mentions.ts` mirrors the server's grammar (an `@` at the start or after a space, LF, NBSP, U+3000 or
  one of `( [ { < " '`; a 3-24 character `[A-Za-z0-9_]` name not followed by `@`; never inside a word containing
  `://`). `mentionCandidates` is the server's `parse` (distinct, lowercased, at most 5); `findMentionTokens` has no cap.
- **Links:** only server-resolved names link. `PostBody` takes `mentions` (`PostCard` passes `post.mentions`,
  `PostReplyItem` passes `reply.mentions`) and `linkifyPost(body, mentions)` adds `mention` segments; `CommentItem`
  renders `CommentBody` (`linkifyMentions`, never URLs). A mention is `<Link className="pf-mention" to="/u/{username}">`
  with the text as typed, so it works under the desktop HashRouter. A missing `mentions` (older servers) links nothing.
- **Autocomplete:** `useMentionAutocomplete({ textareaRef, value, onChange })` returns `textareaProps` (spread on the
  textarea), `handleKeyDown` (call it first from a composer's own `onKeyDown`; true = the open list used the key),
  `list` (render right after the textarea inside a `.pf-mention-field` wrapper), `hint`/`hintId` (the cap hint, for
  `aria-describedby`) and `open`. It is wired into `PostComposer`, the post reply form and `CommentForm`. The list only
  opens while the textarea is focused. Requests to `GET /api/mention-suggestions` (`api.mentionSuggestions`) are
  debounced 150 ms, cached per lowercased query, sequenced and aborted when stale; errors and 429 close the list
  silently; a 404 turns it off for that `ApiClient`. Users in the block store are dropped.
- **Notifications:** the `mention` kind (`Notification.mentionIn`), the `@` icon, a thread mute for comment mentions,
  and the `Mentions of me` switch (`NotificationSettings.mentions`, hidden when the server omits it). OS notifications
  use the summary only.

### Editing posts (F053)

- **Who and when:** `Edit` shows only when the server sends `canEdit: true` on a `Post` or `PostReply` (the author,
  for 24 hours after posting; for a reply also not on a locked post unless the viewer may still reply). The client runs
  no timers: a stale editor gets the server's 422 in its alert. Older servers omit `canEdit`/`editedAt` (no Edit, no
  label).
- **Editor:** `PostEditForm({ kind: "post" | "reply", item, onSaved, onCancel, id?, textareaRef? })` replaces the body
  (and a post's image grid) inline and hides the actions row. It has the F046 mention autocomplete, and for posts one
  row per image with `Add description` / `Edit description` (the F038 `AltTextDialog`; nothing is sent until Save).
  Save normalises the text and, when nothing changed (`postEditChanged`), just closes; otherwise it calls
  `api.editPost(id, { body, images?, baseEditedAt })` (only changed alts are listed) or
  `api.editPostReply(id, { body, baseEditedAt })`, then shows `Post updated` / `Reply updated`. Errors (409 conflict,
  422, 403, 404, 429, network) stay in the form's alert with the text kept. Ctrl/Cmd+Enter saves; Escape cancels
  (after an open mention list).
- **Cards:** `PostCard` (menu item `Edit`, named `Edit your post`) and `PostReplyItem` (menu item `Edit`, named
  `Edit your reply`), the first item of the item menu's "you" group (F056), keep the latest saved copy themselves
  (`latestEdit`: the newer `editedAt` wins), so lists need no changes; `onUpdated` reports it. Focus goes back to the
  item's "..." button after Save, Cancel or Escape (to the article only if that button is gone). `PostThread` replaces the reply in its list;
  `PostPage` keeps `notificationsMuted` (the PATCH response doesn't carry it).
- **Label:** `EditedLabel({ editedAt, className })` renders ` . Edited` after the time (a middle dot), with
  `title="Edited {formatDateTime(editedAt)}"` and a screen-reader relative time. Moderators see the reported text
  (`Report.targetText`) and an "Edited after it was reported" note when `Report.targetEditedAt` is later than the
  report.

### Item actions menu (F056)

- **Row rule:** a post, reply or comment actions row holds only the heart, `Reply` (or the replies link), `Delete`
  and a trailing "..." button (`More actions for {post|reply|comment} by {name}`). Everything else (Copy link, Edit,
  Mute, Pin/Unpin, Lock replies, Block, Report) is an entry in that menu. New per-item features add a menu entry,
  never an inline button.
- **`ItemMenu({ kind, authorName, groups, buttonId?, buttonRef? })`:** `groups` is an ordered list of
  `ItemMenuEntry[]` (empty groups are skipped, separators go between visible groups, nothing renders when every
  group is empty). Entries are `role="menuitem"` buttons with no glyphs; a busy entry uses `aria-busy` /
  `aria-disabled`, never `disabled`. The menu opens upward when there is no room below. Labels live in `itemMenu.ts`.
- **`useMenuButton({ menuId?, focusOnPointerOpen? })`:** the APG menu-button behaviour shared with `UserMenu`
  (arrows, Home/End, Escape/Tab/outside click/route change close, one menu open at a time). `choose(action)` closes,
  focuses the button, then runs the action, so dialogs record "..." as their opener.
- **State stays in the item:** the menu unmounts when it closes, so the item component owns mute state
  (`useMuteToggle`), the `ReportDialog` (`useReportPrompt` for signed-out users), Block (`useBlockItemAction`) and
  the Copy link fallback field (`useCopyLink`, rendered in `.pf-itemmenu__fallback`). Comment Pin/Lock errors and
  completions focus `more-btn-{id}`.

### Saved posts (F055)

- **Menu entry:** signed-in users get `Save post` / `Unsave post` (named `Save post by {name}` / `Unsave post by
  {name}`, class `pf-post__save`) in every `PostCard`'s "you" group, after `Edit` and before `Mute post`. It shows only
  when the server sends a boolean `Post.saved` (older servers omit it). The text carries the state (no
  `aria-pressed`).
- **`useSaveToggle(post, { onChange? })`:** the optimistic toggle (the `useMuteToggle` pattern; only the newest
  response is applied). It calls `api.savePost` / `api.unsavePost`, then `onChange(post, saved)`, then the toast:
  `Post saved` with `View saved posts` (no action on `/me/saved`), or `Removed from saved posts` with `Undo`. Undo
  calls `api.savePost` directly, so it works after the card unmounted. Errors revert and show the server's message.
  `PostCard` passes its `onSavedChange` prop through.
- **Page:** `SavedPostsPage` at `/me/saved` (behind `RequireAuth`, linked from the account menu and the menu sheet
  after `Play history`): `api.listSavedPosts({ cursor?, limit: 20 })`, newest save first, cursor `Load more` (deduped
  by post id). A confirmed unsave or a delete removes the card and focuses the next card's "..." (else the previous
  one's, else the h1); Undo puts it back at its old index. Saves are private: no counts anywhere. Texts and
  `isValidSavedPost` live in `savedPosts.ts`.

### Editing comments (F057)

- **Who and when:** `Edit` (named `Edit your comment`, class `pf-comment__edit`) is the first "you" entry of a
  comment's or comment reply's menu when the server sends `canEdit: true` (the author, 24 hours, not while comments
  are off or the thread is locked unless the author is the game's owner or an admin). No client timers.
  `normalizeComment` keeps `editedAt` (else `null`) and sets `canEdit: c.canEdit === true`.
- **Editor:** `CommentEditForm({ comment, onSaved, onCancel, textareaRef? })` is `CommentForm` labelled
  `Edit comment` with `Comment text`, `Cancel` and `Save`, and `shortcutAction="save"` (the new `CommentForm` prop;
  default `"post"`). An unchanged text just closes; otherwise it calls `api.editComment(id, { body, baseEditedAt })`
  and toasts `Comment updated` (`COMMENT_UPDATED_TOAST`). Errors stay in the form's alert with the text kept, and
  focus returns to the textarea.
- **Item and list:** `CommentItem` swaps the body for the editor and hides the actions row; focus goes back to
  `more-btn-{id}` (to the article when the response says `canEdit: false`). It keeps the latest saved copy
  (`latestEdit`) and reports it through `onUpdated`; `Comments` patches `body`, `mentions`, `editedAt` and `canEdit`
  in place. The head shows `EditedLabel` (`pf-comment__edited pf-small`) after the time. Comment report rows in the
  admin queue quote `Report.targetText` and show the "Edited after it was reported" note with `View in context`.

### Tags in posts (F054)

- **Grammar:** `hashtags.ts` mirrors the server's `hashtags::parse` exactly (UTF-16 indices; the shared vectors are
  tested on both sides): `#` at the start or after a space, LF, NBSP, U+3000 or one of `( [ { < " '`; the maximal
  `[A-Za-z0-9_-]` run, not followed by `#`, `@` or a Latin letter in U+00C0-U+024F (except U+00D7 / U+00F7); trailing
  `-`/`_` dropped; 2-24 characters with at least one ASCII letter; never in a word containing `://`. The tag is the
  ASCII-lowercased name. `hashtagCandidates` is `parse` (distinct, at most 5); `findHashtagTokens` has no cap;
  `isHashtag(tag)` is the server's `is_tag`.
- **Links:** always on, computed from the body (no response field). `linkifyPost` adds `tag` segments for tokens whose
  tag is a candidate, and `PostBody` renders `<Link className="pf-hashtag" to={tagPath(tag)}>` with the text as typed
  (styled like `.pf-mention`), so posts and post replies link and comments don't.
- **Tag page:** `TagPosts({ tag })` (between the game grid and `TagCollections`) lists
  `api.listTagPosts(tag, { cursor?, limit: 5 })` (the cursor is opaque) with `Show more posts`, the empty text
  `No posts with #{tag} yet. ...`, hidden on 404 and not rendered at all when `isHashtag(tag)` is false.
- **Suggestions:** `useMentionAutocomplete({ ..., tags: true })` adds the `#` trigger (`hashtagQueryAt`):
  `api.tagSuggestions(q)` with the mention list's debounce, cache, sequencing and keyboard model, labelled
  `Suggested tags`; a 404 turns only tag suggestions off for that `ApiClient`. Above 5 distinct tags it adds the hint
  `Only the first 5 #tags are linked.` (`hint` renders both hints; `hintId` joins both ids). `PostComposer`,
  `PostEditForm` and the post reply form pass `tags: true`; `CommentForm` doesn't.

### Host events

Hosts (e.g. native menus) drive the UI with `window` CustomEvents; each does nothing when its target isn't mounted.

| constant | event name | effect |
|---|---|---|
| `STUDIO_OPEN_FOLDER_EVENT` | `webgame:studio-open-folder` | Studio "Open folder" flow. |
| `PLAYER_SCREENSHOT_EVENT` | `webgame:player-screenshot` | 📷 capture in the mounted `GamePlayer` / `StudioPreview` (F005). |
| `PLAYER_CONTROLS_EVENT` | `webgame:player-controls` | Opens the controls panel of the mounted player (F009). |

## Routes

| path | page | auth |
|---|---|---|
| `/` | Home (F032): hero, Continue playing (F043: signed in only, your 4 most recently played games with "Played …" and a "New version" badge, and `Play history →`; hidden while loading, on errors and when empty), Featured, Trending this week, New releases, Creator spotlight (one creator per UTC day), Recently updated, Player collections and Browse by tag. Each section hides on errors or when empty; with no games at all only the hero and "No games yet" show. Old grid URLs (`/` with any of `q`, `tag`, `sort`, `page`) redirect to `/browse` with the same query, replacing the history entry. | – |
| `/browse` | The full game grid (F032; it used to be `/`): `?q=&tag=&sort=trending\|popular\|top\|favorites\|updated&page=` (`sort` omitted for New, `page` for 1; unknown sorts show New). Its tag chips filter in place; game page tag chips link to the tag page `/tags/{tag}` (F036); with a query and no results it links to `/search?q=` ("Search everything for …"). | – |
| `/search?q=&type=&sort=&page=` | Search (F033): link tabs Games, People, Collections and Tags with result counts (`1k+` from 1000). `type` is `people`, `collections` or `tags` (omitted for Games; unknown values show Games), `sort=name` only on the Tags tab (omitted for "Most games"), `page` omitted for 1; keys in that order (`searchPath`). With no query: recent searches (this device only, `localStorage["webgame.search.recent"]`, at most 8) and popular tags; the Tags tab with no query is the tags index. The header search submits here (keeping `type` when already on `/search`). | – |
| `/tags` | Redirects (replace) to `/search?type=tags`, the tags index (F033). Linked from the footer and the home page's Browse by tag. | – |
| `/tags/:tag?sort=&page=` | Tag page (F036): `Tags › #tag` breadcrumbs, the `#tag` h1 with its game count (`12 games`, or `3 updated games` for Recently updated) and Copy link (`{origin}/tags/{tag}`, never with the query), the six Browse sorts (`sort` omitted for New, `page` for 1; `tagPath`), the 24-per-page game grid, **Posts with #tag** (F054: posts whose body uses the tag, newest first, 5 at a time with "Show more posts", an empty text when there are none; not shown for tags that can't be #tags, such as `tower defense`), and **Collections with #tag games** (public collections featuring the tag's published games, 6 at a time with "Show more collections"; hidden when there are none or on an older server). Another case or surrounding spaces redirect (replace) to the lowercased tag, keeping `sort` and `page`; a blank tag goes to `/search?type=tags`. Tag chips on game pages, the home page and the Search page link here; `/browse` chips still filter in place. | – |
| `/games/:id` | Game detail + player, rating, leaderboard, achievements, screenshots gallery, version history (`?section=versions`), the collections shelf, Posts about this game (F043/F044: public posts with the game attached, 5 at a time with "Show more posts", the owner's posts marked `Creator`; hidden when there are none), threaded comments with replies and hearts, related games, owner actions. `?comment={id}` is a comment permalink: it loads that thread (and the reply), highlights it and focuses it. It is a query string, so it works under the `HashRouter` too (`commentPermalink()`). | – |
| `/games/:id/edit` | Edit game (details, thumbnail, bundle replace with release notes, delete) | 🔒 |
| `/games/:id/stats` | Play statistics (owner) | 🔒 |
| `/upload` | Upload a game | 🔒 |
| `/dashboard` | My games (publish toggle, stats) (`?page=`) | 🔒 |
| `/favorites` | My favorites (`?page=`) | 🔒 |
| `/feed` | Activity feed of the people and tags you follow (and favorited games' updates) | 🔒 |
| `/notifications` | In-app notifications (F007): All / Unread (`?filter=unread`), cursor "Load more", Mark all as read. The header bell (signed in) opens a 10-item panel with "See all" linking here. | 🔒 |
| `/studio` | In-browser Studio: editor, live preview, open (template / folder / .zip / my game, `?open={gameId}`), publish & publish update | – (publishing needs a session) |
| `/admin` | Moderation queue (`?status=open\|resolved&page=`); needs the `admin` role | 🔒 |
| `/u/:username` | Profile Overview (F028): banner, links, stats, shelves, led by the F029 Featured row (up to 4 games; the owner edits it in a picker dialog). Wrong-case usernames redirect to the canonical case; the old `?page=n` redirects to `/u/:username/games?page=n` | – |
| `/u/:username/games`, `/u/:username/posts`, `/u/:username/screenshots`, `/u/:username/collections` | Profile sections (F028/F030) inside the profile shell (`?page=`). F045: the pinned post (`pinnedPost`) shows first, labelled `📌 Pinned`, in the Posts section and the Overview's Posts shelf (pinned plus 2). On your own Posts section every post has `Pin to profile` / `Unpin`; pinning while another post is pinned asks first. | – |
| `/me` | Redirects to your own profile (F028) | 🔒 |
| `/me/history?page=` | Play history (F043): the games you played while signed in, most recent first, 24 per page (`page` omitted for 1). Private (only you see it). `Remove` per game (announced; focus moves to the next card's Remove) and `Clear history` behind a confirm dialog. Linked from the account menu after Favorites and from the home shelf. | 🔒 |
| `/me/saved` | Saved posts (F055): the posts you saved, newest save first, 20 at a time with `Load more`. Private. `Unsave post` in a card's menu removes it (with `Undo`). Linked from the account menu and the menu sheet after Play history. | 🔒 |
| `/c/:id` | Collection page (F008). Public collections also show Posts about this collection (F043/F044; the curator's posts marked `Curator`). | – |
| `/p/:id` | Post permalink (F030); `?attach=game:{id}` or `collection:{id}` on the composer routes pre-fills an attachment. F031: the reply thread below the post; `?reply={replyId}` highlights and focuses that reply | – |
| `/u/:username/followers`, `/u/:username/following` | Follow lists (`?page=`) | – |
| `/creators` | Explore creators (F035): `?sort=active\|new` (omitted for Popular; unknown values show Popular) and `?page=` (omitted for 1), 24 cards per page. Linked from the header, the footer and the feed's suggested creators. | – |
| `/settings` | Profile, avatar, notification settings (`#notifications`, per-kind switches), `platform.extraSettings` | 🔒 |
| `/login`, `/register` | Auth (`?next=/path` redirect) | – |
| `/docs` | "Make a game" creator guide | – |
| `/about` | About Pixelforge Arcade (F037): Play, Make, Share, Safety, plus a "This app" section when the host sets `platform.aboutExtra`. | – |
| `/help` | Help and FAQ (F037). `?topic={id}` (`account`, `playing`, `controls`, `saves`, `uploading`, `screenshots`, `collections`, `posts`, `reporting`, `desktop`) scrolls to and focuses that topic; unknown values are ignored. Build links with `helpPath(id)`. | – |
| `*` | 404 (with "Back to the arcade" and "Get help") | – |

### Header, user menu and footer (F034)

Each destination has one home per surface (the data lives in `nav.ts`):

- **Header search (F033):** the box (`Search`, placeholder `Search games, people…`, 100 characters at most) submits to `/search?q=`, keeping `?type=` when already on `/search`; a blank box opens `/search`. It mirrors `?q=` on `/search` and `/browse` and is empty elsewhere.
- **Wide header (> 860 px):** logo, main nav (`Browse`, `Creators`, `Feed` when signed in, `Studio`), search, bell, then `+ Upload` and the account menu, or `Log in` / `Sign up`. The account menu (`Profile`, `My games`, `Favorites`, `Play history`, `Saved posts`, `Collections` when supported, `Settings`, `Moderation` for admins, `Log out`) follows the menu-button pattern: Enter, Space or ArrowDown opens on the first item, ArrowUp on the last, arrows wrap, Home/End, Escape returns to the button, Tab closes.
- **Narrow header (<= 860 px):** logo, bell (signed in) or `Log in`, and a menu toggle that opens `MenuSheet`. It is a modal dialog docked right with search, the account row and the Explore, Create, You and Pixelforge Arcade groups. It traps focus (`useModal`), locks page scroll, closes on Escape, the close button, a backdrop click, any route change or a switch back to wide, and slides in only without reduced motion.
- **Footer:** brand and three columns: Play (Browse, Creators, Tags), Create (Studio, Docs, Upload) and Arcade (About, Help, Report a problem).
- `aria-current="page"` marks the current page in the navs and breadcrumbs. The account items use `accountLinkCurrent`.

### Route focus (F048)

`Layout` moves focus after each client-side navigation to another page (never on the first location, and never for startup `replace` redirects; query-only changes are left to the page):

- It renders `<Outlet key={routeOutletKey(pathname)} />`, so a page change always mounts a fresh page. The profile shell and its sections share one key.
- It waits up to 5 s (`ROUTE_FOCUS_WAIT_MS`) for the first `#pf-main h1`, and for no open `[aria-modal="true"]` dialog, then focuses it with `preventScroll` (adding `tabindex="-1"`). A page with only a `.pf-empty` state, or none by the deadline, focuses `#pf-main` instead. A key or pointer press during the wait cancels it.
- When focus doesn't land on the `h1` (the page opted out, a field inside `#pf-main` already has focus, or `#pf-main` got it), the polite live region `#pf-route-announcer` reads the page title without ` · Pixelforge Arcade` (`pageAnnouncement`).
- Profile section changes keep focus on the section link (or restore it to the current one) and always announce.

A page that focuses something itself after a navigation calls `useRouteFocusOptOut(condition)` at the top of the component, before any early return (Help `?topic=`, Post `?reply=`, Game `?comment=`, the Posts section after a delete). Layout then only announces. The hook does nothing outside `Layout`.

## Exports

Everything is exported from the package root (`src/index.ts` is the source of truth). Main groups:

- **App:** `WebGameApp`, `WebGameProviders` (config + api + auth + toasts + notifications + favorites + follows, no router), `WebGameRoutes` (the `<Routes>`; render inside your own router + `WebGameProviders` if you need full control).
- **API:** `ApiClient`, `ApiError` (`code`, `status`, `message`, `retryAfter`), `isApiError`, `buildQuery`, `resolveApiUrl`, `parseRetryAfter`, `rateLimitMessage`, `KEEPALIVE_MAX_BODY_BYTES`, and every type from `docs/API.md` (`export type *`).
- **Hooks / context:** `useApi()`, `useAuth()` (`user`, `token`, `loading`, `login`, `register`, `logout`, `setUser`, `refresh`), `useToast()`, `useNotifications()` (`supported`, `ready`, `unread`, `latestAt`, `lastChange`, `refresh`, `markRead`, `markAllRead`, `syncUnread`, `announce`), `useConfig()`, `usePlatform()`, `useResolveUrl()`, `useModal()`, `TOKEN_STORAGE_KEY` (`"webgame.token"`), `readStoredToken()`, and the providers.
- **Player:** `GamePlayer`, `GAME_IFRAME_SANDBOX`, local/cloud save helpers (`readGameSave`, `writeGameSave`, …), leaderboard throttle constants, `usePauseReasons`.
- **Components:** `GameCard`, `GameGrid`, `GameCardSkeleton`, `StarRating`, `Leaderboard` (+ `leaderboard.ts` view helpers), `FileDrop`, `FavoriteButton`/`FavoritesProvider`, `FollowButton`/`FollowProvider`, `FeedItem`, `GameAchievements`/`RecentAchievements`, `ReportButton`/`ReportDialog`, `PlaysChart`, `RelatedGames`, `VersionHistory`, `ReleaseNotesField`, `Tabs`/`TabPanel`/`ToggleGroup`, `Layout`, `Header`, `Footer`, `Logo`, `RequireAuth`, and the primitives in `common.tsx` (`Avatar`, `UserLink`, `Thumbnail`, `Pagination`, `ProgressBar`, `Skeleton`, `Spinner`, `Alert`, `ConfirmDialog`, `EmptyState`, `ErrorState`, `LoadError`, …).
- **Comments (F006):** `Comments` (`REPLIES_PER_PAGE`), `CommentItem`, `CommentForm` (`COMMENT_MAX_LENGTH`), `HeartButton`, and from `api/comments.ts`: `normalizeComment`, `normalizeThread`, `normalizeCommentListPage`, `commentPermalink`.
- **Comment settings (F020):** `CommentSettingsForm` (`COMMENT_MODE_LABELS`, `SLOW_MODE_LABELS`; the edit page's Comments panel), `CommentSettingsDialog` (the game page's ⚙ Settings dialog), the client method `updateCommentSettings` (`PUT …/comment-settings`), the `slow_mode` error code (a 429 that keeps `code: "slow_mode"`, the server message and `retryAfter`; `Comments` turns it into a countdown), and from `api/comments.ts`: `normalizeCommentSettings`, `normalizeCommentSettingsView`, `isF020CommentPage`, `slowModeInterval`, `slowModeShort`, `formatWait`, `COMMENT_MODES`, `SLOW_MODE_SECS`.
- **Notifications (F007):**
  - Components: `NotificationsProvider`/`useNotifications`, `NotificationBell` (`NOTIFICATION_PANEL_ID`, `NOTIFICATION_PANEL_LIMIT`), `NotificationItem`, `NotificationSettingsSection` (`NOTIFICATION_SETTING_FIELDS`) and `NotificationsPage` (`NOTIFICATIONS_PER_PAGE`).
  - Helpers from `notifications.ts`: `NOTIFICATION_KINDS`, `isKnownNotification`, `notificationParts`/`notificationText`, `safeNotificationPath`, `mergeNotifications`, `unreadBadgeText`, `bellLabel`.
  - Poll timing: `notificationPollDelay`, `normalizePollSecs`, `DEFAULT_POLL_SECS`, `POLL_MAX_BACKOFF_SECS`, `POLL_STALE_MS`.
  - OS step: `osNotificationsFor`, `OS_NOTIFICATION_TITLE`, `OS_NOTIFICATION_MAX`, `readOsWatermark`/`writeOsWatermark`, `OS_WATERMARK_PREFIX`.
  - The `OsNotifications` type.
  - F018: `muteActionFor`. F024: `screenshotThumb`, `NotificationShot` and the `NotificationScreenshot` type (screenshot-of-your-game notifications).
- **Screenshots (F005):** `useScreenshotCapture`, `ScreenshotTray`, `ScreenshotDialog`, `ScreenshotGallery`, `launderImage`, `sniffImage`, `readImageHeader`, `fitImageForUpload`, `browserImageCodec`, `screenshotFileName`, `sanitizeScreenshotCaption`, the `SCREENSHOT_*` limits, `SCREENSHOTS_CHANGED_EVENT`, `PLAYER_SCREENSHOT_EVENT`. F015: `ScreenshotLightbox`, `ProfileScreenshots` (`PROFILE_SCREENSHOTS_PER_PAGE`), `listUserScreenshots`, `gameScreenshotsPath`, `SCREENSHOTS_SECTION`, `pagesForOffset`, and the `screenshotPosted` feed item kind.
- **Profiles (F028):** `ProfileHeader` (`ProfileHeaderSkeleton`), `CopyLinkButton`, `ProfileLinksEditor`, `BannerSettings`, `MyProfileRedirect`, `useProfileOutlet`, and helpers from `profile.ts` and `share.ts` (`validateProfileLinkLabel`, `linkLabelErrors`, `linksForSave`, `trimLinkLabel`, `BANNER_MAX_BYTES`, `collectionShareUrl`, `formatMonthYear`).
- **Posts (F030):** `PostCard` (`PostBody`, `PostCardSkeleton`), `PostAttachmentCard`, `PostComposer`, `ProfilePosts`, `PostAboutThisLink`, `PostPage`, `postShareUrl`, and helpers from `posts.ts` (`normalizePostBody`, `postLength`, `validatePostBody`, `linkifyPost`, `postPath`, `parseAttachParam`, `postComposePath`, `isValidPost`); the `postCreated` feed item kind.
- **Post replies and hearts (F031):** `PostThread`, `PostReplyItem`, `PostReplyForm` (`POST_REPLY_FORM_ID`); `HeartButton` gains `subject` and `onToggle`; `PostCard` gains `inThread` and shows the heart and a replies link when the server sends the F031 fields; `ReportButton` gains `ariaLabel`; client methods `listPostReplies`, `createPostReply`, `deletePostReply`, `heartPost`, `unheartPost`, `setPostHeart`, `lockPost`, `unlockPost`; the `PostReply`, `CreatePostReplyRequest` and `PostHeartResponse` types; helpers from `posts.ts` (`POST_REPLY_CAP`, `REPLY_LINES_MESSAGE`, `postReplyPath`, `repliesLinkText`, `repliesLinkLabel`, `hasPostSocial`, `isValidPostReply`); the `postReply` and `postHeart` notification kinds and their settings switches.
- **Creators (F035):** `CreatorsPage`, `CreatorCard`, `CreatorCardSkeleton`, the client method `listCreators`, the `Creator`, `CreatorSort` and `CreatorQuery` types, and helpers from `creators.ts` (`CREATOR_SORTS`, `CREATOR_SORT_LABELS`, `CREATORS_PER_PAGE`, `parseCreatorSort`, `creatorsPath`, `creatorStatsText`, `isValidCreator`).
- **Home and discover 2 (F032, with F029 featured games):** `BrowsePage` (`BROWSE_SORTS`), the home sections `GameShelf` (`GameShelfProps`), `CreatorSpotlightSection`, `CollectionsShelf` and `TagsSection` (`SEE_ALL_LABEL`, `SEE_ALL_CREATORS_LABEL`), `FeaturedGamesDialog` (`FeaturedGamesDialogProps`); `CreatorCard` gains `headingLevel`; client methods `listCollections`, `getCreatorSpotlight`, `setFeaturedGames`; the `CreatorSpotlight`, `ListCollectionsQuery`, `FeaturedGamesRequest` and `FeaturedGamesResponse` types, `GameSort` gains `"updated"` and `UserProfileResponse` gains `featured`; helpers from `home.ts` (`HOME_SHELF_SIZE`, `HOME_COLLECTIONS_SIZE`, `HOME_TAGS_MAX`, `FEATURED_GAMES_MAX`, `BROWSE_PATH`, `browsePath`, `BrowseParams`, `LEGACY_HOME_KEYS`, `legacyHomeRedirect`, `isValidSpotlight`, and `moveItem`, exported from the package as `moveItemBy` because `moveItem` is the F008 collections helper).
- **Search (F033, with the F036 tags index):** `SearchPage`, `PersonRow`, `PersonRowSkeleton`; client methods `getSearchCounts`, `searchPeople`, `searchCollections`, `searchTags`; the `SearchType`, `SearchCounts`, `PersonResult`, `TagSort`, `SearchQuery` and `TagSearchQuery` types, and `GameSort` gains `"relevance"`; helpers from `search.ts` (`SEARCH_PATH`, `SEARCH_TYPES`, `SEARCH_TYPE_LABELS`, `SEARCH_Q_MAX`, `SEARCH_GAMES_PER_PAGE`, `PEOPLE_PER_PAGE`, `SEARCH_COLLECTIONS_PER_PAGE`, `TAGS_PER_PAGE`, `TAGS_INDEX_PATH`, `parseSearchType`, `parseTagSort`, `parseSearchPage`, `cutCodePoints`, `normalizeSearchQuery`, `searchPath` (`SearchParams`), `searchCountLabel`, `resultNoun`, `summaryText`, `noResultsTitle`, `personStatsText`, `tagCountText`, `RECENT_SEARCHES_KEY`, `RECENT_SEARCHES_MAX`, `readRecentSearches`, `addRecentSearch`, `removeRecentSearch`, `clearRecentSearches`, `isValidPersonResult`, `isValidTagCount`, `isValidSearchCounts`).
- **Continue playing and play history (F043, with F044 posts about a game or collection):** `PlayHistoryPage`, `ContinuePlaying`, `AttachedPosts` (`AttachedPostsProps`); `GameCard` gains `lastPlayedAt`, `updatedSincePlayed` and `actions` (history mode: "Played …", the "New version" badge, no 7-day Updated badge); `PostCard` gains `hideAttachment` and `authorBadge`; client methods `listPlayHistory`, `removeFromPlayHistory`, `clearPlayHistory`, `listGamePosts`, `listCollectionPosts`; the `PlayHistoryItem` type; helpers from `history.ts` (`PLAY_HISTORY_PATH`, `CONTINUE_PLAYING_SIZE`, `PLAY_HISTORY_PER_PAGE`, `PLAY_HISTORY_LINK_LABEL`, `isValidPlayHistoryItem`, `isUpdatedSincePlayed`, `playedText`, `removedText`) and `posts.ts` (`ATTACHED_POSTS_PER_PAGE`, `attachedPostsTitle`, `attachedPostsEmptyText`, `ownerBadgeLabel`); `ACCOUNT_ITEMS` gains `history`.
- **Tag pages and pinned posts (F036, with F045):** `TagPage`, `TagCollections`; `PostCard` gains `pinned` (the `Pinned` label, `pf-post--pinned`) and `pinControl` (`Pin to profile` / `Unpin` with the replace dialog), and every card carries `data-post-id`; `ProfilePosts` gains `pinned` and `pinControls`; client methods `pinPost`, `unpinPost`, `listTagCollections`; `Post` gains `pinned` and `UserProfileResponse` gains `pinnedPost`; helpers from `tags.ts` (`TAG_PAGE_PER_PAGE`, `TAG_COLLECTIONS_PER_PAGE`, `normaliseTag`, `tagPath` (`TagPathOptions`), `tagGamesText`, `tagCollectionsTitle`, `isValidTagCollection`).
- **Block users (F042a):** `BlocksProvider`, `useBlocks`, `useBlocksStore`, `BlockRevealProvider`, `useBlockedCollapse`, `BlockedItem`, `BlockDialog`, `BlockControls`, `BlockedNotice`, `useProfileBlocked`, `BLOCKED_NOTICE_TITLE_ID`, `BlockedUsers` (`BLOCKED_USERS_SECTION_ID`); `FollowButton` gains `userId`; client methods `blockUser`, `unblockUser`, `listBlockedUsers`, `listBlockedIds`; the `BlockResponse`, `BlockedUser` and `BlockedIds` types and `UserProfileResponse.blocked`; every text and limit from `blocks.ts` (`BLOCKS_MAX`, `BLOCKS_PER_PAGE`, `BLOCKS_COUNT_FROM`, `BLOCKED_SERVER_MESSAGE`, `blockDialogTitle`, `BLOCK_DIALOG_POINTS`, `BLOCK_DIALOG_NOTE`, `blockedToast`, `unblockedToast`, `hiddenItemText`, `showItemLabel`, `showItemAriaLabel`, `blockedNoticeTitle`, `BLOCKED_NOTICE_TEXT`, `BLOCKED_USERS_INTRO`, `blocksCountText`, `isValidBlockedUser`, ...). See "Blocking" above.
- **Post mutes, reply hearts and blocking from content (F040, F042b):** `MutePostButton` (`MUTE_POST_TEXT`, `UNMUTE_POST_TEXT`, `mutePostLabel`), `BlockActionProvider`, `useBlockAction`, `BlockItemButton`, `blockFocusTarget`, `blockActionLabel`, `blockedItemKey`, `MUTE_THIS_POST_LABEL`, `MUTED_LIST_ERROR`/`MUTED_LIST_LOADING`/`MUTED_LIST_EMPTY`; `muteToastText.postMuted`/`postUnmuted`; client methods `setPostReplyHeart`, `mutePost`, `unmutePost`; the `PostReplyHeartResponse`, `MutedPost` and `FollowListUser` types, `PostReply.hearts`/`myHeart`, `Post.notificationsMuted`, the `postReplyHeart` kind and `MuteTarget` `"post"`. See "Post mutes and reply hearts" and "Blocking" above.
- **Mentions (F046):** `useMentionAutocomplete` (`UseMentionAutocompleteOptions`, `MentionAutocomplete`, `MentionTextareaProps`), `CommentBody`; `PostBody` gains `mentions`; client method `mentionSuggestions`; the `MentionSuggestion` and `MentionSuggestions` types, `Post.mentions`, `PostReply.mentions`, `Comment.mentions`, the `mention` kind with `Notification.mentionIn` and `NotificationSettings.mentions`; `PostSegment` gains `mention`; everything from `mentions.ts` (`MENTIONS_MAX`, `MENTION_SUGGEST_DEBOUNCE_MS`, `MENTION_SUGGEST_LIMIT`, `findMentionTokens`, `mentionCandidates`, `distinctMentionCount`, `linkifyMentions`, `resolvedMentions`, `mentionPath`, `mentionQueryAt`, `applyMention`, `isValidMentionSuggestion`, `MENTION_CAP_HINT`, `MENTION_LIST_LABEL`, `mentionsFoundText`, `MENTION_HELP_QUESTION`, `MENTION_HELP_ANSWER`, ...). See "Mentions" above.
- **Tags in posts (F054):** `TagPosts` (`TagPostsProps`); `useMentionAutocomplete` gains `tags`; client methods `listTagPosts` and `tagSuggestions`; the `TagPostsPage` and `TagSuggestions` types; `PostSegment` gains `tag`; helpers from `tags.ts` (`TAG_POSTS_PER_PAGE`, `tagPostsTitle`, `tagPostsEmptyText`) and everything from `hashtags.ts` (`HASHTAGS_MAX`, `HASHTAG_MIN`, `HASHTAG_MAX`, `TAG_SUGGEST_LIMIT`, `isHashtagNameChar`, `findHashtagTokens`, `hashtagCandidates`, `distinctHashtagCount`, `isHashtag`, `hashtagQueryAt`, `applyHashtag`, `isValidTagSuggestion`, `TAG_CAP_HINT`, `TAG_LIST_LABEL`, `tagsFoundText`, `tagSuggestionCountText`, `HASHTAG_HELP_QUESTION`, `HASHTAG_HELP_ANSWER`; types `HashtagToken`, `HashtagQuery`). See "Tags in posts" above.
- **Share a screenshot as a post (F051):** `ScreenshotPickerDialog` (`ScreenshotPickerDialogProps`, `PickedScreenshot`; `Add from your screenshots`, 24 per page); `PostComposer` gains `From screenshots` and `initialScreenshot` (`?screenshot=` on your Posts section, the game attached from the response's `gameId`), `usePostImageUploads` gains `addScreenshots` and `PostImageTile.source` (`PostImageTileSource`; screenshot tiles read `Adding…` and take the caption as their description); `ScreenshotLightbox` gains `Share as a post` (author only); client method `postImageFromScreenshot`; the `ScreenshotPostImage` and `ShareScreenshotRequest` types; everything from `screenshotShare.ts` (`SHOT_PICKER_PER_PAGE`, `SCREENSHOT_PARAM`, `parseScreenshotParam`, `postShareScreenshotPath`, `isValidScreenshotPostImage`, `isPickableScreenshot`, `shotPickerRoomText`, `shotPickerAddLabel`, `shotPickerItemLabel`, the picker texts, `SHARE_AS_POST_LABEL`, `SCREENSHOT_SHARE_HELP_QUESTION`, `SCREENSHOT_SHARE_HELP_ANSWER`, ...).
- **Post with a tag (F058):** `?tag={tag}` on your own Posts section (`/u/{me}/posts?tag=puzzle`) adds `#{tag} ` to the composer once (after any restored draft, never over typed text), focuses it and removes the parameter; `PostComposer` gains `initialTag`; the tag page Posts head shows `Post with #{tag}` for signed-in viewers. Helpers: `TAG_PARAM`, `parseTagParam`, `postWithTagPath`, `prefillTag`, `postWithTagLabel`, `tagPostsEmptyTextSignedIn`, `asciiLower`. F062: `Notification.id` is opaque (24 lowercase hex since F062).
- **Follow tags (F059):** `FollowedTagsProvider` (inside `FollowProvider` in `WebGameProviders`) lazily loads `api.getFollowedTags()` once per user; `FollowTagButton({ tag })` sits before `Copy link` on tag pages of valid #tags (`api.setTagFollowing(tag, follow)`, optimistic, hidden on 404); Settings has the `Followed tags` panel (`FollowedTags`, between Muted and Blocked users); feed items with `reason: "tag"` show `From #{tag}` (`PostCard` `fromTag`). Helpers in `followedTags.ts`.
- **Curated home picks (F047):** `HomePicksPage` (route `/admin/home-picks`, linked from the Moderation header), `HomePickPanel` (`HomePickPanelProps`; the game page's `Home page` panel for admins); the home `Featured` block reads `homeFeatured` (`loadHomeFeatured`, falling back to `listGames({ sort: "top" })` on a 404) and shows `Staff pick` badges; client methods `homeFeatured`, `adminHomePicks`, `putAdminHomePicks`; the `HomeFeatured`, `HomeFeaturedItem`, `HomeFeaturedSource`, `HomePick`, `AdminHomePicks` and `HomePicksRequest` types; everything from `homePicks.ts` (`HOME_PICKS_MAX`, `HOME_PICKS_PATH`, `isValidHomeFeaturedItem`, `isValidHomePick`, `homePicksOf`, `featuredBadge`, the page and panel texts, ...).
- **Staff pick notifications and opaque feed ids (F061, F063):** the `homePicked` notification kind (`{game} is a staff pick on the home page`; no actors, the game's thumbnail `img.pf-notif__game-thumb` in the avatar slot, a star kind icon `.pf-notif__kind--home-pick`, no Mute action) and its `homePicks` settings switch (`My games picked for the home page`, hidden when the server omits it). `FeedItem.id` and `FeedPage.nextCursor` are opaque 40-hex tokens since F063 (decimal on older servers): compare for equality only and send `nextCursor` back verbatim.
- **Post images and drafts (F038, with F039 composer 2):** `PostImages` (the 1–4 image grid on every `PostCard`, between the body and the attachment; an empty body renders no body paragraph) and `PostImageLightbox` (`POST_IMAGE_UNAVAILABLE`); `AltTextDialog` (`ALT_TEXT_HINT`, `altTextCounter`); `AttachDialog` (`Attached`, `ATTACH_SEARCH_DELAY_MS`, `ATTACH_SEARCH_BUSY`, `attachQuery`); `PostComposer` gains `Add images` (file picker and paste, uploads one at a time with progress, `Add description`, `Retry`, `✕`), `Attach` (the picker) and drafts, with its tiles in `usePostImageUploads` (`PostImageTile`, `PostImageUploads`, `POST_DRAFT_SAVE_DELAY_MS`); client methods `uploadPostImage` and `deletePostImage`; the `PostImage`, `PostImageUpload` and `CreatePostImageRef` types (`Post.images`, `CreatePostRequest.images`); helpers from `posts.ts` (`POST_IMAGES_MAX`, `POST_IMAGE_ALT_MAX`, `POST_IMAGE_MAX_BYTES`, `POST_IMAGE_TYPES`, `POST_COMPOSER_HINT`, `postImagesOf`, `postImageLabel`, `postImageFallbackAlt`, `singleImageRatio`, `checkPostImageFile`, `normalizeAltText`, `altTextLength`, `validateAltText`, `canSubmitPost`) and `postDraft.ts` (`POST_DRAFT_KEY_PREFIX`, `POST_DRAFT_MAX_AGE_DAYS`, `postDraftKey`, `readPostDraft`, `writePostDraft`, `clearPostDraft`, `PostDraft`). Drafts (text and attachment, never images) live in `localStorage["webgame.posts.draft.{userId}"]`, are saved 500 ms after a change and on `pagehide`, expire after 30 days, and are removed after posting, on `Discard draft` and on log out (`AuthProvider.logout`). Admin post report rows show the post's first image.
- **Controls (F009, F016):** `ControlsPanel`, `ControlsSummary`, `KeyCaptureButton`, `GamepadCaptureButton`, `useControlsSync`, `startGamepadCapture`, the action/override helpers from `controls.ts` (`validateActions`, `effectiveActions`, `readOverrides`, `useStoredOverrides`, `readBindings`, `writeBindings`, `useStoredBindings`, `keyLabel`, …), `PLAYER_CONTROLS_EVENT`.
- **Studio:** `StudioPreview`, `CodeEditor`, `PublishDialog`, `OpenGameDialog`, `STUDIO_TEMPLATES`, the zip writer/reader (`createZip`, `createZipAsync`, `readZip`, `MAX_OPEN_ZIP_BYTES`) and the project helpers (`buildBundleZip`, `validateProject`, `projectFromZip`, `projectFromFileList`, …), `STUDIO_OPEN_FOLDER_EVENT`.
- **Pages:** `HomePage`, `BrowsePage`, `GamePage`, `UploadPage`, `EditGamePage`, `DashboardPage`, `GameStatsPage`, `FavoritesPage`, `PlayHistoryPage`, `FeedPage`, `StudioPage`, `AdminPage`, `ProfilePage`, `FollowListPage`, `CreatorsPage`, `SearchPage`, `TagPage`, `SettingsPage`, `NotificationsPage`, `LoginPage`, `RegisterPage`, `DocsPage`, `NotFoundPage`, `AboutPage`, `HelpPage` (+ `HELP_TOPICS`).
- **Navigation and page parts (F034):** `MenuSheet`, `PageHeader` (`PageHeaderProps`), `Breadcrumbs` (`Crumb`), `PageError` (404 shows `NotFoundPage`; otherwise an h2 `ErrorState` with Try again), `PageLoading`, and from `nav.ts`: `MAIN_NAV`, `SHEET_GROUPS`, `ACCOUNT_ITEMS`, `visibleItems`, `FOOTER_COLUMNS`, `accountLinkCurrent`, `HELP_TOPIC_IDS`, `isHelpTopicId`, `helpPath` and the types `NavItem`, `HelpTopicId`. `EmptyState` and `ErrorState` accept `headingLevel?: 2 | 3` (default 3). `ErrorState` says "Can't reach the server" for network errors (status 0).
- **Route focus (F048):** `useRouteFocusOptOut`, and from `routeFocus.ts`: `ROUTE_FOCUS_WAIT_MS`, `ROUTE_ANNOUNCE_DELAY_MS`, `PROFILE_SECTIONS`, `profileShellUser`, `routeChangeKind`, `routeOutletKey`, `pageAnnouncement`, `isEditableElement`. `Layout` renders the `#pf-route-announcer` live region.
- **Utils:** `formatCount`, `formatDate`, `timeAgo`, `formatScore`, `formatTimeUntil`, `errorMessage`, `looksLikeZip`, `gameVersionsPath`, …

### ApiClient

```ts
const api = new ApiClient({ baseUrl: "http://localhost:8080", token });
await api.listGames({ sort: "top", tag: "arcade", page: 1, perPage: 24 });
await api.createGame({ title, bundle: zipFile, tags: ["arcade"] }, ({ fraction }) => setProgress(fraction));
```

JSON calls use `fetch`; multipart uploads (`createGame`, `replaceBundle`, `replaceThumbnail`, `uploadAvatar`,
`postScreenshot`, `uploadPostImage`) use `XMLHttpRequest` for upload progress. Every failure throws `ApiError`: server error envelopes
keep their `code` (and `retryAfter` on 429); network failures use `code: "network"`, `status: 0`.

## Game player security

`GamePlayer` renders `<iframe src="{apiBaseUrl}/play/{id}?v={version}" sandbox="allow-scripts allow-pointer-lock"
allow="fullscreen; gamepad; autoplay">`: **never** `allow-same-origin`, so game code has an opaque origin and cannot
read the token. `StudioPreview` uses the same sandbox on `/play/studio`. Messages are only accepted when
`event.source === iframe.contentWindow`, and malformed messages are ignored.

The full message table and the parent's rules are normative in [`docs/GAME_FORMAT.md`](../../docs/GAME_FORMAT.md);
this is the list of what the player handles:

| message | direction | what the parent does |
|---|---|---|
| `webgame:ready` | game → parent | `POST /api/games/{id}/play` once per load; enables 📷. |
| `webgame:hello` / `webgame:load` | game → parent / reply | Answers with the save (server copy when logged in, else localStorage); may send a later `load` with the server copy. Then `webgame:controls` if the game has actions. |
| `webgame:save` | game → parent | Writes localStorage (`webgame.save.{gameId}`, ≤ 256 KB), debounced `PUT …/save` when logged in. |
| `webgame:score` / `webgame:score-result` | game → parent / reply | Submits the score when logged in (toast + leaderboard refresh); with `requestId`, replies with a result or `anonymous` / `rate_limited` / `failed` (`studio` in the Studio). |
| `webgame:leaderboard-get` / `webgame:leaderboard` | game → parent / reply | Cached, throttled, sanitised `LeaderboardView` (no ids, tokens or avatars); sample data in the Studio. |
| `webgame:achievement` | game → parent | Unlocks via the API (toast); "would unlock" in the Studio. |
| `webgame:error` | game → parent | Error overlay with restart (Studio: console with file/line). |
| `webgame:fullscreen` | game → parent | Fullscreens the player wrapper (not the iframe). |
| `webgame:screenshot-request` / `webgame:screenshot` | parent → game / reply | 📷 capture: one in flight, 5 s timeout. |
| `webgame:screenshot` (`source: "game"`) / `webgame:screenshot-result` | game → parent / reply | Game share: 1 per 3 s and 20 per mount (a failed share keeps its slot), else `rate_limited`; `invalid` when laundering fails. |
| `webgame:mute` | parent → game | Mute button. |
| `webgame:pause` / `webgame:resume` | parent → game | Tab hidden, controls panel open. |
| `webgame:controls` | parent → game | Key and gamepad overrides from the controls panel (F009, F016); always carries `gamepad`. Bindings sync to `GET`/`PUT …/controls` when signed in. |
| `webgame:studio-ready` / `webgame:studio-load` | page → parent / reply | Studio only: the parent sends the in-memory project. |

Screenshot images from a game are untrusted: `launderImage` checks the size (≤ 8 MiB), the magic bytes (PNG, JPEG
or WebP only) and the header dimensions (each side 1–4096, ≤ 4096² pixels) **before** `createImageBitmap`, then
re-encodes to PNG. Only that PNG is ever displayed, downloaded, copied or uploaded.

Owner preview of an unpublished game appends `?token=` as specified for `/play/{id}`.

## Embedding in the desktop app (Tauri)

```tsx
import { WebGameApp } from "@webgame/ui";
import "@webgame/ui/style.css";
import { open } from "@tauri-apps/plugin-dialog";
import { readFile } from "@tauri-apps/plugin-fs";

async function pickFile(accept: string): Promise<File | null> {
  const exts = accept.split(",").map((s) => s.trim()).filter((s) => s.startsWith(".")).map((s) => s.slice(1));
  const path = await open({ multiple: false, filters: exts.length ? [{ name: "Files", extensions: exts }] : [] });
  if (typeof path !== "string") return null;
  const bytes = await readFile(path);
  return new File([bytes], path.split(/[\\/]/).pop() ?? "file");
}

createRoot(root).render(
  <WebGameApp
    config={{
      apiBaseUrl: serverUrl, // absolute, e.g. "http://localhost:8080" (must be in backend CORS_ORIGINS)
      routerMode: "hash",
      platform: { name: "Desktop", pickFile, extraSettings: <ServerUrlSettings /> },
    }}
  />,
);
```

Notes for desktop:
- Use `routerMode: "hash"` (the Tauri origin has no SPA fallback).
- `apiBaseUrl` must be absolute; changing it at runtime: re-mount `<WebGameApp key={serverUrl} …>`.
- The token lives in the webview's `localStorage` under `webgame.token`.
- `window.confirm` is never used (in-page dialogs instead), so no dialog plugin is required by the UI itself.
- OS notifications (F007): pass `platform.osNotifications` (see above). Its opt-in switch can live in `platform.extraSettings`.
