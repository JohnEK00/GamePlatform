# Pixelforge Arcade design system

This doc is the source of truth for the visual and interaction rules of `@webgame/ui`. The web app (`apps/web`) and the desktop app (`apps/desktop`, Tauri, hash router) both render this UI.

- **Owner:** ux-designer. Change it in the same round as any UI change that adds a token, a pattern or a rule.
- **Sources:** `packages/ui/src/styles.css` (one stylesheet, `--pf-*` custom properties), `packages/ui/src/components/`, `packages/ui/src/pages/`, the F034, F048, F051 + F047, F053-F059 and F061 specs, and review rounds 1 to 20.
- **Audits and polish rounds:** `docs/design/`.
  - [AUDIT-2026-12-18-1](design/AUDIT-2026-12-18-1.md) and [UI-POLISH-1](design/UI-POLISH-1.md), which shipped in `e09b304`.
  - [AUDIT-2026-12-21-2](design/AUDIT-2026-12-21-2.md) and [UI-POLISH-2](design/UI-POLISH-2.md), which shipped in `8740677`.
  - [AUDIT-2026-12-23-3](design/AUDIT-2026-12-23-3.md) and [UI-POLISH-3](design/UI-POLISH-3.md), which shipped in `84f2fd0`.
  - [AUDIT-2026-12-23-4](design/AUDIT-2026-12-23-4.md) and [UI-POLISH-4](design/UI-POLISH-4.md) (proposed).
  - Feature design: [F056-item-actions-menu](design/F056-item-actions-menu.md), which shipped in `75995cd`.

**Status markers:**
- *(proposed, <round or feature>)* means the item is specified in that round or feature but isn't in the code yet. Once it ships, remove the marker.
- Everything else describes the code as of 2026-12-23 (commit `f413051`).

---

## 1. Principles
1. **One dark theme.** There is no light theme. `color-scheme: dark` is set on `:root`.
2. **Tokens first.** A colour, radius, shadow, duration or z-index that isn't a token must be justified here.
3. **Content before chrome.** The game, the post and the profile come first. Secondary actions (Report, Mute) never carry the same weight as primary ones (Play, Follow, Favorite).
4. **One primary action per view.** At most one `pf-btn--primary` per header, dialog or card.
5. **Accessibility is part of the design.** Every pattern below includes its focus, announcement and keyboard rules.
6. **The same UI on the web and the desktop.** Nothing depends on the router mode. The native menu only navigates or dispatches events.

---

## 2. Tokens

### 2.1 Colour (`:root` in `styles.css` lines 3-33)
Contrast ratios are WCAG 2.x, computed from the hex values. Surfaces stack upward: `bg` (page) < `bg-2` (footer, inputs, sheet) < `surface` (panels, cards) < `surface-2` (hover, raised) < `surface-3` (active, pressed).

| Token | Value | Role | on `bg` | on `surface` | on `surface-3` |
|---|---|---|---|---|---|
| `--pf-bg` | `#0a0b13` | page background | | | |
| `--pf-bg-2` | `#0f1120` | footer, inputs, menu sheet, empty-state fill | | | |
| `--pf-surface` | `#141729` | panels, cards, tabs track | | | |
| `--pf-surface-2` | `#1b1f36` | hover, default `pf-btn`, code | | | |
| `--pf-surface-3` | `#242944` | active tab and nav, pressed icon button | | | |
| `--pf-border` | `#272c49` | hairlines, card borders | 1.44 | 1.30 | |
| `--pf-border-strong` | `#353b5e` | buttons, inputs, dialogs | 1.81 | 1.64 | |
| `--pf-text` | `#eceef8` | body text | 16.96 | 15.33 | 12.30 |
| `--pf-text-2` | `#c3c7dc` | secondary text, descriptions | 11.70 | 10.57 | 8.49 |
| `--pf-muted` | `#8b91b0` | meta, hints, placeholders, inactive tabs | 6.33 | 5.72 | 4.59 |
| `--pf-accent` | `#ff7a3d` | brand orange: primary button, links, eyebrow | 7.57 | 6.84 | 5.49 |
| `--pf-accent-hover` | `#ff905c` | primary hover | | | |
| `--pf-accent-tint` | `rgba(255, 122, 61, 0.16)` | brand orange tint: `Staff pick` badge background | | | |
| `--pf-accent-2` | `#8b6cff` | violet: input focus border, active chip, info | 5.31 | 4.80 | **3.85** |
| `--pf-accent-3` | `#ff4f8b` | pink: hearts and favorites | 6.30 | 5.69 | 4.57 |
| `--pf-success` | `#2fd9a6` | success, switch on, Run | 10.84 | 9.79 | 7.86 |
| `--pf-danger` | `#ff5468` | errors, destructive text | 6.28 | 5.67 | 4.55 |
| `--pf-warning` | `#ffd166` | drafts, warnings | 13.61 | 12.30 | 9.87 |
| `--pf-focus` | `#9fb4ff` | the focus ring | 9.76 | 8.82 | 7.08 |
| `--pf-gradient` | accent → accent-3 → accent-2 | logo suffix, hero word, progress bar | | | |

**Rules:**
- **Text** uses `text`, `text-2` or `muted` on any surface (all at least 4.5:1).
- **`accent-2` as text** goes only on `bg`, `bg-2` or `surface`. It is 4.39:1 on `surface-2` and 3.85:1 on `surface-3`, so it fails on those.
- **Text on a filled accent** uses `#1a0a00`, which is 7.45:1 on `accent`. Today that value is written out in five slightly different spellings: `#1a0a00`, `#160800`, `#1a0d05`, `#2b1305` and `#2b1a00`. The fix is the `--pf-on-accent` token.
- **Filled danger** (the confirm button in a dialog) is white on `#ff5468` today, which is **3.12:1 and fails**. The replacement is `--pf-danger-strong: #d42a42` with white text, which is 4.99:1.
- **Input and control boundaries** need 3:1 against what is next to them (WCAG 1.4.11).
  - `border-strong` is only 1.73:1 on `bg-2`.
  - The replacement is `--pf-border-input: #5d6491`: 3.30:1 on `bg-2` and 3.12:1 on `surface`.
- **Never signal state with colour alone.** Pair it with weight, an icon, a bar or text. The active-tab rule is in § 4.6.
- **Keep hues to their roles.** `--pf-warning` is for drafts and warnings, not for celebration. Anything tied to `Staff pick` uses `--pf-accent`, the colour of its badge. The `homePicked` notification's star moves from `warning` to `accent` *(proposed, UI-POLISH-4 § 7)*.
- **Tinted badges** use the hue at 12-18 % alpha over `surface`, with a lighter tint of the hue as text:

  | Badge | Text | Contrast |
  |---|---|---|
  | accent | `--pf-accent` | 5.38 |
  | owner | `#c4b5ff` | 7.67 |
  | alert error | `#ffc1c9` | 10.37 |
  | creator | `#ffc2a3` | |
  | heart | `#ff9fbf` | 8.04 |

  These tints are raw hex values today (gap G3).

**Tokens added by UI-POLISH-1** (`styles.css` lines 32-36). New CSS uses them; raw spellings migrate when touched:

| Token | Value | Replaces |
|---|---|---|
| `--pf-on-accent` | `#1a0a00` | the five dark-on-orange spellings |
| `--pf-on-success` | `#04221a` | `#04221a`, `#002b1e` |
| `--pf-danger-strong` | `#d42a42` | white-on-`--pf-danger` fills |
| `--pf-danger-text` | `#ff8a98` | `.pf-btn--danger-text` raw hex |
| `--pf-border-input` | `#5d6491` | `--pf-border-strong` on `.pf-input` and the search fields |

### 2.2 Radius
| Token | Value | Use |
|---|---|---|
| `--pf-radius-sm` | 8px | buttons, inputs, menu items, small thumbs |
| `--pf-radius` | 12px | toasts, menus, list rows, featured items |
| `--pf-radius-lg` | 18px | panels, cards, dialogs, empty states, player |
| `--pf-radius-pill` | 999px | chips, tabs, header nav links, search fields, badges (27 raw uses today) |
| 50% | | avatars, round icon badges |

Gap G4: there are raw radii of 4, 5, 6, 7, 10, 14, 20 and 28 px.
- 4 to 7 px are fine for inline code, `kbd` and tiny badges.
- New CSS uses a token or `50%`.

### 2.3 Elevation and layers
| Token | Value | Use |
|---|---|---|
| `--pf-shadow` | `0 10px 30px -12px rgba(0,0,0,.6)` | card hover |
| `--pf-shadow-lg` | `0 24px 60px -20px rgba(0,0,0,.75)` | dialogs, menus, toasts, sheet, auth card |

**Z-index layers.** The tokens in `:root` name each layer; several older rules (skip link, header, toasts, dialogs, sheet, bell panel, Studio Open menu) still write the raw number:

| Layer | Value | Token |
|---|---|---|
| sticky page parts (game sidebar) | auto | |
| in-page popovers: item actions menu, mention and tag list, Studio Open menu | 30 | `--pf-z-inpage` (the Studio Open menu, `.pf-menu`, still writes the raw `30`; it moves to the token when touched) |
| header | 40 | `--pf-z-header` |
| bell panel, user menu | 45 | `--pf-z-popover` |
| skip link | 100 | `--pf-z-skiplink` |
| menu sheet | 800 | `--pf-z-sheet` |
| dialogs | 900 | `--pf-z-modal` |
| toasts | 1000 | `--pf-z-toast` |

The desktop offline banner (`apps/desktop/src/desktop.css`) also uses 1000.

**Rule:** a popover that lives inside page content scrolls **under** the sticky header (`--pf-z-inpage`). Only popovers that belong to the header (the user menu and the bell panel) use `--pf-z-popover`.

### 2.4 Typography
- **Families:** `--pf-font` is the system UI stack. `--pf-mono` is for eyebrows, group labels, counts, code and `kbd`.
- **Base size:** `.pf-app` is `15px` with `line-height: 1.55`. `rem` is the 16 px root, not 15.
- **Headings:**
  - `h1`, `h2` and `h3` share `line-height: 1.2`, `margin: 0 0 .4em` and `letter-spacing: -.01em`.
  - The default `h1` is `clamp(1.6rem, 3vw, 2.2rem)`.
- **The scale.** There is no type scale today: `styles.css` has 31 distinct `font-size` values (gap G2). The scale below collects what is actually used. These are tokens in `:root` since UI-POLISH-1, and new CSS uses them:

  | Token | Value | Use |
  |---|---|---|
  | `--pf-fs-display` | `clamp(2rem, 5vw, 3.4rem)` | home hero only |
  | `--pf-fs-h1` | `clamp(1.6rem, 3vw, 2.2rem)` | every page `h1` |
  | `--pf-fs-h1-compact` | `1.5rem` | tool and card titles that are the page's `h1`: auth card, Studio bar |
  | `--pf-fs-section` | `1.3rem` | `.pf-section-title` (h2 of a page section) |
  | `--pf-fs-panel` | `1.05rem` | `.pf-panel__title`, dialog `h2` (dialogs use 1.2rem today, see G2) |
  | `--pf-fs-lead` | `1.06rem` | hero and docs lead paragraph |
  | `--pf-fs-ui` | `0.88rem` | `pf-btn--sm`, tabs, footer, secondary UI |
  | `--pf-fs-small` | `0.82rem` | `.pf-small`-size meta, field errors, link buttons |
  | `--pf-fs-caption` | `0.76rem` | eyebrows, group labels, counts |
  | `--pf-fs-min` | `0.72rem` | badges. **Nothing is smaller.** Today `0.64rem`, `0.68rem`, `0.7rem`, `10px` and `11px` exist (findings C4, L) |
- **Eyebrow** (`.pf-eyebrow`): mono, `0.76rem`, `letter-spacing: .14em`, uppercase, `--pf-accent`.
  - Group labels in the menu sheet and the footer headings reuse the shape but in `muted` and `text-2`.
  - Rule: an eyebrow above an `h1` is `accent`. A navigation group label is `muted`.
- **Numbers** in stats, counts and charts use `font-variant-numeric: tabular-nums`.

### 2.5 Spacing
There are no spacing tokens today. The gaps actually used are 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 24, 28 and 32 px. The most common are 10 (64 uses), 8 (58), 6 (43) and 12 (40).

**Tokens** (since UI-POLISH-1), on a 4 px base. `--pf-hit: 44px` is the touch-target size:

| Token | Value | Typical use |
|---|---|---|
| `--pf-space-1` | 4px | icon-text gaps, tab track padding |
| `--pf-space-2` | 8px | button groups, chips, action rows |
| `--pf-space-3` | 12px | list gaps, card body |
| `--pf-space-4` | 16px | panel padding (narrow), grid gaps |
| `--pf-space-5` | 20px | panel padding, container side padding (wide) |
| `--pf-space-6` | 24px | `.pf-page` gap between sections |
| `--pf-space-8` | 32px | footer padding, hero gaps |
| `--pf-space-12` | 48px | `.pf-pad`, empty-state padding |

The half steps (2, 6, 10, 14 px) are allowed only inside a component, for example button and chip padding or a badge gap. They are never used between sections.

**Layout constants:**

| Constant | Value |
|---|---|
| `--pf-header-h` | 64px. Also the scroll margin for headings: `calc(var(--pf-header-h) + 16px)` |
| `--pf-max` | 1240px container |
| `.pf-narrow` | 820px (forms, About, Help, Settings, Notifications) |
| `.pf-feed` | 760px |
| `--pf-post-list-max` | 720px, the widest a list of post cards gets (§ 4.4); the Home picks `Add a game` form shares it. |
| `.pf-container` padding | 20px, or 14px at 640 px and below |
| `.pf-page` | 28px top padding (18 px at 640 px and below), 64px bottom padding, a 24px gap (18 px at 640 px and below) |

### 2.6 Motion
- **Durations in use:**

  | Duration | Use |
  |---|---|
  | 0.08s | button press |
  | 0.12s to 0.15s | menus, pops, hovers |
  | 0.18s | cards, switch, menu sheet |
  | 0.2s | toast, progress |
  | 0.3s to 0.5s | heart and bell celebrations |
  | 1.2s to 2s | loops: skeleton shimmer, spinner, blink, comment highlight |

  The tokens are `--pf-dur-fast: 120ms`, `--pf-dur: 180ms` and `--pf-dur-slow: 320ms`, with `--pf-ease: ease-out`.
- **The reduced-motion rule (F034, review 13):**
  1. **New animations** go inside `@media (prefers-reduced-motion: no-preference)`. The F034 menu sheet and user menu, the heart pop, the bell pop and the comment highlight already do this.
  2. **The global safety net** (`styles.css` 2635) cuts every animation and transition to 0.001 ms under `reduce`. It covers `.pf-app *`, `.pf-toasts *` and `.pf-modal-backdrop *`. It doesn't cover the backdrop element itself (finding A6).
  3. **JavaScript scrolls** use `scrollBehavior()` from `util.ts`, which returns `"auto"` under `reduce`. Four places re-implement the check instead (`PostThread.tsx:38`, `Comments.tsx:362`, `DocsPage.tsx:182`, `HelpPage.tsx:215`), so new code calls `scrollBehavior()`.
  4. **Focus moves never scroll.** Call `focus({ preventScroll: true })`, then scroll separately if you need to.
  5. **Highlights need a static fallback** under `reduce`. For example, `.pf-comment--highlight` gets an outline.

---

## 3. Breakpoints
All queries are `max-width` (desktop first). JavaScript mirrors three of them through `useMediaQuery`:
- `HEADER_COLLAPSE_QUERY = "(max-width: 860px)"` in `Layout.tsx`
- `PROFILE_COMPACT_QUERY = "(max-width: 640px)"` and `PROFILE_BANNER_MEDIUM_QUERY = "(max-width: 860px)"` in `ProfileHeader.tsx`

Where `matchMedia` is missing (jsdom), the layout is wide.

| Breakpoint | What changes |
|---|---|
| **1100** | **Header:** the user-menu name is visually hidden (it stays the accessible name).<br>**Studio:** two columns, with Run below.<br>**Search people:** one column. |
| *1000* (exception) | **Game page:** one column, and the sidebar becomes a grid of panels.<br>**Home:** the hero art is hidden.<br>**Featured:** one column.<br>Kept because the 340 px sidebar needs at least about 660 px for the main column. Don't add new 1000 rules; use 1100 or 860. |
| **860** | **Header:** collapses to the logo, the bell or Log in, and ☰. The nav moves into the menu sheet.<br>**Footer:** the brand takes its own row.<br>**Bell panel:** becomes a fixed sheet.<br>**Dashboard rows:** reflow.<br>**Search tabs:** scroll sideways.<br>**Profile banner:** medium height.<br>**Stats:** two columns. |
| **640** | **Container:** 14 px padding; `.pf-page` padding and gap shrink.<br>**Forms:** `.pf-form__row2` becomes one column.<br>**Panels:** 16 px padding.<br>**Grid:** `minmax(160px, 1fr)`.<br>**Profile:** compact and centred.<br>**Logo:** the "Arcade" suffix is hidden.<br>**Browse head and Feed head:** stack.<br>**Comment form:** the avatar is hidden, and the footer stacks: the counter, then the buttons right-aligned, like the post editor.<br>**Post editor:** the footer stacks.<br>**Home picks rows:** the actions take their own row under the title, the thumbnail shrinks from 96 to 72 px, and the buttons are 44 px tall.<br>**Touch targets:** the 44 px floor applies from here down. |
| **480** | **Footer:** two columns.<br>**Menu sheet:** full width.<br>**People rows:** stack.<br>**Search form button:** smaller.<br>**Mention list:** 5 rows.<br>**Blocked users rows:** the name and date stack, and `Unblock` stays on the right. **Followed tags rows** do the same *(proposed, UI-POLISH-4 § 6)*.<br>**Buttons whose label holds a `#tag`** (`Post with #tag`, `Show all #tag games`) may wrap: `white-space: normal` with a 44 px minimum height *(proposed, UI-POLISH-4 § 3)*. |

**Off-scale queries in use** (gap G5, to be folded into the scale as their components are touched):

| Query | Line | Component | Fold into |
|---|---|---|---|
| 400 | 8200 | attach rows | 480 |
| 479 | 4643 | feed screenshot grid | 480 |
| 520 | 6227, 6395 | removed-collection rows, muted rows | 480 |
| 560 | 4750, 5155, 5629, 5717 | screenshot tray, controls dialog, thread note, comment tools | 640 |
| 700 | 3606 | Studio body, stats thumb, report rows | 640 |
| 760 | 6161 | collection head | 860 |
| `min-width: 861px` | 7667 | people list: two columns | |

**Test widths for every audit:** 375 (phone), 768 (tablet, collapsed header) and 1280 (desktop). Also check 1000 (the game page boundary) and 320 (smallest supported; nothing may scroll sideways).

---

## 4. Component patterns

### 4.1 Buttons (`.pf-btn`)
**Sizes:**
- Default: 40 px tall, 16 px horizontal padding.
- `--sm`: 32 px, 12 px padding, `0.88rem`.
- `--lg`: 48 px, 22 px padding (the hero only).
- `--block`: full width.

**Variants:**

| Variant | Use | Rule |
|---|---|---|
| default (`surface-2` with `border-strong`) | neutral actions (Try again, Load more, Upload avatar) | |
| `--primary` (accent fill with `--pf-on-accent` text) | the one main action of a view | one per header, dialog or card |
| `--ghost` (transparent, `border`) | secondary actions, Cancel, Log in | most actions in action rows |
| `--danger` (transparent, red border and text) | destructive submit outside dialogs: Block, Send report today | |
| `.pf-modal .pf-btn--danger` (filled) | the confirm button of a destructive `ConfirmDialog` | must use `--pf-danger-strong` |
| `--danger-text` (ghost with `#ff8a98` text, 7.9:1 on `surface`) | destructive triggers in page and collection headers (Clear history, Delete collection) and in the screenshot lightbox's action row *(the lightbox, proposed, UI-POLISH-4 § 4)* | opens a confirm. **Not** on posts, replies or comments: their `Delete` is the quiet `.pf-linkbtn--danger` (§ 4.15) |
| `--run` (success fill) | Studio Run only | the one non-accent filled button. Don't add more. |

**Rules:**
- **Disabled controls** use `disabled`, or `aria-disabled="true"` when focus must stay on the control (review 3 L1a and review 8 L3). Both show `opacity: .5` and `cursor: not-allowed`.
  - Don't switch a control between the two without running the desktop tests (see the push gate).
  - **Submit buttons while busy** are `aria-disabled` + `aria-busy`, and the handler ignores repeat presses (a ref guard when the state update may lag). They are `disabled` only when the form can't be sent at all (blank text). Shipped on the comment forms, Settings `Save profile` (UI-POLISH-3) and Feed `Load more` (F059, which closed G14).
  - **The two base looks:**
    - An idle unavailable control (`[aria-disabled="true"]`) is `.5` / `not-allowed` (`styles.css:499`).
    - A busy one (`.pf-btn[aria-busy="true"]`, `.pf-linkbtn[aria-busy="true"]`, `styles.css:6358`) is `.7` / `progress`. It comes later in the file, so it wins on a control that is both busy and `aria-disabled`.
    - New CSS restyles neither. G15 is closed.
- **Busy buttons** show `<Spinner size={14} decorative />` before the label and keep the label text. For example, `Uploading…` replaces `Upload game`.
  - `--sm` buttons use a 12 px spinner.
  - **List-row buttons** (`Unfollow` in Followed tags, `Unblock` in Blocked users) show the 12 px spinner too, and keep their `aria-label` *(proposed, UI-POLISH-4 § 6)*.
- **Leading glyphs** such as `+`, `✎`, `⚑`, `▶`, `⬆`, `⬇` and `↻` are decorative.
  - Wrap them in `<span aria-hidden="true">`, or give the button an `aria-label` without the glyph.
  - Today `⚑ Report`, `✎ Edit` and `✎ Post about this` read the glyph aloud (finding W4).
- **Action rows** (`display: flex; flex-wrap: wrap; gap: 8px`) must always wrap.
  - Keep every button in a row the same size class: all `--sm` or all default.
    - `CopyLinkButton` defaults to `--sm`. In a row of default buttons (the tag page header next to `Follow`, the profile header), pass `className="pf-btn pf-btn--ghost"` *(proposed, UI-POLISH-4 § 5; AUDIT-2026-12-23-4 L5, A1-L2)*.
    - The collection page header is all `--sm` and passes.
  - Order the row primary first and Report last.

### 4.2 Icon buttons (`.pf-iconbtn`) and link buttons (`.pf-linkbtn`)
- **`.pf-iconbtn`:**
  - 36 × 36 px; the `--sm` modifier is 26 × 26.
  - Always has an `aria-label`. A `title` is optional.
  - Toggles use `aria-pressed` with a **fixed** label (`Mute` with pressed true/false). They never change the label and set `aria-pressed` at the same time (finding A3).
- **`.pf-linkbtn`:**
  - A text button: muted, underlined, `0.82rem`, no padding.
  - Use it for inline actions in dense lists (Reply, Retry, Show more replies, Remove) and never as a view's main action.
  - Its hit area must reach 44 px on narrow screens (§ 5.5).

### 4.3 Chips and badges
- **`.pf-chip`:**
  - A 30 px pill on `surface` with a `border`.
  - `--active`: an `accent-2` 18 % tint, an `accent-2` border and `text`.
  - `TagChip` renders a `Link` (with `aria-current="true"` when active) or a toggle button (with `aria-pressed`).
  - `--removable` chips end in `×` and remove a filter.
  - Desktop tests select tag chips with `main a.pf-chip`. Keep that class on tag links.
- **`.pf-badge`:**
  - A 22 px uppercase pill, `0.72rem` bold.
  - Variants: draft (warning), owner (violet), updated (success on a near-opaque dark fill), creator, pinned, locked, admin target types, and `--pick` (F047).
  - **`--pick`:** the accent badge tint (`rgba(255,122,61,.16)` with `--pf-accent` text, 5.38:1). It reads `Staff pick` and marks an admin-curated game in the home Featured block. The Featured hero carries `Staff pick` or, when it isn't a pick, the plain accent badge `#1 top rated`. Side items show `Staff pick` only on picks (`.pf-featured__badge`: above the title, ellipsised, never wider than the item).
  - **State badges inside a selectable tile** (the screenshot picker's `Added`) sit in the tile's top-left corner, opposite the selection check mark (§ 4.8).
  - Badges are never interactive.
- **A label that contains a link is never drawn as a badge or chip.**
  - The feed's `From your favorites` (no link) is a pill (`.pf-feeditem__tag`). The game item's `From #tag` (a link) reads as plain meta text, like the `From #tag` line above a post: `.pf-feeditem__tag.pf-feeditem__tag--from` has no padding, border or background *(proposed, UI-POLISH-4 § 2; AUDIT-2026-12-23-4 M2)*.
  - Its link is `color: inherit`, weight 600, and underlined on hover and focus. The weight is the non-colour cue (G182).

### 4.4 Cards, grids and shelves
- **`.pf-card`** (`GameCard`):
  - `surface`, `radius-lg` and `border`.
  - On hover: lifts 3 px, `border-strong` and `shadow`. The play disc shows on hover and focus.
  - The title is ellipsised and is an `h3`.
- **`.pf-grid`:** `repeat(auto-fill, minmax(240px, 1fr))` with an 18 px gap. At 640 px and below it is `minmax(160px, 1fr)` with a 12 px gap.
- **Shelves (`.pf-shelf`):**
  - An `h2.pf-section-title`, plus `See all →` on the right of `.pf-shelf__head`, which wraps.
  - The shelf is hidden on an error or when it has no items.
- **Other card families** follow the same shell (`surface`, `border`, radius `lg` or base): creator cards, collection cards, post cards (`.pf-post`), feed items (`.pf-feeditem`), notification rows, person rows and dashboard rows.
- **Post lists have one reading width** (AUDIT-2026-12-23-3 M1). A list of `PostCard`s is never wider than `--pf-post-list-max` (720 px):

  | List | How |
  |---|---|
  | `/feed` | `.pf-feed`, a centred 760 px container |
  | `/me/saved` | `.pf-saved-page`, the same centred column: `max-width: calc(var(--pf-post-list-max) + 40px)` on the container |
  | profile Posts | `.pf-profile-posts-section > *` capped, left-aligned |
  | tag, game and collection Posts sections | `.pf-tag-posts > *` and `.pf-attached-posts > *` capped, left-aligned (the heading, list, status line and `Show more posts` row all share the cap) |
  | `/p/:id` | `.pf-post-page`, a centred 640 px column |

  A new post list follows one of these rows; it never runs the full container width.

### 4.5 Panels and page sections
- **`.pf-panel`:** `surface`, `border`, `radius-lg`, 20 px padding (16 px at 640 px and below).
- **Titles:**
  - A panel title is `h2.pf-panel__title` at `1.05rem`.
  - A page section title is `h2.pf-section-title` at `1.3rem`. It can carry a muted `.pf-section-title__count`, written as `{title} {count}` with a space, so the accessible name reads "Games 12".
- **Heading levels:**
  - The page `h1` is followed by section `h2`s. Panels inside a section use `h3`.
  - Every route renders exactly one `h1` inside `#pf-main` (F048 relies on it). This includes error, not-owner and empty pages; finding A2 lists the exceptions.

### 4.6 Tabs, toggles and segmented controls
There are four implementations. Each has a fixed semantics; the visual style is shared:

| Kind | Component or markup | Semantics | Keys | Where |
|---|---|---|---|---|
| Tabs | `Tabs` and `TabPanel` (`Tabs.tsx`) | `tablist` / `tab` with `aria-selected`, a roving tabindex, and `aria-controls` pointing at the panel | ←/→ (wrapping), Home and End; automatic or manual activation | Feed, Notifications, Admin, Leaderboard, Attach dialog |
| Toggle group | `ToggleGroup` | `role="group"` of `aria-pressed` buttons | Tab only | Browse and Tag sort, Search tag sort, Comment sort (`.pf-segmented`) |
| Link tabs | `nav.pf-tabs` of `Link.pf-tab` | `aria-current="page"` | Tab only | Creators sort, Search result types, Follow lists |
| Profile tabs | `nav.pf-profile-tabs` | `aria-current="page"` | Tab only | Profile sections |

**Visual rules:**
- The track is `.pf-tabs`: a `surface` pill, 4 px padding, and a `border`. Each `.pf-tab` is a pill with `0.88rem` text at weight 600, in `muted`.
- **Selected state:** a `surface-3` fill and `text`, plus the accent bar.
  - `surface-3` against `surface` is only 1.25:1, so the fill alone would be colour-only (audit 1 M2).
  - The rule (shipped in UI-POLISH-1 § 3) is that **every** selected tab, pressed toggle and current link tab gets the inset accent bar (`box-shadow: inset 0 -2px 0 var(--pf-accent)`, 5.49:1 on `surface-3`) and weight 700.
- **Overflow:** a tab row never wraps and never widens the page.
  - The rule is that every `.pf-tabs` row has `max-width: 100%` and `overflow-x: auto`, and every `.pf-tab` has `white-space: nowrap`.
  - The selected tab is scrolled into view horizontally on mount and on change (`revealInline` in `util.ts`, used by `Tabs` and `ToggleGroup`).
  - Since UI-POLISH-1 this holds for every `.pf-tabs` row.
- **Leaderboard tabs** (`.pf-lb__tabs`) stretch to equal widths (`flex: 1`).

### 4.7 Page header and breadcrumbs (`PageHeader.tsx`, F034)
- **`PageHeader` markup:** `header.pf-pagehead`, then optional `Breadcrumbs`, an eyebrow, the `h1`, a description (`p.pf-muted`), optional `actions` (which add `.pf-pagehead--row` and put the actions on the right), and `children` (tabs, forms).
  - `headingRef` makes the `h1` a focus target (`tabIndex=-1`) for paging and filter changes.
- **Breadcrumbs:**
  - `nav[aria-label=Breadcrumb] > ol`, with `›` separators that are `aria-hidden`.
  - The last crumb is a `span[aria-current=page]`. Non-last crumbs are truncated at 28ch, with `title`.
  - Breadcrumbs never start with Home.
  - Used on: Edit game, Game stats (above the custom `pf-statshead`), Follow lists, Tag pages and Home picks (`Moderation › Home picks`).
- **Adoption:** About, Admin, Creators, Dashboard, Edit, Favorites, Feed, Follow lists, Game stats (breadcrumbs), Help, Home picks, Notifications, Play history, Saved posts, Search, Settings, Tag and Upload pages use `PageHeader`.
  - **A sub-page link in `actions`** is a ghost `--sm` link button (Moderation's `Home picks`), never a primary.
  - Hand-rolled `header.pf-pagehead` remains on Docs and on the Game stats `pf-statshead` row, by design.
  - Page tabs or filters go in `actions` (Feed, Notifications) or `children` (Creators, Follow lists).
  - Pages with their own header block: Browse, Collection, Game, Profile, Post (a visually hidden `h1`), Studio, Auth, Home (hero) and 404.
  - New pages use `PageHeader`.
- **`h1` size:** every page `h1` uses `--pf-fs-h1`, except the hero (`--pf-fs-display`) and the auth card and Studio (`--pf-fs-h1-compact`). This is shipped (UI-POLISH-1 § 6).

### 4.8 Dialogs (`useModal`)
- **Markup:** `.pf-modal-backdrop` (fixed, z 900, `rgba(4,5,10,.7)` with a 4 px blur) containing `.pf-modal`.
  - `.pf-modal` has `role="dialog"`, `aria-modal="true"` and `aria-labelledby` pointing at its `h2`, plus `aria-describedby` when it has a body.
  - Sizes: `.pf-modal` is `min(460px, 100%)` and `--wide` is `min(620px, 100%)`.
  - **Every dialog scrolls inside itself:** `max-height: calc(100dvh - 32px); overflow-y: auto`. Today only `--wide` and a few dialogs do (finding N6).
- **`useModal(open, onClose, opts)`:**
  - **Initial focus:** `opts.initialFocus`, otherwise `[data-autofocus]`, otherwise the first focusable element, otherwise the dialog itself.
  - Tab and Shift+Tab are trapped, and focus that escapes is pulled back.
  - Escape closes it (unless `canClose: false`, which is used while busy).
  - Only the top dialog on the stack reacts.
  - **On close,** focus returns to the opener, or to `returnFocus()` when the opener is gone or `preferReturnFocus()` says so.
- **`ConfirmDialog`:**
  - The title is a question ("Delete this post?"). The body says what happens and whether it can be undone.
  - Buttons: `Cancel` (ghost, `data-autofocus`), then the confirm button.
    - The confirm button repeats the verb: `Delete`, `Clear history`, `Replace thumbnail`.
    - It is `--danger` for destructive actions and `--primary` otherwise.
- A mousedown on the backdrop itself closes the dialog unless it is busy.
- **Picker dialogs** (multi-select from your own content; F051 `ScreenshotPickerDialog`, `.pf-modal--wide.pf-shot-picker`):
  - **Opener:** a ghost `--sm` tool button with `aria-haspopup="dialog"` (`From screenshots` in the composer tools row, after `Attach`). When nothing more fits it is `aria-disabled` and pressing it shows the same message as the sibling tool (`Add images`).
  - **Items** are toggle buttons (`aria-pressed`) in a `ul[aria-label]` grid, `repeat(auto-fill, minmax(140px, 1fr))` (two columns at 375 px), each at least `--pf-hit` tall. Tab moves between them; there are no arrow keys.
  - **Selected** is never colour alone: an `--pf-accent` 2 px border **plus** a CSS-drawn check mark (an accent disc with an `--pf-on-accent` tick, top right). In forced colours the border and disc are `Highlight` and the tick `HighlightText`.
  - **Unavailable** items (already added, or no room left) are `aria-disabled`, keep their place in the Tab order, and an already-added item shows an `Added` badge.
  - **Room line:** a polite live line under the title says what still fits (`You can add 2 more images.` / `No more images fit in this post.`).
  - **Primary** counts the selection (`Add 1 screenshot`, `Add 3 screenshots`) and is `disabled` at 0 (`Add screenshots`).
  - **States:** a labelled `Spinner` while the first page loads, a `p.pf-muted` empty line that teaches how to get content, `LoadError` + `Retry` on a first-page failure, and the section-style `Load more` (§ 4.14) with `LoadMoreStatus`.
  - **Focus:** `Cancel` first (`initialFocus`), then the first enabled item once the list loads. `Add`, `Cancel` and Escape return focus to the opener.

### 4.9 Menus
- **User menu** (wide only, F034 § 0.3): follows the APG menu-button pattern.
  - `aria-haspopup="menu"` and `aria-expanded`, plus `aria-controls` while open.
  - ↓, Enter or Space opens it on the first item. ↑ opens it on the last item.
  - ↑ and ↓ wrap, and Home and End work.
  - Escape returns focus to the button. Tab closes it.
  - Choosing an item always closes the menu.
  - Log out returns focus to the button, or to `#pf-main` if the button is gone.
- **Menu sheet** (860 px and below, F034 § 0.5):
  - A right-docked `role="dialog"` at `min(360px, 88vw)`, full width at 480 px and below. It uses `useModal`.
  - Focus starts on `Close menu`, so phones don't pop up the keyboard.
  - It locks page scroll, and every row is at least 44 px tall.
  - It closes on a route change, on Escape, on ✕, on a backdrop mousedown and on the breakpoint.
- **Studio Open menu:** an in-page popover at z 30 (§ 2.3).
- **Bell panel:** a header popover at z 45 (`--pf-z-popover`). It becomes a fixed sheet at 860 px and below.
- **Item actions menu** (`ItemMenu.tsx`, `useMenuButton.ts`; [design](design/F056-item-actions-menu.md)): the `⋯` button at the end of a post, reply or comment action row.
  - **The same APG model as the user menu,** through one shared `useMenuButton()` hook. Pointer opening also focuses the first item.
  - **Names:** the button is `More actions for {kind} by {name}`, and the menu is `Actions for {kind} by {name}`.
  - **Choosing an item:** close the menu, focus `⋯`, then run the action. Dialogs and inline editors opened that way return focus to `⋯`.
  - **Toggle items** change their text (`Save post` / `Unsave post`, `Mute post` / `Unmute post`) and carry no `aria-checked`.
  - **Contents today,** in the groups of § 4.15:
    - **Share:** `Copy link`.
    - **You:** `Edit` (F053, F057), `Save post` (F055, posts), `Mute post` or `Mute thread`, and `Pin to profile` (posts).
    - **Moderate:** `Pin` and `Lock replies` (comments).
    - **Safety:** `Block @{u}`, then `Report {kind}`.
  - **Layout:**
    - Right-aligned, and items are 44 px tall at 640 px and below. The button is 32 × 28 px with a 44 px `::after` hit area there.
    - It flips upward when there's no room below and more room above. The room above is measured **from the bottom of the sticky header** (`--pf-header-h`, read from the computed style; `HEADER_FALLBACK = 64` when CSS isn't loaded).
    - It uses `--pf-z-inpage` (§ 2.3).
  - **Forced colours:** the menu border is `CanvasText` and the focused item gets a `Highlight` outline. The open `⋯` (`[aria-expanded="true"]`) also gets a 2 px `Highlight` outline, offset 2 px.
- **Profile header `⋯`** *(proposed, UI-POLISH-4 § 5; AUDIT-2026-12-23-4 M5)*: the same `ItemMenu`, with label overrides and a header size.
  - **Names:** the button `More actions for @{u}` (`#pf-profile-more`), the menu `Actions for @{u}`.
  - **Items:** one Safety group: `Block @{u}` (signed in, blocks supported, not blocked), then `Report @{u}`. Signed out, `Report @{u}` shows the `Log in to report content` toast.
  - **Button:** `pf-itemmenu__btn pf-itemmenu__btn--header`, 40 × 40 px (44 at 640 px and below), with a `border` and `text` colour, so it matches the row's default ghost buttons.
  - **Stays visible:** `Copy link` (the page-level share rule, § 4.15), `Follow` or `Unblock`.
  - **Focus:** dialogs opened from the menu return to `⋯`. After `Unblock`, focus goes to `⋯`. After a block, focus goes to the `You blocked @{u}` heading (unchanged).

### 4.10 Shared states
| State | Component | Rule |
|---|---|---|
| Page loading | `PageLoading({ label })` | centred 28 px `Spinner` with `role="status"` and `aria-busy`. Used by `RequireAuth` and Notifications. |
| Section loading | skeletons (`Skeleton`, `aria-hidden`) | Must mirror the final layout, plus a `pf-sr-only` `role="status"` line ("Loading feed"). Missing on the Game and Edit skeletons and the Follow lists *(fixed in UI-POLISH-2 § 6)*. |
| Page error | `PageError({ error, onRetry, what })` | 404 → `NotFoundPage what=…`; else `ErrorState headingLevel={2}` in a page container |
| Section error | `ErrorState` | `⚠`; `Something went wrong` + message, or `Can't reach the server` + `Check your connection and try again.` (status 0); `Try again` button |
| Inline load failure | `LoadError` | muted small line + `Retry` link button |
| Load more status | `LoadMoreStatus` + `applyLoadMoreFocus` | always-mounted `role="status"`; focus rules review 14 L1 / review 16 L2 (§ 5.1) |
| Empty | `EmptyState({ icon, title, children, action, headingLevel })` | dashed box, 72 px icon tile, h3 (h2 under the page h1). **Title: short, no trailing period** (finding W1). Body: what will appear here and how. One action at most, primary only when it is the page's main way forward |
| Small empty | `p.pf-muted` | inside a panel or section that already has a heading (e.g. `No screenshots yet. Press 📷 while playing to capture one.`) |
| 404 | `NotFoundPage({ what })` | `h1` `Game over — {what} not found`, `Back to the arcade` (primary) + `Get help` |
| Blocked item | `BlockedItem({ kind, username, onShow, id, itemKey })` (F042a/b) | dashed `bg-2` line, `Hidden: you blocked @{u}.` + `Show {kind}` link button (`Show {kind} by @{u}`). It keeps the item's `id`, `data-blocked-item` and `data-blocked-user`. Post, reply and comment kinds are one line (they wrap at 640 px and below). Screenshot and collection kinds fill their grid cell. `Show` focuses the revealed item. |

### 4.11 Forms and validation
- **Layout:**
  - `.pf-form` is a grid with an 18 px gap.
  - Each `.pf-field` holds a `.pf-label` (600, `0.9rem`, `text-2`), the control, then a `.pf-field__hint` or `.pf-field__error`.
  - `.pf-form__actions` is right-aligned and wraps. The order is Cancel (ghost), then the primary.
  - `.pf-form__row2` has two columns, and one at 640 px and below.
- **Inputs:**
  - `.pf-input`: `bg-2`, a 1 px border (`--pf-border-input`), `radius-sm`, and 10 × 12 px padding.
  - Focus: an `accent-2` border and a 3 px `rgba(139,108,255,.25)` ring.
  - The focus rule must keep `outline: 2px solid transparent` (not `none`), so that Windows forced-colours mode still shows focus (finding C11).
- **Required fields:** `<span class="pf-req">*</span>` in the label. Optional fields add `(optional)` in muted small text.
- **Validation:**
  - Validate on submit. Revalidate as the user types after the first submit (`touched`).
  - Each error is a `.pf-field__error` with an `id`. The control gets `aria-invalid="true"` and `aria-describedby="{hintId} {errorId}"`.
  - On a failed submit, **focus the first invalid control.**
  - A form-level error goes in an `Alert` (`role="alert"`) above the actions.
  - Settings, Register, `GameFields` (Upload and Edit), `CollectionFormDialog`, `ProfileLinksEditor` and `ReleaseNotesField` follow this.
  - **Dialogs follow it too.** A required field in a dialog shows its error under the field and takes focus. It is never only an `Alert` (the Report dialog's `Other` details).
- **Counters:** `{n} / {max}` as a hint under textareas, with `tabular-nums`. When over the limit: `{n} / {max} · {k} too many` in `danger`, weight 600.
  - The posts, replies and post-editor counters do this.
  - The comment forms still show `{n}/{max}` (gap G12; AUDIT-2026-12-23-3 L6). They change to `{n} / {max}` in `span.pf-comment-form__count` with `tabular-nums` *(proposed, UI-POLISH-4 § 13)*.
- **Switch (`.pf-switch`):**
  - A visually hidden checkbox with a 44 × 24 track. The track is `success` when on, and the knob moves 20 px.
  - The label text sits next to it, and the focus ring is drawn on the track.
- **File drop (`FileDrop`):** a dashed 96 px zone that is keyboard reachable, shows a preview for images, and uses `role="alert"` for errors.

### 4.12 Toasts, alerts and live regions
- **Toasts:**
  - Bottom right, `min(380px, 100vw - 32px)`, z 1000. At most five are shown at a time.
  - Each toast has a 4 px left bar in the info, success or error colour.
  - **Timing:** 4.5 s (errors 7 s). A toast with an action stays at least 10 s. The timer pauses while the toasts are hovered or focused.
  - **Semantics:** the region is `role="region"` with `aria-live="polite"`. Each toast is `role="status"`, or `role="alert"` for errors.
  - **Copy:** the title is a past-tense fact ("Report sent", "Link copied"). The optional body is one sentence.
- **`Alert`:** error (`role="alert"`), info or success (`role="status"`). Inline, inside forms and panels.
- **Live regions in use:**

  | Region | Purpose |
  |---|---|
  | `#pf-route-announcer` | page title after navigation (F048) |
  | `LoadMoreStatus` | load-more results and failures |
  | `CopyLinkButton` and Collection | `Link copied` |
  | Play history | removal status |
  | Player | screenshot announcements |
  | Studio | save state |
  | Search | the `Searching…` / summary status |
  | Mention and tag autocomplete | result count (`3 people found. …`, `1 tag found. Press Enter to insert.`) |
  | Saved posts page | `Loading saved posts` while a refill fetches the next page |
  | Tag page Posts, profile Posts, AttachedPosts | `LoadMoreStatus`: `Couldn't load more: {message}` + `Retry`, or `No more posts.` |
  | Screenshot picker | the room line (`p#pf-shot-picker-room[aria-live=polite]`) and its `LoadMoreStatus` |
  | Home picks page | `#pf-home-picks-status` (`pf-sr-only`, polite): `{title} moved to place {k}.`, `{title} removed from home picks.`, `{title} added to home picks.` |
  | Feed | `LoadMoreStatus` under the list: `Couldn't load more: {message}` + `Retry`, or `No more activity.` *(proposed, UI-POLISH-4 § 1; today a `LoadError` that mounts with its text)* |

  **Rule:** a region is always mounted and empty until it has something to say. Clear it, then set the text after a delay of 100 ms or more when the same text might repeat.

### 4.13 Lightboxes
- **Screenshot and post-image lightboxes** use `.pf-modal--wide.pf-lightbox` and `useModal`. ← and → move between images, and the counter reads "2 of 4".
- **Lightbox actions** are a row of `--sm` buttons and links under the image. An action that leaves for another page is a router `Link` styled `pf-btn pf-btn--sm` and closes the lightbox by navigating (F051 `Share as a post`, shown only to the screenshot's author, between `View on game page` and `Open image`). Lightbox actions are dialog actions, so the item-menu rule (§ 4.15) doesn't apply.
  - **Weights** *(proposed, UI-POLISH-4 § 4; AUDIT-2026-12-23-4 M4)*:
    - For the author, `Share as a post` is the dialog's one primary (`pf-btn--primary`). Others see no primary.
    - `Delete` is `pf-btn--ghost pf-btn--danger-text` (it opens a confirm), never the bordered `--danger`.
    - Leading glyphs (`🖼 Set as thumbnail`, `⚑ Report`) are `aria-hidden`.
- **Images:** every image has alt text, or `alt=""` when a caption or neighbouring text already describes it. Post images show an `ALT` badge when alt text is set.

### 4.14 Pagination and load more
- **Numbered pagination** (`Pagination`): used where results have a total (Browse, Dashboard, Play history, Tag, Search).
  - `‹ Prev`, page numbers with gaps, `Next ›`, all ghost buttons. The current page has `aria-current="page"`.
  - After paging, focus goes to the page's `h1` and it is scrolled into view (the F036 and F043 rule).
- **Load more:** used for cursor feeds (Feed, Notifications, Saved posts, posts, replies, galleries).
  - **A page-level list** (the list is the page: Feed, Notifications, Saved posts): a default `pf-btn` reading `Load more`, with `<Spinner size={14} decorative />` while busy.
  - **A section list** (a list inside a larger page: tag, game and collection Posts, Tag collections): `pf-btn pf-btn--sm` reading `Show more {things}` (`Show more posts`), with a 12 px spinner. Profile Posts reads `Load more` (accepted).
  - **A list inside a dialog** (the screenshot picker) uses the section style, centred under the grid. It reads `Load more` (accepted, as on profile Posts).
  - Both are full width at 640 px and below.
  - `LoadMoreStatus` sits under it, and focus follows `applyLoadMoreFocus`. While the failure line shows its `Retry`, the button is hidden.
    - Feed doesn't do this yet: its failure is a `LoadError`, `Load more` stays beside it, and focus drops to `<body>` when the last page removes the button.
    - It adopts the rule, with `No more activity.` for an empty last page *(proposed, UI-POLISH-4 § 1; AUDIT-2026-12-23-4 M1)*.
  - While a request runs, the button keeps focus: `aria-disabled` and `aria-busy`, never `disabled`. Every list does this since F059.
- **End of list beyond the last page:** `EmptyState headingLevel={2}` "No more games" with a link back to page 1.

### 4.15 Per-item actions (posts, replies, comments)
Shipped with F056 (`75995cd`); F053, F055 and F057 added menu items.

- **Inline, in this order on all three:** the heart, then `Reply` or the replies link, then `Delete` (when `canDelete`), then `⋯` at the row's right end.
- **The inline controls are all borderless and quiet,** so the heart and Reply lead:
  - the heart pill;
  - `.pf-linkbtn` for Reply;
  - the replies link;
  - `.pf-linkbtn--danger` for Delete, muted at rest (5.72:1 on `surface`) and `danger` with an underline on hover and focus (5.67:1).
  - On a post card `Delete` adds `.pf-post__delete` so it matches the replies link: 28 px tall (44 px at 640 px and below), `2px 6px` padding, weight 600, no underline at rest.
- **Everything else goes in the item actions menu (§ 4.9),** grouped Share, You, Moderate, Safety, with `Report` last. Block and Report aren't red there; red is for Delete.
- **No new inline buttons** on items: features add a menu item instead.
- **Accessible names name the author:** `Delete comment by Sam`, `Report reply by Kai`, `Save post by Kai`, `Block @sam`, `Heart post by Mia, 2 hearts`. The name starts with the visible text.
  - **The one exception** is your own item, which says "your": `Edit your post`, `Edit your reply`, `Edit your comment`.
- **Not on item rows yet:** the profile header still shows `Block` and `Report` as buttons (AUDIT-2026-12-23-4 M5, was audit 3 M4).
  - They move into the profile `⋯` (§ 4.9) *(proposed, UI-POLISH-4 § 5)*.
  - `Copy link` stays visible: every shareable page (profile, collection, tag, post) keeps a visible page-level `Copy link`, and an item's `Copy link` lives in its `⋯`.
  - The profile's Report item reads `Report @{u}`, parallel to `Block @{u}`. Its dialog heading stays `Report profile: @{u}`.

### 4.16 In-page navigation (`OnThisPage`)
- **Markup:** `nav.pf-toc.pf-panel[aria-label="On this page"]`, with a `strong` title and a list of links to the section headings. Used on Settings; Help and Docs have their own tables of contents.
- **Hash-router safe:** `jumpToHeading` calls `preventDefault`, scrolls to the heading, gives it `tabindex="-1"` if needed and focuses it with `preventScroll`. It never changes `location.hash`.
- **Lists only what is there:** only the targets present in the DOM are listed, so panels missing on older servers drop out.
- **Layout:** links are 32 px tall, and 44 px in two columns at 640 px and below.
- **Targets:** each target heading has `scroll-margin-top: calc(var(--pf-header-h) + 16px)` and the focus reset pair (§ 5.1).
- **A nested section** that can grow long (Settings → Notifications → Muted) gets its own entry.

### 4.17 Avatars, thumbnails and the player
- **`Avatar`:**
  - Shows the image, or the initial on `hsl(hash 55% 30%)` (UI-POLISH-1 § 2.4; white initials are at least 4.72:1 on every hue).
  - It is decorative (`aria-hidden`) unless it is the only label.
- **`Thumbnail`:** 16:9, with a `FallbackArt` pixel sprite under the image. A broken image hides itself.
- **Player bar:** the title, then the icon buttons Restart, Controls (⌨), Mute, Screenshot (📷) and Fullscreen. Mute and Fullscreen keep a stable label with `aria-pressed` (review 17 D2). The game runs in a sandboxed iframe, and the UI never reaches into it.

### 4.18 Inline editors (F053 `PostEditForm`, F057 `CommentEditForm`)
- **Opening** is from the `Edit` item in `⋯`.
  - The editor replaces the body (and a post's images) in place.
  - The head (author, time, `Edited`) stays.
  - The actions row is hidden.
  - While a post is edited, its attachment card is hidden too. The editor's note names what can't change.
- **Form:**
  - It has a name: `Edit post`, `Edit reply` or `Edit comment`.
  - The textarea has a visually hidden label (`Post text`, `Reply text`, `Comment text`) and @mention suggestions. Posts and replies also get `#` tag suggestions.
  - Under the textarea: the counter, then `Cancel` (ghost) and `Save` (primary), both `--sm`.
  - At 640 px and below the footer stacks: the counter, then the buttons right-aligned. That holds for the comment editor and every comment form too (`.pf-comment-form__actions` wraps with an `8px 12px` gap at every width, and stacks at 640 px and below).
- **Keys:**
  - Ctrl/Cmd+Enter saves.
  - Escape cancels, after an open suggestion list has taken the first Escape.
  - The comment forms show the shortcut hint (`· Ctrl+Enter to save`) except on touch-only screens (`@media (hover: none) and (pointer: coarse)` hides `.pf-comment-form__kbd`; a touch laptop keeps it).
- **Focus:**
  - Opening puts focus in the textarea with the caret at the end.
  - Save, Cancel and Escape return focus to the item's `⋯`, or to the item's `article` when editing is no longer allowed.
  - While saving, `Save` is `aria-disabled` + `aria-busy` and keeps focus, in both editors and every comment form (`disabled` only while the text is blank).
  - A server error shows the server's sentence in the form's `Alert` and leaves focus on `Save` (§ 5.1). A validation failure focuses the textarea (§ 4.11).
- **Saving unchanged text** closes the editor without a request or a toast.
- **Toasts:** `Post updated`, `Reply updated`, `Comment updated`.
- **The `Edited` label** (`EditedLabel`): ` · Edited` after the time.
  - It is plain text (no link or button), with the exact time as the `title` and the relative time for screen readers.
  - It is never colour alone.

### 4.19 Ordered admin lists (F047 Home picks, `HomePicksPage`, `HomePickPanel`)
- **Page:** `PageHeader` with breadcrumbs, then a list section (`h2.pf-section-title` `Picks` + `.pf-section-title__count` `{n} of 4`) and an `Add a game` section with a search field. Non-admins get the `Admins only` `EmptyState` as the page `h1`.
- **Rows** (`ol.pf-home-picks > li.pf-home-picks__row`): `surface`, `border`, `--pf-radius`, `10px 12px` padding; a 96 px 16:9 thumbnail, the title as a link (ellipsised), meta lines, then the actions. A state that hides the item from visitors is a badge in words (`Hidden: unpublished`), never a dimmed row alone.
- **Width:** the list and the `Add a game` form share `--pf-post-list-max`. Today only the form is capped, so at 1,280 px a row is about 1,200 px wide *(the list cap, proposed, UI-POLISH-4 § 8)*.
- **Row actions:** ghost `--sm` buttons `Move up`, `Move down`, `Remove`, named with the item (`Move {title} up`, `Remove {title} from home picks`). Moves are buttons, not drag and drop. A move that can't happen (first/last) is `aria-disabled`, not removed, so the row's buttons don't shift.
  - They are 8 px apart (`--pf-space-2`, § 5.5). Today the gap is 4 px *(proposed, UI-POLISH-4 § 8)*.
- **Saving:** each action writes the whole list at once. While it runs, every row action is `aria-disabled` and the pressed button shows a decorative 12 px spinner. Success is announced in the page's polite status line (§ 4.12); failure is `toast.error("Couldn't save home picks", message)` and the list re-reads.
- **Focus:** after a move, the same button on the moved row, or the row's other move button when it reached an end; after a remove, the `Remove` now at that index, else the previous one, else the search field; after an add, the result's button (now `Added`, `aria-disabled`).
- **Capacity:** when the list is full every `Add` is `aria-disabled` and a `p.pf-muted.pf-small` says how to make room (`Remove a pick to add another.`).
- **Sidebar panel** (`HomePickPanel`, game page, admins only, published games only): `section.pf-panel` with `h2.pf-panel__title` `Home page`. One `--sm` toggle button whose text changes (`Feature on home` default / `Remove from home` ghost) and carries no `aria-pressed` (the § 4.9 toggle-text rule); focus stays on it, and a toast confirms (`Featured on the home page` / `Removed from the home page`). When full it is `aria-disabled` with `Home picks are full.` and a `Manage home picks` link. The panel is hidden while loading and on errors (admin-only chrome, no error state).
- **The owner's notification** (F061, `homePicked`): `{title} is a staff pick on the home page`. No admin is named.
  - The avatar slot shows the game's 36 px thumbnail (`img.pf-notif__game-thumb`, `--pf-radius-sm`, decorative), or a star on `surface-2` when there is none.
  - The meta line has a decorative `★` kind glyph (`.pf-notif__kind--home-pick`).
  - The setting is `My games picked for the home page`.

### 4.20 Following tags (F059 `FollowTagButton`, `FollowedTags`, feed labels)
- **Tag page `Follow`:**
  - It is in the `PageHeader` actions, before `Copy link`, only for tags that can be `#tags`. It is the header's one primary.
  - It has the `FollowButton` look and behaviour: `+ Follow` (primary), then `Following` (ghost), which shows `Unfollow` in danger colours on hover and focus. Its name is `{text} #{tag}`.
  - It is never `disabled`; busy is `aria-busy`. Signed out, it goes to `/login?next=…`.
  - **Signed in,** it waits for the followed-tags list (loaded once per user). While the list loads, an invisible `span.pf-follow-tag-slot` (108 × 40 px, `aria-hidden`) holds its place, so `Copy link` doesn't move *(proposed, UI-POLISH-4 § 9)*. On a load failure or an older server it is hidden.
  - **Toasts:** `Following #{tag}` with `New posts and games with #{tag} will show in your feed.`, and `Couldn't follow #{tag}` / `Couldn't unfollow #{tag}` with the server's sentence.
- **Settings → `Followed tags`:**
  - `section.pf-panel#pf-followed-tags[aria-labelledby]`, with a focusable `h2`. It is in "On this page" between `Muted` and `Blocked users`.
  - **Copy:** the intro `Posts and new games with these tags show in your feed. Only you can see this list.`, the count `{n} of {max} tags`, then rows of `#tag` (link), `Followed {date}` and `Unfollow`.
  - **Unfollow** isn't optimistic: the row leaves when the server confirms, with the toast `Unfollowed #{tag}`. Focus then goes to the next row's `Unfollow`, else the previous one, else the heading.
  - **Looks the same as Blocked users** *(proposed, UI-POLISH-4 § 6)*: the intro and empty lines are `pf-small`; the tag and date sit in `span.pf-followed-tags__text`, which stacks at 480 px and below with `Unfollow` on the right; `Unfollow` shows a 12 px spinner while busy.
- **Feed labels:** an item that is in the feed because you follow its tag says `From #{tag}`, with the tag as a link.
  - **Posts:** `p.pf-post__context` above the author, in the Pinned slot.
  - **Game items:** in the meta line, as plain text (§ 4.3).
- **`Post with #tag`** (F058): a ghost `--sm` link with a decorative `✎` in the tag page's Posts head, for signed-in viewers.
  - It opens your own Posts section with `#{tag} ` typed and the caret after it.
  - When the draft already has 5 tags, or `#{tag} ` would take it over 500 characters, the tag isn't added. An info toast says why: the title `#{tag} not added`, with the message `Your draft already has 5 #tags. Only the first 5 are linked.` or `It would make the post longer than 500 characters.` *(proposed, UI-POLISH-4 § 10)*.

---

## 5. Interaction rules

### 5.1 Focus after actions
| Action | Focus goes to |
|---|---|
| Navigation to another page (PUSH/POP after the first) | the new page's `h1` (F048), else `#pf-main` + title announced; opt-outs: Help `?topic=`, post `?reply=`, game `?comment=`, Posts heading after delete |
| Profile section change | stays on the section link, else the current section link, else the shell h1; title announced |
| Paging / filter change in place | the page `h1` or the results summary `h2` (`tabIndex=-1`, `:focus:not(:focus-visible)` hides the ring for pointer users) |
| Dialog opens | `[data-autofocus]` (Cancel in confirms, Close in the sheet), else first focusable |
| Dialog closes | the opener; when the opener was deleted, the item that took its place, else the previous, else the list heading |
| Item removed from a list (history, tray, collection items, blocked users) | the item that took its place, else the previous one, else the list heading / empty-state action |
| Load more | stays on the button; when it goes away, the first new item (`cellFocusTargets`); on failure, the status line's Retry |
| Menu item chosen | route change → new h1; current page → the menu button |
| Log out | the user-menu button, else `#pf-main` |
| Form submit fails validation | the first invalid control (dialogs too) |
| Block from a post, reply or comment (F042b) | the `Show …` button of the placeholder that replaced the item, else the first placeholder for that user, else `#pf-main` (next frame, `preventScroll`) |
| Item actions menu item chosen | `⋯` first, then the action; dialogs return to `⋯`; Block follows the row above |
| Inline editor opens / closes (Save, Cancel, Escape) | the textarea (caret at the end) / the item's `⋯`, else its `article` (§ 4.18) |
| Unsave or delete on the Saved posts page | the `⋯` of the card that took its place, else the previous card's, else the `h1`. Undo focuses the restored card's `⋯`. |
| Form submit fails on the server | stays on the submit button; the `Alert` (`role="alert"`) is read |
| Picker dialog (`From screenshots`) | opens on `Cancel`, then the first enabled item once loaded; `Add`, `Cancel` and Escape return to the opener (§ 4.8) |
| Reorder, remove or add in an ordered admin list (Home picks) | see § 4.19: the moved row's button, the `Remove` now at that index, or the result's `Added` button |
| Unfollow in Settings → Followed tags | the next row's `Unfollow`, else the previous one, else the panel heading |
| Unblock on a profile | the profile `⋯` (today the `Block` button) *(proposed, UI-POLISH-4 § 5)* |
| Arriving from `Post with #tag` or `Share as a post` | the composer textarea, caret after the added text; route focus doesn't take it back |

Programmatic focus targets that aren't controls get `tabIndex={-1}` and the CSS pair:

```css
X:focus:not(:focus-visible) { outline: none; }
```

Never write `X:focus { outline: none }` without a `:focus-visible` rule after it.

**Headings** get the pair once, from a shared rule *(proposed, UI-POLISH-4 § 14; G7)*:
- The rule is `.pf-app :is(h1, h2, h3)[tabindex="-1"]:focus:not(:focus-visible) { outline: none; }`.
- New heading targets need no copy of their own.
- It is limited to headings on purpose: a bare `[tabindex="-1"]` would also match roving menu items, and would beat their forced-colours outline.

### 5.2 Announcements
- Page changes: `#pf-route-announcer` (polite, atomic). It reads `document.title` without the ` · Pixelforge Arcade` suffix.
- Async results: a `role="status"` line next to the control that started them.
- Errors that need immediate attention: `role="alert"`, used sparingly for form-level errors and the desktop offline banner.
- Don't announce what focus already announces.
- `Spinner` carries `role="status"` and an `aria-label`. Inside a button this adds "Loading" to the button's name.
  - **Rule**: a spinner inside a button is `<Spinner decorative />` (`aria-hidden`), and the button carries `aria-busy` while busy.
- **A small action inside a larger link** (the `/notifications` mute action) gets `aria-describedby` pointing at the item's summary, so its short name has context.

### 5.3 Reduced motion
See § 2.6. Nothing moves, slides, pops or shimmers without `prefers-reduced-motion: no-preference`, and every highlight has a static equivalent.

### 5.4 Keyboard models
| Widget | Model |
|---|---|
| User menu, item actions menu | APG menu button (§ 4.9), one `useMenuButton` hook |
| Menu sheet, dialogs | modal dialog: trap, Escape, return focus |
| Tabs | APG tabs, automatic activation (Feed, Notifications, Admin, Leaderboard); manual where switching is costly |
| Mention and tag autocomplete | textarea keeps the textbox role; `aria-autocomplete="list"`, `aria-activedescendant` into a `listbox` (`Suggested people` after `@`, `Suggested tags` after `#` in post, reply and post-edit composers); ↑/↓ wrap, Enter inserts, Tab closes the list and moves on, Escape closes until the query changes. Tag options read `#{tag}` with the game count at the end |
| Lightbox | ←/→ previous/next, Escape closes |
| Key capture (controls) | capture mode announced; Escape cancels |
| Skip link | first Tab stop, `Skip to content` → focuses `#pf-main` (no hash change, so it works under the hash router) |

### 5.5 Touch targets
- **The rule:** at 640 px and below, every interactive control has a hit area of at least **44 × 44 px**.
  - The visible shape may be smaller when padding or a pseudo-element extends the hit area.
  - Controls placed side by side keep at least 8 px between hit areas.
- **Above 640 px,** the WCAG 2.2 AA minimum applies: 24 × 24 px, or enough spacing.
- **Shipped (UI-POLISH-1 § 4, the 640 px block at the end of `styles.css`):**
  - `.pf-btn`, `.pf-iconbtn` and `.pf-tab` have a 44 px minimum;
  - the narrow header's Log in and ☰ are 44 px from 860 px down;
  - chips are 36 px plus the 8 px gap;
  - the link buttons in the comment, post and reply action rows are 44 px tall;
  - the heart's hit area is extended with `::after`.
- **Techniques:**
  - A control that can grow does, with `min-height: var(--pf-hit)`.
  - **Every `.pf-btn` (including `--sm`) is already 44 px tall** at 640 px and below (`styles.css:9068-9071`; `min-height` wins over `height`). Don't add a hit-area `::after` to a `.pf-btn`.
    - `.pf-tag-posts__compose::after` and `.pf-followed-tags__unfollow::after` are redundant (AUDIT-2026-12-23-4 L2) and go when their blocks are next touched.
  - A glyph button that must keep its look gets a centred 44 × 44 `::after` (`left: 50%; top: 50%; width/height: var(--pf-hit); transform: translate(-50%, -50%)`) on a `position: relative` button.
  - An extended hit area never reaches sideways into a neighbour's 8 px.
- **Inline text links are exempt** (WCAG 2.5.8's inline exception). The size of a link inside a sentence or a meta line is set by its line: mentions, `#tags`, `by @owner`, `From #tag`.
  - Such a link is never drawn as a badge or chip (§ 4.3).
  - The exemption doesn't cover link buttons in action rows (`.pf-linkbtn`), which keep the 44 px floor.
- **Raised to the floor in UI-POLISH-2 § 1-2:**
  - the `/notifications` mute action (23 px, which also fails 2.5.8 above 640 px);
  - the blocked-item `Show …`, `Show more replies`, the collection item controls and `Retry` link buttons;
  - the reply-form and comment-form ✕;
  - `.pf-iconbtn--sm` and `.pf-toast__close`.

### 5.6 Colour is never the only signal
- Selected or current states pair colour with weight and a bar (§ 4.6).
- Errors pair red with text.
- The "Updated" badge pairs green with a label.
- Hearts pair pink with a filled shape and a count.
- The switch pairs green with the knob position.

### 5.7 Forced colours (Windows High Contrast)
- Don't use `outline: none` as the only focus style. Use `outline: 2px solid transparent`, so the system colour appears.
- Selected tabs and nav items need a border or outline that survives forced colours. The inset `box-shadow` bar is dropped in forced-colours mode, so add `@media (forced-colors: active) { … { outline: 2px solid Highlight } }`.
- The mention list already does this (`styles.css` 8509).

---

## 6. Writing style for UI text

### 6.1 Voice
- Friendly, plain and short. Talk to the player as "you".
- Exclamation marks are allowed only in celebrations ("Welcome back, Mia!", "Game uploaded!") and the empty arcade invitation.
- **US English:** favorites, color, canceled.

### 6.2 Capitalisation and punctuation
- **Sentence case everywhere:** buttons, headings, tabs, menu items, labels and toasts. Proper nouns keep their capitals: Pixelforge Arcade, Studio.
  - The desktop native menu is sentence case too (`My &profile`, `Take &screenshot`, `&Upload a game`; review 17 D7). The mnemonics stay unique within each menu.
- **Buttons and links** have no end punctuation, except an ellipsis when another step follows: `Local folder…`, `New from template…`.
- **Empty-state titles** have no full stop. Body sentences do.
- **Ellipsis and quote characters** are real characters (`…` `“ ”` `’`). New source files build them with `String.fromCodePoint` (ASCII-only source rule).

### 6.3 Standard words
| Concept | Use | Don't use |
|---|---|---|
| authentication | **Log in**, **Log out**, **Sign up** | Sign in, Sign out, Register, Login (as a verb) |
| account creation page | h1 `Create your account`, button `Sign up` | |
| uploading | page and menu `Upload a game`, header `+ Upload`, submit `Upload game` | Upload new game |
| retrying | `Try again` (page/section `ErrorState`), `Retry` (inline `LoadError`/`LoadMoreStatus`) | Reload, Refresh |
| more items | `Load more` (cursor lists), `Show more …` (nested replies/collections), `See all →` (shelf to full page) | More, View all |
| going back | `Back to the {thing}` (`Back to the arcade`, `Back to the game`, `Back to the first page`) | `Back to game`, `‹ Back` |
| destructive | verb + object in the dialog title (`Delete this post?`), the bare verb on the button (`Delete`), `This can't be undone.` when true | Are you sure? |
| privacy | `Only you can see this …` | |
| per-item safety | `Block` (visible) / `Block @{u}` (name); `Report` / `Report {kind} by {name}`; the dialog heading `Report {kind} by {name}` | Flag, Hide user |
| muting | `Mute post`, `Mute thread`, `Mute notifications` (game), `Mute this post` (on a notification). The toast is the title `Post muted` / `Thread muted` with the message saying what stops (`Replies, hearts and mentions in it won't notify you.` / `Replies, hearts and pins in it won't notify you.`), and `Post unmuted` / `Thread unmuted` with no full stop. Today both sentences are in the title (gap G13) *(the split, proposed, UI-POLISH-4 § 12)*. | Silence, Ignore |
| saving posts | menu `Save post` / `Unsave post`; toasts `Post saved` (action `View saved posts`) and `Removed from saved posts` (action `Undo`); page `Saved posts` | Bookmark, Favorite (favorites are games) |
| editing | menu `Edit` (name `Edit your {kind}`); buttons `Cancel` and `Save`; toasts `Post updated`, `Reply updated`, `Comment updated`; label `Edited` | Modify, Update (as a button) |
| tags in posts | `#tag` links; section `Posts with #{tag}`; list `Suggested tags`; hint `Only the first 5 #tags are linked.` | hashtag (in UI text) |
| sharing screenshots in posts | lightbox `Share as a post`; composer tool `From screenshots`; dialog `Add from your screenshots`, primary `Add {n} screenshots`; tile state `Adding…` | Import, Attach (attach is for game and collection cards) |
| admin-curated home games | badge `Staff pick`; page and link `Home picks` / `Manage home picks`; panel `Home page` with `Feature on home` / `Remove from home`; toasts `Featured on the home page` / `Removed from the home page`; notification `{title} is a staff pick on the home page`; setting `My games picked for the home page` | Editor's choice, Featured (taken by F029 and the home block's heading) |
| following tags | button `Follow` / `Following` / `Unfollow` (name `Follow #{tag}`); toasts `Following #{tag}` (message `New posts and games with #{tag} will show in your feed.`), `Unfollowed #{tag}`, `Couldn't follow #{tag}`; Settings `Followed tags`, `{n} of {max} tags`, `Followed {date}`; feed `From #{tag}` | Subscribe, Watch |
| posting to a tag | link `Post with #{tag}`; when skipped, the toast `#{tag} not added` *(proposed, UI-POLISH-4 § 10)* | Tag this, Hashtag |
| end of a feed | `No more activity.` *(proposed, UI-POLISH-4 § 1)*; section lists say `No more posts.` | That's all, End of feed |

### 6.4 Messages
- **Load failures:** `Couldn't load {thing}.` + `Retry` (sentence, full stop). Not "Could not", not "Failed to".
- **Network:** `Can't reach the server` / `Check your connection and try again.`
- **Validation:** say what is allowed, not what is wrong: `3–24 characters: letters, numbers and underscores.`, `At least 8 characters.`, `Title is required.` A missing required field in a dialog says where to act: `Describe the problem in Details.` Never "Please".
- **Server errors:** `errorMessage(err)` (the server's sentence), never a status code alone.
- **Counts:** `formatCount` (`1.2k`), `plural(n, "game", "games")`; never "game(s)".
- **Dates:** `formatDate` (the viewer's locale with a short month: `Dec 18, 2026` in en-US), `formatMonthYear` for "Joined".

---

## 7. Platform constraints
- **Sandboxed game iframe:**
  - Games run in `sandbox` iframes. The UI never styles or reads inside them.
  - Player controls live in the bar outside the frame.
  - The native menu's Screenshot and Controls items dispatch `PLAYER_SCREENSHOT_EVENT` and `PLAYER_CONTROLS_EVENT`. With no player mounted, they show the polite toast `Open a game first` (review 17 D3).
- **Desktop hash router:**
  - Never use bare `href="#id"` for in-page jumps without a click handler that calls `preventDefault`. The skip link, the Docs table of contents and `OnThisPage` (§ 4.16) do this.
  - Shared URLs use `appShareUrl` (the server origin), not `#/` URLs.
- **Native menu:** it only navigates (`ROUTES` in `apps/desktop/src/nativeMenu.ts`) or dispatches events. Every menu destination must be a real route with an `h1`, so F048 can land focus there.
- **Shared package:**
  - `apps/desktop/src/__tests__` render the real UI. Selectors they rely on include `main h1`, `.pf-creators h1`, `main a.pf-chip`, `.pf-post__pinned`, `.pf-tag-tile`, `.pf-alert--error`, `[role="alert"]`, `[role="status"]`, `label[for="pf-search-input"]`, the footer and sheet link texts, `Browse games`, `Creators` and `Recently active`.
  - Since F040 they also rely on the accessible names `Mute post by {name}`, `Unmute post by {name}`, `Block @{u}` (posts, replies, profiles) and `Heart reply by {name}, {n} hearts`; the classes `.pf-post__mute`, `.pf-blocked-item[data-blocked-item]`, `li.pf-muted-list__row--post` and `a.pf-muted-list__post`; and the offline banner's `Dismiss` button.
  - Since F053-F057 they also rely on:
    - **names:** the menu buttons `More actions for {kind} by {name}` (opened before choosing `Mute post by Kai`, `Block @sam`, `Pin to profile`, `Unpin`, `Edit your post`, `Edit your reply`, `Edit your comment` and `Save post by Kai`); the menu name `Actions for reply by Sam`; and `#more-btn-c1`;
    - **labels:** the textarea labels `Post text` and `Comment text`, the `Suggested tags` listbox and its options;
    - **text:** `Copy link` on the permalink page (found by text, so it must stay a visible page action), the h1 `Saved posts`, the h2 `Posts with #puzzle`, `Show more posts`, the toasts `Post saved`, `Link copied`, `Post updated` and `Comment updated`, and the editor's `form [role="alert"]`.
  - Since F051 + F047 (`f051.desktop.test.tsx`) they also rely on: `main section.pf-featured` with `a.pf-featured__hero h3`, `a.pf-featured__item strong` and `.pf-badge.pf-badge--pick` (one per pick; none on top-rated side items); `form.pf-post-composer` with `ul.pf-post-composer__images > li.pf-post-composer__image[data-state]`; the h1 `Home picks`; and `ol.pf-home-picks > li.pf-home-picks__row[data-pick-id]` with `a.pf-home-picks__title` and the text `by @{owner}`.
  - Since F058, F059 and F061 (`f058`, `f059` and `f061.desktop.test.tsx`) they also rely on:
    - **F058:** `section.pf-tag-posts a.pf-tag-posts__compose`.
    - **F059:**
      - `main .pf-pagehead button.pf-follow-tag` (`Follow #puzzle`);
      - `section#pf-followed-tags` with `h2#pf-followed-tags-title`, `li.pf-followed-tags__row[data-tag]`, `a.pf-followed-tags__tag`, `.pf-followed-tags__count` (`1 of 50 tags`) and `button.pf-followed-tags__unfollow` (`Unfollow #puzzle`);
      - `main p.pf-post__context`;
      - `main .pf-feeditem__tag` with the text `From #retro`.
    - **F061:** `img.pf-notif__game-thumb` in the avatar slot, `.pf-notif__kind--home-pick` (`aria-hidden`, `★`), and the text `{title} is a staff pick on the home page`.
  - **UI-POLISH-4 changes two of these tests** (desktop-dev; UI-POLISH-4 § 0.1):
    - `f042.desktop.test.tsx:189-190` must open `More actions for @sam` before choosing `Block @sam` (§ 4.9);
    - `f040.desktop.test.tsx:45` and `:251` must look for the mute toast's title and message separately (§ 6.3).
  - A UI change that alters any of these must say so in its spec.
- **ASCII-only source in new UI files:** non-ASCII text (`…`, `→`, `✎`, `·`) is built with `String.fromCodePoint`.
- **Desktop chrome:** `apps/desktop/src/desktop.css` (`.pfd-*`) uses the `--pf-*` tokens with fallbacks.

---

## 8. Known gaps and inconsistencies
Each gap is tracked in the audit with a file:line reference and a fix.

| Id | Gap |
|---|---|
| G1 | Spacing tokens exist (UI-POLISH-1), but most rules still use raw px. They migrate when touched (§ 2.5). |
| G2 | Type tokens exist and there is one `h1` size, but there are still 43 distinct raw `font-size` values (36 at audit 3; most of the new ones are in the F060 block) and 34 `!important`s (§ 2.4). |
| G3 | 38 raw hex colours outside `:root`, including near-duplicate tints and five spellings of on-accent text (§ 2.1). |
| G4 | Raw radii and z-indexes (§ 2.2, § 2.3). |
| G5 | Off-scale breakpoints (§ 3). |
| G6 | Four tab implementations with three selected styles (§ 4.6). |
| G7 | Focus-reset rules for programmatic targets are written per component, 18 times. A shared rule scoped to headings, `.pf-app :is(h1, h2, h3)[tabindex="-1"]:focus:not(:focus-visible)`, makes them redundant *(proposed, UI-POLISH-4 § 14)*. The copies go when their components are touched (review 9's CSS test asserts two of them by name). An unscoped `[tabindex="-1"]` rule is rejected, because it would match roving menu items (§ 5.1). |
| G8 | ~~Local reduced-motion checks~~. Closed in UI-POLISH-2 § 9.3: every JavaScript scroll uses `scrollBehavior()`. |
| G9 | No placeholder colour token. Browsers apply their defaults; they currently pass contrast, but nothing guarantees it. |
| G10 | Docs and the Game stats row keep custom headers (accepted; § 4.7). |
| G11 | ~~No overflow pattern for per-item actions~~. Closed by F056 (§ 4.9, § 4.15). The profile header is the remaining adopter (AUDIT-2026-12-23-4 M5; its `⋯` is *proposed, UI-POLISH-4 § 5*). |
| G12 | Two counter formats: `{n} / {max}` (posts, replies, editors) and `{n}/{max}` (comment forms) (§ 4.11; AUDIT-2026-12-23-3 L6). *Closes with UI-POLISH-4 § 13 (proposed).* |
| G13 | Mute toasts put two sentences in the title (`Post muted. Replies, hearts …`), against § 4.12 (§ 6.3; AUDIT-2026-12-23-3 L5). *Closes with UI-POLISH-4 § 12 (proposed).* |
| G14 | ~~A disabled-while-busy button that drops focus~~. Closed by F059 (`FeedPage.tsx` `Load more` is `aria-disabled` with a ref guard). The Feed's remaining load-more gaps (the failure line and focus at the end) are AUDIT-2026-12-23-4 M1. |
| G15 | ~~Raw disabled looks on the F051, F047 and tag-section controls~~. Closed by the review 19 fixes. The two base looks (idle `.5` / `not-allowed`, busy `.7` / `progress`) are in § 4.1. |
| G16 | The `.pf-btn--sm` hit-area `::after` rules on `.pf-tag-posts__compose` and `.pf-followed-tags__unfollow` are redundant (§ 5.5; AUDIT-2026-12-23-4 L2). They are removed with their design tests when touched. |

## 9. Changelog
- **2026-12-23 (audit 4):**
  - Updated for F058 + F062 (`bc39e71`), F059 (`9124357`), review 20 (`06bdffe`) and F061 + F063 (`f413051`). It describes the code at `f413051`.
  - **New, shipped:**
    - § 4.20, following tags (the tag page `Follow`, Settings `Followed tags`, the feed labels, `Post with #tag`);
    - the F061 notification in § 4.19;
    - the two base disabled looks in § 4.1;
    - three focus rows in § 5.1;
    - the word rows for following tags and staff pick notifications in § 6.3;
    - the desktop selectors from `f058`, `f059` and `f061` in § 7.
  - **New rules:** keep hues to their roles (§ 2.1), no links inside badges or chips (§ 4.3), the inline-link exemption and "no `::after` on `.pf-btn`" (§ 5.5).
  - **Proposed (UI-POLISH-4):**
    - the Feed load-more rules (§ 4.12, § 4.14);
    - the plain `From #tag` on game items (§ 4.3);
    - wrapping `#tag` buttons at 480 px (§ 3);
    - the lightbox weights (§ 4.1, § 4.13);
    - the profile `⋯`, with `Copy link` kept visible (§ 4.9, § 4.15);
    - one button size in header rows (§ 4.1);
    - Followed tags matching Blocked users (§ 3, § 4.20);
    - the accent star (§ 2.1);
    - the Home picks width and gap (§ 4.19);
    - the `Follow` placeholder (§ 4.20);
    - the `#tag not added` toast (§ 4.20, § 6.3);
    - mute toast titles (§ 6.3);
    - the comment counter (§ 4.11);
    - the shared heading focus reset (§ 5.1, G7).
  - **Gaps:** G14 and G15 closed; G2 updated; G7, G12 and G13 have a fix proposed; G16 is new. It goes with AUDIT-2026-12-23-4 and UI-POLISH-4.
- **2026-12-23 (later):**
  - Updated for UI-POLISH-3 (`84f2fd0`) and F051 + F047 (`db234b9`). Every UI-POLISH-3 marker is removed; each item was checked against `packages/ui/src`.
  - **Corrected:** § 4.9 no longer puts the Studio Open menu at z 45 (it is 30, raw).
  - **New rules:** picker dialogs (§ 4.8), the `--pick` badge (§ 4.3), lightbox actions (§ 4.13), dialog load-more (§ 4.14), busy submits (§ 4.1), sub-page links in `PageHeader` actions (§ 4.7), § 4.19 ordered admin lists, two focus rows (§ 5.1), two live regions (§ 4.12), two word rows (§ 6.3), the Home picks rows at 640 px (§ 3).
  - **Desktop selectors** from `f051.desktop.test.tsx` added to § 7.
  - **Gaps:** G14 narrowed to Feed; G15 is new.
- **2026-12-23:**
  - Updated for UI-POLISH-2 (`8740677`), F053 (`5e3256a`), F056 (`75995cd`), F055 + F057 (`3002ab7`), review 18 (`a9579b5`) and F054 (`00c0e17`). The F056 markers are removed.
  - **New sections and rules:**
    - § 4.18 inline editors;
    - the post-list width rule in § 4.4;
    - the in-page popover layer and its rule in § 2.3;
    - the page-level and section-level load-more buttons in § 4.14;
    - § 4.15 rewritten as shipped, with the quiet `Delete` and the "your" naming exception.
  - **Updated:** the counter format in § 4.11, and the words for saving, editing and tags in § 6.3.
  - **Desktop selectors** from F053-F057 added to § 7.
  - **Gaps:** G8 and G11 are closed; G12-G14 are new.
  - It goes with AUDIT-2026-12-23-3 and UI-POLISH-3.
- **2026-12-21:**
  - Updated for UI-POLISH-1 (`e09b304`), review 17 (`a408de2`) and F040 + F042b (`4f923bc`); the UI-POLISH-1 markers are removed.
  - New sections: § 4.15 per-item actions, § 4.16 `OnThisPage`, the blocked-item state in § 4.10, and the item actions menu in § 4.9 (shipped with F056, 2026-12-22).
  - New rules (shipped in UI-POLISH-2, 2026-12-22): § 5.2 (decorative spinner, context for small actions), § 5.5 (the `::after` technique and the remaining targets), § 4.11 (dialog field errors), and § 6.3 and § 6.4 (copy).
  - It goes with AUDIT-2026-12-21-2, UI-POLISH-2 and the F056 design.
- **2026-12-18:** first version, from the code at `f223feb`, F034, F041/F048 and reviews 1–16. It goes with AUDIT-2026-12-18-1 and UI-POLISH-1.
