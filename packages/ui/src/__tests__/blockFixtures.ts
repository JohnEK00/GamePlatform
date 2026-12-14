// F042 fixtures: Sam (the user Mia blocks) and a client with the block endpoints stubbed. ASCII only.
import { vi } from "vitest";
import type { BlockedUser, User, UserRef } from "../api/types";
import { makeClient } from "./postRender";

export const samRef: UserRef = { id: "u20", username: "sam", displayName: "Sam", avatarUrl: null };
export const samUser: User = { ...samRef, bio: "Hi", createdAt: "2025-02-01T00:00:00Z", role: "user", bannerUrl: null, links: [] };

/** A client signed in as `me` (null = anonymous) whose block ids are `ids`; block and unblock succeed. */
export function blockClient(me: User | null, ids: string[] | (() => Promise<{ ids: string[] }>) = []) {
  const client = makeClient(me);
  const idsSpy = vi.spyOn(client, "listBlockedIds").mockImplementation(typeof ids === "function" ? ids : async () => ({ ids }));
  const block = vi.spyOn(client, "blockUser").mockResolvedValue({ blocked: true });
  const unblock = vi.spyOn(client, "unblockUser").mockResolvedValue({ blocked: false });
  return { client, idsSpy, block, unblock };
}

export function blockedUser(i: number, over: Partial<BlockedUser> = {}): BlockedUser {
  return {
    user: { id: `b${i}`, username: `user${i}`, displayName: `User ${i}`, avatarUrl: null },
    blockedAt: "2026-12-01T10:00:00.000Z",
    ...over,
  };
}
