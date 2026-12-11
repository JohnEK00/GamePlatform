// Review 13 L4: choosing the user-menu item for the current page still closes the menu (F034 spec section 0.3.3).
import { act, fireEvent, screen, within } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Layout } from "../components/Layout";
import { viewer } from "./creatorFixtures";
import { currentLocation, makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const tree = (
  <Routes>
    <Route element={<Layout />}>
      <Route path="*" element={<p>page</p>} />
    </Route>
  </Routes>
);

async function openMenu(path: string) {
  await renderWith(makeClient(viewer), tree, path, viewer);
  const btn = screen.getByRole("button", { name: /Bob/ });
  btn.focus();
  await act(async () => fireEvent.keyDown(btn, { key: "Enter" }));
  return btn;
}

describe("user menu: choosing an item (review 13 L4)", () => {
  it("the item for the current page closes the menu and returns focus to the button", async () => {
    const btn = await openMenu("/settings");
    const item = within(screen.getByRole("menu")).getByRole("menuitem", { name: "Settings" });
    expect(item.getAttribute("aria-current")).toBe("page");
    expect(document.activeElement).toBe(within(screen.getByRole("menu")).getAllByRole("menuitem")[0]);
    await act(async () => {
      item.focus();
      fireEvent.click(item);
    });
    expect(currentLocation()).toBe("/settings");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(btn);
  });

  it("the same holds on another account page (Favorites on /favorites)", async () => {
    const btn = await openMenu("/favorites");
    const item = within(screen.getByRole("menu")).getByRole("menuitem", { name: "Favorites" });
    expect(item.getAttribute("aria-current")).toBe("page");
    await act(async () => fireEvent.click(item));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(btn);
  });

  it("an item for another page navigates and closes the menu", async () => {
    await openMenu("/settings");
    const item = within(screen.getByRole("menu")).getByRole("menuitem", { name: "Favorites" });
    expect(item.getAttribute("aria-current")).toBeNull();
    await act(async () => fireEvent.click(item));
    expect(currentLocation()).toBe("/favorites");
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
