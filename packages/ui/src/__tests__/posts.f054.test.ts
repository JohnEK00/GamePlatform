// F054 section 0.2: linkifyPost gains `tag` segments. ASCII only.
import { describe, expect, it } from "vitest";
import type { UserRef } from "../api/types";
import { linkifyPost, type PostSegment } from "../posts";

const t = (text: string): PostSegment => ({ type: "text", text });
const l = (url: string): PostSegment => ({ type: "link", text: url, href: url });
const m = (text: string, username: string): PostSegment => ({ type: "mention", text, username });
const h = (text: string, tag: string): PostSegment => ({ type: "tag", text, tag });
const mia: UserRef = { id: "u1", username: "mia", displayName: "Mia", avatarUrl: null };

describe("linkifyPost #tags (F054 section 0.2)", () => {
  it("tag segments keep the text as typed and carry the lowercase tag", () => {
    expect(linkifyPost("New levels! #Puzzle #pixel-art #1")).toEqual([
      t("New levels! "),
      h("#Puzzle", "puzzle"),
      t(" "),
      h("#pixel-art", "pixel-art"),
      t(" #1"),
    ]);
  });

  it("the trailing - and _ of a run stay text", () => {
    expect(linkifyPost("#rpg- and #rpg_.")).toEqual([h("#rpg", "rpg"), t("- and "), h("#rpg", "rpg"), t("_.")]);
  });

  it("the 6th distinct tag stays text while a repeat of the 1st links", () => {
    expect(linkifyPost("#aa #bb #cc #dd #ee #ff #AA")).toEqual([
      h("#aa", "aa"),
      t(" "),
      h("#bb", "bb"),
      t(" "),
      h("#cc", "cc"),
      t(" "),
      h("#dd", "dd"),
      t(" "),
      h("#ee", "ee"),
      t(" #ff "),
      h("#AA", "aa"),
    ]);
  });

  it("a mention, a tag and a URL in one body, in body order", () => {
    expect(linkifyPost("@mia loves #puzzle: https://a.com/x", [mia])).toEqual([
      m("@mia", "mia"),
      t(" loves "),
      h("#puzzle", "puzzle"),
      t(": "),
      l("https://a.com/x"),
    ]);
    // `@mia #mia`: mentions and tags are independent.
    expect(linkifyPost("@mia #mia", [mia])).toEqual([m("@mia", "mia"), t(" "), h("#mia", "mia")]);
  });

  it("a URL fragment stays inside its link", () => {
    expect(linkifyPost("see https://x.io/#tag and #tag")).toEqual([t("see "), l("https://x.io/#tag"), t(" and "), h("#tag", "tag")]);
    expect(linkifyPost("https://a.com/?q=1#hash, #hash")).toEqual([l("https://a.com/?q=1#hash"), t(", "), h("#hash", "hash")]);
    // A word with :// has no tokens even when the URL isn't linked.
    expect(linkifyPost("(http://localhost)#tag")).toEqual([t("(http://localhost)#tag")]);
  });

  it("output without # is unchanged; text joins back", () => {
    expect(linkifyPost("plain https://a.com @mia", [mia])).toEqual([t("plain "), l("https://a.com"), t(" "), m("@mia", "mia")]);
    for (const body of ["C# and F#", "#1 fan", "(#one) #two. #three!", "a\t#tag"]) expect(linkifyPost(body).map((s) => s.text).join("")).toBe(body);
    expect(linkifyPost("C# and F#, a#b ##tag")).toEqual([t("C# and F#, a#b ##tag")]);
  });
});
