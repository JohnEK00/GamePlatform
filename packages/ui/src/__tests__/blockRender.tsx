// F042: renders the real routes at a profile URL with the block endpoints stubbed. ASCII only.
import { useNavigate } from "react-router-dom";
import { vi } from "vitest";
import type { Page, Post, User, UserProfileResponse } from "../api/types";
import { WebGameRoutes } from "../WebGameApp";
import { blockClient } from "./blockFixtures";
import { post } from "./postFixtures";
import { renderWith } from "./postRender";

export function profileOf(user: User, over: Partial<UserProfileResponse> = {}): UserProfileResponse {
  return {
    user,
    games: [],
    gamesTotal: 0,
    followers: 5,
    following: 2,
    isFollowing: false,
    stats: { plays: 1, achievements: 0, screenshots: 0, collections: 0, posts: 2 },
    ...over,
  };
}

/** A button that navigates to `to` (used to leave and come back to a profile). */
export function Go({ to }: { to: string }) {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(to)}>
      {`go ${to}`}
    </button>
  );
}

type Opts = {
  me: User | null;
  ids?: string[] | (() => Promise<{ ids: string[] }>);
  profiles: Record<string, UserProfileResponse>;
  extra?: React.ReactNode;
};

/** The app routes at `url`; `getUser` answers from `profiles` (by lowercase username); posts are by that user. */
export async function renderProfile(url: string, opts: Opts) {
  const b = blockClient(opts.me, opts.ids ?? []);
  const { client } = b;
  const getUser = vi.spyOn(client, "getUser").mockImplementation(async (u: string) => opts.profiles[u.toLowerCase()]);
  vi.spyOn(client, "listUserPosts").mockImplementation(async (u: string) => {
    const p = opts.profiles[u.toLowerCase()];
    const items: Post[] = [post("p1", { author: p.user }), post("p2", { author: p.user })];
    return { items, total: 2, page: 1, perPage: 20 } as Page<Post>;
  });
  vi.spyOn(client, "listUserAchievements").mockResolvedValue([]);
  vi.spyOn(client, "listUserScreenshots").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 4 });
  vi.spyOn(client, "listUserCollections").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 6 });
  vi.spyOn(client, "listGames").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 24 });
  const unread = vi.spyOn(client, "unreadNotificationCount");
  const utils = await renderWith(
    client,
    <>
      <WebGameRoutes />
      {opts.extra}
    </>,
    url,
    opts.me,
  );
  return { ...utils, ...b, getUser, unread };
}
