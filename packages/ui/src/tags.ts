// F036: pure helpers for tag pages (docs/API.md section F036, spec docs/features/F036-tag-pages-and-pinned-posts.md).
// No React and no I/O.

import type { CollectionSummary } from "./api/types";
import { tagCountText } from "./search";

/** Games per page on a tag page (`GET /api/games?tag=&perPage=24`). */
export const TAG_PAGE_PER_PAGE = 24;
/** Collections per "page" of the tag page's Collections section. */
export const TAG_COLLECTIONS_PER_PAGE = 6;

/** A tag as F003 stores it: trimmed, then lowercased. */
export function normaliseTag(raw: string): string {
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

export type TagPathOptions = { sort?: string | null; page?: number | null };

/**
 * `/tags/{encodeURIComponent(tag)}` plus, in this order: `sort` (omitted for `new` or absent) and `page` (omitted when
 * 1 or less, or not an integer). E.g. `tagPath("tower defense", { sort: "top", page: 2 })` =
 * `/tags/tower%20defense?sort=top&page=2`.
 */
export function tagPath(tag: string, { sort, page }: TagPathOptions = {}): string {
  const params = new URLSearchParams();
  if (typeof sort === "string" && sort !== "" && sort !== "new") params.set("sort", sort);
  if (typeof page === "number" && Number.isSafeInteger(page) && page > 1) params.set("page", String(page));
  const qs = params.toString();
  const path = `/tags/${encodeURIComponent(tag)}`;
  return qs ? `${path}?${qs}` : path;
}

/** The tag page's count line: `1 game`, `1,234 games`; for `sort=updated`, `1 updated game` / `3 updated games`. */
export function tagGamesText(total: number, sort?: string | null): string {
  if (sort === "updated") return `${total.toLocaleString("en-US")} ${total === 1 ? "updated game" : "updated games"}`;
  return tagCountText(total);
}

/** The Collections section heading (without its count): `Collections with #puzzle games`. */
export function tagCollectionsTitle(tag: string): string {
  return `Collections with #${tag} games`;
}

/** F054: posts per "page" of the tag page's Posts section (`GET /api/tags/{tag}/posts?limit=5`). */
export const TAG_POSTS_PER_PAGE = 5;

/** F054: the Posts section heading (no count): `Posts with #puzzle`. */
export function tagPostsTitle(tag: string): string {
  return `Posts with #${tag}`;
}

/** F054: the Posts section's empty text. */
export function tagPostsEmptyText(tag: string): string {
  return `No posts with #${tag} yet. Add #${tag} to a post to show it here.`;
}

/** F058: the tag page Posts section's head link (signed in): `Post with #puzzle`. */
export function postWithTagLabel(tag: string): string {
  return `Post with #${tag}`;
}

/** F058: the Posts section's empty text for signed-in viewers (the head link is the invitation). */
export function tagPostsEmptyTextSignedIn(tag: string): string {
  return `No posts with #${tag} yet.`;
}

/** One `GET /api/tags/{tag}/collections` item: a string `id` and `title`, and an `owner` with a string `username`. */
export function isValidTagCollection(x: unknown): x is CollectionSummary {
  if (!x || typeof x !== "object") return false;
  const c = x as Record<string, unknown>;
  const owner = c.owner as Record<string, unknown> | null | undefined;
  return typeof c.id === "string" && typeof c.title === "string" && !!owner && typeof owner === "object" && typeof owner.username === "string";
}
