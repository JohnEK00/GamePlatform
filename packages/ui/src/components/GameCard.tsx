import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { GameSummary } from "../api/types";
import { playedText } from "../history";
import { formatCount, formatDate, isRecentlyUpdated, timeAgo } from "../util";
import { FavoriteButton } from "./Favorite";
import { Avatar, Skeleton, StarsDisplay, Thumbnail } from "./common";
import { MultiplayerBadge, multiplayerOf, multiplayerSpoken } from "./MultiplayerBadge";

/** F003: optional emphasis for discovery shelves. */
export type GameCardHighlight = "trending" | "related";

export type GameCardProps = {
  game: GameSummary;
  showStatus?: boolean;
  /** "trending": weekly plays replace the all-time count; "related": shows shared tags. */
  highlight?: GameCardHighlight;
  /** With highlight="related": the tags shared with the source game (up to 2 are shown). */
  sharedTags?: string[];
  /** F043: shows "Played {timeAgo}" and switches to the history badge rule (no 7-day "Updated" badge). */
  lastPlayedAt?: string;
  /** F043: with lastPlayedAt, shows the "New version" badge. */
  updatedSincePlayed?: boolean;
  /** F043: rendered last in the card body (the history page's Remove button). */
  actions?: ReactNode;
};

function isParseableDate(iso: unknown): iso is string {
  return typeof iso === "string" && iso !== "" && !Number.isNaN(new Date(iso).getTime());
}

export function GameCard({ game, showStatus, highlight, sharedTags, lastPlayedAt, updatedSincePlayed, actions }: GameCardProps) {
  // Older servers don't send playsWeek: treat it as 0.
  const playsWeek = typeof game.playsWeek === "number" && game.playsWeek > 0 ? game.playsWeek : 0;
  const showTrending = highlight === "trending" && playsWeek > 0;
  const shown = highlight === "related" && sharedTags ? sharedTags.slice(0, 2) : [];
  // F043: history mode only when lastPlayedAt parses; otherwise the normal badge rule.
  const historyMode = isParseableDate(lastPlayedAt);
  const played = historyMode ? playedText(lastPlayedAt) : "";
  // F004: "Draft" wins over "Updated"; older servers omit lastUpdatedAt (no badge).
  const showDraft = !!showStatus && !game.published;
  const showNewVersion = historyMode && !showDraft && updatedSincePlayed === true;
  const showUpdated = !historyMode && !showDraft && isRecentlyUpdated(game);
  const updatedTitle = showUpdated ? `Updated ${timeAgo(game.lastUpdatedAt as string)}` : "";
  const newVersionTitle = showNewVersion
    ? isParseableDate(game.lastUpdatedAt)
      ? `Updated ${timeAgo(game.lastUpdatedAt)}, after you last played`
      : "Updated after you last played"
    : "";
  // N7: the link's aria-label replaces its content, so the badge must be part of the label (and the
  // visual badge is hidden from AT to avoid a double announcement).
  // F060: the multiplayer badge is decorative too; its spoken form ends the label.
  const mp = multiplayerOf(game);
  const linkLabel = `Play ${game.title}${
    showDraft
      ? ", draft"
      : showNewVersion
        ? ", updated since you last played"
        : showUpdated
          ? `, ${updatedTitle.charAt(0).toLowerCase()}${updatedTitle.slice(1)}`
          : ""
  }${mp ? `, ${multiplayerSpoken(mp)}` : ""}`;
  return (
    <article className="pf-card">
      <Link to={`/games/${game.id}`} className="pf-card__link" aria-label={linkLabel}>
        <Thumbnail src={game.thumbnailUrl} seed={game.id} alt="" />
        <span className="pf-card__play" aria-hidden="true">
          ▶
        </span>
        {showDraft && (
          <span className="pf-badge pf-badge--draft pf-card__badge" aria-hidden="true">
            Draft
          </span>
        )}
        {showUpdated && (
          <span className="pf-badge pf-badge--updated pf-card__badge" title={updatedTitle} aria-hidden="true">
            Updated
          </span>
        )}
        {showNewVersion && (
          <span className="pf-badge pf-badge--updated pf-card__badge" aria-hidden="true" title={newVersionTitle}>
            New version
          </span>
        )}
        <MultiplayerBadge game={game} decorative className="pf-card__badge pf-card__badge--end" />
      </Link>
      <div className="pf-card__body">
        <h3 className="pf-card__title">
          <Link to={`/games/${game.id}`}>{game.title}</Link>
        </h3>
        <Link to={`/u/${encodeURIComponent(game.owner.username)}`} className="pf-card__owner">
          <Avatar user={game.owner} size={18} />
          <span>{game.owner.displayName || game.owner.username}</span>
        </Link>
        {played && (
          <p className="pf-card__played pf-muted pf-small">
            <time dateTime={lastPlayedAt} title={formatDate(lastPlayedAt as string)}>
              {played}
            </time>
          </p>
        )}
        {shown.length > 0 && (
          <p className="pf-card__shared" title={`Shares ${shown.map((t) => `#${t}`).join(", ")}`}>
            {shown.map((t) => `#${t}`).join(" ")}
          </p>
        )}
        <div className="pf-card__meta">
          {showTrending ? (
            <span className="pf-card__trending" title={`${playsWeek} plays in the last 7 days`}>
              <span aria-hidden="true">🔥</span> {formatCount(playsWeek)}
              <span className="pf-sr-only"> plays</span> this week
            </span>
          ) : (
            <span title={`${game.plays} plays`}>
              <span aria-hidden="true">▶</span> {formatCount(game.plays)}
              <span className="pf-sr-only"> plays</span>
            </span>
          )}
          {game.ratingCount > 0 ? <StarsDisplay value={game.ratingAvg} count={game.ratingCount} /> : <span className="pf-muted">Not rated</span>}
          <FavoriteButton gameId={game.id} gameTitle={game.title} favorites={game.favorites ?? 0} />
        </div>
        {actions != null && actions !== false && <div className="pf-card__actions">{actions}</div>}
      </div>
    </article>
  );
}

export function GameCardSkeleton() {
  return (
    <div className="pf-card pf-card--skeleton" aria-hidden="true">
      <Skeleton className="pf-thumb" height="auto" />
      <div className="pf-card__body">
        <Skeleton width="70%" height={18} />
        <Skeleton width="40%" height={14} />
        <Skeleton width="55%" height={12} />
      </div>
    </div>
  );
}

export function GameGrid({
  games,
  loading,
  skeletons = 8,
  showStatus,
  highlight,
  sharedTagsById,
}: {
  games?: GameSummary[];
  loading?: boolean;
  skeletons?: number;
  showStatus?: boolean;
  highlight?: GameCardHighlight;
  sharedTagsById?: Record<string, string[]>;
}) {
  return (
    <div className="pf-grid" aria-busy={loading || undefined}>
      {loading
        ? Array.from({ length: skeletons }, (_, i) => <GameCardSkeleton key={i} />)
        : games?.map((g) => (
            <GameCard key={g.id} game={g} showStatus={showStatus} highlight={highlight} sharedTags={sharedTagsById?.[g.id]} />
          ))}
    </div>
  );
}
