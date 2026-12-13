# F041: Link previews (with F048 route-change focus and page announcements)

Status: **shipped**. Size: **M** (two S items folded into one round). Areas: backend, frontend, desktop (verification only). Engine: none.

Size breakdown:
- **backend (F041):** a new `src/previews.rs` that matches five SPA routes, loads a little public data with six fixed-plan statements, renders an escaped block of `<title>`/`<meta>`/`<link rel="canonical">` tags, and puts it into `index.html` between two markers. It also has a 60-second in-memory cache. `spa_router` routes `/`, `/index.html` and the `index.html` fallback through it. `TagsSnapshot::count_of`, and cache clears in six existing write paths. A plan test with statistics present, and an ignored cost test. **No migration, no endpoints, no new crates.**
- **frontend (F048, plus the F041 markers):** a route-focus manager in `Layout` (focus the new page's h1, announce when focus can't move there), a keyed `Outlet`, `useRouteFocusOptOut` on four pages, two CSS rules, the static default meta block with markers in `apps/web/index.html`, and one Help entry.
- **desktop:** one verification test. No source changes.

Contracts: `docs/API.md` § F041 additions, `docs/ARCHITECTURE.md` § F041 additions, `docs/GAME_FORMAT.md` § F041 additions (none).

Depends on: review 5 M1 (`spa_router`, `spa_headers`, `files::compression`), `PUBLIC_ORIGIN` (`config.rs` `parse_public_origin`), F003/review 14 (the tags snapshot), F008 (collection visibility and covers), F028 (banners, avatars, profile sections), F030 (posts), F034 (`Layout`, `MenuSheet`, `useModal`, `PageHeader`, the Help `?topic=` jump), F036 (`/tags/{tag}`, the plan helpers in `tests/common/mod.rs`). All shipped.

**Folded in: F048 (route-change focus and page announcements).** F041 changes only what the server puts in `<head>`. F048 changes only what the client does after a navigation. They share no files. F041 is mostly backend and F048 is all frontend, so they make one balanced round. Both make a shared link land well: F041 for the person who sees the link in a chat app, and F048 for the keyboard and screen-reader user who follows it inside the app.

**Migration: none.** The next free number stays `0032`.

## 0. Decisions on ambiguities (read first)
Tests assert the texts, orders, ids and attributes below verbatim. `·` is U+00B7, `…` is U+2026 and `—` is U+2014. "Origin" means the validated `PUBLIC_ORIGIN` (for example `https://arcade.example.com`, with no trailing slash).

### 0.1 Scope
- **F041:** when the server serves the web app (`WEB_DIST` set), the HTML for these routes carries a page-specific title, description, canonical URL and Open Graph / Twitter card tags:
  - `/games/{id}`;
  - `/u/{username}`, plus the four profile sections;
  - `/p/{id}`;
  - `/c/{id}`;
  - `/tags/{tag}`.

  Every other path, and every target that is unknown, hidden or unpublished, gets `index.html` **unchanged** (the static site defaults).
- **F048:** after a client-side navigation to another page, focus moves to that page's `h1`. When it can't (the page manages focus itself, a field took focus, or there is no `h1`), a polite live region announces the page title instead. Changes to the query only (sort, page, tabs, Help topics) are left to the pages, as today.
- Out of scope this round:
  - generated preview images or a default site card image (there is no PNG asset yet);
  - `og:image:width`/`height`;
  - oEmbed;
  - previews on the Vite dev server (`npm run dev:web` serves `apps/web/index.html` as is);
  - previews for `/games/{id}/edit|stats`, `/u/{u}/followers|following`, `/creators`, `/browse`, `/search` and the other static pages;
  - announcing loading progress;
  - restoring the scroll position on Back/Forward;
  - changing any page's own focus rules.

### 0.2 F041: which paths are matched (`previews::match_route`)
- The server matches the raw request path, ignoring the query. It splits the path on `/` first and then percent-decodes each segment as strict UTF-8; a bad escape or invalid UTF-8 means no match. So `a%2Fb` is one segment, `a/b`, as in React Router.
- One trailing `/` is allowed. The literal segments `games`, `u`, `p`, `c`, `tags` and the section names match ASCII case-insensitively, as React Router does by default.
- Patterns, matched against the whole path:
  | Path | Target | Rule for the variable segment |
  |---|---|---|
  | `/games/{id}` | game | `id`: 1–64 chars of `[A-Za-z0-9_-]` |
  | `/u/{username}` and `/u/{username}/{posts\|games\|screenshots\|collections}` | profile (and section) | `username`: 3–24 chars of `[A-Za-z0-9_]` (the `validate_username` rule); it is looked up lowercased |
  | `/p/{id}` | post | as for games |
  | `/c/{id}` | collection | as for games |
  | `/tags/{tag}` | tag | decoded, then `trim()` and `to_lowercase()`; 1–24 chars (`games::TAG_LEN_MAX`) |
- A segment that fails its rule means no match, and nothing is queried. Every other path, including `/`, `/index.html`, `/games/{id}/edit`, `/u/{u}/followers` and `/tags`, is not matched.

### 0.3 F041: what each target renders
`N` is the person's display name: `display_name` trimmed, or `username` when that is blank. Every text goes through `clean(s, max)` (§ 0.5) and then `escape` (§ 0.6). `T` is the page title, `D` the description, `U` the canonical path, `I` the image path (or none) and `A` the image alt text.

| Target | Shown when | `T` | `D` | `og:type` | `U` | `I` and `A` | Card with an image |
|---|---|---|---|---|---|---|---|
| Game | the game exists and `published = 1` | `clean(title, 100)` | `clean(description, 200)`; if that is empty: `A game by {N} on Pixelforge Arcade.` | `website` | `/games/{id}` | the thumbnail (`thumbnail_url`); `A` = `T` | `summary_large_image` |
| Profile | the user exists (profiles are public) | `{N} (@{username})` | `clean(bio, 200)`; if empty: `{N} on Pixelforge Arcade: games, posts and collections.` | `profile` | `/u/{username}` with the stored case, plus `/{section}` (lowercase) when one was requested | the banner (`banner_url`) with `A` = `{N}'s banner`, or else the avatar (`avatar_url`) with `A` = `{N}` | `summary_large_image` for a banner, `summary` for an avatar |
| Post | the post exists (posts are public) | `Post by {N} (@{username})` | `clean(body, 200)` | `article` | `/p/{id}` | the attachment's image when it is visible: an attached **published** game's thumbnail (`A` = that game's `T`), or an attached **public** collection's first cover (`A` = that collection's `T`). Otherwise the author's avatar (`A` = `{N}`). | `summary_large_image` for an attachment image, `summary` for an avatar |
| Collection | the collection exists and `visibility = 'public'` | `clean(title, 100)` | `clean(description, 200)`; if empty: `A collection by {N} on Pixelforge Arcade.` | `website` | `/c/{id}` | the first cover: the first **published** game with a thumbnail, in collection order (`position`, `added_at`, `game_id`), which is the anonymous viewer's `coverUrls[0]`; `A` = `T` | `summary_large_image` |
| Tag | the tags snapshot has the tag with a count ≥ 1 | `#{tag}` | `{n} games tagged #{tag} on Pixelforge Arcade.`, or `1 game tagged #{tag} on Pixelforge Arcade.`; `n` uses `,` thousands separators (`1,234`) | `website` | `/tags/{encodeURIComponent(tag)}` | the newest published game with the tag and a thumbnail (`created_at DESC, id`); `A` = that game's `T` | `summary_large_image` |

- Display names are at most 50 characters, so `N` needs no truncation. `{username}` is `[A-Za-z0-9_]` and needs no cleaning.
- With no image, the card is `summary`.
- Hidden attachments contribute nothing: no title, no image, no mention.
- The tag count comes from the tags snapshot (`CREATORS_TTL_SECS` stale, review 14). When the snapshot read fails (for example a 503 because it was never built), or the tag isn't in it, the route gets the defaults.

### 0.4 F041: the rendered block (`previews::render_block`)
The block replaces the template's marker region (§ 0.7). It is these lines in this order, each indented by four spaces and ended with `\n`. The `[…]` lines are emitted only when their condition holds.
```html
<title>{T} · Pixelforge Arcade</title>
<meta name="description" content="{D}" />
[origin] <link rel="canonical" href="{origin}{U}" />
<meta property="og:site_name" content="Pixelforge Arcade" />
<meta property="og:type" content="{type}" />
<meta property="og:title" content="{T}" />
<meta property="og:description" content="{D}" />
[origin] <meta property="og:url" content="{origin}{U}" />
[origin and I] <meta property="og:image" content="{origin}{I}" />
[origin and I] <meta property="og:image:alt" content="{A}" />
<meta name="twitter:card" content="{card}" />
<meta name="twitter:title" content="{T}" />
<meta name="twitter:description" content="{D}" />
[origin and I] <meta name="twitter:image" content="{origin}{I}" />
[origin and I] <meta name="twitter:image:alt" content="{A}" />
```
- `{card}` is from § 0.3 when there is an origin and an image. Otherwise it is `summary`.
- `{I}` is the existing site-relative media path, query included (`/media/thumbnails/{id}.{ext}?v={n}`, `/media/banners/…`, `/media/avatars/…`). So a new thumbnail version is a new URL, and chat apps that cache by URL pick it up.
- **Without `PUBLIC_ORIGIN`:** the server never derives an origin from `Host` or `X-Forwarded-*`, because a forged `Host` must not end up in a cacheable page. The block then has no canonical link, no `og:url` and no images, and the card is `summary`. Titles and descriptions are still injected. At startup the server logs once at `info`: `PUBLIC_ORIGIN is not set; link previews have no URLs or images`.
- The block contains only `<title>`, `<meta name|property=… content=…>` and `<link rel="canonical">`. It never contains `<script`, `<style`, `<base`, `http-equiv` or event attributes.

### 0.5 F041: text cleaning (`previews::clean(s, max)`)
1. Replace each of these with a space:
   - C0 controls U+0000–U+001F (including `\n` and `\t`), U+007F, and C1 controls U+0080–U+009F;
   - U+2028 and U+2029;
   - the bidi and invisible controls U+061C, U+200B–U+200F, U+202A–U+202E, U+2060–U+2069 and U+FEFF.
2. Collapse every run of `char::is_whitespace` into one U+0020, and trim.
3. If the result has more than `max` code points, keep the first `max - 1`, trim trailing whitespace and append `…`. The output is then at most `max` code points.

Cleaning runs before escaping, so truncation never splits an entity.

### 0.6 F041: escaping (`previews::escape`)
Applied to every interpolated value, both attribute values and the `<title>` text: `&` → `&amp;`, `<` → `&lt;`, `>` → `&gt;`, `"` → `&quot;`, `'` → `&#39;`. Every other character is copied as is (UTF-8). URLs are escaped too, after the path segments have been percent-encoded.

Tag segments in `U` are percent-encoded like JavaScript's `encodeURIComponent`: every byte outside `A-Z a-z 0-9 - _ . ! ~ * ' ( )` becomes `%XX` (uppercase hex) of its UTF-8 bytes. Ids and usernames already match `[A-Za-z0-9_-]`.

### 0.7 F041: the template and the markers
- `apps/web/index.html` (frontend-dev) wraps the default head tags in two exact markers. The block replaces everything from the start of `<!-- pf:meta -->` through the end of `<!-- /pf:meta -->`, markers included. Each marker sits on its own line, indented by four spaces, as below:
  ```html
      <!-- pf:meta -->
      <title>Pixelforge Arcade</title>
      <meta name="description" content="Pixelforge Arcade — play and share tiny WebGL games." />
      <meta property="og:site_name" content="Pixelforge Arcade" />
      <meta property="og:type" content="website" />
      <meta property="og:title" content="Pixelforge Arcade" />
      <meta property="og:description" content="Pixelforge Arcade — play and share tiny WebGL games." />
      <meta name="twitter:card" content="summary" />
      <!-- /pf:meta -->
  ```
  The block goes where `<meta name="description">` and `<title>` are today (after `theme-color` and before the favicon link). The other head tags stay as they are. Vite keeps HTML comments, and the frontend acceptance checks the built file.
- The server finds the first `<!-- pf:meta -->` and the first `<!-- /pf:meta -->` after it. If either is missing, it **never injects**, serves `index.html` unchanged, and logs one `warn` per template version: `index.html has no <!-- pf:meta --> markers; link previews are off`. Test fixtures without markers (`tests/api.rs`, `tests/review5.rs`) therefore behave exactly as today.
- **Template cache:** the server keeps the bytes of `WEB_DIST/index.html` in memory, keyed by its modified time and length, and stats the file on every page request. A deploy that replaces `index.html` (with new asset hashes) is picked up on the next request. If the stat or read fails, the request takes the old `ServeFile` path (and gets its 404 when the file is missing).

### 0.8 F041: responses, caching and the CSP
- **Matched and resolved:** 200, `Content-Type: text/html; charset=utf-8`, and the template with the block swapped in.
  - It has **no** `Last-Modified` and **no** `ETag`, because the body depends on the database, not on the file's time.
  - `spa_headers` still adds `Cache-Control: no-cache` and `Vary: accept-encoding`, and `files::compression()` gzips it.
  - HEAD gets the same headers and no body.
- **Everything else** (no match, an invalid segment, an unknown or hidden target, an empty tag, no markers): exactly today's response. That is `ServeFile` for `index.html`, byte-identical, with `Last-Modified` and `304` on `If-Modified-Since`, `no-cache`, and gzip. An unknown id and a hidden one get identical bytes and headers, so neither the status nor the body reveals whether a hidden target exists.
- **The response never depends on the viewer.** Cookies and `Authorization` are ignored, and an owner sees the defaults for their own draft. The response varies only with the path (and `Accept-Encoding`), so shared caches can't mix up viewers.
- **CSP:** the web app is served without a CSP header today, and this round doesn't add one. The block has no script, style, `<base>` or `http-equiv`, so a CSP added later needs no change for it.
- **Rendered-block cache (`PreviewCache` in `AppState.previews`):**
  - Keys are `g:{id}`, `u:{lowercased username}:{section or ""}`, `p:{id}`, `c:{id}` and `t:{tag}`. Values are `Option<Arc<str>>`: the rendered block, or `None` for "serve the default", so misses are cached too. The template isn't part of the value.
  - TTL **60 s**, at most **2,000** entries. When an insert finds it full, expired entries are dropped; if it is still full, the whole cache is cleared.
  - It is a `std::sync::Mutex<HashMap>`, never held across an `.await`, with no single-flight.
  - **`clear()`** runs after each of these succeeds, so a target that becomes hidden or is moderated stops previewing at once:
    - `games::update_game` (any change, including `published`);
    - `games::remove_game`;
    - `collections::update_collection`;
    - `collections::remove_collection`;
    - `posts::remove_post`;
    - `users::clear_profile`.

    Other edits (a new thumbnail, a bio, a post's attachment going private through the collection) show up within 60 s.

### 0.9 F048: which navigations count
`Layout` tracks the committed location (`useLocation()`) and the navigation type (`useNavigationType()`):
- **Not armed at startup:** the location of `Layout`'s first render never counts, even though React Router reports it as `POP`. The routine is armed by the first **later** location change (a new `location.key`) whose type is `PUSH` or `POP`. Before that, any `REPLACE` does nothing. Those are startup redirects such as `/me` → `/u/mia`, `/?q=` → `/browse?q=`, `/tags/Puzzle` → `/tags/puzzle` and `RequireAuth` → `/login`. After that first `PUSH`/`POP`, every navigation counts, including `REPLACE`.
- **Kinds** (`routeChangeKind(prevPathname, nextPathname)` in `routeFocus.ts`):
  - `"none"`: the pathnames are equal (only the query or hash changed, or the same link was followed again). Nothing happens. Paging, sort toggles, Search tabs, Notification filters and Help TOC links keep their own rules.
  - `"section"`: both pathnames are in the same profile shell. `profileShellUser(pathname)` returns the same lowercased username, which it does for `/u/{u}`, `/u/{u}/posts`, `/u/{u}/games`, `/u/{u}/screenshots` and `/u/{u}/collections`, with an optional trailing `/`, the username compared case-insensitively and the section ASCII case-insensitively. See § 0.11.
  - `"page"`: anything else. See § 0.10.
- A new counting navigation cancels the pending routine: its timers, observer and listeners, and any pending announcement. One exception: a `"section"` change that arrives **while a page routine is still pending** restarts it as a **page** routine. This covers `/browse` → `/u/Mia` → (replace) `/u/mia`.
- **Keyed outlet:** `Layout` renders `<Outlet key={routeOutletKey(location.pathname)} />`.
  - `routeOutletKey` is `/u/{lowercased user}` for profile-shell paths and the pathname otherwise.
  - A page change therefore always mounts a fresh page, so the routine never finds the previous page's `h1`. This matters for game → game ("More like this"), profile → profile, tag → tag, collection → collection and post → post.
  - Profile sections share one key, so the shell isn't refetched.
- The existing `window.scrollTo({ top: 0 })` on a pathname change stays as it is. Every focus call below uses `{ preventScroll: true }`.

### 0.10 F048: the page routine
1. **Start** (in `Layout`'s effect for the new location, which runs after the page's own effects):
   - `deadline` = now + `ROUTE_FOCUS_WAIT_MS` (**5000**).
   - Add `keydown` and `pointerdown` listeners on `document` (capture phase). Either one **cancels** the routine: no focus move and no announcement, because the user has taken over.
   - Add a `MutationObserver` on `document.body` (`childList`, `subtree`).
   - Run `check()` now.
2. **`check()`**, on start and after every observed mutation:
   - The target is the first `h1` inside `#pf-main` in document order (**heading**). If there is none, it is **main** when `#pf-main .pf-empty` exists (an error or empty state rendered without an `h1`). Otherwise the page isn't ready yet: keep waiting.
   - When a target is ready but an element `[aria-modal="true"]` is in the document (for example the menu sheet, which is still closing), keep waiting.
   - Otherwise, **settle** on the target.
3. **Deadline:** settle on **main**. If a `[aria-modal="true"]` element is still present, announce only and don't move focus.
4. **Settle:**
   - **Focus is allowed** unless either:
     - `useRouteFocusOptOut(true)` was registered for this location's `key` (§ 0.12); or
     - `document.activeElement` is inside `#pf-main` and is editable: an `input` (other than `type="hidden"`), a `textarea`, a `select` or `[contenteditable="true"]`. This covers fields that the page focused itself (the login and register `autoFocus` fields, and the wide Search field when the query is empty).
   - **heading**, allowed: if the `h1` has no `tabindex` attribute, set `tabindex="-1"`. Then call `h1.focus({ preventScroll: true })`. **No announcement**, because the screen reader reads the focused heading.
   - **main**, allowed: `#pf-main.focus({ preventScroll: true })`, then **announce**.
   - Not allowed (either target): **announce** only.
   - Then remove the listeners and the observer, and clear the timer.
5. **Announce:**
   - Set the live region's text to `""` at once.
   - After `ROUTE_ANNOUNCE_DELAY_MS` (**100**), set it to `pageAnnouncement(document.title)`. The title is read at that moment, after the page's `useDocumentTitle` effect.
   - `pageAnnouncement(t)`: if `t` ends with ` · Pixelforge Arcade`, strip that suffix. An empty result, and the bare `Pixelforge Arcade`, give `Pixelforge Arcade`. Examples: `Space Dodge`, `Posts · Mia`, `Log in`, `Pixelforge Arcade`.
   - The text stays until the next counting navigation clears it.

### 0.11 F048: the profile-section routine
When the kind is `"section"` and no page routine is pending:
- In the effect: if `document.activeElement` is `null` or `document.body`, or isn't connected (the link that was followed has unmounted, for example `See all 12 posts →`), focus the current section link `nav.pf-profile-tabs a[aria-current="page"]`. If there is none, focus the shell's `h1` (adding `tabindex="-1"` if needed). Otherwise focus stays where it is, which is normally the section link the user pressed.
- An opt-out (§ 0.12) for this key suppresses this focus move as well.
- **Always announce** (§ 0.10 step 5). Examples: `Posts · Mia`, `Collections · Mia`, `Mia (@mia)`.

### 0.12 F048: the opt-out contract and who uses it
```ts
/** F048: this page moves focus itself after this navigation (Layout announces the title instead). No-op outside Layout. */
export function useRouteFocusOptOut(active: boolean): void;
```
- It registers the current location object in a `useLayoutEffect` with deps `[active, location, inLayout]`. It does not use `location.key`, which is `"default"` for every hash-set navigation (see the implementation notes; review 15 L5). It must be a layout effect so it lands before the routine's checks, which run in `Layout`'s passive effect and in mutation callbacks.
- It is read at **settle** time, so a component that mounts after the data has loaded (the profile sections) still counts.
- Used by exactly these four pages, each with the condition that makes it focus something itself:
  | Page | Condition | What the page focuses (unchanged) |
  |---|---|---|
  | `HelpPage` | `isHelpTopicId(topic)` | the topic heading (`jumpToTopic`) |
  | `PostPage` | `replyId !== null` | the reply (`PostThread`) |
  | `GamePage` | `focusCommentId !== null` | the comment (F006 permalink) |
  | `ProfilePostsTab` | `focusHeading` (router state `focusPostsHeading`) | the Posts heading |
- `GamePage` with `?section=` isn't opted out: it only scrolls, and the `h1` focus uses `preventScroll`.

### 0.13 F048: how it fits the existing focus rules
| Situation | Result |
|---|---|
| Menu sheet: a link to another page | The sheet closes and `useModal` returns focus to ☰ (F034, unchanged). The routine then waits until no `[aria-modal="true"]` remains and focuses the new `h1`. |
| Menu sheet: a link to the current page, Escape, ✕, backdrop | Unchanged: focus returns to ☰ (no counting navigation). |
| User menu: another page | The menu unmounts and the routine focuses the new `h1`. For the current page, focus returns to the menu button (review 13 L4, unchanged). |
| Log out | Unchanged (the button, or `#pf-main`). On a `RequireAuth` page, the `/login` redirect is a counting `REPLACE`: the login field has `autoFocus`, so focus stays there and `Log in` is announced. |
| Help `?topic=` from another page | Opt-out: the topic heading gets focus (as today) and `Help` is announced. |
| Help TOC link, paging, sort, Search tabs, Notification filters, Browse chips | `"none"`: unchanged page rules (for example the F036 and F043 paging rule that focuses the `h1`). |
| `/p/{id}?reply=`, `/games/{id}?comment=` | Opt-out: the page focuses the target, and the title is announced. |
| Deleting a post on its permalink | The `REPLACE` to `/u/{u}/posts` with `focusPostsHeading`: opt-out, so the Posts heading is focused (as today), and `Posts · Mia` is announced. |
| Wide `/search` with an empty query | The field is focused (as today), and `Search` is announced. |
| `/login`, `/register` | The `autoFocus` field keeps focus, and `Log in` / `Sign up` is announced. |
| A page still loading (`PageLoading`, skeletons) | The routine waits for the `h1` (up to 5 s). |
| A 404 (`NotFoundPage`) | It has an `h1` (`Game over — game not found`), so that `h1` is focused. |
| A non-404 load error (`PageError` → `ErrorState`, an h2 in `.pf-empty`) | `#pf-main` is focused, and the title is announced. Most such pages have no title yet, so the announcement is the previous title or `Pixelforge Arcade`. |
| Skip link | Unchanged. |
| Reduced motion | Nothing animates. Focus never scrolls. |

### 0.14 F048: the live region and styles
- `Layout` renders, as the last child of `.pf-app` (after the footer):
  `<p id="pf-route-announcer" class="pf-sr-only" role="status" aria-live="polite" aria-atomic="true"></p>`. It is always mounted, so screen readers register it before the first announcement.
- CSS (`styles.css`, next to the skip link rules):
  ```css
  .pf-main:focus { outline: none; }
  .pf-main h1[tabindex="-1"]:focus:not(:focus-visible) { outline: none; }
  ```
  After keyboard navigation, browsers treat the programmatic focus as `:focus-visible`, so keyboard users see the existing `.pf-app :focus-visible` ring on the heading. Mouse users don't.

### 0.15 Help (`pages/HelpPage.tsx` `HELP_TOPICS`)
Topic `posts` gets a new entry directly after `Can I keep a post at the top of my profile?`:
- q: `What shows when I share a link?`
- a: `Links to games, profiles, posts, public collections and tags show a preview card in chat apps and social sites, with a title, a short description and an image. Links to unpublished games and private collections show only the site name, like any other Pixelforge Arcade link.`

### 0.16 Responsive behaviour and empty states
- **No layout changes.** The live region is visually hidden. The `h1` focus ring follows the existing `:focus-visible` rule at every width.
- On narrow screens the menu sheet is the main way to navigate. § 0.13 covers its hand-off: ☰ first, then the `h1`.
- There is no new empty state. A target that can't be previewed shows the site defaults (§ 0.8). A page without an `h1` gets the main-focus fallback (§ 0.10).

### 0.17 Desktop
- The hash router is transparent to F048: `useLocation` and `useNavigationType` come from `HashRouter`.
  - The native menu's `navigate(route)` sets `window.location.hash`, which is a `POP` and arms the routine on the first use.
  - The first route the window opens doesn't move focus.
  - Desktop `extraRoutes` render inside `Layout` and follow the same rules.
- F041 doesn't touch the desktop app, which has its own `index.html`. Desktop **Copy link** URLs point at the configured server (`appShareUrl`), so they get previews when that server sets `WEB_DIST` and `PUBLIC_ORIGIN`.

## 1. Goal and user stories
Goal: shared links look like the thing they point to, and people who navigate by keyboard or screen reader always know where a link took them.

- As a creator, I paste my game's link into a chat and it shows the game's title, description and thumbnail.
- As a player, I share a post and the card shows who wrote it and what it says, with the attached game's thumbnail.
- As a curator, my collection link shows its title and first cover. If I make it private, the link shows only the site name.
- As a creator, the link to my unpublished draft never reveals its title to anyone.
- As a screen-reader user, after I follow a link I land on the new page's heading and hear it, instead of staying on a link that no longer exists.
- As a keyboard user on a phone-sized window, after I pick a page in the menu sheet, focus moves to that page's heading.
- As a desktop user, native menu navigation moves focus to the new page the same way.

## 2. UX notes
- F041 has no visible UI in the app. The cards are drawn by the apps that unfurl the links.
- F048 has no visible change for mouse users. Keyboard users see the standard focus ring on the page heading after a navigation.
- Announcements are polite and short (the page title), and never repeat what the focused heading already says.

## 3. Contract changes (summary; normative text lives in docs/)
- **API.md § F041 additions:** link preview tags on five web routes, the rules in § 0.2–0.8 (matching, texts, escaping, images, origins, defaults, caching, CSP, privacy), and the `PUBLIC_ORIGIN` addition. There are no API endpoint changes.
- **ARCHITECTURE.md § F041 additions:** `src/previews.rs`, the `spa_router` change, the six statements with their join forms, the cache, the plan and cost tests, and the F048 UI modules (`routeFocus.ts`, `RouteFocus.tsx`, `Layout`), with ownership.
- **GAME_FORMAT.md § F041 additions:** none.

## 4. Per-area tasks

### backend-dev (`backend/**`)
1. **`src/previews.rs`** (new; `pub mod previews;` in `lib.rs`):
   - **Constants:**
     - `pub const SITE_NAME: &str = "Pixelforge Arcade";`
     - `pub const SITE_DESCRIPTION: &str = "Pixelforge Arcade — play and share tiny WebGL games.";`
     - `pub const META_START: &str = "<!-- pf:meta -->";`
     - `pub const META_END: &str = "<!-- /pf:meta -->";`
     - `pub const PREVIEW_TTL: Duration = 60 s;`
     - `pub const PREVIEW_CACHE_MAX: usize = 2000;`
     - `pub const TITLE_MAX: usize = 100;`
     - `pub const DESCRIPTION_MAX: usize = 200;`
   - **`pub enum PreviewTarget`** (`Game(String)`, `Profile { username_lower: String, section: Option<&'static str> }`, `Post(String)`, `Collection(String)`, `Tag(String)`), with `fn cache_key(&self) -> String` (§ 0.8).
   - **`pub fn match_route(path: &str) -> Option<PreviewTarget>`** (§ 0.2).
   - **Pure helpers:** `pub fn clean(s: &str, max: usize) -> String` (§ 0.5), `pub fn escape(s: &str) -> String` (§ 0.6), `pub fn encode_component(s: &str) -> String` (§ 0.6).
   - **`pub struct PreviewMeta`** with `title`, `description`, `og_type`, `path`, `image: Option<(String /*path*/, String /*alt*/, bool /*large*/)>`, and **`pub fn render_block(meta: &PreviewMeta, origin: Option<&str>) -> String`** (§ 0.4).
   - **SQL constants**, verbatim from ARCHITECTURE § F041: `GAME_PREVIEW_SQL`, `PROFILE_PREVIEW_SQL`, `POST_PREVIEW_SQL`, `COLLECTION_PREVIEW_SQL`, `COLLECTION_COVER_SQL`, `TAG_IMAGE_SQL`.
   - **`pub async fn load_meta(state: &AppState, target: &PreviewTarget) -> AppResult<Option<PreviewMeta>>`** (§ 0.3):
     - Post attachments reuse the game and collection loaders, so a hidden attachment yields `None`.
     - Tags read `state.tags.read(&state.db, state.config.creators_ttl)` and `count_of`. Any snapshot error gives `Ok(None)`.
     - Image paths come from `models::thumbnail_url`, `banner_url` and `avatar_url`.
   - **`pub struct PreviewCache`** (`get`, `insert`, `clear`; § 0.8), held in `AppState.previews` (`lib.rs`, built in `AppState::new`).
   - **The template:** `TemplateCache` (`Mutex<Option<(SystemTime, u64, Arc<[u8]>, Option<(usize, usize)>)>>`): the bytes plus the marker range, re-validated by `tokio::fs::metadata` on each request (§ 0.7). The missing-marker warning is logged once per `(mtime, len)`.
   - **`pub async fn spa_page(State(state), req: Request) -> Response`:**
     1. `match_route(req.uri().path())`; no match → the fallback.
     2. Load the template; on an error, or with no markers → the fallback.
     3. Cache lookup by key; on a miss, `load_meta` → `render_block(…, state.config.public_origin.as_deref())` → insert (`None` is cached too). A database error is logged at `warn` and gives the fallback, without caching.
     4. `Some(block)` → 200 with `before + block + after` and `Content-Type: text/html; charset=utf-8`, and no `Last-Modified` or `ETag`. `None` → the fallback.

     The fallback is `ServeFile::new(dir.join("index.html")).oneshot(req)`, which is today's behaviour, conditional requests included.
2. **`src/routes/mod.rs`:**
   - `spa_router` takes the `AppState`. Inside the `spa_headers` and `compression` layers, it routes:
     - `/` and `/index.html` → `spa_page`;
     - `/assets` → `ServeDir` (unchanged);
     - the fallback → `ServeDir::new(dir).append_index_html_on_directories(false)` with `spa_page` as **its** fallback (`.fallback(…)` with a `HandlerService` / `service_fn` that has the state).

     So real files (`favicon.svg`, `robots.txt`) are served as before, and every other path goes through `spa_page`. `router()` passes the state in. The `.map` 404, the asset 404 and the cache headers are unchanged.
3. **`src/main.rs`:** when `web_dist` is set and `public_origin` is `None`, log once at `info`: `PUBLIC_ORIGIN is not set; link previews have no URLs or images`.
4. **`src/tags_snapshot.rs`:** `pub fn count_of(&self, tag: &str) -> Option<i64>`, a binary search over `by_name` (byte order, which is how `by_name` is sorted), plus a unit test.
5. **Cache clears** (`state.previews.clear()` after success; § 0.8): `games::update_game`, `games::remove_game`, `collections::update_collection`, `collections::remove_collection`, `posts::remove_post` and `users::clear_profile`.
6. **README** (`backend/README.md`):
   - the `WEB_DIST` row: "matched routes get link preview tags (Open Graph, Twitter cards) between the `<!-- pf:meta -->` markers";
   - the `PUBLIC_ORIGIN` row: "also used for absolute URLs and images in link previews (none when unset)".
7. **Tests** in `tests/f041.rs` (§ 6), plus unit tests in `previews.rs`.

**Acceptance:** from `backend/`: `CARGO_INCREMENTAL=0 cargo test -j 2` (all suites, including the unchanged `api.rs` and `review5.rs` SPA tests), `cargo clippy --all-targets -- -D warnings`, `cargo fmt --check`. No migration, no new crates, no new rate-limit bucket. Report the `f041_cost` timings (release build) in the hand-off.

### frontend-dev (`packages/ui/**`, `apps/web/**`)
1. **`apps/web/index.html`:** replace the `description` meta and `<title>` with the marker block from § 0.7, verbatim. Nothing else in the file changes.
2. **`src/routeFocus.ts`** (new, pure):
   - `ROUTE_FOCUS_WAIT_MS = 5000`, `ROUTE_ANNOUNCE_DELAY_MS = 100`, `PROFILE_SECTIONS = ["posts", "games", "screenshots", "collections"] as const`;
   - `profileShellUser(pathname): string | null`, `routeChangeKind(prev, next): "none" | "section" | "page"`, `routeOutletKey(pathname): string`, `pageAnnouncement(title: string): string`, `isEditableElement(el: Element | null): boolean` (§ 0.9–0.10).
3. **`src/components/RouteFocus.tsx`** (new):
   - `RouteFocusContext`;
   - `useRouteFocusOptOut(active)` (§ 0.12);
   - `useRouteFocusManager(): string`, which runs § 0.9–0.11 and returns the live-region text. It is used only by `Layout`.
4. **`src/components/Layout.tsx`:**
   - provide the context around `<main>`;
   - `<Outlet key={routeOutletKey(location.pathname)} />`;
   - the live region last in `.pf-app` (§ 0.14);
   - keep the scroll-to-top effect.
5. **Opt-outs** (§ 0.12): `pages/HelpPage.tsx`, `pages/PostPage.tsx`, `pages/GamePage.tsx`, `pages/ProfileSections.tsx` (`ProfilePostsTab`). Call the hook at the top of each component, before any early return.
6. **`pages/HelpPage.tsx`:** the § 0.15 entry.
7. **`styles.css`:** the two rules in § 0.14.
8. **Exports** (`src/index.ts`): `useRouteFocusOptOut` and every `routeFocus.ts` export.
9. **README** (`packages/ui/README.md`): a short "Route focus" note (what `Layout` does, and when a page should call `useRouteFocusOptOut`), plus the new exports.
10. **Tests** (§ 6). Update suites whose expectations move because focus now goes to the new page's `h1` after a link click, or because pages remount on a same-component navigation. Expected: `Layout.f034`, `MenuSheet`, `PostPage*`, `HelpPage`, `ProfilePage*`, `GamePage*`, `RelatedGames`. Don't weaken any existing focus assertion: if one fails, check it against § 0.13.

**Acceptance:** `npm test -w @webgame/ui` (twice), `npm run typecheck -w @webgame/ui`, `npm run build:ui`, `npm run build:web`, then this marker check on the build output, which must exit 0:
`node -e "const s=require('fs').readFileSync('apps/web/dist/index.html','utf8');const n=(m)=>s.split(m).length-1;process.exit(n('<!-- pf:meta -->')===1&&n('<!-- /pf:meta -->')===1&&s.indexOf('<!-- pf:meta -->')<s.indexOf('<!-- /pf:meta -->')?0:1)"`
and `npm test -w @webgame/desktop`.

### desktop-dev (`apps/desktop/**`)
1. **`src/__tests__/f041.desktop.test.tsx`**, following the `f036.desktop.test.tsx` pattern (real `App`, hash router, `SERVER_STORAGE_KEY` = `http://192.168.1.5:8080`, mocked `fetch` and Tauri, signed in as `mia`). Skip it with `HAS_F048_UI = "useRouteFocusOptOut" in ui` until the built UI has it. Assert:
   - the window opening at `#/` leaves focus where it was (not on the home `h1`);
   - the native menu `creators` (through the captured `app-menu` handler) focuses the `h1` `Creators`;
   - the native menu `help`, then `window.location.hash = "/help?topic=posts"` from `#/creators`, focuses the `h2` `Posts` topic heading (the opt-out), and `#pf-route-announcer` reads `Help`;
   - on `#/u/mia`, clicking the `Posts` section link keeps focus on that link, and `#pf-route-announcer` reads `Posts · {display name}`.
2. No source, menu or README changes.

**Acceptance:** `npm run build -w @webgame/desktop`, `npm test -w @webgame/desktop`, `cd apps/desktop/src-tauri && cargo test` and `cargo clippy --all-targets -- -D warnings`.

### engine-dev
None. Not dispatched.

### Docs (project-manager, after the round)
- README "Features": the Play & share line gains "shared links show preview cards (title, description, image) in chat apps and social sites". The Navigation & help line gains "focus moves to each new page's heading, with page announcements for screen readers".
- README "Production": note that `PUBLIC_ORIGIN` enables preview images and URLs.
- ROADMAP: F041 → shipped; F048 → shipped (folded into F041).

### Sequencing
- backend-dev and frontend-dev run in parallel. They share no files. The server falls back cleanly until the markers exist, and the backend tests use their own fixture templates.
- desktop-dev runs after frontend-dev, because `f041.desktop.test.tsx` needs the built `@webgame/ui`.

## 5. Edge cases and security
- **No leaks of hidden things:**
  - Unpublished games, private collections and hidden attachments render nothing of their own. Their paths get the unchanged `index.html`, so their status, bytes and headers are identical to an unknown id.
  - Responses ignore auth, so an owner's draft isn't previewed even for the owner.
  - Cache clears on unpublish, delete, visibility change, post delete and `clearProfile` take effect at once. Other staleness is at most 60 s, plus the tags snapshot's TTL for tag counts. A tag used only on a just-unpublished game can preview with its old count until the snapshot refreshes. The tag name is already in the URL, and the image query requires `published = 1`.
- **Injection:** every value is cleaned (controls, bidi and line separators removed, length bounded) and HTML-escaped, including `'`. Values only ever sit in double-quoted attributes or in `<title>` text, and `<`/`>` are escaped, so a value can't close a tag or the marker comment. URLs are built only from the validated origin, fixed path prefixes, ids and usernames that passed their character rules, and percent-encoded tags.
- **Host header:** never used. Without `PUBLIC_ORIGIN` there are no absolute URLs, so a forged `Host` can't poison a cached page.
- **Load:** the SPA fallback is public and unlimited, as before.
  - Matching rejects malformed segments before any query.
  - A miss costs at most four primary-key or index lookups (a post with a collection attachment: post, collection, cover, plus nothing for the avatar). The tag image is bounded by the tag's size.
  - Misses are cached for 60 s, and the cache has at most 2,000 entries.
  - The ignored cost test bounds all of this at the F036 scale.
- **Caching:** injected pages carry no validators and stay `no-cache`, so browsers always revalidate and get fresh tags. A deploy changes `index.html`, and the template cache picks it up on the next request. The rendered-block cache never stores the template.
- **CSP:** no scripts, styles, `<base>` or `http-equiv` are added (§ 0.8).
- **Old builds:** an `index.html` without markers is never modified.
- **F048 robustness:**
  - The routine always ends: by settling, by the 5 s deadline, on user input, or on the next navigation.
  - It never steals focus from a field the page focused, from a dialog, or from a page that opted out.
  - Startup redirects never move focus.
  - The keyed outlet guarantees that the `h1` it focuses belongs to the new page.

## 6. Test expectations

### Backend (`tests/f041.rs`, plus unit tests in `src/previews.rs` and `src/tags_snapshot.rs`)
Use a fixture `WEB_DIST` whose `index.html` has the § 0.7 block between `<head>` content and a body with `<script type="module" src="/assets/app.js"></script>`. Set `public_origin = Some("https://arcade.test")` unless a case says otherwise.
- **Unit:**
  - `clean`: newline and tab collapse, controls and bidi removed, exactly 200 and 201 code points (the 201st gives 199 + `…`), multibyte text, trailing whitespace before `…`.
  - `escape`: all five characters.
  - `encode_component`: `a/b` → `a%2Fb`, `c++` → `c%2B%2B`, `tower defense` → `tower%20defense`, `é` → `%C3%A9`, `'()*!~-_.` kept.
  - `match_route`: every pattern, case-insensitive literals, a trailing slash, `/games/x/edit` → none, `/u/ab` → none (too short), `/u/mia/followers` → none, `/tags/%20` → none, `/tags/` plus 25 characters → none, a bad `%zz` → none, `/tags/a%2Fb` → `Tag("a/b")`.
  - `render_block`: the exact line order, with and without an origin, with and without an image.
  - `count_of`.
- **Game:**
  - A published game with a thumbnail → the block contains `<title>Space Dodge · Pixelforge Arcade</title>`, `og:title`, `og:description`, `<link rel="canonical" href="https://arcade.test/games/{id}" />`, `og:image` = `https://arcade.test/media/thumbnails/{id}.png?v=1`, `og:image:alt`, `twitter:card` `summary_large_image` and `twitter:image`.
  - Exactly one `<title>` in the document, the markers are gone, and the body is unchanged.
  - Without a thumbnail → no image tags, `summary`.
  - An empty description → `A game by Sam on Pixelforge Arcade.`
- **Hidden and unknown:**
  - An unpublished game, a private collection, `/games/{random uuid}`, `/games/bad!id`, `/c/{random uuid}` and `/tags/nosuchtag` → bodies byte-identical to the fixture `index.html`, the same `Last-Modified`, and 304 on `If-Modified-Since`.
  - The unpublished game's title appears nowhere in its response, including when it is requested with the owner's `Authorization`.
- **Moderation and visibility take effect at once:**
  - `PATCH` the game to unpublished → the next request gets the default.
  - `PATCH` a collection to private → the same.
  - Deleting a post → the default.
  - An admin `clearProfile` → the old bio is gone.
- **Post:**
  - A 300-character body with newlines → `D` is 200 code points ending with `…`, with no newline.
  - An attached published game → its thumbnail, `summary_large_image`. After the game is unpublished → the author's avatar with `summary` (or no image), and the game's title appears nowhere in the response.
  - An attached private collection → the same rule.
- **Collection:** a public collection whose first game is unpublished → the image is the second game's thumbnail. An empty description → `A collection by Sam on Pixelforge Arcade.`
- **Profile:**
  - With a banner → the banner, large. Avatar only → `summary` with the avatar. Neither → no image.
  - An empty bio → the fallback text.
  - `/u/MIA/Posts` → `og:url` `https://arcade.test/u/mia/posts`, using the stored username case. `/u/mia/followers` → the default.
- **Tag:**
  - `/tags/Puzzle` → `T` `#puzzle`, `D` `3 games tagged #puzzle on Pixelforge Arcade.`, and the newest published puzzle game's thumbnail (an unpublished newer one is skipped).
  - A count of 1 → `1 game tagged …`.
  - `/tags/a%2Fb` → canonical `https://arcade.test/tags/a%2Fb`.
- **Escaping:**
  - A game titled `<b>"Tom & Jerry's"</b>` with a description holding U+202E and `\n` → the escaped texts.
  - The block region contains no `<script`, `<style`, `<base` or `http-equiv`.
  - A title holding `-->` is escaped (`--&gt;`).
- **No origin** (`public_origin = None`): titles and descriptions are injected; there is no canonical, `og:url`, `og:image` or `twitter:image`; the card is `summary`.
- **No markers:** a fixture without markers → every route returns the file unchanged. The existing `api.rs` `spa_fallback_with_web_dist` and `review5.rs` `m1_spa_caching_maps_and_compression` pass unchanged.
- **Headers:**
  - Injected → 200, `text/html; charset=utf-8`, `cache-control: no-cache`, `vary` contains `accept-encoding`, no `last-modified`, no `etag`, and gzipped with `Accept-Encoding: gzip`.
  - HEAD → 200 with no body.
  - `/`, `/index.html` and `/browse` → unchanged.
  - `/favicon.svg` is still served as a file.
  - `/assets/missing.js` → 404 `no-store`.
  - `/x.map` → 404.
- **Template reload:** rewrite the fixture `index.html` with a different body (and a later mtime) → the next injected response uses the new body.
- **Plan test `f041_query_plans_with_statistics`**, following `f036`:
  - **Data:** at least 30,000 games (about 10% with one tag, some unpublished, most with thumbnails), 5,000 users with some banners, 20,000 collections with about 10 games each (some private), and 30,000 posts (some with game or collection attachments).
  - **Setup:** `ANALYZE` with STAT4. For a connection opened before `ANALYZE` and one opened after, with real binds:
    - `GAME_PREVIEW_SQL`: `SEARCH g USING INDEX sqlite_autoindex_games_1 (id=?)` and `SEARCH u USING INDEX sqlite_autoindex_users_1 (id=?)`;
    - `PROFILE_PREVIEW_SQL`: `SEARCH u USING INDEX sqlite_autoindex_users_2 (username_lower=?)`;
    - `POST_PREVIEW_SQL`: `SEARCH p USING INDEX sqlite_autoindex_posts_1 (id=?)` and `u` by `sqlite_autoindex_users_1`;
    - `COLLECTION_PREVIEW_SQL`: `SEARCH c USING INDEX sqlite_autoindex_collections_1 (id=?)` and `u` by `sqlite_autoindex_users_1`;
    - `COLLECTION_COVER_SQL`: `SEARCH cg USING INDEX idx_collection_games_order (collection_id=?)` and `g` by `sqlite_autoindex_games_1`. A temp B-tree is allowed for the `ORDER BY` only;
    - `TAG_IMAGE_SQL`: `SEARCH t USING COVERING INDEX idx_game_tags_tag_game (tag=?)` and `g` by `sqlite_autoindex_games_1`. A temp B-tree is allowed for the `ORDER BY` only.
  - **Every statement:** no `SCAN` of any table.
- **Cost test `f041_cost`** (`#[ignore]`; `cargo test --release --test f041 -- --ignored --nocapture f041_cost`):
  - **Scale:** the F036 scale (20,000 users, 30,000 games with 8 tags each from 200 and the top tag on about 10%, 40,000 collections with 10 games each, 300,000 posts), with statistics present.
  - **Measure:** the mean of 20 runs of the end-to-end `GET` for a game, a profile with a banner, a post with a collection attachment, a collection, the top tag and a rare tag. Measure each once with `state.previews.clear()` before every run (cold) and once warm.
  - **Assert:** each is under 1 s. Report the numbers in the hand-off. If a cold request is over 50 ms in a release build, say so.

### Frontend (vitest)
- **`routeFocus.test.ts`:**
  - `profileShellUser`: `/u/mia`, `/u/Mia/posts/`, `/u/mia/collections` → `mia`; `/u/mia/followers` and `/me` → null.
  - `routeChangeKind`: same path → `none`; `/u/mia` → `/u/MIA/games` → `section`; `/u/mia` → `/u/tom` → `page`; `/browse` → `/tags/x` → `page`.
  - `routeOutletKey`: profile-shell paths share a key; `/u/mia/followers` has its own.
  - `pageAnnouncement`: `Space Dodge · Pixelforge Arcade` → `Space Dodge`; `Pixelforge Arcade` and `""` → `Pixelforge Arcade`; `Posts · Mia · Pixelforge Arcade` → `Posts · Mia`.
  - `isEditableElement`: input, hidden input, textarea, select, contenteditable, button.
- **`RouteFocus.test.tsx`** (`Layout` in a `MemoryRouter` with small test routes and fake timers):
  - the initial render doesn't move focus or announce, and a startup `<Navigate replace>` doesn't either;
  - clicking a link to a page with a static `h1` focuses that `h1` (with `tabindex="-1"`), with no announcement;
  - a page that renders its `h1` after 300 ms → focus moves then;
  - a `keydown` during the wait cancels the routine: no focus move and no announcement;
  - a page with no `h1` and a `.pf-empty` → `#pf-main` is focused, and after 100 ms the region reads the title without the suffix;
  - no `h1` and no `.pf-empty` → after 5000 ms `#pf-main` is focused and the title is announced;
  - a field with `autoFocus` keeps focus, and the title is announced;
  - `useRouteFocusOptOut(true)` → no focus move, and the announcement is made;
  - query-only navigation → nothing;
  - profile section change: focus stays on the clicked section link, and the region reads `Posts · Mia`. A section change from an unmounted link focuses `a[aria-current="page"]` in `.pf-profile-tabs`;
  - `/browse` → `/u/Mia` → (replace) `/u/mia` is treated as a page change, and the `h1` is focused;
  - a same-component navigation (`/games/a` → `/games/b`) remounts the page: the test page's mount counter is 2, and the focused `h1` is the new one;
  - an open `[aria-modal="true"]` element delays focus until it is removed;
  - `POP` (history back) focuses the `h1`.
- **`MenuSheet.test.tsx`:** choosing `Creators` in the sheet ends with focus on the `Creators` `h1`. Escape, ✕ and the backdrop still return focus to ☰.
- **`Layout.f034.test.tsx`:** choosing `Settings` in the user menu ends on the `Settings` `h1`. The other cases are unchanged.
- **Opt-out pages:**
  - `HelpPage` with `?topic=posts`, reached by a link → the topic heading is focused, and `Help` is announced;
  - `PostPage` with `?reply=` → the reply is focused;
  - `GamePage` with `?comment=` → the comment is focused;
  - post delete → the Posts heading is focused.
- **`HelpPage.test.tsx`:** the § 0.15 entry.

### Desktop
As listed in § 4 desktop-dev.

### Manual end to end
1. Production build with `WEB_DIST` and `PUBLIC_ORIGIN`. Run `curl -s https://…/games/{id}` for a published game: the head has the game's tags. An unpublished game and `/games/nope` return identical HTML with the site defaults.
2. Paste a game, profile, post, collection and tag link into a card debugger (or a chat app). Each shows its title, description and image. Make the collection private: within a second, its link shows only the site name.
3. Unset `PUBLIC_ORIGIN`: titles still change, and there are no images or `og:url`.
4. With a screen reader: follow a game card from Browse; you land on the game's heading. Use the menu sheet at 375 px to open Creators; focus goes to `Creators`. Switch profile sections; you hear `Posts · Mia` and focus stays on the section link. Press a key while a slow page loads; focus stays where you put it.
5. On desktop, View → Creators focuses the heading. Opening the app doesn't move focus.

## Implementation notes (as shipped)
- **Backend:**
  - **Seventh cache-clear hook.** The admin report action `unpublish` (`routes/reports.rs`) also clears the preview cache, so a moderated game stops previewing at once.
  - **No stale inserts.** `PreviewCache::insert` takes the generation number it read before its lookup, and `clear()` bumps that number. A lookup that started before a clear can't put a stale block back.
  - **HEAD requests.** `spa_page` answers HEAD itself: an empty body with the page's `Content-Length`. A HEAD sent with `Accept-Encoding: gzip` gets no `Content-Encoding`, as with `ServeFile` before.
  - **Whitespace.** The block replaces only the markers' own text, so it inherits the template's indentation, and an empty line follows it.
  - **Empty post body.** A post with an empty body gets `content=""` as its description.
  - **Cost** (release, F036 scale): every route takes 0.2–0.5 ms. A cold top-tag preview takes 8.5 ms.
- **Frontend:**
  - **Detecting navigations.** The route-focus manager and the opt-out registry tell navigations apart by React Router's location object, not by `location.key`. A navigation that only sets `window.location.hash`, such as the desktop native menu, leaves no history state, so its key is `"default"`, the same as the initial location's. Rule § 0.17 now holds for the first and for consecutive menu navigations. `RouteFocus.hash.test.tsx` covers this.
  - **Browse heading.** The `h1` has a space before its count, so screen readers read "Browse games 50" rather than "Browse games50".
