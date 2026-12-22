import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { isApiError } from "../api/client";
import type { MutedPost, NotificationGame, NotificationMute } from "../api/types";
import { useApi, useResolveUrl } from "../context/config";
import { useToast } from "../context/toast";
import { safeNotificationPath } from "../notifications";
import { postPath } from "../posts";
import { errorMessage, formatDate } from "../util";
import { Avatar, LoadError, Spinner } from "./common";
import { muteToastText, useSetMute } from "./muteSupport";

/** Server-side cap on mutes per user: games, threads and posts together (API sections F018 and F040). */
export const MUTES_PER_USER = 500;
/** The "{total} of 500" line is shown from this many mutes on. */
export const MUTES_COUNT_FROM = 400;

/** The label of a mute whose game the caller can no longer see (review 6, L3). */
export const UNAVAILABLE_GAME_LABEL = "Unavailable game";

/** F040 section 0.9: the list's texts (it covers games, threads and posts). */
export const MUTED_LIST_ERROR = "Couldn't load muted games, threads and posts.";
export const MUTED_LIST_LOADING = "Loading muted games, threads and posts";
export const MUTED_LIST_EMPTY = "You haven't muted any games, threads or posts.";
/** UI-POLISH-2 section 5: the list heading's id, a Settings "On this page" target. */
export const MUTED_LIST_TITLE_ID = "pf-muted-list-title";

/** U+201C / U+201D (kept out of the source as literals). */
const LQUOTE = String.fromCodePoint(0x201c);
const RQUOTE = String.fromCodePoint(0x201d);
/** U+1F3AE VIDEO GAME (the placeholder thumbnail). */
const GAME_GLYPH = String.fromCodePoint(0x1f3ae);

const quoted = (s: string) => `${LQUOTE}${s}${RQUOTE}`;
const authorName = (p: MutedPost) => p.author.displayName || p.author.username;

/**
 * A listed mute, normalised. Servers may list mutes of hidden / unpublished games (review 6, L3) with `game: null`,
 * a game without a title, or `available: false`: those rows say "Unavailable game", link nowhere, and keep Unmute.
 * F040: post rows carry `post` (and `game: null`).
 */
type GameRow = { kind: "game" | "thread"; m: NotificationMute; key: string; id: string; gameId: string; game: NotificationGame | null; unavailable: boolean };
type PostRow = { kind: "post"; m: NotificationMute; key: string; id: string; post: MutedPost };
type MuteRow = GameRow | PostRow;

function toPostRow(m: NotificationMute): PostRow | null {
  const p = m.post;
  if (!p || typeof p !== "object" || typeof p.id !== "string" || !p.id) return null;
  const a = p.author as Partial<MutedPost["author"]> | null | undefined;
  if (!a || typeof a !== "object" || typeof a.username !== "string" || !a.username) return null;
  return { kind: "post", m, key: `post:${p.id}`, id: p.id, post: p };
}

function toRow(raw: unknown): MuteRow | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as NotificationMute & { unavailable?: unknown };
  if (m.target === "post") return toPostRow(m);
  if (m.target !== "game" && m.target !== "thread") return null;
  const g = m.game && typeof m.game === "object" ? (m.game as NotificationGame & { available?: unknown }) : null;
  const fromPath = typeof m.path === "string" ? /^\/games\/([^/?#]+)/.exec(m.path)?.[1] : undefined;
  let gameId = g && typeof g.id === "string" && g.id ? g.id : "";
  if (!gameId && fromPath) {
    try {
      gameId = decodeURIComponent(fromPath);
    } catch {
      gameId = "";
    }
  }
  const unavailable = !g || m.unavailable === true || g.available === false || typeof g.title !== "string" || !g.title;
  const id = m.target === "thread" ? (typeof m.threadId === "string" ? m.threadId : "") : gameId;
  if (!id) return null;
  return { kind: m.target, m, key: `${m.target}:${id}`, id, gameId, game: g, unavailable };
}

function unmutedText(row: MuteRow): string {
  if (row.kind === "post") return muteToastText.postUnmuted;
  if (row.kind === "thread") return muteToastText.threadUnmuted;
  return row.unavailable || !row.game ? "Unmuted the unavailable game." : muteToastText.gameUnmuted(row.game.title);
}

/**
 * F018 section 2.4: Settings -> Notifications -> "Muted", with an Unmute button per row. F040 section 0.9: post rows
 * (`Post by {name}`). Renders nothing against a server without the mutes API (404).
 */
export function MutedList() {
  const api = useApi();
  const setMute = useSetMute();
  const toast = useToast();
  const resolve = useResolveUrl();
  const [items, setItems] = useState<MuteRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const busyRef = useRef(new Set<string>());
  const listRef = useRef<HTMLUListElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  /** Index of the removed row whose neighbour should get focus after the re-render. */
  const focusAt = useRef<number | null>(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    api.listNotificationMutes().then(
      (l) => alive && setItems(Array.isArray(l?.items) ? l.items.map(toRow).filter((r): r is MuteRow => r !== null) : []),
      (e) => {
        if (!alive) return;
        if (isApiError(e) && e.status === 404) setUnsupported(true);
        else setError(e);
      },
    );
    return () => {
      alive = false;
    };
  }, [api, reloadKey]);

  useEffect(() => {
    const i = focusAt.current;
    if (i === null || !items) return;
    focusAt.current = null;
    const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>("button.pf-muted-list__unmute");
    const next = buttons && buttons.length ? buttons[Math.min(i, buttons.length - 1)] : null;
    (next ?? headingRef.current)?.focus();
  }, [items]);

  if (unsupported) return null;

  const unmute = async (row: MuteRow) => {
    const { key, id } = row;
    if (busyRef.current.has(key)) return;
    busyRef.current.add(key);
    setBusy(new Set(busyRef.current));
    try {
      await setMute(row.kind, id, false);
      setItems((xs) => {
        if (!xs) return xs;
        const i = xs.findIndex((x) => x.key === key);
        if (i < 0) return xs;
        const el = document.activeElement;
        if (el && listRef.current?.contains(el)) focusAt.current = i;
        return xs.filter((_, j) => j !== i);
      });
      toast.success(unmutedText(row));
    } catch (e) {
      toast.error("Couldn't unmute notifications", errorMessage(e));
    } finally {
      busyRef.current.delete(key);
      setBusy(new Set(busyRef.current));
    }
  };

  const total = items?.length ?? 0;

  const unmuteButton = (row: MuteRow, label: string) => (
    <button
      type="button"
      className="pf-btn pf-btn--ghost pf-btn--sm pf-muted-list__unmute"
      aria-label={label}
      aria-busy={busy.has(row.key) || undefined}
      onClick={() => void unmute(row)}
    >
      Unmute
    </button>
  );

  const mutedAt = (m: NotificationMute) => (
    <span className="pf-muted pf-small">
      Muted <time dateTime={m.createdAt}>{formatDate(m.createdAt)}</time>
    </span>
  );

  const renderPostRow = (row: PostRow) => {
    const name = authorName(row.post);
    const excerpt = typeof row.m.excerpt === "string" ? row.m.excerpt : "";
    return (
      <li key={row.key} className="pf-muted-list__row pf-muted-list__row--post">
        <span className="pf-muted-list__thumb" aria-hidden="true">
          <Avatar user={row.post.author} size={24} />
        </span>
        <span className="pf-muted-list__text">
          <Link to={postPath(row.post.id)} className="pf-muted-list__post">
            Post by {name}
          </Link>
          {excerpt ? <span className="pf-muted pf-small pf-muted-list__excerpt">{quoted(excerpt)}</span> : null}
          {mutedAt(row.m)}
        </span>
        {unmuteButton(row, `Unmute post by ${name}`)}
      </li>
    );
  };

  const renderGameRow = (row: GameRow) => {
    const { m, key, unavailable, game } = row;
    const title = !unavailable && game ? game.title : UNAVAILABLE_GAME_LABEL;
    const thumb = unavailable || !game ? null : resolve(game.thumbnailUrl);
    const isThread = row.kind === "thread";
    return (
      <li key={key} className={`pf-muted-list__row${unavailable ? " pf-muted-list__row--gone" : ""}`}>
        <span className="pf-muted-list__thumb" aria-hidden="true">
          {thumb ? (
            <img src={thumb} alt="" width={24} height={24} loading="lazy" />
          ) : (
            <span className="pf-muted-list__thumb-ph">{unavailable ? "?" : GAME_GLYPH}</span>
          )}
        </span>
        <span className="pf-muted-list__text">
          {unavailable ? (
            <span className="pf-muted-list__game pf-muted-list__game--gone">{UNAVAILABLE_GAME_LABEL}</span>
          ) : (
            <Link to={`/games/${encodeURIComponent(row.gameId)}`} className="pf-muted-list__game">
              {title}
            </Link>
          )}
          {isThread &&
            (unavailable ? (
              <span className="pf-muted-list__thread pf-muted pf-small">Thread</span>
            ) : (
              <Link to={safeNotificationPath(m.path)} className="pf-muted-list__thread">
                Thread: {quoted(m.excerpt ?? "")}
              </Link>
            ))}
          {mutedAt(m)}
        </span>
        {unmuteButton(row, isThread ? `Unmute thread on ${title}` : `Unmute ${title}`)}
      </li>
    );
  };

  return (
    <section className="pf-muted-list" aria-labelledby={MUTED_LIST_TITLE_ID}>
      <h3 id={MUTED_LIST_TITLE_ID} className="pf-muted-list__title" ref={headingRef} tabIndex={-1}>
        Muted
      </h3>
      {error ? (
        <LoadError message={MUTED_LIST_ERROR} onRetry={() => setReloadKey((k) => k + 1)} />
      ) : !items ? (
        <Spinner size={18} label={MUTED_LIST_LOADING} />
      ) : items.length === 0 ? (
        <p className="pf-muted pf-small pf-muted-list__empty">{MUTED_LIST_EMPTY}</p>
      ) : (
        <>
          {total >= MUTES_COUNT_FROM && (
            <p className="pf-muted pf-small pf-muted-list__count">
              {total} of {MUTES_PER_USER}
            </p>
          )}
          <ul className="pf-muted-list__items" ref={listRef}>
            {items.map((row) => (row.kind === "post" ? renderPostRow(row) : renderGameRow(row)))}
          </ul>
        </>
      )}
    </section>
  );
}
