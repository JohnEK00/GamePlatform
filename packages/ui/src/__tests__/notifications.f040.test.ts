// F040 sections 0.6 and 0.8: the postReplyHeart kind and post mute actions. ASCII only.
import { describe, expect, it } from "vitest";
import type { Notification } from "../api/types";
import { isKnownNotification, muteActionFor, NOTIFICATION_KINDS, notificationText, osNotificationsFor, osNotificationText } from "../notifications";
import { ava, mia, noah, notif, user } from "./notifFixtures";

const sam = user("u5", "Sam");
const SECRET = "SECRET reply text";

const replyHeart = (over: Partial<Notification> = {}): Notification =>
  notif({
    id: "40",
    kind: "postReplyHeart",
    game: null,
    commentId: null,
    threadId: null,
    postId: "p1",
    excerpt: SECRET,
    mentionIn: null,
    path: "/p/p1?reply=r1",
    ...over,
  });

const POST_ACTION = { target: "post", id: "p1", label: "Mute this post" };

describe("postReplyHeart (F040 section 0.6)", () => {
  it("is a known kind", () => {
    expect(NOTIFICATION_KINDS).toContain("postReplyHeart");
    expect(isKnownNotification(replyHeart())).toBe(true);
  });

  it("the summaries use the shared actor phrase", () => {
    expect(notificationText(replyHeart())).toBe("Mia hearted your reply");
    expect(notificationText(replyHeart({ actors: [mia, sam], actorCount: 2, eventCount: 2 }))).toBe("Mia and Sam hearted your reply");
    expect(notificationText(replyHeart({ actors: [mia, noah, ava], actorCount: 3, eventCount: 3 }))).toBe("Mia and 2 others hearted your reply");
  });

  it("osNotificationText equals the summary and never contains the excerpt", () => {
    for (const n of [replyHeart(), replyHeart({ actors: [mia, noah], actorCount: 2, eventCount: 2 })]) {
      expect(osNotificationText(n)).toBe(notificationText(n));
      expect(osNotificationText(n)).not.toContain("SECRET");
    }
    expect(osNotificationsFor([replyHeart()])[0].body).toBe("Mia hearted your reply");
  });
});

describe("muteActionFor post kinds (F040 section 0.8)", () => {
  it("the five post kinds with a postId mute the post", () => {
    const items: Notification[] = [
      notif({ id: "1", kind: "postReply", game: null, commentId: null, threadId: null, postId: "p1" }),
      notif({ id: "2", kind: "postHeart", game: null, commentId: null, threadId: null, postId: "p1" }),
      replyHeart(),
      notif({ id: "4", kind: "mention", mentionIn: "post", game: null, commentId: null, threadId: null, postId: "p1" }),
      notif({ id: "5", kind: "mention", mentionIn: "postReply", game: null, commentId: null, threadId: null, postId: "p1" }),
    ];
    for (const n of items) expect(muteActionFor(n)).toEqual(POST_ACTION);
  });

  it("null without a postId (missing, null or empty)", () => {
    expect(muteActionFor(replyHeart({ postId: undefined }))).toBeNull();
    expect(muteActionFor(replyHeart({ postId: null }))).toBeNull();
    expect(muteActionFor(replyHeart({ postId: "" }))).toBeNull();
    expect(muteActionFor(notif({ id: "6", kind: "mention", mentionIn: "post", game: null, threadId: "c1", postId: null }))).toBeNull();
  });

  it("comment mentions still mute their thread; game kinds are unchanged", () => {
    expect(muteActionFor(notif({ id: "7", kind: "mention", mentionIn: "comment", threadId: "c1", postId: null }))).toEqual({
      target: "thread",
      id: "c1",
      label: "Mute thread on Pixel Peaks",
    });
    // A stray postId on a comment mention never turns it into a post mute.
    expect(muteActionFor(notif({ id: "8", kind: "mention", mentionIn: "comment", threadId: "c1", postId: "p9" }))!.target).toBe("thread");
    expect(muteActionFor(notif({ id: "9", kind: "comment" }))).toEqual({ target: "game", id: "g1", label: "Mute game: Pixel Peaks" });
    expect(muteActionFor(notif({ id: "10", kind: "follow", game: null, postId: "p1" }))).toBeNull();
  });
});
