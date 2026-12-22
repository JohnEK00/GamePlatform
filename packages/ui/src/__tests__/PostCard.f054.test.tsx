// F054 sections 0.2 and 0.11: #tag links in post and reply bodies; comments never link them. ASCII only.
import { fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Comment, CommentListPage, Page, PostReply, User } from "../api/types";
import { Comments } from "../components/Comments";
import { PostCard } from "../components/PostCard";
import { PostThread } from "../components/PostThread";
import { blockClient } from "./blockFixtures";
import { miaRef, miaUser, post } from "./postFixtures";
import { kaiRef, reply, socialPost } from "./postReplyFixtures";
import { currentLocation, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("PostCard #tags (F054 section 0.11)", () => {
  it("#Puzzle renders a.pf-hashtag to /tags/puzzle with the text as typed; other # text stays text", async () => {
    const { client } = blockClient(null);
    await renderWith(client, <PostCard post={post("p1", { author: miaRef, body: "New levels! #Puzzle #pixel-art #1 C# https://x.io/#tag" })} />);
    const body = document.querySelector<HTMLElement>("p.pf-post__body")!;
    const tags = Array.from(body.querySelectorAll<HTMLAnchorElement>("a.pf-hashtag"));
    expect(tags.map((a) => [a.textContent, a.getAttribute("href"), a.className])).toEqual([
      ["#Puzzle", "/tags/puzzle", "pf-hashtag"],
      ["#pixel-art", "/tags/pixel-art", "pf-hashtag"],
    ]);
    for (const a of tags) {
      // In-app router links; the accessible name is the visible text.
      expect(a.hasAttribute("target")).toBe(false);
      expect(a.hasAttribute("rel")).toBe(false);
      expect(a.hasAttribute("title")).toBe(false);
      expect(a.hasAttribute("aria-label")).toBe(false);
    }
    expect(within(body).getByRole("link", { name: "#Puzzle" })).toBe(tags[0]);
    expect(within(body).queryByRole("link", { name: "#1" })).toBeNull();
    // The URL with a fragment stays one external link.
    expect(within(body).getByRole("link", { name: /x\.io/ }).getAttribute("href")).toBe("https://x.io/#tag");
    fireEvent.click(tags[0]);
    expect(currentLocation()).toBe("/tags/puzzle");
  });

  it("only the first 5 distinct tags link", async () => {
    const { client } = blockClient(null);
    await renderWith(client, <PostCard post={post("p1", { body: "#aa #bb #cc #dd #ee #ff #aa" })} />);
    const links = Array.from(document.querySelectorAll("a.pf-hashtag")).map((a) => a.textContent);
    expect(links).toEqual(["#aa", "#bb", "#cc", "#dd", "#ee", "#aa"]);
  });
});

describe("Post replies link #tags too (F054 section 0.2)", () => {
  it("a reply in PostThread links #Puzzle to /tags/puzzle", async () => {
    const { client } = blockClient(miaUser);
    const replies: PostReply[] = [reply("r1", { author: kaiRef, body: "Same here #Puzzle!", mentions: [] })];
    const pageOf: Page<PostReply> = { items: replies, total: 1, page: 1, perPage: 200 };
    vi.spyOn(client, "listPostReplies").mockResolvedValue(pageOf);
    await renderWith(client, <PostThread post={socialPost("p1", { replyCount: 1 })} onPostChange={() => {}} />, "/p/p1", miaUser);
    const body = await waitFor(() => {
      const el = document.querySelector<HTMLElement>("#reply-r1 .pf-post__body");
      if (!el) throw new Error("no reply");
      return el;
    });
    const link = within(body).getByRole("link", { name: "#Puzzle" });
    expect(link.getAttribute("href")).toBe("/tags/puzzle");
    expect(link.className).toBe("pf-hashtag");
    expect(body.textContent).toBe("Same here #Puzzle!");
  });
});

describe("CommentItem doesn't link #tags (F054: not folded in)", () => {
  it("a comment's #puzzle stays text", async () => {
    const bob: User = { id: "u1", username: "bob", displayName: "Bob", avatarUrl: null, bio: "", createdAt: "2026-01-01T00:00:00Z", role: "user" };
    const c: Comment = {
      id: "c1",
      gameId: "g1",
      author: miaRef,
      body: "Love this #puzzle game",
      createdAt: "2026-11-15T10:00:00Z",
      parentId: null,
      replyTo: null,
      isCreator: false,
      hearts: 0,
      myHeart: false,
      creatorHeart: false,
      canDelete: false,
      pinned: false,
      locked: false,
      canModerate: false,
    };
    const page: CommentListPage = { items: [{ ...c, replies: [], replyCount: 0 }], total: 1, totalAll: 1, page: 1, perPage: 20 };
    const { client } = blockClient(bob);
    vi.spyOn(client, "listComments").mockResolvedValue(page);
    await renderWith(client, <Comments gameId="g1" isGameOwner={false} focusCommentId={null} />, "/games/g1", bob);
    const body = await waitFor(() => {
      const el = document.querySelector<HTMLElement>("#comment-c1 p.pf-comment__body");
      if (!el) throw new Error("no comment");
      return el;
    });
    expect(body.textContent).toBe("Love this #puzzle game");
    expect(body.querySelector("a")).toBeNull();
    expect(document.querySelector("a.pf-hashtag")).toBeNull();
  });
});
