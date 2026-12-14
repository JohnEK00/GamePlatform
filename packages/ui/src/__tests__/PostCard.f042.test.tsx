// F042 section 0.13: PostCard collapses a blocked author's post. ASCII only.
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PostCard } from "../components/PostCard";
import { miaRef, miaUser, post } from "./postFixtures";
import { renderWith } from "./postRender";
import { blockClient, samRef } from "./blockFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("PostCard F042", () => {
  it("a blocked author's post is a placeholder; Show post reveals it and focuses the article", async () => {
    const { client } = blockClient(miaUser, [samRef.id]);
    await renderWith(
      client,
      <div className="pf-posts">
        <PostCard post={post("p1", { author: samRef, body: "Sam says hi" })} />
        <PostCard post={post("p2", { author: miaRef, body: "My own post" })} />
      </div>,
      "/",
      miaUser,
    );
    const ph = document.querySelector<HTMLElement>(".pf-blocked-item")!;
    expect(ph.getAttribute("data-kind")).toBe("post");
    expect(ph.textContent).toBe("Hidden: you blocked @sam.Show post");
    expect(screen.queryByText("Sam says hi")).toBeNull();
    // Your own post never collapses.
    expect(screen.getByText("My own post")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show post by @sam" }));
    expect(screen.getByText("Sam says hi")).toBeTruthy();
    expect(document.activeElement).toBe(document.querySelector('article[data-post-id="p1"]'));
    expect(document.querySelector(".pf-blocked-item")).toBeNull();
  });

  it("a collapsed post renders no PostImages, so its images can't reach the lightbox; Show renders them", async () => {
    const { client } = blockClient(miaUser, [samRef.id]);
    const images = [
      { id: "i1", imageUrl: "/media/post-images/i1.png", thumbUrl: "/media/post-images/i1_t.jpg", width: 800, height: 600, alt: "Secret alt" },
      { id: "i2", imageUrl: "/media/post-images/i2.png", thumbUrl: "/media/post-images/i2_t.jpg", width: 800, height: 600, alt: "" },
    ];
    await renderWith(client, <PostCard post={post("p1", { author: samRef, body: "Sam pics", images })} />, "/", miaUser);
    expect(document.querySelector(".pf-post-images__cell")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
    expect(document.body.innerHTML).not.toContain("post-images/i1");
    expect(document.body.innerHTML).not.toContain("Secret alt");
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show post by @sam" }));
    expect(document.querySelectorAll("button.pf-post-images__cell").length).toBe(2);
  });

  it("signed out: never collapsed", async () => {
    const { client } = blockClient(null, [samRef.id]);
    await renderWith(client, <PostCard post={post("p1", { author: samRef, body: "Sam says hi" })} />);
    expect(screen.getByText("Sam says hi")).toBeTruthy();
  });
});
