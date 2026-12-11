import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { isApiError } from "../api/client";
import type { CollectionSummary, GameSummary, PersonResult, SearchType, TagCount, TagSort } from "../api/types";
import { useApi } from "../context/config";
import { useAuth } from "../context/auth";
import { CollectionGrid } from "../components/CollectionCard";
import { EmptyState, ErrorState, Pagination, Skeleton, TagChip } from "../components/common";
import { useFollows } from "../components/Follow";
import { GameGrid } from "../components/GameCard";
import { HEADER_COLLAPSE_QUERY } from "../components/Layout";
import { PageHeader } from "../components/PageHeader";
import { PersonRow, PersonRowSkeleton } from "../components/PersonRow";
import { ToggleGroup, type TabItem } from "../components/Tabs";
import { browsePath, HOME_TAGS_MAX } from "../home";
import {
  addRecentSearch,
  clearRecentSearches,
  isValidPersonResult,
  isValidSearchCounts,
  isValidTagCount,
  noResultsTitle,
  normalizeSearchQuery,
  parseSearchPage,
  parseSearchType,
  parseTagSort,
  PEOPLE_PER_PAGE,
  readRecentSearches,
  removeRecentSearch,
  resultNoun,
  SEARCH_COLLECTIONS_PER_PAGE,
  SEARCH_GAMES_PER_PAGE,
  SEARCH_Q_MAX,
  SEARCH_TYPE_LABELS,
  SEARCH_TYPES,
  searchCountLabel,
  searchPath,
  summaryText,
  tagCountText,
  TAGS_INDEX_PATH,
  TAGS_PER_PAGE,
} from "../search";
import { useAsync, useDocumentTitle } from "../util";

// ASCII-safe source: typographic characters are built from their code points.
const ARROW = String.fromCodePoint(0x2192);
const ELLIPSIS = String.fromCodePoint(0x2026);
const CROSS = String.fromCodePoint(0x2715);
const NDASH = String.fromCodePoint(0x2013);
const MAGNIFIER = "\u{1F50D}";

/** Shown when page 1 reports results but none of the items can be read (an incompatible server). */
const UNREADABLE = new Error("Couldn't read the search results.");

/** Tag chips under the Games tab's no-results state. */
const NO_RESULTS_TAGS = 8;

const TAG_SORT_ITEMS: TabItem<TagSort>[] = [
  { value: "count", label: "Most games" },
  { value: "name", label: `A${NDASH}Z` },
];

/** One loaded result list, tagged with what it was requested for (useAsync keeps it while the next one loads). */
type ListData =
  | { type: "games"; key: string; items: GameSummary[]; total: number; perPage: number }
  | { type: "people"; key: string; items: PersonResult[]; total: number; perPage: number }
  | { type: "collections"; key: string; items: CollectionSummary[]; total: number; perPage: number }
  | { type: "tags"; key: string; items: TagCount[]; total: number; perPage: number };

function isNarrow(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(HEADER_COLLAPSE_QUERY).matches;
}

function asItems(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function asTotal(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

function asPerPage(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : fallback;
}

/**
 * F033 `/search?q=&type=&sort=&page=`: one place to find games, people, collections and tags. Four link tabs with
 * result counts; the Tags tab with an empty query is the tags index (where `/tags` redirects). Public.
 */
export function SearchPage() {
  const api = useApi();
  const follows = useFollows();
  const { token } = useAuth();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const q = normalizeSearchQuery(params.get("q"));
  const type = parseSearchType(params.get("type"));
  const sort = parseTagSort(params.get("sort"));
  const page = parseSearchPage(params.get("page"));
  useDocumentTitle(q ? `Search: ${q}` : "Search");

  // ---- The page's own field: controlled, re-synced whenever the URL's q changes. ----
  const [value, setValue] = useState(q);
  useEffect(() => setValue(q), [q]);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // Wide layouts land ready to type; never when narrow (no surprise on-screen keyboard) or with a query.
    if (!q && !isNarrow()) inputRef.current?.focus();
    // Mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const path = searchPath({ q: value, type });
    navigate(path, { replace: path === location.pathname + location.search });
  };

  // ---- Recent searches (device only). ----
  const [recent, setRecent] = useState<string[]>(() => readRecentSearches());
  useEffect(() => {
    if (q) setRecent(addRecentSearch(q));
  }, [q]);
  const recentLinks = useRef(new Map<string, HTMLAnchorElement>());
  const pendingFocus = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const target = pendingFocus.current;
    if (target === undefined) return;
    pendingFocus.current = undefined;
    const el = target === null ? null : recentLinks.current.get(target);
    if (el) el.focus();
    else inputRef.current?.focus();
  }, [recent]);
  const removeRecent = (entry: string) => {
    const index = recent.indexOf(entry);
    removeRecentSearch(entry);
    const next = recent.filter((e) => e !== entry);
    // Focus the entry that took its place (the next one), else the previous one; the field when none is left.
    pendingFocus.current = next.length === 0 ? null : next[Math.min(Math.max(index, 0), next.length - 1)];
    setRecent(next);
  };
  const clearRecent = () => {
    clearRecentSearches();
    pendingFocus.current = null;
    setRecent([]);
  };

  // ---- Counts: once per non-empty q (not per tab); failures are silent. ----
  const counts = useAsync(() => (q ? api.getSearchCounts(q) : Promise.resolve(null)), [api, q]);
  const countsData = !counts.loading && !counts.error && q && isValidSearchCounts(counts.data) ? counts.data : null;

  // ---- The current tab's list. ----
  const needsList = type === "tags" || !!q;
  const listKey = `${type}\n${q}\n${type === "tags" ? sort : ""}`;
  const list = useAsync<ListData | null>(async () => {
    if (!needsList) return null;
    switch (type) {
      case "games": {
        let res;
        try {
          res = await api.listGames({ q, sort: "relevance", page, perPage: SEARCH_GAMES_PER_PAGE });
        } catch (e) {
          // An older server rejects sort=relevance with 400: retry once without it (newest first).
          if (!isApiError(e) || e.status !== 400) throw e;
          res = await api.listGames({ q, page, perPage: SEARCH_GAMES_PER_PAGE });
        }
        const items = asItems(res?.items) as GameSummary[];
        return { type, key: listKey, items, total: asTotal(res?.total), perPage: asPerPage(res?.perPage, SEARCH_GAMES_PER_PAGE) };
      }
      case "people": {
        const res = await api.searchPeople({ q, page, perPage: PEOPLE_PER_PAGE });
        const items = asItems(res?.items).filter(isValidPersonResult);
        return { type, key: listKey, items, total: asTotal(res?.total), perPage: asPerPage(res?.perPage, PEOPLE_PER_PAGE) };
      }
      case "collections": {
        const res = await api.searchCollections({ q, page, perPage: SEARCH_COLLECTIONS_PER_PAGE });
        const items = asItems(res?.items).filter((c): c is CollectionSummary => !!c && typeof c === "object" && typeof (c as CollectionSummary).id === "string");
        return { type, key: listKey, items, total: asTotal(res?.total), perPage: asPerPage(res?.perPage, SEARCH_COLLECTIONS_PER_PAGE) };
      }
      case "tags": {
        const res = await api.searchTags({ q: q || undefined, sort: sort === "name" ? "name" : undefined, page, perPage: TAGS_PER_PAGE });
        const items = asItems(res?.items).filter(isValidTagCount);
        return { type, key: listKey, items, total: asTotal(res?.total), perPage: asPerPage(res?.perPage, TAGS_PER_PAGE) };
      }
    }
  }, [api, type, q, type === "tags" ? sort : null, page, type === "people" ? token : null]);

  // Data for this tab and query (possibly the previous page while the next one loads).
  const shown = list.data && list.data.key === listKey && !list.error ? list.data : null;
  const ready = !!shown && !list.loading;

  // ---- People: seed the follow store from the page (the CreatorsPage rule). ----
  const seed = follows?.seed;
  const peek = follows?.peek;
  const people = useMemo(() => (shown?.type === "people" ? shown.items : null), [shown]);
  const seededItems = useRef<PersonResult[] | null>(null);
  useEffect(() => {
    if (!seed || !peek || !people) return;
    const fresh = seededItems.current !== people;
    seededItems.current = people;
    for (const p of people) {
      const followers = typeof p.followers === "number" ? p.followers : undefined;
      if (fresh || peek(p.user.username) === undefined) seed(p.user.username, { following: p.isFollowing === true, followers });
    }
  }, [people, seed, peek]);

  // ---- Popular tags (start state and the Games no-results state), loaded only when needed. ----
  const noResults = ready && shown.total === 0 && shown.items.length === 0 && page === 1;
  const needTags = (!q && type !== "tags") || (!!q && type === "games" && noResults);
  const tagsCache = useRef<TagCount[] | null>(null);
  const popular = useAsync(async () => {
    if (tagsCache.current || !needTags) return tagsCache.current;
    const res = await api.listTags();
    tagsCache.current = asItems(res).filter(isValidTagCount);
    return tagsCache.current;
  }, [api, needTags]);
  const popularTags = !popular.error && popular.data ? popular.data : [];

  // ---- Tabs: scroll the active one into view on narrow layouts. ----
  const activeTab = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (!isNarrow()) return;
    const el = activeTab.current;
    if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [type]);

  const summaryRef = useRef<HTMLHeadingElement>(null);
  const onPage = (p: number) => {
    const next = new URLSearchParams(params);
    if (p === 1) next.delete("page");
    else next.set("page", String(p));
    setParams(next);
    const h = summaryRef.current ?? document.getElementById("pf-search-summary");
    if (h) {
      h.focus({ preventScroll: true });
      if (typeof h.scrollIntoView === "function") h.scrollIntoView({ block: "start" });
    }
  };

  const startState = !q && type !== "tags";
  const summary: ReactNode =
    shown && shown.items.length > 0 ? (
      q ? (
        summaryText(type, shown.total, q)
      ) : (
        <>
          All tags <span className="pf-muted pf-section-title__count">{shown.total.toLocaleString("en-US")}</span>
        </>
      )
    ) : null;

  let status = "";
  if (needsList && list.loading) status = `Searching${ELLIPSIS}`;
  else if (q && ready && !list.error) status = shown.items.length > 0 ? summaryText(type, shown.total, q) : page === 1 && shown.total === 0 ? noResultsTitle(type, q) : "";

  return (
    <div className="pf-container pf-page pf-search-page">
      <PageHeader title="Search">
        <form className="pf-search-page__form" role="search" aria-label="Search the arcade" onSubmit={submit}>
          <label htmlFor="pf-search-page-input" className="pf-sr-only">
            Search games, people, collections and tags
          </label>
          <input
            ref={inputRef}
            id="pf-search-page-input"
            type="search"
            maxLength={SEARCH_Q_MAX}
            autoComplete="off"
            enterKeyHint="search"
            placeholder={`Search games, people, collections and tags${ELLIPSIS}`}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <button type="submit" className="pf-btn pf-btn--primary">
            Search
          </button>
        </form>
        {!q && <p className="pf-muted">Type a game title, a creator&apos;s name, a collection or a tag.</p>}
        <nav className="pf-tabs pf-search__tabs" aria-label="Result types">
          {SEARCH_TYPES.map((t) => {
            const active = t === type;
            return (
              <Link
                key={t}
                ref={active ? activeTab : undefined}
                to={searchPath({ q, type: t })}
                className={`pf-tab${active ? " is-active" : ""}`}
                aria-current={active ? "page" : undefined}
              >
                {SEARCH_TYPE_LABELS[t]}
                {countsData && (
                  <>
                    {" "}
                    <span className="pf-tab__count">{searchCountLabel(countsData[t])}</span>
                  </>
                )}
              </Link>
            );
          })}
        </nav>
      </PageHeader>

      <section className="pf-search__results" aria-labelledby={startState ? undefined : summary ? "pf-search-summary" : undefined}>
        {startState ? (
          <StartState
            recent={recent}
            type={type}
            linkRefs={recentLinks.current}
            onRemove={removeRecent}
            onClear={clearRecent}
            tags={popular.loading ? [] : popularTags}
          />
        ) : list.error ? (
          <ErrorState error={list.error} onRetry={list.reload} headingLevel={2} />
        ) : (
          <>
            {summary && (
              <h2 id="pf-search-summary" ref={summaryRef} tabIndex={-1} className="pf-section-title">
                {summary}
              </h2>
            )}
            {summary && type === "tags" && (
              <ToggleGroup
                className="pf-search__sort"
                label="Sort tags"
                items={TAG_SORT_ITEMS}
                value={sort}
                onChange={(s) => {
                  const next = new URLSearchParams(params);
                  if (s === "name") next.set("sort", "name");
                  else next.delete("sort");
                  next.delete("page");
                  setParams(next);
                }}
              />
            )}
            {!ready ? (
              <ListSkeleton type={type} />
            ) : shown.items.length === 0 && page === 1 && shown.total > 0 ? (
              <ErrorState error={UNREADABLE} onRetry={list.reload} headingLevel={2} />
            ) : shown.items.length === 0 && page === 1 ? (
              q ? (
                <NoResults type={type} q={q} counts={countsData} tags={popularTags} />
              ) : (
                <EmptyState icon="#" title="No tags yet" headingLevel={2}>
                  Tags appear when creators publish games with them.
                </EmptyState>
              )
            ) : shown.items.length === 0 ? (
              <EmptyState
                title="No more results."
                headingLevel={2}
                action={<Link to={searchPath({ q, type, sort })}>Back to the first page</Link>}
              />
            ) : (
              <ResultList data={shown} q={q} />
            )}
            {shown && (
              <Pagination page={page} total={shown.total} perPage={shown.perPage} onPage={onPage} />
            )}
          </>
        )}
      </section>

      <p className="pf-sr-only" role="status">
        {status}
      </p>
    </div>
  );
}

/** The loaded list of the current tab. */
function ResultList({ data, q }: { data: ListData; q: string }) {
  switch (data.type) {
    case "games":
      return (
        <>
          <GameGrid games={data.items} />
          {data.total > 0 && (
            <p className="pf-search__more">
              <Link to={browsePath({ q })}>{`Sort and filter these games in Browse ${ARROW}`}</Link>
            </p>
          )}
        </>
      );
    case "people":
      return (
        <ul className="pf-person-list">
          {data.items.map((p) => (
            <li key={p.user.id || p.user.username}>
              <PersonRow person={p} />
            </li>
          ))}
        </ul>
      );
    case "collections":
      return <CollectionGrid collections={data.items} />;
    case "tags":
      return (
        <ul className="pf-tag-grid">
          {data.items.map((t) => (
            <li key={t.tag}>
              <Link className="pf-tag-tile" to={browsePath({ tag: t.tag })}>
                <span className="pf-tag-tile__name">#{t.tag}</span>{" "}
                <span className="pf-tag-tile__count pf-muted pf-small">{tagCountText(t.count)}</span>
              </Link>
            </li>
          ))}
        </ul>
      );
  }
}

/** Placeholders while the current tab's list loads. */
function ListSkeleton({ type }: { type: SearchType }) {
  switch (type) {
    case "games":
      return <GameGrid loading />;
    case "people":
      return (
        <ul className="pf-person-list" aria-hidden="true">
          {Array.from({ length: 6 }, (_, i) => (
            <li key={i}>
              <PersonRowSkeleton />
            </li>
          ))}
        </ul>
      );
    case "collections":
      return <CollectionGrid loading skeletons={6} />;
    case "tags":
      return (
        <ul className="pf-tag-grid" aria-hidden="true">
          {Array.from({ length: 12 }, (_, i) => (
            <li key={i}>
              <Skeleton className="pf-tag-tile pf-tag-tile--skeleton" width="100%" height={56} radius={12} />
            </li>
          ))}
        </ul>
      );
  }
}

/** Spec 0.10: nothing matched `q` on this tab. Points at the other tabs that have results, when the counts say so. */
function NoResults({ type, q, counts, tags }: { type: SearchType; q: string; counts: Record<SearchType, number> | null; tags: TagCount[] }) {
  const others = counts ? SEARCH_TYPES.filter((t) => t !== type && counts[t] > 0) : [];
  const fallback =
    type === "people" ? (
      <Link className="pf-btn" to="/creators">
        Explore creators
      </Link>
    ) : type === "tags" ? (
      <Link className="pf-btn" to={TAGS_INDEX_PATH}>
        See all tags
      </Link>
    ) : (
      <Link className="pf-btn" to="/browse">
        Browse all games
      </Link>
    );
  const actions =
    counts && others.length > 0
      ? others.map((t) => (
          <Link key={t} className="pf-btn" to={searchPath({ q, type: t })}>
            {`See ${searchCountLabel(counts[t])} ${resultNoun(t, counts[t])}`}
          </Link>
        ))
      : fallback;
  const chips = type === "games" ? tags.slice(0, NO_RESULTS_TAGS) : [];
  return (
    <>
      <EmptyState icon={MAGNIFIER} title={noResultsTitle(type, q)} headingLevel={2} action={actions}>
        Check the spelling or try a shorter word.
      </EmptyState>
      {chips.length > 0 && (
        <div className="pf-search__popular pf-center">
          <p className="pf-muted">Try a popular tag</p>
          <div className="pf-chips">
            {chips.map((t) => (
              <TagChip key={t.tag} tag={t.tag} to={browsePath({ tag: t.tag })} />
            ))}
          </div>
        </div>
      )}
    </>
  );
}

/** Spec 0.8: an empty query on the Games, People or Collections tab: recent searches and popular tags. */
function StartState({
  recent,
  type,
  linkRefs,
  onRemove,
  onClear,
  tags,
}: {
  recent: string[];
  type: SearchType;
  linkRefs: Map<string, HTMLAnchorElement>;
  onRemove: (entry: string) => void;
  onClear: () => void;
  tags: TagCount[];
}) {
  const popular = tags.slice(0, HOME_TAGS_MAX);
  return (
    <>
      {recent.length > 0 && (
        <div className="pf-search__section">
          <div className="pf-shelf__head">
            <h2 id="pf-search-recent-title" className="pf-section-title">
              Recent searches
            </h2>
            <button type="button" className="pf-btn pf-btn--ghost pf-btn--sm" onClick={onClear}>
              Clear
            </button>
          </div>
          <ul className="pf-search__recent" aria-labelledby="pf-search-recent-title">
            {recent.map((entry) => (
              <li key={entry}>
                <Link
                  ref={(el) => {
                    if (el) linkRefs.set(entry, el);
                    else linkRefs.delete(entry);
                  }}
                  to={searchPath({ q: entry, type })}
                >
                  {entry}
                </Link>
                <button type="button" className="pf-iconbtn" aria-label={`Remove ${entry} from recent searches`} onClick={() => onRemove(entry)}>
                  {CROSS}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {popular.length > 0 && (
        <div className="pf-search__section">
          <h2 className="pf-section-title">Popular tags</h2>
          <div className="pf-chips">
            {popular.map((t) => (
              <TagChip key={t.tag} tag={t.tag} to={browsePath({ tag: t.tag })} />
            ))}
          </div>
          <p className="pf-search__more">
            <Link to={TAGS_INDEX_PATH}>{`All tags ${ARROW}`}</Link>
          </p>
        </div>
      )}
    </>
  );
}
