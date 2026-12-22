// F040 sections 0.7 and 0.10: Mute post on the permalink card and Block on post cards. ASCII only.
import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Post } from "../api/types";
import { BlockRevealProvider, ProfileBlockScope } from "../components/Block";
import { PostCard } from "../components/PostCard";
import { miaRef, miaUser, rootUser } from "./postFixtures";
import { renderWith } from "./postRender";
import { leoRef, socialPost } from "./postReplyFixtures";
import { profileOf, renderProfile } from "./blockRender";
import { blockClient, samRef, samUser } from "./blockFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

/** The actions row as short names, in DOM order. */
const actions = () =>
  Array.from(document.querySelectorAll<HTMLElement>(".pf-post__actions > button, .pf-post__actions > a, .pf-post__actions > span.pf-heart")).map((el) => {
    if (el.classList.contains("pf-heart")) return "heart";
    if (el.classList.contains("pf-post__replies")) return "replies";
    if (el.classList.contains("pf-post__mute")) return "mute";
    if (el.classList.contains("pf-post__edit")) return "edit";
    if (el.classList.contains("pf-post__pin")) return "pin";
    if (el.classList.contains("pf-post__block")) return "block";
    return el.textContent!.replace(/[^A-Za-z]/g, "");
  });

const samPost = (over: Partial<Post> = {}) => socialPost("p1", { author: samRef, body: "Sam says hi", ...over });

describe("PostCard F040: Mute post", () => {
  it("only with inThread and notificationsMuted; never on list cards", async () => {
    const { client } = blockClient(miaUser);
    const r = await renderWith(client, <PostCard post={samPost({ notificationsMuted: false })} />, "/", miaUser);
    expect(document.querySelector(".pf-post__mute")).toBeNull();
    r.unmount();
    await renderWith(client, <PostCard post={samPost({ notificationsMuted: false })} inThread />, "/p/p1", miaUser);
    const b = screen.getByRole("button", { name: "Mute post by Sam" });
    expect(b.textContent).toBe("Mute post");
  });

  it("hidden on the permalink when the server omits the field, and signed out", async () => {
    const { client } = blockClient(miaUser);
    const r = await renderWith(client, <PostCard post={samPost()} inThread />, "/p/p1", miaUser);
    expect(document.querySelector(".pf-post__mute")).toBeNull();
    r.unmount();
    localStorage.clear();
    const anon = blockClient(null);
    await renderWith(anon.client, <PostCard post={samPost({ notificationsMuted: false })} inThread />, "/p/p1");
    expect(document.querySelector(".pf-post__mute")).toBeNull();
  });

  it("your own post on the permalink: heart, Mute post, Edit (F053), Pin, Delete (no Block)", async () => {
    const { client } = blockClient(miaUser);
    // Your own heart is a static count (shown only above 0).
    const mine = socialPost("p1", { author: miaRef, canDelete: true, canEdit: true, notificationsMuted: true, hearts: 2 });
    const r = await renderWith(client, <PostCard post={mine} inThread pinControl={{ replaces: false, onChange: () => {} }} />, "/p/p1", miaUser);
    expect(actions()).toEqual(["heart", "mute", "edit", "pin", "Delete"]);
    r.unmount();
    // After the 24-hour window (canEdit false) the F040 order is unchanged.
    await renderWith(client, <PostCard post={{ ...mine, canEdit: false }} inThread pinControl={{ replaces: false, onChange: () => {} }} />, "/p/p1", miaUser);
    expect(actions()).toEqual(["heart", "mute", "pin", "Delete"]);
    expect(screen.getByRole("button", { name: "Unmute post by Mia" }).textContent).toBe("Unmute post");
  });
});

describe("PostCard F042b: Block", () => {
  it("someone else's post: heart, replies, Block, Report; on the permalink: heart, Mute post, Block, Report", async () => {
    const { client } = blockClient(miaUser);
    const r = await renderWith(client, <PostCard post={samPost({ replyCount: 2 })} />, "/", miaUser);
    expect(actions()).toEqual(["heart", "replies", "block", "Report"]);
    const b = screen.getByRole("button", { name: "Block @sam" });
    expect(b.textContent).toBe("Block");
    expect(b.className).toBe("pf-btn pf-btn--ghost pf-btn--sm pf-post__block");
    expect(b.getAttribute("aria-haspopup")).toBe("dialog");
    r.unmount();
    await renderWith(client, <PostCard post={samPost({ notificationsMuted: false })} inThread />, "/p/p1", miaUser);
    expect(actions()).toEqual(["heart", "mute", "block", "Report"]);
  });

  it("admins see Block before Delete", async () => {
    const { client } = blockClient(rootUser);
    await renderWith(client, <PostCard post={samPost({ canDelete: true })} />, "/", rootUser);
    expect(actions()).toEqual(["heart", "replies", "block", "Delete"]);
  });

  it("hidden on your own post and signed out", async () => {
    const { client } = blockClient(miaUser);
    const r = await renderWith(client, <PostCard post={socialPost("p1", { author: miaRef, canDelete: true })} />, "/", miaUser);
    expect(document.querySelector(".pf-post__block")).toBeNull();
    r.unmount();
    localStorage.clear();
    const anon = blockClient(null);
    await renderWith(anon.client, <PostCard post={samPost()} />);
    expect(document.querySelector(".pf-post__block")).toBeNull();
    expect(screen.getByText("Sam says hi")).toBeTruthy();
  });

  it("hidden when blocks are unsupported (the ids endpoint 404s)", async () => {
    const { client } = blockClient(miaUser, async () => Promise.reject(new ApiError("not_found", "Not found", 404)));
    await renderWith(client, <PostCard post={samPost()} />, "/", miaUser);
    expect(screen.getByText("Sam says hi")).toBeTruthy();
    expect(document.querySelector(".pf-post__block")).toBeNull();
  });

  it("a revealed post by a blocked author has no Block", async () => {
    const { client } = blockClient(miaUser, [samRef.id]);
    await renderWith(
      client,
      <BlockRevealProvider userId={samRef.id}>
        <PostCard post={samPost()} />
      </BlockRevealProvider>,
      "/",
      miaUser,
    );
    expect(screen.getByText("Sam says hi")).toBeTruthy();
    expect(document.querySelector(".pf-post__block")).toBeNull();
    expect(actions()).toEqual(["heart", "replies", "Report"]);
  });

  it("on /u/sam, Sam's own posts have no Block (the header's covers them); only the header's Block @sam remains", async () => {
    await renderProfile("/u/sam", { me: miaUser, profiles: { sam: profileOf(samUser, { blocked: false }) } });
    await screen.findByText("Post p1");
    expect(document.querySelectorAll("article.pf-post")).toHaveLength(2);
    expect(document.querySelector(".pf-post__block")).toBeNull();
    const all = screen.getAllByRole("button", { name: "Block @sam" });
    expect(all).toHaveLength(1);
    expect(all[0].className).toContain("pf-profile__block");
  });

  it("inside ProfileBlockScope, items by other users keep their Block", async () => {
    const { client } = blockClient(miaUser);
    await renderWith(
      client,
      <ProfileBlockScope userId={samRef.id}>
        <PostCard post={samPost()} />
        <PostCard post={socialPost("p2", { author: leoRef, body: "Leo says hi" })} />
      </ProfileBlockScope>,
      "/u/sam",
      miaUser,
    );
    expect(screen.queryByRole("button", { name: "Block @sam" })).toBeNull();
    expect(screen.getByRole("button", { name: "Block @leo" }).className).toContain("pf-post__block");
  });

  it("the collapsed placeholder carries data-blocked-item and data-blocked-user", async () => {
    const { client } = blockClient(miaUser, [samRef.id]);
    await renderWith(client, <PostCard post={samPost({ author: { ...samRef, username: "Sam" } })} />, "/", miaUser);
    const ph = document.querySelector<HTMLElement>(".pf-blocked-item")!;
    expect(ph.getAttribute("data-blocked-item")).toBe("post:p1");
    expect(ph.getAttribute("data-blocked-user")).toBe("sam");
  });
});
