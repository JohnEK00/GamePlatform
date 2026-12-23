// F047: pure helpers and texts of homePicks.ts (spec sections 0.13-0.15). Kept ASCII-only.
import { describe, expect, it } from "vitest";
import * as ui from "../index";
import {
  featuredBadge,
  FEATURE_ON_HOME_LABEL,
  FEATURED_ON_HOME_TOAST,
  HOME_PICK_HIDDEN_BADGE,
  HOME_PICK_PANEL_TITLE,
  HOME_PICKS_DESCRIPTION,
  HOME_PICKS_EMPTY,
  HOME_PICKS_FULL_PANEL,
  HOME_PICKS_FULL_TEXT,
  HOME_PICKS_MAX,
  HOME_PICKS_PATH,
  HOME_PICKS_TITLE,
  homePickedText,
  homePickPlaceText,
  homePicksAddedText,
  homePicksAddLabel,
  homePicksCountText,
  homePicksMovedText,
  homePicksMoveDownLabel,
  homePicksMoveUpLabel,
  homePicksOf,
  homePicksRemovedText,
  homePicksRemoveLabel,
  isValidHomeFeaturedItem,
  isValidHomePick,
  MANAGE_HOME_PICKS_LABEL,
  REMOVE_FROM_HOME_LABEL,
  REMOVED_FROM_HOME_TOAST,
} from "../homePicks";
import { game } from "./collectionFixtures";

const pick = (id: string, position: number, over: Record<string, unknown> = {}) => ({
  game: game(id, `Game ${id}`),
  position,
  visible: true,
  pickedAt: "2026-12-20T10:00:00.000Z",
  pickedBy: { id: "u9", username: "root", displayName: "Root", avatarUrl: null },
  ...over,
});

describe("homePicks F047", () => {
  it("constants", () => {
    expect(HOME_PICKS_MAX).toBe(4);
    expect(HOME_PICKS_PATH).toBe("/admin/home-picks");
  });

  it("isValidHomeFeaturedItem", () => {
    expect(isValidHomeFeaturedItem({ game: game("g1", "A"), source: "pick" })).toBe(true);
    expect(isValidHomeFeaturedItem({ game: game("g1", "A"), source: "topRated" })).toBe(true);
    expect(isValidHomeFeaturedItem({ game: game("g1", "A"), source: "editors" })).toBe(false);
    expect(isValidHomeFeaturedItem({ game: { id: 1, title: "A" }, source: "pick" })).toBe(false);
    expect(isValidHomeFeaturedItem({ game: { id: "g1" }, source: "pick" })).toBe(false);
    expect(isValidHomeFeaturedItem({ source: "pick" })).toBe(false);
    expect(isValidHomeFeaturedItem(null)).toBe(false);
  });

  it("isValidHomePick", () => {
    expect(isValidHomePick(pick("g1", 0))).toBe(true);
    expect(isValidHomePick(pick("g1", 0, { pickedBy: null, visible: false }))).toBe(true);
    expect(isValidHomePick(pick("g1", 0, { position: "0" }))).toBe(false);
    expect(isValidHomePick(pick("g1", 0, { visible: 1 }))).toBe(false);
    expect(isValidHomePick(pick("g1", 0, { pickedAt: null }))).toBe(false);
    expect(isValidHomePick(pick("g1", 0, { pickedBy: { id: "u9" } }))).toBe(false);
    expect(isValidHomePick(pick("g1", 0, { game: null }))).toBe(false);
  });

  it("homePicksOf drops invalid items and sorts by position", () => {
    const res = { items: [pick("b", 1), { nope: true }, pick("a", 0)] } as never;
    expect(homePicksOf(res).map((p) => p.game.id)).toEqual(["a", "b"]);
    expect(homePicksOf(null)).toEqual([]);
    expect(homePicksOf({ items: "x" } as never)).toEqual([]);
  });

  it("featuredBadge: pick hero, top-rated hero, pick side item, top-rated side item", () => {
    expect(featuredBadge({ source: "pick" }, 0)).toBe("Staff pick");
    expect(featuredBadge({ source: "topRated" }, 0)).toBe("#1 top rated");
    expect(featuredBadge({ source: "pick" }, 2)).toBe("Staff pick");
    expect(featuredBadge({ source: "topRated" }, 1)).toBeNull();
  });

  it("texts verbatim", () => {
    expect(HOME_PICKS_TITLE).toBe("Home picks");
    expect(HOME_PICKS_DESCRIPTION).toBe("Choose up to 4 games for the Featured block on the home page. Empty places show the top-rated games. Creators are notified when their game is added.");
    expect(HOME_PICKS_EMPTY).toBe("No picks. The Featured block shows the top-rated games.");
    expect(HOME_PICKS_FULL_TEXT).toBe("Remove a pick to add another.");
    expect(HOME_PICK_HIDDEN_BADGE).toBe("Hidden: unpublished");
    expect(homePicksCountText(2)).toBe("2 of 4");
    expect(homePickedText("2 days ago", "root")).toBe("Picked 2 days ago by @root");
    expect(homePickedText("2 days ago", null)).toBe("Picked 2 days ago");
    expect(homePicksMoveUpLabel("Kiln Clash")).toBe("Move Kiln Clash up");
    expect(homePicksMoveDownLabel("Kiln Clash")).toBe("Move Kiln Clash down");
    expect(homePicksRemoveLabel("Kiln Clash")).toBe("Remove Kiln Clash from home picks");
    expect(homePicksAddLabel("Kiln Clash")).toBe("Add Kiln Clash to home picks");
    expect(homePicksMovedText("Kiln Clash", 1)).toBe("Kiln Clash moved to place 1.");
    expect(homePicksRemovedText("Kiln Clash")).toBe("Kiln Clash removed from home picks.");
    expect(homePicksAddedText("Kiln Clash")).toBe("Kiln Clash added to home picks.");
    expect(homePickPlaceText(2)).toBe("Staff pick, place 2 of 4.");
    expect(HOME_PICK_PANEL_TITLE).toBe("Home page");
    expect(FEATURE_ON_HOME_LABEL).toBe("Feature on home");
    expect(REMOVE_FROM_HOME_LABEL).toBe("Remove from home");
    expect(HOME_PICKS_FULL_PANEL).toBe("Home picks are full.");
    expect(MANAGE_HOME_PICKS_LABEL).toBe("Manage home picks");
    expect(FEATURED_ON_HOME_TOAST).toBe("Featured on the home page");
    expect(REMOVED_FROM_HOME_TOAST).toBe("Removed from the home page");
  });

  it("is exported from the package (the desktop test gates on HomePicksPage)", () => {
    expect("HomePicksPage" in ui).toBe(true);
    expect(typeof ui.HomePickPanel).toBe("function");
    expect(ui.featuredBadge).toBe(featuredBadge);
  });
});
