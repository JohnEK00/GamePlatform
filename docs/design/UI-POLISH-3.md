# UI-POLISH-3: one post-list width, one editor footer, a quiet post Delete, in-page popover layering

- **Status:** **shipped** in `84f2fd0` (2026-12-23): § 1-8 and the § 9 tests. The § 11 items stay open. See "Implementation notes (as shipped)" at the end.
- **Size:** S, one round. Mostly `styles.css`, plus small changes to `CommentForm`, `CommentEditForm`, `PostCard`, `ItemMenu`, `SavedPostsPage` and `SettingsPage`.
- **Areas:** frontend only. No backend, engine, API or migration changes.
- **Source:** [AUDIT-2026-12-23-3](AUDIT-2026-12-23-3.md). The rules are in [DESIGN.md](../DESIGN.md); the items marked *(proposed, UI-POLISH-3)* there are the ones this round ships.
- **Keep out of:** `GamePlayer.tsx`, the F060 room and net UI, and `styles.css` from the `/* ---------- F060: online multiplayer ---------- */` comment to the end of the file. Another session is working there.
  - Append the new CSS for this round **before** that comment, after the F057 block (currently ending at line 9076).
  - If the F060 work has moved that comment, re-locate it by its text.

**Fixes in this round:**

| Severity | Findings |
|---|---|
| M | M1, M2, M3 |
| L | L1, L2, L3, L4 |
| carried | C5 (UI-POLISH-2 leftover P2-1) |

**Deferred (§ 11):** M4, L5, L6, C1-C4.

**Constraints:**
- No new dependencies.
- New files are ASCII-only. Build any non-ASCII text with `String.fromCodePoint`. Existing files keep their characters.
- Every new value uses a token (`--pf-space-*`, `--pf-fs-*`, `--pf-hit`, `--pf-radius-*`, and the two new tokens in § 1.1 and § 4.1).

## 0. Read first

### 0.1 Desktop test impact
**None.** This round changes no selector, accessible name or text that `apps/desktop/src/__tests__` uses:
- **`f030.desktop.test.tsx:214`:** finds the permalink's page-level `Copy link`, which is unchanged.
- **`f036`, `f040`, `f053`, `f055`, `f056` and `f057`:**
  - They open `More actions for … by …`, which is unchanged.
  - They read `Edit your …`, `Save post by …`, `Comment text`, `#more-btn-c1` and `form [role="alert"]`, which are all unchanged.
  - `f057.desktop.test.tsx:277-297` (the 409) checks the alert and the kept text, not focus, so § 2.3 doesn't affect it.
- **`f054.desktop.test.tsx`:**
  - It reads the h2 `Posts with #puzzle`, `Show more posts` and the `Suggested tags` listbox. § 1 only adds `max-width`.
  - § 4 changes the mention list's `z-index` value only.
- **`f055.desktop.test.tsx`:** it reads the h1 `Saved posts` and the post text. § 1 and § 5 change only the width and the button class.

Still run `npm test -w @webgame/desktop` (the push gate).

### 0.2 UI tests whose expectations change
| Test | Why |
|---|---|
| `PostCard.f056.test.tsx:45`, `PostCard.test.tsx:151` | They assert the post `Delete` class (`pf-btn pf-btn--ghost pf-btn--sm pf-btn--danger-text`). It becomes `pf-linkbtn pf-linkbtn--danger pf-post__delete` (§ 3). The name `Delete post by {name}` is unchanged. |
| `CommentEditForm.test.tsx:115-125` (the 409 / 422 / 429 loop) | It expects focus in the textarea after a server error. Focus now stays on `Save` (§ 2.3). Change `expect(document.activeElement).toBe(box())` to `toBe(screen.getByRole("button", { name: "Save" }))`, and rename the test `… focus stays on Save`. |
| `design.f056.test.ts:47` | It asserts `z-index: var(--pf-z-popover);` on `.pf-itemmenu__menu`. It becomes `var(--pf-z-inpage)` (§ 4.2). |
| any `CommentForm`, `Comments` or `CommentItem` test that asserts the submit button is `disabled` **while busy** | While busy it is now `aria-disabled="true"` (§ 2.2). It stays `disabled` when the text is blank. Re-run first; change only what fails. |
| any `SettingsPage` test that asserts `Save profile` is `disabled` while saving | `aria-disabled` now (§ 8) |

### 0.3 Files touched
- **Styles:** `packages/ui/src/styles.css`.
- **Code:**
  - `src/components/CommentForm.tsx`, `CommentEditForm.tsx`, `PostCard.tsx` and `ItemMenu.tsx`;
  - `src/pages/SavedPostsPage.tsx` and `SettingsPage.tsx`.

## 1. One post-list width (M1)

### 1.1 Token
In `:root`, after `--pf-max: 1240px;` (line 31):

```css
  /* UI-POLISH-3: the widest a list of PostCards gets (DESIGN.md 4.4). */
  --pf-post-list-max: 720px;
```

### 1.2 CSS
1. **Profile Posts** (line 6500-6503): replace the literal `max-width: 720px;` with `max-width: var(--pf-post-list-max);`. Nothing changes visually.
2. **Section lists.** In the new UI-POLISH-3 block, add:
   ```css
   /* UI-POLISH-3 section 1: post sections never run wider than the profile's Posts list. */
   .pf-tag-posts > *,
   .pf-attached-posts > * {
     max-width: var(--pf-post-list-max);
   }
   ```
   This covers the heading, the list, the status line and the `Show more posts` row, so the button stays centred under the cards. The sections stay left-aligned in their page.
3. **Saved posts** is a page-level list, so make it a centred column like `/feed`:
   ```css
   /* A centred column like .pf-feed: 760 px including the container's 20 px padding = 720 px of cards. */
   .pf-saved-page {
     max-width: calc(var(--pf-post-list-max) + 40px);
   }
   ```
   At 640 px and below the container padding is 14 px, so the cards are simply full width.

**Result at 1,280 px:** the Saved posts cards are 720 px and centred under a centred `h1`, as on Feed. The tag, collection and game Posts sections are 720 px and left-aligned (the game page's main column is about 836 px). At 768 px and below nothing changes.

## 2. Editors and comment forms: one footer, focus kept while saving (M2)

### 2.1 CSS
1. **`.pf-comment-form__actions`** (line 1761-1765): add `flex-wrap: wrap;` and `gap: var(--pf-space-2) var(--pf-space-3);`.
2. **New UI-POLISH-3 block:**
   ```css
   /* UI-POLISH-3 section 2: the comment form footer stacks like the post editor's (DESIGN.md 4.18). */
   @media (max-width: 640px) {
     .pf-comment-form__actions {
       flex-direction: column;
       align-items: stretch;
     }
     .pf-comment-form__buttons {
       justify-content: flex-end;
     }
   }
   /* The Ctrl/Cmd+Enter hint is for keyboards: hidden on touch-only screens. */
   @media (hover: none) and (pointer: coarse) {
     .pf-comment-form__kbd {
       display: none;
     }
   }
   ```

**Result at 375 px:**
- The counter has its own line, and `Cancel` and `Save` (44 px each) sit right-aligned under it. This matches `.pf-post-edit__foot`.
- On a phone the counter reads `12/2000` with no shortcut.
- On a laptop with a touchscreen (`hover: hover`), the hint stays.
- This applies to every comment form: the top-level form, reply forms and the editor.

### 2.2 `CommentForm.tsx`: busy keeps focus on Save
On the submit button (line 194-202):
- change `disabled={busy || !value.trim()}` to `disabled={!value.trim()}`;
- change `aria-disabled={blocked || undefined}` to `aria-disabled={blocked || busy || undefined}`;
- keep `aria-busy={busy || undefined}` and the decorative spinner.

`send()` already ignores `busy` (line 95), so clicks and Ctrl/Cmd+Enter during a request do nothing. While busy, the button keeps focus, and its look comes from `.pf-btn[aria-disabled="true"]` (line 493): `opacity: .5`. This is DESIGN § 4.1 (use `aria-disabled` when focus must stay).

### 2.3 `CommentEditForm.tsx`: errors leave focus on Save
In the `catch` (line 93-100), delete `textarea()?.focus();` and its comment. Focus stays on `Save` (DESIGN § 5.1, "Form submit fails on the server"), and the form's `Alert` (`role="alert"`) is read. This matches `PostEditForm` (line 175).

`textarea()` is still used by the `textareaRef` effect, so keep the helper.

### 2.4 Unchanged on purpose
- **The counter formats** (`12 / 500` and `12/2000`) are deferred (L6, § 11).
- **Validation failures** in `PostEditForm` (line 130-133) keep focusing the textarea. That is DESIGN § 4.11 (a failed submit focuses the field to fix), so it isn't a server error.

## 3. The post `Delete` is a link button (M3)

### 3.1 `PostCard.tsx` (line 360-370)
Change `className="pf-btn pf-btn--ghost pf-btn--sm pf-btn--danger-text"` to `className="pf-linkbtn pf-linkbtn--danger pf-post__delete"`. Everything else stays the same:
- `type`;
- `aria-haspopup="dialog"`;
- `aria-label={\`Delete post by ${name}\`}`;
- the `ConfirmDialog`, the toast and `onDeleted`.

### 3.2 CSS
In the UI-POLISH-3 block:

```css
/* UI-POLISH-3 section 3: Delete on a post looks like the replies link (DESIGN.md 4.15). */
.pf-post__delete {
  display: inline-flex;
  align-items: center;
  min-height: 28px;
  padding: 2px 6px;
  border-radius: var(--pf-radius-sm);
  font-weight: 600;
  text-decoration: none;
}
.pf-post__delete:hover,
.pf-post__delete:focus-visible {
  color: var(--pf-danger);
  text-decoration: underline;
  text-underline-offset: 2px;
}
```

- **Contrast:** at rest it is `muted`, 5.72:1 on `surface`. On hover and focus it is `danger`, 5.67:1.
- **Phones:** at 640 px and below, the existing `.pf-post__actions .pf-linkbtn { min-height: var(--pf-hit) }` rule (line 8836-8842) makes it 44 px tall.
- **Older servers:** without the F031 fields, the row is `justify-content: flex-end`. `Delete` and `⋯` then sit together on the right, which is unchanged.

**Result:** on your own post the row reads `♥ 3`, `💬 2 replies`, `Delete`, then `⋯` at the far end, all borderless, as on replies and comments.

## 4. In-page popovers stay under the header (L1)

### 4.1 Token
In `:root`, before `--pf-z-header: 40;` (line 58):

```css
  /* UI-POLISH-3: popovers inside page content (item menu, mention list) scroll under the sticky header. */
  --pf-z-inpage: 30;
```

### 4.2 CSS
- **`.pf-itemmenu__menu`** (line 8439): `z-index: var(--pf-z-inpage);`.
- **`.pf-mention-list`** (line 8724): `z-index: var(--pf-z-inpage);`. The value is the same, now named.
- **Forced colours.** Add to the existing `@media (forced-colors: active)` block of the item menu (line 8496-8504):
  ```css
    .pf-itemmenu__btn[aria-expanded="true"] {
      outline: 2px solid Highlight;
      outline-offset: 2px;
    }
  ```

### 4.3 `ItemMenu.tsx`: measure the room above from the header
In the placement effect (line 63-74), replace the measurement with:

```ts
const rect = btn.getBoundingClientRect();
const below = window.innerHeight - rect.bottom;
// The sticky header covers the top of the viewport: the room above starts under it.
const header = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--pf-header-h")) || HEADER_FALLBACK;
const above = rect.top - header;
setUp(below < el.scrollHeight + PLACEMENT_MARGIN && above > below);
```

Add `const HEADER_FALLBACK = 64;` next to `PLACEMENT_MARGIN`, with the comment `/** --pf-header-h when CSS isn't loaded (tests). */`. The file stays ASCII.

**Result:**
- A menu opens upward only when there is more room between the header and the button than below it.
- An open menu scrolls under the header, not over it.

## 5. Saved posts `Load more` (L2)
In `SavedPostsPage.tsx` (line 334-343):
- `className="pf-btn pf-btn--ghost"` becomes `className="pf-btn"`;
- `<Spinner size={12} decorative />` becomes `<Spinner size={14} decorative />`.

The page-level rule (DESIGN § 4.14) is a default `pf-btn` with a 14 px spinner, as on Feed and Notifications. The full-width rule at 640 px and below (`styles.css:9054-9058`) is unchanged.

## 6. No attachment card under the post editor (L3)
In `PostCard.tsx` (line 344), change `{post.attachment && !hideAttachment ? …` to `{post.attachment && !hideAttachment && !editing ? …`.

The editor's note (`To change images or the attachment, delete the post and post it again.`) is shown whenever the post has an attachment, so it still says what can't change. After Save or Cancel the card comes back with the body.

## 7. Tokens in the F053-F057 CSS (L4)

| Line | Rule | Change |
|---|---|---|
| 8958 | `.pf-post-edit__thumb { border-radius: 6px }` | `var(--pf-radius-sm)` |
| 8976 | `.pf-post-edit__describe { font-size: 0.85rem }` | `var(--pf-fs-small)` (the link-button size) |
| 9008 | `.pf-post__edited { font-size: 0.88rem }` | `var(--pf-fs-ui)` |
| 9047 | `.pf-saved-page__list { gap: 12px }` | `var(--pf-space-3)` |
| 9073-9076 | `.pf-comment__head > span[aria-hidden="true"] { color: var(--pf-muted); margin-inline: -6px; }` | keep the colour; write the margin as `margin-inline: calc(var(--pf-space-1) - 10px);` |

**About the margin:** the value is the same -6 px, written against the head's 10 px gap and the 4 px step, so the dot keeps its 4 px of space on each side. Gluing the dot to `Edited` so it can't start a wrapped line needs a markup change in `EditedLabel`. That isn't worth a test churn in this round, so it is accepted.

## 8. Carried: `Save profile` keeps focus while saving (C5)
In `SettingsPage.tsx`:
- **New ref:** `const savingRef = useRef(false);`.
- **In `save`** (line 95), directly after `e.preventDefault();`: `if (savingRef.current) return;`.
- **Set the ref with the state:** `savingRef.current = true` next to `setSaving(true)` (line 122), and `savingRef.current = false` in the `finally` (line 135).
- **The button** (line 218): `disabled={saving}` becomes `aria-disabled={saving || undefined}`. Keep `aria-busy`.

## 9. Tests to add
Every new test lives in `packages/ui/src/__tests__/`.

### 9.1 `design.polish3.test.ts` (new; reads `styles.css` like `design.polish2.test.ts`, with a copy of its `block()` and `blocks()` helpers, lines 22-37)
1. **Tokens:** `:root` contains `--pf-post-list-max: 720px;` and `--pf-z-inpage: 30;`.
2. **Post list width:**
   - the CSS contains the selector list `.pf-tag-posts > *,\n.pf-attached-posts > * {`, and its block contains `max-width: var(--pf-post-list-max)`;
   - `block(css, ".pf-saved-page")` contains `calc(var(--pf-post-list-max) + 40px)`;
   - the profile rule contains `var(--pf-post-list-max)` and no literal `720px`.
3. **Comment footer:**
   - `block(css, ".pf-comment-form__actions")` contains `flex-wrap: wrap`;
   - a `@media (max-width: 640px)` section contains `.pf-comment-form__actions {` with `flex-direction: column`;
   - a `(hover: none) and (pointer: coarse)` section hides `.pf-comment-form__kbd`.
4. **Post delete:** `block(css, ".pf-post__delete")` contains `min-height: 28px` and `font-weight: 600`, and has no `border:`.
5. **Layers:** `.pf-itemmenu__menu` and `.pf-mention-list` contain `z-index: var(--pf-z-inpage)`. A `forced-colors` section contains `.pf-itemmenu__btn[aria-expanded="true"]`.
6. **Tokens migrated:** `.pf-post__edited` contains `var(--pf-fs-ui)`, `.pf-saved-page__list` contains `var(--pf-space-3)`, and `.pf-comment__head > span[aria-hidden="true"]` contains `calc(var(--pf-space-1) - 10px)`.

### 9.2 `CommentForm.polish3.test.tsx` (new)
1. **Busy:** render `CommentForm` with `busy` and a non-blank value.
   - The submit button is **not** `disabled`, and has `aria-disabled="true"` and `aria-busy="true"`.
   - Clicking it doesn't call `onSubmit`.
   - If it had focus before `busy` was set (rerender), it still has focus.
2. **Blank:** with `value=""` the submit button is `disabled` (unchanged).

### 9.3 `CommentItem.polish3.test.tsx` (new, or extend `CommentItem.f057.test.tsx`)
- Open the editor and change the text. Mock `editComment` to reject with `ApiError("conflict", …, 409)`, then press `Save`.
- **While pending:** `document.activeElement` is the `Save` button.
- **After the rejection:** it is still `Save`, and the alert has the server's sentence.

### 9.4 `PostCard.polish3.test.tsx` (new)
1. **Your own post** (`canDelete: true`): the button named `Delete post by Mia` has the class `pf-linkbtn pf-linkbtn--danger pf-post__delete`. The order of the row's controls is the heart, the replies link, `Delete`, then `More actions for post by Mia`.
2. **Editing a post with a game attachment:** choose `Edit` from the menu. `.pf-post-attachment` isn't in the card. After `Cancel` it is back.

### 9.5 `ItemMenu.polish3.test.tsx` (new)
**Placement:** stub `HTMLElement.prototype.getBoundingClientRect` for the `⋯` button as `{ top: 200, bottom: 228 }`, set `window.innerHeight = 400`, and define `scrollHeight` on the menu as 250.
- **Without `--pf-header-h`** (the 64 px fallback): above = 136, below = 172. The menu opens **down**: no `pf-itemmenu__menu--up`.
- **With the button at `{ top: 330, bottom: 358 }`:** above = 266, below = 42. The menu opens **up**.

### 9.6 Pages
- **`SavedPostsPage`:** with one page and a `nextCursor`, the `Load more` button's class is exactly `pf-btn`.
- **`SettingsPage`:** while `updateMe` is pending, `Save profile` has `aria-disabled="true"`, isn't `disabled`, and a second submit makes no second request.

## 10. Acceptance
Run from the repo root, chained with `&&`:

```sh
npm test -w @webgame/ui && npm test -w @webgame/ui && npm run typecheck -w @webgame/ui && npm run build:ui && npm run build:web && npm test -w @webgame/desktop
```

**Manual check:**

| Width | Page | Check |
|---|---|---|
| 1280 | `/me/saved` | The cards are 720 px wide and centred under the `h1`, like `/feed`. |
| 1280 | `/tags/{tag}` and `/c/{id}` | The Posts section is 720 px and left-aligned, with `Show more posts` centred under the cards. |
| 375 | a game page, editing your comment | The counter is on its own line, with `Cancel` and `Save` right-aligned under it. There is no `Ctrl+Enter` hint on a phone. |
| any | comment editor, screen reader | Press `Save`: the reader stays on "Save, dimmed/unavailable, busy", and with a 409 it reads the alert. Focus is still on `Save`. |
| any | your own post in the feed | `Delete` is muted text like `💬 2 replies` and turns red with an underline on hover. |
| 375 × 667 | a game owner's comment menu near the lower middle of the screen | The menu opens downward, or upward only below the header. Scrolling with it open slides it under the header. |
| any | edit a post that has an attachment | No attachment card under `Cancel` / `Save`. It's back after closing. |
| any | `/settings`, Save profile | Focus stays on the button while saving. |
| Windows high contrast | any item menu | The open `⋯` has a system-coloured outline. |

**After the round:** ux-designer removes the *(proposed, UI-POLISH-3)* markers in DESIGN.md. frontend-dev doesn't edit DESIGN.md.

## 11. Deferred

| Id | Who | What |
|---|---|---|
| M4 | product-planner, then frontend-dev and desktop-dev | The profile `⋯` menu, designed in the audit (M4). It changes `f028.desktop.test.tsx:219` (`Copy link` by text) and the profile `Block @u` in `f042.desktop.test.tsx`, and `BlockControls` needs a menu opener. |
| L5 | frontend-dev and desktop-dev | Mute toast titles: `Post muted` with the message `Replies, hearts and mentions in it won't notify you.`, `Thread muted` with `Replies, hearts and pins in it won't notify you.`, and `Post unmuted` / `Thread unmuted`. Eight UI test files plus `f040.desktop.test.tsx` assert today's text. |
| L6 | frontend-dev | The comment counter becomes `{n} / {max}`, the next time `CommentForm` is touched (`CommentForm.f046.test.tsx`, `MentionAutocomplete.test.tsx`). |
| C1, C2 | frontend-dev | Token, `!important` and off-scale breakpoint migration as components are touched. |
| C3 | frontend-dev | The `Muted {n}` count, with the three `Muted` region and heading tests. |
| C4 | frontend-dev | The shared `.pf-app [tabindex="-1"]:focus:not(:focus-visible)` reset, deleting the 18 per-component copies (update `review9.test.tsx:287-294`). |
| G14 (Feed) | frontend-dev | `FeedPage.tsx:333`: `Load more` uses `aria-disabled={state.loadingMore \|\| undefined}` instead of `disabled`, with `loadMore` ignoring repeat calls while loading. Do it the next time `FeedPage` is touched. |

All § 11 items are **still open** after `84f2fd0`.

## Implementation notes (as shipped, 2026-12-23)
- **Commit:** `84f2fd0`, frontend-dev only; no desktop source or desktop test changes.
- **Checked against the code by ux-designer:**

  | Spec | Status | Evidence |
  |---|---|---|
  | § 1 | shipped as specified | `:root` `--pf-post-list-max: 720px`; the profile rule uses the token; the `.pf-tag-posts > *, .pf-attached-posts > *` cap and `.pf-saved-page { max-width: calc(var(--pf-post-list-max) + 40px) }` are in the new `/* ---------- UI-POLISH-3 ---------- */` block, before the F060 comment |
  | § 2.1 | shipped as specified | `.pf-comment-form__actions` wraps with `gap: var(--pf-space-2) var(--pf-space-3)`; the 640 px stack and the `(hover: none) and (pointer: coarse)` hint rule |
  | § 2.2 | shipped as specified | `CommentForm.tsx`: `disabled={!value.trim()}`, `aria-disabled={blocked \|\| busy \|\| undefined}` |
  | § 2.3 | shipped as specified | `CommentEditForm.tsx`: the `textarea()?.focus()` in the `catch` is gone; the doc comment now says focus stays on Save |
  | § 3 | shipped as specified | `PostCard.tsx`: `pf-linkbtn pf-linkbtn--danger pf-post__delete`; the `.pf-post__delete` rules |
  | § 4 | shipped as specified | `--pf-z-inpage: 30` before `--pf-z-header`; `.pf-itemmenu__menu` and `.pf-mention-list` use it; the forced-colours `[aria-expanded="true"]` outline; `ItemMenu.tsx` `HEADER_FALLBACK = 64` and the header-relative `above` |
  | § 5 | shipped as specified | `SavedPostsPage.tsx`: `pf-btn`, 14 px spinner |
  | § 6 | shipped as specified | `PostCard.tsx`: `!editing` on the attachment card |
  | § 7 | shipped as specified | all five token swaps |
  | § 8 | shipped as specified | `SettingsPage.tsx`: `savingRef` guard, `aria-disabled={saving \|\| undefined}` |
  | § 9 | shipped | `design.polish3.test.ts`, `CommentForm.polish3`, `CommentItem.polish3`, `PostCard.polish3`, `ItemMenu.polish3`, `SettingsPage.polish3`; `SavedPostsPage.test.tsx` updated for § 9.6. The § 0.2 expectation changes landed in `CommentEditForm.test.tsx`, `PostCard.test.tsx`, `PostCard.f056.test.tsx`, `PostCard.f053.test.tsx` and `design.f056.test.ts`. |

- **Line numbers** in this spec are from `cd5e278`. F051 + F047 (`db234b9`) landed first and moved most `styles.css` rules down by about 200 lines; the changes were made by selector, so nothing was misplaced.
- **Not in this round** (unchanged, recorded in DESIGN.md): the Studio Open menu `.pf-menu` still writes `z-index: 30` rather than `var(--pf-z-inpage)`. § 4.2 didn't list it.
- The DESIGN.md *(proposed, UI-POLISH-3)* markers are removed.
