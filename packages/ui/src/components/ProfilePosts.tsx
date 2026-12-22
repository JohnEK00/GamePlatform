import { useCallback, useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from "react";
import { Link } from "react-router-dom";
import { isApiError } from "../api/client";
import type { Post } from "../api/types";
import { useApi } from "../context/config";
import { useAuth } from "../context/auth";
import { isValidPost, POSTS_PER_PAGE } from "../posts";
import { profilePath } from "../profile";
import { errorMessage } from "../util";
import { applyLoadMoreFocus, EmptyState, LoadError, loadMoreHasFocus, LoadMoreStatus, Spinner, type LoadMoreFocus } from "./common";
import { PostCard, PostCardSkeleton } from "./PostCard";
import { pagesForOffset } from "./ScreenshotGallery";

/** What `ProfilePosts` exposes through its `ref`. */
export type ProfilePostsHandle = {
  /** Shows a just-created post at the top (no refetch). */
  prepend: (post: Post) => void;
};

export type ProfilePostsProps = {
  username: string;
  isMe: boolean;
  /**
   * The Overview shelf: at most `preview` posts (one request with `perPage = preview`), its own "Posts" heading, no
   * "Load more", and "See all {total} posts →" when there are more. Without it: the Posts section list (the section
   * renders the heading and the composer), 20 per page with "Load more".
   */
  preview?: number;
  /** Called after a post was deleted here (the profile shell passes its `reload`, so the counts update). */
  onChanged?: () => void;
  /** Where focus goes when a delete leaves no card (the section's composer textarea, else its heading). */
  focusFallback?: () => HTMLElement | null | undefined;
  /** F045: UserProfileResponse.pinnedPost. undefined = the server has no pins (no pinned slot, no Pin buttons); null = none pinned. */
  pinned?: Post | null;
  /** F045: show Pin to profile / Unpin on the viewer's own posts (your own profile's Posts section only). */
  pinControls?: boolean;
  ref?: Ref<ProfilePostsHandle>;
};

/** Where focus goes after the next render (F030 delete, F045 pin and unpin). */
type PendingFocus = { kind: "index"; index: number } | { kind: "pinned" } | { kind: "unpinned"; id: string };

type State = {
  items: Post[];
  total: number;
  loading: boolean;
  error: unknown;
  /** The first page has loaded at least once (other profiles stay hidden until then). */
  loaded: boolean;
  /** A local delete emptied a list that had items (keeps the shelf heading as the focus target). */
  emptiedLocally: boolean;
  /** The last "Load more" brought nothing new (the list shrank on the server). */
  noMore: boolean;
};

const INITIAL: State = { items: [], total: 0, loading: true, error: null, loaded: false, emptiedLocally: false, noMore: false };

const NO_MORE_TEXT = "No more posts.";

/**
 * F030 profile posts, newest first: the Posts section list or the Overview shelf. Your own profile always shows it
 * (skeletons, empty state, error with Retry); other profiles show the shelf only once there is something to show.
 * A 404 (older server) hides it everywhere. Offset paging (`pagesForOffset`), so a local delete never skips a post.
 */
export function ProfilePosts({ username, isMe, preview, onChanged, focusFallback, pinned, pinControls = false, ref }: ProfilePostsProps) {
  const previewSize = typeof preview === "number" && preview > 0 ? Math.floor(preview) : 0;
  const perPage = previewSize || POSTS_PER_PAGE;
  const api = useApi();
  const { user, loading: authLoading } = useAuth();
  const titleId = useId();
  const [st, setSt] = useState<State>(INITIAL);
  const gen = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  /** The card to focus after a delete (its display index), a pin or an unpin; the focus effect below consumes it. */
  const pendingFocus = useRef<PendingFocus | null>(null);
  /**
   * F045: the last pin or unpin result made here, until the `pinned` prop changes identity (the profile shell reloaded;
   * the F029 `saved.base` pattern). `post` null = nothing pinned.
   */
  const [saved, setSaved] = useState<{ base: Post | null | undefined; post: Post | null } | null>(null);
  const shown: Post | null =
    pinned === undefined ? null : saved && saved.base === pinned ? saved.post : pinned && isValidPost(pinned) ? pinned : null;
  // The ids in display order (the pinned post first), read by the delete and load-more focus rules.
  const displayIdsRef = useRef<string[]>([]);
  const shownIdRef = useRef<string | null>(null);
  shownIdRef.current = shown ? shown.id : null;
  /** Where focus goes after a "Load more" (review 14, L1); the effect below consumes it. */
  const moreFocus = useRef<LoadMoreFocus | null>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const viewer = user?.id ?? null;

  /** `offset` 0 reloads from page 1; otherwise loads the rows from `offset` on. */
  const load = useCallback(
    (offset: number, total = 0) => {
      const g = offset === 0 ? ++gen.current : gen.current;
      const more = offset > 0;
      // A Retry unmounts with the error text: hand its focus to the Load more button that replaces it.
      if (more && retryRef.current && document.activeElement === retryRef.current) moreFocus.current = { kind: "more" };
      setSt((s) => (offset === 0 ? { ...INITIAL } : { ...s, loading: true, error: null, noMore: false }));
      const pages = offset === 0 ? [1] : pagesForOffset(offset, total, perPage);
      Promise.all(pages.map((page) => api.listUserPosts(username, { page, perPage }))).then(
        (rs) => {
          if (g !== gen.current) return;
          const hadFocus = more && loadMoreHasFocus(moreRef.current);
          setSt((s) => {
            const merged = offset === 0 ? [] : [...s.items];
            const before = merged.length;
            const seen = new Set(merged.map((x) => x.id));
            for (const r of rs)
              for (const x of Array.isArray(r?.items) ? r.items : [])
                if (isValidPost(x) && !seen.has(x.id)) {
                  seen.add(x.id);
                  merged.push(x);
                }
            // Nothing new came back: stop offering more, so the button can't loop.
            const noMore = more && merged.length === before;
            const t = Number(rs[rs.length - 1]?.total);
            const total = noMore ? merged.length : Number.isFinite(t) ? Math.max(t, merged.length) : merged.length;
            // If the focused Load more button goes away, focus the first new card (else the last one).
            if (hadFocus) moreFocus.current = { kind: "item", index: before };
            return { items: merged, total, loading: false, error: null, loaded: true, emptiedLocally: offset === 0 ? false : s.emptiedLocally, noMore };
          });
        },
        (e: unknown) => {
          if (g !== gen.current) return;
          // The Load more button is replaced by the error and its Retry: move a keyboard user's focus there.
          if (more && loadMoreHasFocus(moreRef.current)) moreFocus.current = { kind: "retry" };
          setSt((s) => ({ ...s, loading: false, error: e }));
        },
      );
    },
    [api, username, perPage],
  );

  // (Re)load from page 1 on user or viewer change (canDelete depends on the session); wait for the session first.
  useEffect(() => {
    if (authLoading) return;
    load(0);
  }, [load, viewer, authLoading]);

  useImperativeHandle(
    ref,
    () => ({
      prepend: (post: Post) => {
        if (!isValidPost(post)) return;
        setSt((s) => {
          if (s.items.some((x) => x.id === post.id)) return s;
          return { ...s, items: [post, ...s.items], total: s.total + 1, emptiedLocally: false };
        });
      },
    }),
    [],
  );

  const onDeleted = (post: Post) => {
    // The display index (the pinned card counts as 0).
    const displayIndex = displayIdsRef.current.indexOf(post.id);
    const wasShown = shown !== null && shown.id === post.id;
    if (wasShown) setSaved({ base: pinned, post: null });
    setSt((cur) => {
      const index = cur.items.findIndex((x) => x.id === post.id);
      if (index < 0 && !wasShown) return cur;
      if (displayIndex >= 0) pendingFocus.current = { kind: "index", index: displayIndex };
      const items = cur.items.filter((x) => x.id !== post.id);
      const total = index < 0 ? cur.total : Math.max(items.length, cur.total - 1);
      return { ...cur, items, total, emptiedLocally: cur.emptiedLocally || items.length === 0 };
    });
    onChanged?.();
  };

  /** F045 section 0.7: a pin or unpin made on one of the cards. */
  const onPinChange = (post: Post, on: boolean) => {
    if (on) {
      setSaved({ base: pinned, post: isValidPost(post) ? post : null });
      pendingFocus.current = { kind: "pinned" };
    } else {
      setSaved({ base: pinned, post: null });
      pendingFocus.current = { kind: "unpinned", id: post.id };
    }
    onChanged?.();
  };

  // § 0.14: after a delete, the card now at that index, else the previous one, else the fallback, else the heading.
  // F045: after a pin, the pinned (first) card; after an unpin, that post's card in the list, else the first card.
  useEffect(() => {
    const f = pendingFocus.current;
    if (f === null) return;
    pendingFocus.current = null;
    const cards = listRef.current?.querySelectorAll<HTMLElement>("article.pf-post");
    if (cards && cards.length) {
      if (f.kind === "index") cards[Math.min(f.index, cards.length - 1)].focus();
      else if (f.kind === "pinned") cards[0].focus();
      else (Array.from(cards).find((c) => c.getAttribute("data-post-id") === f.id) ?? cards[0]).focus();
      return;
    }
    const target = focusFallback?.() ?? headingRef.current;
    target?.focus();
  }, [st.items, saved, focusFallback]);

  // After a "Load more" or a Retry (see LoadMoreFocus).
  useEffect(() => {
    const f = moreFocus.current;
    if (!f) return;
    moreFocus.current = null;
    let target = f;
    if (f.kind === "item") {
      // The index is into the raw items; the cards show the pinned post first and skip its copy in the list.
      const shownId = shownIdRef.current;
      let item = st.items[f.index];
      if (item && item.id === shownId) item = st.items[f.index + 1];
      const at = item ? displayIdsRef.current.indexOf(item.id) : -1;
      if (at >= 0) target = { kind: "item", index: at };
    }
    applyLoadMoreFocus(target, {
      retry: retryRef.current,
      more: moreRef.current,
      items: listRef.current?.querySelectorAll<HTMLElement>("article.pf-post"),
      fallback: focusFallback?.() ?? headingRef.current,
    });
  }, [st, focusFallback]);

  const { items, total, loading, error, loaded, emptiedLocally, noMore } = st;
  // An older server (no endpoint) or a user deleted mid-request: hidden everywhere.
  if (error && isApiError(error) && error.status === 404) return null;
  const firstLoading = !loaded && !error;

  // Other profiles: the shelf is omitted while loading, when empty and on an error (a local delete keeps the heading);
  // the section list stays hidden until loaded.
  // F045: a shown pinned post counts as something to show (once the list has loaded).
  if (!isMe && items.length === 0 && !emptiedLocally && (firstLoading || ((previewSize || !error) && !shown))) return null;

  // F045 section 0.7: the pinned post first, then the loaded items without it (the raw items and total are unchanged, so
  // offsets and Load more keep working). The shelf shows the pinned post plus `preview - 1` others.
  const others = shown ? items.filter((x) => x.id !== shown.id) : items;
  const display = shown ? [shown, ...(previewSize ? others.slice(0, previewSize - 1) : others)] : previewSize ? items.slice(0, previewSize) : items;
  displayIdsRef.current = display.map((p) => p.id);
  const withPins = pinControls && pinned !== undefined;
  const pinControlFor = (p: Post) =>
    withPins ? { replaces: shown !== null && shown.id !== p.id, onChange: onPinChange } : undefined;

  const hasMore = !previewSize && items.length < total;
  const seeAll = !!previewSize && total > previewSize;
  const loadMore = () => load(items.length, total);
  const moreStatus = error ? `Couldn't load more: ${errorMessage(error)}` : noMore ? NO_MORE_TEXT : "";

  const list =
    error && items.length === 0 ? (
      <LoadError message="Couldn't load posts." onRetry={() => load(0)} />
    ) : firstLoading ? (
      <div className="pf-posts" aria-busy="true">
        {Array.from({ length: Math.min(3, perPage) }, (_, i) => (
          <PostCardSkeleton key={i} />
        ))}
      </div>
    ) : display.length === 0 ? (
      isMe ? (
        previewSize ? (
          <EmptyState
            icon="✎"
            title="No posts yet"
            action={
              <Link className="pf-btn pf-btn--primary" to={profilePath(username, "posts")}>
                Write a post
              </Link>
            }
          >
            Share an update with your followers.
          </EmptyState>
        ) : (
          <EmptyState icon="✎" title="No posts yet">
            Posts appear here and in your followers' feeds.
          </EmptyState>
        )
      ) : null
    ) : (
      <>
        <div className="pf-posts" ref={listRef}>
          {display.map((p) => (
            <PostCard
              key={p.id}
              post={p}
              onDeleted={onDeleted}
              pinned={shown !== null && p.id === shown.id}
              pinControl={pinControlFor(p)}
            />
          ))}
        </div>
        {/* The section list (it has Load more): always mounted while there are cards, so its text is announced when
            set (review 14, L1). */}
        {!previewSize && <LoadMoreStatus message={moreStatus} onRetry={error ? loadMore : undefined} retryRef={retryRef} />}
        {hasMore && !error && (
          <div className="pf-posts__more">
            <button type="button" className="pf-btn pf-btn--sm" onClick={() => !loading && loadMore()} aria-disabled={loading} aria-busy={loading || undefined} ref={moreRef}>
              {loading ? <Spinner size={12} decorative /> : null} Load more
            </button>
          </div>
        )}
      </>
    );

  if (!previewSize) return <div className="pf-profile-posts">{list}</div>;

  return (
    <section className="pf-shelf pf-profile-posts" aria-labelledby={titleId}>
      <div className="pf-shelf__head">
        <h2 id={titleId} className="pf-section-title" ref={headingRef} tabIndex={-1}>
          Posts
        </h2>
        {seeAll && (
          <Link className="pf-shelf__more" to={profilePath(username, "posts")}>
            See all {total} posts →
          </Link>
        )}
      </div>
      {list}
    </section>
  );
}
