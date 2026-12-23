// F047 section 0.15: the game page's Home page panel (admins, published games). Kept ASCII-only.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { AdminHomePicks, HomePick, User } from "../api/types";
import { HomePickPanel } from "../components/HomePickPanel";
import { adminUser, game } from "./collectionFixtures";
import { miaUser } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
});

const pick = (id: string, position: number): HomePick => ({
  game: game(id, `Game ${id}`),
  position,
  visible: true,
  pickedAt: "2026-12-20T10:00:00.000Z",
  pickedBy: null,
});
const picksOf = (ids: string[]): AdminHomePicks => ({ items: ids.map((id, i) => pick(id, i)) });

type Opts = { me?: User; published?: boolean; picks?: string[]; put?: (ids: string[]) => Promise<AdminHomePicks>; getFails?: boolean };

async function setup(opts: Opts = {}) {
  const me = opts.me ?? adminUser;
  const client = makeClient(me);
  let saved = picksOf(opts.picks ?? ["a"]);
  const get = vi.spyOn(client, "adminHomePicks").mockImplementation(async () => {
    if (opts.getFails) throw new ApiError("internal", "boom", 500);
    return saved;
  });
  const put = vi.spyOn(client, "putAdminHomePicks").mockImplementation(async (ids) => {
    if (opts.put) return opts.put(ids);
    saved = picksOf(ids);
    return saved;
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await renderWith(client, <HomePickPanel game={{ id: "g1", title: "Kiln Clash", published: opts.published ?? true }} />, "/games/g1", me);
  const panel = () => document.querySelector<HTMLElement>('section[aria-label="Home page"]');
  const button = () => panel()!.querySelector<HTMLButtonElement>("button")!;
  const press = async () => {
    await act(async () => {
      button().focus();
      fireEvent.click(button());
    });
  };
  return { client, get, put, warn, panel, button, press, setSaved: (ids: string[]) => (saved = picksOf(ids)) };
}

describe("HomePickPanel F047", () => {
  it("hidden for non-admins (no request)", async () => {
    const { panel, get } = await setup({ me: miaUser });
    expect(panel()).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  it("hidden for unpublished games", async () => {
    const { panel, get } = await setup({ published: false });
    expect(panel()).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  it("hidden on a load error (console.warn)", async () => {
    const { panel, warn } = await setup({ getFails: true });
    expect(panel()).toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  it("not picked, room left: Feature on home and Manage home picks", async () => {
    const { panel, button } = await setup();
    const p = panel()!;
    expect(p.className).toContain("pf-panel");
    expect(within(p).getByRole("heading", { level: 2, name: "Home page" }).className).toBe("pf-panel__title");
    expect(button().textContent!.trim()).toBe("Feature on home");
    expect(button().className).toBe("pf-btn pf-btn--sm");
    expect(button().hasAttribute("aria-disabled")).toBe(false);
    expect(button().hasAttribute("aria-pressed")).toBe(false);
    expect(within(p).getByRole("link", { name: "Manage home picks" }).getAttribute("href")).toBe("/admin/home-picks");
    expect(within(p).queryByText("Home picks are full.")).toBeNull();
  });

  it("not picked, 4 picks: aria-disabled with Home picks are full.; pressing does nothing", async () => {
    const { panel, button, press, put } = await setup({ picks: ["a", "b", "c", "d"] });
    expect(button().getAttribute("aria-disabled")).toBe("true");
    expect(within(panel()!).getByText("Home picks are full.").className).toBe("pf-muted pf-small");
    expect(within(panel()!).getAllByRole("link", { name: "Manage home picks" })).toHaveLength(1);
    await press();
    expect(put).not.toHaveBeenCalled();
  });

  it("picked: the place text and Remove from home (ghost)", async () => {
    const { panel, button } = await setup({ picks: ["a", "g1"] });
    expect(within(panel()!).getByText("Staff pick, place 2 of 4.").className).toBe("pf-small");
    expect(button().textContent!.trim()).toBe("Remove from home");
    expect(button().className).toBe("pf-btn pf-btn--sm pf-btn--ghost");
  });

  it("feature re-reads, then PUTs with the game appended; toast; focus stays on the button, which changes text", async () => {
    const { press, get, put, button, setSaved, panel } = await setup({ picks: ["a"] });
    // Another admin added b meanwhile: the re-read sees it.
    setSaved(["a", "b"]);
    const btn = button();
    await press();
    expect(get).toHaveBeenCalledTimes(2);
    expect(put).toHaveBeenCalledWith(["a", "b", "g1"]);
    expect(screen.getByText("Featured on the home page")).toBeTruthy();
    expect(button()).toBe(btn);
    expect(document.activeElement).toBe(btn);
    expect(btn.textContent!.trim()).toBe("Remove from home");
    expect(within(panel()!).getByText("Staff pick, place 3 of 4.")).toBeTruthy();
  });

  it("remove re-reads, then PUTs without the game; toast", async () => {
    const { press, put, button } = await setup({ picks: ["g1", "a"] });
    const btn = button();
    await press();
    expect(put).toHaveBeenCalledWith(["a"]);
    expect(screen.getByText("Removed from the home page")).toBeTruthy();
    expect(document.activeElement).toBe(btn);
    expect(btn.textContent!.trim()).toBe("Feature on home");
  });

  it("a failed save (network/500) toasts Couldn't save home picks with the error", async () => {
    const { press, button } = await setup({
      put: async () => {
        throw new ApiError("internal", "Server exploded", 500);
      },
    });
    await press();
    expect(screen.getByText("Couldn't save home picks")).toBeTruthy();
    expect(screen.getByText("Server exploded")).toBeTruthy();
    expect(button().textContent!.trim()).toBe("Feature on home");
    expect(button().hasAttribute("aria-disabled")).toBe(false);
  });

  it("feature: the re-read finds 4 picks -> no PUT, the full state with Manage home picks, a plain toast", async () => {
    const { press, put, get, button, panel, setSaved } = await setup({ picks: ["a"] });
    setSaved(["a", "b", "c", "d"]);
    const btn = button();
    await press();
    expect(get).toHaveBeenCalledTimes(2);
    expect(put).not.toHaveBeenCalled();
    expect(button()).toBe(btn);
    expect(document.activeElement).toBe(btn);
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    expect(within(panel()!).getByText("Home picks are full.").className).toBe("pf-muted pf-small");
    expect(within(panel()!).getByRole("link", { name: "Manage home picks" })).toBeTruthy();
    expect(screen.getByText(/Another admin filled the last place/)).toBeTruthy();
    expect(screen.queryByText(/at most 4 items/)).toBeNull();
  });

  it("feature: the re-read already has the game -> no PUT, done (place text)", async () => {
    const { press, put, button, panel, setSaved } = await setup({ picks: ["a"] });
    setSaved(["a", "b", "c", "g1"]);
    await press();
    expect(put).not.toHaveBeenCalled();
    expect(screen.getByText("Featured on the home page")).toBeTruthy();
    expect(button().textContent!.trim()).toBe("Remove from home");
    expect(within(panel()!).getByText("Staff pick, place 4 of 4.")).toBeTruthy();
  });

  it("remove: the re-read no longer has the game -> no PUT, done", async () => {
    const { press, put, button, setSaved } = await setup({ picks: ["g1", "a"] });
    setSaved(["a", "b", "c", "d"]);
    await press();
    expect(put).not.toHaveBeenCalled();
    expect(screen.getByText("Removed from the home page")).toBeTruthy();
    // The fresh list is full, so the panel shows the full state for this game now.
    expect(button().textContent!.trim()).toBe("Feature on home");
    expect(button().getAttribute("aria-disabled")).toBe("true");
  });

  it("remove: the re-read still has the game at another place -> PUT without it", async () => {
    const { press, put, setSaved } = await setup({ picks: ["g1", "a"] });
    setSaved(["b", "a", "g1"]);
    await press();
    expect(put).toHaveBeenCalledWith(["b", "a"]);
  });

  it.each([422, 409])("a %i from the PUT -> a friendly message (no raw server text) and the panel refreshes", async (status) => {
    let afterPut = false;
    const { press, put, get, button, panel, setSaved } = await setup({
      picks: ["a"],
      put: async () => {
        // Another admin filled the places between the re-read and the PUT.
        afterPut = true;
        setSaved(["a", "b", "c", "d"]);
        throw new ApiError(status === 422 ? "validation" : "conflict", "gameIds must have at most 4 items", status);
      },
    });
    await press();
    expect(put).toHaveBeenCalledWith(["a", "g1"]);
    expect(afterPut).toBe(true);
    expect(get).toHaveBeenCalledTimes(3);
    expect(screen.getByText("Couldn't save home picks")).toBeTruthy();
    expect(screen.getByText(/The home picks changed meanwhile/)).toBeTruthy();
    expect(screen.queryByText("gameIds must have at most 4 items")).toBeNull();
    expect(button().getAttribute("aria-disabled")).toBe("true");
    expect(within(panel()!).getByText("Home picks are full.")).toBeTruthy();
  });

  it("a 422 on Remove also refreshes the panel", async () => {
    const { press, setSaved, panel } = await setup({
      picks: ["g1", "a"],
      put: async () => {
        setSaved(["a", "g1"]);
        throw new ApiError("validation", "gameIds[0] is not a published game", 422);
      },
    });
    await press();
    expect(screen.getByText(/The home picks changed meanwhile/)).toBeTruthy();
    expect(screen.queryByText("gameIds[0] is not a published game")).toBeNull();
    expect(within(panel()!).getByText("Staff pick, place 2 of 4.")).toBeTruthy();
  });

  it("a failing re-read toasts and sends nothing", async () => {
    const { press, put, get } = await setup({ picks: ["a"] });
    get.mockImplementation(async () => {
      throw new ApiError("internal", "boom", 500);
    });
    await press();
    expect(put).not.toHaveBeenCalled();
    expect(screen.getByText("Couldn't save home picks")).toBeTruthy();
  });
});
