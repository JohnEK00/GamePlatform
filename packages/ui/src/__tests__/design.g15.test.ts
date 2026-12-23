// DESIGN.md gap G15: the F051/F047 surfaces use the base disabled look and tokens, not raw values. Kept ASCII-only.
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

describe("G15: F051/F047 disabled look and tokens", () => {
  it("the base disabled rule is .5 / not-allowed", () => {
    const base = block(css, '.pf-btn:disabled,\n.pf-btn[aria-disabled="true"]');
    expect(base).toContain("opacity: 0.5;");
    expect(base).toContain("cursor: not-allowed;");
  });

  it("Home picks row actions and the game page panel don't override it", () => {
    expect(css).not.toContain('.pf-home-picks__actions .pf-btn[aria-disabled="true"]');
    expect(css).not.toContain('.pf-home-pick-panel .pf-btn[aria-disabled="true"]');
  });

  it("disabled screenshot picker items use .5 / not-allowed", () => {
    const item = block(css, '.pf-shot-picker__item[aria-disabled="true"]');
    expect(item).toContain("opacity: 0.5;");
    expect(item).toContain("cursor: not-allowed;");
    expect(item).not.toContain("0.55");
    expect(item).not.toContain("cursor: default");
  });

  it("tokens replace the raw values", () => {
    expect(block(css, ".pf-shot-picker__grid")).toContain("gap: var(--pf-space-3);");
    const img = block(css, ".pf-shot-picker__item img");
    expect(img).toContain("var(--pf-radius-sm)");
    expect(img).not.toMatch(/border-radius: \d+px/);
    expect(block(css, ".pf-home-picks-add")).toContain("max-width: var(--pf-post-list-max);");
    expect(block(css, ":root")).toContain("--pf-accent-tint: rgba(255, 122, 61, 0.16);");
    const pick = block(css, ".pf-badge--pick");
    expect(pick).toContain("background: var(--pf-accent-tint);");
    expect(pick).not.toContain("rgba(");
  });
});
