// F040 section 0.9: post rows in Settings -> Notifications -> Muted, and the changed texts. ASCII only.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../api/client";
import type { NotificationMute, NotificationMuteList } from "../api/types";
import { MutedList } from "../components/MutedList";
import { WebGameProviders } from "../WebGameApp";
import { me } from "./notifFixtures";

const LQ = String.fromCodePoint(0x201c);
const RQ = String.fromCodePoint(0x201d);

const kai = { id: "u10", username: "kai", displayName: "Kai", avatarUrl: null };

const postMute = (id: string, excerpt: string | null, createdAt = "2026-12-20T10:00:00.000Z"): NotificationMute => ({
  target: "post",
  game: null,
  threadId: null,
  post: { id, author: kai },
  excerpt,
  path: `/p/${id}`,
  createdAt,
});
const gameMute = (id: string, title: string): NotificationMute => ({
  target: "game",
  game: { id, title, thumbnailUrl: null },
  threadId: null,
  post: null,
  excerpt: null,
  path: `/games/${id}`,
  createdAt: "2026-12-10T10:00:00.000Z",
});
const threadMute = (gameId: string, title: string, threadId: string, excerpt: string): NotificationMute => ({
  target: "thread",
  game: { id: gameId, title, thumbnailUrl: null },
  threadId,
  post: null,
  excerpt,
  path: `/games/${gameId}?comment=${threadId}`,
  createdAt: "2026-12-12T10:00:00.000Z",
});

async function setup(list: () => Promise<NotificationMuteList>) {
  localStorage.setItem("webgame.token", "tok");
  const client = new ApiClient({ baseUrl: "http://api.test" });
  vi.spyOn(client, "me").mockResolvedValue(me);
  vi.spyOn(client, "listMyFavorites").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 100 });
  vi.spyOn(client, "unreadNotificationCount").mockResolvedValue({ unread: 0, latestAt: null, pollAfterSecs: 60 });
  vi.spyOn(client, "listNotificationMutes").mockImplementation(list);
  const unmutePost = vi.spyOn(client, "unmutePost").mockResolvedValue({ muted: false, unread: 0 });
  const unmuteGame = vi.spyOn(client, "unmuteGame").mockResolvedValue({ muted: false, unread: 0 });
  render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
      <MemoryRouter>
        <MutedList />
      </MemoryRouter>
    </WebGameProviders>,
  );
  await act(async () => {});
  return { unmutePost, unmuteGame };
}

const section = () => screen.getByRole("region", { name: "Muted" });

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("MutedList F040", () => {
  it("post rows: link, excerpt in curly quotes, date and an Unmute labelled with the author", async () => {
    await setup(async () => ({ items: [postMute("p1", "Dev log 4 is out"), postMute("p2", null, "2026-12-19T10:00:00.000Z")], total: 2 }));
    const rows = await waitFor(() => {
      const r = within(section()).getAllByRole("listitem");
      expect(r).toHaveLength(2);
      return r;
    });
    const link = within(rows[0]).getByRole("link", { name: "Post by Kai" });
    expect(link.getAttribute("href")).toBe("/p/p1");
    expect(link.className).toBe("pf-muted-list__post");
    expect(within(rows[0]).getByText(`${LQ}Dev log 4 is out${RQ}`).className).toContain("pf-muted");
    expect(rows[0].querySelector("time")!.getAttribute("dateTime")).toBe("2026-12-20T10:00:00.000Z");
    expect(rows[0].textContent).toContain("Muted ");
    // The avatar is decorative.
    expect(rows[0].querySelector(".pf-muted-list__thumb")!.getAttribute("aria-hidden")).toBe("true");
    const unmute = within(rows[0]).getByRole("button", { name: "Unmute post by Kai" });
    expect(unmute.textContent).toBe("Unmute");
    expect(unmute.className).toContain("pf-btn--ghost");
    // No excerpt line when the excerpt is null (an image-only post).
    expect(rows[1].querySelector(".pf-muted-list__excerpt")).toBeNull();
    expect(within(rows[1]).getByRole("link", { name: "Post by Kai" }).getAttribute("href")).toBe("/p/p2");
  });

  it("Unmute removes the row, toasts Post unmuted. and moves focus to the next Unmute", async () => {
    const { unmutePost } = await setup(async () => ({ items: [postMute("p1", "One"), gameMute("g1", "Space Dodge")], total: 2 }));
    const b = await screen.findByRole("button", { name: "Unmute post by Kai" });
    b.focus();
    fireEvent.click(b);
    expect(unmutePost).toHaveBeenCalledWith("p1");
    expect(await screen.findByText("Post unmuted.")).toBeTruthy();
    await waitFor(() => expect(within(section()).getAllByRole("listitem")).toHaveLength(1));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Unmute Space Dodge" }));
  });

  it("game and thread rows are unchanged next to post rows; rows with an unknown target are dropped", async () => {
    await setup(async () => ({
      items: [
        postMute("p1", "One"),
        threadMute("g2", "Pixel Peaks", "c9", "Is there a level skip?"),
        gameMute("g1", "Space Dodge"),
        { ...gameMute("g3", "Nope"), target: "user" as never },
        { ...postMute("p3", "x"), post: null },
      ],
      total: 5,
    }));
    const rows = await waitFor(() => {
      const r = within(section()).getAllByRole("listitem");
      expect(r).toHaveLength(3);
      return r;
    });
    expect(within(rows[1]).getByRole("link", { name: "Pixel Peaks" }).getAttribute("href")).toBe("/games/g2");
    expect(within(rows[1]).getByRole("link", { name: `Thread: ${LQ}Is there a level skip?${RQ}` }).getAttribute("href")).toBe("/games/g2?comment=c9");
    expect(within(rows[1]).getByRole("button", { name: "Unmute thread on Pixel Peaks" })).toBeTruthy();
    expect(within(rows[2]).getByRole("button", { name: "Unmute Space Dodge" })).toBeTruthy();
  });

  it("the changed empty text", async () => {
    await setup(async () => ({ items: [], total: 0 }));
    expect(await screen.findByText("You haven't muted any games, threads or posts.")).toBeTruthy();
  });

  it("the changed loading and error texts", async () => {
    let fail!: (e: unknown) => void;
    await setup(() => new Promise((_, rej) => (fail = rej)));
    expect(screen.getByRole("status", { name: "Loading muted games, threads and posts" })).toBeTruthy();
    await act(async () => fail(new ApiError("internal", "Boom", 500)));
    expect(await screen.findByText("Couldn't load muted games, threads and posts.")).toBeTruthy();
  });

  it("the count line counts post rows", async () => {
    const items = Array.from({ length: 400 }, (_, i) => postMute(`p${i}`, null));
    await setup(async () => ({ items, total: 400 }));
    expect(await screen.findByText("400 of 500")).toBeTruthy();
  });
});
