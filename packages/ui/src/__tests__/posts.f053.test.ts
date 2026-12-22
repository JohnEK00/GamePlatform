// F053: the pure edit helpers in posts.ts. ASCII only.
import { describe, expect, it } from "vitest";
import {
  changedAlts,
  EDIT_HELP_ANSWER,
  EDIT_HELP_QUESTION,
  EDIT_IMAGES_NOTE,
  editedTitle,
  isEdited,
  latestEdit,
  POST_UPDATED_TOAST,
  postEditChanged,
  REPLY_UPDATED_TOAST,
} from "../posts";
import { formatDateTime } from "../util";

const images = [
  { id: "i1", alt: "" },
  { id: "i2", alt: "A red fox" },
];

describe("isEdited", () => {
  it("true only for a non-empty editedAt string", () => {
    expect(isEdited({ editedAt: "2026-12-18T15:04:00.000Z" })).toBe(true);
    expect(isEdited({ editedAt: null })).toBe(false);
    expect(isEdited({ editedAt: "" })).toBe(false);
    expect(isEdited({})).toBe(false);
    expect(isEdited(null)).toBe(false);
    expect(isEdited({ editedAt: 5 as unknown as string })).toBe(false);
  });
});

describe("editedTitle", () => {
  it("Edited {formatDateTime}", () => {
    const iso = "2026-12-18T15:04:00.000Z";
    expect(editedTitle(iso)).toBe(`Edited ${formatDateTime(iso)}`);
    expect(editedTitle(iso).startsWith("Edited ")).toBe(true);
  });
  it("just Edited for an invalid date", () => {
    expect(editedTitle("nope")).toBe("Edited");
  });
});

describe("postEditChanged (spec section 0.4)", () => {
  it("normalisation: trailing spaces, CRLF and CR are not changes", () => {
    const stored = { body: "Hello\nworld" };
    expect(postEditChanged(stored, "Hello\nworld")).toBe(false);
    expect(postEditChanged(stored, "  Hello\r\nworld  ")).toBe(false);
    expect(postEditChanged(stored, "Hello\rworld\n\n")).toBe(false);
    expect(postEditChanged(stored, "Hello world")).toBe(true);
    expect(postEditChanged(stored, "")).toBe(true);
  });

  it("alt changes count; equal (trimmed) alts and unknown ids don't", () => {
    const stored = { body: "", images };
    expect(postEditChanged(stored, "", { i1: "", i2: "A red fox" })).toBe(false);
    expect(postEditChanged(stored, "", { i2: "  A red fox " })).toBe(false);
    expect(postEditChanged(stored, "", { other: "x" })).toBe(false);
    expect(postEditChanged(stored, "", { i1: "A cat" })).toBe(true);
    expect(postEditChanged(stored, "", { i2: "" })).toBe(true);
    expect(postEditChanged(stored, "", null)).toBe(false);
  });

  it("changedAlts lists only the changed images, in post order, trimmed", () => {
    const stored = { images };
    expect(changedAlts(stored, { i2: "", i1: " A cat " })).toEqual([
      { id: "i1", alt: "A cat" },
      { id: "i2", alt: "" },
    ]);
    expect(changedAlts(stored, { i1: "", i2: "A red fox" })).toEqual([]);
    expect(changedAlts({}, { i1: "x" })).toEqual([]);
  });
});

describe("latestEdit (spec section 0.14)", () => {
  const prop = { id: "p1", editedAt: null as string | null, body: "a" };
  it("keeps the prop without a saved copy, for another id, and on a tie", () => {
    expect(latestEdit(prop, null)).toBe(prop);
    expect(latestEdit(prop, { id: "p2", editedAt: "2026-12-18T15:04:00.000Z", body: "b" })).toBe(prop);
    const p = { ...prop, editedAt: "2026-12-18T15:04:00.000Z" };
    expect(latestEdit(p, { ...p, body: "b" })).toBe(p);
  });
  it("the saved copy wins when it is newer; a newer prop wins over it", () => {
    const saved = { id: "p1", editedAt: "2026-12-18T15:04:00.000Z", body: "b" };
    expect(latestEdit(prop, saved)).toBe(saved);
    const newer = { id: "p1", editedAt: "2026-12-18T15:05:00.000Z", body: "c" };
    expect(latestEdit(newer, saved)).toBe(newer);
  });
});

describe("texts", () => {
  it("verbatim", () => {
    expect(EDIT_IMAGES_NOTE).toBe("To change images or the attachment, delete the post and post it again.");
    expect(POST_UPDATED_TOAST).toBe("Post updated");
    expect(REPLY_UPDATED_TOAST).toBe("Reply updated");
    // F057 section 0.24: the entry now covers comments.
    expect(EDIT_HELP_QUESTION).toBe("Can I edit a post, reply or comment?");
    expect(EDIT_HELP_ANSWER).toBe(
      // F056 section 0.10: Edit is in the More actions menu.
      `Yes, for 24 hours after posting. Open the More actions menu (${String.fromCodePoint(0x22ef)}) on your post, reply or comment and choose Edit. You can change the text, and the descriptions of a post's images. Edited items show Edited. To change a post's images or what's attached, delete it and post it again. A comment can't be edited while comments are turned off for the game or its thread is locked. If you mention someone new, they get a notification; if you remove a mention they haven't seen yet, it disappears from their notifications.`,
    );
  });
});
