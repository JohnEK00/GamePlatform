// UI-POLISH-3 section 4.3: ItemMenu measures the room above from under the sticky header. ASCII only.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ItemMenu } from "../components/ItemMenu";

afterEach(() => vi.restoreAllMocks());

function mockLayout(rect: { top: number; bottom: number }) {
  vi.spyOn(window, "innerHeight", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => ({ top: rect.top, bottom: rect.bottom, left: 0, right: 32, width: 32, height: rect.bottom - rect.top, x: 0, y: rect.top, toJSON: () => ({}) }) as DOMRect,
  );
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(250);
}

function open() {
  render(
    <MemoryRouter>
      <ItemMenu kind="post" authorName="Sam" groups={[[{ key: "copy", text: "Copy link", onSelect: () => {} }]]} />
    </MemoryRouter>,
  );
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "More actions for post by Sam" }));
  });
  return screen.getByRole("menu", { name: "Actions for post by Sam" });
}

describe("ItemMenu UI-POLISH-3: placement below the header", () => {
  it("the 64 px header fallback: above 136, below 172, so it opens down", () => {
    mockLayout({ top: 200, bottom: 228 });
    expect(open().classList.contains("pf-itemmenu__menu--up")).toBe(false);
  });

  it("above 266, below 42: it opens up", () => {
    mockLayout({ top: 330, bottom: 358 });
    expect(open().classList.contains("pf-itemmenu__menu--up")).toBe(true);
  });
});
