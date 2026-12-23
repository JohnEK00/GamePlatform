// F039 (folded into F038, spec section 0.13): the composer's "Attach a game or collection" picker.
// It uses existing endpoints only. Note: this file is kept ASCII-only on purpose (non-ASCII characters are built
// with String.fromCodePoint).

import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { isApiError } from "../api/client";
import type { CollectionSummary, GameSummary, Page } from "../api/types";
import { gamesLabel } from "../collections";
import { useApi } from "../context/config";
import { errorMessage, useAsync } from "../util";
import { CollectionCover } from "./CollectionCard";
import { LoadError, Spinner, Thumbnail } from "./common";
import { TabPanel, Tabs } from "./Tabs";
import { useModal } from "./useModal";

const ELLIPSIS = String.fromCodePoint(0x2026);
const DOT = String.fromCodePoint(0xb7);
const LQ = String.fromCodePoint(0x201c);
const RQ = String.fromCodePoint(0x201d);

/** The composer's attachment (a picked or loaded summary). */
export type Attached = { type: "game"; game: GameSummary } | { type: "collection"; collection: CollectionSummary };

type AttachTab = "games" | "collections";

const TAB_ID = "pf-attach";
const TAB_ITEMS = [
  { value: "games" as const, label: "Games" },
  { value: "collections" as const, label: "Collections" },
];

/** Search debounce (ms). */
export const ATTACH_SEARCH_DELAY_MS = 300;
/** Longest query sent, in code points. */
const QUERY_MAX = 100;
const LIST_MAX = 24;
const RESULTS_MAX = 10;

export const ATTACH_SEARCH_BUSY = "Search is busy; try again in a moment.";

/** The trimmed query, cut to 100 code points ("" = no query). */
export function attachQuery(raw: string): string {
  return Array.from((typeof raw === "string" ? raw : "").trim()).slice(0, QUERY_MAX).join("");
}

const ownerName = (o: { username?: string; displayName?: string } | null | undefined) => (o ? o.displayName || o.username || "" : "");
const isPublished = (g: GameSummary) => !!g && typeof g.id === "string" && g.published !== false;
const isUsableCollection = (c: CollectionSummary) => !!c && typeof c.id === "string";

export type AttachDialogProps = {
  /** The composer's current attachment (its row reads `Attached`; a collection opens the Collections tab). */
  current: Attached | null;
  /** A row was picked. The dialog closes itself afterwards. */
  onAttach: (a: Attached) => void;
  onClose: () => void;
  /** Where focus goes after a pick (the composer's textarea); Cancel and Escape return focus to the opener. */
  attachedFocus?: () => HTMLElement | null | undefined;
};

type SearchState<T> = { q: string; items: T[] | null; error: unknown; loading: boolean };

/**
 * A debounced search: 300 ms after the last change, earlier requests aborted. An empty query does nothing.
 * Also used by the F047 Home picks page.
 */
export function usePickerSearch<T>(q: string, run: (q: string, signal: AbortSignal) => Promise<Page<T>>): SearchState<T> & { retry: () => void } {
  const [state, setState] = useState<SearchState<T>>({ q: "", items: null, error: null, loading: false });
  const [tick, setTick] = useState(0);
  const runRef = useRef(run);
  runRef.current = run;
  const immediate = useRef(false);

  useEffect(() => {
    if (!q) {
      setState({ q: "", items: null, error: null, loading: false });
      return;
    }
    setState({ q, items: null, error: null, loading: true });
    const ctrl = new AbortController();
    const delay = immediate.current ? 0 : ATTACH_SEARCH_DELAY_MS;
    immediate.current = false;
    const timer = setTimeout(() => {
      runRef.current(q, ctrl.signal).then(
        (page) => {
          if (ctrl.signal.aborted) return;
          setState({ q, items: Array.isArray(page?.items) ? page.items : [], error: null, loading: false });
        },
        (e) => {
          if (ctrl.signal.aborted) return;
          setState({ q, items: null, error: e, loading: false });
        },
      );
    }, delay);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [q, tick]);

  const retry = () => {
    immediate.current = true;
    setTick((t) => t + 1);
  };
  return { ...state, retry };
}

function LoadingRow({ label }: { label: string }) {
  return (
    <p className="pf-attach-loading pf-muted pf-small">
      <Spinner size={16} label={label} />
    </p>
  );
}

function searchError(e: unknown, retry: () => void) {
  const busy = isApiError(e) && e.status === 503;
  return <LoadError message={busy ? ATTACH_SEARCH_BUSY : errorMessage(e)} onRetry={retry} />;
}

type RowProps = { media: ReactNode; title: string; meta: string; attached: boolean; onPick: () => void };

function AttachRow({ media, title, meta, attached, onPick }: RowProps) {
  const onClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (attached) {
      e.preventDefault();
      return;
    }
    onPick();
  };
  return (
    <li className="pf-attach-row">
      <span className="pf-attach-row__media" aria-hidden="true">
        {media}
      </span>
      <span className="pf-attach-row__info">
        <strong>{title}</strong>
        {meta ? <span className="pf-muted pf-small">{meta}</span> : null}
      </span>
      <button
        type="button"
        className="pf-btn pf-btn--sm"
        aria-label={attached ? `Attached: ${title}` : `Attach ${title}`}
        aria-disabled={attached ? "true" : undefined}
        onClick={onClick}
      >
        {attached ? "Attached" : "Attach"}
      </button>
    </li>
  );
}

function GamesPanel({ current, onPick, autoFocus }: { current: Attached | null; onPick: (g: GameSummary) => void; autoFocus: boolean }) {
  const api = useApi();
  const [raw, setRaw] = useState("");
  const q = attachQuery(raw);
  const mine = useAsync(async () => {
    const [own, favs] = await Promise.all([api.listGames({ owner: "me", sort: "new", perPage: LIST_MAX }), api.listMyFavorites({ perPage: LIST_MAX })]);
    const games = (Array.isArray(own?.items) ? own.items : []).filter(isPublished);
    const ids = new Set(games.map((g) => g.id));
    const favorites = (Array.isArray(favs?.items) ? favs.items : []).filter((g) => isPublished(g) && !ids.has(g.id));
    return { games, favorites };
  }, [api]);
  const search = usePickerSearch<GameSummary>(q, (query, signal) => api.listGames({ q: query, sort: "relevance", perPage: RESULTS_MAX }, signal));
  const currentId = current?.type === "game" ? current.game.id : null;

  const row = (g: GameSummary) => (
    <AttachRow
      key={g.id}
      media={<Thumbnail src={g.thumbnailUrl} seed={g.id} alt="" />}
      title={g.title}
      meta={ownerName(g.owner) ? `by ${ownerName(g.owner)}` : ""}
      attached={g.id === currentId}
      onPick={() => onPick(g)}
    />
  );

  let body: ReactNode;
  if (q) {
    if (search.error) body = searchError(search.error, search.retry);
    else if (search.loading || !search.items) body = <LoadingRow label="Searching games" />;
    else {
      const items = search.items.filter(isPublished);
      body =
        items.length === 0 ? (
          <p className="pf-muted">{`No games match ${LQ}${q}${RQ}.`}</p>
        ) : (
          <ul className="pf-attach-list" aria-label="Games found">
            {items.map(row)}
          </ul>
        );
    }
  } else if (mine.error) {
    body = <LoadError message="Couldn't load your games." onRetry={mine.reload} />;
  } else if (mine.loading || !mine.data) {
    body = <LoadingRow label="Loading your games" />;
  } else if (mine.data.games.length === 0 && mine.data.favorites.length === 0) {
    body = <p className="pf-muted">Search for a game to attach.</p>;
  } else {
    body = (
      <>
        {mine.data.games.length > 0 && (
          <>
            <h3 className="pf-attach-dialog__subtitle">Your games</h3>
            <ul className="pf-attach-list">{mine.data.games.map(row)}</ul>
          </>
        )}
        {mine.data.favorites.length > 0 && (
          <>
            <h3 className="pf-attach-dialog__subtitle">Your favorites</h3>
            <ul className="pf-attach-list">{mine.data.favorites.map(row)}</ul>
          </>
        )}
      </>
    );
  }

  return (
    <>
      <input
        type="search"
        className="pf-input"
        aria-label="Search games"
        placeholder={`Search published games${ELLIPSIS}`}
        value={raw}
        onChange={(e) => setRaw(e.target.value)}
        data-attach-search=""
        autoFocus={autoFocus}
      />
      <div className="pf-attach-dialog__results">{body}</div>
    </>
  );
}

function CollectionsPanel({ current, onPick, autoFocus }: { current: Attached | null; onPick: (c: CollectionSummary) => void; autoFocus: boolean }) {
  const api = useApi();
  const [raw, setRaw] = useState("");
  const q = attachQuery(raw);
  const mine = useAsync(async () => {
    const list = await api.listMyCollections();
    const all = (Array.isArray(list) ? list : []).filter(isUsableCollection);
    return { publics: all.filter((c) => c.visibility === "public"), hasPrivate: all.some((c) => c.visibility !== "public") };
  }, [api]);
  const search = usePickerSearch<CollectionSummary>(q, (query, signal) => api.searchCollections({ q: query, perPage: RESULTS_MAX }, signal));
  const currentId = current?.type === "collection" ? current.collection.id : null;

  const row = (c: CollectionSummary) => {
    const n = Math.max(0, Math.floor(Number(c.gameCount) || 0));
    const owner = ownerName(c.owner);
    return (
      <AttachRow
        key={c.id}
        media={<CollectionCover coverUrls={c.coverUrls} />}
        title={c.title}
        meta={owner ? `${gamesLabel(n)} ${DOT} by ${owner}` : gamesLabel(n)}
        attached={c.id === currentId}
        onPick={() => onPick(c)}
      />
    );
  };

  let body: ReactNode;
  if (q) {
    if (search.error) body = searchError(search.error, search.retry);
    else if (search.loading || !search.items) body = <LoadingRow label="Searching collections" />;
    else {
      const items = search.items.filter(isUsableCollection);
      body =
        items.length === 0 ? (
          <p className="pf-muted">{`No collections match ${LQ}${q}${RQ}.`}</p>
        ) : (
          <ul className="pf-attach-list" aria-label="Collections found">
            {items.map(row)}
          </ul>
        );
    }
  } else if (mine.error) {
    body = <LoadError message="Couldn't load your collections." onRetry={mine.reload} />;
  } else if (mine.loading || !mine.data) {
    body = <LoadingRow label="Loading your collections" />;
  } else if (mine.data.publics.length === 0) {
    body = <p className="pf-muted">You have no public collections. Make one public on its page to attach it.</p>;
  } else {
    body = (
      <>
        <h3 className="pf-attach-dialog__subtitle">Your collections</h3>
        <ul className="pf-attach-list">{mine.data.publics.map(row)}</ul>
        {mine.data.hasPrivate && <p className="pf-muted pf-small">Private collections can't be attached.</p>}
      </>
    );
  }

  return (
    <>
      <input
        type="search"
        className="pf-input"
        aria-label="Search collections"
        placeholder={`Search public collections${ELLIPSIS}`}
        value={raw}
        onChange={(e) => setRaw(e.target.value)}
        data-attach-search=""
        autoFocus={autoFocus}
      />
      <div className="pf-attach-dialog__results">{body}</div>
    </>
  );
}

/**
 * F039 section 0.13: pick a game (your games, your favorites, or a search) or a collection (your public ones, or a
 * search) to attach. Choosing replaces any attachment and closes the dialog; Cancel and Escape just close it.
 */
export function AttachDialog({ current, onAttach, onClose, attachedFocus }: AttachDialogProps) {
  const [tab, setTab] = useState<AttachTab>(current?.type === "collection" ? "collections" : "games");
  const [tabChosen, setTabChosen] = useState(false);
  const picked = useRef(false);
  const ref = useModal<HTMLDivElement>(true, onClose, {
    initialFocus: "[data-attach-search]",
    returnFocus: attachedFocus,
    preferReturnFocus: () => picked.current,
  });

  const pick = (a: Attached) => {
    picked.current = true;
    onAttach(a);
    onClose();
  };
  const changeTab = (t: AttachTab) => {
    setTab(t);
    setTabChosen(true);
  };

  return (
    <div className="pf-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="pf-modal pf-attach-dialog" role="dialog" aria-modal="true" aria-labelledby="pf-attach-title" ref={ref}>
        <h2 id="pf-attach-title">Attach a game or collection</h2>
        <Tabs id={TAB_ID} label="Attachment type" items={TAB_ITEMS} value={tab} onChange={changeTab} />
        <TabPanel id={TAB_ID} value={tab} className="pf-attach-dialog__panel">
          {tab === "games" ? (
            <GamesPanel key="games" current={current} autoFocus={tabChosen} onPick={(g) => pick({ type: "game", game: g })} />
          ) : (
            <CollectionsPanel key="collections" current={current} autoFocus={tabChosen} onPick={(c) => pick({ type: "collection", collection: c })} />
          )}
        </TabPanel>
        <div className="pf-modal__actions">
          <button type="button" className="pf-btn pf-btn--ghost" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
