// UI-POLISH-2 section 10.5: Settings "Muted" target, loading status lines, one Upload button, decorative spinners.
// Kept ASCII-only.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Game, NotificationMute, NotificationSettings, UserProfileResponse } from "../api/types";
import { ConfirmDialog, Spinner } from "../components/common";
import { MUTED_LIST_TITLE_ID } from "../components/MutedList";
import { DashboardPage } from "../pages/DashboardPage";
import { FollowListPage } from "../pages/FollowListPage";
import { GamePage } from "../pages/GamePage";
import { SettingsPage } from "../pages/SettingsPage";
import { viewer } from "./creatorFixtures";
import { miaUser } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const never = <T,>() => new Promise<T>(() => {});

describe("SettingsPage: Muted in On this page (UI-POLISH-2 section 5)", () => {
  it("lists Muted after Notifications and jumps to the list heading", async () => {
    const client = makeClient(miaUser);
    vi.spyOn(client, "getNotificationSettings").mockResolvedValue({ comments: true, replies: true, pins: true } as unknown as NotificationSettings);
    const row: NotificationMute = {
      target: "game",
      game: { id: "g1", title: "Space Dodge", thumbnailUrl: null },
      threadId: null,
      post: null,
      excerpt: null,
      path: "/games/g1",
      createdAt: "2026-12-10T10:00:00.000Z",
    };
    vi.spyOn(client, "listNotificationMutes").mockResolvedValue({ items: [row], total: 1 });
    await renderWith(client, <SettingsPage />, "/settings", miaUser);
    await act(async () => {});
    const nav = within(screen.getByRole("navigation", { name: "On this page" }));
    const muted = await nav.findByRole("link", { name: "Muted" });
    const labels = nav.getAllByRole("link").map((a) => a.textContent);
    expect(labels.indexOf("Muted")).toBe(labels.indexOf("Notifications") + 1);
    expect(muted.getAttribute("href")).toBe(`#${MUTED_LIST_TITLE_ID}`);
    fireEvent.click(muted);
    expect(document.activeElement).toBe(document.getElementById("pf-muted-list-title"));
    expect(document.activeElement!.textContent).toContain("Muted");
  });

  it("Upload avatar sits in a right-aligned actions row", async () => {
    const client = makeClient(miaUser);
    await renderWith(client, <SettingsPage />, "/settings", miaUser);
    const upload = screen.getByRole("button", { name: "Upload avatar" });
    expect(upload.parentElement!.className).toBe("pf-form__actions");
  });
});

describe("FollowListPage loading status (UI-POLISH-2 section 6.1)", () => {
  for (const mode of ["followers", "following"] as const) {
    it(`${mode}: a status line while the skeleton shows`, async () => {
      const client = makeClient(null);
      vi.spyOn(client, "getUser").mockResolvedValue({ user: { ...viewer, username: "mia", displayName: "Mia" } } as unknown as UserProfileResponse);
      vi.spyOn(client, mode === "followers" ? "listFollowers" : "listFollowing").mockImplementation(never);
      await renderWith(
        client,
        <Routes>
          <Route path="/u/:username/followers" element={<FollowListPage mode="followers" />} />
          <Route path="/u/:username/following" element={<FollowListPage mode="following" />} />
        </Routes>,
        `/u/mia/${mode}`,
      );
      const status = screen.getByRole("status");
      expect(status.textContent).toBe(mode === "followers" ? "Loading followers" : "Loading following");
      expect(status.className).toBe("pf-sr-only");
    });
  }
});

describe("GamePage loading status (UI-POLISH-2 section 6.3)", () => {
  it("announces Loading game while the skeleton shows", async () => {
    const client = makeClient(null);
    vi.spyOn(client, "getGame").mockImplementation(never<Game>);
    await renderWith(client, <Routes><Route path="/games/:id" element={<GamePage />} /></Routes>, "/games/g1");
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("Loading game");
    expect(status.className).toBe("pf-sr-only");
  });
});

describe("DashboardPage: one Upload button (UI-POLISH-2 section 6.4)", () => {
  it("with no games, only the empty state's Upload a game shows", async () => {
    const client = makeClient(viewer);
    vi.spyOn(client, "listGames").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 50 });
    await renderWith(client, <DashboardPage />, "/dashboard", viewer);
    await screen.findByText("You haven't uploaded any games yet");
    expect(screen.getAllByRole("link", { name: "Upload a game" })).toHaveLength(1);
    expect(screen.queryByRole("link", { name: "+ Upload a game" })).toBeNull();
  });

  it("while loading, the header keeps + Upload a game", async () => {
    const client = makeClient(viewer);
    vi.spyOn(client, "listGames").mockImplementation(never);
    await renderWith(client, <DashboardPage />, "/dashboard", viewer);
    expect(screen.getByRole("link", { name: "+ Upload a game" })).toBeTruthy();
  });
});

describe("Spinner decorative (UI-POLISH-2 section 9.1)", () => {
  it("renders no status and is aria-hidden", () => {
    const { container } = render(<Spinner size={14} decorative />);
    const s = container.querySelector(".pf-spinner")!;
    expect(s.getAttribute("aria-hidden")).toBe("true");
    expect(s.hasAttribute("role")).toBe(false);
    expect(s.hasAttribute("aria-label")).toBe(false);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("the standalone spinner is still a named status", () => {
    render(<Spinner label="Loading games" />);
    expect(screen.getByRole("status", { name: "Loading games" })).toBeTruthy();
  });

  it("a busy ConfirmDialog's confirm button is named exactly by its confirmLabel", async () => {
    render(
      <ConfirmDialog open title="Delete game?" confirmLabel="Delete" danger busy onConfirm={() => {}} onCancel={() => {}} />,
    );
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    const confirm = screen.getByRole("button", { name: "Delete" });
    expect(confirm.getAttribute("aria-busy")).toBe("true");
    expect(within(confirm).queryByRole("status")).toBeNull();
  });
});
