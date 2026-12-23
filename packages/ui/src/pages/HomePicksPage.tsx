// F047 section 0.14: `/admin/home-picks`, the admins' list of up to 4 games for the home page's Featured block.
// Every action sends the whole new list with PUT /api/admin/home-picks.
// Note: this file is kept ASCII-only on purpose (non-ASCII characters are built with String.fromCodePoint).

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { isApiError } from "../api/client";
import type { GameSummary, HomePick } from "../api/types";
import { ATTACH_SEARCH_BUSY, attachQuery, usePickerSearch } from "../components/AttachDialog";
import { EmptyState, ErrorState, LoadError, Skeleton, Spinner, Thumbnail } from "../components/common";
import { PageHeader } from "../components/PageHeader";
import { useAuth } from "../context/auth";
import { useApi } from "../context/config";
import { useToast } from "../context/toast";
import { moveItem } from "../home";
import {
  HOME_PICK_HIDDEN_BADGE,
  HOME_PICKS_ADD_TITLE,
  HOME_PICKS_ADMINS_ONLY,
  HOME_PICKS_DESCRIPTION,
  HOME_PICKS_EMPTY,
  HOME_PICKS_FULL_TEXT,
  HOME_PICKS_LIST_TITLE,
  HOME_PICKS_MAX,
  HOME_PICKS_SAVE_ERROR,
  HOME_PICKS_SEARCH_LABEL,
  HOME_PICKS_TITLE,
  homePickedText,
  homePicksAddedLabel,
  homePicksAddedText,
  homePicksAddLabel,
  homePicksCountText,
  homePicksMovedText,
  homePicksMoveDownLabel,
  homePicksMoveUpLabel,
  homePicksRemovedText,
  homePicksOf,
  homePicksRemoveLabel,
} from "../homePicks";
import { errorMessage, formatDate, timeAgo, useDocumentTitle } from "../util";

const ELLIPSIS = String.fromCodePoint(0x2026);
const LOCK = String.fromCodePoint(0x1f512);
const LQ = String.fromCodePoint(0x201c);
const RQ = String.fromCodePoint(0x201d);
const NBSP = String.fromCodePoint(0xa0);

const SEARCH_RESULTS_MAX = 10;
const SEARCH_ID = "pf-home-picks-search";
const FULL_ID = "pf-home-picks-full";

const ownerName = (g: GameSummary) => (g.owner ? g.owner.displayName || g.owner.username : "");
const isPublished = (g: GameSummary) => !!g && typeof g.id === "string" && typeof g.title === "string" && g.published !== false;

/** Where focus goes once a save has rendered (DESIGN section 5.1). */
type PendingFocus = { kind: "move"; id: string; dir: "up" | "down" } | { kind: "remove"; index: number } | { kind: "add"; id: string };

type ActionButtonProps = {
  label: string;
  name: string;
  busy: boolean;
  disabled: boolean;
  onPress: () => void;
  data: Record<string, string>;
};

function ActionButton({ label, name, busy, disabled, onPress, data }: ActionButtonProps) {
  const onClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (disabled) {
      e.preventDefault();
      return;
    }
    onPress();
  };
  return (
    <button
      type="button"
      className="pf-btn pf-btn--ghost pf-btn--sm"
      aria-label={name}
      aria-disabled={disabled ? "true" : undefined}
      aria-busy={busy || undefined}
      onClick={onClick}
      {...data}
    >
      {busy ? <Spinner size={12} decorative /> : null} {label}
    </button>
  );
}

/** F047 section 0.14. Admins only (others see the `Admins only` state). */
export function HomePicksPage() {
  const api = useApi();
  const toast = useToast();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  useDocumentTitle(HOME_PICKS_TITLE);
  const [items, setItems] = useState<HomePick[] | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  /** The acted-on button while a save runs (`up:{id}`, `down:{id}`, `remove:{id}`, `add:{id}`). */
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef(false);
  const [status, setStatus] = useState({ text: "", seq: 0 });
  const [raw, setRaw] = useState("");
  const q = attachQuery(raw);
  const search = usePickerSearch<GameSummary>(isAdmin ? q : "", (query, signal) =>
    api.listGames({ q: query, sort: "relevance", perPage: SEARCH_RESULTS_MAX }, signal),
  );
  const gen = useRef(0);
  const listRef = useRef<HTMLOListElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const pendingFocus = useRef<PendingFocus | null>(null);

  const load = useCallback(
    (quiet = false) => {
      const g = ++gen.current;
      if (!quiet) setLoadError(null);
      api.adminHomePicks().then(
        (res) => {
          if (g !== gen.current) return;
          setLoadError(null);
          setItems(homePicksOf(res));
        },
        (e: unknown) => {
          if (g !== gen.current) return;
          // A re-read after a failed save keeps the list on screen.
          if (!quiet) setLoadError(e);
        },
      );
    },
    [api],
  );

  useEffect(() => {
    if (isAdmin) load();
  }, [isAdmin, load]);

  // Focus after a save (DESIGN section 5.1).
  useLayoutEffect(() => {
    const f = pendingFocus.current;
    if (!f || busy) return;
    pendingFocus.current = null;
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>("li.pf-home-picks__row") ?? []);
    if (f.kind === "move") {
      const row = rows.find((r) => r.dataset.pickId === f.id);
      const same = row?.querySelector<HTMLElement>(`[data-move="${f.dir}"]`);
      const other = row?.querySelector<HTMLElement>(`[data-move="${f.dir === "up" ? "down" : "up"}"]`);
      (same && same.getAttribute("aria-disabled") !== "true" ? same : (other ?? same))?.focus();
    } else if (f.kind === "remove") {
      const removes = rows.map((r) => r.querySelector<HTMLElement>("[data-remove]")).filter((b): b is HTMLElement => !!b);
      (removes[f.index] ?? removes[f.index - 1] ?? searchRef.current)?.focus();
    } else {
      const btn = Array.from(resultsRef.current?.querySelectorAll<HTMLElement>("[data-add-id]") ?? []).find((b) => b.dataset.addId === f.id);
      btn?.focus();
    }
  });

  if (!isAdmin)
    return (
      <div className="pf-container pf-page">
        <EmptyState icon={LOCK} title="Admins only" headingLevel={1}>
          {HOME_PICKS_ADMINS_ONLY}
        </EmptyState>
      </div>
    );

  const announce = (text: string) => setStatus((s) => ({ text, seq: s.seq + 1 }));

  const save = async (ids: string[], key: string, after: (saved: HomePick[]) => { text: string; focus: PendingFocus }) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(key);
    try {
      const saved = homePicksOf(await api.putAdminHomePicks(ids));
      const { text, focus } = after(saved);
      pendingFocus.current = focus;
      setItems(saved);
      announce(text);
    } catch (e) {
      toast.error(HOME_PICKS_SAVE_ERROR, errorMessage(e));
      load(true);
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  };

  const list = items ?? [];
  const ids = list.map((p) => p.game.id);
  const full = list.length >= HOME_PICKS_MAX;
  const saving = busy !== null;

  const move = (index: number, dir: "up" | "down") => {
    const p = list[index];
    if (!p) return;
    const next = moveItem(ids, index, dir === "up" ? -1 : 1);
    void save(next, `${dir}:${p.game.id}`, (saved) => {
      const at = saved.findIndex((x) => x.game.id === p.game.id);
      return { text: homePicksMovedText(p.game.title, (at < 0 ? next.indexOf(p.game.id) : at) + 1), focus: { kind: "move", id: p.game.id, dir } };
    });
  };

  const remove = (index: number) => {
    const p = list[index];
    if (!p) return;
    void save(
      ids.filter((id) => id !== p.game.id),
      `remove:${p.game.id}`,
      () => ({ text: homePicksRemovedText(p.game.title), focus: { kind: "remove", index } }),
    );
  };

  const add = (g: GameSummary) => {
    if (full || ids.includes(g.id)) return;
    void save([...ids, g.id], `add:${g.id}`, () => ({ text: homePicksAddedText(g.title), focus: { kind: "add", id: g.id } }));
  };

  let listBody: ReactNode;
  if (loadError) listBody = <ErrorState error={loadError} onRetry={() => load()} headingLevel={3} />;
  else if (!items)
    listBody = (
      <ol className="pf-home-picks" aria-hidden="true">
        {[0, 1].map((i) => (
          <li key={i} className="pf-home-picks__row">
            <Skeleton height={56} />
          </li>
        ))}
      </ol>
    );
  else if (list.length === 0) listBody = <p className="pf-muted">{HOME_PICKS_EMPTY}</p>;
  else
    listBody = (
      <ol className="pf-home-picks" ref={listRef}>
        {list.map((p, i) => {
          const g = p.game;
          const owner = ownerName(g);
          return (
            <li key={g.id} className="pf-home-picks__row" data-pick-id={g.id}>
              <span className="pf-home-picks__thumb" aria-hidden="true">
                <Thumbnail src={g.thumbnailUrl ?? null} seed={g.id} alt="" />
              </span>
              <div className="pf-home-picks__info">
                <span className="pf-home-picks__head">
                  <Link to={`/games/${encodeURIComponent(g.id)}`} className="pf-home-picks__title">
                    {g.title}
                  </Link>
                  {!p.visible && <span className="pf-badge pf-badge--draft">{HOME_PICK_HIDDEN_BADGE}</span>}
                </span>
                {owner && <span className="pf-muted pf-small">by {owner}</span>}
                <span className="pf-muted pf-small" title={formatDate(p.pickedAt)}>
                  {homePickedText(timeAgo(p.pickedAt), p.pickedBy?.username)}
                </span>
              </div>
              <div className="pf-home-picks__actions">
                <ActionButton
                  label="Move up"
                  name={homePicksMoveUpLabel(g.title)}
                  busy={busy === `up:${g.id}`}
                  disabled={saving || i === 0}
                  onPress={() => move(i, "up")}
                  data={{ "data-move": "up" }}
                />
                <ActionButton
                  label="Move down"
                  name={homePicksMoveDownLabel(g.title)}
                  busy={busy === `down:${g.id}`}
                  disabled={saving || i === list.length - 1}
                  onPress={() => move(i, "down")}
                  data={{ "data-move": "down" }}
                />
                <ActionButton
                  label="Remove"
                  name={homePicksRemoveLabel(g.title)}
                  busy={busy === `remove:${g.id}`}
                  disabled={saving}
                  onPress={() => remove(i)}
                  data={{ "data-remove": "" }}
                />
              </div>
            </li>
          );
        })}
      </ol>
    );

  let results: ReactNode = null;
  if (q) {
    if (search.error) {
      const busySearch = isApiError(search.error) && search.error.status === 503;
      results = <LoadError message={busySearch ? ATTACH_SEARCH_BUSY : errorMessage(search.error)} onRetry={search.retry} />;
    } else if (search.loading || !search.items) {
      results = (
        <p className="pf-attach-loading pf-muted pf-small">
          <Spinner size={16} label="Searching games" />
        </p>
      );
    } else {
      const found = search.items.filter(isPublished);
      results =
        found.length === 0 ? (
          <p className="pf-muted">{`No games match ${LQ}${q}${RQ}.`}</p>
        ) : (
          <ul className="pf-attach-list" aria-label="Games found">
            {found.map((g) => {
              const picked = ids.includes(g.id);
              const disabled = picked || full || saving || !items;
              const owner = ownerName(g);
              return (
                <li key={g.id} className="pf-attach-row">
                  <span className="pf-attach-row__media" aria-hidden="true">
                    <Thumbnail src={g.thumbnailUrl ?? null} seed={g.id} alt="" />
                  </span>
                  <span className="pf-attach-row__info">
                    <strong>{g.title}</strong>
                    {owner ? <span className="pf-muted pf-small">by {owner}</span> : null}
                  </span>
                  <button
                    type="button"
                    className="pf-btn pf-btn--sm"
                    aria-label={picked ? homePicksAddedLabel(g.title) : homePicksAddLabel(g.title)}
                    aria-disabled={disabled ? "true" : undefined}
                    aria-describedby={full && !picked ? FULL_ID : undefined}
                    aria-busy={busy === `add:${g.id}` || undefined}
                    data-add-id={g.id}
                    onClick={(e) => {
                      if (disabled) {
                        e.preventDefault();
                        return;
                      }
                      add(g);
                    }}
                  >
                    {busy === `add:${g.id}` ? <Spinner size={12} decorative /> : null} {picked ? "Added" : "Add"}
                  </button>
                </li>
              );
            })}
          </ul>
        );
    }
  }

  return (
    <div className="pf-container pf-page pf-home-picks-page">
      <PageHeader
        breadcrumbs={[{ label: "Moderation", to: "/admin" }, { label: HOME_PICKS_TITLE }]}
        title={HOME_PICKS_TITLE}
        description={HOME_PICKS_DESCRIPTION}
      />
      <section className="pf-home-picks-section" aria-labelledby="pf-home-picks-title">
        <h2 id="pf-home-picks-title" className="pf-section-title">
          {HOME_PICKS_LIST_TITLE}
          {items ? <span className="pf-muted pf-section-title__count">{homePicksCountText(list.length)}</span> : null}
        </h2>
        {listBody}
      </section>
      <section className="pf-home-picks-section pf-home-picks-add" aria-labelledby="pf-home-picks-add-title">
        <h2 id="pf-home-picks-add-title" className="pf-section-title">
          {HOME_PICKS_ADD_TITLE}
        </h2>
        <label className="pf-label" htmlFor={SEARCH_ID}>
          {HOME_PICKS_SEARCH_LABEL}
        </label>
        <input
          id={SEARCH_ID}
          ref={searchRef}
          type="search"
          className="pf-input"
          placeholder={`Game title${ELLIPSIS}`}
          value={raw}
          onChange={(e) => setRaw(e.target.value)}
        />
        {full && (
          <p className="pf-muted pf-small" id={FULL_ID}>
            {HOME_PICKS_FULL_TEXT}
          </p>
        )}
        <div className="pf-home-picks__results" ref={resultsRef}>
          {results}
        </div>
      </section>
      <p className="pf-sr-only" id="pf-home-picks-status" role="status" aria-live="polite">
        {status.text ? `${status.text}${status.seq % 2 ? "" : NBSP}` : ""}
      </p>
    </div>
  );
}
