// F056: a post reply's actions row and More actions menu (sections 0.2, 0.3, 0.6 and 0.8). Kept ASCII-only.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Post, PostReply, User } from "../api/types";
import { BlockRevealProvider } from "../components/Block";
import { PostThread } from "../components/PostThread";
import { leoUser, miaRef, miaUser } from "./postFixtures";
import { renderWith } from "./postRender";
import { kaiRef, reply, socialPost } from "./postReplyFixtures";
import { blockClient, samRef } from "./blockFixtures";
import { menuItem, menuShape, openItemMenu, restoreClipboard, setClipboard } from "./itemMenuHelpers";

afterEach(() => {
  restoreClipboard();
  vi.restoreAllMocks();
  localStorage.clear();
});

const SAM_MORE = "More actions for reply by Sam";

async function setup(replies: PostReply[], me: User | null, opts: { post?: Post; blocked?: string[]; reveal?: string } = {}) {
  const b = blockClient(me, opts.blocked ?? []);
  vi.spyOn(b.client, "listPostReplies").mockResolvedValue({ items: replies, total: replies.length, page: 1, perPage: 200 });
  const edit = vi.spyOn(b.client, "editPostReply").mockImplementation(async (id, req) => ({ ...replies.find((r) => r.id === id)!, body: req.body, editedAt: "2026-12-18T15:04:00.000Z" }));
  const post = opts.post ?? socialPost("p1", { author: kaiRef, replyCount: replies.length });
  const thread = <PostThread post={post} onPostChange={() => {}} />;
  await renderWith(b.client, opts.reveal ? <BlockRevealProvider userId={opts.reveal}>{thread}</BlockRevealProvider> : thread, "/p/p1", me);
  return { ...b, edit };
}

const item = (id: string) => document.getElementById(`reply-${id}`)!;
const row = (id: string) =>
  Array.from(item(id).querySelector(".pf-post-reply__actions")!.children).map((el) => {
    if (el.classList.contains("pf-heart")) return "heart";
    if (el.classList.contains("pf-itemmenu")) return "more";
    return el.textContent!.trim();
  });
const more = (id: string) => within(item(id)).getByRole("button", { name: /^More actions for reply by / });

describe("PostReplyItem F056: the row (section 0.2)", () => {
  it("heart, Reply, Delete, More (the post's author can delete every reply)", async () => {
    await setup([reply("r1", { author: samRef, hearts: 0, myHeart: false, canDelete: true })], miaUser, {
      post: socialPost("p1", { author: miaRef, replyCount: 1, canDelete: true }),
    });
    expect(row("r1")).toEqual(["heart", "Reply", "Delete", "more"]);
    const del = within(item("r1")).getByRole("button", { name: "Delete reply by Sam" });
    expect(del.className).toBe("pf-linkbtn pf-linkbtn--danger");
  });
});

describe("PostReplyItem F056: the menu per viewer (section 0.3)", () => {
  it("a stranger: Copy link | Block @sam, Report reply (classes, labels, haspopup)", async () => {
    await setup([reply("r1", { author: samRef })], miaUser);
    const m = openItemMenu(SAM_MORE, item("r1"));
    expect(m.getAttribute("aria-label")).toBe("Actions for reply by Sam");
    expect(menuShape(m)).toEqual(["Copy link", "|", "Block @sam", "Report reply"]);
    const block = within(m).getByRole("menuitem", { name: "Block @sam" });
    expect(block.className).toBe("pf-post-reply__block");
    expect(block.getAttribute("aria-haspopup")).toBe("dialog");
    const report = within(m).getByRole("menuitem", { name: "Report reply by Sam" });
    expect(report.className).toBe("pf-post-reply__report");
    expect(report.getAttribute("aria-haspopup")).toBe("dialog");
  });

  it("the author: Copy link | Edit (no Block or Report); after the window, Copy link only", async () => {
    await setup([reply("r1", { author: miaRef, canDelete: true, canEdit: true }), reply("r2", { author: miaRef, canDelete: true, canEdit: false })], miaUser);
    expect(menuShape(openItemMenu("More actions for reply by Mia", item("r1")))).toEqual(["Copy link", "|", "Edit"]);
    expect(menuShape(openItemMenu("More actions for reply by Mia", item("r2")))).toEqual(["Copy link"]);
  });

  it("the post's author moderating someone else's reply: Delete inline; Copy link | Block @sam, Report reply", async () => {
    await setup([reply("r1", { author: samRef, canDelete: true })], miaUser, { post: socialPost("p1", { author: miaRef, replyCount: 1, canDelete: true }) });
    expect(row("r1")).toContain("Delete");
    expect(menuShape(openItemMenu(SAM_MORE, item("r1")))).toEqual(["Copy link", "|", "Block @sam", "Report reply"]);
  });

  it("signed out: Copy link | Report reply", async () => {
    await setup([reply("r1", { author: samRef })], null);
    expect(menuShape(openItemMenu(SAM_MORE, item("r1")))).toEqual(["Copy link", "|", "Report reply"]);
  });

  it("a revealed reply by a blocked user has no Block item", async () => {
    await setup([reply("r1", { author: samRef, body: "Sam one" })], miaUser, { blocked: [samRef.id], reveal: samRef.id });
    expect(screen.getByText("Sam one")).toBeTruthy();
    expect(menuShape(openItemMenu(SAM_MORE, item("r1")))).toEqual(["Copy link", "|", "Report reply"]);
  });
});

describe("PostReplyItem F056: actions and focus (section 0.8)", () => {
  it("Report, then Cancel: 'Report reply by Sam', focus back on More actions", async () => {
    await setup([reply("r1", { author: samRef })], leoUser);
    fireEvent.click(menuItem(SAM_MORE, "Report reply by Sam", item("r1")));
    const dialog = screen.getByRole("dialog", { name: "Report reply by Sam" });
    expect(within(dialog).getByRole("heading", { level: 2 }).textContent).toBe("Report reply by Sam");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(more("r1")));
  });

  it("Block, then confirm: focus on the placeholder's Show reply", async () => {
    const { block } = await setup([reply("r1", { author: samRef }), reply("r2", { author: kaiRef })], miaUser);
    fireEvent.click(menuItem(SAM_MORE, "Block @sam", item("r1")));
    await act(async () => {
      fireEvent.click(within(screen.getByRole("dialog", { name: "Block @sam?" })).getByRole("button", { name: "Block" }));
    });
    expect(block).toHaveBeenCalledWith("sam");
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-blocked-item="reply:r1"] button')));
  });

  it("Edit, then Save or Cancel: focus on More actions", async () => {
    await setup([reply("r1", { author: miaRef, body: "Mine", canDelete: true, canEdit: true, editedAt: null })], miaUser);
    fireEvent.click(menuItem("More actions for reply by Mia", "Edit your reply", item("r1")));
    const form = screen.getByRole("form", { name: "Edit reply" });
    fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(more("r1"));
    fireEvent.click(menuItem("More actions for reply by Mia", "Edit your reply", item("r1")));
    fireEvent.change(within(screen.getByRole("form", { name: "Edit reply" })).getByRole("textbox", { name: "Reply text" }), { target: { value: "Mine, fixed" } });
    await act(async () => {
      fireEvent.click(within(screen.getByRole("form", { name: "Edit reply" })).getByRole("button", { name: "Save" }));
    });
    expect(item("r1").querySelector(".pf-post__body")!.textContent).toBe("Mine, fixed");
    expect(document.activeElement).toBe(more("r1"));
  });

  it("Copy link: the reply's permalink and the toast", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    await setup([reply("r1", { author: samRef })], miaUser);
    const copy = menuItem(SAM_MORE, "Copy link", item("r1"));
    await act(async () => {
      fireEvent.click(copy);
    });
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/p/p1?reply=r1`);
    expect(await screen.findByText("Link copied")).toBeTruthy();
    expect(document.activeElement).toBe(more("r1"));
  });

  it("Copy link without a clipboard: the fallback field after the row, focused", async () => {
    setClipboard(undefined);
    await setup([reply("r1", { author: samRef })], miaUser);
    const copy = menuItem(SAM_MORE, "Copy link", item("r1"));
    await act(async () => {
      fireEvent.click(copy);
    });
    const slot = item("r1").querySelector(".pf-post-reply__actions")!.nextElementSibling as HTMLElement;
    expect(slot.className).toBe("pf-itemmenu__fallback");
    const field = within(slot).getByRole("textbox", { name: "Copy this link" }) as HTMLInputElement;
    expect(field.value).toBe(`${window.location.origin}/p/p1?reply=r1`);
    expect(document.activeElement).toBe(field);
  });
});
