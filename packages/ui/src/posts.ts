// F030: pure helpers for user posts (body rules mirroring docs/API.md section F030 "Body rules", linkify, paths).
// No React, no I/O.
// Note: this file is kept ASCII-only on purpose (non-ASCII code points are written as numbers).

import type { Post, PostAttachmentType, PostImage, PostReply, UserRef } from "./api/types";
import { MORE_ACTIONS_GLYPH } from "./itemMenu";
import { asciiLower, distinctHashtagCount, findHashtagTokens, hashtagCandidates, HASHTAGS_MAX, isHashtag } from "./hashtags";
import { resolvedMentions } from "./mentions";
import { isForbiddenLabelCodePoint, isSafeProfileUrl } from "./profile";
import { formatDateTime } from "./util";

/** Code points per post (server: 1-500). */
export const POST_BODY_MAX = 500;
/** Lines per post (at most 11 "\n"). */
export const POST_LINES_MAX = 12;
/** Page size of the profile Posts section. */
export const POSTS_PER_PAGE = 20;
/** Posts shown on the profile Overview shelf. */
export const PROFILE_POSTS_PREVIEW = 3;

export const POST_LINES_MESSAGE = "Posts can have at most 12 lines.";
export const POST_CHARS_MESSAGE = "Remove tabs, control characters and invisible formatting characters.";

const LF = 0x0a;

/** CRLF and CR become LF, then the text is trimmed (the server's step 1). */
export function normalizePostBody(raw: string): string {
  const s = typeof raw === "string" ? raw : "";
  return s.replace(/\r\n?/g, "\n").trim();
}

/** Code points of the normalised, trimmed text (what the server's 1-500 rule counts). */
export function postLength(raw: string): number {
  return Array.from(normalizePostBody(raw)).length;
}

/**
 * null when the body passes the client checks; else the composer's message. In order:
 * 1. more than {@link POST_LINES_MAX} lines (counted on the normalised text);
 * 2. a forbidden character other than LF, checked on the RAW text (before any trim, as F028 does, so the client is
 *    at least as strict as the server). Since review 11 (L2) the set includes U+2028 and U+2029, so a body can't
 *    bypass the line cap with LINE / PARAGRAPH SEPARATOR breaks.
 * The 1-500 length rule is enforced by the disabled Post button, not here. F031: replies pass
 * {@link REPLY_LINES_MESSAGE} as `linesMessage`.
 */
export function validatePostBody(raw: string, linesMessage: string = POST_LINES_MESSAGE): string | null {
  const s = typeof raw === "string" ? raw : "";
  const body = normalizePostBody(s);
  if (body.split("\n").length > POST_LINES_MAX) return linesMessage;
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (cp !== LF && isForbiddenLabelCodePoint(cp)) return POST_CHARS_MESSAGE;
  }
  return null;
}

export type PostSegment =
  | { type: "text"; text: string }
  | { type: "link"; text: string; href: string }
  /** F046: a server-resolved @mention (`text` as typed, with the `@`; `username` as stored). */
  | { type: "mention"; text: string; username: string }
  /** F054: a #tag (`text` as typed, with the `#`; `tag` lowercase, the tag page's name). */
  | { type: "tag"; text: string; tag: string };

const URL_CANDIDATE = /https?:\/\/\S+/gi;
const OPENERS = "([{<\"'";
const TRAILING = ".,:;!?'\"]}>";

function count(s: string, ch: string): number {
  let n = 0;
  for (const c of s) if (c === ch) n++;
  return n;
}

/** Spec section 0.4 step 2: strip trailing punctuation and an unbalanced final ")". */
function trimCandidate(url: string): string {
  let s = url;
  for (;;) {
    const last = s.charAt(s.length - 1);
    if (last && TRAILING.includes(last)) {
      s = s.slice(0, -1);
    } else if (last === ")" && count(s, ")") > count(s, "(")) {
      s = s.slice(0, -1);
    } else {
      return s;
    }
  }
}

function isBoundary(body: string, index: number): boolean {
  if (index === 0) return true;
  const prev = body.charAt(index - 1);
  return /\s/.test(prev) || OPENERS.includes(prev);
}

/**
 * Splits a post body into text and link segments (spec section 0.4). A link is a `https?://` run of non-whitespace at
 * the start of the body or after whitespace or one of `( [ { < " '`, with trailing `. , : ; ! ? ' " ] } >` and an
 * unbalanced final `)` removed, that passes {@link isSafeProfileUrl}. Removed characters go back into the following
 * text. Everything else (bare domains, unsafe URLs) stays text. Adjacent text is merged.
 *
 * F046 section 0.4: with `mentions` (the item's server-resolved users), a mention token whose lowercased name matches
 * an entry becomes a `mention` segment (`text` as typed, `username` as stored). Tokens never overlap links (a word
 * containing `://` has no tokens). Without `mentions` (or with []) no mention links.
 *
 * F054 section 0.2 (always on): a #tag token whose lowercased name is one of the body's candidates (the first 5
 * distinct tags) becomes a `tag` segment (`text` as typed, `tag` lowercase). Other `#` text stays text.
 */
export function linkifyPost(body: string, mentions?: readonly UserRef[] | null): PostSegment[] {
  const s = typeof body === "string" ? body : "";
  type Piece = { start: number; end: number; seg: PostSegment };
  const pieces: Piece[] = [];
  URL_CANDIDATE.lastIndex = 0;
  for (let m = URL_CANDIDATE.exec(s); m; m = URL_CANDIDATE.exec(s)) {
    const start = m.index;
    const match = m[0];
    if (!isBoundary(s, start)) continue;
    const url = trimCandidate(match);
    if (!isSafeProfileUrl(url)) continue;
    pieces.push({ start, end: start + url.length, seg: { type: "link", text: url, href: url } });
  }
  const links = pieces.slice();
  for (const r of resolvedMentions(s, mentions)) {
    if (links.some((l) => r.start < l.end && l.start < r.end)) continue;
    pieces.push({ start: r.start, end: r.end, seg: { type: "mention", text: r.text, username: r.username } });
  }
  const candidates = hashtagCandidates(s);
  if (candidates.length > 0) {
    for (const h of findHashtagTokens(s)) {
      const tag = h.name.toLowerCase();
      if (!candidates.includes(tag)) continue;
      // Defensive: rule 5 already keeps tokens out of URL words, and `#` and `@` tokens can't share characters.
      if (pieces.some((p) => h.start < p.end && p.start < h.end)) continue;
      pieces.push({ start: h.start, end: h.end, seg: { type: "tag", text: s.slice(h.start, h.end), tag } });
    }
  }
  pieces.sort((a, b) => a.start - b.start);

  const out: PostSegment[] = [];
  const pushText = (text: string) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.type === "text") last.text += text;
    else out.push({ type: "text", text });
  };
  let pos = 0;
  for (const p of pieces) {
    pushText(s.slice(pos, p.start));
    out.push(p.seg);
    pos = p.end;
  }
  pushText(s.slice(pos));
  return out;
}

/** In-app permalink of a post: `/p/{id}`. */
export function postPath(id: string): string {
  return `/p/${encodeURIComponent(id)}`;
}

export type PostAttachRef = { type: PostAttachmentType; id: string };

/** `?attach=` value: `game:{id}` or `collection:{id}` (id non-empty); anything else is null. */
export function parseAttachParam(v: string | null | undefined): PostAttachRef | null {
  if (typeof v !== "string") return null;
  const colon = v.indexOf(":");
  if (colon < 0) return null;
  const type = v.slice(0, colon);
  const id = v.slice(colon + 1);
  if (!id) return null;
  if (type !== "game" && type !== "collection") return null;
  return { type, id };
}

/** `/u/{username}/posts?attach={type}:{id}`: the own Posts section with the composer's attachment prefilled. */
export function postComposePath(username: string, attach: PostAttachRef): string {
  return `/u/${encodeURIComponent(username)}/posts?attach=${attach.type}:${encodeURIComponent(attach.id)}`;
}

/** F058: the web route parameter that prefills `#{tag} ` in your own composer. */
export const TAG_PARAM = "tag";

/**
 * F058 section 0.1: a `?tag=` value, ASCII-lowercased (`A`-`Z` only), when it is a valid tag name under the F054
 * grammar; else null (`#puzzle`, `tower defense`, `1`, `x`, empty, non-ASCII letters).
 */
export function parseTagParam(v: string | null | undefined): string | null {
  if (typeof v !== "string" || v === "") return null;
  const tag = asciiLower(v);
  return isHashtag(tag) ? tag : null;
}

/** F058: `/u/{username}/posts?tag={tag}`, your own Posts section with `#{tag} ` in the composer. */
export function postWithTagPath(username: string, tag: string): string {
  return `/u/${encodeURIComponent(username)}/posts?${TAG_PARAM}=${encodeURIComponent(tag)}`;
}

/**
 * F058 section 0.4: the composer text with `#{tag} ` added, and the caret (UTF-16) after it; null leaves the body as
 * it is (it already uses the tag, already has 5 distinct tags, or would go over 500 code points). Never replaces text.
 */
export function prefillTag(body: string, tag: string): { text: string; caret: number } | null {
  const s = typeof body === "string" ? body : "";
  if (s === "") return { text: `#${tag} `, caret: tag.length + 2 };
  if (findHashtagTokens(s).some((t) => asciiLower(t.name) === tag)) return null;
  if (distinctHashtagCount(s) >= HASHTAGS_MAX) return null;
  const last = s.charCodeAt(s.length - 1);
  const sep = last === 0x20 || last === 0x0a ? "" : " ";
  const text = `${s}${sep}#${tag} `;
  if (postLength(text) > POST_BODY_MAX) return null;
  return { text, caret: text.length };
}

/** A post is usable when it has string `id`, `body` and `createdAt` and an `author` with a string `username`. */
export function isValidPost(x: unknown): x is Post {
  if (!x || typeof x !== "object") return false;
  const p = x as Record<string, unknown>;
  if (typeof p.id !== "string" || typeof p.body !== "string" || typeof p.createdAt !== "string") return false;
  const a = p.author as Record<string, unknown> | null | undefined;
  return !!a && typeof a === "object" && typeof a.username === "string";
}

// ---------- F043/F044: posts about a game or collection ----------

/** Page size of the Posts about this game / collection sections. */
export const ATTACHED_POSTS_PER_PAGE = 5;

/** The section heading: `Posts about this game` / `Posts about this collection`. */
export function attachedPostsTitle(type: PostAttachmentType): string {
  return type === "collection" ? "Posts about this collection" : "Posts about this game";
}

/** The text left after deleting the last post: `No posts about this game yet.` / `... collection yet.` */
export function attachedPostsEmptyText(type: PostAttachmentType): string {
  return type === "collection" ? "No posts about this collection yet." : "No posts about this game yet.";
}

/** The badge on the owner's posts: `Creator` (game) / `Curator` (collection). */
export function ownerBadgeLabel(type: PostAttachmentType): string {
  return type === "collection" ? "Curator" : "Creator";
}

// ---------- F031: replies and hearts ----------

/** Replies per post (server cap; also the page maximum, so the whole thread loads in one request). */
export const POST_REPLY_CAP = 200;
export const REPLY_LINES_MESSAGE = "Replies can have at most 12 lines.";

/** `/p/{postId}?reply={replyId}`: the permalink with that reply highlighted. */
export function postReplyPath(postId: string, replyId: string): string {
  return `${postPath(postId)}?reply=${encodeURIComponent(replyId)}`;
}

/** The replies link text on a post card: `Reply`, `1 reply`, `{n} replies`. */
export function repliesLinkText(n: number): string {
  const k = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  if (k === 0) return "Reply";
  return k === 1 ? "1 reply" : `${k} replies`;
}

/** The replies link's accessible name: `Reply to the post by {name}`, `1 reply to ...`, `{n} replies to ...`. */
export function repliesLinkLabel(n: number, name: string): string {
  return `${repliesLinkText(n)} to the post by ${name}`;
}

/** The server sends the F031 fields (hearts and replyCount): show hearts and replies. */
export function hasPostSocial(post: Pick<Post, "hearts" | "replyCount"> | null | undefined): boolean {
  return !!post && typeof post.hearts === "number" && typeof post.replyCount === "number";
}

/** A reply is usable when it has string `id`, `postId`, `body`, `createdAt` and `path` and an author with a username. */
export function isValidPostReply(x: unknown): x is PostReply {
  if (!x || typeof x !== "object") return false;
  const r = x as Record<string, unknown>;
  for (const k of ["id", "postId", "body", "createdAt", "path"]) if (typeof r[k] !== "string") return false;
  const a = r.author as Record<string, unknown> | null | undefined;
  return !!a && typeof a === "object" && typeof a.username === "string";
}

// ---------- F038: images in posts (with F039 composer 2) ----------

/** Images per post (server: 0-4). */
export const POST_IMAGES_MAX = 4;
/** Code points per image description (server: 0-400 after trimming). */
export const POST_IMAGE_ALT_MAX = 400;
/** Bytes per uploaded image (2 MB, the server's IMAGE_MAX_BYTES). */
export const POST_IMAGE_MAX_BYTES = 2097152;
/** The accepted upload types (also the file input's `accept`). */
export const POST_IMAGE_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/webp"];
/** The composer hint, shown while there are no images and no attachment (spec section 0.11 item 6). */
export const POST_COMPOSER_HINT = "Add up to 4 images and attach a game or collection.";
export const POST_IMAGES_FULL_MESSAGE = "You can add up to 4 images.";
export const POST_IMAGES_FAILED_MESSAGE = "Remove or retry the images that didn't upload.";

const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp"];

function isValidPostImage(x: unknown): x is PostImage {
  if (!x || typeof x !== "object") return false;
  const i = x as Record<string, unknown>;
  for (const k of ["id", "imageUrl", "thumbUrl", "alt"]) if (typeof i[k] !== "string") return false;
  for (const k of ["width", "height"]) {
    const v = i[k];
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return false;
  }
  return true;
}

/** The post's usable images (string id, URLs and alt, positive width and height), at most 4. Absent = []. */
export function postImagesOf(post: Pick<Post, "images"> | null | undefined): PostImage[] {
  const list = post && Array.isArray(post.images) ? post.images : [];
  return list.filter(isValidPostImage).slice(0, POST_IMAGES_MAX);
}

/** A grid cell's accessible name: `View image[ {k} of {n}][: {alt}]`. */
export function postImageLabel(k: number, n: number, alt: string): string {
  const base = n === 1 ? "View image" : `View image ${k} of ${n}`;
  return alt ? `${base}: ${alt}` : base;
}

/** The lightbox `alt` when the image has no description. */
export function postImageFallbackAlt(k: number, n: number, name: string): string {
  return n === 1 ? `Image from a post by ${name}` : `Image ${k} of ${n} from a post by ${name}`;
}

/** The single-image box's aspect ratio: width / height clamped to 0.8-2 (1 for unusable sizes). */
export function singleImageRatio(width: number, height: number): number {
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) return 1;
  return Math.min(2, Math.max(0.8, width / height));
}

/**
 * null when the file may be uploaded; else the composer's message. The type must be PNG, JPEG or WebP (an empty
 * `type` falls back to the extension, case-insensitive), and the size at most {@link POST_IMAGE_MAX_BYTES}.
 */
export function checkPostImageFile(file: { name: string; type: string; size: number }): string | null {
  const name = typeof file.name === "string" && file.name ? file.name : "image";
  const type = typeof file.type === "string" ? file.type.toLowerCase() : "";
  const lower = name.toLowerCase();
  const okType = type ? POST_IMAGE_TYPES.includes(type) : IMAGE_EXTENSIONS.some((ext) => lower.endsWith(ext));
  if (!okType) return `${name} isn't a PNG, JPEG or WebP image.`;
  if (file.size > POST_IMAGE_MAX_BYTES) return `${name} is larger than 2 MB.`;
  return null;
}

/** Typed or pasted line breaks (CRLF, CR, LF) become spaces: a description is one line. */
export function normalizeAltText(raw: string): string {
  const s = typeof raw === "string" ? raw : "";
  return s.replace(/\r\n|\r|\n/g, " ");
}

/** Code points of the trimmed description (what the server's 400 rule counts). */
export function altTextLength(raw: string): number {
  return Array.from((typeof raw === "string" ? raw : "").trim()).length;
}

/**
 * null when the description passes the client character check; else {@link POST_CHARS_MESSAGE}. Every character of
 * the shared forbidden set is rejected, LF included (unlike post bodies). The 400 cap is enforced by the disabled
 * Save button, not here.
 */
export function validateAltText(raw: string): string | null {
  const s = typeof raw === "string" ? raw : "";
  for (const ch of s) {
    if (isForbiddenLabelCodePoint(ch.codePointAt(0)!)) return POST_CHARS_MESSAGE;
  }
  return null;
}

// ---------- F053: editing posts and replies ----------

/** The note in the post editor for posts with images or an attachment (spec section 0.11 item 3). */
export const EDIT_IMAGES_NOTE = "To change images or the attachment, delete the post and post it again.";
export const POST_UPDATED_TOAST = "Post updated";
export const REPLY_UPDATED_TOAST = "Reply updated";
/**
 * Help (topic `posts`, section 0.16), after the mentions entry (and, since F054, after the #tags entry that follows
 * it). F057 section 0.24: it covers comments too.
 */
export const EDIT_HELP_QUESTION = "Can I edit a post, reply or comment?";
export const EDIT_HELP_ANSWER =
  `Yes, for 24 hours after posting. Open the More actions menu (${MORE_ACTIONS_GLYPH}) on your post, reply or comment and choose Edit. You can change the text, and the descriptions of a post's images. Edited items show Edited. To change a post's images or what's attached, delete it and post it again. A comment can't be edited while comments are turned off for the game or its thread is locked. If you mention someone new, they get a notification; if you remove a mention they haven't seen yet, it disappears from their notifications.`;

/** The item was edited: `editedAt` is a non-empty string (older servers omit it: no label). */
export function isEdited(item: { editedAt?: string | null } | null | undefined): boolean {
  return !!item && typeof item.editedAt === "string" && item.editedAt.length > 0;
}

/** The Edited label's tooltip: `Edited {formatDateTime(iso)}`. */
export function editedTitle(iso: string): string {
  const when = formatDateTime(iso);
  return when ? `Edited ${when}` : "Edited";
}

/**
 * Spec section 0.4 on the client: does saving the editor change anything? True when the normalised text differs from
 * the stored body, or a description in `alts` (image id -> new alt, compared trimmed) differs from the stored one.
 * Ids that aren't among `stored.images` are ignored.
 */
export function postEditChanged(
  stored: { body: string; images?: readonly Pick<PostImage, "id" | "alt">[] | null },
  text: string,
  alts?: Readonly<Record<string, string>> | null,
): boolean {
  if (normalizePostBody(text) !== (typeof stored.body === "string" ? stored.body : "")) return true;
  return changedAlts(stored, alts).length > 0;
}

function editedTime(item: { editedAt?: string | null }): number {
  if (typeof item.editedAt !== "string" || !item.editedAt) return -Infinity;
  const t = Date.parse(item.editedAt);
  return Number.isNaN(t) ? -Infinity : t;
}

/**
 * Spec section 0.14: a card shows whichever of its prop and its locally saved copy (same id) has the later `editedAt`;
 * a tie, a missing copy or another id keep the prop (so a parent refetch with a newer edit wins).
 */
export function latestEdit<T extends { id: string; editedAt?: string | null }>(prop: T, saved: T | null | undefined): T {
  if (!saved || saved.id !== prop.id) return prop;
  return editedTime(saved) > editedTime(prop) ? saved : prop;
}

/**
 * The `EditPostRequest.images` entries: the stored images (in order) whose description in `alts` differs from the
 * stored one, with the trimmed new description.
 */
export function changedAlts(
  stored: { images?: readonly Pick<PostImage, "id" | "alt">[] | null },
  alts?: Readonly<Record<string, string>> | null,
): { id: string; alt: string }[] {
  if (!alts) return [];
  const images = Array.isArray(stored.images) ? stored.images : [];
  const out: { id: string; alt: string }[] = [];
  for (const img of images) {
    if (!Object.prototype.hasOwnProperty.call(alts, img.id)) continue;
    const next = (alts[img.id] ?? "").trim();
    if (next !== (img.alt ?? "")) out.push({ id: img.id, alt: next });
  }
  return out;
}

/** The composer's Post button state (spec section 0.11). `pending` = queued + uploading tiles. */
export function canSubmitPost(s: { length: number; ready: number; pending: number; busy: boolean; attaching: boolean }): boolean {
  if (s.length === 0 && s.ready === 0) return false;
  return !(s.length > POST_BODY_MAX || s.busy || s.attaching || s.pending > 0);
}
