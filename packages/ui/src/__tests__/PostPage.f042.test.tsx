// F042 section 0.13: the permalink of a blocked author's post is one placeholder for the post and its thread. ASCII only.
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PostReply } from "../api/types";
import { WebGameRoutes } from "../WebGameApp";
import { miaUser } from "./postFixtures";
import { renderWith } from "./postRender";
import { leoRef, reply, socialPost } from "./postReplyFixtures";
import { blockClient, samRef } from "./blockFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

async function setup(url: string, replies: PostReply[]) {
  const { client } = blockClient(miaUser, [samRef.id]);
  vi.spyOn(client, "getPost").mockResolvedValue(socialPost("p1", { author: samRef, body: "Sam post body", replyCount: replies.length }));
  vi.spyOn(client, "listPostReplies").mockResolvedValue({ items: replies, total: replies.length, page: 1, perPage: 200 });
  await renderWith(client, <WebGameRoutes />, url, miaUser);
  await act(async () => {});
}

describe("PostPage F042", () => {
  it("the post and its thread are one placeholder; Show post reveals both and focuses the post", async () => {
    await setup("/p/p1", [reply("r1", { author: samRef, body: "Sam replies" }), reply("r2", { author: leoRef, body: "Leo replies" })]);
    const phs = document.querySelectorAll<HTMLElement>(".pf-post-page .pf-blocked-item");
    expect(phs).toHaveLength(1);
    expect(phs[0].getAttribute("data-kind")).toBe("post");
    expect(phs[0].querySelector("p")!.textContent).toBe("Hidden: you blocked @sam.");
    expect(screen.queryByText("Sam post body")).toBeNull();
    expect(document.getElementById("pf-post-replies-title")).toBeNull();
    expect(screen.queryByText("Leo replies")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Show post by @sam" }));
    });
    await act(async () => {});
    expect(screen.getByText("Sam post body")).toBeTruthy();
    // The author's own replies in the thread are revealed with the post.
    await waitFor(() => expect(screen.getByText("Sam replies")).toBeTruthy());
    expect(screen.getByText("Leo replies")).toBeTruthy();
    expect(document.querySelector(".pf-blocked-item")).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('article.pf-post[data-post-id="p1"]'));
  });

  it("a ?reply= target is focused after the reveal", async () => {
    await setup("/p/p1?reply=r2", [reply("r1", { author: samRef, body: "Sam replies" }), reply("r2", { author: leoRef, body: "Leo replies" })]);
    expect(document.getElementById("reply-r2")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Show post by @sam" }));
    });
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("reply-r2")));
    expect(document.getElementById("reply-r2")!.className).toContain("pf-post-reply--highlight");
  });
});
