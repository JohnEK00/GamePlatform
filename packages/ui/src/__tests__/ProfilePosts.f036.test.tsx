// F045 (with F036) section 0.7: the pinned post in ProfilePosts. Kept ASCII-only.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Page, PageQuery, Post, User } from "../api/types";
import { ProfilePosts, type ProfilePostsProps } from "../components/ProfilePosts";
import { leoUser, miaRef, miaUser, page, post } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const mine = (id: string, over: Partial<Post> = {}) => post(id, { author: miaRef, canDelete: true, ...over });
type ListFn = (username: string, q: PageQuery) => Promise<Page<Post>>;

/** Renders ProfilePosts; `Reload` swaps the `pinned` prop for `next` (what a profile shell reload does). */
function Harness(props: ProfilePostsProps & { next?: Post | null }) {
  const { next, ...rest } = props;
  const [pinned, setPinned] = useState(rest.pinned);
  return (
    <>
      <ProfilePosts {...rest} pinned={pinned} />
      <button type="button" onClick={() => setPinned(next === undefined ? undefined : next ? { ...next } : null)}>
        Reload
      </button>
    </>
  );
}

async function setup(props: Partial<ProfilePostsProps> & { next?: Post | null }, list: ListFn, me: User | null = miaUser) {
  const client = makeClient(me);
  const spy = vi.spyOn(client, "listUserPosts").mockImplementation(list as typeof client.listUserPosts);
  const pin = vi.spyOn(client, "pinPost").mockImplementation(async (id) => mine(id, { pinned: true, body: `Post ${id} (pinned)` }));
  const unpin = vi.spyOn(client, "unpinPost").mockImplementation(async (id) => mine(id, { pinned: false }));
  const del = vi.spyOn(client, "deletePost").mockResolvedValue(undefined);
  const onChanged = vi.fn();
  const utils = await renderWith(
    client,
    <Harness username="mia" isMe={me?.id === miaUser.id} onChanged={onChanged} {...props} />,
    "/u/mia/posts",
    me,
  );
  await act(async () => {});
  return { ...utils, client, spy, pin, unpin, del, onChanged };
}

const cards = () => Array.from(document.querySelectorAll<HTMLElement>("article.pf-post"));
const ids = () => cards().map((c) => c.getAttribute("data-post-id"));
const pinnedIds = () => cards().filter((c) => c.classList.contains("pf-post--pinned")).map((c) => c.getAttribute("data-post-id"));
const card = (id: string) => document.querySelector<HTMLElement>(`article[data-post-id="${id}"]`)!;
/** F056: Pin to profile / Unpin is a More actions item; this opens the card's menu and returns the item (or null). */
const pinItem = (c: HTMLElement) => {
  const more = c.querySelector<HTMLButtonElement>(".pf-itemmenu__btn");
  if (!more) return null;
  if (more.getAttribute("aria-expanded") !== "true") fireEvent.click(more);
  return c.querySelector<HTMLButtonElement>(".pf-post__pin");
};
/** Every card's pin item text, in card order (opens each card's menu in turn). */
const pinButtons = () => cards().flatMap((c) => {
  const item = pinItem(c);
  return item ? [item.textContent] : [];
});

describe("ProfilePosts F045: order", () => {
  it("the pinned post first with Pinned, not repeated in the list", async () => {
    await setup({ pinned: mine("p2", { pinned: true }) }, async () => page([mine("p1"), mine("p2", { pinned: true }), mine("p3")], 3));
    expect(ids()).toEqual(["p2", "p1", "p3"]);
    expect(pinnedIds()).toEqual(["p2"]);
    expect(within(card("p2")).getByText("Pinned")).toBeTruthy();
  });

  it("a pinned post older than the loaded pages still shows first", async () => {
    await setup({ pinned: mine("old", { pinned: true }) }, async () => page([mine("p1"), mine("p2")], 30));
    expect(ids()).toEqual(["old", "p1", "p2"]);
    // Load more still counts the raw items.
    expect(screen.getByRole("button", { name: /Load more/ })).toBeTruthy();
  });

  it("the shelf: the pinned post plus 2 more, See all unchanged", async () => {
    const { spy } = await setup({ preview: 3, pinned: mine("p9", { pinned: true }) }, async () => page([mine("p1"), mine("p2"), mine("p3")], 7, 1, 3));
    expect(spy).toHaveBeenCalledWith("mia", { page: 1, perPage: 3 });
    expect(ids()).toEqual(["p9", "p1", "p2"]);
    expect(screen.getByRole("link", { name: /See all 7 posts/ })).toBeTruthy();
    expect(pinButtons()).toEqual([]);
  });

  it("the shelf with the pinned post among the first 3: pinned, then the other 2", async () => {
    await setup({ preview: 3, pinned: mine("p2", { pinned: true }) }, async () => page([mine("p1"), mine("p2"), mine("p3")], 3, 1, 3));
    expect(ids()).toEqual(["p2", "p1", "p3"]);
  });

  it("pinned undefined (older server): exactly the F030 order, no label, no buttons even with pinControls", async () => {
    await setup({ pinControls: true }, async () => page([mine("p1"), mine("p2", { pinned: true })], 2));
    expect(ids()).toEqual(["p1", "p2"]);
    expect(pinnedIds()).toEqual([]);
    expect(pinButtons()).toEqual([]);
  });

  it("pinned null: the list as before, with Pin buttons when pinControls", async () => {
    await setup({ pinned: null, pinControls: true }, async () => page([mine("p1"), mine("p2")], 2));
    expect(ids()).toEqual(["p1", "p2"]);
    expect(pinButtons()).toEqual(["Pin to profile", "Pin to profile"]);
    expect(pinItem(card("p1"))!.getAttribute("aria-haspopup")).toBeNull();
  });

  it("an invalid pinned post is ignored", async () => {
    await setup({ pinned: { id: 5 } as unknown as Post }, async () => page([mine("p1")], 1));
    expect(ids()).toEqual(["p1"]);
  });

  it("another user's profile: the pinned card first, no Pin buttons", async () => {
    await setup({ pinned: mine("p2", { pinned: true, canDelete: false }), pinControls: false }, async () => page([mine("p1", { canDelete: false })], 1), leoUser);
    expect(ids()).toEqual(["p2", "p1"]);
    expect(pinnedIds()).toEqual(["p2"]);
    expect(pinButtons()).toEqual([]);
  });

  it("another user's shelf with only a pinned post shows it (the list counts as not empty)", async () => {
    await setup({ preview: 3, pinned: mine("p2", { pinned: true, canDelete: false }) }, async () => page([], 0, 1, 3), leoUser);
    expect(ids()).toEqual(["p2"]);
  });
});

describe("ProfilePosts F045: pin and unpin", () => {
  it("pinControls gives every own card a button: Unpin on the pinned one, Pin to profile (with a dialog) on the rest", async () => {
    await setup({ pinned: mine("p2", { pinned: true }), pinControls: true }, async () => page([mine("p1"), mine("p2", { pinned: true })], 2));
    expect(pinButtons()).toEqual(["Unpin", "Pin to profile"]);
    expect(pinItem(card("p1"))!.getAttribute("aria-haspopup")).toBe("dialog");
  });

  it("pinning moves the card to the top, focuses it and calls onChanged; the second pin asks first", async () => {
    const { pin, onChanged } = await setup({ pinned: null, pinControls: true }, async () => page([mine("p1"), mine("p2"), mine("p3")], 3));
    const item = pinItem(card("p3"))!;
    expect(item.textContent).toBe("Pin to profile");
    await act(async () => {
      fireEvent.click(item);
    });
    expect(pin).toHaveBeenCalledWith("p3");
    expect(ids()).toEqual(["p3", "p1", "p2"]);
    expect(pinnedIds()).toEqual(["p3"]);
    expect(card("p3").querySelector(".pf-post__body")!.textContent).toBe("Post p3 (pinned)");
    await waitFor(() => expect(document.activeElement).toBe(card("p3")));
    expect(onChanged).toHaveBeenCalledTimes(1);

    // The second pin replaces the first after the dialog.
    fireEvent.click(pinItem(card("p2"))!);
    const dialog = screen.getByRole("dialog", { name: "Replace your pinned post?" });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Pin this post" }));
    });
    expect(pin).toHaveBeenLastCalledWith("p2");
    expect(ids()).toEqual(["p2", "p1", "p3"]);
    expect(pinnedIds()).toEqual(["p2"]);
    await waitFor(() => expect(document.activeElement).toBe(card("p2")));
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  it("unpinning focuses that card in the list", async () => {
    const { unpin, onChanged } = await setup({ pinned: mine("p2", { pinned: true }), pinControls: true }, async () =>
      page([mine("p1"), mine("p2", { pinned: true }), mine("p3")], 3),
    );
    const item = pinItem(card("p2"))!;
    expect(item.textContent).toBe("Unpin");
    await act(async () => {
      fireEvent.click(item);
    });
    expect(unpin).toHaveBeenCalledWith("p2");
    expect(ids()).toEqual(["p1", "p2", "p3"]);
    expect(pinnedIds()).toEqual([]);
    await waitFor(() => expect(document.activeElement).toBe(card("p2")));
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("unpinning a post that isn't loaded focuses the first card", async () => {
    await setup({ pinned: mine("old", { pinned: true }), pinControls: true }, async () => page([mine("p1"), mine("p2")], 30));
    const item = pinItem(card("old"))!;
    expect(item.textContent).toBe("Unpin");
    await act(async () => {
      fireEvent.click(item);
    });
    expect(ids()).toEqual(["p1", "p2"]);
    await waitFor(() => expect(document.activeElement).toBe(card("p1")));
  });

  it("unpinning the only post focuses the fallback", async () => {
    const fallback = document.createElement("textarea");
    document.body.appendChild(fallback);
    try {
      await setup({ pinned: mine("old", { pinned: true }), pinControls: true, focusFallback: () => fallback }, async () => page([], 0));
      const item = pinItem(card("old"))!;
      expect(item.textContent).toBe("Unpin");
      await act(async () => {
        fireEvent.click(item);
      });
      expect(cards()).toHaveLength(0);
      await waitFor(() => expect(document.activeElement).toBe(fallback));
    } finally {
      fallback.remove();
    }
  });

  it("a new pinned prop (the shell reloaded) wins over the local result", async () => {
    await setup({ pinned: null, pinControls: true, next: mine("p1", { pinned: true }) }, async () => page([mine("p1"), mine("p2")], 2));
    const item = pinItem(card("p2"))!;
    expect(item.textContent).toBe("Pin to profile");
    await act(async () => {
      fireEvent.click(item);
    });
    expect(ids()).toEqual(["p2", "p1"]);
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(ids()).toEqual(["p1", "p2"]);
    expect(pinnedIds()).toEqual(["p1"]);
  });
});

describe("ProfilePosts F045: delete", () => {
  it("deleting the pinned card removes it and focuses the card now first", async () => {
    const { del, onChanged } = await setup({ pinned: mine("p2", { pinned: true }), pinControls: true }, async () =>
      page([mine("p1"), mine("p2", { pinned: true }), mine("p3")], 3),
    );
    fireEvent.click(within(card("p2")).getByRole("button", { name: /^Delete post by / }));
    await act(async () => {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    });
    expect(del).toHaveBeenCalledWith("p2");
    expect(ids()).toEqual(["p1", "p3"]);
    expect(pinnedIds()).toEqual([]);
    await waitFor(() => expect(document.activeElement).toBe(card("p1")));
    expect(onChanged).toHaveBeenCalled();
  });

  it("deleting the card after the pinned one focuses the next card in display order", async () => {
    await setup({ pinned: mine("p2", { pinned: true }), pinControls: true }, async () => page([mine("p1"), mine("p2", { pinned: true }), mine("p3")], 3));
    // Display: p2, p1, p3. Delete p1 (index 1): p3 takes index 1.
    fireEvent.click(within(card("p1")).getByRole("button", { name: /^Delete post by / }));
    await act(async () => {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    });
    expect(ids()).toEqual(["p2", "p3"]);
    await waitFor(() => expect(document.activeElement).toBe(card("p3")));
  });

  it("deleting a pinned post older than the loaded pages keeps the total", async () => {
    await setup({ pinned: mine("old", { pinned: true }) }, async () => page([mine("p1")], 5));
    fireEvent.click(within(card("old")).getByRole("button", { name: /^Delete post by / }));
    await act(async () => {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    });
    expect(ids()).toEqual(["p1"]);
    await waitFor(() => expect(document.activeElement).toBe(card("p1")));
    expect(screen.getByRole("button", { name: /Load more/ })).toBeTruthy();
  });
});
