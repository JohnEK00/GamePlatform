// F042 section 0.13: screenshot tiles by a blocked user keep their cell with a placeholder. ASCII only.
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Screenshot, UserRef } from "../api/types";
import { ScreenshotGallery } from "../components/ScreenshotGallery";
import { miaRef, miaUser } from "./postFixtures";
import { renderWith } from "./postRender";
import { blockClient, samRef } from "./blockFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

function shot(i: number, author: UserRef): Screenshot {
  return {
    id: `s${i}`,
    gameId: "g1",
    author,
    caption: `Caption ${i}`,
    imageUrl: `/media/screenshots/s${i}.png`,
    thumbUrl: `/media/screenshots/s${i}_t.jpg`,
    width: 1280,
    height: 720,
    gameVersion: 1,
    createdAt: "2026-11-14T15:30:12Z",
    canDelete: false,
  };
}

const leo: UserRef = { id: "u8", username: "leo", displayName: "Leo", avatarUrl: null };

async function gallery(items: Screenshot[]) {
  const { client } = blockClient(miaUser, [samRef.id]);
  vi.spyOn(client, "listScreenshots").mockResolvedValue({ items, total: items.length, page: 1, perPage: 12 });
  await renderWith(client, <ScreenshotGallery game={{ id: "g1", title: "Space Dodge", isOwner: false }} />, "/games/g1", miaUser);
  await waitFor(() => expect(document.querySelectorAll(".pf-shots__grid > li")).toHaveLength(items.length));
}

const openTile = (caption: string) => {
  const tile = screen.getByRole("button", { name: `Screenshot: ${caption}` });
  tile.focus();
  fireEvent.click(tile);
  return tile;
};
const dialog = () => screen.getByRole("dialog");
/** The lightbox's position heading ("Screenshot k of n"). */
const position = () => dialog().querySelector("h2")!.textContent;
const shownCaption = () => dialog().querySelector("figcaption")!.textContent;
const key = (k: string) => fireEvent.keyDown(dialog(), { key: k });

describe("ScreenshotGallery F042: the lightbox skips collapsed screenshots", () => {
  it("arrows skip collapsed items and the position counts only navigable ones", async () => {
    await gallery([shot(1, samRef), shot(2, miaRef), shot(3, samRef), shot(4, leo), shot(5, samRef)]);
    openTile("Caption 2");
    expect(position()).toBe("Screenshot 1 of 2");
    expect(shownCaption()).toBe("Caption 2");
    key("ArrowRight");
    expect(position()).toBe("Screenshot 2 of 2");
    expect(shownCaption()).toBe("Caption 4");
    // At the end: inert (doesn't reach Sam's Caption 5).
    key("ArrowRight");
    expect(shownCaption()).toBe("Caption 4");
    expect(screen.getByRole("button", { name: "Next screenshot" }).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Next screenshot" }));
    expect(shownCaption()).toBe("Caption 4");
    key("ArrowLeft");
    expect(shownCaption()).toBe("Caption 2");
    // At the start: inert (doesn't reach Sam's Caption 1).
    key("ArrowLeft");
    expect(shownCaption()).toBe("Caption 2");
    fireEvent.click(screen.getByRole("button", { name: "Previous screenshot" }));
    expect(shownCaption()).toBe("Caption 2");
    expect(screen.queryByText("Caption 1")).toBeNull();
    expect(screen.queryByText("Caption 3")).toBeNull();
    expect(screen.queryByText("Caption 5")).toBeNull();
  });

  it("with every other item collapsed the arrows are inert", async () => {
    await gallery([shot(1, samRef), shot(2, miaRef), shot(3, samRef)]);
    openTile("Caption 2");
    expect(position()).toBe("Screenshot 1 of 1");
    key("ArrowRight");
    key("ArrowLeft");
    fireEvent.click(screen.getByRole("button", { name: "Next screenshot" }));
    fireEvent.click(screen.getByRole("button", { name: "Previous screenshot" }));
    expect(shownCaption()).toBe("Caption 2");
    expect(position()).toBe("Screenshot 1 of 1");
    expect(screen.getByRole("button", { name: "Next screenshot" }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByRole("button", { name: "Previous screenshot" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("a tile revealed with Show becomes navigable; others stay skipped", async () => {
    await gallery([shot(1, samRef), shot(2, miaRef), shot(3, samRef)]);
    const shows = screen.getAllByRole("button", { name: "Show screenshot by @sam" });
    fireEvent.click(shows[0]);
    openTile("Caption 2");
    expect(position()).toBe("Screenshot 2 of 2");
    key("ArrowLeft");
    expect(shownCaption()).toBe("Caption 1");
    expect(position()).toBe("Screenshot 1 of 2");
    key("ArrowRight");
    key("ArrowRight");
    expect(shownCaption()).toBe("Caption 2");
    expect(screen.queryByText("Caption 3")).toBeNull();
  });

  it("closing returns focus to the opening tile", async () => {
    await gallery([shot(1, samRef), shot(2, miaRef)]);
    const tile = openTile("Caption 2");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(tile);
  });
});

describe("ScreenshotGallery F042", () => {
  it("collapsed tiles keep their grid cell; Show screenshot reveals and focuses the tile", async () => {
    const { client } = blockClient(miaUser, [samRef.id]);
    const items = [shot(1, samRef), shot(2, miaRef), shot(3, { id: "u8", username: "leo", displayName: "Leo", avatarUrl: null })];
    vi.spyOn(client, "listScreenshots").mockResolvedValue({ items, total: 3, page: 1, perPage: 12 });
    await renderWith(client, <ScreenshotGallery game={{ id: "g1", title: "Space Dodge", isOwner: false }} />, "/games/g1", miaUser);
    await waitFor(() => expect(document.querySelectorAll(".pf-shots__grid > li")).toHaveLength(3));
    const cells = Array.from(document.querySelectorAll<HTMLElement>(".pf-shots__grid > li"));
    const ph = cells[0].querySelector<HTMLElement>(".pf-blocked-item")!;
    expect(ph.getAttribute("data-kind")).toBe("screenshot");
    expect(ph.querySelector("p")!.textContent).toBe("Hidden: you blocked @sam.");
    expect(cells[0].querySelector(".pf-shots__item")).toBeNull();
    expect(cells[1].querySelector(".pf-shots__item")).not.toBeNull();
    expect(cells[2].querySelector(".pf-shots__item")).not.toBeNull();
    const show = screen.getByRole("button", { name: "Show screenshot by @sam" });
    expect(show.textContent).toBe("Show screenshot");
    fireEvent.click(show);
    const tile = cells[0].querySelector<HTMLElement>("button.pf-shots__item")!;
    expect(tile.getAttribute("aria-label")).toBe("Screenshot: Caption 1");
    expect(document.activeElement).toBe(tile);
  });
});
