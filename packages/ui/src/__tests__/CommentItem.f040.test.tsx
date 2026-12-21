// F042b (F040 spec section 0.10): Block on game comments and comment replies. ASCII only.
import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Comment, User, UserRef } from "../api/types";
import { CommentItem } from "../components/CommentItem";
import { renderWith } from "./postRender";
import { blockClient, samRef } from "./blockFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const bob: User = { id: "u1", username: "bob", displayName: "Bob", avatarUrl: null, bio: "", createdAt: "2026-01-01T00:00:00Z", role: "user" };
const bobRef: UserRef = { id: bob.id, username: bob.username, displayName: bob.displayName, avatarUrl: null };

function cm(id: string, over: Partial<Comment> = {}): Comment {
  return {
    id,
    gameId: "g1",
    author: samRef,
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

const actionNames = (id: string) =>
  Array.from(document.querySelectorAll<HTMLElement>(`#comment-${id} .pf-comment__actions > button`)).map((b) =>
    b.classList.contains("pf-heart") ? "heart" : b.textContent!.trim(),
  );

async function renderComment(c: Comment, me: User | null, extra: Partial<Parameters<typeof CommentItem>[0]> = {}) {
  const { client } = blockClient(me);
  return renderWith(client, <CommentItem comment={c} viewerId={me?.id ?? null} threadId={c.parentId ?? c.id} {...extra} />, "/games/g1", me);
}

describe("CommentItem F042b: Block", () => {
  it("Block comes after the owner tools and right before Report", async () => {
    await renderComment(cm("c1", { canModerate: true, canDelete: true }), bob, { onReply: () => {}, onDelete: () => {}, onPin: () => {}, onLock: () => {} });
    expect(actionNames("c1")).toEqual(["Reply", "heart", "Delete", "Pin", "Lock", "Block", "Report"]);
    const b = screen.getByRole("button", { name: "Block @sam" });
    expect(b.className).toBe("pf-linkbtn pf-comment__block");
    expect(b.getAttribute("aria-haspopup")).toBe("dialog");
    expect(b.textContent).toBe("Block");
  });

  it("on a comment reply too", async () => {
    await renderComment(cm("r1", { parentId: "c1" }), bob, { isReply: true, onReply: () => {} });
    expect(actionNames("r1")).toEqual(["Reply", "heart", "Block", "Report"]);
  });

  it("hidden on your own comment and signed out", async () => {
    const r = await renderComment(cm("c1", { author: bobRef, canDelete: true }), bob, { onDelete: () => {} });
    expect(screen.queryByRole("button", { name: /^Block @/ })).toBeNull();
    // Your own heart is a static count (none at 0), so Delete is the only button.
    expect(actionNames("c1")).toEqual(["Delete"]);
    r.unmount();
    localStorage.clear();
    await renderComment(cm("c2"), null);
    expect(screen.queryByRole("button", { name: /^Block @/ })).toBeNull();
  });

  it("the collapsed placeholder carries data-blocked-item and data-blocked-user", async () => {
    const { client } = blockClient(bob, [samRef.id]);
    await renderWith(client, <CommentItem comment={cm("c1")} viewerId={bob.id} threadId="c1" />, "/games/g1", bob);
    const ph = document.getElementById("comment-c1")!;
    expect(ph.getAttribute("data-blocked-item")).toBe("comment:c1");
    expect(ph.getAttribute("data-blocked-user")).toBe("sam");
  });
});
