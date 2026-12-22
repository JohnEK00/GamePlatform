// F043/F044 section 0.9: "Posts about this game" / "Posts about this collection" on the attached target's own page.
// Note: this file is kept ASCII-only on purpose (non-ASCII code points are written as numbers).

import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { Post } from "../api/types";
import { useApi } from "../context/config";
import { useAuth } from "../context/auth";
import { ATTACHED_POSTS_PER_PAGE, attachedPostsEmptyText, attachedPostsTitle, isValidPost, ownerBadgeLabel } from "../posts";
import { errorMessage, formatCount } from "../util";
import { cellFocusTarget, cellFocusTargets, loadMoreHasFocus, LoadMoreStatus, Spinner } from "./common";
import { PostCard } from "./PostCard";
import { pagesForOffset } from "./ScreenshotGallery";

export type AttachedPostsProps = {
  target: { type: "game" | "collection"; id: string };
  /** game.owner.id / collection.owner.id: their posts get the Creator / Curator badge. */
  ownerId: string;
};

type State = {
  items: Post[];
  total: number;
  /** The first page has loaded with at least one valid post (the section is shown from then on). */
  shown: boolean;
  /** A "Show more posts" request is running. */
  loadingMore: boolean;
  /** The last "Show more posts" failed. */
  moreError: unknown;
  /** The last "Show more posts" brought nothing new (the list shrank on the server). */
  noMore: boolean;
};

const INITIAL: State = { items: [], total: 0, shown: false, loadingMore: false, moreError: null, noMore: false };

const NO_MORE_TEXT = "No more posts.";

/**
 * Where focus goes after the next render: a card (clamped to the last one), the h2, the Retry button of the status
 * line (a failed Show more), or the Show more button (a Retry that started a new load). Review 14, L1.
 */
type PendingFocus = { kind: "card"; index: number } | { kind: "heading" } | { kind: "retry" } | { kind: "more" };

/**
 * Public posts with this game or collection attached, newest first, 5 at a time. Hidden while the first page loads,
 * on any first-load error (404 from an older server included) and when there is no valid post. Cards hide the
 * attachment card (it would repeat this page) and mark the owner's posts with Creator / Curator.
 */
export function AttachedPosts({ target, ownerId }: AttachedPostsProps) {
  const api = useApi();
  const { user, loading: authLoading } = useAuth();
  const titleId = useId();
  const [st, setSt] = useState<State>(INITIAL);
  const gen = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const pendingFocus = useRef<PendingFocus | null>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const viewer = user?.id ?? null;
  const { type, id } = target;

  const fetchPage = useCallback(
    (page: number) =>
      type === "collection"
        ? api.listCollectionPosts(id, { page, perPage: ATTACHED_POSTS_PER_PAGE })
        : api.listGamePosts(id, { page, perPage: ATTACHED_POSTS_PER_PAGE }),
    [api, type, id],
  );

  // The first page, once the session has settled (canDelete / myHeart are per viewer).
  useEffect(() => {
    const g = ++gen.current;
    setSt(INITIAL);
    if (authLoading) return;
    fetchPage(1).then(
      (r) => {
        if (g !== gen.current) return;
        const items: Post[] = [];
        const seen = new Set<string>();
        for (const x of Array.isArray(r?.items) ? r.items : [])
          if (isValidPost(x) && !seen.has(x.id)) {
            seen.add(x.id);
            items.push(x);
          }
        const t = Number(r?.total);
        const total = Number.isFinite(t) ? Math.max(t, items.length) : items.length;
        setSt({ items, total, shown: items.length > 0, loadingMore: false, moreError: null, noMore: false });
      },
      (e: unknown) => {
        if (g !== gen.current) return;
        console.warn("Couldn't load the posts section", e);
        setSt(INITIAL);
      },
    );
  }, [fetchPage, viewer, authLoading]);

  const loadMore = () => {
    if (st.loadingMore) return;
    const g = gen.current;
    const offset = st.items.length;
    const pages = pagesForOffset(offset, st.total, ATTACHED_POSTS_PER_PAGE);
    // A Retry unmounts with the error text: hand its focus to the Show more button that replaces it.
    if (retryRef.current && document.activeElement === retryRef.current) pendingFocus.current = { kind: "more" };
    setSt((s) => ({ ...s, loadingMore: true, moreError: null, noMore: false }));
    Promise.all(pages.map((p) => fetchPage(p))).then(
      (rs) => {
        if (g !== gen.current) return;
        const hadFocus = moreHasFocus();
        setSt((s) => {
          const merged = [...s.items];
          const seen = new Set(merged.map((x) => x.id));
          const before = merged.length;
          for (const r of rs)
            for (const x of Array.isArray(r?.items) ? r.items : [])
              if (isValidPost(x) && !seen.has(x.id)) {
                seen.add(x.id);
                merged.push(x);
              }
          const t = Number(rs[rs.length - 1]?.total);
          // Nothing new came back: stop offering more (the list shrank on the server).
          const total = merged.length === before ? merged.length : Number.isFinite(t) ? Math.max(t, merged.length) : merged.length;
          const noMore = merged.length === before;
          if (!noMore) pendingFocus.current = { kind: "card", index: before };
          // The Show more button goes away: keep the keyboard user on the list (the last card).
          else if (hadFocus) pendingFocus.current = { kind: "card", index: merged.length - 1 };
          return { ...s, items: merged, total, loadingMore: false, moreError: null, noMore };
        });
      },
      (e: unknown) => {
        if (g !== gen.current) return;
        // The Show more button is replaced by the error and its Retry: move a keyboard user's focus there.
        if (moreHasFocus()) pendingFocus.current = { kind: "retry" };
        setSt((s) => ({ ...s, loadingMore: false, moreError: e }));
      },
    );
  };

  /** Focus is on the Show more button (or nowhere, as after a click in Safari). */
  const moreHasFocus = () => loadMoreHasFocus(moreRef.current);

  const onDeleted = (post: Post) => {
    setSt((cur) => {
      const index = cur.items.findIndex((x) => x.id === post.id);
      if (index < 0) return cur;
      const items = cur.items.filter((x) => x.id !== post.id);
      pendingFocus.current = items.length ? { kind: "card", index } : { kind: "heading" };
      return { ...cur, items, total: Math.max(items.length, cur.total - 1) };
    });
  };

  // After Show more (the first new card; the last card when nothing new came; Retry on a failure), a Retry (the Show
  // more button) or a delete (the card now at that index, else the previous, else the h2).
  useEffect(() => {
    const f = pendingFocus.current;
    if (!f) return;
    pendingFocus.current = null;
    // Review 16, L2: one target per list item (a collapsed post's is its placeholder's Show button), so the index is
    // the item's.
    const cards = cellFocusTargets(listRef.current, "article.pf-post");
    if (f.kind === "retry" || f.kind === "more") {
      const el = f.kind === "retry" ? retryRef.current : moreRef.current;
      if (el) {
        el.focus();
        return;
      }
      const last = cellFocusTarget(cards, cards.length - 1);
      if (last) {
        last.focus();
        return;
      }
    } else if (f.kind === "card") {
      const card = cellFocusTarget(cards, f.index);
      if (card) {
        card.focus();
        return;
      }
    }
    headingRef.current?.focus();
  }, [st]);

  if (!st.shown) return null;
  const { items, total, loadingMore, moreError, noMore } = st;
  const moreStatus = moreError ? `Couldn't load more: ${errorMessage(moreError)}` : noMore ? NO_MORE_TEXT : "";
  const badge = ownerBadgeLabel(type);
  const hasMore = items.length < total;

  return (
    <section className="pf-shelf pf-attached-posts" aria-labelledby={titleId}>
      <h2 id={titleId} className="pf-section-title" tabIndex={-1} ref={headingRef}>
        {attachedPostsTitle(type)} <span className="pf-muted pf-section-title__count">{formatCount(total)}</span>
      </h2>
      {items.length === 0 ? (
        <p className="pf-muted">{attachedPostsEmptyText(type)}</p>
      ) : (
        <div className="pf-posts" ref={listRef}>
          {items.map((p) => (
            <PostCard key={p.id} post={p} onDeleted={onDeleted} hideAttachment authorBadge={p.author.id === ownerId ? badge : undefined} />
          ))}
        </div>
      )}
      {/* Always mounted, so its text is announced when set (review 14, L1). */}
      <LoadMoreStatus message={moreStatus} onRetry={moreError ? loadMore : undefined} retryRef={retryRef} />
      {hasMore && !moreError && items.length > 0 && (
        <div className="pf-posts__more">
          <button type="button" className="pf-btn pf-btn--sm" aria-disabled={loadingMore || undefined} aria-busy={loadingMore || undefined} onClick={loadMore} ref={moreRef}>
            {loadingMore ? <Spinner size={12} decorative /> : null} Show more posts
          </button>
        </div>
      )}
    </section>
  );
}
