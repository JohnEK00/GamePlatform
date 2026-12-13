import { describe, expect, it } from "vitest";
import { isValidTagCollection, normaliseTag, TAG_COLLECTIONS_PER_PAGE, TAG_PAGE_PER_PAGE, tagCollectionsTitle, tagGamesText, tagPath } from "../tags";

describe("tags.ts (F036)", () => {
  it("constants", () => {
    expect(TAG_PAGE_PER_PAGE).toBe(24);
    expect(TAG_COLLECTIONS_PER_PAGE).toBe(6);
  });

  it("normaliseTag trims, then lowercases", () => {
    expect(normaliseTag(" Puzzle ")).toBe("puzzle");
    expect(normaliseTag("TOWER Defense")).toBe("tower defense");
    expect(normaliseTag("   ")).toBe("");
  });

  it.each([
    ["puzzle", {}, "/tags/puzzle"],
    ["tower defense", { sort: "top", page: 2 }, "/tags/tower%20defense?sort=top&page=2"],
    ["c++", {}, "/tags/c%2B%2B"],
    ["a/b", {}, "/tags/a%2Fb"],
    ["100%", { sort: "new" }, "/tags/100%25"],
    ["puzzle", { sort: "new", page: 1 }, "/tags/puzzle"],
    ["puzzle", { page: 3 }, "/tags/puzzle?page=3"],
    ["puzzle", { page: 2.5 }, "/tags/puzzle"],
    ["puzzle", { page: 0 }, "/tags/puzzle"],
    ["puzzle", { sort: "updated", page: null }, "/tags/puzzle?sort=updated"],
  ] as const)("tagPath(%j, %j) = %s", (tag, opts, want) => {
    expect(tagPath(tag, opts)).toBe(want);
  });

  it("tagGamesText", () => {
    expect(tagGamesText(0, "new")).toBe("0 games");
    expect(tagGamesText(1, "new")).toBe("1 game");
    expect(tagGamesText(12, "top")).toBe("12 games");
    expect(tagGamesText(1234, undefined)).toBe("1,234 games");
    expect(tagGamesText(3, "updated")).toBe("3 updated games");
    expect(tagGamesText(1, "updated")).toBe("1 updated game");
    expect(tagGamesText(1234, "updated")).toBe("1,234 updated games");
  });

  it("tagCollectionsTitle", () => {
    expect(tagCollectionsTitle("puzzle")).toBe("Collections with #puzzle games");
  });

  it("isValidTagCollection", () => {
    expect(isValidTagCollection({ id: "c1", title: "T", owner: { username: "mia" } })).toBe(true);
    expect(isValidTagCollection({ id: "c1", title: "T", owner: null })).toBe(false);
    expect(isValidTagCollection({ id: "c1", title: "T", owner: {} })).toBe(false);
    expect(isValidTagCollection({ id: 1, title: "T", owner: { username: "mia" } })).toBe(false);
    expect(isValidTagCollection({ id: "c1", owner: { username: "mia" } })).toBe(false);
    expect(isValidTagCollection(null)).toBe(false);
    expect(isValidTagCollection("c1")).toBe(false);
  });
});
