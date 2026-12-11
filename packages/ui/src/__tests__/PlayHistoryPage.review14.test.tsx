// Review 14, L2: a Remove refills the page, so paging on never skips a game. Kept ASCII-only.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Page, PlayHistoryItem } from "../api/types";
import { RequireAuth } from "../components/Layout";
import { PlayHistoryPage } from "../pages/PlayHistoryPage";
import { historyItem } from "./historyFixtures";
import { miaUser } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  document.title = "";
});

type ListQ = { page?: number; perPage?: number };

/** A server with `n` games ("Game 1".."Game n") that pages by offset over what still exists, like the real endpoint. */
async function setup(n: number, opts: { url?: string } = {}) {
  const server = { rows: Array.from({ length: n }, (_, i) => historyItem("g" + (i + 1), "Game " + (i + 1))) };
  const client = makeClient(miaUser);
  const list = vi.spyOn(client, "listPlayHistory").mockImplementation((async (q: ListQ) => {
    const p = q.page ?? 1;
    const pp = q.perPage ?? 24;
    return { items: server.rows.slice((p - 1) * pp, p * pp), total: server.rows.length, page: p, perPage: pp } as Page<PlayHistoryItem>;
  }) as never);
  const remove = vi.spyOn(client, "removeFromPlayHistory").mockImplementation((async (id: string) => {
    server.rows = server.rows.filter((x) => x.game.id !== id);
  }) as never);
  vi.spyOn(client, "clearPlayHistory").mockResolvedValue(undefined);
  Element.prototype.scrollIntoView = vi.fn() as never;
  await renderWith(
    client,
    <Routes>
      <Route
        path="/me/history"
        element={
          <RequireAuth>
            <PlayHistoryPage />
          </RequireAuth>
        }
      />
    </Routes>,
    opts.url ?? "/me/history",
    miaUser,
  );
  await act(async () => {});
  return { server, list, remove };
}

const titles = () => Array.from(document.querySelectorAll(".pf-card__title")).map((e) => e.textContent ?? "");
const removeBtn = (title: string) => screen.getByRole("button", { name: `Remove ${title} from play history` });
const status = () => document.querySelector('.pf-history-page > p.pf-sr-only[role="status"]')!;

describe("PlayHistoryPage: Remove refills the page (review 14, L2)", () => {
  it("removing on page 1 then going to page 2 skips nothing (the r14 repro)", async () => {
    const { server } = await setup(30);
    expect(titles()).toHaveLength(24);
    await act(async () => fireEvent.click(removeBtn("Game 3")));
    // The row that slid onto page 1 is brought in.
    await waitFor(() => expect(titles()).toHaveLength(24));
    expect(titles().at(-1)).toBe("Game 25");
    const seen = new Set(titles());
    const nav = screen.getByRole("navigation", { name: "Pagination" });
    await act(async () => fireEvent.click(within(nav).getByRole("button", { name: "2" })));
    await waitFor(() => expect(titles()[0]).toBe("Game 26"));
    for (const t of titles()) seen.add(t);
    expect(server.rows.map((x) => x.game.title).filter((t) => !seen.has(t))).toEqual([]);
  });

  it("keeps the spec's focus and announcement: the next Remove keeps focus through the refill, announced once", async () => {
    const { list } = await setup(30);
    removeBtn("Game 3").focus();
    await act(async () => fireEvent.click(removeBtn("Game 3")));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(titles()).toHaveLength(24);
    expect(document.activeElement).toBe(removeBtn("Game 4"));
    expect(status().textContent).toBe("Removed Game 3 from your play history.");
    // The quiet reload shows no skeletons and keeps the total right.
    expect(document.querySelector(".pf-skeleton")).toBeNull();
    expect(within(screen.getByRole("navigation", { name: "Pagination" })).getByRole("button", { name: "2" })).toBeTruthy();
  });

  it("removing the last card of a full page focuses the previous Remove; the refilled card does not take focus", async () => {
    await setup(30);
    removeBtn("Game 24").focus();
    await act(async () => fireEvent.click(removeBtn("Game 24")));
    await waitFor(() => expect(titles().at(-1)).toBe("Game 25"));
    expect(document.activeElement).toBe(removeBtn("Game 23"));
  });

  it("two quick removals: neither game comes back and the page ends up full", async () => {
    const { server } = await setup(30);
    await act(async () => {
      fireEvent.click(removeBtn("Game 1"));
      fireEvent.click(removeBtn("Game 2"));
    });
    await waitFor(() => expect(titles()).toHaveLength(24));
    expect(titles()).toEqual(server.rows.slice(0, 24).map((x) => x.game.title));
    expect(titles()).not.toContain("Game 1");
    expect(titles()).not.toContain("Game 2");
  });

  it("no refill on the last page (nothing after it)", async () => {
    const { list } = await setup(10);
    await act(async () => fireEvent.click(removeBtn("Game 3")));
    await act(async () => {});
    expect(list).toHaveBeenCalledTimes(1);
    expect(titles()).toHaveLength(9);
  });
});
