# F056 design: item actions menu

- **Status:** shipped in `75995cd` (2026-12-22). F053, F055 and F057 added `Edit` and `Save post` to the You group. Follow-ups are in [AUDIT-2026-12-23-3](AUDIT-2026-12-23-3.md): L1 (layering and the flip) and M3 (the post `Delete`), both fixed in [UI-POLISH-3](UI-POLISH-3.md), and M4 (the profile `⋯`, deferred).
- **Author:** ux-designer, from [AUDIT-2026-12-21-2](AUDIT-2026-12-21-2.md) M1, M2, M6 and L7.
- **Rules:** [DESIGN.md](../DESIGN.md) § 4.9 (menus) and § 4.15 (per-item actions), both *(proposed, F056)*.

## 1. Recommendation
**Build it,** for **posts** (`PostCard`), **post replies** (`PostReplyItem`) and **game comments** (`CommentItem`), at **every width**.

**Why:**
- **The rows have outgrown their pattern.** A post card has up to six controls and a comment up to eight.
  - On posts, the bordered secondary buttons outweigh the heart (against DESIGN § 1.3).
  - On phones, the 44 px floor turns a comment's actions into two or three rows.
  - F053 (edit) and F055 (save) would each add one more control.
- **One menu gives safety actions one predictable place,** and it gives back the row to the heart and Reply.
- **Not narrow-only.** A different model above and below a breakpoint would double the tests, and people who resize the desktop window would lose their muscle memory.

**Out of scope for F056:**
- The profile header (Follow, Copy link, Block, Report);
- the screenshot lightbox;
- the collection page;
- the game page.

The profile header is the natural next adopter once the pattern is proven.

## 2. The row

### 2.1 Inline controls, in this order on all three items
1. **The heart.** Interactive when signed in and not yours, otherwise the static count (the F031 rule).
2. **`Reply`** (comments and post replies, when replying is possible), or **the replies link** (`💬 3 replies`, post cards outside the permalink).
3. **`Delete`**, when `canDelete`. It keeps today's markup, label, dialog and focus rules: `pf-btn--danger-text` on posts, `pf-linkbtn--danger` on replies and comments.
4. **The `⋯` button,** pushed to the right end (`margin-left: auto`). It renders only when the menu has at least one item (§ 3).

**What changes:**
- **Comments:** the order changes from `Reply, heart` to `heart, Reply` (M6).
- **Removed from the row:** `Mute post`, `Mute thread`, `Pin to profile`/`Unpin`, `Pin`/`Unpin` and `Lock`/`Unlock` (comment tools), `Block` and `Report`. They move into the menu.

### 2.2 Sizes
At 375 px the post card row is the heart, the replies link and `⋯`, about 190 px, so it never wraps. The comment row is the heart, Reply, Delete and `⋯`, about 180 px, so it is one 44 px row.

## 3. Menu contents
These are groups, with an `hr` (`role="separator"`) between non-empty groups. Each item renders only under its existing rule.

| Group | Item (visible text) | Shown when | Action |
|---|---|---|---|
| 1. Share | `Copy link` | always | Copies `appShareUrl(config, path)`. The path is the post `postPath(id)`, the reply `reply.path`, or the comment `commentPermalink(gameId, id)`. |
| 2. You | `Mute post` / `Unmute post` | post, `inThread`, the F040 § 0.7 rule | `useMuteToggle("post", …)`, the same toasts |
| | `Mute thread` / `Unmute thread` | top-level comment, the F018 rule | `useMuteToggle("thread", …)` |
| | `Pin to profile` / `Unpin` | your post with `pinControl` | F045 flow, including the `Replace your pinned post?` confirm |
| 3. Moderate | `Pin` / `Unpin` | top-level comment with `canModerate` | F017 `onPin` |
| | `Lock replies` / `Unlock replies` | top-level comment with `canModerate` | F017 `onLock`. The visible text gains "replies", because a lone "Lock" in a menu is unclear. |
| 4. Safety | `Block @{u}` | the `BlockItemButton` rule (F040 § 0.10) | `useBlockAction()(user, { kind, id })` |
| | `Report {kind}` (`Report post`, `Report reply`, `Report comment`) | not yours (the existing rule) | Opens `ReportDialog` with `targetAuthor` (UI-POLISH-2 § 4.2). Signed out, it shows the existing `Log in to report content` toast. |

**Rules for the items:**
- **Toggle items** (Mute, Pin, Lock) are plain `role="menuitem"` buttons whose **text changes with the state**. There is no `menuitemcheckbox` and no `aria-checked`, which is the DESIGN § 4.2 fixed-label rule turned around: a label that changes never also carries a pressed or checked state.
- **No glyphs inside the menu.** Report loses `⚑` and Pin loses `📌`. The text is the name.
- **Order rationale:** frequent and harmless first, safety last. Block comes before Report, so Report is last as in DESIGN § 4.1.

## 4. Markup

### 4.1 The button
```tsx
<button
  type="button"
  className="pf-itemmenu__btn"
  aria-haspopup="menu"
  aria-expanded={open}
  aria-controls={open ? menuId : undefined}
  aria-label={`More actions for ${kind} by ${name}`}
>
  <span aria-hidden="true">{String.fromCodePoint(0x22ef)}</span>
</button>
```
- `kind` is `post`, `reply` or `comment`; `name` is the author's display name.
- The new files (`ItemMenu.tsx`, `useMenuButton.ts`) are ASCII-only.

### 4.2 The menu
- `div.pf-itemmenu__menu[role="menu"][aria-label="Actions for {kind} by {name}"]` with an `id`, rendered **only while open**.
- It contains `button[role="menuitem"][tabIndex=-1]` items and `hr[role="separator"]` separators.

### 4.3 Classes kept for tests and styling
On the menu items, keep these classes:
- `pf-post__mute`, `pf-post__pin`, `pf-post__block`;
- `pf-comment__mute`, `pf-comment__tool`, `pf-comment__block`, `pf-comment__report`.

Keep these accessible names:
- `Mute post by Kai`, `Unmute post by Kai`;
- `Block @sam`;
- `Report post by Mia`, `Report reply by Kai`, `Report comment by Sam`;
- `Pin comment by …`;
- `Lock replies to comment by …`.

The names stay as `aria-label`s on the items. They start with the visible text (WCAG 2.5.3).

## 5. Interaction (APG menu button)
- **One hook:** extract `useMenuButton()` from `UserMenu` (`Layout.tsx:34-150`) into `components/useMenuButton.ts`. `UserMenu` and `ItemMenu` both use it, so keyboard, focus and close behaviour is identical. The Studio `OpenMenu` (`StudioPage.tsx:314`) may adopt it later.
- **Opening:**
  - A click, Enter or Space opens the menu on the first item.
  - ↓ opens it on the first item, ↑ on the last.
  - Pointer opening also focuses the first item. This is the F034 rule for keyboard opening, extended so the menu is always operable from the keys after a click.
- **Inside the menu:**
  - ↑ and ↓ wrap, and Home and End work.
  - Type-ahead isn't needed (at most seven items).
- **Closing:**
  - **Escape** closes the menu and focuses the `⋯` button.
  - **Tab or Shift+Tab** closes it, and focus moves on from the `⋯` button.
  - **A mousedown outside** closes it without moving focus.
  - **A route change** closes it.
  - **Only one item menu is open at a time:** opening another closes the first.
- **Choosing an item:**
  1. Close the menu (`flushSync`).
  2. Focus the `⋯` button.
  3. Run the action.

  Every dialog therefore records `⋯` as its opener, and **Cancel, Escape and the backdrop return focus to `⋯`**. Per action:

  | Action | Focus afterwards |
  |---|---|
  | Report sent | `⋯` (the dialog's opener) |
  | Copy link, Mute, Pin, Lock | stays on `⋯`; the result is the existing toast |
  | Block confirmed | the placeholder's `Show …` button (the F040 § 0.10 order), because the item and its `⋯` unmount |
  | Pin with `Replace your pinned post?` | dialog → `⋯` |

- **Busy state:** while a mute, pin or lock request is in flight, its item stays enabled and ignores repeat clicks (the existing refs). The menu is closed by then.
- **Copy link failure:** when the clipboard is unavailable, show the existing `CopyLinkButton` fallback field (the read-only, selected "Copy this link" input) in a slot directly after the item's actions row, and focus it.
  - Extract the copy and fallback logic into `useCopyLink(url)`, which `CopyLinkButton` then uses itself.
  - Success: the toast `Link copied`.
- **Announcements:** none beyond the toasts and dialogs. The menu's opening is conveyed by `aria-expanded`.

## 6. Visual spec (tokens only)
```css
/* F056: item actions menu (DESIGN.md 4.15). */
.pf-itemmenu {
  position: relative;
  margin-left: auto;
  display: inline-flex;
}
.pf-itemmenu__btn {
  display: inline-grid;
  place-items: center;
  width: 32px;
  height: 28px;
  border: 1px solid transparent;
  border-radius: var(--pf-radius-sm);
  background: transparent;
  color: var(--pf-muted);
  font: inherit;
  font-size: 1.1rem;
  line-height: 1;
  cursor: pointer;
}
.pf-itemmenu__btn:hover,
.pf-itemmenu__btn[aria-expanded="true"] {
  background: var(--pf-surface-2);
  border-color: var(--pf-border);
  color: var(--pf-text);
}
.pf-itemmenu__menu {
  position: absolute;
  right: 0;
  top: calc(100% + var(--pf-space-1));
  z-index: var(--pf-z-popover);
  min-width: 200px;
  max-width: calc(100vw - 28px);
  padding: 6px;
  display: grid;
  background: var(--pf-surface);
  border: 1px solid var(--pf-border-strong);
  border-radius: var(--pf-radius);
  box-shadow: var(--pf-shadow-lg);
}
.pf-itemmenu__menu--up {
  top: auto;
  bottom: calc(100% + var(--pf-space-1));
}
.pf-itemmenu__menu [role="menuitem"] {
  text-align: left;
  padding: 9px 12px;
  border: none;
  border-radius: var(--pf-radius-sm);
  background: none;
  color: var(--pf-text);
  font: inherit;
  font-size: var(--pf-fs-ui);
  cursor: pointer;
  white-space: nowrap;
}
.pf-itemmenu__menu [role="menuitem"]:hover,
.pf-itemmenu__menu [role="menuitem"]:focus-visible {
  background: var(--pf-surface-2);
}
.pf-itemmenu__menu hr {
  border: none;
  border-top: 1px solid var(--pf-border);
  margin: var(--pf-space-1) 0;
}
@media (max-width: 640px) {
  .pf-itemmenu__btn {
    position: relative;
  }
  .pf-itemmenu__btn::after {
    content: "";
    position: absolute;
    left: 50%;
    top: 50%;
    width: var(--pf-hit);
    height: var(--pf-hit);
    transform: translate(-50%, -50%);
  }
  .pf-itemmenu__menu [role="menuitem"] {
    min-height: var(--pf-hit);
  }
}
@media (prefers-reduced-motion: no-preference) {
  .pf-itemmenu__menu {
    animation: pf-pop 0.12s ease-out;
  }
}
@media (forced-colors: active) {
  .pf-itemmenu__menu {
    border-color: CanvasText;
  }
  .pf-itemmenu__menu [role="menuitem"]:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: -2px;
  }
}
```

- **Contrast:**
  - The button glyph in `muted` is 5.72:1 on `surface`, and the icon is the control's identifying information (WCAG 1.4.11).
  - The items in `text` are 15.3:1 on `surface`, and above 12.3:1 (the `surface-3` value) on the `surface-2` hover.
- **Visual weight:** this is the same visual language as the F034 user menu (`styles.css:359-397`). The selectors aren't merged, because the user menu has an `a.active` state that this menu doesn't.
- **Danger tint:** the `Block` and `Report` items are **not** red. Neither is destructive, and red is kept for Delete (DESIGN § 4.1).
- **Placement:**
  - On open, measure `button.getBoundingClientRect()`. If `window.innerHeight - rect.bottom` is less than the menu's `scrollHeight + 8`, and `rect.top` has more room, add `pf-itemmenu__menu--up`.
  - Right alignment keeps the menu inside the card at 320 px (min 200 px wide, anchored at the row's right edge).
  - The menu is inside the item, not a portal, so it scrolls with the item. Cards don't set `overflow: hidden`; frontend-dev confirms `.pf-post`, `.pf-comment` and `.pf-post-reply` stay unclipped.

## 7. Copy
| Element | Text |
|---|---|
| button `aria-label` | `More actions for post by {name}`, `More actions for reply by {name}`, `More actions for comment by {name}` |
| menu `aria-label` | `Actions for post by {name}` (and likewise for reply and comment) |
| items | `Copy link`, `Mute post`, `Unmute post`, `Mute thread`, `Unmute thread`, `Pin to profile`, `Unpin`, `Pin`, `Unpin`, `Lock replies`, `Unlock replies`, `Block @{u}`, `Report post`, `Report reply`, `Report comment` |
| toasts | unchanged; `Link copied` for Copy link |

## 8. Tests

### 8.1 UI (vitest)
- **`ItemMenu.test.tsx`:** the keyboard model in § 5 (open with Enter, ↓ and ↑; wrap; Home and End; Escape returns focus; Tab closes; outside mousedown closes; one menu at a time). The button has `aria-haspopup="menu"`, `aria-expanded` and `aria-controls` while open.
- **For each of `PostCard`, `PostReplyItem` and `CommentItem`:**
  - the row order (heart, Reply/replies, Delete, `⋯`);
  - the menu items and their order for: a stranger, the author, a moderator, and signed out (`Copy link` and `Report`);
  - no `⋯` when the menu would be empty (none today, because `Copy link` is always present).
- **Focus:**
  - Report from the menu, then Cancel: focus is on `⋯`.
  - Block from the menu, then confirm: focus is on `[data-blocked-item="reply:{id}"] button`.
  - Mute from the menu: focus is on `⋯`, and the item's text changes on the next open.
- **`useMenuButton`:** the existing `UserMenu` tests pass unchanged (the hook is a refactor).

### 8.2 Desktop (`apps/desktop/src/__tests__`): selectors that change
| Test | Today | After F056 |
|---|---|---|
| `f040.desktop.test.tsx:227-239` | `byLabel("Mute post by Kai")` on the page | Click `button[aria-label="More actions for post by Kai"]` first; the menu item keeps the label and `pf-post__mute` |
| `f040.desktop.test.tsx:243-270` | `byLabel("Block @sam", reply)` | Open `More actions for reply by Sam` inside `article#reply-r1` first; the item keeps `Block @sam` and `aria-haspopup="dialog"` |
| `f036.desktop.test.tsx:295-297` | `buttonIn(card, "Unpin")`, `buttonIn(card, "Pin to profile")` | Open the card's `⋯` first |

`f042.desktop.test.tsx` (the profile Block) and `.pf-post__pinned` are unchanged.

## 9. Open questions for the product-planner
1. **Delete inline for moderators.** A game owner deleting someone else's comment keeps `Delete` inline under this design (one rule: `canDelete` means inline). The alternative is inline only on your own items, with moderator Delete in group 3 of the menu. The design prefers the simple rule; confirm.
2. **Copy link** is new on replies and comments. That is fine for privacy (they are public permalinks), but confirm it is in scope for an S item.
3. **F053 (edit)** is in progress and adds an inline `Edit` to your own posts (and probably replies). That makes the own-item row heart, replies/Reply, Edit, Delete and Pin.
   - Under F056, `Edit` becomes the **first item of group 2 (You)** and Pin moves into the menu, so the own-item row is the heart, Reply and Delete.
   - Focus after an edit is F053's rule; when Edit is chosen from the menu, Cancel returns focus to `⋯`.
   - F056 must keep F053's test selectors or update them, and list them in its § 0 like § 8.2 here.
