import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import type { Comment, CommentThread, Game, Page, PostReply } from "../api/types";
import { WebGameProviders, WebGameRoutes } from "../WebGameApp";
import { miaUser, page, post } from "./postFixtures";
import { reply, socialPost } from "./postReplyFixtures";
import { currentLocation, LocationProbe, makeClient } from "./postRender";

/** F048 section 0.12: the four opt-out pages, reached by a counting (PUSH) navigation inside the real Layout. */

const DOT = String.fromCharCode(0xb7);

function Go({ to }: { to: string }) {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(to)}>
      Go
    </button>
  );
}

function renderApp(client: ApiClient, to: string) {
  render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
      <MemoryRouter initialEntries={["/about"]}>
        <WebGameRoutes />
        <LocationProbe />
        <Go to={to} />
      </MemoryRouter>
    </WebGameProviders>,
  );
}

async function go() {
  await act(async () => {});
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Go" })));
}

const announcer = () => document.getElementById("pf-route-announcer")!;
const mainH1 = () => document.querySelector<HTMLElement>("#pf-main h1");

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn() as unknown as Element["scrollIntoView"];
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

describe("Route focus opt-outs (F048)", () => {
  it("Help ?topic=posts from another page: the topic heading is focused and Help is announced", async () => {
    renderApp(makeClient(null), "/help?topic=posts");
    await go();
    expect(currentLocation()).toBe("/help?topic=posts");
    const h2 = document.getElementById("help-posts")!;
    await waitFor(() => expect(document.activeElement).toBe(h2));
    await waitFor(() => expect(announcer().textContent).toBe("Help"));
    expect(document.activeElement).toBe(h2);
    expect(mainH1()!.hasAttribute("tabindex")).toBe(false);
  });

  it("Help without a topic: the h1 is focused, nothing announced", async () => {
    renderApp(makeClient(null), "/help");
    await go();
    await waitFor(() => expect(document.activeElement).toBe(mainH1()));
    expect(mainH1()!.textContent).toBe("Help");
    await new Promise((r) => setTimeout(r, 150));
    expect(announcer().textContent).toBe("");
  });

  it("PostPage ?reply=: the reply is focused and the title announced", async () => {
    const client = makeClient(null);
    vi.spyOn(client, "getPost").mockResolvedValue(socialPost("p1", { replyCount: 2 }));
    vi.spyOn(client, "listUserPosts").mockResolvedValue(page([], 0));
    vi.spyOn(client, "listPostReplies").mockImplementation(async (): Promise<Page<PostReply>> => ({ items: [reply("r1"), reply("r2")], total: 2, page: 1, perPage: 200 }));
    renderApp(client, "/p/p1?reply=r1");
    await go();
    const r1 = await waitFor(() => {
      const el = document.getElementById("reply-r1");
      expect(el).not.toBeNull();
      return el!;
    });
    await waitFor(() => expect(document.activeElement).toBe(r1));
    await waitFor(() => expect(announcer().textContent).toBe("Post by Mia"));
    expect(document.activeElement).toBe(r1);
  });

  it("GamePage ?comment=: the comment is focused and the title announced", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { code: "not_found", message: "nope" } }), { status: 404 }));
    const client = new ApiClient({ baseUrl: "http://api.test", fetch: fetchMock as unknown as typeof fetch });
    const game: Game = {
      id: "g1",
      title: "Space Dodge",
      description: "",
      tags: [],
      owner: { id: "u1", username: "ana", displayName: "Ana", avatarUrl: null },
      thumbnailUrl: null,
      plays: 0,
      ratingAvg: 0,
      ratingCount: 0,
      published: true,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-03-01T00:00:00Z",
      favorites: 0,
      playsWeek: 0,
      width: 320,
      height: 240,
      version: 4,
      entry: "main.js",
      playUrl: "/play/g1",
      myRating: null,
      isOwner: false,
      isFavorite: false,
      achievements: [],
      leaderboard: { order: "desc", format: "number", label: "" },
    };
    const cm = (id: string): CommentThread => {
      const c: Comment = {
        id,
        gameId: "g1",
        author: { id: "u2", username: "alice", displayName: "Alice", avatarUrl: null },
        body: `Body ${id}`,
        createdAt: "2026-11-15T10:00:00Z",
        parentId: null,
        replyTo: null,
        isCreator: false,
        hearts: 0,
        myHeart: false,
        creatorHeart: false,
        canDelete: false,
      };
      return { ...c, replies: [], replyCount: 0 };
    };
    vi.spyOn(client, "getGame").mockResolvedValue(game);
    vi.spyOn(client, "listComments").mockResolvedValue({ items: [cm("c1"), cm("c2")], total: 2, totalAll: 2, page: 1, perPage: 20 });
    vi.spyOn(client, "getComment").mockResolvedValue({ comment: cm("c2"), thread: cm("c2") });
    renderApp(client, "/games/g1?comment=c2");
    await go();
    await waitFor(() => expect(document.activeElement?.id).toBe("comment-c2"));
    await waitFor(() => expect(announcer().textContent).toBe("Space Dodge"));
    expect(document.activeElement?.id).toBe("comment-c2");
    expect(mainH1()!.hasAttribute("tabindex")).toBe(false);
  });

  it("deleting a post on its permalink: the Posts heading is focused and the section announced", async () => {
    const client = makeClient(miaUser);
    vi.spyOn(client, "getPost").mockResolvedValue(post("p1", { canDelete: true }));
    const del = vi.spyOn(client, "deletePost").mockResolvedValue(undefined);
    vi.spyOn(client, "getUser").mockResolvedValue({
      user: miaUser,
      games: [],
      gamesTotal: 0,
      followers: 0,
      following: 0,
      isFollowing: false,
      stats: { plays: 0, achievements: 0, screenshots: 0, collections: 0, posts: 0 },
    });
    vi.spyOn(client, "listUserPosts").mockResolvedValue(page([], 0));
    vi.spyOn(client, "listUserAchievements").mockResolvedValue([]);
    renderApp(client, "/p/p1");
    await waitFor(() => expect(client.me).toHaveBeenCalled());
    await go();
    await waitFor(() => expect(mainH1()?.textContent).toBe("Post by Mia"));
    await waitFor(() => expect(document.activeElement).toBe(mainH1()));
    fireEvent.click(screen.getByRole("button", { name: /^Delete post by / }));
    await act(async () => {
      fireEvent.click(within(screen.getByRole("dialog", { name: "Delete this post?" })).getByRole("button", { name: "Delete" }));
    });
    expect(del).toHaveBeenCalledWith("p1");
    await waitFor(() => expect(currentLocation()).toBe("/u/mia/posts"));
    const heading = await screen.findByRole("heading", { level: 2, name: "Posts" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    await waitFor(() => expect(announcer().textContent).toBe(`Posts ${DOT} Mia`));
    expect(document.activeElement).toBe(heading);
  });
});
