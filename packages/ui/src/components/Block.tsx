// F042a: block users (spec docs/features/F042-block-users.md sections 0.12, 0.13 and 0.15). The block store, the
// reveal provider, the collapse hook and placeholder, the confirm dialog and the profile controls.
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { isApiError } from "../api/client";
import type { UserProfileResponse, UserRef } from "../api/types";
import {
  BLOCK_BUTTON_TEXT,
  BLOCK_DIALOG_CANCEL,
  BLOCK_DIALOG_CONFIRM,
  BLOCK_DIALOG_NOTE,
  BLOCK_DIALOG_POINTS,
  blockActionLabel,
  blockButtonLabel,
  blockedItemKey,
  blockDialogTitle,
  blockedIdsOf,
  blockedNoticeTitle,
  BLOCKED_NOTICE_TEXT,
  blockedToast,
  blockRateLimitText,
  hiddenItemText,
  showItemAriaLabel,
  showItemLabel,
  UNBLOCK_BUTTON_TEXT,
  UNBLOCK_ERROR_TITLE,
  unblockButtonLabel,
  unblockedToast,
  VIEW_PROFILE_TEXT,
  type BlockedItemKind,
} from "../blocks";
import { useApi } from "../context/config";
import { useAuth } from "../context/auth";
import { useNotifications } from "../context/notifications";
import { useToast } from "../context/toast";
import { errorMessage } from "../util";
import { Alert, Spinner } from "./common";
import { useFollows, type FollowState } from "./Follow";
import { useModal } from "./useModal";

// ---------- The block store ----------

export type BlocksApi = {
  /** Signed in and the server has blocks (the ids endpoint didn't 404). Block UI is shown only when true. */
  supported: boolean;
  /** The viewer has blocked this user (false while the ids load, when signed out or unsupported). */
  isBlocked: (userId: string | null | undefined) => boolean;
  /**
   * The state set in this session for this user (by `seed`, `block` or `unblock`), or undefined. Lets a fresh
   * `UserProfileResponse.blocked` win over the ids list until the next action.
   */
  peek: (userId: string) => boolean | undefined;
  /** PUT the block, then record it. Rejects with the API error (not optimistic). */
  block: (user: UserRef) => Promise<void>;
  /** DELETE the block, then record it. Rejects with the API error. */
  unblock: (user: UserRef) => Promise<void>;
  /** Records server truth (`UserProfileResponse.blocked`). */
  seed: (userId: string, blocked: boolean) => void;
};

const BlocksContext = createContext<BlocksApi | null>(null);

const INERT_BLOCKS: BlocksApi = {
  supported: false,
  isBlocked: () => false,
  peek: () => undefined,
  block: async () => {},
  unblock: async () => {},
  seed: () => {},
};

type StoreState = {
  /** The ids from the server; null until loaded (or after an error). */
  ids: ReadonlySet<string> | null;
  /** Session changes and seeds, applied over `ids`. */
  overrides: ReadonlyMap<string, boolean>;
  unsupported: boolean;
};

const EMPTY_STATE: StoreState = { ids: null, overrides: new Map(), unsupported: false };

/**
 * F042 section 0.15: the viewer's blocked user ids. Loads `GET /api/users/me/blocks/ids` once per signed-in user; a 404
 * marks the server unsupported (no block UI anywhere); another error is retried on the next block / unblock or on
 * remount and never holds up rendering. Signing out or switching user clears it. Must sit inside `AuthProvider`.
 */
export function BlocksProvider({ children }: { children: ReactNode }) {
  const api = useApi();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [st, setSt] = useState<StoreState>(EMPTY_STATE);
  const gen = useRef(0);
  const failed = useRef(false);

  const load = useCallback(() => {
    const g = ++gen.current;
    failed.current = false;
    api.listBlockedIds().then(
      (r) => {
        if (g !== gen.current) return;
        setSt((s) => ({ ...s, ids: new Set(blockedIdsOf(r)) }));
      },
      (e: unknown) => {
        if (g !== gen.current) return;
        if (isApiError(e) && e.status === 404) setSt((s) => ({ ...s, unsupported: true }));
        else failed.current = true;
      },
    );
  }, [api]);

  useEffect(() => {
    gen.current++;
    failed.current = false;
    setSt(EMPTY_STATE);
    if (userId) load();
    return () => {
      gen.current++;
    };
  }, [userId, load]);

  const setOverride = useCallback((id: string, blocked: boolean) => {
    setSt((s) => {
      if (s.overrides.get(id) === blocked) return s;
      const overrides = new Map(s.overrides);
      overrides.set(id, blocked);
      return { ...s, overrides };
    });
  }, []);

  const retryIfFailed = useCallback(() => {
    if (failed.current && userId) load();
  }, [load, userId]);

  const block = useCallback(
    async (u: UserRef) => {
      try {
        await api.blockUser(u.username);
      } finally {
        retryIfFailed();
      }
      setOverride(u.id, true);
    },
    [api, retryIfFailed, setOverride],
  );

  const unblock = useCallback(
    async (u: UserRef) => {
      try {
        await api.unblockUser(u.username);
      } finally {
        retryIfFailed();
      }
      setOverride(u.id, false);
    },
    [api, retryIfFailed, setOverride],
  );

  const supported = !!userId && !st.unsupported;
  const value = useMemo<BlocksApi>(() => {
    const peek = (id: string) => (supported ? st.overrides.get(id) : undefined);
    return {
      supported,
      peek,
      isBlocked: (id) => {
        if (!supported || !id || id === userId) return false;
        return st.overrides.get(id) ?? st.ids?.has(id) ?? false;
      },
      block,
      unblock,
      seed: setOverride,
    };
  }, [supported, st, userId, block, unblock, setOverride]);

  return <BlocksContext.Provider value={value}>{children}</BlocksContext.Provider>;
}

/** The block store; an inert, unsupported store outside `BlocksProvider`. */
export function useBlocks(): BlocksApi {
  return useContext(BlocksContext) ?? INERT_BLOCKS;
}

/** The block store, or null outside `BlocksProvider`. */
export function useBlocksStore(): BlocksApi | null {
  return useContext(BlocksContext);
}

// ---------- Reveal and collapse ----------

/** `all`: nothing inside collapses; otherwise only the listed users are revealed. */
type Reveal = { all: boolean; ids: ReadonlySet<string> };
const NO_REVEAL: Reveal = { all: false, ids: new Set() };
const RevealContext = createContext<Reveal>(NO_REVEAL);

/**
 * F042 section 0.13: nothing inside is collapsed (the revealed blocked profile). With `userId`, only that user's items
 * are revealed (the permalink page after `Show post`). Nests with outer reveal providers. `enabled={false}` passes the
 * outer state through (keeps the tree stable when the reveal turns on and off).
 */
export function BlockRevealProvider({ userId, enabled = true, children }: { userId?: string; enabled?: boolean; children: ReactNode }) {
  const outer = useContext(RevealContext);
  const value = useMemo<Reveal>(() => {
    if (outer.all || !enabled) return outer;
    if (!userId) return { all: true, ids: outer.ids };
    const ids = new Set(outer.ids);
    ids.add(userId);
    return { all: false, ids };
  }, [outer, userId, enabled]);
  return <RevealContext.Provider value={value}>{children}</RevealContext.Provider>;
}

export type BlockedCollapse = {
  /** Render the placeholder instead of the item. */
  collapsed: boolean;
  /** Reveal the item for the rest of the component's life and focus its root (see `focusRef`). */
  show: () => void;
  /** Attach to the item's root: it gets focus when it mounts after `show()`. */
  focusRef: (el: HTMLElement | null) => void;
};

/**
 * F042 section 0.13: an item whose author the viewer blocked is collapsed, unless inside a `BlockRevealProvider` that
 * covers it or after `show()`. Your own items never collapse (the store never reports yourself). `resetKey`: a
 * component reused for another item (the permalink page) collapses again when it changes.
 */
/**
 * F042 section 0.13: `(authorId) => true` when an item by that author would be collapsed here (blocked by the viewer
 * and not covered by a `BlockRevealProvider`), before any per-item `Show`. For lists that need to know which items
 * are hidden (the screenshot lightbox skips them).
 */
export function useBlockedCheck(): (authorId: string | null | undefined) => boolean {
  const blocks = useBlocks();
  const reveal = useContext(RevealContext);
  return useCallback(
    (authorId: string | null | undefined) => !!authorId && blocks.isBlocked(authorId) && !reveal.all && !reveal.ids.has(authorId),
    [blocks, reveal],
  );
}

export function useBlockedCollapse(authorId: string | null | undefined, resetKey = ""): BlockedCollapse {
  const isHidden = useBlockedCheck();
  // The `resetKey` the item was shown for (a page reused for another item passes a new key).
  const [shownFor, setShownFor] = useState<string | null>(null);
  const shown = shownFor === resetKey;
  const pendingFocus = useRef(false);
  const blocked = isHidden(authorId);
  const show = useCallback(() => {
    pendingFocus.current = true;
    setShownFor(resetKey);
  }, [resetKey]);
  const focusRef = useCallback((el: HTMLElement | null) => {
    if (!el || !pendingFocus.current) return;
    pendingFocus.current = false;
    el.focus();
  }, []);
  return { collapsed: blocked && !shown, show, focusRef };
}

export type BlockedItemProps = {
  kind: BlockedItemKind;
  /** The blocked author's username. */
  username: string;
  onShow: () => void;
  /**
   * The id the real item's root carries (`comment-{id}`, `reply-{id}`): kept on the placeholder, focusable, so a
   * deep link or a focus request for the item still lands somewhere.
   */
  id?: string;
  /**
   * F042b (F040 spec section 0.10): `{kind}:{id}` of the item this placeholder replaced (`data-blocked-item`), so
   * focus can land on its `Show` button after a block from that item.
   */
  itemKey?: string;
};

/**
 * F042 section 0.13: `Hidden: you blocked @{u}.` with a `Show {kind}` button. F042b: the root carries
 * `data-blocked-item` (with `itemKey`) and `data-blocked-user` (the username lowercased).
 */
export function BlockedItem({ kind, username, onShow, id, itemKey }: BlockedItemProps) {
  return (
    <div
      className="pf-blocked-item"
      data-kind={kind}
      data-blocked-item={itemKey}
      data-blocked-user={username.toLowerCase()}
      id={id}
      tabIndex={id ? -1 : undefined}
    >
      <p className="pf-muted pf-small">{hiddenItemText(username)}</p>
      <button type="button" className="pf-linkbtn" aria-label={showItemAriaLabel(kind, username)} onClick={onShow}>
        {showItemLabel(kind)}
      </button>
    </div>
  );
}

// ---------- The confirm dialog ----------

/** The blocked-profile notice heading (the focus target after a block). One profile shows at a time. */
export const BLOCKED_NOTICE_TITLE_ID = "pf-blocked-notice-title";

export type BlockDialogProps = {
  open: boolean;
  user: UserRef;
  onClose: () => void;
  /** The follow state of `user` before the block (to seed `following: false` and drop the follower count). */
  followState?: FollowState;
  /** After a successful block (the dialog is closing). */
  onBlocked?: () => void;
  /**
   * F042b: where focus goes after a successful block (read when the dialog closes). Default: the blocked-profile
   * notice heading.
   */
  returnFocus?: () => HTMLElement | null | undefined;
};

const noticeHeading = () => document.getElementById(BLOCKED_NOTICE_TITLE_ID);

/**
 * F042 section 0.12: `Block @{u}?` with the three points and the note. Focus starts on Cancel; Escape, Cancel and the
 * backdrop close it (focus back on Block). A successful block toasts, updates the follow store, refreshes the bell and
 * moves focus to the blocked-profile notice heading (or to `returnFocus`).
 */
export function BlockDialog({ open, user, onClose, followState, onBlocked, returnFocus = noticeHeading }: BlockDialogProps) {
  const blocks = useBlocks();
  const follows = useFollows();
  const notifications = useNotifications();
  const toast = useToast();
  const uid = useId();
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const done = useRef(false);
  const ref = useModal<HTMLDivElement>(open, onClose, {
    initialFocus: "[data-block-cancel]",
    canClose: !busy,
    preferReturnFocus: () => done.current,
    returnFocus,
  });

  useEffect(() => {
    if (!open) return;
    done.current = false;
    setError(null);
  }, [open]);

  if (!open) return null;

  const close = () => {
    if (!busyRef.current) onClose();
  };

  const confirm = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await blocks.block(user);
    } catch (e) {
      busyRef.current = false;
      setBusy(false);
      setError(isApiError(e) && (e.status === 429 || e.code === "rate_limited") ? blockRateLimitText(e.retryAfter) : errorMessage(e));
      return;
    }
    busyRef.current = false;
    setBusy(false);
    done.current = true;
    if (follows) {
      const cur = followState ?? follows.peek(user.username);
      const followers =
        cur?.followers === undefined ? undefined : cur.following ? Math.max(0, cur.followers - 1) : cur.followers;
      follows.seed(user.username, { following: false, followers });
    }
    void notifications.refresh();
    toast.success(blockedToast(user.username));
    onBlocked?.();
    onClose();
  };

  return (
    <div className="pf-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="pf-modal pf-block-dialog" role="dialog" aria-modal="true" aria-labelledby={`${uid}-title`} ref={ref}>
        <h2 id={`${uid}-title`}>{blockDialogTitle(user.username)}</h2>
        <ul className="pf-block-dialog__points">
          {BLOCK_DIALOG_POINTS.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
        <p className="pf-muted pf-small pf-block-dialog__note">{BLOCK_DIALOG_NOTE}</p>
        {error && <Alert>{error}</Alert>}
        <div className="pf-modal__actions">
          <button type="button" className="pf-btn pf-btn--ghost" data-block-cancel onClick={close} aria-disabled={busy || undefined}>
            {BLOCK_DIALOG_CANCEL}
          </button>
          <button
            type="button"
            className="pf-btn pf-btn--danger"
            onClick={() => void confirm()}
            aria-disabled={busy || undefined}
            aria-busy={busy || undefined}
          >
            {busy ? <Spinner size={14} decorative /> : null} {BLOCK_DIALOG_CONFIRM}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------- The block action on items (F042b, F040 spec section 0.10) ----------

/** The item a `Block` button sits on. */
export type BlockActionItem = { kind: BlockedItemKind; id: string };
/** Opens the app's block dialog for `user`, from `item`. */
export type BlockAction = (user: UserRef, item: BlockActionItem) => void;

const BlockActionContext = createContext<BlockAction | null>(null);

const NOOP_BLOCK_ACTION: BlockAction = () => {};

function placeholderButton(attr: string, value: string): HTMLElement | null {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(`[${attr}]`))) {
    if (el.getAttribute(attr) !== value) continue;
    const b = el.querySelector<HTMLElement>("button");
    if (b) return b;
  }
  return null;
}

/**
 * Section 0.10: the `Show` button of the placeholder that replaced the item (`[data-blocked-item]`), else the first
 * `Show` button of any placeholder for the user (`[data-blocked-user]`), else null.
 */
export function blockFocusTarget(username: string, item: BlockActionItem): HTMLElement | null {
  return placeholderButton("data-blocked-item", blockedItemKey(item.kind, item.id)) ?? placeholderButton("data-blocked-user", username.toLowerCase());
}

const nextFrame = (cb: () => void) => {
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => cb());
  else setTimeout(cb, 16);
};

type ActionState = { user: UserRef; item: BlockActionItem; open: boolean };

/**
 * F042b (F040 spec section 0.10): hosts the one block dialog of the app (items can't host it: they unmount when they
 * collapse). `useBlockAction()` opens it. Cancel, Escape and the backdrop return focus to the opener; after a block,
 * focus moves on the next animation frame (with `preventScroll`) to the placeholder's `Show` button
 * (`blockFocusTarget`), else to `#pf-main`. Must sit inside `BlocksProvider`, `FollowProvider`, the notifications and
 * toast providers.
 */
export function BlockActionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ActionState | null>(null);
  const open = useCallback<BlockAction>((user, item) => setState({ user, item, open: true }), []);
  const onClose = useCallback(() => setState((s) => (s && s.open ? { ...s, open: false } : s)), []);
  // Set by a successful block; acted on after the commit that closed the dialog (the store change that collapses
  // the items was made before the close, so it has rendered by then).
  const pendingFocus = useRef<ActionState | null>(null);
  const onBlocked = () => {
    pendingFocus.current = state;
  };
  const closed = !!state && !state.open;
  useEffect(() => {
    const done = pendingFocus.current;
    if (!closed || !done) return;
    pendingFocus.current = null;
    const { user, item } = done;
    nextFrame(() => {
      const target = blockFocusTarget(user.username, item);
      if (target) {
        target.focus({ preventScroll: true });
        return;
      }
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== document.body && active.isConnected) return;
      document.getElementById("pf-main")?.focus({ preventScroll: true });
    });
  }, [closed, state]);
  return (
    <BlockActionContext.Provider value={open}>
      {children}
      {state && (
        <BlockDialog
          open={state.open}
          user={state.user}
          onClose={onClose}
          onBlocked={onBlocked}
          // After a block, focus moves on the frame after the closing commit (the effect above).
          returnFocus={() => null}
        />
      )}
    </BlockActionContext.Provider>
  );
}

const ProfileBlockScopeContext = createContext<string | null>(null);

/**
 * F042b: the profile page of `userId`. Inside it, `BlockItemButton` renders nothing on that user's own items (the
 * profile header's Block covers them); items by other users keep theirs.
 */
export function ProfileBlockScope({ userId, children }: { userId: string; children: ReactNode }) {
  return <ProfileBlockScopeContext.Provider value={userId}>{children}</ProfileBlockScopeContext.Provider>;
}

/** Section 0.10: opens the app's block dialog; a no-op outside `BlockActionProvider`. */
export function useBlockAction(): BlockAction {
  return useContext(BlockActionContext) ?? NOOP_BLOCK_ACTION;
}

export type BlockItemButtonProps = {
  /** The item's author. */
  user: UserRef;
  kind: BlockedItemKind;
  /** The item's id (`data-blocked-item="{kind}:{id}"` on its placeholder). */
  id: string;
  /** `button`: a ghost small button (post cards); `link`: a link button (replies and comments). */
  variant: "button" | "link";
  className?: string;
};

/**
 * F056 section 0.7: the Block action of an item (`useBlockAction()(user, { kind, id })`), or null where Block isn't
 * offered: outside `BlockActionProvider`, blocks unsupported, signed out, the author's own profile scope
 * (`ProfileBlockScope`), your own item, or an author you already blocked (a revealed item).
 */
export function useBlockItemAction(user: UserRef, kind: BlockedItemKind, id: string): (() => void) | null {
  const action = useContext(BlockActionContext);
  const profileOwner = useContext(ProfileBlockScopeContext);
  const blocks = useBlocks();
  const { user: me } = useAuth();
  if (!action || !blocks.supported || !me) return null;
  if (profileOwner && profileOwner === user.id) return null;
  if (me.id === user.id || me.username.toLowerCase() === user.username.toLowerCase()) return null;
  if (blocks.isBlocked(user.id)) return null;
  return () => action(user, { kind, id });
}

/**
 * Section 0.10: `Block` on a post, a reply or a comment. Renders nothing signed out, when blocks aren't supported, on
 * your own item, when the author is already blocked (a revealed item), on the author's own profile page
 * (`ProfileBlockScope`) or outside `BlockActionProvider`.
 */
export function BlockItemButton({ user, kind, id, variant, className }: BlockItemButtonProps) {
  const block = useBlockItemAction(user, kind, id);
  if (!block) return null;
  const base = variant === "button" ? "pf-btn pf-btn--ghost pf-btn--sm" : "pf-linkbtn";
  return (
    <button
      type="button"
      className={className ? `${base} ${className}` : base}
      aria-label={blockActionLabel(user.username)}
      aria-haspopup="dialog"
      onClick={block}
    >
      {BLOCK_BUTTON_TEXT}
    </button>
  );
}

// ---------- The profile controls ----------

/**
 * F042 section 0.12: whether the profile shows its blocked view. A fresh `profile.blocked` is seeded into the store;
 * a block or unblock in this session wins over it. Always false for yourself, signed out and unsupported.
 */
export function useProfileBlocked(profile: UserProfileResponse, isMe: boolean): boolean {
  const blocks = useBlocks();
  const id = profile.user.id;
  const seed = blocks.seed;
  const supported = blocks.supported;
  useEffect(() => {
    if (supported && !isMe && typeof profile.blocked === "boolean") seed(id, profile.blocked);
  }, [profile, id, isMe, supported, seed]);
  if (!supported || isMe) return false;
  return blocks.peek(id) ?? profile.blocked === true;
}

export type BlockControlsProps = {
  user: UserRef;
  /** The profile's blocked view is showing (`useProfileBlocked`). */
  blocked: boolean;
  /** The follow state before a block (for the follow store update). */
  followState?: FollowState;
};

/**
 * F042 section 0.12: the profile's `Block` button (with its dialog) or, in the blocked view, `Unblock` (no
 * confirmation; focus then moves to `Block`). Renders nothing signed out, for yourself or when unsupported.
 */
export function BlockControls({ user, blocked, followState }: BlockControlsProps) {
  const blocks = useBlocks();
  const { user: me } = useAuth();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const focusBlock = useRef(false);
  const blockRef = useCallback((el: HTMLButtonElement | null) => {
    if (!el || !focusBlock.current) return;
    focusBlock.current = false;
    el.focus();
  }, []);

  if (!blocks.supported || !me || me.id === user.id) return null;

  const unblock = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await blocks.unblock(user);
      focusBlock.current = true;
      toast.success(unblockedToast(user.username));
    } catch (e) {
      toast.error(
        UNBLOCK_ERROR_TITLE,
        isApiError(e) && (e.status === 429 || e.code === "rate_limited") ? blockRateLimitText(e.retryAfter) : errorMessage(e),
      );
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      {blocked ? (
        <button
          type="button"
          className="pf-btn pf-btn--ghost pf-btn--sm pf-profile__unblock"
          aria-label={unblockButtonLabel(user.username)}
          aria-busy={busy || undefined}
          onClick={() => void unblock()}
        >
          {UNBLOCK_BUTTON_TEXT}
        </button>
      ) : (
        <button
          type="button"
          ref={blockRef}
          className="pf-btn pf-btn--ghost pf-btn--sm pf-profile__block"
          aria-label={blockButtonLabel(user.username)}
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          {BLOCK_BUTTON_TEXT}
        </button>
      )}
      <BlockDialog open={open} user={user} followState={followState} onClose={() => setOpen(false)} />
    </>
  );
}

// ---------- The blocked-profile notice ----------

export type BlockedNoticeProps = {
  username: string;
  /** `View profile` was pressed: the button is gone. */
  revealed: boolean;
  onView: () => void;
};

/** F042 section 0.12: `You blocked @{u}` with `View profile`, between the profile header and its sections. */
export function BlockedNotice({ username, revealed, onView }: BlockedNoticeProps) {
  return (
    <section className="pf-blocked-notice" aria-labelledby={BLOCKED_NOTICE_TITLE_ID}>
      <h2 id={BLOCKED_NOTICE_TITLE_ID} tabIndex={-1}>
        {blockedNoticeTitle(username)}
      </h2>
      <p>{BLOCKED_NOTICE_TEXT}</p>
      {!revealed && (
        <button type="button" className="pf-btn pf-btn--sm" onClick={onView}>
          {VIEW_PROFILE_TEXT}
        </button>
      )}
    </section>
  );
}
