// F051 section 0.7: `Share as a post` in the screenshot lightbox (the author only). Kept ASCII-only.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Screenshot, User } from "../api/types";
import { ScreenshotLightbox } from "../components/ScreenshotLightbox";
import { leoUser, miaRef, miaUser } from "./postFixtures";
import { currentLocation, makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
});

const shot: Screenshot = {
  id: "s1",
  gameId: "g1",
  author: miaRef,
  caption: "Boss down",
  imageUrl: "/media/screenshots/s1.png",
  thumbUrl: "/media/screenshots/s1_t.jpg",
  width: 1280,
  height: 720,
  gameVersion: 1,
  createdAt: "2026-12-20T10:00:00Z",
  canDelete: false,
};

async function setup(me: User | null, showGameLink = true) {
  const client = makeClient(me);
  await renderWith(
    client,
    <Routes>
      <Route
        path="/games/g1"
        element={
          <ScreenshotLightbox
            items={[shot]}
            index={0}
            onIndex={() => {}}
            onClose={() => {}}
            onDeleted={() => {}}
            returnFocus={() => null}
            gameTitle={() => "Kiln Clash"}
            showGameLink={showGameLink}
          />
        }
      />
      <Route path="/u/:username/posts" element={<p>posts page</p>} />
    </Routes>,
    "/games/g1",
    me,
  );
  return { dialog: () => screen.getByRole("dialog") };
}

describe("ScreenshotLightbox F051: Share as a post", () => {
  it("the author sees it, after View on game page and before Open image; it opens your Posts section", async () => {
    const { dialog } = await setup(miaUser);
    const link = within(dialog()).getByRole("link", { name: "Share as a post" });
    expect(link.className).toBe("pf-btn pf-btn--sm");
    expect(link.getAttribute("href")).toBe("/u/mia/posts?screenshot=s1");
    const names = Array.from(dialog().querySelectorAll(".pf-shot-dialog__actions a")).map((a) => a.textContent);
    expect(names).toEqual(["View on game page", "Share as a post", "Open image"]);
    await act(async () => {
      fireEvent.click(link);
    });
    expect(currentLocation()).toBe("/u/mia/posts?screenshot=s1");
    expect(screen.getByText("posts page")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("without the game link it still comes before Open image", async () => {
    const { dialog } = await setup(miaUser, false);
    const names = Array.from(dialog().querySelectorAll(".pf-shot-dialog__actions a")).map((a) => a.textContent);
    expect(names).toEqual(["Share as a post", "Open image"]);
  });

  it("absent for another user", async () => {
    const { dialog } = await setup(leoUser);
    expect(within(dialog()).queryByRole("link", { name: "Share as a post" })).toBeNull();
  });

  it("absent when signed out", async () => {
    const { dialog } = await setup(null);
    expect(within(dialog()).queryByRole("link", { name: "Share as a post" })).toBeNull();
  });
});
