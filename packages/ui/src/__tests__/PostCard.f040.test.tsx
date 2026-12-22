// F040 sections 0.7 and 0.10: Mute post on the permalink card and Block on post cards. ASCII only.
// F056: both are items of the More actions menu now; the row is heart, replies, Delete, More actions.
import { screen, within } from "@testing-library/react";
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
import { openItemMenu } from "./itemMenuHelpers";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

/** The actions row as short names, in DOM order. */
const actions = () =>
  Array.from(
    document.querySelectorAll<HTMLElement>(".pf-post__actions > button, .pf-post__actions > a, .pf-post__actions > span.pf-heart, .pf-post__actions > .pf-itemmenu"),
  ).map((el) => {
    if (el.classList.contains("pf-heart")) return "heart";
    if (el.classList.contains("pf-post__replies")) return "replies";
    if (el.classList.contains("pf-itemmenu")) return "more";
    return el.textContent!.replace(/[^A-Za-z]/g, "");
  });

/** Opens the More actions menu (of `scope`'s card) and returns its items as short names, "|" for separators. */
const menu = (scope: HTMLElement | Document = document) => {
  const btn = within(scope === document ? document.body : (scope as HTMLElement)).getByRole("button", { name: /^More actions for post by / });
  const m = openItemMenu(btn.getAttribute("aria-label")!, scope);
  return Array.from(m.children).map((el) => {
    if (el.tagName === "HR") return "|";
    if (el.classList.contains("pf-post__mute")) return "mute";
    if (el.classList.contains("pf-post__edit")) return "edit";
    if (el.classList.contains("pf-post__pin")) return "pin";
    if (el.classList.contains("pf-post__block")) return "block";
    if (el.classList.contains("pf-post__report")) return "report";
    return el.textContent === "Copy link" ? "copy" : el.textContent!;
  });
};

const samPost = (over: Partial<Post> = {}) => socialPost("p1", { author: samRef, body: "Sam says hi", ...over });

describe("PostCard F040: Mute post", () => {
  it("only with inThread and notificationsMuted; never on list cards", async () => {
    const { client } = blockClient(miaUser);
    const r = await renderWith(client, <PostCard post={samPost({ notificationsMuted: false })} />, "/", miaUser);
    expect(menu()).not.toContain("mute");
    expect(document.querySelector(".pf-post__mute")).toBeNull();
    r.unmount();
    await renderWith(client, <PostCard post={samPost({ notificationsMuted: false })} inThread />, "/p/p1", miaUser);
    openItemMenu("More actions for post by Sam");
    const b = screen.getByRole("menuitem", { name: "Mute post by Sam" });
    expect(b.textContent).toBe("Mute post");
  });

  it("hidden on the permalink when the server omits the field, and signed out", async () => {
    const { client } = blockClient(miaUser);
    const r = await renderWith(client, <PostCard post={samPost()} inThread />, "/p/p1", miaUser);
    expect(menu()).not.toContain("mute");
    r.unmount();
    localStorage.clear();
    const anon = blockClient(null);
    await renderWith(anon.client, <PostCard post={samPost({ notificationsMuted: false })} inThread />, "/p/p1");
    expect(menu()).toEqual(["copy", "|", "report"]);
  });

  it("your own post on the permalink: heart, Delete, More (Copy link | Edit, Mute post, Pin); no Block", async () => {
    const { client } = blockClient(miaUser);
    // Your own heart is a static count (shown only above 0).
    const mine = socialPost("p1", { author: miaRef, canDelete: true, canEdit: true, notificationsMuted: true, hearts: 2 });
    const r = await renderWith(client, <PostCard post={mine} inThread pinControl={{ replaces: false, onChange: () => {} }} />, "/p/p1", miaUser);
    expect(actions()).toEqual(["heart", "Delete", "more"]);
    expect(menu()).toEqual(["copy", "|", "edit", "mute", "pin"]);
    r.unmount();
    // After the 24-hour window (canEdit false) the row doesn't change; Edit leaves the menu.
    await renderWith(client, <PostCard post={{ ...mine, canEdit: false }} inThread pinControl={{ replaces: false, onChange: () => {} }} />, "/p/p1", miaUser);
    expect(actions()).toEqual(["heart", "Delete", "more"]);
    expect(menu()).toEqual(["copy", "|", "mute", "pin"]);
    expect(screen.getByRole("menuitem", { name: "Unmute post by Mia" }).textContent).toBe("Unmute post");
  });
});

describe("PostCard F042b: Block", () => {
  it("someone else's post: heart, replies, More (Copy link | Block, Report); on the permalink Mute post joins the menu", async () => {
    const { client } = blockClient(miaUser);
    const r = await renderWith(client, <PostCard post={samPost({ replyCount: 2 })} />, "/", miaUser);
    expect(actions()).toEqual(["heart", "replies", "more"]);
    expect(menu()).toEqual(["copy", "|", "block", "report"]);
    const b = screen.getByRole("menuitem", { name: "Block @sam" });
    expect(b.textContent).toBe("Block @sam");
    expect(b.className).toBe("pf-post__block");
    expect(b.getAttribute("aria-haspopup")).toBe("dialog");
    r.unmount();
    await renderWith(client, <PostCard post={samPost({ notificationsMuted: false })} inThread />, "/p/p1", miaUser);
    expect(actions()).toEqual(["heart", "more"]);
    expect(menu()).toEqual(["copy", "|", "mute", "|", "block", "report"]);
  });

  it("admins: Delete inline; Block and Report in the menu", async () => {
    const { client } = blockClient(rootUser);
    await renderWith(client, <PostCard post={samPost({ canDelete: true })} />, "/", rootUser);
    expect(actions()).toEqual(["heart", "replies", "Delete", "more"]);
    expect(menu()).toEqual(["copy", "|", "block", "report"]);
  });

  it("hidden on your own post and signed out", async () => {
    const { client } = blockClient(miaUser);
    const r = await renderWith(client, <PostCard post={socialPost("p1", { author: miaRef, canDelete: true })} />, "/", miaUser);
    expect(menu()).not.toContain("block");
    r.unmount();
    localStorage.clear();
    const anon = blockClient(null);
    await renderWith(anon.client, <PostCard post={samPost()} />);
    expect(menu()).toEqual(["copy", "|", "report"]);
    expect(screen.getByText("Sam says hi")).toBeTruthy();
  });

  it("hidden when blocks are unsupported (the ids endpoint 404s)", async () => {
    const { client } = blockClient(miaUser, async () => Promise.reject(new ApiError("not_found", "Not found", 404)));
    await renderWith(client, <PostCard post={samPost()} />, "/", miaUser);
    expect(screen.getByText("Sam says hi")).toBeTruthy();
    expect(menu()).toEqual(["copy", "|", "report"]);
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
    expect(actions()).toEqual(["heart", "replies", "more"]);
    expect(menu()).toEqual(["copy", "|", "report"]);
  });

  it("on /u/sam, Sam's own posts have no Block (the header's covers them); only the header's Block @sam remains", async () => {
    await renderProfile("/u/sam", { me: miaUser, profiles: { sam: profileOf(samUser, { blocked: false }) } });
    await screen.findByText("Post p1");
    const cards = Array.from(document.querySelectorAll<HTMLElement>("article.pf-post"));
    expect(cards).toHaveLength(2);
    for (const card of cards) expect(menu(card)).not.toContain("block");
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
    const [sam, leo] = Array.from(document.querySelectorAll<HTMLElement>("article.pf-post"));
    expect(menu(sam)).not.toContain("block");
    expect(screen.queryByRole("menuitem", { name: "Block @sam" })).toBeNull();
    expect(menu(leo)).toContain("block");
    expect(screen.getByRole("menuitem", { name: "Block @leo" }).className).toContain("pf-post__block");
  });

  it("the collapsed placeholder carries data-blocked-item and data-blocked-user", async () => {
    const { client } = blockClient(miaUser, [samRef.id]);
    await renderWith(client, <PostCard post={samPost({ author: { ...samRef, username: "Sam" } })} />, "/", miaUser);
    const ph = document.querySelector<HTMLElement>(".pf-blocked-item")!;
    expect(ph.getAttribute("data-blocked-item")).toBe("post:p1");
    expect(ph.getAttribute("data-blocked-user")).toBe("sam");
  });
});
