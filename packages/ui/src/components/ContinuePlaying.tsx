// F043 section 0.6: the signed-in "Continue playing" shelf at the top of the home page.
// Note: this file is kept ASCII-only on purpose (non-ASCII code points are written as numbers).

import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { PlayHistoryItem } from "../api/types";
import { useApi } from "../context/config";
import { useAuth } from "../context/auth";
import { CONTINUE_PLAYING_SIZE, isUpdatedSincePlayed, isValidPlayHistoryItem, PLAY_HISTORY_LINK_LABEL, PLAY_HISTORY_PATH } from "../history";
import { GameCard } from "./GameCard";

/**
 * Up to {@link CONTINUE_PLAYING_SIZE} recently played games, newest first, with "Played ..." and the "New version"
 * badge. Renders nothing while auth or the request is loading (no skeleton, so new players never see a heading
 * flash), when signed out, on any error (including 404 from an older server) and when no valid item comes back.
 */
export function ContinuePlaying() {
  const api = useApi();
  const { user, loading: authLoading } = useAuth();
  const userId = user?.id ?? null;
  const [items, setItems] = useState<PlayHistoryItem[]>([]);

  useEffect(() => {
    setItems([]);
    if (authLoading || !userId) return;
    let alive = true;
    api.listPlayHistory({ page: 1, perPage: CONTINUE_PLAYING_SIZE }).then(
      (r) => {
        if (!alive) return;
        const all = Array.isArray(r?.items) ? r.items : [];
        setItems(all.filter(isValidPlayHistoryItem).slice(0, CONTINUE_PLAYING_SIZE));
      },
      () => {
        if (alive) setItems([]);
      },
    );
    return () => {
      alive = false;
    };
  }, [api, userId, authLoading]);

  if (!userId || items.length === 0) return null;

  return (
    <section className="pf-shelf pf-home-shelf pf-home-continue" aria-labelledby="pf-home-continue-title">
      <div className="pf-shelf__head">
        <h2 id="pf-home-continue-title" className="pf-section-title">
          Continue playing
        </h2>
        <Link className="pf-shelf__more" to={PLAY_HISTORY_PATH}>
          {PLAY_HISTORY_LINK_LABEL}
        </Link>
      </div>
      <div className="pf-grid">
        {items.map((it) => (
          <GameCard key={it.game.id} game={it.game} lastPlayedAt={it.lastPlayedAt} updatedSincePlayed={isUpdatedSincePlayed(it)} />
        ))}
      </div>
    </section>
  );
}
