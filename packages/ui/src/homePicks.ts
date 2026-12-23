// F047: curated home picks (docs/features/F051-screenshot-posts-and-home-picks.md, Part B). Pure helpers and texts:
// no React, no I/O. Kept ASCII-only on purpose (non-ASCII characters are built with String.fromCodePoint).

import type { AdminHomePicks, HomeFeaturedItem, HomePick } from "./api/types";

/** The places of the home Featured block an admin can fill. */
export const HOME_PICKS_MAX = 4;
/** The admin page. */
export const HOME_PICKS_PATH = "/admin/home-picks";

const isGame = (g: unknown): boolean => {
  if (!g || typeof g !== "object") return false;
  const r = g as Record<string, unknown>;
  return typeof r.id === "string" && !!r.id && typeof r.title === "string";
};

/** Shape check for an item of `GET /api/home/featured`; invalid items are dropped. */
export function isValidHomeFeaturedItem(x: unknown): x is HomeFeaturedItem {
  if (!x || typeof x !== "object") return false;
  const r = x as Record<string, unknown>;
  return isGame(r.game) && (r.source === "pick" || r.source === "topRated");
}

/** Shape check for an item of `GET`/`PUT /api/admin/home-picks`; invalid items are dropped. */
export function isValidHomePick(x: unknown): x is HomePick {
  if (!x || typeof x !== "object") return false;
  const r = x as Record<string, unknown>;
  if (!isGame(r.game) || typeof r.position !== "number" || typeof r.visible !== "boolean" || typeof r.pickedAt !== "string") return false;
  if (r.pickedBy === null) return true;
  const u = r.pickedBy as Record<string, unknown> | undefined;
  return !!u && typeof u === "object" && typeof u.username === "string";
}

/** The valid picks of a `GET`/`PUT /api/admin/home-picks` response, in position order. */
export function homePicksOf(res: AdminHomePicks | null | undefined): HomePick[] {
  const items = res && Array.isArray(res.items) ? res.items.filter(isValidHomePick) : [];
  return items.slice().sort((a, b) => a.position - b.position);
}

export const STAFF_PICK_LABEL = "Staff pick";
export const TOP_RATED_HERO_LABEL = "#1 top rated";

/**
 * The Featured block's badge for the item at `index` (0 = the hero): `Staff pick` on picks; the hero's
 * `#1 top rated` when it isn't a pick; null (no badge) on top-rated side items.
 */
export function featuredBadge(item: Pick<HomeFeaturedItem, "source">, index: number): string | null {
  if (item.source === "pick") return STAFF_PICK_LABEL;
  return index === 0 ? TOP_RATED_HERO_LABEL : null;
}

// ---- The Home picks page (section 0.14) ----

export const HOME_PICKS_TITLE = "Home picks";
export const HOME_PICKS_DESCRIPTION = "Choose up to 4 games for the Featured block on the home page. Empty places show the top-rated games. Creators are notified when their game is added.";
export const HOME_PICKS_LIST_TITLE = "Picks";
export const HOME_PICKS_EMPTY = "No picks. The Featured block shows the top-rated games.";
export const HOME_PICKS_ADD_TITLE = "Add a game";
export const HOME_PICKS_SEARCH_LABEL = "Search published games";
export const HOME_PICKS_FULL_TEXT = "Remove a pick to add another.";
export const HOME_PICK_HIDDEN_BADGE = "Hidden: unpublished";
export const HOME_PICKS_SAVE_ERROR = "Couldn't save home picks";
export const HOME_PICKS_ADMINS_ONLY = "You need the admin role to manage home picks.";

/** `{n} of 4`. */
export const homePicksCountText = (n: number) => `${n} of ${HOME_PICKS_MAX}`;
/** `Picked {ago} by @{username}`, or `Picked {ago}` when the picking account is gone. */
export const homePickedText = (ago: string, username: string | null | undefined) => (username ? `Picked ${ago} by @${username}` : `Picked ${ago}`);
export const homePicksMoveUpLabel = (title: string) => `Move ${title} up`;
export const homePicksMoveDownLabel = (title: string) => `Move ${title} down`;
export const homePicksRemoveLabel = (title: string) => `Remove ${title} from home picks`;
export const homePicksAddLabel = (title: string) => `Add ${title} to home picks`;
export const homePicksAddedLabel = (title: string) => `Added: ${title}`;
/** Announced after a move; `k` is the 1-based place. */
export const homePicksMovedText = (title: string, k: number) => `${title} moved to place ${k}.`;
export const homePicksRemovedText = (title: string) => `${title} removed from home picks.`;
export const homePicksAddedText = (title: string) => `${title} added to home picks.`;

// ---- The game page panel (section 0.15) ----

export const HOME_PICK_PANEL_TITLE = "Home page";
export const FEATURE_ON_HOME_LABEL = "Feature on home";
export const REMOVE_FROM_HOME_LABEL = "Remove from home";
export const HOME_PICKS_FULL_PANEL = "Home picks are full.";
export const MANAGE_HOME_PICKS_LABEL = "Manage home picks";
export const FEATURED_ON_HOME_TOAST = "Featured on the home page";
export const REMOVED_FROM_HOME_TOAST = "Removed from the home page";
/** The toast detail when the re-read finds all places taken (the panel then shows its full state). */
export const HOME_PICKS_FULL_TOAST_DETAIL = "Another admin filled the last place. Remove a pick on Manage home picks first.";
/** The toast detail for a 409/422 from the PUT: the saved list changed under us (the panel is refreshed). */
export const HOME_PICKS_CHANGED_DETAIL = "The home picks changed meanwhile. The panel is up to date now; try again.";
/** `Staff pick, place {k} of 4.` (`k` 1-based). */
export const homePickPlaceText = (k: number) => `Staff pick, place ${k} of ${HOME_PICKS_MAX}.`;
