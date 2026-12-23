// F047 section 0.15: the game page's `Home page` panel (admins, published games): Feature on home / Remove from home.
// Note: this file is kept ASCII-only on purpose (non-ASCII characters are built with String.fromCodePoint).

import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Link } from "react-router-dom";
import { isApiError } from "../api/client";
import type { HomePick } from "../api/types";
import { useAuth } from "../context/auth";
import { useApi } from "../context/config";
import { useToast } from "../context/toast";
import {
  FEATURE_ON_HOME_LABEL,
  FEATURED_ON_HOME_TOAST,
  HOME_PICK_PANEL_TITLE,
  HOME_PICKS_CHANGED_DETAIL,
  HOME_PICKS_FULL_PANEL,
  HOME_PICKS_FULL_TOAST_DETAIL,
  HOME_PICKS_MAX,
  HOME_PICKS_PATH,
  HOME_PICKS_SAVE_ERROR,
  homePickPlaceText,
  homePicksOf,
  MANAGE_HOME_PICKS_LABEL,
  REMOVE_FROM_HOME_LABEL,
  REMOVED_FROM_HOME_TOAST,
} from "../homePicks";
import { errorMessage } from "../util";
import { Spinner } from "./common";

export type HomePickPanelProps = {
  /** The game of the page (`published: false` hides the panel). */
  game: { id: string; title?: string; published?: boolean };
};

/**
 * F047 section 0.15. Rendered for admins on published games only; hidden while the list loads and on load errors.
 * Each press re-reads the saved list, then PUTs it with this game appended or removed (the last write wins).
 * When the re-read already has the wanted state, the press is done without a PUT; when it finds all places
 * taken, the panel switches to its full state instead of sending five ids. A 409/422 from the PUT is told
 * in plain words and refreshes the panel.
 */
export function HomePickPanel({ game }: HomePickPanelProps) {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const visible = isAdmin && game.published !== false;
  if (!visible) return null;
  return <HomePickPanelInner gameId={game.id} />;
}

function HomePickPanelInner({ gameId }: { gameId: string }) {
  const api = useApi();
  const toast = useToast();
  const [picks, setPicks] = useState<HomePick[] | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  useEffect(() => {
    let alive = true;
    setPicks(null);
    api.adminHomePicks().then(
      (res) => {
        if (alive) setPicks(homePicksOf(res));
      },
      (e: unknown) => {
        if (alive) console.warn("Couldn't load home picks", e);
      },
    );
    return () => {
      alive = false;
    };
  }, [api, gameId]);

  if (!picks) return null;
  const index = picks.findIndex((p) => p.game.id === gameId);
  const picked = index >= 0;
  const full = !picked && picks.length >= HOME_PICKS_MAX;

  const press = async (e: MouseEvent<HTMLButtonElement>) => {
    if (busyRef.current || full) {
      e.preventDefault();
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      // Re-read right before writing, so another admin's change isn't overwritten wholesale.
      const fresh = homePicksOf(await api.adminHomePicks());
      const ids = fresh.map((p) => p.game.id);
      const present = ids.includes(gameId);
      // Already in the wanted state (another admin did it): treat it as done, without a PUT.
      if (picked ? !present : present) {
        setPicks(fresh);
        toast.success(picked ? REMOVED_FROM_HOME_TOAST : FEATURED_ON_HOME_TOAST);
        return;
      }
      // Feature, but the places filled up meanwhile: show the panel's full state instead of sending five ids.
      if (!picked && ids.length >= HOME_PICKS_MAX) {
        setPicks(fresh);
        toast.error(HOME_PICKS_FULL_PANEL, HOME_PICKS_FULL_TOAST_DETAIL);
        return;
      }
      const next = picked ? ids.filter((id) => id !== gameId) : [...ids, gameId];
      const saved = homePicksOf(await api.putAdminHomePicks(next));
      setPicks(saved);
      toast.success(picked ? REMOVED_FROM_HOME_TOAST : FEATURED_ON_HOME_TOAST);
    } catch (err) {
      if (isApiError(err) && (err.status === 409 || err.status === 422)) {
        // The saved list changed between the re-read and the PUT: say so plainly and refresh the panel.
        toast.error(HOME_PICKS_SAVE_ERROR, HOME_PICKS_CHANGED_DETAIL);
        try {
          setPicks(homePicksOf(await api.adminHomePicks()));
        } catch (e) {
          console.warn("Couldn't reload home picks", e);
        }
      } else {
        toast.error(HOME_PICKS_SAVE_ERROR, errorMessage(err));
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  // One button element in both states, so focus stays on it while its text changes (DESIGN section 4.9).
  return (
    <section className="pf-panel pf-home-pick-panel" aria-label={HOME_PICK_PANEL_TITLE}>
      <h2 className="pf-panel__title">{HOME_PICK_PANEL_TITLE}</h2>
      {picked ? <p className="pf-small">{homePickPlaceText(index + 1)}</p> : null}
      <button
        type="button"
        className={picked ? "pf-btn pf-btn--sm pf-btn--ghost" : "pf-btn pf-btn--sm"}
        aria-disabled={full || busy ? "true" : undefined}
        aria-busy={busy || undefined}
        onClick={(e) => void press(e)}
      >
        {busy ? <Spinner size={12} decorative /> : null} {picked ? REMOVE_FROM_HOME_LABEL : FEATURE_ON_HOME_LABEL}
      </button>
      {full ? <p className="pf-muted pf-small">{HOME_PICKS_FULL_PANEL}</p> : null}
      <p className="pf-small pf-home-pick-panel__manage">
        <Link to={HOME_PICKS_PATH}>{MANAGE_HOME_PICKS_LABEL}</Link>
      </p>
    </section>
  );
}
