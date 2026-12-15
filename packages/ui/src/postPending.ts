// Review 16, M1: the composer's pending (uploaded, not yet posted) image ids, per user, on this device, so uploads
// left behind by a reload, a closed tab or a crash are deleted the next time a composer mounts.
// No React. Every storage access is guarded: with storage disabled or full, this quietly does nothing.
// Note: this file is kept ASCII-only on purpose.

/** `localStorage[POST_PENDING_KEY_PREFIX + userId]`. */
export const POST_PENDING_KEY_PREFIX = "webgame.posts.pending.";

/**
 * A page keeps the `at` of its own entries fresh while its composer holds them (every
 * {@link POST_PENDING_HEARTBEAT_MS}). Another page's entries are only treated as leftovers once they are older than
 * {@link POST_PENDING_STALE_MS}, so a composer never deletes the uploads of a composer open in another tab. A page that
 * hides marks the entries it is deleting with `at: 0` (leftovers at once, should its keepalive DELETE not arrive).
 */
export const POST_PENDING_HEARTBEAT_MS = 30_000;
export const POST_PENDING_STALE_MS = 90_000;

/** More than this many entries is never legitimate (the server caps pending images at 8); keep the newest. */
const MAX_ENTRIES = 32;

export type PendingImage = {
  /** The upload id. */
  id: string;
  /** The page (document) that uploaded it; see {@link PAGE_OWNER}. */
  owner: string;
  /** Last heartbeat of the owner (ms since the epoch); 0 = the owner has gone. */
  at: number;
};

function randomId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  } catch {
    /* fall through */
  }
  return `p${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
}

/** This page's owner id (one per document load). */
export const PAGE_OWNER: string = randomId();

/** The storage key of a user's pending ids. */
export function postPendingKey(userId: string): string {
  return POST_PENDING_KEY_PREFIX + userId;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function parse(raw: string | null): PendingImage[] {
  if (raw === null) return [];
  let x: unknown;
  try {
    x = JSON.parse(raw);
  } catch {
    return [];
  }
  const items = x && typeof x === "object" && !Array.isArray(x) && (x as { v?: unknown }).v === 1 ? (x as { items?: unknown }).items : null;
  if (!Array.isArray(items)) return [];
  const out: PendingImage[] = [];
  const seen = new Set<string>();
  for (const e of items) {
    if (!e || typeof e !== "object") continue;
    const { id, owner, at } = e as Record<string, unknown>;
    if (typeof id !== "string" || !id || id.length > 100 || seen.has(id)) continue;
    if (typeof owner !== "string" || typeof at !== "number" || !Number.isFinite(at)) continue;
    seen.add(id);
    out.push({ id, owner, at });
  }
  return out.slice(-MAX_ENTRIES);
}

/** The user's pending entries (invalid data reads as none). Never throws. */
export function readPendingImages(userId: string): PendingImage[] {
  if (!userId) return [];
  try {
    return parse(storage()?.getItem(postPendingKey(userId)) ?? null);
  } catch {
    return [];
  }
}

function write(userId: string, items: PendingImage[]): void {
  const s = storage();
  if (!s) return;
  if (items.length === 0) s.removeItem(postPendingKey(userId));
  else s.setItem(postPendingKey(userId), JSON.stringify({ v: 1, items: items.slice(-MAX_ENTRIES) }));
}

/** Read, change and write back the user's entries. Never throws. */
function update(userId: string, f: (items: PendingImage[]) => PendingImage[]): void {
  if (!userId) return;
  try {
    const before = readPendingImages(userId);
    const after = f(before);
    if (after !== before) write(userId, after);
  } catch {
    /* storage unavailable or full */
  }
}

/** Records an upload of this page (after it succeeded). */
export function addPendingImage(userId: string, id: string, now: number = Date.now()): void {
  update(userId, (items) => [...items.filter((e) => e.id !== id), { id, owner: PAGE_OWNER, at: now }]);
}

/** Forgets ids (deleted on the server, already gone, or posted). The key is removed when nothing is left. */
export function removePendingImages(userId: string, ids: readonly string[]): void {
  if (!ids.length) return;
  const drop = new Set(ids);
  update(userId, (items) => (items.some((e) => drop.has(e.id)) ? items.filter((e) => !drop.has(e.id)) : items));
}

/** Refreshes this page's entries among `ids` (the heartbeat; `at` 0 = this page is going away). */
export function touchPendingImages(userId: string, ids: readonly string[], at: number = Date.now()): void {
  if (!ids.length) return;
  const mine = new Set(ids);
  update(userId, (items) =>
    items.some((e) => mine.has(e.id) && e.owner === PAGE_OWNER) ? items.map((e) => (mine.has(e.id) && e.owner === PAGE_OWNER ? { ...e, at } : e)) : items,
  );
}

/**
 * The leftovers to delete now, and when to look again (ms from now; null = no need): every entry not in `held` that
 * is this page's (its composer is gone) or that another page stopped refreshing.
 */
export function pendingLeftovers(entries: readonly PendingImage[], held: ReadonlySet<string>, now: number = Date.now()): { ids: string[]; recheckIn: number | null } {
  const ids: string[] = [];
  let recheckIn: number | null = null;
  for (const e of entries) {
    if (held.has(e.id)) continue;
    const age = now - e.at;
    if (e.owner === PAGE_OWNER || age >= POST_PENDING_STALE_MS) ids.push(e.id);
    else recheckIn = Math.min(recheckIn ?? Infinity, Math.max(0, POST_PENDING_STALE_MS - age));
  }
  return { ids, recheckIn };
}
