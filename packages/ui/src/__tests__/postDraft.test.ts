// F039 (folded into F038, spec section 0.14): device drafts. Kept ASCII-only.
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearPostDraft, POST_DRAFT_KEY_PREFIX, POST_DRAFT_MAX_AGE_DAYS, postDraftKey, readPostDraft, writePostDraft } from "../postDraft";

const NOW = Date.parse("2026-12-13T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("postDraft", () => {
  it("the key and the max age", () => {
    expect(POST_DRAFT_KEY_PREFIX).toBe("webgame.posts.draft.");
    expect(POST_DRAFT_MAX_AGE_DAYS).toBe(30);
    expect(postDraftKey("u7")).toBe("webgame.posts.draft.u7");
  });

  it("write, read and clear", () => {
    writePostDraft("u7", { body: "Half a thought\n", attach: { type: "game", id: "g1" } }, NOW);
    expect(JSON.parse(localStorage.getItem("webgame.posts.draft.u7")!)).toEqual({
      v: 1,
      body: "Half a thought\n",
      attach: { type: "game", id: "g1" },
      savedAt: "2026-12-13T12:00:00.000Z",
    });
    expect(readPostDraft("u7", NOW + 1000)).toEqual({ v: 1, body: "Half a thought\n", attach: { type: "game", id: "g1" }, savedAt: "2026-12-13T12:00:00.000Z" });
    clearPostDraft("u7");
    expect(localStorage.getItem("webgame.posts.draft.u7")).toBeNull();
    expect(readPostDraft("u7", NOW)).toBeNull();
  });

  it("an empty normalised text with no attachment removes the key", () => {
    writePostDraft("u7", { body: "x", attach: null }, NOW);
    writePostDraft("u7", { body: "  \r\n ", attach: null }, NOW);
    expect(localStorage.getItem("webgame.posts.draft.u7")).toBeNull();
    // An attachment alone is kept.
    writePostDraft("u7", { body: "", attach: { type: "collection", id: "c1" } }, NOW);
    expect(readPostDraft("u7", NOW)!.attach).toEqual({ type: "collection", id: "c1" });
  });

  it.each([
    ["invalid JSON", "{nope"],
    ["an array", "[]"],
    ["a wrong body type", JSON.stringify({ v: 1, body: 5, attach: null, savedAt: "2026-12-13T00:00:00Z" })],
    ["a wrong attach shape", JSON.stringify({ v: 1, body: "x", attach: { type: "user", id: "u1" }, savedAt: "2026-12-13T00:00:00Z" })],
    ["an attach without id", JSON.stringify({ v: 1, body: "x", attach: { type: "game" }, savedAt: "2026-12-13T00:00:00Z" })],
    ["a bad savedAt", JSON.stringify({ v: 1, body: "x", attach: null, savedAt: "yesterday" })],
    ["v: 2", JSON.stringify({ v: 2, body: "x", attach: null, savedAt: "2026-12-13T00:00:00Z" })],
  ])("%s is removed", (_name, raw) => {
    localStorage.setItem("webgame.posts.draft.u7", raw);
    expect(readPostDraft("u7", NOW)).toBeNull();
    expect(localStorage.getItem("webgame.posts.draft.u7")).toBeNull();
  });

  it("31 days old is removed; 29 days old is kept", () => {
    writePostDraft("u7", { body: "old", attach: null }, NOW - 31 * DAY);
    expect(readPostDraft("u7", NOW)).toBeNull();
    expect(localStorage.getItem("webgame.posts.draft.u7")).toBeNull();
    writePostDraft("u7", { body: "recent", attach: null }, NOW - 29 * DAY);
    expect(readPostDraft("u7", NOW)!.body).toBe("recent");
  });

  it("localStorage throwing on every call: read gives null and write and clear don't throw", () => {
    const boom = () => {
      throw new Error("SecurityError");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(boom);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(boom);
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(boom);
    expect(readPostDraft("u7", NOW)).toBeNull();
    expect(() => writePostDraft("u7", { body: "x", attach: null }, NOW)).not.toThrow();
    expect(() => writePostDraft("u7", { body: "", attach: null }, NOW)).not.toThrow();
    expect(() => clearPostDraft("u7")).not.toThrow();
  });

  it("the key is per user", () => {
    writePostDraft("u7", { body: "Mia's", attach: null }, NOW);
    writePostDraft("u8", { body: "Leo's", attach: null }, NOW);
    expect(readPostDraft("u7", NOW)!.body).toBe("Mia's");
    expect(readPostDraft("u8", NOW)!.body).toBe("Leo's");
    clearPostDraft("u7");
    expect(readPostDraft("u7", NOW)).toBeNull();
    expect(readPostDraft("u8", NOW)!.body).toBe("Leo's");
  });
});
