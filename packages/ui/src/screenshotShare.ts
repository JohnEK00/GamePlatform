// F051: share a screenshot as a post (docs/features/F051-screenshot-posts-and-home-picks.md, Part A). Pure helpers
// and texts: no React, no I/O. Kept ASCII-only on purpose (non-ASCII characters are built with String.fromCodePoint).

import type { ScreenshotPostImage, UserScreenshot } from "./api/types";

const ELLIPSIS = String.fromCodePoint(0x2026);

/** Screenshots per page in the composer's picker. */
export const SHOT_PICKER_PER_PAGE = 24;
/** The `?screenshot=` query parameter of your Posts section. */
export const SCREENSHOT_PARAM = "screenshot";
/** The longest screenshot id accepted from the URL (the server's limit). */
export const SCREENSHOT_ID_MAX = 100;

/** The `?screenshot=` value: a non-empty string of at most 100 characters, else null. */
export function parseScreenshotParam(v: string | null | undefined): string | null {
  if (typeof v !== "string" || !v) return null;
  return Array.from(v).length <= SCREENSHOT_ID_MAX ? v : null;
}

/** `/u/{username}/posts?screenshot={id}`: your Posts section with that screenshot added to the composer. */
export function postShareScreenshotPath(username: string, id: string): string {
  return `/u/${encodeURIComponent(username)}/posts?${SCREENSHOT_PARAM}=${encodeURIComponent(id)}`;
}

/** Shape check for `POST /api/post-images/from-screenshot` (201). */
export function isValidScreenshotPostImage(x: unknown): x is ScreenshotPostImage {
  if (!x || typeof x !== "object") return false;
  const r = x as Record<string, unknown>;
  for (const k of ["id", "imageUrl", "thumbUrl", "alt"]) if (typeof r[k] !== "string") return false;
  if (!r.id) return false;
  return r.gameId === null || typeof r.gameId === "string";
}

/** A picker item needs a string `id`, `thumbUrl` and `game.title`; others are dropped. */
export function isPickableScreenshot(x: unknown): x is UserScreenshot {
  if (!x || typeof x !== "object") return false;
  const s = x as Record<string, unknown>;
  if (typeof s.id !== "string" || !s.id || typeof s.thumbUrl !== "string") return false;
  const g = s.game as Record<string, unknown> | null | undefined;
  return !!g && typeof g === "object" && typeof g.title === "string";
}

/** The picker's room line: `n` = the images that still fit (4 - tiles - selected). */
export function shotPickerRoomText(n: number): string {
  const k = Math.max(0, Math.floor(Number(n) || 0));
  if (k === 0) return "No more images fit in this post.";
  return k === 1 ? "You can add 1 more image." : `You can add ${k} more images.`;
}

/** The picker's primary button: `Add 1 screenshot`, `Add {n} screenshots`, or `Add screenshots` with nothing selected. */
export function shotPickerAddLabel(n: number): string {
  const k = Math.max(0, Math.floor(Number(n) || 0));
  if (k === 0) return "Add screenshots";
  return k === 1 ? "Add 1 screenshot" : `Add ${k} screenshots`;
}

/** A picker item's accessible name: `Screenshot of {game title}`, plus `: {caption}` when there is one. */
export function shotPickerItemLabel(s: { caption?: string | null; game?: { title?: string } | null }): string {
  const title = s.game && typeof s.game.title === "string" ? s.game.title : "";
  const caption = typeof s.caption === "string" ? s.caption.trim() : "";
  return caption ? `Screenshot of ${title}: ${caption}` : `Screenshot of ${title}`;
}

/** The composer button that opens the picker. */
export const FROM_SCREENSHOTS_LABEL = "From screenshots";
export const SHOT_PICKER_TITLE = "Add from your screenshots";
export const SHOT_PICKER_LOADING = "Loading your screenshots";
export const SHOT_PICKER_EMPTY =
  "You haven't shared any screenshots yet. Press the camera button under a game while you play, then post the shot to the game page.";
export const SHOT_PICKER_ERROR = "Couldn't load your screenshots.";
/** A picker item already in the composer. */
export const SHOT_PICKER_ADDED = "Added";
/** A screenshot tile while the server copies it (no progress). */
export const SHOT_TILE_ADDING = `Adding${ELLIPSIS}`;
/** The lightbox action (the screenshot's author only). */
export const SHARE_AS_POST_LABEL = "Share as a post";

export const SCREENSHOT_SHARE_HELP_QUESTION = "Can I share a screenshot in a post?";
export const SCREENSHOT_SHARE_HELP_ANSWER =
  "Yes. Open one of your screenshots and choose Share as a post, or choose From screenshots in the post composer. Its caption becomes the image description, which you can change before posting. The post gets a copy: deleting the screenshot later doesn't change the post.";
