// F059 sections 0 and 0.14: the new and changed UI files stay ASCII-only, and the follow-tags styles. ASCII only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8").replace(/\r\n/g, "\n");
const css = read("styles.css");

function braceBody(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return text.slice(open + 1, i);
  }
  throw new Error("unbalanced braces");
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The declarations of the first rule whose selector list is exactly `selector`. */
function block(selector: string, text = css): string {
  const m = new RegExp(`(?:^|\\n)[ \\t]*${escape(selector)} \\{`).exec(text);
  if (!m) throw new Error(`no rule for ${selector}`);
  return braceBody(text, m.index + m[0].length - 1);
}

describe("F059 design", () => {
  it("the F059 UI files are ASCII-only", () => {
    for (const f of [
      "followedTags.ts",
      "components/FollowTag.tsx",
      "components/FollowedTags.tsx",
      "pages/TagPage.tsx",
      "components/FeedItem.tsx",
      "pages/FeedPage.tsx",
    ]) {
      const bad = Array.from(read(f)).findIndex((ch) => ch.charCodeAt(0) > 0x7e || (ch.charCodeAt(0) < 0x20 && ch !== "\n" && ch !== "\t"));
      expect(bad, f).toBe(-1);
    }
  });

  it("the Follow tag button keeps one line", () => {
    expect(block(".pf-follow-tag")).toContain("white-space: nowrap;");
  });

  it("Followed tags rows: a wrapping flex row, the tag link 600, Unfollow at the end with a 44 px tap box under 640 px", () => {
    const row = block(".pf-followed-tags__row");
    expect(row).toContain("display: flex;");
    expect(row).toContain("flex-wrap: wrap;");
    expect(row).toContain("align-items: center;");
    expect(row).toContain("gap: var(--pf-space-3);");
    expect(block(".pf-followed-tags__tag")).toContain("font-weight: 600;");
    expect(block(".pf-followed-tags__unfollow")).toContain("margin-left: auto;");
    const media = css.indexOf("@media (max-width: 640px) {", css.indexOf("/* ---------- F059"));
    expect(media).toBeGreaterThan(0);
    const inner = braceBody(css, css.indexOf("{", media));
    expect(block(".pf-followed-tags__unfollow::after", inner)).toContain("height: var(--pf-hit);");
  });

  it("feed labels: the context line spacing and the tag links", () => {
    expect(block(".pf-post__context")).toContain("margin: 0 0 var(--pf-space-2);");
    const link = block(".pf-feeditem__tag a,\n.pf-post__context-tag");
    expect(link).toContain("color: inherit;");
    expect(link).toContain("font-weight: 600;");
    expect(css).toContain(".pf-post__context-tag:focus-visible {");
  });

  it("the F059 block sits before the F060 block and adds no [aria-disabled] rule", () => {
    const start = css.indexOf("/* ---------- F059: follow tags ---------- */");
    const end = css.indexOf("/* ---------- F060: online multiplayer ---------- */");
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    expect(css.slice(start, end)).not.toContain("aria-disabled");
  });
});
