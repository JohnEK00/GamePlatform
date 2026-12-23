// F054 section 0.9: "Posts with #tag" on the tag page. Kept ASCII-only.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Post, TagPostsPage } from "../api/types";
import { TagPosts } from "../components/TagPosts";
import { useAuth } from "../context/auth";
import { blockClient, samRef } from "./blockFixtures";
import { leoUser, miaRef, miaUser, post } from "./postFixtures";
import { renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const pageOf = (items: unknown[], nextCursor: string | null = null): TagPostsPage => ({ items: items as Post[], nextCursor });
/** n posts p1..pn with "#puzzle" bodies. */
const posts = (n: number, from = 1) => Array.from({ length: n }, (_, i) => post(`p${from + i}`, { body: `Post ${from + i} #puzzle` }));

type ListFn = (tag: string, q: { cursor?: string | null; limit?: number }) => Promise<TagPostsPage>;

function SignIn() {
  const { login } = useAuth();
  return (
    <button type="button" onClick={() => void login({ username: "leo", password: "pw" })}>
      sign in
    </button>
  );
}

async function setup(list: ListFn, opts: { me?: typeof miaUser | null; tag?: string; blocked?: string[] } = {}) {
  const me = opts.me ?? null;
  const { client } = blockClient(me, opts.blocked ?? []);
  const spy = vi.spyOn(client, "listTagPosts").mockImplementation(list as never);
  const del = vi.spyOn(client, "deletePost").mockResolvedValue(undefined);
  const utils = await renderWith(
    client,
    <>
      <TagPosts tag={opts.tag ?? "puzzle"} />
      <SignIn />
    </>,
    "/tags/puzzle",
    me,
  );
  await act(async () => {});
  return { ...utils, client, spy, del };
}

const section = () => document.querySelector<HTMLElement>("section.pf-tag-posts");
const cards = () => Array.from(document.querySelectorAll<HTMLElement>("section.pf-tag-posts article.pf-post"));
const bodies = () => cards().map((c) => c.querySelector(".pf-post__body")!.textContent);
const moreBtn = () => screen.queryByRole("button", { name: "Show more posts" });

describe("TagPosts: first page", () => {
  it("requests limit=5 without a cursor; the heading, markup and cards in server order", async () => {
    const { spy } = await setup(async () => pageOf(posts(3)));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe("puzzle");
    expect(spy.mock.calls[0][1]).toEqual({ limit: 5 });
    const h2 = screen.getByRole("heading", { level: 2, name: "Posts with #puzzle" });
    expect(h2.id).toBe("pf-tag-posts-title");
    expect(h2.className).toBe("pf-section-title");
    expect(h2.getAttribute("tabindex")).toBe("-1");
    // No count in the heading.
    expect(h2.textContent).toBe("Posts with #puzzle");
    const sec = section()!;
    expect(sec.tagName).toBe("SECTION");
    expect(sec.className).toBe("pf-shelf pf-tag-posts");
    expect(sec.getAttribute("aria-labelledby")).toBe("pf-tag-posts-title");
    expect(sec.querySelector("div.pf-posts")).not.toBeNull();
    expect(bodies()).toEqual(["Post 1 #puzzle", "Post 2 #puzzle", "Post 3 #puzzle"]);
    // The cards keep their attachments and get no badge.
    expect(sec.querySelector(".pf-badge--creator")).toBeNull();
    // nextCursor null: no Show more.
    expect(moreBtn()).toBeNull();
  });

  it("waits for the session to settle before the first request", async () => {
    const { client } = blockClient(miaUser, []);
    let release!: () => void;
    vi.spyOn(client, "me").mockImplementation(() => new Promise((r) => (release = () => r(miaUser))));
    const spy = vi.spyOn(client, "listTagPosts").mockResolvedValue(pageOf(posts(1)));
    await renderWith(client, <TagPosts tag="puzzle" />, "/tags/puzzle");
    expect(spy).not.toHaveBeenCalled();
    await act(async () => release());
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
  });

  it("hidden while loading", async () => {
    await setup(() => new Promise(() => {}));
    expect(section()).toBeNull();
  });

  it("first page empty with a cursor: the next page is fetched and shown (no empty text)", async () => {
    const { spy } = await setup(async (_tag, q) => (q.cursor ? pageOf(posts(2, 6), "c2") : pageOf([{ id: 3 }, null], "c1")));
    expect(spy.mock.calls.map((c) => c[1])).toEqual([{ limit: 5 }, { cursor: "c1", limit: 5 }]);
    expect(bodies()).toEqual(["Post 6 #puzzle", "Post 7 #puzzle"]);
    expect(section()!.querySelector("p.pf-muted:not(.pf-load-error)")).toBeNull();
    expect(moreBtn()).not.toBeNull();
  });

  it("first page empty with a cursor that repeats: Retry, no more requests, no empty text", async () => {
    const { spy } = await setup(async (_tag, q) => (q.cursor ? pageOf([], "c1") : pageOf([], "c1")));
    expect(spy).toHaveBeenCalledTimes(2);
    const sec = section()!;
    expect(sec.querySelector("p.pf-muted:not(.pf-load-error)")).toBeNull();
    expect(within(sec).getByText("Couldn't load more: The posts list stopped advancing.")).toBeTruthy();
    expect(moreBtn()).toBeNull();
    await act(async () => {});
    expect(spy).toHaveBeenCalledTimes(2);
    // Retry asks for the stalled cursor once more, and stalls again without looping.
    await act(async () => fireEvent.click(within(sec).getByRole("button", { name: "Retry" })));
    expect(spy.mock.calls.slice(2).map((c) => c[1])).toEqual([{ cursor: "c1", limit: 5 }]);
    expect(within(sec).getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("empty (signed out): the section with the muted text verbatim (also when every item is unreadable)", async () => {
    await setup(async () => pageOf([{ id: 3 }, null], null));
    const sec = section()!;
    expect(within(sec).getByRole("heading", { level: 2, name: "Posts with #puzzle" })).toBeTruthy();
    const p = sec.querySelector("p.pf-muted")!;
    expect(p.textContent).toBe("No posts with #puzzle yet. Add #puzzle to a post to show it here.");
    expect(moreBtn()).toBeNull();
  });

  it("hidden on 404, with a console.warn", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await setup(async () => {
      throw new ApiError("not_found", "No such API endpoint", 404);
    });
    expect(section()).toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  it("other errors: the heading, the error line and Retry (Loading posts while retrying)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let fail = true;
    let resolve!: (p: TagPostsPage) => void;
    const { spy } = await setup(() => {
      if (fail) return Promise.reject(new ApiError("internal", "Server hiccup", 500));
      return new Promise((r) => (resolve = r));
    });
    const sec = section()!;
    expect(within(sec).getByRole("heading", { level: 2, name: "Posts with #puzzle" })).toBeTruthy();
    const line = sec.querySelector<HTMLElement>("p.pf-load-error.pf-muted.pf-small")!;
    expect(line.getAttribute("role")).toBe("status");
    expect(line.querySelector("span")!.textContent).toBe("Couldn't load posts: Server hiccup");
    const retry = within(line).getByRole("button", { name: "Retry" });
    fail = false;
    act(() => retry.focus());
    await act(async () => fireEvent.click(retry));
    expect(line.querySelector("span")!.textContent).toBe("Loading posts");
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(retry.getAttribute("aria-busy")).toBe("true");
    expect(retry.querySelector(".pf-spinner[aria-hidden='true']")).not.toBeNull();
    expect(spy).toHaveBeenCalledTimes(2);
    await act(async () => resolve(pageOf(posts(2))));
    expect(cards()).toHaveLength(2);
    // The focused Retry went away: focus moves to the first card.
    expect(document.activeElement).toBe(cards()[0]);
  });

  it("not rendered, and no request, for a tag that can't be a #tag", async () => {
    for (const tag of ["tower defense", "1", "a"]) {
      const { spy, unmount } = await setup(async () => pageOf(posts(1)), { tag });
      expect(spy).not.toHaveBeenCalled();
      expect(section()).toBeNull();
      unmount();
    }
  });
});

describe("TagPosts: Show more posts", () => {
  it("sends the cursor, appends, dedupes, hides at nextCursor null and focuses the first new card", async () => {
    const all = posts(9);
    const { spy } = await setup(async (_tag, q) => {
      if (!q.cursor) return pageOf(all.slice(0, 5), "cur/1");
      // p5 again (a dedupe), then p6..p9.
      return pageOf(all.slice(4), null);
    });
    const more = moreBtn()!;
    expect(more.className).toBe("pf-btn pf-btn--sm");
    expect(more.parentElement!.className).toBe("pf-posts__more");
    await act(async () => fireEvent.click(more));
    expect(spy.mock.calls[1][1]).toEqual({ cursor: "cur/1", limit: 5 });
    expect(bodies()).toEqual(all.map((p) => p.body));
    expect(document.activeElement).toBe(cards()[5]);
    expect(moreBtn()).toBeNull();
  });

  it("the button stays while nextCursor is set; aria-disabled, aria-busy and a decorative spinner while loading", async () => {
    const all = posts(12);
    let resolve!: (p: TagPostsPage) => void;
    const { spy } = await setup((_tag, q) => (q.cursor ? new Promise((r) => (resolve = r)) : Promise.resolve(pageOf(all.slice(0, 5), "c1"))));
    await act(async () => fireEvent.click(moreBtn()!));
    const more = section()!.querySelector<HTMLButtonElement>(".pf-posts__more button")!;
    expect(more.getAttribute("aria-disabled")).toBe("true");
    expect(more.getAttribute("aria-busy")).toBe("true");
    expect(more.querySelector(".pf-spinner[aria-hidden='true']")).not.toBeNull();
    await act(async () => fireEvent.click(more));
    expect(spy).toHaveBeenCalledTimes(2);
    await act(async () => resolve(pageOf(all.slice(5, 10), "c2")));
    expect(cards()).toHaveLength(10);
    expect(moreBtn()).not.toBeNull();
    expect(moreBtn()!.hasAttribute("aria-disabled")).toBe(false);
  });

  it("a failure keeps the cards and shows Retry (focused); Retry loads the same cursor", async () => {
    const all = posts(7);
    let fail = true;
    const { spy } = await setup(async (_tag, q) => {
      if (q.cursor) {
        if (fail) throw new ApiError("internal", "Server hiccup", 500);
        return pageOf(all.slice(5), null);
      }
      return pageOf(all.slice(0, 5), "c1");
    });
    await act(async () => fireEvent.click(moreBtn()!));
    expect(cards()).toHaveLength(5);
    expect(screen.getByText("Couldn't load more: Server hiccup")).toBeTruthy();
    expect(moreBtn()).toBeNull();
    const retry = screen.getByRole("button", { name: "Retry" });
    expect(document.activeElement).toBe(retry);
    fail = false;
    await act(async () => fireEvent.click(retry));
    expect(spy.mock.calls[2][1]).toEqual({ cursor: "c1", limit: 5 });
    expect(cards()).toHaveLength(7);
    expect(screen.queryByText(/Couldn't load more/)).toBeNull();
  });

  it("a Show more page with nothing new but a cursor fetches on; a repeated cursor stops with Retry", async () => {
    const all = posts(7);
    const { spy } = await setup(async (_tag, q) => {
      if (!q.cursor) return pageOf(all.slice(0, 5), "c1");
      if (q.cursor === "c1") return pageOf([all[4], { id: 1 }], "c2");
      if (q.cursor === "c2") return pageOf(all.slice(5), "c3");
      return pageOf([], "c3");
    });
    await act(async () => fireEvent.click(moreBtn()!));
    expect(spy.mock.calls.slice(1).map((c) => c[1])).toEqual([
      { cursor: "c1", limit: 5 },
      { cursor: "c2", limit: 5 },
    ]);
    expect(cards()).toHaveLength(7);
    expect(document.activeElement).toBe(cards()[5]);
    // c3 hands back c3: the run stalls after one request, with Retry (focused) and no Show more.
    act(() => moreBtn()!.focus());
    await act(async () => fireEvent.click(moreBtn()!));
    expect(spy).toHaveBeenCalledTimes(4);
    expect(screen.getByText("Couldn't load more: The posts list stopped advancing.")).toBeTruthy();
    expect(moreBtn()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Retry" }));
    await act(async () => {});
    expect(spy).toHaveBeenCalledTimes(4);
    expect(cards()).toHaveLength(7);
  });

  it("a page that adds nothing new and has no cursor ends the list with No more posts. and focus on the last card", async () => {
    const all = posts(5);
    await setup(async (_tag, q) => (q.cursor ? pageOf([all[4], { id: 1 }], null) : pageOf(all, "c1")));
    await act(async () => fireEvent.click(moreBtn()!));
    expect(cards()).toHaveLength(5);
    expect(moreBtn()).toBeNull();
    const status = section()!.querySelector<HTMLElement>("p[role='status']")!;
    expect(status.textContent).toBe("No more posts.");
    expect(document.activeElement).toBe(cards()[4]);
  });
});

describe("TagPosts: deletes, blocks and viewers", () => {
  it("deleting a card removes it and focuses the card now at that index, else the previous, else the h2", async () => {
    const mine = [1, 2, 3].map((i) => post(`p${i}`, { author: miaRef, canDelete: true, body: `Post ${i} #puzzle` }));
    const { del } = await setup(async () => pageOf(mine), { me: miaUser });
    const remove = async (i: number) => {
      fireEvent.click(within(cards()[i]).getByRole("button", { name: /^Delete post by/ }));
      await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" })));
    };
    await remove(1);
    expect(del).toHaveBeenCalledWith("p2");
    expect(bodies()).toEqual(["Post 1 #puzzle", "Post 3 #puzzle"]);
    await waitFor(() => expect(document.activeElement).toBe(cards()[1]));
    await remove(1);
    await waitFor(() => expect(document.activeElement).toBe(cards()[0]));
    await remove(0);
    expect(cards()).toHaveLength(0);
    const h2 = screen.getByRole("heading", { level: 2, name: "Posts with #puzzle" });
    await waitFor(() => expect(document.activeElement).toBe(h2));
    // F058 section 0.2: signed in, the head link is the invitation, so the empty text is shorter.
    expect(section()!.querySelector("p.pf-muted")!.textContent).toBe("No posts with #puzzle yet.");
  });

  it("deleting the last listed post while a cursor is left fetches the next page instead of the empty text", async () => {
    const mine = post("p1", { author: miaRef, canDelete: true, body: "Post 1 #puzzle" });
    const { spy } = await setup(async (_tag, q) => (q.cursor ? pageOf(posts(1, 2), null) : pageOf([mine], "c1")), { me: miaUser });
    fireEvent.click(within(cards()[0]).getByRole("button", { name: /^Delete post by/ }));
    await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" })));
    await waitFor(() => expect(bodies()).toEqual(["Post 2 #puzzle"]));
    expect(spy.mock.calls[1][1]).toEqual({ cursor: "c1", limit: 5 });
    expect(section()!.querySelector("p.pf-muted:not(.pf-load-error)")).toBeNull();
  });

  it("a blocked author's post shows the placeholder", async () => {
    await setup(async () => pageOf([post("p1", { author: samRef, body: "Hi #puzzle" }), ...posts(1, 2)]), { me: miaUser, blocked: [samRef.id] });
    await waitFor(() => expect(section()!.querySelector(".pf-blocked-item")).not.toBeNull());
    expect(within(section()!).getByRole("button", { name: "Show post by @sam" })).toBeTruthy();
    expect(cards()).toHaveLength(1);
  });

  it("a viewer change reloads", async () => {
    const { client, spy } = await setup(async () => pageOf(posts(2)));
    vi.spyOn(client, "login").mockResolvedValue({ token: "tok2", user: leoUser });
    expect(spy).toHaveBeenCalledTimes(1);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "sign in" })));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    expect(spy.mock.calls[1][1]).toEqual({ limit: 5 });
    expect(cards()).toHaveLength(2);
  });
});

// F058 section 0.2: the head row and `Post with #{tag}` (signed in only), and the signed-in empty text.
describe("TagPosts F058: the head link", () => {
  const link = () => document.querySelector<HTMLAnchorElement>("section.pf-tag-posts a.pf-tag-posts__compose");
  const PENCIL = String.fromCodePoint(0x270e);

  const expectHead = () => {
    const sec = section()!;
    const head = sec.querySelector<HTMLElement>(":scope > div.pf-shelf__head.pf-tag-posts__head")!;
    expect(head).not.toBeNull();
    expect(head.className).toBe("pf-shelf__head pf-tag-posts__head");
    const h2 = head.querySelector("h2")!;
    expect(h2.id).toBe("pf-tag-posts-title");
    expect(h2.className).toBe("pf-section-title");
    expect(h2.getAttribute("tabindex")).toBe("-1");
    expect(sec.getAttribute("aria-labelledby")).toBe("pf-tag-posts-title");
    return head;
  };

  const expectLink = () => {
    const head = expectHead();
    const a = within(head).getByRole("link", { name: "Post with #puzzle" }) as HTMLAnchorElement;
    expect(a).toBe(link());
    expect(a.className).toBe("pf-btn pf-btn--ghost pf-btn--sm pf-tag-posts__compose");
    expect(a.getAttribute("href")).toBe("/u/mia/posts?tag=puzzle");
    const glyph = a.querySelector("span")!;
    expect(glyph.getAttribute("aria-hidden")).toBe("true");
    expect(glyph.textContent).toBe(PENCIL);
    expect(a.textContent).toBe(`${PENCIL} Post with #puzzle`);
    // After the heading, in the same row.
    expect(head.firstElementChild!.tagName).toBe("H2");
    expect(head.lastElementChild).toBe(a);
  };

  it("signed in, loaded with posts: the head row with the link", async () => {
    await setup(async () => pageOf(posts(2)), { me: miaUser });
    expectLink();
    expect(cards()).toHaveLength(2);
  });

  it("signed in, empty: the link and the short empty text", async () => {
    await setup(async () => pageOf([], null), { me: miaUser });
    expectLink();
    expect(section()!.querySelector("p.pf-muted")!.textContent).toBe("No posts with #puzzle yet.");
  });

  it("signed in, first-page error: the link stays with the error line", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await setup(() => Promise.reject(new ApiError("internal", "Server hiccup", 500)), { me: miaUser });
    expectLink();
    expect(section()!.querySelector("p.pf-load-error")).not.toBeNull();
  });

  it("the link follows the signed-in user's username", async () => {
    await setup(async () => pageOf(posts(1)), { me: leoUser });
    expect(link()!.getAttribute("href")).toBe("/u/leo/posts?tag=puzzle");
  });

  it("signed out: the head row, no link and the old empty text", async () => {
    await setup(async () => pageOf([], null));
    expectHead();
    expect(link()).toBeNull();
    expect(screen.queryByRole("link", { name: /Post with/ })).toBeNull();
    expect(section()!.querySelector("p.pf-muted")!.textContent).toBe("No posts with #puzzle yet. Add #puzzle to a post to show it here.");
  });

  it("not there while loading, on a 404, or for a tag that can't be a #tag", async () => {
    const one = await setup(() => new Promise(() => {}), { me: miaUser });
    expect(link()).toBeNull();
    one.unmount();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const two = await setup(() => Promise.reject(new ApiError("not_found", "No such API endpoint", 404)), { me: miaUser });
    expect(section()).toBeNull();
    expect(link()).toBeNull();
    two.unmount();
    await setup(async () => pageOf(posts(1)), { me: miaUser, tag: "tower defense" });
    expect(section()).toBeNull();
    expect(link()).toBeNull();
  });

  it("the heading focus rules are unchanged (the last delete focuses the h2)", async () => {
    const mine = [post("p1", { author: miaRef, canDelete: true, body: "Only #puzzle" })];
    await setup(async () => pageOf(mine), { me: miaUser });
    fireEvent.click(within(cards()[0]).getByRole("button", { name: /^Delete post by/ }));
    await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" })));
    const h2 = screen.getByRole("heading", { level: 2, name: "Posts with #puzzle" });
    await waitFor(() => expect(document.activeElement).toBe(h2));
    expectLink();
  });
});
