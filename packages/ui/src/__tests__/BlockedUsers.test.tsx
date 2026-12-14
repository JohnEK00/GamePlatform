// F042 section 0.14: Settings -> Blocked users. ASCII only.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { BlockedUser, Page } from "../api/types";
import { BlockedUsers } from "../components/BlockedUsers";
import { SettingsPage } from "../pages/SettingsPage";
import { formatDate } from "../util";
import { miaUser } from "./postFixtures";
import { renderWith } from "./postRender";
import { blockClient, blockedUser } from "./blockFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const pageOf = (all: BlockedUser[], page: number, perPage = 20): Page<BlockedUser> => ({
  items: all.slice((page - 1) * perPage, page * perPage),
  total: all.length,
  page,
  perPage,
});

async function setup(list: (q: { page?: number; perPage?: number }) => Promise<Page<BlockedUser>>) {
  const b = blockClient(miaUser);
  const listSpy = vi.spyOn(b.client, "listBlockedUsers").mockImplementation(async (q = {}) => list(q));
  const utils = await renderWith(b.client, <BlockedUsers />, "/settings", miaUser);
  return { ...b, listSpy, ...utils };
}

const heading = () => screen.getByRole("heading", { level: 2, name: "Blocked users" });
const rows = () => Array.from(document.querySelectorAll<HTMLElement>("li.pf-blocked-list__row"));
const unblockBtns = () => Array.from(document.querySelectorAll<HTMLButtonElement>("button.pf-blocked-list__unblock"));

describe("BlockedUsers (F042)", () => {
  it("section, intro, rows with dates and aria-labels; no Pagination or count at 3", async () => {
    const all = [1, 2, 3].map((i) => blockedUser(i));
    const { listSpy } = await setup(async (q) => pageOf(all, q.page ?? 1));
    expect(listSpy).toHaveBeenCalledWith({ page: 1, perPage: 20 }, expect.anything());
    const section = document.querySelector<HTMLElement>("section.pf-panel#pf-blocked-users")!;
    expect(section.getAttribute("aria-labelledby")).toBe(heading().id);
    expect(heading().getAttribute("tabindex")).toBe("-1");
    expect(
      within(section).getByText(
        "People you block can't follow you or reply to, heart or comment on your posts, comments and games, and you won't see their posts, replies or comments. They aren't notified.",
      ),
    ).toBeTruthy();
    expect(rows()).toHaveLength(3);
    const r = rows()[0];
    expect(within(r).getByRole("link", { name: "User 1" }).getAttribute("href")).toBe("/u/user1");
    expect(r.textContent).toContain("@user1");
    const time = r.querySelector("time")!;
    expect(time.getAttribute("dateTime")).toBe("2026-12-01T10:00:00.000Z");
    expect(r.querySelector(".pf-blocked-list__date")!.textContent).toBe(`Blocked ${formatDate("2026-12-01T10:00:00.000Z")}`);
    expect(unblockBtns().map((b) => b.getAttribute("aria-label"))).toEqual(["Unblock @user1", "Unblock @user2", "Unblock @user3"]);
    expect(unblockBtns()[0].textContent).toBe("Unblock");
    expect(screen.queryByRole("navigation", { name: "Pagination" })).toBeNull();
    expect(document.querySelector(".pf-blocked-users__count")).toBeNull();
  });

  it("Pagination above 20; changing page focuses the heading; the count line from 900", async () => {
    const all = Array.from({ length: 900 }, (_, i) => blockedUser(i + 1));
    const { listSpy } = await setup(async (q) => pageOf(all, q.page ?? 1));
    expect(document.querySelector(".pf-blocked-users__count")!.textContent).toBe("900 of 1,000");
    const nav = screen.getByRole("navigation", { name: "Pagination" });
    await act(async () => {
      fireEvent.click(within(nav).getByRole("button", { name: "2" }));
    });
    expect(listSpy).toHaveBeenLastCalledWith({ page: 2, perPage: 20 }, expect.anything());
    expect(document.activeElement).toBe(heading());
    expect(unblockBtns()[0].getAttribute("aria-label")).toBe("Unblock @user21");
  });

  it("no count line below 900", async () => {
    const all = Array.from({ length: 899 }, (_, i) => blockedUser(i + 1));
    await setup(async (q) => pageOf(all, q.page ?? 1));
    expect(document.querySelector(".pf-blocked-users__count")).toBeNull();
  });

  it("loading, empty, error with Retry, and 404 renders nothing", async () => {
    let resolve!: (p: Page<BlockedUser>) => void;
    const r1 = await setup(() => new Promise((r) => (resolve = r)));
    expect(screen.getByRole("status", { name: "Loading blocked users" })).toBeTruthy();
    await act(async () => resolve(pageOf([], 1)));
    expect(screen.getByText("You haven't blocked anyone.")).toBeTruthy();
    r1.unmount();

    let fail = true;
    const r2 = await setup(async (q) => (fail ? Promise.reject(new ApiError("internal", "Boom", 500)) : pageOf([blockedUser(1)], q.page ?? 1)));
    expect(screen.getByText("Couldn't load blocked users.")).toBeTruthy();
    fail = false;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    });
    expect(rows()).toHaveLength(1);
    r2.unmount();

    await setup(async () => Promise.reject(new ApiError("not_found", "Not found", 404)));
    expect(document.querySelector("#pf-blocked-users")).toBeNull();
  });

  it("Unblock removes the row, toasts, moves focus to the next row, else the previous, else the heading", async () => {
    const all = [1, 2, 3].map((i) => blockedUser(i));
    const { unblock } = await setup(async (q) => pageOf(all, q.page ?? 1));
    // Middle row: focus goes to the next one.
    unblockBtns()[1].focus();
    await act(async () => {
      fireEvent.click(unblockBtns()[1]);
    });
    expect(unblock).toHaveBeenCalledWith("user2");
    expect(await screen.findByText("Unblocked @user2.")).toBeTruthy();
    expect(unblockBtns().map((b) => b.getAttribute("aria-label"))).toEqual(["Unblock @user1", "Unblock @user3"]);
    expect(document.activeElement).toBe(unblockBtns()[1]);
    // Last row: the previous one.
    await act(async () => {
      fireEvent.click(unblockBtns()[1]);
    });
    expect(document.activeElement).toBe(unblockBtns()[0]);
    // The only row: the heading, then the empty text.
    await act(async () => {
      fireEvent.click(unblockBtns()[0]);
    });
    expect(document.activeElement).toBe(heading());
    expect(screen.getByText("You haven't blocked anyone.")).toBeTruthy();
  });

  it("emptying a page above 1 loads the previous page", async () => {
    let all = Array.from({ length: 21 }, (_, i) => blockedUser(i + 1));
    const { listSpy, unblock } = await setup(async (q) => pageOf(all, q.page ?? 1));
    unblock.mockImplementation(async (u: string) => {
      all = all.filter((b) => b.user.username !== u);
      return { blocked: false };
    });
    await act(async () => {
      fireEvent.click(within(screen.getByRole("navigation", { name: "Pagination" })).getByRole("button", { name: "2" }));
    });
    expect(rows()).toHaveLength(1);
    unblockBtns()[0].focus();
    await act(async () => {
      fireEvent.click(unblockBtns()[0]);
    });
    await waitFor(() => expect(rows()).toHaveLength(20));
    expect(listSpy).toHaveBeenLastCalledWith({ page: 1, perPage: 20 }, expect.anything());
    expect(document.activeElement).toBe(unblockBtns()[19]);
  });

  it("Settings places it after the Notifications section", async () => {
    const b = blockClient(miaUser);
    vi.spyOn(b.client, "listBlockedUsers").mockResolvedValue(pageOf([blockedUser(1)], 1));
    vi.spyOn(b.client, "getNotificationSettings").mockResolvedValue({
      comment: true,
      reply: true,
      heart: true,
      follow: true,
      gamePublished: true,
    } as unknown as Awaited<ReturnType<typeof b.client.getNotificationSettings>>);
    await renderWith(b.client, <SettingsPage />, "/settings", miaUser);
    const blocked = await waitFor(() => {
      const el = document.getElementById("pf-blocked-users");
      expect(el).not.toBeNull();
      return el!;
    });
    const notif = await waitFor(() => {
      const el = document.getElementById("notifications");
      expect(el).not.toBeNull();
      return el!;
    });
    expect(notif.compareDocumentPosition(blocked) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const panels = Array.from(document.querySelectorAll("section.pf-panel"));
    const sessionIdx = panels.findIndex((p) => p.querySelector("h2")?.textContent === "Session");
    expect(panels.indexOf(blocked)).toBeLessThan(sessionIdx);
  });

  it("an Unblock error toasts and keeps the row", async () => {
    const { unblock } = await setup(async (q) => pageOf([blockedUser(1)], q.page ?? 1));
    unblock.mockRejectedValueOnce(new ApiError("internal", "Boom", 500));
    await act(async () => {
      fireEvent.click(unblockBtns()[0]);
    });
    expect(await screen.findByText("Couldn't unblock")).toBeTruthy();
    expect(rows()).toHaveLength(1);
  });
});
