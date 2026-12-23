// F061 section 0.5: the staff pick notification styles (tokens only) and ASCII-only F061 UI files. ASCII only.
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

describe("F061 design", () => {
  it("the game thumbnail: the avatar size, the small radius, cover", () => {
    const b = block(".pf-notif__game-thumb");
    expect(b).toContain("width: 36px;");
    expect(b).toContain("height: 36px;");
    expect(b).toContain("border-radius: var(--pf-radius-sm);");
    expect(b).toContain("object-fit: cover;");
  });

  it("the empty variant is centred on surface-2 in the muted text colour", () => {
    const b = block(".pf-notif__game-thumb--empty");
    expect(b).toContain("align-items: center;");
    expect(b).toContain("justify-content: center;");
    expect(b).toContain("background: var(--pf-surface-2);");
    expect(b).toContain("color: var(--pf-muted);");
  });

  it("the three F061 rules use tokens only (no raw hex)", () => {
    for (const sel of [".pf-notif__game-thumb", ".pf-notif__game-thumb--empty", ".pf-notif__kind--home-pick"]) {
      expect(block(sel), sel).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
  });

  it("the F061 block sits before the F060 block (which stays last)", () => {
    const f061 = css.indexOf("/* ---------- F061: staff pick notifications ---------- */");
    const f060 = css.indexOf("/* ---------- F060: online multiplayer ---------- */");
    expect(f061).toBeGreaterThan(0);
    expect(f060).toBeGreaterThan(f061);
  });

  it("homePicks.ts stays ASCII-only", () => {
    const bad = Array.from(read("homePicks.ts")).findIndex((ch) => ch.charCodeAt(0) > 0x7e || (ch.charCodeAt(0) < 0x20 && ch !== "\n" && ch !== "\t"));
    expect(bad).toBe(-1);
  });

  it("the F061 lines added to notifications.ts and NotificationSettings.tsx are ASCII-only", () => {
    const lines = [
      ...read("notifications.ts").split("\n").filter((l) => /homePicked|staff pick|F061/.test(l)),
      ...read("components/NotificationSettings.tsx").split("\n").filter((l) => /homePicks|F061/.test(l)),
    ];
    expect(lines.length).toBeGreaterThanOrEqual(5);
    for (const l of lines) expect(Array.from(l).findIndex((ch) => ch.charCodeAt(0) > 0x7e), l).toBe(-1);
  });
});
