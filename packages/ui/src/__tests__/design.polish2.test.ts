// UI-POLISH-2 section 10.1: the stylesheet rules of polish round 2 (docs/DESIGN.md). Kept ASCII-only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Read from disk: vitest runs with `css: false`, so a `?raw` import of a .css file comes back empty.
const css = readFileSync(resolve(__dirname, "../styles.css"), "utf8").replace(/\r\n/g, "\n");

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The text between the `{` at `open` and its matching `}`. */
function braceBody(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return text.slice(open + 1, i);
  }
  throw new Error("unbalanced braces");
}

/** The declarations of the first rule whose selector is exactly `selector` (at the start of a line, then " {"). */
function block(text: string, selector: string): string {
  const re = new RegExp(`(?:^|\\n)[ \\t]*${escape(selector)} \\{`);
  const m = re.exec(text);
  if (!m) throw new Error(`no rule for ${selector}`);
  return braceBody(text, m.index + m[0].length - 1);
}

/** Every block that opens with exactly `head + " {"` (e.g. an @media query). */
function blocks(text: string, head: string): string[] {
  const re = new RegExp(`(?:^|\\n)[ \\t]*${escape(head)} \\{`, "g");
  return Array.from(text.matchAll(re)).map((m) => braceBody(text, m.index! + m[0].length - 1));
}

const narrow = blocks(css, "@media (max-width: 640px)");
/** The 640 px section that holds `needle`. */
function narrowWith(needle: string): string {
  const hit = narrow.find((b) => b.includes(needle));
  if (!hit) throw new Error(`no 640 px section with ${needle}`);
  return hit;
}

describe("UI-POLISH-2 stylesheet", () => {
  it("section 1: the notification mute action is 32 px, 44 px at 640 px, and the text clears it", () => {
    expect(block(css, ".pf-notif__mute")).toContain("min-height: 32px");
    expect(block(css, ".pf-notif--page.pf-notif--mutable .pf-notif__link")).toContain("padding-bottom: 48px");
    const section = narrowWith(".pf-notif__mute {");
    expect(block(section, ".pf-notif__mute")).toContain("min-height: var(--pf-hit)");
    expect(block(section, ".pf-notif--page.pf-notif--mutable .pf-notif__link")).toContain("padding-bottom: 60px");
  });

  it("section 2: link buttons and small glyph buttons get 44 px targets at 640 px", () => {
    const section = narrowWith(".pf-blocked-item > .pf-linkbtn,");
    expect(section).toContain(".pf-replies__more .pf-linkbtn,");
    expect(section).toContain(".pf-comment-form__clear::after,");
    expect(block(section, ".pf-toast__close::after")).toContain("width: var(--pf-hit)");
    expect(block(section, ".pf-toast__close::after")).toContain("height: var(--pf-hit)");
    // The ::after boxes are positioned against their buttons.
    for (const sel of [".pf-comment-form__clear", ".pf-post-reply-form__clear", ".pf-iconbtn--sm", ".pf-toast__close"]) {
      expect(block(css, sel)).toContain("position: relative");
    }
  });

  it("section 2.3: the heart's hit area grows only vertically", () => {
    const heart = block(narrowWith("button.pf-heart::after {"), "button.pf-heart::after");
    expect(heart).toContain("inset: -9px 0");
    expect(heart).not.toContain("-4px");
  });

  it("section 9.2: the admin game badge uses the 7.67:1 tint", () => {
    expect(block(css, ".pf-badge--game")).toContain("#c4b5ff");
  });

  it("section 5: the Muted heading clears the sticky header when jumped to", () => {
    expect(block(css, ".pf-muted-list__title")).toContain("scroll-margin-top: calc(var(--pf-header-h) + 16px)");
  });
});
