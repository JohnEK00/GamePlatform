// F054: #tags in posts. Pure helpers (spec docs/features/F054-hashtags-in-posts.md section 0): the grammar mirroring
// the server's `hashtags::parse`, the composer trigger and insert, and every normative text. No React, no I/O.
// Note: this file is kept ASCII-only on purpose (non-ASCII code points are written as numbers).

import type { TagCount } from "./api/types";

/** Distinct tags linked (and listed) per post or reply (section 0.1). */
export const HASHTAGS_MAX = 5;
/** Name length (section 0.1 rule 4). */
export const HASHTAG_MIN = 2;
export const HASHTAG_MAX = 24;
/** Items of `GET /api/tag-suggestions` at most. */
export const TAG_SUGGEST_LIMIT = 8;

// ---------- Texts ----------

/** The composer hint with more than 5 distinct candidates (`p.pf-mention-hint`, section 0.10). */
export const TAG_CAP_HINT = "Only the first 5 #tags are linked.";
/** The tag listbox's accessible name. */
export const TAG_LIST_LABEL = "Suggested tags";

/** The polite announcement when the tag list opens or its count changes. */
export function tagsFoundText(n: number): string {
  if (n === 1) return "1 tag found. Press Enter to insert.";
  return `${n} tags found. Use the up and down arrow keys to choose, and Enter to insert.`;
}

/** A suggestion's game count: `1 game` / `{n} games` (en-US grouping). */
export function tagSuggestionCountText(n: number): string {
  const k = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  return k === 1 ? "1 game" : `${k.toLocaleString("en-US")} games`;
}

/** Help (topic `posts`, section 0.12), directly after the mentions entry. */
export const HASHTAG_HELP_QUESTION = "How do #tags work in posts?";
export const HASHTAG_HELP_ANSWER =
  "Type # and a word in a post or reply, like #puzzle, and it links to that tag's page. Posts with #tags are listed under Posts on the tag's page, newest first; replies aren't listed. A tag has 2 to 24 letters, digits, hyphens or underscores, with at least one letter. Only the first 5 different #tags in each post or reply are linked. While you type, game tags that match are suggested. On a tag's page, Post with #tag opens your composer with the tag already typed. Follow a tag on its page to see new posts and games with it in your feed; Settings lists the tags you follow.";

// ---------- The grammar (section 0.1) ----------

const HASH = 0x23;
const AT = 0x40;
const HYPHEN = 0x2d;
const UNDERSCORE = 0x5f;
/** U+0020, U+000A, U+00A0, U+3000: the word separators (rule 5) and part of the left boundary set (rule 2). */
const SPACES: readonly number[] = [0x20, 0x0a, 0xa0, 0x3000];
/** Rule 2: the characters allowed right before the `#` (besides the start of the text): the F046 set. */
const LEFT_BOUNDARY: readonly number[] = [...SPACES, 0x28, 0x5b, 0x7b, 0x3c, 0x22, 0x27];
/** Rule 3: Latin letters outside ASCII (U+00C0-U+024F) end no run; U+00D7 and U+00F7 are signs, not letters. */
const LATIN_FROM = 0xc0;
const LATIN_TO = 0x24f;
const LATIN_NOT_LETTERS: readonly number[] = [0xd7, 0xf7];

function isSpace(code: number): boolean {
  return SPACES.includes(code);
}

/** `[A-Za-z0-9_-]` (a UTF-16 code unit; never part of a surrogate pair). */
export function isHashtagNameChar(code: number): boolean {
  return isAsciiLetter(code) || (code >= 0x30 && code <= 0x39) || code === UNDERSCORE || code === HYPHEN;
}

function isAsciiLetter(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

/** Rule 2 for a `#` at `at` (every boundary character is in the BMP, so one code unit is enough). */
function leftBoundaryOk(s: string, at: number): boolean {
  return at === 0 || LEFT_BOUNDARY.includes(s.charCodeAt(at - 1));
}

/** Rule 3 for the code unit right after a run (`NaN` past the end passes). */
function rightBoundaryOk(code: number): boolean {
  if (Number.isNaN(code)) return true;
  if (code === HASH || code === AT) return false;
  return !(code >= LATIN_FROM && code <= LATIN_TO && !LATIN_NOT_LETTERS.includes(code));
}

/** Rule 5: the word containing index `at` doesn't contain `://`. */
function wordHasUrl(s: string, at: number): boolean {
  let a = at;
  while (a > 0 && !isSpace(s.charCodeAt(a - 1))) a--;
  let b = at;
  while (b < s.length && !isSpace(s.charCodeAt(b))) b++;
  return s.slice(a, b).includes("://");
}

/** Rule 4: the run without trailing `-` / `_`, when it is 2-24 characters with at least one ASCII letter; else null. */
function nameOfRun(run: string): string | null {
  let end = run.length;
  while (end > 0 && (run.charCodeAt(end - 1) === HYPHEN || run.charCodeAt(end - 1) === UNDERSCORE)) end--;
  if (end < HASHTAG_MIN || end > HASHTAG_MAX) return null;
  const name = run.slice(0, end);
  for (let i = 0; i < name.length; i++) if (isAsciiLetter(name.charCodeAt(i))) return name;
  return null;
}

/** ASCII lowercase (`A`-`Z` only; names are ASCII, so this never changes a length). F058: exported. */
export function asciiLower(s: string): string {
  return s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

export type HashtagToken = {
  /** UTF-16 index of the `#`. */
  start: number;
  /** UTF-16 index just after the name (trailing `-` / `_` of the run are not part of the token). */
  end: number;
  /** The name as typed (without the `#`). */
  name: string;
};

/** Every #tag token of `body` (section 0.1 rules 1-5, in UTF-16 indices, in body order; no cap). */
export function findHashtagTokens(body: string): HashtagToken[] {
  const s = typeof body === "string" ? body : "";
  const out: HashtagToken[] = [];
  const n = s.length;
  let i = 0;
  // One pass per word: a word with `://` has no tokens (rule 5).
  while (i < n) {
    while (i < n && isSpace(s.charCodeAt(i))) i++;
    const wordStart = i;
    while (i < n && !isSpace(s.charCodeAt(i))) i++;
    const wordEnd = i;
    if (wordEnd === wordStart) continue;
    const word = s.slice(wordStart, wordEnd);
    if (word.includes("://") || !word.includes("#")) continue;
    for (let at = wordStart; at < wordEnd; at++) {
      if (s.charCodeAt(at) !== HASH || !leftBoundaryOk(s, at)) continue;
      let end = at + 1;
      while (end < n && isHashtagNameChar(s.charCodeAt(end))) end++;
      if (!rightBoundaryOk(end < n ? s.charCodeAt(end) : NaN)) continue;
      const name = nameOfRun(s.slice(at + 1, end));
      if (name === null) continue;
      out.push({ start: at, end: at + 1 + name.length, name });
    }
  }
  return out;
}

/** The server's `parse`: the distinct lowercased tags in order of first appearance, at most {@link HASHTAGS_MAX}. */
export function hashtagCandidates(body: string): string[] {
  const out: string[] = [];
  for (const t of findHashtagTokens(body)) {
    const tag = asciiLower(t.name);
    if (out.includes(tag)) continue;
    if (out.length >= HASHTAGS_MAX) break;
    out.push(tag);
  }
  return out;
}

/** The number of distinct tags (no cap): more than {@link HASHTAGS_MAX} shows the composer hint. */
export function distinctHashtagCount(body: string): number {
  return new Set(findHashtagTokens(body).map((t) => asciiLower(t.name))).size;
}

/** A valid tag name (the server's `is_tag`): parsing `#` + `tag` gives exactly `[tag]`. */
export function isHashtag(tag: string): boolean {
  if (typeof tag !== "string" || tag === "") return false;
  const c = hashtagCandidates(`#${tag}`);
  return c.length === 1 && c[0] === tag;
}

// ---------- The composer (section 0.10) ----------

export type HashtagQuery = {
  /** UTF-16 index of the `#`. */
  start: number;
  /** The 1-24 characters of `[A-Za-z0-9_-]` between the `#` and the caret. */
  query: string;
};

/**
 * The suggestion trigger at a collapsed caret: the text before the caret ends with `#` + 1-24 characters of
 * `[A-Za-z0-9_-]`, that `#` passes rules 2 and 5, and the character after the caret isn't in `[A-Za-z0-9_-]`. null
 * otherwise (just `#` opens nothing). The IME, focus and selection checks are the hook's.
 */
export function hashtagQueryAt(text: string, caret: number): HashtagQuery | null {
  const s = typeof text === "string" ? text : "";
  if (!Number.isInteger(caret) || caret < 0 || caret > s.length) return null;
  if (caret < s.length && isHashtagNameChar(s.charCodeAt(caret))) return null;
  let at = caret;
  while (at > 0 && isHashtagNameChar(s.charCodeAt(at - 1))) at--;
  const len = caret - at;
  if (len < 1 || len > HASHTAG_MAX) return null;
  const start = at - 1;
  if (start < 0 || s.charCodeAt(start) !== HASH) return null;
  if (!leftBoundaryOk(s, start) || wordHasUrl(s, start)) return null;
  return { start, query: s.slice(at, caret) };
}

/**
 * Replaces `#{typed}` (from `start` to `caret`) with `#{tag} ` (the tag in lowercase). The space is skipped when the
 * next character is already whitespace. The caret goes right after the insertion.
 */
export function applyHashtag(text: string, start: number, caret: number, tag: string): { text: string; caret: number } {
  const s = typeof text === "string" ? text : "";
  const before = s.slice(0, start);
  const after = s.slice(caret);
  const next = after.charAt(0);
  const space = next !== "" && /\s/.test(next) ? "" : " ";
  const inserted = `#${asciiLower(tag)}${space}`;
  return { text: before + inserted + after, caret: before.length + inserted.length };
}

/** A usable suggestion: a non-empty string `tag` that is a valid tag name, and a finite number `count`. */
export function isValidTagSuggestion(x: unknown): x is TagCount {
  if (!x || typeof x !== "object") return false;
  const t = x as Record<string, unknown>;
  return typeof t.tag === "string" && t.tag !== "" && isHashtag(t.tag) && typeof t.count === "number" && Number.isFinite(t.count);
}
