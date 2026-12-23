// F059: follow tags. Texts and pure helpers shared by FollowTag.tsx, FollowedTags.tsx and the feed labels.
// Note: this file is kept ASCII-only on purpose.
import type { FollowedTag } from "./api/types";
import { isHashtag } from "./hashtags";

/** The most tags a user can follow (the server's `max` wins when present). */
export const FOLLOWED_TAGS_MAX = 50;

/** Settings -> Followed tags: the section id, its heading's id ("On this page" target) and texts. */
export const FOLLOWED_TAGS_SECTION_ID = "pf-followed-tags";
export const FOLLOWED_TAGS_TITLE_ID = "pf-followed-tags-title";
export const FOLLOWED_TAGS_TITLE = "Followed tags";
export const FOLLOWED_TAGS_INTRO = "Posts and new games with these tags show in your feed. Only you can see this list.";
export const FOLLOWED_TAGS_EMPTY =
  "You don't follow any tags yet. Follow one from its tag page, and its new posts and games will show in your feed.";
export const FOLLOWED_TAGS_LOADING = "Loading followed tags";
export const FOLLOWED_TAGS_ERROR = "Couldn't load followed tags.";
export const FOLLOWED_TAGS_SEE_ALL = "See all tags";
export const FOLLOW_TAG_TEXT = "Follow";
export const FOLLOWING_TAG_TEXT = "Following";
export const UNFOLLOW_TAG_TEXT = "Unfollow";

/** "{n} of {max} tags". */
export function followedTagsCountText(n: number, max: number): string {
  return `${n} of ${max} tags`;
}

/** The button's accessible name: "{text} #{tag}" ("Follow #puzzle", "Following #puzzle", "Unfollow #puzzle"). */
export function followTagLabel(text: string, tag: string): string {
  return `${text} #${tag}`;
}

/** The success toast after a follow (teaches what following does). */
export function followingTagToast(tag: string): { title: string; message: string } {
  return { title: "Following #" + tag, message: "New posts and games with #" + tag + " will show in your feed." };
}

/** The success toast after an unfollow in Settings. */
export function unfollowedTagToast(tag: string): string {
  return `Unfollowed #${tag}`;
}

/** The error toast's title: "Couldn't follow #{tag}" / "Couldn't unfollow #{tag}". */
export function followTagErrorTitle(follow: boolean, tag: string): string {
  return `${follow ? "Couldn't follow" : "Couldn't unfollow"} #${tag}`;
}

/** The feed label's text, "From #{tag}" (the UI renders "From " and a link). */
export function fromTagText(tag: string): string {
  return `From #${tag}`;
}

/** A followed-tags entry this client can show: a valid lowercase #tag name and a string `followedAt`. */
export function isValidFollowedTag(x: unknown): x is FollowedTag {
  if (!x || typeof x !== "object") return false;
  const t = x as { tag?: unknown; followedAt?: unknown };
  return typeof t.tag === "string" && isHashtag(t.tag) && typeof t.followedAt === "string";
}

/** The followed tag of a feed item, when it should be labelled (`reason: "tag"` and a valid tag); else undefined. */
export function feedItemFromTag(item: { reason?: unknown; tag?: unknown }): string | undefined {
  return item.reason === "tag" && typeof item.tag === "string" && isHashtag(item.tag) ? item.tag : undefined;
}
