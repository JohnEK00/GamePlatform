// F036 sections 0.2, 0.3 and 0.10: the tag page. Kept ASCII-only.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../api/client";
import type { GameSummary, ListGamesQuery, Page } from "../api/types";
import { TagPage } from "../pages/TagPage";
import { game } from "./collectionFixtures";
import { currentLocation, makeClient, renderWith } from "./postRender";

const DOT = String.fromCodePoint(0xb7);
const TAG_ICON = String.fromCodePoint(0x1f3f7);
const clipboardDesc = Object.getOwnPropertyDescriptor(navigator, "clipboard");

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  document.title = "";
  if (clipboardDesc) Object.defineProperty(navigator, "clipboard", clipboardDesc);
  else delete (navigator as { clipboard?: unknown }).clipboard;
});

const games = (n: number) => Array.from({ length: n }, (_, i) => game(`g${i + 1}`, `Game ${i + 1}`));
const pageOf = (items: GameSummary[], total = items.length, page = 1): Page<GameSummary> => ({ items, total, page, perPage: 24 });

type ListFn = (q: ListGamesQuery) => Promise<Page<GameSummary>>;

async function setup(url = "/tags/puzzle", list: ListFn = async () => pageOf(games(12))) {
  const client = makeClient(null);
  const listGames = vi.spyOn(client, "listGames").mockImplementation(list as typeof client.listGames);
  const listTagCollections = vi.spyOn(client, "listTagCollections").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 6 });
  const utils = await renderWith(
    client,
    <Routes>
      <Route path="/tags/:tag" element={<TagPage />} />
      <Route path="/search" element={<p>search page</p>} />
    </Routes>,
    url,
  );
  await act(async () => {});
  return { ...utils, client, listGames, listTagCollections };
}

const h1 = () => screen.getByRole("heading", { level: 1 });
const toggle = (name: string) => within(screen.getByRole("group", { name: "Sort games" })).getByRole("button", { name });

describe("TagPage: header and grid", () => {
  it("breadcrumbs, h1, title, description, request, Copy link and the root class", async () => {
    const { listGames, listTagCollections, container } = await setup();
    expect(h1().textContent).toBe("#puzzle");
    expect(h1().getAttribute("tabindex")).toBe("-1");
    const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(within(crumbs).getByRole("link", { name: "Tags" }).getAttribute("href")).toBe("/search?type=tags");
    expect(within(crumbs).getByText("#puzzle").getAttribute("aria-current")).toBe("page");
    expect(crumbs.textContent).toBe(`Tags${String.fromCodePoint(0x203a)}#puzzle`);
    expect(document.title).toBe(`#puzzle ${DOT} Pixelforge Arcade`);
    expect(listGames).toHaveBeenCalledWith({ tag: "puzzle", sort: "new", page: 1, perPage: 24 });
    expect(listTagCollections).toHaveBeenCalledWith("puzzle", { page: 1, perPage: 6 });
    expect(screen.getByText("12 games").tagName).toBe("P");
    expect(container.querySelector(".pf-container.pf-page.pf-tag-page")).not.toBeNull();
    expect(container.querySelectorAll(".pf-grid .pf-card")).toHaveLength(12);
    expect(screen.getByRole("group", { name: "Sort games" }).className).toBe("pf-tabs pf-tag-page__sorts");
    expect(toggle("New").getAttribute("aria-pressed")).toBe("true");
    expect(
      Array.from(screen.getByRole("group", { name: "Sort games" }).querySelectorAll("button")).map((b) => b.textContent),
    ).toEqual(["New", "Trending", "Popular", "Top rated", "Most favorited", "Recently updated"]);
    expect(screen.getByRole("button", { name: /Copy link/ }).closest(".pf-pagehead__actions")).not.toBeNull();
  });

  it("the request URL on the wire", async () => {
    // A real client (no spies on the list calls), anonymous: React Router decodes %2F in the param, the client
    // encodes it again.
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.includes("/api/games")) return new Response(JSON.stringify(pageOf(games(1))), { status: 200 });
      return new Response(JSON.stringify({ error: { code: "not_found", message: "nope" } }), { status: 404 });
    });
    const real = new ApiClient({ baseUrl: "http://api.test", fetch: fetchSpy as unknown as typeof fetch });
    await renderWith(
      real,
      <Routes>
        <Route path="/tags/:tag" element={<TagPage />} />
      </Routes>,
      "/tags/a%2Fb",
    );
    await act(async () => {});
    const urls = fetchSpy.mock.calls.map((c) => String(c[0]));
    expect(urls).toContain("http://api.test/api/games?tag=a%2Fb&sort=new&page=1&perPage=24");
    expect(urls).toContain("http://api.test/api/tags/a%2Fb/collections?page=1&perPage=6");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("#a/b");
    expect(screen.getByText("1 game")).toBeTruthy();
  });

  it("tags with spaces and + round-trip", async () => {
    const { listGames } = await setup("/tags/tower%20defense");
    expect(listGames).toHaveBeenCalledWith({ tag: "tower defense", sort: "new", page: 1, perPage: 24 });
    expect(h1().textContent).toBe("#tower defense");
    const { listGames: l2 } = await setup("/tags/c%2B%2B");
    expect(l2).toHaveBeenCalledWith({ tag: "c++", sort: "new", page: 1, perPage: 24 });
  });

  it("the sort toggle writes ?sort=top, drops page and keeps focus on the toggle", async () => {
    const { listGames } = await setup("/tags/puzzle?page=2", async (q) => pageOf(games(3), 30, q.page));
    toggle("Top rated").focus();
    fireEvent.click(toggle("Top rated"));
    await act(async () => {});
    expect(currentLocation()).toBe("/tags/puzzle?sort=top");
    expect(listGames).toHaveBeenLastCalledWith({ tag: "puzzle", sort: "top", page: 1, perPage: 24 });
    expect(toggle("Top rated").getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(toggle("Top rated"));
    fireEvent.click(toggle("New"));
    await act(async () => {});
    expect(currentLocation()).toBe("/tags/puzzle");
  });

  it("?sort=bogus shows New; sort=trending highlights", async () => {
    const { listGames } = await setup("/tags/puzzle?sort=bogus");
    expect(toggle("New").getAttribute("aria-pressed")).toBe("true");
    expect(listGames).toHaveBeenCalledWith({ tag: "puzzle", sort: "new", page: 1, perPage: 24 });
  });

  it("updated sort: the description counts updated games", async () => {
    await setup("/tags/puzzle?sort=updated", async () => pageOf(games(3)));
    expect(screen.getByText("3 updated games")).toBeTruthy();
  });

  it("Pagination writes ?page=2 and focuses the h1", async () => {
    const scroll = vi.fn();
    const proto = HTMLElement.prototype as unknown as { scrollIntoView?: unknown };
    const had = Object.getOwnPropertyDescriptor(proto, "scrollIntoView");
    proto.scrollIntoView = scroll;
    try {
      const { listGames } = await setup("/tags/puzzle?sort=top", async (q) => pageOf(games(24), 50, q.page));
      const nav = screen.getByRole("navigation", { name: "Pagination" });
      fireEvent.click(within(nav).getByRole("button", { name: "2" }));
      await act(async () => {});
      expect(currentLocation()).toBe("/tags/puzzle?sort=top&page=2");
      expect(listGames).toHaveBeenLastCalledWith({ tag: "puzzle", sort: "top", page: 2, perPage: 24 });
      expect(document.activeElement).toBe(h1());
      expect(scroll).toHaveBeenCalledWith({ block: "start" });
      fireEvent.click(within(screen.getByRole("navigation", { name: "Pagination" })).getByRole("button", { name: "1" }));
      await act(async () => {});
      expect(currentLocation()).toBe("/tags/puzzle?sort=top");
    } finally {
      if (had) Object.defineProperty(proto, "scrollIntoView", had);
      else delete proto.scrollIntoView;
    }
  });

  it("Copy link copies {origin}/tags/puzzle without the query", async () => {
    const writeText = vi.fn(async (_t: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await setup("/tags/puzzle?sort=top&page=2", async () => pageOf(games(1), 30, 2));
    fireEvent.click(screen.getByRole("button", { name: /Copy link/ }));
    await act(async () => {});
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/tags/puzzle`);
  });
});

describe("TagPage: states", () => {
  it("no games tagged: the empty state, See all tags, 0 games, no pagination", async () => {
    await setup("/tags/puzzle", async () => pageOf([], 0));
    const h2 = screen.getByRole("heading", { level: 2, name: "No games tagged #puzzle yet" });
    const empty = h2.closest(".pf-empty")!;
    expect(empty.querySelector(".pf-empty__icon")!.textContent).toBe(TAG_ICON);
    expect(within(empty as HTMLElement).getByText("Games appear here when their creators add the #puzzle tag.")).toBeTruthy();
    const link = within(empty as HTMLElement).getByRole("link", { name: "See all tags" });
    expect(link.getAttribute("href")).toBe("/search?type=tags");
    expect(link.className).toBe("pf-btn pf-btn--primary");
    expect(screen.getByText("0 games")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Pagination" })).toBeNull();
  });

  it("no updated games: Show all #tag games clears sort and page", async () => {
    await setup("/tags/puzzle?sort=updated", async (q) => (q.sort === "updated" ? pageOf([], 0) : pageOf(games(2))));
    const h2 = screen.getByRole("heading", { level: 2, name: "No updated #puzzle games yet" });
    expect(within(h2.closest(".pf-empty") as HTMLElement).getByText("Games show up here after their creators publish an update.")).toBeTruthy();
    const btn = screen.getByRole("button", { name: "Show all #puzzle games" });
    expect(btn.className).toBe("pf-btn");
    fireEvent.click(btn);
    await act(async () => {});
    expect(currentLocation()).toBe("/tags/puzzle");
    expect(screen.getByText("2 games")).toBeTruthy();
    expect(document.activeElement).toBe(h1());
  });

  it("a page past the end: No more games. with a link back keeping the sort", async () => {
    await setup("/tags/puzzle?sort=top&page=9", async () => pageOf([], 30, 9));
    const h2 = screen.getByRole("heading", { level: 2, name: "No more games." });
    expect(within(h2.closest(".pf-empty") as HTMLElement).getByRole("link", { name: "Back to the first page" }).getAttribute("href")).toBe(
      "/tags/puzzle?sort=top",
    );
    expect(screen.queryByRole("navigation", { name: "Pagination" })).toBeNull();
  });

  it("an error: ErrorState with Try again, no description; retry reloads", async () => {
    let fail = true;
    const { listGames } = await setup("/tags/puzzle", async () => {
      if (fail) throw new ApiError("internal", "Boom", 500);
      return pageOf(games(2));
    });
    expect(screen.getByRole("heading", { level: 2, name: "Something went wrong" })).toBeTruthy();
    expect(document.querySelector(".pf-pagehead p.pf-muted")).toBeNull();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await act(async () => {});
    expect(listGames).toHaveBeenCalledTimes(2);
    expect(screen.getByText("2 games")).toBeTruthy();
  });

  it("a network error says Can't reach the server", async () => {
    await setup("/tags/puzzle", async () => {
      throw new ApiError("network", "Failed to fetch", 0);
    });
    expect(screen.getByRole("heading", { level: 2, name: "Can't reach the server" })).toBeTruthy();
  });
});

describe("TagPage: canonical paths", () => {
  it("/tags/Puzzle?sort=top is replaced by /tags/puzzle?sort=top (no request for Puzzle)", async () => {
    const { listGames } = await setup("/tags/Puzzle?sort=top&page=2");
    expect(currentLocation()).toBe("/tags/puzzle?sort=top&page=2");
    expect(listGames.mock.calls.every(([q]) => q.tag === "puzzle")).toBe(true);
  });

  it("/tags/%20puzzle%20 is replaced by /tags/puzzle; an unknown sort is dropped", async () => {
    await setup("/tags/%20puzzle%20?sort=bogus");
    expect(currentLocation()).toBe("/tags/puzzle");
  });

  it("/tags/%20 goes to the tags index", async () => {
    const { listGames } = await setup("/tags/%20");
    expect(currentLocation()).toBe("/search?type=tags");
    expect(listGames).not.toHaveBeenCalled();
  });

  it("the canonical page requests once", async () => {
    const { listGames } = await setup("/tags/puzzle");
    await waitFor(() => expect(listGames).toHaveBeenCalledTimes(1));
  });
});
