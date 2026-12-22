import { describe, expect, it } from "vitest";
import { ACCOUNT_ITEMS, accountLinkCurrent, FOOTER_COLUMNS, HELP_TOPIC_IDS, helpPath, isHelpTopicId, MAIN_NAV, SHEET_GROUPS, visibleItems } from "../nav";

const labels = (xs: { label: string }[]) => xs.map((x) => x.label);

describe("nav.ts (F034)", () => {
  it("MAIN_NAV per auth state", () => {
    expect(labels(visibleItems(MAIN_NAV, { signedIn: false, admin: false, collections: true }))).toEqual(["Browse", "Creators", "Studio"]);
    expect(labels(visibleItems(MAIN_NAV, { signedIn: true, admin: false, collections: true }))).toEqual(["Browse", "Creators", "Feed", "Studio"]);
    expect(MAIN_NAV.map((i) => i.to)).toEqual(["/browse", "/creators", "/feed", "/studio"]);
  });

  it("ACCOUNT_ITEMS per role and collections support", () => {
    expect(labels(visibleItems(ACCOUNT_ITEMS, { signedIn: true, admin: false, collections: false }))).toEqual([
      "Profile",
      "My games",
      "Favorites",
      "Play history",
      // F055 section 0.10.
      "Saved posts",
      "Settings",
    ]);
    expect(labels(visibleItems(ACCOUNT_ITEMS, { signedIn: true, admin: true, collections: true }))).toEqual([
      "Profile",
      "My games",
      "Favorites",
      "Play history",
      "Saved posts",
      "Collections",
      "Settings",
      "Moderation",
    ]);
    expect(ACCOUNT_ITEMS.map((i) => i.to)).toEqual(["/me", "/dashboard", "/favorites", "/me/history", "/me/saved", "/collections", "/settings", "/admin"]);
  });

  it("F043: accountLinkCurrent for history", () => {
    expect(accountLinkCurrent("history", "/me/history", "mia")).toBe(true);
    expect(accountLinkCurrent("history", "/ME/History", "mia")).toBe(true);
    expect(accountLinkCurrent("history", "/me", "mia")).toBe(false);
    expect(accountLinkCurrent("history", "/me/history/x", "mia")).toBe(false);
    expect(accountLinkCurrent("profile", "/me/history", "mia")).toBe(false);
    expect(accountLinkCurrent("favorites", "/me/history", "mia")).toBe(false);
  });

  it("SHEET_GROUPS keys, labels and links", () => {
    expect(SHEET_GROUPS.map((g) => [g.key, g.label])).toEqual([
      ["explore", "Explore"],
      ["create", "Create"],
      ["arcade", "Pixelforge Arcade"],
    ]);
    const anon = { signedIn: false, admin: false, collections: true };
    expect(SHEET_GROUPS.map((g) => labels(visibleItems(g.items, anon)))).toEqual([["Browse", "Creators"], ["Studio", "Make a game"], ["About", "Help"]]);
    const me = { signedIn: true, admin: false, collections: true };
    expect(SHEET_GROUPS.map((g) => visibleItems(g.items, me).map((i) => i.to))).toEqual([
      ["/browse", "/creators", "/feed"],
      ["/studio", "/docs", "/upload"],
      ["/about", "/help"],
    ]);
  });

  it("FOOTER_COLUMNS in order", () => {
    expect(FOOTER_COLUMNS.map((c) => [c.key, c.label, c.links.map((l) => [l.label, l.to, l.exact])])).toEqual([
      [
        "play",
        "Play",
        [
          ["Browse", "/browse", true],
          ["Creators", "/creators", true],
          // F033: the tags index; a plain Link (exact false) so it is never current on every /search.
          ["Tags", "/search?type=tags", false],
        ],
      ],
      [
        "create",
        "Create",
        [
          ["Studio", "/studio", true],
          ["Docs", "/docs", true],
          ["Upload", "/upload", true],
        ],
      ],
      [
        "arcade",
        "Arcade",
        [
          ["About", "/about", true],
          ["Help", "/help", true],
          ["Report a problem", "/help?topic=reporting", false],
        ],
      ],
    ]);
  });

  it("accountLinkCurrent", () => {
    expect(accountLinkCurrent("profile", "/u/Mia", "mia")).toBe(true);
    expect(accountLinkCurrent("profile", "/u/mia/posts", "mia")).toBe(true);
    expect(accountLinkCurrent("profile", "/me", "mia")).toBe(true);
    expect(accountLinkCurrent("profile", "/u/mia/collections", "mia")).toBe(false);
    expect(accountLinkCurrent("profile", "/u/bob", "mia")).toBe(false);
    expect(accountLinkCurrent("profile", "/u/miawesome", "mia")).toBe(false);
    expect(accountLinkCurrent("collections", "/u/mia/collections", "mia")).toBe(true);
    expect(accountLinkCurrent("collections", "/collections", "mia")).toBe(true);
    expect(accountLinkCurrent("collections", "/u/mia", "mia")).toBe(false);
    expect(accountLinkCurrent("settings", "/settings", "mia")).toBe(true);
    expect(accountLinkCurrent("settings", "/settings/x", "mia")).toBe(false);
    expect(accountLinkCurrent("settings", "/", "mia")).toBe(false);
    expect(accountLinkCurrent("dashboard", "/dashboard", "mia")).toBe(true);
    expect(accountLinkCurrent("favorites", "/favorites", "mia")).toBe(true);
    expect(accountLinkCurrent("admin", "/admin", "mia")).toBe(true);
    expect(accountLinkCurrent("nope", "/nope", "mia")).toBe(false);
  });

  it("helpPath and isHelpTopicId", () => {
    expect(helpPath()).toBe("/help");
    expect(helpPath("controls")).toBe("/help?topic=controls");
    expect(HELP_TOPIC_IDS).toHaveLength(10);
    for (const id of HELP_TOPIC_IDS) expect(isHelpTopicId(id)).toBe(true);
    expect(isHelpTopicId("nope")).toBe(false);
    expect(isHelpTopicId("")).toBe(false);
    expect(isHelpTopicId(undefined)).toBe(false);
    expect(isHelpTopicId(3)).toBe(false);
    expect(isHelpTopicId("toString")).toBe(false);
  });
});
