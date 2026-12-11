// F043 sections 0.7 and 0.11: the private Play history page at /me/history (behind RequireAuth).
// Note: this file is kept ASCII-only on purpose (non-ASCII code points are written as numbers).

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { PlayHistoryItem } from "../api/types";
import { ConfirmDialog, EmptyState, ErrorState, Pagination } from "../components/common";
import { GameCard, GameGrid } from "../components/GameCard";
import { PageHeader } from "../components/PageHeader";
import { useApi } from "../context/config";
import { useToast } from "../context/toast";
import { isUpdatedSincePlayed, isValidPlayHistoryItem, PLAY_HISTORY_PATH, PLAY_HISTORY_PER_PAGE, removedText } from "../history";
import { errorMessage, parsePage, useDocumentTitle } from "../util";

const JOYSTICK = String.fromCodePoint(0x1f579);

type State = {
  /** Valid items of the current page, in server order. */
  items: PlayHistoryItem[];
  /** Items the server sent before validation (tells "unreadable" from "empty"). */
  rawCount: number;
  total: number;
  perPage: number;
  loading: boolean;
  error: unknown;
  /** A page has loaded successfully at least once. */
  loaded: boolean;
};

const INITIAL: State = { items: [], rawCount: 0, total: 0, perPage: PLAY_HISTORY_PER_PAGE, loading: true, error: null, loaded: false };

const UNREADABLE = "Couldn't read your play history.";

/**
 * Where focus goes after the next render: the Remove button of game `id` (picked when the Remove finished, so a
 * refill landing in the same render can't shift it), else the one at `index`; or the h1.
 */
type PendingFocus = { kind: "remove"; index: number; id?: string } | { kind: "heading" };

export function PlayHistoryPage() {
  const api = useApi();
  const toast = useToast();
  useDocumentTitle("Play history");
  const [params, setParams] = useSearchParams();
  const page = parsePage(params.get("page"));
  const headingRef = useRef<HTMLHeadingElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const [st, setSt] = useState<State>(INITIAL);
  const stRef = useRef(st);
  stRef.current = st;
  const [tick, setTick] = useState(0);
  const [removing, setRemoving] = useState<ReadonlySet<string>>(() => new Set());
  const [status, setStatus] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const pendingFocus = useRef<PendingFocus | null>(null);
  /** After Clear history drops `?page`, the new page 1 is already known to be empty: skip that one load. */
  const skipLoad = useRef(false);
  const removingRef = useRef(new Set<string>());
  /** Bumped by every full page load: a refill started before it is dropped. */
  const loadGen = useRef(0);
  /** Bumped by every refill: only the latest one is applied. */
  const refillGen = useRef(0);
  /** Games removed since the page loaded: a refill answered before a later delete must not bring them back. */
  const removedIds = useRef(new Set<string>());

  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (skipLoad.current) {
      skipLoad.current = false;
      return;
    }
    loadGen.current++;
    removedIds.current = new Set();
    let alive = true;
    setSt((s) => ({ ...s, loading: true, error: null }));
    api.listPlayHistory({ page, perPage: PLAY_HISTORY_PER_PAGE }).then(
      (r) => {
        if (!alive) return;
        const raw = Array.isArray(r?.items) ? r.items : [];
        const items = raw.filter(isValidPlayHistoryItem);
        const t = Number(r?.total);
        const total = Number.isFinite(t) && t >= 0 ? Math.max(t, items.length) : items.length;
        const pp = Number(r?.perPage);
        const perPage = Number.isFinite(pp) && pp > 0 ? pp : PLAY_HISTORY_PER_PAGE;
        setSt({ items, rawCount: raw.length, total, perPage, loading: false, error: null, loaded: true });
      },
      (e: unknown) => {
        if (!alive) return;
        setSt((s) => ({ ...s, loading: false, error: e }));
      },
    );
    return () => {
      alive = false;
    };
  }, [api, page, tick]);

  // Focus after a Remove or a Clear (runs after the commit that removed the card or closed the dialog).
  useEffect(() => {
    const f = pendingFocus.current;
    if (!f) return;
    pendingFocus.current = null;
    if (f.kind === "remove") {
      const buttons = gridRef.current?.querySelectorAll<HTMLElement>(".pf-history__remove");
      if (buttons && buttons.length) {
        const byId = f.id === undefined ? -1 : st.items.findIndex((x) => x.game.id === f.id);
        buttons[byId >= 0 && byId < buttons.length ? byId : Math.min(f.index, buttons.length - 1)].focus();
        return;
      }
    }
    headingRef.current?.focus();
  }, [st, confirmClear]);

  const setPageParam = (p: number, replace: boolean) => {
    const next = new URLSearchParams(params);
    if (p <= 1) next.delete("page");
    else next.set("page", String(p));
    setParams(next, replace ? { replace: true } : undefined);
  };

  /**
   * Quietly reloads the current page after a Remove (review 14, L2): no skeletons, no announcement, and the focused
   * Remove button keeps focus (cards are keyed by game id). Only the latest refill of the current page load is
   * applied, games removed meanwhile are filtered out, and a failure keeps the local page.
   */
  const refill = (lg: number) => {
    if (lg !== loadGen.current) return;
    const rg = ++refillGen.current;
    api.listPlayHistory({ page, perPage: PLAY_HISTORY_PER_PAGE }).then(
      (r) => {
        if (lg !== loadGen.current || rg !== refillGen.current) return;
        const raw = (Array.isArray(r?.items) ? r.items : []).filter((x) => !removedIds.current.has((x as Partial<PlayHistoryItem> | null)?.game?.id ?? ""));
        const items = raw.filter(isValidPlayHistoryItem);
        // Nothing readable: keep what is shown (the next page load sorts it out).
        if (items.length === 0) return;
        const cur = stRef.current;
        const t = Number(r?.total);
        const total = Number.isFinite(t) && t >= 0 ? Math.max(t, items.length) : items.length;
        const pp = Number(r?.perPage);
        const perPage = Number.isFinite(pp) && pp > 0 ? pp : cur.perPage;
        // If the focused Remove button's game is gone (removed elsewhere), focus the one now at its place.
        if (!pendingFocus.current) {
          const buttons = Array.from(gridRef.current?.querySelectorAll<HTMLElement>(".pf-history__remove") ?? []);
          const fi = buttons.indexOf(document.activeElement as HTMLElement);
          const focusedId = fi >= 0 ? cur.items[fi]?.game.id : undefined;
          if (focusedId !== undefined && !items.some((x) => x.game.id === focusedId)) pendingFocus.current = { kind: "remove", index: fi };
        }
        const next: State = { items, rawCount: raw.length, total, perPage, loading: false, error: null, loaded: true };
        stRef.current = next;
        setSt(next);
      },
      (e: unknown) => {
        console.warn("Couldn't refill the play history page", e);
      },
    );
  };

  const remove = async (item: PlayHistoryItem) => {
    const id = item.game.id;
    if (removingRef.current.has(id)) return;
    removingRef.current.add(id);
    setRemoving(new Set(removingRef.current));
    // The page load this Remove belongs to (a refill is dropped if the page changed meanwhile).
    const lg = loadGen.current;
    try {
      await api.removeFromPlayHistory(id);
      removedIds.current.add(id);
      // Read the latest state (another Remove may have finished meanwhile), then set it.
      const cur = stRef.current;
      const index = cur.items.findIndex((x) => x.game.id === id);
      if (index < 0) {
        // A refill already dropped it: still announce the removal.
        setStatus(removedText(item.game.title));
        return;
      }
      const nextItems = cur.items.filter((x) => x.game.id !== id);
      const remainingTotal = Math.max(nextItems.length, cur.total - 1);
      const emptied = nextItems.length === 0;
      const nextState: State = { ...cur, items: nextItems, rawCount: Math.max(0, cur.rawCount - 1), total: remainingTotal };
      stRef.current = nextState;
      setSt(nextState);
      setStatus(removedText(item.game.title));
      if (!emptied) {
        // The next Remove, otherwise the previous one.
        const target = nextItems[Math.min(index, nextItems.length - 1)];
        pendingFocus.current = { kind: "remove", index: Math.max(0, index), id: target.game.id };
        // Later pages have shifted up by one: bring the row that moved onto this page in, so paging on skips
        // nothing (review 14, L2).
        if (remainingTotal > (page - 1) * cur.perPage + nextItems.length) refill(lg);
      } else {
        pendingFocus.current = { kind: "heading" };
        if (page > 1) setPageParam(page - 1, true);
        else if (remainingTotal > 0) reload();
      }
    } catch (e) {
      toast.error("Couldn't remove the game", errorMessage(e));
    } finally {
      removingRef.current.delete(id);
      setRemoving(new Set(removingRef.current));
    }
  };

  const clearAll = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      await api.clearPlayHistory();
      setClearing(false);
      setConfirmClear(false);
      toast.success("Play history cleared");
      // Drop any refill in flight (it would bring the cleared games back).
      loadGen.current++;
      setSt((s) => ({ ...s, items: [], rawCount: 0, total: 0, loading: false, error: null, loaded: true }));
      pendingFocus.current = { kind: "heading" };
      if (params.has("page")) {
        if (page > 1) skipLoad.current = true;
        const next = new URLSearchParams(params);
        next.delete("page");
        setParams(next, { replace: true });
      }
    } catch (e) {
      setClearing(false);
      setConfirmClear(false);
      toast.error("Couldn't clear your play history", errorMessage(e));
    }
  };

  const { items, rawCount, total, perPage, loading, error, loaded } = st;
  const showClear = loaded && !error && total > 0;
  // The first load, or a page change: skeletons (a local Remove never sets loading).
  const showSkeletons = loading && !error;

  let body: ReactNode;
  if (error) {
    body = <ErrorState headingLevel={2} error={error} onRetry={reload} />;
  } else if (showSkeletons) {
    body = <GameGrid loading skeletons={8} />;
  } else if (items.length > 0) {
    body = (
      <div className="pf-grid" ref={gridRef}>
        {items.map((it) => {
          const busy = removing.has(it.game.id);
          return (
            <GameCard
              key={it.game.id}
              game={it.game}
              showStatus
              lastPlayedAt={it.lastPlayedAt}
              updatedSincePlayed={isUpdatedSincePlayed(it)}
              actions={
                <button
                  type="button"
                  className="pf-btn pf-btn--ghost pf-btn--sm pf-history__remove"
                  aria-label={`Remove ${it.game.title} from play history`}
                  aria-disabled={busy || undefined}
                  onClick={() => {
                    if (!busy) void remove(it);
                  }}
                >
                  Remove
                </button>
              }
            />
          );
        })}
      </div>
    );
  } else if (page > 1 && rawCount === 0) {
    body = (
      <EmptyState headingLevel={2} title="No more games.">
        <Link to={PLAY_HISTORY_PATH}>Back to the first page</Link>
      </EmptyState>
    );
  } else if (total > 0) {
    body = <ErrorState headingLevel={2} error={new Error(UNREADABLE)} onRetry={reload} />;
  } else {
    body = (
      <EmptyState
        headingLevel={2}
        icon={JOYSTICK}
        title="No games played yet"
        action={
          <Link className="pf-btn pf-btn--primary" to="/browse">
            Browse games
          </Link>
        }
      >
        Games you play while signed in appear here, so you can jump back in.
      </EmptyState>
    );
  }

  return (
    <div className="pf-container pf-page pf-history-page">
      <PageHeader
        title="Play history"
        headingRef={headingRef}
        description="Games you've played while signed in, most recent first. Only you can see this list."
        actions={
          showClear ? (
            <button type="button" className="pf-btn pf-btn--ghost pf-btn--sm pf-btn--danger-text" aria-haspopup="dialog" onClick={() => setConfirmClear(true)}>
              Clear history
            </button>
          ) : undefined
        }
      />
      {body}
      {loaded && !error && !showSkeletons && items.length > 0 && (
        <Pagination
          page={page}
          total={total}
          perPage={perPage}
          onPage={(p) => {
            setPageParam(p, false);
            const h = headingRef.current;
            if (h) {
              h.focus({ preventScroll: true });
              if (typeof h.scrollIntoView === "function") h.scrollIntoView({ block: "start" });
            }
          }}
        />
      )}
      <ConfirmDialog
        open={confirmClear}
        title="Clear your play history?"
        confirmLabel="Clear history"
        danger
        busy={clearing}
        onConfirm={() => void clearAll()}
        onCancel={() => !clearing && setConfirmClear(false)}
      >
        This removes every game from your play history and from Continue playing on the home page. Your plays, scores, achievements and saves are kept.
      </ConfirmDialog>
      <p className="pf-sr-only" role="status" aria-live="polite" aria-atomic="true">
        {status}
      </p>
    </div>
  );
}
