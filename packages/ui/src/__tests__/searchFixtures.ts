import type { CollectionSummary, GameSummary, Page, PersonResult, SearchCounts } from "../api/types";

export function person(username: string, over: Partial<PersonResult> = {}): PersonResult {
  return {
    user: { id: `id-${username}`, username, displayName: username[0].toUpperCase() + username.slice(1), avatarUrl: null },
    bioExcerpt: "",
    games: 0,
    followers: 0,
    isFollowing: false,
    ...over,
  };
}

export function searchGame(id: string, title: string): GameSummary {
  return {
    id,
    title,
    description: "",
    tags: ["arcade"],
    owner: { id: "u9", username: "sam", displayName: "Sam", avatarUrl: null },
    thumbnailUrl: null,
    plays: 10,
    ratingAvg: 0,
    ratingCount: 0,
    published: true,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    favorites: 0,
  } as GameSummary;
}

export function searchCollection(id: string, title: string): CollectionSummary {
  return {
    id,
    title,
    description: "",
    visibility: "public",
    owner: { id: "u9", username: "sam", displayName: "Sam", avatarUrl: null },
    gameCount: 2,
    coverUrls: [],
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  } as unknown as CollectionSummary;
}

export const pageOf = <T>(items: unknown[], total = items.length, page = 1, perPage = 24): Page<T> => ({ items: items as T[], total, page, perPage });

export const counts = (games: number, people: number, collections: number, tags: number, q = "dodge"): SearchCounts => ({ q, games, people, collections, tags });
