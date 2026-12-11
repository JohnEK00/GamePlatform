// F043 section 0.6: Continue playing on the home page. Kept ASCII-only.
import { screen } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GameSummary, ListGamesQuery, Page } from "../api/types";
import { HomePage } from "../pages/HomePage";
import { game } from "./collectionFixtures";
import { historyItem } from "./historyFixtures";
import { miaUser } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const pageOf = <T,>(items: T[], total = items.length): Page<T> => ({ items, total, page: 1, perPage: 24 });
const games = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => game(`${prefix}${i}`, `${prefix} game ${i}`, { playsWeek: 3 }));

async function setup(opts: { signedIn?: boolean; empty?: boolean } = {}) {
  const me = opts.signedIn ? miaUser : null;
  const client = makeClient(me);
  vi.spyOn(client, "listGames").mockImplementation(async (q: ListGamesQuery = {}): Promise<Page<GameSummary>> => {
    if (opts.empty) return pageOf([], 0);
    return pageOf(games(String(q.sort), 4), 40);
  });
  vi.spyOn(client, "getCreatorSpotlight").mockRejectedValue(new Error("no"));
  vi.spyOn(client, "listCollections").mockResolvedValue(pageOf([]));
  vi.spyOn(client, "listTags").mockResolvedValue([]);
  const list = vi.spyOn(client, "listPlayHistory").mockResolvedValue({ items: [historyItem("h1", "Kiln Clash")], total: 1, page: 1, perPage: 4 });
  await renderWith(
    client,
    <Routes>
      <Route path="/" element={<HomePage />} />
    </Routes>,
    "/",
    me,
  );
  return { client, list };
}

describe("HomePage F043", () => {
  it("the shelf is the first section after the hero, before Featured", async () => {
    await setup({ signedIn: true });
    await screen.findByRole("heading", { level: 2, name: "Continue playing" });
    const home = document.querySelector(".pf-home")!;
    const sections = Array.from(home.children).filter((e) => e.tagName === "SECTION");
    expect(sections[0].classList.contains("pf-hero")).toBe(true);
    expect(sections[1].classList.contains("pf-home-continue")).toBe(true);
    expect(sections[2].classList.contains("pf-featured")).toBe(true);
    const h2s = Array.from(home.querySelectorAll("h2")).map((h) => h.textContent);
    expect(h2s.slice(0, 2)).toEqual(["Continue playing", "Featured"]);
  });

  it("signed out: no shelf and no request", async () => {
    const { list } = await setup();
    await screen.findByRole("heading", { level: 2, name: "Featured" });
    expect(list).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "Continue playing" })).toBeNull();
  });

  it("absent in the empty-platform state", async () => {
    await setup({ signedIn: true, empty: true });
    await screen.findByRole("heading", { name: "No games yet" });
    expect(screen.queryByRole("heading", { name: "Continue playing" })).toBeNull();
    expect(document.querySelector(".pf-home-continue")).toBeNull();
  });
});
