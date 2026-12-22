// F053 section 0.11: the inline post / reply editor. ASCII only.
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Post, PostImage, PostReply } from "../api/types";
import { PostEditForm } from "../components/PostEditForm";
import { gameAttachment, miaRef, miaUser } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";
import { deferred, reply, socialPost } from "./postReplyFixtures";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

const DOT = String.fromCodePoint(0xb7);
const EDITED = "2026-12-18T15:04:00.000Z";

const image = (id: string, alt = ""): PostImage => ({
  id,
  imageUrl: `/media/post-images/${id}.png`,
  thumbUrl: `/media/post-images/${id}_t.jpg`,
  width: 800,
  height: 600,
  alt,
});

const myPost = (over: Partial<Post> = {}) => socialPost("p1", { author: miaRef, body: "Helo world", canDelete: true, canEdit: true, editedAt: null, ...over });
const myReply = (over: Partial<PostReply> = {}) => reply("r1", { author: miaRef, body: "Nice gaem", canDelete: true, canEdit: true, editedAt: null, ...over });

async function setupPost(item: Post) {
  const client = makeClient(miaUser);
  const edit = vi.spyOn(client, "editPost").mockImplementation(async (_id, req) => ({ ...item, body: req.body, editedAt: EDITED }));
  const suggest = vi.spyOn(client, "mentionSuggestions").mockResolvedValue({ items: [{ user: { id: "u20", username: "sam", displayName: "Sam", avatarUrl: null }, following: true }] });
  const onSaved = vi.fn();
  const onCancel = vi.fn();
  await renderWith(client, <PostEditForm kind="post" id="edit-p1" item={item} onSaved={onSaved} onCancel={onCancel} />, "/", miaUser);
  return { client, edit, suggest, onSaved, onCancel };
}

async function setupReply(item: PostReply) {
  const client = makeClient(miaUser);
  const edit = vi.spyOn(client, "editPostReply").mockImplementation(async (_id, req) => ({ ...item, body: req.body, editedAt: EDITED }));
  const onSaved = vi.fn();
  const onCancel = vi.fn();
  await renderWith(client, <PostEditForm kind="reply" item={item} onSaved={onSaved} onCancel={onCancel} />, "/", miaUser);
  return { client, edit, onSaved, onCancel };
}

const textarea = (name = "Post text") => screen.getByRole("textbox", { name }) as HTMLTextAreaElement;
const saveButton = () => screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
const counter = () => document.querySelector(".pf-post-edit .pf-post-composer__count")!.textContent;

describe("PostEditForm: markup and focus", () => {
  it("a post: the form, the hidden label, the prefilled textarea (3 rows), focus with the caret at the end", async () => {
    await setupPost(myPost());
    const form = screen.getByRole("form", { name: "Edit post" });
    expect(form.tagName).toBe("FORM");
    expect(form.className).toBe("pf-post-edit");
    expect(form.id).toBe("edit-p1");
    expect(form.hasAttribute("novalidate")).toBe(true);
    const input = textarea();
    expect(input.value).toBe("Helo world");
    expect(input.className).toBe("pf-input pf-post-edit__input");
    expect(input.getAttribute("rows")).toBe("3");
    expect(input.closest(".pf-mention-field")).not.toBeNull();
    expect(input.getAttribute("aria-autocomplete")).toBe("list");
    expect(document.querySelector(`label[for="${input.id}"]`)!.className).toBe("pf-sr-only");
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(10);
    expect(input.selectionEnd).toBe(10);
    // Cancel before Save (DESIGN section 4.11).
    const buttons = Array.from(form.querySelectorAll(".pf-post-edit__foot button")).map((b) => b.textContent!.trim());
    expect(buttons).toEqual(["Cancel", "Save"]);
    expect(screen.getByRole("button", { name: "Cancel" }).className).toBe("pf-btn pf-btn--ghost pf-btn--sm");
    expect(saveButton().className).toBe("pf-btn pf-btn--primary pf-btn--sm");
  });

  it("a reply: Edit reply, Reply text, 2 rows", async () => {
    await setupReply(myReply());
    expect(screen.getByRole("form", { name: "Edit reply" })).toBeTruthy();
    const input = textarea("Reply text");
    expect(input.value).toBe("Nice gaem");
    expect(input.getAttribute("rows")).toBe("2");
    expect(document.activeElement).toBe(input);
  });
});

describe("PostEditForm: counter and Save state", () => {
  it("the counter, and over 500 disables Save", async () => {
    await setupPost(myPost());
    expect(counter()).toBe("10 / 500");
    fireEvent.change(textarea(), { target: { value: "x".repeat(503) } });
    expect(counter()).toBe(`503 / 500 ${DOT} 3 too many`);
    expect(document.querySelector(".pf-post-edit .pf-post-composer__count")!.className).toContain("is-over");
    expect(saveButton().disabled).toBe(true);
  });

  it("empty: disabled for a text-only post and a reply, allowed for a post with images", async () => {
    await setupPost(myPost());
    fireEvent.change(textarea(), { target: { value: "   " } });
    expect(saveButton().disabled).toBe(true);
    cleanup();
    localStorage.clear();

    await setupReply(myReply());
    fireEvent.change(textarea("Reply text"), { target: { value: "" } });
    expect(saveButton().disabled).toBe(true);
    cleanup();
    localStorage.clear();

    const b = await setupPost(myPost({ body: "Look", images: [image("i1")] }));
    fireEvent.change(textarea(), { target: { value: "" } });
    expect(saveButton().disabled).toBe(false);
    await act(async () => {
      fireEvent.click(saveButton());
    });
    expect(b.edit).toHaveBeenCalledWith("p1", { body: "", baseEditedAt: null });
  });
});

describe("PostEditForm: saving", () => {
  it("nothing changed (after normalisation): closes without a request or toast", async () => {
    const { edit, onCancel, onSaved } = await setupPost(myPost());
    fireEvent.change(textarea(), { target: { value: "  Helo world\r\n" } });
    await act(async () => {
      fireEvent.click(saveButton());
    });
    expect(edit).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Post updated")).toBeNull();
  });

  it("success: the normalised body and baseEditedAt; onSaved gets the response; the toast", async () => {
    const { edit, onSaved } = await setupPost(myPost({ editedAt: "2026-12-18T14:00:00.000Z" }));
    fireEvent.change(textarea(), { target: { value: "Hello world  \r\n" } });
    await act(async () => {
      fireEvent.click(saveButton());
    });
    expect(edit).toHaveBeenCalledWith("p1", { body: "Hello world", baseEditedAt: "2026-12-18T14:00:00.000Z" });
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onSaved.mock.calls[0][0]).toMatchObject({ id: "p1", body: "Hello world", editedAt: EDITED });
    expect(await screen.findByText("Post updated")).toBeTruthy();
  });

  it("a reply: editPostReply with body and baseEditedAt null; Reply updated", async () => {
    const { edit, onSaved } = await setupReply(myReply());
    fireEvent.change(textarea("Reply text"), { target: { value: "Nice game" } });
    await act(async () => {
      fireEvent.click(saveButton());
    });
    expect(edit).toHaveBeenCalledWith("r1", { body: "Nice game", baseEditedAt: null });
    expect(onSaved.mock.calls[0][0]).toMatchObject({ id: "r1", body: "Nice game" });
    expect(await screen.findByText("Reply updated")).toBeTruthy();
  });

  it("busy: Save gets the spinner and aria-disabled (not disabled), and a second click sends nothing", async () => {
    const { edit } = await setupPost(myPost());
    const d = deferred<Post>();
    edit.mockImplementation(() => d.promise);
    fireEvent.change(textarea(), { target: { value: "Hello world" } });
    await act(async () => {
      fireEvent.click(saveButton());
    });
    // The spinner sits before the text, as on the reply form. UI-POLISH-2 section 9.1: it is decorative, so the busy
    // button's name stays "Save" (not "Loading Save") and the button carries aria-busy.
    const save = document.querySelector<HTMLButtonElement>(".pf-post-edit button[type=submit]")!;
    expect(save.textContent!.trim()).toBe("Save");
    expect(save.getAttribute("aria-disabled")).toBe("true");
    expect(save.getAttribute("aria-busy")).toBe("true");
    expect(save.disabled).toBe(false);
    expect(save.querySelector(".pf-spinner")!.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByRole("button", { name: "Save" })).toBe(save);
    await act(async () => {
      fireEvent.click(save);
    });
    expect(edit).toHaveBeenCalledTimes(1);
    await act(async () => d.resolve(myPost({ body: "Hello world", editedAt: EDITED })));
  });

  for (const [status, code, message] of [
    [409, "conflict", "This post was changed somewhere else. Close the editor and try again."],
    [422, "validation", "Posts can be edited for 24 hours after posting"],
    [429, "rate_limited", "Too many requests. Try again in a minute."],
  ] as const) {
    it(`${status}: the server's message in the Alert; the text and the editor stay; focus stays on Save`, async () => {
      const { edit, onSaved, onCancel } = await setupPost(myPost());
      edit.mockRejectedValue(new ApiError(code, message, status));
      fireEvent.change(textarea(), { target: { value: "Hello world" } });
      act(() => saveButton().focus());
      await act(async () => {
        fireEvent.click(saveButton());
      });
      const alert = within(screen.getByRole("form", { name: "Edit post" })).getByRole("alert");
      expect(alert.textContent).toBe(message);
      expect(textarea().value).toBe("Hello world");
      expect(onSaved).not.toHaveBeenCalled();
      expect(onCancel).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(saveButton());
      expect(saveButton().hasAttribute("aria-disabled")).toBe(false);
    });
  }

  it("client validation (13 lines): the create message in the Alert, focus in the textarea, no request", async () => {
    const { edit } = await setupPost(myPost());
    fireEvent.change(textarea(), { target: { value: Array.from({ length: 13 }, (_, i) => `l${i}`).join("\n") } });
    act(() => saveButton().focus());
    await act(async () => {
      fireEvent.click(saveButton());
    });
    expect(screen.getByRole("alert").textContent).toBe("Posts can have at most 12 lines.");
    expect(document.activeElement).toBe(textarea());
    expect(edit).not.toHaveBeenCalled();
  });
});

describe("PostEditForm: keyboard", () => {
  it("Ctrl+Enter and Cmd+Enter save", async () => {
    const { edit } = await setupPost(myPost());
    fireEvent.change(textarea(), { target: { value: "Hello world" } });
    await act(async () => {
      fireEvent.keyDown(textarea(), { key: "Enter", ctrlKey: true });
    });
    expect(edit).toHaveBeenCalledTimes(1);
    cleanup();
    localStorage.clear();
    const r = await setupReply(myReply());
    fireEvent.change(textarea("Reply text"), { target: { value: "Nice game" } });
    await act(async () => {
      fireEvent.keyDown(textarea("Reply text"), { key: "Enter", metaKey: true });
    });
    expect(r.edit).toHaveBeenCalledTimes(1);
  });

  it("Escape cancels without a request", async () => {
    const { edit, onCancel } = await setupPost(myPost());
    fireEvent.change(textarea(), { target: { value: "Changed" } });
    fireEvent.keyDown(textarea(), { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(edit).not.toHaveBeenCalled();
  });

  it("Escape closes an open mention list first (F046) and doesn't cancel", async () => {
    const { suggest, onCancel } = await setupPost(myPost());
    vi.useFakeTimers();
    const input = textarea();
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "Hi @sa" } });
    await act(async () => {
      vi.advanceTimersByTime(150);
    });
    await act(async () => {});
    expect(suggest).toHaveBeenCalled();
    expect(screen.getByRole("listbox", { name: "Suggested people" })).toBeTruthy();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox", { name: "Suggested people" })).toBeNull();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("Cancel discards without asking", async () => {
    const { edit, onCancel } = await setupPost(myPost());
    fireEvent.change(textarea(), { target: { value: "Changed" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(edit).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("PostEditForm: images and the note", () => {
  it("image rows in order: thumbnail, Image k, the description or No description, and the link buttons", async () => {
    await setupPost(myPost({ body: "Two shots", images: [image("i1"), image("i2", "A red fox")] }));
    const rows = Array.from(document.querySelectorAll<HTMLElement>("ul.pf-post-edit__images > li"));
    expect(rows).toHaveLength(2);
    const img = rows[0].querySelector("img")!;
    expect(img.getAttribute("src")).toBe("http://api.test/media/post-images/i1_t.jpg");
    expect(img.getAttribute("alt")).toBe("");
    expect(img.getAttribute("width")).toBe("48");
    expect(rows[0].textContent).toContain("Image 1");
    expect(rows[0].querySelector(".pf-muted.pf-small")!.textContent).toBe("No description");
    expect(rows[1].textContent).toContain("Image 2");
    expect(rows[1].querySelector(".pf-muted.pf-small")!.textContent).toBe("A red fox");
    const add = within(rows[0]).getByRole("button", { name: "Add description to image 1" });
    expect(add.textContent).toBe("Add description");
    expect(add.className).toContain("pf-linkbtn");
    const ed = within(rows[1]).getByRole("button", { name: "Edit description of image 2" });
    expect(ed.textContent).toBe("Edit description");
  });

  it("AltTextDialog round trip: the row updates, nothing is sent until Save, then only the changed image", async () => {
    const { edit } = await setupPost(myPost({ body: "Two shots", images: [image("i1"), image("i2", "A red fox")] }));
    const add = screen.getByRole("button", { name: "Add description to image 1" });
    act(() => add.focus());
    fireEvent.click(add);
    const dialog = screen.getByRole("dialog", { name: "Describe image 1" });
    expect(dialog.querySelector("img")!.getAttribute("src")).toBe("http://api.test/media/post-images/i1_t.jpg");
    const field = within(dialog).getByRole("textbox", { name: "Description" });
    fireEvent.change(field, { target: { value: "A cat on a sofa" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(edit).not.toHaveBeenCalled();
    const row = document.querySelectorAll<HTMLElement>("ul.pf-post-edit__images > li")[0];
    expect(row.querySelector(".pf-muted.pf-small")!.textContent).toBe("A cat on a sofa");
    const again = within(row).getByRole("button", { name: "Edit description of image 1" });
    expect(document.activeElement).toBe(again);
    await act(async () => {
      fireEvent.click(saveButton());
    });
    expect(edit).toHaveBeenCalledWith("p1", { body: "Two shots", images: [{ id: "i1", alt: "A cat on a sofa" }], baseEditedAt: null });
  });

  it("an alt set back to the stored value is a no-op", async () => {
    const { edit, onCancel } = await setupPost(myPost({ body: "Shot", images: [image("i1", "Fox")] }));
    fireEvent.click(screen.getByRole("button", { name: "Edit description of image 1" }));
    const dialog = screen.getByRole("dialog", { name: "Describe image 1" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Description" }), { target: { value: "Fox " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await act(async () => {
      fireEvent.click(saveButton());
    });
    expect(edit).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("the note shows only for posts with images or an attachment", async () => {
    const note = "To change images or the attachment, delete the post and post it again.";
    await setupPost(myPost());
    expect(screen.queryByText(note)).toBeNull();
    cleanup();
    localStorage.clear();

    await setupPost(myPost({ images: [image("i1")] }));
    const p = screen.getByText(note);
    expect(p.tagName).toBe("P");
    expect(p.className).toContain("pf-post-edit__note");
    cleanup();
    localStorage.clear();

    await setupPost(myPost({ attachment: gameAttachment() }));
    expect(screen.getByText(note)).toBeTruthy();
    expect(document.querySelector("ul.pf-post-edit__images")).toBeNull();
    cleanup();
    localStorage.clear();

    await setupReply(myReply());
    expect(screen.queryByText(note)).toBeNull();
  });
});
