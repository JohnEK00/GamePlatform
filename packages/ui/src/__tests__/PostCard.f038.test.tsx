// F038 section 0.8: images on PostCard. Kept ASCII-only.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Post, PostImage } from "../api/types";
import { PostCard } from "../components/PostCard";
import { gameAttachment, post } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => vi.restoreAllMocks());

const img = (id: string): PostImage => ({
  id,
  imageUrl: `/media/post-images/${id}.png`,
  thumbUrl: `/media/post-images/${id}_t.jpg`,
  width: 800,
  height: 600,
  alt: "",
});

async function show(p: Post, props: { hideAttachment?: boolean } = {}) {
  const client = makeClient(null);
  const utils = await renderWith(client, <PostCard post={p} {...props} />);
  return utils.container.querySelector<HTMLElement>("article.pf-post")!;
}

const classes = (article: HTMLElement) => Array.from(article.children).map((c) => c.className.split(" ")[0]);

describe("PostCard F038", () => {
  it("the order is head, body, images, attachment", async () => {
    const article = await show(post("p1", { images: [img("i1"), img("i2")], attachment: gameAttachment() }));
    const order = classes(article).filter((c) => ["pf-post__head", "pf-post__body", "pf-post-images", "pf-post-attachment"].includes(c));
    expect(order).toEqual(["pf-post__head", "pf-post__body", "pf-post-images", "pf-post-attachment"]);
    expect(article.querySelector(".pf-post-images")!.getAttribute("data-count")).toBe("2");
  });

  it("an empty body renders no .pf-post__body", async () => {
    const article = await show(post("p1", { body: "", images: [img("i1")] }));
    expect(article.querySelector(".pf-post__body")).toBeNull();
    expect(article.querySelector(".pf-post-images")).not.toBeNull();
  });

  it("hideAttachment hides only the attachment card, not the images", async () => {
    const article = await show(post("p1", { images: [img("i1")], attachment: gameAttachment() }), { hideAttachment: true });
    expect(article.querySelector(".pf-post-attachment")).toBeNull();
    expect(article.querySelector(".pf-post-images")).not.toBeNull();
  });

  it("an older server without images: no grid", async () => {
    const article = await show(post("p1"));
    expect(article.querySelector(".pf-post-images")).toBeNull();
    expect(article.querySelector(".pf-post__body")!.textContent).toBe("Post p1");
  });
});
