// UI-POLISH-3 section 9.1: the stylesheet rules of polish round 3 (docs/DESIGN.md). Kept ASCII-only.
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

describe("UI-POLISH-3 stylesheet", () => {
  it("tokens: the post-list width and the in-page layer", () => {
    const root = block(css, ":root");
    expect(root).toContain("--pf-post-list-max: 720px;");
    expect(root).toContain("--pf-z-inpage: 30;");
  });

  it("section 1: one post-list width for sections, Saved posts and the profile", () => {
    const head = ".pf-tag-posts > *,\n.pf-attached-posts > * {";
    const at = css.indexOf(head);
    expect(at).toBeGreaterThan(-1);
    expect(braceBody(css, at + head.length - 1)).toContain("max-width: var(--pf-post-list-max)");
    expect(block(css, ".pf-saved-page")).toContain("calc(var(--pf-post-list-max) + 40px)");
    const profile = block(css, ".pf-profile-posts .pf-posts");
    expect(profile).toContain("var(--pf-post-list-max)");
    expect(profile).not.toContain("720px");
  });

  it("section 2: the comment form footer wraps, stacks at 640 px, and hides the shortcut on touch", () => {
    expect(block(css, ".pf-comment-form__actions")).toContain("flex-wrap: wrap");
    const narrow = blocks(css, "@media (max-width: 640px)").find((b) => b.includes(".pf-comment-form__actions {"));
    expect(narrow).toBeDefined();
    expect(block(narrow!, ".pf-comment-form__actions")).toContain("flex-direction: column");
    const touch = blocks(css, "@media (hover: none) and (pointer: coarse)").find((b) => b.includes(".pf-comment-form__kbd {"));
    expect(touch).toBeDefined();
    expect(block(touch!, ".pf-comment-form__kbd")).toContain("display: none");
  });

  it("section 3: the post Delete is a borderless 28 px link button", () => {
    const del = block(css, ".pf-post__delete");
    expect(del).toContain("min-height: 28px");
    expect(del).toContain("font-weight: 600");
    expect(del).not.toContain("border:");
  });

  it("section 4: in-page popovers use --pf-z-inpage; the open menu button has a forced-colors outline", () => {
    expect(block(css, ".pf-itemmenu__menu")).toContain("z-index: var(--pf-z-inpage)");
    expect(block(css, ".pf-mention-list")).toContain("z-index: var(--pf-z-inpage)");
    const forced = blocks(css, "@media (forced-colors: active)").find((b) => b.includes('.pf-itemmenu__btn[aria-expanded="true"]'));
    expect(forced).toBeDefined();
    expect(block(forced!, '.pf-itemmenu__btn[aria-expanded="true"]')).toContain("outline: 2px solid Highlight");
  });

  it("section 7: tokens replace raw values in the F053-F057 rules", () => {
    expect(block(css, ".pf-post__edited")).toContain("var(--pf-fs-ui)");
    expect(block(css, ".pf-saved-page__list")).toContain("var(--pf-space-3)");
    expect(block(css, '.pf-comment__head > span[aria-hidden="true"]')).toContain("calc(var(--pf-space-1) - 10px)");
    expect(block(css, ".pf-post-edit__thumb")).toContain("border-radius: var(--pf-radius-sm)");
    expect(block(css, ".pf-post-edit__describe")).toContain("font-size: var(--pf-fs-small)");
  });
});
