// F051 section 0.5: the composer's "Add from your screenshots" picker. A multi-select grid of the caller's own
// screenshots (`GET /api/users/{me}/screenshots`, 24 per page), limited to the images that still fit.
// Note: this file is kept ASCII-only on purpose (non-ASCII characters are built with String.fromCodePoint).

import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import type { UserScreenshot } from "../api/types";
import { useAuth } from "../context/auth";
import { useApi } from "../context/config";
import {
  isPickableScreenshot,
  SHOT_PICKER_ADDED,
  SHOT_PICKER_EMPTY,
  SHOT_PICKER_ERROR,
  SHOT_PICKER_LOADING,
  SHOT_PICKER_PER_PAGE,
  SHOT_PICKER_TITLE,
  shotPickerAddLabel,
  shotPickerItemLabel,
  shotPickerRoomText,
} from "../screenshotShare";
import { errorMessage } from "../util";
import { LoadError, LoadMoreStatus, Spinner } from "./common";
import { useModal } from "./useModal";

/** What the picker hands back: the screenshot id and its thumbnail (the tile's preview until the server answers). */
export type PickedScreenshot = { id: string; thumbUrl: string | null };

export type ScreenshotPickerDialogProps = {
  /** Images that still fit in the post (4 - tiles). */
  room: number;
  /** Screenshot ids already in the composer (shown `Added`, not selectable). */
  addedIds?: readonly string[];
  /** Called with the selection, in selection order; the dialog closes itself afterwards. */
  onAdd: (items: PickedScreenshot[]) => void;
  onClose: () => void;
};

type State = {
  items: UserScreenshot[];
  /** The last page loaded (0 = none yet). */
  page: number;
  total: number;
  loading: boolean;
  error: unknown;
  /** The last "Load more" brought nothing new. */
  noMore: boolean;
};

const INITIAL: State = { items: [], page: 0, total: 0, loading: true, error: null, noMore: false };

/** F051 section 0.5. Cancel and Escape close; Add closes too. Focus returns to the opener (`From screenshots`). */
export function ScreenshotPickerDialog({ room, addedIds = [], onAdd, onClose }: ScreenshotPickerDialogProps) {
  const api = useApi();
  const { user } = useAuth();
  const username = user?.username ?? "";
  const [st, setSt] = useState<State>(INITIAL);
  const [selected, setSelected] = useState<string[]>([]);
  const gen = useRef(0);
  const gridRef = useRef<HTMLUListElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const firstFocusDone = useRef(false);
  const ref = useModal<HTMLDivElement>(true, onClose, { initialFocus: "[data-shot-picker-cancel]" });

  const load = useCallback(
    (page: number) => {
      const g = page === 1 ? ++gen.current : gen.current;
      setSt((s) => (page === 1 ? { ...INITIAL } : { ...s, loading: true, error: null, noMore: false }));
      api.listUserScreenshots(username, { page, perPage: SHOT_PICKER_PER_PAGE }).then(
        (res) => {
          if (g !== gen.current) return;
          setSt((s) => {
            const merged = page === 1 ? [] : [...s.items];
            const before = merged.length;
            const seen = new Set(merged.map((x) => x.id));
            for (const x of Array.isArray(res?.items) ? res.items : [])
              if (isPickableScreenshot(x) && !seen.has(x.id)) {
                seen.add(x.id);
                merged.push(x);
              }
            const noMore = page > 1 && merged.length === before;
            const t = Number(res?.total);
            const total = noMore ? merged.length : Number.isFinite(t) ? Math.max(t, merged.length) : merged.length;
            return { items: merged, page, total, loading: false, error: null, noMore };
          });
        },
        (e: unknown) => {
          if (g !== gen.current) return;
          setSt((s) => ({ ...s, loading: false, error: e }));
        },
      );
    },
    [api, username],
  );

  useEffect(() => {
    load(1);
  }, [load]);

  const added = new Set(addedIds);
  const left = Math.max(0, room - selected.length);
  const isDisabled = (id: string) => added.has(id) || (left <= 0 && !selected.includes(id));

  // Initial focus: the first enabled item once the first page is there (Cancel until then), unless the user moved on.
  useEffect(() => {
    if (firstFocusDone.current || st.page < 1) return;
    firstFocusDone.current = true;
    const active = document.activeElement;
    if (active !== cancelRef.current && active !== ref.current && active !== document.body) return;
    const first = gridRef.current?.querySelector<HTMLButtonElement>(".pf-shot-picker__item:not([aria-disabled=true])");
    first?.focus();
  }, [st.page, ref]);

  const toggle = (e: MouseEvent<HTMLButtonElement>, id: string) => {
    if (isDisabled(id)) {
      e.preventDefault();
      return;
    }
    setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  };

  const add = () => {
    if (!selected.length) return;
    const byId = new Map(st.items.map((s) => [s.id, s]));
    onAdd(selected.map((id) => ({ id, thumbUrl: byId.get(id)?.thumbUrl ?? null })));
    onClose();
  };

  const { items, total, loading, error, page, noMore } = st;
  const firstLoading = page === 0 && !error;
  const firstError = page === 0 && !!error;
  const hasMore = page > 0 && !noMore && items.length < total;
  const moreStatus = page > 0 && error ? `Couldn't load more: ${errorMessage(error)}` : "";

  let body;
  if (firstError) body = <LoadError message={SHOT_PICKER_ERROR} onRetry={() => load(1)} />;
  else if (firstLoading)
    body = (
      <p className="pf-shot-picker__loading pf-muted pf-small">
        <Spinner size={20} label={SHOT_PICKER_LOADING} />
      </p>
    );
  else if (items.length === 0) body = <p className="pf-muted">{SHOT_PICKER_EMPTY}</p>;
  else
    body = (
      <>
        <ul className="pf-shot-picker__grid" aria-label="Your screenshots" ref={gridRef}>
          {items.map((s) => {
            const pressed = selected.includes(s.id);
            const isAdded = added.has(s.id);
            const disabled = isDisabled(s.id);
            return (
              <li key={s.id}>
                <button
                  type="button"
                  className="pf-shot-picker__item"
                  aria-pressed={pressed}
                  aria-disabled={disabled ? "true" : undefined}
                  aria-label={shotPickerItemLabel(s)}
                  onClick={(e) => toggle(e, s.id)}
                >
                  <img src={api.url(s.thumbUrl)} alt="" loading="lazy" />
                  <span className="pf-shot-picker__label pf-small">{s.game.title}</span>
                  {isAdded && <span className="pf-badge">{SHOT_PICKER_ADDED}</span>}
                </button>
              </li>
            );
          })}
        </ul>
        <LoadMoreStatus message={moreStatus} onRetry={moreStatus ? () => load(page + 1) : undefined} />
        {hasMore && !error && (
          <div className="pf-shot-picker__more">
            <button
              type="button"
              className="pf-btn pf-btn--sm"
              ref={moreRef}
              aria-disabled={loading ? "true" : undefined}
              aria-busy={loading || undefined}
              onClick={() => !loading && load(page + 1)}
            >
              {loading ? <Spinner size={12} decorative /> : null} Load more
            </button>
          </div>
        )}
      </>
    );

  return (
    <div className="pf-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="pf-modal pf-modal--wide pf-shot-picker"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pf-shot-picker-title"
        aria-describedby="pf-shot-picker-room"
        ref={ref}
      >
        <h2 id="pf-shot-picker-title">{SHOT_PICKER_TITLE}</h2>
        <p className="pf-muted pf-small" id="pf-shot-picker-room" aria-live="polite">
          {shotPickerRoomText(left)}
        </p>
        <div className="pf-shot-picker__body">{body}</div>
        <div className="pf-modal__actions">
          <button type="button" className="pf-btn pf-btn--ghost" onClick={onClose} ref={cancelRef} data-shot-picker-cancel="">
            Cancel
          </button>
          <button type="button" className="pf-btn pf-btn--primary" disabled={selected.length === 0} onClick={add}>
            {shotPickerAddLabel(selected.length)}
          </button>
        </div>
      </div>
    </div>
  );
}
