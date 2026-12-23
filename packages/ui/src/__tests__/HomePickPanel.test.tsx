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

  it("a failed save toasts Couldn't save home picks", async () => {
    const { press } = await setup({
      put: async () => {
        throw new ApiError("validation", "gameIds must have at most 4 items", 422);
      },
    });
    await press();
    expect(screen.getByText("Couldn't save home picks")).toBeTruthy();
    expect(screen.getByText("gameIds must have at most 4 items")).toBeTruthy();
  });
});
