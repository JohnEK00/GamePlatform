import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "../api/types";
import { Layout } from "../components/Layout";
import { viewer } from "./creatorFixtures";
import { currentLocation, makeClient, renderWith } from "./postRender";

const tree = (
  <Routes>
    <Route element={<Layout />}>
      <Route path="creators" element={<h1>Creators</h1>} />
      <Route path="*" element={<p>page</p>} />
    </Route>
  </Routes>
);

const admin: User = { ...viewer, role: "admin" };

let narrow = true;
const listeners = new Set<() => void>();

beforeEach(() => {
  narrow = true;
  listeners.clear();
  vi.stubGlobal(
    "matchMedia",
    vi.fn((q: string) => ({
      get matches() {
        return q === "(max-width: 860px)" ? narrow : false;
      },
      media: q,
      addEventListener: (_: string, cb: () => void) => listeners.add(cb),
      removeEventListener: (_: string, cb: () => void) => listeners.delete(cb),
    })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  document.documentElement.style.overflow = "";
});

const toggle = () => screen.getByRole("button", { name: "Menu" });
const sheet = () => document.getElementById("pf-menu-sheet");

async function open() {
  toggle().focus();
  await act(async () => fireEvent.click(toggle()));
  return screen.getByRole("dialog", { name: "Menu" });
}

describe("MenuSheet (F034, narrow)", () => {
  it("toggle attributes closed and open; dialog semantics; focus on Close menu", async () => {
    await renderWith(makeClient(viewer), tree, "/", viewer);
    expect(toggle().getAttribute("aria-haspopup")).toBe("dialog");
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(toggle().getAttribute("aria-controls")).toBeNull();
    const dlg = await open();
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(toggle().getAttribute("aria-controls")).toBe("pf-menu-sheet");
    expect(dlg.id).toBe("pf-menu-sheet");
    expect(dlg.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(within(dlg).getByRole("button", { name: "Close menu" }));
    // Rendered after <header>, not inside it.
    expect(dlg.closest("header")).toBeNull();
    expect(dlg.parentElement?.classList.contains("pf-sheet-backdrop")).toBe(true);
  });

  it("content order when signed in", async () => {
    await renderWith(makeClient(viewer), tree, "/", viewer);
    const dlg = await open();
    const search = within(dlg).getByRole("searchbox", { name: "Search" });
    const me = within(dlg).getByRole("link", { name: /Bob\s*@bob/ });
    expect(me.getAttribute("href")).toBe("/me");
    const groups = Array.from(dlg.querySelectorAll(".pf-sheet__group")).map((p) => p.textContent);
    expect(groups).toEqual(["Explore", "Create", "You", "Pixelforge Arcade"]);
    const logout = within(dlg).getByRole("button", { name: "Log out" });
    const order = [search, me, ...Array.from(dlg.querySelectorAll(".pf-sheet__group")), logout];
    for (let i = 1; i < order.length; i++) expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const links = (key: string) =>
      Array.from(dlg.querySelectorAll(`ul[aria-labelledby="pf-sheet-${key}"] a`)).map((a) => [a.textContent, a.getAttribute("href")]);
    expect(links("explore")).toEqual([
      ["Browse", "/browse"],
      ["Creators", "/creators"],
      ["Feed", "/feed"],
    ]);
    expect(links("create")).toEqual([
      ["Studio", "/studio"],
      ["Make a game", "/docs"],
      ["Upload a game", "/upload"],
    ]);
    expect(links("you").map(([t]) => t)).toEqual(["Profile", "My games", "Favorites", "Play history", "Saved posts", "Collections", "Settings"]);
    expect(links("you").find(([t]) => t === "Play history")?.[1]).toBe("/me/history");
    // F055 section 0.10.
    expect(links("you").find(([t]) => t === "Saved posts")?.[1]).toBe("/me/saved");
    expect(links("arcade")).toEqual([
      ["About", "/about"],
      ["Help", "/help"],
    ]);
    expect(within(dlg).getByRole("navigation", { name: "Main" })).toBeTruthy();
    expect(within(dlg).getByRole("navigation", { name: "Account" })).toBeTruthy();
    expect(within(dlg).getByRole("navigation", { name: "Site" })).toBeTruthy();
  });

  it("admin sees Moderation", async () => {
    await renderWith(makeClient(admin), tree, "/", admin);
    const dlg = await open();
    expect(within(dlg).getByRole("link", { name: "Moderation" }).getAttribute("href")).toBe("/admin");
  });

  it("anonymous: no You group, Log in and Sign up with next", async () => {
    await renderWith(makeClient(null), tree, "/creators?sort=new");
    const dlg = await open();
    expect(Array.from(dlg.querySelectorAll(".pf-sheet__group")).map((p) => p.textContent)).toEqual(["Explore", "Create", "Pixelforge Arcade"]);
    const foot = dlg.querySelector(".pf-sheet__foot") as HTMLElement;
    const next = encodeURIComponent("/creators?sort=new");
    expect(within(foot).getByRole("link", { name: "Log in" }).getAttribute("href")).toBe(`/login?next=${next}`);
    expect(within(foot).getByRole("link", { name: "Sign up" }).getAttribute("href")).toBe(`/register?next=${next}`);
    expect(within(dlg).queryByRole("button", { name: "Log out" })).toBeNull();
    expect(within(dlg).queryByRole("link", { name: "Upload a game" })).toBeNull();
  });

  it("Tab wraps from the last control to Close menu, Shift+Tab the other way", async () => {
    await renderWith(makeClient(viewer), tree, "/", viewer);
    const dlg = await open();
    const close = within(dlg).getByRole("button", { name: "Close menu" });
    const logout = within(dlg).getByRole("button", { name: "Log out" });
    logout.focus();
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(document.activeElement!, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(logout);
  });

  it("Escape closes and focuses the toggle", async () => {
    await renderWith(makeClient(viewer), tree, "/", viewer);
    await open();
    await act(async () => fireEvent.keyDown(document.activeElement!, { key: "Escape" }));
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
  });

  it("Close menu closes and focuses the toggle", async () => {
    await renderWith(makeClient(viewer), tree, "/", viewer);
    const dlg = await open();
    await act(async () => fireEvent.click(within(dlg).getByRole("button", { name: "Close menu" })));
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(toggle());
  });

  it("a backdrop mousedown closes; a mousedown inside the sheet does not", async () => {
    await renderWith(makeClient(viewer), tree, "/", viewer);
    const dlg = await open();
    await act(async () => fireEvent.mouseDown(dlg));
    expect(sheet()).not.toBeNull();
    await act(async () => fireEvent.mouseDown(within(dlg).getByRole("heading", { name: "Menu" })));
    expect(sheet()).not.toBeNull();
    await act(async () => fireEvent.mouseDown(document.querySelector(".pf-sheet-backdrop")!));
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(toggle());
  });

  it("clicking Creators navigates and closes", async () => {
    await renderWith(makeClient(viewer), tree, "/", viewer);
    const dlg = await open();
    await act(async () => fireEvent.click(within(dlg).getByRole("link", { name: "Creators" })));
    expect(currentLocation()).toBe("/creators");
    expect(sheet()).toBeNull();
    // F048: useModal hands focus back to the toggle, then the route-focus routine moves it to the new page's h1.
    const h1 = screen.getByRole("heading", { level: 1, name: "Creators" });
    await waitFor(() => expect(document.activeElement).toBe(h1));
    expect(h1.getAttribute("tabindex")).toBe("-1");
    expect(document.getElementById("pf-route-announcer")!.textContent).toBe("");
  });

  it("F048: Escape after opening the sheet on /creators returns focus to the toggle, not the h1", async () => {
    await renderWith(makeClient(viewer), tree, "/creators", viewer);
    await open();
    await act(async () => fireEvent.keyDown(document.activeElement!, { key: "Escape" }));
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(toggle());
  });

  it("searching navigates to /search?q= and closes (F033)", async () => {
    await renderWith(makeClient(viewer), tree, "/", viewer);
    const dlg = await open();
    const input = within(dlg).getByRole("searchbox", { name: "Search" });
    expect(input.id).toBe("pf-search-input");
    expect(document.querySelectorAll("#pf-search-input")).toHaveLength(1);
    fireEvent.change(input, { target: { value: "dodge" } });
    await act(async () => fireEvent.submit(input.closest("form")!));
    expect(currentLocation()).toBe("/search?q=dodge");
    expect(sheet()).toBeNull();
  });

  it("the account row opens /me and closes", async () => {
    await renderWith(makeClient(viewer), tree, "/", viewer);
    await open();
    await act(async () => fireEvent.click(screen.getByRole("link", { name: /Bob\s*@bob/ })));
    expect(currentLocation()).toBe("/me");
    expect(sheet()).toBeNull();
  });

  it("Log out closes the sheet and signs out", async () => {
    await renderWith(makeClient(viewer), tree, "/", viewer);
    const dlg = await open();
    await act(async () => fireEvent.click(within(dlg).getByRole("button", { name: "Log out" })));
    expect(sheet()).toBeNull();
    expect(screen.getByRole("link", { name: "Log in" })).toBeTruthy();
    expect(document.activeElement).toBe(toggle());
  });

  it("turning wide closes it and removes it from the DOM", async () => {
    await renderWith(makeClient(viewer), tree, "/", viewer);
    await open();
    await act(async () => {
      narrow = false;
      listeners.forEach((cb) => cb());
    });
    expect(sheet()).toBeNull();
    expect(screen.queryByRole("button", { name: "Menu" })).toBeNull();
    expect(document.getElementById("pf-mainnav")).not.toBeNull();
    expect(document.documentElement.style.overflow).toBe("");
    // Back to narrow: it stays closed.
    await act(async () => {
      narrow = true;
      listeners.forEach((cb) => cb());
    });
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(sheet()).toBeNull();
  });

  it("locks page scroll while open and restores the previous value", async () => {
    document.documentElement.style.overflow = "clip";
    await renderWith(makeClient(viewer), tree, "/", viewer);
    await open();
    expect(document.documentElement.style.overflow).toBe("hidden");
    await act(async () => fireEvent.keyDown(document.activeElement!, { key: "Escape" }));
    expect(document.documentElement.style.overflow).toBe("clip");
  });

  it("main-nav links in the sheet carry aria-current; You uses accountLinkCurrent", async () => {
    await renderWith(makeClient(viewer), tree, "/settings", viewer);
    const dlg = await open();
    expect(within(dlg).getByRole("link", { name: "Settings" }).getAttribute("aria-current")).toBe("page");
    expect(within(dlg).getByRole("link", { name: "Profile" }).getAttribute("aria-current")).toBeNull();
    expect(within(dlg).getByRole("link", { name: "Browse" }).getAttribute("aria-current")).toBeNull();
  });

  it("narrow header row: anonymous shows Log in before the toggle; no #pf-mainnav", async () => {
    await renderWith(makeClient(null), tree, "/browse");
    const inner = document.querySelector(".pf-header__inner")!;
    const login = within(inner as HTMLElement).getByRole("link", { name: "Log in" });
    expect(login.getAttribute("href")).toBe(`/login?next=${encodeURIComponent("/browse")}`);
    expect(login.nextElementSibling).toBe(toggle());
    expect(document.getElementById("pf-mainnav")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
  });

  it("narrow header row: signed in shows the bell before the toggle and no Log in", async () => {
    await renderWith(makeClient(viewer), tree, "/", viewer);
    const inner = document.querySelector(".pf-header__inner")!;
    const bellWrap = inner.querySelector(":scope > .pf-bell-wrap");
    expect(bellWrap).not.toBeNull();
    expect(bellWrap!.nextElementSibling).toBe(toggle());
    expect(within(inner as HTMLElement).queryByRole("link", { name: "Log in" })).toBeNull();
    expect(document.getElementById("pf-mainnav")).toBeNull();
  });
});
