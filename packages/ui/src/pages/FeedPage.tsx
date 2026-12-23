import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { FeedItem as FeedItemData, FeedItemKind, SuggestedCreator } from "../api/types";
import { useApi } from "../context/config";
import { useAuth } from "../context/auth";
import { profilePath } from "../profile";
import { Avatar, EmptyState, ErrorState, LoadError, Skeleton, Spinner } from "../components/common";
import { FeedItem, FeedItemSkeleton, isKnownFeedItem } from "../components/FeedItem";
import { FollowButton } from "../components/Follow";
import { PageHeader } from "../components/PageHeader";
import { TabPanel, tabPanelId, Tabs, type TabItem } from "../components/Tabs";
import { errorMessage, formatCount, useAsync, useDocumentTitle } from "../util";

/** Non-ASCII glyphs, kept out of the source as literals (F059: this file is ASCII-only). */
const RARR = String.fromCodePoint(0x2192);
const MIDDOT = String.fromCodePoint(0xb7);
const PENCIL = String.fromCodePoint(0x270e);
const GAMEPAD = String.fromCodePoint(0x1f3ae);
const BOOKS = String.fromCodePoint(0x1f4da);
const CAMERA = String.fromCodePoint(0x1f4f7);
const NEWSPAPER = String.fromCodePoint(0x1f4f0);

/** localStorage key remembering the last selected feed tab. */
export const FEED_TAB_KEY = "webgame.feed.tab";

export type FeedTab = "all" | "posts" | "games" | "collections" | "screenshots";

const TABS: TabItem<FeedTab>[] = [
  { value: "all", label: "Everything" },
  { value: "posts", label: "Posts" },
  { value: "games", label: "New games" },
  { value: "collections", label: "Collections" },
  { value: "screenshots", label: "Screenshots" },
];
const TABS_ID = "pf-feed-tabs";

const TAB_KINDS: Record<FeedTab, FeedItemKind[] | undefined> = {
  all: undefined,
  posts: ["postCreated"],
  games: ["gamePublished", "gameUpdated"],
  collections: ["collectionUpdated"],
  screenshots: ["screenshotPosted"],
};

function readTab(): FeedTab {
  try {
    const v = localStorage.getItem(FEED_TAB_KEY);
    if (v === "all" || v === "posts" || v === "games" || v === "collections" || v === "screenshots") return v;
  } catch {
    /* storage unavailable */
  }
  return "all";
}

function writeTab(t: FeedTab) {
  try {
    localStorage.setItem(FEED_TAB_KEY, t);
  } catch {
    /* storage unavailable */
  }
}

type FeedState = {
  items: FeedItemData[];
  nextCursor: string | null;
  loading: boolean;
  error: unknown;
  loadingMore: boolean;
  moreError: unknown;
  /** F015: ids of items whose last screenshot was deleted locally. They render nothing and don't count (review 9, L3). */
  emptied: string[];
};

const INITIAL: FeedState = { items: [], nextCursor: null, loading: true, error: null, loadingMore: false, moreError: null, emptied: [] };

function appendUnique(prev: FeedItemData[], next: FeedItemData[]): FeedItemData[] {
  const seen = new Set(prev.map((i) => i.id));
  return [...prev, ...next.filter((i) => isKnownFeedItem(i) && !seen.has(i.id))];
}

/** Review 11 M2: extra pages fetched automatically per load while every item of a page is unknown or filtered out. */
export const FEED_MAX_SKIP_FETCHES = 5;

type FeedApi = ReturnType<typeof useApi>;

/**
 * One load (the first page or "Load more"): fetches the page at `cursor` and, while a page added nothing renderable
 * (all items unknown, filtered out or already loaded) and the server says more pages exist, the next page too, at
 * most {@link FEED_MAX_SKIP_FETCHES} extra times. Returns the new renderable items and the cursor to continue from.
 */
async function loadFeedPages(
  api: FeedApi,
  kinds: FeedItemKind[] | undefined,
  cursor: string | undefined,
  prev: FeedItemData[],
  signal: AbortSignal,
): Promise<{ items: FeedItemData[]; nextCursor: string | null }> {
  const seen = new Set(prev.map((i) => i.id));
  const items: FeedItemData[] = [];
  let next: string | null = null;
  let at = cursor;
  for (let extra = 0; ; extra++) {
    const p = await api.getFeed(at === undefined ? { kinds } : { cursor: at, kinds }, signal);
    const fresh = (Array.isArray(p?.items) ? p.items : []).filter((i) => isKnownFeedItem(i) && !seen.has(i.id));
    for (const i of fresh) seen.add(i.id);
    items.push(...fresh);
    next = p?.nextCursor ?? null;
    if (fresh.length > 0 || !next || next === at || extra >= FEED_MAX_SKIP_FETCHES || signal.aborted) break;
    at = next;
  }
  return { items, nextCursor: next };
}

function SuggestedCreators({ onFollowed }: { onFollowed: () => void }) {
  const api = useApi();
  const { data, loading, error, reload } = useAsync(() => api.getFeedSuggestions(), [api]);
  if (error) return <LoadError message="Couldn't load suggestions." onRetry={reload} />;
  // F035: the directory link shows once loaded, even when there is nothing to suggest.
  const more = (
    <p className="pf-suggest__more pf-small">
      <Link to="/creators">Explore all creators {RARR}</Link>
    </p>
  );
  if (!loading && (!data || data.length === 0)) return <div className="pf-suggest pf-suggest--empty">{more}</div>;
  return (
    <section className="pf-panel pf-suggest" aria-labelledby="pf-suggest-title">
      <h2 id="pf-suggest-title" className="pf-panel__title">
        Suggested creators
      </h2>
      <ul className="pf-suggest__list">
        {loading || !data
          ? Array.from({ length: 3 }, (_, i) => (
              <li key={i} className="pf-suggest__item" aria-hidden="true">
                <Skeleton width={44} height={44} radius={22} />
                <span className="pf-suggest__info">
                  <Skeleton width={120} height={14} />
                  <Skeleton width={160} height={12} />
                </span>
              </li>
            ))
          : data.slice(0, 6).map((s: SuggestedCreator) => (
              <li key={s.user.id} className="pf-suggest__item">
                <Link to={`/u/${encodeURIComponent(s.user.username)}`} className="pf-suggest__user">
                  <Avatar user={s.user} size={44} />
                  <span className="pf-suggest__info">
                    <strong>{s.user.displayName || s.user.username}</strong>
                    <span className="pf-small pf-muted">
                      {formatCount(s.games)} {s.games === 1 ? "game" : "games"} {MIDDOT}{" "}
                      {s.reason === "favorited" ? "You favorited their games" : "Popular creator"}
                    </span>
                  </span>
                </Link>
                <FollowButton
                  username={s.user.username}
                  userId={s.user.id}
                  displayName={s.user.displayName}
                  isFollowing={false}
                  variant="compact"
                  onChange={(r) => r.following && onFollowed()}
                />
              </li>
            ))}
      </ul>
      {!loading && data ? more : null}
    </section>
  );
}

/** The signed-in user's activity feed (F002): people they follow, updates to games they favorited, and (F059) tags they follow. */
export function FeedPage() {
  const api = useApi();
  const { user: me } = useAuth();
  useDocumentTitle("Feed");
  const [tab, setTab] = useState<FeedTab>(readTab);
  const [state, setState] = useState<FeedState>(INITIAL);
  const [reloadKey, setReloadKey] = useState(0);
  const [followedSome, setFollowedSome] = useState(false);
  const moreAbort = useRef<AbortController | null>(null);
  /** G14 (F059 section 0.12): presses while a Load more runs are ignored (the button stays enabled and focused). */
  const loadingMoreRef = useRef(false);

  useEffect(() => {
    const ctrl = new AbortController();
    moreAbort.current?.abort();
    loadingMoreRef.current = false;
    setState(INITIAL);
    loadFeedPages(api, TAB_KINDS[tab], undefined, [], ctrl.signal).then(
      (p) => {
        if (ctrl.signal.aborted) return;
        setState({ ...INITIAL, loading: false, items: p.items, nextCursor: p.nextCursor });
      },
      (e) => {
        if (ctrl.signal.aborted) return;
        setState({ ...INITIAL, loading: false, error: e });
      },
    );
    return () => ctrl.abort();
  }, [api, tab, reloadKey]);

  useEffect(() => () => moreAbort.current?.abort(), []);

  const loadMore = useCallback(() => {
    const cursor = state.nextCursor;
    if (!cursor || state.loadingMore || loadingMoreRef.current) return;
    const ctrl = new AbortController();
    moreAbort.current?.abort();
    moreAbort.current = ctrl;
    loadingMoreRef.current = true;
    setState((s) => ({ ...s, loadingMore: true, moreError: null }));
    loadFeedPages(api, TAB_KINDS[tab], cursor, state.items, ctrl.signal)
      .then(
        (p) => {
          if (ctrl.signal.aborted) return;
          setState((s) => ({ ...s, loadingMore: false, items: appendUnique(s.items, p.items), nextCursor: p.nextCursor }));
        },
        (e) => {
          if (ctrl.signal.aborted) return;
          setState((s) => ({ ...s, loadingMore: false, moreError: e }));
        },
      )
      .finally(() => {
        if (moreAbort.current === ctrl) loadingMoreRef.current = false;
      });
  }, [api, tab, state.nextCursor, state.loadingMore, state.items]);

  const selectTab = (t: FeedTab) => {
    if (t === tab) return;
    setTab(t);
    writeTab(t);
  };

  const refresh = () => {
    setFollowedSome(false);
    setReloadKey((k) => k + 1);
  };

  // Locally emptied items don't count. The feed is only "empty" when there truly are no more pages: when nothing is
  // visible but the server has more (every loaded item was emptied, or review 11 M2: the automatic skip over pages
  // of unknown or filtered-out items hit its cap), the list stays with "Load more".
  const visible = state.emptied.length ? state.items.filter((i) => !state.emptied.includes(i.id)) : state.items;
  const empty = !state.loading && !state.error && visible.length === 0 && !state.nextCursor;
  const markEmptied = (id: string) => setState((s) => (s.emptied.includes(id) ? s : { ...s, emptied: [...s.emptied, id] }));

  const listRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  /**
   * F015 section 0.12: focus after a feed item disappeared (its last screenshot was deleted): the first link of the next
   * item still on screen, else "Load more", else the tab panel. Runs when the lightbox closes, on the updated DOM.
   */
  const focusAfter = (id: string): HTMLElement | null => {
    const list = listRef.current;
    if (list) {
      const ids = state.items.map((i) => i.id);
      const articles = Array.from(list.querySelectorAll<HTMLElement>("article[data-feed-id]"));
      for (const next of ids.slice(ids.indexOf(id) + 1)) {
        const el = articles.find((a) => a.getAttribute("data-feed-id") === next);
        const link = el?.querySelector<HTMLElement>("a[href]:not([tabindex='-1'])");
        if (link) return link;
      }
    }
    if (moreRef.current?.isConnected) return moreRef.current;
    return document.getElementById(tabPanelId(TABS_ID));
  };

  // F030 section 0.16: on the Posts tab, above the list and above the empty state.
  const composeLink = me ? (
    <p className="pf-feed__compose">
      <Link to={profilePath(me.username, "posts")}>
        <span aria-hidden="true">{PENCIL}</span> Write a post
      </Link>
    </p>
  ) : null;

  return (
    <div className="pf-container pf-page pf-feed">
      <PageHeader
        title="Feed"
        description="Posts, new games, collections and screenshots from people and tags you follow."
        actions={<Tabs id={TABS_ID} label="Feed filter" items={TABS} value={tab} onChange={selectTab} />}
      />

      <TabPanel id={TABS_ID} value={tab}>
      {state.loading ? (
        <div className="pf-feed__list" aria-busy="true">
          <span className="pf-sr-only" role="status">
            Loading feed
          </span>
          {Array.from({ length: 5 }, (_, i) => (
            <FeedItemSkeleton key={i} />
          ))}
        </div>
      ) : state.error ? (
        <ErrorState error={state.error} onRetry={refresh} />
      ) : empty ? (
        tab === "posts" ? (
          <>
            {composeLink}
            <EmptyState icon={PENCIL} title="No posts yet">
              Posts from people and tags you follow appear here.
            </EmptyState>
            <SuggestedCreators onFollowed={() => setFollowedSome(true)} />
          </>
        ) : tab === "games" ? (
          <EmptyState icon={GAMEPAD} title="No new games from people or tags you follow yet" />
        ) : tab === "collections" ? (
          <>
            <EmptyState icon={BOOKS} title="No collection updates yet">
              Follow players who curate collections to see their picks here.
            </EmptyState>
            <SuggestedCreators onFollowed={() => setFollowedSome(true)} />
          </>
        ) : tab === "screenshots" ? (
          <>
            <EmptyState icon={CAMERA} title="No screenshots yet">
              Screenshots posted by people you follow appear here.
            </EmptyState>
            <SuggestedCreators onFollowed={() => setFollowedSome(true)} />
          </>
        ) : (
          <>
            <EmptyState
              icon={NEWSPAPER}
              title="Your feed is empty"
              action={
                followedSome && (
                  <button type="button" className="pf-btn pf-btn--primary" onClick={refresh}>
                    Refresh feed
                  </button>
                )
              }
            >
              Follow creators or tags to see their new games, posts and high scores here.
            </EmptyState>
            <SuggestedCreators onFollowed={() => setFollowedSome(true)} />
          </>
        )
      ) : (
        <>
          {tab === "posts" && composeLink}
          <div className="pf-feed__list" ref={listRef}>
            {visible.map((item) => (
              <FeedItem key={item.id} item={item} onEmptied={() => focusAfter(item.id)} onRemoved={() => markEmptied(item.id)} />
            ))}
          </div>
          {visible.length === 0 && state.items.length === 0 && state.nextCursor && (
            <p className="pf-muted pf-feed__skipped">Nothing to show here yet. Load more to see older activity.</p>
          )}
          {state.moreError != null && <LoadError message={`Couldn't load more: ${errorMessage(state.moreError)}`} onRetry={loadMore} />}
          {state.nextCursor && (
            <div className="pf-feed__more">
              <button
                type="button"
                className="pf-btn"
                onClick={loadMore}
                aria-disabled={state.loadingMore || undefined}
                aria-busy={state.loadingMore || undefined}
                ref={moreRef}
              >
                {state.loadingMore ? <Spinner size={14} decorative /> : null} Load more
              </button>
            </div>
          )}
        </>
      )}
      </TabPanel>
    </div>
  );
}
