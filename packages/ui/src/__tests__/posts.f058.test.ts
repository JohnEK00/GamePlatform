// F058 sections 0.1 and 0.4: `?tag=`, its path and the composer prefill (pure). Kept ASCII-only.
import { describe, expect, it } from "vitest";
import { asciiLower, hashtagCandidates } from "../hashtags";
import * as ui from "../index";
import { parseTagParam, postLength, postWithTagPath, prefillTag, TAG_PARAM } from "../posts";
import { postWithTagLabel, tagPostsEmptyText, tagPostsEmptyTextSignedIn } from "../tags";

describe("F058 parseTagParam", () => {
  it("accepts valid tag names, ASCII-lowercased", () => {
    expect(TAG_PARAM).toBe("tag");
    expect(parseTagParam("puzzle")).toBe("puzzle");
    expect(parseTagParam("Puzzle")).toBe("puzzle");
    expect(parseTagParam("TOWER-defense_2")).toBe("tower-defense_2");
    expect(parseTagParam("a".repeat(24))).toBe("a".repeat(24));
  });

  it("rejects everything else", () => {
    const kelvin = String.fromCodePoint(0x212a) + "art";
    const cafe = "caf" + String.fromCodePoint(0xe9);
    for (const v of ["#puzzle", "tower defense", "1", "x", "", null, undefined, "a".repeat(25), cafe, kelvin, "puzzle\u0000", "puz-"])
      expect(parseTagParam(v as string | null | undefined)).toBeNull();
  });

  it("asciiLower lowercases A-Z only", () => {
    expect(asciiLower("PuZZle")).toBe("puzzle");
    const kelvin = String.fromCodePoint(0x212a);
    expect(asciiLower(kelvin)).toBe(kelvin);
  });
});

describe("F058 postWithTagPath and texts", () => {
  it("builds the own Posts path with the tag", () => {
    expect(postWithTagPath("mia", "puzzle")).toBe("/u/mia/posts?tag=puzzle");
    expect(postWithTagPath("a b/c", "puzzle")).toBe("/u/a%20b%2Fc/posts?tag=puzzle");
  });

  it("the head link label and the empty texts", () => {
    expect(postWithTagLabel("puzzle")).toBe("Post with #puzzle");
    expect(tagPostsEmptyTextSignedIn("puzzle")).toBe("No posts with #puzzle yet.");
    expect(tagPostsEmptyText("puzzle")).toBe("No posts with #puzzle yet. Add #puzzle to a post to show it here.");
  });

  it("is exported from the package", () => {
    expect("postWithTagPath" in ui).toBe(true);
    for (const k of ["parseTagParam", "postWithTagPath", "TAG_PARAM", "prefillTag", "postWithTagLabel", "tagPostsEmptyTextSignedIn"]) expect(k in ui).toBe(true);
  });
});

describe("F058 prefillTag", () => {
  it("an empty body becomes the tag and a space, caret after it", () => {
    expect(prefillTag("", "puzzle")).toEqual({ text: "#puzzle ", caret: 8 });
  });

  it("appends with one separating space, none after a space or a newline", () => {
    expect(prefillTag("hello", "puzzle")).toEqual({ text: "hello #puzzle ", caret: 14 });
    expect(prefillTag("hello ", "puzzle")).toEqual({ text: "hello #puzzle ", caret: 14 });
    expect(prefillTag("hello\n", "puzzle")).toEqual({ text: "hello\n#puzzle ", caret: 14 });
  });

  it("null when the body already uses the tag (any case, trailing - or _)", () => {
    expect(prefillTag("I love #Puzzle games", "puzzle")).toBeNull();
    expect(prefillTag("#puzzle- fans", "puzzle")).toBeNull();
    expect(prefillTag("x #puzzle_", "puzzle")).toBeNull();
    // The 6th distinct tag is still "used": the check has no cap.
    expect(prefillTag("#aa #bb #cc #dd #ee #puzzle", "puzzle")).toBeNull();
  });

  it("null with 5 distinct tags already; 4 still take it", () => {
    expect(prefillTag("#aa #bb #cc #dd #ee", "puzzle")).toBeNull();
    expect(prefillTag("#aa #bb #cc #dd", "puzzle")).toEqual({ text: "#aa #bb #cc #dd #puzzle ", caret: 24 });
  });

  it("null when the result would go over 500 code points", () => {
    expect(prefillTag("a".repeat(495), "puzzle")).toBeNull();
    const r = prefillTag("a".repeat(490), "puzzle")!;
    expect(r.text).toBe("a".repeat(490) + " #puzzle ");
    expect(postLength(r.text)).toBe(498);
  });

  it("the result always parses as the tag", () => {
    for (const body of ["", "hello", "hello ", "line\n", "(see", "#aa #bb", "go http://x.test/#a"]) {
      const r = prefillTag(body, "puzzle")!;
      expect(r).not.toBeNull();
      expect(hashtagCandidates(r.text)).toContain("puzzle");
    }
  });

  it("emoji count in code points; the caret is UTF-16", () => {
    const smile = String.fromCodePoint(0x1f600);
    const body = smile.repeat(10);
    const r = prefillTag(body, "puzzle")!;
    expect(r.text).toBe(body + " #puzzle ");
    expect(r.caret).toBe(20 + 9);
    expect(r.caret).toBe(r.text.length);
    // 491 emoji + " #puzzle" = 499 code points (fits), though 990 UTF-16 units.
    expect(prefillTag(smile.repeat(491), "puzzle")).not.toBeNull();
    expect(prefillTag(smile.repeat(493), "puzzle")).toBeNull();
  });
});
