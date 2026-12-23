// F054 section 0.9: "Posts with #tag" on the tag page, between the game grid and the collections.
// Note: this file is kept ASCII-only on purpose.

import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { Post } from "../api/types";
import { useAuth } from "../context/auth";
import { useApi } from "../context/config";
import { isHashtag } from "../hashtags";
import { isValidPost, postWithTagPath } from "../posts";
import { postWithTagLabel, TAG_POSTS_PER_PAGE, tagPostsEmptyText, tagPostsEmptyTextSignedIn, tagPostsTitle } from "../tags";
import { errorMessage } from "../util";
import { applyLoadMoreFocus, cellFocusTarget, cellFocusTargets, loadMoreHasFocus, LoadMoreStatus, Spinner } from "./common";
import { PostCard } from "./PostCard";

export type TagPostsProps = {
  /** The canonical tag (trimmed, lowercase), as in the tag page's path. */
  tag: string;
};

type State = {
  items: Post[];
  /** The opaque cursor of the next page; null at the end. */
  nextCursor: string | null;
  /** The first page has loaded (the section is shown from then on, even when empty). */
  loaded: boolean;
  /** A "Show more posts" request is running. */
  loadingMore: boolean;
  /** The last "Show more posts" failed (the loaded cards stay). */
  moreError: unknown;
  /** The last "Show more posts" brought nothing new and no cursor: the list ends ("No more posts."). */
  noMore: boolean;
  /** The first page failed (not a 404): the heading, the error line and a Retry. */
  firstError: unknown;
  /** A Retry of the first page is running. */
  firstRetrying: boolean;
};

const INITIAL: State = { items: [], nextCursor: null, loaded: false, loadingMore: false, moreError: null, noMore: false, firstError: null, firstRetrying: false };

const TITLE_ID = "pf-tag-posts-title";
const NO_MORE_TEXT = "No more posts.";
/** F058: the decorative pencil of the head link (as `Post about this`). */
const PENCIL = String.fromCodePoint(0x270e);

/** Where focus goes after the next render (DESIGN section 5.1, the AttachedPosts rules). */
type PendingFocus = { kind: "card"; index: number } | { kind: "heading" } | { kind: "retry" } | { kind: "more" };

/**
 * The review 18 M1 guard: pages kept coming back with no new valid post and a cursor that was already requested in
 * the same run, so the list stopped advancing. Shown as a Show more failure with Retry.
 */
export const TAG_POSTS_STALLED = new Error("The posts list stopped advancing.");

/**
 * The end of a run of page requests: a page with new posts or the end of the list (`ok`), a cursor that didn't
 * advance (`stalled`) or a failed request (`error`). `cursor` is the last cursor requested (what Retry asks again).
 */
type RunResult =
  | { kind: "ok"; fresh: Post[]; next: string | null }
  | { kind: "stalled"; cursor: string }
  | { kind: "error"; error: unknown; cursor: string };

function readCursor(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

/** The valid posts of a page, without ids in `seen` (which gains the new ones). */
function freshPosts(raw: unknown, seen: Set<string>): Post[] {
  const out: Post[] = [];
  for (const x of Array.isArray(raw) ? raw : [])
    if (isValidPost(x) && !seen.has(x.id)) {
      seen.add(x.id);
      out.push(x);
    }
  return out;
}

/**
 * F054: the posts that use `#{tag}`, newest first, 5 at a time with "Show more posts". Not rendered (and no request)
 * when the tag can't be a #tag (e.g. `tower defense`). Hidden while the first page loads and on a 404 (an older
 * server); the empty text teaches the feature. Reloads when the viewer changes (per-viewer fields).
 */
export function TagPosts({ tag }: TagPostsProps) {
  if (!isHashtag(tag)) return null;
  return <TagPostsList key={tag} tag={tag} />;
}

function TagPostsList({ tag }: TagPostsProps) {
  const api = useApi();
  const { user, loading: authLoading } = useAuth();
  const viewer = user?.id ?? null;
  const [st, setSt] = useState<State>(INITIAL);
  const stRef = useRef(st);
  stRef.current = st;
  const gen = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const firstRetryRef = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<PendingFocus | null>(null);

  /**
   * Requests `cursor`, then keeps following `nextCursor` while a page brings no new valid post (review 18 M1: an empty
   * page with a cursor never ends the list). `visited` holds the cursors requested in this run: a page that hands one
   * back again stops the run as `stalled`, so a server that doesn't advance can't make it loop. Never rejects.
   */
  const runFrom = useCallback(
    (g: number, cursor: string, seen: Set<string>, visited: Set<string>): Promise<RunResult> => {
      visited.add(cursor);
      return api.listTagPosts(tag, { cursor, limit: TAG_POSTS_PER_PAGE }).then(
        (r): RunResult | Promise<RunResult> => {
          const fresh = freshPosts(r?.items, seen);
          const next = readCursor(r?.nextCursor);
          if (fresh.length > 0 || next === null) return { kind: "ok", fresh, next };
          if (visited.has(next)) return { kind: "stalled", cursor };
          // A newer load took over: stop quietly (the caller drops the result).
          if (g !== gen.current) return { kind: "ok", fresh, next };
          return runFrom(g, next, seen, visited);
        },
        (error: unknown): RunResult => ({ kind: "error", error, cursor }),
      );
    },
    [api, tag],
  );

  const loadFirst = useCallback(
    (g: number) => {
      api.listTagPosts(tag, { limit: TAG_POSTS_PER_PAGE }).then(
        (r) => {
          if (g !== gen.current) return;
          const seen = new Set<string>();
          const items = freshPosts(r?.items, seen);
          const next = readCursor(r?.nextCursor);
          const show = (patch: Partial<State>) => {
            const shown = patch.items ?? [];
            // A focused Retry goes away with the error line: hand its focus to the first card (else the heading).
            if (firstRetryRef.current && document.activeElement === firstRetryRef.current) pendingFocus.current = shown.length ? { kind: "card", index: 0 } : { kind: "heading" };
            setSt({ ...INITIAL, ...patch, loaded: true });
          };
          if (items.length > 0 || next === null) {
            show({ items, nextCursor: next });
            return;
          }
          // No valid post but more pages: fetch on (still hidden) instead of showing the empty text.
          void runFrom(g, next, seen, new Set()).then((res) => {
            if (g !== gen.current) return;
            if (res.kind === "ok") show({ items: res.fresh, nextCursor: res.next });
            else show({ items: [], nextCursor: res.cursor, moreError: res.kind === "stalled" ? TAG_POSTS_STALLED : res.error });
          });
        },
        (e: unknown) => {
          if (g !== gen.current) return;
          console.warn("Couldn't load the posts for this tag", e);
          const status = (e as { status?: unknown } | null)?.status;
          // An older server without the endpoint: the section stays hidden.
          setSt(status === 404 ? INITIAL : { ...INITIAL, firstError: e });
        },
      );
    },
    [api, tag, runFrom],
  );

  // The first page, once the session has settled (myHeart, saved, canEdit and canDelete are per viewer).
  useEffect(() => {
    const g = ++gen.current;
    setSt(INITIAL);
    if (authLoading) return;
    loadFirst(g);
  }, [loadFirst, viewer, authLoading]);

  const retryFirst = () => {
    const cur = stRef.current;
    if (!cur.firstError || cur.firstRetrying) return;
    setSt((s) => ({ ...s, firstRetrying: true }));
    loadFirst(gen.current);
  };

  /** Focus is on the Show more button (or nowhere, as after a click in Safari). */
  const moreHasFocus = () => loadMoreHasFocus(moreRef.current);

  const loadMore = () => {
    const cur = stRef.current;
    if (cur.loadingMore || !cur.loaded || cur.nextCursor === null) return;
    const g = gen.current;
    const cursor = cur.nextCursor;
    // A Retry unmounts with the error text: hand its focus to the Show more button that replaces it.
    if (retryRef.current && document.activeElement === retryRef.current) pendingFocus.current = { kind: "more" };
    // Mark the load as in flight at once, so the refill effect can't start a second run before the render.
    stRef.current = { ...cur, loadingMore: true, moreError: null, noMore: false };
    setSt((s) => ({ ...s, loadingMore: true, moreError: null, noMore: false }));
    void runFrom(g, cursor, new Set(cur.items.map((x) => x.id)), new Set()).then((res) => {
      if (g !== gen.current) return;
      const hadFocus = moreHasFocus();
      if (res.kind !== "ok") {
        // The Show more button is replaced by the error and its Retry: move a keyboard user's focus there.
        if (hadFocus) pendingFocus.current = { kind: "retry" };
        const moreError = res.kind === "stalled" ? TAG_POSTS_STALLED : res.error;
        setSt((s) => {
          const out = { ...s, nextCursor: res.cursor, loadingMore: false, moreError };
          stRef.current = out;
          return out;
        });
        return;
      }
      setSt((s) => {
        const before = s.items.length;
        const ids = new Set(s.items.map((x) => x.id));
        const items = [...s.items, ...res.fresh.filter((x) => !ids.has(x.id))];
        // Nothing new and no cursor left: the list ends here ("No more posts." under the cards).
        const ended = items.length === before;
        if (hadFocus && items.length > 0) pendingFocus.current = ended ? { kind: "card", index: items.length - 1 } : { kind: "card", index: before };
        const out = { ...s, items, nextCursor: ended ? null : res.next, loadingMore: false, moreError: null, noMore: ended && items.length > 0 };
        stRef.current = out;
        return out;
      });
    });
  };

  // Review 18 M1: the last listed post was deleted but the server has more: fetch the next page instead of showing
  // the empty text. Stops on a failure or a stalled cursor (both leave `moreError` set).
  useEffect(() => {
    if (!st.loaded || st.items.length > 0 || st.nextCursor === null || st.loadingMore || st.moreError) return;
    loadMore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st]);

  const onDeleted = (post: Post) => {
    setSt((cur) => {
      const index = cur.items.findIndex((x) => x.id === post.id);
      if (index < 0) return cur;
      const items = cur.items.filter((x) => x.id !== post.id);
      pendingFocus.current = items.length ? { kind: "card", index } : { kind: "heading" };
      return { ...cur, items };
    });
  };

  // After Show more (the first new card; the last card when nothing new came), a failed Show more (its Retry), a Retry
  // that starts a load (the Show more button) or a delete (the card now at that index, else the previous, else the h2).
  useEffect(() => {
    const f = pendingFocus.current;
    if (!f) return;
    pendingFocus.current = null;
    // One target per list item (a collapsed post's is its placeholder's Show button), so the index is the item's.
    const cards = cellFocusTargets(listRef.current, "article.pf-post");
    if (f.kind === "retry" || f.kind === "more") {
      applyLoadMoreFocus(f, { retry: retryRef.current, more: moreRef.current, items: cards, fallback: headingRef.current });
      return;
    }
    if (f.kind === "card") {
      const card = cellFocusTarget(cards, f.index);
      if (card) {
        card.focus();
        return;
      }
    }
    headingRef.current?.focus();
  }, [st]);

  const { items, nextCursor, loaded, loadingMore, moreError, noMore, firstError, firstRetrying } = st;
  if (!loaded && !firstError) return null;

  // F058 section 0.2: the head row (a direct child of the section, so the post-list cap applies) with, for signed-in
  // viewers, `Post with #{tag}` to their own composer.
  const heading = (
    <div className="pf-shelf__head pf-tag-posts__head">
      <h2 id={TITLE_ID} className="pf-section-title" tabIndex={-1} ref={headingRef}>
        {tagPostsTitle(tag)}
      </h2>
      {user && (
        <Link className="pf-btn pf-btn--ghost pf-btn--sm pf-tag-posts__compose" to={postWithTagPath(user.username, tag)}>
          <span aria-hidden="true">{PENCIL}</span> {postWithTagLabel(tag)}
        </Link>
      )}
    </div>
  );

  if (firstError) {
    return (
      <section className="pf-shelf pf-tag-posts" aria-labelledby={TITLE_ID}>
        {heading}
        <p className="pf-load-error pf-muted pf-small" role="status">
          <span>{firstRetrying ? "Loading posts" : `Couldn't load posts: ${errorMessage(firstError)}`}</span>
          <button
            type="button"
            className="pf-linkbtn"
            aria-disabled={firstRetrying}
            aria-busy={firstRetrying || undefined}
            onClick={() => !firstRetrying && retryFirst()}
            ref={firstRetryRef}
          >
            {firstRetrying ? <Spinner size={12} decorative /> : null} Retry
          </button>
        </p>
      </section>
    );
  }

  const moreStatus = moreError ? `Couldn't load more: ${errorMessage(moreError)}` : noMore ? NO_MORE_TEXT : "";

  return (
    <section className="pf-shelf pf-tag-posts" aria-labelledby={TITLE_ID}>
      {heading}
      {items.length > 0 ? (
        <div className="pf-posts" ref={listRef}>
          {items.map((p) => (
            <PostCard key={p.id} post={p} onDeleted={onDeleted} />
          ))}
        </div>
      ) : nextCursor === null ? (
        // Review 18 M1: only a list that has truly ended is empty (with a cursor left, the next page is on its way).
        <p className="pf-muted">{user ? tagPostsEmptyTextSignedIn(tag) : tagPostsEmptyText(tag)}</p>
      ) : null}
      {/* Always mounted, so its text is announced when set (review 14, L1). */}
      <LoadMoreStatus message={moreStatus} onRetry={moreError ? loadMore : undefined} retryRef={retryRef} />
      {nextCursor !== null && !moreError && (
        <div className="pf-posts__more">
          <button
            type="button"
            className="pf-btn pf-btn--sm"
            aria-disabled={loadingMore || undefined}
            aria-busy={loadingMore || undefined}
            onClick={loadMore}
            ref={moreRef}
          >
            {loadingMore ? <Spinner size={12} decorative /> : null} Show more posts
          </button>
        </div>
      )}
    </section>
  );
}
