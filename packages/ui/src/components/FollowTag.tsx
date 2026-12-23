// F059 sections 0.8 and 0.10: the followed-tags store and the tag page's Follow button.
// Note: this file is kept ASCII-only on purpose.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { isApiError } from "../api/client";
import type { FollowedTag } from "../api/types";
import { useApi } from "../context/config";
import { useAuth } from "../context/auth";
import { useToast } from "../context/toast";
import {
  FOLLOW_TAG_TEXT,
  FOLLOWED_TAGS_MAX,
  FOLLOWING_TAG_TEXT,
  followingTagToast,
  followTagErrorTitle,
  followTagLabel,
  isValidFollowedTag,
  UNFOLLOW_TAG_TEXT,
} from "../followedTags";
import { errorMessage } from "../util";
import { followRateLimitText, isFollowRateLimited } from "./Follow";

/** "unsupported": the server answered the list with a 404 (before F059). */
export type FollowedTagsStatus = "idle" | "loading" | "ready" | "error" | "unsupported";

export type SetTagFollowingOptions = {
  /** Default true: the list changes at once and reverts on failure. False: it changes when the server confirmed. */
  optimistic?: boolean;
};

export type FollowedTagsApi = {
  status: FollowedTagsStatus;
  /** Newest follow first. */
  items: readonly FollowedTag[];
  /** The most tags a user can follow (the server's `max`). */
  max: number;
  isFollowing: (tag: string) => boolean;
  isPending: (tag: string) => boolean;
  /**
   * Follows or unfollows. Resolves true when the server confirmed; false when it failed (the state is reverted and
   * an error toast has shown) or another request for the tag is running (ignored).
   */
  setFollowing: (tag: string, follow: boolean, opts?: SetTagFollowingOptions) => Promise<boolean>;
  /** Loads the list once per signed-in user (consumers call it on mount). */
  ensureLoaded: () => void;
  /** Loads the list again (Retry after an error). */
  reload: () => void;
};

const FollowedTagsContext = createContext<FollowedTagsApi | null>(null);

/** `user`: the signed-in user the list belongs to (a list of another user reads as idle). */
type ListState = { user: string | null; status: FollowedTagsStatus; items: FollowedTag[]; max: number };

const idle = (user: string | null): ListState => ({ user, status: "idle", items: [], max: FOLLOWED_TAGS_MAX });

/**
 * F059 section 0.10: the viewer's followed tags, shared by every Follow tag button and the Settings panel. Loaded
 * lazily (the first consumer to mount) and once per user; reset when the signed-in user changes.
 */
export function FollowedTagsProvider({ children }: { children: ReactNode }) {
  const api = useApi();
  const toast = useToast();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [stored, setList] = useState<ListState>(() => idle(null));
  // Derived, so the reset is immediate (consumers' effects run before this provider's).
  const list = useMemo(() => (stored.user === userId ? stored : idle(userId)), [stored, userId]);
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const pendingRef = useRef(new Set<string>());
  /** Bumped by every load: only the latest answer is applied. */
  const loadGen = useRef(0);
  /** The user the list (or its running load) belongs to. */
  const loadedFor = useRef<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  // Unmount (and StrictMode's simulated one): drop the running load, so a remount loads again.
  useEffect(
    () => () => {
      loadGen.current++;
      abort.current?.abort();
      abort.current = null;
      loadedFor.current = null;
    },
    [],
  );

  // Signed out (or another user): a running load is dropped and the next consumer loads again.
  useEffect(() => {
    if (loadedFor.current !== null && loadedFor.current !== userId) {
      loadGen.current++;
      abort.current?.abort();
      abort.current = null;
      loadedFor.current = null;
    }
  }, [userId]);

  const load = useCallback(() => {
    if (!userId) return;
    const g = ++loadGen.current;
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    loadedFor.current = userId;
    setList((l) => (l.user === userId ? { ...l, status: "loading" } : { ...idle(userId), status: "loading" }));
    api.getFollowedTags(ctrl.signal).then(
      (r) => {
        if (g !== loadGen.current) return;
        const items = Array.isArray(r?.items) ? r.items.filter(isValidFollowedTag) : [];
        const max = typeof r?.max === "number" && Number.isFinite(r.max) && r.max > 0 ? Math.floor(r.max) : FOLLOWED_TAGS_MAX;
        setList({ user: userId, status: "ready", items, max });
      },
      (e: unknown) => {
        if (g !== loadGen.current) return;
        const status: FollowedTagsStatus = isApiError(e) && e.status === 404 ? "unsupported" : "error";
        setList((l) => (l.user === userId ? { ...l, status } : { ...idle(userId), status }));
      },
    );
  }, [api, userId]);

  const ensureLoaded = useCallback(() => {
    if (!userId || loadedFor.current === userId) return;
    load();
  }, [load, userId]);

  const setPendingFor = (tag: string, on: boolean) => {
    if (on) pendingRef.current.add(tag);
    else pendingRef.current.delete(tag);
    setPending(new Set(pendingRef.current));
  };

  const setFollowing = useCallback(
    async (tag: string, follow: boolean, opts: SetTagFollowingOptions = {}): Promise<boolean> => {
      if (!userId || pendingRef.current.has(tag)) return false;
      const forUser = userId;
      const optimistic = opts.optimistic !== false;
      const entry: FollowedTag = { tag, followedAt: new Date().toISOString() };
      // The entry an optimistic unfollow removed, and where it was (a failure puts it back there).
      let removed: { entry: FollowedTag; index: number } | null = null;
      const apply = (on: boolean) =>
        setList((l) => {
          if (l.user !== forUser) return l;
          const i = l.items.findIndex((x) => x.tag === tag);
          if (on) {
            if (i >= 0) return l;
            const items = l.items.slice();
            if (removed) items.splice(Math.min(removed.index, items.length), 0, removed.entry);
            else items.unshift(entry);
            return { ...l, items };
          }
          if (i < 0) return l;
          removed = { entry: l.items[i], index: i };
          return { ...l, items: l.items.filter((_, j) => j !== i) };
        });
      setPendingFor(tag, true);
      if (optimistic) apply(follow);
      try {
        await api.setTagFollowing(tag, follow);
        if (!optimistic) apply(follow);
        return true;
      } catch (e) {
        if (optimistic) apply(!follow);
        const message = isApiError(e) && isFollowRateLimited(e) ? followRateLimitText(e.retryAfter) : errorMessage(e);
        toast.error(followTagErrorTitle(follow, tag), message);
        return false;
      } finally {
        setPendingFor(tag, false);
      }
    },
    [api, toast, userId],
  );

  const value = useMemo<FollowedTagsApi>(
    () => ({
      status: list.status,
      items: list.items,
      max: list.max,
      isFollowing: (tag) => list.items.some((x) => x.tag === tag),
      isPending: (tag) => pending.has(tag),
      setFollowing,
      ensureLoaded,
      reload: load,
    }),
    [list, pending, setFollowing, ensureLoaded, load],
  );
  return <FollowedTagsContext.Provider value={value}>{children}</FollowedTagsContext.Provider>;
}

/**
 * The followed-tags store, or null outside a FollowedTagsProvider (components then behave as for "unsupported").
 * Mounting a consumer starts the (once per user) load.
 */
export function useFollowedTags(): FollowedTagsApi | null {
  const store = useContext(FollowedTagsContext);
  const ensure = store?.ensureLoaded;
  useEffect(() => {
    ensure?.();
  }, [ensure]);
  return store;
}

/**
 * F059 section 0.8: Follow / Following on a tag page (the FollowButton look). "Following" turns into "Unfollow" on
 * hover and focus. Signed out it opens the login page; signed in it shows once the list has loaded, and stays hidden
 * when the list fails to load or the server has no followed tags (404). Never disabled: busy is `aria-busy`.
 */
export function FollowTagButton({ tag }: { tag: string }) {
  const store = useFollowedTags();
  const toast = useToast();
  const { user, loading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [hot, setHot] = useState(false);
  const busyRef = useRef(false);

  if (loading) return null;
  if (user && (!store || store.status !== "ready")) return null;

  const following = !!user && !!store && store.isFollowing(tag);
  const busy = !!user && !!store && store.isPending(tag);

  const onClick = async () => {
    if (!user) {
      navigate(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
      return;
    }
    if (!store || busyRef.current || store.isPending(tag)) return;
    busyRef.current = true;
    const target = !following;
    try {
      const ok = await store.setFollowing(tag, target);
      if (ok && target) {
        const t = followingTagToast(tag);
        toast.success(t.title, t.message);
      }
    } finally {
      busyRef.current = false;
    }
  };

  const text = following ? (hot ? UNFOLLOW_TAG_TEXT : FOLLOWING_TAG_TEXT) : FOLLOW_TAG_TEXT;
  const cls = ["pf-btn", following ? "pf-btn--ghost" : "pf-btn--primary", "pf-follow", "pf-follow-tag", following ? "is-following" : ""]
    .filter(Boolean)
    .join(" ");

  return (
    <button
      type="button"
      className={cls}
      onClick={() => void onClick()}
      onMouseEnter={() => setHot(true)}
      onMouseLeave={() => setHot(false)}
      onFocus={() => setHot(true)}
      onBlur={() => setHot(false)}
      aria-label={followTagLabel(text, tag)}
      aria-busy={busy || undefined}
      data-following={following ? "true" : "false"}
    >
      {!following && (
        <span aria-hidden="true" className="pf-follow__plus">
          +
        </span>
      )}
      <span>{text}</span>
    </button>
  );
}
