// F042 section 0.13: replies by a blocked user collapse in a post's thread. ASCII only.
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PostReply } from "../api/types";
import { PostThread } from "../components/PostThread";
import { miaUser } from "./postFixtures";
import { renderWith } from "./postRender";
import { leoRef, reply, socialPost } from "./postReplyFixtures";
import { blockClient, samRef } from "./blockFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

async function setup(replies: PostReply[]) {
  const { client } = blockClient(miaUser, [samRef.id]);
  vi.spyOn(client, "listPostReplies").mockResolvedValue({ items: replies, total: replies.length, page: 1, perPage: 200 });
  await renderWith(client, <PostThread post={socialPost("p1", { replyCount: replies.length })} />, "/p/p1", miaUser);
}

describe("PostThread F042", () => {
  it("collapses replies by a blocked user; Show reply reveals and focuses; counts and other replies stay", async () => {
    await setup([
      reply("r1", { author: samRef, body: "Sam reply" }),
      reply("r2", { author: leoRef, body: "Leo reply", replyTo: samRef }),
      reply("r3", { author: { ...samRef }, body: "Sam again" }),
    ]);
    const phs = Array.from(document.querySelectorAll<HTMLElement>(".pf-blocked-item"));
    expect(phs.map((p) => p.getAttribute("data-kind"))).toEqual(["reply", "reply"]);
    expect(phs[0].id).toBe("reply-r1");
    expect(phs[0].querySelector("p")!.textContent).toBe("Hidden: you blocked @sam.");
    expect(screen.queryByText("Sam reply")).toBeNull();
    // Others' replies, including the "Replying to @sam" line, are unchanged.
    expect(screen.getByText("Leo reply")).toBeTruthy();
    expect(document.getElementById("reply-r2")!.textContent).toContain("Replying to @sam");
    const shows = screen.getAllByRole("button", { name: "Show reply by @sam" });
    expect(shows).toHaveLength(2);
    fireEvent.click(shows[0]);
    expect(screen.getByText("Sam reply")).toBeTruthy();
    expect(document.activeElement).toBe(document.getElementById("reply-r1"));
    expect(document.getElementById("reply-r1")!.tagName).toBe("ARTICLE");
    // The other one stays collapsed.
    expect(screen.queryByText("Sam again")).toBeNull();
  });

  it("your own replies never collapse", async () => {
    await setup([reply("r1", { author: { id: miaUser.id, username: "mia", displayName: "Mia", avatarUrl: null }, body: "Mine" })]);
    expect(screen.getByText("Mine")).toBeTruthy();
    expect(document.querySelector(".pf-blocked-item")).toBeNull();
  });
});
