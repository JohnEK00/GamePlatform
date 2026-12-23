// UI-POLISH-3 sections 3 and 6: the post Delete link button and no attachment card under the editor. ASCII only.
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Post } from "../api/types";
import { PostCard } from "../components/PostCard";
import { blockClient } from "./blockFixtures";
import { openItemMenu } from "./itemMenuHelpers";
import { gameAttachment, miaRef, miaUser } from "./postFixtures";
import { renderWith } from "./postRender";
import { socialPost } from "./postReplyFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const MORE = "More actions for post by Mia";
const myPost = (over: Partial<Post> = {}) =>
  socialPost("p1", { author: miaRef, body: "Hello world", canDelete: true, canEdit: true, editedAt: null, replyCount: 2, hearts: 3, ...over });

async function show(post: Post) {
  const { client } = blockClient(miaUser);
  await renderWith(client, <PostCard post={post} />, "/", miaUser);
  return document.querySelector<HTMLElement>("article.pf-post")!;
}

describe("PostCard UI-POLISH-3", () => {
  it("your own post: Delete is a danger link button between the replies link and More actions", async () => {
    const card = await show(myPost());
    const del = screen.getByRole("button", { name: "Delete post by Mia" });
    expect(del.className).toBe("pf-linkbtn pf-linkbtn--danger pf-post__delete");
    const row = card.querySelector(".pf-post__actions")!;
    const order = Array.from(row.children).map((el) => {
      if (el.classList.contains("pf-heart") || el.querySelector(".pf-heart")) return "heart";
      if (el.classList.contains("pf-post__replies")) return "replies";
      if (el === del) return "delete";
      if (el.classList.contains("pf-itemmenu")) return el.querySelector(`[aria-label="${MORE}"]`) ? "more" : "menu?";
      return "other";
    });
    expect(order.filter((x) => x !== "other")).toEqual(["heart", "replies", "delete", "more"]);
  });

  it("editing a post with a game attachment hides the card; Cancel brings it back", async () => {
    const card = await show(myPost({ attachment: gameAttachment() }));
    expect(card.querySelector(".pf-post-attachment")).not.toBeNull();
    openItemMenu(MORE);
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "Edit your post" }));
    });
    expect(screen.getByRole("form", { name: "Edit post" })).toBeTruthy();
    expect(card.querySelector(".pf-post-attachment")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    });
    expect(screen.queryByRole("form", { name: "Edit post" })).toBeNull();
    expect(card.querySelector(".pf-post-attachment")).not.toBeNull();
  });
});
