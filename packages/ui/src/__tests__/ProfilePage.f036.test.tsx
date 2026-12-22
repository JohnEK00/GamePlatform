// F045 (with F036) section 0.7: who passes what. The profile shell's pinnedPost reaches the Overview shelf and the
// Posts section; Pin buttons only on your own Posts section. Kept ASCII-only.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../api/client";
import type { Page, Post, ProfileStats, User, UserProfileResponse } from "../api/types";
import { WebGameProviders, WebGameRoutes } from "../WebGameApp";
import { game } from "./collectionFixtures";
import { leoUser, miaRef, miaUser, page, post } from "./postFixtures";
import { LocationProbe } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const STATS: ProfileStats = { plays: 10, achievements: 1, screenshots: 3, collections: 2, posts: 5 };

function profileOf(user: User, over: Partial<UserProfileResponse> = {}): UserProfileResponse {
  return { user, games: [game("g0", "Game 0", { owner: user })], gamesTotal: 1, followers: 1, following: 1, isFollowing: false, stats: STATS, ...over };
}

const posts = (n: number, canDelete: boolean) => Array.from({ length: n }, (_, i) => post(`p${i + 1}`, { author: miaRef, canDelete }));

async function setup(url: string, me: User | null, profile: UserProfileResponse | (() => UserProfileResponse)) {
  if (me) localStorage.setItem("webgame.token", "tok");
  const fetchMock = async () => new Response(JSON.stringify({ error: { code: "not_found", message: "nope" } }), { status: 404 });
  const client = new ApiClient({ baseUrl: "http://api.test", fetch: fetchMock as unknown as typeof fetch });
  vi.spyOn(client, "me").mockImplementation(async () => {
    if (!me) throw new ApiError("unauthorized", "no", 401);
    return me;
  });
  vi.spyOn(client, "listMyFavorites").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 100 });
  vi.spyOn(client, "unreadNotificationCount").mockResolvedValue({ unread: 0, latestAt: null, pollAfterSecs: 60 });
  vi.spyOn(client, "listUserAchievements").mockResolvedValue([]);
  vi.spyOn(client, "listUserScreenshots").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 4 });
  vi.spyOn(client, "listUserCollections").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 6 });
  vi.spyOn(client, "listGames").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 24 });
  const getUser = vi.spyOn(client, "getUser").mockImplementation(async () => (typeof profile === "function" ? profile() : profile));
  const isMe = me?.id === miaUser.id;
  vi.spyOn(client, "listUserPosts").mockImplementation(async (_u, q = {}) => {
    const all = posts(5, isMe);
    const perPage = q.perPage ?? 20;
    return page(all.slice(0, perPage), 5, 1, perPage) as Page<Post>;
  });
  const unpin = vi.spyOn(client, "unpinPost").mockImplementation(async (id) => post(id, { author: miaRef, canDelete: true, pinned: false }));
  render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
      <MemoryRouter initialEntries={[url]}>
        <WebGameRoutes />
        <LocationProbe />
      </MemoryRouter>
    </WebGameProviders>,
  );
  if (me) await waitFor(() => expect(client.me).toHaveBeenCalled());
  await act(async () => {});
  await act(async () => {});
  return { client, getUser, unpin };
}

const ids = () => Array.from(document.querySelectorAll<HTMLElement>("article.pf-post")).map((c) => c.getAttribute("data-post-id"));
/** F056: Pin to profile / Unpin is a More actions item; this opens the card's menu and returns the item (or null). */
const pinItem = (c: HTMLElement) => {
  const more = c.querySelector<HTMLButtonElement>(".pf-itemmenu__btn");
  if (!more) return null;
  if (more.getAttribute("aria-expanded") !== "true") fireEvent.click(more);
  return c.querySelector<HTMLButtonElement>(".pf-post__pin");
};
/** Every card's pin item text, in card order (opens each card's menu in turn, which moves focus). */
const pinButtons = () =>
  Array.from(document.querySelectorAll<HTMLElement>("article.pf-post")).flatMap((c) => {
    const item = pinItem(c);
    return item ? [item.textContent] : [];
  });

describe("Profile F045: pinnedPost", () => {
  it("your Posts section: the pinned card first with Pinned, Pin buttons on every card; Unpin reloads the shell", async () => {
    let pinned: Post | null = post("p4", { author: miaRef, canDelete: true, pinned: true });
    const { getUser, unpin } = await setup("/u/mia/posts", miaUser, () => profileOf(miaUser, { pinnedPost: pinned }));
    expect(ids()).toEqual(["p4", "p1", "p2", "p3", "p5"]);
    expect(document.querySelector("article.pf-post--pinned")!.getAttribute("data-post-id")).toBe("p4");
    expect(pinButtons()).toEqual(["Unpin", "Pin to profile", "Pin to profile", "Pin to profile", "Pin to profile"]);
    const calls = getUser.mock.calls.length;
    pinned = null;
    const first = document.querySelector<HTMLElement>('article[data-post-id="p4"]')!;
    const item = pinItem(first)!;
    expect(item.textContent).toBe("Unpin");
    await act(async () => {
      fireEvent.click(item);
    });
    expect(unpin).toHaveBeenCalledWith("p4");
    await waitFor(() => expect(getUser.mock.calls.length).toBeGreaterThan(calls));
    await act(async () => {});
    expect(ids()).toEqual(["p1", "p2", "p3", "p4", "p5"]);
    // Checked before pinButtons(), which opens menus and so moves focus.
    expect(document.activeElement).toBe(document.querySelector('article[data-post-id="p4"]'));
    expect(pinButtons().every((t) => t === "Pin to profile")).toBe(true);
  });

  it("your Overview shelf: the pinned post plus 2, no Pin buttons", async () => {
    await setup("/u/mia", miaUser, profileOf(miaUser, { pinnedPost: post("p9", { author: miaRef, canDelete: true, pinned: true }) }));
    const shelf = screen.getByRole("heading", { level: 2, name: "Posts" }).closest("section")!;
    expect(Array.from(shelf.querySelectorAll("article.pf-post")).map((a) => a.getAttribute("data-post-id"))).toEqual(["p9", "p1", "p2"]);
    expect(within(shelf).getByText("Pinned")).toBeTruthy();
    expect(pinButtons()).toEqual([]);
  });

  it("another user's profile: the pinned card first, no Pin buttons", async () => {
    await setup("/u/mia/posts", leoUser, profileOf(miaUser, { pinnedPost: post("p3", { author: miaRef, pinned: true }) }));
    expect(ids()).toEqual(["p3", "p1", "p2", "p4", "p5"]);
    expect(pinButtons()).toEqual([]);
  });

  it("an older server (no pinnedPost): the F030 list, no label, no Pin buttons", async () => {
    await setup("/u/mia/posts", miaUser, profileOf(miaUser));
    expect(ids()).toEqual(["p1", "p2", "p3", "p4", "p5"]);
    expect(document.querySelector(".pf-post__pinned")).toBeNull();
    expect(pinButtons()).toEqual([]);
  });
});
