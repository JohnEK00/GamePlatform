// F043 sections 0.7 and 0.11: the Play history page. Kept ASCII-only.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Page, PlayHistoryItem } from "../api/types";
import { RequireAuth } from "../components/Layout";
import { PlayHistoryPage } from "../pages/PlayHistoryPage";
import { game } from "./collectionFixtures";
import { historyItem } from "./historyFixtures";
import { miaUser } from "./postFixtures";
import { currentLocation, makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  document.title = "";
});

const DESCRIPTION = "Games you've played while signed in, most recent first. Only you can see this list.";
const pageOf = (items: unknown[], total = items.length, page = 1): Page<PlayHistoryItem> => ({
  items: items as PlayHistoryItem[],
  total,
  page,
  perPage: 24,
});
const three = () => [historyItem("g1", "Kiln Clash"), historyItem("g2", "Brick Breaker"), historyItem("g3", "Pixel Peaks")];

type ListFn = (q: { page?: number; perPage?: number }) => Promise<Page<PlayHistoryItem>>;

async function setup(opts: { list?: ListFn; url?: string; signedIn?: boolean } = {}) {
  const me = opts.signedIn === false ? null : miaUser;
  const client = makeClient(me);
  const list = vi.spyOn(client, "listPlayHistory").mockImplementation((opts.list ?? (async () => pageOf(three()))) as typeof client.listPlayHistory);
  const remove = vi.spyOn(client, "removeFromPlayHistory").mockResolvedValue(undefined);
  const clear = vi.spyOn(client, "clearPlayHistory").mockResolvedValue(undefined);
  const utils = await renderWith(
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
      <Route path="/login" element={<p>login page</p>} />
    </Routes>,
    opts.url ?? "/me/history",
    me,
  );
  await act(async () => {});
  return { ...utils, client, list, remove, clear };
}

const h1 = () => screen.getByRole("heading", { level: 1, name: "Play history" });
const removeBtn = (title: string) => screen.getByRole("button", { name: `Remove ${title} from play history` });
const status = () => document.querySelector('.pf-history-page > p.pf-sr-only[role="status"]')!;
const titles = () => Array.from(document.querySelectorAll(".pf-card__title")).map((e) => e.textContent);

describe("PlayHistoryPage: header and list", () => {
  it("h1, description, title, request and cards with Played and Remove", async () => {
    const { list, container } = await setup();
    expect(h1().getAttribute("tabindex")).toBe("-1");
    expect(screen.getByText(DESCRIPTION)).toBeTruthy();
    expect(document.title).toBe(`Play history ${String.fromCodePoint(0xb7)} Pixelforge Arcade`);
    expect(list).toHaveBeenCalledWith({ page: 1, perPage: 24 });
    expect(container.querySelector(".pf-container.pf-page.pf-history-page")).not.toBeNull();
    expect(titles()).toEqual(["Kiln Clash", "Brick Breaker", "Pixel Peaks"]);
    for (const c of Array.from(container.querySelectorAll(".pf-card"))) expect(c.querySelector(".pf-card__played")!.textContent).toBe("Played 1 hour ago");
    const b = removeBtn("Kiln Clash");
    expect(b.className).toBe("pf-btn pf-btn--ghost pf-btn--sm pf-history__remove");
    expect(b.textContent).toBe("Remove");
    expect(b.closest(".pf-card__actions")).not.toBeNull();
    const clear = screen.getByRole("button", { name: "Clear history" });
    expect(clear.className).toBe("pf-btn pf-btn--ghost pf-btn--sm pf-btn--danger-text");
    expect(clear.getAttribute("aria-haspopup")).toBe("dialog");
    expect(clear.closest(".pf-pagehead__actions")).not.toBeNull();
  });

  it("your own draft shows Draft", async () => {
    await setup({ list: async () => pageOf([historyItem("d1", "Secret", { game: game("d1", "Secret", { published: false }) })]) });
    expect(screen.getByRole("link", { name: "Play Secret, draft" })).toBeTruthy();
  });

  it("signed out: login with next=/me/history", async () => {
    const { list } = await setup({ signedIn: false });
    expect(currentLocation()).toBe("/login?next=%2Fme%2Fhistory");
    expect(list).not.toHaveBeenCalled();
  });
});

describe("PlayHistoryPage: Remove", () => {
  it("removes the card, announces and focuses the next Remove; the last card focuses the previous", async () => {
    const { remove } = await setup();
    await act(async () => fireEvent.click(removeBtn("Brick Breaker")));
    expect(remove).toHaveBeenCalledWith("g2");
    expect(titles()).toEqual(["Kiln Clash", "Pixel Peaks"]);
    expect(status().textContent).toBe("Removed Brick Breaker from your play history.");
    expect(status().getAttribute("aria-live")).toBe("polite");
    expect(document.activeElement).toBe(removeBtn("Pixel Peaks"));

    await act(async () => fireEvent.click(removeBtn("Pixel Peaks")));
    expect(titles()).toEqual(["Kiln Clash"]);
    expect(status().textContent).toBe("Removed Pixel Peaks from your play history.");
    expect(document.activeElement).toBe(removeBtn("Kiln Clash"));
  });

  it("removing the last item shows the empty state and focuses the h1", async () => {
    await setup({ list: async () => pageOf([historyItem("g1", "Kiln Clash")]) });
    await act(async () => fireEvent.click(removeBtn("Kiln Clash")));
    expect(screen.getByRole("heading", { level: 2, name: "No games played yet" })).toBeTruthy();
    expect(document.activeElement).toBe(h1());
    expect(screen.queryByRole("button", { name: "Clear history" })).toBeNull();
  });

  it("while a request runs the button is aria-disabled and ignores clicks", async () => {
    const { remove } = await setup();
    let done!: () => void;
    remove.mockImplementation(() => new Promise<void>((res) => (done = res)));
    await act(async () => fireEvent.click(removeBtn("Kiln Clash")));
    expect(removeBtn("Kiln Clash").getAttribute("aria-disabled")).toBe("true");
    await act(async () => fireEvent.click(removeBtn("Kiln Clash")));
    expect(remove).toHaveBeenCalledTimes(1);
    await act(async () => done());
    expect(titles()).toEqual(["Brick Breaker", "Pixel Peaks"]);
  });

  it("removing the only item on page 2 navigates to page 1", async () => {
    const { list } = await setup({
      url: "/me/history?page=2",
      list: async (q) => (q.page === 2 ? pageOf([historyItem("g25", "Last One")], 25, 2) : pageOf(three(), 24)),
    });
    expect(titles()).toEqual(["Last One"]);
    await act(async () => fireEvent.click(removeBtn("Last One")));
    await waitFor(() => expect(currentLocation()).toBe("/me/history"));
    await waitFor(() => expect(titles()).toEqual(["Kiln Clash", "Brick Breaker", "Pixel Peaks"]));
    expect(list).toHaveBeenLastCalledWith({ page: 1, perPage: 24 });
  });

  it("a failure toasts and keeps the card", async () => {
    const { remove } = await setup();
    remove.mockRejectedValue(new ApiError("internal", "Server exploded", 500));
    await act(async () => fireEvent.click(removeBtn("Kiln Clash")));
    expect(await screen.findByText("Couldn't remove the game")).toBeTruthy();
    expect(screen.getByText("Server exploded")).toBeTruthy();
    expect(titles()).toEqual(["Kiln Clash", "Brick Breaker", "Pixel Peaks"]);
    expect(removeBtn("Kiln Clash").getAttribute("aria-disabled")).toBeNull();
  });
});

describe("PlayHistoryPage: Clear history", () => {
  it("confirms, clears, toasts, shows the empty state and focuses the h1", async () => {
    const { clear } = await setup({ url: "/me/history?page=1" });
    fireEvent.click(screen.getByRole("button", { name: "Clear history" }));
    const dialog = screen.getByRole("dialog", { name: "Clear your play history?" });
    expect(dialog.textContent).toContain(
      "This removes every game from your play history and from Continue playing on the home page. Your plays, scores, achievements and saves are kept.",
    );
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Clear history" })));
    expect(clear).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("Play history cleared")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "No games played yet" })).toBeTruthy();
    expect(document.activeElement).toBe(h1());
    expect(currentLocation()).toBe("/me/history");
    expect(screen.queryByRole("button", { name: "Clear history" })).toBeNull();
  });

  it("from page 2: drops ?page without another request", async () => {
    const { list } = await setup({ url: "/me/history?page=2", list: async () => pageOf(three(), 30, 2) });
    expect(list).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Clear history" }));
    await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Clear history" })));
    expect(currentLocation()).toBe("/me/history");
    expect(screen.getByRole("heading", { level: 2, name: "No games played yet" })).toBeTruthy();
    expect(list).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(h1());
  });

  it("a failure closes the dialog and toasts", async () => {
    const { clear } = await setup();
    clear.mockRejectedValue(new ApiError("internal", "Nope", 500));
    fireEvent.click(screen.getByRole("button", { name: "Clear history" }));
    await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Clear history" })));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("Couldn't clear your play history")).toBeTruthy();
    expect(titles()).toHaveLength(3);
  });
});

describe("PlayHistoryPage: states and paging", () => {
  it("empty: texts, Browse games, no Clear and no Pagination", async () => {
    await setup({ list: async () => pageOf([], 0) });
    const h2 = screen.getByRole("heading", { level: 2, name: "No games played yet" });
    const empty = h2.closest(".pf-empty")!;
    expect(empty.textContent).toContain("Games you play while signed in appear here, so you can jump back in.");
    expect(empty.querySelector(".pf-empty__icon")!.textContent).toBe(String.fromCodePoint(0x1f579));
    const browse = within(empty as HTMLElement).getByRole("link", { name: "Browse games" });
    expect(browse.getAttribute("href")).toBe("/browse");
    expect(browse.className).toBe("pf-btn pf-btn--primary");
    expect(screen.queryByRole("button", { name: "Clear history" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Pagination" })).toBeNull();
  });

  it("a page past the end", async () => {
    await setup({ url: "/me/history?page=9", list: async () => pageOf([], 3, 9) });
    expect(screen.getByRole("heading", { level: 2, name: "No more games." })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to the first page" }).getAttribute("href")).toBe("/me/history");
  });

  it("an error shows ErrorState with a working retry", async () => {
    let fail = true;
    const { list } = await setup({
      list: async () => {
        if (fail) throw new ApiError("internal", "Database on fire", 500);
        return pageOf(three());
      },
    });
    expect(screen.getByRole("heading", { level: 2, name: "Something went wrong" })).toBeTruthy();
    expect(screen.getByText("Database on fire")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clear history" })).toBeNull();
    fail = false;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(list).toHaveBeenCalledTimes(2);
    expect(titles()).toHaveLength(3);
  });

  it("a network error says Can't reach the server", async () => {
    await setup({
      list: async () => {
        throw new ApiError("network", "Failed to fetch", 0);
      },
    });
    expect(screen.getByRole("heading", { level: 2, name: "Can't reach the server" })).toBeTruthy();
  });

  it("unreadable items show the error", async () => {
    await setup({ list: async () => pageOf([{ game: null, lastPlayedAt: 1 }], 1) });
    expect(screen.getByRole("heading", { level: 2, name: "Something went wrong" })).toBeTruthy();
    expect(screen.getByText("Couldn't read your play history.")).toBeTruthy();
  });

  it("Pagination writes ?page=2 and focuses the h1", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll as unknown as typeof Element.prototype.scrollIntoView;
    const { list } = await setup({ list: async (q) => pageOf(q.page === 2 ? [historyItem("g9", "Second Page")] : three(), 30, q.page ?? 1) });
    const nav = screen.getByRole("navigation", { name: "Pagination" });
    await act(async () => fireEvent.click(within(nav).getByRole("button", { name: "2" })));
    expect(currentLocation()).toBe("/me/history?page=2");
    expect(document.activeElement).toBe(h1());
    expect(scroll).toHaveBeenCalledWith({ block: "start" });
    await waitFor(() => expect(titles()).toEqual(["Second Page"]));
    expect(list).toHaveBeenLastCalledWith({ page: 2, perPage: 24 });
  });
});
