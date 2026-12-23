// F063 section 0.6: opaque 40-hex feed ids and cursors are handled verbatim (regression tests, no code change). ASCII only.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../api/client";
import type { FeedItem, FeedPage as FeedPageData, User } from "../api/types";
import { FeedPage } from "../pages/FeedPage";
import { WebGameProviders } from "../WebGameApp";
import { game } from "./collectionFixtures";
import { miaRef } from "./postFixtures";

const me: User = { id: "u1", username: "bob", displayName: "Bob", avatarUrl: null, bio: "", createdAt: "2026-01-01T00:00:00Z", role: "user" };

const A = "0123456789abcdef0123456789abcdef01234567";
const B = "89abcdef0123456789abcdef0123456789abcdef";
const C = "fedcba9876543210fedcba9876543210fedcba98";
const D = "00000000000000000000000000000000000000ff";

const gameItem = (id: string, title: string, over: Partial<FeedItem> = {}): FeedItem => ({
  id,
  kind: "gamePublished",
  actor: miaRef,
  // Game ids stay independent of the opaque feed id.
  game: game(`g-${title.toLowerCase().replace(/\s+/g, "-")}`, title),
  reason: "following",
  tag: null,
  createdAt: "2026-11-01T10:00:00.000Z",
  version: 1,
  score: null,
  achievement: null,
  ...over,
});

let consoleError: ReturnType<typeof vi.spyOn>;

async function setup(getFeed: (q: Parameters<ApiClient["getFeed"]>[0]) => Promise<FeedPageData>) {
  localStorage.setItem("webgame.token", "tok");
  consoleError = vi.spyOn(console, "error");
  const client = new ApiClient({ baseUrl: "http://api.test" });
  vi.spyOn(client, "me").mockResolvedValue(me);
  vi.spyOn(client, "listMyFavorites").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 100 });
  vi.spyOn(client, "unreadNotificationCount").mockResolvedValue({ unread: 0, latestAt: null, pollAfterSecs: 60 });
  const feed = vi.spyOn(client, "getFeed").mockImplementation(async (q) => getFeed(q));
  vi.spyOn(client, "getFeedSuggestions").mockResolvedValue([]);
  render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
      <MemoryRouter>
        <FeedPage />
      </MemoryRouter>
    </WebGameProviders>,
  );
  await act(async () => {});
  await act(async () => {});
  return { client, feed };
}

const itemOf = (id: string) => document.querySelector(`[data-feed-id="${id}"]`)!;

const feedIds = () => Array.from(document.querySelectorAll("[data-feed-id]")).map((e) => e.getAttribute("data-feed-id"));

/** React's duplicate-key warning (or any other console.error mentioning keys) would mean the ids don't key the list. */
const keyWarnings = () => consoleError.mock.calls.filter((c) => c.some((a) => typeof a === "string" && /same key|unique "key"/.test(a)));

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("FeedPage F063: opaque feed ids", () => {
  it("40-hex ids render and key the list", async () => {
    await setup(async () => ({ items: [gameItem(A, "Space Dodge"), gameItem(B, "Pixel Peaks")], nextCursor: null }));
    await waitFor(() => expect(feedIds()).toEqual([A, B]));
    expect(itemOf(A).textContent).toContain("Space Dodge");
    expect(itemOf(B).textContent).toContain("Pixel Peaks");
    for (const id of feedIds()) expect(id).toMatch(/^[0-9a-f]{40}$/);
    expect(keyWarnings()).toEqual([]);
  });

  it("Load more passes nextCursor verbatim to getFeed and appends the page", async () => {
    const { feed } = await setup(async (q) =>
      q?.cursor === undefined
        ? { items: [gameItem(A, "Space Dodge"), gameItem(B, "Pixel Peaks")], nextCursor: B }
        : { items: [gameItem(C, "Moon Miner")], nextCursor: null },
    );
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    await waitFor(() => expect(feedIds()).toEqual([A, B, C]));
    expect(itemOf(C).textContent).toContain("Moon Miner");
    expect(feed).toHaveBeenCalledTimes(2);
    expect(feed.mock.calls[0][0]?.cursor).toBeUndefined();
    expect(feed.mock.calls[1][0]?.cursor).toBe(B);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Load more" })).toBeNull());
  });

  it("the cursor reaches the request URL verbatim", async () => {
    const client = new ApiClient({ baseUrl: "http://api.test" });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await client.getFeed({ cursor: B });
      const url = String((fetchMock.mock.calls[0] as unknown[])[0]);
      expect(url.startsWith("http://api.test/api/feed?")).toBe(true);
      expect(new URL(url).searchParams.get("cursor")).toBe(B);
      expect(url).toContain(`cursor=${B}`);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("an overlapping item (same id) on the next page is shown once", async () => {
    await setup(async (q) =>
      q?.cursor === undefined
        ? { items: [gameItem(A, "Space Dodge"), gameItem(B, "Pixel Peaks")], nextCursor: B }
        : { items: [gameItem(B, "Pixel Peaks"), gameItem(C, "Moon Miner")], nextCursor: null },
    );
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    await waitFor(() => expect(feedIds()).toEqual([A, B, C]));
    expect(document.querySelectorAll(`[data-feed-id="${B}"]`)).toHaveLength(1);
    expect(screen.getAllByRole("article").filter((a) => (a.textContent ?? "").includes("Pixel Peaks"))).toHaveLength(1);
    expect(keyWarnings()).toEqual([]);
  });

  it("an old-format page (decimal ids) followed by a new-format page shows both", async () => {
    const { feed } = await setup(async (q) =>
      q?.cursor === undefined
        ? { items: [gameItem("42", "Old One"), gameItem("41", "Old Two")], nextCursor: "41" }
        : { items: [gameItem(D, "New One"), gameItem(C, "New Two")], nextCursor: null },
    );
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    await waitFor(() => expect(feedIds()).toEqual(["42", "41", D, C]));
    expect(itemOf("42").textContent).toContain("Old One");
    expect(itemOf(C).textContent).toContain("New Two");
    expect(feed.mock.calls[1][0]?.cursor).toBe("41");
    expect(screen.queryByText(/Couldn't load more/)).toBeNull();
    expect(keyWarnings()).toEqual([]);
  });

  it("a 400 on Load more (a cursor from another server key) shows the existing moreError state", async () => {
    const { feed } = await setup(async (q) => {
      if (q?.cursor === undefined) return { items: [gameItem(A, "Space Dodge"), gameItem(B, "Pixel Peaks")], nextCursor: B };
      throw new ApiError("bad_request", "cursor is invalid", 400);
    });
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    expect(await screen.findByText("Couldn't load more: cursor is invalid")).toBeTruthy();
    expect(feed.mock.calls[1][0]?.cursor).toBe(B);
    // The loaded items stay, and Retry is offered.
    expect(feedIds()).toEqual([A, B]);
    expect(screen.getByRole("button", { name: /retry/i })).toBeTruthy();
  });
});
