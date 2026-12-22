// F042 section 0: every text helper verbatim. ASCII only (non-ASCII is written as escapes).
import { describe, expect, it } from "vitest";
import {
  BLOCK_DIALOG_NOTE,
  BLOCK_DIALOG_POINTS,
  BLOCKED_NOTICE_TEXT,
  BLOCKED_SERVER_MESSAGE,
  BLOCKED_USERS_EMPTY,
  BLOCKED_USERS_ERROR,
  BLOCKED_USERS_INTRO,
  BLOCKED_USERS_LOADING,
  BLOCKED_USERS_TITLE,
  blockActionLabel,
  blockButtonLabel,
  blockDialogTitle,
  blockedIdsOf,
  blockedItemKey,
  blockedNoticeTitle,
  blockedToast,
  blockRateLimitText,
  BLOCKS_COUNT_FROM,
  BLOCKS_MAX,
  BLOCKS_PER_PAGE,
  blocksCountText,
  FOLLOW_BLOCKED_TEXT,
  HELP_BLOCK_HOW,
  HELP_BLOCK_WHAT,
  hiddenItemText,
  isValidBlockedUser,
  showBlocksCount,
  showItemAriaLabel,
  showItemLabel,
  UNBLOCK_ERROR_TITLE,
  unblockButtonLabel,
  unblockedToast,
  VIEW_PROFILE_TEXT,
} from "../blocks";

const EM_DASH = String.fromCharCode(0x2014);

describe("blocks.ts (F042)", () => {
  it("constants", () => {
    expect(BLOCKS_MAX).toBe(1000);
    expect(BLOCKS_PER_PAGE).toBe(20);
    expect(BLOCKS_COUNT_FROM).toBe(900);
    expect(BLOCKED_SERVER_MESSAGE).toBe("You can't interact with this user");
  });

  it("profile controls, dialog and toasts", () => {
    expect(blockButtonLabel("Sam")).toBe("Block @Sam");
    expect(unblockButtonLabel("sam")).toBe("Unblock @sam");
    expect(blockDialogTitle("sam")).toBe("Block @sam?");
    expect(BLOCK_DIALOG_POINTS).toEqual([
      "You'll stop following each other, and neither of you can follow the other.",
      "Neither of you can reply to, heart or comment on the other's posts, comments and games.",
      // F042b (F040 spec section 0.10): collections were added.
      "Their posts, replies, comments, screenshots and collections will be hidden from you, and you won't get notifications from them.",
    ]);
    expect(BLOCK_DIALOG_NOTE).toBe(
      "They won't be notified, but they may notice they can't follow you or reply to you. You can unblock them at any time in Settings.",
    );
    expect(blockedToast("sam")).toBe("Blocked @sam.");
    expect(unblockedToast("sam")).toBe("Unblocked @sam.");
    expect(UNBLOCK_ERROR_TITLE).toBe("Couldn't unblock");
    expect(blockRateLimitText(12)).toBe(`Slow down ${EM_DASH} try again in 12s`);
    expect(blockRateLimitText(undefined)).toBe(`Slow down ${EM_DASH} try again in a moment`);
  });

  it("notice, placeholders and the follow badge", () => {
    expect(blockedNoticeTitle("sam")).toBe("You blocked @sam");
    expect(BLOCKED_NOTICE_TEXT).toBe("Their posts, replies and comments are hidden from you. Viewing their profile won't unblock them.");
    expect(VIEW_PROFILE_TEXT).toBe("View profile");
    expect(hiddenItemText("sam")).toBe("Hidden: you blocked @sam.");
    for (const k of ["post", "reply", "comment", "screenshot"] as const) {
      expect(showItemLabel(k)).toBe(`Show ${k}`);
      expect(showItemAriaLabel(k, "sam")).toBe(`Show ${k} by @sam`);
    }
    expect(FOLLOW_BLOCKED_TEXT).toBe("Blocked");
  });

  it("Settings texts and the count line", () => {
    expect(BLOCKED_USERS_TITLE).toBe("Blocked users");
    expect(BLOCKED_USERS_INTRO).toBe(
      "People you block can't follow you or reply to, heart or comment on your posts, comments and games, and you won't see their posts, replies or comments. They aren't notified.",
    );
    expect(BLOCKED_USERS_EMPTY).toBe("You haven't blocked anyone.");
    expect(BLOCKED_USERS_ERROR).toBe("Couldn't load blocked users.");
    expect(BLOCKED_USERS_LOADING).toBe("Loading blocked users");
    expect(blocksCountText(1000)).toBe("1,000 of 1,000");
    expect(blocksCountText(900)).toBe("900 of 1,000");
    expect(showBlocksCount(899)).toBe(false);
    expect(showBlocksCount(900)).toBe(true);
  });

  // F042b (F040 spec section 0.14) changed both answers.
  it("Help entries", () => {
    expect(HELP_BLOCK_HOW).toEqual({
      q: "How do I block someone?",
      a: `Open their profile and choose Block, or choose Block in the More actions menu (${String.fromCodePoint(0x22ef)}) on one of their posts, replies or comments. You can see and unblock everyone you've blocked in Settings ${String.fromCharCode(0x2192)} Blocked users.`,
    });
    expect(HELP_BLOCK_WHAT.q).toBe("What happens when I block someone?");
    expect(HELP_BLOCK_WHAT.a).toBe(
      "You stop following each other, and neither of you can follow, reply to, heart or comment on the other's posts, replies, comments and games. Their posts, replies, comments and collections are hidden from you (you can still choose Show), and you won't get notifications from them. They aren't notified. Blocking doesn't remove anything they already posted; report it if it breaks the rules.",
    );
  });

  it("F042b: the block action label and the placeholder key", () => {
    expect(blockActionLabel("sam")).toBe("Block @sam");
    expect(blockedItemKey("reply", "r1")).toBe("reply:r1");
    expect(blockedItemKey("collection", "c1")).toBe("collection:c1");
    expect(showItemLabel("collection")).toBe("Show collection");
    expect(showItemAriaLabel("collection", "sam")).toBe("Show collection by @sam");
  });

  it("isValidBlockedUser", () => {
    const ok = { user: { id: "u1", username: "sam", displayName: "Sam", avatarUrl: null }, blockedAt: "2026-12-01T10:00:00.000Z" };
    expect(isValidBlockedUser(ok)).toBe(true);
    expect(isValidBlockedUser({ ...ok, user: { ...ok.user, avatarUrl: "/a.png" } })).toBe(true);
    expect(isValidBlockedUser(null)).toBe(false);
    expect(isValidBlockedUser("x")).toBe(false);
    expect(isValidBlockedUser({ blockedAt: ok.blockedAt })).toBe(false);
    expect(isValidBlockedUser({ ...ok, user: { ...ok.user, id: "" } })).toBe(false);
    expect(isValidBlockedUser({ ...ok, user: { ...ok.user, username: 3 } })).toBe(false);
    expect(isValidBlockedUser({ ...ok, user: { ...ok.user, displayName: 3 } })).toBe(false);
    expect(isValidBlockedUser({ ...ok, blockedAt: null })).toBe(false);
  });

  it("blockedIdsOf keeps non-empty strings", () => {
    expect(blockedIdsOf({ ids: ["a", "", 3, null, "b"] })).toEqual(["a", "b"]);
    expect(blockedIdsOf({ ids: "a" })).toEqual([]);
    expect(blockedIdsOf(null)).toEqual([]);
  });
});
