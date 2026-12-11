// Review 14, L1: the gallery's "Load more" keeps keyboard focus and announces through a status line that stays mounted.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../api/client";
import type { Page, Screenshot, User } from "../api/types";
import { ScreenshotGallery } from "../components/ScreenshotGallery";
import { WebGameProviders } from "../WebGameApp";

const me: User = { id: "u1", username: "bob", displayName: "Bob", avatarUrl: null, bio: "", createdAt: "2026-01-01T00:00:00Z", role: "user" };
const alice = { id: "u2", username: "alice", displayName: "Alice", avatarUrl: null };

function shot(i: number): Screenshot {
  return {
    id: `s${i}`,
    gameId: "g1",
    author: alice,
    caption: `Caption ${i}`,
    imageUrl: `/media/screenshots/s${i}.png`,
    thumbUrl: `/media/screenshots/s${i}_t.jpg`,
    width: 1280,
    height: 720,
    gameVersion: 3,
    createdAt: "2026-11-14T15:30:12Z",
    canDelete: false,
  };
}
const shots = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => shot(from + i));
const page = (items: Screenshot[], total: number, p = 1): Page<Screenshot> => ({ items, total, page: p, perPage: 12 });

type ListFn = (gameId: string, q: { page?: number; perPage?: number }) => Promise<Page<Screenshot>>;

async function setup(list: ListFn) {
  localStorage.setItem("webgame.token", "tok");
  const client = new ApiClient({ baseUrl: "http://api.test" });
  vi.spyOn(client, "me").mockResolvedValue(me);
  vi.spyOn(client, "listMyFavorites").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 100 });
  vi.spyOn(client, "listScreenshots").mockImplementation(list as never);
  render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
      <MemoryRouter>
        <ScreenshotGallery game={{ id: "g1", title: "Space Dodge", isOwner: false }} />
      </MemoryRouter>
    </WebGameProviders>,
  );
  await waitFor(() => expect(client.me).toHaveBeenCalled());
  await act(async () => {});
  await waitFor(() => expect(items().length).toBeGreaterThan(0));
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const items = () => Array.from(document.querySelectorAll<HTMLElement>(".pf-shots__item"));
const statusLine = () => document.querySelector<HTMLElement>('section.pf-shots p[role="status"]')!;
const moreBtn = () => screen.getByRole("button", { name: /Load more/ });

describe("ScreenshotGallery Load more: focus and status (review 14, L1)", () => {
  it("a failure moves focus to Retry in the same, already-mounted status line; Retry hands focus back to Load more", async () => {
    let fail = true;
    let resolve!: (p: Page<Screenshot>) => void;
    await setup((_g, q) => {
      if (q.page !== 2) return Promise.resolve(page(shots(1, 12), 14));
      if (fail) return Promise.reject(new ApiError("internal", "Server hiccup", 500));
      return new Promise((r) => (resolve = r));
    });
    const s = statusLine();
    expect(s.textContent).toBe("");
    moreBtn().focus();
    await act(async () => fireEvent.click(moreBtn()));
    const retry = screen.getByRole("button", { name: "Retry" });
    expect(document.activeElement).toBe(retry);
    expect(statusLine()).toBe(s);
    expect(s.textContent).toContain("Couldn't load more: Server hiccup");

    fail = false;
    await act(async () => fireEvent.click(retry));
    expect(document.activeElement).toBe(moreBtn());
    expect(s.textContent).toBe("");
    // All loaded: the focused Load more button goes, so the first new item takes focus.
    await act(async () => resolve(page(shots(13, 14), 14, 2)));
    expect(items()).toHaveLength(14);
    expect(screen.queryByRole("button", { name: /Load more/ })).toBeNull();
    expect(document.activeElement).toBe(items()[12]);
  });

  it("nothing new: the button goes, focus moves to the last item and the status line says so", async () => {
    await setup(async (_g, q) => (q.page === 2 ? page([], 12, 2) : page(shots(1, 12), 14)));
    const s = statusLine();
    moreBtn().focus();
    await act(async () => fireEvent.click(moreBtn()));
    expect(screen.queryByRole("button", { name: /Load more/ })).toBeNull();
    expect(document.activeElement).toBe(items()[11]);
    expect(statusLine()).toBe(s);
    expect(s.textContent).toBe("No more screenshots.");
  });

  it("more pages left: focus stays on Load more", async () => {
    await setup(async (_g, q) => (q.page === 2 ? page(shots(13, 24), 30, 2) : page(shots(1, 12), 30)));
    const btn = moreBtn();
    btn.focus();
    await act(async () => fireEvent.click(btn));
    expect(items()).toHaveLength(24);
    expect(document.activeElement).toBe(moreBtn());
  });
});
