// F058 section 0.3: `?tag=` reaches the composer on your own profile only, and in the full app the tag page's
// `Post with #tag` ends with the textarea focused (F048 doesn't take it back). Kept ASCII-only.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../api/client";
import type { CollectionSummary, GameSummary, Page, ProfileStats, User, UserProfileResponse } from "../api/types";
import { WebGameProviders, WebGameRoutes } from "../WebGameApp";
import { game } from "./collectionFixtures";
import { leoUser, miaUser, page, post } from "./postFixtures";
import { currentLocation, LocationProbe } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  document.title = "";
});

const STATS: ProfileStats = { plays: 10, achievements: 1, screenshots: 3, collections: 2, posts: 0 };
const profileOf = (user: User): UserProfileResponse => ({
  user,
  games: [game("g0", "Game 0", { owner: user })],
  gamesTotal: 1,
  followers: 1,
  following: 1,
  isFollowing: false,
  stats: STATS,
});

async function setup(url: string, me: User) {
  localStorage.setItem("webgame.token", "tok");
  const fetchMock = async () => new Response(JSON.stringify({ error: { code: "not_found", message: "nope" } }), { status: 404 });
  const client = new ApiClient({ baseUrl: "http://api.test", fetch: fetchMock as unknown as typeof fetch });
  vi.spyOn(client, "me").mockResolvedValue(me);
  vi.spyOn(client, "listMyFavorites").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 100 });
  vi.spyOn(client, "unreadNotificationCount").mockResolvedValue({ unread: 0, latestAt: null, pollAfterSecs: 60 });
  vi.spyOn(client, "listUserAchievements").mockResolvedValue([]);
  vi.spyOn(client, "listUserScreenshots").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 4 });
  vi.spyOn(client, "listUserCollections").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 6 });
  const games: Page<GameSummary> = { items: [game("g1", "Game 1")], total: 1, page: 1, perPage: 24 };
  vi.spyOn(client, "listGames").mockResolvedValue(games);
  const cols: Page<CollectionSummary> = { items: [], total: 0, page: 1, perPage: 6 };
  vi.spyOn(client, "listTagCollections").mockResolvedValue(cols);
  vi.spyOn(client, "listTagPosts").mockResolvedValue({ items: [post("p1", { body: "New levels! #puzzle" })], nextCursor: null });
  vi.spyOn(client, "getUser").mockImplementation(async (u) => {
    if (u === "mia") return profileOf(miaUser);
    if (u === "leo") return profileOf(leoUser);
    throw new ApiError("not_found", "User not found", 404);
  });
  vi.spyOn(client, "listUserPosts").mockResolvedValue(page([], 0));
  render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
      <MemoryRouter initialEntries={[url]}>
        <WebGameRoutes />
        <LocationProbe />
      </MemoryRouter>
    </WebGameProviders>,
  );
  await waitFor(() => expect(client.me).toHaveBeenCalled());
  await act(async () => {});
  await act(async () => {});
  return { client };
}

describe("ProfilePostsTab F058: ?tag=", () => {
  it("your own profile: the composer gets the tag and the parameter goes", async () => {
    await setup("/u/mia/posts?tag=Puzzle", miaUser);
    await screen.findByRole("form", { name: "New post" });
    const input = screen.getByLabelText("Post text") as HTMLTextAreaElement;
    await waitFor(() => expect(input.value).toBe("#puzzle "));
    await waitFor(() => expect(currentLocation()).toBe("/u/mia/posts"));
  });

  it("someone else's profile: ignored (no composer, the URL stays)", async () => {
    await setup("/u/mia/posts?tag=puzzle", leoUser);
    await screen.findByRole("heading", { level: 2, name: "Posts" });
    expect(screen.queryByRole("form", { name: "New post" })).toBeNull();
    expect(currentLocation()).toBe("/u/mia/posts?tag=puzzle");
  });

  it("a malformed value is ignored and stays in the URL", async () => {
    await setup("/u/mia/posts?tag=tower%20defense", miaUser);
    await screen.findByRole("form", { name: "New post" });
    const input = screen.getByLabelText("Post text") as HTMLTextAreaElement;
    await act(async () => {});
    expect(input.value).toBe("");
    expect(currentLocation()).toBe("/u/mia/posts?tag=tower%20defense");
  });
});

describe("F058 in the full app: from the tag page to the composer", () => {
  it("Post with #puzzle lands in the composer, focused, and route focus doesn't take it back", async () => {
    await setup("/tags/puzzle", miaUser);
    const link = await screen.findByRole("link", { name: "Post with #puzzle" });
    expect(link.getAttribute("href")).toBe("/u/mia/posts?tag=puzzle");
    await act(async () => fireEvent.click(link));
    const input = (await screen.findByLabelText("Post text")) as HTMLTextAreaElement;
    await waitFor(() => expect(input.value).toBe("#puzzle "));
    await waitFor(() => expect(currentLocation()).toBe("/u/mia/posts"));
    expect(document.activeElement).toBe(input);
    // Past the route-focus wait: the textarea keeps focus.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1200));
    });
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(8);
  });
});
