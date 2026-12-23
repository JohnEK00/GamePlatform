// F056 section 0.11: the item actions menu's stylesheet rules and the removed inline-position rules. Kept ASCII-only.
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

/** The declarations of the first rule whose selector is exactly `selector` (at the start of a line, then " {"). */
function block(text: string, selector: string): string {
  const re = new RegExp(`(?:^|\\n)[ \\t]*${escape(selector)} \\{`);
  const m = re.exec(text);
  if (!m) throw new Error(`no rule for ${selector}`);
  return braceBody(text, m.index + m[0].length - 1);
}

function blocks(text: string, head: string): string[] {
  const re = new RegExp(`(?:^|\\n)[ \\t]*${escape(head)} \\{`, "g");
  return Array.from(text.matchAll(re)).map((m) => braceBody(text, m.index! + m[0].length - 1));
}

/** Whether a rule with exactly this selector list (selectors at line starts, joined by ",\n") exists. */
const hasSelector = (selector: string) => new RegExp(`(?:^|\\n|,)[ \\t]*${escape(selector)}[ \\t]*(?:,|\\{)`).test(css);

describe("styles.css F056 additions", () => {
  it("the button, the menu and the upward variant exist, with tokens", () => {
    const btn = block(css, ".pf-itemmenu__btn");
    expect(btn).toContain("color: var(--pf-muted);");
    expect(btn).toContain("border-radius: var(--pf-radius-sm);");
    const root = block(css, ".pf-itemmenu");
    expect(root).toContain("position: relative;");
    expect(root).toContain("margin-left: auto;");
    const menu = block(css, ".pf-itemmenu__menu");
    expect(menu).toContain("position: absolute;");
    expect(menu).toContain("right: 0;");
    // UI-POLISH-3 section 4.2: in-page popovers scroll under the sticky header.
    expect(menu).toContain("z-index: var(--pf-z-inpage);");
    expect(menu).toContain("min-width: 200px;");
    expect(menu).toContain("max-width: calc(100vw - 28px);");
    expect(menu).toContain("background: var(--pf-surface);");
    expect(menu).toContain("border: 1px solid var(--pf-border-strong);");
    expect(menu).toContain("box-shadow: var(--pf-shadow-lg);");
    const up = block(css, ".pf-itemmenu__menu--up");
    expect(up).toContain("top: auto;");
    expect(up).toContain("bottom: calc(100% + var(--pf-space-1));");
    const item = block(css, '.pf-itemmenu__menu [role="menuitem"]');
    expect(item).toContain("color: var(--pf-text);");
    expect(item).toContain("white-space: nowrap;");
    expect(block(css, ".pf-itemmenu__fallback")).toContain("margin-top: var(--pf-space-2);");
  });

  it("640 px: 44 px items and a 44 px hit area on the button", () => {
    const narrow = blocks(css, "@media (max-width: 640px)").find((b) => b.includes(".pf-itemmenu__btn::after"));
    expect(narrow).toBeDefined();
    expect(block(narrow!, '.pf-itemmenu__menu [role="menuitem"]')).toContain("min-height: var(--pf-hit);");
    const after = block(narrow!, ".pf-itemmenu__btn::after");
    expect(after).toContain("width: var(--pf-hit);");
    expect(after).toContain("height: var(--pf-hit);");
  });

  it("the pop animation only without reduced motion; forced colours give the menu a border and items an outline", () => {
    const motion = blocks(css, "@media (prefers-reduced-motion: no-preference)").find((b) => b.includes(".pf-itemmenu__menu"));
    expect(motion).toBeDefined();
    expect(block(motion!, ".pf-itemmenu__menu")).toContain("animation: pf-pop");
    const forced = blocks(css, "@media (forced-colors: active)").find((b) => b.includes(".pf-itemmenu__menu"));
    expect(forced).toBeDefined();
    expect(block(forced!, ".pf-itemmenu__menu")).toContain("border-color: CanvasText;");
    expect(block(forced!, '.pf-itemmenu__menu [role="menuitem"]:focus-visible')).toContain("outline: 2px solid Highlight;");
  });

  it("the Block and Report items aren't red (no danger colour on their classes)", () => {
    for (const sel of [".pf-post__block", ".pf-post__report", ".pf-post-reply__block", ".pf-post-reply__report", ".pf-comment__block", ".pf-comment__report"])
      expect(hasSelector(sel)).toBe(false);
  });

  it("the inline-position rules for moved controls are gone (M2)", () => {
    for (const sel of [
      ".pf-post__actions--social > .pf-btn:last-child",
      ".pf-post__actions--social > .pf-post__block",
      ".pf-post__actions--social > .pf-post__block + .pf-btn:last-child",
      ".pf-comment__block",
      ".pf-comment__block + .pf-comment__report",
      ".pf-comment__report",
      ".pf-comment__mute.is-on",
      '.pf-post__edit[aria-expanded="true"]',
      '.pf-post-reply__edit[aria-expanded="true"]',
    ])
      expect(hasSelector(sel)).toBe(false);
  });

  it("the busy looks on the items stay", () => {
    expect(block(css, '.pf-comment__tool[aria-busy="true"]')).toContain("cursor: progress;");
    expect(block(css, '.pf-post__pin[aria-disabled="true"]')).toContain("cursor: progress;");
  });
});
