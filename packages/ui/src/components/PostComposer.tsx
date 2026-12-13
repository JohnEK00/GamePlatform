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
import type { CreatePostRequest, Post, PostAttachment, PostImageUpload } from "../api/types";
import { useAuth } from "../context/auth";
import { useApi } from "../context/config";
import { useToast } from "../context/toast";
import { clearPostDraft, readPostDraft, writePostDraft, type PostDraft } from "../postDraft";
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
  validatePostBody,
  type PostAttachRef,
} from "../posts";
import { errorMessage, scrollBehavior } from "../util";
import { AltTextDialog } from "./AltTextDialog";
import { AttachDialog, type Attached } from "./AttachDialog";
import { Alert, Spinner } from "./common";
import { PostAttachmentCard } from "./PostAttachmentCard";

/** Re-exported for compatibility (the text lives in `posts.ts` since F038). */
export { POST_COMPOSER_HINT };
export type { Attached };

const ELLIPSIS = String.fromCodePoint(0x2026);
const DOT = String.fromCodePoint(0xb7);
const CROSS = String.fromCodePoint(0x2715);
const FRAME = String.fromCodePoint(0x1f5bc);
const CLIP = String.fromCodePoint(0x1f4ce);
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

/** One image of the composer (spec section 0.11 "Tiles"). */
export type PostImageTile = {
  key: string;
  file: File;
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
  /** Removes a tile; a `ready` one is deleted on the server, an `uploading` one once its upload resolves. */
  remove: (key: string) => void;
  retry: (key: string) => void;
  setAlt: (key: string, alt: string) => void;
  /** Forgets every tile without server deletes (after a successful post). */
  clear: () => void;
};

let tileSeq = 0;

function createObjectUrl(file: Blob): string | null {
  try {
    return typeof URL !== "undefined" && typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : null;
  } catch {
    return null;
  }
}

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
 * gets, a server id is deleted (best effort) and object URLs are revoked.
 */
export function usePostImageUploads(
  api: ApiClient,
  events: { onUploaded?: (k: number) => void; onFailed?: (k: number, message: string) => void } = {},
): PostImageUploads {
  const [tiles, setTiles] = useState<PostImageTile[]>([]);
  const tilesRef = useRef<PostImageTile[]>([]);
  tilesRef.current = tiles;
  const eventsRef = useRef(events);
  eventsRef.current = events;
  const running = useRef<string | null>(null);
  const removed = useRef(new Set<string>());
  const mounted = useRef(true);
  const [kick, setKick] = useState(0);

  const update = useCallback((key: string, patch: Partial<PostImageTile>) => {
    setTiles((list) => list.map((t) => (t.key === key ? { ...t, ...patch } : t)));
  }, []);

  const dropServer = useCallback(
    (id: string) => {
      api.deletePostImage(id).catch(() => {});
    },
    [api],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const t of tilesRef.current) {
        if (t.upload) dropServer(t.upload.id);
        revokeObjectUrl(t.objectUrl);
      }
    };
  }, [dropServer]);

  // The upload queue: start the first queued tile when nothing is uploading.
  useEffect(() => {
    if (running.current) return;
    const next = tiles.find((t) => t.state === "queued");
    if (!next) return;
    const key = next.key;
    running.current = key;
    update(key, { state: "uploading", progress: 0, error: "" });
    const position = () => tilesRef.current.findIndex((t) => t.key === key) + 1;
    api
      .uploadPostImage(next.file, (p) => {
        if (removed.current.has(key) || !mounted.current) return;
        const pct = Math.max(0, Math.min(100, Math.round((Number(p?.fraction) || 0) * 100)));
        update(key, { progress: pct });
      })
      .then(
        (res) => {
          running.current = null;
          if (removed.current.has(key) || !mounted.current) {
            if (res && typeof res.id === "string") dropServer(res.id);
            if (mounted.current) setKick((n) => n + 1);
            return;
          }
          const tile = tilesRef.current.find((t) => t.key === key);
          revokeObjectUrl(tile?.objectUrl ?? null);
          update(key, { state: "ready", progress: 100, upload: res, objectUrl: null });
          eventsRef.current.onUploaded?.(position());
        },
        (err) => {
          running.current = null;
          if (removed.current.has(key) || !mounted.current) {
            if (mounted.current) setKick((n) => n + 1);
            return;
          }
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
      accepted.push({ key: `t${tileSeq}`, file, state: "queued", progress: 0, objectUrl: createObjectUrl(file), upload: null, error: "", alt: "" });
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
    for (const t of tilesRef.current) revokeObjectUrl(t.objectUrl);
    tilesRef.current = [];
    setTiles([]);
  }, []);

  return { tiles, add, remove, retry, setAlt, clear };
}

// ---------- The composer ----------

/** F030 section 0.11 + F038 sections 0.11-0.14: the "New post" form on your own Posts section. */
export function PostComposer({ onPosted, initialAttach = null, textareaRef }: PostComposerProps) {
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

  const announce = (t: string) => setStatus((s) => ({ text: t, seq: s.seq + 1 }));
  const images = usePostImageUploads(api, {
    onUploaded: (k) => announce(`Image ${k} uploaded.`),
    onFailed: (k, message) => announce(`Image ${k} didn't upload: ${message}`),
  });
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
   * Loads an attachment target. `silent` (a restored draft): no message, no focus or scroll, and a failure drops the
   * attachment and saves the draft without it. Otherwise (`?attach=`): F030 section 0.12.
   */
  const loadAttach = (ref: PostAttachRef, silent: boolean): (() => void) => {
    let alive = true;
    const seq = ++attachSeq.current;
    const current = () => alive && seq === attachSeq.current;
    const { type, id } = ref;
    setAttaching(true);
    setAttached(null);
    if (!silent) setError(null);
    const fail = (message: string) => {
      setAttaching(false);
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
      if (silent) return;
      latest.current = { ...latest.current, attached: a };
      scheduleSave();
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
    if (d && d.attach && !initialAttach && !latest.current.attached) return loadAttach(d.attach, true);
    // Once per user (a user switch remounts the profile page).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  // Load the `?attach=` target. A null value (e.g. after `?attach` was removed) keeps the current attachment.
  const attachKey = initialAttach ? `${initialAttach.type}:${initialAttach.id}` : null;
  useEffect(() => {
    if (!initialAttach) return;
    return loadAttach(initialAttach, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, attachKey]);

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
    const refs = tiles.filter((t) => t.state === "ready" && t.upload).map((t) => ({ id: t.upload!.id, alt: t.alt }));
    if (refs.length) req.images = refs;
    try {
      const post = await api.createPost(req);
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
      setError(errorMessage(err));
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submit();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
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
  const previewOf = (t: PostImageTile) => (t.upload ? api.url(t.upload.thumbUrl) : t.objectUrl);

  const form = (
    <form className="pf-panel pf-post-composer" aria-label="New post" onSubmit={onSubmit} ref={formRef} noValidate>
      <label className="pf-sr-only" htmlFor={`${uid}-text`}>
        Post text
      </label>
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
        aria-describedby={showHint ? `${countId} ${hintId}` : countId}
        onChange={(e) => {
          setText(e.target.value);
          latest.current = { ...latest.current, text: e.target.value };
          scheduleSave();
          if (error) setError(null);
        }}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
      />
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
                  {t.state === "uploading" && (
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
        <button type="submit" className="pf-btn pf-btn--primary" disabled={!canPost}>
          {busy ? <Spinner size={14} /> : null} Post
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
