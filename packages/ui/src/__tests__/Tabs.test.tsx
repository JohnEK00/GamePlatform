import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TabPanel, Tabs, ToggleGroup } from "../components/Tabs";

type V = "a" | "b" | "c";
const ITEMS = [
  { value: "a" as const, label: "Alpha" },
  { value: "b" as const, label: "Beta" },
  { value: "c" as const, label: "Gamma" },
];

function Harness({ activation, onChange }: { activation?: "automatic" | "manual"; onChange?: (v: V) => void }) {
  const [v, setV] = useState<V>("b");
  return (
    <>
      <Tabs
        id="t"
        label="Letters"
        items={ITEMS}
        value={v}
        activation={activation}
        onChange={(x) => {
          setV(x);
          onChange?.(x);
        }}
      />
      <TabPanel id="t" value={v}>
        Panel {v}
      </TabPanel>
    </>
  );
}

const tab = (name: string) => screen.getByRole("tab", { name });

describe("Tabs (N6)", () => {
  it("implements the WAI-ARIA tab roles and relationships", () => {
    render(<Harness />);
    const list = screen.getByRole("tablist", { name: "Letters" });
    expect(list.querySelectorAll('[role="tab"]')).toHaveLength(3);
    const panel = screen.getByRole("tabpanel");
    expect(panel.id).toBe("t-panel");
    expect(panel.getAttribute("aria-labelledby")).toBe(tab("Beta").id);
    expect(screen.getByRole("tabpanel", { name: "Beta" })).toBe(panel);
    for (const name of ["Alpha", "Beta", "Gamma"]) expect(tab(name).getAttribute("aria-controls")).toBe("t-panel");
    expect(tab("Beta").getAttribute("aria-selected")).toBe("true");
    expect(tab("Alpha").getAttribute("aria-selected")).toBe("false");
    // Roving tabindex: only the selected tab is in the tab order.
    expect(tab("Beta").tabIndex).toBe(0);
    expect(tab("Alpha").tabIndex).toBe(-1);
    expect(tab("Gamma").tabIndex).toBe(-1);
  });

  it("moves focus and selection with Left/Right (wrapping), Home and End", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    act(() => tab("Beta").focus());
    fireEvent.keyDown(tab("Beta"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(tab("Gamma"));
    expect(tab("Gamma").getAttribute("aria-selected")).toBe("true");
    expect(tab("Gamma").tabIndex).toBe(0);
    expect(screen.getByRole("tabpanel").textContent).toBe("Panel c");

    fireEvent.keyDown(tab("Gamma"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(tab("Alpha"));
    fireEvent.keyDown(tab("Alpha"), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(tab("Gamma"));
    fireEvent.keyDown(tab("Gamma"), { key: "Home" });
    expect(document.activeElement).toBe(tab("Alpha"));
    fireEvent.keyDown(tab("Alpha"), { key: "End" });
    expect(document.activeElement).toBe(tab("Gamma"));
    expect(onChange.mock.calls.map((c) => c[0])).toEqual(["c", "a", "c", "a", "c"]);

    // Other keys are left alone.
    fireEvent.keyDown(tab("Gamma"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(tab("Gamma"));
  });

  it("manual activation moves focus only; click selects", () => {
    const onChange = vi.fn();
    render(<Harness activation="manual" onChange={onChange} />);
    act(() => tab("Beta").focus());
    fireEvent.keyDown(tab("Beta"), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(tab("Alpha"));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(tab("Alpha"));
    expect(onChange).toHaveBeenCalledWith("a");
    expect(tab("Alpha").getAttribute("aria-selected")).toBe("true");
  });

  it("clicking the selected tab is a no-op", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.click(tab("Beta"));
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("ToggleGroup (N6)", () => {
  it("renders a labelled group of aria-pressed buttons, not tabs", () => {
    const onChange = vi.fn();
    render(<ToggleGroup label="Sort" items={ITEMS} value="a" onChange={onChange} />);
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryAllByRole("tab")).toEqual([]);
    expect(screen.getByRole("group", { name: "Sort" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Alpha" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Beta" }).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Beta" }));
    expect(onChange).toHaveBeenCalledWith("b");
  });
});

/**
 * UI-POLISH-1 section 3.3: a fake layout for jsdom. Every `.pf-tabs` row is `clientWidth` px wide and
 * `scrollWidth` px of content; its children are 200 px wide, laid out left to right and shifted by the
 * row's `scrollLeft`. Installed on the prototypes so it is in place before the mount layout effect runs.
 */
function fakeTabLayout({ clientWidth, scrollWidth }: { clientWidth: number; scrollWidth: number }) {
  const scroll = new WeakMap<Element, number>();
  const isRow = (el: Element) => el.classList.contains("pf-tabs");
  Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return isRow(this) ? scrollWidth : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return isRow(this) ? clientWidth : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollLeft", {
    configurable: true,
    get(this: HTMLElement) {
      return scroll.get(this) ?? 0;
    },
    set(this: HTMLElement, v: number) {
      scroll.set(this, v);
    },
  });
  const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (isRow(this)) return { left: 0, right: clientWidth, top: 0, bottom: 40, width: clientWidth, height: 40, x: 0, y: 0 } as DOMRect;
    const row = this.parentElement!;
    const left = Array.from(row.children).indexOf(this) * 200 - ((row as HTMLElement).scrollLeft ?? 0);
    return { left, right: left + 200, top: 0, bottom: 40, width: 200, height: 40, x: left, y: 0 } as DOMRect;
  });
  return () => {
    rect.mockRestore();
    for (const p of ["scrollWidth", "clientWidth", "scrollLeft"]) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[p];
  };
}

function ToggleHarness() {
  const [v, setV] = useState<V>("b");
  return <ToggleGroup label="Sort" items={ITEMS} value={v} onChange={setV} />;
}

describe("UI-POLISH-1 section 3.3: the selected item is scrolled into view inside the row", () => {
  let restore: (() => void) | null = null;
  afterEach(() => {
    restore?.();
    restore = null;
  });

  it("Tabs: on mount the selected tab past the right edge is revealed; ArrowRight reveals the next one", () => {
    restore = fakeTabLayout({ clientWidth: 300, scrollWidth: 600 });
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    render(<Harness />);
    const list = screen.getByRole("tablist", { name: "Letters" });
    // Beta is 200..400 in a 300 px row: 100 px past the edge + the 8 px margin.
    expect(list.scrollLeft).toBe(108);
    const before = list.scrollLeft;
    act(() => {
      tab("Beta").focus();
    });
    fireEvent.keyDown(tab("Beta"), { key: "ArrowRight" });
    expect(tab("Gamma").getAttribute("aria-selected")).toBe("true");
    expect(list.scrollLeft).toBeGreaterThan(before);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("ToggleGroup: the aria-pressed button is revealed on mount and after a change", () => {
    restore = fakeTabLayout({ clientWidth: 300, scrollWidth: 600 });
    render(<ToggleHarness />);
    const group = screen.getByRole("group", { name: "Sort" });
    expect(group.scrollLeft).toBe(108);
    fireEvent.click(screen.getByRole("button", { name: "Gamma" }));
    expect(screen.getByRole("button", { name: "Gamma" }).getAttribute("aria-pressed")).toBe("true");
    expect(group.scrollLeft).toBeGreaterThan(108);
  });

  it("no overflow: scrollLeft stays 0", () => {
    restore = fakeTabLayout({ clientWidth: 300, scrollWidth: 300 });
    render(
      <>
        <Harness />
        <ToggleHarness />
      </>,
    );
    expect(screen.getByRole("tablist", { name: "Letters" }).scrollLeft).toBe(0);
    expect(screen.getByRole("group", { name: "Sort" }).scrollLeft).toBe(0);
    fireEvent.keyDown(tab("Beta"), { key: "ArrowRight" });
    expect(screen.getByRole("tablist", { name: "Letters" }).scrollLeft).toBe(0);
  });
});
