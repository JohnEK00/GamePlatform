// F047 section 0.13: the home Featured block reads GET /api/home/featured (Staff pick badges, the 404 fallback).
// Kept ASCII-only.
import { screen } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { GameSummary, HomeFeatured, HomeFeaturedItem, ListGamesQuery, Page } from "../api/types";
import { HomePage } from "../pages/HomePage";
import { game } from "./collectionFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
});

const pageOf = <T,>(items: T[], total = items.length): Page<T> => ({ items, total, page: 1, perPage: 24 });
const item = (id: string, source: "pick" | "topRated"): HomeFeaturedItem => ({ game: game(id, `Game ${id}`), source });

async function setup(featured: () => Promise<HomeFeatured>, top: () => Promise<Page<GameSummary>> = async () => pageOf([])) {
  const client = makeClient(null);
  const listGames = vi.spyOn(client, "listGames").mockImplementation(async (q: ListGamesQuery = {}) => {
    if (q.sort === "top") return top();
    return pageOf([game("n1", "New one")], 10);
  });
  const homeFeatured = vi.spyOn(client, "homeFeatured").mockImplementation(featured);
  vi.spyOn(client, "getCreatorSpotlight").mockRejectedValue(new Error("no"));
  vi.spyOn(client, "listCollections").mockResolvedValue(pageOf([]));
  vi.spyOn(client, "listTags").mockResolvedValue([]);
  await renderWith(
    client,
    <Routes>
      <Route path="/" element={<HomePage />} />
    </Routes>,
    "/",
    null,
  );
  return { client, listGames, homeFeatured };
}

const block = () => document.querySelector<HTMLElement>("section.pf-featured");
const hero = () => block()!.querySelector<HTMLElement>(".pf-featured__hero")!;
const sides = () => Array.from(block()!.querySelectorAll<HTMLElement>(".pf-featured__item"));
const topCalls = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.filter(([q]) => (q as ListGamesQuery)?.sort === "top");

describe("HomePage F047: Featured", () => {
  it("homeFeatured drives the block; a pick hero reads Staff pick; side picks get the badge, top-rated ones none", async () => {
    const { listGames, homeFeatured } = await setup(async () => ({
      items: [item("a", "pick"), item("b", "pick"), item("c", "topRated"), item("d", "topRated")],
    }));
    expect(homeFeatured).toHaveBeenCalledTimes(1);
    expect(topCalls(listGames)).toHaveLength(0);
    expect(screen.getByRole("heading", { level: 2, name: "Featured" })).toBeTruthy();
    expect(hero().getAttribute("href")).toBe("/games/a");
    const heroBadge = hero().querySelector("span.pf-badge")!;
    expect(heroBadge.textContent).toBe("Staff pick");
    expect(sides().map((s) => s.getAttribute("href"))).toEqual(["/games/b", "/games/c", "/games/d"]);
    const sideBadge = sides()[0].querySelector("span")!;
    expect(sideBadge.className).toBe("pf-badge pf-badge--pick pf-featured__badge");
    expect(sideBadge.textContent).toBe("Staff pick");
    // Above the title.
    expect(sideBadge.nextElementSibling!.tagName).toBe("STRONG");
    expect(sides()[1].querySelector(".pf-badge")).toBeNull();
    expect(sides()[2].querySelector(".pf-badge")).toBeNull();
    // Never interactive.
    expect(block()!.querySelectorAll(".pf-badge button, button.pf-badge, a.pf-badge")).toHaveLength(0);
  });

  it("a top-rated hero reads #1 top rated", async () => {
    await setup(async () => ({ items: [item("a", "topRated"), item("b", "topRated")] }));
    expect(hero().querySelector(".pf-badge")!.textContent).toBe("#1 top rated");
    expect(hero().querySelector(".pf-badge--pick")).toBeNull();
    expect(sides()).toHaveLength(1);
  });

  it("invalid items are dropped", async () => {
    await setup(async () => ({
      items: [
        { game: { id: 3, title: "Bad" }, source: "pick" },
        { game: game("x", "X"), source: "other" },
        item("ok", "pick"),
      ] as unknown as HomeFeaturedItem[],
    }));
    expect(hero().getAttribute("href")).toBe("/games/ok");
    expect(sides()).toHaveLength(0);
  });

  it("empty or all-invalid hides the block", async () => {
    await setup(async () => ({ items: [] }));
    expect(screen.queryByRole("heading", { name: "Featured" })).toBeNull();
  });

  it("all-invalid hides the block", async () => {
    await setup(async () => ({ items: "nope" }) as unknown as HomeFeatured);
    expect(screen.queryByRole("heading", { name: "Featured" })).toBeNull();
  });

  it("a 404 (an older server) falls back to listGames({ sort: top, perPage: 4 }), every item top-rated", async () => {
    const { listGames } = await setup(
      async () => {
        throw new ApiError("not_found", "nope", 404);
      },
      async () => pageOf([game("t1", "Top 1"), game("t2", "Top 2")]),
    );
    expect(topCalls(listGames)).toEqual([[{ sort: "top", perPage: 4 }]]);
    expect(hero().getAttribute("href")).toBe("/games/t1");
    expect(hero().querySelector(".pf-badge")!.textContent).toBe("#1 top rated");
    expect(sides()[0].querySelector(".pf-badge")).toBeNull();
  });

  it("other errors hide the block (no fallback)", async () => {
    const { listGames } = await setup(async () => {
      throw new ApiError("internal", "boom", 500);
    });
    expect(screen.queryByRole("heading", { name: "Featured" })).toBeNull();
    expect(topCalls(listGames)).toHaveLength(0);
    // The rest of the page still renders.
    expect(screen.getByRole("heading", { name: "New releases" })).toBeTruthy();
  });
});
