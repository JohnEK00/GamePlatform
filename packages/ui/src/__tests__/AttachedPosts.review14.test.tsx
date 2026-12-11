// Review 14, L1: "Show more posts" keeps keyboard focus and announces through a status line that stays mounted.
// Kept ASCII-only.
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Page, Post } from "../api/types";
import { AttachedPosts } from "../components/AttachedPosts";
import { gameAttachment, miaRef, post } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const posts = (n: number) => Array.from({ length: n }, (_, i) => post("p" + (i + 1), { author: miaRef, attachment: gameAttachment() }));
const pageOf = (items: Post[], total: number, page = 1): Page<Post> => ({ items, total, page, perPage: 5 });

type ListFn = (id: string, q: { page?: number; perPage?: number }) => Promise<Page<Post>>;

async function setup(list: ListFn) {
  const client = makeClient(null);
  const spy = vi.spyOn(client, "listGamePosts").mockImplementation(list as never);
  await renderWith(client, <AttachedPosts target={{ type: "game", id: "g1" }} ownerId={miaRef.id} />);
  await act(async () => {});
  return { spy };
}

const statusLine = () => document.querySelector<HTMLElement>('section.pf-attached-posts p[role="status"]')!;
const cards = () => Array.from(document.querySelectorAll<HTMLElement>("section.pf-attached-posts article.pf-post"));
// By selector: while loading, the spinner's "Loading" label is part of the button's name.
const moreBtn = () => document.querySelector<HTMLButtonElement>("section.pf-attached-posts .pf-posts__more button")!;

describe("AttachedPosts Show more: focus and status (review 14, L1)", () => {
  it("the status line is mounted and empty before anything goes wrong", async () => {
    await setup(async () => pageOf(posts(5), 7));
    const s = statusLine();
    expect(s).not.toBeNull();
    expect(s.textContent).toBe("");
    expect(s.className).toBe("pf-sr-only");
  });

  it("a failure moves focus to Retry, sets the text in the same status element; Retry hands focus to Show more", async () => {
    const all = posts(7);
    let mode: "fail" | "hold" | "ok" = "fail";
    let resolve!: (p: Page<Post>) => void;
    let reject!: (e: unknown) => void;
    await setup((_id, q) => {
      if (q.page !== 2) return Promise.resolve(pageOf(all.slice(0, 5), 7));
      if (mode === "fail") return Promise.reject(new ApiError("internal", "Server hiccup", 500));
      return new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
    });
    const s = statusLine();
    moreBtn().focus();
    await act(async () => fireEvent.click(moreBtn()));
    const retry = screen.getByRole("button", { name: "Retry" });
    expect(document.activeElement).toBe(retry);
    expect(statusLine()).toBe(s);
    expect(s.textContent).toContain("Couldn't load more: Server hiccup");
    expect(s.className).toBe("pf-load-error pf-muted pf-small");
    expect(s.contains(retry)).toBe(true);

    // Retry: the error text and its button go; focus moves to the loading Show more button.
    mode = "hold";
    await act(async () => fireEvent.click(retry));
    expect(document.activeElement).toBe(moreBtn());
    expect(moreBtn().getAttribute("aria-disabled")).toBe("true");
    expect(statusLine()).toBe(s);
    expect(s.textContent).toBe("");

    // It fails again: back to Retry.
    await act(async () => reject(new ApiError("internal", "Still down", 500)));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Retry" }));
    expect(s.textContent).toContain("Couldn't load more: Still down");

    // Retry once more and succeed: the first new card gets focus (the spec rule).
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Retry" })));
    expect(document.activeElement).toBe(moreBtn());
    await act(async () => resolve(pageOf(all.slice(5), 7, 2)));
    expect(cards()).toHaveLength(7);
    expect(document.activeElement).toBe(cards()[5]);
    expect(statusLine()).toBe(s);
    expect(s.textContent).toBe("");
  });

  it("nothing new: focus moves to the last card and the status line says so", async () => {
    await setup(async (_id, q) => (q.page === 2 ? pageOf([], 5, 2) : pageOf(posts(5), 7)));
    const s = statusLine();
    moreBtn().focus();
    await act(async () => fireEvent.click(moreBtn()));
    expect(screen.queryByRole("button", { name: "Show more posts" })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(cards()[4]);
    expect(statusLine()).toBe(s);
    expect(s.textContent).toBe("No more posts.");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("a failure does not steal focus from elsewhere on the page", async () => {
    await setup(async (_id, q) => {
      if (q.page === 2) throw new ApiError("internal", "Server hiccup", 500);
      return pageOf(posts(5), 7);
    });
    fireEvent.click(moreBtn());
    const h2 = screen.getByRole("heading", { level: 2 });
    h2.focus();
    await act(async () => {});
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(document.activeElement).toBe(h2);
  });
});
