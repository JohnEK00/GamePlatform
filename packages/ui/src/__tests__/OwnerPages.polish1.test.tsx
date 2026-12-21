// UI-POLISH-1 section 11: the owner-only Stats page's not-owner state is the page's h1. Kept ASCII-only.
// (The Edit page's not-owner h1 is covered in EditGamePage.f020.test.tsx.)
import { screen } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Game } from "../api/types";
import { GameStatsPage } from "../pages/GameStatsPage";
import { game } from "./collectionFixtures";
import { viewer } from "./creatorFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("GameStatsPage UI-POLISH-1", () => {
  it("not the owner: one h1 'Only the owner can see these stats' with Back to the game", async () => {
    const client = makeClient(viewer);
    vi.spyOn(client, "getGame").mockResolvedValue({ ...game("g1", "Space Dodge"), isOwner: false } as unknown as Game);
    await renderWith(
      client,
      <Routes>
        <Route path="/games/:id/stats" element={<GameStatsPage />} />
      </Routes>,
      "/games/g1/stats",
      viewer,
    );
    const h1 = await screen.findByRole("heading", { level: 1, name: "Only the owner can see these stats" });
    expect(h1.closest(".pf-empty")).not.toBeNull();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Back to the game" }).getAttribute("href")).toBe("/games/g1");
  });
});
