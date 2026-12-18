// F046: @mentions. Pure helpers (spec docs/features/F046-mentions.md section 0): the parser mirroring the server's
// `mentions::parse`, the comment-body linkifier, the composer token logic and every normative text. No React, no I/O.
// Note: this file is kept ASCII-only on purpose (non-ASCII code points are written as numbers).

import type { MentionSuggestion, UserRef } from "./api/types";

/** Distinct names considered per post, reply or comment (section 0.2). */
export const MENTIONS_MAX = 5;
/** Delay after the last input before a suggestion request (section 0.10). */
export const MENTION_SUGGEST_DEBOUNCE_MS = 150;
/** Items of `GET /api/mention-suggestions` at most. */
export const MENTION_SUGGEST_LIMIT = 8;
/** Name length (the `validate_username` rule). */
export const MENTION_NAME_MIN = 3;
export const MENTION_NAME_MAX = 24;

// ---------- Texts ----------

/** The composer hint with more than 5 distinct candidates (`p.pf-mention-hint`). */
export const MENTION_CAP_HINT = "Only the first 5 people you mention are linked and notified.";
/** The listbox's accessible name. */
export const MENTION_LIST_LABEL = "Suggested people";
/** The `Following` badge of a suggestion. */
export const MENTION_FOLLOWING_TEXT = "Following";

/** The polite announcement when the list opens or its count changes. */
export function mentionsFoundText(n: number): string {
  if (n === 1) return "1 person found. Press Enter to insert.";
  return `${n} people found. Use the up and down arrow keys to choose, and Enter to insert.`;
}

/** Help (topic `posts`, section 0.13). */
export const MENTION_HELP_QUESTION = "How do @mentions work?";
export const MENTION_HELP_ANSWER =
  "Type @ and the start of a username in a post, reply or comment, then choose a person from the list. They get a notification unless they've turned off Mentions of me in Settings, and the name links to their profile. Only the first 5 people you mention in each post, reply or comment are linked and notified. People who blocked you, or whom you blocked, aren't notified and aren't suggested.";

// ---------- The grammar (section 0.2) ----------

const AT = 0x40;
/** U+0020, U+000A, U+00A0, U+3000: the word separators (rule 4) and part of the left boundary set (rule 2). */
const SPACES: readonly number[] = [0x20, 0x0a, 0xa0, 0x3000];
/** Rule 2: the characters allowed right before the `@` (besides the start of the text). */
const LEFT_BOUNDARY: readonly number[] = [...SPACES, 0x28, 0x5b, 0x7b, 0x3c, 0x22, 0x27];

function isSpace(code: number): boolean {
  return SPACES.includes(code);
}

/** `[A-Za-z0-9_]` (a UTF-16 code unit; never part of a surrogate pair). */
export function isMentionNameChar(code: number): boolean {
  return (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code === 0x5f;
}

/** Rule 2 for an `@` at `at` (every boundary character is in the BMP, so one code unit is enough). */
function leftBoundaryOk(s: string, at: number): boolean {
  return at === 0 || LEFT_BOUNDARY.includes(s.charCodeAt(at - 1));
}

/** Rule 4: the word containing index `at` doesn't contain `://`. */
function wordHasUrl(s: string, at: number): boolean {
  let a = at;
  while (a > 0 && !isSpace(s.charCodeAt(a - 1))) a--;
  let b = at;
  while (b < s.length && !isSpace(s.charCodeAt(b))) b++;
  return s.slice(a, b).includes("://");
}

export type MentionToken = {
  /** UTF-16 index of the `@`. */
  start: number;
  /** UTF-16 index just after the name. */
  end: number;
  /** The name as typed (without the `@`). */
  name: string;
};

/** Every mention token of `body` (section 0.2 rules 1-4, in UTF-16 indices, in body order; no cap). */
export function findMentionTokens(body: string): MentionToken[] {
  const s = typeof body === "string" ? body : "";
  const out: MentionToken[] = [];
  const n = s.length;
  let i = 0;
  // One pass per word: a word with `://` has no tokens (rule 4).
  while (i < n) {
    while (i < n && isSpace(s.charCodeAt(i))) i++;
    const wordStart = i;
    while (i < n && !isSpace(s.charCodeAt(i))) i++;
    const wordEnd = i;
    if (wordEnd === wordStart) continue;
    const word = s.slice(wordStart, wordEnd);
    if (word.includes("://") || !word.includes("@")) continue;
    for (let at = wordStart; at < wordEnd; at++) {
      if (s.charCodeAt(at) !== AT || !leftBoundaryOk(s, at)) continue;
      let end = at + 1;
      while (end < n && isMentionNameChar(s.charCodeAt(end))) end++;
      const len = end - at - 1;
      if (len < MENTION_NAME_MIN || len > MENTION_NAME_MAX) continue;
      if (end < n && s.charCodeAt(end) === AT) continue;
      out.push({ start: at, end, name: s.slice(at + 1, end) });
    }
  }
  return out;
}

/** The server's `parse`: the distinct lowercased names in order of first appearance, at most {@link MENTIONS_MAX}. */
export function mentionCandidates(body: string): string[] {
  const out: string[] = [];
  for (const t of findMentionTokens(body)) {
    const lower = t.name.toLowerCase();
    if (out.includes(lower)) continue;
    if (out.length >= MENTIONS_MAX) break;
    out.push(lower);
  }
  return out;
}

/** The number of distinct names (no cap): more than {@link MENTIONS_MAX} shows the composer hint. */
export function distinctMentionCount(body: string): number {
  return new Set(findMentionTokens(body).map((t) => t.name.toLowerCase())).size;
}

// ---------- Linking (sections 0.3 and 0.4) ----------

/** lowercased username -> stored username, from a response's `mentions` (malformed entries are ignored). */
export function mentionMap(mentions: readonly UserRef[] | null | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!Array.isArray(mentions)) return map;
  for (const u of mentions) {
    if (!u || typeof u !== "object" || typeof u.username !== "string" || !u.username) continue;
    const key = u.username.toLowerCase();
    if (!map.has(key)) map.set(key, u.username);
  }
  return map;
}

/** A resolved token: `text` as typed (with the `@`), `username` as stored. */
export type ResolvedMention = { start: number; end: number; text: string; username: string };

/** The tokens of `body` whose name is in `mentions` (case-insensitive), in body order. */
export function resolvedMentions(body: string, mentions: readonly UserRef[] | null | undefined): ResolvedMention[] {
  const map = mentionMap(mentions);
  if (map.size === 0) return [];
  const s = typeof body === "string" ? body : "";
  const out: ResolvedMention[] = [];
  for (const t of findMentionTokens(s)) {
    const username = map.get(t.name.toLowerCase());
    if (username) out.push({ start: t.start, end: t.end, text: s.slice(t.start, t.end), username });
  }
  return out;
}

export type MentionSegment = { type: "text"; text: string } | { type: "mention"; text: string; username: string };

/**
 * Comment bodies (section 0.4): text and `mention` segments only (comments never link URLs). A token links when its
 * lowercased name matches a `mentions` entry; everything else stays text. Adjacent text is merged.
 */
export function linkifyMentions(body: string, mentions: readonly UserRef[] | null | undefined): MentionSegment[] {
  const s = typeof body === "string" ? body : "";
  const out: MentionSegment[] = [];
  let pos = 0;
  for (const m of resolvedMentions(s, mentions)) {
    if (m.start > pos) out.push({ type: "text", text: s.slice(pos, m.start) });
    out.push({ type: "mention", text: m.text, username: m.username });
    pos = m.end;
  }
  if (pos < s.length) out.push({ type: "text", text: s.slice(pos) });
  return out;
}

/** The profile route a mention links to: `/u/{username}` (the stored name, encoded). */
export function mentionPath(username: string): string {
  return `/u/${encodeURIComponent(username)}`;
}

// ---------- The composer (section 0.10) ----------

export type MentionQuery = {
  /** UTF-16 index of the `@`. */
  start: number;
  /** The 1-24 name characters between the `@` and the caret. */
  query: string;
};

/**
 * The autocomplete trigger at a collapsed caret: the text before the caret ends with `@` + 1-24 name characters, that
 * `@` passes rules 2 and 4, and the character after the caret isn't a name character. null otherwise (just `@` opens
 * nothing). The IME and selection checks are the component's.
 */
export function mentionQueryAt(text: string, caret: number): MentionQuery | null {
  const s = typeof text === "string" ? text : "";
  if (!Number.isInteger(caret) || caret < 0 || caret > s.length) return null;
  if (caret < s.length && isMentionNameChar(s.charCodeAt(caret))) return null;
  let at = caret;
  while (at > 0 && isMentionNameChar(s.charCodeAt(at - 1))) at--;
  const len = caret - at;
  if (len < 1 || len > MENTION_NAME_MAX) return null;
  const start = at - 1;
  if (start < 0 || s.charCodeAt(start) !== AT) return null;
  if (!leftBoundaryOk(s, start) || wordHasUrl(s, start)) return null;
  return { start, query: s.slice(at, caret) };
}

/**
 * Replaces `@{typed}` (from `start` to `caret`) with `@{username} `. The space is skipped when the next character is
 * already whitespace. The caret goes right after the insertion.
 */
export function applyMention(text: string, start: number, caret: number, username: string): { text: string; caret: number } {
  const s = typeof text === "string" ? text : "";
  const before = s.slice(0, start);
  const after = s.slice(caret);
  const next = after.charAt(0);
  const space = next !== "" && /\s/.test(next) ? "" : " ";
  const inserted = `@${username}${space}`;
  return { text: before + inserted + after, caret: before.length + inserted.length };
}

/** A usable suggestion: a user with non-empty string `id` and `username`. */
export function isValidMentionSuggestion(x: unknown): x is MentionSuggestion {
  if (!x || typeof x !== "object") return false;
  const u = (x as { user?: unknown }).user as Record<string, unknown> | null | undefined;
  if (!u || typeof u !== "object") return false;
  return typeof u.id === "string" && !!u.id && typeof u.username === "string" && !!u.username;
}
