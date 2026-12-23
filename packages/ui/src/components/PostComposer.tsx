// F030 section 0.11, rewritten for F038 + F039 (composer 2, spec F038 sections 0.11-0.14): text, up to 4 images
// with descriptions, an attachment picked here or from `?attach=`, and a device draft.
// Note: this file is kept ASCII-only on purpose (non-ASCII characters are built with String.fromCodePoint).

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
  type Ref,
} from "react";
import { useSearchParams } from "react-router-dom";
import { isApiError, type ApiClient } from "../api/client";
import type { CreatePostRequest, Post, PostAttachment, PostImageUpload, ScreenshotPostImage } from "../api/types";
import { useAuth } from "../context/auth";
import { useApi } from "../context/config";
import { useToast } from "../context/toast";
import { clearPostDraft, readPostDraft, writePostDraft, type PostDraft } from "../postDraft";
import {
  addPendingImage,
  pendingLeftovers,
  POST_PENDING_HEARTBEAT_MS,
  readPendingImages,
  removePendingImages,
  touchPendingImages,
} from "../postPending";
import {
  canSubmitPost,
  checkPostImageFile,
  normalizePostBody,
  POST_BODY_MAX,
  POST_COMPOSER_HINT,
  POST_IMAGE_TYPES,
  POST_IMAGES_FAILED_MESSAGE,
  POST_IMAGES_FULL_MESSAGE,
  POST_IMAGES_MAX,
  postLength,
  prefillTag,
  TAG_PARAM,
  validatePostBody,
  type PostAttachRef,
} from "../posts";
import { FROM_SCREENSHOTS_LABEL, SCREENSHOT_PARAM, SHOT_TILE_ADDING } from "../screenshotShare";
import { errorMessage, scrollBehavior } from "../util";
import { AltTextDialog } from "./AltTextDialog";
import { AttachDialog, type Attached } from "./AttachDialog";
import { Alert, Spinner } from "./common";
import { describedBy, useMentionAutocomplete } from "./MentionAutocomplete";
import { PostAttachmentCard } from "./PostAttachmentCard";
import { ScreenshotPickerDialog, type PickedScreenshot } from "./ScreenshotPickerDialog";

/** Re-exported for compatibility (the text lives in `posts.ts` since F038). */
export { POST_COMPOSER_HINT };
export type { Attached };

const ELLIPSIS = String.fromCodePoint(0x2026);
const DOT = String.fromCodePoint(0xb7);
const CROSS = String.fromCodePoint(0x2715);
const FRAME = String.fromCodePoint(0x1f5bc);
const CLIP = String.fromCodePoint(0x1f4ce);
const CAMERA = String.fromCodePoint(0x1f4f7);
const NBSP = String.fromCodePoint(0xa0);

/** Draft save delay after the last change (ms). */
export const POST_DRAFT_SAVE_DELAY_MS = 500;

const toAttachment = (a: Attached): PostAttachment =>
  a.type === "game" ? { type: "game", game: a.game, collection: null } : { type: "collection", game: null, collection: a.collection };

const attachRefOf = (a: Attached | null): PostAttachRef | null =>
  a ? (a.type === "game" ? { type: "game", id: a.game.id } : { type: "collection", id: a.collection.id }) : null;

export type PostComposerProps = {
  /** Called with the created post (after the field and attachment were cleared). */
  onPosted?: (post: Post) => void;
  /** F030 section 0.12: an attachment from `?attach=`; the composer loads the target itself. Null = none. */
  initialAttach?: PostAttachRef | null;
  /**
   * F051 section 0.7: a screenshot id from `?screenshot=`: added as an image once the signed-in user is known, then
   * the parameter is removed from the URL. Null = none.
   */
  initialScreenshot?: string | null;
  /**
   * F058 section 0.3: a tag from `?tag=` (already validated by `parseTagParam`): `#{tag} ` is added once the signed-in
   * user is known and any draft was restored, the field is focused, and the parameter is removed. Null = none.
   */
  initialTag?: string | null;
  /** The textarea (e.g. a focus target after the last post was deleted). */
  textareaRef?: Ref<HTMLTextAreaElement>;
};

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (!ref) return;
  if (typeof ref === "function") ref(value);
  else (ref as { current: T | null }).current = value;
}

// ---------- Image tiles ----------

export type PostImageTileState = "queued" | "uploading" | "ready" | "failed";

/** F051 section 0.6: where a tile's image comes from: a local file (uploaded) or one of your screenshots (copied by the server). */
export type PostImageTileSource = { kind: "file"; file: File } | { kind: "screenshot"; screenshotId: string; thumbUrl: string | null };

/** One image of the composer (spec section 0.11 "Tiles"). */
export type PostImageTile = {
  key: string;
  /** The file of a file tile; null for a screenshot tile (F051). New code reads `source`. */
  file: File | null;
  /** F051: the tile's source. */
  source: PostImageTileSource;
  state: PostImageTileState;
  /** 0-100 while uploading. */
  progress: number;
  /** `URL.createObjectURL(file)` until the upload succeeds (null where object URLs are unavailable). */
  objectUrl: string | null;
  /** The server's answer once `ready`. */
  upload: PostImageUpload | null;
  /** The failure message once `failed`. */
  error: string;
  /** The description ("" = none). */
  alt: string;
};

export type PostImageUploads = {
  tiles: PostImageTile[];
  /** Adds files in order; returns the first problem message (the files that fit are still added), or null. */
  add: (files: File[]) => string | null;
  /**
   * F051 section 0.6: adds screenshot tiles in order (the server copies each one). Returns `POST_IMAGES_FULL_MESSAGE`
   * when some don't fit (the ones that fit are still added), or null.
   */
  addScreenshots: (items: { id: string; thumbUrl: string | null }[]) => string | null;
  /** Removes a tile; a `ready` one is deleted on the server, an `uploading` one once its upload resolves. */
  remove: (key: string) => void;
  retry: (key: string) => void;
  setAlt: (key: string, alt: string) => void;
  /** Forgets every tile without server deletes (after a successful post). */
  clear: () => void;
  /**
   * Review 16, L4: the ready uploads are being posted by `p`. Until it settles, unmount and pagehide leave them alone;
   * then they are forgotten (success) or deleted if the composer has gone meanwhile (failure). Returns `p`.
   */
  track: <T>(p: Promise<T>) => Promise<T>;
  /** The server no longer has this tile's upload (expired or evicted): it becomes `failed` with `message` and Retry. */
  expire: (key: string, message: string) => void;
};

let tileSeq = 0;

/**
 * Upload ids of this page that must not be swept as leftovers: held by a mounted composer's tiles, or by a post in
 * flight (review 16, M1/L4). Shared by every composer of the page.
 */
const heldIds = new Set<string>();

/** The old 8-pending cap answer (`You have 8 images waiting to be posted; ...`). */
const isPendingCapError = (e: unknown) => isApiError(e) && e.status === 422 && /waiting to be posted/i.test(e.message);

/** `Image {k} is no longer available; upload it again` (POST /api/posts step 8): k, else null. */
export function unavailableImageIndex(e: unknown): number | null {
  if (!isApiError(e) || e.status !== 422) return null;
  const m = /^Image (\d+) is no longer available/.exec(e.message);
  return m ? Number(m[1]) : null;
}

function createObjectUrl(file: Blob): string | null {
  try {
    return typeof URL !== "undefined" && typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : null;
  } catch {
    return null;
  }
}

/** A fresh object URL for a file tile's preview (screenshot tiles have none). */
const tileObjectUrl = (t: PostImageTile): string | null => t.objectUrl ?? (t.source.kind === "file" ? createObjectUrl(t.source.file) : null);

function revokeObjectUrl(url: string | null) {
  if (!url) return;
  try {
    if (typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(url);
  } catch {
    /* ignore */
  }
}

/**
 * The composer's image tiles. Uploads run one at a time in the order added. On unmount every tile that has, or later
 * gets, a server id is deleted (best effort) and object URLs are revoked; uploads being posted wait for the post
 * (review 16, L4).
 *
 * Review 16, M1: with `opts.userId`, upload ids are also kept in `localStorage` (`postPending.ts`) until deleted or
 * posted. On pagehide the unposted ones are deleted with `keepalive` (and re-uploaded should the page come back from
 * the back/forward cache); on mount the leftovers of an earlier page (reload, closed tab, crash) are deleted.
 */
export function usePostImageUploads(
  api: ApiClient,
  events: {
    onUploaded?: (k: number) => void;
    onFailed?: (k: number, message: string) => void;
    /** F051: a screenshot tile is ready (`res` is the server's answer). */
    onShared?: (screenshotId: string, res: ScreenshotPostImage) => void;
  } = {},
  opts: { userId?: string } = {},
): PostImageUploads {
  const [tiles, setTiles] = useState<PostImageTile[]>([]);
  const tilesRef = useRef<PostImageTile[]>([]);
  tilesRef.current = tiles;
  const eventsRef = useRef(events);
  eventsRef.current = events;
  const userId = opts.userId ?? "";
  const userRef = useRef(userId);
  userRef.current = userId;
  const running = useRef<string | null>(null);
  const removed = useRef(new Set<string>());
  const mounted = useRef(true);
  const [kick, setKick] = useState(0);
  /** The upload ids of the post in flight (see `track`). */
  const posting = useRef<ReadonlySet<string> | null>(null);
  /** Between pagehide and pageshow. */
  const hidden = useRef(false);
  /** Tiles whose upload was deleted on pagehide: re-uploaded if the page is restored. */
  const requeue = useRef(new Set<string>());
  const sweepRef = useRef<(() => void) | null>(null);

  const update = useCallback((key: string, patch: Partial<PostImageTile>) => {
    setTiles((list) => list.map((t) => (t.key === key ? { ...t, ...patch } : t)));
  }, []);

  /** Deletes an upload on the server; its pending entry goes once the server confirms (204) or doesn't know it (404). */
  const dropServer = useCallback(
    (id: string, keepalive = false) => {
      heldIds.delete(id);
      const uid = userRef.current;
      try {
        Promise.resolve(keepalive ? api.deletePostImage(id, { keepalive: true }) : api.deletePostImage(id)).then(
          () => removePendingImages(uid, [id]),
          (e: unknown) => {
            if (isApiError(e) && e.status === 404) removePendingImages(uid, [id]);
          },
        );
      } catch {
        /* best effort */
      }
    },
    [api],
  );

  /** Pagehide: the ids are deleted now (keepalive), marked as leftovers, and their tiles re-uploaded on a restore. */
  const dropOnHide = useCallback(
    (ids: ReadonlySet<string>) => {
      const gone: string[] = [];
      for (const t of tilesRef.current)
        if (t.upload && ids.has(t.upload.id)) {
          gone.push(t.upload.id);
          requeue.current.add(t.key);
        }
      touchPendingImages(userRef.current, gone, 0);
      for (const id of gone) dropServer(id, true);
    },
    [dropServer],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const inFlight = posting.current;
      for (const t of tilesRef.current) {
        // A post in flight settles these (L4).
        if (t.upload && !inFlight?.has(t.upload.id)) dropServer(t.upload.id);
        revokeObjectUrl(t.objectUrl);
      }
    };
  }, [dropServer]);

  // M1: delete the leftovers of earlier pages (and of this page's earlier composers) on mount. Another tab's uploads
  // are left alone while it keeps them fresh; look again once they would be stale.
  useEffect(() => {
    if (!userId) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const sweep = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      const { ids, recheckIn } = pendingLeftovers(readPendingImages(userId), heldIds);
      for (const id of ids) dropServer(id);
      if (recheckIn !== null) timer = setTimeout(sweep, recheckIn + 1000);
    };
    sweepRef.current = sweep;
    sweep();
    return () => {
      if (timer) clearTimeout(timer);
      if (sweepRef.current === sweep) sweepRef.current = null;
    };
  }, [userId, dropServer]);

  // M1: keep this page's pending entries fresh while the tiles hold them.
  const heldKey = tiles
    .map((t) => t.upload?.id ?? "")
    .filter(Boolean)
    .join(" ");
  useEffect(() => {
    if (!heldKey) return;
    const ids = heldKey.split(" ");
    const timer = setInterval(() => {
      if (!hidden.current) touchPendingImages(userRef.current, ids);
    }, POST_PENDING_HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [heldKey]);

  // M1: pagehide deletes the unposted uploads (React runs no unmount cleanup on a reload or a tab close). A post in
  // flight keeps its uploads until it settles (L4). A page restored from the back/forward cache uploads them again.
  useEffect(() => {
    const onHide = () => {
      hidden.current = true;
      const inFlight = posting.current;
      const ids = new Set<string>();
      for (const t of tilesRef.current) if (t.state === "ready" && t.upload && !inFlight?.has(t.upload.id)) ids.add(t.upload.id);
      dropOnHide(ids);
    };
    const onShow = (e: PageTransitionEvent) => {
      hidden.current = false;
      const keys = requeue.current;
      requeue.current = new Set();
      if (!e.persisted || !keys.size) return;
      setTiles((list) =>
        list.map((t) =>
          keys.has(t.key) && t.upload
            ? { ...t, state: "queued", progress: 0, upload: null, error: "", objectUrl: tileObjectUrl(t) }
            : t,
        ),
      );
    };
    window.addEventListener("pagehide", onHide);
    window.addEventListener("pageshow", onShow);
    return () => {
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("pageshow", onShow);
    };
  }, [dropOnHide]);

  // The upload queue: start the first queued tile when nothing is uploading.
  useEffect(() => {
    if (running.current) return;
    const next = tiles.find((t) => t.state === "queued");
    if (!next) return;
    const key = next.key;
    running.current = key;
    update(key, { state: "uploading", progress: 0, error: "" });
    const position = () => tilesRef.current.findIndex((t) => t.key === key) + 1;
    const source = next.source;
    // F051 section 0.6: both kinds share the queue; a screenshot tile asks the server to copy it (no progress).
    const request: Promise<PostImageUpload> =
      source.kind === "screenshot"
        ? api.postImageFromScreenshot(source.screenshotId)
        : api.uploadPostImage(source.file, (p) => {
            if (removed.current.has(key) || !mounted.current) return;
            const pct = Math.max(0, Math.min(100, Math.round((Number(p?.fraction) || 0) * 100)));
            update(key, { progress: pct });
          });
    request.then(
        (res) => {
          running.current = null;
          const id = res && typeof res.id === "string" ? res.id : null;
          if (id) addPendingImage(userRef.current, id);
          if (removed.current.has(key) || !mounted.current) {
            if (id) dropServer(id);
            if (mounted.current) setKick((n) => n + 1);
            return;
          }
          if (id) heldIds.add(id);
          const tile = tilesRef.current.find((t) => t.key === key);
          revokeObjectUrl(tile?.objectUrl ?? null);
          if (source.kind === "screenshot") {
            const raw = res as Partial<ScreenshotPostImage>;
            const shared: ScreenshotPostImage = {
              ...res,
              alt: typeof raw.alt === "string" ? raw.alt : "",
              gameId: typeof raw.gameId === "string" && raw.gameId ? raw.gameId : null,
            };
            // The caption is the default description; one typed earlier (before an expiry and Retry) wins.
            setTiles((list) =>
              list.map((t) => (t.key === key ? { ...t, state: "ready", progress: 100, upload: res, objectUrl: null, alt: t.alt || shared.alt } : t)),
            );
            eventsRef.current.onUploaded?.(position());
            eventsRef.current.onShared?.(source.screenshotId, shared);
          } else {
            update(key, { state: "ready", progress: 100, upload: res, objectUrl: null });
            eventsRef.current.onUploaded?.(position());
          }
          // Finished while the page was hidden: treat it as the pagehide would have.
          if (id && hidden.current) {
            requeue.current.add(key);
            touchPendingImages(userRef.current, [id], 0);
            dropServer(id, true);
          }
        },
        (err) => {
          running.current = null;
          if (removed.current.has(key) || !mounted.current) {
            if (mounted.current) setKick((n) => n + 1);
            return;
          }
          // The old pending cap (an older server): free what earlier pages left behind, so Retry can work.
          if (isPendingCapError(err)) sweepRef.current?.();
          const message = errorMessage(err);
          update(key, { state: "failed", error: message });
          eventsRef.current.onFailed?.(position(), message);
        },
      );
  }, [api, tiles, kick, update, dropServer]);

  const add = useCallback((files: File[]): string | null => {
    let problem: string | null = null;
    const accepted: PostImageTile[] = [];
    let room = POST_IMAGES_MAX - tilesRef.current.length;
    for (const file of files) {
      const msg = checkPostImageFile(file);
      if (msg) {
        problem ??= msg;
        continue;
      }
      if (room <= 0) {
        problem ??= POST_IMAGES_FULL_MESSAGE;
        continue;
      }
      room--;
      tileSeq += 1;
      accepted.push({
        key: `t${tileSeq}`,
        file,
        source: { kind: "file", file },
        state: "queued",
        progress: 0,
        objectUrl: createObjectUrl(file),
        upload: null,
        error: "",
        alt: "",
      });
    }
    if (accepted.length) {
      tilesRef.current = [...tilesRef.current, ...accepted];
      setTiles((list) => [...list, ...accepted]);
    }
    return problem;
  }, []);

  const addScreenshots = useCallback((items: { id: string; thumbUrl: string | null }[]): string | null => {
    let problem: string | null = null;
    const accepted: PostImageTile[] = [];
    let room = POST_IMAGES_MAX - tilesRef.current.length;
    for (const item of items) {
      if (!item || typeof item.id !== "string" || !item.id) continue;
      if (room <= 0) {
        problem ??= POST_IMAGES_FULL_MESSAGE;
        continue;
      }
      room--;
      tileSeq += 1;
      accepted.push({
        key: `t${tileSeq}`,
        file: null,
        source: { kind: "screenshot", screenshotId: item.id, thumbUrl: typeof item.thumbUrl === "string" && item.thumbUrl ? item.thumbUrl : null },
        state: "queued",
        progress: 0,
        objectUrl: null,
        upload: null,
        error: "",
        alt: "",
      });
    }
    if (accepted.length) {
      tilesRef.current = [...tilesRef.current, ...accepted];
      setTiles((list) => [...list, ...accepted]);
    }
    return problem;
  }, []);

  const remove = useCallback(
    (key: string) => {
      const tile = tilesRef.current.find((t) => t.key === key);
      if (!tile) return;
      removed.current.add(key);
      if (tile.state === "ready" && tile.upload) dropServer(tile.upload.id);
      revokeObjectUrl(tile.objectUrl);
      tilesRef.current = tilesRef.current.filter((t) => t.key !== key);
      setTiles((list) => list.filter((t) => t.key !== key));
    },
    [dropServer],
  );

  const retry = useCallback((key: string) => update(key, { state: "queued", progress: 0, error: "" }), [update]);
  const setAlt = useCallback((key: string, alt: string) => update(key, { alt }), [update]);

  const clear = useCallback(() => {
    for (const t of tilesRef.current) {
      revokeObjectUrl(t.objectUrl);
      if (t.upload) heldIds.delete(t.upload.id);
    }
    tilesRef.current = [];
    setTiles([]);
  }, []);

  const track = useCallback(
    <T,>(p: Promise<T>): Promise<T> => {
      const ids = new Set<string>();
      for (const t of tilesRef.current) if (t.state === "ready" && t.upload) ids.add(t.upload.id);
      posting.current = ids;
      const settle = () => {
        if (posting.current === ids) posting.current = null;
      };
      p.then(
        () => {
          settle();
          // Posted: no longer pending (the key goes once nothing else is in it).
          for (const id of ids) heldIds.delete(id);
          removePendingImages(userRef.current, [...ids]);
        },
        () => {
          settle();
          // Failed: the tiles keep their uploads, unless the composer or the page has gone meanwhile.
          if (!mounted.current) for (const id of ids) dropServer(id);
          else if (hidden.current) dropOnHide(ids);
        },
      );
      return p;
    },
    [dropServer, dropOnHide],
  );

  const expire = useCallback(
    (key: string, message: string) => {
      const tile = tilesRef.current.find((t) => t.key === key);
      if (!tile) return;
      if (tile.upload) dropServer(tile.upload.id);
      update(key, { state: "failed", error: message, progress: 0, upload: null, objectUrl: tileObjectUrl(tile) });
    },
    [dropServer, update],
  );

  return { tiles, add, addScreenshots, remove, retry, setAlt, clear, track, expire };
}

// ---------- The composer ----------

/** F030 section 0.11 + F038 sections 0.11-0.14: the "New post" form on your own Posts section. */
export function PostComposer({ onPosted, initialAttach = null, initialScreenshot = null, initialTag = null, textareaRef }: PostComposerProps) {
  const api = useApi();
  const toast = useToast();
  const { user } = useAuth();
  const userId = user?.id ?? "";
  const [, setParams] = useSearchParams();
  const uid = useId();
  const [text, setText] = useState("");
  const [attached, setAttached] = useState<Attached | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draftShown, setDraftShown] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [shotsOpen, setShotsOpen] = useState(false);
  const [altFor, setAltFor] = useState<string | null>(null);
  const [status, setStatus] = useState({ text: "", seq: 0 });
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const tilesListRef = useRef<HTMLUListElement>(null);
  const removedAt = useRef<number | null>(null);
  /** Bumped by every attachment change, so a late load can't overwrite a newer choice. */
  const attachSeq = useRef(0);
  /** F051 section 0.4: the `?screenshot=` id whose game may be attached once its tile is ready (null = none). */
  const shareAttachFor = useRef<string | null>(null);
  const attachingRef = useRef(false);
  attachingRef.current = attaching;

  const announce = (t: string) => setStatus((s) => ({ text: t, seq: s.seq + 1 }));
  const images = usePostImageUploads(
    api,
    {
      onUploaded: (k) => announce(`Image ${k} uploaded.`),
      onFailed: (k, message) => announce(`Image ${k} didn't upload: ${message}`),
      onShared: (screenshotId, res) => {
        if (shareAttachFor.current !== screenshotId) return;
        shareAttachFor.current = null;
        // Only with no attachment (picked, restored or loading); `?attach=` was checked when the id arrived.
        if (!res.gameId || latest.current.attached || attachingRef.current) return;
        loadAttach({ type: "game", id: res.gameId }, "share");
      },
    },
    { userId },
  );
  const tiles = images.tiles;

  const n = postLength(text);
  const over = n > POST_BODY_MAX;
  const countId = `${uid}-count`;
  const hintId = `${uid}-hint`;
  const showHint = !attached && tiles.length === 0;
  const ready = tiles.filter((t) => t.state === "ready").length;
  const pending = tiles.filter((t) => t.state === "queued" || t.state === "uploading").length;
  const full = tiles.length >= POST_IMAGES_MAX;
  const canPost = canSubmitPost({ length: n, ready, pending, busy, attaching });

  // ----- Drafts (section 0.14) -----
  const latest = useRef({ text, attached });
  latest.current = { text, attached };
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  const saveNow = useCallback(() => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    // Never write after logout (the provider cleared the draft and the token before this composer unmounted).
    const id = userIdRef.current;
    if (!id || !api.token) return;
    writePostDraft(id, { body: latest.current.text, attach: attachRefOf(latest.current.attached) });
  }, [api]);

  const scheduleSave = useCallback(() => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null;
      saveNow();
    }, POST_DRAFT_SAVE_DELAY_MS);
  }, [saveNow]);

  const cancelSave = () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
  };

  // Flush a pending save on pagehide and on unmount.
  const flushRef = useRef(() => {});
  flushRef.current = () => {
    if (saveTimer.current) saveNow();
  };
  useEffect(() => {
    const onPageHide = () => flushRef.current();
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      flushRef.current();
    };
  }, []);

  const dropAttachParam = () =>
    setParams(
      (prev) => {
        if (!prev.has("attach")) return prev;
        const next = new URLSearchParams(prev);
        next.delete("attach");
        return next;
      },
      { replace: true },
    );

  const focusInput = () => inputRef.current?.focus();

  /**
   * Loads an attachment target. `"draft"` (a restored draft): no message, no focus or scroll, and a failure drops the
   * attachment and saves the draft without it. `"share"` (F051 section 0.4, the game of a `?screenshot=` image): no
   * message, no focus or scroll; a failure attaches nothing. `"param"` (`?attach=`): F030 section 0.12.
   */
  const loadAttach = (ref: PostAttachRef, mode: "draft" | "param" | "share"): (() => void) => {
    const silent = mode !== "param";
    let alive = true;
    const seq = ++attachSeq.current;
    const current = () => alive && seq === attachSeq.current;
    const { type, id } = ref;
    setAttaching(true);
    setAttached(null);
    if (!silent) setError(null);
    const fail = (message: string) => {
      setAttaching(false);
      if (mode === "share") return;
      if (silent) {
        latest.current = { ...latest.current, attached: null };
        saveNow();
        return;
      }
      setError(message);
      dropAttachParam();
    };
    const done = (a: Attached) => {
      setAttaching(false);
      setAttached(a);
      if (mode === "draft") return;
      latest.current = { ...latest.current, attached: a };
      scheduleSave();
      if (mode === "share") return;
      focusInput();
      const form = formRef.current;
      if (form && typeof form.scrollIntoView === "function") form.scrollIntoView({ block: "nearest", behavior: scrollBehavior() });
    };
    const notFound = type === "game" ? "That game isn't available." : "That collection isn't available.";
    const onError = (e: unknown) => {
      if (!current()) return;
      fail(isApiError(e) && e.status === 404 ? notFound : errorMessage(e));
    };
    if (type === "game") {
      api.getGame(id).then((g) => {
        if (!current()) return;
        if (!g || typeof g.id !== "string") fail(notFound);
        else if (g.published === false) fail("Only published games can be attached.");
        else done({ type: "game", game: g });
      }, onError);
    } else {
      api.getCollection(id).then((c) => {
        if (!current()) return;
        if (!c || typeof c.id !== "string") fail(notFound);
        else if (c.visibility === "private") fail("Only public collections can be attached.");
        else done({ type: "collection", collection: c });
      }, onError);
    }
    return () => {
      alive = false;
      if (seq === attachSeq.current) setAttaching(false);
    };
  };

  // Restore the draft on mount, when the field is empty. `?attach=` wins over the draft's attachment. The draft is
  // read once (a StrictMode re-run only restarts the attachment load).
  // It waits for the signed-in user when the composer mounts before the session check has answered.
  const restored = useRef<PostDraft | null | undefined>(undefined);
  useEffect(() => {
    if (!userId) return;
    if (restored.current === undefined) {
      restored.current = !latest.current.text ? readPostDraft(userId) : null;
      const d = restored.current;
      if (!d) return;
      setText(d.body);
      latest.current = { ...latest.current, text: d.body };
      setDraftShown(true);
    }
    const d = restored.current;
    if (d && d.attach && !initialAttach && !latest.current.attached) return loadAttach(d.attach, "draft");
    // Once per user (a user switch remounts the profile page).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  // Load the `?attach=` target. A null value (e.g. after `?attach` was removed) keeps the current attachment.
  const attachKey = initialAttach ? `${initialAttach.type}:${initialAttach.id}` : null;
  useEffect(() => {
    if (!initialAttach) return;
    return loadAttach(initialAttach, "param");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, attachKey]);

  // F051 section 0.7: `?screenshot=` adds that screenshot once the signed-in user is known, then leaves the URL
  // (replace), so a reload or Back doesn't add it twice. Once per id (a StrictMode re-run does nothing).
  const shotHandled = useRef<string | null>(null);
  useEffect(() => {
    if (!initialScreenshot) {
      shotHandled.current = null;
      return;
    }
    if (!userId || shotHandled.current === initialScreenshot) return;
    shotHandled.current = initialScreenshot;
    if (images.tiles.length >= POST_IMAGES_MAX) setError(POST_IMAGES_FULL_MESSAGE);
    else {
      const problem = images.addScreenshots([{ id: initialScreenshot, thumbUrl: null }]);
      if (problem) setError(problem);
      // Section 0.4: `?attach=` wins over the screenshot's game.
      shareAttachFor.current = initialAttach ? null : initialScreenshot;
    }
    setParams(
      (prev) => {
        if (!prev.has(SCREENSHOT_PARAM)) return prev;
        const next = new URLSearchParams(prev);
        next.delete(SCREENSHOT_PARAM);
        return next;
      },
      { replace: true },
    );
    focusInput();
    const form = formRef.current;
    if (form && typeof form.scrollIntoView === "function") form.scrollIntoView({ block: "nearest", behavior: scrollBehavior() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, initialScreenshot]);

  // F058 section 0.3: `?tag=` adds `#{tag} ` (prefillTag) after the draft restore above, focuses the field with the
  // caret after it, then leaves the URL (replace). Once per tag value (a StrictMode re-run does nothing). It writes no
  // draft by itself: the next edit does, through the normal change path.
  const tagHandled = useRef<string | null>(null);
  /** The caret to set once the textarea shows the prefilled text (-1 = the end). */
  const pendingCaret = useRef<number | null>(null);
  const applyPendingCaret = () => {
    const el = inputRef.current;
    const at = pendingCaret.current;
    if (!el || at === null || el.value !== latest.current.text) return;
    pendingCaret.current = null;
    const c = at < 0 ? el.value.length : Math.min(at, el.value.length);
    if (document.activeElement !== el) el.focus();
    el.setSelectionRange(c, c);
  };
  useEffect(() => {
    if (!initialTag) {
      tagHandled.current = null;
      return;
    }
    if (!userId || tagHandled.current === initialTag) return;
    tagHandled.current = initialTag;
    const res = prefillTag(latest.current.text, initialTag);
    if (res) {
      setText(res.text);
      latest.current = { ...latest.current, text: res.text };
    }
    pendingCaret.current = res ? res.caret : -1;
    setParams(
      (prev) => {
        if (!prev.has(TAG_PARAM)) return prev;
        const next = new URLSearchParams(prev);
        next.delete(TAG_PARAM);
        return next;
      },
      { replace: true },
    );
    focusInput();
    // Unchanged text: the caret can go now; else the layout effect below sets it after the render that shows the text.
    applyPendingCaret();
    const form = formRef.current;
    if (form && typeof form.scrollIntoView === "function") form.scrollIntoView({ block: "nearest", behavior: scrollBehavior() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, initialTag]);
  useLayoutEffect(() => {
    applyPendingCaret();
  });

  // Focus after a tile was removed: the remove button now at that position, else the previous one, else Add images.
  useLayoutEffect(() => {
    const at = removedAt.current;
    if (at === null) return;
    removedAt.current = null;
    const buttons = tilesListRef.current?.querySelectorAll<HTMLButtonElement>("[data-tile-remove]");
    const target = buttons?.[at] ?? buttons?.[at - 1] ?? addRef.current;
    target?.focus();
  });

  const submit = async () => {
    if (!canPost) return;
    if (tiles.some((t) => t.state === "failed")) {
      setError(POST_IMAGES_FAILED_MESSAGE);
      return;
    }
    const problem = validatePostBody(text);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    const req: CreatePostRequest = { body: normalizePostBody(text) };
    if (attached?.type === "game") req.gameId = attached.game.id;
    else if (attached?.type === "collection") req.collectionId = attached.collection.id;
    const posted = tiles.filter((t) => t.state === "ready" && t.upload);
    const refs = posted.map((t) => ({ id: t.upload!.id, alt: t.alt }));
    if (refs.length) req.images = refs;
    try {
      // L4: leaving now must not delete these uploads before the server has attached them.
      const post = await images.track(api.createPost(req));
      setBusy(false);
      cancelSave();
      setText("");
      setAttached(null);
      attachSeq.current++;
      latest.current = { text: "", attached: null };
      images.clear();
      if (userId) clearPostDraft(userId);
      setDraftShown(false);
      dropAttachParam();
      onPosted?.(post);
      toast.success("Post published");
      focusInput();
    } catch (err) {
      setBusy(false);
      // The server dropped that upload (expired, or evicted by the pending cap): offer Retry on its tile.
      const k = unavailableImageIndex(err);
      const gone = k !== null ? posted[k - 1] : undefined;
      if (gone) images.expire(gone.key, errorMessage(err));
      setError(errorMessage(err));
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submit();
  };

  const changeText = (value: string) => {
    setText(value);
    latest.current = { ...latest.current, text: value };
    scheduleSave();
    if (error) setError(null);
  };

  // F046 section 0.10: username suggestions after `@`; F054 section 0.10: game tags after `#`.
  const mention = useMentionAutocomplete({ textareaRef: inputRef, value: text, onChange: changeText, tags: true });

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mention.handleKeyDown(e)) return;
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void submit();
    }
  };

  const addFiles = (files: File[]) => {
    if (!files.length) return;
    const problem = images.add(files);
    setError(problem);
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const data = e.clipboardData;
    const files = data && data.files ? Array.from(data.files) : [];
    if (!files.length) return;
    if (!data.getData("text/plain")) e.preventDefault();
    addFiles(files);
  };

  const onPickFiles = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = "";
    addFiles(files);
  };

  const onAddImages = () => {
    if (full) {
      setError(POST_IMAGES_FULL_MESSAGE);
      return;
    }
    fileRef.current?.click();
  };

  // F051 section 0.5: the `Add images` rule for `From screenshots`.
  const onFromScreenshots = () => {
    if (full) {
      setError(POST_IMAGES_FULL_MESSAGE);
      return;
    }
    setShotsOpen(true);
  };

  const onScreenshotsPicked = (items: PickedScreenshot[]) => {
    if (!items.length) return;
    setError(images.addScreenshots(items));
  };

  const removeTile = (key: string) => {
    const at = tiles.findIndex((t) => t.key === key);
    if (at < 0) return;
    removedAt.current = at;
    images.remove(key);
  };

  const removeAttachment = () => {
    attachSeq.current++;
    setAttached(null);
    latest.current = { ...latest.current, attached: null };
    scheduleSave();
    dropAttachParam();
    focusInput();
  };

  const onAttachPicked = (a: Attached) => {
    attachSeq.current++;
    setAttaching(false);
    setAttached(a);
    setError(null);
    latest.current = { ...latest.current, attached: a };
    scheduleSave();
    dropAttachParam();
  };

  const discardDraft = () => {
    cancelSave();
    attachSeq.current++;
    setAttaching(false);
    setText("");
    setAttached(null);
    latest.current = { text: "", attached: null };
    if (userId) clearPostDraft(userId);
    dropAttachParam();
    setDraftShown(false);
    focusInput();
  };

  const altTile = altFor ? tiles.find((t) => t.key === altFor) : undefined;
  const altIndex = altTile ? tiles.indexOf(altTile) + 1 : 0;
  const previewOf = (t: PostImageTile) => {
    if (t.upload) return api.url(t.upload.thumbUrl);
    // F051: a screenshot tile shows the screenshot's thumbnail until ready (none from `?screenshot=`).
    if (t.source.kind === "screenshot") return t.source.thumbUrl ? api.url(t.source.thumbUrl) : null;
    return t.objectUrl;
  };
  const sharedIds = tiles.flatMap((t) => (t.source.kind === "screenshot" ? [t.source.screenshotId] : []));

  const form = (
    <form className="pf-panel pf-post-composer" aria-label="New post" onSubmit={onSubmit} ref={formRef} noValidate>
      <label className="pf-sr-only" htmlFor={`${uid}-text`}>
        Post text
      </label>
      <div className="pf-mention-field">
        <textarea
          id={`${uid}-text`}
          ref={(el) => {
            inputRef.current = el;
            assignRef(textareaRef, el);
          }}
          className="pf-input pf-post-composer__input"
          rows={3}
          value={text}
          placeholder={`Share an update with your followers${ELLIPSIS}`}
          {...mention.textareaProps}
          aria-describedby={describedBy(countId, showHint && hintId, mention.hintId)}
          onChange={(e) => changeText(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
        {mention.list}
      </div>
      {mention.hint}
      {draftShown && (
        <p className="pf-post-composer__draft pf-muted pf-small">
          Draft restored.{" "}
          <button type="button" className="pf-linkbtn" onClick={discardDraft}>
            Discard draft
          </button>
        </p>
      )}
      {attaching && (
        <p className="pf-post-composer__attaching pf-muted pf-small" role="status">
          <Spinner size={12} label="Loading attachment" /> {`Loading attachment${ELLIPSIS}`}
        </p>
      )}
      {tiles.length > 0 && (
        <ul className="pf-post-composer__images" aria-label="Images" ref={tilesListRef}>
          {tiles.map((t, i) => {
            const k = i + 1;
            const src = previewOf(t);
            return (
              <li key={t.key} className="pf-post-composer__image" data-state={t.state}>
                <span className="pf-post-composer__media">
                  {src ? <img src={src} alt="" /> : null}
                  {t.state === "queued" && <span className="pf-post-composer__state">{`Waiting${ELLIPSIS}`}</span>}
                  {t.state === "uploading" && t.source.kind === "screenshot" && <span className="pf-post-composer__state">{SHOT_TILE_ADDING}</span>}
                  {t.state === "uploading" && t.source.kind === "file" && (
                    <span className="pf-post-composer__state">
                      {`Uploading${ELLIPSIS} ${t.progress}%`}
                      <span className="pf-post-composer__progress" style={{ width: `${t.progress}%` }} aria-hidden="true" />
                    </span>
                  )}
                  {t.state === "ready" && t.alt ? (
                    <span className="pf-post-composer__alt" aria-hidden="true">
                      ALT
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className="pf-post-composer__remove"
                    aria-label={`Remove image ${k}`}
                    data-tile-remove=""
                    onClick={() => removeTile(t.key)}
                  >
                    {CROSS}
                  </button>
                </span>
                {t.state === "failed" && (
                  <span className="pf-post-composer__error pf-small" title={t.error}>
                    {t.error}{" "}
                    <button type="button" className="pf-linkbtn" aria-label={`Retry uploading image ${k}`} onClick={() => images.retry(t.key)}>
                      Retry
                    </button>
                  </span>
                )}
                {t.state === "ready" && (
                  <button
                    type="button"
                    className="pf-linkbtn pf-post-composer__describe"
                    aria-haspopup="dialog"
                    aria-label={t.alt ? `Edit description of image ${k}` : `Add description to image ${k}`}
                    onClick={() => setAltFor(t.key)}
                  >
                    {t.alt ? "Edit description" : "Add description"}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {attached && (
        <div className="pf-post-composer__attachment">
          <PostAttachmentCard attachment={toAttachment(attached)} />
          <button type="button" className="pf-btn pf-btn--ghost pf-btn--sm" aria-label="Remove attachment" onClick={removeAttachment}>
            {`${CROSS} Remove`}
          </button>
        </div>
      )}
      {showHint && (
        <p className="pf-field__hint" id={hintId}>
          {POST_COMPOSER_HINT}
        </p>
      )}
      {error && <Alert>{error}</Alert>}
      <div className="pf-post-composer__foot">
        <div className="pf-post-composer__tools">
          <button type="button" className="pf-btn pf-btn--ghost pf-btn--sm" ref={addRef} aria-disabled={full ? "true" : undefined} onClick={onAddImages}>
            <span aria-hidden="true">{FRAME}</span> Add images
          </button>
          <button type="button" className="pf-btn pf-btn--ghost pf-btn--sm" aria-haspopup="dialog" onClick={() => setAttachOpen(true)}>
            <span aria-hidden="true">{CLIP}</span> {attached ? "Change attachment" : "Attach"}
          </button>
          <button
            type="button"
            className="pf-btn pf-btn--ghost pf-btn--sm"
            aria-haspopup="dialog"
            aria-disabled={full ? "true" : undefined}
            onClick={onFromScreenshots}
          >
            <span aria-hidden="true">{CAMERA}</span> {FROM_SCREENSHOTS_LABEL}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept={POST_IMAGE_TYPES.join(",")}
            multiple
            className="pf-sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={onPickFiles}
          />
        </div>
        <span className={`pf-post-composer__count${over ? " is-over" : ""}`} id={countId}>
          {over ? `${n} / ${POST_BODY_MAX} ${DOT} ${n - POST_BODY_MAX} too many` : `${n} / ${POST_BODY_MAX}`}
        </span>
        <button type="submit" className="pf-btn pf-btn--primary" disabled={!canPost} aria-busy={busy || undefined}>
          {busy ? <Spinner size={14} decorative /> : null} Post
        </button>
      </div>
      <p className="pf-sr-only" role="status" aria-live="polite">
        {status.text ? `${status.text}${status.seq % 2 ? "" : NBSP}` : ""}
      </p>
    </form>
  );

  // The dialogs sit outside the form: no nested forms, and Enter in their fields never submits the post.
  return (
    <>
      {form}
      {attachOpen && (
        <AttachDialog current={attached} onAttach={onAttachPicked} onClose={() => setAttachOpen(false)} attachedFocus={() => inputRef.current} />
      )}
      {shotsOpen && (
        <ScreenshotPickerDialog
          room={POST_IMAGES_MAX - tiles.length}
          addedIds={sharedIds}
          onAdd={onScreenshotsPicked}
          onClose={() => setShotsOpen(false)}
        />
      )}
      {altTile && (
        <AltTextDialog
          index={altIndex}
          previewUrl={previewOf(altTile)}
          initialAlt={altTile.alt}
          onSave={(alt) => images.setAlt(altTile.key, alt)}
          onClose={() => setAltFor(null)}
        />
      )}
    </>
  );
}
