// F055 section 0.9: the private Saved posts page at /me/saved (behind RequireAuth).
// Note: this file is kept ASCII-only on purpose (non-ASCII code points are written as numbers).

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Post, SavedPost } from "../api/types";
import {
  applyLoadMoreFocus,
  cellFocusTargets,
  EmptyState,
  ErrorState,
  loadMoreHasFocus,
  LoadMoreStatus,
  Spinner,
  type LoadMoreFocus,
} from "../components/common";
import { PageHeader } from "../components/PageHeader";
import { PostCard, PostCardSkeleton } from "../components/PostCard";
import { useAuth } from "../context/auth";
import { useApi } from "../context/config";
import {
  isValidSavedPost,
  SAVED_POSTS_DESCRIPTION,
  SAVED_POSTS_EMPTY_ACTION,
  SAVED_POSTS_EMPTY_BODY,
  SAVED_POSTS_EMPTY_ICON,
  SAVED_POSTS_EMPTY_TITLE,
  SAVED_POSTS_LOAD_MORE_ERROR,
  SAVED_POSTS_LOADING,
  SAVED_POSTS_PER_PAGE,
  SAVED_POSTS_TITLE,
  SAVED_POSTS_UNREADABLE,
} from "../savedPosts";
import { useDocumentTitle } from "../util";

type State = {
  /** Valid items in server order (plus Undo restores), deduped by post id. */
  items: SavedPost[];
  /** The first page sent items but none was usable (the F043 "unreadable" rule, not "empty"). */
  unreadable: boolean;
  nextCursor: string | null;
  /** The first page is loading. */
  loading: boolean;
  /** The first page failed. */
  error: unknown;
  /** A Load more is in flight. */
  moreLoading: boolean;
  /** The last Load more failed. */
  moreError: unknown;
};

const INITIAL: State = { items: [], unreadable: false, nextCursor: null, loading: true, error: null, moreLoading: false, moreError: null };

/** Where focus goes after a removal or an Undo (section 0.9): a card position, or a post's card. */
type PendingFocus = { kind: "index"; index: number } | { kind: "post"; id: string };

const PRIMARY = "article.pf-post";

function cursorOf(r: unknown): string | null {
  const c = r && typeof r === "object" ? (r as { nextCursor?: unknown }).nextCursor : null;
  return typeof c === "string" && c ? c : null;
}

/** The `...` button of each card (a collapsed card's Show button), one entry per card. */
function menuButtons(list: HTMLElement | null): (HTMLElement | null)[] {
  if (!list) return [];
  const cells = cellFocusTargets(list, PRIMARY);
  return Array.from(list.children, (cell, i) => cell.querySelector<HTMLElement>(".pf-itemmenu__btn") ?? cells[i] ?? null);
}

export function SavedPostsPage() {
  const api = useApi();
  const { user, loading: authLoading } = useAuth();
  const viewer = user?.id ?? null;
  useDocumentTitle(SAVED_POSTS_TITLE);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const [st, setSt] = useState<State>(INITIAL);
  const stRef = useRef(st);
  stRef.current = st;
  const [tick, setTick] = useState(0);
  /** Bumped by every first-page load: older responses (and their Load mores) are dropped. */
  const gen = useRef(0);
  /** Post id -> index at removal, for Undo. */
  const removed = useRef(new Map<string, number>());
  const pendingFocus = useRef<PendingFocus | null>(null);
  const moreFocus = useRef<LoadMoreFocus | null>(null);

  const reload = useCallback(() => setTick((t) => t + 1), []);

  // (Re)load the first page once the session is known, and on a viewer change.
  useEffect(() => {
    if (authLoading) return;
    const g = ++gen.current;
    removed.current = new Map();
    setSt({ ...INITIAL });
    api.listSavedPosts({ limit: SAVED_POSTS_PER_PAGE }).then(
      (r) => {
        if (g !== gen.current) return;
        const raw = Array.isArray(r?.items) ? r.items : [];
        const seen = new Set<string>();
        const items: SavedPost[] = [];
        for (const x of raw)
          if (isValidSavedPost(x) && !seen.has(x.post.id)) {
            seen.add(x.post.id);
            items.push(x);
          }
        setSt({ ...INITIAL, items, unreadable: raw.length > 0 && items.length === 0, nextCursor: cursorOf(r), loading: false });
      },
      (e: unknown) => {
        if (g !== gen.current) return;
        setSt({ ...INITIAL, loading: false, error: e });
      },
    );
  }, [api, viewer, authLoading, tick]);

  const loadMore = () => {
    const cur = stRef.current;
    if (cur.moreLoading || cur.nextCursor === null) return;
    const g = gen.current;
    // A Retry unmounts with the error text: hand its focus to the Load more button that replaces it.
    if (retryRef.current && document.activeElement === retryRef.current) moreFocus.current = { kind: "more" };
    setSt((s) => ({ ...s, moreLoading: true, moreError: null }));
    api.listSavedPosts({ cursor: cur.nextCursor, limit: SAVED_POSTS_PER_PAGE }).then(
      (r) => {
        if (g !== gen.current) return;
        const hadFocus = loadMoreHasFocus(moreRef.current);
        const next = cursorOf(r);
        setSt((s) => {
          const seen = new Set(s.items.map((x) => x.post.id));
          const items = [...s.items];
          const before = items.length;
          for (const x of Array.isArray(r?.items) ? r.items : [])
            if (isValidSavedPost(x) && !seen.has(x.post.id)) {
              seen.add(x.post.id);
              items.push(x);
            }
          // If the focused Load more button goes away, focus the first new card (else the last one).
          if (hadFocus) moreFocus.current = { kind: "item", index: before };
          return { ...s, items, nextCursor: next, moreLoading: false, moreError: null };
        });
      },
      (e: unknown) => {
        if (g !== gen.current) return;
        // The Load more button is replaced by the error and its Retry: move a keyboard user's focus there.
        if (loadMoreHasFocus(moreRef.current)) moreFocus.current = { kind: "retry" };
        setSt((s) => ({ ...s, moreLoading: false, moreError: e }));
      },
    );
  };

  /** Removes a post's card (a confirmed unsave or a delete). `undoable`: remember its place for Undo. */
  const removeItem = (post: Post, undoable: boolean) => {
    const index = stRef.current.items.findIndex((x) => x.post.id === post.id);
    if (index < 0) return;
    if (undoable) removed.current.set(post.id, index);
    pendingFocus.current = { kind: "index", index };
    setSt((s) => {
      const items = s.items.filter((x) => x.post.id !== post.id);
      const next = { ...s, items };
      stRef.current = next;
      return next;
    });
  };

  /** Undo of an unsave: the item goes back at its remembered index (clamped), unless it is already listed. */
  const restoreItem = (post: Post) => {
    const at = removed.current.get(post.id);
    if (at === undefined) return;
    removed.current.delete(post.id);
    if (stRef.current.items.some((x) => x.post.id === post.id)) return;
    pendingFocus.current = { kind: "post", id: post.id };
    setSt((s) => {
      if (s.items.some((x) => x.post.id === post.id)) return s;
      const items = [...s.items];
      const item: SavedPost = { post: { ...post, saved: true }, savedAt: new Date().toISOString() };
      items.splice(Math.min(Math.max(0, at), items.length), 0, item);
      const next = { ...s, items };
      stRef.current = next;
      return next;
    });
  };

  const onSavedChange = (post: Post, saved: boolean) => {
    if (saved) restoreItem(post);
    else removeItem(post, true);
  };

  const onDeleted = (post: Post) => removeItem(post, false);

  // Section 0.9 (DESIGN 5.1, an item removed from a list): the "..." of the card that took its place, else of the
  // previous card, else the h1. After an Undo: the restored card's "...".
  useLayoutEffect(() => {
    const f = pendingFocus.current;
    if (!f) return;
    pendingFocus.current = null;
    const buttons = menuButtons(listRef.current);
    let target: HTMLElement | null | undefined;
    if (f.kind === "index") {
      target = buttons[f.index] ?? buttons[f.index - 1] ?? buttons[buttons.length - 1];
    } else {
      const i = st.items.findIndex((x) => x.post.id === f.id);
      target = i >= 0 ? buttons[i] : null;
    }
    (target ?? headingRef.current)?.focus();
  }, [st.items]);

  // After a Load more or a Retry (review 14 L1, review 16 L2).
  useEffect(() => {
    const f = moreFocus.current;
    if (!f || st.moreLoading) return;
    moreFocus.current = null;
    applyLoadMoreFocus(f, {
      retry: retryRef.current,
      more: moreRef.current,
      items: cellFocusTargets(listRef.current, PRIMARY),
      fallback: headingRef.current,
    });
  }, [st]);

  const { items, unreadable, nextCursor, loading, error, moreLoading, moreError } = st;

  let body: ReactNode;
  if (error) {
    body = <ErrorState headingLevel={2} error={error} onRetry={reload} />;
  } else if (loading) {
    body = (
      <>
        <p className="pf-sr-only" role="status">
          {SAVED_POSTS_LOADING}
        </p>
        <div className="pf-saved-page__list" aria-busy="true">
          <PostCardSkeleton />
          <PostCardSkeleton />
          <PostCardSkeleton />
        </div>
      </>
    );
  } else if (items.length > 0) {
    body = (
      <>
        <div className="pf-saved-page__list" ref={listRef}>
          {items.map((it) => (
            <PostCard key={it.post.id} post={it.post} onDeleted={onDeleted} onSavedChange={onSavedChange} />
          ))}
        </div>
        {/* Always mounted while there are cards, so its text is announced when set (review 14, L1). */}
        <LoadMoreStatus
          message={moreError ? SAVED_POSTS_LOAD_MORE_ERROR : ""}
          onRetry={moreError ? loadMore : undefined}
          retryRef={retryRef}
        />
        {nextCursor !== null && !moreError && (
          <div className="pf-saved-page__more">
            <button
              type="button"
              className="pf-btn pf-btn--ghost"
              ref={moreRef}
              aria-busy={moreLoading || undefined}
              aria-disabled={moreLoading || undefined}
              onClick={loadMore}
            >
              {moreLoading ? <Spinner size={12} decorative /> : null} Load more
            </button>
          </div>
        )}
      </>
    );
  } else if (unreadable) {
    body = <ErrorState headingLevel={2} error={new Error(SAVED_POSTS_UNREADABLE)} onRetry={reload} />;
  } else {
    body = (
      <EmptyState
        headingLevel={2}
        icon={SAVED_POSTS_EMPTY_ICON}
        title={SAVED_POSTS_EMPTY_TITLE}
        action={
          <Link className="pf-btn pf-btn--primary" to="/feed">
            {SAVED_POSTS_EMPTY_ACTION}
          </Link>
        }
      >
        {SAVED_POSTS_EMPTY_BODY}
      </EmptyState>
    );
  }

  return (
    <div className="pf-container pf-page pf-saved-page">
      <PageHeader title={SAVED_POSTS_TITLE} headingRef={headingRef} description={SAVED_POSTS_DESCRIPTION} />
      {body}
    </div>
  );
}
