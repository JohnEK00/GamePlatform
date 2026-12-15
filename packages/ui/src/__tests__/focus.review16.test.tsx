// Review 16, L2: after Load more / Show more, focus is chosen by grid cell or list item, so collapsed (blocked-author)
// items don't shift it. The two gallery cases are the review's scratch repro (r16/ui/gallery.test.tsx). ASCII only.
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Page, Post, Screenshot, UserRef } from "../api/types";
import { AttachedPosts } from "../components/AttachedPosts";
import { cellFocusTarget, cellFocusTargets } from "../components/common";
import { ScreenshotGallery } from "../components/ScreenshotGallery";
import { blockClient, samRef } from "./blockFixtures";
import { gameAttachment, miaRef, miaUser, post } from "./postFixtures";
import { renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const leo: UserRef = { id: "u8", username: "leo", displayName: "Leo", avatarUrl: null };

const shot = (i: number, author: UserRef): Screenshot => ({
  id: "s" + i,
  gameId: "g1",
  author,
  caption: "Caption " + i,
  imageUrl: "/x.png",
  thumbUrl: "/x_t.jpg",
  width: 1,
  height: 1,
  gameVersion: 1,
  createdAt: "2026-11-14T15:30:12Z",
  canDelete: false,
});

async function gallery(page1: Screenshot[], page2: Screenshot[]) {
  const { client } = blockClient(miaUser, [samRef.id]);
  const total = page1.length + page2.length;
  vi.spyOn(client, "listScreenshots").mockImplementation(async (_g, o) =>
    o?.page === 2 ? { items: page2, total, page: 2, perPage: 12 } : { items: page1, total, page: 1, perPage: 12 },
  );
  await renderWith(client, <ScreenshotGallery game={{ id: "g1", title: "Space Dodge", isOwner: false }} />, "/games/g1", miaUser);
  await waitFor(() => expect(document.querySelectorAll(".pf-shots__grid > li")).toHaveLength(page1.length));
  const more = screen.getByRole("button", { name: /load more/i });
  more.focus();
  await act(async () => {
    fireEvent.click(more);
  });
  await waitFor(() => expect(document.querySelectorAll(".pf-shots__grid > li")).toHaveLength(total));
}

describe("ScreenshotGallery: focus after Load more by grid cell (review 16, L2)", () => {
  it("collapsed tiles above the new page don't shift focus: the first new tile gets it", async () => {
    await gallery(
      Array.from({ length: 12 }, (_, k) => shot(k + 1, k === 1 || k === 2 ? samRef : miaRef)),
      [shot(13, leo), shot(14, leo)],
    );
    expect(document.querySelectorAll(".pf-blocked-item")).toHaveLength(2);
    expect((document.activeElement as HTMLElement).getAttribute("aria-label")).toBe("Screenshot: Caption 13");
  });

  it("when the first new tile is collapsed, its Show screenshot button gets focus (not an old tile)", async () => {
    await gallery(
      Array.from({ length: 12 }, (_, k) => shot(k + 1, miaRef)),
      [shot(13, samRef), shot(14, samRef)],
    );
    const cells = document.querySelectorAll(".pf-shots__grid > li");
    expect(document.activeElement).toBe(cells[12].querySelector(".pf-blocked-item button"));
    expect((document.activeElement as HTMLElement).getAttribute("aria-label")).toBe("Show screenshot by @sam");
  });
});

describe("AttachedPosts: focus after Show more by list item (review 16, L2)", () => {
  const p = (i: number, author: UserRef) => post("p" + i, { author, attachment: gameAttachment() });
  const pageOf = (items: Post[], total: number, page = 1): Page<Post> => ({ items, total, page, perPage: 5 });

  async function setup(page1: Post[], page2: Post[]) {
    const { client } = blockClient(miaUser, [samRef.id]);
    const total = page1.length + page2.length;
    vi.spyOn(client, "listGamePosts").mockImplementation((async (_id: string, q: { page?: number }) =>
      q.page === 2 ? pageOf(page2, total, 2) : pageOf(page1, total)) as never);
    await renderWith(client, <AttachedPosts target={{ type: "game", id: "g1" }} ownerId={miaRef.id} />, "/games/g1", miaUser);
    await waitFor(() => expect(document.querySelectorAll(".pf-posts > *")).toHaveLength(page1.length));
    const more = document.querySelector<HTMLButtonElement>("section.pf-attached-posts .pf-posts__more button")!;
    more.focus();
    await act(async () => {
      fireEvent.click(more);
    });
    await waitFor(() => expect(document.querySelectorAll(".pf-posts > *")).toHaveLength(total));
  }

  it("collapsed posts above the new ones don't shift focus: the first new card gets it", async () => {
    await setup([p(1, miaRef), p(2, samRef), p(3, samRef), p(4, miaRef), p(5, miaRef)], [p(6, leo), p(7, leo)]);
    expect(document.querySelectorAll(".pf-posts > .pf-blocked-item[data-kind='post']")).toHaveLength(2);
    expect((document.activeElement as HTMLElement).getAttribute("data-post-id")).toBe("p6");
  });

  it("when the first new post is collapsed, its Show button gets focus", async () => {
    await setup([1, 2, 3, 4, 5].map((i) => p(i, miaRef)), [p(6, samRef), p(7, samRef)]);
    const items = document.querySelectorAll(".pf-posts > *");
    expect(document.activeElement).toBe(items[5].querySelector("button"));
    expect((document.activeElement as HTMLElement).getAttribute("aria-label")).toBe("Show post by @sam");
  });
});

describe("cellFocusTargets / cellFocusTarget", () => {
  it("one target per cell: the item, else the placeholder's button, else null; the lookup clamps and falls back", () => {
    const ul = document.createElement("ul");
    ul.innerHTML =
      '<li><button class="tile">a</button></li>' +
      '<li><div class="pf-blocked-item"><p>Hidden</p><button>Show</button></div></li>' +
      "<li><span>nothing</span></li>";
    const t = cellFocusTargets(ul, ".tile");
    expect(t).toHaveLength(3);
    expect(t[0]!.textContent).toBe("a");
    expect(t[1]!.textContent).toBe("Show");
    expect(t[2]).toBeNull();
    expect(cellFocusTarget(t, 9)).toBe(t[1]);
    expect(cellFocusTarget(t, 1)).toBe(t[1]);
    expect(cellFocusTarget([], 0)).toBeNull();
    expect(cellFocusTargets(null, ".tile")).toEqual([]);
  });
});
