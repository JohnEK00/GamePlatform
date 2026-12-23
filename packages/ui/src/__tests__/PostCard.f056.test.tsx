// F056: the post card's actions row and More actions menu (sections 0.2, 0.3, 0.6 and 0.8). Kept ASCII-only.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Post, User } from "../api/types";
import { PostCard, type PostCardProps } from "../components/PostCard";
import { miaRef, miaUser, rootUser } from "./postFixtures";
import { renderWith } from "./postRender";
import { socialPost } from "./postReplyFixtures";
import { blockClient, samRef } from "./blockFixtures";
import { menuItem, menuShape, openItemMenu, restoreClipboard, setClipboard } from "./itemMenuHelpers";

afterEach(() => {
  restoreClipboard();
  vi.restoreAllMocks();
  localStorage.clear();
});

const SAM_MORE = "More actions for post by Sam";
const samPost = (over: Partial<Post> = {}) => socialPost("p1", { author: samRef, body: "Sam says hi", hearts: 1, replyCount: 2, ...over });

async function show(p: Post, me: User | null, props: Partial<PostCardProps> = {}) {
  const b = blockClient(me);
  const mute = vi.spyOn(b.client, "mutePost").mockResolvedValue({ muted: true, unread: 0 });
  const utils = await renderWith(b.client, <PostCard post={p} {...props} />, props.inThread ? `/p/${p.id}` : "/", me);
  const article = utils.container.querySelector<HTMLElement>("article.pf-post")!;
  return { ...utils, ...b, mute, article };
}

/** The row's controls as short names, in DOM order. */
const row = (article: HTMLElement) =>
  Array.from(article.querySelector(".pf-post__actions")!.children).map((el) => {
    if (el.classList.contains("pf-heart")) return "heart";
    if (el.classList.contains("pf-post__replies")) return "replies";
    if (el.classList.contains("pf-itemmenu")) return "more";
    return el.textContent!.trim();
  });

const more = (name = SAM_MORE) => screen.getByRole("button", { name });

describe("PostCard F056: the row (section 0.2)", () => {
  it("heart, replies link, Delete, More; Delete is a danger link button (UI-POLISH-3)", async () => {
    const { article } = await show(samPost({ canDelete: true }), rootUser);
    expect(row(article)).toEqual(["heart", "replies", "Delete", "more"]);
    const del = within(article).getByRole("button", { name: "Delete post by Sam" });
    expect(del.className).toBe("pf-linkbtn pf-linkbtn--danger pf-post__delete");
    expect(del.getAttribute("aria-haspopup")).toBe("dialog");
    // Nothing else stays inline.
    for (const cls of ["pf-post__mute", "pf-post__edit", "pf-post__pin", "pf-post__block", "pf-post__report"])
      expect(article.querySelector(`.pf-post__actions > .${cls}`)).toBeNull();
  });

  it("the More actions button: class, label, glyph; no menu in the DOM while closed", async () => {
    const { article } = await show(samPost(), miaUser);
    const b = more();
    expect(b.className).toBe("pf-itemmenu__btn");
    expect(b.getAttribute("aria-haspopup")).toBe("menu");
    expect(b.getAttribute("aria-expanded")).toBe("false");
    expect(b.textContent).toBe(String.fromCodePoint(0x22ef));
    expect(article.querySelector('[role="menu"]')).toBeNull();
  });
});

describe("PostCard F056: the menu per viewer (section 0.3)", () => {
  it("a stranger signed in: Copy link | Block @sam, Report post", async () => {
    await show(samPost(), miaUser);
    const m = openItemMenu(SAM_MORE);
    expect(m.getAttribute("aria-label")).toBe("Actions for post by Sam");
    expect(menuShape(m)).toEqual(["Copy link", "|", "Block @sam", "Report post"]);
    const block = within(m).getByRole("menuitem", { name: "Block @sam" });
    expect(block.className).toBe("pf-post__block");
    expect(block.getAttribute("aria-haspopup")).toBe("dialog");
    const report = within(m).getByRole("menuitem", { name: "Report post by Sam" });
    expect(report.className).toBe("pf-post__report");
    expect(report.getAttribute("aria-haspopup")).toBe("dialog");
  });

  it("a stranger on the permalink: Copy link | Mute post | Block @sam, Report post", async () => {
    await show(samPost({ notificationsMuted: false }), miaUser, { inThread: true });
    const m = openItemMenu(SAM_MORE);
    expect(menuShape(m)).toEqual(["Copy link", "|", "Mute post", "|", "Block @sam", "Report post"]);
    const mute = within(m).getByRole("menuitem", { name: "Mute post by Sam" });
    expect(mute.className).toBe("pf-post__mute");
  });

  it("the author on the permalink: Copy link | Edit, Save post, Mute post, Pin to profile; no Block or Report", async () => {
    // F055 section 0.7: Save post sits after Edit and before Mute post.
    const mine = socialPost("p1", { author: miaRef, canDelete: true, canEdit: true, notificationsMuted: false, saved: false });
    const { article } = await show(mine, miaUser, { inThread: true, pinControl: { replaces: false, onChange: () => {} } });
    expect(row(article)).toEqual(["Delete", "more"]);
    const m = openItemMenu("More actions for post by Mia");
    expect(menuShape(m)).toEqual(["Copy link", "|", "Edit", "Save post", "Mute post", "Pin to profile"]);
    const edit = within(m).getByRole("menuitem", { name: "Edit your post" });
    expect(edit.className).toBe("pf-post__edit");
  });

  it("an admin who isn't the author: Delete inline; Copy link | Block @sam, Report post (section 0.1 item 4)", async () => {
    const { article } = await show(samPost({ canDelete: true }), rootUser);
    expect(row(article)).toContain("Delete");
    expect(menuShape(openItemMenu(SAM_MORE))).toEqual(["Copy link", "|", "Block @sam", "Report post"]);
  });

  it("signed out: Copy link | Report post; Report shows the log-in toast and focus stays on More actions", async () => {
    await show(samPost(), null);
    expect(menuShape(openItemMenu(SAM_MORE))).toEqual(["Copy link", "|", "Report post"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Report post by Sam" }));
    expect(await screen.findByText("Log in to report content")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(more());
  });
});

describe("PostCard F056: actions and focus (section 0.8)", () => {
  it("Report, then Cancel: the dialog is 'Report post by Sam' and focus returns to More actions", async () => {
    await show(samPost(), miaUser);
    fireEvent.click(menuItem(SAM_MORE, "Report post by Sam"));
    const dialog = screen.getByRole("dialog", { name: "Report post by Sam" });
    expect(within(dialog).getByRole("heading", { level: 2 }).textContent).toBe("Report post by Sam");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(more()));
  });

  it("Block, then Cancel returns to More actions; Block confirmed focuses the placeholder's Show post", async () => {
    const { block } = await show(samPost(), miaUser);
    fireEvent.click(menuItem(SAM_MORE, "Block @sam"));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Block @sam?" })).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(more()));
    fireEvent.click(menuItem(SAM_MORE, "Block @sam"));
    await act(async () => {
      fireEvent.click(within(screen.getByRole("dialog", { name: "Block @sam?" })).getByRole("button", { name: "Block" }));
    });
    expect(block).toHaveBeenCalledWith("sam");
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-blocked-item="post:p1"] button')));
  });

  it("Mute post: focus on More actions, the toast, and Unmute post on the next open", async () => {
    const { mute } = await show(samPost({ notificationsMuted: false }), miaUser, { inThread: true });
    const item = menuItem(SAM_MORE, "Mute post by Sam");
    await act(async () => {
      fireEvent.click(item);
    });
    expect(mute).toHaveBeenCalledWith("p1");
    expect(document.activeElement).toBe(more());
    expect(await screen.findByText("Post muted. Replies, hearts and mentions in it won't notify you.")).toBeTruthy();
    const next = menuItem(SAM_MORE, "Unmute post by Sam");
    expect(next.textContent).toBe("Unmute post");
    expect(next.hasAttribute("aria-pressed")).toBe(false);
  });

  it("Edit, then Cancel: focus on More actions", async () => {
    const mine = socialPost("p1", { author: miaRef, canDelete: true, canEdit: true });
    await show(mine, miaUser);
    fireEvent.click(menuItem("More actions for post by Mia", "Edit your post"));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Post text" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(more("More actions for post by Mia"));
  });

  it("Copy link: writes the share URL, toasts 'Link copied', focus stays on More actions", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    await show(samPost(), miaUser);
    const item = menuItem(SAM_MORE, "Copy link");
    expect(item.hasAttribute("aria-label")).toBe(false);
    await act(async () => {
      fireEvent.click(item);
    });
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/p/p1`);
    expect(await screen.findByText("Link copied")).toBeTruthy();
    expect(document.activeElement).toBe(more());
  });

  it("Copy link without a clipboard: the fallback field appears right after the row and is focused", async () => {
    setClipboard(undefined);
    const { article } = await show(samPost(), miaUser);
    const item = menuItem(SAM_MORE, "Copy link");
    await act(async () => {
      fireEvent.click(item);
    });
    const slot = article.querySelector(".pf-post__actions")!.nextElementSibling!;
    expect(slot.className).toBe("pf-itemmenu__fallback");
    const field = within(slot as HTMLElement).getByRole("textbox", { name: "Copy this link" }) as HTMLInputElement;
    expect(field.value).toBe(`${window.location.origin}/p/p1`);
    expect(document.activeElement).toBe(field);
    expect(screen.queryByText("Link copied")).toBeNull();
  });
});
