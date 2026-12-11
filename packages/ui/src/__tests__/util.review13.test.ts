// Review 13 L6 (parsePage) and L7 (scrollBehavior under prefers-reduced-motion).
import { afterEach, describe, expect, it, vi } from "vitest";
import { scrollToScreenshots, SCREENSHOTS_SECTION_ID } from "../components/ScreenshotDialog";
import { MAX_PAGE, parsePage, prefersReducedMotion, scrollBehavior } from "../util";

const reducedMotion = (reduce: boolean) =>
  vi.stubGlobal(
    "matchMedia",
    vi.fn((q: string) => ({ matches: q === "(prefers-reduced-motion: reduce)" ? reduce : false, media: q, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("parsePage (review 13 L6)", () => {
  it.each([
    [null, 1],
    [undefined, 1],
    ["", 1],
    ["  ", 1],
    ["x", 1],
    ["2.5", 1],
    ["1e20", 1],
    ["1e21", 1],
    ["1e400", 1],
    ["Infinity", 1],
    ["NaN", 1],
    ["0", 1],
    ["-2", 1],
    ["1", 1],
    ["7", 7],
    ["1e3", 1000],
    [String(MAX_PAGE), MAX_PAGE],
    [String(MAX_PAGE + 1), MAX_PAGE],
    [String(Number.MAX_SAFE_INTEGER), MAX_PAGE],
  ])("%s -> %i", (raw, expected) => {
    expect(parsePage(raw as string | null | undefined)).toBe(expected);
  });

  it("MAX_PAGE is the server clamp", () => {
    expect(MAX_PAGE).toBe(1_000_000);
  });
});

describe("scrollBehavior (review 13 L7)", () => {
  it("smooth without matchMedia (jsdom)", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(prefersReducedMotion()).toBe(false);
    expect(scrollBehavior()).toBe("smooth");
  });

  it("auto under reduced motion, smooth otherwise", () => {
    reducedMotion(true);
    expect(prefersReducedMotion()).toBe(true);
    expect(scrollBehavior()).toBe("auto");
    reducedMotion(false);
    expect(scrollBehavior()).toBe("smooth");
  });

  it("is read at call time, so a setting change applies to the next scroll", () => {
    let reduce = false;
    vi.stubGlobal(
      "matchMedia",
      vi.fn((q: string) => ({ matches: q === "(prefers-reduced-motion: reduce)" && reduce, media: q })),
    );
    expect(scrollBehavior()).toBe("smooth");
    reduce = true;
    expect(scrollBehavior()).toBe("auto");
  });

  it.each([
    [true, "auto"],
    [false, "smooth"],
  ])("scrollToScreenshots with reduced motion %s scrolls with behavior %s", (reduce, behavior) => {
    reducedMotion(reduce);
    const el = document.createElement("section");
    el.id = SCREENSHOTS_SECTION_ID;
    const scroll = vi.fn();
    el.scrollIntoView = scroll;
    document.body.appendChild(el);
    scrollToScreenshots();
    expect(scroll).toHaveBeenCalledWith({ behavior, block: "start" });
  });
});
