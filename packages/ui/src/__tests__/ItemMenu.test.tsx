// F056 sections 0.4 and 0.5 (design section 8.1): ItemMenu and the shared menu-button keyboard model. Kept ASCII-only.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ItemMenu, type ItemMenuEntry } from "../components/ItemMenu";
import { menuShape } from "./itemMenuHelpers";

afterEach(() => vi.restoreAllMocks());

const entry = (key: string, over: Partial<ItemMenuEntry> = {}): ItemMenuEntry => ({ key, text: key, onSelect: () => {}, ...over });

const GROUPS: ItemMenuEntry[][] = [[entry("Copy link")], [entry("Mute post")], [entry("Block @sam"), entry("Report post")]];

function renderMenu(groups: ItemMenuEntry[][] = GROUPS, extra: { second?: boolean } = {}) {
  return render(
    <MemoryRouter>
      <p>
        <button type="button">outside</button>
      </p>
      <ItemMenu kind="post" authorName="Sam" groups={groups} buttonId="more-btn-p1" />
      {extra.second ? <ItemMenu kind="comment" authorName="Kai" groups={[[entry("Copy link")], [entry("Report comment")]]} /> : null}
    </MemoryRouter>,
  );
}

const btn = () => screen.getByRole("button", { name: "More actions for post by Sam" });
const menu = () => screen.queryByRole("menu", { name: "Actions for post by Sam" });
const items = () => within(menu()!).getAllByRole("menuitem");
const focused = () => (document.activeElement as HTMLElement).textContent;

describe("ItemMenu: markup (F056 section 0.5)", () => {
  it("the button: aria-haspopup=menu, aria-expanded, aria-controls only while open, the glyph aria-hidden, the id", () => {
    renderMenu();
    const b = btn();
    expect(b.className).toBe("pf-itemmenu__btn");
    expect(b.getAttribute("type")).toBe("button");
    expect(b.id).toBe("more-btn-p1");
    expect(b.getAttribute("aria-haspopup")).toBe("menu");
    expect(b.getAttribute("aria-expanded")).toBe("false");
    expect(b.hasAttribute("aria-controls")).toBe(false);
    const glyph = b.querySelector("span")!;
    expect(glyph.getAttribute("aria-hidden")).toBe("true");
    expect(glyph.textContent).toBe(String.fromCodePoint(0x22ef));
    expect(b.parentElement!.className).toBe("pf-itemmenu");
    // Closed: not in the DOM.
    expect(menu()).toBeNull();
    fireEvent.click(b);
    expect(b.getAttribute("aria-expanded")).toBe("true");
    const m = menu()!;
    expect(b.getAttribute("aria-controls")).toBe(m.id);
    expect(m.id).not.toBe("");
    expect(m.className).toBe("pf-itemmenu__menu");
    expect(m.parentElement).toBe(b.parentElement);
  });

  it("items: button[type=button][role=menuitem][tabindex=-1], no pf-btn/pf-linkbtn and no checked/pressed/expanded state", () => {
    renderMenu([
      [entry("Copy link")],
      [entry("Pin", { id: "pin-btn-c1", className: "pf-comment__tool", ariaLabel: "Pin comment by Sam", busy: true })],
      [entry("Pin to profile", { className: "pf-post__pin", ariaDisabled: true, haspopup: "dialog" })],
    ]);
    fireEvent.click(btn());
    for (const it of items()) {
      expect(it.tagName).toBe("BUTTON");
      expect(it.getAttribute("type")).toBe("button");
      expect(it.getAttribute("tabindex")).toBe("-1");
      for (const a of ["aria-checked", "aria-pressed", "aria-expanded", "aria-controls", "disabled"]) expect(it.hasAttribute(a)).toBe(false);
      expect(it.className).not.toMatch(/pf-btn|pf-linkbtn/);
    }
    const [copy, pin, pinToProfile] = items();
    expect(copy.hasAttribute("aria-label")).toBe(false);
    expect(copy.hasAttribute("aria-busy")).toBe(false);
    expect(pin.id).toBe("pin-btn-c1");
    expect(pin.className).toBe("pf-comment__tool");
    expect(pin.getAttribute("aria-label")).toBe("Pin comment by Sam");
    expect(pin.getAttribute("aria-busy")).toBe("true");
    expect(pinToProfile.getAttribute("aria-disabled")).toBe("true");
    expect(pinToProfile.getAttribute("aria-haspopup")).toBe("dialog");
  });

  it("separators only between non-empty groups; null when every group is empty", () => {
    const r = renderMenu([[entry("Copy link")], [], [entry("Block @sam"), entry("Report post")], []]);
    fireEvent.click(btn());
    expect(menuShape(menu()!)).toEqual(["Copy link", "|", "Block @sam", "Report post"]);
    const hr = menu()!.querySelector("hr")!;
    expect(hr.getAttribute("role")).toBe("separator");
    r.unmount();
    const one = renderMenu([[], [entry("Copy link")], []]);
    fireEvent.click(btn());
    expect(menuShape(menu()!)).toEqual(["Copy link"]);
    one.unmount();
    const { container } = renderMenu([[], []]);
    expect(container.querySelector(".pf-itemmenu")).toBeNull();
    expect(screen.queryByRole("button", { name: /More actions/ })).toBeNull();
  });
});

describe("ItemMenu: keyboard and pointer (F056 section 0.4)", () => {
  it("a click opens and focuses the first item (focusOnPointerOpen); a second click closes", () => {
    renderMenu();
    fireEvent.click(btn());
    expect(focused()).toBe("Copy link");
    fireEvent.click(btn());
    expect(menu()).toBeNull();
  });

  it("Enter, Space and ArrowDown open on the first item; ArrowUp opens on the last", () => {
    renderMenu();
    for (const key of ["Enter", " ", "ArrowDown"]) {
      btn().focus();
      fireEvent.keyDown(btn(), { key });
      expect(menu()).not.toBeNull();
      expect(focused()).toBe("Copy link");
      fireEvent.keyDown(document, { key: "Escape" });
      expect(menu()).toBeNull();
    }
    btn().focus();
    fireEvent.keyDown(btn(), { key: "ArrowUp" });
    expect(focused()).toBe("Report post");
  });

  it("Enter and Space on the button toggle it closed again", () => {
    renderMenu();
    fireEvent.keyDown(btn(), { key: "Enter" });
    expect(menu()).not.toBeNull();
    fireEvent.keyDown(btn(), { key: " " });
    expect(menu()).toBeNull();
  });

  it("ArrowDown/ArrowUp move and wrap; Home and End", () => {
    renderMenu();
    fireEvent.keyDown(btn(), { key: "ArrowDown" });
    const m = menu()!;
    const order = ["Copy link", "Mute post", "Block @sam", "Report post"];
    for (let i = 1; i <= order.length; i++) {
      fireEvent.keyDown(m, { key: "ArrowDown" });
      expect(focused()).toBe(order[i % order.length]);
    }
    // Wrapped back to the first; ArrowUp wraps to the last.
    expect(focused()).toBe("Copy link");
    fireEvent.keyDown(m, { key: "ArrowUp" });
    expect(focused()).toBe("Report post");
    fireEvent.keyDown(m, { key: "Home" });
    expect(focused()).toBe("Copy link");
    fireEvent.keyDown(m, { key: "End" });
    expect(focused()).toBe("Report post");
  });

  it("ArrowDown/ArrowUp on the button while open focus the first/last item", () => {
    renderMenu();
    fireEvent.click(btn());
    btn().focus();
    fireEvent.keyDown(btn(), { key: "ArrowUp" });
    expect(focused()).toBe("Report post");
    btn().focus();
    fireEvent.keyDown(btn(), { key: "ArrowDown" });
    expect(focused()).toBe("Copy link");
  });

  it("Escape closes and focuses the button", () => {
    renderMenu();
    fireEvent.keyDown(btn(), { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(btn());
    expect(btn().getAttribute("aria-expanded")).toBe("false");
  });

  it("Tab in the menu focuses the button and closes, without preventDefault; Tab on the button closes", () => {
    renderMenu();
    fireEvent.keyDown(btn(), { key: "ArrowDown" });
    const notPrevented = fireEvent.keyDown(menu()!, { key: "Tab" });
    expect(notPrevented).toBe(true);
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(btn());
    fireEvent.click(btn());
    fireEvent.keyDown(btn(), { key: "Tab" });
    expect(menu()).toBeNull();
  });

  it("an outside mousedown closes without moving focus", () => {
    renderMenu();
    fireEvent.click(btn());
    const outside = screen.getByRole("button", { name: "outside" });
    outside.focus();
    fireEvent.mouseDown(outside);
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(outside);
    // A mousedown inside (on an item) doesn't close.
    fireEvent.click(btn());
    fireEvent.mouseDown(items()[1]);
    expect(menu()).not.toBeNull();
  });

  it("opening a second ItemMenu closes the first", () => {
    renderMenu(GROUPS, { second: true });
    fireEvent.click(btn());
    expect(menu()).not.toBeNull();
    const other = screen.getByRole("button", { name: "More actions for comment by Kai" });
    // Keyboard opening (no mousedown), so only the one-menu rule can close the first.
    fireEvent.keyDown(other, { key: "ArrowDown" });
    expect(screen.getByRole("menu", { name: "Actions for comment by Kai" })).toBeTruthy();
    expect(menu()).toBeNull();
    expect(btn().getAttribute("aria-expanded")).toBe("false");
    // And back.
    fireEvent.keyDown(btn(), { key: "ArrowDown" });
    expect(menu()).not.toBeNull();
    expect(screen.queryByRole("menu", { name: "Actions for comment by Kai" })).toBeNull();
  });

  it("choosing an item closes the menu, focuses the button, then calls onSelect", () => {
    const seen: { active: Element | null; menuOpen: boolean }[] = [];
    const onSelect = vi.fn(() => seen.push({ active: document.activeElement, menuOpen: !!menu() }));
    renderMenu([[entry("Copy link")], [entry("Report post", { onSelect })]]);
    fireEvent.click(btn());
    fireEvent.click(within(menu()!).getByRole("menuitem", { name: "Report post" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(seen[0].active).toBe(btn());
    expect(seen[0].menuOpen).toBe(false);
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(btn());
  });

  it("the buttonRef prop receives the button", () => {
    const ref = { current: null as HTMLButtonElement | null };
    render(
      <MemoryRouter>
        <ItemMenu kind="reply" authorName="Kai" groups={[[entry("Copy link")]]} buttonRef={ref} />
      </MemoryRouter>,
    );
    expect(ref.current).toBe(screen.getByRole("button", { name: "More actions for reply by Kai" }));
  });
});

describe("ItemMenu: placement (F056 section 0.5, design section 6)", () => {
  function mockLayout(rect: { top: number; bottom: number }, innerHeight: number, menuHeight: number) {
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(innerHeight);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      () => ({ top: rect.top, bottom: rect.bottom, left: 0, right: 32, width: 32, height: rect.bottom - rect.top, x: 0, y: rect.top, toJSON: () => ({}) }) as DOMRect,
    );
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(menuHeight);
  }

  it("near the bottom of the viewport (more room above) the menu opens upward", () => {
    mockLayout({ top: 560, bottom: 588 }, 600, 180);
    renderMenu();
    act(() => {
      fireEvent.click(btn());
    });
    expect(menu()!.className).toBe("pf-itemmenu__menu pf-itemmenu__menu--up");
  });

  it("with room below it opens downward", () => {
    mockLayout({ top: 100, bottom: 128 }, 800, 180);
    renderMenu();
    fireEvent.click(btn());
    expect(menu()!.className).toBe("pf-itemmenu__menu");
  });

  it("no room below but even less above: stays downward", () => {
    mockLayout({ top: 40, bottom: 68 }, 120, 180);
    renderMenu();
    fireEvent.click(btn());
    expect(menu()!.className).toBe("pf-itemmenu__menu");
  });
});
