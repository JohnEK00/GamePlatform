// F061 section 0.5: the homePicked summary, OS text, shape check, Mute action and older clients. Kept ASCII-only.
import { describe, expect, it } from "vitest";
import type { Notification } from "../api/types";
import * as ui from "../index";
import {
  isKnownNotification,
  mergeNotifications,
  muteActionFor,
  NOTIFICATION_KINDS,
  notificationParts,
  notificationText,
  osNotificationsFor,
  osNotificationText,
} from "../notifications";
import { notif } from "./notifFixtures";

const picked = (over: Partial<Notification> = {}): Notification =>
  notif({
    id: "0123456789abcdef01234567",
    kind: "homePicked",
    actors: [],
    actorCount: 0,
    eventCount: 1,
    game: { id: "g7", title: "Space Dodge", thumbnailUrl: "/media/thumbs/g7.png" },
    commentId: null,
    excerpt: null,
    threadId: null,
    collection: null,
    screenshot: null,
    postId: null,
    mentionIn: null,
    path: "/",
    ...over,
  });

describe("F061: homePicked notifications", () => {
  it("is a known kind, exported through the package index (the desktop gate)", () => {
    expect(NOTIFICATION_KINDS).toContain("homePicked");
    // Appended last (13 kinds, the backend's Kind::ALL order).
    expect(NOTIFICATION_KINDS).toHaveLength(13);
    expect(NOTIFICATION_KINDS[NOTIFICATION_KINDS.length - 1]).toBe("homePicked");
    expect(ui.NOTIFICATION_KINDS).toContain("homePicked");
    expect(isKnownNotification(picked())).toBe(true);
  });

  it("the summary names the game only, never a person", () => {
    expect(notificationText(picked())).toBe("Space Dodge is a staff pick on the home page");
    expect(notificationParts(picked())).toEqual([
      { type: "title", text: "Space Dodge" },
      { type: "text", text: " is a staff pick on the home page" },
    ]);
    expect(notificationParts(picked()).some((p) => p.type === "name")).toBe(false);
  });

  it("a missing game or title falls back to 'a game'", () => {
    expect(notificationText(picked({ game: null }))).toBe("a game is a staff pick on the home page");
    expect(notificationText(picked({ game: { id: "g7", title: "", thumbnailUrl: null } }))).toBe("a game is a staff pick on the home page");
  });

  it("ignores any actors a server might send (the picker is never named)", () => {
    const n = picked({ actors: [{ id: "u9", username: "admin", displayName: "Admin", avatarUrl: null }], actorCount: 1 });
    expect(notificationText(n)).toBe("Space Dodge is a staff pick on the home page");
    expect(notificationText(n)).not.toContain("Admin");
  });

  it("the OS notification body is the same text", () => {
    expect(osNotificationText(picked())).toBe("Space Dodge is a staff pick on the home page");
    expect(osNotificationText(picked({ game: null }))).toBe("a game is a staff pick on the home page");
    expect(osNotificationsFor([picked()])).toEqual([{ title: "Pixelforge Arcade", body: "Space Dodge is a staff pick on the home page" }]);
  });

  it("isKnownNotification accepts it with actors: []", () => {
    const n = picked();
    expect(n.actors).toEqual([]);
    expect(isKnownNotification(n)).toBe(true);
  });

  it("muteActionFor returns null (the setting is the off switch)", () => {
    expect(muteActionFor(picked())).toBeNull();
    expect(muteActionFor(picked({ game: null }))).toBeNull();
  });

  it("an older client's kind list (without homePicked) ignores it", () => {
    const older = NOTIFICATION_KINDS.filter((k) => k !== "homePicked") as readonly string[];
    expect(older).toHaveLength(NOTIFICATION_KINDS.length - 1);
    const n = picked();
    // The same shape check as isKnownNotification, against the older list.
    expect(older.includes(n.kind)).toBe(false);
    expect(isKnownNotification({ ...n, kind: "homePickedV2" })).toBe(false);
    expect(notificationText({ ...n, kind: "homePickedV2" } as never)).toBe("");
  });

  it("merges and dedupes by its opaque id like every kind", () => {
    const a = picked();
    const b = picked({ updatedAt: "2026-11-15T11:00:00.000Z" });
    const merged = mergeNotifications([a], [b]);
    expect(merged).toHaveLength(1);
    expect(merged[0].updatedAt).toBe("2026-11-15T11:00:00.000Z");
  });
});
