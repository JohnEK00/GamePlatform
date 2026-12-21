// F042 section 0.14: Settings -> Blocked users (`GET /api/users/me/blocks`, 20 per page, Unblock per row).
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { isApiError } from "../api/client";
import type { BlockedUser } from "../api/types";
import {
  BLOCKED_USERS_EMPTY,
  BLOCKED_USERS_ERROR,
  BLOCKED_USERS_INTRO,
  BLOCKED_USERS_LOADING,
  BLOCKED_USERS_TITLE,
  BLOCKS_PER_PAGE,
  blockRateLimitText,
  blocksCountText,
  isValidBlockedUser,
  showBlocksCount,
  UNBLOCK_BUTTON_TEXT,
  UNBLOCK_ERROR_TITLE,
  unblockButtonLabel,
  unblockedToast,
} from "../blocks";
import { useApi } from "../context/config";
import { useToast } from "../context/toast";
import { profilePath } from "../profile";
import { errorMessage, formatDate } from "../util";
import { useBlocksStore } from "./Block";
import { Avatar, LoadError, Pagination, Spinner } from "./common";

/** The section id (and its heading's id prefix). */
export const BLOCKED_USERS_SECTION_ID = "pf-blocked-users";
/** The panel heading's id (Settings "On this page" target). */
export const BLOCKED_USERS_TITLE_ID = `${BLOCKED_USERS_SECTION_ID}-title`;
const TITLE_ID = BLOCKED_USERS_TITLE_ID;

type ListState = { page: number; items: BlockedUser[]; total: number };

/** Where focus goes after the next render (the F018 MutedList rule, plus the heading after a page change). */
type PendingFocus = { kind: "heading" } | { kind: "row"; index: number } | { kind: "last" };

/**
 * Settings -> Blocked users: newest block first, `Pagination` above 20, a `{total} of 1,000` line from 900 on, and an
 * Unblock button per row (no confirmation). Renders nothing against a server without blocks (404).
 */
export function BlockedUsers() {
  const api = useApi();
  const store = useBlocksStore();
  const toast = useToast();
  const [page, setPage] = useState(1);
  const [list, setList] = useState<ListState | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const busyRef = useRef(new Set<string>());
  const headingRef = useRef<HTMLHeadingElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const pendingFocus = useRef<PendingFocus | null>(null);
  const latest = useRef(list);
  latest.current = list;
  /** Bumped by every full page load: a refill started before it is dropped. */
  const loadGen = useRef(0);
  /** Bumped by every refill: only the latest one is applied. */
  const refillGen = useRef(0);
  /** Users unblocked here: a refill answered before a later unblock must not bring them back. */
  const unblockedIds = useRef(new Set<string>());

  useEffect(() => {
    loadGen.current++;
    const ctrl = new AbortController();
    setError(null);
    setList((l) => (l && l.page === page ? l : null));
    api.listBlockedUsers({ page, perPage: BLOCKS_PER_PAGE }, ctrl.signal).then(
      (r) => {
        if (ctrl.signal.aborted) return;
        const items = Array.isArray(r?.items) ? r.items.filter(isValidBlockedUser) : [];
        const total = typeof r?.total === "number" && Number.isFinite(r.total) ? Math.max(r.total, items.length) : items.length;
        setList({ page, items, total });
      },
      (e: unknown) => {
        if (ctrl.signal.aborted) return;
        if (isApiError(e) && e.status === 404) setUnsupported(true);
        else setError(e);
      },
    );
    return () => ctrl.abort();
  }, [api, page, reloadKey]);

  // Applies a pending focus move once the list (or the heading alone) has rendered.
  useEffect(() => {
    const f = pendingFocus.current;
    if (!f || !list || list.page !== page) return;
    pendingFocus.current = null;
    const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>("button.pf-blocked-list__unblock");
    const n = buttons?.length ?? 0;
    if (f.kind === "row" && n > 0) buttons![Math.min(f.index, n - 1)].focus();
    else if (f.kind === "last" && n > 0) buttons![n - 1].focus();
    else headingRef.current?.focus();
  }, [list, page]);

  const goTo = useCallback((p: number) => {
    setPage(p);
    headingRef.current?.focus();
  }, []);

  // Only the list endpoint's own 404 hides the section (the store may not have loaded yet).
  if (unsupported) return null;

  /**
   * Quietly reloads the current page after an Unblock (review 16, L3, as PlayHistoryPage since review 14): the row
   * that moved up from the next page comes in, so nobody drops out of the list. No spinner; rows are keyed by user id,
   * so the focused Unblock button keeps focus, and if its user is gone the one now at its place gets it. Only the
   * latest refill of the current page load is applied, users unblocked meanwhile are filtered out, and a failure (or
   * an empty answer) keeps the local page.
   */
  const refill = (lg: number, p: number) => {
    if (lg !== loadGen.current) return;
    const rg = ++refillGen.current;
    api.listBlockedUsers({ page: p, perPage: BLOCKS_PER_PAGE }).then(
      (r) => {
        if (lg !== loadGen.current || rg !== refillGen.current) return;
        const items = (Array.isArray(r?.items) ? r.items.filter(isValidBlockedUser) : []).filter((x) => !unblockedIds.current.has(x.user.id));
        const cur = latest.current;
        if (items.length === 0 || !cur || cur.page !== p) return;
        const total = typeof r?.total === "number" && Number.isFinite(r.total) ? Math.max(r.total, items.length) : items.length;
        if (!pendingFocus.current) {
          const buttons = Array.from(listRef.current?.querySelectorAll<HTMLElement>("button.pf-blocked-list__unblock") ?? []);
          const fi = buttons.indexOf(document.activeElement as HTMLElement);
          const focusedId = fi >= 0 ? cur.items[fi]?.user.id : undefined;
          if (focusedId !== undefined && !items.some((x) => x.user.id === focusedId)) pendingFocus.current = { kind: "row", index: fi };
        }
        const next = { page: p, items, total };
        latest.current = next;
        setList(next);
      },
      (e: unknown) => {
        console.warn("Couldn't refill the blocked users page", e);
      },
    );
  };

  const unblock = async (b: BlockedUser) => {
    const key = b.user.id;
    if (busyRef.current.has(key)) return;
    busyRef.current.add(key);
    setBusy(new Set(busyRef.current));
    // The page load this Unblock belongs to (a refill is dropped if the page changed meanwhile).
    const lg = loadGen.current;
    try {
      if (store) await store.unblock(b.user);
      else await api.unblockUser(b.user.username);
      unblockedIds.current.add(key);
      const l = latest.current;
      const i = l ? l.items.findIndex((x) => x.user.id === key) : -1;
      if (l && i >= 0) {
        const items = l.items.filter((_, j) => j !== i);
        const total = Math.max(items.length, l.total - 1);
        const el = document.activeElement;
        const hadFocus = !!el && !!listRef.current?.contains(el);
        const next = { ...l, items, total };
        latest.current = next;
        setList(next);
        if (items.length === 0 && l.page > 1) {
          // The page emptied: load the previous one (focus its last Unblock).
          if (hadFocus) pendingFocus.current = { kind: "last" };
          setPage(l.page - 1);
        } else {
          // The same index (the next row), else the previous one, else the heading.
          if (hadFocus) pendingFocus.current = items.length ? { kind: "row", index: i } : { kind: "heading" };
          // Later pages have shifted up by one: bring in the row that moved onto this page.
          if (total > (l.page - 1) * BLOCKS_PER_PAGE + items.length) refill(lg, l.page);
        }
      }
      toast.success(unblockedToast(b.user.username));
    } catch (e) {
      toast.error(
        UNBLOCK_ERROR_TITLE,
        isApiError(e) && (e.status === 429 || e.code === "rate_limited") ? blockRateLimitText(e.retryAfter) : errorMessage(e),
      );
    } finally {
      busyRef.current.delete(key);
      setBusy(new Set(busyRef.current));
    }
  };

  const current = list && list.page === page ? list : null;

  return (
    <section className="pf-panel pf-blocked-users" id={BLOCKED_USERS_SECTION_ID} aria-labelledby={TITLE_ID}>
      <h2 className="pf-panel__title" id={TITLE_ID} ref={headingRef} tabIndex={-1}>
        {BLOCKED_USERS_TITLE}
      </h2>
      <p className="pf-muted pf-small pf-blocked-users__intro">{BLOCKED_USERS_INTRO}</p>
      {error ? (
        <LoadError message={BLOCKED_USERS_ERROR} onRetry={() => setReloadKey((k) => k + 1)} />
      ) : !current ? (
        <Spinner size={18} label={BLOCKED_USERS_LOADING} />
      ) : current.items.length === 0 ? (
        <p className="pf-muted pf-small pf-blocked-users__empty">{BLOCKED_USERS_EMPTY}</p>
      ) : (
        <>
          {showBlocksCount(current.total) && <p className="pf-muted pf-small pf-blocked-users__count">{blocksCountText(current.total)}</p>}
          <ul className="pf-blocked-list" ref={listRef}>
            {current.items.map((b) => {
              const u = b.user;
              const name = u.displayName || u.username;
              return (
                <li key={u.id} className="pf-blocked-list__row">
                  <span className="pf-blocked-list__avatar" aria-hidden="true">
                    <Avatar user={u} size={24} />
                  </span>
                  <span className="pf-blocked-list__text">
                    <span className="pf-blocked-list__who">
                      <Link to={profilePath(u.username)} className="pf-blocked-list__name">
                        {name}
                      </Link>{" "}
                      <span className="pf-muted pf-small">@{u.username}</span>
                    </span>
                    <span className="pf-blocked-list__date pf-muted pf-small">
                      Blocked <time dateTime={b.blockedAt}>{formatDate(b.blockedAt)}</time>
                    </span>
                  </span>
                  <button
                    type="button"
                    className="pf-btn pf-btn--ghost pf-btn--sm pf-blocked-list__unblock"
                    aria-label={unblockButtonLabel(u.username)}
                    aria-busy={busy.has(u.id) || undefined}
                    onClick={() => void unblock(b)}
                  >
                    {UNBLOCK_BUTTON_TEXT}
                  </button>
                </li>
              );
            })}
          </ul>
          <Pagination page={page} total={current.total} perPage={BLOCKS_PER_PAGE} onPage={goTo} />
        </>
      )}
    </section>
  );
}
