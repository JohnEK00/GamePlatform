// F042b (F040 spec section 0.12): Follow buttons on the follower and following lists. ASCII only.
import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FollowListUser, User } from "../api/types";
import { WebGameRoutes } from "../WebGameApp";
import { miaRef, miaUser } from "./postFixtures";
import { currentLocation, renderWith } from "./postRender";
import { kaiRef, leoRef } from "./postReplyFixtures";
import { profileOf } from "./blockRender";
import { blockClient, samRef } from "./blockFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const kaiUser: User = { ...kaiRef, bio: "", createdAt: "2025-01-01T00:00:00Z", role: "user" };
const ana: FollowListUser = { id: "u30", username: "ana", displayName: "Ana", avatarUrl: null };

async function setup(me: User | null, items: FollowListUser[], mode: "followers" | "following" = "followers") {
  const b = blockClient(me, [samRef.id]);
  vi.spyOn(b.client, "getUser").mockResolvedValue(profileOf(kaiUser));
  const list = vi.spyOn(b.client, mode === "followers" ? "listFollowers" : "listFollowing").mockResolvedValue({ items, total: items.length, page: 1, perPage: 24 });
  const follow = vi.spyOn(b.client, "followUser").mockResolvedValue({ following: true, followers: 3 });
  await renderWith(b.client, <WebGameRoutes />, `/u/kai/${mode}`, me);
  await screen.findAllByRole("listitem");
  return { ...b, list, follow };
}

const rowOf = (username: string) =>
  Array.from(document.querySelectorAll<HTMLElement>("li.pf-userlist__row")).find((li) => li.textContent!.includes(`@${username}`))!;

describe("FollowListPage F042b", () => {
  it("a Follow button per row with isFollowing; You on your own row; Blocked for a blocked user", async () => {
    const { follow } = await setup(miaUser, [
      { ...leoRef, isFollowing: true },
      { ...miaRef, isFollowing: false },
      { ...samRef, isFollowing: false },
      // Older servers omit isFollowing: Follow.
      ana,
    ]);
    const leo = rowOf("leo");
    const following = within(leo).getByRole("button", { name: "Following Leo" });
    expect(following.className).toContain("pf-follow--compact");
    expect(following.closest(".pf-userlist__actions")).not.toBeNull();

    const mine = rowOf("mia");
    expect(within(mine).queryByRole("button")).toBeNull();
    expect(within(mine).getByText("You").className).toContain("pf-muted");

    const sam = rowOf("sam");
    expect(within(sam).queryByRole("button")).toBeNull();
    expect(sam.querySelector(".pf-follow-blocked")!.textContent).toBe("Blocked");

    const anaRow = rowOf("ana");
    fireEvent.click(within(anaRow).getByRole("button", { name: "Follow Ana" }));
    expect(follow).toHaveBeenCalledWith("ana");
  });

  it("the following list has the same row actions", async () => {
    await setup(miaUser, [{ ...leoRef, isFollowing: false }], "following");
    expect(within(rowOf("leo")).getByRole("button", { name: "Follow Leo" })).toBeTruthy();
  });

  it("signed out: every row has Follow, which sends the visitor to log in", async () => {
    await setup(null, [{ ...leoRef, isFollowing: false }, { ...samRef, isFollowing: false }]);
    expect(within(rowOf("sam")).getByRole("button", { name: "Follow Sam" })).toBeTruthy();
    expect(screen.queryByText("You")).toBeNull();
    fireEvent.click(within(rowOf("leo")).getByRole("button", { name: "Follow Leo" }));
    expect(currentLocation()).toBe(`/login?next=${encodeURIComponent("/u/kai/followers")}`);
  });
});
