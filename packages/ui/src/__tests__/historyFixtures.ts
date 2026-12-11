import type { PlayHistoryItem } from "../api/types";
import { game } from "./collectionFixtures";

export const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

/** F043: a play history item for `game(id, title)` played an hour ago. */
export const historyItem = (id: string, title: string, over: Partial<PlayHistoryItem> = {}): PlayHistoryItem => ({
  game: game(id, title),
  lastPlayedAt: hoursAgo(1),
  updatedSincePlayed: false,
  ...over,
});
