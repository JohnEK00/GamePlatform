// F042b (F040 spec section 0.10): Block from a post, a reply or a comment through the app's one dialog. ASCII only.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Comment, Post, PostReply } from "../api/types";
import { CommentItem } from "../components/CommentItem";
import { WebGameRoutes } from "../WebGameApp";
import { miaUser } from "./postFixtures";
import { renderWith } from "./postRender";
import { kaiRef, leoRef, reply, socialPost } from "./postReplyFixtures";
import { blockClient, samRef } from "./blockFixtures";
import { chooseMenuItem, openItemMenu } from "./itemMenuHelpers";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const POINT_3 = "Their posts, replies, comments, screenshots and collections will be hidden from you, and you won't get notifications from them.";

async function renderPermalink(post: Post, replies: PostReply[]) {
  const b = blockClient(miaUser);
  vi.spyOn(b.client, "getPost").mockResolvedValue(post);
  vi.spyOn(b.client, "listPostReplies").mockResolvedValue({ items: replies, total: replies.length, page: 1, perPage: 200 });
  const unread = vi.spyOn(b.client, "unreadNotificationCount");
  await renderWith(b.client, <WebGameRoutes />, `/p/${post.id}`, miaUser);
  await screen.findByRole("heading", { level: 2, name: /^Replies/ });
  return { ...b, unread };
}

/**
 * F056: chooses Block @sam in the reply's More actions menu and returns the More actions button (the dialog's opener:
 * choosing an item focuses it before the action).
 */
function pressBlock(replyId: string) {
  const scope = document.getElementById(`reply-${replyId}`)!;
  const more = within(scope).getByRole("button", { name: /^More actions for reply by / });
  chooseMenuItem(more.getAttribute("aria-label")!, "Block @sam", scope);
  return more;
}

/** Whether the item's More actions menu offers Block @sam (opens it). */
function offersBlock(scope: HTMLElement) {
  const more = within(scope).getByRole("button", { name: /^More actions for / });
  return !!within(openItemMenu(more.getAttribute("aria-label")!, scope)).queryByRole("menuitem", { name: "Block @sam" });
}

describe("BlockActionProvider (F042b)", () => {
  it("one dialog for the app, with the new point 3; blocking from a reply collapses every item by that author", async () => {
    const { block, unread } = await renderPermalink(socialPost("p1", { author: kaiRef, replyCount: 3, body: "Kai's post" }), [
      reply("r1", { author: samRef, body: "Sam one" }),
      reply("r2", { author: leoRef, body: "Leo one" }),
      reply("r3", { author: samRef, body: "Sam two" }),
    ]);
    expect(offersBlock(document.getElementById("reply-r1")!)).toBe(true);
    expect(offersBlock(document.getElementById("reply-r2")!)).toBe(false);
    expect(offersBlock(document.getElementById("reply-r3")!)).toBe(true);
    pressBlock("r3");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    const dialog = screen.getByRole("dialog", { name: "Block @sam?" });
    expect(Array.from(dialog.querySelectorAll("li")).map((li) => li.textContent)[2]).toBe(POINT_3);
    const before = unread.mock.calls.length;
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Block" }));
    });
    expect(block).toHaveBeenCalledWith("sam");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("Blocked @sam.")).toBeTruthy();
    await waitFor(() => expect(unread.mock.calls.length).toBeGreaterThan(before));
    // Both of Sam's replies collapse at once; Leo's and Kai's stay.
    expect(screen.queryByText("Sam one")).toBeNull();
    expect(screen.queryByText("Sam two")).toBeNull();
    expect(screen.getByText("Leo one")).toBeTruthy();
    expect(screen.getByText("Kai's post")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Show reply by @sam" })).toHaveLength(2);
    // Focus lands on the Show button of the placeholder that replaced the item the action was on.
    const target = document.querySelector('[data-blocked-item="reply:r3"] button');
    expect(target).not.toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(target));
    // Sam's items (and their More actions menus) are gone.
    expect(screen.queryByRole("button", { name: "More actions for reply by Sam" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Block @sam" })).toBeNull();
  });

  it("when the item's placeholder is gone (the post's author on the permalink), focus goes to the first placeholder for the user", async () => {
    await renderPermalink(socialPost("p1", { author: samRef, replyCount: 2, body: "Sam's post" }), [
      reply("r1", { author: leoRef, body: "Leo one" }),
      reply("r2", { author: samRef, body: "Sam answers" }),
    ]);
    // The post card and the reply both offer Block @sam.
    expect(offersBlock(document.querySelector<HTMLElement>("article.pf-post")!)).toBe(true);
    expect(offersBlock(document.getElementById("reply-r2")!)).toBe(true);
    pressBlock("r2");
    await act(async () => {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Block" }));
    });
    // The whole post and its thread are one placeholder now.
    expect(document.getElementById("reply-r2")).toBeNull();
    const ph = document.querySelector<HTMLElement>('[data-blocked-user="sam"]')!;
    expect(ph.getAttribute("data-blocked-item")).toBe("post:p1");
    await waitFor(() => expect(document.activeElement).toBe(within(ph).getByRole("button", { name: "Show post by @sam" })));
  });

  it("Cancel and Escape close the dialog and return focus to the More actions button whose Block opened it (F056)", async () => {
    const { block } = await renderPermalink(socialPost("p1", { author: kaiRef, replyCount: 1 }), [reply("r1", { author: samRef })]);
    const btn = pressBlock("r1");
    const dialog = screen.getByRole("dialog");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(btn);
    pressBlock("r1");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(btn);
    expect(block).not.toHaveBeenCalled();
  });

  it("an error stays inside the dialog and nothing collapses", async () => {
    const { block } = await renderPermalink(socialPost("p1", { author: kaiRef, replyCount: 1 }), [reply("r1", { author: samRef, body: "Sam one" })]);
    block.mockRejectedValueOnce(new ApiError("internal", "Boom", 500));
    pressBlock("r1");
    await act(async () => {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Block" }));
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Boom");
    expect(screen.getByText("Sam one")).toBeTruthy();
    expect(screen.queryByText("Blocked @sam.")).toBeNull();
  });

  it("from a comment: every comment by the author collapses and focus lands on that comment's Show comment", async () => {
    const { client, block } = blockClient(miaUser);
    const c = (id: string, author = samRef): Comment => ({
      id,
      gameId: "g1",
      author,
      body: `Body ${id}`,
      createdAt: "2026-11-15T10:00:00Z",
      parentId: null,
      replyTo: null,
      isCreator: false,
      hearts: 0,
      myHeart: false,
      creatorHeart: false,
      canDelete: false,
    });
    await renderWith(
      client,
      <>
        <CommentItem comment={c("c1")} viewerId={miaUser.id} threadId="c1" />
        <CommentItem comment={c("c2", leoRef)} viewerId={miaUser.id} threadId="c2" />
        <CommentItem comment={c("c3")} viewerId={miaUser.id} threadId="c3" />
      </>,
      "/games/g1",
      miaUser,
    );
    chooseMenuItem("More actions for comment by Sam", "Block @sam", document.getElementById("comment-c3")!);
    await act(async () => {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Block" }));
    });
    expect(block).toHaveBeenCalledWith("sam");
    expect(screen.getAllByRole("button", { name: "Show comment by @sam" })).toHaveLength(2);
    expect(screen.getByText("Body c2")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-blocked-item="comment:c3"] button')));
  });
});
