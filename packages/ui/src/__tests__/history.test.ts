// F043: history.ts pure helpers. Kept ASCII-only.
import { describe, expect, it } from "vitest";
import {
  CONTINUE_PLAYING_SIZE,
  isUpdatedSincePlayed,
  isValidPlayHistoryItem,
  PLAY_HISTORY_LINK_LABEL,
  PLAY_HISTORY_PATH,
  PLAY_HISTORY_PER_PAGE,
  playedText,
  removedText,
} from "../history";
import { game } from "./collectionFixtures";

const ok = { game: game("g1", "Kiln Clash"), lastPlayedAt: "2026-11-01T10:00:00.000Z", updatedSincePlayed: true };

describe("history.ts constants", () => {
  it("has the spec values", () => {
    expect(PLAY_HISTORY_PATH).toBe("/me/history");
    expect(CONTINUE_PLAYING_SIZE).toBe(4);
    expect(PLAY_HISTORY_PER_PAGE).toBe(24);
    expect(PLAY_HISTORY_LINK_LABEL).toBe(`Play history ${String.fromCodePoint(0x2192)}`);
  });
});

describe("isValidPlayHistoryItem", () => {
  it("accepts a full item", () => {
    expect(isValidPlayHistoryItem(ok)).toBe(true);
  });
  it("accepts a non-boolean or missing updatedSincePlayed (read as false)", () => {
    const a = { ...ok, updatedSincePlayed: "yes" };
    const b: Record<string, unknown> = { ...ok };
    delete b.updatedSincePlayed;
    expect(isValidPlayHistoryItem(a)).toBe(true);
    expect(isValidPlayHistoryItem(b)).toBe(true);
    expect(isUpdatedSincePlayed(a)).toBe(false);
    expect(isUpdatedSincePlayed(b)).toBe(false);
    expect(isUpdatedSincePlayed(ok)).toBe(true);
  });
  it("rejects junk", () => {
    expect(isValidPlayHistoryItem(null)).toBe(false);
    expect(isValidPlayHistoryItem("x")).toBe(false);
    expect(isValidPlayHistoryItem({ lastPlayedAt: ok.lastPlayedAt })).toBe(false);
    expect(isValidPlayHistoryItem({ ...ok, game: null })).toBe(false);
    expect(isValidPlayHistoryItem({ ...ok, game: { ...ok.game, id: 1 } })).toBe(false);
    expect(isValidPlayHistoryItem({ ...ok, game: { ...ok.game, title: null } })).toBe(false);
    expect(isValidPlayHistoryItem({ ...ok, game: { ...ok.game, owner: null } })).toBe(false);
    expect(isValidPlayHistoryItem({ ...ok, game: { ...ok.game, owner: { id: "u1" } } })).toBe(false);
    expect(isValidPlayHistoryItem({ ...ok, lastPlayedAt: 123 })).toBe(false);
    expect(isValidPlayHistoryItem({ ...ok, lastPlayedAt: undefined })).toBe(false);
  });
});

describe("playedText / removedText", () => {
  it("formats the played line", () => {
    expect(playedText(new Date().toISOString())).toBe("Played just now");
    expect(playedText(new Date(Date.now() - 2 * 86400_000 - 1000).toISOString())).toBe("Played 2 days ago");
    // Future times clamp to just now.
    expect(playedText(new Date(Date.now() + 3600_000).toISOString())).toBe("Played just now");
  });
  it("is empty for junk", () => {
    expect(playedText("not a date")).toBe("");
    expect(playedText("")).toBe("");
    expect(playedText(undefined)).toBe("");
    expect(playedText(null)).toBe("");
  });
  it("announces a removal", () => {
    expect(removedText("Kiln Clash")).toBe("Removed Kiln Clash from your play history.");
  });
});
