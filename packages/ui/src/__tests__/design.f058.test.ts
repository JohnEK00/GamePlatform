// F058 section 0.6: the tag Posts head row styles, and DESIGN gap G15 closed (no .7 / progress overrides on the tag
// page sections). Kept ASCII-only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Read from disk: vitest runs with `css: false`, so a `?raw` import of a .css file comes back empty.
const css = readFileSync(resolve(__dirname, "../styles.css"), "utf8").replace(/\r\n/g, "\n");

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function braceBody(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return text.slice(open + 1, i);
  }
  throw new Error("unbalanced braces");
}

/** The declarations of the first rule whose selector is exactly `selector`. */
function block(text: string, selector: string): string {
  const re = new RegExp(`(?:^|\\n)[ \\t]*${escape(selector)} \\{`);
  const m = re.exec(text);
  if (!m) throw new Error(`no rule for ${selector}`);
  return braceBody(text, m.index + m[0].length - 1);
}

/** Every top-level rule as [selector list, body] (nested @media blocks are walked into). */
function rules(text: string): [string, string][] {
  const out: [string, string][] = [];
  const re = /([^{}]+)\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const head = m[1].replace(/\/\*[\s\S]*?\*\//g, "").trim();
    const body = braceBody(text, m.index + m[0].length - 1);
    if (head.startsWith("@")) out.push(...rules(body));
    else out.push([head, body]);
    re.lastIndex = m.index + m[0].length + body.length + 1;
  }
  return out;
}

describe("F058 stylesheet", () => {
  it("the head row centres the heading and the link; the heading has no margin", () => {
    expect(block(css, ".pf-tag-posts__head")).toContain("align-items: center;");
    expect(block(css, ".pf-tag-posts__head .pf-section-title")).toContain("margin: 0;");
  });

  it("the link stays on one line and reaches 44 px under 640 px", () => {
    expect(block(css, ".pf-tag-posts__compose")).toContain("white-space: nowrap;");
    const after = rules(css).find(([sel]) => sel === ".pf-tag-posts__compose::after");
    expect(after).toBeDefined();
    expect(after![1]).toContain("height: var(--pf-hit);");
    const narrow = Array.from(css.matchAll(/\n@media \(max-width: 640px\) \{/g)).map((m) => braceBody(css, m.index! + m[0].length - 1));
    expect(narrow.some((b) => b.includes(".pf-tag-posts__compose::after {"))).toBe(true);
    expect(block(css, ".pf-tag-posts__compose")).toContain("position: relative;");
  });

  it("G15: no cursor: progress or opacity override under .pf-tag-posts or .pf-tag-collections", () => {
    for (const [sel, body] of rules(css)) {
      if (!/\.pf-tag-(posts|collections)\b/.test(sel)) continue;
      expect(body, sel).not.toMatch(/cursor:\s*progress/);
      expect(body, sel).not.toMatch(/opacity:\s*0?\.7/);
    }
  });
});
