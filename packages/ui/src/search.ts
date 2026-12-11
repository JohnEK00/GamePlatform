// F033: pure helpers for the Search page (docs/API.md section F033, spec docs/features/F033-search-page.md).
// No React and no I/O, apart from the guarded localStorage access of the recent searches.

import type { PersonResult, SearchCounts, SearchType, TagCount, TagSort } from "./api/types";
import { formatCount, MAX_PAGE } from "./util";

// ASCII-safe source: typographic characters are built from their code points.
const LQ = String.fromCodePoint(0x201c);
const RQ = String.fromCodePoint(0x201d);
const DOT = String.fromCodePoint(0xb7);

/** The Search page route. */
export const SEARCH_PATH = "/search";

/** The result types, in tab order. */
export const SEARCH_TYPES = ["games", "people", "collections", "tags"] as const satisfies readonly SearchType[];

/** Tab labels. */
export const SEARCH_TYPE_LABELS: Record<SearchType, string> = {
  games: "Games",
  people: "People",
  collections: "Collections",
  tags: "Tags",
};

/** The longest query (code points) the server accepts. */
export const SEARCH_Q_MAX = 100;
/** Page sizes of the four result lists. */
export const SEARCH_GAMES_PER_PAGE = 24;
export const PEOPLE_PER_PAGE = 24;
export const SEARCH_COLLECTIONS_PER_PAGE = 24;
export const TAGS_PER_PAGE = 100;

/** The tags index: the Tags tab with an empty query (where `/tags` redirects). */
export const TAGS_INDEX_PATH = "/search?type=tags";

/** A `?type=` value; anything unknown or missing (including another case, e.g. `PEOPLE`) is `games`. */
export function parseSearchType(v: string | null | undefined): SearchType {
  return typeof v === "string" && (SEARCH_TYPES as readonly string[]).includes(v) ? (v as SearchType) : "games";
}

/** A `?sort=` value of the Tags tab: `name`, otherwise `count`. */
export function parseTagSort(v: string | null | undefined): TagSort {
  return v === "name" ? "name" : "count";
}

/** `?page=` as a safe integer clamped to 1-1,000,000; anything else is 1 (the `parsePage` rule). */
export function parseSearchPage(v: string | null | undefined): number {
  if (v == null || v.trim() === "") return 1;
  const n = Number(v);
  if (!Number.isSafeInteger(n)) return 1;
  return Math.min(MAX_PAGE, Math.max(1, n));
}

/** The first `max` code points of `s` (never splits a surrogate pair). */
export function cutCodePoints(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join("") : s;
}

/** A query as the page uses it: trimmed and cut to {@link SEARCH_Q_MAX} code points ("" when missing). */
export function normalizeSearchQuery(v: string | null | undefined): string {
  return typeof v === "string" ? cutCodePoints(v.trim(), SEARCH_Q_MAX) : "";
}

export type SearchParams = { q?: string; type?: SearchType; sort?: TagSort | string; page?: number };

/**
 * `/search` plus, in this order: `q` (trimmed, when non-empty), `type` (unless `games`), `sort` (only on the Tags
 * tab and only when `name`) and `page` (when > 1). E.g. `searchPath({ type: "tags", sort: "name", page: 2 })` =
 * `/search?type=tags&sort=name&page=2`.
 */
export function searchPath(p: SearchParams = {}): string {
  const params = new URLSearchParams();
  const q = typeof p.q === "string" ? p.q.trim() : "";
  const type = parseSearchType(p.type);
  if (q) params.set("q", q);
  if (type !== "games") params.set("type", type);
  if (type === "tags" && p.sort === "name") params.set("sort", "name");
  if (typeof p.page === "number" && Number.isFinite(p.page) && p.page > 1) params.set("page", String(Math.min(MAX_PAGE, Math.floor(p.page))));
  const qs = params.toString();
  return qs ? `${SEARCH_PATH}?${qs}` : SEARCH_PATH;
}

/** A tab count: `1k+` from 1000 (the server's cap), the integer otherwise, `0` for anything that isn't a count. */
export function searchCountLabel(n: number): string {
  if (typeof n !== "number" || Number.isNaN(n) || n < 0) return "0";
  if (n >= 1000) return "1k+";
  return String(Math.floor(n));
}

const NOUNS: Record<SearchType, [string, string]> = {
  games: ["game", "games"],
  people: ["person", "people"],
  collections: ["collection", "collections"],
  tags: ["tag", "tags"],
};

/** `game`/`games`, `person`/`people`, `collection`/`collections`, `tag`/`tags`: singular only at exactly 1. */
export function resultNoun(type: SearchType, n: number): string {
  const [one, many] = NOUNS[type];
  return n === 1 ? one : many;
}

/** The results heading for a non-empty `q`: `1 person for "mia"`, `2,431 games for "a"` (curly quotes). */
export function summaryText(type: SearchType, total: number, q: string): string {
  return `${total.toLocaleString("en-US")} ${resultNoun(type, total)} for ${LQ}${q}${RQ}`;
}

/** The no-results heading: `No games match "q"`, `No people match "q"` and so on (curly quotes). */
export function noResultsTitle(type: SearchType, q: string): string {
  return `No ${resultNoun(type, 2)} match ${LQ}${q}${RQ}`;
}

function counted(n: number, one: string, many: string): string {
  return `${formatCount(n)} ${n === 1 ? one : many}`;
}

/** `{g} game(s) {DOT} {f} follower(s)` (DOT = U+00B7) when the person has games, else `{f} follower(s)` (formatCount, singular at 1). */
export function personStatsText(games: number, followers: number): string {
  const f = counted(followers, "follower", "followers");
  return games > 0 ? `${counted(games, "game", "games")} ${DOT} ${f}` : f;
}

/** A tag tile's count: `1 game`, `1,204 games`. */
export function tagCountText(n: number): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? "game" : "games"}`;
}

// ---------- Recent searches (device only) ----------

/** localStorage key: a JSON array of strings, newest first. */
export const RECENT_SEARCHES_KEY = "webgame.search.recent";
/** The most entries kept. */
export const RECENT_SEARCHES_MAX = 8;

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** True when the list was stored. Disabled storage or a full quota: false, and the feature quietly does nothing. */
function writeRecent(list: string[]): boolean {
  try {
    const s = storage();
    if (!s) return false;
    s.setItem(RECENT_SEARCHES_KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

/** The stored recent searches, newest first. Invalid JSON or a non-array reads as `[]`; non-string items are dropped. */
export function readRecentSearches(): string[] {
  try {
    const raw = storage()?.getItem(RECENT_SEARCHES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === "string" && x.trim() !== "").slice(0, RECENT_SEARCHES_MAX);
  } catch {
    return [];
  }
}

/**
 * Records `q` (trimmed, cut to 100 code points) as the newest entry: any entry equal ignoring case is removed
 * first, and the list keeps at most 8. Returns the new list (unchanged for a blank `q`).
 */
export function addRecentSearch(q: string): string[] {
  const entry = cutCodePoints(typeof q === "string" ? q.trim() : "", SEARCH_Q_MAX);
  const current = readRecentSearches();
  if (!entry) return current;
  const key = entry.toLowerCase();
  const next = [entry, ...current.filter((e) => e.toLowerCase() !== key)].slice(0, RECENT_SEARCHES_MAX);
  return writeRecent(next) ? next : current;
}

/** Removes the entry `q` (exact match). Returns the new list. */
export function removeRecentSearch(q: string): string[] {
  const current = readRecentSearches();
  const next = current.filter((e) => e !== q);
  if (next.length === current.length) return current;
  return writeRecent(next) ? next : current;
}

/** Forgets every recent search on this device. */
export function clearRecentSearches(): void {
  try {
    storage()?.removeItem(RECENT_SEARCHES_KEY);
  } catch {
    // Ignored, see writeRecent.
  }
}

// ---------- Shape checks ----------

/** One `GET /api/search/people` item; the page drops anything without a `user.username` string. */
export function isValidPersonResult(x: unknown): x is PersonResult {
  if (!x || typeof x !== "object") return false;
  const user = (x as Record<string, unknown>).user as Record<string, unknown> | null | undefined;
  return !!user && typeof user === "object" && typeof user.username === "string" && user.username !== "";
}

/** One tag of `GET /api/search/tags`: a non-empty `tag` string and a numeric `count`. */
export function isValidTagCount(x: unknown): x is TagCount {
  if (!x || typeof x !== "object") return false;
  const t = x as Record<string, unknown>;
  return typeof t.tag === "string" && t.tag !== "" && typeof t.count === "number" && Number.isFinite(t.count);
}

/** `GET /api/search`: the four counts are numbers. */
export function isValidSearchCounts(x: unknown): x is SearchCounts {
  if (!x || typeof x !== "object") return false;
  const c = x as Record<string, unknown>;
  return SEARCH_TYPES.every((t) => typeof c[t] === "number" && Number.isFinite(c[t]));
}
