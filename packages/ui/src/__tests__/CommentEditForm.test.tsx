// F057 section 0.20: the comment editor (CommentEditForm). ASCII only.
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Comment } from "../api/types";
import { CommentEditForm } from "../components/CommentEditForm";
import { miaRef, miaUser } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";
import { deferred } from "./postReplyFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const comment = (over: Partial<Comment> = {}): Comment => ({
  id: "c1",
  gameId: "g1",
  author: miaRef,
  body: "Grat game @sma",
  createdAt: "2026-12-20T10:00:00.000Z",
  parentId: null,
  replyTo: null,
  isCreator: false,
  hearts: 3,
  myHeart: false,
  creatorHeart: false,
  canDelete: true,
  pinned: false,
  locked: false,
  canModerate: false,
  mentions: [],
  editedAt: null,
  canEdit: true,
  ...over,
});

async function setup(c: Comment = comment(), edit?: (id: string, req: unknown) => Promise<unknown>) {
  const client = makeClient(miaUser);
  const spy = vi.spyOn(client, "editComment").mockImplementation((edit ?? (async (id: string, req: { body: string }) => ({ ...c, body: req.body, editedAt: "2026-12-20T11:00:00.000Z" }))) as never);
  const onSaved = vi.fn();
  const onCancel = vi.fn();
  await renderWith(client, <CommentEditForm comment={c} onSaved={onSaved} onCancel={onCancel} />, "/games/g1", miaUser);
  return { client, spy, onSaved, onCancel };
}

const box = () => screen.getByRole("textbox", { name: "Comment text" }) as HTMLTextAreaElement;
const type = (v: string) => fireEvent.change(box(), { target: { value: v } });
const save = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
  });
};

describe("CommentEditForm", () => {
  it("prefilled, labelled, named Edit comment; focus with the caret at the end; the hint says to save", async () => {
    await setup();
    const t = box();
    expect(t.value).toBe("Grat game @sma");
    expect(t.id).toBe("comment-edit-c1");
    expect(document.activeElement).toBe(t);
    expect(t.selectionStart).toBe(t.value.length);
    expect(t.selectionEnd).toBe(t.value.length);
    const form = screen.getByRole("form", { name: "Edit comment" });
    expect(form.id).toBe("comment-edit-form-c1");
    expect(form.className).toContain("pf-comment-edit");
    expect(form.querySelector(".pf-comment-form__kbd")!.textContent).toMatch(/to save$/);
    // Cancel comes before Save (DESIGN 4.11).
    const buttons = Array.from(form.querySelectorAll(".pf-comment-form__buttons button")).map((b) => b.textContent!.trim());
    expect(buttons).toEqual(["Cancel", "Save"]);
  });

  it("no change (surrounding spaces only): closes without a request or a toast", async () => {
    const { spy, onCancel, onSaved } = await setup();
    type("  Grat game @sma \n");
    await save();
    expect(spy).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.queryByText("Comment updated")).toBeNull();
  });

  it("sends the trimmed body and baseEditedAt; onSaved with the normalised comment, then the toast", async () => {
    const { spy, onSaved } = await setup(comment({ editedAt: "2026-12-20T10:30:00.000Z" }));
    type("  Great game @sam  ");
    await save();
    expect(spy).toHaveBeenCalledWith("c1", { body: "Great game @sam", baseEditedAt: "2026-12-20T10:30:00.000Z" });
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onSaved.mock.calls[0][0]).toMatchObject({ id: "c1", body: "Great game @sam", editedAt: "2026-12-20T11:00:00.000Z", canEdit: true });
    expect(screen.getByText("Comment updated")).toBeTruthy();
  });

  it("baseEditedAt null when never edited", async () => {
    const { spy } = await setup();
    type("Great game");
    await save();
    expect(spy).toHaveBeenCalledWith("c1", { body: "Great game", baseEditedAt: null });
  });

  it("an unusable response falls back to the local text with an editedAt", async () => {
    const { onSaved } = await setup(comment(), async () => ({}));
    type("Great game");
    await save();
    const saved = onSaved.mock.calls[0][0] as Comment;
    expect(saved.body).toBe("Great game");
    expect(typeof saved.editedAt).toBe("string");
    expect(saved.hearts).toBe(3);
  });

  for (const [status, code, message] of [
    [409, "conflict", "This comment was changed somewhere else. Close the editor and try again."],
    [422, "validation", "Comments can be edited for 24 hours after posting"],
    [429, "rate_limited", "Too many requests. Try again in a minute."],
  ] as const) {
    it(`${status}: the server's sentence in the alert, the text kept, focus stays on Save`, async () => {
      const { onSaved } = await setup(comment(), async () => {
        throw new ApiError(code, message, status);
      });
      type("Great game");
      // A real click focuses the button; fireEvent.click doesn't, so focus it first.
      screen.getByRole("button", { name: "Save" }).focus();
      await save();
      expect(screen.getByRole("alert").textContent).toContain(message);
      expect(box().value).toBe("Great game");
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Save" }));
      expect(onSaved).not.toHaveBeenCalled();
    });
  }

  it("Ctrl+Enter saves", async () => {
    const { spy } = await setup();
    type("Great game");
    await act(async () => {
      fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true });
    });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("Cmd+Enter saves", async () => {
    const { spy } = await setup();
    type("Great game");
    await act(async () => {
      fireEvent.keyDown(box(), { key: "Enter", metaKey: true });
    });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("Escape and Cancel cancel", async () => {
    const { onCancel } = await setup();
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("Escape doesn't cancel while the mention list is open", async () => {
    const { client, onCancel } = await setup();
    vi.spyOn(client, "mentionSuggestions").mockResolvedValue({ items: [{ user: miaRef, following: false }] });
    const t = box();
    vi.useFakeTimers();
    try {
      fireEvent.change(t, { target: { value: "Hi @mi" } });
      await act(async () => {
        vi.advanceTimersByTime(150);
      });
      await act(async () => {});
      expect(screen.getByRole("listbox", { name: "Suggested people" })).toBeTruthy();
      fireEvent.keyDown(t, { key: "Escape" });
      expect(onCancel).not.toHaveBeenCalled();
      expect(screen.queryByRole("listbox")).toBeNull();
      // The second Escape cancels.
      fireEvent.keyDown(t, { key: "Escape" });
      expect(onCancel).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Cancel and Escape are ignored while a save is in flight", async () => {
    const d = deferred<Comment>();
    const { onCancel } = await setup(comment(), () => d.promise);
    type("Great game");
    await save();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();
    await act(async () => d.resolve(comment({ body: "Great game", editedAt: "2026-12-20T11:00:00.000Z" })));
  });
});
