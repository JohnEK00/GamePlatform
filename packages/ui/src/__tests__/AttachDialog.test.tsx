// F039 (folded into F038, spec section 0.13): the attach dialog, driven through the composer. Kept ASCII-only.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { CollectionSummary, Game, GameSummary, ListGamesQuery, Page, SearchQuery } from "../api/types";
import { PostComposer } from "../components/PostComposer";
import { collection, game, mine, summary } from "./collectionFixtures";
import { miaRef, miaUser, page, post } from "./postFixtures";
import { currentLocation, makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const LQ = String.fromCodePoint(0x201c);
const RQ = String.fromCodePoint(0x201d);
const ELLIPSIS = String.fromCodePoint(0x2026);
const DOT = String.fromCodePoint(0xb7);

type Opts = {
  own?: GameSummary[];
  favs?: GameSummary[];
  search?: (q: ListGamesQuery, signal?: AbortSignal) => Promise<Page<GameSummary>>;
  cols?: ReturnType<typeof mine>[];
  searchCols?: (q: SearchQuery, signal?: AbortSignal) => Promise<Page<CollectionSummary>>;
  url?: string;
  initialAttach?: { type: "game" | "collection"; id: string } | null;
};

async function setup(o: Opts = {}) {
  const client = makeClient(miaUser);
  const listGames = vi.spyOn(client, "listGames").mockImplementation(async (q: ListGamesQuery = {}, signal?: AbortSignal) => {
    if (q.owner === "me") return page(o.own ?? []);
    return o.search ? o.search(q, signal) : page([]);
  });
  vi.spyOn(client, "listMyFavorites").mockResolvedValue(page(o.favs ?? []));
  const listMyCollections = vi.spyOn(client, "listMyCollections").mockResolvedValue(o.cols ?? []);
  const searchCollections = vi
    .spyOn(client, "searchCollections")
    .mockImplementation(async (q: SearchQuery, signal?: AbortSignal) => (o.searchCols ? o.searchCols(q, signal) : page([])));
  vi.spyOn(client, "getGame").mockResolvedValue({ ...game("g1", "Space Dodge"), width: 640, height: 360 } as Game);
  vi.spyOn(client, "getCollection").mockResolvedValue(collection());
  const create = vi.spyOn(client, "createPost").mockImplementation(async (req) => post("new", { body: req.body, author: miaRef, canDelete: true }));
  await renderWith(client, <PostComposer initialAttach={o.initialAttach ?? null} />, o.url ?? "/u/mia/posts", miaUser);
  const form = screen.getByRole("form", { name: "New post" });
  const input = screen.getByLabelText("Post text") as HTMLTextAreaElement;
  const attachBtn = () => within(form).getByRole("button", { name: /Attach|Change attachment/ });
  const open = async () => {
    const b = attachBtn();
    b.focus();
    await act(async () => {
      fireEvent.click(b);
    });
    return screen.getByRole("dialog", { name: "Attach a game or collection" });
  };
  return { client, listGames, listMyCollections, searchCollections, create, form, input, attachBtn, open };
}

const rowTitles = (root: HTMLElement) => Array.from(root.querySelectorAll(".pf-attach-row strong")).map((s) => s.textContent);
const typeQuery = async (el: HTMLElement, value: string) => {
  await act(async () => {
    fireEvent.change(el, { target: { value } });
  });
};
const advance = async (ms: number) => {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await act(async () => {});
};

describe("AttachDialog: structure", () => {
  it("the Attach button, the dialog, the title, the tabs and the focused games search", async () => {
    const { attachBtn, open } = await setup({ own: [game("g1", "Space Dodge", { owner: miaRef })] });
    expect(attachBtn().getAttribute("aria-haspopup")).toBe("dialog");
    const d = await open();
    expect(d.className).toBe("pf-modal pf-attach-dialog");
    expect(d.getAttribute("aria-modal")).toBe("true");
    expect(d.querySelector("h2")!.textContent).toBe("Attach a game or collection");
    const tablist = within(d).getByRole("tablist", { name: "Attachment type" });
    expect(within(tablist).getAllByRole("tab").map((t) => [t.textContent, t.id, t.getAttribute("aria-selected")])).toEqual([
      ["Games", "pf-attach-tab-games", "true"],
      ["Collections", "pf-attach-tab-collections", "false"],
    ]);
    const search = within(d).getByRole("searchbox", { name: "Search games" });
    expect(search.getAttribute("placeholder")).toBe(`Search published games${ELLIPSIS}`);
    expect(search.className).toBe("pf-input");
    expect(document.activeElement).toBe(search);
  });

  it("the Games tab without a query: Your games (published only) and Your favorites (no duplicates)", async () => {
    const { open, listGames, client } = await setup({
      own: [game("g1", "Space Dodge", { owner: miaRef }), game("g2", "Draft Game", { owner: miaRef, published: false })],
      favs: [game("g1", "Space Dodge", { owner: miaRef }), game("g3", "Kiln Clash"), game("g4", "Hidden", { published: false })],
    });
    const d = await open();
    expect(listGames).toHaveBeenCalledWith({ owner: "me", sort: "new", perPage: 24 });
    expect(client.listMyFavorites).toHaveBeenCalledWith({ perPage: 24 });
    const headings = Array.from(d.querySelectorAll("h3")).map((h) => h.textContent);
    expect(headings).toEqual(["Your games", "Your favorites"]);
    const lists = d.querySelectorAll<HTMLElement>("ul.pf-attach-list");
    expect(rowTitles(lists[0])).toEqual(["Space Dodge"]);
    expect(rowTitles(lists[1])).toEqual(["Kiln Clash"]);
    const row = lists[1].querySelector("li.pf-attach-row")!;
    expect(row.querySelector(".pf-muted.pf-small")!.textContent).toBe("by Sam");
    expect(row.querySelector("img")!.getAttribute("alt")).toBe("");
    const btn = within(row).getByRole("button", { name: "Attach Kiln Clash" });
    expect(btn.textContent).toBe("Attach");
    expect(btn.className).toBe("pf-btn pf-btn--sm");
  });

  it("both lists empty: the search prompt; an empty list hides its heading", async () => {
    const { open } = await setup();
    const d = await open();
    expect(within(d).getByText("Search for a game to attach.").className).toBe("pf-muted");
    expect(d.querySelector("h3")).toBeNull();
  });
});

describe("AttachDialog: game search", () => {
  it("typing `kiln` waits 300 ms, calls listGames with relevance, and aborts the previous request", async () => {
    const signals: AbortSignal[] = [];
    const { open, listGames } = await setup({
      search: (q, signal) => {
        signals.push(signal!);
        return q.q === "kiln" ? Promise.resolve(page([game("g3", "Kiln Clash")])) : new Promise(() => {});
      },
    });
    const d = await open();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const search = within(d).getByRole("searchbox", { name: "Search games" });
    const searched = () => listGames.mock.calls.filter(([q]) => q?.owner !== "me");
    await typeQuery(search, "ki");
    await advance(299);
    expect(searched()).toHaveLength(0);
    await advance(1);
    expect(searched().map(([q]) => q)).toEqual([{ q: "ki", sort: "relevance", perPage: 10 }]);
    await typeQuery(search, " kiln ");
    expect(signals[0].aborted).toBe(true);
    await advance(300);
    expect(searched().map(([q]) => q)[1]).toEqual({ q: "kiln", sort: "relevance", perPage: 10 });
    expect(rowTitles(d)).toEqual(["Kiln Clash"]);
    expect(d.querySelector("h3")).toBeNull();
  });

  it("no match: the text with curly quotes", async () => {
    const { open } = await setup({ search: () => Promise.resolve(page([])) });
    const d = await open();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await typeQuery(within(d).getByRole("searchbox", { name: "Search games" }), "zzz");
    await advance(300);
    expect(within(d).getByText(`No games match ${LQ}zzz${RQ}.`)).toBeTruthy();
  });

  it("a 503: `Search is busy; try again in a moment.` with Retry", async () => {
    let fail = true;
    const { open } = await setup({
      search: () => (fail ? Promise.reject(new ApiError("unavailable", "busy", 503, 5)) : Promise.resolve(page([game("g3", "Kiln Clash")]))),
    });
    const d = await open();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await typeQuery(within(d).getByRole("searchbox", { name: "Search games" }), "kiln");
    await advance(300);
    expect(within(d).getByText("Search is busy; try again in a moment.")).toBeTruthy();
    fail = false;
    await act(async () => {
      fireEvent.click(within(d).getByRole("button", { name: "Retry" }));
    });
    await advance(0);
    expect(rowTitles(d)).toEqual(["Kiln Clash"]);
  });

  it("another error shows the message with Retry", async () => {
    const { open } = await setup({ search: () => Promise.reject(new ApiError("internal", "Server exploded", 500)) });
    const d = await open();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await typeQuery(within(d).getByRole("searchbox", { name: "Search games" }), "kiln");
    await advance(300);
    expect(within(d).getByText("Server exploded")).toBeTruthy();
    expect(within(d).getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});

describe("AttachDialog: collections", () => {
  it("lists public collections only, with the private note; its search calls searchCollections", async () => {
    const { open, searchCollections } = await setup({
      cols: [mine("c1", "Cozy games", { gameCount: 1 }), mine("c2", "Secret", { visibility: "private" })],
      searchCols: () => Promise.resolve(page([summary("c9", "Puzzle picks", { gameCount: 5 })])),
    });
    const d = await open();
    await act(async () => {
      fireEvent.click(within(d).getByRole("tab", { name: "Collections" }));
    });
    const search = within(d).getByRole("searchbox", { name: "Search collections" });
    expect(search.getAttribute("placeholder")).toBe(`Search public collections${ELLIPSIS}`);
    expect(document.activeElement).toBe(search);
    expect(d.querySelector("h3")!.textContent).toBe("Your collections");
    expect(rowTitles(d)).toEqual(["Cozy games"]);
    expect(d.querySelector(".pf-attach-row .pf-muted.pf-small")!.textContent).toBe(`1 game ${DOT} by Ana`);
    expect(within(d).getByRole("button", { name: "Attach Cozy games" })).toBeTruthy();
    expect(within(d).getByText("Private collections can't be attached.")).toBeTruthy();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await typeQuery(search, "puzzle");
    await advance(300);
    expect(searchCollections).toHaveBeenCalledTimes(1);
    expect(searchCollections.mock.calls[0][0]).toEqual({ q: "puzzle", perPage: 10 });
    expect(rowTitles(d)).toEqual(["Puzzle picks"]);
    expect(d.querySelector(".pf-attach-row .pf-muted.pf-small")!.textContent).toBe(`5 games ${DOT} by Ana`);
  });

  it("no public collections: the hint; a collection search without results", async () => {
    const { open } = await setup({ cols: [mine("c2", "Secret", { visibility: "private" })] });
    const d = await open();
    await act(async () => {
      fireEvent.click(within(d).getByRole("tab", { name: "Collections" }));
    });
    expect(within(d).getByText("You have no public collections. Make one public on its page to attach it.")).toBeTruthy();
    expect(within(d).queryByText("Private collections can't be attached.")).toBeNull();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await typeQuery(within(d).getByRole("searchbox", { name: "Search collections" }), "zzz");
    await advance(300);
    expect(within(d).getByText(`No collections match ${LQ}zzz${RQ}.`)).toBeTruthy();
  });
});

describe("AttachDialog: choosing", () => {
  it("Attach sets the attachment, closes, focuses the textarea and removes ?attach; the post sends gameId", async () => {
    const { open, form, input, create, attachBtn } = await setup({
      favs: [game("g3", "Kiln Clash")],
      url: "/u/mia/posts?attach=game:g1&x=1",
      initialAttach: { type: "game", id: "g1" },
    });
    expect(form.querySelector("a.pf-post-attachment")!.textContent).toContain("Space Dodge");
    const d = await open();
    await act(async () => {
      fireEvent.click(within(d).getByRole("button", { name: "Attach Kiln Clash" }));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(input);
    expect(currentLocation()).toBe("/u/mia/posts?x=1");
    expect(form.querySelector("a.pf-post-attachment")!.getAttribute("href")).toBe("/games/g3");
    expect(attachBtn().textContent).toBe(`${String.fromCodePoint(0x1f4ce)} Change attachment`);
    fireEvent.change(input, { target: { value: "Try it" } });
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(create).toHaveBeenCalledWith({ body: "Try it", gameId: "g3" });
  });

  it("the current attachment's button reads Attached and does nothing", async () => {
    const { open } = await setup({
      favs: [game("g1", "Space Dodge"), game("g3", "Kiln Clash")],
      url: "/u/mia/posts?attach=game:g1",
      initialAttach: { type: "game", id: "g1" },
    });
    const d = await open();
    const attached = within(d).getByRole("button", { name: "Attached: Space Dodge" });
    expect(attached.textContent).toBe("Attached");
    expect(attached.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(attached);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("opens on Collections when a collection is attached", async () => {
    const { open } = await setup({ cols: [mine("c1", "Cozy games")], url: "/u/mia/posts?attach=collection:c1", initialAttach: { type: "collection", id: "c1" } });
    const d = await open();
    expect(within(d).getByRole("tab", { name: "Collections" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(within(d).getByRole("searchbox", { name: "Search collections" }));
    expect(within(d).getByRole("button", { name: "Attached: Cozy games" }).textContent).toBe("Attached");
  });

  it("Cancel and Escape close it and focus returns to Attach", async () => {
    const { open, attachBtn } = await setup();
    let d = await open();
    await act(async () => {
      fireEvent.click(within(d).getByRole("button", { name: "Cancel" }));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(attachBtn());
    d = await open();
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(attachBtn());
  });
});
