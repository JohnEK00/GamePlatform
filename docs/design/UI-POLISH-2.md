# UI-POLISH-2: notification targets, small link buttons, item action names, report validation, carried Lows

- **Status:** ready for frontend-dev (§ 1-7 and § 9) and desktop-dev (§ 8).
- **Size:** S to M, one round. Mostly `styles.css`, plus small changes to ten components or pages.
- **Areas:** frontend and desktop. No backend, engine, API or migration changes.
- **Source:** [AUDIT-2026-12-21-2](AUDIT-2026-12-21-2.md). The rules are in [DESIGN.md](../DESIGN.md).
- **Related:** the per-item action rows (M1, M2, M6 and L7) are fixed by F056, designed in [F056-item-actions-menu](F056-item-actions-menu.md). This round deliberately avoids the post, reply and comment action rows (only accessible names change, in § 3), so no work is redone when F056 lands.

**Fixes in this round:**

| Severity | Findings |
|---|---|
| H | H1 |
| M | M3, M4, M5 |
| L | L1, L2, L3, L4, L5, L6, L8 (part), L9, L10 |
| carried audit-1 Lows | A1-L7, A1-L19, A1-L20, A1-L22, A1-L23 (motion part), UI-POLISH-1 § 4 leftovers |

**Deferred:** M1, M2, M6 and L7 (to F056); the Muted count in L8; A1-L2, A1-L3, A1-L4; the shared focus reset in A1-L23 (§ 11).

**Constraints:**
- No new dependencies.
- Files you create are ASCII-only. Build any non-ASCII text with `String.fromCodePoint`. Existing files keep their characters.
- Every new value uses a token (`--pf-space-*`, `--pf-fs-*`, `--pf-hit`, `--pf-radius-*`).

## 0. Read first

### 0.0 Sequencing with F053
F053 (edit posts and replies) is in progress in the working tree and changes `PostCard.tsx` (and likely `PostThread.tsx`). Start this round **after F053 merges**, and re-locate the line numbers below by their quoted code. The edits here to those two files are one prop each (§ 4.2).

### 0.1 Desktop test impact
- **Changes in this round:** `apps/desktop/src/__tests__/components.desktop.test.tsx:172-190` clicks `button("Dismiss")` on the offline banner. § 8 renames it to `Dismiss server warning`, so desktop-dev updates that test in the same round. Check whether its `button()` helper matches the name exactly or as a prefix. If it's a prefix match, nothing changes.
- **Unchanged:** every other desktop selector.
  - `byLabel("Block @sam")` and `byLabel("Mute post by Kai")` (`f040.desktop.test.tsx`): § 3 doesn't touch posts, replies or Block.
  - `.pf-blocked-item[data-blocked-item=…]` and its `button`: § 2 only adds CSS.
  - `li.pf-muted-list__row--post` and `a.pf-muted-list__post`.
  - `Blocked users` (`f042.desktop.test.tsx`), `.pf-post__pinned`, `main h1`, `main a.pf-chip`.
  - `NO_GAME_MESSAGE` stays `Open a game first`.
- Still run `npm test -w @webgame/desktop` (the push gate).

### 0.2 UI tests whose expectations change
| Test file | Why |
|---|---|
| `review17.test.tsx:200` | The Feed description (§ 6.2) |
| `pages.f034.test.tsx:124` | `No followers yet`, `Not following anyone yet` (§ 6.1) |
| `CommentItem.f017.test.tsx`, `CommentItem.f040.test.tsx`, `Comments.f006.test.tsx` | Only where they query a comment's `Delete` or `Report` by exact name: the names become `Delete comment by {name}` and `Report comment by {name}` (§ 3). Re-run first; change only what fails. |
| any Report dialog test asserting `Please describe the problem.` or the heading `Report comment: comment by …` | § 4 |
| `GamePlayer.*`, Report, Block and ConfirmDialog tests that query a busy button's name including "Loading" or "Blocking" | § 9.1 |

### 0.3 Files touched
**Styles:** `packages/ui/src/styles.css`.

**Code:**
- `src/components/NotificationItem.tsx`, `CommentItem.tsx`, `Report.tsx`, `PostCard.tsx`, `PostThread.tsx`, `ProfileHeader.tsx`, `common.tsx`, `Block.tsx`, `MutedList.tsx`, `OnThisPage.tsx`, `Comments.tsx`
- `src/pages/SettingsPage.tsx`, `FollowListPage.tsx`, `FeedPage.tsx`, `GamePage.tsx`, `EditGamePage.tsx`, `DashboardPage.tsx`, `HelpPage.tsx`, `NotificationsPage.tsx`
- `apps/desktop/src/OfflineBanner.tsx`, `ServerForm.tsx` (desktop-dev)

## 1. Notification mute action (H1, L2)

### 1.1 CSS
In `styles.css`, replace `.pf-notif--page.pf-notif--mutable .pf-notif__link` (line 6351) and `.pf-notif__mute` (line 6354) with:

```css
.pf-notif--page.pf-notif--mutable .pf-notif__link {
  /* 32 px action + 8 px offset + 8 px clearance (UI-POLISH-2 section 1). */
  padding-bottom: 48px;
}
.pf-notif__mute {
  position: absolute;
  right: 14px;
  bottom: 8px;
  display: inline-flex;
  align-items: center;
  min-height: 32px;
  padding: 0 var(--pf-space-2);
  font-size: var(--pf-fs-caption);
  text-decoration: none;
  border-radius: var(--pf-radius-sm);
}
```

Keep the existing `:hover` and `:focus-visible` rules (lines 6363-6370). Then add this to the `@media (max-width: 640px)` block at the end of the file (the UI-POLISH-1 § 4 block):

```css
  .pf-notif--page.pf-notif--mutable .pf-notif__link {
    padding-bottom: 60px;
  }
  .pf-notif__mute {
    right: var(--pf-space-2);
    bottom: var(--pf-space-2);
    min-height: var(--pf-hit);
    padding: 0 var(--pf-space-3);
  }
```

**Result:**
- Above 640 px, the action is 32 px tall, which passes WCAG 2.5.8 by size alone.
- At 640 px and below, it is 44 px, the DESIGN § 5.5 floor.
- The notification text never runs under it.

### 1.2 Accessible description (L2)
In `NotificationItem.tsx`:
- Give the `span.pf-notif__text` (line 52) `id={mute ? \`pf-notif-text-${item.id}\` : undefined}`. The bell panel never has `mute`, so the id is never duplicated when the panel and the page show the same item.
- Give the mute button (line 110) `aria-describedby={\`pf-notif-text-${item.id}\`}`.

The visible text and `aria-label` are unchanged. A screen reader says "Mute this post, button, Unread: Mia replied to your post".

## 2. Hit areas for small link buttons, the placeholder and the heart (M5, L3, L4, and the polish-1 § 4 leftovers)

### 2.1 Changes outside media queries
- `.pf-comment-form__clear` (line 1931) and `.pf-post-reply-form__clear` (line 6905): add `position: relative;`.
- `.pf-iconbtn--sm` (line 2906): add `position: relative;`.
- `.pf-toast__close` (line 2637): add `position: relative;`.

### 2.2 The 640 px block
Add inside the `@media (max-width: 640px)` block of UI-POLISH-1 § 4 (line 8697):

```css
  /* UI-POLISH-2 section 2: link buttons outside the item action rows. */
  .pf-blocked-item > .pf-linkbtn,
  .pf-replies__more .pf-linkbtn,
  .pf-collection-item__controls .pf-linkbtn,
  .pf-load-error .pf-linkbtn {
    display: inline-flex;
    align-items: center;
    min-height: var(--pf-hit);
  }
  /* Small glyph buttons keep their look; a centred 44 px box takes the tap. */
  .pf-comment-form__clear::after,
  .pf-post-reply-form__clear::after,
  .pf-iconbtn--sm::after,
  .pf-toast__close::after {
    content: "";
    position: absolute;
    left: 50%;
    top: 50%;
    width: var(--pf-hit);
    height: var(--pf-hit);
    transform: translate(-50%, -50%);
  }
  /* L3: the placeholder wraps instead of cutting the username. */
  .pf-blocked-item > p {
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .pf-blocked-item[data-kind="reply"],
  .pf-blocked-item[data-kind="comment"] {
    padding-block: var(--pf-space-1);
  }
```

### 2.3 The heart's hit area (L4)
In the same block, change `button.pf-heart::after { inset: -9px -4px; }` (line 8729-8733) to `inset: -9px 0;`. The hit area then grows only vertically, so neighbouring hit areas keep the full row gap (8 or 14 px).

**Check:**
- **`.pf-iconbtn--sm`** is used for the Studio files and Unlink buttons. At 640 px and below, neighbours closer than 18 px would overlap by up to 9 px each. The Studio file rows already space them 8 px apart and the overlap is between two buttons of the same row, which DESIGN accepts. If a review finds a mis-tap, raise those rows' gap to `var(--pf-space-3)`.
- **`.pf-drop__clear`** stays out (it is absolutely positioned on the drop zone, and its 44 px box would cover the zone's own target).

## 3. Comment action names (M3)
In `CommentItem.tsx`:
- **Delete** (line 171-181): add `aria-label={\`${deleting ? "Deleting" : "Delete"} comment by ${name}\`}` and `aria-busy={deleting || undefined}`. Keep the visible text.
- **Report** (line 213-216): replace `targetLabel={\`comment by ${name}\`}` with `targetAuthor={name}` (§ 4.2), and add `ariaLabel={\`Report comment by ${name}\`}`.

Both names start with the visible word (WCAG 2.5.3). Don't change the order or the classes. F056 rewrites the row.

## 4. Report dialog (M4, L1)

### 4.1 Field-level validation (M4)
In `Report.tsx`:
1. **New export:** `export const REPORT_DETAILS_REQUIRED = "Describe the problem in Details.";`
2. **New state and ref:** `const [detailsError, setDetailsError] = useState<string | null>(null);` and `const detailsRef = useRef<HTMLTextAreaElement>(null);`. Reset `detailsError` to `null` in the `open` effect (line 244-249).
3. **In `submit`:** replace lines 257-259 with:
   ```ts
   if (reason === "other" && !details.trim()) {
     flushSync(() => setDetailsError(REPORT_DETAILS_REQUIRED));
     detailsRef.current?.focus();
     return;
   }
   ```
   Import `flushSync` from `react-dom`. Remove the old `setError("Please describe the problem.")`.
4. **Clearing:** clear the error (`setDetailsError(null)`) in the textarea's `onChange` and in each radio's `onChange`.
5. **The textarea** (line 314) gets:
   - `ref={detailsRef}`;
   - `aria-invalid={detailsError ? "true" : undefined}`;
   - `aria-describedby={detailsError ? \`${uid}-count ${uid}-details-error\` : \`${uid}-count\`}`.
6. **The counter span** (line 323) gets `id={\`${uid}-count\`}`.
7. **After the counter,** add `{detailsError && <p className="pf-field__error" id={\`${uid}-details-error\`}>{detailsError}</p>}`.

The form-level `Alert` (line 325) stays for server errors only.

### 4.2 The heading names the author (L1)
- `ReportDialogProps` and `ReportButton` gain `targetAuthor?: string` ("the item author's display name; the heading reads `Report {what} by {targetAuthor}`"). `ReportButton` passes it through.
- **The heading** (line 294-297):
  ```tsx
  <h2 id={`${uid}-title`}>
    Report {what}
    {targetAuthor ? ` by ${targetAuthor}` : null}
    {targetLabel ? <span className="pf-muted">: {targetLabel}</span> : null}
  </h2>
  ```
- **Callers:**
  - `PostCard.tsx:232`: `targetAuthor={name}`.
  - `PostThread.tsx:188`: `targetAuthor={name}`.
  - `CommentItem.tsx` (§ 3).
  - Games, collections, screenshots and profiles are unchanged.

**Result:** `Report comment by Sam`, `Report post by Mia`, `Report reply by Kai`, `Report game: Space Dodge`.

## 5. Settings (L8, part)
1. **`MutedList.tsx`:** export `MUTED_LIST_TITLE_ID = "pf-muted-list-title"` and use it at line 229.
2. **`SettingsPage.tsx:34-41`:** insert `{ id: MUTED_LIST_TITLE_ID, label: "Muted" }` after the Notifications entry. `OnThisPage` already lists only the targets that exist, so it disappears against servers without mutes.
3. **`styles.css`:** add `scroll-margin-top: calc(var(--pf-header-h) + 16px);` to `.pf-muted-list__title` (line 6393).
4. **`SettingsPage.tsx:232-236`:** change the bare `<div>` around `Upload avatar` to `<div className="pf-form__actions">`, so it is right-aligned like `Save profile`.

The heading's accessible name stays `Muted`. Three tests select `region`/`heading` `Muted`, so the count is deferred.

## 6. Copy and loading states (L5, L6, A1-L7, A1-L20)

### 6.1 Follow lists (L5)
- **`FollowListPage.tsx:60`:** `No followers yet` / `Not following anyone yet` (no full stop).
- **`FollowListPage.tsx:51`:** before the skeleton `<ul>`, add `<p className="pf-sr-only" role="status">{mode === "followers" ? "Loading followers" : "Loading following"}</p>`, in the same branch.

### 6.2 Feed description (L6)
`FeedPage.tsx:260`: `Posts, new games, collections and screenshots from people you follow.`

### 6.3 Skeleton status lines (A1-L20)
- **`GamePage.tsx`:** inside the skeleton container (line 397-411), add `<p className="pf-sr-only" role="status">Loading game</p>` as its first child.
- **`EditGamePage.tsx`:** inside the skeleton branch (line 64-70), add `<p className="pf-sr-only" role="status">Loading game</p>`.

### 6.4 Dashboard: one Upload button (A1-L7)
`DashboardPage.tsx:98`: `actions={data && total === 0 ? undefined : (<Link …>+ Upload a game</Link>)}`. While loading (no `data`), the header keeps the button. With no games, only the empty state's `Upload a game` shows.

## 7. Profile header order (L9)
`ProfileHeader.tsx:181-193`: in the not-blocked array, change `[Follow, copyLink, report, blockControls]` to `[Follow, copyLink, blockControls, report]`. The blocked view (`[blockControls, copyLink, report]`) is unchanged. The elements are keyed, so open dialogs keep their state.

## 8. Desktop (L10), desktop-dev
- **`apps/desktop/src/OfflineBanner.tsx:62`:** `aria-label="Dismiss server warning"`. Update `components.desktop.test.tsx:190`.
- **`apps/desktop/src/ServerForm.tsx:52`:** `…so you may need to log in again after switching.`

## 9. Carried audit-1 Lows

### 9.1 A decorative spinner inside busy buttons (A1-L19)
- **`common.tsx:9-10`:**
  ```tsx
  export function Spinner({ size = 20, label = "Loading", decorative = false }: { size?: number; label?: string; decorative?: boolean }) {
    if (decorative) return <span className="pf-spinner" style={{ width: size, height: size }} aria-hidden="true" />;
    return <span className="pf-spinner" style={{ width: size, height: size }} role="status" aria-label={label} />;
  }
  ```
- **Use it** in every `<Spinner size={14} … />` that is a direct child of a `<button>` or a `.pf-btn` link. `grep -n "Spinner size={14}"` finds 21 today, including:
  - `common.tsx:355` (ConfirmDialog);
  - `Block.tsx:402` (drop `label="Blocking"`);
  - `Report.tsx:332`, `PostThread.tsx:347`, the Settings `Save profile`, and `NotificationsPage.tsx` `Mark all as read` and `Load more`.
- **Each of those buttons** must also carry `aria-busy={busy || undefined}` (or the existing `aria-disabled`) while busy. Add it where it is missing.
- **Leave alone** spinners outside buttons (`PageLoading`, inline `Loading replies`).

### 9.2 The admin game badge (A1-L22)
`styles.css:3290-3293`: `.pf-badge--game { color: #c4b5ff; }`. The 7.67:1 owner-badge tint replaces `accent-2` at 3.92:1.

### 9.3 One reduced-motion check (A1-L23, motion part)
Replace the local checks with `scrollBehavior()` from `src/util.ts`:

| File | Line | Change |
|---|---|---|
| `PostThread.tsx` | 40-42, 463 | Delete `prefersReducedMotion`; use `behavior: scrollBehavior()` |
| `Comments.tsx` | 362 | Use `scrollBehavior()` |
| `HelpPage.tsx` | 224 | Use `scrollBehavior()` |
| `OnThisPage.tsx` | 17-18 | Use `behavior: scrollBehavior()` (import from `"../util"`; the file stays ASCII) |

The shared focus reset (the other half of A1-L23) is deferred (§ 11).

## 10. Tests to add
Every new test lives in `packages/ui/src/__tests__/`.

### 10.1 `design.polish2.test.ts` (new; reads `styles.css` like `design.polish1.test.ts`, with a copy of its local `block()` helper at line 25, or move that helper into a shared `cssTestUtils.ts` that both files import)
1. **Notification mute:**
   - `block(css, ".pf-notif__mute")` contains `min-height: 32px`;
   - a `@media (max-width: 640px)` section contains `.pf-notif__mute {` with `min-height: var(--pf-hit)`;
   - `block(css, ".pf-notif--page.pf-notif--mutable .pf-notif__link")` contains `padding-bottom: 48px`.
2. **Link buttons:** the 640 px section contains `.pf-blocked-item > .pf-linkbtn,`, `.pf-replies__more .pf-linkbtn,` and `.pf-comment-form__clear::after,`, and a block with `width: var(--pf-hit)`.
3. **Heart:** the 640 px section's `button.pf-heart::after` block contains `inset: -9px 0` and not `-4px`.
4. **Badge:** `block(css, ".pf-badge--game")` contains `#c4b5ff`.

### 10.2 `NotificationItem.polish2.test.tsx` (new)
- **Page variant:** a `postReply` item rendered with `showMute` and `onMute` has a button named `Mute this post` whose `aria-describedby` element's text contains the summary (`replied to your post`).
- **Panel variant:** the same item rendered `variant="panel"` has no element with id `pf-notif-text-{id}`.

### 10.3 `CommentItem.polish2.test.tsx` (new)
- **Signed in as someone else, with `canDelete`:** buttons named `Delete comment by Sam` and `Report comment by Sam`.
- **Deleting:** with `deleting`, the name is `Deleting comment by Sam` and `aria-busy="true"`.
- **Report heading:** clicking Report opens a dialog whose heading is `Report comment by Sam`.

### 10.4 `Report.polish2.test.tsx` (new)
1. **Other without details:** open the dialog, choose `Other`, press `Send report`.
   - `document.activeElement` is the Details textarea, with `aria-invalid="true"`;
   - its `aria-describedby` includes an element with text `Describe the problem in Details.`;
   - no `POST /api/reports` was made.
2. **Typing clears the error:** typing one character removes `aria-invalid` and the error.
3. **The counter** is always in the textarea's `aria-describedby`.
4. **Headings:** `targetAuthor="Mia"` with `targetType="post"` gives the heading `Report post by Mia`. `targetLabel="Space Dodge"` with `targetType="game"` gives `Report game: Space Dodge`.

### 10.5 Pages
- **`SettingsPage`:** with the mutes endpoint returning one row, the `On this page` nav contains a link `Muted`. Clicking it focuses `#pf-muted-list-title`.
- **`FollowListPage`:**
  - while loading, `role="status"` with text `Loading followers`;
  - the empty heading `No followers yet` (update `pages.f034.test.tsx:124`).
- **`DashboardPage`:** with `total: 0`, there is exactly one link named `Upload a game` (the empty state's), and no `+ Upload a game`.
- **`GamePage`:** while loading, `role="status"` with text `Loading game`.
- **`ProfileHeader`:** for another user (not blocked), the button order in `.pf-profile__actions` is Follow, Copy link, `Block @u`, Report.
- **`Spinner`:** `decorative` renders no `role="status"` and `aria-hidden="true"`. The ConfirmDialog confirm button's name while busy is exactly its `confirmLabel`.

## 11. Acceptance
Run from the repo root, chained with `&&`:

```sh
npm test -w @webgame/ui && npm test -w @webgame/ui && npm run typecheck -w @webgame/ui && npm run build:ui && npm run build:web && npm test -w @webgame/desktop
```

**Manual check:**

| Width | Page | Check |
|---|---|---|
| 375 | `/notifications` | `Mute this post` is a 44 px target in the bottom-right corner, and the text above it never runs under it. Tapping just above it opens the post; tapping it mutes. |
| 1280 | `/notifications` | The mute action is 32 px tall and lines up with the card's padding. |
| 375 | `/p/{id}` after blocking a reply's author | `Show reply` is easy to tap, and a long username wraps instead of being cut. |
| 375 | a comment reply form | The ✕ next to "Replying to @u" responds to a thumb tap. |
| any | Report → Other → Send report | Focus lands in Details, and a screen reader reads "Describe the problem in Details." |
| any | `/settings` | `Muted` is in "On this page" and jumps to the list. `Upload avatar` is right-aligned. |
| desktop | offline banner | The ✕ is announced as "Dismiss server warning". |

**After the round:** ux-designer removes the *(proposed, UI-POLISH-2)* markers in DESIGN.md. frontend-dev doesn't edit DESIGN.md.

## 12. Deferred
| Id | Who | What |
|---|---|---|
| M1, M2, M6, L7 | product-planner, then frontend-dev | F056 item actions menu ([design](F056-item-actions-menu.md)) |
| L8 (count) | frontend-dev | A `Muted {n}` count, with the three `Muted` region/heading tests |
| A1-L2 | frontend-dev | Profile and game page button sizes (a profile `⋯` menu after F056) |
| A1-L3, A1-L4 | frontend-dev | Token, `!important` and off-scale breakpoint migration as components are touched |
| A1-L23 (focus) | frontend-dev | `.pf-app [tabindex="-1"]:focus:not(:focus-visible)` and delete the per-component copies (update `review9.test.tsx:287-294`) |

## Implementation notes (as shipped, 2026-12-22)
- **§ 1-7 and § 9** by frontend-dev, **§ 8** by desktop-dev. UI 2532 tests (258 files), desktop 224.
- **§ 9.1 went wider than size 14:** every spinner directly inside a button is decorative and its button sets `aria-busy` (Load more / Show more, Undo, Retry, Reload, Download, Studio camera, VersionHistory Save, Create and add, the screenshot dialog's Post). Spinners outside buttons are unchanged. The busy F053 Save is now named exactly "Save".
- **§ 7** is covered by the updated `ProfileHeader.f042` and `ProfilePage.f028` tests (no new file).
- **Not done:** Settings `Save profile` gains `aria-busy` but still uses `disabled` (out of scope).
- The DESIGN.md "(proposed, UI-POLISH-2)" markers are removed; the F056 ones stay until F056 ships.
