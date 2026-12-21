// UI-POLISH-1 section 3.3: revealInline scrolls a row sideways only. Kept ASCII-only.
import { afterEach, describe, expect, it, vi } from "vitest";
import { revealInline } from "../util";

afterEach(() => vi.restoreAllMocks());

type Box = { left: number; right: number };

function rect({ left, right }: Box): DOMRect {
  return { left, right, top: 0, bottom: 40, width: right - left, height: 40, x: left, y: 0, toJSON: () => ({}) } as DOMRect;
}

/** A container with stubbed metrics and a child with a stubbed rect. */
function make({ scrollWidth, clientWidth, scrollLeft = 0, container, child }: { scrollWidth: number; clientWidth: number; scrollLeft?: number; container: Box; child: Box }) {
  const c = document.createElement("div");
  const k = document.createElement("button");
  c.appendChild(k);
  let sl = scrollLeft;
  Object.defineProperty(c, "scrollWidth", { configurable: true, value: scrollWidth });
  Object.defineProperty(c, "clientWidth", { configurable: true, value: clientWidth });
  Object.defineProperty(c, "scrollLeft", {
    configurable: true,
    get: () => sl,
    set: (v: number) => {
      sl = v;
    },
  });
  Object.defineProperty(c, "getBoundingClientRect", { configurable: true, value: () => rect(container) });
  Object.defineProperty(k, "getBoundingClientRect", { configurable: true, value: () => rect(child) });
  return { c, k };
}

describe("revealInline (UI-POLISH-1)", () => {
  it("does nothing with a null container or child", () => {
    const { c, k } = make({ scrollWidth: 600, clientWidth: 300, scrollLeft: 40, container: { left: 0, right: 300 }, child: { left: 280, right: 380 } });
    expect(() => revealInline(null, k)).not.toThrow();
    expect(() => revealInline(undefined, k)).not.toThrow();
    revealInline(c, null);
    revealInline(c, undefined);
    expect(c.scrollLeft).toBe(40);
  });

  it("does nothing when nothing overflows", () => {
    const { c, k } = make({ scrollWidth: 300, clientWidth: 300, scrollLeft: 0, container: { left: 0, right: 300 }, child: { left: 280, right: 380 } });
    revealInline(c, k);
    expect(c.scrollLeft).toBe(0);
  });

  it("a child past the right edge: scrollLeft grows by the overhang plus the margin", () => {
    const { c, k } = make({ scrollWidth: 600, clientWidth: 300, scrollLeft: 10, container: { left: 0, right: 300 }, child: { left: 280, right: 380 } });
    revealInline(c, k);
    expect(c.scrollLeft).toBe(10 + 88);
  });

  it("a child past the left edge: scrollLeft shrinks by the overhang plus the margin", () => {
    const { c, k } = make({ scrollWidth: 600, clientWidth: 300, scrollLeft: 100, container: { left: 0, right: 300 }, child: { left: -50, right: 30 } });
    revealInline(c, k);
    expect(c.scrollLeft).toBe(100 - 58);
  });

  it("a fully visible child: no change; a custom margin is honoured", () => {
    const a = make({ scrollWidth: 600, clientWidth: 300, scrollLeft: 5, container: { left: 0, right: 300 }, child: { left: 20, right: 120 } });
    revealInline(a.c, a.k);
    expect(a.c.scrollLeft).toBe(5);
    const b = make({ scrollWidth: 600, clientWidth: 300, scrollLeft: 0, container: { left: 0, right: 300 }, child: { left: 280, right: 380 } });
    revealInline(b.c, b.k, 0);
    expect(b.c.scrollLeft).toBe(80);
  });

  it("never scrolls the page or calls scrollIntoView", () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const into = vi.fn();
    const had = "scrollIntoView" in Element.prototype;
    const original = (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView = into;
    try {
      const r = make({ scrollWidth: 600, clientWidth: 300, container: { left: 0, right: 300 }, child: { left: 280, right: 380 } });
      revealInline(r.c, r.k);
      const l = make({ scrollWidth: 600, clientWidth: 300, scrollLeft: 100, container: { left: 0, right: 300 }, child: { left: -50, right: 30 } });
      revealInline(l.c, l.k);
      expect(scrollTo).not.toHaveBeenCalled();
      expect(into).not.toHaveBeenCalled();
    } finally {
      if (had) (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView = original;
      else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });
});
