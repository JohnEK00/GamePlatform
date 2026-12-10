// F034 § 0.8 / 0.9 / 0.12: migrated pages keep their content and gain breadcrumbs, shared states and help links.
import { screen, within } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Game, GameStats, UserProfileResponse } from "../api/types";
import { EditGamePage } from "../pages/EditGamePage";
import { FavoritesPage } from "../pages/FavoritesPage";
import { FollowListPage } from "../pages/FollowListPage";
import { GamePage } from "../pages/GamePage";
import { GameStatsPage } from "../pages/GameStatsPage";
import { UploadPage } from "../pages/UploadPage";
import { viewer } from "./creatorFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

function makeGame(over: Partial<Game> = {}): Game {
  return {
    id: "g1",
    title: "Space Dodge",
    description: "Dodge!",
    tags: [],
    owner: { id: "u1", username: "bob", displayName: "Bob", avatarUrl: null },
    thumbnailUrl: null,
    plays: 0,
    ratingAvg: 0,
    ratingCount: 0,
    published: true,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-03-01T00:00:00Z",
    favorites: 0,
    playsWeek: 0,
    lastUpdatedAt: "2026-03-01T00:00:00Z",
    width: 320,
    height: 240,
    version: 4,
    entry: "main.js",
    playUrl: "/play/g1",
    myRating: null,
    isOwner: true,
    isFavorite: false,
    achievements: [],
    leaderboard: { order: "desc", format: "number", label: "" },
    ...over,
  } as Game;
}

const crumbs = () => {
  const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
  return {
    nav,
    links: Array.from(nav.querySelectorAll("a")).map((a) => [a.textContent, a.getAttribute("href")]),
    current: nav.querySelector('[aria-current="page"]')!.textContent,
  };
};

describe("EditGamePage breadcrumbs", () => {
  it("My games > {title} > Edit, h1 unchanged, no old eyebrow link", async () => {
    const client = makeClient(viewer);
    vi.spyOn(client, "getGame").mockResolvedValue(makeGame());
    await renderWith(client, <Routes><Route path="/games/:id/edit" element={<EditGamePage />} /></Routes>, "/games/g1/edit", viewer);
    await screen.findByRole("heading", { level: 1, name: "Edit game" });
    const c = crumbs();
    expect(c.links).toEqual([
      ["My games", "/dashboard"],
      ["Space Dodge", "/games/g1"],
    ]);
    expect(c.current).toBe("Edit");
    expect(c.nav.closest("header")!.classList.contains("pf-pagehead")).toBe(true);
    expect(screen.queryByText(/← Space Dodge/)).toBeNull();
  });

  it("a 404 still shows the not-found page", async () => {
    const client = makeClient(viewer);
    vi.spyOn(client, "getGame").mockRejectedValue(new ApiError("not_found", "Game not found", 404));
    await renderWith(client, <Routes><Route path="/games/:id/edit" element={<EditGamePage />} /></Routes>, "/games/g1/edit", viewer);
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toMatch(/game not found/);
  });
});

describe("GameStatsPage breadcrumbs", () => {
  it("My games > {title} > Stats above the stats header", async () => {
    const client = makeClient(viewer);
    vi.spyOn(client, "getGame").mockResolvedValue(makeGame());
    vi.spyOn(client, "getGameStats").mockResolvedValue({ plays: 1, favorites: 0, comments: 0, uniquePlayers: 1, daily: [] } as GameStats);
    await renderWith(client, <Routes><Route path="/games/:id/stats" element={<GameStatsPage />} /></Routes>, "/games/g1/stats", viewer);
    await screen.findByRole("heading", { level: 1, name: "Space Dodge" });
    const c = crumbs();
    expect(c.links).toEqual([
      ["My games", "/dashboard"],
      ["Space Dodge", "/games/g1"],
    ]);
    expect(c.current).toBe("Stats");
    expect(c.nav.nextElementSibling!.classList.contains("pf-statshead")).toBe(true);
  });
});

describe("FollowListPage breadcrumb", () => {
  for (const mode of ["followers", "following"] as const) {
    it(`{name} > ${mode}; no Back to profile; tabs and empty h2`, async () => {
      const client = makeClient(null);
      vi.spyOn(client, "getUser").mockResolvedValue({ user: { ...viewer, username: "mia", displayName: "Mia" } } as unknown as UserProfileResponse);
      const empty = { items: [], total: 0, page: 1, perPage: 24 };
      vi.spyOn(client, mode === "followers" ? "listFollowers" : "listFollowing").mockResolvedValue(empty);
      await renderWith(
        client,
        <Routes>
          <Route path="/u/:username/followers" element={<FollowListPage mode="followers" />} />
          <Route path="/u/:username/following" element={<FollowListPage mode="following" />} />
        </Routes>,
        `/u/mia/${mode}`,
      );
      await screen.findByRole("heading", { level: 2 });
      const c = crumbs();
      expect(c.links).toEqual([["Mia", "/u/mia"]]);
      expect(c.current).toBe(mode === "followers" ? "Followers" : "Following");
      expect(screen.queryByText(/Back to profile/)).toBeNull();
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(mode === "followers" ? "People following Mia" : "Mia follows");
      expect(within(screen.getByRole("navigation", { name: "Follow lists" })).getAllByRole("link")).toHaveLength(2);
      expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(mode === "followers" ? "No followers yet." : "Not following anyone yet.");
    });
  }
});

describe("GamePage shared states", () => {
  it("a 404 shows the not-found page", async () => {
    const client = makeClient(null);
    vi.spyOn(client, "getGame").mockRejectedValue(new ApiError("not_found", "Game not found", 404));
    await renderWith(client, <Routes><Route path="/games/:id" element={<GamePage />} /></Routes>, "/games/g1");
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toMatch(/game not found/);
  });

  it("a network failure says Can't reach the server (h2) with Try again", async () => {
    const client = makeClient(null);
    vi.spyOn(client, "getGame").mockRejectedValue(new ApiError("network", "Could not reach the server.", 0));
    await renderWith(client, <Routes><Route path="/games/:id" element={<GamePage />} /></Routes>, "/games/g1");
    expect(await screen.findByRole("heading", { level: 2, name: "Can't reach the server" })).toBeTruthy();
    expect(screen.getByText("Check your connection and try again.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("FavoritesPage", () => {
  it("the empty title is an h2 under the h1", async () => {
    const client = makeClient(viewer);
    await renderWith(client, <FavoritesPage />, "/favorites", viewer);
    expect(screen.getByRole("heading", { level: 1, name: "Favorites" })).toBeTruthy();
    expect((await screen.findByRole("heading", { level: 2 })).textContent).toBe("No favorites yet");
  });
});

describe("UploadPage", () => {
  it("links to the docs and to upload help", async () => {
    await renderWith(makeClient(viewer), <UploadPage />, "/upload", viewer);
    expect(screen.getByRole("heading", { level: 1, name: "Upload a game" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Make a game" }).getAttribute("href")).toBe("/docs");
    expect(screen.getByRole("link", { name: "upload help" }).getAttribute("href")).toBe("/help?topic=uploading");
  });
});
