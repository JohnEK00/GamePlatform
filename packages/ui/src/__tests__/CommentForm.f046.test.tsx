// F046 section 0.10: the autocomplete in the comment forms (top-level and reply). ASCII only.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Comment, CommentListPage, CommentThread, User, UserRef } from "../api/types";
import { Comments } from "../components/Comments";
import { blockClient } from "./blockFixtures";
import { renderWith } from "./postRender";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

const bob: User = { id: "u1", username: "bob", displayName: "Bob", avatarUrl: null, bio: "", createdAt: "2026-01-01T00:00:00Z", role: "user" };
const alice: UserRef = { id: "u2", username: "alice", displayName: "Alice", avatarUrl: null };
const alfie: UserRef = { id: "u3", username: "alfie", displayName: "Alfie", avatarUrl: null };

function cm(id: string, over: Partial<Comment> = {}): Comment {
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
    canDelete: false,
    pinned: false,
    locked: false,
    canModerate: false,
    ...over,
  };
}
const th = (id: string, over: Partial<Comment> = {}): CommentThread => ({ ...cm(id, over), replies: [], replyCount: 0 });
const listPage = (items: CommentThread[]): CommentListPage => ({ items, total: items.length, totalAll: items.length, page: 1, perPage: 20 });

async function setup() {
  const { client } = blockClient(bob, []);
  vi.spyOn(client, "listComments").mockResolvedValue(listPage([th("c1")]));
  const suggest = vi.spyOn(client, "mentionSuggestions").mockResolvedValue({ items: [{ user: alice, following: true }, { user: alfie, following: false }] });
  await renderWith(client, <Comments gameId="g1" isGameOwner={false} focusCommentId={null} />, "/games/g1", bob);
  await waitFor(() => expect(document.querySelector(".pf-thread")).not.toBeNull());
  return { client, suggest };
}

async function typeAndWait(input: HTMLTextAreaElement, value: string) {
  fireEvent.change(input, { target: { value } });
  await act(async () => {
    vi.advanceTimersByTime(150);
  });
  await act(async () => {});
}

describe("CommentForm F046", () => {
  it("top-level form: wired in; Enter inserts and the counter sees it", async () => {
    const { suggest } = await setup();
    vi.useFakeTimers();
    const input = document.getElementById("pf-comment-body") as HTMLTextAreaElement;
    act(() => input.focus());
    await typeAndWait(input, "GG @al");
    expect(suggest).toHaveBeenCalledWith("al", expect.anything());
    expect(screen.getByRole("listbox", { name: "Suggested people" })).toBeTruthy();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("GG @alfie ");
    expect(document.getElementById("pf-comment-body-hint")!.textContent).toContain("10/2000");
  });

  it("reply form: Escape closes only the list; a second Escape cancels the reply form", async () => {
    await setup();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Reply to Alice" }));
    });
    const form = screen.getByRole("form", { name: "Reply to Alice" });
    const input = within(form).getByRole("textbox") as HTMLTextAreaElement;
    expect(document.activeElement).toBe(input);
    vi.useFakeTimers();
    await typeAndWait(input, "@al");
    expect(within(form).getByRole("listbox", { name: "Suggested people" })).toBeTruthy();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(within(form).queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("form", { name: "Reply to Alice" })).toBe(form);
    expect(input.value).toBe("@al");
    await act(async () => {
      fireEvent.keyDown(input, { key: "Escape" });
    });
    expect(screen.queryByRole("form", { name: "Reply to Alice" })).toBeNull();
  });
});
