# UI-POLISH-1: overflow, game page order, contrast, touch and focus

- **Status:** ready for frontend-dev.
- **Size:** M, one frontend round. Mostly `styles.css`, with small changes to eight components or pages.
- **Areas:** frontend only. Backend, engine and desktop are unchanged. Desktop follow-ups are listed in § 14.
- **Source:** [AUDIT-2026-12-18-1](AUDIT-2026-12-18-1.md). The rules are in [DESIGN.md](../DESIGN.md).

**Fixes in this round:**

| Severity | Findings |
|---|---|
| H | H1, H2, H3, H4, H5 |
| M | M1, M2, M3, M4, M5, M6, M7, M8, M11, M12, M13 |
| L | L5, L9, L10, L11, L12, L14 (part), L17, L18, L21 |

**Deferred:** M9, M10, L1–L4, L6–L8, L13, L15, L16, L19, L20, L22 and L23 (§ 14).

**Constraints:**
- No new dependencies.
- No API change.
- No migration.
- New UI files are ASCII-only. Non-ASCII text in new code is built with `String.fromCodePoint`. Existing files keep their current characters.

## 0. Read first

### 0.1 Desktop test impact
**No selector used by `apps/desktop/src/__tests__` changes.** These were checked:
- `main h1` and the text `Browse games`: the Browse `h1` keeps its markup and text; only its CSS size changes.
- `.pf-creators h1` and the `Creators` / `Recently active` link texts: Creators only loses three CSS lines.
- `main a.pf-chip`: tag chips are unchanged.
- `.pf-post__pinned`, `.pf-tag-tile`, `.pf-alert--error`, `[role="alert"]`, `[role="status"]` and `label[for="pf-search-input"]`: untouched.
- The footer and menu-sheet link texts: untouched.
- `Copy link` (matched with "includes"): untouched.

The game page DOM changes in § 5.2. No desktop test selects `.pf-gamepage*`; only two UI tests do, and both keep passing.

Still run `npm test -w @webgame/desktop` (the push gate).

### 0.2 UI tests whose expectations change
Update these in the same round. The reasons are in § 9 to § 11.

| Test file | Why |
|---|---|
| `CollectionPage.test.tsx` | `This collection is empty`, `Edit` / `Report` names without glyphs |
| `CreatorsPage.test.tsx` | `No creators yet`, `No more creators` |
| `FeedPage.test.tsx`, `FeedPage.f015.test.tsx`, `FeedPage.f021.test.tsx`, `FeedPage.f030.test.tsx` | empty titles, `Write a post` name |
| `NotificationsPage.test.tsx`, `NotificationBell.test.tsx` | `No unread notifications`, `You're all caught up` |
| `PlayHistoryPage.test.tsx`, `TagPage.test.tsx`, `SearchPage.test.tsx` | `No more games`, `No more results` |
| `ScreenshotGallery.test.tsx`, `review9.test.tsx` | empty-title strings they assert (re-run; update only where they assert the trailing full stop) |
| `ScreenshotDialog.test.tsx` | `Log in to post` |
| `PostAboutThis.f030.test.tsx`, `PostCard.f031.test.tsx`, `ProfilePage.f028.test.tsx`, `ProfileHeader.f042.test.tsx` | names without glyphs |
| `EditGamePage.f020.test.tsx` | `Back to the game` (if asserted) |

### 0.3 Files touched
**Styles:** `packages/ui/src/styles.css`.

**Code:**
- `src/util.ts`
- `src/components/Tabs.tsx`, `common.tsx`, `GameFields.tsx`, `ProfileHeader.tsx`, `PostAboutThis.tsx`, `ControlsSummary.tsx`, `ScreenshotLightbox.tsx`, `ScreenshotDialog.tsx`, `NotificationBell.tsx`
- `src/pages/GamePage.tsx`, `EditGamePage.tsx`, `GameStatsPage.tsx`, `UploadPage.tsx`, `AuthPages.tsx`, `CollectionPage.tsx`, `CreatorsPage.tsx`, `FeedPage.tsx`, `NotificationsPage.tsx`, `PlayHistoryPage.tsx`, `SearchPage.tsx`, `TagPage.tsx`, `HomePage.tsx`, `HelpPage.tsx`

**Tests:** § 12.

## 1. Tokens (no visual change)
Add this block to `:root` (`styles.css`), directly after `--pf-max: 1240px;` (line 31):

```css
  /* UI-POLISH-1: design tokens (docs/DESIGN.md section 2). */
  --pf-on-accent: #1a0a00;
  --pf-on-success: #04221a;
  --pf-danger-strong: #d42a42;
  --pf-danger-strong-hover: #c42a40;
  --pf-danger-text: #ff8a98;
  --pf-border-input: #5d6491;
  --pf-radius-pill: 999px;
  --pf-space-1: 4px;
  --pf-space-2: 8px;
  --pf-space-3: 12px;
  --pf-space-4: 16px;
  --pf-space-5: 20px;
  --pf-space-6: 24px;
  --pf-space-8: 32px;
  --pf-space-12: 48px;
  --pf-fs-min: 0.72rem;
  --pf-fs-caption: 0.76rem;
  --pf-fs-small: 0.82rem;
  --pf-fs-ui: 0.88rem;
  --pf-fs-panel: 1.05rem;
  --pf-fs-lead: 1.06rem;
  --pf-fs-section: 1.3rem;
  --pf-fs-h1-compact: 1.5rem;
  --pf-fs-h1: clamp(1.6rem, 3vw, 2.2rem);
  --pf-fs-display: clamp(2rem, 5vw, 3.4rem);
  --pf-z-header: 40;
  --pf-z-popover: 45;
  --pf-z-skiplink: 100;
  --pf-z-sheet: 800;
  --pf-z-modal: 900;
  --pf-z-toast: 1000;
  --pf-dur-fast: 120ms;
  --pf-dur: 180ms;
  --pf-dur-slow: 320ms;
  --pf-ease: ease-out;
  --pf-hit: 44px;
```

Then switch these existing declarations to the tokens. The values are identical:
- `.pf-btn--primary` (line 460): `color: var(--pf-on-accent);`
- `.pf-card__play` (line 1205): `color: var(--pf-on-accent);`
- `.pf-pagination__num.is-current` (line 1352): `color: var(--pf-on-accent);`
- `.pf-btn--run` (line 3250): `color: var(--pf-on-success);`
- `.pf-btn--danger-text` (line 5911): `color: var(--pf-danger-text);`
- `.pf-app h1` (line 84): `font-size: var(--pf-fs-h1);`

Don't migrate other raw values in this round.

## 2. Contrast

### 2.1 Filled danger button (H5)
Replace `styles.css:481-485` with:

```css
.pf-modal .pf-btn--danger {
  background: var(--pf-danger-strong);
  border-color: transparent;
  color: #fff;
}
/* More specific than .pf-btn--danger:hover (line 478), so the fill stays filled under the pointer. */
.pf-modal .pf-btn--danger:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--pf-danger-strong-hover);
}
```

- White on `#d42a42` is 4.99:1. White on `#c42a40` is 5.60:1.
- This affects every `ConfirmDialog danger`, the Block dialog and the Report dialog. The Report dialog's button variant changes later, in L8.

### 2.2 Input borders (M5)
| Rule | Line | Before | After |
|---|---|---|---|
| `.pf-search input` | 272 | `border: 1px solid var(--pf-border);` | `border: 1px solid var(--pf-border-input);` |
| `.pf-input` | 580 | `border: 1px solid var(--pf-border-strong);` | `border: 1px solid var(--pf-border-input);` |
| `.pf-search-page__form input` | 7379 | `border: 1px solid var(--pf-border);` | `border: 1px solid var(--pf-border-input);` |

The resulting contrast is 3.30:1 on `bg-2`, 3.12:1 on `surface` and 3.45:1 on `bg`. Focus and invalid states are unchanged: `accent-2` and `danger` override `border-color`.

### 2.3 Comment Report link (M11)
- Delete `opacity: 0.6;` from `.pf-comment__report` (line 3128).
- Delete the whole rule `.pf-comment:hover .pf-comment__report, .pf-comment__report:focus-visible { opacity: 1; }` (lines 3130-3133).

The link stays `--pf-muted`, which is 5.72:1.

### 2.4 Avatar initials (L21)
In `components/common.tsx:232`, change `background: \`hsl(${hue} 55% 35%)\`` to `background: \`hsl(${hue} 55% 30%)\``. The worst hue (yellow) goes from 3.65:1 to 4.72:1, and no hue fails.

## 3. Tabs, toggles and nav: no overflow and a visible selected state (H1, H2, M2, L5)

### 3.1 Overflow
Add this after the `.pf-tabpanel` rules (around line 1167):

```css
/* UI-POLISH-1 section 3: a tab row never widens the page (DESIGN.md 4.6). */
.pf-tabs {
  max-width: 100%;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  scrollbar-width: thin;
}
.pf-tab {
  flex: none;
  white-space: nowrap;
}
/* Inside the scrolling track the ring is drawn inward, so it is never clipped. */
.pf-tabs .pf-tab:focus-visible {
  outline-offset: -2px;
}
```

**Delete the overrides that this rule replaces:**
- **Creators:** in `styles.css:3809-3816`, delete the `.pf-creators .pf-tabs { … }` and `.pf-creators .pf-tab { white-space: nowrap; }` rules entirely.
- **Tag page:** in `styles.css:7760-7771`, keep only `.pf-tag-page__sorts { margin: 8px 0 16px; }`. Delete its `max-width`, `overflow-x` and `scrollbar-width` lines, the `.pf-tag-page__sorts::-webkit-scrollbar` rule and the `.pf-tag-page__sorts .pf-tab` rule.
- **Search:** in the `@media (max-width: 860px)` block at `styles.css:7672-7685`:
  - keep `.pf-search__tabs { display: flex; white-space: nowrap; width: max-content; }`;
  - delete `overflow-x: auto;` and `scrollbar-width: none;`;
  - delete the `.pf-search__tabs::-webkit-scrollbar` rule and the `.pf-search__tabs .pf-tab { flex: none; }` rule.
- **Leaderboard:** `.pf-lb__tabs .pf-tab { flex: 1 }` (line 1625) stays. It is more specific than `.pf-tab { flex: none }`, so the leaderboard keeps equal-width tabs.

### 3.2 Selected state
Replace `.pf-tab.is-active` (line 1157) with:

```css
.pf-tab.is-active,
.pf-tab[aria-pressed="true"],
.pf-tab[aria-current="page"] {
  background: var(--pf-surface-3);
  color: var(--pf-text);
  /* Not colour only (WCAG 1.4.1): a 2 px accent bar, 5.49:1 against surface-3. */
  box-shadow: inset 0 -2px 0 var(--pf-accent);
}
```

- `.pf-profile-tabs .pf-tab.is-active` (line 2184) only sets a background and colour, so it inherits the bar. Leave it.
- `.pf-segmented .pf-tab[aria-pressed="true"]` (line 5556) already has the same bar plus weight 700. Leave it.

**Header nav, menu sheet and user menu:**
- Add `box-shadow: inset 0 -2px 0 var(--pf-accent);` to `.pf-header__nav nav a.active` (line 219).
- Add `box-shadow: inset 3px 0 0 var(--pf-accent);` to `.pf-sheet nav a.active, .pf-sheet nav a[aria-current="page"]` (line 7174).
- Add `box-shadow: inset 3px 0 0 var(--pf-accent);` to the existing `.pf-usermenu__menu a.active` rule (lines 350-352).

### 3.3 Scroll the selected item into view (component change)
**`src/util.ts`.** Add next to `scrollBehavior()`:

```ts
/**
 * UI-POLISH-1: scrolls `container` sideways (never vertically, never the page) so `child` is fully visible, with
 * `margin` px to spare. No-op when either is missing or nothing overflows.
 */
export function revealInline(container: HTMLElement | null | undefined, child: HTMLElement | null | undefined, margin = 8): void {
  if (!container || !child || container.scrollWidth <= container.clientWidth) return;
  const c = container.getBoundingClientRect();
  const r = child.getBoundingClientRect();
  if (r.left < c.left) container.scrollLeft -= c.left - r.left + margin;
  else if (r.right > c.right) container.scrollLeft += r.right - c.right + margin;
}
```

**`src/components/Tabs.tsx`:**
- **`Tabs`:** add `const listRef = useRef<HTMLDivElement>(null);` and `ref={listRef}` on the `role="tablist"` div. Then add:
  ```ts
  useLayoutEffect(() => revealInline(listRef.current, refs.current.get(value) ?? null), [value]);
  ```
- **`ToggleGroup`:** add `ref={groupRef}` on the `role="group"` div. Then add:
  ```ts
  useLayoutEffect(() => revealInline(groupRef.current, groupRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? null), [value]);
  ```
- **No focus change and no vertical scroll.** The SearchPage `scrollIntoView({ block: "nearest", inline: "nearest" })` at `SearchPage.tsx:226` can stay. It may be switched to `revealInline(el.parentElement, el)` (optional, same behaviour without a vertical scroll).

## 4. Touch targets (M3)
Add this at the end of `styles.css`, before the `forced-colors` block:

```css
/* UI-POLISH-1 section 4: 44 px hit areas on touch-size screens (DESIGN.md 5.5). */
@media (max-width: 860px) {
  .pf-header .pf-iconbtn,
  .pf-header .pf-btn--sm {
    min-width: var(--pf-hit);
    min-height: var(--pf-hit);
  }
}
@media (max-width: 640px) {
  .pf-btn {
    min-height: var(--pf-hit);
  }
  .pf-iconbtn:not(.pf-iconbtn--sm):not(.pf-drop__clear) {
    min-width: var(--pf-hit);
    min-height: var(--pf-hit);
  }
  .pf-tab {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: var(--pf-hit);
  }
  .pf-chip {
    min-height: 36px; /* + the 8 px .pf-chips gap = a 44 px pitch */
  }
  .pf-comment__actions .pf-linkbtn,
  .pf-post__actions .pf-linkbtn {
    display: inline-flex;
    align-items: center;
    min-height: var(--pf-hit);
  }
  .pf-comment__actions {
    row-gap: 0;
  }
  /* The heart pill stays 26 px tall visually; its hit area grows to 44 px inside the (now 44 px) action row. */
  button.pf-heart {
    position: relative;
  }
  button.pf-heart::after {
    content: "";
    position: absolute;
    inset: -9px -4px;
  }
}
```

- **What this changes:** `min-height` overrides the fixed `height` of `.pf-btn` (40) and `.pf-btn--sm` (32) without shrinking larger custom buttons. Examples are the 48 px search button and `--lg`.
- **Not in this round:**
  - `.pf-iconbtn--sm` (Studio files, Unlink);
  - `.pf-drop__clear`, which is absolutely positioned on the drop zone;
  - `.pf-toast__close`.

  These are noted as follow-ups.

## 5. Game page (H3, H4, M8)

### 5.1 The action row
**`styles.css:2888`.** Add `flex-wrap: wrap;` to `.pf-gamepage__actions`:

```css
.pf-gamepage__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
```

**`pages/GamePage.tsx`:**
- **Remove Report from the row:** delete lines 442-446, the `ReportButton` inside `.pf-gamepage__actions`. The row becomes Favorite, + Collection, Post about this and Mute notifications.
- **Add Report to the Game info panel:** in the `section` with `aria-label="Game info"` (line 482), after the `</dl>`, add:
  ```tsx
  {!game.isOwner && (
    <p className="pf-gamepage__report">
      <ReportButton targetType="game" targetId={game.id} targetLabel={game.title}>
        Report this game
      </ReportButton>
    </p>
  )}
  ```
  - `ReportButton`'s default class is `pf-linkbtn`.
  - The accessible name is `Report this game`.
  - Signed-out behaviour is unchanged (the `Log in to report content` toast).
- **CSS:**
  ```css
  .pf-gamepage__report {
    margin: var(--pf-space-3) 0 0;
  }
  ```

### 5.2 Comments after the sidebar
**`pages/GamePage.tsx`:**
- Move `<Comments gameId={game.id} isGameOwner={game.isOwner} focusCommentId={focusCommentId} />` (line 467) out of `.pf-gamepage__main`.
- Put it in a new wrapper placed **after** `</aside>` and **before** `<RelatedGames>`:
  ```tsx
  <div className="pf-gamepage__community">
    <Comments gameId={game.id} isGameOwner={game.isOwner} focusCommentId={focusCommentId} />
  </div>
  ```
- `AttachedPosts` stays in `main`. `AttachedPosts.test.tsx:259` asserts that.
- The loading skeleton branch (lines 397-411) is unchanged.

**`styles.css`:**
- Replace `.pf-gamepage` (line 1361) with:
  ```css
  .pf-gamepage {
    grid-template-columns: minmax(0, 1fr) 340px;
    grid-template-areas:
      "main side"
      "community side"
      "related related";
    align-items: start;
  }
  .pf-gamepage__main {
    grid-area: main;
  }
  .pf-gamepage__side {
    grid-area: side;
  }
  .pf-gamepage__community {
    grid-area: community;
    min-width: 0;
  }
  .pf-gamepage > .pf-related {
    grid-area: related;
  }
  ```
- In `@media (max-width: 1000px)` (line 2647), replace the `.pf-gamepage` rule with:
  ```css
  .pf-gamepage {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas:
      "main"
      "side"
      "community"
      "related";
  }
  ```

**Result:**
- **Wide (above 1000 px):** looks as it does today. The comments sit under the game content in the left column, and the sticky sidebar spans both rows.
- **1000 px and below:** the order is the game, then Rating, Leaderboard, Game info (and Owner actions), then the comments, then "More like this".
- **Tab order** follows the DOM: main, sidebar, comments.
- **Focus rules:** the F006 `?comment=` permalink focus and the F048 opt-out are unchanged, because the `Comments` component is the same.

## 6. Typography (M1, M12)

### 6.1 Page titles
| Rule | Line | New `font-size` |
|---|---|---|
| `.pf-app h1` | 84 | `var(--pf-fs-h1)` (§ 1) |
| `.pf-browse h1.pf-section-title` | 6892 | `var(--pf-fs-h1) !important` (keeps `!important`: it overrides `.pf-section-title`'s `!important`) |
| `.pf-gamepage__title` | 1375 | `var(--pf-fs-h1) !important` |
| `.pf-collection-head__title` | 5869 | `var(--pf-fs-h1)` (keep `line-height: 1.15`) |
| `.pf-auth__card h1` | 2310 | `var(--pf-fs-h1-compact) !important` (same value as today) |
| `.pf-studio__title h1` | 3237 | `var(--pf-fs-h1-compact)` (1.4 → 1.5rem) |
| `.pf-hero h1` | 973 | `var(--pf-fs-display) !important` (same value as today) |

### 6.2 `h1` inside an empty state (for § 11)
Add next to `.pf-empty h3` (line 953):

```css
.pf-empty h1 {
  margin: 0;
  font-size: var(--pf-fs-h1-compact);
}
```

### 6.3 Minimum text size
Set `font-size: var(--pf-fs-min);` (0.72rem) on:

| Selector | Line | Was |
|---|---|---|
| `.pf-lb__head` | 1637 | 0.7rem |
| `.pf-badge.pf-badge--creator` | 1787 | 0.64rem |
| `.pf-editor__hint kbd` | 3449 | 0.7rem |
| `.pf-shot-tray__tag` | 4482 | 0.68rem |
| `.pf-shot-badge` | 4496 | 0.7rem |
| `.pf-bell__badge` | 5214 | 0.68rem |
| `.pf-badge.pf-badge--pinned, .pf-badge.pf-badge--locked` | 5585 | 0.64rem |
| `.pf-post-images__alt, .pf-post-composer__alt` | 7905 | 10px |

- **Not changed:** these are icons or SVG, so they are on the allow-list in § 12.1:
  - `.pf-ach-icon__lock` (2970);
  - `.pf-badge--locked > span[aria-hidden="true"]` (5600);
  - `.pf-chart__tick` (3032, SVG 11px).
- **Check:** the 18 px badge heights still fit 0.72rem (11.5 px) text, and the 19 px bell badge still fits two digits.

## 7. Dialogs scroll inside themselves (M4)
Add three lines to `.pf-modal` (line 2576), after `box-shadow`:

```css
  max-height: calc(100vh - 32px);
  max-height: calc(100dvh - 32px);
  overflow-y: auto;
  overscroll-behavior: contain;
```

- `.pf-modal--wide` and the dialog-specific rules keep their own values, which are the same or larger.
- **Check:** at 667 × 375 (landscape), the Report dialog scrolls and both `Cancel` and `Send report` are reachable. Focus trapping is unchanged.

## 8. Focus, forced colours and motion (M6, L17, L18)

### 8.1 Text field focus survives forced colours
In these three rules, replace `outline: none;` with `outline: 2px solid transparent; outline-offset: 2px;` and keep everything else:
- `.pf-search input:focus` (line 279)
- `.pf-input:focus` (line 589)
- `.pf-search-page__form input:focus` (line 7385)

### 8.2 Selected states in forced colours
Add to the existing `@media (forced-colors: active)` block (line 8509):

```css
  .pf-tab.is-active,
  .pf-tab[aria-pressed="true"],
  .pf-tab[aria-current="page"],
  .pf-header__nav nav a.active,
  .pf-sheet nav a[aria-current="page"],
  .pf-usermenu__menu a.active {
    outline: 2px solid Highlight;
    outline-offset: -2px;
  }
```

### 8.3 Muted-list heading focus (L17)
In `styles.css:6315`, change `.pf-muted-list__title:focus {` to `.pf-muted-list__title:focus:not(:focus-visible) {`.

### 8.4 Reduced motion safety net (L18)
In the `@media (prefers-reduced-motion: reduce)` block at line 2635, change the selector list to:

```css
  .pf-app *,
  .pf-toasts,
  .pf-toasts *,
  .pf-modal-backdrop,
  .pf-modal-backdrop * {
```

## 9. Copy (L9, L10, L11, L12, L14)

### 9.1 Empty-state titles: drop the trailing full stop
| File:line | Before | After |
|---|---|---|
| `CollectionPage.tsx:431` | `This collection is empty.` | `This collection is empty` |
| `CreatorsPage.tsx:88` | `No creators yet.` | `No creators yet` |
| `CreatorsPage.tsx:96` | `No more creators.` | `No more creators` |
| `FeedPage.tsx:279` | `No posts yet.` | `No posts yet` |
| `FeedPage.tsx:285` | `No new games from people you follow yet.` | `No new games from people you follow yet` |
| `FeedPage.tsx:288` | `No collection updates yet.` | `No collection updates yet` |
| `FeedPage.tsx:295` | `No screenshots yet.` | `No screenshots yet` |
| `NotificationsPage.tsx:226` | `No unread notifications.` | `No unread notifications` |
| `NotificationsPage.tsx:228` | `You're all caught up.` | `You're all caught up` |
| `NotificationBell.tsx:129` | `You're all caught up.` | `You're all caught up` |
| `PlayHistoryPage.tsx:271` | `No more games.` | `No more games` |
| `SearchPage.tsx:353` | `No more results.` | `No more results` |
| `TagPage.tsx:109` | `No more games.` | `No more games` |

Body sentences keep their full stops.

### 9.2 Log in, not Sign in
| File:line | Before | After |
|---|---|---|
| `ScreenshotDialog.tsx:214` | `Sign in to post` | `Log in to post` |
| `ScreenshotDialog.tsx:235` (`title`) | `Sign in to post` | `Log in to post` |
| `HelpPage.tsx:66` | `Sign in so your scores count.` | `Log in so your scores count.` |

### 9.3 US spelling
`HomePage.tsx:87`: `rate your favourites` → `rate your favorites`.

### 9.4 Decorative glyphs out of accessible names
Wrap each glyph in `<span aria-hidden="true">…</span>`, followed by a space and the word. The visible text is unchanged. The accessible name becomes the word alone.

| File:line | Visible | Accessible name after |
|---|---|---|
| `CollectionPage.tsx:377` | `✎ Edit` | `Edit` |
| `CollectionPage.tsx:387` | `⚑ Report` | `Report` |
| `ScreenshotLightbox.tsx:152` | `⚑ Report` | `Report` |
| `PostAboutThis.tsx:14` | `✎ Post about this` | `Post about this` |
| `GamePage.tsx:206` | `✎ Edit details` | `Edit details` |
| `GamePage.tsx:209` | `✎ Open in Studio` | `Open in Studio` |
| `EditGamePage.tsx:246` | `✎ Open in Studio` | `Open in Studio` |
| `FeedPage.tsx:249` | `✎ Write a post` | `Write a post` |
| `ControlsSummary.tsx:41` | `⌨ Customize` | `Customize` |
| `ProfileHeader.tsx:23` | `REPORT_TEXT` string | replaced by JSX (below) |

In `ProfileHeader.tsx`, replace the `REPORT_TEXT` string with:

```tsx
const FLAG = String.fromCodePoint(0x2691);
const REPORT_LABEL = (
  <>
    <span aria-hidden="true">{FLAG}</span> Report
  </>
);
```

Use it as the `ReportButton` children (line 87). `GamePage.tsx:444` is removed in § 5.1.

### 9.5 Back to the game
`EditGamePage.tsx:73`: `Back to game` → `Back to the game` (it matches `GameStatsPage.tsx:37`).

## 10. Form errors tied to fields; focus on the first invalid field (M7)

### 10.1 `components/GameFields.tsx`
**Title input** (line 25):
- add `aria-describedby={errors.title ? "pf-game-title-error" : undefined}`;
- give its error span `id="pf-game-title-error"`.

**Tags input** (line 58):
- set `aria-describedby={errors.tags ? "pf-game-tags-hint pf-game-tags-error" : "pf-game-tags-hint"}`;
- give its error span `id="pf-game-tags-error"`.

**New export:**

```ts
/** UI-POLISH-1: focuses the first field with an error (title, then tags); no-op when there is none. */
export function focusFirstGameFieldError(errors: Partial<Record<keyof GameFieldValues, string>>): void {
  const id = errors.title ? "pf-game-title" : errors.tags ? "pf-game-tags" : null;
  if (id) document.getElementById(id)?.focus();
}
```

### 10.2 `pages/UploadPage.tsx` and `pages/EditGamePage.tsx`
1. Replace `setFieldErrors(errs);` with `flushSync(() => setFieldErrors(errs));` (`import { flushSync } from "react-dom"`), so `aria-describedby` and the error are in the DOM before focus moves.
2. In the `if (Object.keys(errs).length)` branch, call `focusFirstGameFieldError(errs)` before returning.

The lines are `UploadPage.tsx:43-44` and `EditGamePage.tsx:86-87`.

### 10.3 `pages/AuthPages.tsx` (Register)
**Username:**
- the message span (line 117) gets `id="pf-reg-username-msg"`;
- the input gets `aria-describedby="pf-reg-username-msg"` (always: it is the hint or the error).

**Email:**
- the error span (line 124) gets `id="pf-reg-email-error"`;
- the input gets `aria-describedby={touched && emailErr ? "pf-reg-email-error" : undefined}`.

**Password:**
- the message span (line 131) gets `id="pf-reg-password-msg"`;
- the input gets `aria-describedby="pf-reg-password-msg"`.

**Submit:** replace `setTouched(true); if (usernameErr || emailErr || passwordErr) return;` with:

```ts
flushSync(() => setTouched(true));
const firstInvalid = usernameErr ? "pf-reg-username" : emailErr ? "pf-reg-email" : passwordErr ? "pf-reg-password" : null;
if (firstInvalid) {
  document.getElementById(firstInvalid)?.focus();
  return;
}
```

## 11. Owner-only pages get an `h1` (M13)

**`components/common.tsx`, `EmptyState`:**
- widen `headingLevel?: 2 | 3` to `headingLevel?: 1 | 2 | 3`;
- `const Heading = headingLevel === 1 ? "h1" : headingLevel === 2 ? "h2" : "h3";`;
- update the doc comment: `1 when the state is the whole page (no other h1)`.

Leave `ErrorState`'s prop type as `2 | 3`.

**Pages:**
- `EditGamePage.tsx:73`: `<EmptyState headingLevel={1} icon="🔒" title="Not your game" …>` (copy from § 9.5).
- `GameStatsPage.tsx:32`: `<EmptyState headingLevel={1} icon="🔒" title="Only the owner can see these stats" …>`.

**Result:** F048 now focuses these `h1`s after navigation, as on every other page. The CSS is in § 6.2.

## 12. Tests to add
Every new test lives in `packages/ui/src/__tests__/`.

### 12.1 `design.polish1.test.ts` (new; reads `styles.css` from disk like `review9.test.tsx:287`)
**Helpers:**
- `block(css, selector)` returns the declarations between the `{` that follows the first exact `selector + " {"` and its matching `}`.
- `contrast(a, b)` uses the WCAG relative-luminance formula on `#rrggbb`.
- `rootToken(name)` reads `--name: value;` from the first `:root {` block.

**Assertions:**
1. **Tokens:** `:root` defines every token in § 1 with exactly the value given.
2. **Contrast, computed from `rootToken`:**
   - `--pf-text`, `--pf-text-2` and `--pf-muted` are at least 4.5 on each of `--pf-bg`, `--pf-bg-2`, `--pf-surface`, `--pf-surface-2` and `--pf-surface-3`;
   - `#ffffff` is at least 4.5 on `--pf-danger-strong` and on `--pf-danger-strong-hover`;
   - `--pf-on-accent` is at least 4.5 on `--pf-accent`;
   - `--pf-border-input` is at least 3 on `--pf-bg`, `--pf-bg-2` and `--pf-surface`;
   - `--pf-accent` is at least 3 on `--pf-surface-3` (the selected bar).
3. **Danger:**
   - `block(css, ".pf-modal .pf-btn--danger")` contains `var(--pf-danger-strong)`;
   - `css` contains `.pf-modal .pf-btn--danger:hover:not(:disabled):not([aria-disabled="true"]) {`.
4. **Tabs:**
   - `block(css, ".pf-tabs")` (the **last** occurrence) contains `overflow-x: auto` and `max-width: 100%`;
   - `css` contains `.pf-tab.is-active,\n.pf-tab[aria-pressed="true"],\n.pf-tab[aria-current="page"] {`, and that block contains `inset 0 -2px 0 var(--pf-accent)`;
   - `css` does not contain `.pf-creators .pf-tabs {` or `.pf-tag-page__sorts::-webkit-scrollbar`.
5. **Game page:**
   - `block(css, ".pf-gamepage__actions")` contains `flex-wrap: wrap`;
   - `css` contains `grid-template-areas:` with `"community side"`.
6. **Dialogs:** `block(css, ".pf-modal")` contains `max-height: calc(100dvh - 32px)` and `overflow-y: auto`.
7. **Focus:**
   - each of `.pf-input:focus`, `.pf-search input:focus` and `.pf-search-page__form input:focus` contains `outline: 2px solid transparent` and not `outline: none`;
   - the `@media (forced-colors: active)` section contains `.pf-tab.is-active`;
   - `css` contains `.pf-muted-list__title:focus:not(:focus-visible) {` and not `.pf-muted-list__title:focus {`.
8. **Motion:** the reduce block at the "Animations" section lists `.pf-modal-backdrop,` and `.pf-toasts,` as selectors of their own.
9. **Type floor:**
   - every `font-size: Xrem` with X < 0.72 and every `font-size: Npx` with N < 11.52 sits in a block whose selector is on the allow-list: `.pf-ach-icon__lock`, `.pf-badge--locked > span[aria-hidden="true"]` and `.pf-chart__tick`;
   - `em` values and `var()` are ignored.
10. **Touch:** a `@media (max-width: 640px)` section contains `.pf-btn {` with `min-height: var(--pf-hit)`, and `.pf-tab {` with `min-height: var(--pf-hit)`.

### 12.2 `util.polish1.test.ts` (new): `revealInline`
For each case, stub `scrollWidth`, `clientWidth`, `scrollLeft` and `getBoundingClientRect` with `Object.defineProperty`:
1. **Null arguments:** a null container or child does nothing.
2. **No overflow:** with `scrollWidth === clientWidth`, `scrollLeft` is unchanged.
3. **Child past the right edge:** container `{left: 0, right: 300}`, child `{left: 280, right: 380}`, so `scrollLeft` grows by 88 (80 + 8).
4. **Child past the left edge:** container `{left: 0, right: 300}`, child `{left: -50, right: 30}`, so `scrollLeft` shrinks by 58.
5. **No page scroll:** spy on `window.scrollTo` and `Element.prototype.scrollIntoView`; neither is called.

### 12.3 `Tabs.test.tsx` (extend)
1. **`Tabs` on mount:** with the stubbed overflowing tablist and the selected tab beyond the right edge, the tablist's `scrollLeft` increases. Changing `value` with ArrowRight runs it again.
2. **`ToggleGroup`:** the same for the `aria-pressed="true"` button.
3. **No overflow:** `scrollLeft` stays 0.

### 12.4 `GamePage.polish1.test.tsx` (new; mocked client like `GamePage.f013.test.tsx`)
1. **DOM order:** `.pf-gamepage__main` comes before `aside.pf-gamepage__side`, which comes before `.pf-gamepage__community`, which comes before `.pf-related`. Use `compareDocumentPosition`.
2. **Comments:** the comments section's heading is inside `.pf-gamepage__community`.
3. **Report for a non-owner:** signed in, there is no button named `Report` or `⚑ Report` inside `.pf-gamepage__actions`. A button named `Report this game` is inside `section[aria-label="Game info"]`.
4. **Report for the owner:** there is no `Report this game`.
5. **Signed out:** `Report this game` is present. Clicking it shows the `Log in to report content` toast (existing behaviour).

### 12.5 Forms
- **`UploadPage`** (extend an existing upload test or add `UploadPage.polish1.test.tsx`):
  - Submit with an empty title. `document.activeElement` is `#pf-game-title`, `aria-invalid="true"`, and `aria-describedby` = `pf-game-title-error`, whose text is `Title is required.`.
  - With a valid title and a 25-character tag, focus is on `#pf-game-tags`, and `aria-describedby` = `pf-game-tags-hint pf-game-tags-error`.
- **`EditGamePage.f020.test.tsx`** (extend): clear the title and Save. Focus is on `#pf-game-title`.
- **`AuthPages.polish1.test.tsx`** (new):
  - Register submitted empty focuses `#pf-reg-username`. Its `aria-describedby` element's text is `3–24 characters: letters, numbers and underscores.`
  - With a valid username and the email `x`, it focuses `#pf-reg-email`, described by `pf-reg-email-error` (`Enter a valid email address.`).
  - The password input is always described by `pf-reg-password-msg`.

### 12.6 States and copy
- **`PageStates.test.tsx`** (extend): `EmptyState headingLevel={1}` renders an `h1`.
- **Owner-only pages:** the `EditGamePage` not-owner state has an `h1` named `Not your game` and a link `Back to the game`. The `GameStatsPage` not-owner state has an `h1` named `Only the owner can see these stats`.
- **Copy assertions (new or updated):**
  - Feed `posts` empty: `heading` name `No posts yet`.
  - Notifications unread empty: `No unread notifications`.
  - `ScreenshotDialog` signed out: text `Log in to post`.
  - `HomePage.f032.test.tsx`: the hero text contains `favorites` and not `favourites`.
  - `CollectionPage`: buttons named exactly `Edit` and `Report`, each with an `[aria-hidden="true"]` child containing the glyph.
  - `PostAboutThis.f030`: link named `Post about this`.
- **Avatar:** rendering `Avatar` without an image gives a `style.background` containing `55%` and `30%` (jsdom may normalise to `rgb(...)`; if it does, assert the computed `rgb` for one known username instead).

## 13. Acceptance
Run from the repo root and chain with `&&` (the push gate; never `;`):

```sh
npm test -w @webgame/ui && npm test -w @webgame/ui && npm run typecheck -w @webgame/ui && npm run build:ui && npm run build:web && npm test -w @webgame/desktop
```

**Manual check** (the web dev server, and the desktop app with `npm run dev:desktop`):

| Width | Page | Check |
|---|---|---|
| 375 | Browse | No sideways page scroll. The sorts scroll inside their pill. Choosing `Recently updated` keeps it visible, with the accent bar under it. |
| 375 | Feed (signed in) | The same for the five tabs. |
| 375 | A game (signed in, not the owner) | The actions wrap onto two lines. Rating and Leaderboard come before Comments. `Report this game` is in Game info. |
| 768 | the same game | The sidebar panels sit in a two-column grid above the comments. |
| 1280 | the same game | The layout is identical to before: the comments sit under the game, and the sidebar is sticky on the right. |
| 375 landscape (667 × 375) | Report on a post | The dialog scrolls, and `Send report` is reachable. |
| any | Delete a post | The red confirm button is darker, with white text, and stays filled on hover. |
| any | Windows contrast theme (Settings → Accessibility → Contrast themes) | A focused text field shows a focus outline. The current tab and nav item are outlined. |
| 375 | the header | `Log in` and ☰ are 44 px. Sheet rows are unchanged. |
| 375 | a comment thread | Reply and Report are easy to tap, and Report is no longer faded. |
| any | Upload | Submitting with no title puts focus in Title, and a screen reader reads "Title is required." |
| any | Register | Submitting with nothing filled in puts focus in Username, with the rule read out. |

**After the round:** ux-designer removes the *(proposed)* markers from DESIGN.md (§ 2.1 to 2.6, 4.6, 5.5) and records UI-POLISH-1 in its changelog. frontend-dev must not edit DESIGN.md.

## 14. Deferred to the next round
These are listed with their audit ids. None blocks this round.

| Id | Who | What |
|---|---|---|
| M9 | frontend-dev | Studio toolbar: Run first and filled (`--run`), Publish as a default `pf-btn`. |
| M10 | desktop-dev | `.pfd-banner { position: relative }` (it is no longer sticky over the sticky header). |
| L1 | frontend-dev | Migrate Feed, Creators and Notifications to `PageHeader`. |
| L2 | frontend-dev | One button size per action row (profile Follow `compact` in `--sm` rows, game page Favorite). |
| L3, L4 | frontend-dev | Migrate raw colours, radii, z-indexes and off-scale breakpoints as components are touched. |
| L6 | frontend-dev | Settings "On this page" table of contents; right-aligned panel actions. |
| L7 | frontend-dev | Dashboard: hide the header `+ Upload a game` when there are no games. |
| L8 | frontend-dev | Report submit becomes `pf-btn--primary`. |
| L13 | desktop-dev | Native menu labels in sentence case; `&Upload a game`; "log in again" in `ServerForm.tsx:50`. |
| L15 | frontend-dev | Player Mute and Fullscreen: a changing label without `aria-pressed`. |
| L16 | product-planner, then frontend-dev and desktop-dev | Feedback when the native Screenshot or Controls item has no player. |
| L19 | frontend-dev | `Spinner decorative` inside busy buttons. |
| L20 | frontend-dev | A loading status line in the Game, Edit and Collection skeletons. |
| L22 | frontend-dev | `.pf-badge--game` text `#c4b5ff`. |
| L23 | frontend-dev | Use `scrollBehavior()` everywhere; one shared programmatic-focus reset (update `review9.test.tsx`). |
| §4 leftovers | frontend-dev | 44 px hit areas for `.pf-iconbtn--sm`, `.pf-drop__clear` and `.pf-toast__close`. |

## Implementation notes (as shipped)
- **Type floor:** `.pf-badge--entry` and `.pf-controls__tag` were also raised to `var(--pf-fs-min)`. They weren't on the § 6.3 list, but the type-floor test needs them.
- **Follow-up for § 9.4 (corrected by review 17):** `PostCard`'s Report button has an `aria-label`, so the glyph was never in its accessible name; it is wrapped in `aria-hidden` for consistency in the review-17 fixes.
- **Follow-up for § 9.4:** `PostCard`'s `⚑ Report` still has the glyph in its accessible name. It wasn't in the § 9.4 table.
- **Not yet done:** the manual checks in § 13 (375/768/1280 px, a landscape dialog, Windows contrast theme, a screen reader). They can't run headless.
