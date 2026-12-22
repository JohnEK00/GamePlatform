// F060: "Online co-op · 1–4" / "Online PvP · 2–4" badges for the game page and game cards (ASCII-only source).
import type { GameMultiplayer } from "../api/types";

const DOT = "\u00b7";
const DASH = "\u2013";

/** The block when it is well formed (mode coop/pvp, 1 <= min <= max), else null. Older servers omit it. */
export function multiplayerOf(game: { multiplayer?: GameMultiplayer | null }): GameMultiplayer | null {
  const mp = game.multiplayer;
  if (!mp || typeof mp !== "object" || (mp.mode !== "coop" && mp.mode !== "pvp")) return null;
  const max = Number(mp.maxPlayers);
  const min = mp.minPlayers === undefined || mp.minPlayers === null ? 1 : Number(mp.minPlayers);
  if (!Number.isInteger(max) || !Number.isInteger(min) || min < 1 || max < min) return null;
  return { mode: mp.mode, minPlayers: min, maxPlayers: max };
}

function range(mp: GameMultiplayer, sep: string): string {
  return mp.minPlayers === mp.maxPlayers ? String(mp.maxPlayers) : `${mp.minPlayers}${sep}${mp.maxPlayers}`;
}

/** Visible badge text: `Online co-op · 1–4`, `Online PvP · 2–4`, or one number when min = max. */
export function multiplayerLabel(mp: GameMultiplayer): string {
  return `Online ${mp.mode === "pvp" ? "PvP" : "co-op"} ${DOT} ${range(mp, DASH)}`;
}

/** Spoken form, e.g. "online co-op for 1 to 4 players" / "online PvP for 2 players". */
export function multiplayerSpoken(mp: GameMultiplayer): string {
  const n = range(mp, " to ");
  return `online ${mp.mode === "pvp" ? "PvP" : "co-op"} for ${n} ${n === "1" ? "player" : "players"}`;
}

export type MultiplayerBadgeProps = {
  game: { multiplayer?: GameMultiplayer | null };
  className?: string;
  /** On a card the link's aria-label already says it: hide the badge from assistive tech. */
  decorative?: boolean;
};

/** Renders nothing for games without (a valid) `multiplayer`. Never interactive (DESIGN.md 4.3). */
export function MultiplayerBadge({ game, className = "", decorative }: MultiplayerBadgeProps) {
  const mp = multiplayerOf(game);
  if (!mp) return null;
  const label = multiplayerLabel(mp);
  const spoken = multiplayerSpoken(mp);
  return (
    <span className={`pf-badge pf-badge--mp pf-badge--mp-${mp.mode} ${className}`.trim()} title={label} aria-hidden={decorative || undefined}>
      <span aria-hidden="true">{label}</span>
      {!decorative && <span className="pf-sr-only">{spoken.charAt(0).toUpperCase() + spoken.slice(1)}</span>}
    </span>
  );
}
