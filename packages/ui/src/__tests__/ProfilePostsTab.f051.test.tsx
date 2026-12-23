// F051 section 0.7: `?screenshot=` reaches the composer on your own profile only. Kept ASCII-only.
import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../api/client";
import type { ProfileStats, ScreenshotPostImage, User, UserProfileResponse } from "../api/types";
import { WebGameProviders, WebGameRoutes } from "../WebGameApp";
import { game } from "./collectionFixtures";
import { leoUser, miaUser, page } from "./postFixtures";
import { currentLocation, LocationProbe } from "./postRender";

afterEach(() => vi.restoreAllMocks());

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
  vi.spyOn(client, "listGames").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 24 });
  vi.spyOn(client, "getUser").mockImplementation(async (u) => {
    if (u === "mia") return profileOf(miaUser);
    if (u === "leo") return profileOf(leoUser);
    throw new ApiError("not_found", "User not found", 404);
  });
  vi.spyOn(client, "listUserPosts").mockResolvedValue(page([], 0));
  const share = vi.spyOn(client, "postImageFromScreenshot").mockImplementation(
    async (id): Promise<ScreenshotPostImage> => ({
      id: `p-${id}`,
      imageUrl: "/media/post-images/p.png",
      thumbUrl: "/media/post-images/p_t.jpg",
      width: 1600,
      height: 900,
      expiresAt: "2026-12-24T12:00:00.000Z",
      alt: "",
      gameId: null,
    }),
  );
  vi.spyOn(client, "deletePostImage").mockResolvedValue(undefined);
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
  return { client, share };
}

describe("ProfilePostsTab F051: ?screenshot=", () => {
  it("your own profile: the composer adds the screenshot and the parameter goes", async () => {
    const { share } = await setup("/u/mia/posts?screenshot=s1", miaUser);
    await screen.findByRole("form", { name: "New post" });
    await waitFor(() => expect(share).toHaveBeenCalledWith("s1"));
    expect(share).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(currentLocation()).toBe("/u/mia/posts"));
    const tiles = document.querySelectorAll("li.pf-post-composer__image");
    expect(tiles).toHaveLength(1);
  });

  it("someone else's profile: ignored (no composer, no request, the URL stays)", async () => {
    const { share } = await setup("/u/mia/posts?screenshot=s1", leoUser);
    await screen.findByRole("heading", { level: 2, name: "Posts" });
    expect(screen.queryByRole("form", { name: "New post" })).toBeNull();
    expect(share).not.toHaveBeenCalled();
    expect(currentLocation()).toBe("/u/mia/posts?screenshot=s1");
  });

  it("an invalid value (over 100 characters) is ignored", async () => {
    const { share } = await setup(`/u/mia/posts?screenshot=${"x".repeat(101)}`, miaUser);
    await screen.findByRole("form", { name: "New post" });
    expect(share).not.toHaveBeenCalled();
  });
});
