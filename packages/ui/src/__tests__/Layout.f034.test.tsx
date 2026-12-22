import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { User } from "../api/types";
import { markCollectionsUnsupported } from "../components/collectionsSupport";
import { Layout } from "../components/Layout";
import { WebGameProviders } from "../WebGameApp";
import { viewer } from "./creatorFixtures";
import { currentLocation, LocationProbe, makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const tree = (
  <Routes>
    <Route element={<Layout />}>
      <Route path="settings" element={<h1>Settings</h1>} />
      <Route path="*" element={<p>page</p>} />
    </Route>
  </Routes>
);

const admin: User = { ...viewer, role: "admin" };

const mainNav = () => screen.getByRole("navigation", { name: "Main" });
const navLinks = () => Array.from(mainNav().querySelectorAll("a")).map((a) => [a.textContent, a.getAttribute("href")]);
const menuButton = () => screen.getByRole("button", { name: /Bob/ });
const menu = () => screen.getByRole("menu");
const menuItems = () => within(menu()).getAllByRole("menuitem");
const itemTexts = () => menuItems().map((el) => el.textContent);

async function openMenu() {
  await act(async () => fireEvent.click(menuButton()));
  return menu();
}

describe("Layout header (F034, wide)", () => {
  it("anonymous nav: Browse, Creators, Studio", async () => {
    await renderWith(makeClient(null), tree, "/");
    expect(navLinks()).toEqual([
      ["Browse", "/browse"],
      ["Creators", "/creators"],
      ["Studio", "/studio"],
    ]);
  });

  it("signed-in nav: Browse, Creators, Feed, Studio; nothing removed sneaks back", async () => {
    await renderWith(makeClient(admin), tree, "/", admin);
    expect(navLinks()).toEqual([
      ["Browse", "/browse"],
      ["Creators", "/creators"],
      ["Feed", "/feed"],
      ["Studio", "/studio"],
    ]);
    const texts = navLinks().map(([t]) => t);
    for (const gone of ["Make a game", "My games", "Favorites", "Admin"]) expect(texts).not.toContain(gone);
  });

  it("no href is both in the main nav and in the open user menu", async () => {
    await renderWith(makeClient(admin), tree, "/", admin);
    await openMenu();
    const navHrefs = new Set(navLinks().map(([, h]) => h));
    const menuHrefs = menuItems()
      .map((el) => el.getAttribute("href"))
      .filter(Boolean);
    expect(menuHrefs.length).toBeGreaterThan(0);
    for (const h of menuHrefs) expect(navHrefs.has(h)).toBe(false);
  });

  it("user menu items and order (user, collections unsupported)", async () => {
    const client = makeClient(viewer);
    markCollectionsUnsupported(client);
    await renderWith(client, tree, "/", viewer);
    await openMenu();
    expect(itemTexts()).toEqual(["Profile", "My games", "Favorites", "Play history", "Saved posts", "Settings", "Log out"]);
    const sep = menu().querySelector('[role="separator"]')!;
    expect(sep).not.toBeNull();
    expect(sep.nextElementSibling?.textContent).toBe("Log out");
    expect(menuItems().every((el) => el.getAttribute("tabindex") === "-1")).toBe(true);
  });

  it("user menu items and order (admin with collections)", async () => {
    await renderWith(makeClient(admin), tree, "/", admin);
    await openMenu();
    expect(itemTexts()).toEqual(["Profile", "My games", "Favorites", "Play history", "Saved posts", "Collections", "Settings", "Moderation", "Log out"]);
    expect(menuItems().map((el) => el.getAttribute("href"))).toEqual([
      "/me",
      "/dashboard",
      "/favorites",
      "/me/history",
      "/me/saved",
      "/collections",
      "/settings",
      "/admin",
      null,
    ]);
  });

  it("aria-controls only while open; a mouse click does not move focus into the menu", async () => {
    await renderWith(makeClient(viewer), tree, "/", viewer);
    expect(menuButton().getAttribute("aria-controls")).toBeNull();
    menuButton().focus();
    await openMenu();
    expect(menuButton().getAttribute("aria-expanded")).toBe("true");
    expect(menuButton().getAttribute("aria-controls")).toBe("pf-usermenu");
    expect(menu().id).toBe("pf-usermenu");
    expect(document.activeElement).toBe(menuButton());
  });

  it("keyboard: ArrowDown opens on Profile, wraps, Home/End, Escape returns to the button", async () => {
    await renderWith(makeClient(viewer), tree, "/", viewer);
    const btn = menuButton();
    btn.focus();
    await act(async () => fireEvent.keyDown(btn, { key: "ArrowDown" }));
    expect(document.activeElement?.textContent).toBe("Profile");
    await act(async () => fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" }));
    expect(document.activeElement?.textContent).toBe("My games");
    await act(async () => fireEvent.keyDown(document.activeElement!, { key: "End" }));
    expect(document.activeElement?.textContent).toBe("Log out");
    await act(async () => fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" }));
    expect(document.activeElement?.textContent).toBe("Profile");
    await act(async () => fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" }));
    expect(document.activeElement?.textContent).toBe("Log out");
    await act(async () => fireEvent.keyDown(document.activeElement!, { key: "Home" }));
    expect(document.activeElement?.textContent).toBe("Profile");
    await act(async () => fireEvent.keyDown(document.activeElement!, { key: "Escape" }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(btn);
    expect(btn.getAttribute("aria-expanded")).toBe("false");
  });

  it("keyboard: ArrowUp opens on Log out; Enter and Space open on the first item", async () => {
    await renderWith(makeClient(viewer), tree, "/", viewer);
    const btn = menuButton();
    btn.focus();
    await act(async () => fireEvent.keyDown(btn, { key: "ArrowUp" }));
    expect(document.activeElement?.textContent).toBe("Log out");
    await act(async () => fireEvent.keyDown(document.activeElement!, { key: "Escape" }));
    await act(async () => fireEvent.keyDown(btn, { key: "Enter" }));
    expect(document.activeElement?.textContent).toBe("Profile");
    await act(async () => fireEvent.keyDown(document.activeElement!, { key: "Escape" }));
    await act(async () => fireEvent.keyDown(btn, { key: " " }));
    expect(document.activeElement?.textContent).toBe("Profile");
  });

  it("keyboard: Tab closes the menu without preventDefault", async () => {
    await renderWith(makeClient(viewer), tree, "/", viewer);
    const btn = menuButton();
    btn.focus();
    await act(async () => fireEvent.keyDown(btn, { key: "ArrowDown" }));
    let notCancelled = true;
    await act(async () => {
      notCancelled = fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    });
    expect(notCancelled).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("choosing an item navigates and closes; Log out moves focus to #pf-main", async () => {
    await renderWith(makeClient(viewer), tree, "/", viewer);
    await openMenu();
    await act(async () => fireEvent.click(within(menu()).getByRole("menuitem", { name: "Settings" })));
    expect(currentLocation()).toBe("/settings");
    expect(screen.queryByRole("menu")).toBeNull();
    // F048: the menu unmounts and focus lands on the new page's h1.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Settings" })));
    await openMenu();
    await act(async () => fireEvent.click(within(menu()).getByRole("menuitem", { name: "Log out" })));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("link", { name: "Log in" })).toBeTruthy();
    expect(document.activeElement).toBe(document.getElementById("pf-main"));
  });

  it("a mousedown outside closes without moving focus", async () => {
    await renderWith(makeClient(viewer), tree, "/", viewer);
    menuButton().focus();
    await openMenu();
    await act(async () => fireEvent.mouseDown(document.body));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(menuButton());
  });

  it("aria-current: Settings on /settings, Profile on /u/{me}, nav Browse on /browse?sort=top", async () => {
    const { unmount } = await renderWith(makeClient(viewer), tree, "/settings", viewer);
    await openMenu();
    expect(within(menu()).getByRole("menuitem", { name: "Settings" }).getAttribute("aria-current")).toBe("page");
    expect(within(menu()).getByRole("menuitem", { name: "Profile" }).getAttribute("aria-current")).toBeNull();
    unmount();
    const r2 = await renderWith(makeClient(viewer), tree, "/u/bob", viewer);
    await openMenu();
    expect(within(menu()).getByRole("menuitem", { name: "Profile" }).getAttribute("aria-current")).toBe("page");
    expect(within(menu()).getByRole("menuitem", { name: "Settings" }).getAttribute("aria-current")).toBeNull();
    r2.unmount();
    await renderWith(makeClient(viewer), tree, "/browse?sort=top", viewer);
    const browse = within(mainNav()).getByRole("link", { name: "Browse" });
    expect(browse.getAttribute("aria-current")).toBe("page");
    expect(within(mainNav()).getByRole("link", { name: "Studio" }).getAttribute("aria-current")).toBeNull();
  });

  it("no menu toggle and no menu sheet when wide", async () => {
    await renderWith(makeClient(viewer), tree, "/", viewer);
    expect(screen.queryByRole("button", { name: "Menu" })).toBeNull();
    expect(document.getElementById("pf-menu-sheet")).toBeNull();
    expect(document.querySelector(".pf-header__toggle")).toBeNull();
    expect(document.getElementById("pf-mainnav")).not.toBeNull();
  });
});

describe("Layout footer (F034)", () => {
  const footer = () => screen.getByRole("navigation", { name: "Footer" });

  it("three labelled columns with links in order", async () => {
    await renderWith(makeClient(null), tree, "/");
    const cols = Array.from(footer().querySelectorAll(".pf-footer__col"));
    expect(cols.map((c) => c.querySelector(".pf-footer__heading")!.textContent)).toEqual(["Play", "Create", "Arcade"]);
    expect(cols.map((c) => c.querySelector(".pf-footer__heading")!.tagName)).toEqual(["P", "P", "P"]);
    for (const c of cols) {
      const heading = c.querySelector(".pf-footer__heading")!;
      expect(c.querySelector("ul")!.getAttribute("aria-labelledby")).toBe(heading.id);
    }
    expect(Array.from(footer().querySelectorAll("a")).map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Browse", "/browse"],
      ["Creators", "/creators"],
      ["Tags", "/search?type=tags"],
      ["Studio", "/studio"],
      ["Docs", "/docs"],
      ["Upload", "/upload"],
      ["About", "/about"],
      ["Help", "/help"],
      ["Report a problem", "/help?topic=reporting"],
    ]);
  });

  it("F033: footer Tags is a plain link, never current (not even on /search?type=tags)", async () => {
    await renderWith(makeClient(null), tree, "/search?type=tags");
    const tags = within(footer()).getByRole("link", { name: "Tags" });
    expect(tags.getAttribute("href")).toBe("/search?type=tags");
    expect(tags.getAttribute("aria-current")).toBeNull();
  });

  it("on /help: Help is current, Report a problem is not", async () => {
    await renderWith(makeClient(null), tree, "/help?topic=reporting");
    expect(within(footer()).getByRole("link", { name: "Help" }).getAttribute("aria-current")).toBe("page");
    expect(within(footer()).getByRole("link", { name: "Report a problem" }).getAttribute("aria-current")).toBeNull();
    expect(within(footer()).getByRole("link", { name: "About" }).getAttribute("aria-current")).toBeNull();
  });

  it("brand line with and without platform.name", async () => {
    const client = makeClient(null);
    render(
      <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser", platform: { name: "Desktop" } }} client={client}>
        <MemoryRouter initialEntries={["/"]}>
          {tree}
          <LocationProbe />
        </MemoryRouter>
      </WebGameProviders>,
    );
    await act(async () => {});
    const brand = document.querySelector(".pf-footer__brand")!;
    expect(brand.querySelector("p")!.textContent).toBe("Pixelforge Arcade · Desktop");
    expect(within(brand as HTMLElement).getByText("Forge games, play games.")).toBeTruthy();
  });

  it("brand line without platform.name", async () => {
    await renderWith(makeClient(null), tree, "/");
    expect(document.querySelector(".pf-footer__brand p")!.textContent).toBe("Pixelforge Arcade");
  });
});
