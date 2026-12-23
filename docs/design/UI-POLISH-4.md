# UI-POLISH-4: Feed load-more focus, one `From #tag` look, wrapping tag buttons, lightbox and profile action rows

- **Status:** proposed (2026-12-23). Not started.
- **Size:** M, one round:
  - § 1-11 are small changes to existing components, plus `styles.css`;
  - § 5 (the profile `⋯`) is the largest item;
  - § 12-14 clear carried debt.
- **Areas:** frontend-dev (`packages/ui`), and desktop-dev for one desktop test (§ 0.1). No backend, engine, API or migration changes.
- **Source:** [AUDIT-2026-12-23-4](AUDIT-2026-12-23-4.md). The rules are in [DESIGN.md](../DESIGN.md); the items marked *(proposed, UI-POLISH-4)* there are what this round ships.
- **Keep out of:** `GamePlayer.tsx`, `ScreenshotDialog.tsx`, the F060 room and net UI, and `styles.css` from the `/* ---------- F060: online multiplayer ---------- */` comment (line 9471 at `f413051`) to the end of the file.
  - Append the new CSS in a new `/* ---------- UI-POLISH-4 ---------- */` block **after** the last feature block before the F060 comment, and **before** that comment.
    - At `f413051` the last block is F061, ending at line 9469.
    - F064 (explore posts) is being built in the working tree and adds a `/* ---------- F064: explore posts ---------- */` block there. If it has landed, go after it.
  - If the F060 work has moved that comment, find it again by its text.
- **Line numbers** are from `f413051`.
  - Uncommitted F064 work changes `TagPosts.tsx` (moving its list logic into `usePostCursorList.ts`), `styles.css`, `HomePage.tsx`, `nav.ts` and `WebGameApp.tsx`.
  - Find every change by its selector, component or text, not by line.
  - `a.pf-tag-posts__compose` keeps its classes in that refactor, so § 3 still applies.

**Fixes in this round:**

| Severity | Findings |
|---|---|
| M | A4-M1, A4-M2, A4-M3, A4-M4, A4-M5 (was audit-3 M4) |
| L | A4-L1, A4-L3, A4-L4, A4-L5, A4-L6, A4-L7, A4-L8 |
| carried | audit-3 L5 (mute toasts), audit-3 L6 (comment counter), C4 (narrowed: headings) |

**Not in this round (§ 17):** A4-L2 (accepted), C1 and C2 (migrate when touched).

**Constraints:**
- No new dependencies.
- New files are ASCII-only. Build any non-ASCII text with `String.fromCodePoint`. Existing files keep their characters, but the ASCII-only files listed in each section stay ASCII.
- Every new CSS value uses a token: `--pf-space-*`, `--pf-fs-*`, `--pf-hit`, `--pf-radius-*`, `--pf-post-list-max` or `--pf-accent`.

## 0. Read first

### 0.1 Desktop test impact
**One desktop test changes (desktop-dev):** `apps/desktop/src/__tests__/f042.desktop.test.tsx:187-212` (`#/u/sam: Block @sam opens the dialog …`). After § 5, `Block @sam` on a profile is a menu item inside `More actions for @sam`.

Change the start of the test from:

```ts
const block = await waitFor(() => byLabel("Block @sam"), "Block @sam button");
expect(text(block)).toBe("Block");
```

to:

```ts
const more = await waitFor(() => byLabel("More actions for @sam"), "profile More actions button");
expect(more.getAttribute("aria-haspopup")).toBe("menu");
await act(async () => more.click());
const block = await waitFor(() => document.querySelector<HTMLElement>('[role="menuitem"][aria-label="Block @sam"]'), "Block @sam menu item");
expect(text(block)).toBe("Block @sam");
```

Everything after it is unchanged:
- the dialog `Block @sam?` with focus on `Cancel`;
- the PUT;
- the notice heading `You blocked @sam` with focus on it;
- `byLabel("Unblock @sam")` is present and `byLabel("Block @sam")` is `null`. The menu is closed, so the item isn't in the DOM.

**Checked and unaffected:**
- **`f028.desktop.test.tsx:219`:** finds the profile's `Copy link` by text. It stays a visible button (§ 5).
- **`f030.desktop.test.tsx:214`:** the permalink's `Copy link` is unchanged.
- **`f040.desktop.test.tsx:45` and `:251`:** these **do change** with § 12. `POST_MUTED_TOAST` is asserted with `text(document.body).includes(…)`. After § 12 the title and message are separate elements, so the body text reads `Post mutedReplies, hearts …`.
  - Replace the constant with `POST_MUTED_TITLE = "Post muted"` and `POST_MUTED_MESSAGE = "Replies, hearts and mentions in it won't notify you."`.
  - Wait for both: `text(document.body).includes(POST_MUTED_TITLE) && text(document.body).includes(POST_MUTED_MESSAGE)`.
- **`f051.desktop.test.tsx`:** the selectors (`.pf-badge.pf-badge--pick`, `ol.pf-home-picks > li.pf-home-picks__row[data-pick-id]`, `a.pf-home-picks__title`) are unchanged by § 8.
- **`f058.desktop.test.tsx`:** `a.pf-tag-posts__compose` is unchanged. § 3 only adds a 480 px rule.
- **`f059.desktop.test.tsx`:** these are unchanged:
  - `main .pf-pagehead button.pf-follow-tag`;
  - `section#pf-followed-tags`, `h2#pf-followed-tags-title`, `li.pf-followed-tags__row[data-tag]`, `a.pf-followed-tags__tag`, `.pf-followed-tags__count` and `button.pf-followed-tags__unfollow`;
  - `main p.pf-post__context`;
  - `main .pf-feeditem__tag` with the text `From #retro`. § 2 **adds** a class and keeps `pf-feeditem__tag`; § 6 wraps the tag link in a span but keeps its class; § 9's placeholder is a `span`, not a `button`.
- **`f061.desktop.test.tsx:242-245`:** checks the class, `aria-hidden` and the star glyph, not the colour (§ 7).

So the desktop work is **two files**: `f042` (§ 5) and `f040` (§ 12). Run `npm test -w @webgame/desktop` (the push gate).

### 0.2 UI tests whose expectations change
| Test | Why |
|---|---|
| `ScreenshotLightbox.f051.test.tsx:60` | `Share as a post` class becomes `pf-btn pf-btn--sm pf-btn--primary` (§ 4). |
| `ProfileHeader.f042.test.tsx`, `ProfilePage.f028.test.tsx:134-148` | `Block @{u}` and `Report` are now items in the profile `⋯` (§ 5). Open `More actions for @{u}` first. The Report item's name is `Report @{u}`, and the dialog heading stays `Report profile: @mia`. Re-run first; change only what fails. |
| `FeedPage.test.tsx:104`, `:111`, `FeedPage.f059.test.tsx:86` | The Games empty state's title becomes `No new games yet` (§ 11). |
| `CommentItem.f018`, `CommentItem.f056`, `MutePostButton`, `MutedList.f040`, `NotificationSettings.f018`, `NotificationsPage.f018`, `NotificationsPage.f040`, `PostCard.f056` tests | The mute toast titles lose their second sentence and full stop (§ 12). Assert the title and the message separately. |
| `CommentForm.f046.test.tsx:71`, `MentionAutocomplete.test.tsx:282` | `10/2000` and `9/2000` become `10 / 2000` and `9 / 2000` (§ 13). |
| `FollowedTags.f059.test.tsx` (anything that reads the intro or the empty line's class) | Both gain `pf-small` (§ 6). The texts are unchanged. |

### 0.3 Files touched
- **Styles:** `packages/ui/src/styles.css`.
- **Code:**
  - `src/pages/FeedPage.tsx` and `src/pages/TagPage.tsx`;
  - `src/components/FeedItem.tsx`, `ScreenshotLightbox.tsx`, `ProfileHeader.tsx`, `ItemMenu.tsx`, `Block.tsx`, `FollowedTags.tsx`, `BlockedUsers.tsx`, `FollowTag.tsx`, `PostComposer.tsx`, `CommentForm.tsx`, `muteSupport.ts`, `MutePostButton.tsx`, `MuteThreadButton.tsx`, `CommentItem.tsx` and `PostCard.tsx` (the mute texts only), and `src/pages/NotificationsPage.tsx` (the mute texts only);
  - `src/itemMenu.ts`.

---

## 1. Feed `Load more` follows the load-more rules (A4-M1)
**File:** `FeedPage.tsx` (ASCII-only).

### 1.1 State and refs
- Add `noMore: boolean` to `FeedState`, with `false` in `INITIAL`.
- New refs next to `moreRef`:
  - `const retryRef = useRef<HTMLButtonElement>(null);`
  - `const pendingFocus = useRef<LoadMoreFocus | null>(null);`
  - `LoadMoreFocus` is exported from `common.tsx` (line 118).
- **Imports:** add `applyLoadMoreFocus`, `loadMoreHasFocus`, `LoadMoreStatus` and `type LoadMoreFocus` from `../components/common`. `LoadError` stays imported, because `SuggestedCreators` uses it.

### 1.2 `loadMore`
1. **At the start** (after the guards): if `retryRef.current` is `document.activeElement`, set `pendingFocus.current = { kind: "more" }`.
2. **Set `noMore: false`** together with `loadingMore: true`.
3. **On success**, before `setState`:
   - `const hadFocus = loadMoreHasFocus(moreRef.current);`
   - `const before = listRef.current?.querySelectorAll("article[data-feed-id]").length ?? 0;`
   - When `p.nextCursor` is `null` (the button will go away) and `hadFocus` is true, set `pendingFocus.current = { kind: "item", index: before }`. `applyLoadMoreFocus` clamps the index to the last item, so when nothing new came, focus goes to the last item.
   - In the same `setState`, set `noMore: p.items.length === 0 && p.nextCursor === null`.
4. **On failure:** when `loadMoreHasFocus(moreRef.current)` is true, set `pendingFocus.current = { kind: "retry" }`.

### 1.3 The focus effect (new, after `focusAfter`)
```ts
useEffect(() => {
  const f = pendingFocus.current;
  if (!f) return;
  pendingFocus.current = null;
  // One target per item: its first link that is in the Tab order (the focusAfter rule).
  const items = Array.from(listRef.current?.querySelectorAll<HTMLElement>("article[data-feed-id]") ?? [], (a) =>
    a.querySelector<HTMLElement>("a[href]:not([tabindex='-1'])"),
  );
  applyLoadMoreFocus(f, { retry: retryRef.current, more: moreRef.current, items, fallback: document.getElementById(tabPanelId(TABS_ID)) });
}, [state]);
```

### 1.4 Render (replace lines 348-362)
```tsx
<LoadMoreStatus message={moreStatus} onRetry={state.moreError != null ? loadMore : undefined} retryRef={retryRef} />
{state.nextCursor && state.moreError == null && (
  <div className="pf-feed__more">{/* the existing Load more button, unchanged */}</div>
)}
```

`const moreStatus = state.moreError != null ? \`Couldn't load more: ${errorMessage(state.moreError)}\` : state.noMore ? "No more activity." : "";`

**Result:**
- **A failure:** the line is announced (the region was already mounted). `Load more` is replaced by `Retry`, and focus moves there if it was on `Load more`.
- **`Retry`:** starts the load, and focus goes back to `Load more`.
- **The last page:** focus moves to the first new item's first link (a post's author link, or a game item's actor or game link).
- **An empty last page:** `No more activity.` is read, and focus goes to the last item.
- **Unchanged:** `aria-disabled` + `aria-busy` while busy, the `loadingMoreRef` guard, and `FeedPage.f063.test.tsx:137-148` (the failure text and the `Retry` button both still render).

---

## 2. One look for `From #tag` (A4-M2)

### 2.1 `FeedItem.tsx` (ASCII-only), line 433
Change `<span className="pf-feeditem__tag">` (the `fromTag` one only) to `<span className="pf-feeditem__tag pf-feeditem__tag--from">`. `From your favorites` (line 431) is unchanged.

### 2.2 CSS (UI-POLISH-4 block)
```css
/* UI-POLISH-4 section 2: a label with a link is never a chip (DESIGN.md 4.3). "From #tag" reads like the post line. */
.pf-feeditem__tag--from {
  padding: 0;
  border: 0;
  border-radius: 0;
  background: none;
  font-size: inherit;
}
```

The meta line is `.pf-small` (`--pf-fs-small`), so the game item now reads `2h ago  From #retro` in one type size, as the post's context line does. The link keeps the F059 rule: `color: inherit`, weight 600, and an underline on hover and focus.

- **Contrast:** `muted` on `surface` is 5.72:1. The 600 weight is the non-colour cue, as for `#tag` links in post bodies (technique G182, DESIGN § 4.3).
- **Hit area:** an inline text link in a meta line (DESIGN § 5.5, the inline exemption, *proposed*). No `min-height`.

---

## 3. Long `#tag` buttons wrap on phones (A4-M3)
**CSS (UI-POLISH-4 block):**

```css
/* UI-POLISH-4 section 3: a button whose label holds a #tag (up to 24 characters) may wrap at 480 px and below,
   so nothing scrolls sideways at 320 px (DESIGN.md section 3). */
@media (max-width: 480px) {
  .pf-tag-posts__compose,
  .pf-tag-page .pf-empty__action .pf-btn {
    max-width: 100%;
    height: auto;
    min-height: var(--pf-hit);
    padding-block: var(--pf-space-2);
    white-space: normal;
    overflow-wrap: anywhere;
    text-align: center;
  }
}
```

- **`.pf-tag-page .pf-empty__action .pf-btn`** reaches `Show all #{tag} games` (`TagPage.tsx:123-134`) and `See all tags`. `EmptyState` wraps its `action` in `div.pf-empty__action` (`common.tsx`, the `EmptyState` render).
- **Unchanged:** the base `.pf-tag-posts__compose { white-space: nowrap }` rule, which `design.f058.test.ts:51` asserts. The 480 px rule overrides it only on phones.

**Result at 320 px with `#roguelike-deckbuilder`:** `✎ Post with #roguelike-deckbuilder` wraps to two centred lines in a 44 px or taller button that is at most 292 px wide. The page doesn't scroll sideways.

---

## 4. Screenshot lightbox action weights (A4-M4)
**File:** `ScreenshotLightbox.tsx`.

| Line | Now | Change to |
|---|---|---|
| 145 | `className="pf-btn pf-btn--sm"` (`Share as a post`) | `className="pf-btn pf-btn--sm pf-btn--primary"` |
| 154 | `🖼 Set as thumbnail` | `<span aria-hidden="true">🖼</span> Set as thumbnail` (the file already has non-ASCII literals, so keep the character) |
| 163 | `className="pf-btn pf-btn--sm pf-btn--danger"` (`Delete`) | `className="pf-btn pf-btn--sm pf-btn--ghost pf-btn--danger-text"` |

- **One primary:** `Share as a post` is shown only to the screenshot's author (`user.id === s.author.id`), so the dialog has at most one primary (DESIGN § 1.4).
- **Order:** unchanged (`View on game page`, `Share as a post`, `Open image`), as asserted in `ScreenshotLightbox.f051.test.tsx:63`.
- **Unchanged:** `Delete`'s `ConfirmDialog`, which keeps its filled `--danger-strong` confirm.
- **`--danger-text`** is `#ff8a98` on a transparent ghost: 7.9:1 on `surface` (the `.pf-modal` background).

---

## 5. Profile header: `⋯` for Block and Report, one button size (A4-M5, A4-L5)

### 5.1 `itemMenu.ts` (ASCII-only)
```ts
/** UI-POLISH-4: the profile header's More actions button and menu, e.g. `More actions for @sam`. */
export const profileMoreActionsLabel = (username: string) => `More actions for @${username}`;
export const profileMenuLabel = (username: string) => `Actions for @${username}`;
/** The profile's Report item, parallel to `Block @sam`. */
export const reportProfileText = (username: string) => `Report @${username}`;
```

### 5.2 `ItemMenu.tsx` (ASCII-only): label overrides and a header size
- **Props.** Replace `ItemMenuProps` with:

  ```ts
  type ItemMenuCommon = {
    groups: ItemMenuEntry[][];
    buttonId?: string;
    buttonRef?: Ref<HTMLButtonElement>;
    /** Extra classes for the button (the profile header passes `pf-itemmenu__btn--header`). */
    buttonClassName?: string;
  };
  export type ItemMenuProps = ItemMenuCommon &
    ({ kind: ItemMenuKind; authorName: string; buttonLabel?: undefined; menuLabel?: undefined } | { kind?: undefined; authorName?: undefined; buttonLabel: string; menuLabel: string });
  ```

- **Button:** `aria-label={props.buttonLabel ?? moreActionsLabel(props.kind!, props.authorName!)}` and `className={props.buttonClassName ? \`pf-itemmenu__btn ${props.buttonClassName}\` : "pf-itemmenu__btn"}`.
- **Menu:** `aria-label={props.menuLabel ?? itemMenuLabel(props.kind!, props.authorName!)}`.
- **Existing callers** (post, reply, comment) are unchanged.

### 5.3 `ProfileHeader.tsx`
1. **Imports:**
   - `useRef`;
   - `ItemMenu` and `ItemMenuEntry`;
   - `BlockDialog` and `useBlocks` from `./Block`;
   - `ReportDialog` and `useReportPrompt` from `./Report`;
   - `useAuth`;
   - `blockActionLabel` from `../blocks`;
   - `profileMoreActionsLabel`, `profileMenuLabel` and `reportProfileText` from `../itemMenu`.

   Remove the `ReportButton` import and the now-unused `FLAG` and `REPORT_LABEL` (lines 22-28).
2. **State:** `const [blockOpen, setBlockOpen] = useState(false);`, `const [reportOpen, setReportOpen] = useState(false);`, `const moreRef = useRef<HTMLButtonElement>(null);`, `const prompt = useReportPrompt();`, `const blocks = useBlocks();` and `const { user: me } = useAuth();`.
3. **`Copy link` in both views** gets the default size: `<CopyLinkButton … className="pf-btn pf-btn--ghost" />`. This applies on line 89 and on line 168 (your own profile, next to the 40 px `Edit profile`).
4. **The menu** (another person's profile only):
   ```tsx
   const canBlock = blocks.supported && !!me && me.id !== user.id && !blocked;
   const safety: ItemMenuEntry[] = [
     ...(canBlock
       ? [{ key: "block", text: blockActionLabel(user.username), className: "pf-profile__block", haspopup: "dialog" as const, onSelect: () => setBlockOpen(true) }]
       : []),
     { key: "report", text: reportProfileText(user.username), className: "pf-profile__report", haspopup: "dialog" as const, onSelect: () => prompt(() => setReportOpen(true)) },
   ];
   const more = (
     <ItemMenu
       key="more"
       buttonLabel={profileMoreActionsLabel(user.username)}
       menuLabel={profileMenuLabel(user.username)}
       buttonId="pf-profile-more"
       buttonRef={moreRef}
       buttonClassName="pf-itemmenu__btn--header"
       groups={[safety]}
     />
   );
   const focusMore = () => requestAnimationFrame(() => moreRef.current?.focus({ preventScroll: true }));
   ```
   The item names equal their text (`Block @sam`, `Report @sam`), so no `ariaLabel` is needed (DESIGN § 4.15: the name starts with the visible text).
5. **The rows** (replace lines 174-187):
   - **blocked:** `[<BlockControls key="block" user={user} blocked onUnblocked={focusMore} />, copyLink, more]`
   - **not blocked:** `[<FollowButton key="follow" … />, copyLink, more]`
6. **The dialogs**, once, after the `.pf-profile__actions` div:
   ```tsx
   {!isMe && <BlockDialog open={blockOpen} user={user} followState={followState} onClose={() => setBlockOpen(false)} />}
   {!isMe && <ReportDialog open={reportOpen} targetType="user" targetId={user.id} targetLabel={`@${user.username}`} onClose={() => setReportOpen(false)} />}
   ```
   - The `ItemMenu` focuses `⋯` before it runs `onSelect`, so `useModal` records `⋯` as the opener. `Cancel` and Escape return there.
   - A successful block moves focus to the `You blocked @{u}` heading (the `BlockDialog` default, unchanged).

### 5.4 `Block.tsx`: `BlockControls` hands focus to the caller after Unblock
- **New optional prop:** `onUnblocked?: () => void` (documented as "called after a confirmed unblock instead of focusing the Block button").
- **In `unblock`** (line 613): replace `focusBlock.current = true;` with `if (onUnblocked) onUnblocked(); else focusBlock.current = true;`.
- **Compatibility:** the non-blocked `Block` branch stays for other callers. `ProfileHeader` no longer renders it.

### 5.5 CSS (UI-POLISH-4 block)
```css
/* UI-POLISH-4 section 5: the profile's More actions button sits in a header row of 40 px buttons (DESIGN.md 4.9). */
.pf-profile__actions .pf-itemmenu {
  margin-left: 0;
}
.pf-itemmenu__btn--header {
  width: 40px;
  height: 40px;
  border-color: var(--pf-border);
  color: var(--pf-text);
}
@media (max-width: 640px) {
  .pf-itemmenu__btn--header {
    width: var(--pf-hit);
    height: var(--pf-hit);
  }
}
```

- **Look:** a ghost button with only the glyph. The existing hover and `[aria-expanded="true"]` rules give `surface-2` and `border`. The existing forced-colours `[aria-expanded="true"]` outline applies too.
- **Placement:** the menu opens right-aligned under `⋯` (`right: 0`), and flips above it under the existing rule.

**Result:**

| Profile | Row (every control 40 px; 44 px at 640 px and below) |
|---|---|
| another person's | `+ Follow` (primary), `🔗 Copy link`, `⋯` → `Block @sam`, `Report @sam` |
| blocked | `Unblock`, `🔗 Copy link`, `⋯` → `Report @sam` |
| signed out | `+ Follow` (to log in), `🔗 Copy link`, `⋯` → `Report @sam` (the `Log in to report content` toast) |
| yours | `Edit profile`, `🔗 Copy link` |

At 375 px the row fits on one line: about 108 + 120 + 44 px plus two 8 px gaps, against about 347 px.

### 5.6 Tag page header size (A4-L5)
In `TagPage.tsx:167`: `<CopyLinkButton url={…} className="pf-btn pf-btn--ghost" />`. `Follow` stays the default 40 px primary. The order (`Follow` before `Copy link`, `TagPage.f059.test.tsx:39-46`) is unchanged.

---

## 6. Followed tags and Blocked users match (A4-L1)

### 6.1 `FollowedTags.tsx` (ASCII-only)
1. **Intro (line 86):** `<p className="pf-muted pf-small pf-followed-tags__intro">`.
2. **Empty (line 92):** `<p className="pf-muted pf-small">`.
3. **Row (lines 101-106):** wrap the link and the date:
   ```tsx
   <span className="pf-followed-tags__text">
     <Link to={tagPath(t.tag)} className="pf-followed-tags__tag">{`#${t.tag}`}</Link>
     <span className="pf-small pf-muted">Followed <time dateTime={t.followedAt}>{formatDate(t.followedAt)}</time></span>
   </span>
   ```
4. **Busy spinner:** in the `Unfollow` button, `{store.isPending(t.tag) ? <Spinner size={12} decorative /> : null} {UNFOLLOW_TAG_TEXT}`. The name stays `Unfollow #tag` (it is the `aria-label`).

### 6.2 `BlockedUsers.tsx`
In the `Unblock` button (line 229): `{busy.has(u.id) ? <Spinner size={12} decorative /> : null} {UNBLOCK_BUTTON_TEXT}`. The name stays `Unblock @u` (`aria-label`). `f042.desktop.test.tsx:232` reads `text(unblock)` before it is pressed, so it still reads `Unblock`.

### 6.3 CSS (UI-POLISH-4 block)
```css
/* UI-POLISH-4 section 6: Followed tags reads like Blocked users, one panel below (DESIGN.md 4.20). */
.pf-followed-tags__intro {
  margin: calc(var(--pf-space-1) - 10px) 0 var(--pf-space-3);
  line-height: 1.45;
}
.pf-followed-tags__text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: var(--pf-space-3);
  row-gap: 2px;
}
@media (max-width: 480px) {
  .pf-followed-tags__row {
    flex-wrap: nowrap;
  }
  .pf-followed-tags__text {
    flex-direction: column;
    align-items: flex-start;
  }
}
```

- **The intro margin** is `-6px 0 12px`, the Blocked users intro written with tokens (Blocked users uses 14 px below; 12 px is the token step and is accepted).
- **The base `.pf-followed-tags__row`** keeps `flex-wrap: wrap` (`design.f059.test.ts:49`). The 480 px rule overrides it, so `Unfollow` stays at the right of the stacked tag and date, as `Unblock` does.

---

## 7. The staff pick star uses the accent (A4-L3)
**CSS:** `.pf-notif__kind--home-pick` (`styles.css:9467-9469`): `color: var(--pf-accent);` (6.84:1 on `surface`, 5.49:1 on `surface-3`). It is the colour of the `Staff pick` badge.

---

## 8. Home picks: one width, 8 px between row buttons (A4-L4)
**CSS:**
- **The cap**, in the UI-POLISH-4 block:
  ```css
  /* UI-POLISH-4 section 8: the list and the Add form share one width (DESIGN.md 4.19). */
  .pf-home-picks-section {
    max-width: var(--pf-post-list-max);
  }
  ```
  `.pf-home-picks-add` already has the same cap; this extends it to the `Picks` list section.
- **The gap:** `.pf-home-picks__actions` (`styles.css:8509-8514`): change `gap: var(--pf-space-1);` to `gap: var(--pf-space-2);`.

**Result at 1280 px:** the rows are 720 px wide, with the buttons about 500 px from the title. At 640 px and below the three 44 px buttons are 8 px apart (DESIGN § 5.5).

---

## 9. The tag page's `Follow` keeps its place while loading (A4-L6)
**File:** `FollowTag.tsx` (ASCII-only), lines 216-217.

Replace `if (user && (!store || store.status !== "ready")) return null;` with:

```tsx
if (user && store && (store.status === "idle" || store.status === "loading")) {
  // UI-POLISH-4 section 9: hold the button's place so Copy link doesn't jump when the list arrives.
  return <span className="pf-follow-tag-slot" aria-hidden="true" />;
}
if (user && (!store || store.status !== "ready")) return null;
```

**CSS (UI-POLISH-4 block):**

```css
/* The size of .pf-btn.pf-follow: 108 px wide, 40 px tall (44 px at 640 px and below through min-height). */
.pf-follow-tag-slot {
  display: inline-block;
  width: 108px;
  height: 40px;
  visibility: hidden;
}
@media (max-width: 640px) {
  .pf-follow-tag-slot {
    height: var(--pf-hit);
  }
}
```

- **The value:** `108px` is the existing `.pf-follow { min-width: 108px }` (`styles.css:3741`). It is a component dimension, not spacing.
- **Error or unsupported states:** still render nothing (accepted).
- **Tests:** `TagPage.f059.test.tsx:64` expects no `button.pf-follow-tag` in that state. The slot is a `span`, so it still passes.

---

## 10. `Post with #tag` says when the tag wasn't added (A4-L7)
**File:** `PostComposer.tsx` (ASCII-only), in the `initialTag` effect (lines 811-818).

`prefillTag` returns `null` for three reasons. Only the two "full" ones need words:

```ts
const res = prefillTag(latest.current.text, initialTag);
if (!res) {
  const body = latest.current.text;
  const hasTag = findHashtagTokens(body).some((t) => asciiLower(t.name) === initialTag);
  if (!hasTag) {
    const full = distinctHashtagCount(body) >= HASHTAGS_MAX;
    toast.show({
      kind: "info",
      title: `#${initialTag} not added`,
      message: full ? "Your draft already has 5 #tags. Only the first 5 are linked." : "It would make the post longer than 500 characters.",
    });
  }
}
```

- **Imports:** `findHashtagTokens`, `distinctHashtagCount`, `HASHTAGS_MAX` and `asciiLower` from `../hashtags`.
- **Optional helper:** `posts.ts` may export a small `prefillTagSkipReason(body, tag): "has" | "full" | "long" | null` so the composer doesn't repeat the logic. If it does, unit-test it in `posts.f058.test.ts`.
- **Unchanged:** focus, the caret, the scroll and the `?tag=` removal.
- **The toast** is polite (`role="status"`) and doesn't take focus, so the textarea keeps it.

---

## 11. The Games tab's empty state (A4-L8)
**File:** `FeedPage.tsx:304`. Replace it with:

```tsx
<EmptyState icon={GAMEPAD} title="No new games yet">
  New games from people and tags you follow appear here.
</EmptyState>
```

---

## 12. Mute toasts: a short title and a one-sentence message (audit-3 L5, G13)

### 12.1 `muteSupport.ts`
- **Texts:**
  ```ts
  threadMuted: "Thread muted",
  threadMutedMessage: "Replies, hearts and pins in it won't notify you.",
  threadUnmuted: "Thread unmuted",
  postMuted: "Post muted",
  postMutedMessage: "Replies, hearts and mentions in it won't notify you.",
  postUnmuted: "Post unmuted",
  ```
  `gameMuted` and `gameUnmuted` are unchanged (one sentence each).
- **Type:** `export type MuteToastTexts = { muted: string; mutedMessage?: string; unmuted: string };`
- **`useMuteToasts` and `useMuteToggle`** take `MuteToastTexts`. The mute toast becomes `toast.show({ kind: "success", title: texts.muted, message: texts.mutedMessage, action: { label: "Undo", onClick: undo } })`.

### 12.2 Callers pass the message
- `PostCard.tsx:214` and `MutePostButton.tsx:29`: `{ muted: muteToastText.postMuted, mutedMessage: muteToastText.postMutedMessage, unmuted: muteToastText.postUnmuted }`.
- `CommentItem.tsx:184` and `MuteThreadButton.tsx:18`: the thread equivalents.
- `NotificationsPage.tsx:170-173`: the post and thread branches add `mutedMessage`.
- `MutedList.tsx:76-77` uses only the unmuted texts, so it gets the shorter titles automatically.

---

## 13. One counter format (audit-3 L6, G12)
**File:** `CommentForm.tsx:183-185`. Replace the span with:

```tsx
<span className="pf-comment-form__count">
  {value.length} / {COMMENT_MAX_LENGTH}
</span>
```

**CSS (UI-POLISH-4 block):** `.pf-comment-form__count { font-variant-numeric: tabular-nums; }`. That is the DESIGN § 4.11 counter rule. The textarea's `maxLength` means it can never be over the limit, so there is no `too many` state.

---

## 14. One focus reset for programmatic heading targets (C4, narrowed)
**CSS (UI-POLISH-4 block):**

```css
/* UI-POLISH-4 section 14 (G7): headings that receive programmatic focus (tabIndex -1) show no ring for pointer
   users. Scoped to headings, so menu items and other roving tabindex controls keep their own focus styles. */
.pf-app :is(h1, h2, h3)[tabindex="-1"]:focus:not(:focus-visible) {
  outline: none;
}
```

- **Don't delete** the 18 per-component copies in this round. `review9.test.tsx:287-294` asserts two of them by name.
- **New code** relies on this rule, and the copies go when their components are next touched (DESIGN § 5.1, G7).
- **Why only headings:** a wider `[tabindex="-1"]` selector would also match `ItemMenu`'s `role="menuitem"` buttons. It would beat the forced-colours `Highlight` outline for pointer users.

---

## 15. Tests to add
Every new test lives in `packages/ui/src/__tests__/`.

### 15.1 `design.polish4.test.ts` (new; copy `block()` and `blocks()` from `design.polish3.test.ts`)
1. **Block placement:** `/* ---------- UI-POLISH-4 ---------- */` exists, after `/* ---------- F061` (and after `/* ---------- F064` when present) and before `/* ---------- F060`.
2. **Feed label:** `block(css, ".pf-feeditem__tag--from")` contains `padding: 0`, `border: 0`, `background: none` and `font-size: inherit`.
3. **Wrapping:** a `@media (max-width: 480px)` section contains `.pf-tag-posts__compose,` with `white-space: normal` and `min-height: var(--pf-hit)`.
4. **Profile `⋯`:** `block(css, ".pf-itemmenu__btn--header")` contains `width: 40px` and `height: 40px`; `.pf-profile__actions .pf-itemmenu` contains `margin-left: 0`.
5. **Followed tags:** `.pf-followed-tags__intro` contains `calc(var(--pf-space-1) - 10px)`, and a 480 px section contains `.pf-followed-tags__text {` with `flex-direction: column`.
6. **Colours and spacing:**
   - `.pf-notif__kind--home-pick` contains `var(--pf-accent)` and not `--pf-warning`;
   - `.pf-home-picks-section` contains `max-width: var(--pf-post-list-max)`;
   - `.pf-home-picks__actions` contains `gap: var(--pf-space-2)`.
7. **The slot:** `.pf-follow-tag-slot` contains `visibility: hidden`.
8. **Counter:** `.pf-comment-form__count` contains `tabular-nums`.
9. **Focus reset:** the CSS contains `.pf-app :is(h1, h2, h3)[tabindex="-1"]:focus:not(:focus-visible)`.

### 15.2 `FeedPage.polish4.test.tsx` (new)
1. **Last page:** the first page has two game items and `nextCursor: "c1"`, and the second has one item and `nextCursor: null`.
   - Focus `Load more`, click it, and wait.
   - `Load more` is gone, and `document.activeElement` is the first link inside the third `article[data-feed-id]`.
2. **Empty last page:** the second page is `{ items: [], nextCursor: null }`. The status line reads `No more activity.`, and focus is on the first link of the last article.
3. **Failure:** the second page rejects with `ApiError("unavailable", "Server busy", 503)` while `Load more` has focus.
   - The always-mounted `role="status"` line reads `Couldn't load more: Server busy`.
   - `Load more` isn't rendered, and `Retry` has focus.
   - Clicking `Retry` puts focus on `Load more` while the retried request is pending.
4. **Always mounted:** before any `Load more`, exactly one empty `p.pf-sr-only[role="status"]` sits after the list.

### 15.3 `ProfileHeader.polish4.test.tsx` (new)
1. **Another person's profile** (signed in, blocks supported):
   - The `.pf-profile__actions` children, in order, are `Follow …`, a button whose text ends in `Copy link`, and `More actions for @sam` (with `aria-haspopup="menu"` and the classes `pf-itemmenu__btn pf-itemmenu__btn--header`).
   - Opening the menu shows `Actions for @sam` with the menu items `Block @sam` and `Report @sam`, in that order.
2. **Block:** choosing `Block @sam` opens `Block @sam?` with focus on `Cancel`. `Cancel` returns focus to `More actions for @sam`.
3. **Report:** choosing `Report @sam` opens the dialog headed `Report profile: @sam`.
4. **Blocked view:** `Unblock @sam`, `Copy link` and `⋯`, with the menu holding only `Report @sam`. After the unblock resolves, focus is on `More actions for @sam`.
5. **Signed out:** choosing `Report @sam` shows the `Log in to report content` toast. There is no `Block` item.
6. **Your own profile:** `Edit profile` and `Copy link`, both with no `pf-btn--sm`, and no `⋯`.
7. **Sizes:** every `.pf-btn` in `.pf-profile__actions` lacks `pf-btn--sm` (A4-L5).

### 15.4 Component tests
- **`ScreenshotLightbox.polish4.test.tsx`:**
  - as the author, `Share as a post` has `pf-btn--primary`, `Delete` has `pf-btn--danger-text` and not `pf-btn--danger`, and there is exactly one `.pf-btn--primary` in the dialog;
  - as the game owner, `Set as thumbnail`'s accessible name is exactly `Set as thumbnail`.
- **`FeedItem.polish4.test.tsx`:** a `reason: "tag"` game item's label has the classes `pf-feeditem__tag pf-feeditem__tag--from`; a `reason: "favorite"` item's label has only `pf-feeditem__tag`.
- **`FollowTag.polish4.test.tsx`:** signed in, with `getFollowedTags` pending, `span.pf-follow-tag-slot[aria-hidden="true"]` renders and there is no `button`. Once it resolves, the `Follow #puzzle` button replaces the slot.
- **`FollowedTags.polish4.test.tsx`:**
  - the intro has `pf-small`, and each row has `span.pf-followed-tags__text` containing the tag link;
  - while `setTagFollowing` is pending, `Unfollow` contains an `aria-hidden` spinner and its name is still `Unfollow #puzzle`.
- **`PostComposer.polish4.test.tsx`:**
  - a restored draft with 5 distinct tags plus `initialTag="puzzle"` shows the toast `#puzzle not added` with `Your draft already has 5 #tags. Only the first 5 are linked.`;
  - a draft that already has `#puzzle` shows no toast;
  - a 498-character draft shows the over-the-limit message.
- **`muteSupport.polish4.test.tsx`:** `muteToastText.postMuted === "Post muted"`, `postMutedMessage` is the sentence, and neither unmuted text ends in `.`. Rendering `MutePostButton` and muting shows the title and the message as separate elements, with `Undo`.

## 16. Acceptance
Run from the repo root, chained with `&&`:

```sh
npm test -w @webgame/ui && npm test -w @webgame/ui && npm run typecheck -w @webgame/ui && npm run build:ui && npm run build:web && npm test -w @webgame/desktop
```

That is, in order:
1. `npm test -w @webgame/ui`, run twice;
2. `npm run typecheck -w @webgame/ui`;
3. `npm run build:ui`;
4. `npm run build:web`;
5. `npm test -w @webgame/desktop`, after desktop-dev's `f042` and `f040` changes (§ 0.1).

**Manual check:**

| Width | Page | Check |
|---|---|---|
| any, keyboard | `/feed`, on the last page | Press `Load more`. Focus lands on the first new item, not at the top of the page. |
| any, screen reader | `/feed`, offline before `Load more` | `Couldn't load more: …` is read, and focus is on `Retry`. |
| 375 | `/feed` with a followed-tag game | `From #retro` reads as text in the meta line, the same as above posts. No pill. |
| 320 | `/tags/roguelike-deckbuilder` signed in | `Post with #…` wraps. Nothing scrolls sideways. |
| 375 | `/tags/{long-tag}?sort=updated` with no games | `Show all #… games` wraps inside the dashed box. |
| any | your own screenshot's lightbox | `Share as a post` is the orange primary, and `Delete` is quiet red text. |
| 1280 and 375 | `/u/sam` | `Follow`, `Copy link` and `⋯` are the same height. `⋯` opens `Block @sam` and `Report @sam`. |
| 375 | `/settings` → Followed tags | The tag and date stack, with `Unfollow` on the right, as `Unblock` is below it. |
| 1280 | `/admin/home-picks` | The rows are 720 px wide, like the form. |
| first tag page of a session | `/tags/puzzle` signed in | `Copy link` doesn't jump when `Follow` appears. |
| Windows high contrast | `/u/sam`, menu open | `⋯` has the `Highlight` outline. |

**After the round:** ux-designer removes the *(proposed, UI-POLISH-4)* markers in DESIGN.md. frontend-dev doesn't edit DESIGN.md.

## 17. Deferred

| Id | Who | What |
|---|---|---|
| A4-L2 | frontend-dev | Remove `.pf-tag-posts__compose::after` and `.pf-followed-tags__unfollow::after` (redundant: `.pf-btn` is 44 px at 640 px and below), with `design.f058.test.ts:52-56` and `design.f059.test.ts:54-57`, the next time those blocks are touched. |
| C1, C2 | frontend-dev | Token, `!important` and off-scale breakpoint migration as components are touched. Raw `font-size` values are at 43 distinct. |
| C4 (rest) | frontend-dev | Delete per-component heading focus resets as their components are touched (§ 14 makes them redundant). |
| A4-L1 copy | product-planner | The Followed tags empty line repeats the intro's "show in your feed". A shorter `You don't follow any tags yet. Follow one from its tag page.` needs `followedTags.f059.test.ts`, `FollowedTags.f059.test.tsx` and `f059.desktop.test.tsx` changes. Optional. |
