// F062 (spec F058 Part B, section 0.7): notification ids are opaque 24-hex strings. No behaviour change; these are
// regression tests with the new format. Kept ASCII-only.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import type { Notification } from "../api/types";
import { NotificationBell } from "../components/NotificationBell";
import { NotificationItem } from "../components/NotificationItem";
import { isKnownNotification, mergeNotifications } from "../notifications";
import { WebGameProviders } from "../WebGameApp";
import { me, noah, notif } from "./notifFixtures";

const HEX = "3f9a0c1e5b7d24680ace1357";
const HEX2 = "0a1b2c3d4e5f60718293a4b5";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("F062 notification ids: pure helpers", () => {
  it("mergeNotifications dedupes 24-hex ids; the newer updatedAt wins at the existing position", () => {
    const a = notif({ id: HEX, excerpt: "old", updatedAt: "2026-12-20T10:00:00.000Z" });
    const b = notif({ id: HEX2, updatedAt: "2026-12-20T09:00:00.000Z" });
    const a2 = notif({ id: HEX, excerpt: "new", updatedAt: "2026-12-20T11:00:00.000Z" });
    const merged = mergeNotifications([a, b], [a2, notif({ id: HEX2, excerpt: "older", updatedAt: "2026-12-20T08:00:00.000Z" })]);
    expect(merged.map((n) => n.id)).toEqual([HEX, HEX2]);
    expect(merged[0].excerpt).toBe("new");
    expect(merged[1]).toBe(b);
  });

  it("isKnownNotification accepts a hex id and a decimal id (older servers)", () => {
    expect(isKnownNotification(notif({ id: HEX }))).toBe(true);
    expect(isKnownNotification(notif({ id: "42" }))).toBe(true);
  });

  it("the client sends the ids and the cursor back verbatim", async () => {
    const calls: { url: string; body: unknown }[] = [];
    const fetchMock = async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), body: init?.body ?? null });
      const out = String(url).includes("/read") ? { unread: 0 } : { items: [], nextCursor: null, unread: 0 };
      return new Response(JSON.stringify(out), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const client = new ApiClient({ baseUrl: "http://api.test", fetch: fetchMock as unknown as typeof fetch });
    await client.markNotificationsRead({ ids: [HEX], upTo: "2026-12-20T11:00:00.000Z" });
    expect(calls[0].url).toBe("http://api.test/api/notifications/read");
    expect(calls[0].body).toBe(`{"ids":["${HEX}"],"upTo":"2026-12-20T11:00:00.000Z"}`);
    await client.listNotifications({ cursor: "MjAyNi0xMi0yMFQxMTowMDowMC4wMDBafDNmOWEw", limit: 20 });
    expect(calls[1].url).toBe("http://api.test/api/notifications?cursor=MjAyNi0xMi0yMFQxMTowMDowMC4wMDBafDNmOWEw&limit=20");
  });
});

describe("F062 notification ids: the bell and the item", () => {
  it("the bell's markRead sends exactly { ids: [hexId], upTo }", async () => {
    localStorage.setItem("webgame.token", "tok");
    const client = new ApiClient({ baseUrl: "http://api.test" });
    vi.spyOn(client, "me").mockResolvedValue(me);
    vi.spyOn(client, "listMyFavorites").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 100 });
    vi.spyOn(client, "unreadNotificationCount").mockResolvedValue({ unread: 1, latestAt: "2026-12-20T11:00:00.000Z", pollAfterSecs: 60 });
    const item = notif({ id: HEX, kind: "reply", actors: [noah], ownsThread: true, excerpt: "Press Esc twice", updatedAt: "2026-12-20T11:00:00.000Z", path: "/games/g1?comment=c7" });
    vi.spyOn(client, "listNotifications").mockResolvedValue({ items: [item], nextCursor: null, unread: 1 });
    const mark = vi.spyOn(client, "markNotificationsRead").mockResolvedValue({ unread: 0 });
    render(
      <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
        <MemoryRouter initialEntries={["/"]}>
          <NotificationBell />
        </MemoryRouter>
      </WebGameProviders>,
    );
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: /^Notifications/ }));
    const panel = await waitFor(() => {
      const el = document.getElementById("pf-notif-panel");
      if (!el) throw new Error("panel not open");
      return el;
    });
    // The panel opens before its list loads: wait for the item.
    await waitFor(() => expect(panel.querySelector(`li.pf-notif[data-notif-id="${HEX}"]`)).not.toBeNull());
    fireEvent.click(await within(panel).findByRole("link", { name: /replied to your comment/ }));
    // The click handler can finish after a microtask under load: wait for the call.
    await waitFor(() => expect(mark).toHaveBeenCalledTimes(1));
    expect(mark.mock.calls[0][0]).toEqual({ ids: [HEX], upTo: "2026-12-20T11:00:00.000Z" });
  });

  it("NotificationItem renders data-notif-id and pf-notif-text-{hexId}; aria-describedby resolves", () => {
    const item: Notification = notif({
      id: HEX,
      kind: "postReply",
      ownsThread: true,
      game: null,
      commentId: null,
      threadId: null,
      collection: null,
      screenshot: null,
      postId: "p1",
      excerpt: "Nice",
      path: "/p/p1?reply=r1",
    });
    const client = new ApiClient({ baseUrl: "http://api.test" });
    render(
      <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
        <MemoryRouter>
          <ul>
            <NotificationItem item={item} variant="page" showMute onMute={vi.fn()} />
          </ul>
        </MemoryRouter>
      </WebGameProviders>,
    );
    const li = document.querySelector<HTMLElement>(`li.pf-notif[data-notif-id="${HEX}"]`)!;
    expect(li).not.toBeNull();
    const mute = screen.getByRole("button", { name: "Mute this post" });
    expect(mute.getAttribute("aria-describedby")).toBe(`pf-notif-text-${HEX}`);
    const desc = document.getElementById(`pf-notif-text-${HEX}`)!;
    expect(desc).not.toBeNull();
    expect(li.contains(desc)).toBe(true);
    expect(desc.textContent).toContain("replied to your post");
  });
});
