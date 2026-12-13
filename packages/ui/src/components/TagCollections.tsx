// F036 section 0.4: "Collections with #tag games" under the tag page's grid.
// Note: this file is kept ASCII-only on purpose.

import { useCallback, useEffect, useRef, useState } from "react";
import type { CollectionSummary } from "../api/types";
import { useAuth } from "../context/auth";
import { useApi } from "../context/config";
import { isValidTagCollection, TAG_COLLECTIONS_PER_PAGE, tagCollectionsTitle } from "../tags";
import { errorMessage, formatCount } from "../util";
import { CollectionGrid } from "./CollectionCard";
import { applyLoadMoreFocus, loadMoreHasFocus, LoadMoreStatus, Spinner, type LoadMoreFocus } from "./common";

type State = {
  items: CollectionSummary[];
  total: number;
  /** Pages loaded so far ("Show more collections" loads the next one). */
  pages: number;
  /** The first page has loaded (the section stays hidden until then, and after a first-load error). */
  loaded: boolean;
  /** A "Show more collections" request is running. */
  more: boolean;
  /** The last "Show more collections" failed (the loaded cards stay). */
  moreError: unknown;
};

const INITIAL: State = { items: [], total: 0, pages: 0, loaded: false, more: false, moreError: null };

function readTotal(raw: unknown, count: number): number {
  const t = Number(raw);
  return Number.isFinite(t) && t >= 0 ? Math.max(t, count) : count;
}

/**
 * F036: the public collections featuring a tag's published games, most tagged games first, 6 at a time with
 * "Show more collections". Hidden while the first page loads, on a first-load error (including the 404 of an older
 * server) and when there is nothing to show. Reloads when the viewer changes (`gameCount` follows the viewer rule).
 */
export function TagCollections({ tag }: { tag: string }) {
  const api = useApi();
  const { user, loading: authLoading } = useAuth();
  const viewer = user?.id ?? null;
  const [st, setSt] = useState<State>(INITIAL);
  const stRef = useRef(st);
  stRef.current = st;
  const gen = useRef(0);
  const sectionRef = useRef<HTMLElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  /** Where focus goes after a "Show more" or a Retry (review 14, L1); the effect below consumes it. */
  const moreFocus = useRef<LoadMoreFocus | null>(null);

  // The first page, after the session has settled; again when the viewer changes.
  useEffect(() => {
    if (authLoading) return;
    const g = ++gen.current;
    api.listTagCollections(tag, { page: 1, perPage: TAG_COLLECTIONS_PER_PAGE }).then(
      (r) => {
        if (g !== gen.current) return;
        const items: CollectionSummary[] = [];
        const seen = new Set<string>();
        for (const x of Array.isArray(r?.items) ? r.items : [])
          if (isValidTagCollection(x) && !seen.has(x.id)) {
            seen.add(x.id);
            items.push(x);
          }
        setSt({ items, total: readTotal(r?.total, items.length), pages: 1, loaded: true, more: false, moreError: null });
      },
      (e: unknown) => {
        if (g !== gen.current) return;
        console.warn("Couldn't load the collections for this tag", e);
        setSt(INITIAL);
      },
    );
  }, [api, tag, viewer, authLoading]);

  const loadMore = useCallback(() => {
    const cur = stRef.current;
    if (cur.more || !cur.loaded) return;
    const g = gen.current;
    const page = cur.pages + 1;
    // A Retry unmounts with the error text: hand its focus to the button that replaces it.
    if (retryRef.current && document.activeElement === retryRef.current) moreFocus.current = { kind: "more" };
    setSt((s) => ({ ...s, more: true, moreError: null }));
    api.listTagCollections(tag, { page, perPage: TAG_COLLECTIONS_PER_PAGE }).then(
      (r) => {
        if (g !== gen.current) return;
        const hadFocus = loadMoreHasFocus(moreRef.current);
        setSt((s) => {
          const items = [...s.items];
          const before = items.length;
          const seen = new Set(items.map((x) => x.id));
          for (const x of Array.isArray(r?.items) ? r.items : [])
            if (isValidTagCollection(x) && !seen.has(x.id)) {
              seen.add(x.id);
              items.push(x);
            }
          // Nothing new: clamp the total so the button can't loop.
          const total = items.length === before ? items.length : readTotal(r?.total, items.length);
          // The first new card's link (else the last card's, when the button stays and nothing was added).
          if (hadFocus) moreFocus.current = items.length > before ? { kind: "item", index: before } : { kind: "item", index: items.length - 1 };
          return { ...s, items, total, pages: page, more: false, moreError: null };
        });
      },
      (e: unknown) => {
        if (g !== gen.current) return;
        // The button is replaced by the error and its Retry: move a keyboard user's focus there.
        if (loadMoreHasFocus(moreRef.current)) moreFocus.current = { kind: "retry" };
        setSt((s) => ({ ...s, more: false, moreError: e }));
      },
    );
  }, [api, tag]);

  useEffect(() => {
    const f = moreFocus.current;
    if (!f) return;
    moreFocus.current = null;
    const links = sectionRef.current?.querySelectorAll<HTMLElement>(".pf-collection-card__link");
    if (f.kind === "item" && f.index >= 0 && links && f.index < links.length) {
      // The F036 rule: the first newly added card, even while the button stays (more pages left).
      links[f.index].focus();
      return;
    }
    applyLoadMoreFocus(f, { retry: retryRef.current, more: moreRef.current, items: links, fallback: sectionRef.current?.querySelector<HTMLElement>("h2") });
  }, [st]);

  const { items, total, loaded, more, moreError } = st;
  if (!loaded || items.length === 0) return null;

  const hasMore = items.length < total;
  const status = moreError ? `Couldn't load more: ${errorMessage(moreError)}` : "";

  return (
    <section className="pf-shelf pf-tag-collections" aria-labelledby="pf-tag-collections-title" ref={sectionRef}>
      <div className="pf-shelf__head">
        <h2 id="pf-tag-collections-title" className="pf-section-title" tabIndex={-1}>
          {tagCollectionsTitle(tag)} <span className="pf-muted pf-section-title__count">{formatCount(total)}</span>
        </h2>
      </div>
      <CollectionGrid collections={items} showOwner />
      <LoadMoreStatus message={status} onRetry={moreError ? loadMore : undefined} retryRef={retryRef} />
      {hasMore && !moreError && (
        <div className="pf-tag-collections__more">
          <button type="button" className="pf-btn pf-btn--sm" aria-disabled={more} onClick={() => !more && loadMore()} ref={moreRef}>
            {more ? <Spinner size={12} /> : null} Show more collections
          </button>
        </div>
      )}
    </section>
  );
}
