// F057 sections 0.21-0.23: the comment's Edit entry, the editor swap, focus and the Edited label. ASCII only.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Comment, User, UserRef } from "../api/types";
import { CommentItem, type CommentItemProps } from "../components/CommentItem";
import { blockClient, samRef } from "./blockFixtures";
import { menuItem, menuShape, openItemMenu } from "./itemMenuHelpers";
import { renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const DOT = String.fromCodePoint(0xb7);
const bob: User = { id: "u1", username: "bob", displayName: "Bob", avatarUrl: null, bio: "", createdAt: "2026-01-01T00:00:00Z", role: "user" };
const bobRef: UserRef = { id: bob.id, username: bob.username, displayName: bob.displayName, avatarUrl: null };
const BOB_MORE = "More actions for comment by Bob";
const EDITED_AT = "2026-12-20T11:00:00.000Z";

function cm(id: string, over: Partial<Comment> = {}): Comment {
  return {
    id,
    gameId: "g1",
    author: bobRef,
    body: `Body ${id}`,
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
    ...over,
  };
}

async function show(c: Comment, me: User | null = bob, extra: Partial<CommentItemProps> = {}, response?: Partial<Comment>) {
  const b = blockClient(me);
  const edit = vi
    .spyOn(b.client, "editComment")
    .mockImplementation(async (_id, req) => ({ ...c, body: req.body, editedAt: EDITED_AT, ...response }));
  const onUpdated = vi.fn();
  await renderWith(
    b.client,
    <CommentItem comment={c} viewerId={me?.id ?? null} threadId={c.parentId ?? c.id} onReply={() => {}} onDelete={() => {}} onUpdated={onUpdated} {...extra} />,
    "/games/g1",
    me,
  );
  return { ...b, edit, onUpdated };
}

const article = (id = "c1") => document.getElementById(`comment-${id}`)!;
const moreBtn = (id = "c1") => document.getElementById(`more-btn-${id}`);
const box = () => screen.getByRole("textbox", { name: "Comment text" }) as HTMLTextAreaElement;

async function openEditor(id = "c1") {
  const item = menuItem(BOB_MORE, "Edit your comment", article(id));
  await act(async () => {
    fireEvent.click(item);
  });
}

describe("CommentItem F057: the Edit entry", () => {
  it("first in the You group (before Mute thread), labelled and classed", async () => {
    await show(cm("c1"));
    const m = openItemMenu(BOB_MORE);
    expect(menuShape(m)).toEqual(["Copy link", "|", "Edit", "Mute thread"]);
    const edit = within(m).getByRole("menuitem", { name: "Edit your comment" });
    expect(edit.textContent).toBe("Edit");
    expect(edit.className).toBe("pf-comment__edit");
  });

  it("not with canEdit false or missing", async () => {
    await show(cm("c1", { canEdit: false }));
    expect(menuShape(openItemMenu(BOB_MORE))).toEqual(["Copy link", "|", "Mute thread"]);
  });

  it("not on legacy comments", async () => {
    await show(cm("c1"), bob, { legacy: true });
    expect(menuShape(openItemMenu(BOB_MORE))).toEqual(["Copy link"]);
  });

  it("replies get it too (the only You entry)", async () => {
    await show(cm("r1", { parentId: "c1" }), bob, { isReply: true });
    expect(menuShape(openItemMenu(BOB_MORE))).toEqual(["Copy link", "|", "Edit"]);
  });
});

describe("CommentItem F057: the editor", () => {
  it("opening hides the body and the actions row; the head stays; focus in the textarea", async () => {
    await show(cm("c1"));
    await openEditor();
    expect(article().querySelector(".pf-comment__body")).toBeNull();
    expect(article().querySelector(".pf-comment__actions")).toBeNull();
    expect(article().querySelector(".pf-comment__head")).not.toBeNull();
    expect(document.activeElement).toBe(box());
    expect(box().value).toBe("Body c1");
  });

  it("Save shows the new body and Edited (F053 markup), focus back on more-btn-{id}, onUpdated", async () => {
    const { edit, onUpdated } = await show(cm("c1"));
    await openEditor();
    fireEvent.change(box(), { target: { value: "Fixed text" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    expect(edit).toHaveBeenCalledWith("c1", { body: "Fixed text", baseEditedAt: null });
    expect(article().querySelector(".pf-comment__body")!.textContent).toBe("Fixed text");
    const label = article().querySelector(".pf-comment__edited")!;
    expect(label.className).toBe("pf-comment__edited pf-small pf-muted");
    expect(label.querySelector("time")!.getAttribute("dateTime")).toBe(EDITED_AT);
    expect(label.querySelector("time")!.textContent).toBe("Edited");
    expect(label.querySelector("time")!.getAttribute("title")).toMatch(/^Edited /);
    expect(label.previousElementSibling!.textContent).toBe(` ${DOT} `);
    expect(label.previousElementSibling!.getAttribute("aria-hidden")).toBe("true");
    // Directly after the time link.
    expect(label.previousElementSibling!.previousElementSibling!.className).toContain("pf-comment__time");
    expect(document.activeElement).toBe(moreBtn());
    expect(onUpdated).toHaveBeenCalledWith(expect.objectContaining({ id: "c1", body: "Fixed text", editedAt: EDITED_AT }));
    expect(screen.getByText("Comment updated")).toBeTruthy();
  });

  it("canEdit false in the response: focus on the article, and no Edit any more", async () => {
    await show(cm("c1"), bob, {}, { canEdit: false });
    await openEditor();
    fireEvent.change(box(), { target: { value: "Fixed text" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    expect(document.activeElement).toBe(article());
    expect(menuShape(openItemMenu(BOB_MORE))).toEqual(["Copy link", "|", "Mute thread"]);
  });

  it("Escape returns focus to More actions and restores the body", async () => {
    await show(cm("c1"));
    await openEditor();
    fireEvent.change(box(), { target: { value: "Draft" } });
    await act(async () => {
      fireEvent.keyDown(box(), { key: "Escape" });
    });
    expect(article().querySelector(".pf-comment__body")!.textContent).toBe("Body c1");
    expect(document.activeElement).toBe(moreBtn());
  });

  it("Cancel returns focus to More actions", async () => {
    await show(cm("c1"));
    await openEditor();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    });
    expect(document.activeElement).toBe(moreBtn());
  });

  it("a reply: Save and focus back on its More actions; Replying to stays after Edited", async () => {
    await show(cm("r1", { parentId: "c1", replyTo: samRef }), bob, { isReply: true });
    await openEditor("r1");
    fireEvent.change(box(), { target: { value: "Reply fixed" } });
    await act(async () => {
      fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true });
    });
    expect(article("r1").querySelector(".pf-comment__body")!.textContent).toBe("Reply fixed");
    expect(document.activeElement).toBe(moreBtn("r1"));
    const edited = article("r1").querySelector(".pf-comment__edited")!;
    expect(edited.nextElementSibling!.className).toContain("pf-comment__replyto");
  });

  it("the label shows for a server editedAt (no Edit entry needed)", async () => {
    await show(cm("c1", { editedAt: EDITED_AT, canEdit: false }));
    expect(article().querySelector(".pf-comment__edited")!.textContent).toContain("Edited");
  });

  it("without onUpdated (no parent patch), the item shows its local saved copy", async () => {
    const c = cm("c1");
    const b = blockClient(bob);
    vi.spyOn(b.client, "editComment").mockResolvedValue({ ...c, body: "Local", editedAt: EDITED_AT });
    function Host() {
      const [comment, setComment] = useState(c);
      return (
        <>
          <CommentItem comment={comment} viewerId={bob.id} threadId="c1" onReply={() => {}} onDelete={() => {}} />
          <button type="button" onClick={() => setComment({ ...c, body: "From the server", editedAt: "2026-12-20T12:00:00.000Z" })}>
            newer
          </button>
          <button type="button" onClick={() => setComment({ ...c, hearts: 9 })}>
            older
          </button>
        </>
      );
    }
    await renderWith(b.client, <Host />, "/games/g1", bob);
    await openEditor();
    fireEvent.change(box(), { target: { value: "Local" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    expect(article().querySelector(".pf-comment__body")!.textContent).toBe("Local");
    // An older parent copy (editedAt null) keeps the local text, with the parent's other fields.
    fireEvent.click(screen.getByRole("button", { name: "older" }));
    expect(article().querySelector(".pf-comment__body")!.textContent).toBe("Local");
    expect(article().querySelector(".pf-heart")!.textContent).toContain("9");
    // A parent copy with a newer editedAt wins (latestEdit).
    fireEvent.click(screen.getByRole("button", { name: "newer" }));
    expect(article().querySelector(".pf-comment__body")!.textContent).toBe("From the server");
  });
});
