// F053 sections 0.11-0.14: Edit on post replies, the thread update and the reply's Edited label. ASCII only.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Post, PostReply } from "../api/types";
import { PostThread } from "../components/PostThread";
import { formatDateTime, timeAgo } from "../util";
import { miaRef, miaUser } from "./postFixtures";
import { renderWith } from "./postRender";
import { kaiRef, reply, socialPost } from "./postReplyFixtures";
import { blockClient, samRef } from "./blockFixtures";
import { menuShape, openItemMenu } from "./itemMenuHelpers";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const EDITED = "2026-12-18T15:04:00.000Z";
const DOT = String.fromCodePoint(0xb7);

async function setup(replies: PostReply[], post: Post = socialPost("p1", { author: kaiRef, replyCount: replies.length })) {
  const { client } = blockClient(miaUser);
  vi.spyOn(client, "listPostReplies").mockResolvedValue({ items: replies, total: replies.length, page: 1, perPage: 200 });
  const edit = vi.spyOn(client, "editPostReply").mockImplementation(async (id, req) => ({
    ...replies.find((r) => r.id === id)!,
    body: req.body,
    editedAt: EDITED,
  }));
  await renderWith(client, <PostThread post={post} onPostChange={() => {}} />, "/p/p1", miaUser);
  return { client, edit };
}

const row = (id: string) => document.querySelector<HTMLElement>(`#reply-${id} .pf-post-reply__actions`);
const names = (id: string) =>
  Array.from(row(id)!.querySelectorAll<HTMLElement>(":scope > button, :scope > span.pf-heart, :scope > .pf-itemmenu")).map((b) =>
    b.classList.contains("pf-heart") ? "heart" : b.classList.contains("pf-itemmenu") ? "more" : b.textContent!.trim(),
  );
/** F056: the reply's More actions button and its Edit item (opening the menu). */
const more = (id: string) => within(document.getElementById(`reply-${id}`)!).getByRole("button", { name: /^More actions for reply by / });
const editItem = (id: string) => {
  const btn = more(id);
  return within(openItemMenu(btn.getAttribute("aria-label")!, btn.parentElement!)).getByRole("menuitem", { name: "Edit your reply" });
};
const queryEdit = (id: string) => {
  const btn = more(id);
  return within(openItemMenu(btn.getAttribute("aria-label")!, btn.parentElement!)).queryByRole("menuitem", { name: "Edit your reply" });
};
const editField = () => within(screen.getByRole("form", { name: "Edit reply" })).getByRole("textbox", { name: "Reply text" }) as HTMLTextAreaElement;
const mine = (id: string, over: Partial<PostReply> = {}) =>
  reply(id, { author: miaRef, body: `Mine ${id}`, canDelete: true, canEdit: true, editedAt: null, hearts: 2, myHeart: false, ...over });

describe("PostReplyItem F053: Edit", () => {
  it("the first item of the menu's You group (F056); the row is heart, Reply, Delete, More", async () => {
    await setup([mine("r1")]);
    expect(names("r1")).toEqual(["heart", "Reply", "Delete", "more"]);
    const b = editItem("r1");
    expect(b.className).toBe("pf-post-reply__edit");
    expect(b.textContent).toBe("Edit");
    expect(b.hasAttribute("aria-expanded")).toBe(false);
    expect(menuShape(b.closest<HTMLElement>('[role="menu"]')!)).toEqual(["Copy link", "|", "Edit"]);
  });

  it("hidden without canEdit (absent, false: e.g. a locked post), and on other people's replies", async () => {
    await setup([mine("r1", { canEdit: undefined }), mine("r2", { canEdit: false }), reply("r3", { author: samRef, canEdit: false })]);
    for (const id of ["r1", "r2", "r3"]) expect(queryEdit(id)).toBeNull();
  });

  it("a locked post: canEdit false hides Edit, Delete stays", async () => {
    await setup([mine("r1", { canEdit: false })], socialPost("p1", { author: kaiRef, replyCount: 1, locked: true }));
    expect(queryEdit("r1")).toBeNull();
    expect(names("r1")).toContain("Delete");
  });

  it("opening replaces the body and hides the actions row; Save replaces the reply in the list, shows Edited, toast, focus on More actions", async () => {
    const { edit } = await setup([mine("r1"), mine("r2")]);
    const item = document.getElementById("reply-r1")!;
    fireEvent.click(editItem("r1"));
    expect(row("r1")).toBeNull();
    expect(item.querySelector(".pf-post__body")).toBeNull();
    const input = within(item).getByRole("textbox", { name: "Reply text" }) as HTMLTextAreaElement;
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("Mine r1");
    fireEvent.change(input, { target: { value: "Mine r1, fixed" } });
    await act(async () => {
      fireEvent.click(within(item).getByRole("button", { name: "Save" }));
    });
    expect(edit).toHaveBeenCalledWith("r1", { body: "Mine r1, fixed", baseEditedAt: null });
    const after = document.getElementById("reply-r1")!;
    expect(after.querySelector(".pf-post__body")!.textContent).toBe("Mine r1, fixed");
    expect(after.querySelector(".pf-post-reply__edited")).not.toBeNull();
    // The order of the thread is unchanged.
    expect(Array.from(document.querySelectorAll("article.pf-post-reply")).map((a) => a.id)).toEqual(["reply-r1", "reply-r2"]);
    expect(await screen.findByText("Reply updated")).toBeTruthy();
    expect(document.activeElement).toBe(within(after).getByRole("button", { name: "More actions for reply by Mia" }));
  });

  it("Escape closes the editor with no request and focus on More actions (F056)", async () => {
    const { edit } = await setup([mine("r1")]);
    fireEvent.click(editItem("r1"));
    // The thread's own reply form has a "Reply text" field too; the editor is the form named "Edit reply".
    fireEvent.keyDown(editField(), { key: "Escape" });
    expect(edit).not.toHaveBeenCalled();
    expect(screen.queryByRole("form", { name: "Edit reply" })).toBeNull();
    expect(document.activeElement).toBe(more("r1"));
  });

  it("a 409 stays in the form's alert, and the editor stays open", async () => {
    const { edit } = await setup([mine("r1")]);
    const { ApiError } = await import("../api/client");
    edit.mockRejectedValue(new ApiError("conflict", "This reply was changed somewhere else. Close the editor and try again.", 409));
    fireEvent.click(editItem("r1"));
    fireEvent.change(editField(), { target: { value: "Other" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    expect(editField().value).toBe("Other");
    const form = screen.getByRole("form", { name: "Edit reply" });
    expect(within(form).getByRole("alert").textContent).toBe("This reply was changed somewhere else. Close the editor and try again.");
  });
});

describe("PostReplyItem F053: the Edited label", () => {
  it("after the time link: the dot, then span.pf-post-reply__edited.pf-muted.pf-small with the time and the sr-only text", async () => {
    await setup([reply("r1", { author: samRef, editedAt: EDITED })]);
    const head = document.querySelector<HTMLElement>("#reply-r1 .pf-post-reply__head")!;
    const label = head.querySelector<HTMLElement>(".pf-post-reply__edited")!;
    expect(label.className).toBe("pf-post-reply__edited pf-small pf-muted");
    const dot = label.previousElementSibling!;
    expect(dot.getAttribute("aria-hidden")).toBe("true");
    expect(dot.textContent).toBe(` ${DOT} `);
    expect(dot.previousElementSibling!.className).toContain("pf-post-reply__time");
    const time = label.querySelector("time")!;
    expect(time.getAttribute("dateTime")).toBe(EDITED);
    expect(time.getAttribute("title")).toBe(`Edited ${formatDateTime(EDITED)}`);
    expect(time.textContent).toBe("Edited");
    expect(label.querySelector(".pf-sr-only")!.textContent).toBe(` ${timeAgo(EDITED)}`);
  });

  it("absent when never edited", async () => {
    await setup([reply("r1", { author: samRef, editedAt: null })]);
    expect(document.querySelector(".pf-post-reply__edited")).toBeNull();
  });
});
