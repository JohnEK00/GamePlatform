// F047 section 0.14: the Home picks page (/admin/home-picks), with a mocked client. Kept ASCII-only.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { AdminHomePicks, GameSummary, HomePick, User } from "../api/types";
import { HomePicksPage } from "../pages/HomePicksPage";
import { adminUser, game } from "./collectionFixtures";
import { miaUser } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
});

const root = { id: "u9", username: "root", displayName: "Root", avatarUrl: null };
const pick = (id: string, position: number, over: Partial<HomePick> = {}): HomePick => ({
  game: game(id, `Game ${id}`),
  position,
  visible: true,
  pickedAt: new Date(Date.now() - 2 * 86400_000).toISOString(),
  pickedBy: root,
  ...over,
});
const picksOf = (ids: string[], over: Record<string, Partial<HomePick>> = {}): AdminHomePicks => ({
  items: ids.map((id, i) => pick(id, i, over[id])),
});

const sleep = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

type Opts = { me?: User; initial?: AdminHomePicks; put?: (ids: string[]) => Promise<AdminHomePicks>; search?: GameSummary[]; getFails?: number };

async function setup(opts: Opts = {}) {
  const me = opts.me ?? adminUser;
  const client = makeClient(me);
  let saved = opts.initial ?? picksOf(["a", "b", "c"]);
  let fails = opts.getFails ?? 0;
  const get = vi.spyOn(client, "adminHomePicks").mockImplementation(async () => {
    if (fails > 0) {
      fails--;
      throw new ApiError("internal", "boom", 500);
    }
    return saved;
  });
  const put = vi.spyOn(client, "putAdminHomePicks").mockImplementation(async (ids) => {
    if (opts.put) return opts.put(ids);
    saved = picksOf(ids);
    return saved;
  });
  const listGames = vi.spyOn(client, "listGames").mockImplementation(async () => {
    const items = opts.search ?? [game("a", "Game a"), game("x", "Game x"), game("u", "Game u", { published: false })];
    return { items, total: items.length, page: 1, perPage: 10 };
  });
  await renderWith(
    client,
    <Routes>
      <Route path="/admin/home-picks" element={<HomePicksPage />} />
    </Routes>,
    "/admin/home-picks",
    me,
  );
  const listSection = () => document.querySelector<HTMLElement>('section[aria-labelledby="pf-home-picks-title"]')!;
  const addSection = () => document.querySelector<HTMLElement>('section[aria-labelledby="pf-home-picks-add-title"]')!;
  const rows = () => Array.from(document.querySelectorAll<HTMLElement>("ol.pf-home-picks > li.pf-home-picks__row"));
  const status = () => (document.getElementById("pf-home-picks-status")!.textContent ?? "").split(String.fromCodePoint(0xa0)).join("");
  const search = async (q: string) => {
    fireEvent.change(screen.getByLabelText("Search published games"), { target: { value: q } });
    await sleep(320);
  };
  const press = async (el: HTMLElement) => {
    await act(async () => {
      el.focus();
      fireEvent.click(el);
    });
  };
  return { client, get, put, listGames, listSection, addSection, rows, status, search, press };
}

describe("HomePicksPage F047", () => {
  it("non-admins see the Admins only state with an h1", async () => {
    const { get } = await setup({ me: miaUser });
    expect(screen.getByRole("heading", { level: 1, name: "Admins only" })).toBeTruthy();
    expect(get).not.toHaveBeenCalled();
  });

  it("breadcrumbs, the h1, the description and the sections", async () => {
    const { listSection, addSection } = await setup();
    const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(within(crumbs).getByRole("link", { name: "Moderation" }).getAttribute("href")).toBe("/admin");
    expect(within(crumbs).getByText("Home picks").getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("heading", { level: 1, name: "Home picks" })).toBeTruthy();
    expect(screen.getByText("Choose up to 4 games for the Featured block on the home page. Empty places show the top-rated games. Creators are notified when their game is added.")).toBeTruthy();
    const h2 = listSection().querySelector("h2")!;
    expect(h2.id).toBe("pf-home-picks-title");
    expect(h2.className).toBe("pf-section-title");
    expect(h2.querySelector(".pf-section-title__count")!.textContent).toBe("3 of 4");
    expect(h2.firstChild!.textContent).toBe("Picks");
    expect(within(addSection()).getByRole("heading", { level: 2, name: "Add a game" })).toBeTruthy();
    expect((screen.getByLabelText("Search published games") as HTMLInputElement).type).toBe("search");
  });

  it("rows: title link, owner, picked by, Hidden: unpublished", async () => {
    const { rows } = await setup({ initial: picksOf(["a", "b"], { b: { visible: false, pickedBy: null } }) });
    expect(rows()).toHaveLength(2);
    const [r1, r2] = rows();
    expect(within(r1).getByRole("link", { name: "Game a" }).getAttribute("href")).toBe("/games/a");
    expect(r1.textContent).toContain("by Sam");
    expect(r1.textContent).toContain("Picked 2 days ago by @root");
    expect(r1.querySelector(".pf-badge")).toBeNull();
    expect(r2.textContent).toContain("Picked 2 days ago");
    expect(r2.textContent).not.toContain("by @");
    expect(within(r2).getByText("Hidden: unpublished").className).toContain("pf-badge");
  });

  it("empty: the text", async () => {
    await setup({ initial: { items: [] } });
    expect(screen.getByText("No picks. The Featured block shows the top-rated games.").className).toBe("pf-muted");
  });

  it("the ends are aria-disabled; accessible names", async () => {
    const { rows } = await setup();
    const up = within(rows()[0]).getByRole("button", { name: "Move Game a up" });
    expect(up.getAttribute("aria-disabled")).toBe("true");
    expect(up.className).toBe("pf-btn pf-btn--ghost pf-btn--sm");
    expect(within(rows()[0]).getByRole("button", { name: "Move Game a down" }).hasAttribute("aria-disabled")).toBe(false);
    expect(within(rows()[2]).getByRole("button", { name: "Move Game c down" }).getAttribute("aria-disabled")).toBe("true");
    expect(within(rows()[1]).getByRole("button", { name: "Remove Game b from home picks" }).textContent!.trim()).toBe("Remove");
  });

  it("Move up sends the reordered ids, announces, and keeps focus on Move up of the moved row", async () => {
    const { rows, put, press, status } = await setup();
    await press(within(rows()[2]).getByRole("button", { name: "Move Game c up" }));
    expect(put).toHaveBeenCalledWith(["a", "c", "b"]);
    expect(rows().map((r) => r.getAttribute("data-pick-id"))).toEqual(["a", "c", "b"]);
    expect(status()).toBe("Game c moved to place 2.");
    expect(document.activeElement).toBe(within(rows()[1]).getByRole("button", { name: "Move Game c up" }));
  });

  it("a move that reaches an end puts focus on the row's other move button", async () => {
    const { rows, put, press, status } = await setup();
    await press(within(rows()[1]).getByRole("button", { name: "Move Game b up" }));
    expect(put).toHaveBeenCalledWith(["b", "a", "c"]);
    expect(status()).toBe("Game b moved to place 1.");
    expect(document.activeElement).toBe(within(rows()[0]).getByRole("button", { name: "Move Game b down" }));
    await press(within(rows()[1]).getByRole("button", { name: "Move Game a down" }));
    expect(put).toHaveBeenLastCalledWith(["b", "c", "a"]);
    expect(document.activeElement).toBe(within(rows()[2]).getByRole("button", { name: "Move Game a up" }));
  });

  it("an aria-disabled end does nothing", async () => {
    const { rows, put, press } = await setup();
    await press(within(rows()[0]).getByRole("button", { name: "Move Game a up" }));
    expect(put).not.toHaveBeenCalled();
  });

  it("Remove sends the shorter list and moves focus to the Remove now at that index, else the previous, else the search", async () => {
    const { rows, put, press, status } = await setup();
    await press(within(rows()[1]).getByRole("button", { name: "Remove Game b from home picks" }));
    expect(put).toHaveBeenCalledWith(["a", "c"]);
    expect(status()).toBe("Game b removed from home picks.");
    expect(document.activeElement).toBe(within(rows()[1]).getByRole("button", { name: "Remove Game c from home picks" }));
    await press(within(rows()[1]).getByRole("button", { name: "Remove Game c from home picks" }));
    expect(document.activeElement).toBe(within(rows()[0]).getByRole("button", { name: "Remove Game a from home picks" }));
    await press(within(rows()[0]).getByRole("button", { name: "Remove Game a from home picks" }));
    expect(put).toHaveBeenLastCalledWith([]);
    expect(document.activeElement).toBe(screen.getByLabelText("Search published games"));
  });

  it("while saving, row actions are aria-disabled and the acted-on button shows a decorative spinner", async () => {
    let finish: (v: AdminHomePicks) => void = () => {};
    const { rows, press } = await setup({ put: () => new Promise((r) => (finish = r)) });
    const btn = within(rows()[1]).getByRole("button", { name: "Move Game b down" });
    await press(btn);
    expect(btn.getAttribute("aria-busy")).toBe("true");
    expect(btn.querySelector(".pf-spinner")!.getAttribute("aria-hidden")).toBe("true");
    for (const b of rows().flatMap((r) => Array.from(r.querySelectorAll("button")))) expect(b.getAttribute("aria-disabled")).toBe("true");
    await act(async () => finish(picksOf(["a", "c", "b"])));
    expect(within(rows()[2]).getByRole("button", { name: "Move Game b down" }).hasAttribute("aria-busy")).toBe(false);
  });

  it("search after 300 ms; Add, Added, unpublished results dropped", async () => {
    const { search, listGames, addSection, put, status, press } = await setup();
    fireEvent.change(screen.getByLabelText("Search published games"), { target: { value: "  game " } });
    await sleep(100);
    expect(listGames).not.toHaveBeenCalled();
    await sleep(250);
    expect(listGames).toHaveBeenCalledTimes(1);
    expect(listGames.mock.calls[0][0]).toEqual({ q: "game", sort: "relevance", perPage: 10 });
    await search("game");
    const results = within(addSection()).getByRole("list", { name: "Games found" });
    const btns = within(results).getAllByRole("button");
    expect(btns.map((b) => b.getAttribute("aria-label"))).toEqual(["Added: Game a", "Add Game x to home picks"]);
    expect(btns[0].getAttribute("aria-disabled")).toBe("true");
    expect(btns[0].textContent!.trim()).toBe("Added");
    await press(btns[1]);
    expect(put).toHaveBeenCalledWith(["a", "b", "c", "x"]);
    expect(status()).toBe("Game x added to home picks.");
    const after = within(results).getByRole("button", { name: "Added: Game x" });
    expect(after.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(after);
  });

  it("with 4 picks every Add is aria-disabled and the text shows", async () => {
    const { search, addSection, put, press } = await setup({ initial: picksOf(["a", "b", "c", "d"]) });
    expect(within(addSection()).getByText("Remove a pick to add another.").className).toBe("pf-muted pf-small");
    await search("game");
    const add = within(addSection()).getByRole("button", { name: "Add Game x to home picks" });
    expect(add.getAttribute("aria-disabled")).toBe("true");
    await press(add);
    expect(put).not.toHaveBeenCalled();
  });

  it("search errors: 503 reads Search is busy", async () => {
    const { listGames, search, addSection } = await setup();
    listGames.mockRejectedValue(new ApiError("unavailable", "busy", 503));
    await search("game");
    expect(within(addSection()).getByText("Search is busy; try again in a moment.")).toBeTruthy();
  });

  it("a failed PUT toasts Couldn't save home picks and re-reads the list", async () => {
    const { rows, press, get } = await setup({
      put: async () => {
        throw new ApiError("validation", "gameIds[1] is not a published game", 422);
      },
    });
    expect(get).toHaveBeenCalledTimes(1);
    await press(within(rows()[0]).getByRole("button", { name: "Move Game a down" }));
    await act(async () => {});
    expect(screen.getByText("Couldn't save home picks")).toBeTruthy();
    expect(screen.getByText("gameIds[1] is not a published game")).toBeTruthy();
    expect(get).toHaveBeenCalledTimes(2);
    expect(rows().map((r) => r.getAttribute("data-pick-id"))).toEqual(["a", "b", "c"]);
  });

  it("a load error shows the error state; Try again loads the list", async () => {
    const { get, rows } = await setup({ getFails: 1 });
    expect(screen.getByText("Something went wrong")).toBeTruthy();
    expect(screen.getByText("boom")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(get).toHaveBeenCalledTimes(2);
    expect(rows()).toHaveLength(3);
  });
});
