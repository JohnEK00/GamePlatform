// F059 section 0.12: feed page texts, the G14 Load more fix, and tag items in server order. ASCII only.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import type { FeedItem, FeedPage as FeedPageData, User } from "../api/types";
import { FEED_TAB_KEY, FeedPage } from "../pages/FeedPage";
import { WebGameProviders } from "../WebGameApp";
import { game } from "./collectionFixtures";
import { miaRef, post } from "./postFixtures";

const me: User = { id: "u1", username: "bob", displayName: "Bob", avatarUrl: null, bio: "", createdAt: "2026-01-01T00:00:00Z", role: "user" };

const gameItem = (id: string, title: string, over: Partial<FeedItem> = {}): FeedItem => ({
  id,
  kind: "gamePublished",
  actor: miaRef,
  game: game(`g${id}`, title),
  reason: "following",
  tag: null,
  createdAt: "2026-11-01T10:00:00.000Z",
  version: 1,
  score: null,
  achievement: null,
  ...over,
});

const postItem = (id: string, over: Partial<FeedItem> = {}): FeedItem => ({
  id,
  kind: "postCreated",
  actor: miaRef,
  game: null,
  reason: "following",
  tag: null,
  createdAt: "2026-11-01T10:00:00.000Z",
  version: null,
  score: null,
  achievement: null,
  post: post(`p${id}`, { body: `Body ${id}` }),
  ...over,
});

async function setup(getFeed: (q: Parameters<ApiClient["getFeed"]>[0]) => Promise<FeedPageData>) {
  localStorage.setItem("webgame.token", "tok");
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

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("FeedPage F059", () => {
  it("the header description names tags", async () => {
    await setup(async () => ({ items: [], nextCursor: null }));
    const h1 = screen.getByRole("heading", { level: 1, name: "Feed" });
    expect(h1.closest("header")!.textContent).toContain("Posts, new games, collections and screenshots from people and tags you follow.");
  });

  it("Everything empty: the title is unchanged, the body names tags", async () => {
    await setup(async () => ({ items: [], nextCursor: null }));
    expect(screen.getByRole("heading", { name: "Your feed is empty" })).toBeTruthy();
    expect(screen.getByText("Follow creators or tags to see their new games, posts and high scores here.")).toBeTruthy();
  });

  it("Posts empty body and New games empty title", async () => {
    localStorage.setItem(FEED_TAB_KEY, "posts");
    await setup(async () => ({ items: [], nextCursor: null }));
    expect(screen.getByText("Posts from people and tags you follow appear here.")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "New games" }));
    expect(await screen.findByRole("heading", { name: "No new games from people or tags you follow yet" })).toBeTruthy();
  });

  it("Collections and Screenshots empty texts are unchanged", async () => {
    localStorage.setItem(FEED_TAB_KEY, "collections");
    await setup(async () => ({ items: [], nextCursor: null }));
    expect(screen.getByText("Follow players who curate collections to see their picks here.")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Screenshots" }));
    expect(await screen.findByText("Screenshots posted by people you follow appear here.")).toBeTruthy();
  });

  it("G14: Load more is aria-disabled and aria-busy while loading, never disabled, keeps focus, and ignores presses", async () => {
    let release!: (p: FeedPageData) => void;
    const { feed } = await setup((q) =>
      q?.cursor === "2"
        ? new Promise<FeedPageData>((r) => (release = r))
        : Promise.resolve({ items: [gameItem("3", "Alpha"), gameItem("2", "Beta")], nextCursor: "2" }),
    );
    const more = screen.getByRole("button", { name: /Load more/ });
    expect(more.hasAttribute("aria-disabled")).toBe(false);
    more.focus();
    await act(async () => {
      fireEvent.click(more);
    });
    expect(feed).toHaveBeenCalledTimes(2);
    expect(more.getAttribute("aria-disabled")).toBe("true");
    expect(more.getAttribute("aria-busy")).toBe("true");
    expect((more as HTMLButtonElement).disabled).toBe(false);
    expect(more.hasAttribute("disabled")).toBe(false);
    expect(document.activeElement).toBe(more);
    await act(async () => {
      fireEvent.click(more);
      fireEvent.click(more);
    });
    expect(feed).toHaveBeenCalledTimes(2);
    await act(async () => release({ items: [gameItem("1", "Gamma")], nextCursor: "1" }));
    expect(screen.getAllByRole("link", { name: "Gamma" }).length).toBeGreaterThan(0);
    const again = screen.getByRole("button", { name: /Load more/ });
    expect(again.hasAttribute("aria-disabled")).toBe(false);
    expect(again.hasAttribute("aria-busy")).toBe(false);
    expect(document.activeElement).toBe(again);
  });

  it("items of every reason render in server order, with labels on tag items only", async () => {
    await setup(async () => ({
      items: [
        postItem("5", { reason: "tag", tag: "puzzle" }),
        gameItem("4", "Alpha", { reason: "following" }),
        gameItem("3", "Beta", { reason: "tag", tag: "retro" }),
        gameItem("2", "Gamma", { reason: "favorite" }),
        postItem("1"),
      ],
      nextCursor: null,
    }));
    await waitFor(() => expect(document.querySelectorAll("article[data-feed-id]").length).toBe(5));
    const articles = Array.from(document.querySelectorAll<HTMLElement>("article[data-feed-id]"));
    expect(articles.map((a) => a.getAttribute("data-feed-id"))).toEqual(["5", "4", "3", "2", "1"]);
    expect(within(articles[0]).getByRole("link", { name: "#puzzle" }).getAttribute("href")).toBe("/tags/puzzle");
    expect(articles[0].querySelector(".pf-post__context")!.textContent).toBe("From #puzzle");
    expect(articles[1].querySelector(".pf-feeditem__tag")).toBeNull();
    expect(articles[2].querySelector(".pf-feeditem__tag")!.textContent).toBe("From #retro");
    expect(articles[3].querySelector(".pf-feeditem__tag")!.textContent).toBe("From your favorites");
    expect(articles[4].querySelector(".pf-post__context")).toBeNull();
  });
});
