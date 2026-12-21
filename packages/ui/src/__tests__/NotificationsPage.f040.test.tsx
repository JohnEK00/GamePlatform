// F040 sections 0.6 and 0.8: Mute this post on /notifications, and the postReplyHeart item. ASCII only.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import type { Notification, NotificationPage } from "../api/types";
import { useNotifications } from "../context/notifications";
import { NotificationsPage } from "../pages/NotificationsPage";
import { WebGameProviders } from "../WebGameApp";
import { me, notif } from "./notifFixtures";

function Unread() {
  return <output data-testid="unread">{useNotifications().unread}</output>;
}

const page = (items: Notification[], unread = 5): NotificationPage => ({ items, nextCursor: null, unread });
const item = (id: string) => document.querySelector(`.pf-notif-list--page li[data-notif-id="${id}"]`) as HTMLElement;

const replyHeart = notif({
  id: "1",
  kind: "postReplyHeart",
  game: null,
  commentId: null,
  threadId: null,
  postId: "p1",
  excerpt: "Nice idea",
  path: "/p/p1?reply=r1",
});

async function setup(items: Notification[]) {
  localStorage.setItem("webgame.token", "tok");
  const client = new ApiClient({ baseUrl: "http://api.test" });
  vi.spyOn(client, "me").mockResolvedValue(me);
  vi.spyOn(client, "listMyFavorites").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 100 });
  vi.spyOn(client, "unreadNotificationCount").mockResolvedValue({ unread: 5, latestAt: "2026-11-15T11:00:00.000Z", pollAfterSecs: 60 });
  const mutePost = vi.spyOn(client, "mutePost").mockResolvedValue({ muted: true, unread: 2 });
  // After the mute, the refetched first page agrees with the mute's count.
  const list = vi.spyOn(client, "listNotifications").mockImplementation(async () => page(items, mutePost.mock.calls.length ? 2 : 5));
  const unmutePost = vi.spyOn(client, "unmutePost").mockResolvedValue({ muted: false, unread: 2 });
  render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
      <MemoryRouter initialEntries={["/notifications"]}>
        <NotificationsPage />
        <Unread />
      </MemoryRouter>
    </WebGameProviders>,
  );
  await act(async () => {});
  await waitFor(() => expect(item("1")).toBeTruthy());
  return { list, mutePost, unmutePost };
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("NotificationsPage F040", () => {
  it("a postReplyHeart item: summary, the heart glyph, the reply link and Mute this post", async () => {
    await setup([replyHeart]);
    expect(item("1").querySelector(".pf-notif__text")!.textContent).toBe("Unread: Mia hearted your reply");
    expect(item("1").querySelector("a")!.getAttribute("href")).toBe("/p/p1?reply=r1");
    expect(item("1").querySelector(".pf-notif__kind--post-heart")!.getAttribute("aria-hidden")).toBe("true");
    const mute = within(item("1")).getByRole("button", { name: "Mute this post" });
    expect(mute.closest("a")).toBeNull();
  });

  it("Mute this post: mutes the post, adopts unread, toasts with Undo, refetches; Undo unmutes", async () => {
    const { list, mutePost, unmutePost } = await setup([replyHeart]);
    const calls = list.mock.calls.length;
    await act(async () => {
      fireEvent.click(within(item("1")).getByRole("button", { name: "Mute this post" }));
    });
    expect(mutePost).toHaveBeenCalledWith("p1");
    expect(await screen.findByText("Post muted. Replies, hearts and mentions in it won't notify you.")).toBeTruthy();
    expect(screen.getByTestId("unread").textContent).toBe("2");
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(calls));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    expect(unmutePost).toHaveBeenCalledWith("p1");
    expect(await screen.findByText("Post unmuted.")).toBeTruthy();
  });
});
