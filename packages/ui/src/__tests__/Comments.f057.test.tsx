// F057 section 0.23: Comments patches an edited root or reply in place. ASCII only.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Comment, CommentListPage, CommentThread, User, UserRef } from "../api/types";
import { Comments } from "../components/Comments";
import { blockClient } from "./blockFixtures";
import { renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const bob: User = { id: "u1", username: "bob", displayName: "Bob", avatarUrl: null, bio: "", createdAt: "2026-01-01T00:00:00Z", role: "user" };
const bobRef: UserRef = { id: bob.id, username: "bob", displayName: "Bob", avatarUrl: null };
const alice: UserRef = { id: "u2", username: "alice", displayName: "Alice", avatarUrl: null };
const EDITED_AT = "2026-12-20T11:00:00.000Z";

function cm(id: string, over: Partial<Comment> = {}): Comment {
  return {
    id,
    gameId: "g1",
    author: alice,
    body: `Body ${id}`,
    createdAt: "2026-12-20T10:00:00.000Z",
    parentId: null,
    replyTo: null,
    isCreator: false,
    hearts: 1,
    myHeart: false,
    creatorHeart: false,
    canDelete: false,
    pinned: false,
    locked: false,
    canModerate: false,
    threadMuted: false,
    mentions: [],
    editedAt: null,
    canEdit: false,
    ...over,
  };
}
const th = (id: string, over: Partial<Comment> = {}, replies: Comment[] = []): CommentThread => ({
  ...cm(id, over),
  replies,
  replyCount: replies.length,
});
const listPage = (items: CommentThread[]): CommentListPage => ({ items, total: items.length, totalAll: 5, page: 1, perPage: 20, pinned: null });

async function setup() {
  const { client } = blockClient(bob, []);
  const threads = [
    // Bob owns the game (canModerate), so he can pin c1: the pin moves the thread to the "Pinned comment" list, which
    // remounts its items from Comments' list state (their local saved copies are gone).
    th("c1", { author: bobRef, canEdit: true, canDelete: true, canModerate: true }, [
      cm("r1", { parentId: "c1", author: bobRef, canEdit: true, canDelete: true }),
      cm("r2", { parentId: "c1" }),
    ]),
    th("c2"),
  ];
  vi.spyOn(client, "listComments").mockResolvedValue(listPage(threads));
  const edit = vi
    .spyOn(client, "editComment")
    .mockImplementation(async (id, req) => ({ ...cm(id), author: bobRef, parentId: id === "r1" ? "c1" : null, body: req.body, editedAt: EDITED_AT, canEdit: true, mentions: [alice] }));
  const heart = vi.spyOn(client, "heartComment").mockResolvedValue({ hearts: 2, hearted: true } as never);
  vi.spyOn(client, "pinComment").mockResolvedValue({ id: "c1", pinned: true, locked: false, unpinnedId: null });
  await renderWith(client, <Comments gameId="g1" isGameOwner={false} focusCommentId={null} />, "/games/g1", bob);
  await waitFor(() => expect(document.querySelector(".pf-thread")).not.toBeNull());
  return { client, edit, heart };
}

const ids = () => Array.from(document.querySelectorAll("article.pf-comment")).map((a) => a.id);
const bodyOf = (id: string) => document.getElementById(`comment-${id}`)!.querySelector(".pf-comment__body")!.textContent;
const titleText = () => document.getElementById("pf-comments-title")?.textContent;

/** Pins c1 and waits until its thread renders in the pinned list (fresh CommentItems built from the list state). */
async function remountByPin() {
  const before = document.getElementById("comment-c1");
  const btn = document.getElementById("more-btn-c1")!;
  fireEvent.click(btn);
  const menu = document.getElementById(btn.getAttribute("aria-controls")!)!;
  await act(async () => {
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Pin comment by Bob" }));
  });
  await waitFor(() => expect(document.querySelector('ul[aria-label="Pinned comment"] #comment-c1')).not.toBeNull());
  // A new element: the items were remounted, so only the list state can carry the edits.
  expect(document.getElementById("comment-c1")).not.toBe(before);
}

async function editVia(id: string, text: string) {
  const btn = document.getElementById(`more-btn-${id}`)!;
  fireEvent.click(btn);
  const menu = document.getElementById(btn.getAttribute("aria-controls")!)!;
  await act(async () => {
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Edit your comment" }));
  });
  const box = screen.getByRole("textbox", { name: "Comment text" });
  fireEvent.change(box, { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
  });
}

describe("Comments F057", () => {
  it("an edited reply and an edited root are patched in place; order and counts unchanged", async () => {
    const { edit } = await setup();
    const order = ids();
    const title = titleText();
    expect(order).toEqual(["comment-c1", "comment-r1", "comment-r2", "comment-c2"]);
    await editVia("r1", "Reply fixed @alice");
    expect(edit).toHaveBeenCalledWith("r1", { body: "Reply fixed @alice", baseEditedAt: null });
    expect(bodyOf("r1")).toBe("Reply fixed @alice");
    // The mention from the response links.
    expect(within(document.getElementById("comment-r1")!).getByRole("link", { name: "@alice" })).toBeTruthy();
    expect(document.getElementById("comment-r1")!.querySelector(".pf-comment__edited")).not.toBeNull();
    await editVia("c1", "Root fixed");
    expect(bodyOf("c1")).toBe("Root fixed");
    expect(document.getElementById("comment-c1")!.querySelector(".pf-comment__edited")).not.toBeNull();
    expect(ids()).toEqual(order);
    expect(titleText()).toBe(title);
    expect(bodyOf("r2")).toBe("Body r2");
    // Only a patched list survives a remount.
    await remountByPin();
    expect(bodyOf("c1")).toBe("Root fixed");
    expect(bodyOf("r1")).toBe("Reply fixed @alice");
    expect(within(document.getElementById("comment-r1")!).getByRole("link", { name: "@alice" })).toBeTruthy();
    expect(document.getElementById("comment-r1")!.querySelector(".pf-comment__edited")).not.toBeNull();
    expect(document.getElementById("comment-c1")!.querySelector(".pf-comment__edited")).not.toBeNull();
    expect(bodyOf("r2")).toBe("Body r2");
  });

  it("a later heart change in the thread keeps the edited text", async () => {
    const { heart } = await setup();
    await editVia("r1", "Reply fixed");
    const btn = within(document.getElementById("comment-r2")!).getByRole("button", { pressed: false });
    await act(async () => {
      fireEvent.click(btn);
    });
    expect(heart).toHaveBeenCalledWith("r2");
    // After a remount, the list state must still carry the edit (the heart patch didn't drop it) and the heart.
    await remountByPin();
    expect(bodyOf("r1")).toBe("Reply fixed");
    expect(document.getElementById("comment-r1")!.querySelector(".pf-comment__edited")).not.toBeNull();
    expect(within(document.getElementById("comment-r2")!).getByRole("button", { pressed: true })).toBeTruthy();
  });
});
