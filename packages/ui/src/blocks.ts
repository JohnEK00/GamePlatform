// F042a: block users. Pure helpers and every normative text (spec docs/features/F042-block-users.md section 0).
// `{u}` is the other user's username as stored. Non-ASCII characters are written as escapes.
import type { BlockedUser } from "./api/types";
import { MORE_ACTIONS_GLYPH } from "./itemMenu";

/** At most this many blocks per user (API section F042; the server's 422 past it). */
export const BLOCKS_MAX = 1000;
/** Settings -> Blocked users page size. */
export const BLOCKS_PER_PAGE = 20;
/** The "{total} of 1,000" count line is shown from this many blocks on. */
export const BLOCKS_COUNT_FROM = 900;

/** The server's 403 message for any interaction refused by a block (either direction). */
export const BLOCKED_SERVER_MESSAGE = "You can't interact with this user";

/** What a collapsed item is (section 0.13). F042b (F040 spec section 0.11) adds "collection". */
export type BlockedItemKind = "post" | "reply" | "comment" | "screenshot" | "collection";

// ---------- Profile controls and the dialog (section 0.12) ----------

export const BLOCK_BUTTON_TEXT = "Block";
export const UNBLOCK_BUTTON_TEXT = "Unblock";
export const blockButtonLabel = (u: string) => `Block @${u}`;
export const unblockButtonLabel = (u: string) => `Unblock @${u}`;

/** F042b (F040 spec section 0.10): the accessible name of `Block` on a post, a reply or a comment. */
export const blockActionLabel = (u: string) => `Block @${u}`;
/** F042b: the root attribute value of a collapsed item (`{kind}:{id}`), for focus after a block. */
export const blockedItemKey = (kind: BlockedItemKind, id: string) => `${kind}:${id}`;

export const blockDialogTitle = (u: string) => `Block @${u}?`;
export const BLOCK_DIALOG_POINTS: readonly string[] = [
  "You'll stop following each other, and neither of you can follow the other.",
  "Neither of you can reply to, heart or comment on the other's posts, comments and games.",
  // F042b (F040 spec section 0.10): collections were added.
  "Their posts, replies, comments, screenshots and collections will be hidden from you, and you won't get notifications from them.",
];
export const BLOCK_DIALOG_NOTE =
  "They won't be notified, but they may notice they can't follow you or reply to you. You can unblock them at any time in Settings.";
export const BLOCK_DIALOG_CONFIRM = "Block";
export const BLOCK_DIALOG_CANCEL = "Cancel";

export const blockedToast = (u: string) => `Blocked @${u}.`;
export const unblockedToast = (u: string) => `Unblocked @${u}.`;
export const UNBLOCK_ERROR_TITLE = "Couldn't unblock";

/** U+2014 EM DASH and U+2192 RIGHTWARDS ARROW (kept out of the source as literals). */
const EM_DASH = String.fromCharCode(0x2014);
const RIGHT_ARROW = String.fromCharCode(0x2192);

/** The 429 text inside the dialog (`Slow down {EM DASH} try again in {n}s`). */
export function blockRateLimitText(retryAfter: number | undefined): string {
  return retryAfter ? `Slow down ${EM_DASH} try again in ${retryAfter}s` : `Slow down ${EM_DASH} try again in a moment`;
}

// ---------- The blocked-profile notice (section 0.12) ----------

export const blockedNoticeTitle = (u: string) => `You blocked @${u}`;
export const BLOCKED_NOTICE_TEXT = "Their posts, replies and comments are hidden from you. Viewing their profile won't unblock them.";
export const VIEW_PROFILE_TEXT = "View profile";

// ---------- Collapsed items (section 0.13) ----------

export const hiddenItemText = (u: string) => `Hidden: you blocked @${u}.`;
export const showItemLabel = (kind: BlockedItemKind) => `Show ${kind}`;
export const showItemAriaLabel = (kind: BlockedItemKind, u: string) => `Show ${kind} by @${u}`;

// ---------- Follow buttons (section 0.15) ----------

export const FOLLOW_BLOCKED_TEXT = "Blocked";

// ---------- Settings -> Blocked users (section 0.14) ----------

export const BLOCKED_USERS_TITLE = "Blocked users";
export const BLOCKED_USERS_INTRO =
  "People you block can't follow you or reply to, heart or comment on your posts, comments and games, and you won't see their posts, replies or comments. They aren't notified.";
export const BLOCKED_USERS_EMPTY = "You haven't blocked anyone.";
export const BLOCKED_USERS_ERROR = "Couldn't load blocked users.";
export const BLOCKED_USERS_LOADING = "Loading blocked users";

/** `{total} of 1,000` (both with thousands separators). */
export function blocksCountText(total: number): string {
  return `${total.toLocaleString("en-US")} of ${BLOCKS_MAX.toLocaleString("en-US")}`;
}

/** The count line shows from {@link BLOCKS_COUNT_FROM} blocks on. */
export function showBlocksCount(total: number): boolean {
  return total >= BLOCKS_COUNT_FROM;
}

// ---------- Help (section 0.16) ----------

export const HELP_BLOCK_HOW = {
  q: "How do I block someone?",
  // F042b (F040 spec section 0.14): Block on posts, replies and comments.
  // F056 section 0.10: Block is in the More actions menu.
  a: `Open their profile and choose Block, or choose Block in the More actions menu (${MORE_ACTIONS_GLYPH}) on one of their posts, replies or comments. You can see and unblock everyone you've blocked in Settings ${RIGHT_ARROW} Blocked users.`,
} as const;
export const HELP_BLOCK_WHAT = {
  q: "What happens when I block someone?",
  a: "You stop following each other, and neither of you can follow, reply to, heart or comment on the other's posts, replies, comments and games. Their posts, replies, comments and collections are hidden from you (you can still choose Show), and you won't get notifications from them. They aren't notified. Blocking doesn't remove anything they already posted; report it if it breaks the rules.",
} as const;

// ---------- Validation ----------

/** A well-formed `BlockedUser` (rows failing this are dropped from the Settings list). */
export function isValidBlockedUser(x: unknown): x is BlockedUser {
  if (!x || typeof x !== "object") return false;
  const b = x as { user?: unknown; blockedAt?: unknown };
  if (!b.user || typeof b.user !== "object") return false;
  const u = b.user as { id?: unknown; username?: unknown; displayName?: unknown; avatarUrl?: unknown };
  if (typeof u.id !== "string" || !u.id) return false;
  if (typeof u.username !== "string" || !u.username) return false;
  if (u.displayName !== undefined && u.displayName !== null && typeof u.displayName !== "string") return false;
  if (u.avatarUrl !== undefined && u.avatarUrl !== null && typeof u.avatarUrl !== "string") return false;
  return typeof b.blockedAt === "string";
}

/** The ids of `GET /api/users/me/blocks/ids`, keeping only non-empty strings (anything else -> []). */
export function blockedIdsOf(x: unknown): string[] {
  if (!x || typeof x !== "object") return [];
  const ids = (x as { ids?: unknown }).ids;
  return Array.isArray(ids) ? ids.filter((v): v is string => typeof v === "string" && v.length > 0) : [];
}
