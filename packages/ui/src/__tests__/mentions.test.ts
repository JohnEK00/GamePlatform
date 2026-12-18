// F046: the pure mention helpers. ASCII-only: non-ASCII characters are built with String.fromCodePoint.
import { describe, expect, it } from "vitest";
import type { UserRef } from "../api/types";
import {
  applyMention,
  distinctMentionCount,
  findMentionTokens,
  isValidMentionSuggestion,
  linkifyMentions,
  MENTION_CAP_HINT,
  MENTION_HELP_ANSWER,
  MENTION_HELP_QUESTION,
  MENTION_LIST_LABEL,
  MENTION_SUGGEST_DEBOUNCE_MS,
  MENTION_SUGGEST_LIMIT,
  mentionCandidates,
  mentionPath,
  mentionQueryAt,
  MENTIONS_MAX,
  mentionsFoundText,
} from "../mentions";

const IDEOGRAPHIC_SPACE = String.fromCodePoint(0x3000);
const NBSP = String.fromCodePoint(0xa0);
const SMILE = String.fromCodePoint(0x1f600);

const ref = (id: string, username: string): UserRef => ({ id, username, displayName: username, avatarUrl: null });

/** The shared parser vectors (spec section 6; identical to the server's `src/mentions.rs` table). */
const VECTORS: readonly [string, string[]][] = [
  ["@mia hi", ["mia"]],
  ["hi @Mia and @MIA", ["mia"]],
  ["mia@example.com", []],
  ["@mia@example.com", []],
  ["see https://example.com/@mia", []],
  ["https://x.io/(@mia)", []],
  ["(https://x.io)@mia", []],
  [`(@mia) "@sam" '@kai'`, ["mia", "sam", "kai"]],
  ["@mia. @sam, @kai's", ["mia", "sam", "kai"]],
  ["@mia-2 @mia_2", ["mia", "mia_2"]],
  ["#@mia x@mia @@mia .@mia", []],
  ["@ab @abcdefghijklmnopqrstuvwxyz", []],
  ["@abcdefghijklmnopqrstuvwx", ["abcdefghijklmnopqrstuvwx"]],
  ["line\n@mia", ["mia"]],
  [`a @mia b${IDEOGRAPHIC_SPACE}@sam`, ["mia", "sam"]],
  ["@a1b @b2c @c3d @d4e @e5f @f6g", ["a1b", "b2c", "c3d", "d4e", "e5f"]],
  ["@mia @mia @sam", ["mia", "sam"]],
];

describe("mention constants and texts (F046 section 0.10)", () => {
  it("numbers", () => {
    expect(MENTIONS_MAX).toBe(5);
    expect(MENTION_SUGGEST_DEBOUNCE_MS).toBe(150);
    expect(MENTION_SUGGEST_LIMIT).toBe(8);
  });

  it("texts verbatim", () => {
    expect(MENTION_CAP_HINT).toBe("Only the first 5 people you mention are linked and notified.");
    expect(MENTION_LIST_LABEL).toBe("Suggested people");
    expect(mentionsFoundText(1)).toBe("1 person found. Press Enter to insert.");
    expect(mentionsFoundText(3)).toBe("3 people found. Use the up and down arrow keys to choose, and Enter to insert.");
    expect(MENTION_HELP_QUESTION).toBe("How do @mentions work?");
    expect(MENTION_HELP_ANSWER).toBe(
      "Type @ and the start of a username in a post, reply or comment, then choose a person from the list. They get a notification unless they've turned off Mentions of me in Settings, and the name links to their profile. Only the first 5 people you mention in each post, reply or comment are linked and notified. People who blocked you, or whom you blocked, aren't notified and aren't suggested.",
    );
  });
});

describe("mentionCandidates: the shared parser vectors (F046 section 6)", () => {
  for (const [body, want] of VECTORS) {
    it(JSON.stringify(body), () => {
      expect(mentionCandidates(body)).toEqual(want);
    });
  }

  it("never throws on odd input", () => {
    expect(mentionCandidates("")).toEqual([]);
    expect(mentionCandidates("@")).toEqual([]);
    expect(mentionCandidates(undefined as unknown as string)).toEqual([]);
  });

  it("NBSP is a boundary; a tab is not", () => {
    expect(mentionCandidates(`a${NBSP}@mia`)).toEqual(["mia"]);
    expect(mentionCandidates("a\t@mia")).toEqual([]);
  });

  it("an unresolved candidate still uses one of the 5 slots (the 6th distinct name is never a candidate)", () => {
    expect(mentionCandidates("@nobody1 @b2c @c3d @d4e @e5f @mia")).not.toContain("mia");
  });
});

describe("findMentionTokens (F046 section 0.2, UTF-16 indices, no cap)", () => {
  it("indices and names as typed", () => {
    expect(findMentionTokens("Hi @Mia and @sam!")).toEqual([
      { start: 3, end: 7, name: "Mia" },
      { start: 12, end: 16, name: "sam" },
    ]);
  });

  it("an emoji (a surrogate pair) before the token shifts indices by 2", () => {
    const body = `${SMILE} @mia`;
    const [t] = findMentionTokens(body);
    expect(t).toEqual({ start: 3, end: 7, name: "mia" });
    expect(body.slice(t.start, t.end)).toBe("@mia");
  });

  it("no cap: every token of 6 distinct names and the repeats", () => {
    expect(findMentionTokens("@a1b @b2c @c3d @d4e @e5f @f6g @a1b").map((t) => t.name)).toEqual(["a1b", "b2c", "c3d", "d4e", "e5f", "f6g", "a1b"]);
    expect(distinctMentionCount("@a1b @b2c @c3d @d4e @e5f @f6g @A1B")).toBe(6);
  });
});

describe("linkifyMentions (comments, F046 section 0.4)", () => {
  const mia = ref("u1", "mia");
  const sam = ref("u2", "Sam");

  it("only names in `mentions` link, case-insensitive, with the text as typed and the stored username", () => {
    expect(linkifyMentions("Hi @MIA and @nobody, ask @sam.", [mia, sam])).toEqual([
      { type: "text", text: "Hi " },
      { type: "mention", text: "@MIA", username: "mia" },
      { type: "text", text: " and @nobody, ask " },
      { type: "mention", text: "@sam", username: "Sam" },
      { type: "text", text: "." },
    ]);
  });

  it("repeats link every time", () => {
    const segs = linkifyMentions("@mia @mia", [mia]);
    expect(segs.filter((s) => s.type === "mention")).toHaveLength(2);
  });

  it("no URL linking; a URL word never links a mention", () => {
    expect(linkifyMentions("see https://x.io/@mia", [mia])).toEqual([{ type: "text", text: "see https://x.io/@mia" }]);
  });

  it("without mentions (older servers) or with [] it is one text segment", () => {
    expect(linkifyMentions("hi @mia", [])).toEqual([{ type: "text", text: "hi @mia" }]);
    expect(linkifyMentions("hi @mia", undefined)).toEqual([{ type: "text", text: "hi @mia" }]);
    expect(linkifyMentions("", [mia])).toEqual([]);
  });

  it("a display name never makes a link", () => {
    expect(linkifyMentions("@Mia_Display", [{ ...mia, displayName: "Mia_Display" }])).toEqual([{ type: "text", text: "@Mia_Display" }]);
  });

  it("mentionPath encodes the stored username", () => {
    expect(mentionPath("mia_2")).toBe("/u/mia_2");
  });
});

describe("mentionQueryAt (F046 section 0.10 trigger)", () => {
  const at = (text: string, caret = text.length) => mentionQueryAt(text, caret);

  it("open: `@` + 1-24 name characters before the caret", () => {
    expect(at("Hey @s")).toEqual({ start: 4, query: "s" });
    expect(at("Hey @Sa")).toEqual({ start: 4, query: "Sa" });
    expect(at("@mia")).toEqual({ start: 0, query: "mia" });
    expect(at("(@mi")).toEqual({ start: 1, query: "mi" });
    expect(at("line\n@mi")).toEqual({ start: 5, query: "mi" });
    expect(at("Hey @sa there", 7)).toEqual({ start: 4, query: "sa" });
    expect(at(`@${"a".repeat(24)}`)).toEqual({ start: 0, query: "a".repeat(24) });
  });

  it("closed cases", () => {
    // `@` alone
    expect(at("Hey @")).toBeNull();
    // the caret mid-word
    expect(at("Hey @sam", 6)).toBeNull();
    // after `x@`
    expect(at("x@mi")).toBeNull();
    expect(at("mia@exa")).toBeNull();
    // inside a URL word
    expect(at("https://x.io/@mi")).toBeNull();
    expect(at("(https://x.io)@mi")).toBeNull();
    // a 25th character
    expect(at(`@${"a".repeat(25)}`)).toBeNull();
    // other bad lefts
    expect(at("@@mi")).toBeNull();
    expect(at("#@mi")).toBeNull();
    // no `@`
    expect(at("hello")).toBeNull();
    expect(at("")).toBeNull();
    // out of range
    expect(mentionQueryAt("@mi", 9)).toBeNull();
  });
});

describe("applyMention (F046 section 0.10 insert)", () => {
  it("replaces `@typed` with `@username ` and puts the caret after it", () => {
    expect(applyMention("Hey @sa", 4, 7, "sam")).toEqual({ text: "Hey @sam ", caret: 9 });
    expect(applyMention("@MI", 0, 3, "mia")).toEqual({ text: "@mia ", caret: 5 });
  });

  it("keeps the text after the caret; no space when the next character is already whitespace", () => {
    expect(applyMention("Hey @sa there", 4, 7, "sam")).toEqual({ text: "Hey @sam there", caret: 8 });
    expect(applyMention("Hey @sa\nnext", 4, 7, "sam")).toEqual({ text: "Hey @sam\nnext", caret: 8 });
    expect(applyMention("Hey @sa!", 4, 7, "sam")).toEqual({ text: "Hey @sam !", caret: 9 });
  });
});

describe("isValidMentionSuggestion", () => {
  it("needs a user with id and username", () => {
    expect(isValidMentionSuggestion({ user: ref("u1", "mia"), following: true })).toBe(true);
    expect(isValidMentionSuggestion({ user: { id: "u1" }, following: true })).toBe(false);
    expect(isValidMentionSuggestion({ user: { username: "mia" } })).toBe(false);
    expect(isValidMentionSuggestion(null)).toBe(false);
    expect(isValidMentionSuggestion({})).toBe(false);
  });
});
