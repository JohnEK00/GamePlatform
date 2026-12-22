// F060: "Online co-op / PvP" badges on cards and the game page. ASCII-only.
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import type { Game, GameSummary } from "../api/types";
import { GameCard } from "../components/GameCard";
import { multiplayerLabel, multiplayerOf } from "../components/MultiplayerBadge";
import { GamePage } from "../pages/GamePage";
import { WebGameProviders } from "../WebGameApp";

const summary: GameSummary = {
  id: "g1",
  title: "Volt Arena",
  description: "",
  tags: [],
  owner: { id: "u1", username: "bob", displayName: "Bob", avatarUrl: null },
  thumbnailUrl: null,
  plays: 3,
  ratingAvg: 0,
  ratingCount: 0,
  published: true,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  favorites: 0,
  playsWeek: 0,
};

function makeClient(game?: Game) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { code: "not_found", message: "nope" } }), { status: 404 }));
  const client = new ApiClient({ baseUrl: "http://api.test", fetch: fetchMock as unknown as typeof fetch });
  if (game) {
    vi.spyOn(client, "getGame").mockResolvedValue(game);
    vi.spyOn(client, "listScreenshots").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 12 });
  }
  return client;
}

function wrap(children: ReactNode, client = makeClient(), url = "/") {
  return render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
      <MemoryRouter initialEntries={[url]}>{children}</MemoryRouter>
    </WebGameProviders>,
  );
}

afterEach(() => vi.restoreAllMocks());

describe("multiplayer badges (F060)", () => {
  it("labels: co-op and PvP ranges, one number when min = max", () => {
    expect(multiplayerLabel({ mode: "coop", minPlayers: 1, maxPlayers: 4 })).toBe("Online co-op \u00b7 1\u20134");
    expect(multiplayerLabel({ mode: "pvp", minPlayers: 2, maxPlayers: 4 })).toBe("Online PvP \u00b7 2\u20134");
    expect(multiplayerLabel({ mode: "pvp", minPlayers: 2, maxPlayers: 2 })).toBe("Online PvP \u00b7 2");
    expect(multiplayerOf({ multiplayer: null })).toBeNull();
    expect(multiplayerOf({})).toBeNull();
    expect(multiplayerOf({ multiplayer: { mode: "solo" as "coop", minPlayers: 1, maxPlayers: 2 } })).toBeNull();
    expect(multiplayerOf({ multiplayer: { mode: "coop", minPlayers: 3, maxPlayers: 2 } })).toBeNull();
  });

  it("game card: a decorative badge and the spoken form in the link label", () => {
    wrap(<GameCard game={{ ...summary, multiplayer: { mode: "pvp", minPlayers: 2, maxPlayers: 4 } }} />);
    const badge = screen.getByText("Online PvP \u00b7 2\u20134");
    expect(badge.closest(".pf-badge")!.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByRole("link", { name: "Play Volt Arena, online PvP for 2 to 4 players" })).toBeTruthy();
  });

  it("game card without multiplayer: no badge, unchanged label", () => {
    wrap(<GameCard game={{ ...summary, multiplayer: null }} />);
    expect(screen.queryByText(/Online/)).toBeNull();
    expect(screen.getByRole("link", { name: "Play Volt Arena" })).toBeTruthy();
  });

  it("game page: the badge under the title", async () => {
    const game: Game = {
      ...summary,
      title: "Lantern Link",
      width: 480,
      height: 270,
      version: 1,
      entry: "main.js",
      playUrl: "/play/g1",
      myRating: null,
      isOwner: false,
      isFavorite: false,
      achievements: [],
      leaderboard: { order: "asc", format: "time", label: "" },
      multiplayer: { mode: "coop", minPlayers: 1, maxPlayers: 4 },
    };
    wrap(
      <Routes>
        <Route path="/games/:id" element={<GamePage />} />
      </Routes>,
      makeClient(game),
      "/games/g1",
    );
    expect(await screen.findByText("Online co-op \u00b7 1\u20134")).toBeTruthy();
    expect(screen.getByText("Online co-op for 1 to 4 players")).toBeTruthy();
  });
});
