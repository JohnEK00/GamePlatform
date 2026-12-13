/**
 * F048: pure helpers for route-change focus and page announcements (spec F041 section 0.9 to 0.11).
 * The stateful part (timers, observer, live region) lives in components/RouteFocus.tsx and is used by Layout only.
 */

/** How long a page routine waits for the new page's h1 (or `.pf-empty`) before it settles on `#pf-main`. */
export const ROUTE_FOCUS_WAIT_MS = 5000;
/** The live region is emptied at once and filled after this delay, so repeated texts are spoken again. */
export const ROUTE_ANNOUNCE_DELAY_MS = 100;
/** The profile shell's sections (`/u/{u}/{section}`); they share one outlet key with `/u/{u}`. */
export const PROFILE_SECTIONS = ["posts", "games", "screenshots", "collections"] as const;

const SITE_NAME = "Pixelforge Arcade";
/** U+00B7 MIDDLE DOT, the separator useDocumentTitle puts before the site name (kept out of the ASCII source). */
const MIDDLE_DOT = String.fromCharCode(0xb7);
const TITLE_SUFFIX = ` ${MIDDLE_DOT} ${SITE_NAME}`;
const PROFILE_SHELL_RE = new RegExp(`^/u/([^/]+)(?:/(?:${PROFILE_SECTIONS.join("|")}))?/?$`, "i");

/**
 * The lowercased username when `pathname` is in a profile shell (`/u/{u}` or one of its sections, with an optional
 * trailing `/`), else null. `/u/{u}/followers` and `/me` are not in the shell.
 */
export function profileShellUser(pathname: string): string | null {
  const m = PROFILE_SHELL_RE.exec(pathname);
  return m ? m[1].toLowerCase() : null;
}

/**
 * How a committed navigation from `prev` to `next` is handled: `"none"` (same pathname; only the query or hash
 * changed), `"section"` (both in the same profile shell) or `"page"`.
 */
export function routeChangeKind(prev: string, next: string): "none" | "section" | "page" {
  if (prev === next) return "none";
  const a = profileShellUser(prev);
  if (a !== null && a === profileShellUser(next)) return "section";
  return "page";
}

/** Layout's `<Outlet key>`: one key per profile shell (sections keep the shell), the pathname otherwise. */
export function routeOutletKey(pathname: string): string {
  const user = profileShellUser(pathname);
  return user !== null ? `/u/${user}` : pathname;
}

/** The live-region text for a document title: the title without the middle-dot `Pixelforge Arcade` suffix. */
export function pageAnnouncement(title: string): string {
  const t = (title.endsWith(TITLE_SUFFIX) ? title.slice(0, -TITLE_SUFFIX.length) : title).trim();
  return t || SITE_NAME;
}

/** True for a text-entry element: an input (not hidden), a textarea, a select or `[contenteditable="true"]`. */
export function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName.toLowerCase();
  if (tag === "input") return (el.getAttribute("type") ?? "").toLowerCase() !== "hidden";
  if (tag === "textarea" || tag === "select") return true;
  return el.getAttribute("contenteditable") === "true";
}
