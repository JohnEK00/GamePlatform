// F046 section 0.4: linkifyPost with server-resolved mentions.
import { describe, expect, it } from "vitest";
import type { UserRef } from "../api/types";
import { linkifyPost, type PostSegment } from "../posts";

const t = (text: string): PostSegment => ({ type: "text", text });
const l = (url: string): PostSegment => ({ type: "link", text: url, href: url });
const m = (text: string, username: string): PostSegment => ({ type: "mention", text, username });
const ref = (id: string, username: string): UserRef => ({ id, username, displayName: username, avatarUrl: null });

const mia = ref("u1", "mia");
const sam = ref("u2", "sam");
const kai = ref("u3", "Kai");

/** Bodies whose F030 output must not change without `mentions` (or with []). */
const F030_BODIES = [
  "see https://a.com.",
  "(https://a.com/x_(y))",
  "@mia #cozy",
  "hi @mia and @sam https://a.com/@mia",
  "https://user:pw@a.com/x",
  "two https://a.com and https://b.org/x",
  "",
  "plain",
];

describe("linkifyPost(body, mentions) (F046 section 0.4)", () => {
  it("without mentions, or with [], the output is the F030 one", () => {
    for (const body of F030_BODIES) {
      const before = linkifyPost(body);
      expect(linkifyPost(body, undefined)).toEqual(before);
      expect(linkifyPost(body, [])).toEqual(before);
      expect(linkifyPost(body, null)).toEqual(before);
      expect(before.some((s) => s.type === "mention")).toBe(false);
    }
    // F054 section 0.2: `#cozy` is a `tag` segment now; `@mia` without `mentions` stays text.
    expect(linkifyPost("@mia #cozy")).toEqual([t("@mia "), { type: "tag", text: "#cozy", tag: "cozy" }]);
  });

  it("a URL plus mentions gives text / link / mention segments in body order", () => {
    expect(linkifyPost("Thanks @sam and @Kai! See https://example.com/@sam", [sam, kai])).toEqual([
      t("Thanks "),
      m("@sam", "sam"),
      t(" and "),
      m("@Kai", "Kai"),
      t("! See "),
      l("https://example.com/@sam"),
    ]);
  });

  it("https://x.io/@mia stays one link", () => {
    expect(linkifyPost("https://x.io/@mia", [mia])).toEqual([l("https://x.io/@mia")]);
    expect(linkifyPost("look https://x.io/@mia.", [mia])).toEqual([t("look "), l("https://x.io/@mia"), t(".")]);
  });

  it("only resolved names link (case-insensitive, text as typed); adjacent text merges", () => {
    expect(linkifyPost("@MIA, @nobody and @mia's", [mia])).toEqual([m("@MIA", "mia"), t(", @nobody and "), m("@mia", "mia"), t("'s")]);
  });

  it("a mention right after a link (separate words) and at the very start", () => {
    expect(linkifyPost("@mia https://a.com @sam", [mia, sam])).toEqual([m("@mia", "mia"), t(" "), l("https://a.com"), t(" "), m("@sam", "sam")]);
  });

  it("joins back to the original text", () => {
    const body = "(@mia) https://a.com/x, @sam. @nobody";
    expect(linkifyPost(body, [mia, sam]).map((s) => s.text).join("")).toBe(body);
  });
});
