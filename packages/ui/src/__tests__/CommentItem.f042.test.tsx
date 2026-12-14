// F042 section 0.13: comments and comment replies by a blocked user collapse. ASCII only.
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Comment, CommentListPage, CommentThread, User, UserRef } from "../api/types";
import { Comments } from "../components/Comments";
import { renderWith } from "./postRender";
import { blockClient, samRef } from "./blockFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const bob: User = { id: "u1", username: "bob", displayName: "Bob", avatarUrl: null, bio: "", createdAt: "2026-01-01T00:00:00Z", role: "user" };
const bobRef: UserRef = { id: bob.id, username: bob.username, displayName: bob.displayName, avatarUrl: null };
const alice: UserRef = { id: "u2", username: "alice", displayName: "Alice", avatarUrl: null };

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
    ...over,
  };
}
const th = (id: string, replies: Comment[], over: Partial<Comment> = {}): CommentThread => ({ ...cm(id, over), replies, replyCount: replies.length });
const listPage = (items: CommentThread[]): CommentListPage => ({ items, total: items.length, totalAll: 5, page: 1, perPage: 20 });

async function setup(items: CommentThread[]) {
  const { client } = blockClient(bob, [samRef.id]);
  vi.spyOn(client, "listComments").mockResolvedValue(listPage(items));
  await renderWith(client, <Comments gameId="g1" isGameOwner={false} focusCommentId={null} />, "/games/g1", bob);
  await waitFor(() => expect(document.querySelector(".pf-thread")).not.toBeNull());
}

describe("CommentItem F042", () => {
  it("a collapsed top-level comment keeps other people's replies; Show comment reveals and focuses", async () => {
    await setup([
      th("c1", [cm("r1", { parentId: "c1", author: alice, body: "Alice answers" }), cm("r2", { parentId: "c1", author: samRef, body: "Sam answers" })], {
        author: samRef,
        body: "Sam top",
      }),
      th("c2", [], { author: bobRef, body: "My comment" }),
    ]);
    const phs = Array.from(document.querySelectorAll<HTMLElement>(".pf-blocked-item"));
    expect(phs.map((p) => [p.id, p.getAttribute("data-kind")])).toEqual([
      ["comment-c1", "comment"],
      ["comment-r2", "comment"],
    ]);
    expect(phs[0].querySelector("p")!.textContent).toBe("Hidden: you blocked @sam.");
    expect(screen.queryByText("Sam top")).toBeNull();
    expect(screen.queryByText("Sam answers")).toBeNull();
    expect(screen.getByText("Alice answers")).toBeTruthy();
    expect(screen.getByText("My comment")).toBeTruthy();
    const shows = screen.getAllByRole("button", { name: "Show comment by @sam" });
    expect(shows.map((b) => b.textContent)).toEqual(["Show comment", "Show comment"]);
    fireEvent.click(shows[0]);
    expect(screen.getByText("Sam top")).toBeTruthy();
    const art = document.getElementById("comment-c1")!;
    expect(art.tagName).toBe("ARTICLE");
    expect(document.activeElement).toBe(art);
    expect(screen.queryByText("Sam answers")).toBeNull();
  });
});
