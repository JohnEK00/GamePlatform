# F056: Item actions menu

Status: **specced** (2026-12-22). Size: **S** (one round: frontend, plus desktop test updates). Backend: none. Engine: none.

Posts (`PostCard`), post replies (`PostReplyItem`) and game comments (`CommentItem`) get one **`⋯` More actions** menu button at the end of their actions row. The row keeps only the heart, `Reply` or the replies link, and `Delete`. Everything else (Copy link, Edit, Mute, Pin, Lock, Block, Report) moves into the menu, which follows the APG menu-button pattern through one `useMenuButton()` hook shared with the F034 user menu.

- **Design (normative for look, markup, keyboard, copy):** [docs/design/F056-item-actions-menu.md](../design/F056-item-actions-menu.md), referred to below as "design § n". This spec doesn't repeat it; where the two differ, **this spec wins** (the differences are listed in § 0.1).
- **Source findings:** [AUDIT-2026-12-21-2](../design/AUDIT-2026-12-21-2.md) M1 (too many equal-weight controls), M2 (Block + Report split at 375 px), M6 (heart and Reply order) and L7 (thread heading count). All four close with this round.
- **Rules:** [DESIGN.md](../DESIGN.md) § 4.9 (menus), § 4.15 (per-item actions), § 5.1 (focus), § 5.4 (keyboard), all marked *(proposed, F056)*. The ux-designer removes those markers after the round; frontend-dev doesn't edit DESIGN.md.

Size breakdown:
- **frontend:** two new modules (`useMenuButton`, `ItemMenu`), one pure module (`itemMenu.ts`), one extracted hook (`useCopyLink`), small hooks extracted from `Block.tsx` and `Report.tsx`, the three item components, `Comments.tsx` focus ids, `UserMenu` refactor, CSS, five Help sentences, the post thread heading, tests.
- **desktop:** update the F036, F040 and F053 tests that click inline buttons; one new small test file. No source changes.

Contracts: `docs/ARCHITECTURE.md` § F056 additions (UI modules, ownership). `docs/API.md`: **none**. `docs/GAME_FORMAT.md`: none. No migration (the next free number stays `0038`), no endpoints, no new dependencies, no Tauri capability changes.

Depends on: F030/F031 (posts, replies), F006/F017/F018 (comments, owner tools, thread mutes), F028 (share URLs), F034 (user menu), F040/F042b (post mutes, block from content), F045 (pinned posts), F053 (edit). All shipped. **And UI-POLISH-2** ([design/UI-POLISH-2.md](../design/UI-POLISH-2.md)), which is being implemented now.

## 0. Decisions (read first)
Tests assert the texts, orders, ids, classes and attributes below verbatim. `⋯` is U+22EF and `→` is U+2192. New files are ASCII-only: build `⋯` with `String.fromCodePoint(0x22ef)`.

### 0.0 Sequencing: start after UI-POLISH-2 merges
UI-POLISH-2 edits the same files (`PostCard.tsx`, `PostThread.tsx`, `CommentItem.tsx`, `Report.tsx`, `common.tsx`, `Block.tsx`, `styles.css`). **F056 starts only after it has merged.** F056 relies on two of its results:
- `ReportDialog` and `ReportButton` accept `targetAuthor` (UI-POLISH-2 § 4.2), and the heading reads `Report post by Mia`.
- `CommentItem`'s Delete has `aria-label="{Delete|Deleting} comment by {name}"` and `aria-busy` (UI-POLISH-2 § 3).

Line numbers move. **Locate code by the quoted snippets in this spec**, not by line numbers (the design doc's line numbers predate F053 and UI-POLISH-2).

### 0.1 Answers to the design's open questions (design § 9), and other differences
1. **Delete stays inline for moderators. Confirmed.** One rule: `canDelete` (post, reply) or `c.canDelete && onDelete` (comment) means the inline `Delete`, whoever you are. Reasons:
   - A game owner or admin cleaning up a thread deletes several items in a row; one tap each is the point of the tool.
   - Today's Delete markup, labels, confirm dialogs and focus rules (F015 § 0.12, F030 § 0.14, F031) stay byte-for-byte, so no delete test changes.
   - A second rule ("inline only on your own items") would make the row differ by role, which is what M1 complains about.
2. **Copy link on replies and comments is in scope.** It costs one extracted hook (`useCopyLink`, § 0.6) and gives the menu one item that is always present, so every item has a `⋯` and the row has one shape for everyone (signed out included). Replies and comments already have public permalinks (`reply.path`, `commentPermalink`). On the post permalink the page header keeps its own `Copy link` button as well; both copy the same URL.
3. **F053 has shipped**, so this round moves its `Edit`:
   - `Edit` is the **first item of group 2 (You)** on posts and replies, under the F053 rule (`canEdit === true`).
   - Reason: the edit window is 24 hours, so an inline Edit would make the row change shape a day after posting. In the menu, the row is stable.
   - **Focus changes:** after Save, Cancel or Escape in the editor, focus returns to the item's `⋯` button (it used to return to `Edit`). If `⋯` isn't connected, it goes to the item's `article` (the F053 fallback).
   - The F053 desktop and UI tests that click `Edit your post` / `Edit your reply` open the menu first (§ 4 desktop-dev, § 6).

Other decisions this spec adds:
4. **Report has one rule on all three items: "not yours".** Signed out counts as "not yours" (the click shows the existing `Log in to report content` toast). Two visible changes against today:
   - comments show `Report comment` to signed-out visitors (today: hidden);
   - an admin who isn't the author sees `Report post` in the menu of a post they can delete (today: Delete replaced Report on posts).
5. **No `Unblock` in the menu.** A revealed item (shown after `Show …`) of a blocked user has no Block item; unblocking stays on the profile and in Settings → Blocked users.
6. **Pointer opening focuses the first item for `ItemMenu` only.** `UserMenu` keeps today's behaviour (pointer opening leaves focus on the button), so its tests pass unchanged. The hook takes an option for this (§ 0.4).
7. **L7 rides along:** the post thread heading becomes `Replies` + a muted count span (§ 0.9).
8. **Help texts** that say where Edit, Block, Pin, Mute post and Report are change to name the menu (§ 0.10).

### 0.2 The row (design § 2)
Inline controls, in this order, on all three items:

| Item | Row |
|---|---|
| `PostCard` | heart (when `hasPostSocial`), replies link (outside the thread, existing rule), `Delete` (when `canDelete`), `⋯` |
| `PostReplyItem` | heart (when `typeof reply.hearts === "number"`), `Reply` (existing rule), `Delete` (when `reply.canDelete`), `⋯` |
| `CommentItem` | heart (when `!legacy`), `Reply` (existing rule), `Delete` (when `c.canDelete && onDelete`), `⋯` |

- **Comments change order** (M6): today `Reply` comes first (the snippet `{viewerId && !legacy && onReply && !repliesLocked && (` sits above `<HeartButton comment={c}`). Swap the two blocks.
- `Delete` keeps its current element, classes, `aria-label`, `aria-haspopup`, `id` (`delete-btn-{id}` on comments) and handlers.
- `⋯` is always present (Copy link is always in the menu), so each row renders whenever the item isn't being edited. `PostCard`'s row condition `(social || canDelete || showReport || showPin || showMute || showEdit)` becomes `!editing`.
- **Removed from the row:** `MutePostButton`, the `Edit` buttons, the `Pin to profile`/`Unpin` button, `MuteThreadButton`, the comment `Pin`/`Lock` buttons, every `BlockItemButton` and every `ReportButton`. The components `MutePostButton`, `MuteThreadButton`, `BlockItemButton` and `ReportButton` stay exported (other surfaces and tests use them); the three items just stop rendering them.

### 0.3 Menu contents
Groups in this order, an `hr[role="separator"]` between **non-empty** groups only. Each item appears only under the rule in the table (the existing rules, except § 0.1 items 3 and 4).

**`PostCard`** (`kind = "post"`, `name` = author display name or username):

| Group | Visible text | Shown when | `aria-label` | Other attributes | Action |
|---|---|---|---|---|---|
| Share | `Copy link` | always | none | | `useCopyLink(appShareUrl(config, postPath(post.id)))` |
| You | `Edit` | `post.canEdit === true` | `Edit your post` | class `pf-post__edit` | `setEditing(true)` (F053 editor) |
| You | `Mute post` / `Unmute post` | `inThread && !!user && typeof post.notificationsMuted === "boolean" && notificationsSupported` | `mutePostLabel(muted, name)` | class `pf-post__mute` | `toggle(!muted)` from `useMuteToggle("post", …)` |
| You | `Pin to profile` / `Unpin` | `!!pinControl && isAuthor` | none | class `pf-post__pin`; `aria-haspopup="dialog"` when `!pinned && pinControl.replaces`; `aria-disabled` while `pinBusy` | today's `onPinClick` |
| Safety | `Block @{username}` | `useBlockItemAction(author, "post", post.id)` is non-null | `Block @{username}` | class `pf-post__block`; `aria-haspopup="dialog"` | the returned function |
| Safety | `Report post` | not the author (§ 0.1 item 4) | `Report post by {name}` | class `pf-post__report`; `aria-haspopup="dialog"` | `reportPrompt(() => setReportOpen(true))` |

**`PostReplyItem`** (`kind = "reply"`):

| Group | Visible text | Shown when | `aria-label` | Other attributes | Action |
|---|---|---|---|---|---|
| Share | `Copy link` | always | none | | `useCopyLink(appShareUrl(config, reply.path))` |
| You | `Edit` | `reply.canEdit === true` | `Edit your reply` | class `pf-post-reply__edit` | `setEditing(true)` |
| Safety | `Block @{username}` | `useBlockItemAction(author, "reply", reply.id)` non-null | `Block @{username}` | class `pf-post-reply__block`; `aria-haspopup="dialog"` | the returned function |
| Safety | `Report reply` | not the author | `Report reply by {name}` | class `pf-post-reply__report`; `aria-haspopup="dialog"` | `reportPrompt(…)` |

**`CommentItem`** (`kind = "comment"`):

| Group | Visible text | Shown when | `aria-label` | Other attributes | Action |
|---|---|---|---|---|---|
| Share | `Copy link` | always | none | | `useCopyLink(appShareUrl(config, commentPermalink(gameId ?? c.gameId, c.id)))` |
| You | `Mute thread` / `Unmute thread` | today's `canMute` | `{Mute thread|Unmute thread} by {name}` | class `pf-comment__mute`; `id="mute-btn-{c.id}"` | `toggle(!muted)` from `useMuteToggle("thread", …)` |
| Moderate | `Pin` / `Unpin` | `tools && onPin` | `{Pin|Unpin} comment by {name}` | class `pf-comment__tool`; `id="pin-btn-{c.id}"`; `aria-busy` while `pinBusy` | `if (!pinBusy) onPin(c)` |
| Moderate | `Lock replies` / `Unlock replies` | `tools && onLock` | `{Lock|Unlock} replies to comment by {name}` | class `pf-comment__tool`; `id="lock-btn-{c.id}"`; `aria-busy` while `lockBusy` | `if (!lockBusy) onLock(c)` |
| Safety | `Block @{username}` | `useBlockItemAction(author, "comment", c.id)` non-null | `Block @{username}` | class `pf-comment__block`; `aria-haspopup="dialog"` | the returned function |
| Safety | `Report comment` | `!isAuthor` (signed out included) | `Report comment by {name}` | class `pf-comment__report`; `aria-haspopup="dialog"` | `reportPrompt(…)` |

Rules for every item:
- `button[type="button"][role="menuitem"][tabIndex=-1]`. **No `pf-btn` or `pf-linkbtn` classes** (the action-row descendant rules `.pf-comment__actions .pf-linkbtn` etc. must not reach menu items).
- **No glyphs** (no `⚑`, no `📌`). No `aria-pressed`, `aria-checked`, `aria-expanded` or `aria-controls` on items (the F053 Edit's `aria-expanded`/`aria-controls` go away: a menuitem with `aria-expanded` announces a submenu).
- **Busy items stay enabled.** They use `aria-busy` or `aria-disabled`, never the `disabled` attribute, so they stay in the arrow-key order.
- **Toggle state lives in the item, not the menu.** `useMuteToggle` is called in `PostCardView` / `CommentItemView` (the menu unmounts on close, and its state would be lost). The same goes for the Report dialog state and the Copy link fallback.

### 0.4 `useMenuButton` (new, `components/useMenuButton.ts`, ASCII-only)
Extract the keyboard, focus and close logic of `UserMenu` (the code from `const [open, setOpen] = useState(false);` to `onMenuKeyDown` in `Layout.tsx`'s `function UserMenu()`) into a hook. Both `UserMenu` and `ItemMenu` use it.

```ts
export type MenuButtonOptions = {
  /** The menu element's id (aria-controls). Default: a useId() value. UserMenu passes "pf-usermenu". */
  menuId?: string;
  /** Pointer opening (a click without a key) also focuses the first item. Default false (UserMenu); ItemMenu passes true. */
  focusOnPointerOpen?: boolean;
};

export type MenuButton = {
  open: boolean;
  menuId: string;
  /** The wrapper that holds the button and the menu (outside-mousedown test). */
  rootRef: RefObject<HTMLDivElement | null>;
  buttonRef: RefObject<HTMLButtonElement | null>;
  menuRef: RefObject<HTMLDivElement | null>;
  /** Spread on the button: aria-haspopup="menu", aria-expanded, aria-controls (only while open), onClick, onKeyDown. */
  buttonProps: { "aria-haspopup": "menu"; "aria-expanded": boolean; "aria-controls": string | undefined; onClick: () => void; onKeyDown: (e: ReactKeyboardEvent<HTMLButtonElement>) => void };
  /** Spread on the menu element: id, role="menu", onKeyDown. */
  menuProps: { id: string; role: "menu"; onKeyDown: (e: ReactKeyboardEvent<HTMLDivElement>) => void };
  /** Close without moving focus. */
  close: () => void;
  /** Choosing an item: flushSync(close), focus the button (if connected), then run `action`. */
  choose: (action: () => void) => void;
};

export function useMenuButton(opts?: MenuButtonOptions): MenuButton;
```

Behaviour (design § 5, which matches today's `UserMenu` except where noted):
- **Button keys:** Enter and Space toggle (opening focuses the first item); ↓ opens on the first item; ↑ opens on the last; Tab closes. When already open, ↓/↑ focus the first/last item.
- **Click:** toggles. With `focusOnPointerOpen`, opening by click focuses the first item; otherwise focus stays on the button (today's `UserMenu`).
- **Menu keys:** ↓ and ↑ move and wrap; Home and End; Tab and Shift+Tab focus the button and close, so focus moves on from the button (today's code). Items are found with `[role="menuitem"]` inside `menuRef`.
- **Escape** (document `keydown` while open): close and focus the button. If a modal is open (`useModal`'s capture listener stops propagation), nothing happens here.
- **Outside `mousedown`** (document, while open): close without moving focus.
- **Route change:** close when `location.pathname` changes (today's rule).
- **One open menu at a time:** a module-level `let active: { close: () => void } | null`. Opening sets it, after calling the previous one's `close` if it's a different instance. Closing or unmounting clears it if it's this instance. This also closes the user menu when an item menu opens, and the other way round.
- `UserMenu` keeps its `onLogout` handling (flushSync close + logout, focus the button or `#pf-main`), its markup and its id `pf-usermenu`.

### 0.5 `ItemMenu` (new, `components/ItemMenu.tsx`, ASCII-only) and `itemMenu.ts` (new, pure, ASCII-only)
`itemMenu.ts`:
```ts
export type ItemMenuKind = "post" | "reply" | "comment";
export const MORE_ACTIONS_GLYPH = String.fromCodePoint(0x22ef);
export const moreActionsLabel = (kind: ItemMenuKind, name: string) => `More actions for ${kind} by ${name}`;
export const itemMenuLabel = (kind: ItemMenuKind, name: string) => `Actions for ${kind} by ${name}`;
export const reportItemText = (kind: ItemMenuKind) => `Report ${kind}`;
export const reportItemLabel = (kind: ItemMenuKind, name: string) => `Report ${kind} by ${name}`;
export const COPY_LINK_TEXT = "Copy link";
export const LINK_COPIED_TOAST = "Link copied";
```

`ItemMenu.tsx`:
```ts
export type ItemMenuEntry = {
  /** React key; unique in the menu. */
  key: string;
  /** Visible text (the name starts with it, WCAG 2.5.3). */
  text: string;
  ariaLabel?: string;
  className?: string;
  id?: string;
  haspopup?: "dialog";
  /** aria-busy while a request is in flight (comment pin and lock). */
  busy?: boolean;
  /** aria-disabled (post pin while busy). The item stays focusable. */
  ariaDisabled?: boolean;
  onSelect: () => void;
};

export type ItemMenuProps = {
  kind: ItemMenuKind;
  /** The item author's display name (falls back to the username). */
  authorName: string;
  /** Groups in order; empty groups are skipped; a separator goes between non-empty groups. */
  groups: ItemMenuEntry[][];
  /** The button's id (comments pass `more-btn-{c.id}`). */
  buttonId?: string;
  /** The button element, for focus return (F053 editor, Comments). */
  buttonRef?: Ref<HTMLButtonElement>;
};

export function ItemMenu(props: ItemMenuProps): JSX.Element | null;
```
- Renders `null` when every group is empty (never today; Copy link is always there).
- Markup: `div.pf-itemmenu` (the hook's `rootRef`) > the button (design § 4.1, with `id={buttonId}`, `aria-label={moreActionsLabel(kind, authorName)}`, the glyph in `span[aria-hidden="true"]`) and, only while open, `div.pf-itemmenu__menu` (`menuProps`, `aria-label={itemMenuLabel(kind, authorName)}`) with the items and `hr[role="separator"]` separators (design § 4.2).
- `useMenuButton({ focusOnPointerOpen: true })`. Each item's `onClick` is `choose(entry.onSelect)`.
- **Placement:** in a layout effect when it opens, measure the button's `getBoundingClientRect()`. If `window.innerHeight - rect.bottom < menu.scrollHeight + 8` and `rect.top > window.innerHeight - rect.bottom`, add `pf-itemmenu__menu--up` (design § 6).
- The menu is rendered inside the item (no portal), so it scrolls with it.

### 0.6 `useCopyLink` (new, `components/useCopyLink.tsx`, ASCII-only)
Extract the copy and fallback logic of `CopyLinkButton` (the `copy` function, the `fallback` and `failures` state, the focus-and-select effect and the `field` JSX) into:
```ts
export function useCopyLink(url: string): {
  /** Writes `url`; resolves true when copied, false when the fallback field was shown instead. */
  copy: () => Promise<boolean>;
  /** The "Copy this link" field (read-only, focused and selected on every failure), or null. */
  fallback: ReactNode;
};
```
- `CopyLinkButton` uses it and keeps its own `copied` label timer and its `role="status"` live region, so its behaviour and tests don't change.
- The three items call it in their view component. **On success** the item shows `toast.success("Link copied")`. **On failure** the item renders `fallback` in `div.pf-itemmenu__fallback` **directly after its actions row**, and focus goes to the field (the hook's effect), not to `⋯`.
- A new `url` (another item) resets the fallback, as today.

### 0.7 Hooks extracted from `Block.tsx` and `Report.tsx`
- **`Block.tsx`:** `export function useBlockItemAction(user: UserRef, kind: BlockedItemKind, id: string): (() => void) | null`. It returns null under exactly the conditions where `BlockItemButton` renders nothing today (no `BlockActionContext`, blocks not supported, signed out, the author's own profile scope, your own item, already blocked), and otherwise `() => action(user, { kind, id })`. `BlockItemButton` is rewritten to use it (no behaviour change).
- **`Report.tsx`:** `export function useReportPrompt(): (open: () => void) => void`. Signed in, it calls `open`; signed out, it shows today's toast (`Log in to report content`, action `Log in` → `/login?next={pathname}`). `ReportButton` is rewritten to use it (no behaviour change).
- Each item renders `<ReportDialog open={reportOpen} targetType={…} targetId={…} targetAuthor={name} onClose={() => setReportOpen(false)} />` itself, **outside** the menu. `targetType` is `post`, `postReply` or `comment`.

### 0.8 Focus after an item is chosen
`choose` closes the menu synchronously, focuses `⋯`, then runs the action. So every dialog records `⋯` as its opener, and Cancel, Escape and the backdrop return focus to `⋯`.

| Action | Focus afterwards |
|---|---|
| Copy link, success | `⋯` (toast `Link copied`) |
| Copy link, no clipboard | the fallback field (§ 0.6) |
| Edit | the editor's textarea (F053). Save, Cancel and Escape → `⋯` (§ 0.1 item 3) |
| Mute / Unmute (post, thread) | `⋯` (the existing toasts, with Undo on mute) |
| Pin to profile / Unpin (post) | the F045 rule in `ProfilePosts` (the pinned card, or the unpinned post's card). The `Replace your pinned post?` dialog's Cancel → `⋯` |
| Pin / Unpin, Lock / Unlock (comment) | `Comments.tsx` requests focus on `more-btn-{id}` (it used to be `pin-btn-{id}` / `lock-btn-{id}`); the existing announcements. The pin-replace dialog's Cancel → `⋯`. Error paths: `toolError(…, \`more-btn-${id}\`)` |
| Block, Cancel | `⋯` |
| Block, confirmed | the placeholder's `Show …` button (F040 § 0.10, unchanged; the item and its `⋯` unmount) |
| Report, Cancel or sent | `⋯` |
| Report, signed out | `⋯` (the toast has the `Log in` action) |

In `PostCardView` and `PostReplyView`, F053's `editRef` (the Edit button) becomes `moreRef` (the `⋯` button, passed as `ItemMenu`'s `buttonRef`), and `pendingFocus` values become `"more" | "article"`. `closeEditor` always requests `"more"`; the layout effect falls back to the article when `moreRef.current` isn't connected.

In `Comments.tsx`, replace the four `pin-btn-${id}` and two `lock-btn-${c.id}` focus ids (in `pinNow`, `unpinNow` and `onLock`, including their `toolError` calls) with `more-btn-${id}` / `more-btn-${c.id}`. `CommentItem` passes `buttonId={\`more-btn-${c.id}\`}`. The `delete-btn-` and `reply-btn-` ids don't change.

### 0.9 The post thread heading (L7)
In `PostThread.tsx`, replace `{replyCount > 0 ? \`Replies (${replyCount})\` : "Replies"}` with:
```tsx
Replies
{replyCount > 0 ? <> <span className="pf-muted pf-section-title__count">{formatCount(replyCount)}</span></> : null}
```
The accessible name becomes `Replies 2` (DESIGN § 4.5, like `AttachedPosts`).

### 0.10 Help texts
| Where | New text |
|---|---|
| `posts.ts` `EDIT_HELP_ANSWER` | `Yes, for 24 hours after posting. Open the More actions menu (⋯) on your post or reply and choose Edit to change its text, or the descriptions of its images. Edited posts and replies show Edited. To change images or what's attached, delete the post and post it again. If you mention someone new, they get a notification; if you remove a mention they haven't seen yet, it disappears from their notifications.` |
| `blocks.ts` `HELP_BLOCK_HOW.a` | `Open their profile and choose Block, or choose Block in the More actions menu (⋯) on one of their posts, replies or comments. You can see and unblock everyone you've blocked in Settings → Blocked users.` |
| `HelpPage.tsx`, `Can I keep a post at the top of my profile?` | `Yes. In the Posts section of your profile, open the More actions menu (⋯) on one of your posts and choose Pin to profile. It shows first on your profile with a Pinned label until you unpin it. You can pin one post at a time.` |
| `HelpPage.tsx`, `How do I stop notifications from one post?` | `Open the post and choose Mute post in its More actions menu (⋯), or choose Mute this post on one of its notifications. You won't get notifications about replies, hearts or mentions in that post. Unmute it the same way, or in Settings under Notifications, Muted.` |
| `HelpPage.tsx`, `How do I report something?` | `Use Report on the game, screenshot, collection or profile, or in the More actions menu (⋯) of a post, reply or comment. Reports are private: only moderators see them, and they review every one.` |

Build `⋯` with `MORE_ACTIONS_GLYPH` (and `→` with the existing `RIGHT_ARROW` in `blocks.ts`).

### 0.11 CSS
- **Add** design § 6's block verbatim (`.pf-itemmenu` through the forced-colours rule) after the F040 + F042b block (the comment `/* F040 + F042b: Mute post and Block on cards, Block on comments.`), plus:
  ```css
  .pf-itemmenu__fallback {
    margin-top: var(--pf-space-2);
  }
  ```
- **Remove** the rules that positioned inline buttons that no longer exist in the rows:
  - `.pf-post__actions--social > .pf-btn:last-child { margin-left: auto; }` (F031; Delete would jump right when it's the last button);
  - `.pf-post__actions--social > .pf-post__block { … }` and `.pf-post__actions--social > .pf-post__block + .pf-btn:last-child { … }` (F040; M2);
  - `.pf-comment__block { margin-left: auto; }`, `.pf-comment__block + .pf-comment__report { … }` and the older `.pf-comment__report { margin-left: auto; }` (these classes are now on menu items);
  - `.pf-comment__mute.is-on { … }` and `.pf-post__edit[aria-expanded="true"], .pf-post-reply__edit[aria-expanded="true"] { … }`.
- **Keep** `.pf-comment__tool[aria-busy="true"]` and `.pf-post__pin[aria-disabled="true"]` (the busy look on the items).
- Tokens only; no new breakpoints.
- **Clipping and stacking check (frontend-dev):** no ancestor of an item in the feed, profile posts, `AttachedPosts`, the post page or the comments list may clip the menu (`overflow` other than `visible`) or create a stacking context that puts the next item above it (for example a highlight animation on `.pf-post-reply--highlight` or `.pf-comment--highlight`). Fix any you find in the same round and name it in the hand-off.

### 0.12 Responsive and touch
- At every width the same model (design § 1): no breakpoint switches between inline and menu.
- At 640 px and below, `⋯` has a 44 × 44 hit area (`::after`) and menu items are at least 44 px tall (design § 6).
- At 375 px the post card row is about 190 px and the comment row about 180 px (design § 2.2): one line each.
- At 320 px the menu (min 200 px, right-aligned) stays inside the viewport (`max-width: calc(100vw - 28px)`).

### 0.13 Privacy and security
- No new data, endpoints or storage. Copy link copies public permalinks (`/p/{id}`, `/p/{id}?reply={id}`, `/games/{id}?comment={id}`), built by `appShareUrl` (desktop: the configured server's origin, never a `#/` URL).
- The menu never shows an action the server would refuse: every item keeps its existing rule, and the server checks are unchanged.

## 1. Goal and user stories
**Goal:** give the heart and Reply their weight back, keep phone rows to one line, and give every safety and secondary action one predictable place, so future item features (F055 Save, F057 Edit comments) add a menu item instead of a button.

- As a player on a phone, a comment under a game shows one line of controls (heart, Reply, `⋯`), not three.
- As a player, I find Report, Block and Mute in the same `⋯` menu on posts, replies and comments.
- As a player, I copy a link to one reply and paste it in a chat.
- As a game owner, Delete is still one tap; Pin and Lock replies are in the menu.
- As an author, my post shows heart, replies and Delete; Edit and Pin to profile are in the menu, so the row doesn't change when the 24-hour edit window ends.
- As a keyboard or screen-reader user, the menu works like the account menu: arrows, Home and End, Escape back to `⋯`, and every dialog I open from it returns me to `⋯`.

## 2. UX notes
- Everything visual, the markup, the keyboard model and the copy are in the design doc (§ 2-7). This spec adds the exact per-item tables (§ 0.3), the hook and component APIs (§ 0.4-0.7) and the focus table with the F053, F045 and F017 cases (§ 0.8).
- `Block` and `Report` items are not red (design § 6). Red stays on `Delete`.
- The heart and Reply are the first two controls everywhere (M6).
- Toasts keep their texts; the new one is `Link copied` (DESIGN § 4.12).

## 3. Contract changes (summary; normative text lives in docs/)
- **API.md:** none. No endpoint, field or status code changes.
- **ARCHITECTURE.md § F056 additions:** the UI modules (`useMenuButton`, `ItemMenu`, `itemMenu.ts`, `useCopyLink`, `useBlockItemAction`, `useReportPrompt`), the row and menu rule, focus, the desktop note and ownership.
- **GAME_FORMAT.md:** none.

## 4. Per-area tasks

### frontend-dev (`packages/ui/**`)
Start after UI-POLISH-2 has merged (§ 0.0).
1. **`src/itemMenu.ts`** (new, pure): § 0.5.
2. **`src/components/useMenuButton.ts`** (new): § 0.4. Then rewrite `UserMenu` in `components/Layout.tsx` on it, with `menuId: "pf-usermenu"` and no `focusOnPointerOpen`. Its markup, classes and behaviour stay the same.
3. **`src/components/ItemMenu.tsx`** (new): § 0.5.
4. **`src/components/useCopyLink.tsx`** (new): § 0.6; `CopyLinkButton.tsx` uses it.
5. **`src/components/Block.tsx`:** `useBlockItemAction` (§ 0.7); `BlockItemButton` uses it.
6. **`src/components/Report.tsx`:** `useReportPrompt` (§ 0.7); `ReportButton` uses it.
7. **`src/components/PostCard.tsx`:** the row (§ 0.2), the menu (§ 0.3), `useMuteToggle("post", …)` in the view (with `notificationsSupported` from `useNotifications()`), the Report dialog, the Copy link fallback slot, and the F053 focus change (§ 0.8). Remove the `FLAG` constant and the `MutePostButton`, `BlockItemButton` and `ReportButton` imports if unused.
8. **`src/components/PostThread.tsx`:** the same for `PostReplyView`; the heading (§ 0.9).
9. **`src/components/CommentItem.tsx`:** the row order (§ 0.2), the menu (§ 0.3), `useMuteToggle("thread", …)` in the view, the Report dialog, the fallback slot, `buttonId={\`more-btn-${c.id}\`}`.
10. **`src/components/Comments.tsx`:** the focus ids (§ 0.8).
11. **`src/posts.ts`, `src/blocks.ts`, `src/pages/HelpPage.tsx`:** § 0.10.
12. **`src/styles.css`:** § 0.11, including the clipping and stacking check.
13. **`src/index.ts`:** export `ItemMenu`, `ItemMenuEntry`, `ItemMenuProps`, `useMenuButton`, `MenuButton`, `MenuButtonOptions`, `useCopyLink`, `useBlockItemAction`, `useReportPrompt` and everything in `itemMenu.ts`. (`"ItemMenu" in ui` is the desktop tests' gate.)
14. **`packages/ui/README.md`:** a short "Item actions menu" note: the row rule, "add a menu item, not a button", `ItemMenu` and `useMenuButton`.
15. **Tests** (§ 6). Update the existing tests listed there; don't weaken any assertion that isn't about where a control lives.

**Acceptance** (from the repo root, chained with `&&`): `npm test -w @webgame/ui && npm test -w @webgame/ui && npm run typecheck -w @webgame/ui && npm run build:ui && npm run build:web && npm test -w @webgame/desktop`.

### desktop-dev (`apps/desktop/**`)
Runs after frontend-dev (the tests need the built `@webgame/ui`). No source, menu, capability or README changes.
1. **A helper** in each test file below (or one shared `src/__tests__/itemMenu.ts`):
   ```ts
   const HAS_F056_UI = "ItemMenu" in ui;
   /** Opens the item's More actions menu when the built UI has F056; a no-op otherwise (the controls are inline). */
   async function openItemMenu(label: string, scope: ParentNode = document) {
     const btn = scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
     if (btn) await act(async () => btn.click());
   }
   ```
   With it, each test passes against both builds.
2. **`f040.desktop.test.tsx`:**
   - *Mute post:* call `openItemMenu("More actions for post by Kai")` before finding `byLabel("Mute post by Kai")`. The item keeps `pf-post__mute`, the text `Mute post` and no `aria-pressed`. After the PUT and the toast, when `HAS_F056_UI`, assert focus is on the `⋯` button, then open the menu again and find `Unmute post by Kai` with text `Unmute post`.
   - *Block @sam on the reply:* open `More actions for reply by Sam` inside `article#reply-r1` first. The item keeps the label `Block @sam` and `aria-haspopup="dialog"`; its text is `Block @sam` when `HAS_F056_UI`, else `Block`. The rest (dialog, PUT, placeholder, focus on `Show reply`) is unchanged.
3. **`f036.desktop.test.tsx`** (pinned post): open `More actions for post by Mia` in `cards[0]` before `buttonIn(cards[0], "Unpin")`. Check `Pin to profile` in `cards[1]` by opening its menu (that closes the first one; reopen `cards[0]`'s before clicking `Unpin`). The DELETE and the `Pinned` assertions are unchanged.
4. **`f053.desktop.test.tsx`:**
   - `openPostEditor`: open `More actions for post by Mia` before `byLabel("Edit your post")`; the text stays `Edit`.
   - *Save:* after the editor closes, find the card with `document.querySelector('article[data-post-id="p1"]')` (not through the Edit button, which is no longer in the DOM), and when `HAS_F056_UI` wait for focus on `button[aria-label="More actions for post by Mia"]`; otherwise keep the `Edit your post` focus check.
   - *Reply Escape:* open `More actions for reply by Mia` inside `article#reply-r1` first; after Escape, wait for focus on that `⋯` button when `HAS_F056_UI`.
   - *409:* unchanged apart from `openPostEditor`.
5. **`src/__tests__/f056.desktop.test.tsx`** (new; skipped with `describe.skipIf(!HAS_F056_UI)`), on `#/p/p1` against the F040 mock server shape (post by kai, reply r1 by sam, signed in as mia):
   - **Copy link from the reply menu** writes `http://192.168.1.5:8080/p/p1?reply=r1` (the server origin, not a `#/` URL) to a mocked `navigator.clipboard.writeText`, and the toast `Link copied` appears.
   - **Keyboard:** focusing `More actions for reply by Sam` and pressing ArrowDown opens a `role="menu"` labelled `Actions for reply by Sam` with focus on `Copy link`; Escape closes it and focus is back on the `⋯` button.
6. `f030.desktop.test.tsx` (the page header's `Copy link`) and `f042.desktop.test.tsx` (the profile Block) are unchanged: closed menus aren't in the DOM.

**Acceptance:** `npm run build -w @webgame/desktop && npm test -w @webgame/desktop`. Then `cd apps/desktop/src-tauri && cargo test && cargo clippy --all-targets -- -D warnings` (unchanged Rust; the push gate).

### backend-dev
None. Not dispatched.

### engine-dev
None. Not dispatched.

### Docs (project-manager, after the round)
- ROADMAP: F056 → shipped.
- README "Features": the Social bullet gains "one More actions menu on posts, replies and comments (copy link, edit, mute, pin, block, report)".
- ux-designer: remove the *(proposed, F056)* markers in DESIGN.md § 4.9, § 4.15, § 5.1 and § 5.4, and close M1, M2, M6 and L7 in the next audit.

## 5. Edge cases and security
- **Signed out:** posts show the static heart count, the replies link and `⋯` (Copy link, Report post). Replies show the static heart and `⋯` (Copy link, Report reply). Comments show the static heart and `⋯` (Copy link, Report comment; new, § 0.1 item 4). Report shows the `Log in to report content` toast; focus stays on `⋯`.
- **Your own item:** no Block, no Report. A post can show Copy link, Edit, Mute post (permalink) and Pin to profile; a reply Copy link and Edit; a comment Copy link and Mute thread (and Pin/Lock as the game owner).
- **Blocked authors:** a collapsed item is the `BlockedItem` placeholder, with no row and no `⋯`. After `Show …`, the revealed item has its menu without Block (§ 0.1 item 5). On the author's own profile (`ProfileBlockScope`), Block is absent on their items, as today.
- **A block made from one menu** collapses every item by that user on the page (F040 § 0.10). Their menus unmount; any other open menu was closed already (one at a time).
- **Items with only one secondary action** (signed out on an older server, or your own reply after the edit window: just Copy link) still use the menu. One model beats saving one tap, and the row doesn't change shape. No separators appear when only one group has items.
- **Every group empty** can't happen (Copy link is always present). `ItemMenu` renders nothing in that case anyway, and the row has no `⋯`.
- **Older servers:** fields that are missing hide their items as today (`notificationsMuted`, `canEdit`, `threadMuted`, `hearts`). Comments in `legacy` mode keep Copy link, Block and Report.
- **Busy requests:** a mute, pin or lock in flight leaves its item enabled with `aria-busy` / `aria-disabled`; a second choice is ignored by the existing refs (`pinBusyRef`, `toolsInFlight`) and the newest-wins mute sequence.
- **The item disappears while its menu is open** (a refetch, a delete elsewhere): the menu unmounts with it; the hook's cleanup clears the active-menu slot. Focus falls back to the browser default; no special handling.
- **Editing:** the actions row (and `⋯`) is hidden while the F053 editor is open, as today.
- **Touch:** 44 px targets at 640 px and below (§ 0.12). Opening by tap focuses the first item; a tap outside closes without moving focus. The menu flips up near the bottom of the viewport.
- **Screen readers:** the button is announced as "More actions for comment by Sam, menu button, collapsed"; open, the menu's name is `Actions for comment by Sam`, and items read their full names (`Report comment by Sam`). Toggle items announce their new text the next time the menu opens, plus the existing toast or announcement. Items carry no checked or pressed state.
- **Forced colours:** the menu border and the item focus outline use system colours (design § 6).
- **Reduced motion:** the pop animation runs only under `prefers-reduced-motion: no-preference`.
- **Desktop:** Copy link uses the configured server origin; the hash router never leaks into a copied URL (§ 4 desktop-dev, item 5).
- **Security:** no new input, storage or request. The menu changes where controls are, not who may use them; every server check is unchanged.

## 6. Test expectations

### Frontend (vitest, `packages/ui/src/__tests__/`)
New:
- **`itemMenu.test.ts`:** the label builders (`More actions for reply by Kai`, `Actions for comment by Sam`, `Report post`, `Report reply by Kai`) and `MORE_ACTIONS_GLYPH === "\u22ef"`.
- **`ItemMenu.test.tsx`** (design § 8.1):
  - the button has `aria-haspopup="menu"`, `aria-expanded="false"`, no `aria-controls`; open: `aria-expanded="true"` and `aria-controls` equal to the menu's id;
  - Enter, Space and ↓ open on the first item; ↑ opens on the last; a click opens and focuses the first item;
  - ↓/↑ wrap; Home and End;
  - Escape closes and focuses the button; Tab closes; an outside `mousedown` closes without moving focus;
  - opening a second `ItemMenu` closes the first;
  - choosing an item closes the menu, focuses the button, then calls `onSelect` (assert `document.activeElement` inside `onSelect`);
  - separators only between non-empty groups; `null` when every group is empty;
  - items have `role="menuitem"`, `tabindex="-1"`, no `aria-checked`, `aria-pressed` or `aria-expanded`; the menu isn't in the DOM while closed;
  - placement: with `innerHeight` small and the button near the bottom (mocked `getBoundingClientRect`), the menu has `pf-itemmenu__menu--up`.
- **`useMenuButton.test.tsx`:** `UserMenu` still doesn't move focus on a click (`focusOnPointerOpen` default), and opening an item menu closes an open user menu.
- **`useCopyLink.test.tsx`:** success resolves true; no clipboard resolves false and renders the focused, selected `Copy this link` field; `CopyLinkButton`'s existing tests pass unchanged.
- **`PostCard.f056.test.tsx`, `PostThread.f056.test.tsx`, `CommentItem.f056.test.tsx`:**
  - the row order: heart, replies link or Reply, Delete, `⋯` (and the comment order heart before Reply);
  - the menu items and their order for: a stranger signed in, the author, a moderator (game owner on a comment, admin on a post), and signed out, per § 0.3;
  - classes, ids and labels per § 0.3 (`pf-post__mute`, `pin-btn-c1`, `Lock replies to comment by Sam`, `Block @sam`, `Report comment by Sam`);
  - Report from the menu, then Cancel: focus on `⋯`; the dialog heading is `Report {kind} by {name}`;
  - Block from the menu, then confirm (inside `BlockActionProvider`): focus on `[data-blocked-item="reply:{id}"] button`;
  - Mute from the menu: focus on `⋯`, the toast, and the item reads `Unmute post` on the next open;
  - Edit from the menu, then Cancel or Save: focus on `⋯`;
  - Copy link: `writeText` gets the `appShareUrl` URL (`/p/p1`, `/p/p1?reply=r1`, `/games/g1?comment=c1`) and the toast `Link copied`; without a clipboard, the fallback field appears after the row and is focused;
  - a revealed item by a blocked user has no Block item.
- **`Comments.f056.test.tsx`:** pin, unpin and lock from the menu end with focus on `more-btn-{id}`; the pin-replace dialog's Cancel returns focus to `more-btn-{id}`.
- **`design.f056.test.ts`** (reads `styles.css` like `design.polish2.test.ts`): `.pf-itemmenu__btn`, `.pf-itemmenu__menu`, `.pf-itemmenu__menu--up` exist; a 640 px block gives `.pf-itemmenu__menu [role="menuitem"]` `min-height: var(--pf-hit)`; the removed selectors of § 0.11 are gone.
- **Help:** the § 0.10 texts (`HelpPage.test.tsx`, `blocks.test.ts`).

Existing tests to update (re-run first; change only what fails because a control moved into the menu, the comment order changed, a focus target became `⋯`, or a text changed):
- Posts: `PostCard.test.tsx`, `PostCard.f031.test.tsx`, `PostCard.f036.test.tsx`, `PostCard.f040.test.tsx`, `PostCard.f053.test.tsx`, `ProfilePosts.f036.test.tsx`, `ProfilePage.f036.test.tsx`, `MutePostButton.test.tsx` (only if it renders `PostCard`).
- Replies: `PostThread.test.tsx` (also `Replies 2`, § 0.9), `PostThread.f040.test.tsx`, `PostThread.f053.test.tsx`, `PostPage.test.tsx`, `PostPage.f031.test.tsx` (`Replies 2`), `PostPage.f040.test.tsx`, `PostPage.f053.test.tsx`.
- Comments: `CommentItem.f017.test.tsx`, `CommentItem.f018.test.tsx`, `CommentItem.f040.test.tsx` (the order becomes heart, Reply, Delete, `⋯`; the menu order is § 0.3), `Comments.f017.test.tsx` (open the menu before `pin-btn-`/`lock-btn-`; focus on `more-btn-`), `Comments.f006.test.tsx`, `Comments.f020.test.tsx` (only if affected).
- Blocks and others: `BlockAction.test.tsx`, `BlockDialog.test.tsx`, `review6.test.tsx`, `review12.test.tsx`, `review17.test.tsx`, `HelpPage.test.tsx`, `blocks.test.ts`.
- **Unchanged and must pass as is:** every `UserMenu` / `Layout` / F034 test, `ProfileHeader.f042.test.tsx`, the `NotificationItem` and `notifications.*` tests, the `CopyLinkButton` tests.

### Desktop
§ 4 desktop-dev: the updated `f040`, `f036` and `f053` tests and the new `f056.desktop.test.tsx`.

### Manual check
| Width | Page | Check |
|---|---|---|
| 375 | `/games/{id}` as the game owner | A top-level comment's row is heart, Reply, Delete, `⋯` on one line. The menu shows Copy link / Mute thread / Pin, Lock replies / Block, Report comment, with separators, and doesn't overflow the screen. |
| 375 | `/feed` | A post card's row is heart, replies, `⋯`; no wrapping (M2 gone). |
| 1280 | `/p/{id}` | Keyboard only: Tab to `⋯`, ↓ opens, arrows wrap, Escape returns. Report → Cancel lands on `⋯`. Block → confirm lands on `Show reply`. |
| any | own post within 24 h | Edit is the first item after Copy link; Save returns focus to `⋯`. |
| any | near the bottom of the window | The menu opens upward. |
| desktop | `#/p/{id}` | Copy link on a reply copies `{server}/p/{id}?reply={id}`. |
| Windows high contrast | any item | The menu has a border; the focused item has an outline. |

## Implementation notes (as shipped, 2026-12-22)

- **Frontend:** new `itemMenu.ts`, `useMenuButton`, `ItemMenu`, `useCopyLink`; `useBlockItemAction` (Block.tsx) and `useReportPrompt` (Report.tsx) extracted; `UserMenu` and `CopyLinkButton` now use the shared hooks with their tests unchanged. PostCard, PostReplyItem and CommentItem rows are heart, Reply / replies link, Delete, `⋯`; menu groups share / you / moderate / safety. 73 new UI tests (2605 total).
- **Desktop:** `openItemMenu` helper and `f056.desktop.test.tsx`; f031, f036, f040 and f053 desktop tests open the menu first.

**Departures and notes**
1. When an edit save returns `canEdit: false`, focus still goes to `⋯` (it stays connected); the article is only the fallback.
2. Menu items carry no glyphs, so the review-17 Report flag test was rewritten.
3. The comment lock item reads `Lock replies` / `Unlock replies` (name `{Lock|Unlock} replies to comment by {name}`).
4. Clipping check found nothing that clips the menu (`.pf-profile` overflow only wraps the header; highlight animations create no stacking context).
5. Audit 2 M1, M2, M6 and L7 are fixed by this round.
