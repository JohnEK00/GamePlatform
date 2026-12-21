// UI-POLISH-1 section 12.1: the stylesheet keeps the design-system rules (docs/DESIGN.md). Kept ASCII-only.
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

/**
 * The declarations of the rule whose selector is exactly `selector` (at the start of a line, then " {").
 * `which` picks the first (default) or the last such rule.
 */
function block(text: string, selector: string, which: "first" | "last" = "first"): string {
  const re = new RegExp(`(?:^|\\n)[ \\t]*${escape(selector)} \\{`, "g");
  const hits = Array.from(text.matchAll(re));
  if (hits.length === 0) throw new Error(`no rule for ${selector}`);
  const m = which === "first" ? hits[0] : hits[hits.length - 1];
  return braceBody(text, m.index! + m[0].length - 1);
}

/** Every block that opens with exactly `head + " {"` (e.g. an @media query). */
function blocks(text: string, head: string): string[] {
  const re = new RegExp(`(?:^|\\n)[ \\t]*${escape(head)} \\{`, "g");
  return Array.from(text.matchAll(re)).map((m) => braceBody(text, m.index! + m[0].length - 1));
}

const rootBlock = braceBody(css, css.indexOf(":root {") + ":root ".length);

/** `--name: value;` from the first `:root {` block. */
function rootToken(name: string): string {
  const m = new RegExp(`(?:^|\\n)\\s*${escape(name)}:\\s*([^;]+);`).exec(rootBlock);
  if (!m) throw new Error(`no token ${name}`);
  return m[1].trim();
}

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`not #rrggbb: ${hex}`);
  const n = parseInt(m[1], 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x contrast ratio of two `#rrggbb` colours. */
function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

describe("UI-POLISH-1 section 1: tokens", () => {
  const TOKENS: Record<string, string> = {
    "--pf-on-accent": "#1a0a00",
    "--pf-on-success": "#04221a",
    "--pf-danger-strong": "#d42a42",
    "--pf-danger-strong-hover": "#c42a40",
    "--pf-danger-text": "#ff8a98",
    "--pf-border-input": "#5d6491",
    "--pf-radius-pill": "999px",
    "--pf-space-1": "4px",
    "--pf-space-2": "8px",
    "--pf-space-3": "12px",
    "--pf-space-4": "16px",
    "--pf-space-5": "20px",
    "--pf-space-6": "24px",
    "--pf-space-8": "32px",
    "--pf-space-12": "48px",
    "--pf-fs-min": "0.72rem",
    "--pf-fs-caption": "0.76rem",
    "--pf-fs-small": "0.82rem",
    "--pf-fs-ui": "0.88rem",
    "--pf-fs-panel": "1.05rem",
    "--pf-fs-lead": "1.06rem",
    "--pf-fs-section": "1.3rem",
    "--pf-fs-h1-compact": "1.5rem",
    "--pf-fs-h1": "clamp(1.6rem, 3vw, 2.2rem)",
    "--pf-fs-display": "clamp(2rem, 5vw, 3.4rem)",
    "--pf-z-header": "40",
    "--pf-z-popover": "45",
    "--pf-z-skiplink": "100",
    "--pf-z-sheet": "800",
    "--pf-z-modal": "900",
    "--pf-z-toast": "1000",
    "--pf-dur-fast": "120ms",
    "--pf-dur": "180ms",
    "--pf-dur-slow": "320ms",
    "--pf-ease": "ease-out",
    "--pf-hit": "44px",
  };
  it.each(Object.entries(TOKENS))("%s is %s", (name, value) => {
    expect(rootToken(name)).toBe(value);
  });
});

describe("UI-POLISH-1 section 2: contrast, computed from the tokens", () => {
  const SURFACES = ["--pf-bg", "--pf-bg-2", "--pf-surface", "--pf-surface-2", "--pf-surface-3"];
  for (const text of ["--pf-text", "--pf-text-2", "--pf-muted"]) {
    it.each(SURFACES)(`${text} is at least 4.5:1 on %s`, (bg) => {
      expect(contrast(rootToken(text), rootToken(bg))).toBeGreaterThanOrEqual(4.5);
    });
  }
  it("white is at least 4.5:1 on the filled danger and its hover", () => {
    expect(contrast("#ffffff", rootToken("--pf-danger-strong"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#ffffff", rootToken("--pf-danger-strong-hover"))).toBeGreaterThanOrEqual(4.5);
  });
  it("on-accent text is at least 4.5:1 on the accent", () => {
    expect(contrast(rootToken("--pf-on-accent"), rootToken("--pf-accent"))).toBeGreaterThanOrEqual(4.5);
  });
  it.each(["--pf-bg", "--pf-bg-2", "--pf-surface"])("the input border is at least 3:1 on %s", (bg) => {
    expect(contrast(rootToken("--pf-border-input"), rootToken(bg))).toBeGreaterThanOrEqual(3);
  });
  it("the selected bar (accent) is at least 3:1 on surface-3", () => {
    expect(contrast(rootToken("--pf-accent"), rootToken("--pf-surface-3"))).toBeGreaterThanOrEqual(3);
  });
});

describe("UI-POLISH-1 stylesheet rules", () => {
  it("section 2.1: the filled danger button uses danger-strong and stays filled on hover", () => {
    expect(block(css, ".pf-modal .pf-btn--danger")).toContain("var(--pf-danger-strong)");
    expect(css).toContain('.pf-modal .pf-btn--danger:hover:not(:disabled):not([aria-disabled="true"]) {');
  });

  it("section 3: tab rows scroll inside themselves and the selected item has an accent bar", () => {
    const tabs = block(css, ".pf-tabs", "last");
    expect(tabs).toContain("overflow-x: auto");
    expect(tabs).toContain("max-width: 100%");
    const selected = '.pf-tab.is-active,\n.pf-tab[aria-pressed="true"],\n.pf-tab[aria-current="page"]';
    expect(css).toContain(`${selected} {`);
    expect(block(css, selected)).toContain("inset 0 -2px 0 var(--pf-accent)");
    expect(css).not.toContain(".pf-creators .pf-tabs {");
    expect(css).not.toContain(".pf-tag-page__sorts::-webkit-scrollbar");
  });

  it("section 5: the game page action row wraps and comments get their own grid area", () => {
    expect(block(css, ".pf-gamepage__actions")).toContain("flex-wrap: wrap");
    expect(css).toMatch(/grid-template-areas:[^;]*"community side"/);
  });

  it("section 7: every dialog scrolls inside itself", () => {
    const modal = block(css, ".pf-modal");
    expect(modal).toContain("max-height: calc(100dvh - 32px)");
    expect(modal).toContain("overflow-y: auto");
  });

  it("section 8: text field focus survives forced colours; selected states are outlined there", () => {
    for (const sel of [".pf-input:focus", ".pf-search input:focus", ".pf-search-page__form input:focus"]) {
      const b = block(css, sel);
      expect(b).toContain("outline: 2px solid transparent");
      expect(b).not.toContain("outline: none");
    }
    expect(blocks(css, "@media (forced-colors: active)").some((b) => b.includes(".pf-tab.is-active"))).toBe(true);
    expect(css).toContain(".pf-muted-list__title:focus:not(:focus-visible) {");
    expect(css).not.toContain(".pf-muted-list__title:focus {");
  });

  it("section 8.4: the Animations reduce block covers the toasts and the dialog backdrop themselves", () => {
    const at = css.indexOf("/* ---------- Animations ---------- */");
    expect(at).toBeGreaterThan(-1);
    const media = css.indexOf("@media (prefers-reduced-motion: reduce) {", at);
    const body = braceBody(css, css.indexOf("{", media));
    const selectorLines = body.slice(0, body.indexOf("{")).split("\n").map((l) => l.trim());
    expect(selectorLines).toContain(".pf-toasts,");
    expect(selectorLines).toContain(".pf-modal-backdrop,");
  });

  it("section 6.3: no font-size below 0.72rem (11.52 px) outside the icon/SVG allow-list", () => {
    const ALLOW = [".pf-ach-icon__lock", '.pf-badge--locked > span[aria-hidden="true"]', ".pf-chart__tick"];
    const plain = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const stack: string[] = [];
    const offenders: string[] = [];
    let buf = "";
    const check = (decl: string) => {
      const m = /^font-size:\s*([\d.]+)(rem|px)\b/.exec(decl.trim());
      if (!m) return; // em values and var() are ignored
      const n = parseFloat(m[1]);
      const small = m[2] === "rem" ? n < 0.72 : n < 11.52;
      const sel = stack[stack.length - 1] ?? "";
      if (small && !ALLOW.some((a) => sel.includes(a))) offenders.push(`${sel} -> ${decl.trim()}`);
    };
    for (const ch of plain) {
      if (ch === "{") {
        stack.push(buf.trim());
        buf = "";
      } else if (ch === "}") {
        check(buf);
        stack.pop();
        buf = "";
      } else if (ch === ";") {
        check(buf);
        buf = "";
      } else buf += ch;
    }
    expect(offenders).toEqual([]);
  });

  it("section 4: 44 px hit areas for buttons and tabs at 640 px and below", () => {
    const narrow = blocks(css, "@media (max-width: 640px)");
    const has = (sel: string) =>
      narrow.some((m) => new RegExp(`(?:^|\\n)[ \\t]*${escape(sel)} \\{`).test(m) && block(m, sel).includes("min-height: var(--pf-hit)"));
    expect(has(".pf-btn")).toBe(true);
    expect(has(".pf-tab")).toBe(true);
  });
});
