// F054 section 0.1: the #tag grammar (shared vectors with the server's hashtags::tests::shared_vectors), the composer
// trigger and insert, and the texts. ASCII-only: non-ASCII characters are built with String.fromCodePoint.
import { describe, expect, it } from "vitest";
import {
  applyHashtag,
  distinctHashtagCount,
  findHashtagTokens,
  HASHTAG_HELP_ANSWER,
  HASHTAG_HELP_QUESTION,
  HASHTAG_MAX,
  HASHTAG_MIN,
  hashtagCandidates,
  hashtagQueryAt,
  HASHTAGS_MAX,
  isHashtag,
  isHashtagNameChar,
  isValidTagSuggestion,
  TAG_CAP_HINT,
  TAG_LIST_LABEL,
  TAG_SUGGEST_LIMIT,
  tagsFoundText,
  tagSuggestionCountText,
} from "../hashtags";

const cp = (...n: number[]) => String.fromCodePoint(...n);
const EMOJI = cp(0x1f600);
const L24 = "abcdefghijklmnopqrstuvwx";
const L25 = `${L24}y`;

/** Spec section 0.1 "Shared vectors", verbatim (body -> candidates). */
const SHARED_VECTORS: [string, string[]][] = [
  ["#puzzle games", ["puzzle"]],
  ["Love #Puzzle and #PUZZLE", ["puzzle"]],
  ["#pixel-art #tower_defense", ["pixel-art", "tower_defense"]],
  ["#rpg. #rpg- #rpg_", ["rpg"]],
  ["#rpg--x", ["rpg--x"]],
  ["#1 fan, issue #12, #2048", []],
  ["#2d", ["2d"]],
  ["#a #-- #__", []],
  [`#${L24}`, [L24]],
  [`#${L25}`, []],
  [`#${L24}--`, [L24]],
  ["C# and F#, a#b ##tag", []],
  ["#tag#two #mia@example.com", []],
  ["https://x.io/#tag (https://x.io)#tag", []],
  [`(#one) "#two" '#three' [#four] {#five} <#six>`, ["one", "two", "three", "four", "five"]],
  [`#caf${cp(0xe9)} #r${cp(0xe4)}tsel #${cp(0x30d1, 0x30ba, 0x30eb)}`, []],
  [`#puzzle${EMOJI}`, ["puzzle"]],
  [`${EMOJI} #puzzle`, ["puzzle"]],
  ["line\n#tag", ["tag"]],
  [`a${cp(0xa0)}#tag`, ["tag"]],
  [`a${cp(0x3000)}#tag`, ["tag"]],
  ["a\t#tag", []],
  ["@mia #mia", ["mia"]],
  ["#aa #bb #cc #dd #ee #ff #aa", ["aa", "bb", "cc", "dd", "ee"]],
];

describe("hashtagCandidates: the shared vectors (F054 section 0.1)", () => {
  it.each(SHARED_VECTORS)("%j", (body, expected) => {
    expect(hashtagCandidates(body)).toEqual(expected);
  });

  it("the emoji case in UTF-16 indices (3 in JS, char index 2 in Rust)", () => {
    expect(findHashtagTokens(`${EMOJI} #puzzle`)).toEqual([{ start: 3, end: 10, name: "puzzle" }]);
    expect(findHashtagTokens(`#puzzle${EMOJI}`)).toEqual([{ start: 0, end: 7, name: "puzzle" }]);
  });
});

describe("findHashtagTokens", () => {
  it("names as typed; trailing - and _ are outside the token; every occurrence is a token (no cap)", () => {
    expect(findHashtagTokens("#Puzzle and #rpg- #aa #bb #cc #dd #ee #ff")).toEqual([
      { start: 0, end: 7, name: "Puzzle" },
      { start: 12, end: 16, name: "rpg" },
      { start: 18, end: 21, name: "aa" },
      { start: 22, end: 25, name: "bb" },
      { start: 26, end: 29, name: "cc" },
      { start: 30, end: 33, name: "dd" },
      { start: 34, end: 37, name: "ee" },
      { start: 38, end: 41, name: "ff" },
    ]);
  });

  it("rule 3: U+00D7 and U+00F7 end a run; other Latin-1/Extended letters void it", () => {
    expect(hashtagCandidates(`#rpg${cp(0xd7)}`)).toEqual(["rpg"]);
    expect(hashtagCandidates(`#rpg${cp(0xf7)}2`)).toEqual(["rpg"]);
    expect(hashtagCandidates(`#rpg${cp(0xc0)}`)).toEqual([]);
    expect(hashtagCandidates(`#rpg${cp(0x24f)}`)).toEqual([]);
    expect(hashtagCandidates(`#rpg${cp(0x250)}`)).toEqual(["rpg"]);
    // A Cyrillic look-alike: the run is empty.
    expect(hashtagCandidates(`#${cp(0x440)}uzzle`)).toEqual([]);
  });

  it("non-strings give nothing", () => {
    expect(findHashtagTokens(undefined as unknown as string)).toEqual([]);
    expect(hashtagCandidates(null as unknown as string)).toEqual([]);
  });
});

describe("distinctHashtagCount / isHashtag / isHashtagNameChar", () => {
  it("counts distinct valid tags without the cap", () => {
    expect(distinctHashtagCount("#aa #bb #cc #dd #ee #ff #AA #1")).toBe(6);
    expect(distinctHashtagCount("no tags")).toBe(0);
  });

  it("isHashtag holds exactly when parsing # + tag gives [tag]", () => {
    for (const t of ["puzzle", "pixel-art", "2d", "tower_defense", L24]) expect(isHashtag(t), t).toBe(true);
    for (const t of ["tower defense", "Puzzle", "rpg-", "1", "a", cp(0xe9), L25, "#puzzle", "", "a#b"]) expect(isHashtag(t), t).toBe(false);
    expect(isHashtag(undefined as unknown as string)).toBe(false);
  });

  it("the name alphabet is [A-Za-z0-9_-]", () => {
    for (const c of "azAZ09_-") expect(isHashtagNameChar(c.charCodeAt(0)), c).toBe(true);
    for (const c of "#@. '") expect(isHashtagNameChar(c.charCodeAt(0)), c).toBe(false);
    expect(isHashtagNameChar(0xe9)).toBe(false);
  });
});

describe("hashtagQueryAt (F054 section 0.10)", () => {
  it("# alone opens nothing; #pu| opens with the typed text", () => {
    expect(hashtagQueryAt("#", 1)).toBeNull();
    expect(hashtagQueryAt("Love #", 6)).toBeNull();
    expect(hashtagQueryAt("Love #pu", 8)).toEqual({ start: 5, query: "pu" });
    expect(hashtagQueryAt("#Pixel-a", 8)).toEqual({ start: 0, query: "Pixel-a" });
    expect(hashtagQueryAt("#1", 2)).toEqual({ start: 0, query: "1" });
  });

  it("a caret before a name character opens nothing; after other text it does", () => {
    expect(hashtagQueryAt("#puzzle", 3)).toBeNull();
    expect(hashtagQueryAt("#pu zzle", 3)).toEqual({ start: 0, query: "pu" });
    expect(hashtagQueryAt("#pu.", 3)).toEqual({ start: 0, query: "pu" });
  });

  it("rules 2 and 5: C#pu, a URL word and ##pu open nothing", () => {
    expect(hashtagQueryAt("C#pu", 4)).toBeNull();
    expect(hashtagQueryAt("see https://x.io/#pu", 20)).toBeNull();
    expect(hashtagQueryAt("##pu", 4)).toBeNull();
    expect(hashtagQueryAt("(#pu", 4)).toEqual({ start: 1, query: "pu" });
  });

  it("1-24 characters: 25 opens nothing", () => {
    expect(hashtagQueryAt(`#${L24}`, 25)).toEqual({ start: 0, query: L24 });
    expect(hashtagQueryAt(`#${L25}`, 26)).toBeNull();
  });

  it("an @ trigger is never a # trigger (one list at a time)", () => {
    expect(hashtagQueryAt("@mia", 4)).toBeNull();
    expect(hashtagQueryAt("@mia-#pu", 8)).toBeNull();
  });

  it("bad carets give null", () => {
    expect(hashtagQueryAt("#pu", -1)).toBeNull();
    expect(hashtagQueryAt("#pu", 4)).toBeNull();
    expect(hashtagQueryAt("#pu", 1.5)).toBeNull();
  });
});

describe("applyHashtag", () => {
  it("replaces #typed with #tag and a space; the caret goes after it", () => {
    expect(applyHashtag("Love #pu", 5, 8, "puzzle")).toEqual({ text: "Love #puzzle ", caret: 13 });
  });

  it("skips the space before existing whitespace and inserts the lowercase form", () => {
    expect(applyHashtag("Love #pu games", 5, 8, "Puzzle")).toEqual({ text: "Love #puzzle games", caret: 12 });
    expect(applyHashtag("#pu\nx", 0, 3, "puzzle")).toEqual({ text: "#puzzle\nx", caret: 7 });
  });
});

describe("texts and validation", () => {
  it("constants and texts verbatim", () => {
    expect(HASHTAGS_MAX).toBe(5);
    expect(HASHTAG_MIN).toBe(2);
    expect(HASHTAG_MAX).toBe(24);
    expect(TAG_SUGGEST_LIMIT).toBe(8);
    expect(TAG_CAP_HINT).toBe("Only the first 5 #tags are linked.");
    expect(TAG_LIST_LABEL).toBe("Suggested tags");
    expect(tagsFoundText(1)).toBe("1 tag found. Press Enter to insert.");
    expect(tagsFoundText(3)).toBe("3 tags found. Use the up and down arrow keys to choose, and Enter to insert.");
    expect(tagSuggestionCountText(1)).toBe("1 game");
    expect(tagSuggestionCountText(214)).toBe("214 games");
    expect(tagSuggestionCountText(1234)).toBe("1,234 games");
    expect(tagSuggestionCountText(0)).toBe("0 games");
    expect(HASHTAG_HELP_QUESTION).toBe("How do #tags work in posts?");
    expect(HASHTAG_HELP_ANSWER).toBe(
      "Type # and a word in a post or reply, like #puzzle, and it links to that tag's page. Posts with #tags are listed under Posts on the tag's page, newest first; replies aren't listed. A tag has 2 to 24 letters, digits, hyphens or underscores, with at least one letter. Only the first 5 different #tags in each post or reply are linked. While you type, game tags that match are suggested. On a tag's page, Post with #tag opens your composer with the tag already typed. Follow a tag on its page to see new posts and games with it in your feed; Settings lists the tags you follow.",
    );
  });

  it("isValidTagSuggestion: a valid tag name and a finite count", () => {
    expect(isValidTagSuggestion({ tag: "puzzle", count: 214 })).toBe(true);
    expect(isValidTagSuggestion({ tag: "tower defense", count: 3 })).toBe(false);
    expect(isValidTagSuggestion({ tag: "Puzzle", count: 3 })).toBe(false);
    expect(isValidTagSuggestion({ tag: "", count: 3 })).toBe(false);
    expect(isValidTagSuggestion({ tag: "puzzle", count: "3" })).toBe(false);
    expect(isValidTagSuggestion({ tag: "puzzle", count: Number.NaN })).toBe(false);
    expect(isValidTagSuggestion({ tag: "puzzle" })).toBe(false);
    expect(isValidTagSuggestion(null)).toBe(false);
  });
});
