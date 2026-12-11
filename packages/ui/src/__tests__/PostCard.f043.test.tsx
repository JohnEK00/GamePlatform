// F043/F044 section 0.10: PostCard hideAttachment and authorBadge. Kept ASCII-only.
import { within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Post } from "../api/types";
import { PostCard } from "../components/PostCard";
import { gameAttachment, post } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => vi.restoreAllMocks());

async function show(p: Post, props: { hideAttachment?: boolean; authorBadge?: string } = {}) {
  const client = makeClient(null);
  const utils = await renderWith(client, <PostCard post={p} {...props} />);
  return utils.container.querySelector<HTMLElement>("article.pf-post")!;
}

describe("PostCard F043", () => {
  it("both absent: the attachment card shows and there is no badge", async () => {
    const article = await show(post("p1", { attachment: gameAttachment() }));
    expect(article.querySelector(".pf-post-attachment")).not.toBeNull();
    expect(article.querySelector(".pf-badge")).toBeNull();
  });

  it("hideAttachment hides the attachment card", async () => {
    const article = await show(post("p1", { attachment: gameAttachment() }), { hideAttachment: true });
    expect(article.querySelector(".pf-post-attachment")).toBeNull();
    expect(within(article).queryByText("Space Dodge")).toBeNull();
    expect(article.querySelector(".pf-post__body")!.textContent).toBe("Post p1");
  });

  it("authorBadge renders pf-badge pf-badge--creator right after the author link", async () => {
    const article = await show(post("p1"), { authorBadge: "Creator" });
    const who = article.querySelector(".pf-post__who")!;
    const badge = who.querySelector(".pf-badge")!;
    expect(badge.className).toBe("pf-badge pf-badge--creator");
    expect(badge.textContent).toBe("Creator");
    expect(badge.previousElementSibling!.classList.contains("pf-post__author")).toBe(true);
  });
});
