// F033 /search. Kept ASCII-only: typographic characters are built with String.fromCodePoint.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { Route, Routes, useNavigationType } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { CollectionSummary, GameSummary, ListGamesQuery, Page, PersonResult, SearchCounts, SearchQuery, TagCount, TagSearchQuery } from "../api/types";
import { useAuth } from "../context/auth";
import { FollowButton } from "../components/Follow";
import { SearchPage } from "../pages/SearchPage";
import { RECENT_SEARCHES_KEY } from "../search";
import { WebGameRoutes } from "../WebGameApp";
import { viewer } from "./creatorFixtures";
import { currentLocation, makeClient, renderWith } from "./postRender";
import { counts, pageOf, person, searchCollection, searchGame } from "./searchFixtures";

const LQ = String.fromCodePoint(0x201c);
const RQ = String.fromCodePoint(0x201d);
const DOT = String.fromCodePoint(0xb7);
const ARROW = String.fromCodePoint(0x2192);
const ELLIPSIS = String.fromCodePoint(0x2026);
const NDASH = String.fromCodePoint(0x2013);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  document.title = "";
});

type Impl = {
  counts?: (q: string) => Promise<SearchCounts>;
  games?: (q: ListGamesQuery) => Promise<Page<GameSummary>>;
  people?: (q: SearchQuery) => Promise<Page<PersonResult>>;
  collections?: (q: SearchQuery) => Promise<Page<CollectionSummary>>;
  tags?: (q: TagSearchQuery) => Promise<Page<TagCount>>;
  listTags?: () => Promise<TagCount[]>;
};

const popularTags = (n = 14): TagCount[] => Array.from({ length: n }, (_, i) => ({ tag: `tag${i}`, count: 20 - i }));

function NavType() {
  return <p data-testid="navtype">{useNavigationType()}</p>;
}

function SignIn() {
  const { login } = useAuth();
  return (
    <button type="button" onClick={() => void login({ login: "bob", password: "pw" })}>
      Sign in now
    </button>
  );
}

async function setup(url: string, impl: Impl = {}, opts: { signedIn?: boolean; extra?: ReactNode } = {}) {
  const me = opts.signedIn ? viewer : null;
  const client = makeClient(me);
  const spies = {
    counts: vi.spyOn(client, "getSearchCounts").mockImplementation(impl.counts ?? (async (q) => counts(3, 1, 0, 2, q))),
    games: vi
      .spyOn(client, "listGames")
      .mockImplementation(impl.games ?? (async () => pageOf<GameSummary>([searchGame("g1", "Dodge"), searchGame("g2", "Dodgeball"), searchGame("g3", "Space Dodge")], 3))),
    people: vi.spyOn(client, "searchPeople").mockImplementation(impl.people ?? (async () => pageOf<PersonResult>([person("mia")], 1))),
    collections: vi.spyOn(client, "searchCollections").mockImplementation(impl.collections ?? (async () => pageOf<CollectionSummary>([searchCollection("c1", "Cozy games")], 1))),
    tags: vi.spyOn(client, "searchTags").mockImplementation(
      impl.tags ??
        (async () =>
          pageOf<TagCount>(
            [
              { tag: "puzzle", count: 12 },
              { tag: "arcade", count: 1 },
            ],
            2,
            1,
            100,
          )),
    ),
    listTags: vi.spyOn(client, "listTags").mockImplementation(impl.listTags ?? (async () => popularTags())),
  };
  const tree = (
    <Routes>
      <Route
        path="/search"
        element={
          <>
            <SearchPage />
            {opts.extra}
            <NavType />
          </>
        }
      />
      <Route path="*" element={<p>elsewhere</p>} />
    </Routes>
  );
  const utils = await renderWith(client, tree, url, me);
  return { client, ...spies, ...utils };
}

const input = () => document.getElementById("pf-search-page-input") as HTMLInputElement;
const status = () => document.querySelector(".pf-search-page > p[role='status']") as HTMLElement;
const summary = () => document.getElementById("pf-search-summary");
const tabs = () => screen.getByRole("navigation", { name: "Result types" });
const tabLinks = () => Array.from(tabs().querySelectorAll("a"));
const submitField = async (value: string) => {
  fireEvent.change(input(), { target: { value } });
  await act(async () => fireEvent.submit(input().closest("form")!));
  await act(async () => {});
};

describe("SearchPage (F033): start state", () => {
  it("/search: h1, focused field, hint, recent searches, popular tags, no search calls, title", async () => {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(["dodge", "mia"]));
    const s = await setup("/search");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Search");
    expect(document.title).toBe(`Search ${DOT} Pixelforge Arcade`);

    const form = screen.getByRole("search", { name: "Search the arcade" });
    expect(form.className).toBe("pf-search-page__form");
    const field = input();
    expect(field.type).toBe("search");
    expect(field.maxLength).toBe(100);
    expect(field.getAttribute("autocomplete")).toBe("off");
    expect(field.getAttribute("enterkeyhint")).toBe("search");
    expect(field.placeholder).toBe(`Search games, people, collections and tags${ELLIPSIS}`);
    expect(screen.getByLabelText("Search games, people, collections and tags")).toBe(field);
    expect(within(form).getByRole("button", { name: "Search" }).className).toBe("pf-btn pf-btn--primary");
    expect(document.activeElement).toBe(field);
    expect(screen.getByText("Type a game title, a creator's name, a collection or a tag.").className).toBe("pf-muted");

    expect(screen.getByRole("heading", { level: 2, name: "Recent searches" }).id).toBe("pf-search-recent-title");
    const list = screen.getByRole("list", { name: "Recent searches" });
    expect(list.className).toBe("pf-search__recent");
    expect(Array.from(list.querySelectorAll("a")).map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["dodge", "/search?q=dodge"],
      ["mia", "/search?q=mia"],
    ]);
    expect(within(list).getByRole("button", { name: "Remove dodge from recent searches" }).className).toBe("pf-iconbtn");
    expect(screen.getByRole("button", { name: "Clear" }).className).toBe("pf-btn pf-btn--ghost pf-btn--sm");

    const pop = screen.getByRole("heading", { level: 2, name: "Popular tags" }).parentElement!;
    const chips = Array.from(pop.querySelectorAll<HTMLAnchorElement>("a.pf-chip"));
    expect(chips).toHaveLength(12);
    expect(chips[0].textContent).toBe("#tag0");
    expect(chips[0].getAttribute("href")).toBe("/browse?tag=tag0");
    expect(within(pop).getByRole("link", { name: `All tags ${ARROW}` }).getAttribute("href")).toBe("/search?type=tags");

    expect(s.counts).not.toHaveBeenCalled();
    expect(s.games).not.toHaveBeenCalled();
    expect(s.people).not.toHaveBeenCalled();
    expect(s.collections).not.toHaveBeenCalled();
    expect(s.tags).not.toHaveBeenCalled();
    expect(summary()).toBeNull();
    expect(status().textContent).toBe("");
    // Tabs without counts.
    expect(tabLinks().map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Games", "/search"],
      ["People", "/search?type=people"],
      ["Collections", "/search?type=collections"],
      ["Tags", "/search?type=tags"],
    ]);
  });

  it("no recent searches and no tags: only the hint", async () => {
    await setup("/search", { listTags: async () => [] });
    expect(screen.queryByRole("heading", { name: "Recent searches" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Popular tags" })).toBeNull();
    expect(screen.getByText("Type a game title, a creator's name, a collection or a tag.")).toBeTruthy();
  });

  it("popular tags hide on error", async () => {
    await setup("/search", {
      listTags: async () => {
        throw new Error("boom");
      },
    });
    expect(screen.queryByRole("heading", { name: "Popular tags" })).toBeNull();
  });

  it("removing entries moves focus to the next, else the previous, else the field; Clear focuses the field", async () => {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(["c", "b", "a"]));
    await setup("/search");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Remove b from recent searches" })));
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "a" }));
    expect(JSON.parse(localStorage.getItem(RECENT_SEARCHES_KEY)!)).toEqual(["c", "a"]);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Remove a from recent searches" })));
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "c" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Remove c from recent searches" })));
    expect(screen.queryByRole("heading", { name: "Recent searches" })).toBeNull();
    expect(document.activeElement).toBe(input());
  });

  it("Clear empties the list and focuses the field", async () => {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(["c", "b"]));
    await setup("/search");
    screen.getByRole("link", { name: "b" }).focus();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Clear" })));
    expect(screen.queryByRole("list", { name: "Recent searches" })).toBeNull();
    expect(localStorage.getItem(RECENT_SEARCHES_KEY)).toBeNull();
    expect(document.activeElement).toBe(input());
  });

  it("narrow layout: the field is not focused", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((q: string) => ({ matches: q === "(max-width: 860px)", media: q, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() })),
    );
    await setup("/search");
    expect(document.activeElement).not.toBe(input());
  });

  it("with a query the field is not focused on mount", async () => {
    await setup("/search?q=dodge");
    expect(document.activeElement).not.toBe(input());
  });

  it("a blocked localStorage still renders the page", async () => {
    const boom = () => {
      throw new Error("SecurityError");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(boom);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(boom);
    await setup("/search?q=dodge");
    expect(summary()!.textContent).toBe(`3 games for ${LQ}dodge${RQ}`);
  });
});

describe("SearchPage (F033): results", () => {
  it("/search?q=dodge: counts, games request, tabs, summary, status, Browse link, recent, title", async () => {
    const s = await setup("/search?q=dodge");
    expect(s.counts).toHaveBeenCalledTimes(1);
    expect(s.counts.mock.calls[0][0]).toBe("dodge");
    expect(s.games).toHaveBeenCalledTimes(1);
    expect(s.games.mock.calls[0][0]).toEqual({ q: "dodge", sort: "relevance", page: 1, perPage: 24 });
    expect(Object.keys(s.games.mock.calls[0][0]!)).toEqual(["q", "sort", "page", "perPage"]);
    expect(input().value).toBe("dodge");
    expect(screen.queryByText("Type a game title, a creator's name, a collection or a tag.")).toBeNull();

    for (const name of ["Games 3", "People 1", "Collections 0", "Tags 2"]) expect(within(tabs()).getByRole("link", { name })).toBeTruthy();
    expect(tabLinks().map((a) => a.getAttribute("aria-current"))).toEqual(["page", null, null, null]);
    expect(tabLinks()[0].className).toBe("pf-tab is-active");
    expect(tabLinks()[0].querySelector(".pf-tab__count")!.textContent).toBe("3");

    const h2 = summary()!;
    expect(h2.tagName).toBe("H2");
    expect(h2.textContent).toBe(`3 games for ${LQ}dodge${RQ}`);
    expect(h2.className).toBe("pf-section-title");
    expect(h2.getAttribute("tabindex")).toBe("-1");
    const section = h2.closest("section")!;
    expect(section.className).toBe("pf-search__results");
    expect(section.getAttribute("aria-labelledby")).toBe("pf-search-summary");
    expect(section.firstElementChild).toBe(h2);
    expect(status().textContent).toBe(`3 games for ${LQ}dodge${RQ}`);

    const more = screen.getByRole("link", { name: `Sort and filter these games in Browse ${ARROW}` });
    expect(more.getAttribute("href")).toBe("/browse?q=dodge");
    expect(more.parentElement!.className).toBe("pf-search__more");
    expect(JSON.parse(localStorage.getItem(RECENT_SEARCHES_KEY)!)).toEqual(["dodge"]);
    expect(document.title).toBe(`Search: dodge ${DOT} Pixelforge Arcade`);
    // Popular tags are not needed with results.
    expect(s.listTags).not.toHaveBeenCalled();
  });

  it("counts of 1000 show as 1k+", async () => {
    await setup("/search?q=a", { counts: async (q) => counts(1000, 0, 0, 999, q) });
    expect(within(tabs()).getByRole("link", { name: "Games 1k+" })).toBeTruthy();
    expect(within(tabs()).getByRole("link", { name: "Tags 999" })).toBeTruthy();
  });

  it("counts that fail leave the plain labels", async () => {
    await setup("/search?q=a", {
      counts: async () => {
        throw new ApiError("rate_limited", "Slow down", 429);
      },
    });
    expect(tabLinks().map((a) => a.textContent)).toEqual(["Games", "People", "Collections", "Tags"]);
    expect(summary()).not.toBeNull();
  });

  it("while loading: skeletons and Searching... in the status region", async () => {
    await setup("/search?q=dodge", { games: () => new Promise(() => {}) });
    expect(status().textContent).toBe(`Searching${ELLIPSIS}`);
    expect(document.querySelector(".pf-grid[aria-busy='true']")).not.toBeNull();
  });

  it("tab links keep q and drop page and sort", async () => {
    await setup("/search?q=dodge&type=tags&sort=name&page=2", { tags: async () => pageOf<TagCount>([{ tag: "dodge", count: 2 }], 300, 2, 100) });
    expect(tabLinks().map((a) => a.getAttribute("href"))).toEqual([
      "/search?q=dodge",
      "/search?q=dodge&type=people",
      "/search?q=dodge&type=collections",
      "/search?q=dodge&type=tags",
    ]);
    expect(tabLinks()[3].getAttribute("aria-current")).toBe("page");
  });

  it("an unknown type shows Games", async () => {
    const s = await setup("/search?q=dodge&type=PEOPLE");
    expect(tabLinks()[0].getAttribute("aria-current")).toBe("page");
    expect(s.people).not.toHaveBeenCalled();
    expect(s.games).toHaveBeenCalled();
  });

  it("a 101-character q is cut to 100 before requesting", async () => {
    const long = "x".repeat(101);
    const s = await setup(`/search?q=${long}`);
    expect(s.counts.mock.calls[0][0]).toBe("x".repeat(100));
    expect(s.games.mock.calls[0][0]!.q).toBe("x".repeat(100));
  });

  it("submitting keeps the type, drops sort and page; the same query replaces", async () => {
    const s = await setup("/search?q=dodge&type=people&page=2", { people: async (q) => pageOf<PersonResult>([person("mia")], 30, q.page) });
    input().focus();
    await submitField("  mia ");
    expect(currentLocation()).toBe("/search?q=mia&type=people");
    expect(screen.getByTestId("navtype").textContent).toBe("PUSH");
    expect(s.people.mock.calls.at(-1)![0]).toEqual({ q: "mia", page: 1, perPage: 24 });
    // Focus stays in the field, which now shows the trimmed query.
    expect(document.activeElement).toBe(input());
    expect(input().value).toBe("mia");
    await submitField("mia");
    expect(currentLocation()).toBe("/search?q=mia&type=people");
    expect(screen.getByTestId("navtype").textContent).toBe("REPLACE");
    expect(JSON.parse(localStorage.getItem(RECENT_SEARCHES_KEY)!)).toEqual(["mia", "dodge"]);
  });

  it("a blank submit goes to the start state of the same tab", async () => {
    await setup("/search?q=dodge&type=collections");
    await submitField("   ");
    expect(currentLocation()).toBe("/search?type=collections");
  });
});

describe("SearchPage (F033): people and collections", () => {
  it("people tab renders PersonRows, seeds the follow store and drops bad items", async () => {
    const s = await setup(
      "/search?q=mia&type=people",
      { people: async () => pageOf<PersonResult>([person("mia", { isFollowing: true, followers: 9, games: 2 }), null, { user: {} }, person("leo")], 4) },
      {
        signedIn: true,
        extra: (
          <div data-testid="elsewhere">
            <FollowButton username="MIA" isFollowing={false} displayName="Mia elsewhere" />
          </div>
        ),
      },
    );
    expect(s.people.mock.calls[0][0]).toEqual({ q: "mia", page: 1, perPage: 24 });
    const list = document.querySelector("ul.pf-person-list")!;
    expect(Array.from(list.querySelectorAll("article")).map((a) => a.getAttribute("aria-labelledby"))).toEqual(["person-id-mia-name", "person-id-leo-name"]);
    expect(within(list as HTMLElement).getByText(`2 games ${DOT} 9 followers`)).toBeTruthy();
    expect(summary()!.textContent).toBe(`4 people for ${LQ}mia${RQ}`);
    await waitFor(() => expect(screen.getByRole("button", { name: "Following Mia elsewhere" }).getAttribute("data-following")).toBe("true"));
  });

  it("people: one result uses the singular", async () => {
    await setup("/search?q=mia&type=people");
    expect(summary()!.textContent).toBe(`1 person for ${LQ}mia${RQ}`);
  });

  it("people skeletons while loading", async () => {
    await setup("/search?q=mia&type=people", { people: () => new Promise(() => {}) });
    const list = document.querySelector("ul.pf-person-list")!;
    expect(list.getAttribute("aria-hidden")).toBe("true");
    expect(list.querySelectorAll(".pf-person-row--skeleton")).toHaveLength(6);
  });

  it("people reload on sign-in (isFollowing is per viewer)", async () => {
    const s = await setup("/search?q=mia&type=people", {}, { extra: <SignIn /> });
    expect(s.people).toHaveBeenCalledTimes(1);
    vi.spyOn(s.client, "login").mockResolvedValue({ token: "tok2", user: viewer });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Sign in now" })));
    await act(async () => {});
    await waitFor(() => expect(s.people).toHaveBeenCalledTimes(2));
    // Counts do not depend on the viewer.
    expect(s.counts).toHaveBeenCalledTimes(1);
  });

  it("collections tab renders a CollectionGrid", async () => {
    const s = await setup("/search?q=cozy&type=collections");
    expect(s.collections.mock.calls[0][0]).toEqual({ q: "cozy", page: 1, perPage: 24 });
    const grid = document.querySelector(".pf-collection-grid")!;
    expect(grid).not.toBeNull();
    expect(within(grid as HTMLElement).getAllByText("Cozy games").length).toBeGreaterThan(0);
    expect(summary()!.textContent).toBe(`1 collection for ${LQ}cozy${RQ}`);
  });

  it("collections skeletons while loading", async () => {
    await setup("/search?q=cozy&type=collections", { collections: () => new Promise(() => {}) });
    expect(document.querySelector(".pf-collection-grid[aria-busy='true']")).not.toBeNull();
  });
});

describe("SearchPage (F033): tags", () => {
  it("empty q is the tags index: All tags with the count, Sort tags, tiles", async () => {
    const s = await setup("/search?type=tags");
    expect(s.tags.mock.calls[0][0]).toEqual({ q: undefined, sort: undefined, page: 1, perPage: 100 });
    expect(s.counts).not.toHaveBeenCalled();
    const h2 = summary()!;
    expect(h2.textContent).toBe("All tags 2");
    expect(h2.querySelector("span")!.className).toBe("pf-muted pf-section-title__count");
    const group = screen.getByRole("group", { name: "Sort tags" });
    expect(within(group).getByRole("button", { name: "Most games" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(group).getByRole("button", { name: `A${NDASH}Z` }).getAttribute("aria-pressed")).toBe("false");
    const tile = screen.getByRole("link", { name: "#puzzle 12 games" });
    expect(tile.className).toBe("pf-tag-tile");
    expect(tile.getAttribute("href")).toBe("/browse?tag=puzzle");
    expect(tile.querySelector(".pf-tag-tile__name")!.textContent).toBe("#puzzle");
    expect(tile.querySelector(".pf-tag-tile__count")!.className).toBe("pf-tag-tile__count pf-muted pf-small");
    expect(screen.getByRole("link", { name: "#arcade 1 game" })).toBeTruthy();
    expect(tile.closest("ul")!.className).toBe("pf-tag-grid");
    // The tags index is not a search: nothing is announced, and the hint shows.
    expect(status().textContent).toBe("");
    expect(screen.getByText("Type a game title, a creator's name, a collection or a tag.")).toBeTruthy();
    expect(document.activeElement).toBe(input());
  });

  it("choosing A-Z writes sort=name and drops page", async () => {
    const s = await setup("/search?type=tags&page=2", { tags: async (q) => pageOf<TagCount>([{ tag: "puzzle", count: 12 }], 300, q.page, 100) });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: `A${NDASH}Z` })));
    expect(currentLocation()).toBe("/search?type=tags&sort=name");
    expect(s.tags.mock.calls.at(-1)![0]).toEqual({ q: undefined, sort: "name", page: 1, perPage: 100 });
    expect(screen.getByRole("button", { name: `A${NDASH}Z` }).getAttribute("aria-pressed")).toBe("true");
  });

  it("with q: the q is sent and the summary counts tags", async () => {
    const s = await setup("/search?q=%23pu&type=tags");
    expect(s.tags.mock.calls[0][0]).toEqual({ q: "#pu", sort: undefined, page: 1, perPage: 100 });
    expect(summary()!.textContent).toBe(`2 tags for ${LQ}#pu${RQ}`);
  });

  it("no tags at all: No tags yet", async () => {
    await setup("/search?type=tags", { tags: async () => pageOf<TagCount>([], 0, 1, 100) });
    expect(screen.getByRole("heading", { level: 2, name: "No tags yet" })).toBeTruthy();
    expect(screen.getByText("Tags appear when creators publish games with them.")).toBeTruthy();
  });

  it("tag skeletons while loading", async () => {
    await setup("/search?type=tags", { tags: () => new Promise(() => {}) });
    const grid = document.querySelector("ul.pf-tag-grid")!;
    expect(grid.getAttribute("aria-hidden")).toBe("true");
    expect(grid.querySelectorAll("li")).toHaveLength(12);
  });
});

describe("SearchPage (F033): empty and edge states", () => {
  it("no games: title, text, See links from the counts, Try a popular tag", async () => {
    const s = await setup("/search?q=zzz", { games: async () => pageOf<GameSummary>([], 0), counts: async (q) => counts(0, 2, 1, 0, q) });
    expect(screen.getByRole("heading", { level: 2, name: `No games match ${LQ}zzz${RQ}` })).toBeTruthy();
    expect(screen.getByText("Check the spelling or try a shorter word.")).toBeTruthy();
    const people = screen.getByRole("link", { name: "See 2 people" });
    expect(people.getAttribute("href")).toBe("/search?q=zzz&type=people");
    expect(people.className).toBe("pf-btn");
    expect(screen.getByRole("link", { name: "See 1 collection" }).getAttribute("href")).toBe("/search?q=zzz&type=collections");
    expect(screen.queryByRole("link", { name: "Browse all games" })).toBeNull();
    expect(screen.getByText("Try a popular tag").className).toBe("pf-muted");
    await waitFor(() => expect(s.listTags).toHaveBeenCalled());
    const chips = Array.from(document.querySelectorAll<HTMLAnchorElement>(".pf-search__popular a.pf-chip"));
    expect(chips).toHaveLength(8);
    expect(chips[0].getAttribute("href")).toBe("/browse?tag=tag0");
    expect(status().textContent).toBe(`No games match ${LQ}zzz${RQ}`);
    expect(summary()).toBeNull();
    expect(screen.queryByText(/Sort and filter these games/)).toBeNull();
  });

  it("See 1k+ games from another tab", async () => {
    await setup("/search?q=a&type=people", { people: async () => pageOf<PersonResult>([], 0), counts: async (q) => counts(1000, 0, 0, 0, q) });
    expect(screen.getByRole("link", { name: "See 1k+ games" }).getAttribute("href")).toBe("/search?q=a");
  });

  it.each([
    ["games", "/search?q=zzz", "Browse all games", "/browse"],
    ["collections", "/search?q=zzz&type=collections", "Browse all games", "/browse"],
    ["people", "/search?q=zzz&type=people", "Explore creators", "/creators"],
    ["tags", "/search?q=zzz&type=tags", "See all tags", "/search?type=tags"],
  ])("%s fallback action when counts fail", async (_type, url, name, href) => {
    const empty = async () => pageOf<never>([], 0);
    await setup(url, {
      games: empty,
      people: empty,
      collections: empty,
      tags: empty,
      counts: async () => {
        throw new Error("boom");
      },
    });
    const link = screen.getByRole("link", { name });
    expect(link.getAttribute("href")).toBe(href);
    expect(link.className).toBe("pf-btn");
  });

  it("fallback when no other type has results; no popular tags on people", async () => {
    const s = await setup("/search?q=zzz&type=people", { people: async () => pageOf<PersonResult>([], 0), counts: async (q) => counts(0, 0, 0, 0, q) });
    expect(screen.getByRole("link", { name: "Explore creators" })).toBeTruthy();
    expect(screen.queryByText("Try a popular tag")).toBeNull();
    expect(s.listTags).not.toHaveBeenCalled();
  });

  it("a page past the end: No more results. with Back to the first page", async () => {
    const s = await setup("/search?q=dodge&type=people&page=5", { people: async (q) => pageOf<PersonResult>([], 30, q.page) });
    expect(s.people.mock.calls[0][0]).toEqual({ q: "dodge", page: 5, perPage: 24 });
    expect(screen.getByRole("heading", { level: 2, name: "No more results." })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to the first page" }).getAttribute("href")).toBe("/search?q=dodge&type=people");
  });

  it("page 1 with results but nothing readable: ErrorState", async () => {
    await setup("/search?q=mia&type=people", { people: async () => pageOf<PersonResult>([null, { user: {} }], 2) });
    expect(screen.getByRole("heading", { level: 2, name: "Something went wrong" })).toBeTruthy();
    expect(screen.getByText("Couldn't read the search results.")).toBeTruthy();
  });

  it("ErrorState (h2) with a working Try again; a 429 shows the server message", async () => {
    let fail = true;
    const s = await setup("/search?q=mia&type=people", {
      people: async () => {
        if (fail) throw new ApiError("rate_limited", "Too many searches. Try again in a minute.", 429);
        return pageOf<PersonResult>([person("mia")], 1);
      },
    });
    expect(screen.getByRole("heading", { level: 2, name: "Something went wrong" })).toBeTruthy();
    expect(screen.getByText("Too many searches. Try again in a minute.")).toBeTruthy();
    expect(summary()).toBeNull();
    fail = false;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(s.people).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.getByRole("article", { name: "Mia" })).toBeTruthy());
  });

  it("Pagination writes page and focuses the summary", async () => {
    const many = Array.from({ length: 24 }, (_, i) => searchGame(`g${i}`, `Game ${i}`));
    const s = await setup("/search?q=dodge", { games: async () => pageOf<GameSummary>(many, 60) });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "2" })));
    await act(async () => {});
    expect(currentLocation()).toBe("/search?q=dodge&page=2");
    expect(s.games.mock.calls.at(-1)![0]).toEqual({ q: "dodge", sort: "relevance", page: 2, perPage: 24 });
    expect(document.activeElement).toBe(summary());
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "1" })));
    expect(currentLocation()).toBe("/search?q=dodge");
    // Paging does not re-request the counts or re-record the query.
    expect(s.counts).toHaveBeenCalledTimes(1);
  });

  it("an old server: a 400 on the relevance request retries once without sort", async () => {
    const s = await setup("/search?q=dodge", {
      games: async (q) => {
        if (q.sort === "relevance") throw new ApiError("bad_request", "Unknown sort 'relevance'", 400);
        return pageOf<GameSummary>([searchGame("g1", "Dodge")], 1);
      },
    });
    expect(s.games.mock.calls.map((c) => c[0])).toEqual([
      { q: "dodge", sort: "relevance", page: 1, perPage: 24 },
      { q: "dodge", page: 1, perPage: 24 },
    ]);
    expect(summary()!.textContent).toBe(`1 game for ${LQ}dodge${RQ}`);
  });

  it("other errors on games are not retried", async () => {
    const s = await setup("/search?q=dodge", {
      games: async () => {
        throw new ApiError("internal", "Oops", 500);
      },
    });
    expect(s.games).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Oops")).toBeTruthy();
  });
});

describe("Routing (F033)", () => {
  it("/tags lands on /search?type=tags (replace)", async () => {
    const client = makeClient(null);
    const tags = vi.spyOn(client, "searchTags").mockResolvedValue(pageOf<TagCount>([{ tag: "puzzle", count: 12 }], 1, 1, 100));
    await renderWith(
      client,
      <>
        <WebGameRoutes />
        <NavType />
      </>,
      "/tags",
    );
    await act(async () => {});
    expect(currentLocation()).toBe("/search?type=tags");
    expect(screen.getByTestId("navtype").textContent).toBe("REPLACE");
    expect(tags).toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "#puzzle 12 games" })).toBeTruthy();
  });

  it("/search is a public route inside the layout", async () => {
    const client = makeClient(null);
    vi.spyOn(client, "listTags").mockResolvedValue([]);
    await renderWith(client, <WebGameRoutes />, "/search");
    expect(screen.getByRole("heading", { level: 1, name: "Search" })).toBeTruthy();
    // The header box and the page field are both there.
    expect(document.getElementById("pf-search-input")).not.toBeNull();
    expect(document.getElementById("pf-search-page-input")).not.toBeNull();
  });
});
