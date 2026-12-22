// F056 section 0.8: comment Pin, Unpin and Lock replies from the More actions menu end with focus on more-btn-{id}.
// Kept ASCII-only.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../api/client";
import type { Comment, CommentListPage, CommentThread, ThreadState, User, UserRef } from "../api/types";
import { Comments } from "../components/Comments";
import { WebGameProviders } from "../WebGameApp";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const me: User = { id: "u1", username: "bob", displayName: "Bob", avatarUrl: null, bio: "", createdAt: "2026-01-01T00:00:00Z", role: "user" };
const alice: UserRef = { id: "u2", username: "alice", displayName: "Alice", avatarUrl: null };
const noah: UserRef = { id: "u4", username: "noah", displayName: "Noah", avatarUrl: null };

function thread(id: string, over: Partial<Comment> = {}): CommentThread {
  return {
    id,
    gameId: "g1",
    author: alice,
    body: `Body ${id}`,
    createdAt: "2026-11-15T10:00:00Z",
    parentId: null,
    replyTo: null,
    isCreator: false,
    hearts: 0,
    myHeart: false,
    creatorHeart: false,
    canDelete: true,
    pinned: false,
    locked: false,
    canModerate: true,
    ...over,
    replies: [],
    replyCount: 0,
  };
}
const listPage = (items: CommentThread[], pinned: CommentThread | null = null): CommentListPage => ({
  items,
  total: items.length,
  totalAll: items.length + (pinned ? 1 : 0),
  page: 1,
  perPage: 20,
  pinned,
});
const state = (id: string, over: Partial<ThreadState> = {}): ThreadState => ({ id, pinned: false, locked: false, unpinnedId: null, ...over });

async function setup(mocks: (c: ApiClient) => void) {
  localStorage.setItem("webgame.token", "tok");
  const client = new ApiClient({ baseUrl: "http://api.test" });
  vi.spyOn(client, "me").mockResolvedValue(me);
  vi.spyOn(client, "listMyFavorites").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 100 });
  mocks(client);
  render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
      <MemoryRouter>
        <Comments gameId="g1" />
      </MemoryRouter>
    </WebGameProviders>,
  );
  await waitFor(() => expect(client.me).toHaveBeenCalled());
  await act(async () => {});
  return client;
}

const moreBtn = (id: string) => document.getElementById(`more-btn-${id}`) as HTMLButtonElement;
/** Opens the comment's More actions menu (a click) and returns the menu item with `id`. */
function menuTool(commentId: string, itemId: string) {
  const btn = moreBtn(commentId);
  expect(btn.getAttribute("aria-label")).toBe("More actions for comment by Alice");
  if (btn.getAttribute("aria-expanded") !== "true") fireEvent.click(btn);
  const item = document.getElementById(itemId) as HTMLButtonElement;
  expect(item.getAttribute("role")).toBe("menuitem");
  return item;
}

describe("Comments F056: focus after the owner tools (section 0.8)", () => {
  it("Pin from the menu: focus on more-btn-{id}; Unpin: focus on more-btn-{id}", async () => {
    await setup((c) => {
      vi.spyOn(c, "listComments").mockResolvedValue(listPage([thread("c1"), thread("c2", { createdAt: "2026-11-15T09:00:00Z" })]));
      vi.spyOn(c, "pinComment").mockResolvedValue(state("c2", { pinned: true }));
      vi.spyOn(c, "unpinComment").mockResolvedValue(state("c2"));
    });
    await waitFor(() => expect(moreBtn("c2")).toBeTruthy());
    const pin = menuTool("c2", "pin-btn-c2");
    expect(pin.textContent).toBe("Pin");
    await act(async () => {
      fireEvent.click(pin);
    });
    await waitFor(() => expect(document.activeElement).toBe(moreBtn("c2")));
    // The menu closed when Pin was chosen.
    expect(moreBtn("c2").getAttribute("aria-expanded")).toBe("false");

    const unpin = menuTool("c2", "pin-btn-c2");
    expect(unpin.textContent).toBe("Unpin");
    await act(async () => {
      fireEvent.click(unpin);
    });
    await waitFor(() => expect(document.activeElement).toBe(moreBtn("c2")));
  });

  it("Lock replies from the menu: focus on more-btn-{id}; the item reads Unlock replies next time", async () => {
    await setup((c) => {
      vi.spyOn(c, "listComments").mockResolvedValue(listPage([thread("c1")]));
      vi.spyOn(c, "lockComment").mockResolvedValue(state("c1", { locked: true }));
    });
    await waitFor(() => expect(moreBtn("c1")).toBeTruthy());
    const lock = menuTool("c1", "lock-btn-c1");
    await act(async () => {
      fireEvent.click(lock);
    });
    await waitFor(() => expect(document.activeElement).toBe(moreBtn("c1")));
    expect(menuTool("c1", "lock-btn-c1").textContent).toBe("Unlock replies");
  });

  it("the pin-replace dialog's Cancel returns focus to more-btn-{id}", async () => {
    const client = await setup((c) => {
      vi.spyOn(c, "listComments").mockResolvedValue(listPage([thread("c1")], thread("old", { pinned: true, author: noah })));
      vi.spyOn(c, "pinComment").mockResolvedValue(state("c1", { pinned: true, unpinnedId: "old" }));
    });
    await waitFor(() => expect(moreBtn("c1")).toBeTruthy());
    fireEvent.click(menuTool("c1", "pin-btn-c1"));
    const dialog = screen.getByRole("dialog", { name: "Replace the pinned comment?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(client.pinComment).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(moreBtn("c1")));
  });

  it("an error (429) also returns focus to more-btn-{id}", async () => {
    await setup((c) => {
      vi.spyOn(c, "listComments").mockResolvedValue(listPage([thread("c1")]));
      vi.spyOn(c, "lockComment").mockRejectedValue(new ApiError("rate_limited", "Too many", 429, 5));
    });
    await waitFor(() => expect(moreBtn("c1")).toBeTruthy());
    const lock = menuTool("c1", "lock-btn-c1");
    await act(async () => {
      fireEvent.click(lock);
    });
    expect(await screen.findByText("Slow down, try again in 5s")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(moreBtn("c1")));
  });
});
