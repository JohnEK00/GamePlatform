// F039 (folded into F038, spec section 0.14): the composer's draft, per user, on this device.
// No React. Every storage access is guarded: with storage disabled or full, drafts quietly do nothing.
// Note: this file is kept ASCII-only on purpose.

import { normalizePostBody, parseAttachParam, type PostAttachRef } from "./posts";

/** `localStorage[POST_DRAFT_KEY_PREFIX + userId]`. */
export const POST_DRAFT_KEY_PREFIX = "webgame.posts.draft.";
/** Drafts saved longer ago than this are dropped. */
export const POST_DRAFT_MAX_AGE_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/** What is kept: the raw textarea text and the attachment. Never images or alt texts. */
export type PostDraft = {
  v: 1;
  /** The raw textarea text. */
  body: string;
  attach: PostAttachRef | null;
  /** RFC3339 */
  savedAt: string;
};

/** The storage key of a user's draft. */
export function postDraftKey(userId: string): string {
  return POST_DRAFT_KEY_PREFIX + userId;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Removes the user's draft (after a post, Discard draft, and on Log out). Never throws. */
export function clearPostDraft(userId: string): void {
  if (!userId) return;
  try {
    storage()?.removeItem(postDraftKey(userId));
  } catch {
    /* storage unavailable */
  }
}

function parseDraft(raw: string, now: number): PostDraft | null {
  let x: unknown;
  try {
    x = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!x || typeof x !== "object" || Array.isArray(x)) return null;
  const d = x as Record<string, unknown>;
  if (d.v !== 1 || typeof d.body !== "string" || typeof d.savedAt !== "string") return null;
  let attach: PostAttachRef | null = null;
  if (d.attach !== null && d.attach !== undefined) {
    const a = d.attach as Record<string, unknown>;
    if (!a || typeof a !== "object" || typeof a.type !== "string" || typeof a.id !== "string") return null;
    attach = parseAttachParam(`${a.type}:${a.id}`);
    if (!attach) return null;
  }
  const t = Date.parse(d.savedAt);
  if (Number.isNaN(t)) return null;
  if (now - t > POST_DRAFT_MAX_AGE_DAYS * DAY_MS) return null;
  return { v: 1, body: d.body, attach, savedAt: d.savedAt };
}

/**
 * The user's draft, or null. Invalid JSON, a wrong shape, `v !== 1` and drafts more than
 * {@link POST_DRAFT_MAX_AGE_DAYS} days old are removed. Never throws.
 */
export function readPostDraft(userId: string, now: number = Date.now()): PostDraft | null {
  if (!userId) return null;
  try {
    const s = storage();
    if (!s) return null;
    const raw = s.getItem(postDraftKey(userId));
    if (raw === null) return null;
    const draft = parseDraft(raw, now);
    if (!draft) s.removeItem(postDraftKey(userId));
    return draft;
  } catch {
    return null;
  }
}

/**
 * Saves the user's draft (`savedAt` = now). When the normalised text is empty and there is no attachment, the key is
 * removed instead. Never throws.
 */
export function writePostDraft(userId: string, draft: { body: string; attach: PostAttachRef | null }, now: number = Date.now()): void {
  if (!userId) return;
  try {
    const s = storage();
    if (!s) return;
    const body = typeof draft.body === "string" ? draft.body : "";
    const attach = draft.attach ? { type: draft.attach.type, id: draft.attach.id } : null;
    if (normalizePostBody(body) === "" && !attach) {
      s.removeItem(postDraftKey(userId));
      return;
    }
    const value: PostDraft = { v: 1, body, attach, savedAt: new Date(now).toISOString() };
    s.setItem(postDraftKey(userId), JSON.stringify(value));
  } catch {
    /* storage unavailable or full */
  }
}
