// F034: where every navigation link lives (pure data and helpers; no React).

/** One destination in a nav surface. `when` hides it unless the condition holds. */
export type NavItem = { id: string; label: string; to: string; when?: "signedIn" | "admin" | "collections" };

/** Wide header main nav (F034 0.2.1). */
export const MAIN_NAV: readonly NavItem[] = [
  { id: "browse", label: "Browse", to: "/browse" },
  { id: "creators", label: "Creators", to: "/creators" },
  { id: "feed", label: "Feed", to: "/feed", when: "signedIn" },
  { id: "studio", label: "Studio", to: "/studio" },
];

/** Menu-sheet link groups (F034 0.5.3); the account group ("You") is ACCOUNT_ITEMS. */
export const SHEET_GROUPS: readonly { key: "explore" | "create" | "arcade"; label: string; items: readonly NavItem[] }[] = [
  {
    key: "explore",
    label: "Explore",
    items: [
      { id: "browse", label: "Browse", to: "/browse" },
      { id: "creators", label: "Creators", to: "/creators" },
      { id: "feed", label: "Feed", to: "/feed", when: "signedIn" },
    ],
  },
  {
    key: "create",
    label: "Create",
    items: [
      { id: "studio", label: "Studio", to: "/studio" },
      { id: "docs", label: "Make a game", to: "/docs" },
      { id: "upload", label: "Upload a game", to: "/upload", when: "signedIn" },
    ],
  },
  {
    key: "arcade",
    label: "Pixelforge Arcade",
    items: [
      { id: "about", label: "About", to: "/about" },
      { id: "help", label: "Help", to: "/help" },
    ],
  },
];

/** User menu items (wide) and the sheet's "You" group, before Log out (F034 0.3.1). */
export const ACCOUNT_ITEMS: readonly NavItem[] = [
  { id: "profile", label: "Profile", to: "/me" },
  { id: "dashboard", label: "My games", to: "/dashboard" },
  { id: "favorites", label: "Favorites", to: "/favorites" },
  // F043: the private play history.
  { id: "history", label: "Play history", to: "/me/history" },
  // F055: the private saved posts.
  { id: "saved", label: "Saved posts", to: "/me/saved" },
  { id: "collections", label: "Collections", to: "/collections", when: "collections" },
  { id: "settings", label: "Settings", to: "/settings" },
  { id: "admin", label: "Moderation", to: "/admin", when: "admin" },
];

/** The items whose `when` condition holds. */
export function visibleItems(items: readonly NavItem[], ctx: { signedIn: boolean; admin: boolean; collections: boolean }): NavItem[] {
  return items.filter((it) => {
    switch (it.when) {
      case undefined:
        return true;
      case "signedIn":
        return ctx.signedIn;
      case "admin":
        return ctx.signedIn && ctx.admin;
      case "collections":
        return ctx.signedIn && ctx.collections;
      default:
        return false;
    }
  });
}

export type FooterLink = { label: string; to: string; exact: boolean };
export type FooterColumn = { key: "play" | "create" | "arcade"; label: string; links: readonly FooterLink[] };

/** Footer columns (F034 0.6.2). `exact: false` means a plain Link (never `aria-current`). */
export const FOOTER_COLUMNS: readonly FooterColumn[] = [
  {
    key: "play",
    label: "Play",
    links: [
      { label: "Browse", to: "/browse", exact: true },
      { label: "Creators", to: "/creators", exact: true },
      // F033: the tags index is the Tags tab of /search. A plain Link: a NavLink would match every /search.
      { label: "Tags", to: "/search?type=tags", exact: false },
    ],
  },
  {
    key: "create",
    label: "Create",
    links: [
      { label: "Studio", to: "/studio", exact: true },
      { label: "Docs", to: "/docs", exact: true },
      { label: "Upload", to: "/upload", exact: true },
    ],
  },
  {
    key: "arcade",
    label: "Arcade",
    links: [
      { label: "About", to: "/about", exact: true },
      { label: "Help", to: "/help", exact: true },
      { label: "Report a problem", to: "/help?topic=reporting", exact: false },
    ],
  },
];

/** Whether the account item `id` is the current page (F034 0.7). */
export function accountLinkCurrent(id: string, pathname: string, username: string): boolean {
  const p = pathname.toLowerCase();
  const u = "/u/" + username.toLowerCase();
  switch (id) {
    case "profile":
      return p === u || (p.startsWith(u + "/") && p !== u + "/collections") || p === "/me";
    case "collections":
      return p === u + "/collections" || p === "/collections";
    case "history":
      return p === "/me/history";
    case "saved":
      return p === "/me/saved";
    case "dashboard":
    case "favorites":
    case "settings":
    case "admin":
      return p === "/" + id;
    default:
      return false;
  }
}

/** Help page topics, in page order (F037). */
export const HELP_TOPIC_IDS = ["account", "playing", "controls", "saves", "uploading", "screenshots", "collections", "posts", "reporting", "desktop"] as const;

export type HelpTopicId = (typeof HELP_TOPIC_IDS)[number];

export function isHelpTopicId(x: unknown): x is HelpTopicId {
  return typeof x === "string" && (HELP_TOPIC_IDS as readonly string[]).includes(x);
}

/** `/help`, or `/help?topic={id}` (deep link to a topic). */
export function helpPath(topic?: HelpTopicId): string {
  return topic ? `/help?topic=${topic}` : "/help";
}
