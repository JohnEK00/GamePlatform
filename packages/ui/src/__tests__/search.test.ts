// F033 search.ts. Kept ASCII-only: typographic characters are built with String.fromCodePoint.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addRecentSearch,
  clearRecentSearches,
  cutCodePoints,
  isValidPersonResult,
  isValidSearchCounts,
  isValidTagCount,
  noResultsTitle,
  normalizeSearchQuery,
  parseSearchPage,
  parseSearchType,
  parseTagSort,
  personStatsText,
  readRecentSearches,
  RECENT_SEARCHES_KEY,
  removeRecentSearch,
  resultNoun,
  SEARCH_TYPE_LABELS,
  SEARCH_TYPES,
  searchCountLabel,
  searchPath,
  summaryText,
  tagCountText,
  TAGS_INDEX_PATH,
} from "../search";

const LQ = String.fromCodePoint(0x201c);
const RQ = String.fromCodePoint(0x201d);
const DOT = String.fromCodePoint(0xb7);

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("search.ts constants", () => {
  it("types and labels in tab order", () => {
    expect([...SEARCH_TYPES]).toEqual(["games", "people", "collections", "tags"]);
    expect(SEARCH_TYPES.map((t) => SEARCH_TYPE_LABELS[t])).toEqual(["Games", "People", "Collections", "Tags"]);
    expect(TAGS_INDEX_PATH).toBe("/search?type=tags");
  });
});

describe("searchPath", () => {
  it.each([
    [{}, "/search"],
    [{ q: " a " }, "/search?q=a"],
    [{ q: "   " }, "/search"],
    [{ q: "a", type: "games" as const }, "/search?q=a"],
    [{ q: "a", type: "people" as const }, "/search?q=a&type=people"],
    [{ type: "tags" as const, sort: "name", page: 2 }, "/search?type=tags&sort=name&page=2"],
    [{ type: "tags" as const, sort: "count" }, "/search?type=tags"],
    [{ q: "a", type: "people" as const, sort: "name" }, "/search?q=a&type=people"],
    [{ q: "a", sort: "name" }, "/search?q=a"],
    [{ q: "a", page: 1 }, "/search?q=a"],
    [{ q: "a", page: 3 }, "/search?q=a&page=3"],
    [{ q: "a b&c", type: "collections" as const }, "/search?q=a+b%26c&type=collections"],
  ])("%j -> %s", (p, expected) => {
    expect(searchPath(p)).toBe(expected);
  });

  it("an unknown type is games (omitted)", () => {
    expect(searchPath({ q: "a", type: "bogus" as never })).toBe("/search?q=a");
  });
});

describe("parsers", () => {
  it("parseSearchType: exact values, anything else games", () => {
    expect(parseSearchType("people")).toBe("people");
    expect(parseSearchType("collections")).toBe("collections");
    expect(parseSearchType("tags")).toBe("tags");
    expect(parseSearchType("PEOPLE")).toBe("games");
    expect(parseSearchType("bogus")).toBe("games");
    expect(parseSearchType(null)).toBe("games");
    expect(parseSearchType(undefined)).toBe("games");
  });

  it("parseTagSort: name, otherwise count", () => {
    expect(parseTagSort("name")).toBe("name");
    expect(parseTagSort("count")).toBe("count");
    expect(parseTagSort("NAME")).toBe("count");
    expect(parseTagSort(null)).toBe("count");
  });

  it.each([
    [null, 1],
    ["", 1],
    ["abc", 1],
    ["2.5", 1],
    ["0", 1],
    ["-3", 1],
    ["1e400", 1],
    ["7", 7],
    ["5000000", 1_000_000],
  ])("parseSearchPage(%j) = %i", (v, expected) => {
    expect(parseSearchPage(v)).toBe(expected);
  });

  it("normalizeSearchQuery trims and cuts to 100 code points", () => {
    expect(normalizeSearchQuery("  dodge ")).toBe("dodge");
    expect(normalizeSearchQuery(null)).toBe("");
    expect(normalizeSearchQuery("x".repeat(101))).toBe("x".repeat(100));
    const emoji = "\u{1F600}".repeat(101);
    expect(Array.from(normalizeSearchQuery(emoji))).toHaveLength(100);
    expect(cutCodePoints("abc", 2)).toBe("ab");
  });
});

describe("texts", () => {
  it("searchCountLabel", () => {
    expect(searchCountLabel(0)).toBe("0");
    expect(searchCountLabel(1)).toBe("1");
    expect(searchCountLabel(999)).toBe("999");
    expect(searchCountLabel(1000)).toBe("1k+");
    expect(searchCountLabel(5000)).toBe("1k+");
    expect(searchCountLabel(2.7)).toBe("2");
    expect(searchCountLabel(Number.NaN)).toBe("0");
    expect(searchCountLabel(-1)).toBe("0");
  });

  it("resultNoun singular only at 1", () => {
    expect(resultNoun("games", 1)).toBe("game");
    expect(resultNoun("games", 0)).toBe("games");
    expect(resultNoun("people", 1)).toBe("person");
    expect(resultNoun("people", 2)).toBe("people");
    expect(resultNoun("collections", 1)).toBe("collection");
    expect(resultNoun("tags", 3)).toBe("tags");
  });

  it("summaryText", () => {
    expect(summaryText("games", 2431, "a")).toBe(`2,431 games for ${LQ}a${RQ}`);
    expect(summaryText("people", 1, "mia")).toBe(`1 person for ${LQ}mia${RQ}`);
    expect(summaryText("people", 2, "mia")).toBe(`2 people for ${LQ}mia${RQ}`);
    expect(summaryText("collections", 1, "cozy")).toBe(`1 collection for ${LQ}cozy${RQ}`);
    expect(summaryText("tags", 12, "#pu")).toBe(`12 tags for ${LQ}#pu${RQ}`);
  });

  it("noResultsTitle", () => {
    expect(noResultsTitle("games", "zzz")).toBe(`No games match ${LQ}zzz${RQ}`);
    expect(noResultsTitle("people", "zzz")).toBe(`No people match ${LQ}zzz${RQ}`);
    expect(noResultsTitle("collections", "zzz")).toBe(`No collections match ${LQ}zzz${RQ}`);
    expect(noResultsTitle("tags", "zzz")).toBe(`No tags match ${LQ}zzz${RQ}`);
  });

  it("personStatsText with and without games", () => {
    expect(personStatsText(3, 12)).toBe(`3 games ${DOT} 12 followers`);
    expect(personStatsText(1, 1)).toBe(`1 game ${DOT} 1 follower`);
    expect(personStatsText(0, 0)).toBe("0 followers");
    expect(personStatsText(0, 1)).toBe("1 follower");
    expect(personStatsText(2, 1500)).toBe(`2 games ${DOT} 1.5k followers`);
  });

  it("tagCountText", () => {
    expect(tagCountText(1)).toBe("1 game");
    expect(tagCountText(12)).toBe("12 games");
    expect(tagCountText(1204)).toBe("1,204 games");
  });
});

describe("recent searches", () => {
  it("newest first, case-insensitive dedupe keeps the new casing, cap 8", () => {
    expect(readRecentSearches()).toEqual([]);
    addRecentSearch("dodge");
    addRecentSearch("  mia ");
    expect(readRecentSearches()).toEqual(["mia", "dodge"]);
    expect(addRecentSearch("DODGE")).toEqual(["DODGE", "mia"]);
    for (let i = 0; i < 10; i++) addRecentSearch(`q${i}`);
    const list = readRecentSearches();
    expect(list).toHaveLength(8);
    expect(list[0]).toBe("q9");
    expect(list[7]).toBe("q2");
    expect(JSON.parse(localStorage.getItem(RECENT_SEARCHES_KEY)!)).toEqual(list);
  });

  it("blank queries are not recorded", () => {
    expect(addRecentSearch("   ")).toEqual([]);
    expect(localStorage.getItem(RECENT_SEARCHES_KEY)).toBeNull();
  });

  it("entries are cut to 100 code points", () => {
    addRecentSearch("y".repeat(150));
    expect(readRecentSearches()[0]).toBe("y".repeat(100));
  });

  it("corrupt JSON, a non-array and bad items", () => {
    localStorage.setItem(RECENT_SEARCHES_KEY, "{not json");
    expect(readRecentSearches()).toEqual([]);
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify({ a: 1 }));
    expect(readRecentSearches()).toEqual([]);
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(["a", 3, null, "b", { x: 1 }]));
    expect(readRecentSearches()).toEqual(["a", "b"]);
  });

  it("remove and clear", () => {
    addRecentSearch("a");
    addRecentSearch("b");
    addRecentSearch("c");
    expect(removeRecentSearch("b")).toEqual(["c", "a"]);
    expect(readRecentSearches()).toEqual(["c", "a"]);
    expect(removeRecentSearch("zzz")).toEqual(["c", "a"]);
    clearRecentSearches();
    expect(readRecentSearches()).toEqual([]);
    expect(localStorage.getItem(RECENT_SEARCHES_KEY)).toBeNull();
  });

  it("a throwing localStorage never crashes", () => {
    const boom = () => {
      throw new Error("SecurityError");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(boom);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(boom);
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(boom);
    expect(readRecentSearches()).toEqual([]);
    expect(addRecentSearch("dodge")).toEqual([]);
    expect(removeRecentSearch("dodge")).toEqual([]);
    expect(() => clearRecentSearches()).not.toThrow();
  });

  it("a localStorage getter that throws never crashes", () => {
    const own = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError");
      },
    });
    try {
      expect(readRecentSearches()).toEqual([]);
      expect(addRecentSearch("dodge")).toEqual([]);
      expect(() => clearRecentSearches()).not.toThrow();
    } finally {
      if (own) Object.defineProperty(window, "localStorage", own);
      else delete (window as { localStorage?: Storage }).localStorage;
    }
  });
});

describe("shape guards", () => {
  it("isValidPersonResult needs a user.username string", () => {
    expect(isValidPersonResult({ user: { username: "mia" } })).toBe(true);
    expect(isValidPersonResult({ user: {} })).toBe(false);
    expect(isValidPersonResult({ user: { username: 3 } })).toBe(false);
    expect(isValidPersonResult({})).toBe(false);
    expect(isValidPersonResult(null)).toBe(false);
  });

  it("isValidTagCount needs a non-empty tag and a numeric count", () => {
    expect(isValidTagCount({ tag: "puzzle", count: 12 })).toBe(true);
    expect(isValidTagCount({ tag: "", count: 12 })).toBe(false);
    expect(isValidTagCount({ tag: "puzzle", count: "12" })).toBe(false);
    expect(isValidTagCount({ tag: "puzzle" })).toBe(false);
    expect(isValidTagCount(undefined)).toBe(false);
  });

  it("isValidSearchCounts needs the four numbers", () => {
    expect(isValidSearchCounts({ q: "a", games: 1, people: 0, collections: 0, tags: 0 })).toBe(true);
    expect(isValidSearchCounts({ q: "a", games: 1, people: 0, collections: 0 })).toBe(false);
    expect(isValidSearchCounts({ games: "1", people: 0, collections: 0, tags: 0 })).toBe(false);
    expect(isValidSearchCounts(null)).toBe(false);
  });
});
