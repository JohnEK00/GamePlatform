// F043: pure helpers for the private play history (Continue playing shelf, /me/history). No React, no I/O.
// Note: this file is kept ASCII-only on purpose (non-ASCII code points are written as numbers).

import type { PlayHistoryItem } from "./api/types";
import { timeAgo } from "./util";

/** The Play history page. */
export const PLAY_HISTORY_PATH = "/me/history";
/** Cards on the home page's Continue playing shelf. */
export const CONTINUE_PLAYING_SIZE = 4;
/** Page size of the Play history page. */
export const PLAY_HISTORY_PER_PAGE = 24;
/** The shelf's link to the history page: "Play history" + U+2192. */
export const PLAY_HISTORY_LINK_LABEL = `Play history ${String.fromCodePoint(0x2192)}`;

/**
 * A usable history item: an object whose `game` has string `id` and `title` and an `owner` with a string `username`,
 * plus a string `lastPlayedAt`. A missing or non-boolean `updatedSincePlayed` is accepted (it reads as false; use
 * {@link isUpdatedSincePlayed}).
 */
export function isValidPlayHistoryItem(x: unknown): x is PlayHistoryItem {
  if (!x || typeof x !== "object") return false;
  const it = x as Record<string, unknown>;
  if (typeof it.lastPlayedAt !== "string") return false;
  const g = it.game as Record<string, unknown> | null | undefined;
  if (!g || typeof g !== "object") return false;
  if (typeof g.id !== "string" || typeof g.title !== "string") return false;
  const o = g.owner as Record<string, unknown> | null | undefined;
  return !!o && typeof o === "object" && typeof o.username === "string";
}

/** `updatedSincePlayed`, with anything but `true` read as false. */
export function isUpdatedSincePlayed(item: { updatedSincePlayed?: unknown } | null | undefined): boolean {
  return !!item && item.updatedSincePlayed === true;
}

/** `Played {timeAgo(iso)}` (e.g. `Played 2 days ago`), or "" when `iso` doesn't parse. */
export function playedText(iso: string | null | undefined): string {
  if (typeof iso !== "string") return "";
  const ago = timeAgo(iso);
  return ago ? `Played ${ago}` : "";
}

/** The polite announcement after a Remove: `Removed {title} from your play history.` */
export function removedText(title: string): string {
  return `Removed ${title} from your play history.`;
}
