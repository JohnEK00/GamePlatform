// UI-POLISH-3 section 9.3: the comment editor keeps focus on Save while saving and after a server error. ASCII only.
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Comment, User, UserRef } from "../api/types";
import { CommentItem } from "../components/CommentItem";
import { blockClient } from "./blockFixtures";
import { menuItem } from "./itemMenuHelpers";
import { renderWith } from "./postRender";
import { deferred } from "./postReplyFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const bob: User = { id: "u1", username: "bob", displayName: "Bob", avatarUrl: null, bio: "", createdAt: "2026-01-01T00:00:00Z", role: "user" };
const bobRef: UserRef = { id: bob.id, username: bob.username, displayName: bob.displayName, avatarUrl: null };
const CONFLICT = "This comment was changed somewhere else. Close the editor and try again.";

const c1: Comment = {
  id: "c1",
  gameId: "g1",
  author: bobRef,
  body: "Body c1",
  createdAt: "2026-12-20T10:00:00.000Z",
  parentId: null,
  replyTo: null,
  isCreator: false,
  hearts: 2,
  myHeart: false,
  creatorHeart: false,
  canDelete: true,
  pinned: false,
  locked: false,
  canModerate: false,
  threadMuted: false,
  mentions: [],
  editedAt: null,
  canEdit: true,
};

describe("CommentItem UI-POLISH-3: focus stays on Save", () => {
  it("while the save is pending and after a 409", async () => {
    const { client } = blockClient(bob);
    const d = deferred<Comment>();
    vi.spyOn(client, "editComment").mockImplementation(() => d.promise);
    await renderWith(
      client,
      <CommentItem comment={c1} viewerId={bob.id} threadId="c1" onReply={() => {}} onDelete={() => {}} onUpdated={() => {}} />,
      "/games/g1",
      bob,
    );
    const article = document.getElementById("comment-c1")!;
    const edit = menuItem("More actions for comment by Bob", "Edit your comment", article);
    await act(async () => {
      fireEvent.click(edit);
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Comment text" }), { target: { value: "New text" } });
    const save = screen.getByRole("button", { name: "Save" });
    // A real click focuses the button; fireEvent.click doesn't.
    save.focus();
    await act(async () => {
      fireEvent.click(save);
    });
    // Pending: busy, still focusable, still focused.
    expect(save.getAttribute("aria-disabled")).toBe("true");
    expect((save as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(save);
    await act(async () => {
      d.reject(new ApiError("conflict", CONFLICT, 409));
    });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("alert").textContent).toContain(CONFLICT);
  });
});
