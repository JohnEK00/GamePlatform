// F055 section 0.7: the Save post / Unsave post entry in the post card's More actions menu. ASCII only.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Post, User } from "../api/types";
import { PostCard, type PostCardProps } from "../components/PostCard";
import { blockClient } from "./blockFixtures";
import { menuItem, menuShape, openItemMenu } from "./itemMenuHelpers";
import { miaRef, miaUser } from "./postFixtures";
import { renderWith } from "./postRender";
import { kaiRef, socialPost } from "./postReplyFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const KAI_MORE = "More actions for post by Kai";
const kaiPost = (over: Partial<Post> = {}) => socialPost("p1", { author: kaiRef, body: "Kai's dev log", ...over });

async function show(p: Post, me: User | null, props: Partial<PostCardProps> = {}) {
  const b = blockClient(me);
  const save = vi.spyOn(b.client, "savePost").mockResolvedValue({ saved: true });
  const unsave = vi.spyOn(b.client, "unsavePost").mockResolvedValue({ saved: false });
  await renderWith(b.client, <PostCard post={p} {...props} />, props.inThread ? `/p/${p.id}` : "/", me);
  return { ...b, save, unsave };
}

const more = (name = KAI_MORE) => screen.getByRole("button", { name });

describe("PostCard F055: when the entry shows", () => {
  it("signed in with saved: false -> Save post in the You group", async () => {
    await show(kaiPost({ saved: false }), miaUser);
    expect(menuShape(openItemMenu(KAI_MORE))).toEqual(["Copy link", "|", "Save post", "|", "Block @kai", "Report post"]);
  });

  it("signed in with saved: true -> Unsave post", async () => {
    await show(kaiPost({ saved: true }), miaUser);
    const item = menuItem(KAI_MORE, "Unsave post by Kai");
    expect(item.textContent).toBe("Unsave post");
  });

  it("not without saved (older servers)", async () => {
    await show(kaiPost(), miaUser);
    expect(menuShape(openItemMenu(KAI_MORE))).not.toContain("Save post");
  });

  it("not when signed out", async () => {
    await show(kaiPost({ saved: false }), null);
    expect(menuShape(openItemMenu(KAI_MORE))).toEqual(["Copy link", "|", "Report post"]);
  });

  it("the You order: Edit, Save post, Mute post, Pin to profile (each when its rule holds)", async () => {
    const mine = socialPost("p1", { author: miaRef, canEdit: true, notificationsMuted: false, saved: false });
    await show(mine, miaUser, { inThread: true, pinControl: { replaces: false, onChange: () => {} } });
    expect(menuShape(openItemMenu("More actions for post by Mia"))).toEqual(["Copy link", "|", "Edit", "Save post", "Mute post", "Pin to profile"]);
  });

  it("class pf-post__save, the aria-label, no aria-pressed or aria-checked", async () => {
    await show(kaiPost({ saved: false }), miaUser);
    const m = openItemMenu(KAI_MORE);
    const item = within(m).getByRole("menuitem", { name: "Save post by Kai" });
    expect(item.className).toBe("pf-post__save");
    expect(item.hasAttribute("aria-pressed")).toBe(false);
    expect(item.hasAttribute("aria-checked")).toBe(false);
  });
});

describe("PostCard F055: choosing it", () => {
  it("sends PUT, shows Post saved, leaves focus on More actions, and reads Unsave post on the next open", async () => {
    const onSavedChange = vi.fn();
    const { save } = await show(kaiPost({ saved: false }), miaUser, { onSavedChange });
    const item = menuItem(KAI_MORE, "Save post by Kai");
    await act(async () => {
      fireEvent.click(item);
    });
    expect(save).toHaveBeenCalledWith("p1");
    expect(document.activeElement).toBe(more());
    expect(await screen.findByText("Post saved")).toBeTruthy();
    expect(screen.getByRole("button", { name: "View saved posts" })).toBeTruthy();
    expect(onSavedChange).toHaveBeenCalledWith(expect.objectContaining({ id: "p1" }), true);
    expect(menuItem(KAI_MORE, "Unsave post by Kai").textContent).toBe("Unsave post");
  });

  it("Unsave post sends DELETE and toasts Removed from saved posts with Undo", async () => {
    const { unsave } = await show(kaiPost({ saved: true }), miaUser);
    const item = menuItem(KAI_MORE, "Unsave post by Kai");
    await act(async () => {
      fireEvent.click(item);
    });
    expect(unsave).toHaveBeenCalledWith("p1");
    expect(await screen.findByText("Removed from saved posts")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(menuItem(KAI_MORE, "Save post by Kai")).toBeTruthy();
  });
});
