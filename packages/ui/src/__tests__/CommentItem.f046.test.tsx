// F046 section 0.4: mention links in comment bodies (comments still never link URLs). ASCII only.
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Comment, CommentListPage, CommentThread, User, UserRef } from "../api/types";
import { Comments } from "../components/Comments";
import { blockClient, samRef } from "./blockFixtures";
import { renderWith } from "./postRender";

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
    pinned: false,
    locked: false,
    canModerate: false,
    ...over,
  };
}
const th = (id: string, replies: Comment[], over: Partial<Comment> = {}): CommentThread => ({ ...cm(id, over), replies, replyCount: replies.length });
const listPage = (items: CommentThread[]): CommentListPage => ({ items, total: items.length, totalAll: items.length, page: 1, perPage: 20 });

async function setup(items: CommentThread[], blocked: string[] = []) {
  const { client } = blockClient(bob, blocked);
  vi.spyOn(client, "listComments").mockResolvedValue(listPage(items));
  await renderWith(client, <Comments gameId="g1" isGameOwner={false} focusCommentId={null} />, "/games/g1", bob);
  await waitFor(() => expect(document.querySelector(".pf-thread")).not.toBeNull());
}

describe("CommentItem F046", () => {
  it("@bob links to /u/bob (text as typed); an unknown name stays text; URLs stay text", async () => {
    await setup([
      th("c1", [cm("r1", { parentId: "c1", body: "and @ALICE too", mentions: [alice] })], {
        body: "Hi @Bob and @nobody, see https://example.com/@bob",
        mentions: [bobRef],
      }),
    ]);
    const body = document.querySelector<HTMLElement>("#comment-c1 p.pf-comment__body")!;
    const links = within(body).getAllByRole("link");
    expect(links.map((a) => [a.textContent, a.getAttribute("href"), a.className])).toEqual([["@Bob", "/u/bob", "pf-mention"]]);
    expect(body.textContent).toBe("Hi @Bob and @nobody, see https://example.com/@bob");
    const reply = document.querySelector<HTMLElement>("#comment-r1 p.pf-comment__body")!;
    expect(within(reply).getByRole("link", { name: "@ALICE" }).getAttribute("href")).toBe("/u/alice");
  });

  it("without mentions (older servers) the body is plain text", async () => {
    await setup([th("c1", [], { body: "Hi @bob https://example.com" })]);
    const body = document.querySelector<HTMLElement>("#comment-c1 p.pf-comment__body")!;
    expect(body.querySelector("a")).toBeNull();
    expect(body.textContent).toBe("Hi @bob https://example.com");
  });

  it("a collapsed (blocked) comment shows no link until Show", async () => {
    await setup([th("c1", [], { author: samRef, body: "Yo @bob", mentions: [bobRef] })], [samRef.id]);
    expect(document.querySelector("a.pf-mention")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show comment by @sam" }));
    expect(document.querySelector("a.pf-mention")!.getAttribute("href")).toBe("/u/bob");
  });
});
