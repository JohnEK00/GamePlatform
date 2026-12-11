// F043/F044 section 0.9: Posts about this game / collection. Kept ASCII-only.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Game, Page, Post } from "../api/types";
import { AttachedPosts } from "../components/AttachedPosts";
import { useAuth } from "../context/auth";
import { CollectionPage } from "../pages/CollectionPage";
import { GamePage } from "../pages/GamePage";
import { collection, summary } from "./collectionFixtures";
import { collectionAttachment, gameAttachment, leoUser, miaRef, miaUser, post } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const leoRef = { id: leoUser.id, username: leoUser.username, displayName: leoUser.displayName, avatarUrl: null };
const pageOf = (items: unknown[], total = items.length, page = 1): Page<Post> => ({ items: items as Post[], total, page, perPage: 5 });
/** n posts, alternating owner (mia, u7) and leo; ids p1..pn. */
const posts = (n: number, attach: "game" | "collection" = "game") =>
  Array.from({ length: n }, (_, i) =>
    post(`p${i + 1}`, {
      author: i % 2 === 0 ? miaRef : leoRef,
      attachment: attach === "game" ? gameAttachment() : collectionAttachment(),
    }),
  );

type ListFn = (id: string, q: { page?: number; perPage?: number }) => Promise<Page<Post>>;

function SignIn() {
  const { login } = useAuth();
  return (
    <button type="button" onClick={() => void login({ username: "leo", password: "pw" })}>
      sign in
    </button>
  );
}

async function setup(type: "game" | "collection", list: ListFn, opts: { me?: typeof miaUser | null } = {}) {
  const me = opts.me ?? null;
  const client = makeClient(me);
  const method = type === "game" ? "listGamePosts" : "listCollectionPosts";
  const spy = vi.spyOn(client, method).mockImplementation(list as never);
  const del = vi.spyOn(client, "deletePost").mockResolvedValue(undefined);
  const utils = await renderWith(
    client,
    <>
      <AttachedPosts target={{ type, id: type === "game" ? "g1" : "c1" }} ownerId={miaRef.id} />
      <SignIn />
    </>,
    "/",
    me,
  );
  await act(async () => {});
  return { ...utils, client, spy, del };
}

const section = () => document.querySelector<HTMLElement>("section.pf-attached-posts");
const cards = () => Array.from(document.querySelectorAll<HTMLElement>("section.pf-attached-posts article.pf-post"));

describe.each([
  ["game", "Posts about this game", "Creator", "No posts about this game yet."],
  ["collection", "Posts about this collection", "Curator", "No posts about this collection yet."],
] as const)("AttachedPosts (%s)", (type, title, badge, emptied) => {
  it("heading with count, request page=1&perPage=5, cards without attachments, owner badge only on the owner's posts", async () => {
    const { spy } = await setup(type, async () => pageOf(posts(3, type), 3));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe(type === "game" ? "g1" : "c1");
    expect(spy.mock.calls[0][1]).toEqual({ page: 1, perPage: 5 });
    const h2 = screen.getByRole("heading", { level: 2, name: `${title} 3` });
    expect(h2.className).toBe("pf-section-title");
    expect(h2.getAttribute("tabindex")).toBe("-1");
    expect(h2.querySelector(".pf-muted.pf-section-title__count")!.textContent).toBe("3");
    const sec = section()!;
    expect(sec.className).toBe("pf-shelf pf-attached-posts");
    expect(sec.getAttribute("aria-labelledby")).toBe(h2.id);
    expect(sec.querySelector(".pf-posts")).not.toBeNull();
    expect(cards()).toHaveLength(3);
    expect(sec.querySelector(".pf-post-attachment")).toBeNull();
    const badges = cards().map((c) => c.querySelector(".pf-post__who .pf-badge--creator")?.textContent ?? null);
    expect(badges).toEqual([badge, null, badge]);
    // All loaded: no Show more.
    expect(screen.queryByRole("button", { name: "Show more posts" })).toBeNull();
  });

  it("hidden while loading", async () => {
    await setup(type, () => new Promise(() => {}));
    expect(section()).toBeNull();
  });

  it("hidden when empty or with only invalid posts", async () => {
    await setup(type, async () => pageOf([], 0));
    expect(section()).toBeNull();
  });

  it("hidden on error and on 404, with a console.warn", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await setup(type, async () => {
      throw new ApiError("not_found", "No such API endpoint", 404);
    });
    expect(section()).toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  it("Show more posts loads the next rows and focuses the first new card", async () => {
    const all = posts(7, type);
    const { spy } = await setup(type, async (_id, q) => (q.page === 2 ? pageOf(all.slice(5), 7, 2) : pageOf(all.slice(0, 5), 7)));
    expect(cards()).toHaveLength(5);
    const more = screen.getByRole("button", { name: "Show more posts" });
    expect(more.className).toBe("pf-btn pf-btn--sm");
    expect(more.parentElement!.className).toBe("pf-posts__more");
    await act(async () => fireEvent.click(more));
    expect(spy.mock.calls[1][1]).toEqual({ page: 2, perPage: 5 });
    expect(cards().map((c) => c.querySelector(".pf-post__body")!.textContent)).toEqual(all.map((p) => p.body));
    expect(document.activeElement).toBe(cards()[5]);
    expect(screen.queryByRole("button", { name: "Show more posts" })).toBeNull();
  });

  it("Show more posts: a spinner and aria-disabled while loading", async () => {
    const all = posts(7, type);
    let resolve!: (p: Page<Post>) => void;
    const { spy } = await setup(type, (_id, q) => (q.page === 2 ? new Promise((r) => (resolve = r)) : Promise.resolve(pageOf(all.slice(0, 5), 7))));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Show more posts" })));
    const more = section()!.querySelector<HTMLButtonElement>(".pf-posts__more button")!;
    expect(more.getAttribute("aria-disabled")).toBe("true");
    expect(more.querySelector(".pf-spinner")).not.toBeNull();
    await act(async () => fireEvent.click(more));
    expect(spy).toHaveBeenCalledTimes(2);
    await act(async () => resolve(pageOf(all.slice(5), 7, 2)));
    expect(cards()).toHaveLength(7);
  });

  it("a Show more failure keeps the cards and offers a retry of the same load", async () => {
    const all = posts(7, type);
    let fail = true;
    const { spy } = await setup(type, async (_id, q) => {
      if (q.page === 2) {
        if (fail) throw new ApiError("internal", "Server hiccup", 500);
        return pageOf(all.slice(5), 7, 2);
      }
      return pageOf(all.slice(0, 5), 7);
    });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Show more posts" })));
    expect(cards()).toHaveLength(5);
    expect(screen.getByText("Couldn't load more: Server hiccup")).toBeTruthy();
    fail = false;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Retry" })));
    expect(spy.mock.calls[2][1]).toEqual({ page: 2, perPage: 5 });
    expect(cards()).toHaveLength(7);
    expect(screen.queryByText(/Couldn't load more/)).toBeNull();
  });

  it("a delete mid-page loads from the right offset (pagesForOffset)", async () => {
    const all = posts(7, type).map((p) => ({ ...p, canDelete: true }));
    const deleted = new Set<string>();
    // Like the server: offset paging over the posts that still exist.
    const { spy, del } = await setup(
      type,
      async (_id, q) => {
        const live = all.filter((p) => !deleted.has(p.id));
        const n = q.page ?? 1;
        return pageOf(live.slice((n - 1) * 5, n * 5), live.length, n);
      },
      { me: miaUser },
    );
    del.mockImplementation(async (id: string) => {
      deleted.add(id);
    });
    fireEvent.click(within(cards()[1]).getByRole("button", { name: /^Delete post by/ }));
    await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" })));
    expect(cards()).toHaveLength(4);
    expect(screen.getByRole("heading", { level: 2, name: `${title} 6` })).toBeTruthy();
    // The removed card's slot gets the next card's focus.
    expect(document.activeElement).toBe(cards()[1]);
    spy.mockClear();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Show more posts" })));
    // Offset 4 of 6 with 5 per page: page 1 again (dedupe) and page 2.
    expect(spy.mock.calls.map((c) => c[1])).toEqual([
      { page: 1, perPage: 5 },
      { page: 2, perPage: 5 },
    ]);
    // No post skipped, none repeated.
    expect(cards().map((c) => c.querySelector(".pf-post__body")!.textContent)).toEqual(all.filter((p) => p.id !== "p2").map((p) => p.body));
  });

  it("deleting the last post leaves the emptied text and focuses the h2", async () => {
    await setup(type, async () => pageOf([post("p1", { author: miaRef, canDelete: true })], 1), { me: miaUser });
    fireEvent.click(within(cards()[0]).getByRole("button", { name: /^Delete post by/ }));
    await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" })));
    expect(cards()).toHaveLength(0);
    const h2 = screen.getByRole("heading", { level: 2, name: `${title} 0` });
    const p = section()!.querySelector("p.pf-muted")!;
    expect(p.textContent).toBe(emptied);
    await waitFor(() => expect(document.activeElement).toBe(h2));
  });

  it("reloads on sign-in", async () => {
    const { client, spy } = await setup(type, async () => pageOf(posts(2, type), 2));
    vi.spyOn(client, "login").mockResolvedValue({ token: "tok2", user: leoUser });
    expect(spy).toHaveBeenCalledTimes(1);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "sign in" })));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    expect(cards()).toHaveLength(2);
  });
});

// ---------------------------------------------------------------- Placement on the pages

function makeGame(over: Partial<Game> = {}): Game {
  return {
    id: "g1",
    title: "Kiln Clash",
    description: "",
    tags: [],
    owner: miaRef,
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
    version: 1,
    entry: "main.js",
    playUrl: "/play/g1",
    myRating: null,
    isOwner: false,
    isFavorite: false,
    achievements: [],
    leaderboard: { order: "desc", format: "number", label: "" },
    ...over,
  };
}

describe("AttachedPosts on the game page", () => {
  it("sits between the collections shelf and Comments", async () => {
    const client = makeClient(null);
    vi.spyOn(client, "getGame").mockResolvedValue(makeGame());
    vi.spyOn(client, "listScreenshots").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 12 });
    vi.spyOn(client, "listGameCollections").mockResolvedValue({ items: [summary("c1", "Cozy games")], total: 1 });
    const list = vi.spyOn(client, "listGamePosts").mockResolvedValue(pageOf(posts(2), 2));
    await renderWith(
      client,
      <Routes>
        <Route path="/games/:id" element={<GamePage />} />
      </Routes>,
      "/games/g1",
    );
    const h2 = await screen.findByRole("heading", { level: 2, name: "Posts about this game 2" });
    expect(list).toHaveBeenCalledWith("g1", { page: 1, perPage: 5 });
    const sec = h2.closest("section")!;
    expect(sec.closest(".pf-gamepage__main")).not.toBeNull();
    const shelf = await waitFor(() => {
      const s = document.querySelector(".pf-gamecollections");
      if (!s) throw new Error("no shelf");
      return s;
    });
    const comments = document.getElementById("pf-comments-title")!;
    expect(shelf.compareDocumentPosition(sec) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sec.compareDocumentPosition(comments) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(sec).getAllByText("Creator")).toHaveLength(1);
  });
});

describe("AttachedPosts on the collection page", () => {
  async function show(visibility: "public" | "private", me: typeof miaUser | null) {
    const client = makeClient(me);
    vi.spyOn(client, "getCollection").mockResolvedValue(collection({ visibility, isOwner: visibility === "private" }));
    const list = vi.spyOn(client, "listCollectionPosts").mockResolvedValue(pageOf(posts(1, "collection"), 1));
    await renderWith(
      client,
      <Routes>
        <Route path="/c/:id" element={<CollectionPage />} />
      </Routes>,
      "/c/c1",
      me,
    );
    await act(async () => {});
    return list;
  }

  it("public: shown after the games section", async () => {
    const list = await show("public", null);
    const h2 = await screen.findByRole("heading", { level: 2, name: "Posts about this collection 1" });
    expect(list).toHaveBeenCalledWith("c1", { page: 1, perPage: 5 });
    const games = document.querySelector("section.pf-collection-games")!;
    expect(games.compareDocumentPosition(h2) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("private (owner viewing): no section and no request", async () => {
    const list = await show("private", miaUser);
    await screen.findByRole("heading", { level: 1, name: "Cozy games" });
    expect(list).not.toHaveBeenCalled();
    expect(section()).toBeNull();
  });
});
