// Review 16, L3: Settings -> Blocked users refills the current page after an Unblock. ASCII only.
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { BlockedUser, Page } from "../api/types";
import { BlockedUsers } from "../components/BlockedUsers";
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

/** A server with `n` blocks whose unblock really removes the row. */
async function setup(n: number) {
  const b = blockClient(miaUser);
  const server = { all: Array.from({ length: n }, (_, i) => blockedUser(i + 1)), fail: false };
  const listSpy = vi.spyOn(b.client, "listBlockedUsers").mockImplementation(async (q = {}) => {
    if (server.fail) throw new ApiError("internal", "Boom", 500);
    return pageOf(server.all, q.page ?? 1);
  });
  b.unblock.mockImplementation(async (u: string) => {
    server.all = server.all.filter((x) => x.user.username !== u);
    return { blocked: false };
  });
  await renderWith(b.client, <BlockedUsers />, "/settings", miaUser);
  return { ...b, listSpy, server };
}

const labels = () => Array.from(document.querySelectorAll<HTMLButtonElement>("button.pf-blocked-list__unblock")).map((x) => x.getAttribute("aria-label"));
const btn = (u: string) => screen.getByRole("button", { name: `Unblock @${u}` });

describe("BlockedUsers refill after Unblock (review 16, L3)", () => {
  it("21 blocks: unblocking on page 1 brings the 21st in, keeps focus on the next row, and Pagination goes", async () => {
    const { listSpy } = await setup(21);
    expect(labels()).toHaveLength(20);
    expect(screen.getByRole("navigation", { name: "Pagination" })).toBeTruthy();
    btn("user5").focus();
    await act(async () => {
      fireEvent.click(btn("user5"));
    });
    await waitFor(() => expect(labels()).toHaveLength(20));
    expect(labels()).not.toContain("Unblock @user5");
    expect(labels()[19]).toBe("Unblock @user21");
    expect(listSpy).toHaveBeenLastCalledWith({ page: 1, perPage: 20 });
    expect(document.activeElement).toBe(btn("user6"));
    expect(screen.queryByRole("navigation", { name: "Pagination" })).toBeNull();
  });

  it("41 blocks: after an unblock on page 1, page 2 starts with the right row (none skipped)", async () => {
    await setup(41);
    await act(async () => {
      fireEvent.click(btn("user1"));
    });
    await waitFor(() => expect(labels()[19]).toBe("Unblock @user21"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "2" }));
    });
    await waitFor(() => expect(labels()[0]).toBe("Unblock @user22"));
    expect(labels()).toHaveLength(20);
  });

  it("no refill when nothing is left beyond this page", async () => {
    const { listSpy } = await setup(3);
    const calls = listSpy.mock.calls.length;
    await act(async () => {
      fireEvent.click(btn("user2"));
    });
    expect(labels()).toEqual(["Unblock @user1", "Unblock @user3"]);
    expect(listSpy.mock.calls.length).toBe(calls);
  });

  it("a failed refill keeps the local page and focus", async () => {
    const { server } = await setup(21);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    server.fail = true;
    btn("user20").focus();
    await act(async () => {
      fireEvent.click(btn("user20"));
    });
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(labels()).toHaveLength(19);
    expect(document.activeElement).toBe(btn("user19"));
  });

  it("if the focused row's user is gone in the refill, the row now at its place gets focus", async () => {
    const { server } = await setup(22);
    // user2 was unblocked elsewhere meanwhile.
    server.all = server.all.filter((x) => x.user.username !== "user2");
    btn("user1").focus();
    await act(async () => {
      fireEvent.click(btn("user1"));
    });
    await waitFor(() => expect(labels()[19]).toBe("Unblock @user22"));
    expect(labels()[0]).toBe("Unblock @user3");
    expect(document.activeElement).toBe(btn("user3"));
  });
});
