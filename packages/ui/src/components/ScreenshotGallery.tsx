import { useCallback, useEffect, useRef, useState } from "react";
import type { Game, Screenshot } from "../api/types";
import { useApi } from "../context/config";
import { useAuth } from "../context/auth";
import { errorMessage } from "../util";
import { applyLoadMoreFocus, LoadError, loadMoreHasFocus, LoadMoreStatus, Skeleton, Spinner, type LoadMoreFocus } from "./common";
import { BlockedItem, useBlockedCheck } from "./Block";
import { SCREENSHOTS_CHANGED_EVENT, SCREENSHOTS_SECTION_ID } from "./ScreenshotDialog";
import { ScreenshotLightbox } from "./ScreenshotLightbox";

/** Gallery page size (F005 § 2.3). */
export const SCREENSHOT_GALLERY_PER_PAGE = 12;

export type ScreenshotGalleryProps = {
  game: Pick<Game, "id" | "title" | "isOwner">;
  /** After "Set as thumbnail" succeeded. */
  onGameUpdated?: (g: Game) => void;
};

type State = {
  items: Screenshot[];
  total: number;
  loading: boolean;
  error: unknown;
  /** The last "Load more" brought nothing new (the list shrank on the server). */
  noMore: boolean;
};

const NO_MORE_TEXT = "No more screenshots.";

type PendingFocus = LoadMoreFocus;

/**
 * Pages to request for the rows starting at `offset` with OFFSET paging (review 3, L2). After a local delete the
 * server list has shifted up, so `offset` (= items shown) is no longer a page boundary; fetching only the next page
 * would skip the rows that moved up into the current one. So: the page containing `offset`, plus the one after it
 * when `offset` is mid-page (and that page can exist). Rows already shown are de-duplicated by id.
 */
export function pagesForOffset(offset: number, total: number, perPage = SCREENSHOT_GALLERY_PER_PAGE): number[] {
  const first = Math.floor(offset / perPage) + 1;
  if (offset % perPage === 0 || first * perPage >= total) return [first];
  return [first, first + 1];
}

/**
 * One gallery tile. F042 section 0.13: a screenshot by a user the viewer blocked keeps its grid cell with a placeholder
 * and `Show screenshot`, which reveals the tile and focuses it. The gallery owns the collapsed state, so the lightbox
 * can skip the same items.
 */
function ScreenshotTile({ shot: s, src, collapsed, onShow, onOpen }: { shot: Screenshot; src: string; collapsed: boolean; onShow: () => void; onOpen: () => void }) {
  const pendingFocus = useRef(false);
  const focusRef = useCallback((el: HTMLButtonElement | null) => {
    if (!el || !pendingFocus.current) return;
    pendingFocus.current = false;
    el.focus();
  }, []);
  if (collapsed)
    return (
      <BlockedItem
        kind="screenshot"
        username={s.author.username}
        onShow={() => {
          pendingFocus.current = true;
          onShow();
        }}
      />
    );
  return (
    <button
      type="button"
      ref={focusRef}
      className="pf-shots__item"
      onClick={onOpen}
      aria-haspopup="dialog"
      aria-label={s.caption ? `Screenshot: ${s.caption}` : `Screenshot by ${s.author.displayName || s.author.username}`}
    >
      <img src={src} alt="" loading="lazy" />
    </button>
  );
}

/** Community screenshots on the game page: grid, "Load more", and a lightbox (F005 § 2.3). */
export function ScreenshotGallery({ game, onGameUpdated }: ScreenshotGalleryProps) {
  const api = useApi();
  const { user, loading: authLoading } = useAuth();
  const [st, setSt] = useState<State>({ items: [], total: 0, loading: true, error: null, noMore: false });
  const [open, setOpen] = useState<number | null>(null);
  const gen = useRef(0);
  const gridRef = useRef<HTMLUListElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<PendingFocus | null>(null);
  // Grid position of the open item, kept for the focus fallback after a delete.
  const lastOpen = useRef(0);
  if (open !== null) lastOpen.current = open;
  const gameId = game.id;
  const viewer = user?.id ?? null;
  // F042: screenshots revealed with `Show` (by id); every other one by a blocked author is collapsed and skipped by
  // the lightbox.
  const isHidden = useBlockedCheck();
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(() => new Set());
  const isCollapsed = (s: Screenshot) => isHidden(s.author.id) && !revealed.has(s.id);

  /** `offset` 0 reloads from the top; otherwise loads the rows from `offset` on (see {@link pagesForOffset}). */
  const load = useCallback(
    (offset: number, total = 0) => {
      const g = offset === 0 ? ++gen.current : gen.current;
      const more = offset > 0;
      // A Retry unmounts with the error text: hand its focus to the Load more button that replaces it.
      if (more && retryRef.current && document.activeElement === retryRef.current) pendingFocus.current = { kind: "more" };
      setSt((s) => ({ ...s, loading: true, error: null, noMore: false }));
      const pages = offset === 0 ? [1] : pagesForOffset(offset, total);
      Promise.all(pages.map((page) => api.listScreenshots(gameId, { page, perPage: SCREENSHOT_GALLERY_PER_PAGE }))).then(
        (rs) => {
          if (g !== gen.current) return;
          const hadFocus = more && loadMoreHasFocus(moreRef.current);
          setSt((s) => {
            const merged = offset === 0 ? [] : [...s.items];
            const before = merged.length;
            const seen = new Set(merged.map((x) => x.id));
            for (const r of rs)
              for (const x of r.items)
                if (!seen.has(x.id)) {
                  seen.add(x.id);
                  merged.push(x);
                }
            // Nothing new came back: stop offering more, so the button can't loop.
            const noMore = more && merged.length === before;
            const total = noMore ? merged.length : Math.max(rs[rs.length - 1].total, merged.length);
            // If the focused Load more button goes away, focus the first new item (else the last one).
            if (hadFocus) pendingFocus.current = { kind: "item", index: before };
            return { items: merged, total, loading: false, error: null, noMore };
          });
        },
        (e: unknown) => {
          if (g !== gen.current) return;
          // The Load more button is replaced by the error and its Retry: move a keyboard user's focus there.
          if (more && loadMoreHasFocus(moreRef.current)) pendingFocus.current = { kind: "retry" };
          setSt((s) => ({ ...s, loading: false, error: e }));
        },
      );
    },
    [api, gameId],
  );

  // (Re)load from page 1 on game or viewer change (canDelete depends on the session); wait for the session first.
  useEffect(() => {
    if (authLoading) return;
    setOpen(null);
    load(0);
  }, [load, viewer, authLoading]);

  useEffect(() => {
    const onChanged = (e: Event) => {
      const d = (e as CustomEvent<{ gameId?: string }>).detail;
      if (!d || d.gameId === gameId) load(0);
    };
    window.addEventListener(SCREENSHOTS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(SCREENSHOTS_CHANGED_EVENT, onChanged);
  }, [gameId, load]);

  const onDeleted = (s: Screenshot) => {
    setSt((cur) => ({ ...cur, items: cur.items.filter((x) => x.id !== s.id), total: Math.max(0, cur.total - 1) }));
    setOpen(null);
  };

  // After a delete, focus the item that took its place, else the previous one, else the section heading.
  // F042: positions are grid cells; a collapsed cell has no tile button, so the nearest visible tile after (else
  // before) that cell is used.
  const returnFocus = () => {
    const cells = Array.from(gridRef.current?.children ?? []);
    const at = Math.min(lastOpen.current, cells.length - 1);
    const tileIn = (i: number) => cells[i]?.querySelector<HTMLElement>(".pf-shots__item") ?? null;
    for (let i = at; i >= 0 && i < cells.length; i++) {
      const t = tileIn(i);
      if (t) return t;
    }
    for (let i = at - 1; i >= 0; i--) {
      const t = tileIn(i);
      if (t) return t;
    }
    return headingRef.current;
  };

  // After a Load more or a Retry (see PendingFocus); never moves focus off a Load more button that is still there.
  useEffect(() => {
    const f = pendingFocus.current;
    if (!f) return;
    pendingFocus.current = null;
    applyLoadMoreFocus(f, {
      retry: retryRef.current,
      more: moreRef.current,
      items: gridRef.current?.querySelectorAll<HTMLElement>(".pf-shots__item"),
      fallback: headingRef.current,
    });
  }, [st]);

  const { items, total, loading, error, noMore } = st;
  const hasMore = items.length < total;
  // F042: the lightbox pages (and counts) only the screenshots you can see; collapsed ones are skipped. A shot that
  // became collapsed while open (the block ids arrived late) closes the lightbox.
  const navItems = items.filter((s) => !isCollapsed(s));
  const navIndex = open !== null && items[open] ? navItems.indexOf(items[open]) : -1;
  const loadMore = () => load(items.length, total);
  const moreStatus = error ? `Couldn't load more: ${errorMessage(error)}` : noMore ? NO_MORE_TEXT : "";
  return (
    <section className="pf-panel pf-shots" id={SCREENSHOTS_SECTION_ID} aria-labelledby={`${SCREENSHOTS_SECTION_ID}-title`}>
      <h2 className="pf-panel__title" id={`${SCREENSHOTS_SECTION_ID}-title`} ref={headingRef} tabIndex={-1}>
        Screenshots{total > 0 ? <span className="pf-tab__count">{total}</span> : null}
      </h2>
      {error && items.length === 0 ? (
        <LoadError message={`Couldn't load screenshots: ${errorMessage(error)}`} onRetry={() => load(0)} />
      ) : loading && items.length === 0 ? (
        <div className="pf-shots__grid" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="pf-shots__skeleton" height="auto" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <p className="pf-muted pf-shots__empty">No screenshots yet. Press 📷 while playing to capture one.</p>
      ) : (
        <>
          <ul className="pf-shots__grid" ref={gridRef}>
            {items.map((s, i) => (
              <li key={s.id}>
                <ScreenshotTile
                  shot={s}
                  src={api.url(s.thumbUrl)}
                  collapsed={isCollapsed(s)}
                  onShow={() => setRevealed((r) => new Set(r).add(s.id))}
                  onOpen={() => setOpen(i)}
                />
              </li>
            ))}
          </ul>
          {/* Always mounted while there are items, so its text is announced when set (review 14, L1). */}
          <LoadMoreStatus message={moreStatus} onRetry={error ? loadMore : undefined} retryRef={retryRef} />
          {hasMore && !error && (
            <div className="pf-shots__more">
              <button type="button" className="pf-btn pf-btn--sm" onClick={() => !loading && loadMore()} aria-disabled={loading} ref={moreRef}>
                {loading ? <Spinner size={12} /> : null} Load more
              </button>
            </div>
          )}
        </>
      )}
      {open !== null && navIndex >= 0 && (
        <ScreenshotLightbox
          items={navItems}
          index={navIndex}
          gameTitle={() => game.title}
          thumbnailGame={game.isOwner ? { id: game.id, title: game.title, onGameUpdated } : undefined}
          onIndex={(i) => {
            const next = navItems[Math.max(0, Math.min(navItems.length - 1, i))];
            if (next) setOpen(items.indexOf(next));
          }}
          onClose={() => setOpen(null)}
          onDeleted={onDeleted}
          returnFocus={returnFocus}
        />
      )}
    </section>
  );
}
