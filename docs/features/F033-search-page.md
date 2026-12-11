# F033: Search page (with the F036 tags index)

Status: **shipped**. Size: **M**. One round. Areas: backend, frontend, desktop. Engine: none.

Size breakdown:
- **backend:** migration `0028_f033.sql` (a denormalised `users.followers_count` kept by two triggers), a new `routes/search.rs` with four read endpoints (`GET /api/search`, `/api/search/people`, `/api/search/collections`, `/api/search/tags`), one new rate-limit bucket `Limit::Search`, and `sort=relevance` on `GET /api/games`.
- **frontend:** a `/search?q=&type=` page with four link tabs (Games, People, Collections, Tags) and result counts, a `PersonRow` result component, recent searches on the device, the header search pointing at `/search`, `/tags` as a redirect to the Tags tab, and three small links (footer `Tags`, home `All tags`, and a Browse empty-state link).
- **desktop:** View → Search (forwarded id `"search"`, no accelerator) and one desktop test.

Contracts: `docs/API.md` § F033 additions, `docs/ARCHITECTURE.md` § F033 additions, `docs/GAME_FORMAT.md` § F033 additions (none).

Depends on: F032 (`/browse`, `browsePath`, `GET /api/collections` helpers, `TagsSection`), F034 (`SearchBox`, `nav.ts` `FOOTER_COLUMNS`, `PageHeader`, `EmptyState headingLevel`), F035 (`useFollows` seeding pattern, `FollowButton variant="compact"`), F008 (`CollectionGrid`, `summaries_for`), F002 (`follows`). All shipped.

**Folded in: the index half of F036** (tags index). The Tags tab with an empty query *is* the tags index: every tag with its game count, sortable by size or A–Z, and `/tags` redirects to it. Tag *pages* (`/tags/{tag}` with a header and the collections that feature the tag) stay in F036, now an S of its own.

**Migration: `0028_f033.sql`.** The next free number becomes `0029`.

## 0. Decisions on ambiguities (read first)
Tests assert the texts, orders, ids and attributes below verbatim. `“` and `”` are U+201C and U+201D (the `LQ`/`RQ` that `BrowsePage` already uses). `{q}` is the trimmed query as typed (not lowercased, `@`/`#` not stripped). "Narrow" means `HEADER_COLLAPSE_QUERY` = `(max-width: 860px)` matches (exported from `components/Layout.tsx`, unchanged); where `window.matchMedia` is missing (jsdom) the layout is wide.

### 0.1 Scope: what is searched, and how
| Type | Source | Matches | Order | Visibility |
|---|---|---|---|---|
| `games` | `GET /api/games?q=&sort=relevance` (existing endpoint, new sort) | title, description or a tag contains `q` (the existing `list_filter` rule, unchanged) | relevance tier (§ 0.2), then `plays` desc, `createdAt` desc, `id` | published games only (no `owner` param) |
| `people` | `GET /api/search/people` (new) | `username` or `displayName` contains `q` (one leading `@` stripped) | tier, then `followers` desc, username asc | every account; profiles are public |
| `collections` | `GET /api/search/collections` (new) | title or description contains `q` | tier, then `updatedAt` desc, `id` desc | public collections with **at least 1** published game |
| `tags` | `GET /api/search/tags` (new) | tag contains `q` (one leading `#` stripped, lowercased); empty `q` = every tag | exact match first, then the chosen sort | tags of published games; count = published games |

- "Contains" is SQLite `LIKE '%…%' ESCAPE '\'` with `%`, `_` and `\` escaped (the existing `like_pattern` rule). It is case-insensitive for ASCII letters only (SQLite's default `LIKE`), so `MIA` finds `mia` but `ÉLISE` doesn't find `élise`. This is documented, not fixed, this round.
- People search includes users with no games (players who post). It is the only way to find them besides followers lists.
- People search never matches on bio, email or links. Collections never match on the owner's name. Games never match on the creator's name (people search covers that).
- No highlighting of the matched text this round.
- No full-text index (FTS5) this round: the catalogue is small and every new query is bounded (§ 0.3). See § 5.

### 0.2 Relevance tiers (all case-insensitive per § 0.1, lower tier first)
- **games** (only with `sort=relevance` and a non-empty `q`): 0 title equals `q`; 1 title starts with `q`; 2 title contains `q`; 3 a tag contains `q`; 4 otherwise (description only).
- **people** (on `q'` = `q` minus one leading `@`): 0 `username` equals `q'`; 1 `username` starts with `q'`; 2 `displayName` starts with `q'`; 3 otherwise.
- **collections:** 0 title equals `q`; 1 title starts with `q`; 2 title contains `q`; 3 otherwise (description only).
- **tags** (on `q'` = lowercased `q` minus one leading `#`; only when `q'` is non-empty): 0 tag equals `q'`; 1 otherwise. Then `sort=count` (default): `count` desc, `tag` asc; `sort=name`: `tag` asc.
- `GET /api/games?sort=relevance` with an empty or missing `q` orders exactly like `sort=new` (no error), so a shared link never breaks.

### 0.3 Limits and validation (every new endpoint)
- `q` is trimmed (Rust `str::trim`). More than **100** characters (code points) after trimming → 400 `bad_request` `q must be at most 100 characters`.
- `GET /api/search`, `/api/search/people` and `/api/search/collections` require `q`: missing or blank → 400 `bad_request` `q is required`. `/api/search/tags` treats it as optional.
- People: if `q'` is empty (the query was just `@`), the result is an empty page (`total` 0), not an error. Tags: if `q'` is empty (`#`), it is the unfiltered index.
- `page`: the existing `parse_paging` rule (default 1, clamped 1–1,000,000, non-integer → 400 `page must be an integer`).
- `perPage`: people and collections default **24**, clamped **1–48**; tags default **100**, clamped **1–200** (tags are tiny); non-integer → 400 `perPage must be an integer`.
- Tags `sort`: absent or empty → `count`; `count` or `name`; anything else → 400 `bad_request` `Unknown sort '{sort}' (expected count or name)`, echoed value cut to 40 characters.
- **Check order** (first failure wins): rate limit (429) → `q` → `sort` (tags only) → `page` → `perPage`.
- **Rate limit:** new `Limit::Search`, **120 per minute**, per user or per IP when anonymous (`key_for`), **shared** by the four new endpoints. `GET /api/games` and `GET /api/tags` stay unlimited (unchanged).
- **Counts** (`GET /api/search`) are capped: each value is `min(actual, 1000)`, computed with a `LIMIT 1001` subquery so a broad query never counts the whole table. `1000` means "1000 or more".

### 0.4 Routes and URL shape
- `/search?q={q}&type={type}&sort={sort}&page={n}`. Keys are written in that order by `searchPath`:
  - `q` only when non-empty after trimming;
  - `type` only when not `games` (values `people`, `collections`, `tags`; anything unknown or missing → `games`);
  - `sort` only on the Tags tab and only when `name` (anything else → `count`);
  - `page` only when > 1 (parsed like `CreatorsPage.parsePage`: safe integer clamped to 1–1,000,000, otherwise 1).
- Switching tabs keeps `q` and drops `sort` and `page`. Submitting a new query keeps `type` and drops `sort` and `page`.
- `/tags` → `<Navigate replace to="/search?type=tags" />` (client-side; the SPA fallback already serves it).
- Public route; signed-out visitors can search. `isFollowing` is per viewer.
- Legacy `/?q=` still redirects to `/browse?q=` (F032 contract, unchanged), and `/browse?q=` keeps working as the filtered grid.

### 0.5 Header search (`components/SearchBox.tsx`)
1. Label (sr-only) changes from `Search games` to **`Search`**; placeholder from `Search games…` to **`Search games, people…`**. `id="pf-search-input"`, `type="search"`, and the `role="search"` form are unchanged. New: `maxLength={100}`, `autoComplete="off"`, `enterKeyHint="search"`.
2. **Submit** navigates to `searchPath({ q, type })`, where `type` is the current `?type=` when the pathname is `/search` and `undefined` otherwise. A blank box goes to `/search` (or `/search?type={type}`), never to `/browse`. `onDone` is still called (the menu sheet closes).
3. **Mirroring:** the box shows `?q=` when the pathname is `/search` or `/browse` (it already mirrors `/browse`), and is empty elsewhere.
4. The header box stays mounted on `/search` (no layout shift). The page has its own field (§ 0.6.2); both reflect the same `q`.

### 0.6 The Search page (`pages/SearchPage.tsx`, route `search`)
`useDocumentTitle(q ? \`Search: ${q}\` : "Search")`. Root: `<div className="pf-container pf-page pf-search-page">`.

1. **Header:** `PageHeader` with title `Search` (h1, `headingRef` not needed). No breadcrumbs, no description.
2. **Form** (inside the header's `children`):
   ```html
   <form class="pf-search-page__form" role="search" aria-label="Search the arcade">
     <label for="pf-search-page-input" class="pf-sr-only">Search games, people, collections and tags</label>
     <input id="pf-search-page-input" type="search" maxlength="100" autocomplete="off" enterkeyhint="search"
            placeholder="Search games, people, collections and tags…" />
     <button type="submit" class="pf-btn pf-btn--primary">Search</button>
   </form>
   ```
   - Controlled; initialised from `q` and re-synced whenever `q` in the URL changes.
   - Submit: trims the value; navigates to `searchPath({ q: trimmed, type })`. If that equals the current path + search, `navigate(path, { replace: true })` (no duplicate history entry); otherwise a push. Focus stays in the field.
   - Below the form when `q` is empty: `<p className="pf-muted">Type a game title, a creator's name, a collection or a tag.</p>`.
3. **Tabs:** `<nav className="pf-tabs pf-search__tabs" aria-label="Result types">` with one `Link` per type in the order Games, People, Collections, Tags (`SEARCH_TYPES`), `to={searchPath({ q, type })}`, `className="pf-tab"` + ` is-active` and `aria-current="page"` on the current type. Label: the type label, then, when `q` is non-empty and the counts have loaded, a space and `<span className="pf-tab__count">{searchCountLabel(n)}</span>` (so the accessible name is e.g. `People 3`, `Games 1k+`). While counts load, fail or `q` is empty: the label alone.
4. **Results region:** `<section className="pf-search__results" aria-labelledby="pf-search-summary">`. Its first child is the summary `<h2 id="pf-search-summary" tabIndex={-1} className="pf-section-title">` (texts in § 0.7), except in the start state (§ 0.8) which has its own headings.
5. **Live announcement:** one `<p className="pf-sr-only" role="status">` at the end of the page. After a list for a non-empty `q` finishes loading it holds the summary text (or the no-results title); while loading it holds `Searching…`; otherwise it is empty.
6. **Per-tab content** (data and components):
   | Type | Request (always sends `page` and `perPage`) | Content | Skeleton while loading |
   |---|---|---|---|
   | games | `api.listGames({ q, sort: "relevance", page, perPage: 24 })` | `GameGrid` (no highlight), then `<p className="pf-search__more"><Link to={browsePath({ q })}>Sort and filter these games in Browse →</Link></p>` when `total > 0` | `GameGrid loading` (8) |
   | people | `api.searchPeople({ q, page, perPage: 24 })` | `<ul className="pf-person-list">` of `<li><PersonRow person={p} /></li>` | 6 `PersonRowSkeleton` in an `aria-hidden` list |
   | collections | `api.searchCollections({ q, page, perPage: 24 })` | `CollectionGrid` (owner shown) | `CollectionGrid loading skeletons={6}` |
   | tags | `api.searchTags({ q: q \|\| undefined, sort: sort === "name" ? "name" : undefined, page, perPage: 100 })` | a sort `ToggleGroup` (label `Sort tags`, items `Most games` = `count`, `A–Z` = `name`; selecting writes `sort` and drops `page`), then `<ul className="pf-tag-grid">` of tag tiles (§ 0.9) | 12 `Skeleton` tiles |
   - Items failing the shape checks (`isValidPersonResult`, `isValidTagCount`) are dropped. If page 1 reports `total > 0` and no item survives, show `ErrorState` with `new Error("Couldn't read the search results.")` (the F035 `UNREADABLE` rule).
   - Games, people and collections only load when `q` is non-empty. Tags always load (empty `q` = the index).
   - `useAsync` deps include `token` for people (per-viewer `isFollowing`), like `CreatorsPage`.
   - People: seed the follow store from the page exactly like `CreatorsPage` (fresh items always; otherwise only users the store forgot).
7. **Counts:** `api.getSearchCounts(q)` once per non-empty `q` (deps `[api, q]`, not `type`). Failures are silent (tabs without counts, § 0.10 fallbacks).
8. **Paging:** `Pagination` under the list when the list loaded without error. `onPage` writes `page` (deleting it for 1), then focuses `#pf-search-summary` with `preventScroll` and calls `scrollIntoView({ block: "start" })` when available (the `CreatorsPage` heading rule).
9. **Errors:** `ErrorState` with `headingLevel={2}` and `onRetry={reload}` in place of the list (the summary h2 is not rendered then). A 429 shows the existing `rate_limited` message.

### 0.7 Summary texts (`#pf-search-summary`)
`{n}` is the list `total` formatted with `n.toLocaleString("en-US")`; the noun is singular only at exactly 1.
| Tab | `q` non-empty, total > 0 | `q` empty |
|---|---|---|
| games | `{n} game(s) for “{q}”` | (start state, § 0.8) |
| people | `{n} person` / `{n} people for “{q}”` | (start state) |
| collections | `{n} collection(s) for “{q}”` | (start state) |
| tags | `{n} tag(s) for “{q}”` | `All tags` followed by `<span className="pf-muted pf-section-title__count">{n}</span>` |
Example: `1 person for “mia”`, `2,431 games for “a”`, `12 tags for “#pu”`.

### 0.8 Start state (`q` empty; Games, People and Collections tabs)
In this order, inside the results section (no summary h2):
1. **Recent searches** (only when the device has at least one): `<h2 id="pf-search-recent-title" className="pf-section-title">Recent searches</h2>`, a `<button type="button" className="pf-btn pf-btn--ghost pf-btn--sm">Clear</button>` next to it (in a `pf-shelf__head` row), then `<ul className="pf-search__recent" aria-labelledby="pf-search-recent-title">` with one `<li>` per entry: `<Link to={searchPath({ q: entry, type })}>{entry}</Link>` and `<button type="button" className="pf-iconbtn" aria-label={\`Remove ${entry} from recent searches\`}>✕</button>`.
   - Removing an entry moves focus to the link of the entry that took its place (the next one), else the previous entry's link; when the list becomes empty (the section disappears), focus goes to `#pf-search-page-input`. `Clear` empties the list and focuses `#pf-search-page-input`.
2. **Popular tags:** `<h2 className="pf-section-title">Popular tags</h2>` and the first 12 of `api.listTags()` as `TagChip`s with `to={browsePath({ tag })}`, then `<Link to="/search?type=tags">All tags →</Link>`. Hidden entirely on error or when there are no tags.
3. If both are absent, only the hint line of § 0.6.2 shows.
- **Initial focus:** when the page mounts with an empty `q` and the layout is **wide**, focus `#pf-search-page-input` (desktop menu, footer and keyboard users land ready to type). Never when narrow (no surprise on-screen keyboard), never when `q` is non-empty.

### 0.9 Tag tile (Tags tab)
```html
<li>
  <a class="pf-tag-tile" href="/browse?tag=puzzle">
    <span class="pf-tag-tile__name">#puzzle</span>
    <span class="pf-tag-tile__count pf-muted pf-small">12 games</span>
  </a>
</li>
```
`{count} game(s)` with `toLocaleString("en-US")`, singular at 1. Tag pages (`/tags/{tag}`) are F036; until then tiles link to the filtered Browse grid.

### 0.10 Empty and edge states
| Situation | Shows |
|---|---|
| `q` non-empty, total 0 (games, people, collections, tags) | `EmptyState` `headingLevel={2}`, icon `🔍`, title `No games match “{q}”` / `No people match “{q}”` / `No collections match “{q}”` / `No tags match “{q}”`, text `Check the spelling or try a shorter word.`, actions below |
| ↳ actions, when counts loaded | for each **other** type with a count > 0, in tab order: `<Link className="pf-btn" to={searchPath({ q, type })}>See {label} {noun}</Link>` where `{label}` is `searchCountLabel(n)`, e.g. `See 2 people`, `See 1 collection`, `See 1k+ games` |
| ↳ actions, when no other type has results or counts failed | games and collections: `<Link className="pf-btn" to="/browse">Browse all games</Link>`; people: `<Link className="pf-btn" to="/creators">Explore creators</Link>`; tags: `<Link className="pf-btn" to="/search?type=tags">See all tags</Link>` |
| ↳ games tab only, below the empty state | `Try a popular tag` (`<p className="pf-muted">`) and the first 8 tags as `TagChip`s → `/browse?tag=`; hidden when tags fail or are empty |
| tags, `q` empty, no tags exist | `EmptyState` `headingLevel={2}`, icon `#`, title `No tags yet`, text `Tags appear when creators publish games with them.` |
| a page past the end (`page > 1`, no items, no error) | `EmptyState` `headingLevel={2}` title `No more results.` with `<Link to={searchPath({ q, type, sort })}>Back to the first page</Link>` |
| people result that is the viewer | `Your profile` (`pf-btn pf-btn--ghost pf-btn--sm`, → `/me`) instead of Follow (the `CreatorCard` rule) |

### 0.11 `PersonRow` (`components/PersonRow.tsx`)
```html
<article class="pf-person-row" aria-labelledby="person-{id}-name">
  <a class="pf-person-row__avatar" href="/u/{username}" tabindex="-1" aria-hidden="true"><!-- Avatar size 48 --></a>
  <div class="pf-person-row__body">
    <h3 id="person-{id}-name" class="pf-person-row__name"><a href="/u/{username}">{name}</a></h3>
    <p class="pf-muted pf-small">@{username}</p>
    <p class="pf-person-row__bio">{bioExcerpt}</p>          <!-- only when non-empty; CSS 2-line clamp -->
    <p class="pf-muted pf-small">{personStatsText}</p>
  </div>
  <div class="pf-person-row__actions"><!-- FollowButton variant="compact" or Your profile --></div>
</article>
```
- `{name}` = display name, falling back to username. Links use `profilePath(username)`.
- `personStatsText(games, followers)`: `games > 0` → `{g} game(s) · {f} follower(s)`, otherwise `{f} follower(s)`; counts through `formatCount`, singular at exactly 1 (the `creatorStatsText` rule). `followers` is read from the follow store (`peek`) when present, like `CreatorCard`.
- `FollowButton` props: `username`, `isFollowing`, `followers`, `displayName={name}`, `variant="compact"`.
- `PersonRowSkeleton`: avatar circle and two text lines, `aria-hidden`.

### 0.12 Recent searches (device only)
- Key `localStorage["webgame.search.recent"]`: a JSON array of strings, newest first, at most **8**.
- Recorded by `SearchPage` whenever the URL's `q` becomes a new non-empty value (on mount and on change; not on tab or page changes). Entries are the trimmed `q` cut to 100 code points. Adding removes any existing entry equal ignoring case, then prepends.
- Invalid JSON, a non-array, or non-string items read as `[]` (bad items dropped). Every storage exception (disabled storage, quota) is swallowed; the feature then shows nothing.
- Not tied to the account and never sent to the server. `Clear` and `✕` are the only removal paths; logging out doesn't clear it (stated in Help, § 0.14).

### 0.13 Responsive behaviour
- **Form:** input and button on one row at every width; the input is `flex: 1`, `min-width: 0`, `font-size: 1rem` (16 px, so iOS doesn't zoom). At `(max-width: 480px)` the button keeps the text `Search` and uses the `pf-btn--sm` padding (no icon swap).
- **Tabs:** one row; at `(max-width: 860px)` `overflow-x: auto`, `scrollbar-width: none`, `white-space: nowrap`, and the active tab is scrolled into view on mount (`scrollIntoView({ block: "nearest", inline: "nearest" })` when available).
- **People:** `.pf-person-list` is one column; above 860 px two columns (`repeat(2, minmax(0, 1fr))`, gap 12 px). Rows are at least 72 px tall; at `(max-width: 480px)` the Follow button wraps under the text (grid area change), full width of the body column.
- **Tags:** `.pf-tag-grid` is `repeat(auto-fill, minmax(160px, 1fr))`; at `(max-width: 480px)` `repeat(2, minmax(0, 1fr))`. Tiles are at least 44 px tall.
- **Games / collections:** the existing `.pf-grid` rules.
- No animation anywhere on the page.

### 0.14 Small links elsewhere
- **Footer** (`FOOTER_COLUMNS`, `play` column): `Browse`, `Creators`, then **`Tags` → `/search?type=tags`** with `exact: false` (a plain `Link`; a `NavLink` would match every `/search`). F034 deferred this link until a tags page exists.
- **Home `TagsSection`:** after `Browse all games`, in the same `<p className="pf-home-tags__all">`: `<Link className="pf-btn pf-btn--ghost" to="/search?type=tags">All tags</Link>`.
- **Browse** no-results state with a non-empty `q`: after the `EmptyState`, `<p className="pf-muted pf-center">Looking for people or collections? <Link to={searchPath({ q })}>Search everything for “{q}”</Link></p>`. Not shown for a tag-only filter.
- **Help** (`HELP_TOPICS`, topic `playing`): the answer to `How do I find games?` becomes `Use [Search](/search) to find games, people, collections and tags, or [Browse](/browse) to filter by tag and sort, or check the shelves on the home page. [Creators](/creators) lists the people who make them.` (link syntax as in F034 § 0.11.3) A new entry in the same topic: `Can other people see what I searched for?` → `No. Recent searches are kept only in this browser, and you can clear them on the Search page.`
- **Menu sheet and main nav:** unchanged (the sheet's first control is already the search box).

### 0.15 Desktop
- View menu gains `Se&arch` (id `"search"`) directly after `&Browse games`. Forwarded, **no accelerator**. `nativeMenu.ts` `ROUTES.search = "/search"`.

## 1. Goal and user stories
Goal: one place to find anything on the arcade (games, people, collections and tags) from the search box that every page already has.

- As a player, I type "dodge" in the header and land on results with tabs that tell me there are 3 games, 1 person and 2 collections, so I know where to look.
- As a player, I type "@mia" or "Mia" and find Mia's profile even though she has never published a game, and follow her from the result.
- As a curator, people can find my public "Cozy games" collection by its title.
- As a visitor, the Tags tab shows every genre on the site with how many games each has, sortable A–Z, and the footer and home page link to it.
- As a returning visitor, my recent searches are one click away, and I can remove them.
- As a keyboard or screen-reader user, results are announced when they load, paging moves me to the results heading, and the field is focused when I open Search directly on a desktop.
- As a desktop user, View → Search opens the page.

## 2. UX notes
- Existing visual language only: `pf-pagehead`, `pf-tabs`/`pf-tab`, `pf-btn`, `pf-chip`, `pf-panel`, `pf-muted`, `pf-small`, `pf-section-title`.
- `.pf-tab__count`: a small pill after the label (mono, 0.76 rem, `--pf-surface-3` background, 999 px radius, 1 px 6 px padding); on the active tab it uses the accent text colour.
- `.pf-search-page__form`: max width 720 px, 48 px tall input with the header search's ⌕ look but larger; the button sits flush right.
- Person rows look like compact cards (`--pf-surface-2`, `--pf-border`, 12 px radius, 12 px padding), avatar left, Follow right.
- Tag tiles: `--pf-surface-2` cards with the tag in the accent colour and the count muted underneath; hover and focus use the existing card hover outline.
- Recent searches: a wrap row of pill links, each with a small ✕ inside the pill.

## 3. Contract changes (summary; normative text lives in docs/)
- **API.md § F033 additions:** types `SearchType`, `SearchCounts`, `PersonResult`, `TagSort`; `GameSort` gains `relevance`; endpoints `GET /api/search`, `/api/search/people`, `/api/search/collections`, `/api/search/tags` with checks, limits, orders and statuses; `Limit::Search`; the `/api/games` unknown-sort message; web routes `/search` and `/tags`; privacy.
- **ARCHITECTURE.md § F033 additions:** migration `0028_f033.sql` verbatim, `routes/search.rs` and its SQL, LIKE helpers, the new UI modules (`search.ts`, `PersonRow.tsx`, `SearchPage.tsx`), header search behaviour, desktop menu id, ownership.
- **GAME_FORMAT.md § F033 additions:** none.

## 4. Per-area tasks

### backend-dev (`backend/**`)
1. **Migration `migrations/0028_f033.sql`**, verbatim from ARCHITECTURE § F033 additions (`users.followers_count`, backfill, `trg_follows_insert`, `trg_follows_delete`). No other schema change.
2. **`src/routes/search.rs`** (new; `pub mod search;` in `routes/mod.rs`):
   - LIKE helpers: `pub fn like_escape(s: &str) -> String` (escapes `\`, `%`, `_`), `pub fn like_contains(s) -> String` (`%…%`), `pub fn like_prefix(s) -> String` (`…%`). `games.rs`'s private `like_pattern` becomes a call to `like_contains` (same output).
   - `pub const SEARCH_Q_MAX: usize = 100;` `pub const SEARCH_COUNT_CAP: i64 = 1000;` `PEOPLE_PER_PAGE_DEFAULT = 24`, `PEOPLE_PER_PAGE_MAX = 48`, `COLLECTIONS_PER_PAGE_DEFAULT = 24`, `COLLECTIONS_PER_PAGE_MAX = 48`, `TAGS_PER_PAGE_DEFAULT = 100`, `TAGS_PER_PAGE_MAX = 200`.
   - `fn parse_q(raw: Option<&str>, required: bool) -> AppResult<String>` (§ 0.3 messages).
   - Paging: people and collections use `parse_paging(…, 24)` then clamp `perPage` to 1–48. Tags take `page` from `parse_paging` and parse `perPage` with `games::parse_int` (made `pub(crate)`, same message) clamped to 1–200, because `parse_paging` clamps to 100.
   - Handlers `search_counts`, `search_people`, `search_collections`, `search_tags`; each takes `MaybeAuthUser` and `ClientIp`, and calls `state.limiter.check(Limit::Search, &key_for(viewer.id(), &ip))?` first.
   - SQL exactly as ARCHITECTURE § F033 additions; tier and order strings are Rust constants, all user input is bound.
   - Response structs: `SearchCounts { q, games, people, collections, tags }` and `PersonResult { user: UserRef, bio_excerpt, games, followers, is_following }` (`#[serde(rename_all = "camelCase")]`); people and collections return `Page<…>`, tags `Page<TagCount>`.
   - `isFollowing` via the F035 `IS_FOLLOWING_SQL` batch (make `apply_is_following` reusable or repeat the one query); never true for yourself.
3. **`src/routes/mod.rs`:** routes `/search` → `search::search_counts`, `/search/people`, `/search/collections`, `/search/tags` (all GET), next to `/tags`.
4. **`src/ratelimit.rs`:** `Limit::Search` with doc comment `F033 search reads (GET /api/search, …/people, …/collections, …/tags, shared): 120/min, per user or per IP when anonymous`, quota `(120, 60 s)`.
5. **`src/routes/games.rs`:**
   - `list_order` accepts `relevance`; the unknown-sort message becomes `Unknown sort '{other}' (expected new, popular, top, favorites, trending, updated or relevance)`.
   - In `list_games`, when the sort is `relevance` and `q` is non-empty after trimming, the `ORDER BY` is the games tier `CASE` (§ 0.2) followed by `g.plays DESC, g.created_at DESC, g.id`, with its four binds appended **after** the `list_filter` binds and before `LIMIT`/`OFFSET`. Without `q`, `relevance` uses the `new` order. The count query is unchanged (no order binds).
   - Update the existing `tests/f032.rs` assertion of the old unknown-sort message.
6. **Tests `tests/f033.rs`** (§ 6).
7. **README** (`backend/README.md`): the four endpoints in the endpoint list, if the file has one.

**Acceptance:** from `backend/`: `CARGO_INCREMENTAL=0 cargo test -j 2` (all suites), `cargo clippy --all-targets -- -D warnings`, `cargo fmt --check`. One migration (`0028`), no new crates.

### frontend-dev (`packages/ui/**`, `apps/web/**`)
1. **`src/api/types.ts`:** `SearchType`, `SearchCounts`, `PersonResult`, `TagSort`, `SearchQuery = { q: string; page?: number; perPage?: number }`, `TagSearchQuery = { q?: string; sort?: TagSort; page?: number; perPage?: number }`; `GameSort` gains `"relevance"`.
2. **`src/api/client.ts`:** `getSearchCounts(q: string, signal?)` → `GET /api/search?q=`; `searchPeople(query: SearchQuery, signal?)` → `Page<PersonResult>`; `searchCollections(query: SearchQuery, signal?)` → `Page<CollectionSummary>`; `searchTags(query: TagSearchQuery = {}, signal?)` → `Page<TagCount>`. Each sends only present keys, in the order `q`, `sort`, `page`, `perPage`.
3. **`src/search.ts`** (new, pure apart from guarded `localStorage`):
   - `SEARCH_PATH = "/search"`, `SEARCH_TYPES = ["games", "people", "collections", "tags"] as const`, `SEARCH_TYPE_LABELS: Record<SearchType, string>` (`Games`, `People`, `Collections`, `Tags`), `SEARCH_Q_MAX = 100`, `SEARCH_GAMES_PER_PAGE = 24`, `PEOPLE_PER_PAGE = 24`, `SEARCH_COLLECTIONS_PER_PAGE = 24`, `TAGS_PER_PAGE = 100`, `TAGS_INDEX_PATH = "/search?type=tags"`;
   - `parseSearchType(v)`, `parseTagSort(v)`, `parseSearchPage(v)` (§ 0.4);
   - `searchPath({ q?, type?, sort?, page? }): string` (§ 0.4);
   - `searchCountLabel(n: number): string`: `n >= 1000` → `1k+`; a finite `n >= 0` → `String(Math.floor(n))`; anything else → `0`;
   - `resultNoun(type, n)` (`game`/`games`, `person`/`people`, `collection`/`collections`, `tag`/`tags`), `summaryText(type, total, q)` (§ 0.7, non-empty `q` only), `noResultsTitle(type, q)` (§ 0.10), `personStatsText(games, followers)` (§ 0.11), `tagCountText(n)` (§ 0.9);
   - `RECENT_SEARCHES_KEY = "webgame.search.recent"`, `RECENT_SEARCHES_MAX = 8`, `readRecentSearches(): string[]`, `addRecentSearch(q): string[]`, `removeRecentSearch(q): string[]`, `clearRecentSearches(): void` (§ 0.12);
   - `isValidPersonResult(x)`, `isValidTagCount(x)`, `isValidSearchCounts(x)`.
4. **`src/components/PersonRow.tsx`** (new): `PersonRow({ person })`, `PersonRowSkeleton()` (§ 0.11).
5. **`src/pages/SearchPage.tsx`** (new): § 0.6–0.10 and § 0.12–0.13.
6. **`src/components/SearchBox.tsx`:** § 0.5.
7. **`src/WebGameApp.tsx`:** `<Route path="search" element={<SearchPage />} />` (public, next to `browse`) and `<Route path="tags" element={<Navigate replace to="/search?type=tags" />} />`.
8. **`src/nav.ts`:** `FOOTER_COLUMNS` `play` gains `{ label: "Tags", to: "/search?type=tags", exact: false }` (§ 0.14).
9. **`src/components/HomeSections.tsx`** (`TagsSection`), **`src/pages/BrowsePage.tsx`**, **`src/pages/HelpPage.tsx`:** § 0.14.
10. **Styles** (`styles.css`): `.pf-search-page__form`, `.pf-search__tabs`, `.pf-tab__count`, `.pf-search__results`, `.pf-search__recent`, `.pf-search__more`, `.pf-person-list`, `.pf-person-row` (+ `__avatar`, `__body`, `__name`, `__bio`, `__actions`, skeleton), `.pf-tag-grid`, `.pf-tag-tile` (+ `__name`, `__count`); the 860/480 px rules of § 0.13. Existing tokens only.
11. **Exports** (`src/index.ts`): `SearchPage`, `PersonRow`, `PersonRowSkeleton`, every `search.ts` export, and the types `SearchType`, `SearchCounts`, `PersonResult`, `TagSort`, `SearchQuery`, `TagSearchQuery`.
12. **README** (`packages/ui/README.md`): routes table rows for `/search?q=&type=&sort=&page=` and `/tags`; the header search line; the new exports.
13. **Tests** (§ 6). Update the suites whose expectations move:
    - `Layout.f032.test.tsx`: the searchbox name is `Search`; submit goes to `/search?q=dodge`, blank to `/search`; the box still mirrors `/browse?q=dodge`;
    - `MenuSheet.test.tsx`: searchbox name `Search`; submitting `dodge` goes to `/search?q=dodge` and closes;
    - `nav.test.ts` and `Layout.f034.test.tsx`: the `Play` column is `Browse, Creators, Tags`, with `Tags` → `/search?type=tags` and no `aria-current` on `/search?type=tags`;
    - `HomePage.f032.test.tsx`: the tags section also has `All tags` → `/search?type=tags`;
    - `HelpPage.test.tsx`: the `playing` topic's links include `Search` → `/search`.

**Acceptance:** `npm test -w @webgame/ui` (twice), `npm run typecheck -w @webgame/ui`, `npm run build:ui`, `npm run build:web`, `npm test -w @webgame/desktop`.

### desktop-dev (`apps/desktop/**`)
1. **`src-tauri/src/menu.rs`:** `.item(&item(app, "search", "Se&arch")?)` directly after `browse` in the View submenu; `"search"` in `FORWARDED`; no `ACCELERATORS` entry. Unit test `search_is_forwarded_without_an_accelerator` (in `FORWARDED`, `accelerator("search") == None`, absent from `ACCELERATORS`).
2. **`src/nativeMenu.ts`:** `ROUTES.search = "/search"`; doc comment line for `"search"` (View → Search, F033).
3. **`src/__tests__/nativeMenu.test.ts`:** `"search"` → `#/search`.
4. **`src/__tests__/f033.desktop.test.tsx`** (the `f035.desktop.test.tsx` pattern: real `App`, hash router, `SERVER_STORAGE_KEY` = `http://192.168.1.5:8080`, mocked `fetch`, signed in as `mia`). Assert:
   - `#/search?q=ava&type=people` requests `GET {server}/api/search?q=ava` and `GET {server}/api/search/people?q=ava&page=1&perPage=24`; the row `Ava` links to `#/u/ava`, and the tab `People 1` has `aria-current="page"`;
   - typing `bo` in the header search (`searchbox` named `Search`) and submitting navigates to `#/search?q=bo&type=people` (the type is kept on `/search`);
   - `#/tags` ends at `#/search?type=tags` and requests `GET {server}/api/search/tags?page=1&perPage=100`;
   - the footer `Tags` link has `href="#/search?type=tags"`;
   - the `app-menu` event `"search"` navigates to `#/search` and focuses the page field (jsdom has no `matchMedia`, so the layout is wide).
5. **`apps/desktop/README.md`:** the View menu line gains `Search (#/search)`.

**Acceptance:** `npm run build -w @webgame/desktop`, `npm test -w @webgame/desktop`, `cd apps/desktop/src-tauri && cargo test` and `cargo clippy --all-targets -- -D warnings`.

### engine-dev
None. Not dispatched.

### Docs (project-manager, after the round)
- README "Features": a Search line ("`/search` finds games, people, collections and tags, with counts per type and recent searches; `/tags` lists every tag"); the Desktop line gains Search.
- ROADMAP: F033 → shipped; F036 stays proposed (tag pages only).

### Sequencing
- backend-dev and frontend-dev in parallel (the contract in API § F033 is complete; frontend tests mock the server).
- desktop-dev's `menu.rs`/`nativeMenu.ts` can start at once; `f033.desktop.test.tsx` needs the built `@webgame/ui` with `SearchPage`.

## 5. Edge cases and security
- **Injection:** every user value is bound; LIKE wildcards in `q` are escaped (`100%` finds "100%", `_` is literal). Tier and order SQL are Rust constants. Tags are matched lowercased; display names and titles are bound as typed.
- **Cost:** `LIKE '%…%'` scans `users`, `collections` or `game_tags`. Bounded by: `q` ≤ 100 chars, `Limit::Search` (120/min per user or IP), counts capped with `LIMIT 1001`, people ranking reads the new `followers_count` column instead of a `COUNT` per user, and `games` per person is one batched query for the page only. If the catalogue outgrows this, FTS5 can replace the matching without a contract change (ARCHITECTURE note).
- **`followers_count` drift:** maintained only by triggers, which also fire for FK cascades (a deleted follower). The app never uses `INSERT OR REPLACE` on `follows` (its insert is `ON CONFLICT … DO NOTHING`, which fires no trigger when nothing is inserted). A test asserts it equals `COUNT(*)` after follow, re-follow, unfollow and deleting the follower's account.
- **Privacy:** people search returns only what profiles already show (name, username, avatar, the first 160 code points of the bio, published game count, follower count). It never matches on email. Private collections, unpublished games and their tags never appear, for any viewer (including their owners: search is a public view). Recent searches never leave the device.
- **Old servers:** a server without `/api/search*` answers 404 `not_found`. Counts then fail silently; the People, Collections and Tags tabs show `ErrorState`. The Games tab sends `sort=relevance`, which an old server rejects with 400; on a 400 from the games request the page retries once without `sort` (order: newest). No other fallback.
- **Odd input:** whitespace-only → start state (the client never calls the API with an empty `q`); a 101-character URL `q` → the client cuts it to 100 before requesting (the field has `maxLength`, the URL may not); `?type=PEOPLE` → Games (case-sensitive); `?page=abc` → 1; `?sort=name` on the Games tab is ignored and dropped by the next tab or submit.
- **Self in results:** your own profile appears in people results with `Your profile`; `isFollowing` is false.
- **Follow from results while signed out:** `FollowButton` sends you to log in with `next` = the current `/search?…` URL (existing behaviour).
- **Rate limited:** a 429 on counts is silent; on a list it shows the `ErrorState` with the server's message and `Try again`.
- **Races:** `useAsync` drops stale responses, so quick tab switches never show another tab's results; the counts belong to the `q` they were requested for (deps `[api, q]`).

## 6. Test expectations

### Backend (`tests/f033.rs`)
- **Migration:** `followers_count` backfilled for existing follows; incremented by follow, unchanged by a repeated follow, decremented by unfollow and by deleting the follower's account; equals `SELECT COUNT(*) FROM follows WHERE followee_id = ?` throughout.
- **Validation and order of checks:** each endpoint: blank `q` → 400 `q is required` (tags: 200 index); 101 chars → 400 `q must be at most 100 characters` (100 is fine); tags `sort=size` → 400 `Unknown sort 'size' (expected count or name)`; `page=x` → 400 `page must be an integer`; `perPage` clamps (people 100 → 48; tags 500 → 200); a bad `q` with a bad `page` reports `q`.
- **Rate limit:** with limits on, the 121st call within a minute across the four endpoints (mixed) → 429 `rate_limited` with `Retry-After`; `GET /api/games?q=` is not limited.
- **Games relevance:** titles "Dodge", "Dodgeball", "Space Dodge", a game tagged "dodge-like", one with "dodge" only in its description → that order for `q=dodge&sort=relevance` (ties by plays); `sort=relevance` without `q` equals `sort=new`; the new unknown-sort message.
- **People:** `@mia` equals `mia`; exact username before prefix before display-name prefix before substring; within a tier more followers first, then username; a user with no games is found (`games` 0); `isFollowing` true only for followed users and false for yourself and when anonymous; `bioExcerpt` is 160 code points of a longer bio; `q=@` → empty page; LIKE escaping (`q=_` matches only names containing `_`).
- **Collections:** only public collections with ≥ 1 published game; a private one with a matching title and a public one whose only game is unpublished are excluded; title tiers before description-only; ties by `updatedAt` desc; `gameCount`/`coverUrls` follow the F008 viewer rule.
- **Tags:** empty `q` lists every tag of a published game (more than the 50 of `GET /api/tags`) with published-game counts; tags of unpublished games are absent; `q=#PUZ` matches `puzzle`; exact match first; `sort=name` alphabetical; `total` = distinct matching tags.
- **Counts:** equal the list totals for a small fixture; capped at 1000 (insert 1,001 matching tags or users in a fixture loop); `q` echoes the trimmed value.

### Frontend (vitest)
- **`search.test.ts`:** `searchPath` key order and omissions (`{}` → `/search`, `{ q: " a " }` → `/search?q=a`, `{ q: "a", type: "games" }` → `/search?q=a`, `{ type: "tags", sort: "name", page: 2 }` → `/search?type=tags&sort=name&page=2`, `sort` dropped off the Tags tab, `page: 1` dropped); `parseSearchType` (unknown and `PEOPLE` → `games`); `parseSearchPage`; `searchCountLabel` (0, 1, 999, 1000 → `1k+`, `NaN` → `0`); `summaryText` singular/plural and `toLocaleString` (`2,431 games for “a”`, `1 person for “mia”`); `noResultsTitle`; `personStatsText` with and without games; recent searches (newest first, case-insensitive dedupe keeps the new casing, cap 8, 100-code-point cut, corrupt JSON → `[]`, a throwing `localStorage` → no crash, remove and clear); shape guards.
- **`ApiClient.f033.test.ts`:** URLs and key order for the four methods; `searchTags()` with no args → `/api/search/tags`; `listGames({ q, sort: "relevance" })`.
- **`PersonRow.test.tsx`:** name heading h3 links to `/u/{username}`; `@username`; bio shown only when non-empty; stats text with and without games; Follow (`compact`) for others and `Your profile` for yourself; the avatar link is `aria-hidden` with `tabIndex=-1`.
- **`SearchPage.test.tsx`:**
  - `/search` (wide): h1 `Search`, the page field is focused, hint line, `Recent searches` from storage with ✕ and `Clear` (focus rules of § 0.8), `Popular tags` chips → `/browse?tag=`, `All tags →`; no API search calls; document title `Search · Pixelforge Arcade`;
  - narrow (`matchMedia` stub): the field is **not** focused;
  - `/search?q=dodge`: requests counts and `listGames({ q: "dodge", sort: "relevance", page: 1, perPage: 24 })`; tab names `Games 3`, `People 1`, `Collections 0`, `Tags 2`; `Games` has `aria-current="page"`; summary h2 `3 games for “dodge”`; the status region gets the summary; `Sort and filter these games in Browse →` → `/browse?q=dodge`; the query is recorded in recent searches; document title `Search: dodge · Pixelforge Arcade`;
  - tab links keep `q` and drop `page`/`sort`; submitting `mia` on the People tab goes to `/search?q=mia&type=people`; submitting the same query replaces (history length unchanged);
  - people tab renders `PersonRow`s, seeds the follow store, and reloads on sign-in;
  - collections tab renders `CollectionGrid`;
  - tags tab with empty `q`: h2 `All tags` with the count, `Sort tags` toggle (`Most games` pressed), choosing `A–Z` writes `sort=name`; tiles `#puzzle` / `12 games` → `/browse?tag=puzzle`;
  - no results: the § 0.10 title and text as an h2, `See 2 people` → `/search?q=zzz&type=people` when counts allow, the fallbacks when they don't, `Try a popular tag` on Games only;
  - page past the end; `UNREADABLE`; `ErrorState` with retry; Pagination focuses `#pf-search-summary`;
  - an old server: a 400 on the relevance request retries without `sort`.
- **`Layout.f033.test.tsx`** (or extend `Layout.f032.test.tsx`): header submit from `/search?q=a&type=people&page=3` with `b` → `/search?q=b&type=people`; blank from `/` → `/search`; mirrors `q` on `/search`; empty on `/creators`; `maxLength` 100.
- **Routing:** `/tags` lands on `/search?type=tags` (replace).
- **Updated suites:** as listed in § 4 frontend-dev 13. The `BrowsePage` suite gains the `Search everything for “dodge”` link on `/browse?q=nomatch`, and its absence for `?tag=` only.

### Desktop
As listed in § 4 desktop-dev, plus the `menu.rs` unit test.

### Manual end to end
1. Header: type `dodge`, Enter → `/search?q=dodge` with counts on all four tabs; the first game is the one titled "…Dodge…".
2. People tab: search `@ember` → the Ember Garden author; Follow works and the count updates.
3. Collections tab: a public collection found by its title; a private one with the same word doesn't appear.
4. Tags tab without a query: every tag, `A–Z` sorts; a tile opens `/browse?tag=…`. Footer `Tags` and home `All tags` open the same page; `/tags` too.
5. `zzzz`: "No games match “zzzz”" with `Browse all games` and popular tags.
6. Go back to `/search`: `zzzz` and `dodge` are under Recent searches; ✕ removes one.
7. At 375 px: the tabs scroll sideways with the active one visible, people rows stack the Follow button, no keyboard pops up on `/search`.
8. Desktop: View → Search opens the page with the field focused.
