// F054 section 0.9: the tag page's section order is grid, Posts, Collections. Kept ASCII-only.
import { act, screen } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CollectionSummary, GameSummary, Page } from "../api/types";
import { TagPage } from "../pages/TagPage";
import { game, summary } from "./collectionFixtures";
import { post } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  document.title = "";
});

async function setup(url: string) {
  const client = makeClient(null);
  const games: Page<GameSummary> = { items: [game("g1", "Game 1"), game("g2", "Game 2")], total: 2, page: 1, perPage: 24 };
  vi.spyOn(client, "listGames").mockResolvedValue(games);
  const cols: Page<CollectionSummary> = { items: [summary("c1", "Cozy games")], total: 1, page: 1, perPage: 6 };
  vi.spyOn(client, "listTagCollections").mockResolvedValue(cols);
  const listTagPosts = vi.spyOn(client, "listTagPosts").mockResolvedValue({ items: [post("p1", { body: "New levels! #Puzzle" })], nextCursor: null });
  await renderWith(
    client,
    <Routes>
      <Route path="/tags/:tag" element={<TagPage />} />
    </Routes>,
    url,
  );
  await act(async () => {});
  return { listTagPosts };
}

describe("TagPage F054", () => {
  it("the section order is grid, Posts, Collections", async () => {
    const { listTagPosts } = await setup("/tags/puzzle");
    const postsH2 = await screen.findByRole("heading", { level: 2, name: "Posts with #puzzle" });
    expect(listTagPosts).toHaveBeenCalledWith("puzzle", { limit: 5 });
    const grid = document.querySelector(".pf-tag-page .pf-grid")!;
    const postsSec = postsH2.closest("section")!;
    const colsSec = document.querySelector("section.pf-tag-collections")!;
    expect(grid).not.toBeNull();
    expect(colsSec).not.toBeNull();
    expect(grid.compareDocumentPosition(postsSec) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(postsSec.compareDocumentPosition(colsSec) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The post's own #Puzzle links back to this page.
    expect(postsSec.querySelector("a.pf-hashtag")!.getAttribute("href")).toBe("/tags/puzzle");
  });

  it("a tag that can't be a #tag has no Posts section and no request", async () => {
    const { listTagPosts } = await setup("/tags/tower%20defense");
    await screen.findByRole("heading", { level: 1, name: "#tower defense" });
    expect(listTagPosts).not.toHaveBeenCalled();
    expect(document.querySelector("section.pf-tag-posts")).toBeNull();
  });
});
