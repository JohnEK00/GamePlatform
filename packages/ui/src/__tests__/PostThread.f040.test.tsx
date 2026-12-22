// F040 sections 0.10 and 0.13: hearts on post replies and Block in the reply actions row. ASCII only.
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { PostReply, User } from "../api/types";
import { PostThread } from "../components/PostThread";
import { miaRef, miaUser } from "./postFixtures";
import { renderWith } from "./postRender";
import { deferred, reply, socialPost } from "./postReplyFixtures";
import { blockClient, samRef } from "./blockFixtures";
import { menuShape, openItemMenu } from "./itemMenuHelpers";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

async function setup(replies: PostReply[], me: User | null = miaUser) {
  const { client } = blockClient(me);
  vi.spyOn(client, "listPostReplies").mockResolvedValue({ items: replies, total: replies.length, page: 1, perPage: 200 });
  const heart = vi.spyOn(client, "setPostReplyHeart");
  // The post is Mia's, so Mia (the post's author) can delete every reply.
  await renderWith(client, <PostThread post={socialPost("p1", { replyCount: replies.length, canDelete: me?.id === miaUser.id })} onPostChange={() => {}} />, "/p/p1", me);
  return { client, heart };
}

const row = (id: string) => document.querySelector<HTMLElement>(`#reply-${id} .pf-post-reply__actions`)!;

describe("PostReplyItem F040: hearts", () => {
  it("label with and without a count, aria-pressed, first in the row", async () => {
    await setup([reply("r1", { author: samRef, hearts: 0, myHeart: false }), reply("r2", { author: samRef, hearts: 2, myHeart: true })]);
    const h1 = screen.getAllByRole("button", { name: "Heart reply by Sam" })[0];
    expect(h1.getAttribute("aria-pressed")).toBe("false");
    expect(row("r1").firstElementChild).toBe(h1);
    const h2 = screen.getByRole("button", { name: "Heart reply by Sam, 2 hearts" });
    expect(h2.getAttribute("aria-pressed")).toBe("true");
    expect(h2.textContent).toContain("2");
  });

  it("toggles optimistically with api.setPostReplyHeart and adopts the server count", async () => {
    const { heart } = await setup([reply("r1", { author: samRef, hearts: 2, myHeart: false })]);
    const d = deferred<{ hearted: boolean; hearts: number }>();
    heart.mockImplementation(() => d.promise);
    fireEvent.click(screen.getByRole("button", { name: "Heart reply by Sam, 2 hearts" }));
    expect(heart).toHaveBeenCalledWith("r1", true);
    const b = screen.getByRole("button", { name: "Heart reply by Sam, 3 hearts" });
    expect(b.getAttribute("aria-pressed")).toBe("true");
    await act(async () => d.resolve({ hearted: true, hearts: 5 }));
    expect(screen.getByRole("button", { name: "Heart reply by Sam, 5 hearts" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("rolls back on error with the server message (a block's 403)", async () => {
    const { heart } = await setup([reply("r1", { author: samRef, hearts: 1, myHeart: false })]);
    heart.mockRejectedValue(new ApiError("forbidden", "You can't interact with this user", 403));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Heart reply by Sam, 1 heart" }));
    });
    expect(await screen.findByText("You can't interact with this user")).toBeTruthy();
    const b = screen.getByRole("button", { name: "Heart reply by Sam, 1 heart" });
    expect(b.getAttribute("aria-pressed")).toBe("false");
  });

  it("your own reply shows the count only, and only above 0", async () => {
    await setup([
      reply("r1", { author: miaRef, hearts: 3, myHeart: false }),
      reply("r2", { author: miaRef, hearts: 0, myHeart: false }),
    ]);
    expect(screen.queryByRole("button", { name: /^Heart reply/ })).toBeNull();
    expect(row("r1").querySelector(".pf-heart--static")!.getAttribute("aria-label")).toBe("3 hearts");
    expect(row("r2").querySelector(".pf-heart")).toBeNull();
  });

  it("signed out: count only", async () => {
    await setup([reply("r1", { author: samRef, hearts: 2, myHeart: false })], null);
    expect(screen.queryByRole("button", { name: /^Heart reply/ })).toBeNull();
    expect(row("r1").querySelector(".pf-heart--static")!.getAttribute("aria-label")).toBe("2 hearts");
  });

  it("no heart when the server omits hearts (older servers)", async () => {
    await setup([reply("r1", { author: samRef })]);
    expect(row("r1").querySelector(".pf-heart")).toBeNull();
  });
});

describe("PostReplyItem F042b: Block", () => {
  it("order: heart, Reply, Delete, More (Copy link | Block, Report); a menu item with the label and haspopup", async () => {
    await setup([reply("r1", { author: samRef, hearts: 0, myHeart: false, canDelete: true })]);
    const names = Array.from(row("r1").querySelectorAll<HTMLElement>(":scope > button, :scope > .pf-itemmenu")).map((b) =>
      b.classList.contains("pf-heart") ? "heart" : b.classList.contains("pf-itemmenu") ? "more" : b.textContent!.trim(),
    );
    expect(names).toEqual(["heart", "Reply", "Delete", "more"]);
    const menu = openItemMenu("More actions for reply by Sam", row("r1"));
    expect(menuShape(menu)).toEqual(["Copy link", "|", "Block @sam", "Report reply"]);
    const b = screen.getByRole("menuitem", { name: "Block @sam" });
    expect(b.className).toBe("pf-post-reply__block");
    expect(b.getAttribute("aria-haspopup")).toBe("dialog");
  });

  it("your own reply (F053): heart, Reply, Delete, More (Copy link | Edit); no Block or Report", async () => {
    await setup([reply("r1", { author: miaRef, hearts: 2, myHeart: false, canDelete: true, canEdit: true })]);
    const names = Array.from(row("r1").querySelectorAll<HTMLElement>(":scope > button, :scope > span.pf-heart, :scope > .pf-itemmenu")).map((b) =>
      b.classList.contains("pf-heart") ? "heart" : b.classList.contains("pf-itemmenu") ? "more" : b.textContent!.trim(),
    );
    expect(names).toEqual(["heart", "Reply", "Delete", "more"]);
    expect(menuShape(openItemMenu("More actions for reply by Mia", row("r1")))).toEqual(["Copy link", "|", "Edit"]);
  });

  it("hidden on your own reply", async () => {
    await setup([reply("r1", { author: miaRef, canDelete: true })]);
    expect(row("r1").textContent).toContain("Delete");
    expect(openItemMenu("More actions for reply by Mia", row("r1")).textContent).not.toContain("Block");
  });

  it("hidden signed out", async () => {
    await setup([reply("r1", { author: samRef })], null);
    expect(menuShape(openItemMenu("More actions for reply by Sam", row("r1")))).toEqual(["Copy link", "|", "Report reply"]);
    expect(screen.queryByRole("menuitem", { name: "Block @sam" })).toBeNull();
  });
});
