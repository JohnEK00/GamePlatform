// F046 section 0.5: the `mention` notification kind (summary, OS text, mute action).
import { describe, expect, it } from "vitest";
import type { Notification } from "../api/types";
import {
  isKnownNotification,
  muteActionFor,
  NOTIFICATION_KINDS,
  notificationParts,
  notificationText,
  osNotificationsFor,
  osNotificationText,
} from "../notifications";
import { mia, notif, noah } from "./notifFixtures";

const SECRET = "Thanks @bob for the SECRET level ideas";

const postMention = (over: Partial<Notification> = {}): Notification =>
  notif({
    id: "46",
    kind: "mention",
    mentionIn: "post",
    game: null,
    commentId: null,
    threadId: null,
    postId: "p1",
    excerpt: SECRET,
    path: "/p/p1",
    ...over,
  });
const replyMention = (over: Partial<Notification> = {}): Notification => postMention({ mentionIn: "postReply", path: "/p/p1?reply=r1", ...over });
const commentMention = (over: Partial<Notification> = {}): Notification =>
  notif({ id: "47", kind: "mention", mentionIn: "comment", commentId: "c2", threadId: "c1", postId: null, excerpt: SECRET, path: "/games/g1?comment=c2", ...over });

describe("mention notifications (F046 section 0.5)", () => {
  it("is a known kind", () => {
    expect(NOTIFICATION_KINDS).toContain("mention");
    // F040 appends "postReplyHeart" after it; F061 appends "homePicked".
    expect(NOTIFICATION_KINDS.slice(-3)).toEqual(["mention", "postReplyHeart", "homePicked"]);
    expect(isKnownNotification(postMention())).toBe(true);
  });

  it("the three summaries and the fallback", () => {
    expect(notificationText(postMention())).toBe("Mia mentioned you in a post");
    expect(notificationText(replyMention())).toBe("Mia mentioned you in a reply");
    expect(notificationText(commentMention())).toBe("Mia mentioned you in a comment on Pixel Peaks");
    expect(notificationText(postMention({ mentionIn: null }))).toBe("Mia mentioned you");
    expect(notificationText(postMention({ mentionIn: undefined }))).toBe("Mia mentioned you");
    expect(notificationText(postMention({ mentionIn: "wiki" as never }))).toBe("Mia mentioned you");
  });

  it("parts: the actor is a name part, the game title a title part", () => {
    expect(notificationParts(commentMention())).toEqual([
      { type: "name", text: "Mia" },
      { type: "text", text: " mentioned you in a comment on " },
      { type: "title", text: "Pixel Peaks" },
    ]);
    expect(notificationParts(postMention()).some((p) => p.type === "title")).toBe(false);
  });

  it("names only the newest actor", () => {
    expect(notificationText(postMention({ actors: [noah, mia], actorCount: 2 }))).toBe("Noah mentioned you in a post");
  });

  it("osNotificationText equals the summary and never contains the excerpt", () => {
    for (const n of [postMention(), replyMention(), commentMention(), postMention({ mentionIn: null })]) {
      expect(osNotificationText(n)).toBe(notificationText(n));
      expect(osNotificationText(n)).not.toContain("SECRET");
      expect(osNotificationText(n)).not.toContain("@bob");
    }
    const [shown] = osNotificationsFor([postMention()]);
    expect(shown.body).toBe("Mia mentioned you in a post");
  });

  // F040 section 0.8 changed post and reply mentions: they mute their post.
  it("muteActionFor: comment -> the thread; post and reply -> the post", () => {
    expect(muteActionFor(commentMention())).toEqual({ target: "thread", id: "c1", label: "Mute thread on Pixel Peaks" });
    expect(muteActionFor(commentMention({ threadId: null }))).toBeNull();
    const post = { target: "post", id: postMention().postId, label: "Mute this post" };
    expect(post.id).toBeTruthy();
    expect(muteActionFor(postMention())).toEqual(post);
    expect(muteActionFor(replyMention())).toEqual({ ...post, id: replyMention().postId });
    // A post mention never offers a thread mute, even with stray fields.
    expect(muteActionFor(postMention({ threadId: "c9" }))).toEqual(post);
    expect(muteActionFor(postMention({ postId: null, threadId: "c9" }))).toBeNull();
  });
});
