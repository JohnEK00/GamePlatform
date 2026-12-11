// Review 14, L1 follow-up: the profile Posts and Screenshots "Load more" keep keyboard focus and announce through a
// status line that stays mounted. Kept ASCII-only.
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Page, Post, UserScreenshot } from "../api/types";
import { ProfilePosts } from "../components/ProfilePosts";
import { ProfileScreenshots } from "../components/ProfileScreenshots";
import { miaRef, miaUser, post } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

type Q = { page?: number; perPage?: number };

// ---------------------------------------------------------------- fixtures

const posts = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => post("p" + (from + i), { author: miaRef }));
const postPage = (items: Post[], total: number, page = 1): Page<Post> => ({ items, total, page, perPage: 20 });

function shot(i: number): UserScreenshot {
  return {
    id: `s${i}`,
    gameId: `g${i}`,
    author: miaRef,
    caption: "",
    imageUrl: `/media/screenshots/s${i}.png`,
    thumbUrl: `/media/screenshots/s${i}_t.jpg`,
    width: 1280,
    height: 720,
    gameVersion: 1,
    createdAt: "2026-11-14T15:30:12Z",
    canDelete: false,
    game: { id: `g${i}`, title: `Game ${i}` },
  };
}
const shots = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => shot(from + i));
const shotPage = (items: UserScreenshot[], total: number, page = 1): Page<UserScreenshot> => ({ items, total, page, perPage: 12 });

// ---------------------------------------------------------------- the two components, one table

type Kind = {
  name: string;
  perPage: number;
  noMoreText: string;
  /** Renders the component with a list implementation over rows numbered from 1. */
  setup: (list: (q: Q) => Promise<unknown>) => Promise<void>;
  /** A page of rows `from..to` out of `total`. */
  pageOf: (from: number, to: number, total: number, page?: number) => unknown;
  items: () => HTMLElement[];
  statusLine: () => HTMLElement;
  moreBtn: () => HTMLButtonElement;
};

const postsKind: Kind = {
  name: "ProfilePosts (Posts section)",
  perPage: 20,
  noMoreText: "No more posts.",
  setup: async (list) => {
    const client = makeClient(miaUser);
    vi.spyOn(client, "listUserPosts").mockImplementation(((_u: string, q: Q) => list(q)) as never);
    await renderWith(client, <ProfilePosts username="mia" isMe />, "/", miaUser);
    await act(async () => {});
  },
  pageOf: (from, to, total, page = 1) => postPage(posts(from, to), total, page),
  items: () => Array.from(document.querySelectorAll<HTMLElement>(".pf-profile-posts article.pf-post")),
  statusLine: () => document.querySelector<HTMLElement>('.pf-profile-posts p[role="status"]')!,
  moreBtn: () => document.querySelector<HTMLButtonElement>(".pf-profile-posts .pf-posts__more button")!,
};

const shotsKind: Kind = {
  name: "ProfileScreenshots (Screenshots section)",
  perPage: 12,
  noMoreText: "No more screenshots.",
  setup: async (list) => {
    const client = makeClient(miaUser);
    vi.spyOn(client, "listUserScreenshots").mockImplementation(((_u: string, q: Q) => list(q)) as never);
    await renderWith(client, <ProfileScreenshots username="mia" isMe />, "/", miaUser);
    await act(async () => {});
  },
  pageOf: (from, to, total, page = 1) => shotPage(shots(from, to), total, page),
  items: () => Array.from(document.querySelectorAll<HTMLElement>(".pf-profile-shots .pf-shots__item")),
  statusLine: () => document.querySelector<HTMLElement>('.pf-profile-shots p[role="status"]')!,
  moreBtn: () => document.querySelector<HTMLButtonElement>(".pf-profile-shots .pf-shots__more button")!,
};

describe.each([postsKind, shotsKind])("$name Load more: focus and status (review 14, L1)", (k) => {
  const n = k.perPage;

  it("the status line is mounted and empty at first", async () => {
    await k.setup(async () => k.pageOf(1, n, n + 2));
    expect(k.items()).toHaveLength(n);
    const s = k.statusLine();
    expect(s).not.toBeNull();
    expect(s.textContent).toBe("");
    expect(s.className).toBe("pf-sr-only");
  });

  it("a failure focuses Retry in the same status line; Retry hands focus to the loading button; a second failure returns to Retry", async () => {
    let mode: "fail" | "hold" = "fail";
    let resolve!: (p: unknown) => void;
    let reject!: (e: unknown) => void;
    await k.setup((q) => {
      if ((q.page ?? 1) === 1) return Promise.resolve(k.pageOf(1, n, n + 2));
      if (mode === "fail") return Promise.reject(new ApiError("internal", "Server hiccup", 500));
      return new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
    });
    const s = k.statusLine();
    k.moreBtn().focus();
    await act(async () => fireEvent.click(k.moreBtn()));
    const retry = screen.getByRole("button", { name: "Retry" });
    expect(document.activeElement).toBe(retry);
    expect(k.statusLine()).toBe(s);
    expect(s.textContent).toContain("Couldn't load more: Server hiccup");
    expect(s.contains(retry)).toBe(true);

    mode = "hold";
    await act(async () => fireEvent.click(retry));
    expect(document.activeElement).toBe(k.moreBtn());
    expect(k.moreBtn().getAttribute("aria-disabled")).toBe("true");
    expect(s.textContent).toBe("");

    await act(async () => reject(new ApiError("internal", "Still down", 500)));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Retry" }));
    expect(s.textContent).toContain("Couldn't load more: Still down");

    // Retry and succeed: everything is loaded, so the button goes and the first new item takes focus.
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Retry" })));
    expect(document.activeElement).toBe(k.moreBtn());
    await act(async () => resolve(k.pageOf(n + 1, n + 2, n + 2, 2)));
    expect(k.items()).toHaveLength(n + 2);
    expect(k.moreBtn()).toBeNull();
    expect(document.activeElement).toBe(k.items()[n]);
    expect(k.statusLine()).toBe(s);
    expect(s.textContent).toBe("");
  });

  it("nothing new: the button goes, focus moves to the last item and the status line says so", async () => {
    await k.setup(async (q) => ((q.page ?? 1) === 1 ? k.pageOf(1, n, n + 2) : k.pageOf(1, 0, n, 2)));
    const s = k.statusLine();
    k.moreBtn().focus();
    await act(async () => fireEvent.click(k.moreBtn()));
    expect(k.moreBtn()).toBeNull();
    expect(document.activeElement).toBe(k.items()[n - 1]);
    expect(k.statusLine()).toBe(s);
    expect(s.textContent).toBe(k.noMoreText);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("focus elsewhere on the page is never taken (failure or nothing new)", async () => {
    let fail = true;
    await k.setup(async (q) => {
      if ((q.page ?? 1) === 1) return k.pageOf(1, n, n + 2);
      if (fail) throw new ApiError("internal", "Server hiccup", 500);
      return k.pageOf(1, 0, n, 2);
    });
    const other = k.items()[0];
    fireEvent.click(k.moreBtn());
    other.focus();
    await act(async () => {});
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(document.activeElement).toBe(other);
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    other.focus();
    await act(async () => {});
    expect(k.statusLine().textContent).toBe(k.noMoreText);
    expect(document.activeElement).toBe(other);
  });

  it("more pages left: focus stays on Load more", async () => {
    await k.setup(async (q) => {
      const p = q.page ?? 1;
      return k.pageOf((p - 1) * n + 1, p * n, n * 3, p);
    });
    const btn = k.moreBtn();
    btn.focus();
    await act(async () => fireEvent.click(btn));
    expect(k.items()).toHaveLength(2 * n);
    expect(document.activeElement).toBe(k.moreBtn());
  });
});
