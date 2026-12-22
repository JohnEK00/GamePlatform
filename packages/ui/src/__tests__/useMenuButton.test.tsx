// F056 section 0.4: the shared menu-button hook. UserMenu keeps its F034 behaviour; one menu is open at a time.
// Kept ASCII-only.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ItemMenu } from "../components/ItemMenu";
import { Layout } from "../components/Layout";
import { useMenuButton } from "../components/useMenuButton";
import { viewer } from "./creatorFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const page = (
  <article>
    <p>A post</p>
    <ItemMenu kind="post" authorName="Sam" groups={[[{ key: "copy", text: "Copy link", onSelect: () => {} }]]} />
  </article>
);

const tree = (
  <Routes>
    <Route element={<Layout />}>
      <Route path="*" element={page} />
    </Route>
  </Routes>
);

const userButton = () => screen.getByRole("button", { name: /Bob/ });
const userMenu = () => document.getElementById("pf-usermenu");
const itemButton = () => screen.getByRole("button", { name: "More actions for post by Sam" });
const itemMenu = () => screen.queryByRole("menu", { name: "Actions for post by Sam" });

describe("useMenuButton with UserMenu (F056 section 0.4)", () => {
  it("UserMenu still doesn't move focus on a click (focusOnPointerOpen defaults to false); its id stays pf-usermenu", async () => {
    await renderWith(makeClient(viewer), tree, "/", viewer);
    const b = userButton();
    b.focus();
    await act(async () => fireEvent.click(b));
    expect(userMenu()).not.toBeNull();
    expect(userMenu()!.getAttribute("role")).toBe("menu");
    expect(b.getAttribute("aria-controls")).toBe("pf-usermenu");
    expect(document.activeElement).toBe(b);
  });

  it("opening an item menu closes an open user menu, and the other way round", async () => {
    await renderWith(makeClient(viewer), tree, "/", viewer);
    await act(async () => fireEvent.click(userButton()));
    expect(userMenu()).not.toBeNull();
    // Keyboard opening: no mousedown, so only the one-open-menu rule closes the user menu.
    await act(async () => fireEvent.keyDown(itemButton(), { key: "ArrowDown" }));
    expect(itemMenu()).not.toBeNull();
    expect(userMenu()).toBeNull();
    expect(userButton().getAttribute("aria-expanded")).toBe("false");
    await act(async () => fireEvent.keyDown(userButton(), { key: "ArrowDown" }));
    expect(userMenu()).not.toBeNull();
    expect(itemMenu()).toBeNull();
  });
});

describe("useMenuButton alone", () => {
  function Probe({ id }: { id?: string }) {
    const m = useMenuButton({ menuId: id });
    const navigate = useNavigate();
    return (
      <>
        <button type="button" onClick={() => navigate("/elsewhere")}>
          Navigate
        </button>
        <div ref={m.rootRef}>
          <button ref={m.buttonRef} type="button" {...m.buttonProps}>
            Open
          </button>
          {m.open && (
            <div ref={m.menuRef} {...m.menuProps}>
              <button type="button" role="menuitem" tabIndex={-1} onClick={() => m.choose(() => navigate("/other"))}>
                Go
              </button>
              <button type="button" role="menuitem" tabIndex={-1} onClick={m.close}>
                Close
              </button>
            </div>
          )}
        </div>
      </>
    );
  }

  it("a generated menu id by default; a route change closes the menu; close() doesn't move focus", () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route path="*" element={<Probe />} />
        </Routes>
      </MemoryRouter>,
    );
    const b = screen.getByRole("button", { name: "Open" });
    fireEvent.click(b);
    const menu = screen.getByRole("menu");
    expect(menu.id).not.toBe("");
    expect(b.getAttribute("aria-controls")).toBe(menu.id);
    // Not focusOnPointerOpen: focus stays where it was.
    expect(document.activeElement).not.toBe(screen.getByRole("menuitem", { name: "Go" }));
    const close = screen.getByRole("menuitem", { name: "Close" });
    close.focus();
    fireEvent.click(close);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(b);
    // choose(): closed and the button focused before the action (here a navigation) runs.
    fireEvent.click(screen.getByRole("menuitem", { name: "Go" }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(b);
    // A route change (from outside the menu, no mousedown) closes an open menu.
    fireEvent.click(b);
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Navigate" }));
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
