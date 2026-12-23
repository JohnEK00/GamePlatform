// F055 section 0.9: the Saved posts page (/me/saved). ASCII only.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Post, SavedPost, SavedPostsPage as Page } from "../api/types";
import { SavedPostsPage } from "../pages/SavedPostsPage";
import { blockClient, samRef } from "./blockFixtures";
import { menuItem } from "./itemMenuHelpers";
import { miaRef, miaUser } from "./postFixtures";
import { renderWith } from "./postRender";
import { deferred, kaiRef, socialPost } from "./postReplyFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const MORE = String.fromCodePoint(0x22ef);

const item = (id: string, over: Partial<Post> = {}): SavedPost => ({
  post: socialPost(id, { author: kaiRef, body: `Saved ${id}`, saved: true, ...over }),
  savedAt: "2026-12-20T10:00:00.000Z",
});
const pageOf = (items: unknown[], nextCursor: string | null = null) => ({ items, nextCursor }) as Page;

type Opts = { blocked?: string[] };

async function setup(pages: (Page | Error | Promise<Page>)[], opts: Opts = {}) {
  const b = blockClient(miaUser, opts.blocked ?? []);
  let i = 0;
  const list = vi.spyOn(b.client, "listSavedPosts").mockImplementation(async () => {
    const next = pages[Math.min(i++, pages.length - 1)];
    if (next instanceof Error) throw next;
    return next;
  });
  const unsave = vi.spyOn(b.client, "unsavePost").mockResolvedValue({ saved: false });
  const save = vi.spyOn(b.client, "savePost").mockResolvedValue({ saved: true });
  const del = vi.spyOn(b.client, "deletePost").mockResolvedValue(undefined);
  await renderWith(b.client, <SavedPostsPage />, "/me/saved", miaUser);
  return { ...b, list, unsave, save, del };
}

const h1 = () => screen.getByRole("heading", { level: 1 });
const cards = () => Array.from(document.querySelectorAll<HTMLElement>(".pf-saved-page__list > *"));
const cardIds = () => cards().map((c) => c.getAttribute("data-post-id"));
const moreOf = (id: string) => document.querySelector<HTMLElement>(`article[data-post-id="${id}"] .pf-itemmenu__btn`);

describe("SavedPostsPage: loading and states", () => {
  it("the first request, the header, and the cards in server order", async () => {
    const { list } = await setup([pageOf([item("p1"), item("p2")])]);
    expect(list).toHaveBeenCalledTimes(1);
    expect(list.mock.calls[0][0]).toEqual({ limit: 20 });
    expect(h1().textContent).toBe("Saved posts");
    expect(screen.getByText("Posts you saved, newest first. Only you can see this list.")).toBeTruthy();
    expect(document.title).toContain("Saved posts");
    expect(document.querySelector(".pf-container.pf-page.pf-saved-page")).not.toBeNull();
    expect(cardIds()).toEqual(["p1", "p2"]);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("skeletons with the Loading saved posts status while the first page loads", async () => {
    const d = deferred<Page>();
    await setup([d.promise]);
    expect(document.querySelectorAll(".pf-post--skeleton").length).toBe(3);
    expect(screen.getByText("Loading saved posts").getAttribute("role")).toBe("status");
    expect(screen.getByText("Loading saved posts").className).toBe("pf-sr-only");
    await act(async () => d.resolve(pageOf([item("p1")])));
    expect(screen.queryByText("Loading saved posts")).toBeNull();
    expect(cardIds()).toEqual(["p1"]);
  });

  it("error: ErrorState (h2) with Try again, which reloads", async () => {
    const { list } = await setup([new ApiError("not_found", "No such API endpoint", 404), pageOf([item("p1")])]);
    expect(screen.getByRole("heading", { level: 2, name: "Something went wrong" })).toBeTruthy();
    expect(screen.getByText("No such API endpoint")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(list).toHaveBeenCalledTimes(2);
    expect(cardIds()).toEqual(["p1"]);
  });

  it("empty: icon, title, body and Go to your feed", async () => {
    await setup([pageOf([])]);
    expect(screen.getByRole("heading", { level: 2, name: "No saved posts yet" })).toBeTruthy();
    expect(screen.getByText(`Save a post from its More actions menu (${MORE}) to read it here later.`)).toBeTruthy();
    expect(document.querySelector(".pf-empty__icon")!.textContent).toBe(String.fromCodePoint(0x1f516));
    const link = screen.getByRole("link", { name: "Go to your feed" });
    expect(link.getAttribute("href")).toBe("/feed");
    expect(link.className).toBe("pf-btn pf-btn--primary");
  });

  it("unreadable: items that don't pass isValidSavedPost", async () => {
    await setup([pageOf([{ post: { id: "x" } }, { savedAt: "2026-12-20T10:00:00.000Z" }])]);
    expect(screen.getByText("Couldn't read your saved posts.")).toBeTruthy();
  });

  it("a blocked author's post shows the placeholder; after Show post its menu has Unsave post and no Block", async () => {
    await setup([pageOf([item("p1", { author: samRef })])], { blocked: [samRef.id] });
    expect(document.querySelector(".pf-saved-page__list .pf-blocked-item")!.textContent).toBe("Hidden: you blocked @sam.Show post");
    expect(document.querySelector('article[data-post-id="p1"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show post by @sam" }));
    const m = within(document.querySelector<HTMLElement>('article[data-post-id="p1"]')!);
    fireEvent.click(m.getByRole("button", { name: "More actions for post by Sam" }));
    expect(screen.getByRole("menuitem", { name: "Unsave post by Sam" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Block @sam" })).toBeNull();
  });
});

describe("SavedPostsPage: Load more", () => {
  it("sends the cursor, appends, dedupes, and hides at nextCursor null", async () => {
    const { list } = await setup([pageOf([item("p1"), item("p2")], "42"), pageOf([item("p2"), item("p3")], null)]);
    const btn = screen.getByRole("button", { name: "Load more" });
    // UI-POLISH-3 section 5: the page-level Load more is a default pf-btn (DESIGN 4.14).
    expect(btn.className).toBe("pf-btn");
    await act(async () => {
      fireEvent.click(btn);
    });
    expect(list.mock.calls[1][0]).toEqual({ cursor: "42", limit: 20 });
    expect(cardIds()).toEqual(["p1", "p2", "p3"]);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("aria-busy and a decorative spinner while loading; focus moves to the first new card when the button goes", async () => {
    const d = deferred<Page>();
    await setup([pageOf([item("p1")], "7"), d.promise]);
    const btn = screen.getByRole("button", { name: "Load more" });
    btn.focus();
    await act(async () => {
      fireEvent.click(btn);
    });
    expect(btn.getAttribute("aria-busy")).toBe("true");
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    expect(btn.querySelector(".pf-spinner")!.getAttribute("aria-hidden")).toBe("true");
    expect((btn.querySelector(".pf-spinner") as HTMLElement).style.width).toBe("14px");
    await act(async () => d.resolve(pageOf([item("p2")], null)));
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('article[data-post-id="p2"]')));
  });

  it("a failure shows Couldn't load more posts. with Retry, which loads again", async () => {
    const { list } = await setup([pageOf([item("p1")], "7"), new ApiError("internal", "Boom", 500), pageOf([item("p2")], null)]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    });
    expect(screen.getByText("Couldn't load more posts.")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    });
    expect(list).toHaveBeenCalledTimes(3);
    expect(list.mock.calls[2][0]).toEqual({ cursor: "7", limit: 20 });
    expect(cardIds()).toEqual(["p1", "p2"]);
    expect(screen.queryByText("Couldn't load more posts.")).toBeNull();
  });
});

describe("SavedPostsPage: refill when no card is left (review 18 M1)", () => {
  const ids = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, k) => `p${from + k}`);

  async function unsave(id: string) {
    const btn = moreOf(id)!;
    fireEvent.click(btn);
    const menu = document.getElementById(btn.getAttribute("aria-controls")!)!;
    await act(async () => {
      fireEvent.click(within(menu).getByRole("menuitem", { name: "Unsave post by Kai" }));
    });
  }

  it("25 saves: unsaving all 20 loaded cards shows the remaining 5 without a reload; focus on the first new card", async () => {
    const { list } = await setup([pageOf(ids(1, 20).map((id) => item(id)), "c1"), pageOf(ids(21, 25).map((id) => item(id)), null)]);
    expect(cardIds()).toEqual(ids(1, 20));
    for (const id of ids(1, 20)) await unsave(id);
    await waitFor(() => expect(cardIds()).toEqual(ids(21, 25)));
    expect(list).toHaveBeenCalledTimes(2);
    expect(list.mock.calls[1][0]).toEqual({ cursor: "c1", limit: 20 });
    expect(screen.queryByRole("heading", { level: 2, name: "No saved posts yet" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(moreOf("p21")));
  });

  it("while the refill loads: a polite Loading saved posts status, no empty state and no Load more", async () => {
    const d = deferred<Page>();
    await setup([pageOf([item("p1")], "c1"), d.promise]);
    await unsave("p1");
    expect(screen.getByText("Loading saved posts").getAttribute("role")).toBe("status");
    expect(screen.queryByRole("heading", { level: 2, name: "No saved posts yet" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(document.activeElement).toBe(h1());
    await act(async () => d.resolve(pageOf([item("p2")], "c2")));
    expect(cardIds()).toEqual(["p2"]);
    expect(document.activeElement).toBe(moreOf("p2"));
    expect(screen.getByRole("button", { name: "Load more" })).toBeTruthy();
  });

  it("the refill finds nothing more: the empty state, with focus on its heading", async () => {
    const { list } = await setup([pageOf([item("p1")], "c1"), pageOf([], null)]);
    await unsave("p1");
    const h2 = await screen.findByRole("heading", { level: 2, name: "No saved posts yet" });
    expect(list).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(document.activeElement).toBe(h2));
  });

  it("a first page that is empty but has a cursor: the next page is shown", async () => {
    const { list } = await setup([pageOf([], "c1"), pageOf([item("p1"), item("p2")], null)]);
    await waitFor(() => expect(cardIds()).toEqual(["p1", "p2"]));
    expect(list).toHaveBeenCalledTimes(2);
    expect(list.mock.calls[1][0]).toEqual({ cursor: "c1", limit: 20 });
    expect(screen.queryByRole("heading", { level: 2, name: "No saved posts yet" })).toBeNull();
  });

  it("empty pages keep being skipped while the cursor advances", async () => {
    const { list } = await setup([pageOf([], "c1"), pageOf([], "c2"), pageOf([item("p1")], null)]);
    await waitFor(() => expect(cardIds()).toEqual(["p1"]));
    expect(list).toHaveBeenCalledTimes(3);
    expect(list.mock.calls[2][0]).toEqual({ cursor: "c2", limit: 20 });
  });

  it("a cursor that doesn't advance stops the refill and offers Retry (no loop)", async () => {
    const { list } = await setup([pageOf([], "c1"), pageOf([], "c1")]);
    await screen.findByText("Couldn't load more posts.");
    expect(list).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("heading", { level: 2, name: "No saved posts yet" })).toBeNull();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("a refill failure shows Retry, which loads the page", async () => {
    const { list } = await setup([pageOf([], "c1"), new ApiError("internal", "Boom", 500), pageOf([item("p1")], null)]);
    await screen.findByText("Couldn't load more posts.");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    });
    expect(list).toHaveBeenCalledTimes(3);
    expect(list.mock.calls[2][0]).toEqual({ cursor: "c1", limit: 20 });
    expect(cardIds()).toEqual(["p1"]);
  });

  it("truly empty (no cursor): the empty state and a single request", async () => {
    const { list } = await setup([pageOf([], null)]);
    expect(screen.getByRole("heading", { level: 2, name: "No saved posts yet" })).toBeTruthy();
    expect(list).toHaveBeenCalledTimes(1);
  });
});

describe("SavedPostsPage: removing and Undo", () => {
  const three = () => pageOf([item("p1", { author: kaiRef }), item("p2", { author: kaiRef }), item("p3", { author: kaiRef })]);

  async function unsave(id: string) {
    const btn = moreOf(id)!;
    fireEvent.click(btn);
    const menu = document.getElementById(btn.getAttribute("aria-controls")!)!;
    await act(async () => {
      fireEvent.click(within(menu).getByRole("menuitem", { name: "Unsave post by Kai" }));
    });
  }

  it("an unsave removes the card after the response; focus on the next card's More actions", async () => {
    const { unsave: call } = await setup([three()]);
    await unsave("p2");
    expect(call).toHaveBeenCalledWith("p2");
    expect(cardIds()).toEqual(["p1", "p3"]);
    expect(document.activeElement).toBe(moreOf("p3"));
    expect(screen.getByText("Removed from saved posts")).toBeTruthy();
  });

  it("the last card: focus on the previous card's More actions; the only card: the h1", async () => {
    await setup([three()]);
    await unsave("p3");
    expect(document.activeElement).toBe(moreOf("p2"));
    await unsave("p2");
    await unsave("p1");
    expect(cardIds()).toEqual([]);
    expect(document.activeElement).toBe(h1());
    expect(screen.getByRole("heading", { level: 2, name: "No saved posts yet" })).toBeTruthy();
  });

  it("Undo puts it back in place, with focus on its More actions", async () => {
    const { save } = await setup([three()]);
    await unsave("p2");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    expect(save).toHaveBeenCalledWith("p2");
    expect(cardIds()).toEqual(["p1", "p2", "p3"]);
    expect(document.activeElement).toBe(moreOf("p2"));
    expect(screen.getByText("Post saved")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "View saved posts" })).toBeNull();
  });

  it("Delete on your own saved post removes the card", async () => {
    const { del } = await setup([pageOf([item("p1", { author: miaRef, canDelete: true }), item("p2")])]);
    fireEvent.click(screen.getByRole("button", { name: "Delete post by Mia" }));
    const dialog = screen.getByRole("dialog", { name: "Delete this post?" });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    });
    expect(del).toHaveBeenCalledWith("p1");
    expect(cardIds()).toEqual(["p2"]);
    expect(document.activeElement).toBe(moreOf("p2"));
  });

  it("the menu entry reads Unsave post on the page (posts are saved)", async () => {
    await setup([three()]);
    expect(menuItem("More actions for post by Kai", "Unsave post by Kai", document.querySelector('article[data-post-id="p1"]') as HTMLElement)).toBeTruthy();
  });
});
