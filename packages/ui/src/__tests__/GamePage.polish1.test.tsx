// UI-POLISH-1 sections 5.1 and 5.2: the game page's DOM order and where Report lives. Kept ASCII-only.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Game, User } from "../api/types";
import { GamePage } from "../pages/GamePage";
import { game } from "./collectionFixtures";
import { leoUser } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const FLAG = String.fromCodePoint(0x2691);

const fullGame = (over: Partial<Game> = {}): Game =>
  ({
    ...game("g1", "Space Dodge"),
    width: 320,
    height: 240,
    version: 1,
    entry: "main.js",
    playUrl: "/play/g1",
    myRating: null,
    isOwner: false,
    isFavorite: false,
    achievements: [],
    leaderboard: { order: "desc", format: "number", label: "" },
    ...over,
  }) as Game;

async function showGame(g: Game, me: User | null) {
  const client = makeClient(me);
  vi.spyOn(client, "getGame").mockResolvedValue(g);
  vi.spyOn(client, "listScreenshots").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 12 });
  vi.spyOn(client, "listComments").mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    perPage: 20,
    totalAll: 0,
    pinned: null,
    settings: { mode: "on", slowModeSecs: 0, canManage: false, waitSecs: 0 },
  });
  vi.spyOn(client, "getLeaderboard").mockRejectedValue(new Error("skip"));
  vi.spyOn(client, "listGameAchievements").mockResolvedValue([]);
  // One related game, so "More like this" renders and its position can be checked.
  vi.spyOn(client, "getRelatedGames").mockResolvedValue([game("g2", "Other Game")]);
  vi.spyOn(client, "listGameCollections").mockResolvedValue({ items: [], total: 0 });
  vi.spyOn(client, "listGameVersions").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 10 });
  vi.spyOn(client, "getUser").mockRejectedValue(new Error("skip"));
  await renderWith(
    client,
    <Routes>
      <Route path="/games/:id" element={<GamePage />} />
    </Routes>,
    `/games/${g.id}`,
    me,
  );
  await waitFor(() => expect(document.querySelector(".pf-gamepage__actions")).not.toBeNull());
  await act(async () => {});
}

const follows = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

describe("GamePage UI-POLISH-1 section 5.2: comments after the sidebar", () => {
  it("DOM order is main, sidebar, community (comments), then More like this", async () => {
    await showGame(fullGame(), leoUser);
    await waitFor(() => expect(document.querySelector(".pf-related")).not.toBeNull());
    const main = document.querySelector(".pf-gamepage__main")!;
    const side = document.querySelector("aside.pf-gamepage__side")!;
    const community = document.querySelector(".pf-gamepage__community")!;
    const related = document.querySelector(".pf-related")!;
    expect(main && side && community && related).toBeTruthy();
    expect(follows(main, side)).toBe(true);
    expect(follows(side, community)).toBe(true);
    expect(follows(community, related)).toBe(true);
    // All four are direct children of the grid, so the grid areas apply.
    const grid = document.querySelector(".pf-gamepage")!;
    for (const el of [main, side, community, related]) expect(el.parentElement).toBe(grid);
  });

  it("the comments section's heading lives inside .pf-gamepage__community, not in main", async () => {
    await showGame(fullGame(), leoUser);
    const heading = await screen.findByRole("heading", { level: 2, name: /^Comments/ });
    expect(heading.closest(".pf-gamepage__community")).not.toBeNull();
    expect(heading.closest(".pf-gamepage__main")).toBeNull();
  });
});

describe("GamePage UI-POLISH-1 section 5.1: Report moves into Game info", () => {
  it("non-owner: no Report in the action row; 'Report this game' is in Game info", async () => {
    await showGame(fullGame(), leoUser);
    const actions = document.querySelector<HTMLElement>(".pf-gamepage__actions")!;
    expect(within(actions).queryByRole("button", { name: "Report" })).toBeNull();
    expect(within(actions).queryByRole("button", { name: `${FLAG} Report` })).toBeNull();
    expect(within(actions).queryByRole("button", { name: /Report/ })).toBeNull();
    const info = document.querySelector<HTMLElement>('section[aria-label="Game info"]')!;
    const report = within(info).getByRole("button", { name: "Report this game" });
    expect(report.className).toBe("pf-linkbtn");
    expect(report.closest("p")!.className).toBe("pf-gamepage__report");
  });

  it("owner: no 'Report this game'", async () => {
    await showGame(fullGame({ isOwner: true, owner: { id: leoUser.id, username: "leo", displayName: "Leo", avatarUrl: null } }), leoUser);
    expect(screen.queryByRole("button", { name: "Report this game" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Report/ })).toBeNull();
  });

  it("signed out: 'Report this game' is present and asks you to log in", async () => {
    await showGame(fullGame(), null);
    const report = screen.getByRole("button", { name: "Report this game" });
    await act(async () => fireEvent.click(report));
    expect(await screen.findByText("Log in to report content")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
