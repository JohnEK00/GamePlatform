# REST API contract (v1)

Base URL: `{API}` (default `http://localhost:8080`). All JSON endpoints live under `/api`. JSON bodies, `camelCase` field names.
Auth: `Authorization: Bearer <jwt>` (HS256, 7-day expiry). 🔒 = auth required, 🔓 = auth optional (adds personalised fields).

## Errors
Non-2xx responses: `{ "error": { "code": "string", "message": "human readable" } }`
Codes: `bad_request` 400, `validation` 422, `unauthorized` 401, `forbidden` 403, `not_found` 404, `conflict` 409, `payload_too_large` 413, `internal` 500, `unavailable` 503 (e.g. engine runtime not built).

## Types
```ts
type UserRef   = { id: string; username: string; displayName: string; avatarUrl: string | null }
type User      = UserRef & { bio: string; createdAt: string /*RFC3339*/ }
type AuthResponse = { token: string; user: User }

type GameSummary = {
  id: string; title: string; description: string; tags: string[];
  owner: UserRef; thumbnailUrl: string | null;   // absolute path e.g. "/media/thumbnails/{id}.png?v=3"
  plays: number; ratingAvg: number; ratingCount: number;
  published: boolean; createdAt: string; updatedAt: string;
}
type Game = GameSummary & {
  width: number; height: number;   // from game.json
  version: number;                 // increments on each bundle upload
  entry: string;                   // from game.json
  playUrl: string;                 // "/play/{id}"
  myRating: number | null;         // 🔓 only when authed
  isOwner: boolean;                // 🔓
}
type Page<T> = { items: T[]; total: number; page: number; perPage: number }
type Comment = { id: string; gameId: string; author: UserRef; body: string; createdAt: string }
type Score   = { id: string; user: UserRef; score: number; createdAt: string; rank: number }
type TagCount = { tag: string; count: number }
```
IDs are UUID v4 strings. Usernames: 3–24 chars `[a-zA-Z0-9_]`, unique case-insensitive. Password ≥ 8 chars.

## Auth
| Method | Path | Body | Response |
|---|---|---|---|
| POST | /api/auth/register | `{username, email, password}` | 201 `AuthResponse` (409 if taken) |
| POST | /api/auth/login | `{login /*username or email*/, password}` | 200 `AuthResponse` (401 on bad creds) |
| GET 🔒 | /api/auth/me | – | `User` |

## Users
| Method | Path | Body | Response |
|---|---|---|---|
| GET | /api/users/{username} | – | `{ user: User, games: GameSummary[] }` (published only unless it's you) |
| PATCH 🔒 | /api/users/me | `{displayName?, bio?}` | `User` |
| PUT 🔒 | /api/users/me/avatar | multipart `avatar` (png/jpg/webp ≤ 2MB) | `User` |

## Games
| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET 🔓 | /api/games | `?q=&tag=&owner=&sort=new\|popular\|top&page=1&perPage=24` (perPage max 100) | `Page<GameSummary>` (published only; `owner=me` → your games incl. unpublished) |
| GET 🔓 | /api/games/{id} | – | `Game` (unpublished → 404 unless owner) |
| POST 🔒 | /api/games | multipart: `title` (1–80), `description` (≤ 5000), `tags` (comma-separated, ≤ 8, each ≤ 24, lowercased), `published` ("true"/"false", default true), `bundle` (zip, required, ≤ 50MB), `thumbnail` (optional png/jpg/webp ≤ 2MB) | 201 `Game` |
| PATCH 🔒 owner | /api/games/{id} | `{title?, description?, tags?: string[], published?}` | `Game` |
| PUT 🔒 owner | /api/games/{id}/bundle | multipart `bundle` | `Game` (version+1) |
| PUT 🔒 owner | /api/games/{id}/thumbnail | multipart `thumbnail` | `Game` |
| DELETE 🔒 owner | /api/games/{id} | – | 204 (removes files too) |
| POST 🔒 owner | /api/games/{id}/preview-token | – | `{ token, expiresAt }` — JWT valid 10 min, claims `{scope:"preview", gid:id, sub}`; ONLY usable for `/play/{id}?token=` |
| POST | /api/games/{id}/play | – | `{ plays: number }` |
| PUT 🔒 | /api/games/{id}/rating | `{ score: 1..5 }` | `{ ratingAvg, ratingCount, myRating }` |
| DELETE 🔒 | /api/games/{id}/rating | – | `{ ratingAvg, ratingCount, myRating: null }` |
| GET | /api/games/{id}/comments | `?page=&perPage=` | `Page<Comment>` newest first |
| POST 🔒 | /api/games/{id}/comments | `{ body }` (1–2000) | 201 `Comment` |
| DELETE 🔒 | /api/comments/{id} | – (comment author or game owner) | 204 |
| GET | /api/games/{id}/scores | `?limit=10` (max 100) | `Score[]` best score per user, desc |
| POST 🔒 | /api/games/{id}/scores | `{ score: number }` (finite, integer-ish i64) | 201 `Score` |
| GET | /api/tags | – | `TagCount[]` top 50 |
| GET | /api/health | – | `{ status: "ok", version }` |

## Non-API routes (all with `Access-Control-Allow-Origin: *`)
| Path | What |
|---|---|
| GET /play/{id} | Player HTML page (see GAME_FORMAT.md). `?v=` ignored. Unpublished games → 404 unless `?token=` is a valid **preview-scoped** token for this game id (session tokens are rejected there, so the owner's real JWT never enters the untrusted iframe). |
| GET /runtime/engine.js | Built engine (`packages/engine/dist/engine.js`, path from env `ENGINE_DIST`) |
| GET /games/{id}/files/{*path} | Extracted bundle files of the current version, correct MIME types, `Cache-Control: no-cache`, `CSP: sandbox`, `nosniff`. Served without auth even for unpublished games (the preview iframe can't send credentials); ids are unguessable UUIDs. |
| GET /media/thumbnails/{file}, /media/avatars/{file} | Uploaded images |

When `WEB_DIST` is set, any GET not matched above (including `/games/{id}` and `/games/{id}/edit`, which are SPA routes) falls back to `index.html`. Only `/games/{id}/files/*` is backend-owned under `/games`.

## CORS
`/api/*`: allow any origin listed in env `CORS_ORIGINS` (comma list; default `http://localhost:5173,http://localhost:1420,http://tauri.localhost,tauri://localhost`), methods GET/POST/PUT/PATCH/DELETE, headers Authorization + Content-Type.

## Backend env
`PORT` (8080), `DATABASE_URL` (`sqlite://data/webgame.db?mode=rwc`), `DATA_DIR` (`data`), `JWT_SECRET` (dev default with a warning), `ENGINE_DIST` (`../packages/engine/dist`), `WEB_DIST` (optional; serve SPA), `CORS_ORIGINS`, `ADMIN_USERNAMES` (comma list; register those accounts BEFORE listing them, or anyone can claim an unregistered name), `RATE_LIMIT` (`off` disables), `TRUST_PROXY` (number of trusted reverse-proxy hops; `true` = 1; client IP = n-th X-Forwarded-For entry from the right), `PUBLIC_ORIGIN` (optional, e.g. `https://arcade.example.com`; when set, `/play` uses it as `{ORIGIN}` instead of the request `Host` header — recommended in production).


---

# v2 additions

All v1 rules apply (camelCase, error shape, auth markers). New error code: `rate_limited` 429 (with `Retry-After` header, seconds).

## Changed types
```ts
type User = UserRef & { bio: string; createdAt: string; role: "user" | "admin" }   // + role
type GameSummary = { ...v1, favorites: number }                                     // + favorites
type Game = { ...v1, isFavorite: boolean /*🔓, false when anon*/, achievements: AchievementDef[] }
type AchievementDef = { id: string; name: string; description: string; iconUrl: string | null /* server-relative */ }
```
Admins are users whose username is listed in env `ADMIN_USERNAMES` (comma list, case-insensitive), applied at startup and on register.

## Favorites
| Method | Path | Body | Response |
|---|---|---|---|
| PUT 🔒 | /api/games/{id}/favorite | – | `{ favorited: true, favorites: number }` (idempotent) |
| DELETE 🔒 | /api/games/{id}/favorite | – | `{ favorited: false, favorites: number }` |
| GET 🔒 | /api/users/me/favorites | `?page=&perPage=` | `Page<GameSummary>` newest favorite first |

`GET /api/games` gains `sort=favorites`.

## Achievements (definitions come from game.json, see GAME_FORMAT.md)
```ts
type GameAchievement = AchievementDef & { unlockedBy: number; unlockedAt: string | null /*🔓 mine*/ }
type UserAchievement = AchievementDef & { gameId: string; gameTitle: string; unlockedAt: string }
```
| Method | Path | Body | Response |
|---|---|---|---|
| GET 🔓 | /api/games/{id}/achievements | – | `GameAchievement[]` in game.json order |
| POST 🔒 | /api/games/{id}/achievements/{achievementId} | – | `{ achievement: UserAchievement, new: boolean }` (404 if the id is not defined by the CURRENT version; idempotent) |
| GET | /api/users/{username}/achievements | `?limit=50` (max 100) | `UserAchievement[]` most recent first |

## Cloud saves (per user per game, max 256KB JSON object)
| Method | Path | Body | Response |
|---|---|---|---|
| GET 🔒 | /api/games/{id}/save | – | `{ data: object or null, updatedAt: string or null }` |
| PUT 🔒 | /api/games/{id}/save | `{ data: object }` | `{ updatedAt }` (413 if > 256KB, 422 if not a plain object) |
| DELETE 🔒 | /api/games/{id}/save | – | 204 |

## Analytics (plays are now also recorded as events with a UTC date)
```ts
type DailyPlays = { date: string /*YYYY-MM-DD UTC*/; plays: number }   // always 30 entries, oldest first, zero-filled
type CreatorStats = { totals: { games: number; published: number; plays: number; favorites: number; comments: number; ratingCount: number; ratingAvg: number /*weighted across games, 0 if none*/ }; daily: DailyPlays[] }
type GameStats = { plays: number; favorites: number; comments: number; uniquePlayers: number /*distinct users with a score, save or achievement*/; daily: DailyPlays[] }
```
| Method | Path | Response |
|---|---|---|
| GET 🔒 | /api/users/me/stats | `CreatorStats` |
| GET 🔒 owner | /api/games/{id}/stats | `GameStats` |

## Moderation
```ts
type ReportReason = "spam" | "offensive" | "broken" | "copyright" | "other"
type Report = { id: string; targetType: "game" | "comment"; targetId: string; targetPreview: string /*game title or first 140 chars of comment*/; targetGameId: string; reason: ReportReason; details: string; reporter: UserRef; status: "open" | "resolved"; resolution: "dismiss" | "unpublish" | "delete" | null; createdAt: string; resolvedAt: string | null }
```
| Method | Path | Body | Response |
|---|---|---|---|
| POST 🔒 | /api/reports | `{ targetType, targetId, reason, details? (max 1000) }` | 201 `Report` (409 if the same user already has an open report on that target) |
| GET 🔒 admin | /api/admin/reports | `?status=open or resolved&page=&perPage=` | `Page<Report>` |
| POST 🔒 admin | /api/admin/reports/{id}/resolve | `{ action: "dismiss" / "unpublish" / "delete" }` | `Report` (unpublish only valid for games; delete removes the game/comment; resolves all open reports on the same target) |

Non-admins get 403 on /api/admin/*.

## Rate limits
Per client IP for anonymous requests, per user id when authed; in-memory token buckets.
- login + register: 10/min per IP
- game create + bundle replace: 20/hour
- comments: 30 per 10 min
- reports: 10/hour
- score submit: 60/min
- save PUT: 60/min

Exceeding → 429 `rate_limited` + `Retry-After`. Disable with `RATE_LIMIT=off` (tests).

## Studio player
`GET /play/studio`: player HTML for unsaved projects (same CSP/sandbox headers as /play/{id}, `Access-Control-Allow-Origin: *`). See GAME_FORMAT.md "Studio protocol".


---

## F001 additions

Leaderboards 2.0 (spec: `docs/features/F001-leaderboards-2.md`). All earlier rules apply.

### Types
```ts
type LeaderboardPeriod = "day" | "week" | "all"
type LeaderboardConfig = {
  order: "desc" | "asc";        // "desc": higher is better (default); "asc": lower is better
  format: "number" | "time";    // "time": score is milliseconds (default "number")
  label: string;                // column label, "" = UI default; max 24 chars
}
type Game = { ...v2, leaderboard: LeaderboardConfig }   // + leaderboard (from game.json; defaults when absent)

type Leaderboard = {
  period: LeaderboardPeriod;
  periodStart: string | null;   // RFC3339 UTC (ms, "Z"), inclusive; null for "all"
  periodEnd: string | null;     // RFC3339 UTC, exclusive; null for "all"
  config: LeaderboardConfig;
  entries: Score[];             // each user's best score inside the window, best first; Score.rank = rank in this window
  totalPlayers: number;         // distinct users with >= 1 score in the window
  me: Score | null;             // 🔓 the viewer's best in the window with its rank; null if anonymous or no score
}

type ScoreSubmitResult = Score & {   // superset of v1 Score; `rank` keeps its v1 meaning (all-time rank of THIS score among other users' bests)
  personalBest: boolean;             // true if this is the user's first score, or strictly better than their previous all-time best (per order)
  ranks: { day: number; week: number; all: number };   // rank of the user's best score in each window, after this submit
}
```

### Periods and ranking
- `day` = [today 00:00:00.000Z, tomorrow 00:00:00.000Z).
- `week` = ISO week: [Monday 00:00:00.000Z, next Monday 00:00:00.000Z).
- `all` has no bounds.
- A score belongs to the window that contains its `createdAt`. Server time is the source of truth.
- "Best" is `MAX(score)` for `desc` and `MIN(score)` for `asc`. On equal scores the earlier `createdAt` is listed first.
- Ranks use competition ranking (1, 2, 2, 4).

### Endpoints
| Method | Path | Query / Body | Response |
|---|---|---|---|
| GET 🔓 | /api/games/{id}/leaderboard | `?period=day\|week\|all` (default `all`) `&limit=10` (1–100, clamped) | `Leaderboard` |
| GET 🔓 | /api/games/{id}/scores | v1 query + `period` (default `all`) | `Score[]`, now honours `order` and `period` (same as `Leaderboard.entries`) |
| POST 🔒 | /api/games/{id}/scores | `{ score }` (v1 rules) | 201 `ScoreSubmitResult` |

- An invalid `period` → 400 `bad_request`, and a non-integer `limit` → 400 (same as v1 `/scores`).
- Visibility follows `GET /api/games/{id}`: an unpublished game → 404 unless the viewer is the owner.
- `POST …/scores` on a `format: "time"` game: the score must satisfy 0 ≤ score ≤ 86400000 (24h in ms), else 422 `validation`.

### Rate limits
- Leaderboard reads (`GET …/leaderboard`): 120/min, per user when authenticated and per IP otherwise.
- `GET …/scores` is unchanged (unlimited).
- Score submits keep the existing 60/min.


---

## F002 additions

Follow creators and an activity feed (spec: `docs/features/F002-follow-and-feed.md`). All earlier rules apply, including F001.

### Types
```ts
type FollowResponse = { following: boolean; followers: number /* the target's follower count after the change */ }

type UserProfileResponse = {      // GET /api/users/{username}; v1 { user, games } + three fields
  user: User; games: GameSummary[];
  followers: number;              // users following this user
  following: number;              // users this user follows
  isFollowing: boolean;           // 🔓 the viewer follows this user; false when anonymous or viewing yourself
  gamesTotal: number;             // review-fix R12: games visible to the viewer (the `games` array is one page)
}

type FeedItemKind = "gamePublished" | "gameUpdated" | "personalBest" | "achievementUnlocked"
type FeedItem = {
  id: string;                     // opaque cursor value (decimal string)
  kind: FeedItemKind;
  actor: UserRef;                 // the game owner for gamePublished/gameUpdated; the player otherwise
  game: GameSummary;
  reason: "following" | "favorite";   // "favorite": shown only because the viewer favorited the game (gamePublished/gameUpdated only). F059: or "tag" (postCreated/gamePublished shown only through a followed tag; see § F059 additions)
  createdAt: string;              // RFC3339 UTC; for coalesced items, the latest occurrence
  version: number | null;         // gamePublished/gameUpdated: the game version at event time; else null
  score: {                        // personalBest only; else null
    value: number;                // the new best
    first: boolean;               // true when it was the actor's first score on this game
    leaderboard: LeaderboardConfig;   // the game's CURRENT config (F001), for formatting
  } | null;
  achievement: (AchievementDef & { count: number /* unlocks by the actor in this game that UTC day, >= 1; this def is the latest */ }) | null;   // achievementUnlocked only
}
type FeedPage = { items: FeedItem[]; nextCursor: string | null }

type SuggestedCreator = {
  user: UserRef;
  reason: "favorited" | "popular";   // "favorited": owns games the viewer favorited
  games: number;                     // their published game count (>= 1)
}
```
Clients must ignore feed items with an unknown `kind` (more kinds may be added later).

### Endpoints
| Method | Path | Query / Body | Response |
|---|---|---|---|
| PUT 🔒 | /api/users/{username}/follow | – | `FollowResponse` `{ following: true }` (idempotent) |
| DELETE 🔒 | /api/users/{username}/follow | – | `FollowResponse` `{ following: false }` (idempotent; 200 even if not following) |
| GET | /api/users/{username}/followers | `?page=1&perPage=24` (max 100) | `Page<UserRef>`, newest follow first |
| GET | /api/users/{username}/following | `?page=1&perPage=24` (max 100) | `Page<UserRef>`, newest follow first |
| GET 🔓 | /api/users/{username} | – | `UserProfileResponse` (now with `followers`, `following`, `isFollowing`) |
| GET 🔒 | /api/feed | `?cursor=&limit=20&kinds=` | `FeedPage`, newest first |
| GET 🔒 | /api/feed/suggestions | – | `SuggestedCreator[]` (0–6 entries) |

- `{username}` is matched case-insensitively; an unknown user → 404 `not_found`.
- Follow yourself → 422 `validation`. Following more than **2000** users → 422 `validation` (only a PUT that would create a new row is refused).
- `/api/feed`:
  - `cursor`: optional, a `FeedItem.id` from a previous page. Returns items strictly older (lower id). Not a positive integer string → 400 `bad_request`.
  - `limit`: 1–50, clamped, default 20. Non-integer → 400.
  - `kinds`: optional comma list of `FeedItemKind`. Empty or absent = all. Any unknown value → 400.
  - `nextCursor` is the last item's `id` when more items exist, else `null`.
- Feed sources (an event is included when **all** apply):
  1. Its actor is a user the viewer follows, **or** its kind is `gamePublished`/`gameUpdated` and the viewer has favorited the game.
  2. The actor is not the viewer.
  3. The game is currently published.
  4. For `achievementUnlocked`, the achievement is still defined by the game's current version.
  When both (1) conditions hold, `reason` is `"following"`.
- `/api/feed/suggestions` returns up to 6 users. It never includes the viewer, users the viewer already follows, or users without a published game:
  1. Owners of games the viewer favorited (`reason: "favorited"`), ranked by the number of their games the viewer favorited, then by most recent favorite.
  2. Filled up with owners ranked by total plays across their published games (`reason: "popular"`).

### Event production (server side; no new client calls)
| Kind | Written when | Coalescing |
|---|---|---|
| `gamePublished` | a game becomes published for the **first time**: `POST /api/games` with `published` true, or `PATCH` unpublished → published while `first_published_at` is null | at most one per game, ever |
| `gameUpdated` | `PUT /api/games/{id}/bundle` succeeds while the game is published | replaces any `gameUpdated` row for the same game from the last 24h |
| `personalBest` | `POST /api/games/{id}/scores` returns `personalBest: true` (F001) on a published game, and the submitter is not the owner | one per (actor, game, UTC day); the latest replaces earlier ones |
| `achievementUnlocked` | `POST /api/games/{id}/achievements/{achId}` returns `new: true` on a published game, and the user is not the owner | one per (actor, game, UTC day); `count` increments, the latest achievement is shown |

- "Replaces" means the old row is deleted and a new one inserted, so the item moves to the top of the feed with a new `id`.
- Writing an event is best effort: a failure is logged and never changes the response of the triggering request.
- Studio sessions make no API calls, so they produce no events.

### Rate limits
- Follow + unfollow (`PUT`/`DELETE …/follow`, shared bucket): 60 per 10 min, per user.
- Feed reads (`GET /api/feed` and `/api/feed/suggestions`, shared bucket): 60/min, per user.
- Follower/following lists and profiles: unlimited (as other public reads).


---

## F003 additions

Trending and "More like this" discovery (spec: `docs/features/F003-trending-and-related.md`). All earlier rules apply, including the review-fix play dedupe and rate limit on `POST /api/games/{id}/play`.

### Types
```ts
type GameSummary = { ...v2, playsWeek: number }   // + playsWeek, on EVERY GameSummary (listings, profile, favorites, feed, related, Game)
type GameSort = "new" | "popular" | "top" | "favorites" | "trending"

type RelatedGame = GameSummary & {
  reason: "tags" | "trending";   // "tags": shares >= 1 tag with the source game; "trending": fill-up
  sharedTags: string[];          // shared tags in the SOURCE game's tag order; [] when reason is "trending"
}
```
- `playsWeek` counts the game's counted (deduplicated) plays by anyone other than its owner, over the 7 UTC days ending today (inclusive).
  - It comes from a snapshot refreshed at most every `TRENDING_TTL_SECS`, so it is **approximate** and may lag behind `plays`.
  - It is `0` when the game has no plays in the window, or when the game is newer than the snapshot.

### Trending score (normative)
For each game, over the window days `d` (today and the 6 previous UTC days, by `play_events.day`):
- `viewers(d)` is the number of distinct viewers with a counted play that day, excluding the owner's authenticated plays.
  - A viewer is the signed-in user. For an anonymous play, it is a secret-keyed hash of the client IP, the same identity the play dedupe uses.
  - Each play recorded before F003 counts as one viewer.
- `trendingScore = Σ_d viewers(d) × (7 − age(d)) / 7`, where `age(today) = 0`. Today weighs 1, and six days ago weighs 1/7.

`trendingScore` is not exposed. It only orders results.

### Endpoints
| Method | Path | Query / Body | Response |
|---|---|---|---|
| GET 🔓 | /api/games | v1/v2 query; `sort` also accepts `trending` | `Page<GameSummary>` |
| GET 🔓 | /api/games/{id}/related | `?limit=8` (1–24, clamped) | `RelatedGame[]` (0..limit items) |

- **`sort=trending`**:
  - Order: `trendingScore` desc, then `playsWeek` desc, `plays` desc, `createdAt` desc, `id`.
  - It combines with `q`, `tag` and `owner` exactly like the other sorts, and `total` doesn't depend on the sort.
  - Games with no plays in the window are still listed (score 0), after the scored ones.
- **Unknown `sort`** → 400 `bad_request` "Unknown sort '…' (expected new, popular, top, favorites or trending)".
- **`/related`**:
  - Source visibility follows `GET /api/games/{id}`: an unknown id → 404, and an unpublished game → 404 unless the viewer is the owner.
  - A non-integer `limit` → 400 `bad_request`.
  - Results are always **published** games, never the source, and at most **2 per owner** (the source's owner included).
  - Ranking:
    1. Games sharing ≥ 1 tag with the source (`reason: "tags"`), ordered by `tagScore` desc, then shared-tag count desc, `trendingScore` desc, `plays` desc, `createdAt` desc, `id`. Here `tagScore = Σ over shared tags of 1 / log2(2 + n(tag))`, where `n(tag)` is the number of published games with that tag. Rarer tags weigh more.
    2. If fewer than `limit` games share a tag, the rest is filled in `sort=trending` order (`reason: "trending"`, `sharedTags: []`).
  - The response is the same for every viewer: nothing is personalised beyond source visibility.

### Rate limits
- No new limits. `/related` and `sort=trending` are unlimited public reads, like other listings.
- Plays keep the review-fix `Limit::Play` and the 10-minute per-viewer dedupe. Only counted plays enter `playsWeek` and the trending score.

### Backend env
`TRENDING_TTL_SECS` (default `600`) is the maximum age of the trending snapshot before a `sort=trending` or `/related` read refreshes it.
- `0` refreshes on every such read (used by tests).
- The snapshot is also refreshed once at startup.
- A non-integer value is a startup error.


## Review-fix additions (REVIEW-2026-11-14-1)

### `POST /api/games/{id}/play` (R2)
- **Rate limit:** 30/min, keyed by user when signed in and by client IP otherwise. Over the limit → 429 `rate_limited` with `Retry-After`. `RATE_LIMIT=off` disables it.
- **Dedupe (always on):** at most one counted play per (game, viewer) per 10 minutes. The viewer key is the same as for the rate limit.
- **Duplicate calls:** still return `200 { plays }` with the current count, but don't increment `plays` or write a play event.
- **Scope:** the dedupe is held in memory per process, so it resets when the server restarts.

### `GET /api/users/{username}` (R12)
- **Paging:** accepts `?page=` (default 1) and `&perPage=` (default 24, clamped 1–100). A non-integer value → 400.
- **Response:** `{ user, games: GameSummary[] /* one page, newest first */, gamesTotal: number /* games visible to the viewer; includes unpublished for the owner */ }`.

### Score retention (R12)
- After each submit, that user's scores for that game are pruned.
- **Kept:** the user's best 20 scores for the game, plus any score younger than 8 days that is the user's best of its UTC day or ISO week.
- **Effect:** day, week and all-time boards are unchanged by pruning.

### Game and runtime files (R6)
- **Caching:** responses carry a strong `ETag`. `If-None-Match` → 304 with the same security headers. `Cache-Control: no-cache` stays, so browsers revalidate.

### Bundles (R8)
- A zip that contains both a file `x` and a folder `x/` (case-insensitive) → 422.

### Ops
- **Health check:** `webgame-server healthcheck` exits 0 when `GET /api/health` on `127.0.0.1:$PORT` returns 200. The Docker `HEALTHCHECK` uses it.
- **Shutdown:** graceful on SIGTERM and Ctrl+C.
- **Startup cleanup:** stale `.staging-*` folders and orphaned game folders are removed.


---

## F004 additions

Version changelogs and an "Updated" badge (spec: `docs/features/F004-version-changelogs.md`). All earlier rules apply, including F002 (feed) and the review-fix bundle replace serialisation (R1).

### Types
```ts
type GameVersion = {
  version: number;                // >= 1
  notes: string;                  // plain text, 0–1000 chars, "\n" line breaks; "" = no notes
  createdAt: string;              // RFC3339 UTC: when this version went live (upload / replace time)
  current: boolean;               // version === the game's current version
}

type GameSummary = { ...F003, lastUpdatedAt: string | null }
// lastUpdatedAt: RFC3339 UTC of the latest bundle replace made while the game was PUBLISHED; null if none.
// Not changed by metadata PATCHes, thumbnail changes, publishing, or notes edits.
// On EVERY GameSummary (listings, profile, favorites, feed, related, Game).

type Game = { ...F003, latestVersion: GameVersion }   // the current version's row (current: true)

type FeedUpdate = {
  fromVersion: number;            // lowest version covered by this (possibly coalesced) item; === FeedItem.version when only one
  changes: { version: number; notes: string }[];   // covered versions with non-empty notes, newest first, at most 3
}
type FeedItem = { ...F002, update: FeedUpdate | null }   // non-null for kind "gameUpdated" only
```
The UI shows an "Updated" badge while `now − lastUpdatedAt < 7 days` (client-side; the server only reports the timestamp).

### Notes rules (every endpoint that accepts `notes`)
- `\r\n` and `\r` become `\n`; leading/trailing whitespace is trimmed; runs of 3+ blank lines collapse to 2.
- After that, at most **1000** characters (Unicode scalar values), else 422 `validation` "notes must be at most 1000 characters". A multipart `notes` field larger than 8 KB raw → 422.
- Control characters other than `\n` and `\t`, and the bidi controls U+202A–U+202E and U+2066–U+2069 → 422 `validation` "notes contain invalid characters".
- A missing field means `""`. Notes are plain text: clients must not render them as HTML or Markdown.

### Changed endpoints
| Method | Path | Body / Query | Response |
|---|---|---|---|
| POST 🔒 | /api/games | v1 multipart + optional `notes` (version 1's release notes) | 201 `Game` |
| PUT 🔒 owner | /api/games/{id}/bundle | multipart `bundle` + optional `notes` + optional `expectedVersion` (decimal string) | `Game` (version+1, `latestVersion` = the new row) |
| GET 🔒 | /api/feed | unchanged query | `FeedPage` whose `gameUpdated` items carry `update` |

`PUT …/bundle` details:
- `expectedVersion` not a positive integer → 400 `bad_request` (checked before the upload is processed).
- `expectedVersion` present and different from the game's current version → 409 `conflict` "The game is at v{n}; reload and retry". Nothing is written.
- Without `expectedVersion`, behaviour is unchanged: the R1 rules still return 409 for a concurrent replace.
- On success the new version's `GameVersion` row is written atomically with the version bump. When the game is published, `lastUpdatedAt` is set to the same timestamp as `latestVersion.createdAt`, and the F002 `gameUpdated` event is recorded as before.
- When the game is unpublished, the version row is written but `lastUpdatedAt` is unchanged and no feed event is recorded (F002 rule). Publishing later never sets `lastUpdatedAt`.

### New endpoints
| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET 🔓 | /api/games/{id}/versions | `?page=1&perPage=20` (max 100) | `Page<GameVersion>`, highest version first |
| PATCH 🔒 owner | /api/games/{id}/versions/{version} | `{ notes: string }` | `GameVersion` |

- Visibility of `/versions` follows `GET /api/games/{id}`: unknown id → 404; unpublished → 404 unless the viewer is the owner.
- History contains every version uploaded since F004, plus one row for each game's version that was current when F004 was deployed (empty notes; `createdAt` approximate). Older versions have no row. Old bundle files are not kept; there is no rollback.
- `PATCH …/versions/{version}`:
  - `{version}` not a positive integer → 400 `bad_request`. No row for that version → 404 `not_found`.
  - Missing or non-string `notes` → 422 `validation`; otherwise the notes rules above.
  - Only `notes` changes. It does not change `lastUpdatedAt`, `updatedAt`, the game's version or any feed event's position; feed items show the new text on their next read.
  - Owner rules as for `PATCH /api/games/{id}` (anonymous 401, others 403/404 as today).

### Feed (`FeedItem.update`)
- `fromVersion`: when the F002 24h coalescing merges several `gameUpdated` events, the item keeps the lowest version it replaced, so `fromVersion..version` lists every covered version. Items created before F004 report `fromVersion === version`.
- `changes` is read from the version history at request time (edits show immediately), filtered to non-empty notes, newest first, max 3.
- Clients must treat a missing `update` as `null` (older servers).

### Rate limits
- Notes edits (`PATCH …/versions/{version}`): 30 per 10 min, per user (`Limit::VersionNotes`).
- Bundle replace and create keep the existing 20/hour.
- `GET …/versions` is an unlimited public read, like comments.


---

## F013 additions

Studio: publish updates to an existing game (spec: `docs/features/F013-studio-publish-updates.md`). All earlier rules apply. Studio updates use the F004 `PUT /api/games/{id}/bundle` fields (`notes`, `expectedVersion`) unchanged. No other endpoint changes.

### New endpoint
| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET 🔒 owner | /api/games/{id}/bundle | – | 200 `application/zip`: the **current** version's stored files |

- **Auth**: a session JWT. Preview-scoped tokens → 401. Anonymous → 401. Unknown id → 404. Another user's game → the same 403/404 as `PUT …/bundle`. Unpublished games work for their owner. Admins get no extra access.
- **Body**: a zip built from the extracted files of the current version.
  - `game.json` comes first, then the other paths sorted byte-wise. Paths are the stored ones: the single top-level folder (if the upload had one) is already stripped.
  - Only regular files are included.
  - png/jpg/jpeg/webp/gif/mp3/ogg/woff2 entries are stored; everything else is DEFLATE-compressed.
  - Every entry date is the version's `createdAt` (F004), else `updatedAt`.
  - The archive is plain zip: no ZIP64, no encryption, no data descriptors. Re-uploading it unchanged passes bundle validation.
- **Headers**:
  - `Content-Type: application/zip`
  - `Content-Disposition: attachment; filename="{slug}-v{version}.zip"`. `slug` is ASCII `[a-z0-9-]`, 1–40 chars, from the title (`game` if empty).
  - `X-Game-Version: {version}`, the version the files belong to.
  - `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Content-Length`.
- **Errors**:
  - The game was replaced while the archive was being built → 409 `conflict` "The game was updated while preparing the download; retry". Clients may retry once.
  - Archive larger than 64 MiB → 413 `payload_too_large`.
  - More than 2 builds already running server-wide → 503 `unavailable` with `Retry-After: 5`.
- A download never takes the R1 bundle-replace claim, so it never causes a replace to fail.
- On servers without F013, `GET` on this path returns 405 (the route has only `PUT`).

### CORS
`/api/*` responses add `Access-Control-Expose-Headers: X-Game-Version, Content-Disposition, Retry-After`, so cross-origin clients (the desktop app, the dev web app) can read them.

### Rate limits
- Bundle downloads (`GET …/bundle`): 30/hour, per user (`Limit::BundleDownload`). Over the limit → 429 `rate_limited` with `Retry-After`.
- Bundle replace and create keep the existing 20/hour (`Limit::Upload`).


---

## F005 additions

Screenshot capture and share (spec: `docs/features/F005-screenshots.md`). All earlier rules apply, including the review round 2 `Limit::Image` (N5) on thumbnail and avatar uploads.

### Types
```ts
type Screenshot = {
  id: string;
  gameId: string;
  author: UserRef;
  caption: string;           // plain text, 0–140 chars, single line; "" = none
  imageUrl: string;          // "/media/screenshots/{id}.png" or ".jpg" (server-relative)
  thumbUrl: string;          // "/media/screenshots/{id}_t.jpg", fits in 480×480
  width: number;             // of imageUrl, 64–4096
  height: number;
  gameVersion: number;       // the game's version when it was posted
  createdAt: string;         // RFC3339 UTC
  canDelete: boolean;        // 🔓 the viewer is the author, the game owner or an admin; false when anonymous
}

type ReportTargetType = "game" | "comment" | "screenshot"
type Report = { ...v2, targetType: ReportTargetType, targetImageUrl: string | null }
// targetImageUrl: the screenshot's thumbUrl while it exists; null for other target types and deleted screenshots.
// targetPreview for screenshots: the caption's first 140 chars, else "Screenshot by {displayName or username}".
```

### Endpoints
| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET 🔓 | /api/games/{id}/screenshots | `?page=1&perPage=12` (1–50, clamped) | `Page<Screenshot>`, newest first (`createdAt` desc, then `id`) |
| POST 🔒 | /api/games/{id}/screenshots | multipart `image` (required, png/jpg/webp ≤ 2MB) + `caption` (optional) | 201 `Screenshot` |
| DELETE 🔒 | /api/screenshots/{id} | – | 204 |

- **Visibility**: `GET` and `POST` follow `GET /api/games/{id}`. An unknown id → 404, and an unpublished game → 404 unless the viewer is the owner. A non-integer `page`/`perPage` → 400.
- **`POST` validation, in this order**:
  1. Auth → 401.
  2. Visibility → 404.
  3. `Limit::Screenshot` → 429.
  4. Multipart:
     - `image` missing or empty → 422 "image file is required";
     - a `caption` field larger than 1 KB raw → 422;
     - unknown fields are ignored.
  5. `validate_image`: larger than 2 MB → 413; not PNG/JPEG/WebP by magic bytes → 422.
  6. Caption: trimmed; at most **140** Unicode scalar values; any control character (including `\n` and `\t`) or a bidi control (U+202A–U+202E, U+2066–U+2069) → 422 `validation`.
  7. The user already has **20** screenshots on this game → 422 `validation` "You can post at most 20 screenshots per game". The insert is guarded, so concurrent posts can't exceed 20.
  8. More than 2 image decodes running server-wide → 503 `unavailable` with `Retry-After: 5`.
  9. Dimensions (from the header, before decoding): each side 64–4096 → else 422. A decode failure → 422 "image could not be decoded".
- **Stored image**: the server decodes and re-encodes every upload and keeps no original bytes.
  - PNG input → PNG; JPEG/WebP → JPEG quality 90.
  - Alpha is flattened on black, only the first frame is kept, and no metadata (EXIF, XMP, text chunks, ICC) is kept.
  - The thumbnail is a JPEG (quality 80) that fits in 480×480 and is never upscaled.
- **`DELETE`**:
  - Allowed for the author, the owner of the screenshot's game, or an admin. Anyone else → 403. Unknown id → 404. Anonymous → 401.
  - It removes the row and files and marks every open report on that screenshot `resolved` with resolution `delete`.
- **Cascades**: deleting a game (owner or admin) deletes its screenshots and their files.

### Reports (changed)
| Method | Path | Body | Response |
|---|---|---|---|
| POST 🔒 | /api/reports | v2 body; `targetType` may be `"screenshot"` | 201 `Report` |
| POST 🔒 admin | /api/admin/reports/{id}/resolve | `{ action }` | `Report` |

- **Creating**: for `targetType: "screenshot"`, the screenshot must exist and its game must be visible to the reporter (else 404). `targetGameId` is the screenshot's game. The v2 duplicate rule (409) applies.
- **Resolving**: for screenshot reports, `delete` deletes the screenshot (same effects as `DELETE /api/screenshots/{id}`), `dismiss` is unchanged, and `unpublish` → 422 `validation` (as for comments).
- **Lists**: `GET /api/admin/reports` returns `targetImageUrl` on every report.

### Media
| Path | What |
|---|---|
| GET /media/screenshots/{file} | Stored screenshots and thumbnails. Headers: `Access-Control-Allow-Origin: *`, `Cache-Control: public, max-age=31536000, immutable` (a file never changes; ids are never reused), `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox`. |

Files stay reachable by direct URL after their game is unpublished, as thumbnails do. The ids are unguessable UUIDs, and listings hide them.

### Rate limits
- Screenshot posts (`POST …/screenshots`): **10/hour per user** (`Limit::Screenshot`, a separate bucket from `Limit::Image`). Over the limit → 429 `rate_limited` with `Retry-After`.
- "Set as thumbnail" uses the existing `PUT /api/games/{id}/thumbnail` and its `Limit::Image`.
- `GET …/screenshots` is an unlimited public read, like comments. `DELETE` is unlimited.


## Review-fix additions (REVIEW-2026-11-14-2)
- **`GET /api/games/{id}/scores`:** may return 429 `rate_limited` with `Retry-After`. The limit is 120/min, per user when signed in or per IP when anonymous, in its own bucket (separate from leaderboard reads).
- **Image uploads:** `PUT /api/games/{id}/thumbnail` and `PUT /api/users/me/avatar` share an Image bucket of 20/hour per user and may return 429. The limit is checked after auth and owner checks, before the body is read.
- **`TRENDING_TTL_SECS`** (default 600) is the background refresh cadence.
  - The snapshot is refreshed at startup and then every TTL, alongside `PRAGMA optimize`. A failed refresh is retried after `min(TTL, 60s)`.
  - `sort=trending` and `/related` read the current snapshot and never refresh it inline.
  - `0` disables the background task: reads refresh inline instead, with a 60s backoff after a failure. This is for tests and development.
- **Studio linker:** commented-out imports, and import-like text inside strings or templates, are ignored.
- **Unchanged:** response shapes, the feed cursor semantics and leaderboard results. Leaderboards are now served from a precomputed `score_bests` table (migration `0008_review2.sql`).


## F009 additions

Controls overlay and key remapping (spec: `docs/features/F009-controls-and-remapping.md`). All earlier rules apply. No new endpoints and no rate limit changes.

### Types
```ts
type GamepadButtonName = "A" | "B" | "X" | "Y" | "LB" | "RB" | "LT" | "RT" | "Back" | "Start" | "LS" | "RS" | "Up" | "Down" | "Left" | "Right"
type ControlAction = {
  id: string;                    // ^[a-z0-9_-]{1,32}$, unique per game
  name: string;                  // 1–40 chars, trimmed, no control or bidi characters
  keys: string[];                // 0–3 unique bindable codes (GAME_FORMAT.md § F009), e.g. "KeyA", "Space", "Mouse0"
  gamepad: GamepadButtonName[];  // 0–2 unique; keys.length + gamepad.length >= 1
}
type Game = { ...F004, actions: ControlAction[]; controlsHint: string }
// actions: from game.json `actions` of the CURRENT version, normalised, in declared order; [] when absent.
// controlsHint: from game.json `controls` (string only), normalised, 0–300 chars; "" when absent or not a string.
```
- Only `Game` (the detail object returned by `GET /api/games/{id}`, upload, replace and edit responses) carries the two fields. `GameSummary` is unchanged.
- Players' remapped keys are stored on the device (ARCHITECTURE § F009), never on the server.

### Changed endpoints
| Method | Path | Change |
|---|---|---|
| POST 🔒 | /api/games | game.json `actions` is validated (GAME_FORMAT § F009). A violation → 422 `validation` with a message naming the path. `controls` is never rejected. |
| PUT 🔒 | /api/games/{id}/bundle | Same validation. The new version's `actions` and `controlsHint` replace the old ones (a bundle without them clears them). |
| GET 🔓 | /api/games/{id} | + `actions`, `controlsHint`. |
| GET | /play/{id} | The `boot` options carry `actions` (the stored list, escaped for `<script>`). `Cache-Control: no-cache` and the CSP are unchanged. |
| GET | /play/studio | The page passes `manifest.actions` from `webgame:studio-load` to `boot`. |

- `GET /api/games/{id}/bundle` (F013) is unchanged. It returns the stored `game.json` file as uploaded, not the normalised copy.
- Example 422 messages: `game.json: actions must be an array`, `game.json: at most 32 actions are allowed`, `game.json: actions[0].id must match ^[a-z0-9_-]{1,32}$`, `game.json: actions[1].id "jump" is a duplicate`, `game.json: actions[2].keys[1] "Escape" can't be bound`, `game.json: actions[3].gamepad[0] "Home" is not a gamepad button`, `game.json: actions[4] needs at least one key or gamepad button`.

### Existing games
- Games uploaded before F009 are backfilled once at backend startup from their stored `game.json` (ARCHITECTURE § F009). Until the backfill has processed a game, it reports `actions: []` and `controlsHint: ""`.
- A stored `game.json` whose `actions` would now fail validation is backfilled as `actions: []` (no error). The next upload of that bundle gets the 422.


## Review-fix additions (REVIEW-2026-11-15-3)
- **`Report.targetImageFullUrl: string | null`** (L7): the full-size screenshot URL (`/media/screenshots/{id}.{png|jpg}`) while the screenshot exists. It is `null` for other target types and for deleted screenshots. It appears wherever `targetImageUrl` does (create response, admin list, resolve response). `targetImageUrl` stays the thumbnail.
- **Screenshot media caching** (L8): responses send `Cache-Control: public, max-age=3600`, no longer `immutable`, and use `Last-Modified` for revalidation. Non-2xx responses, such as the 404 after a delete, send `no-store`. A shared cache may keep serving a deleted screenshot for up to 1 hour unless it is purged.
- **`POST …/screenshots`:**
  - New 422 message: "image is too large to process; use fewer pixels or 8-bit color", returned when the estimated decode memory exceeds 80 MiB (L3).
  - A 503 (decode slots busy) or a server-side 5xx failure (decode task, file write or database) does not use up the 10/hour quota (L5). A 422 (invalid, undecodable or over-budget image) is charged (review 4, M2).
- **Leaderboards after a `leaderboard.order` change** (L4): boards are served by a slower fallback query until a background rebuild of `score_bests` finishes (migration `0011_review3.sql`). Results are identical.


---

## F006 additions

Comment replies and reactions (spec: `docs/features/F006-comment-replies-and-reactions.md`). All earlier rules apply, including the v2 moderation flow and `Limit::Comment`.

### Types
```ts
type Comment = {
  ...v1,                          // id, gameId, author, body, createdAt
  parentId: string | null;        // null = top-level; otherwise ALWAYS the id of a top-level comment (one level of nesting)
  replyTo: UserRef | null;        // replies only: the author of the reply that was answered (see "Reply rules"); null otherwise or if that user was deleted
  isCreator: boolean;             // the author is the game's CURRENT owner
  hearts: number;                 // >= 0, distinct users who hearted this comment
  myHeart: boolean;               // 🔓 the viewer hearted it; false when anonymous
  creatorHeart: boolean;          // the game's current owner hearted it
  canDelete: boolean;             // 🔓 the viewer is the author, the game owner or an admin; false when anonymous
}

type CommentThread = Comment & {  // a top-level comment (parentId === null) with a reply preview
  replyCount: number;             // all replies in the thread
  replies: Comment[];             // the OLDEST replies, oldest first, at most 3
}

type CommentListPage = Page<CommentThread> & {
  totalAll: number;               // comments + replies on the game; `total` counts top-level comments only
}

type CommentContext = {
  comment: Comment;               // the requested comment (top-level or reply)
  thread: CommentThread;          // its thread; thread.id === comment.id when the comment is top-level
}

type HeartResponse = { hearted: boolean; hearts: number; creatorHeart: boolean }
```
- The fields are on every `Comment` the API returns: list items, previews, `/replies`, `CommentContext`, and the `POST` response.
- Clients must treat missing new fields as `null` / `0` / `false` / `[]`, and a missing `totalAll` as `total` (older servers).

### Changed endpoints
| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET 🔓 | /api/games/{id}/comments | `?page=1&perPage=20` (max 100) | `CommentListPage`: top-level comments only, newest first (`createdAt` desc, then insertion order desc) |
| POST 🔒 | /api/games/{id}/comments | `{ body, parentId?: string \| null }` | 201 `Comment` |
| DELETE 🔒 | /api/comments/{id} | – | 204 |

- **`GET …/comments`** was `Page<Comment>` with `total` = all comments. Now `total` = top-level comments, `totalAll` = all comments. Paging and visibility are unchanged (unknown game → 404; unpublished → 404 unless owner; non-integer `page`/`perPage` → 400).
- **`POST …/comments` validation, in this order**:
  1. Auth → 401.
  2. Game visibility → 404.
  3. `Limit::Comment` (shared by top-level comments and replies) → 429.
  4. `parentId` present and not a string or `null` → 422 `validation`.
  5. `body`: trimmed, 1–2000 characters, else 422 (v1 rule, unchanged).
  6. `parentId` (when a string): no such comment, or it belongs to another game → 404 `not_found` "Comment not found".
  7. The thread already has **200** replies → 422 `validation` "This thread has reached 200 replies". The insert is guarded, so concurrent posts can't exceed 200.
- **Reply rules** (when `parentId` names comment P):
  - The stored `parentId` is P's id if P is top-level, else P's `parentId` (its root). Nesting never goes deeper than one level.
  - `replyTo` is P's author when P is itself a reply **and** P's author is not the poster. Otherwise `replyTo` is `null`.
- **`DELETE /api/comments/{id}`**:
  - Allowed for the comment's author, the game's owner, or an admin (admins are new). Anyone else → 403. Unknown id → 404. Anonymous → 401.
  - Deleting a top-level comment also deletes all its replies. Hearts on deleted comments are removed.
  - Every open report whose target is a deleted comment (the comment itself and, for a top-level comment, each of its replies) is marked `resolved` with resolution `delete`, in the same transaction.

### New endpoints
| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET 🔓 | /api/comments/{id} | – | `CommentContext` |
| GET 🔓 | /api/comments/{id}/replies | `?page=1&perPage=50` (1–100) | `Page<Comment>`: the thread's replies, oldest first (`createdAt` asc, then insertion order); `total` = `replyCount` |
| PUT 🔒 | /api/comments/{id}/heart | – | `HeartResponse` `{ hearted: true }` (idempotent) |
| DELETE 🔒 | /api/comments/{id}/heart | – | `HeartResponse` `{ hearted: false }` (idempotent; 200 even if not hearted) |

- **Visibility** (all four): unknown comment id → 404; the comment's game must be visible to the viewer under `GET /api/games/{id}` rules, else 404.
- **`/replies`**: `{id}` is a reply (not top-level) → 422 `validation` "Replies are listed for top-level comments only". Non-integer `page`/`perPage` → 400.
- **Hearts**, checked in this order: auth → 401; comment and visibility → 404; `Limit::Heart` → 429; `PUT` on your own comment → 422 `validation` "You can't heart your own comment" (`DELETE` on your own comment returns `{ hearted: false }`). The response carries the counts after the change.
- `hearts`, `myHeart` and `creatorHeart` on later reads reflect the change immediately.
- Who hearted a comment is not listed anywhere; only the count, the viewer's own state and `creatorHeart` are exposed.

### Reports (changed)
| Method | Path | Body | Response |
|---|---|---|---|
| POST 🔒 | /api/reports | v2 body; `targetType: "comment"` accepts replies too | 201 `Report` |
| POST 🔒 admin | /api/admin/reports/{id}/resolve | `{ action }` | `Report` |

- Creating a report on a reply follows the v2 comment rules (`targetGameId` = the reply's game; `targetPreview` = its first 140 chars).
- Resolving a comment report with `delete` has exactly the effects of `DELETE /api/comments/{id}` (replies cascade, open reports on all deleted comments are resolved). `dismiss` is unchanged; `unpublish` → 422 as before.
- `Report` has no new fields. Clients link a comment report to `/games/{targetGameId}?comment={targetId}`.

### Stats (unchanged, clarified)
`CreatorStats.totals.comments` and `GameStats.comments` count all comments, replies included.

### Rate limits
- Top-level comments and replies share `Limit::Comment`: 30 per 10 min, per user (unchanged).
- Hearts (`PUT` and `DELETE …/heart`, shared bucket): **120 per 10 min, per user** (`Limit::Heart`). Over the limit → 429 `rate_limited` with `Retry-After`.
- `GET /api/comments/{id}` and `/replies` are unlimited public reads, like the comment list. `DELETE /api/comments/{id}` is unlimited.


---

## F007 additions

In-app notifications (spec: `docs/features/F007-in-app-notifications.md`). All earlier rules apply, including F002 (follows), F006 (comments, replies, hearts, permalinks) and the v2 error shape.

### Types
```ts
type NotificationKind = "comment" | "reply" | "heart" | "follow" | "gamePublished"

type NotificationGame = { id: string; title: string; thumbnailUrl: string | null }

type Notification = {
  id: string;                     // decimal string; stable for the row's lifetime
  kind: NotificationKind;
  actors: UserRef[];              // 1–3 most recent distinct actors, newest first
  actorCount: number;             // distinct actors in the group, >= 1
  eventCount: number;             // events in the group, >= actorCount; comment/reply: comments posted; heart/follow/gamePublished: = actorCount
  game: NotificationGame | null;  // null only for "follow"
  commentId: string | null;       // comment: the newest comment in the group; reply: the newest reply; heart: the hearted comment; else null
  excerpt: string | null;         // first 140 chars (Unicode scalar values) of commentId's current body; plain text; null when commentId is null
  ownsThread: boolean;            // reply: the recipient wrote the thread's top-level comment; false otherwise
  creatorHeart: boolean;          // heart: the game's current owner is among the actors; false otherwise
  read: boolean;
  createdAt: string;              // RFC3339 millis Z, first event of the group
  updatedAt: string;              // RFC3339 millis Z, latest event of the group (the ordering key)
  path: string;                   // in-app route to open, see "Paths"
}

type NotificationPage = {
  items: Notification[];          // updatedAt desc, then id desc
  nextCursor: string | null;      // opaque; null when there are no more items
  unread: number;                 // same value as UnreadCount.unread
}

type UnreadCount = {
  unread: number;                 // visible unread notifications, capped at 100 (clients show "99+" at 100)
  latestAt: string | null;        // updatedAt of the newest visible unread notification; null when unread = 0
  pollAfterSecs: number;          // suggested delay before the next poll (env NOTIFICATION_POLL_SECS)
}

type NotificationSettings = {     // all default to true
  comments: boolean;              // "comment" kind
  replies: boolean;               // "reply" kind
  hearts: boolean;                // "heart" kind
  follows: boolean;               // "follow" kind
  newGames: boolean;              // "gamePublished" kind
}

type MarkReadRequest = {
  ids?: string[];                 // 1–100 notification ids; absent = every unread notification of the caller
  upTo: string;                   // RFC3339; only rows with updatedAt <= upTo are marked (race guard)
}
type MarkReadResponse = { unread: number }   // UnreadCount.unread after the change
```
Clients must ignore notifications with an unknown `kind` (more kinds may be added later).

### Endpoints
| Method | Path | Query / Body | Response |
|---|---|---|---|
| GET 🔒 | /api/notifications | `?cursor=&limit=20&unread=false` | `NotificationPage` |
| GET 🔒 | /api/notifications/unread-count | – | `UnreadCount` |
| POST 🔒 | /api/notifications/read | `MarkReadRequest` | `MarkReadResponse` |
| GET 🔒 | /api/notifications/settings | – | `NotificationSettings` |
| PUT 🔒 | /api/notifications/settings | `Partial<NotificationSettings>` | `NotificationSettings` (after the change) |

- Order in every handler: auth → 401; `Limit::Notifications` → 429; validation → 400/422.
- **`GET /api/notifications`**:
  - `limit`: 1–50, clamped, default 20. Non-integer → 400 `bad_request`.
  - `unread`: `true` lists unread notifications only; `false` or absent lists all. Any other value → 400.
  - `cursor`: a `nextCursor` from a previous response; returns items strictly after it in the order `updatedAt desc, id desc`. Malformed → 400. The cursor is opaque; clients must not build or parse it.
  - Across pages, a group that received a new event moves to the top; clients dedupe by `id`.
- **`POST /api/notifications/read`**:
  - `upTo` missing or not an RFC3339 timestamp → 422 `validation`.
  - `ids`: not an array of strings, empty, or more than 100 entries → 422; an entry that is not a positive decimal integer → 400.
  - Marks the caller's matching unread notifications with `updatedAt <= upTo` as read. Ids that don't exist or belong to someone else are ignored (no error). Idempotent.
- **`PUT /api/notifications/settings`**: each present field must be a boolean, else 422. Unknown fields are ignored. An empty object is valid (no change). A setting turned off stops **new** notifications of that kind; existing ones are kept until they expire.

### Triggers and recipients (server side; no new client calls)
| Kind | Written when | Recipients | Group | Joins an unread group? |
|---|---|---|---|---|
| `comment` | `POST /api/games/{id}/comments` creates a top-level comment | the game owner | per game | yes; each comment is one event |
| `reply` | `POST /api/games/{id}/comments` creates a reply | the thread's top-level author, and the reply's `replyTo` user | per thread | yes; each reply is one event |
| `heart` | `PUT /api/comments/{id}/heart` inserts a heart | the comment's author | per comment | yes; one event per hearting user |
| `follow` | `PUT /api/users/{username}/follow` creates a follow | the followed user | one per recipient | yes; one event per follower |
| `gamePublished` | a game becomes published for the first time (the F002 `gamePublished` condition) | every follower of the owner | per game | n/a (written once per recipient per game, ever) |

- **Never the actor.** The user who caused the event is never a recipient, and each recipient gets at most one notification per event (e.g. a reply whose thread author is also the `replyTo` user).
- **Coalescing.** While a recipient has an unread notification for the same (kind, group), new events join it: `actorCount`/`eventCount` grow and `updatedAt` moves to the new event. Once it is read, it never changes again, and the next event creates a new unread notification.
- **Dedupe (hearts and follows).** A user's heart on a comment, or follow of a user, notifies at most once while an earlier event of theirs for the same group is stored (read or unread).
- **Retraction.** `DELETE /api/comments/{id}/heart` and `DELETE /api/users/{username}/follow` remove that user's event from the recipient's **unread** notification of that group. A read notification is not changed. A notification left with no events is no longer listed or counted.
- **Settings** are checked when the notification is written. A recipient with the kind turned off gets nothing.
- Writing notifications is best effort: a failure is logged and never changes the response of the triggering request. `gamePublished` notifications are written in the background after the publish commits; an interrupted fan-out resumes after a restart. Followers who follow after the publish are not notified.
- **Deletions.** Deleting a comment (any path, including admin resolve `delete`) removes its events; deleting a thread or a hearted comment removes the whole `reply`/`heart` notification. Deleting a game removes all its notifications.

### Visibility
A notification is listed and counted only when (a) it has at least one event and (b) its game, if any, is visible to the recipient under `GET /api/games/{id}` rules (published, or owned by the recipient). Unpublishing hides a game's notifications; re-publishing shows them again unless they were pruned.

### Paths
| Kind | `path` |
|---|---|
| `comment`, `reply`, `heart` | `/games/{gameId}?comment={commentId}` (F006 permalink) |
| `follow` | `/u/{recipient username}/followers` |
| `gamePublished` | `/games/{gameId}` |

### Retention
Pruned by the server's maintenance task (about hourly):
- read notifications 30 days after they were read;
- any notification 90 days after its `updatedAt`;
- beyond the newest **200** notifications per recipient;
- notifications with no events.

### Privacy
- The author of a comment learns who hearted it (through `heart` notification actors). Nobody else does; there is still no public list of who hearted a comment (F006).
- `excerpt` is read from the current comment at request time, so deletions apply immediately.

### Rate limits
- All five endpoints share **`Limit::Notifications`: 120/min, per user**. Over the limit → 429 `rate_limited` with `Retry-After`.
- The writes that create notifications keep their existing buckets (`Limit::Comment`, `Limit::Heart`, `Limit::Follow`, `Limit::Upload`) and don't use this one.

### Backend env
`NOTIFICATION_POLL_SECS` (default `60`): the `pollAfterSecs` value returned by `GET /api/notifications/unread-count`. Integer 15–600; anything else is a startup error.

## Review-fix additions (REVIEW-2026-11-15-4)
- **Heart/follow toggles:** turning a heart or follow off and back on while its notification is unread no longer bumps `updatedAt` or moves the item. The unread count can still go 1→0→1. A different actor still bumps it.
- **Empty notifications:** a notification is deleted as soon as its last event is removed or cascaded, not at the next prune (migration `0014_review4.sql`).
- **Write robustness:** notification writes use `BEGIN IMMEDIATE` with the dedupe check folded into the upsert, so concurrent writers wait instead of losing notifications.


## F012 additions

Bitmap fonts, 9-slice and UI widgets (spec: `docs/features/F012-bitmap-fonts-and-ui-widgets.md`). All earlier rules apply. **No new types, endpoints, migrations or rate limits.** The engine API is in GAME_FORMAT.md § F012 additions.

### Changed behaviour
| Method | Path | Change |
|---|---|---|
| POST 🔒 | /api/games | `fnt` is an allowed bundle file extension. The 422 `validation` message for a disallowed extension lists it. |
| PUT 🔒 | /api/games/{id}/bundle | Same allowlist. |
| GET | /games/{id}/files/{path} | `*.fnt` → `Content-Type: text/plain; charset=utf-8`, with the existing `X-Content-Type-Options: nosniff`, CSP sandbox and `Access-Control-Allow-Origin: *`. |

- The full allowlist is now: `png jpg jpeg webp gif svg json txt wav mp3 ogg js css woff2 ttf fnt`. Extension matching is unchanged.
- The backend does **not** parse or validate `.fnt` contents. A broken descriptor fails in the engine at load time, inside the game's sandbox.
- `GET /api/games/{id}/bundle` (F013) is unchanged; `.fnt` entries are deflated like other text files.


---

## F017 additions

Creator comment tools: pin, lock and "Top" sort (spec: `docs/features/F017-creator-comment-tools.md`). All earlier rules apply, including F006 (threads, hearts, visibility) and F007 (notifications).

### Types
```ts
type Comment = {
  ...F006,
  pinned: boolean;                // top-level only: this is the game's pinned comment; always false on replies
  locked: boolean;                // top-level only: the thread is locked against new replies; always false on replies
  canModerate: boolean;           // 🔓 top-level only: the viewer is the game's current owner or an admin (may pin/lock); false on replies and when anonymous
}

type CommentListPage = Page<CommentThread> & {
  totalAll: number;               // F006, unchanged: all comments + replies on the game, pinned thread included
  pinned: CommentThread | null;   // the game's pinned thread (same shape as items), on every page; null when none
}

type CommentSort = "new" | "top"

type ThreadState = {
  id: string;                     // the comment acted on
  pinned: boolean;                // its state after the request
  locked: boolean;                // its state after the request
  unpinnedId: string | null;      // PUT …/pin only: the comment that was pinned before and is now unpinned; else null
}
```
- The three `Comment` fields appear wherever a `Comment` is returned (list items, `pinned`, previews, `/replies`, `CommentContext`, the `POST` response).
- Clients must treat missing `pinned`/`locked`/`canModerate` as `false` and a missing `CommentListPage.pinned` as `null` (older servers).
- A game has at most one pinned comment.

### Changed endpoints
| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET 🔓 | /api/games/{id}/comments | `?page=1&perPage=20&sort=new` (`sort`: `new` \| `top`) | `CommentListPage` |
| POST 🔒 | /api/games/{id}/comments | F006 body | 201 `Comment` |

- **`GET …/comments`**:
  - `sort` absent, empty or `new`: top-level comments newest first (F006 order, unchanged). `top`: most hearts on the top-level comment first (replies' hearts don't count), then `createdAt` desc, then insertion order desc.
  - Unknown `sort` → 400 `bad_request` "Unknown sort '…' (expected new or top)". It is checked before `page`/`perPage`.
  - The pinned thread is **not** in `items` on any page and is **not** counted in `total`. It is returned in `pinned` (with its reply preview and `replyCount`) on every page.
  - Visibility and paging rules are unchanged.
- **`POST …/comments`**: one new step in the F006 validation order, between step 6 (`parentId` → 404) and step 7 (200-replies cap → 422):
  - 6b. The thread (the root of `parentId`) is locked and the poster is neither the game's owner nor an admin → 422 `validation` "This thread is locked".
  - The check is part of the guarded insert, so a reply racing a lock is either committed before it or refused.
  - Top-level comments are never affected by locks.

### New endpoints
| Method | Path | Body | Response |
|---|---|---|---|
| PUT 🔒 owner/admin | /api/comments/{id}/pin | – | `ThreadState` `{ pinned: true }` (idempotent) |
| DELETE 🔒 owner/admin | /api/comments/{id}/pin | – | `ThreadState` `{ pinned: false, unpinnedId: null }` (idempotent; 200 even if not pinned) |
| PUT 🔒 owner/admin | /api/comments/{id}/lock | – | `ThreadState` `{ locked: true, unpinnedId: null }` (idempotent) |
| DELETE 🔒 owner/admin | /api/comments/{id}/lock | – | `ThreadState` `{ locked: false, unpinnedId: null }` (idempotent) |

- "owner/admin" = the current owner of the comment's game, or a user with `role: "admin"`.
- Checked in this order (all four):
  1. Auth → 401.
  2. Unknown comment, or its game is not visible to the caller under `GET /api/games/{id}` rules → 404 `not_found` "Comment not found".
  3. Caller is not the game's owner or an admin → 403 `forbidden`.
  4. `Limit::ThreadTools` → 429.
  5. The comment is a reply → 422 `validation` "Only top-level comments can be pinned" (`…/pin`) or "Only top-level comments can be locked" (`…/lock`).
  6. The comment was deleted after step 2 → 404.
- **`PUT …/pin`** unpins the game's previously pinned comment (if any, and if it is another comment) in the same transaction and reports it in `unpinnedId`. Pinning the already pinned comment returns `unpinnedId: null`.
- Pin and lock are independent: a comment can be pinned and locked at the same time.
- Deleting a comment (any path, including admin resolve `delete`) removes its pin and lock with it. No endpoint returns a dangling pin.
- None of the four endpoints write F002 activity or F007 notifications, and none retract existing ones.

### Reports and moderation (unchanged, clarified)
- Comment reports, `DELETE /api/comments/{id}` and admin resolve `delete` behave as in F006 for pinned and locked comments. `Report` has no new fields.
- Admins have the same pin/lock tools as owners on every game.

### Rate limits
- `PUT`/`DELETE …/pin` and `PUT`/`DELETE …/lock` share **`Limit::ThreadTools`: 60 per 10 min, per user**. Over the limit → 429 `rate_limited` with `Retry-After`.
- They don't use `Limit::Comment` or `Limit::Heart`. `GET …/comments` with any `sort` stays an unlimited public read.


## Review-fix additions (REVIEW-2026-11-16-5)
- **Compression (M1):** when the client sends `Accept-Encoding: gzip`, responses from `/runtime/*`, `/games/{id}/files/*` and the web app may be gzipped (`Content-Encoding: gzip`, no `Content-Length`).
  - Only text types are compressed (`text/*`, JSON, JS, XML, SVG, wasm), and only at 256 bytes or more. Images, audio, fonts and zips never are.
  - `/api/*` and `/play/*` are not compressed.
- **ETags (M1):** game and runtime files of those text types now carry a weak ETag (`W/"v{n}-…"`, `W/"rt-…"`) and `Vary: Accept-Encoding`. Media keeps a strong ETag. `If-None-Match` accepts either form.
- **Web app caching (M1, when `WEB_DIST` is set):**
  - `/assets/*` is served with `Cache-Control: public, max-age=31536000, immutable`. A missing asset is a 404, not `index.html`.
  - Every other path (`index.html` and client routes) is served with `no-cache`.
  - Any `*.map` path returns 404 with the JSON `not_found` error.
- **Notifications (L5):** notifications whose events are all retracted don't count toward the 200-per-recipient cap. Re-toggling a heart or follow while that kind is muted restores nothing.
- **Fan-out retries (L9):** a parked `gamePublished` fan-out is retried every 10 minutes while the server runs, not only after a restart. Pruning and fan-out retries run even when `TRENDING_TTL_SECS=0`, in a housekeeping task that ticks every 60 s.


---

## F008 additions

Collections: curated, ordered game lists (spec: `docs/features/F008-collections.md`). All earlier rules apply, including the v2 report flow, F005's report fields and the v2 error shape.

### Types
```ts
type CollectionVisibility = "public" | "private"

type CollectionSummary = {
  id: string;                     // UUID v4
  title: string;                  // 1–60 chars, single line
  description: string;            // 0–500 chars, may contain "\n" (at most 8 lines); "" = none
  visibility: CollectionVisibility;
  owner: UserRef;
  gameCount: number;              // items whose game is visible to the viewer (GET /api/games/{id} rule)
  coverUrls: string[];            // 0–4 thumbnailUrl values of the first visible games that have a thumbnail, in collection order
  createdAt: string;              // RFC3339 UTC
  updatedAt: string;              // RFC3339 UTC; bumped by every successful change (details, add, note, remove, reorder)
  path: string;                   // "/c/{id}" (in-app route)
}

type CollectionItem = {
  gameId: string;
  game: GameSummary | null;       // null: the game is not visible to the viewer. Only ever returned to the collection's owner.
  note: string;                   // 0–140 chars, single line; "" = none
  addedAt: string;                // RFC3339 UTC
}

type Collection = CollectionSummary & {
  items: CollectionItem[];        // collection order; all items (max 100), not paged
  isOwner: boolean;               // 🔓 the viewer owns the collection
  canDelete: boolean;             // 🔓 the viewer is the owner or an admin
}

type MyCollection = CollectionSummary & {
  containsGame: boolean;          // the `gameId` query game is in this collection; false without `gameId`
  itemCount: number;              // all items including unavailable ones (what the 100 cap counts)
}

type GameCollectionsPage = { items: CollectionSummary[]; total: number /* public collections containing the game */ }

type CollectionItemResponse = {
  added: boolean;                 // true: newly inserted; false: already present (note updated if given)
  item: CollectionItem;           // with `game` as the owner sees it
  gameCount: number;              // after the change, as the owner sees it
  updatedAt: string;              // the collection's updatedAt after the change
}

type CollectionRemoveResponse = { removed: boolean; gameCount: number; updatedAt: string }

type CreateCollectionRequest = { title: string; description?: string; visibility?: CollectionVisibility /* default "public" */; gameId?: string }
type UpdateCollectionRequest = { title?: string; description?: string; visibility?: CollectionVisibility }
type PutCollectionGameRequest = { note?: string }   // the body is optional; an absent note keeps the stored note
type ReorderCollectionRequest = { gameIds: string[] }
```
- Item order is ascending stored position, then `addedAt`, then `gameId`.
- **Visibility of a collection** ("visible to the caller"): public → anyone; private → its owner or an admin. Otherwise every endpoint below answers 404 `not_found` "Collection not found" (never 403), so private collections can't be probed.
- **Items for a viewer**: an item is included with its `GameSummary` when its game is visible to the viewer under `GET /api/games/{id}` rules. Otherwise it is omitted, except for the collection owner, who gets it with `game: null`. Admins viewing someone else's collection get only items visible to them.

### Text rules
| Field | Rule (after trimming leading and trailing whitespace) | 422 `validation` message |
|---|---|---|
| `title` | 1–60 Unicode scalar values; no control characters, no bidi controls (U+202A–U+202E, U+2066–U+2069) | "title must be 1–60 characters" / "title must be a single line of plain text" |
| `description` | `\r\n` and `\r` become `\n` first; 0–500 scalar values; at most 7 `\n` (8 lines); no other control characters, no bidi controls | "description must be at most 500 characters" / "description must be at most 8 lines" / "description must be plain text" |
| `note` | 0–140 scalar values; no control characters (including `\n`), no bidi controls | "note must be at most 140 characters" / "note must be a single line of plain text" |
| `visibility` | exactly `"public"` or `"private"` | "visibility must be \"public\" or \"private\"" |

A field with the wrong JSON type → 422. Unknown fields are ignored. Malformed JSON → 400 as elsewhere.

### Endpoints
| Method | Path | Body / Query | Response |
|---|---|---|---|
| POST 🔒 | /api/collections | `CreateCollectionRequest` | 201 `Collection` |
| GET 🔓 | /api/collections/{id} | – | `Collection` |
| PATCH 🔒 owner | /api/collections/{id} | `UpdateCollectionRequest` | `Collection` |
| DELETE 🔒 owner/admin | /api/collections/{id} | – | 204 |
| PUT 🔒 owner | /api/collections/{id}/games/{gameId} | `PutCollectionGameRequest` (or no body) | `CollectionItemResponse` |
| DELETE 🔒 owner | /api/collections/{id}/games/{gameId} | – | `CollectionRemoveResponse` (idempotent; `removed: false` when absent) |
| PUT 🔒 owner | /api/collections/{id}/order | `ReorderCollectionRequest` | `Collection` |
| GET 🔓 | /api/users/{username}/collections | `?page=1&perPage=24` (1–100, clamped) | `Page<CollectionSummary>` |
| GET 🔒 | /api/users/me/collections | `?gameId=` (optional) | `MyCollection[]` (all of the caller's collections, max 50) |
| GET 🔓 | /api/games/{id}/collections | `?limit=6` (1–24, clamped) | `GameCollectionsPage` |

**Check order for writes on `/api/collections/{id}…`** (PATCH, DELETE, both item endpoints, order):
1. Auth → 401.
2. Unknown collection, or not visible to the caller → 404 "Collection not found".
3. The caller is not the owner (for DELETE: not the owner and not an admin) → 403 `forbidden`.
4. `Limit::Collections` → 429.
5. Body validation → 400/422.
6. The endpoint's own rules below.

**`POST /api/collections`**: auth → 401; `Limit::Collections` → 429; body validation → 422; `gameId` given and not visible to the caller → 404 "Game not found" (nothing is created); the caller already has **50** collections → 422 "You can have at most 50 collections". With `gameId`, that game is the first item (empty note). The cap check and insert are atomic.

**`GET /api/collections/{id}`**: visibility → 404. `isOwner` and `canDelete` are false when anonymous.

**`PATCH /api/collections/{id}`**: present fields are validated and applied. An empty object is valid (no change; `updatedAt` is not bumped). Admins who aren't the owner → 403.

**`DELETE /api/collections/{id}`**: deletes the collection and its items, and marks every open report on it `resolved` with resolution `delete`. Games are not affected.

**`PUT /api/collections/{id}/games/{gameId}`**:
- The game is already in the collection → its note is replaced when `note` is present (kept when absent), `added: false`. This works even if the game is no longer visible, and even at the cap.
- Otherwise: the game must be visible to the caller under `GET /api/games/{id}` rules, else 404 "Game not found"; the collection already has **100** items (unavailable ones included) → 422 "A collection can hold at most 100 games"; else the game is appended at the end with `added: true`.
- The cap check and insert are atomic, so concurrent adds can't exceed 100.

**`DELETE /api/collections/{id}/games/{gameId}`**: removes the item whether or not the game is visible. An id that isn't in the collection → 200 `removed: false` (`updatedAt` not bumped).

**`PUT /api/collections/{id}/order`**:
- `gameIds` missing, not an array of strings, longer than 100, or with duplicates → 422.
- The set of `gameIds` is not exactly the set of the collection's current items (all of them, including unavailable ones) → 409 `conflict` "The collection has changed; reload and try again".
- Otherwise the items take the given order. `updatedAt` is bumped only when the order changed.

**`GET /api/users/{username}/collections`**: unknown user → 404. The user themself sees all their collections (public and private, including empty ones). Everyone else sees only public collections with `gameCount >= 1`. Order: `updatedAt` desc, then `id` desc. A non-integer `page`/`perPage` → 400.

**`GET /api/users/me/collections`**: order `updatedAt` desc, then `id` desc. A `gameId` that is unknown or not visible makes every `containsGame` false (no error).

**`GET /api/games/{id}/collections`**: the game must be visible to the viewer (else 404). Lists public collections that contain the game, `updatedAt` desc, then `id` desc, at most `limit`; `total` counts all of them. Private collections never appear, even to their owner. A non-integer `limit` → 400.

### Reports (changed)
```ts
type ReportTargetType = "game" | "comment" | "screenshot" | "collection"
type Report = { ...F005 and review 3, targetGameId: string | null }   // null for "collection" reports; a string for every other type
```
| Method | Path | Body | Response |
|---|---|---|---|
| POST 🔒 | /api/reports | v2 body; `targetType` may be `"collection"` | 201 `Report` |
| POST 🔒 admin | /api/admin/reports/{id}/resolve | `{ action }` | `Report` |

- **Creating**: for `"collection"`, the collection must exist and be visible to the reporter (else 404 "Collection not found"). `targetPreview` is the first 140 chars of its title at report time. `targetGameId`, `targetImageUrl` and `targetImageFullUrl` are `null`. The v2 duplicate rule (409) applies. An unknown `targetType` → 422 `targetType must be "game", "comment", "screenshot" or "collection"`.
- **Resolving**: `delete` deletes the collection (same effects as `DELETE /api/collections/{id}`; a collection that is already gone is not an error); `dismiss` is unchanged; `unpublish` → 422 "unpublish is only valid for game reports".
- **Clients** must accept `targetGameId: null`, and should show a row with an unknown `targetType` with Dismiss only.

### Caps
50 collections per user; 100 games per collection; titles 60, descriptions 500 (8 lines) and notes 140 characters.

### Rate limits
- `POST /api/collections`, `PATCH`/`DELETE /api/collections/{id}`, `PUT`/`DELETE …/games/{gameId}` and `PUT …/order` share **`Limit::Collections`: 120 per 10 min, per user**. Over the limit → 429 `rate_limited` with `Retry-After`.
- `GET /api/collections/{id}` and the three list endpoints are unlimited reads (like profiles and comments). Collection reports use the existing `Limit::Report`.

### Web routes
`/c/{id}`, `/u/{username}/collections` and `/collections` are SPA routes. With `WEB_DIST` set they fall back to `index.html` with `no-cache` (review 5 M1). F008 adds no backend-served files, and `/api/*` stays uncompressed.


---

## F018 additions

Notification controls: mutes, shared polling and `pinned` notifications (spec: `docs/features/F018-notification-controls.md`). All earlier rules apply, including F007 (notifications), F017 (pins) and the v2 error shape.

### Types
```ts
type NotificationKind = "comment" | "reply" | "heart" | "follow" | "gamePublished" | "pinned"

type Notification = {
  ...F007,
  threadId: string | null;        // reply: the thread's top-level comment; heart: the top-level comment of the hearted comment's thread
                                  // (the hearted comment itself when it is top-level); pinned: the pinned comment; else null
}

type NotificationSettings = {
  ...F007,
  pins: boolean;                  // "pinned" kind; default true
}

type Game = { ...earlier, notificationsMuted: boolean }      // GET /api/games/{id} only: the viewer muted this game; false when anonymous
type Comment = { ...F017, threadMuted: boolean }              // top-level only: the viewer muted this thread; false on replies and when anonymous

type MuteTarget = "game" | "thread"

type NotificationMute = {
  target: MuteTarget;
  game: NotificationGame;         // the game (for threads: the thread's game)
  threadId: string | null;        // thread: the top-level comment id; game: null
  excerpt: string | null;         // thread: first 80 chars (Unicode scalar values) of the top-level comment's current body; game: null
  path: string;                   // game: "/games/{gameId}"; thread: "/games/{gameId}?comment={threadId}"
  createdAt: string;              // RFC3339 millis Z, when it was muted
}

type NotificationMuteList = {
  items: NotificationMute[];      // createdAt desc, then insertion order desc; only mutes whose game is visible to the caller
  total: number;                  // items.length (all listed mutes; there is no paging)
}

type MuteState = {
  muted: boolean;                 // the state after the request
  unread: number;                 // UnreadCount.unread after the request (mutes mark matching notifications read)
}
```
- Clients must treat a missing `threadId` as `null`, a missing `pins` as "setting not supported" (hide the switch), and a missing `notificationsMuted`/`threadMuted` as "muting not supported" (hide the buttons).
- Clients must still ignore notifications with an unknown `kind` (F007).

### Endpoints
| Method | Path | Body | Response |
|---|---|---|---|
| GET 🔒 | /api/notifications/mutes | – | `NotificationMuteList` |
| PUT 🔒 | /api/notifications/mutes/games/{gameId} | – | `MuteState` `{ muted: true }` (idempotent) |
| DELETE 🔒 | /api/notifications/mutes/games/{gameId} | – | `MuteState` `{ muted: false }` (idempotent) |
| PUT 🔒 | /api/notifications/mutes/threads/{commentId} | – | `MuteState` `{ muted: true }` (idempotent) |
| DELETE 🔒 | /api/notifications/mutes/threads/{commentId} | – | `MuteState` `{ muted: false }` (idempotent) |
| PUT 🔒 | /api/notifications/settings | `Partial<NotificationSettings>` (now including `pins`) | `NotificationSettings` |

- Request bodies are ignored on the four mute writes.
- **`PUT …/mutes/games/{gameId}`**, checked in this order:
  1. Auth → 401.
  2. `Limit::Notifications` → 429.
  3. `gameId` longer than 64 bytes, unknown, or not visible to the caller under `GET /api/games/{id}` rules → 404 `not_found` "Game not found".
  4. Already muted → 200 (no cap check; `createdAt` unchanged; step 6 still runs).
  5. The caller already has **500** mutes (games and threads together) → 422 `validation` "You can mute at most 500 games and threads; unmute some in Settings".
  6. Mute, and mark every **unread** notification of the caller with `game.id = gameId` as read (any kind). Returns `{ muted: true, unread }`.
- **`PUT …/mutes/threads/{commentId}`**, checked in this order:
  1. Auth → 401.
  2. `Limit::Notifications` → 429.
  3. `commentId` longer than 64 bytes, unknown, or its game not visible to the caller → 404 `not_found` "Comment not found".
  4. The comment is a reply → 422 `validation` "Only whole threads can be muted".
  5. Already muted → 200 (as above).
  6. 500 mutes → 422 (as above).
  7. Mute, and mark the caller's **unread** notifications in the thread's scope (below) as read. Returns `{ muted: true, unread }`.
  - A comment deleted between step 3 and the write → 404.
- **`DELETE …`** (both): auth → 401; `Limit::Notifications` → 429; then remove the caller's mute of that target if any. Never 404 (unknown, deleted, invisible and never-muted targets all return `{ muted: false, unread }`). Unmuting marks nothing unread and restores nothing.
- **`GET /api/notifications/mutes`**: auth → 401; `Limit::Notifications` → 429. Mutes whose game is not visible to the caller are kept but not listed.

### Mute scopes (server side; checked when a notification is written)
| Mute | Suppresses, for the muting user only |
|---|---|
| game `G` | every kind whose notification has `game.id = G`: `comment`, `reply`, `heart`, `pinned`, `gamePublished` |
| thread `T` (a top-level comment of game `G`) | `reply` in thread `T`; `heart` on `T` or on any reply in `T`; `pinned` of `T` |

- `follow` is never muted by these. A `comment` notification (new top-level comments on your game) is muted by a game mute only.
- Mutes and the per-kind settings both apply: a notification is written only when the kind is on **and** no mute matches.
- Mutes stop **new** events, including joining an existing unread group, and heart re-toggles while muted restore nothing (review 5 L5 rule).
- Mutes don't expire. They are removed by unmuting, or when the game, the thread's top-level comment or the user is deleted.

### Pinned notifications (server side; no new client calls)
| Kind | Written when | Recipient | Group | Joins an unread group? |
|---|---|---|---|---|
| `pinned` | `PUT /api/comments/{id}/pin` changes the comment from unpinned to pinned | the comment's author, unless they are the pinner | per comment | n/a (once per recipient and comment while any notification for it is stored) |

- Fields: `actors` = the pinner(s); `game`; `commentId` = the pinned comment; `excerpt` of it; `threadId` = the comment; `ownsThread` and `creatorHeart` false; `eventCount` = `actorCount`; `path` = `/games/{gameId}?comment={commentId}`.
- **Withdrawal.** When the comment is unpinned (`DELETE /api/comments/{id}/pin`, or replaced by another pin, i.e. it is the response's `unpinnedId`) and the author's `pinned` notification for it is still **unread**, it stops being listed and counted. Pinning it again while that withdrawn notification is stored restores it without changing its `updatedAt`. A read `pinned` notification is never changed.
- Lock and unlock still never notify (F017).
- Settings switch: `pins`.

### Retention and privacy
- F007 retention applies to `pinned` notifications unchanged.
- Mutes are private: no endpoint reveals who muted a game or thread.

### Rate limits
- The five new endpoints share **`Limit::Notifications`: 120/min, per user** with the F007 endpoints. Over the limit → 429 `rate_limited` with `Retry-After`.
- Pin notifications are written by the pin endpoints and don't use this bucket (they keep `Limit::ThreadTools`).

### Polling (client behaviour, informative)
Web clients coordinate tabs (spec § 2.6): in browsers with the Web Locks API and `BroadcastChannel`, one tab per user and server polls `GET /api/notifications/unread-count` and shares the result. The endpoint and its `pollAfterSecs` are unchanged.


---

## F021 additions

Collection activity: a `collectionUpdated` feed kind and an `addedToCollection` notification kind (spec: `docs/features/F021-collection-activity.md`). All earlier rules apply, including F002 (feed), F007 (notifications), F008 (collections) and F018 (mutes, group dedupe, withdrawal). **No new endpoints and no new rate limits.**

### Types
```ts
type FeedItemKind = "gamePublished" | "gameUpdated" | "personalBest" | "achievementUnlocked" | "collectionUpdated"

type FeedCollectionGame = {
  game: GameSummary;
  note: string;                   // the curator's current note for this game (F008 rules: 0–140 chars, single line); "" = none
}

type FeedCollection = {
  id: string;                     // collection id (UUID v4)
  title: string;                  // the collection's CURRENT title
  path: string;                   // "/c/{id}"
  games: FeedCollectionGame[];    // 1–4 entries, newest added first (see "Games of an item")
  gameCount: number;              // all games of the item (>= games.length >= 1)
}

type FeedItem = {
  ...F002 and F004,
  collection: FeedCollection | null;   // collectionUpdated only; null for every other kind
}
// For collectionUpdated: actor = the collection owner (the curator); game = collection.games[0].game;
// reason = "following"; version, score, achievement and update are null.

type NotificationKind = "comment" | "reply" | "heart" | "follow" | "gamePublished" | "pinned" | "addedToCollection"

type NotificationCollection = {
  id: string;
  title: string;                  // the collection's CURRENT title
  path: string;                   // "/c/{id}"
}

type Notification = {
  ...F007 and F018,
  collection: NotificationCollection | null;   // addedToCollection only; null for every other kind
}

type NotificationSettings = {
  ...F007 and F018,
  collections: boolean;           // "addedToCollection" kind; default true
}
```
- Clients must still ignore feed items and notifications with an unknown `kind` (F002, F007).
- Clients must treat a missing `collection` as `null` and a missing `collections` setting as "not supported" (hide the switch).

### Feed: event production
| Kind | Written when | Coalescing |
|---|---|---|
| `collectionUpdated` | `PUT /api/collections/{id}/games/{gameId}` returns `added: true`, or `POST /api/collections` creates a collection with `gameId`, **and** at that moment the collection is `public` and the game is published | one per collection per UTC day; each add replaces the day's row (new, higher `id`, so the item moves to the top) and puts the game first in its game list |

- Nothing is written for adds to private collections, for adds of unpublished games, for note changes (`added: false`), reorders, details changes, visibility changes or deletes. Changing a collection from private to public announces nothing.
- The check of the collection's visibility and the item insert are atomic (one transaction).
- Writing an event is best effort, as for F002 kinds. A request refused with 4xx (including 429) writes nothing.

### Feed: sources and visibility
A `collectionUpdated` event is included in `GET /api/feed` when **all** apply:
1. Its actor (the curator) is a user the viewer follows. (Favorites never add this kind.)
2. The actor is not the viewer.
3. The collection still exists, is `public`, and is still owned by the actor.
4. At least one game of the item exists (below).

**Games of an item** (evaluated at read time): the games announced by the item's adds that are (a) still in the collection, (b) whose current `addedAt` falls on the item's UTC day, and (c) published. Ordered newest add first. `games` holds the first 4 of them, `gameCount` all of them. A game added while the collection was private is never part of any item. A game removed and re-added on a later day belongs to the later day's item only.

- `kinds` accepts `"collectionUpdated"`; unknown values still → 400.
- Paging is unchanged (`id` cursor). An event that fails rule 4 at read time is skipped without affecting `nextCursor`.

### Notifications: trigger and recipient
| Kind | Written when | Recipient | Group | Joins an unread group? |
|---|---|---|---|---|
| `addedToCollection` | the same adds that write a `collectionUpdated` event (public collection, published game, `added: true`) | the game's owner, unless they are the curator | per (collection, game) | n/a (once per recipient, collection and game while any notification for it is stored) |

- Fields: `actors` = the curator; `actorCount` = `eventCount` = 1; `game` = the added game; `collection` = `{ id, title, path }`; `commentId`, `excerpt` and `threadId` null; `ownsThread` and `creatorHeart` false; `path` = `/c/{collectionId}`.
- **Withdrawal.** When the game is removed from the collection (`DELETE /api/collections/{id}/games/{gameId}` with `removed: true`) and the owner's notification for it is still **unread**, it stops being listed and counted. Adding it again while that withdrawn notification is stored (and the collection is public) restores it without changing its `updatedAt`. A read `addedToCollection` notification is never changed.
- **Settings:** `collections` (default true). `PUT /api/notifications/settings` accepts it; a non-boolean → 422.
- **Mutes (F018):** a game mute of the added game suppresses it (it has `game.id`), and muting the game marks an unread one read. Thread mutes never apply.
- **Visibility** (extends F007 "Visibility"): an `addedToCollection` notification is listed and counted only while its collection exists and is `public`, in addition to the F007 rules. Making the collection private hides it; making it public again shows it again unless it was pruned.
- **Deletions:** deleting the collection or the game deletes the notification. Retention (F007) is unchanged.

### Paths
| Kind | `path` |
|---|---|
| `addedToCollection` | `/c/{collectionId}` |

### Privacy
- No feed item or notification is ever produced by, or shown for, a private collection.
- OS notifications (desktop) for `addedToCollection` don't include the collection title (client rule, spec § 2.3).

### Rate limits
Unchanged. Events and notifications are written by the F008 collection endpoints, which keep `Limit::Collections`. Feed reads keep `Limit::Feed`; notification reads keep `Limit::Notifications`.


## Review-fix additions (REVIEW-2026-11-16-6)
- **`GET /api/games/{id}/comments`** (all sorts) may return 429 `rate_limited` with `Retry-After`: 120/min per user, or per IP when anonymous. The rate-limit check comes before the 404 for an unknown or hidden game.
- **"Top" comment sort** reads a trigger-maintained `comments.hearts` count through an index (migration `0018_review6.sql`). Response shapes and values are unchanged.
- **F018 mute cap:** the 500 cap counts only mutes on games the caller can currently see (the same rule as `GET /api/notifications/mutes`). Mutes on hidden games are kept, come back if the game is republished, and can always be deleted. The cap is enforced only when adding a mute, so the stored total, or the visible list after a republish, can exceed 500.
- **`JWT_SECRET`:** there is no built-in default secret any more. If it is unset, the server generates a random 256-bit secret at each start and logs a warning, so every restart signs everyone out. Production must set `JWT_SECRET`.

### F021 implementation note
- **Withdrawn "added to a collection" notifications stay stored:** if a game is added and then removed while its notification is unread, the notification is withdrawn. It is not listed or counted, but it stays in the database (re-adding restores it without moving it) and is deleted when the collection is. This follows the same pattern as F018 pinned notifications.


## F016 additions
Gamepad remapping and synced control bindings (spec: `docs/features/F016-gamepad-remapping-and-sync.md`). Two endpoints store a signed-in player's control bindings per game. Games can't read them; they reach the game only through the parent's `webgame:controls` message (GAME_FORMAT § F016).

### Types
```ts
type GamepadButtonName = "A" | "B" | "X" | "Y" | "LB" | "RB" | "LT" | "RT" | "Back" | "Start" | "LS" | "RS" | "Up" | "Down" | "Left" | "Right";   // F009 table
type ControlBindings = {
  keys:    { [actionId: string]: string[] };              // replaces the action's default keys; codes from the F009 bindable key table (Mouse0..2 allowed)
  gamepad: { [actionId: string]: GamepadButtonName[] };   // replaces the action's default gamepad buttons
}
type ControlBindingsResponse = { bindings: ControlBindings | null; updatedAt: string | null /*RFC3339*/ }
```

### Endpoints
| Method | Path | Body | Response |
|---|---|---|---|
| GET 🔒 | /api/games/{id}/controls | – | `ControlBindingsResponse`: `{ bindings: null, updatedAt: null }` when the caller has never stored bindings for this game |
| PUT 🔒 | /api/games/{id}/controls | `{ bindings: ControlBindings }` | 200 `{ bindings: ControlBindings, updatedAt: string }` (the normalised copy that was stored) |

- **Visibility**: both follow the cloud-save rule. The game must be visible to the caller: an unpublished game → 404 unless the caller owns it; an unknown id → 404. Anonymous → 401.
- **Validation** (`PUT`, strict; the first violation → 422 `validation` naming the path, e.g. `bindings.gamepad.jump[0] "Home" can't be bound`):
  - `bindings` must be a JSON object.
  - `keys` and `gamepad`: absent or `null` → `{}`; otherwise a JSON object with at most **32** own keys.
  - Every key (action id) matches `^[a-z0-9_-]{1,32}$`.
  - Every `keys` value is an array of at most **3** unique strings from the F009 bindable key table (86 codes).
  - Every `gamepad` value is an array of at most **2** unique names from the F009 gamepad table (16 names; `Home` is not allowed).
  - Empty arrays are allowed: they mean "no keys" or "no gamepad buttons" for that action.
  - Unknown fields inside `bindings` other than `keys` and `gamepad` are ignored.
- **Normalisation** (on `PUT` before storing, and on `GET` before returning):
  - Ids not declared by the game's **current** version are dropped.
  - Entries equal to that action's current defaults (same codes in the same order) are dropped.
  - `keys` and `gamepad` are listed in manifest order.
  - An empty result is stored and returned as `{ "keys": {}, "gamepad": {} }`. It is still a row, so the next `GET` returns it and **not** `null`.
- **Body limit**: request bodies above **16 KiB** → 413 `payload_too_large`.
- There is no `DELETE`. Deleting the game or the user deletes the bindings.

### Rate limits
- `PUT /api/games/{id}/controls`: **60/min per user** (`Limit::Controls`), checked after the visibility 404. Exceeding it → 429 `rate_limited` + `Retry-After`.
- `GET` is not rate limited (like `GET …/save`).

### Privacy
- Bindings are visible only to their owner. They are not part of `Game`, stats, profiles, the feed or any admin view.
- The server never receives controller names (`Gamepad.id`) or keyboard layouts.


### F016 implementation notes (backend)
- **Duplicates:** a duplicate entry within one action's list is a 422 (`bindings.keys.jump[1] "KeyA" is a duplicate`). `normalize_bindings` also removes duplicates, which protects rows that were stored earlier.
- **Error messages** name the failing path. Examples:
  - `bindings must be a JSON object`
  - `bindings.keys must be an object`
  - `bindings.keys must have at most 32 actions`
  - `bindings.keys "Jump!" is not a valid action id (^[a-z0-9_-]{1,32}$)`
  - `bindings.keys.jump must be an array`
  - `… must have at most 3 entries`
  - `…[0] must be a string`
  - `…[0] "Home" can't be bound`, used for any name not in the binding tables
- **Which error is reported:** when a body has several violations, `keys` is checked before `gamepad`, and action ids within each are checked in sorted order.
- **Null per action:** an action value of `null` (for example `"jump": null`) is a 422, because each action's value must be an array. This differs from the `game.json` rule, where `null` counts as `[]`.
- **Corrupt stored row:** a stored row that fails validation reads as no row (`bindings: null`) and is logged as a warning.
- **Games not yet backfilled:** for a game whose actions haven't been backfilled from F009 yet, a PUT normalises against an empty action list and stores `{keys:{}, gamepad:{}}`.
- **Check order:**
  - Authentication (401) comes first.
  - For signed-in callers, the body limit (413) and malformed JSON (400) come next, then visibility (404), then the rate limit (429).
  - Requests that fail before the rate-limit check don't use up rate-limit tokens.


## F019 additions
Engine UI widgets 2 (spec: `docs/features/F019-ui-widgets-2.md`). **No changes**: no new or changed endpoints, types, status codes, migrations, rate limits or bundle extensions. The feature is engine API only (GAME_FORMAT.md § F019 additions). The repacked example bundles must still pass the existing upload validation (`actions`, allowlist, size), which the backend suites already check.


## F020 additions
Game comment settings: comments on / replies only / off, and slow mode (spec: `docs/features/F020-game-comment-settings.md`). All earlier rules apply, including F006 (threads, validation order), F017 (locks, `canModerate`, `Limit::ThreadTools`) and the v2 error shape.

### Errors
- New code **`slow_mode`** → **429**, always with `Retry-After` (whole seconds, ≥ 1). Message: `Slow mode is on: you can post again in {n} seconds`, where `{n}` equals the `Retry-After` value (always "seconds", also for 1). It is used only by `POST /api/games/{id}/comments`. Clients that don't know it must treat it as a 429.

### Types
```ts
type CommentMode = "on" | "repliesOnly" | "off"
type SlowModeSecs = 0 | 30 | 60 | 300 | 900 | 3600     // 0 = slow mode off

type CommentSettings = {
  mode: CommentMode;              // "on" by default
  slowModeSecs: SlowModeSecs;     // 0 by default
}

type CommentSettingsView = CommentSettings & {
  canManage: boolean;             // 🔓 the viewer is the game's CURRENT owner or an admin: may change the settings and is exempt from mode and slow mode; false when anonymous
  waitSecs: number;               // 🔓 integer seconds until the viewer may post again under slow mode, 0..slowModeSecs; 0 when anonymous, when canManage, when slowModeSecs is 0, or when the wait is over
}

type Game = { ...F018, commentSettings: CommentSettings }          // public: the same for every viewer
type CommentListPage = { ...F017, settings: CommentSettingsView }  // returned on every page (clients read it from page 1)
```
- Clients must treat a missing `Game.commentSettings` as "unknown" (hide the settings UI) and a missing `CommentListPage.settings` as `{ mode: "on", slowModeSecs: 0, canManage: false, waitSecs: 0 }` (older servers).
- An unknown stored mode reads as `"on"`; an unknown stored interval reads as `0`.

### New endpoint
| Method | Path | Body | Response |
|---|---|---|---|
| PUT 🔒 owner/admin | /api/games/{id}/comment-settings | `{ mode: CommentMode, slowModeSecs: SlowModeSecs }` (both required) | 200 `CommentSettings` (the stored values) |

- "owner/admin" = the game's current owner, or a user with `role: "admin"`.
- Checked in this order:
  1. Auth → 401.
  2. Malformed JSON → 400 `bad_request`.
  3. Unknown game, or not visible to the caller under `GET /api/games/{id}` rules → 404 `not_found` "Game not found".
  4. Caller is not the owner or an admin → 403 `forbidden`.
  5. `Limit::ThreadTools` → 429 `rate_limited`.
  6. Body is not a JSON object → 422 `validation` `Body must be a JSON object`.
  7. `mode` missing or not exactly `"on"`, `"repliesOnly"` or `"off"` → 422 `validation` `mode must be one of: on, repliesOnly, off`.
  8. `slowModeSecs` missing or not a JSON integer in {0, 30, 60, 300, 900, 3600} → 422 `validation` `slowModeSecs must be one of: 0, 30, 60, 300, 900, 3600` (`"60"`, `60.5`, `true`, `null` are rejected).
- Unknown extra fields are ignored. Idempotent. Does **not** change `updatedAt` or `lastUpdatedAt`. Writes no F002 activity and no F007 notifications.

### Changed endpoints
| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET 🔓 | /api/games/{id} | – | `Game` + `commentSettings` |
| GET 🔓 | /api/games/{id}/comments | F017 query | `CommentListPage` + `settings` |
| POST 🔒 | /api/games/{id}/comments | F006 body | 201 `Comment` |

- **`POST …/comments`**, the full validation order (F006 steps, F017 6b, F020 5b and 6c). "Exempt" = the poster is the game's current owner or an admin.
  1. Auth → 401.
  2. Game visibility → 404.
  3. `Limit::Comment` → 429 `rate_limited`.
  4. `parentId` not a string or `null` → 422.
  5. `body` trimmed length not 1–2000 → 422.
  - **5b.** Not exempt and mode `"off"` → 422 `validation` `Comments are turned off for this game`. Not exempt, mode `"repliesOnly"` and no `parentId` (top-level) → 422 `validation` `New comments are turned off for this game`.
  6. `parentId` unknown or on another game → 404 "Comment not found".
  - **6b.** (F017) Thread locked and not exempt → 422 "This thread is locked".
  - **6c.** Not exempt, `slowModeSecs > 0`, and the poster's last successful post on this game (top-level or reply, including posts since deleted and posts made while slow mode was off) was less than `slowModeSecs` ago → 429 `slow_mode` with `Retry-After` = `clamp(ceil(last + slowModeSecs − now), 1, slowModeSecs)`.
  7. Thread already has 200 replies → 422 "This thread has reached 200 replies".
- Steps 6b, 6c and 7 are enforced atomically with the insert: a rejected post never counts as the poster's last post, and two concurrent posts by one user under slow mode yield exactly one 201.
- Every successful post (by anyone, in any mode) updates the poster's last-post time for that game.
- The mode check (5b) is not atomic with the insert: a post racing a settings change may still be accepted.
- Hearts, deletes, reports, pins and locks are not affected by either setting. Existing comments are always listed.

### Rate limits
- `PUT /api/games/{id}/comment-settings` shares **`Limit::ThreadTools`** (60 per 10 min, per user) with the F017 pin/lock endpoints.
- Slow mode is a per-game setting enforced by the server, not a rate-limit bucket: it is unaffected by `RATE_LIMIT=off` and reported as `slow_mode`, not `rate_limited`. `Limit::Comment` still applies on top of it.


### F020 implementation notes (backend)
- **Body that isn't an object:** any valid JSON that isn't an object (`[]`, `"x"`, `5`, `null`) gets 422 `Body must be a JSON object`. That check comes after auth, the 404 and 403 checks and the rate limit.
- **Admins and unpublished games:** an admin gets 404 from `PUT …/comment-settings` on another user's unpublished game, the same as any non-owner.
- **Reply cap and slow mode:** the 200-reply cap is checked inside the slow-mode transaction. A capped reply rolls back and never uses up the slow-mode slot. A user still waiting out slow mode who replies to a full thread gets `slow_mode`.
- **Lock race:** if a thread is locked between the lock check and the transaction, the post fails with `slow_mode` instead of the lock error.
- **Wait times:** the wait is computed in milliseconds and rounded up, so `Retry-After` and `waitSecs` always agree on when the wait ends.
- **Unknown stored values:** an unknown `comment_mode` reads as `on` and an unknown `slow_mode_secs` reads as `0`. Both log a warning.

### F020 implementation notes (frontend)
- **429 errors in the client:** `ApiError.fromResponse` keeps `code: "slow_mode"`, the server's message and `retryAfter`. A 429 with any other code still becomes `rate_limited`.
- **Slow-mode 429 when the client's settings are stale:** if the client still has `slowModeSecs` at 0, the notice reads "Slow mode is on. You can post again in {m:ss}."
- **Reloading the first page:** fetching page 1 again restarts the countdown only when `waitSecs > 0`. It never clears a countdown that is already running.
- **Header:** the badges, the ⚙ Settings button and the sort toggle appear in that order.
- **Server clock steps backwards (review 8, L1):** a stored last-post time that is later than the current time counts as expired. The post is allowed, `waitSecs` and `Retry-After` follow the same rule, and a successful post stores the real current time, so the interval starts again from that post.


## F015 additions

Screenshots in the feed and on profiles (spec: `docs/features/F015-screenshots-in-feed-and-profiles.md`; § 0 there settles every ambiguity). All earlier rules apply, including F002, F005 and F021. One new public endpoint, no changed endpoints and no new rate limits.

### Types
```ts
type FeedItemKind = "gamePublished" | "gameUpdated" | "personalBest" | "achievementUnlocked"
                  | "collectionUpdated" | "screenshotPosted"          // F015

type FeedScreenshots = {
  count: number;          // all of the actor's screenshots of this game on the item's UTC day; 1–20, >= items.length
  items: Screenshot[];    // F005 Screenshot, 1–4 entries, newest first (createdAt desc, then id asc); canDelete per viewer
}

type FeedItem = {
  ...F021,
  screenshots: FeedScreenshots | null;   // screenshotPosted only; null for every other kind. Older servers omit it (treat as null).
}
// For screenshotPosted: actor = the screenshot author (may be the game owner); game = the game;
// reason = "following" (always); version = null; score/achievement/update/collection = null;
// createdAt = the latest post of that day.

type ScreenshotGameRef = { id: string; title: string }
type UserScreenshot = Screenshot & { game: ScreenshotGameRef }
```

### Feed: event production
| Kind | Written when | Coalescing |
|---|---|---|
| `screenshotPosted` | `POST /api/games/{id}/screenshots` returns 201 and the game was published at the visibility check. The author may be the game owner. | One row per (actor, game, UTC day of the screenshot's `createdAt`). Each post deletes the day's row and inserts a new one (new, higher `id`). |

- The UTC day is the first 10 characters of the new screenshot's `createdAt`. The server uses one timestamp for both the screenshot and the event, so a post at `23:59:59.900Z` and one at `00:00:00.100Z` are in two items.
- Best effort, as for every kind: a failure is logged and the post still returns 201. Rejected posts write nothing. Posts to unpublished games write nothing.

### Feed: sources and visibility
- `screenshotPosted` items come **only** from users the viewer follows (F002 source 1, first clause). The favorites clause never applies to this kind, and the viewer's own items are never shown.
- An item is included only while (a) the game is published and (b) **at least one** screenshot exists whose author is the actor, whose game is the item's game, and whose `createdAt` falls on the item's UTC day.
- `screenshots.items` and `count` are computed at read time from the same rule, so deleted screenshots disappear at once. An item left with none is skipped. The cursor rule is unchanged: `nextCursor` is the last row of the page even when that row was skipped.
- `kinds` accepts `screenshotPosted`. An older server answers it with 400 `Unknown feed kind 'screenshotPosted'`.

### New endpoint
| Method | Path | Query | Response |
|---|---|---|---|
| GET 🔓 | /api/users/{username}/screenshots | `?page=1&perPage=12` | `Page<UserScreenshot>`, newest first (`createdAt` desc, then `id` asc) |

- `{username}` is matched case-insensitively. An unknown user → 404 `not_found` `User not found`.
- `page`: default 1; values below 1 count as 1; non-integer → 400 `bad_request` `page must be an integer`.
- `perPage`: default **12**, clamped to **1–50**; non-integer → 400 `bad_request` `perPage must be an integer`.
- **Visibility:** only screenshots whose game is published **or owned by the viewer**, the F005 rule for `GET /api/games/{id}`. This applies to the author's own view too. `total` counts the same set.
- `canDelete` follows F005: the viewer is the author, the game owner or an admin; false when anonymous.
- No rate limit (a public read, like `GET /api/games/{id}/screenshots` and `/api/users/{username}/collections`). There is no `/api/users/me/screenshots` alias.

### Web routes
- `/games/{id}?section=screenshots` scrolls the game page to its Screenshots section after load, like F004's `?section=versions`. Feed and profile links use it.

### Rate limits
- Unchanged. Posting stays under F005 `Limit::Screenshot` (10/hour) and the 20-per-game cap. Feed reads stay under `Limit::Feed`.

### F015 implementation notes (backend)
- **`GET /api/users/{username}/screenshots`:** the user is looked up before paging is parsed. An unknown user with a bad `page` returns 404, not 400; `/users/{u}/collections` does the opposite.
- **Duplicate feed rows:** if a race leaves two `screenshotPosted` rows for the same actor, game and day, only the newest is shown.
- **Rejected post when the day's cap is reached:** a 422 for hitting the cap doesn't replace that day's existing event row.

### F015 implementation notes (frontend)
- **Emptied profile section:** if a delete empties the section on someone else's profile (for example the game owner or an admin deleting), it keeps showing its heading so focus has somewhere to land. On first load, the section stays hidden for another user's profile while loading, when it is empty, and after an error.
- **Load-more errors on a profile:** shown inline as "Couldn't load more: …" with a Retry button.
- **React key:** the profile screenshots section uses the key `shots:{username}`, so it doesn't clash with ProfileCollections.

## Review-fix additions (REVIEW-2026-11-17-9)
- **Huge `page` values (L7):** on every paginated endpoint, `page` is clamped to 1–1,000,000. A larger number returns 200 with the correct `total`, `items: []` and `page: 1000000`. A value too large to parse as a 64-bit integer still returns 400 `page must be an integer`. The offset is computed so it can't overflow.


## F023 additions
On-screen keyboard for `ui.textField` (spec: `docs/features/F023-on-screen-keyboard.md`). **No changes**: no endpoints, no fields, no status codes and no limits. The keyboard is engine-only (GAME_FORMAT § F023), and its text never leaves the game iframe.


## F024 additions
"Screenshot of your game" notifications for creators (spec: `docs/features/F024-screenshot-notifications.md`; § 0 there settles every ambiguity). All earlier rules apply, including F005, F007, F015, F018 and F021. **No new endpoints, no new status codes and no new rate limits.**

### Types
```ts
type NotificationKind = "comment" | "reply" | "heart" | "follow" | "gamePublished" | "pinned" | "addedToCollection"
                      | "screenshotPosted"                 // F024

type NotificationScreenshot = {
  id: string;                     // screenshot id (UUID v4)
  thumbUrl: string;               // "/media/screenshots/{id}_t.jpg" (F005 Screenshot.thumbUrl; resolve against the API base)
}

type Notification = {
  ...F007, F018 and F021,
  screenshot: NotificationScreenshot | null;   // screenshotPosted: the group's newest remaining screenshot; null for every other kind
}

type NotificationSettings = {
  ...F007, F018 and F021,
  screenshots: boolean;           // "screenshotPosted" kind; default true
}
```
- Clients must still ignore notifications with an unknown `kind` (F007).
- Clients must treat a missing `screenshot` as `null`, and a missing `screenshots` setting as "not supported" (hide the switch).

### Trigger and recipient
| Kind | Written when | Recipient | Group | Joins an unread group? |
|---|---|---|---|---|
| `screenshotPosted` | `POST /api/games/{id}/screenshots` returns 201 **and** the game was published at that request's visibility check (the F015 feed-event condition) | the game's owner, unless they are the author | per game | yes; each screenshot is one event |

- **Fields:**
  - `actors` = the 1–3 most recent distinct authors, newest first.
  - `actorCount` = distinct authors.
  - `eventCount` = screenshots in the group that still exist (≥ `actorCount`).
  - `game` = the game.
  - `screenshot` = the newest of those screenshots.
  - `commentId`, `excerpt`, `threadId` and `collection` = `null`; `ownsThread` and `creatorHeart` = `false`.
  - `path` = `/games/{gameId}?section=screenshots`.
- **Timing:** the notification is written before the 201 is sent. On a new notification, `createdAt` and `updatedAt` equal the screenshot's `createdAt`. A join moves `updatedAt` to the new screenshot's `createdAt`. Best effort: a failure is logged and the 201 is unchanged. A request refused with 4xx (including 422 for the cap or a bad image, and 429) writes nothing.
- **Coalescing:** the F007 rule. While unread, new screenshots join the notification. Once it is read, it never gains events again, and the next screenshot opens a new unread notification.
- **Captions** are never part of a notification.

### Deletion
- Deleting a screenshot (`DELETE /api/screenshots/{id}` by the author, the game owner or an admin, or a report resolved with `delete`) removes its event from the `screenshotPosted` notification, **read or unread**. `eventCount`, `actorCount`, `actors` and `screenshot` change accordingly.
- A notification left with no screenshots is deleted. It is no longer listed or counted.
- Deleting the game deletes its notifications. Deleting a user deletes their screenshots and with them their events.
- This is the F007 rule for deleted comments. Unlike F018 pins and F021 collections, nothing is "withdrawn and restorable".

### Settings and mutes
- **Settings:** `screenshots` (default `true`). `PUT /api/notifications/settings` accepts it. A non-boolean → 422 `validation` `screenshots must be a boolean`. Turning it off stops **new** notifications and joins; existing ones stay until they expire (F007).
- **Mutes (F018):** a game mute of the game suppresses the kind, including joins. Muting the game marks an unread one read. Thread mutes never apply. The F018 mute scopes table gains `screenshotPosted` in the "game `G`" row.

### Visibility
Unchanged F007 rule. The recipient owns the game, so the notification stays visible if the game is unpublished later.

### Paths
| Kind | `path` |
|---|---|
| `screenshotPosted` | `/games/{gameId}?section=screenshots` (F015 web route: the game page scrolls to its Screenshots section) |

### Privacy
- The game owner learns which users posted screenshots of their game. Those screenshots and their authors are already public on the game page (F005).
- OS notifications (desktop) use the in-app summary, which contains no caption (client rule, spec § 0.12).

### Rate limits
Unchanged. Posting stays under F005 `Limit::Screenshot` (10/hour per user) and the 20-per-user-per-game cap. Notification reads keep `Limit::Notifications`.

### Retention
F007 retention applies unchanged.


## F028 additions
Public profiles 2: banner, links, profile sections and sharing (spec: `docs/features/F028-public-profiles-2.md`; § 0 there settles every ambiguity). All earlier rules apply. There are two new endpoints, four changed endpoints, one new media path and no new rate-limit buckets.

### Types
```ts
type ProfileLink = {
  label: string;   // trimmed, 0–30 chars, no control chars; "" = clients show the URL's host (without "www.")
  url: string;     // absolute http(s) URL, <= 200 chars (see "Link rules"); the server lowercases only the scheme
}

type User = {
  ...v1 (UserRef + bio, createdAt, role),
  bannerUrl: string | null;   // F028: "/media/banners/{userId}.jpg?v={n}" (resolve against the API base); null = no banner.
                              // Older servers omit it: clients treat that as "banners unsupported".
  links: ProfileLink[];       // F028: 0–3, in the owner's order. Older servers omit it: treat as unsupported / [].
}
// User is returned by /api/auth/register, /api/auth/login, /api/auth/me, PATCH /api/users/me,
// PUT /api/users/me/avatar, PUT|DELETE /api/users/me/banner and as UserProfileResponse.user.
// UserRef (owner, actors, reporter, ...) is unchanged: no banner or links in references.

type ProfileStats = {
  plays: number;          // sum of GameSummary.plays over the games counted in gamesTotal (same viewer filter)
  achievements: number;   // unlocked achievements on games published or owned by the viewer (the GET /api/users/{u}/achievements rule, no limit)
  screenshots: number;    // == total of GET /api/users/{u}/screenshots for the same viewer
  collections: number;    // == total of GET /api/users/{u}/collections for the same viewer
}

type UserProfileResponse = {
  ...v1 + F002,
  stats: ProfileStats;    // F028. Older servers omit it.
}

type UpdateMeRequest = {
  displayName?: string;
  bio?: string;
  links?: ProfileLink[] | null;   // F028: omitted or null = unchanged; [] = clear; max 3
}

type ReportTargetType = "game" | "comment" | "screenshot" | "collection"
                      | "user";            // F028: targetId = the user's id
type ReportAction = "dismiss" | "unpublish" | "delete"
                  | "clearProfile";        // F028: user reports only
// Report for targetType "user": targetPreview = "@{username}" (usernames never change), targetGameId = null,
// targetImageUrl = targetImageFullUrl = null.
```

### Link rules (`PATCH /api/users/me` `links`)
`links` is checked first for its count, then each item in order. Index `{i}` in messages is 0-based. The first failure wins.

| Check | Status, code, message |
|---|---|
| more than 3 items | 422 `validation` `links must have at most 3 items` |
| label (after trim) contains a char < U+0020 or U+007F | 422 `links[{i}].label must not contain control characters` |
| label (after trim) longer than 30 chars | 422 `links[{i}].label must be at most 30 characters` |
| url (after trim) longer than 200 chars | 422 `links[{i}].url must be at most 200 characters` |
| url fails the format rule below (an empty url too) | 422 `links[{i}].url must be a full http:// or https:// address` |

URL format, on the trimmed value:
1. Every character is printable ASCII, `0x21`–`0x7E`. So there are no spaces, no control characters and no non-ASCII; IDNs must be given in punycode.
2. It starts with `http://` or `https://`, case-insensitive.
3. The **authority** is the text after `://` up to the first `/`, `?` or `#`, or the end. It is `host` or `host:port`, where:
   - `host` is 1+ characters of `[A-Za-z0-9.-]`, contains at least one `.`, and doesn't start or end with `.` or `-`;
   - `port` is 1–5 digits.

   An `@` anywhere in the authority fails, because credentials aren't allowed.
4. Anything after the authority is unrestricted beyond rule 1.

The stored value is the trimmed URL with its scheme lowercased. Labels are stored trimmed. A body whose `links` isn't an array of objects is rejected by the JSON extractor (422 `validation`). Unknown keys inside a link are ignored. Missing `label` or `url` count as `""`.

### New endpoints
| Method | Path | Body | Response |
|---|---|---|---|
| PUT 🔒 | /api/users/me/banner | multipart, field `banner` (PNG, JPEG or WebP, ≤ 2 MB) | 200 `User` |
| DELETE 🔒 | /api/users/me/banner | – | 200 `User` |

`PUT /api/users/me/banner`:
- Errors, in this order:
  - 401 when signed out;
  - 429 `rate_limited` (shared `Limit::Image`);
  - 422 `banner file is required` (no `banner` field);
  - 413 `payload_too_large` `banner must be at most 2MB`. A body over the 3 MB image body limit is rejected with 413 by that limit, as for avatars; its message is not specified;
  - 422 `banner must be a PNG, JPEG or WebP image` (magic bytes);
  - 503 `unavailable` `The server is busy, try again in a few seconds` with `Retry-After: 5` (no free image slot);
  - the F005 decode errors (422): `image must be between 64 and 4096 pixels per side`, `image could not be decoded`, `image is too large to process; use fewer pixels or 8-bit color`;
  - 422 `banner must be at least 600×200 pixels after cropping to 3:1`.
- Processing:
  - The decoded image is flattened on black and centre-cropped to 3:1. With `w ≥ 3h` the crop is `3h × h`; otherwise it is `w × floor(w/3)`.
  - The crop must be at least 600×200.
  - A crop wider than 1500 px is resized to exactly 1500×500. A narrower crop keeps its size.
  - It is encoded as JPEG (quality 85) without metadata.
- The response is the updated `User` with `bannerUrl` = `/media/banners/{userId}.jpg?v={n}`, where `n` increases on every upload.

`DELETE /api/users/me/banner` removes the banner and returns the `User` (`bannerUrl: null`). It is idempotent: 200 when there is no banner. The version only increases when a banner was removed. No rate limit.

### Changed endpoints
- `PATCH /api/users/me`:
  - accepts `links` (see "Link rules");
  - **every field is validated before anything is written**, in the order displayName, bio, links, so a 422 changes nothing;
  - the existing `displayName` and `bio` messages are unchanged.
- `GET /api/users/{username}`: the response gains `stats: ProfileStats`, computed for the viewer. `games`, `gamesTotal` and paging are unchanged.
- `POST /api/reports`:
  - `targetType: "user"` with `targetId` = a user id;
  - unknown → 404 `not_found` `User not found`; your own id → 422 `You can't report yourself`;
  - an unknown `targetType` → 422 `targetType must be "game", "comment", "screenshot", "collection" or "user"`;
  - the duplicate-open rule (409) and `Limit::Report` are unchanged.
- `POST /api/admin/reports/{id}/resolve`: action validity, checked before the "already resolved" 409:

  | action | game | comment / screenshot / collection | user |
  |---|---|---|---|
  | `dismiss` | ok | ok | ok |
  | `unpublish` | ok | 422 `unpublish is only valid for game reports` | 422 `action must be "dismiss" or "clearProfile" for user reports` |
  | `delete` | ok | ok | 422 `action must be "dismiss" or "clearProfile" for user reports` |
  | `clearProfile` | 422 `clearProfile is only valid for user reports` | 422 (same) | ok |
  | anything else | 422 `action must be "dismiss", "unpublish", "delete" or "clearProfile"` | (same) | (same) |

  `clearProfile`:
  - sets `displayName` to the username, `bio` to `""` and `links` to `[]`;
  - removes the avatar and the banner (`avatarUrl` and `bannerUrl` become null, and the files are deleted);
  - leaves the user's games, comments, screenshots, collections, follows and scores untouched;
  - a user who no longer exists is a no-op;
  - like every action, it then resolves every open report on the same target with `resolution: "clearProfile"`.

### Media
- `GET /media/banners/{userId}.jpg` is public, with the F005 screenshot media headers:
  - `Cache-Control: public, max-age=3600` on 200/304, and `no-store` otherwise;
  - `X-Content-Type-Options: nosniff`;
  - `Content-Security-Policy: sandbox`.

  The `?v=` query only busts caches and is ignored by the server.

### Web routes
- `/u/{username}`: profile Overview.
- `/u/{username}/games?page=n`: all the user's games (24 per page; published only, or all for the owner).
- `/u/{username}/screenshots`: the F015 gallery.
- `/u/{username}/collections?page=n`: the F008 list, now inside the profile.
- `/me`: redirects to the signed-in user's profile (login first when signed out).
- The legacy `/u/{username}?page=n` (n ≥ 2) redirects to `/u/{username}/games?page=n`.
- Clients replace a non-canonical username case in the URL with `user.username`.
- Share links are `{origin}/u/{username}` (desktop: `{serverBase}/u/{username}`).

### Rate limits
- `PUT /api/users/me/banner` shares `Limit::Image` (20/hour per user) with `PUT /api/users/me/avatar` and `PUT /api/games/{id}/thumbnail`.
- User reports share `Limit::Report` (10/hour).
- `DELETE /api/users/me/banner` and `PATCH /api/users/me` have no limit (unchanged).

### Privacy
`stats` only summarises content the same viewer can already list. Links are opt-in and public. Banners are public like avatars.

### F028 implementation notes (backend)
- **Link labels:**
  - **Allowed characters:** labels may not contain these characters anywhere:
    - C0 controls and U+007F–U+009F
    - U+200B–U+200F
    - U+202A–U+202E
    - U+2060–U+2064
    - U+2066–U+2069
    - U+FEFF

    Any of them gives `links[{i}].label must not contain control characters`.
  - **Length:** counted in Unicode characters, so 1–30 characters after trimming.
  - **Client:** clients check the raw label for these characters before trimming.
- **Banner upload while the server is busy:** a 503 returns the `Limit::Image` token it used, the same as screenshot uploads.
- **Deleted user:** a report about a user who has since been deleted can still be resolved with `clearProfile`, which then does nothing.

### F028 implementation notes (frontend)
- **Client label checks:** the client runs the forbidden-character check on the raw label, so it also rejects a leading or trailing tab or newline that the server would trim off and accept. The client is stricter than the server, which is intended. The input's `maxLength={30}` counts UTF-16 units, while validation counts code points.
- **Opening a profile:**
  - **Username casing:** opening a profile with the wrong letter case redirects to the correct case without fetching again.
  - **Query strings:** an unknown query string on `/u/{u}` is ignored and the Overview shows.


## F030 additions
User posts: short text posts on profiles and in followers' feeds (spec: `docs/features/F030-user-posts.md`; § 0 there settles every ambiguity). All earlier rules apply, including F002 (feed), F008 (collection visibility, report flow), F015/F021 (feed rules) and F028 (forbidden characters, profile stats). There are four new endpoints, one new feed kind, one new report target and one new rate-limit bucket. **No notifications.**

### Types
```ts
type PostAttachmentType = "game" | "collection"

type PostAttachment = {
  type: PostAttachmentType;            // fixed when the post is created; clients render nothing for an unknown type
  game: GameSummary | null;            // type "game": the game when visible to the viewer (published, or owned by the viewer); else null
  collection: CollectionSummary | null;// type "collection": the collection when visible to the viewer (F008: public, or owner/admin); else null
}
// For type "game", collection is always null, and vice versa. A target that was deleted, unpublished
// or made private after posting reads as null; the post itself is still returned.

type Post = {
  id: string;                          // UUID v4
  author: UserRef;
  body: string;                        // plain text, 1–500 code points, 1–12 lines ("\n" separated); see "Body rules"
  attachment: PostAttachment | null;   // null = the post has no attachment
  createdAt: string;                   // RFC3339 millis Z
  canDelete: boolean;                  // 🔓 the viewer is the author or an admin; false when anonymous
  path: string;                        // "/p/{id}" (in-app route)
}

type CreatePostRequest = {
  body: string;                        // required
  gameId?: string | null;              // at most one of gameId / collectionId may be a string
  collectionId?: string | null;
}

type FeedItemKind = "gamePublished" | "gameUpdated" | "personalBest" | "achievementUnlocked"
                  | "collectionUpdated" | "screenshotPosted"
                  | "postCreated";                     // F030

type FeedItem = {
  ...F015,
  game: GameSummary | null;            // F030: null for postCreated (its attachment is in post); a GameSummary for every other kind
  post: Post | null;                   // F030: postCreated only; null for every other kind. Older servers omit it (treat as null).
}
// For postCreated: actor = the post author; reason = "following", or since F059 "tag" when only a followed tag
// brings the post in (§ F059 additions); createdAt = post.createdAt;
// version, score, achievement, update, collection and screenshots are null.

type ProfileStats = {
  ...F028,
  posts: number;                       // F030: all of the user's posts (posts are public, so the same for every viewer). Older servers omit it.
}

type ReportTargetType = "game" | "comment" | "screenshot" | "collection" | "user"
                      | "post";        // F030: targetId = the post id
// Report for targetType "post": targetPreview = the body's first 140 code points at report time;
// targetGameId, targetImageUrl and targetImageFullUrl = null.
```
- Clients must still ignore feed items with an unknown `kind` (F002). Clients that know `postCreated` must skip an item whose `post` is missing or null.
- Clients must treat a missing `stats.posts` as "posts unsupported" (hide the Posts section and shelf).

### Body rules (`POST /api/posts` `body`)
Applied in this order. The first failure → 422 `validation`:

| Step | Rule | Message |
|---|---|---|
| 1 | `\r\n` and `\r` become `\n`, then leading and trailing whitespace is trimmed | – |
| 2 | 1–500 Unicode scalar values (code points) | `body must be 1–500 characters` |
| 3 | at most 11 `\n` (12 lines) | `body must be at most 12 lines` |
| 4 | no character other than `\n` from the F028 forbidden set: U+0000–U+001F (so `\t` too), U+007F–U+009F, U+200B–U+200F, U+202A–U+202E, U+2060–U+2064, U+2066–U+2069, U+FEFF | `body must be plain text` |

The stored and returned body is the result of step 1. The server never interprets the body: no HTML, no Markdown, no link detection. Clients render it as plain text and may turn URLs that pass the F028 link URL rule into links (spec § 0.4).

### Attachments (`POST /api/posts`)
Checked after the body rules, in this order:
1. `gameId` and `collectionId` are both strings → 422 `A post can have at most one attachment`. `null` or absent means "none". An empty string is looked up like any id.
2. **`gameId`:**
   - unknown, or not visible to the author under `GET /api/games/{id}` rules → 404 `not_found` `Game not found`;
   - visible but `published` is false → 422 `Only published games can be attached`.
3. **`collectionId`:**
   - unknown, or not visible to the author (F008) → 404 `not_found` `Collection not found`;
   - visible but `visibility` is `"private"` → 422 `Only public collections can be attached`.

   Anyone's public collection may be attached, including an empty one.

An attachment can't be changed after posting. (Since F053, the author can edit a post's text and image alt text for 24 hours; see § F053.)

### Endpoints
| Method | Path | Body / Query | Response |
|---|---|---|---|
| POST 🔒 | /api/posts | `CreatePostRequest` | 201 `Post` |
| GET 🔓 | /api/posts/{id} | – | `Post` |
| DELETE 🔒 author/admin | /api/posts/{id} | – | 204 |
| GET 🔓 | /api/users/{username}/posts | `?page=1&perPage=20` | `Page<Post>`, newest first (`createdAt` desc, then `id` asc) |

**`POST /api/posts`**, checked in this order:
1. Auth → 401.
2. Malformed JSON → 400 `bad_request`. Not an object, `body` missing, or a field with the wrong JSON type (for example `body: 5` or `gameId: 3`) → 422 `validation` (JSON extractor). Unknown fields are ignored.
3. `Limit::Post` → 429 `rate_limited` with `Retry-After`.
4. Body rules → 422.
5. Attachments → 404/422.
6. The author already has **25** posts with `createdAt` in the last 24 hours (rolling, strictly later than now − 24 h) → 422 `validation` `You can post at most 25 times in 24 hours`. The check and the insert are atomic, so concurrent posts can't exceed 25. Deleted posts no longer count, and deleting doesn't refund the `Limit::Post` token.
7. 201 with the `Post` as the author sees it (`canDelete: true`).

**`GET /api/posts/{id}`**: an unknown id → 404 `not_found` `Post not found`. There is no rate limit. Anonymous viewers get `canDelete: false`.

**`DELETE /api/posts/{id}`**:
- Auth → 401. Unknown → 404 `Post not found`. Neither the author nor an admin → 403 `forbidden`.
- It deletes the post and its feed event, and marks every open report on it `resolved` with resolution `delete`, in one transaction.
- No rate limit.

**`GET /api/users/{username}/posts`**:
- `{username}` is matched case-insensitively. An unknown user → 404 `not_found` `User not found`. The user is looked up before paging is parsed (the F015 rule).
- `page`: default 1, clamped to 1–1,000,000 (review 9 L7); non-integer → 400 `bad_request` `page must be an integer`.
- `perPage`: default **20**, clamped to **1–50**; non-integer → 400 `bad_request` `perPage must be an integer`.
- `total` counts all of the user's posts. Every post is listed for every viewer.
- No rate limit.

### Feed: event production
| Kind | Written when | Coalescing |
|---|---|---|
| `postCreated` | `POST /api/posts` returns 201 (written in the same transaction as the post) | none: one item per post |

- Best effort, as for every kind: a failure is logged and the post still returns 201. A refused post (4xx, including 429 and the 24-hour cap) writes nothing.
- Deleting the post deletes the event.

### Feed: sources and visibility
- `postCreated` items come **only** from users the viewer follows. The favorites clause never applies, and the viewer's own posts are never shown (F002 rule 2).
- An item is shown while its post exists. The attachment's visibility never hides the item; it only nulls `attachment.game` or `attachment.collection` for the viewer.
- `kinds` accepts `postCreated`. An older server answers it with 400 `Unknown feed kind 'postCreated'`.
- Paging is unchanged (`id` cursor). A row whose post was deleted during assembly is skipped without affecting `nextCursor`.

### Changed endpoints
- `GET /api/users/{username}`: `stats` gains `posts`.
- `GET /api/feed`: the `postCreated` kind, `FeedItem.post`, and `FeedItem.game` nullable for that kind only.
- `POST /api/reports`:
  - `targetType: "post"` with `targetId` = a post id;
  - unknown → 404 `not_found` `Post not found`; your own post → 422 `You can't report your own post`;
  - an unknown `targetType` → 422 `targetType must be "game", "comment", "screenshot", "collection", "user" or "post"`;
  - the duplicate-open rule (409) and `Limit::Report` are unchanged.
- `POST /api/admin/reports/{id}/resolve` for post reports:
  - `dismiss` → unchanged;
  - `delete` → the effects of `DELETE /api/posts/{id}`; a post that is already gone is not an error;
  - `unpublish` → 422 `unpublish is only valid for game reports`;
  - `clearProfile` → 422 `clearProfile is only valid for user reports`;
  - the F028 validity table otherwise applies unchanged (posts behave like the "comment / screenshot / collection" column).
- `clearProfile` (F028) doesn't touch posts.

### Web routes
- `/u/{username}/posts`: the profile's Posts section (inside the F028 shell).
- `/u/{username}/posts?attach=game:{gameId}` or `?attach=collection:{collectionId}`: on your own profile, the composer opens with that attachment. It is ignored elsewhere and when malformed.
- `/p/{id}`: the post permalink.
- Share links are `{origin}/p/{id}` (desktop: `{serverBase}/p/{id}`).
- With `WEB_DIST` set, both fall back to `index.html` like every SPA route.

### Rate limits
- `POST /api/posts`: **`Limit::Post`, 10 per 10 min, per user**. Over the limit → 429 `rate_limited` + `Retry-After`. The 24-hour cap (25) is a separate, persistent rule reported as 422 and unaffected by `RATE_LIMIT=off`.
- Post reports share `Limit::Report` (10/hour).
- `GET /api/posts/{id}`, `GET /api/users/{u}/posts` and `DELETE /api/posts/{id}` have no limit. Feed reads keep `Limit::Feed`.

### Privacy
Posts are public to everyone, including anonymous visitors, and reach the author's followers' feeds. No reader, follower or view data is exposed. Report previews hold at most the first 140 code points of the body.


## Review-fix additions (REVIEW-2026-11-18-11)
The server half of review 11 L1/L2, shipped with F031 (the client half shipped in `4beec46`). The specification is F031 spec § 0.20.
- **Shared forbidden set.** The F028 label set, which F030 body rules step 4 also uses, now also contains these characters:
  - U+061C (ARABIC LETTER MARK);
  - U+115F and U+1160 (HANGUL CHOSEONG and JUNGSEONG FILLER);
  - U+180E (MONGOLIAN VOWEL SEPARATOR);
  - U+2028 (LINE SEPARATOR) and U+2029 (PARAGRAPH SEPARATOR);
  - U+3164 (HANGUL FILLER) and U+FFA0 (HALFWIDTH HANGUL FILLER).

  The full set is: U+0000–U+001F, U+007F–U+009F, U+061C, U+115F, U+1160, U+180E, U+200B–U+200F, U+2028, U+2029, U+202A–U+202E, U+2060–U+2064, U+2066–U+2069, U+3164, U+FEFF, U+FFA0. The server's `is_forbidden_label_char` and the client's `isForbiddenLabelCodePoint` are the same list and change together. It applies to:
  - link labels (`links[{i}].label must not contain control characters`);
  - post bodies and F031 reply bodies (`body must be plain text`; `\n` allowed);
  - `displayName` and `bio` (below).
- **Trim comes first.** Every field is trimmed before the character check, and the server's trim strips leading and trailing Unicode White_Space, which includes U+0085, U+2028 and U+2029. So these characters are rejected only inside the text; at either end they are silently removed (`"Leo "` is stored as `"Leo"`). Clients may reject them anywhere, as the web client does; the stored result is the same either way. U+FEFF is not White_Space and is rejected at either end.
- **`PATCH /api/users/me`**: the order is still displayName → bio → links, and every field is validated before anything is written.
  - `displayName`: trim → `displayName must be 1-50 characters` (unchanged) → any character of the set → 422 `validation` `displayName must not contain control characters`.
  - `bio`: `\r\n` and `\r` become `\n` → trim → `bio must be at most 1000 characters` (unchanged) → any character of the set other than `\n` → 422 `validation` `bio must not contain control characters`. The stored and returned bio is the normalised value.
  - Existing rows are not rewritten. Values stored before this change are returned as they are.
- **`PUT /api/users/me/banner`** (review 11 L5): if the user's banner changed between the start of processing and the final write (a concurrent `DELETE /api/users/me/banner`, `clearProfile` or another upload) → 409 `conflict` `Your banner changed while uploading; try again`. The `Limit::Image` token is not refunded. `bannerUrl` never points at a missing file.
- **Profile links (M1, client):** the web app always shows the real host next to a link's label (`{label} · {host}`, label in `<bdi>`), and `title` holds the full URL.
- **Feed (M2, client):** the client keeps fetching while a page adds nothing it can render and `nextCursor` is set. It stops after 5 extra fetches per load (`FEED_MAX_SKIP_FETCHES`), then shows Load more.


## F031 additions
Post replies and hearts, with notifications (spec: `docs/features/F031-post-replies-and-hearts.md`; § 0 there settles every ambiguity). All earlier rules apply, including F006 (heart and reply patterns), F007/F018/F024 (notifications), F017 (locks) and F030 (posts, body rules). There are seven new endpoints, two notification kinds, two settings, one report target and one new rate-limit bucket.

### Types
```ts
type Post = {
  ...F030,
  hearts: number;        // >= 0, distinct users who hearted the post
  myHeart: boolean;      // 🔓 the viewer hearted it; false when anonymous
  replyCount: number;    // 0–200, replies on the post
  locked: boolean;       // replies turned off by the author or an admin (only they can still reply)
}
// Every Post the API returns carries these fields (POST /api/posts, GET /api/posts/{id}, the profile list,
// FeedItem.post, and the lock endpoints). Older servers omit them: clients hide hearts and replies.

type PostReply = {
  id: string;            // UUID v4
  postId: string;
  author: UserRef;
  replyTo: UserRef | null;   // the author of the reply that was answered (see "Reply rules"); null otherwise or if that user was deleted
  body: string;          // plain text, the F030 body rules
  createdAt: string;     // RFC3339 millis Z
  byPostAuthor: boolean; // the reply's author wrote the post
  canDelete: boolean;    // 🔓 the viewer is the reply's author, the post's author or an admin; false when anonymous
  path: string;          // "/p/{postId}?reply={id}" (in-app route)
}

type CreatePostReplyRequest = {
  body: string;                 // required
  replyToId?: string | null;    // a reply of the same post; null or absent = answering the post
}

type PostHeartResponse = { hearted: boolean; hearts: number }

type NotificationKind = "comment" | "reply" | "heart" | "follow" | "gamePublished" | "pinned" | "addedToCollection"
                      | "screenshotPosted"
                      | "postReply" | "postHeart";          // F031

type Notification = {
  ...F007, F018, F021 and F024,
  postId: string | null;         // postReply / postHeart: the post; null for every other kind
}

type NotificationSettings = {
  ...F007, F018, F021 and F024,
  postReplies: boolean;          // "postReply" kind; default true
  postHearts: boolean;           // "postHeart" kind; default true
}

type ReportTargetType = "game" | "comment" | "screenshot" | "collection" | "user" | "post"
                      | "postReply";     // F031: targetId = the reply id

type Report = {
  ...earlier,
  targetPostId: string | null;   // F031: "post" → the post id; "postReply" → the reply's post; null for other types
}
// Report for targetType "postReply": targetPreview = the reply body's first 140 code points at report time;
// targetGameId, targetImageUrl and targetImageFullUrl = null.
```
- Clients must still ignore notifications with an unknown `kind` (F007). Clients must treat a missing `postId` as `null`, a missing `postReplies`/`postHearts` as "not supported" (hide the switch), and a missing `targetPostId` as `null`.

### Endpoints
| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET 🔓 | /api/posts/{id}/replies | `?page=1&perPage=50` (1–200) | `Page<PostReply>`, oldest first (`createdAt` asc, then insertion order); `total` = `replyCount` |
| POST 🔒 | /api/posts/{id}/replies | `CreatePostReplyRequest` | 201 `PostReply` |
| DELETE 🔒 | /api/post-replies/{id} | – | 204 |
| PUT 🔒 | /api/posts/{id}/heart | – | `PostHeartResponse` `{ hearted: true }` (idempotent) |
| DELETE 🔒 | /api/posts/{id}/heart | – | `PostHeartResponse` `{ hearted: false }` (idempotent; 200 even if not hearted) |
| PUT 🔒 author/admin | /api/posts/{id}/lock | – | `Post` (idempotent) |
| DELETE 🔒 author/admin | /api/posts/{id}/lock | – | `Post` (idempotent) |

Request bodies are ignored on the heart and lock endpoints.

**`GET /api/posts/{id}/replies`**: unknown post → 404 `not_found` `Post not found` (checked before paging). `page`: default 1, non-integer → 400 `page must be an integer`. `perPage`: default **50**, clamped to **1–200**, non-integer → 400 `perPage must be an integer`. No rate limit.

**`POST /api/posts/{id}/replies`**, checked in this order:
1. Auth → 401.
2. Malformed JSON → 400 `bad_request`. Not an object, `body` missing, or a field with the wrong JSON type (for example `replyToId: 3`) → 422 `validation` (JSON extractor). Unknown fields are ignored.
3. Unknown post → 404 `Post not found`.
4. `Limit::PostReply` → 429 `rate_limited` with `Retry-After`.
5. The F030 body rules, with the review 11 forbidden set → 422 (`body must be 1–500 characters`, `body must be at most 12 lines`, `body must be plain text`).
6. `replyToId` is a string that names no reply, or a reply of another post → 404 `not_found` `Reply not found`.
7. The post is locked and the caller is neither its author nor an admin → 422 `validation` `Replies are turned off for this post`.
8. The post already has **200** replies → 422 `validation` `This post has reached 200 replies`. The insert is guarded (cap, lock and the post's existence), so concurrent replies can't exceed the cap or slip past a lock; a post deleted meanwhile → 404 `Post not found`.
9. 201 with the `PostReply` as the caller sees it.

**Reply rules:** with `replyToId` naming reply R, `replyTo` = R's author unless R's author is the caller (then `null`). Without it, `replyTo` = `null`. Nesting is one level: every reply belongs to the post.

**`DELETE /api/post-replies/{id}`**: auth → 401; unknown → 404 `Reply not found`; not the reply's author, the post's author or an admin → 403 `forbidden`. Deletes the reply and marks every open `postReply` report on it `resolved` with resolution `delete`, in one transaction. No rate limit.

**Hearts**, checked in this order: auth → 401; unknown post → 404 `Post not found`; `Limit::Heart` → 429; `PUT` on your own post → 422 `validation` `You can't heart your own post` (`DELETE` on your own post returns `{ hearted: false, hearts }`). `hearts` is the count after the change. Who hearted a post is never listed.

**Lock**, checked in this order: auth → 401; unknown post → 404 `Post not found`; neither the author nor an admin → 403 `forbidden`; `Limit::ThreadTools` → 429. `PUT` turns replies off (already locked: unchanged), `DELETE` turns them on. Returns the `Post` as the caller sees it. Locking never notifies, and never hides or deletes replies; hearts, deletes and reports keep working.

### Changed endpoints
- `GET /api/posts/{id}`, `GET /api/users/{u}/posts`, `POST /api/posts` and `GET /api/feed` (`FeedItem.post`): `Post` carries the four new fields.
- `DELETE /api/posts/{id}` and the report `delete` action on a post: also delete the post's replies and hearts and both kinds' notifications for it, and resolve open `postReply` reports on its replies with `delete`, in the same transaction.
- `POST /api/reports`:
  - `targetType: "postReply"` with `targetId` = a reply id; unknown → 404 `Reply not found`; your own reply → 422 `You can't report your own reply`;
  - an unknown `targetType` → 422 `targetType must be "game", "comment", "screenshot", "collection", "user", "post" or "postReply"`;
  - the duplicate-open rule (409) and `Limit::Report` are unchanged.
- `POST /api/admin/reports/{id}/resolve` for `postReply` reports: `dismiss` unchanged; `delete` → the effects of `DELETE /api/post-replies/{id}` (a reply already gone is not an error); `unpublish` → 422 `unpublish is only valid for game reports`; `clearProfile` → 422 `clearProfile is only valid for user reports`.
- `GET`/`PUT /api/notifications/settings`: `postReplies` and `postHearts`. A non-boolean → 422 `postReplies must be a boolean` / `postHearts must be a boolean`.
- `GET /api/notifications`: the two kinds and `postId`.

### Notifications: triggers and recipients
| Kind | Written when | Recipients | Group | Joins an unread group? |
|---|---|---|---|---|
| `postReply` | `POST /api/posts/{id}/replies` returns 201 | the post's author, and the reply's `replyTo` user | per post | yes; each reply is one event |
| `postHeart` | `PUT /api/posts/{id}/heart` inserts a heart | the post's author | per post | yes; one event per hearting user |

- **Never the actor**, and each recipient gets at most one notification per event.
- **Fields.** Both kinds: `game`, `commentId`, `threadId`, `collection` and `screenshot` = `null`; `creatorHeart` = `false`; `postId` = the post.
  - `postReply`: `actors` = the 1–3 most recent distinct repliers; `eventCount` = live replies in the group; `ownsThread` = the recipient wrote the post; `excerpt` = the first 140 code points of the newest live reply's current body; `path` = `/p/{postId}?reply={newestReplyId}`.
  - `postHeart`: `eventCount` = `actorCount`; `ownsThread` = `false`; `excerpt` = the first 140 code points of the post's body; `path` = `/p/{postId}`.
- **Coalescing, dedupe and retraction** follow F007: replies join the unread group; hearts notify once per actor while an event of theirs is stored; `DELETE …/heart` retracts the actor's event from an **unread** notification (review 4 toggle rule applies).
- **Deletion.** Deleting a reply (any path) removes its event, read or unread; a notification left with no events is deleted. Deleting the post deletes both kinds' notifications for it. Deleting a user deletes their events.
- **Settings** `postReplies` / `postHearts` are checked when writing. **Mutes:** F018 game and thread mutes never apply to these kinds.
- Best effort: a failure is logged and never changes the response. A refused request (4xx) writes nothing.
- **Visibility:** always visible while they have a live event (they have no game).

### Web routes
- `/p/{id}?reply={replyId}`: the post permalink with that reply highlighted and focused in the thread.

### Rate limits
- `POST /api/posts/{id}/replies`: **`Limit::PostReply`, 30 per 10 min, per user**.
- Post hearts share **`Limit::Heart`** (120 per 10 min) with comment hearts. Post locks share **`Limit::ThreadTools`** (60 per 10 min).
- Reply reports share `Limit::Report`. `GET …/replies` and `DELETE /api/post-replies/{id}` have no limit.

### Privacy
Replies are public like posts. A post's author learns who hearted it (notification actors); nobody else does. Excerpts are read at request time, so deletes apply at once. Report previews hold at most the first 140 code points of the reply.


## F035 additions
Explore creators page (spec: `docs/features/F035-explore-creators.md`; § 0 there settles every ambiguity). All earlier rules apply. There is one new endpoint, no changed endpoints, no new rate-limit bucket and no migration.

### Types
```ts
type CreatorSort = "popular" | "active" | "new"

type Creator = {
  user: UserRef;
  bannerUrl: string | null;     // F028 "/media/banners/{userId}.jpg?v={n}" (resolve against the API base); null = no banner
  bioExcerpt: string;           // the first 160 code points of the bio as stored ("" when empty); plain text, may contain "\n"
  games: number;                // >= 1: the user's published games
  plays: number;                // sum of GameSummary.plays over those games
  followers: number;            // users following this creator
  isFollowing: boolean;         // 🔓 the viewer follows this creator; false when anonymous and on the viewer's own card
  firstPublishedAt: string;     // RFC3339 millis Z: min over published games of COALESCE(firstPublishedAt, createdAt)
  lastActiveAt: string;         // RFC3339 millis Z: max over published games of max(that publish time, lastUpdatedAt)
}
```
- A **creator** is a user with at least one published game. Unpublished games are never counted, for any viewer.
- Clients must drop items that aren't objects with a `user.username` string.

### Endpoints
| Method | Path | Query | Response |
|---|---|---|---|
| GET 🔓 | /api/creators | `?sort=popular\|active\|new&page=1&perPage=24` | `Page<Creator>` |

**`GET /api/creators`**, checked in this order:
1. `sort`: absent or empty → `popular`. Anything else that isn't a `CreatorSort` → 400 `bad_request` `Unknown sort '{sort}' (expected popular, active or new)`. The echoed value is cut to its first 40 characters, as for comments.
2. `page`: default 1, clamped to 1–1,000,000; non-integer → 400 `bad_request` `page must be an integer`.
3. `perPage`: default **24**, clamped to **1–48**; non-integer → 400 `bad_request` `perPage must be an integer`.

Orders (each ends with the case-insensitive username, ascending, so pages are stable):

| `sort` | Order |
|---|---|
| `popular` | `followers` desc, `plays` desc, username asc |
| `active` | `lastActiveAt` desc, username asc |
| `new` | `firstPublishedAt` desc, username asc |

- `total` = the number of creators, which doesn't depend on the sort.
- The same list for every viewer: only `isFollowing` depends on the viewer. The viewer's own card is included.
- No rate limit, like `GET /api/games`.

### Web routes
- `/creators?sort=active&page=2`: the Explore creators page. `sort` is omitted for `popular` and `page` for 1. An unknown `sort` shows Popular. With `WEB_DIST` set it falls back to `index.html` like every SPA route.

### Privacy
Only public data: users with a published game are already visible through `GET /api/games`, and follower counts are already on profiles. `isFollowing` is about the viewer only.

## F032 additions
Home and discover 2, with F029 featured games on profiles folded in (spec: `docs/features/F032-home-and-discover-2.md`; § 0 there settles every ambiguity). All earlier rules apply, including F003, F004, F008, F028 and F035. There are three new endpoints, two changed endpoints, no new rate-limit bucket and one migration (`0027_f032.sql`).

### Types
```ts
type GameSort = "new" | "popular" | "top" | "favorites" | "trending"
              | "updated";          // F032: only games with lastUpdatedAt (F004), newest update first

type CreatorSpotlight = {
  day: string;                      // "YYYY-MM-DD", the current UTC date the pick belongs to
  creator: Creator | null;          // F035 Creator (isFollowing per viewer); null when there are no creators
  games: GameSummary[];             // 0–3 of the creator's own published games (see the endpoint)
}

type FeaturedGamesRequest  = { gameIds: string[] }        // 0–4 game ids, in display order
type FeaturedGamesResponse = { featured: GameSummary[] }  // the saved list after the read rule

type UserProfileResponse = {
  ...v1 + F002 + F028,
  featured: GameSummary[];          // F029/F032: 0–4 published games, in the user's order. Older servers omit it.
}
```

### New endpoints
| Method | Path | Query / Body | Response |
|---|---|---|---|
| GET 🔓 | /api/collections | `?page=1&perPage=12` | `Page<CollectionSummary>` |
| GET 🔓 | /api/creators/spotlight | – | `CreatorSpotlight` |
| PUT 🔒 | /api/users/me/featured | `FeaturedGamesRequest` | 200 `FeaturedGamesResponse` |

**`GET /api/collections`** (explore list; `POST /api/collections` is unchanged):
- Lists **public** collections that contain **at least 3 published games**, ordered by `updatedAt` desc, then `id` desc.
- `page`: default 1, clamped to 1–1,000,000; non-integer → 400 `bad_request` `page must be an integer`.
- `perPage`: default **12**, clamped to **1–48**; non-integer → 400 `bad_request` `perPage must be an integer`.
- Unknown query keys are ignored. `total` counts every matching collection.
- `gameCount` and `coverUrls` follow the F008 viewer rule (published games, plus the viewer's own).
- No rate limit, like `GET /api/games`.

**`GET /api/creators/spotlight`:**
- **Eligible creators** are the F035 creators (users with at least one published game), ordered by user `id` ascending.
- **Pick:** with `N` eligible creators and `d` = whole days from 1970-01-01 to the current UTC date, the creator is the one at 0-based index `d mod N`. Every viewer gets the same creator on the same UTC day.
- `creator` is that creator's F035 `Creator` object (`isFollowing` for the viewer; false when anonymous or for yourself).
- `games`: up to **3** of the creator's **published** games: first their F029 featured games that **they own**, in featured order, then their other published games by `plays` desc, `createdAt` desc, `id`. Featured games owned by other users are never included.
- With no eligible creators: `{ "day": "...", "creator": null, "games": [] }`.
- No query parameters, no rate limit.

**`PUT /api/users/me/featured`** (F029). Checks, in this order; the first failure wins and nothing is written on any error:

| Check | Status, code, message |
|---|---|
| signed out | 401 `unauthorized` |
| body is not an object with a `gameIds` array of strings | 422 `validation` (the JSON extractor's message) |
| more than 4 items | 422 `validation` `gameIds must have at most 4 items` |
| an id equal to an earlier one (`{i}` = the later index, 0-based) | 422 `validation` `gameIds[{i}] is a duplicate` |
| an id that is not a currently published game (unknown and unpublished alike), in order | 422 `validation` `gameIds[{i}] is not a published game` |

- Ids are compared exactly (no trimming or case folding).
- Any owner's games are allowed, including your own.
- On success the list **replaces** the previous one atomically; `[]` clears it.
- The response is the saved list after the read rule below. No rate limit (like `PATCH /api/users/me`).

### Changed endpoints
- **`GET /api/games`:**
  - `sort=updated` lists only games whose `lastUpdatedAt` is not null, ordered by `lastUpdatedAt` desc, then `id`. It combines with `q`, `tag` and `owner` like every sort; `total` counts only those games.
  - The unknown-sort message becomes `Unknown sort '{sort}' (expected new, popular, top, favorites, trending or updated)`.
- **`GET /api/users/{username}`:** the response gains `featured: GameSummary[]`.
  - **Read rule:** the saved games that are published **now**, in the saved order, for every viewer, the owner included. Unpublished games are hidden but stay saved and reappear if republished. Deleting a game or a user removes its rows.
  - `games`, `gamesTotal`, `stats` and paging are unchanged.

### Web routes
- `/`: the sectioned home page. `/` with any of the query keys `q`, `tag`, `sort` or `page` redirects (client-side, replacing the history entry) to `/browse` with the same query string.
- `/browse?q=&tag=&sort=&page=`: the full sortable game grid (it used to be `/`). `sort` is omitted for `new` and `page` for 1; an unknown `sort` shows New. With `WEB_DIST` set it falls back to `index.html` like every SPA route.
- Header search submits to `/browse?q=`. Game page tag chips link to `/browse?tag={tag}`.

### Privacy
- Everything listed is already public: public collections (F008), creator data (F035) and published games.
- Featured lists are public profile content chosen by their owner. Unknown and unpublished game ids get the same 422 message, so the endpoint can't be used to discover unpublished games.
- Featuring a game sends no notification to its owner.

### F032 implementation notes (backend, review 12 M1)
- **Creators snapshot delay.** `GET /api/creators` and `GET /api/creators/spotlight` read a snapshot that is refreshed every `CREATORS_TTL_SECS` (default 60 s). Most changes show up at most one TTL late:
  - new or removed creators
  - games, plays, `firstPublishedAt` and `lastActiveAt`
  - follower counts
  - display name, avatar, banner and bio excerpt
  - which creators are eligible for the spotlight

  `isFollowing` and the spotlight's `games` (including the F029 featured order) are always live. Response shapes, orders and errors are unchanged.
- **`sort=updated` with `owner=me`.** As with every other sort, the caller also sees their own unpublished games that have a `lastUpdatedAt`.

## F034 additions
Navigation and UI polish, with F037 About and Help folded in (spec: `docs/features/F034-navigation-and-ui-polish.md`; § 0 there settles every ambiguity). All earlier rules apply. There are **no new or changed endpoints, types, status codes, rate limits or migrations**; this section only lists the new client routes.

### Web routes
| Path | Auth | Content |
|---|---|---|
| `/about` | public | Static About page (F037). On the desktop app it also shows a "This app" section (version, server). |
| `/help` | public | Static Help/FAQ page (F037) with ten topics. |
| `/help?topic={helpTopicId}` | public | The same page, scrolled to and focusing the topic heading `#help-{helpTopicId}`. |

```ts
type HelpTopicId =
  | "account" | "playing" | "controls" | "saves" | "uploading"
  | "screenshots" | "collections" | "posts" | "reporting" | "desktop"
```
- `topic` is matched exactly (case-sensitive) against `HelpTopicId`. A missing, empty or unknown value shows the page from the top; it is never an error and never redirects.
- Links that use it: footer `Report a problem` → `/help?topic=reporting`; About `How reporting works` → `/help?topic=reporting`; Upload page `upload help` → `/help?topic=uploading`.
- With `WEB_DIST` set, both paths fall back to `index.html` like every SPA route (no server change). Under the desktop hash router they are `#/about` and `#/help?topic={id}`.

## F033 additions
Search page, with the F036 tags index folded in (spec: `docs/features/F033-search-page.md`; § 0 there settles every ambiguity). All earlier rules apply, including F008, F032 and F035. There are four new endpoints, one changed endpoint, one new rate-limit bucket (`Limit::Search`) and one migration (`0028_f033.sql`).

### Types
```ts
type SearchType = "games" | "people" | "collections" | "tags"   // client-side only (the ?type= of /search)

type GameSort = "new" | "popular" | "top" | "favorites" | "trending" | "updated"
              | "relevance";        // F033: best match for q first (see GET /api/games below)

type TagSort = "count" | "name"

type SearchCounts = {
  q: string;                        // the trimmed q as received (no @/# stripping, no case change)
  games: number;                    // 0–1000 each; 1000 means "1000 or more"
  people: number;
  collections: number;
  tags: number;
}

type PersonResult = {
  user: UserRef;
  bioExcerpt: string;               // the first 160 code points of the bio as stored ("" when empty); plain text, may contain "\n"
  games: number;                    // >= 0: the user's published games
  followers: number;                // users following this user
  isFollowing: boolean;             // 🔓 the viewer follows this user; false when anonymous and for yourself
}
```
- Clients must drop `PersonResult` items without a `user.username` string, and `TagCount` items without a non-empty `tag` string and a numeric `count`.

### Common rules for the four new endpoints
- **`q`:** trimmed (Unicode whitespace). More than **100** characters (code points) after trimming → 400 `bad_request` `q must be at most 100 characters`. Where `q` is required, missing or blank → 400 `bad_request` `q is required`.
- **Matching:** "contains" is a case-insensitive substring match for ASCII letters (other letters match case-sensitively). `%`, `_` and `\` in `q` are literal.
- **Paging:** `page` default 1, clamped to 1–1,000,000, non-integer → 400 `bad_request` `page must be an integer`. `perPage` non-integer → 400 `bad_request` `perPage must be an integer`; defaults and clamps per endpoint below. Unknown query keys are ignored.
- **Order of checks** (first failure wins): rate limit → `q` → `sort` (tags only) → `page` → `perPage`.
- **Rate limit:** `Limit::Search`, **120 per minute**, per user or per IP when anonymous, **shared** by all four endpoints. Exceeding it → 429 `rate_limited` with `Retry-After`.
- Public (🔓). Results are the same for every viewer apart from `isFollowing`; search never shows a viewer their own private collections or unpublished games.

### New endpoints
| Method | Path | Query | Response |
|---|---|---|---|
| GET 🔓 | /api/search | `?q=` (required) | `SearchCounts` |
| GET 🔓 | /api/search/people | `?q=` (required) `&page=1&perPage=24` | `Page<PersonResult>` |
| GET 🔓 | /api/search/collections | `?q=` (required) `&page=1&perPage=24` | `Page<CollectionSummary>` |
| GET 🔓 | /api/search/tags | `?q=` (optional) `&sort=count\|name&page=1&perPage=100` | `Page<TagCount>` |

**`GET /api/search/people`:**
- `q'` = `q` with **one** leading `@` removed. If `q'` is empty, the response is an empty page (`total` 0), not an error.
- Matches every account whose `username` or `displayName` contains `q'`. Bio, email and links are never searched.
- Order: `username` equals `q'` → `username` starts with `q'` → `displayName` starts with `q'` → the rest; within each, `followers` desc, then the case-insensitive username asc.
- `perPage`: default **24**, clamped to **1–48**. `total` counts every match.

**`GET /api/search/collections`:**
- Matches **public** collections that contain **at least 1 published game** and whose title or description contains `q`. (The F032 explore list's minimum of 3 doesn't apply.)
- Order: title equals `q` → title starts with `q` → title contains `q` → description only; within each, `updatedAt` desc, then `id` desc.
- `gameCount` and `coverUrls` follow the F008 viewer rule (unchanged `CollectionSummary`).
- `perPage`: default **24**, clamped to **1–48**.

**`GET /api/search/tags`:**
- Lists tags of **published** games with `count` = the number of published games carrying the tag (the `GET /api/tags` definition, without its top-50 cut).
- `q'` = `q` with **one** leading `#` removed, lowercased. Empty `q'` (including a missing `q`) lists every tag; otherwise tags containing `q'`.
- `sort`: absent or empty → `count`; `count` or `name`; anything else → 400 `bad_request` `Unknown sort '{sort}' (expected count or name)` (the echoed value is cut to its first 40 characters).
- Order: when `q'` is non-empty, the tag equal to `q'` first; then `count` → `count` desc, `tag` asc; `name` → `tag` asc.
- `perPage`: default **100**, clamped to **1–200**. `total` = the number of distinct matching tags.

**`GET /api/search`** (counts for the result tabs):
- `games`: published games matching `q` under the `GET /api/games?q=` rule (title, description or a tag contains `q`).
- `people`, `collections`, `tags`: the `total` the three endpoints above would return for this `q` (with their `@`/`#` rules).
- Each value is capped at **1000**.

### Changed endpoints
- **`GET /api/games`:** new `sort=relevance`.
  - With a non-empty `q`: title equals `q` → title starts with `q` → title contains `q` → a tag contains `q` → description only; within each, `plays` desc, `createdAt` desc, `id`. The filter, `total` and paging are unchanged.
  - Without `q` (missing or blank), `relevance` orders exactly like `new`.
  - It combines with `tag` and `owner` like every sort.
  - The unknown-sort message becomes `Unknown sort '{sort}' (expected new, popular, top, favorites, trending, updated or relevance)`.
  - Still no rate limit.
- `GET /api/tags`, `GET /api/collections` and `GET /api/creators` are unchanged.

### Rate limits
| Bucket | Endpoints | Quota | Key |
|---|---|---|---|
| `Limit::Search` | `GET /api/search`, `/api/search/people`, `/api/search/collections`, `/api/search/tags` (shared) | 120 / min | user, or IP when anonymous |

### Web routes
| Path | Auth | Content |
|---|---|---|
| `/search?q=&type=&sort=&page=` | public | The Search page. `type` is `people`, `collections` or `tags` (omitted for `games`; anything unknown shows Games). `sort=name` only on the Tags tab (omitted for `count`). `page` omitted for 1. Keys in the order `q`, `type`, `sort`, `page`. |
| `/tags` | public | Redirects (client-side, replacing the history entry) to `/search?type=tags`, the tags index. |
- The header search submits to `/search?q=` (it used to submit to `/browse?q=`), keeping `type` when already on `/search`. `/browse?q=` and the legacy `/?q=` → `/browse?q=` redirect are unchanged.
- With `WEB_DIST` set, both paths fall back to `index.html` like every SPA route. Under the desktop hash router they are `#/search?…` and `#/tags`.

### Privacy
- People search exposes only what profiles already show publicly (name, username, avatar, bio excerpt, published-game and follower counts) and never matches on email.
- Private collections, unpublished games and tags used only by unpublished games are never listed or counted, for any viewer.
- Recent searches are stored only on the device (`localStorage`); the server keeps no search history and logs no `q` beyond the normal request log.

## Review-fix additions (REVIEW-2026-12-10-13)
- **`GET /api/collections` (M1)** is served from a snapshot, refreshed every `CREATORS_TTL_SECS` (default 60 s) along with the creators snapshot.
  - **What the snapshot holds:** the eligible collection ids in order.
  - **What is read live:** each page's rows, including `gameCount`, cover images, owner and title. The eligibility rule is checked again live for each row.
  - **Staleness:**
    - A collection that newly becomes eligible, a change in order after an update, and `total` can each be up to one TTL plus one refresh late.
    - A collection that is made private, deleted, or drops below 3 published games disappears at once. So within that window a page can come back shorter than `perPage`, and `total` can be slightly off.
- **503 when no snapshot exists (L3).** `GET /api/creators`, `GET /api/creators/spotlight` and `GET /api/collections` return 503 `unavailable` with `Retry-After` (1–60 s) when no snapshot has ever been built and an inline build fails. The message is `The {creators|collections} list is temporarily unavailable; try again in {n} seconds`. A failed refresh keeps serving the previous snapshot.
- **Spotlight (L1):** the pick is memoised per UTC day. The same creator is shown all day while they stay eligible. If they become ineligible, a new pick is made, noticed within one TTL. A server restart may also pick again.
- **`clearProfile` (L2)** updates `/creators` and the spotlight immediately: the display name reverts to the username, and the avatar, banner and bio are cleared.

## F043 additions
Continue playing and play history, with F044 posts on game and collection pages folded in (spec: `docs/features/F043-continue-playing-and-game-posts.md`; § 0 there settles every ambiguity). All earlier rules apply, including F003, F004, F008, F030 and F031. This round adds five endpoints, changes one endpoint and adds one migration (`0029_f043.sql`). There is no new rate-limit bucket.

### Types
```ts
type PlayHistoryItem = {
  game: GameSummary;            // as GET /api/games returns it (published, or a draft the caller owns)
  lastPlayedAt: string;         // RFC3339 millis Z: the caller's most recent play of this game
  updatedSincePlayed: boolean;  // game.lastUpdatedAt is set and later than lastPlayedAt
}
```
- Clients must drop items without a `game` that has string `id` and `title` and an `owner.username` string, or without a string `lastPlayedAt`. A missing or non-boolean `updatedSincePlayed` reads as `false`.
- `Post` is unchanged (F030 + F031).

### New endpoints
| Method | Path | Query | Response |
|---|---|---|---|
| GET 🔒 | /api/users/me/history | `?page=1&perPage=24` | `Page<PlayHistoryItem>` |
| DELETE 🔒 | /api/users/me/history | none | 204 |
| DELETE 🔒 | /api/users/me/history/{gameId} | none | 204 |
| GET 🔓 | /api/games/{id}/posts | `?page=1&perPage=20` | `Page<Post>` |
| GET 🔓 | /api/collections/{id}/posts | `?page=1&perPage=20` | `Page<Post>` |

**`GET /api/users/me/history`** (private play history):
- 401 `unauthorized` without a valid token.
- Lists the caller's played games, `lastPlayedAt` desc, then `game.id` asc.
- An item is listed when its game is published or the caller owns it. Other games (unpublished by their owners) are left out of `items` and `total`, are kept, and reappear if published again. Deleted games are gone for good.
- `page`: default 1, clamped to 1–1,000,000. `perPage`: default **24**, clamped to **1–48**. A non-integer value → 400 `bad_request` `page must be an integer` / `perPage must be an integer`.
- Order of checks: 401 → `page` → `perPage`.

**`DELETE /api/users/me/history/{gameId}`:** removes that game from the caller's history and returns 204. It also returns 204 when the game isn't in the history, and when no such game exists, so it never reveals whether a game exists. The plays, stats, scores, achievements and saves are not touched. 401 without a token.

**`DELETE /api/users/me/history`:** removes every game from the caller's history → 204 (also when already empty). Nothing else is touched. 401 without a token.

**`GET /api/games/{id}/posts`** (posts with this game attached):
- 404 `not_found` `Game not found` unless the game is published or the caller owns it (the `GET /api/games/{id}` rule).
- Every post whose attachment is this game, `createdAt` desc, then `id` asc. Each `Post` is exactly what `GET /api/posts/{id}` returns for this viewer.
- `perPage`: default **20**, clamped to **1–50** (the `GET /api/users/{username}/posts` rule). Order of checks: 404 → `page` → `perPage`.
- No rate limit.

**`GET /api/collections/{id}/posts`** (posts with this collection attached):
- 404 `not_found` `Collection not found` unless the collection is public, or the caller owns it, or the caller is an admin (the `GET /api/collections/{id}` rule).
- Otherwise the same as `GET /api/games/{id}/posts`.

### Changed endpoints
- **`POST /api/games/{id}/play`:** when the caller is signed in, the play also sets that game's `lastPlayedAt` in their history to now. This happens after the existing checks (rate limit, 404), whether or not the play is counted: a play deduplicated by the 10-minute window still updates `lastPlayedAt`.
  - `lastPlayedAt` never moves backwards.
  - It is best effort: a failure to write the history never changes the response.
  - Anonymous plays record no history.
  - The response, the play counting and `play_events` are unchanged.

### Web routes
| Path | Auth | Content |
|---|---|---|
| `/me/history?page=` | signed in (otherwise login with `next`) | The Play history page: played games newest first, `Remove` per game, `Clear history`. `page` omitted for 1. |
- `/` gains a **Continue playing** shelf (up to 4 games, signed in only), and links to `/me/history`.
- `/games/{id}` gains a **Posts about this game** section, and public `/c/{id}` pages gain a **Posts about this collection** section (5 posts at a time).
- With `WEB_DIST` set, `/me/history` falls back to `index.html` like every SPA route. Under the desktop hash router it is `#/me/history`.

### Privacy
- Play history is visible only to its owner, through `/api/users/me/history`. No other endpoint, profile, feed item, search result, notification or admin view exposes it. Removing a game or clearing the history deletes the rows.
- History rows are created from signed-in plays only. The migration backfills each user's latest signed-in play per game from the existing play log, so a user's history starts with games played before this release.
- The game and collection post lists expose only posts that are already public (F030), and never reveal a draft game or a private collection to others (404).

## F036 additions
Tag pages, with F045 pinned posts folded in (spec: `docs/features/F036-tag-pages-and-pinned-posts.md`; § 0 there settles every ambiguity). All earlier rules apply, including F003 (tags), F008 (collection visibility), F017 (the pin pattern), F030 and F031. This round adds three endpoints, changes one endpoint and adds one migration (`0031_f036.sql`). There is no new rate-limit bucket.

### Types
```ts
type Post = {
  ...F030, F031,
  pinned: boolean;              // F045: the author pinned this post to their profile (at most one per author)
}
// Every Post the API returns carries it (posts, profile lists, the feed, game/collection post lists,
// the lock and pin endpoints). Older servers omit it: treat as false.

type UserProfileResponse = {
  ...F002, F028, F032,
  pinnedPost: Post | null;      // F045: the user's pinned post as this viewer sees it; null when none
}
// Older servers omit pinnedPost: clients show no pinned slot and no Pin buttons.
```
- `CollectionSummary` is unchanged (F008).

### New endpoints
| Method | Path | Body / Query | Response |
|---|---|---|---|
| PUT 🔒 author | /api/posts/{id}/pin | – | `Post` (idempotent) |
| DELETE 🔒 author | /api/posts/{id}/pin | – | `Post` (idempotent) |
| GET 🔓 | /api/tags/{tag}/collections | `?page=1&perPage=12` | `Page<CollectionSummary>` |

Request bodies are ignored on the pin endpoints.

**`PUT /api/posts/{id}/pin`** (pin to the author's profile), checked in this order:
1. Auth → 401 `unauthorized`.
2. Unknown post → 404 `not_found` `Post not found`.
3. The caller isn't the post's author → 403 `forbidden`. Admins can't pin other people's posts.
4. `Limit::ThreadTools` → 429 `rate_limited` with `Retry-After`.
5. In one transaction, the author's other pinned post (if any) is unpinned and this post is pinned. If it is already pinned, nothing changes. If the post is deleted meanwhile → 404 `Post not found`, and the earlier pin is kept.
6. 200 with the `Post` as the caller sees it (`pinned: true`).

**`DELETE /api/posts/{id}/pin`**: the same checks 1–4. Unpins the post (if it isn't pinned: unchanged) → 200 with the `Post` (`pinned: false`).

Pins write no notifications and no feed events. Deleting a post (by its author, an admin or a report `delete`) removes its pin.

**`GET /api/tags/{tag}/collections`** (collections featuring a tag's games):
- `{tag}` is the percent-decoded path segment, trimmed and lowercased (the F003 tag rule). A blank tag, a tag longer than 24 characters, or a tag that no published game carries → 200 with an empty page (`total` 0). There is never a 404 or 400 for the tag.
- Lists **public** collections that contain **at least one published game** carrying the tag. Private collections are never listed, for any viewer (including their owner and admins).
- Order: the number of published games in the collection that carry the tag, desc; then `updatedAt` desc; then `id` desc.
- `gameCount` and `coverUrls` follow the F008 viewer rule (unchanged `CollectionSummary`).
- `page`: default 1, clamped to 1–1,000,000. `perPage`: default **12**, clamped to **1–48**. A non-integer value → 400 `bad_request` `page must be an integer` / `perPage must be an integer`. Order of checks: `page` → `perPage`.
- `total` counts every matching collection.
- No rate limit.

### Changed endpoints
- **`GET /api/users/{username}`:** gains `pinnedPost` (`Post | null`). It is the same post for every viewer; the `Post` fields that depend on the viewer (`canDelete`, `myHeart`, the attachment's visibility) follow F030/F031.
- **Every `Post`:** gains `pinned`.
- **`GET /api/users/{username}/posts`:** the order (`createdAt` desc, then `id` asc) and `total` are unchanged. The pinned post stays in its place with `pinned: true`. Clients that show it at the top drop it from the list by id.
- `GET /api/games?tag=` is unchanged. The tag page uses it for its grid and count.

### Rate limits
| Bucket | Endpoints | Quota | Key |
|---|---|---|---|
| `Limit::ThreadTools` (existing, shared with F017 comment pins/locks, F020 comment settings and F031 post locks) | `PUT`/`DELETE /api/posts/{id}/pin` | 60 / 10 min | user |
- `GET /api/tags/{tag}/collections` has no limit, like `GET /api/games?tag=`.

### Web routes
| Path | Auth | Content |
|---|---|---|
| `/tags/{tag}?sort=&page=` | public | The tag page: `#tag` with its game count, the game grid sorted like `/browse` (`sort` omitted for `new`; `page` omitted for 1; keys in the order `sort`, `page`), and the public collections featuring the tag's games. `{tag}` is `encodeURIComponent` of the lowercased tag. A different case or surrounding spaces redirect (client-side, replacing the history entry) to the canonical path, and a blank tag redirects to `/search?type=tags`. |
- Tag chips on game pages, the home page's tag chips and the Search Tags tab now link to `/tags/{tag}`. `/browse?tag=` keeps working unchanged, and `/tags` still redirects to `/search?type=tags`.
- Share links are `{origin}/tags/{tag}` (desktop: `{serverBase}/tags/{tag}`).
- With `WEB_DIST` set, `/tags/{tag}` falls back to `index.html` like every SPA route. Under the desktop hash router it is `#/tags/{tag}`.
- Profiles show the pinned post first, labelled `Pinned`, in the Posts section and the Overview's Posts shelf.

### Privacy
- A pinned post is a public post; pinning reveals nothing new. Only the author can pin or unpin.
- The tag collections list exposes only public collections with published games, and never reveals private collections, unpublished games, or tags used only on unpublished games.

## Review-fix additions (REVIEW-2026-12-11-14)
- **Search is gated (H1).** These endpoints share a concurrency gate of `SEARCH_CONCURRENCY` permits (default 2, out of 8 database connections):
  - `GET /api/search`
  - `/api/search/people`
  - `/api/search/collections`
  - `/api/search/tags` with a `q`
  - `GET /api/games` with a non-empty `q`

  When no permit is free, they return 503 `unavailable` with `Retry-After: 1` and `Search is busy; try again in a moment`. Checks run in this order: rate limit, then validation, then the permit. A 503 refunds the rate-limit token.
- **`GET /api/games` with a non-empty `q`** now uses the shared `Limit::Search` bucket (120 per minute). Its 429 comes before validation. Without `q`, the endpoint is unlimited as before.
- **IPv6 rate-limit keys.** Per-IP rate limits key IPv6 clients by their /64. IPv4-mapped IPv6 addresses count as plain IPv4.
- **Tags snapshot (M1).** These are served from a snapshot that is up to `CREATORS_TTL_SECS` (default 60 s) stale:
  - `GET /api/tags`
  - the unfiltered tags index (`/api/search/tags` with no `q`)
  - the bare-`#` tags count of `GET /api/search`

  They can return the snapshot 503 if the snapshot was never built. Filtered tag search reads live data.

### F036 implementation notes (as shipped)
- **`GET /api/tags/{tag}/collections` is rate-limited and gated**, which replaces "No rate limit" above. Checks run in this order:
  1. `page`, then `perPage`, each giving 400 if invalid.
  2. A blank tag, or one over 24 characters, returns an empty page straight away, with no query and no token.
  3. The shared `Limit::Search` bucket (120 per minute) gives 429 when empty.
  4. The search gate gives 503 `unavailable` with `Search is busy; try again in a moment` and `Retry-After: 1` when no permit is free. The token is refunded.

  An unknown tag still goes through the rate limit and the gate.
- **Pin and unpin:** a 404 or 403 comes before the 429. Pinning a post that is already pinned still spends a `ThreadTools` token, the same as lock.
- **Collections that turn private:** collections that are no longer public by the time the rows load are dropped from the page.

## F041 additions
Link previews (Open Graph and Twitter cards), with F048 route-change focus folded in (spec: `docs/features/F041-link-previews-and-route-focus.md`; § 0 there settles every ambiguity). **No API endpoint changes, no migration** (the next free number stays `0032`), and no new rate-limit bucket. This section changes what the server returns for web app pages when `WEB_DIST` is set. F048 is client-only and is described under ARCHITECTURE § F041 additions.

### Configuration
- **`PUBLIC_ORIGIN`** (existing; validated by `parse_public_origin`) is also the origin of every absolute URL in link previews (`canonical`, `og:url`, `og:image`, `twitter:image`).
- When it is unset, previews have titles and descriptions but no URLs or images, and the card is `summary`. The server never derives the origin from `Host` or `X-Forwarded-*` for previews.

### Template markers
- The web app's `index.html` holds the default head tags between the exact markers `<!-- pf:meta -->` and `<!-- /pf:meta -->` (spec § 0.7). The server replaces that whole region, markers included, with a page-specific block.
- An `index.html` without both markers is never modified.

### Matched web routes
The server matches the request path, ignoring the query. It splits on `/`, then percent-decodes each segment as strict UTF-8. One trailing `/` is allowed. The literal segments match ASCII case-insensitively.

| Path | Previewed when | Variable segment rule |
|---|---|---|
| `/games/{id}` | the game exists and is published | `id`: 1–64 of `[A-Za-z0-9_-]` |
| `/u/{username}`, and its sections `/u/{username}/posts`, `/u/{username}/games`, `/u/{username}/screenshots`, `/u/{username}/collections` (not the top-level `/games`) | the user exists | `username`: 3–24 of `[A-Za-z0-9_]`, looked up case-insensitively |
| `/p/{id}` | the post exists | as for games |
| `/c/{id}` | the collection exists and is public | as for games |
| `/tags/{tag}` | the tag has at least one published game (tags snapshot) | decoded, trimmed, lowercased, 1–24 characters |

Every other path, a segment that breaks its rule, or a target that is unknown, unpublished or private gets `index.html` **unchanged**.

### Preview content
`N` = the display name (or the username when it is blank). Texts are cleaned (controls, bidi controls, U+2028/U+2029 and zero-width characters become spaces, whitespace collapses, trimmed) and cut to a maximum number of code points, ending with `…` when cut. All values are HTML-escaped (`& < > " '`).

| Target | Title `T` (max) | Description `D` (max 200) | `og:type` | Canonical path | Image |
|---|---|---|---|---|---|
| Game | game title (100) | description, else `A game by {N} on Pixelforge Arcade.` | `website` | `/games/{id}` | thumbnail (large card) |
| Profile | `{N} (@{username})` | bio, else `{N} on Pixelforge Arcade: games, posts and collections.` | `profile` | `/u/{username}` (stored case) plus `/{section}` when requested | banner (large card), else avatar (summary card) |
| Post | `Post by {N} (@{username})` | body | `article` | `/p/{id}` | an attached published game's thumbnail, or an attached public collection's first cover (large card); else the author's avatar (summary card) |
| Collection | collection title (100) | description, else `A collection by {N} on Pixelforge Arcade.` | `website` | `/c/{id}` | the first published game with a thumbnail, in collection order (large card) |
| Tag | `#{tag}` | `{n} games tagged #{tag} on Pixelforge Arcade.` (`1 game tagged …`; `n` with `,` separators) | `website` | `/tags/{encodeURIComponent(tag)}` | the newest published game with the tag and a thumbnail (large card) |

The block's tags, in order (the `[…]` tags only with an origin, and the image tags only with an image):
```html
<title>{T} · Pixelforge Arcade</title>
<meta name="description" content="{D}" />
[<link rel="canonical" href="{origin}{path}" />]
<meta property="og:site_name" content="Pixelforge Arcade" />
<meta property="og:type" content="{type}" />
<meta property="og:title" content="{T}" />
<meta property="og:description" content="{D}" />
[<meta property="og:url" content="{origin}{path}" />]
[<meta property="og:image" content="{origin}{imagePath}" />]
[<meta property="og:image:alt" content="{alt}" />]
<meta name="twitter:card" content="summary_large_image | summary" />
<meta name="twitter:title" content="{T}" />
<meta name="twitter:description" content="{D}" />
[<meta name="twitter:image" content="{origin}{imagePath}" />]
[<meta name="twitter:image:alt" content="{alt}" />]
```
- `{imagePath}` is the existing media path with its `?v={n}` version (`/media/thumbnails/…`, `/media/banners/…`, `/media/avatars/…`).
- The block never contains `<script`, `<style`, `<base` or `http-equiv`.

### Responses and caching
- **Previewed page:**
  - 200, `Content-Type: text/html; charset=utf-8`, `Cache-Control: no-cache`, `Vary: accept-encoding`, gzipped when accepted;
  - no `Last-Modified` and no `ETag`;
  - HEAD gets the same headers without a body.
- **Not previewed:** exactly the earlier `index.html` response, byte-identical, with `Last-Modified`, 304 on `If-Modified-Since`, and `no-cache`.
- **Status:** always 200 for these paths, as before (the SPA shows its own not-found page).
- **The viewer doesn't matter:** cookies and `Authorization` are ignored, so the response depends only on the path.
- **Staleness:**
  - Previews are cached in memory for up to 60 s.
  - Editing, unpublishing or deleting a game, editing or deleting a collection, deleting a post, and an admin `clearProfile` take effect at once.
  - Tag counts can additionally lag by the tags snapshot's `CREATORS_TTL_SECS`.
- `/assets/*`, `*.map`, `/`, `/index.html` and real files in `WEB_DIST` are unchanged.

### Web routes
- No new routes.
- F048: after a client-side navigation to another page, focus moves to the new page's `h1`, or a polite live region (`#pf-route-announcer`) reads the page title. This works the same under the desktop hash router (`#/…`).

### Privacy
- Unpublished games, private collections and hidden post attachments never appear in a preview. Their paths return the same bytes and headers as an unknown id, so a preview reveals neither their titles nor whether they exist.
- Previews show only what the public page already shows to a signed-out visitor: titles, descriptions, bios, post bodies, display names, usernames and public media.

## F038 additions
Images in posts, with F039 composer 2 (attachment picker and drafts) folded in (spec: `docs/features/F038-images-in-posts-and-composer-2.md`; § 0 there settles every ambiguity). All earlier rules apply, including F005 (image pipeline, busy 503, refunds), F028 (forbidden set), F030/F031/F036 (posts) and F041 (previews). There are two new endpoints, one changed endpoint, one new rate-limit bucket and a new media path. F039 is client-only: the picker uses existing endpoints, and drafts live on the device.

### Types
```ts
type PostImage = {
  id: string;                          // UUID v4
  imageUrl: string;                    // "/media/post-images/{id}.png" or ".jpg" (full size, longer side ≤ 2048)
  thumbUrl: string;                    // "/media/post-images/{id}_t.jpg" (fits 960×960, never upscaled)
  width: number;                       // of the stored full image (after scaling and EXIF orientation)
  height: number;
  alt: string;                         // "" = no description; plain text, one line, ≤ 400 code points
}

type PostImageUpload = {
  id: string;                          // UUID v4; pass it in CreatePostRequest.images
  imageUrl: string;
  thumbUrl: string;
  width: number;
  height: number;
  expiresAt: string;                   // RFC3339 millis Z: upload time + 24 h; after it, the id can't be posted
}

type CreatePostImageRef = {
  id: string;                          // a PostImageUpload id of the caller's, not yet posted, not expired
  alt?: string | null;                 // null/absent = ""; see "Alt text rules"
}

type Post = {
  ...F036,
  images: PostImage[];                 // F038: 0–4, in the order they were posted; the same for every viewer. Older servers omit it (treat as []).
}

type CreatePostRequest = {
  ...F030,
  images?: CreatePostImageRef[] | null; // F038: 0–4; null, absent and [] mean none
}
```
- `Post.body` may be `""` when `images` is non-empty. Clients render no body paragraph then.
- `Report` rows with `targetType: "post"`: `targetImageUrl` and `targetImageFullUrl` are the post's first image's `thumbUrl` and `imageUrl` while it exists; otherwise null (as before).

### Endpoints
| Method | Path | Body / Query | Response |
|---|---|---|---|
| POST 🔒 | /api/post-images | multipart, field `image` (PNG/JPEG/WebP ≤ 2 MB) | 201 `PostImageUpload` |
| DELETE 🔒 uploader | /api/post-images/{id} | – | 204 |

**`POST /api/post-images`**, checked in this order:
1. Auth → 401.
2. `Limit::PostImage` → 429 `rate_limited` with `Retry-After`.
3. Multipart (body limit 3 MiB → 413 `payload_too_large`; malformed → 400 `bad_request`). Field `image`; other fields are ignored. Missing or empty → 422 `image file is required`.
4. Over 2 MB → 413 `payload_too_large` `image must be at most 2MB`. Not PNG, JPEG or WebP by magic bytes → 422 `image must be a PNG, JPEG or WebP image`.
5. Up to 20 expired pending images (anyone's) are deleted. This never fails the request.
6. The caller already has **8** pending (unposted, unexpired) images → 422 `You have 8 images waiting to be posted; post or remove some first`.
7. More than 2 image decodes running server-wide → 503 `unavailable` `The server is busy, try again in a few seconds` with `Retry-After: 5`. The token is refunded.
8. Decode and re-encode (the F005 rules) → 422 `image could not be decoded`, `image must be between 64 and 4096 pixels per side`, or `image is too large to process; use fewer pixels or 8-bit color`. A 422 keeps the token spent; a 5xx refunds it.
9. 201 `PostImageUpload`. The pending cap is checked again atomically with the insert; losing that race → the step 6 422.

Processing: the EXIF orientation is applied, the longer side is scaled down to 2,048 when larger, alpha is flattened on black, and the image is re-encoded as PNG (PNG input, unless that PNG is over 4 MiB) or JPEG quality 90. The thumbnail is JPEG quality 80 within 960 × 960. No metadata (EXIF, XMP, text chunks, ICC) is kept.

**`DELETE /api/post-images/{id}`:** auth → 401. Only a pending image uploaded by the caller can be deleted; anything else (unknown, someone else's, already posted) → 404 `not_found` `Image not found`. 204 deletes the row and its files. No rate limit.

### Changed: `POST /api/posts`
F030 steps 1–5 are unchanged, except that the body rule allows an empty body (0–500 code points after trimming) when `images` has at least one entry. Without images it stays 1–500, and the message stays `body must be 1–500 characters` in both cases. Then:

6. **Image list rules**, first failure wins (422 `validation`):
   - more than 4 entries → `A post can have at most 4 images`;
   - the same `id` twice → `Each image can be added only once`;
   - each `alt`, in list order, by the "Alt text rules" below.
7. **The 24-hour cap** (F030 step 6) → 422, unchanged.
8. **Attaching:** each image, in list order, must be a pending image uploaded by the author, created less than 24 hours ago. Otherwise → 422 `Image {k} is no longer available; upload it again` (`k` 1-based), and nothing is created: the post, the other images and the cap are unchanged. Steps 7 and 8 and the feed event run in one transaction.
9. 201 `Post` with `images` in list order.

A post can combine images with a game or collection attachment. Images can't be added, removed or reordered after posting.

### Alt text rules (`images[].alt`)
| Step | Rule | Message |
|---|---|---|
| 1 | `null` or absent → `""`; leading and trailing whitespace is trimmed | – |
| 2 | at most 400 Unicode scalar values | `alt must be at most 400 characters` |
| 3 | no character from the shared forbidden set (F028, with the review 11 additions), including `\n` | `alt must be plain text` |

The stored and returned alt is the result of step 1.

### Changed endpoints (read side)
- Every response that carries a `Post` carries `images`: `GET /api/posts/{id}`, `GET /api/users/{u}/posts`, `GET /api/games/{id}/posts`, `GET /api/collections/{id}/posts`, `GET /api/feed` (`postCreated`), `UserProfileResponse.pinnedPost`, and the F031 lock and F045 pin responses.
- `DELETE /api/posts/{id}` and the report action `delete` also delete the post's images and their files.
- `POST /api/reports` with `targetType: "post"`: when the body is empty, `targetPreview` is `Image post`.
- `GET /api/admin/reports`: post rows carry the first image as `targetImageUrl`/`targetImageFullUrl` (see Types).

### Media
- `GET /media/post-images/{id}.{png|jpg}` and `/media/post-images/{id}_t.jpg`.
- Headers: as `/media/screenshots` (`Cache-Control: public, max-age=3600` on 200/304, `no-store` otherwise; `X-Content-Type-Options: nosniff`; `Content-Security-Policy: sandbox`).
- The bytes of an id never change, so URLs carry no `?v=`. After a delete or expiry they return 404.

### Link previews (F041)
`/p/{id}` for a post with images uses the **first image** (`imageUrl`, full size) as `og:image`/`twitter:image`, with `og:image:alt` = its alt text (cleaned, at most 200 code points), or the preview title `Post by {N} (@{username})` when the alt is empty. The card is `summary_large_image`. This comes before the F041 attachment and avatar rules. When the body is empty, the description is `{N} shared an image.` or `{N} shared {n} images.`

### Rate limits
- `POST /api/post-images`: **`Limit::PostImage`, 30 per hour, per user** (its own bucket, separate from `Limit::Image` and `Limit::Screenshot`). Refunded on a busy 503 and on 5xx; kept on 4xx.
- `DELETE /api/post-images/{id}`: no limit.
- `POST /api/posts` keeps `Limit::Post` and the 25-per-24-hours cap, so at most 100 images per user can be posted per day.

### Web routes
- No new routes. `/u/{username}/posts?attach=` keeps working and takes precedence over a draft's attachment.
- **Drafts (F039, client only):** the web and desktop apps keep the unsent post text and attachment per user in `localStorage["webgame.posts.draft.{userId}"]`. They never keep images. Logging out removes the draft.

### Privacy
- Uploaded images lose all metadata, including GPS location.
- A pending image is reachable only by its URL (a random UUID) and expires after 24 hours. Nothing lists pending images.
- Images are as public as their post. Report previews show the first image to admins only while the post exists.

## Review-fix additions (REVIEW-2026-12-13-15)
- **Client error handling:** `ApiError.fromResponse` reads `Retry-After` into `retryAfter` on 503 responses as well as 429s.
- **Route focus (F048, L1):** a REPLACE that doesn't change the outlet key (for example the canonical-case redirect `/u/Mia` to `/u/mia`) counts as `"none"`: no announcement and no new focus routine.
- **Search gate fairness (M1).** These rules apply to `/api/search*`, to `GET /api/games` with a `q`, and to `GET /api/tags/{tag}/collections`.
  - **Keys:**
    - An anonymous search uses one key, `ip:{bucket}`: the IPv4 address, or the IPv6 /64.
    - A signed-in search uses two keys, `user:{id}` and `ip:{bucket}`.
  - **Rate limit:** each search takes one `Limit::Search` token (120 per minute) from every key, all or nothing. A 429 takes nothing and carries the longest `Retry-After`. Accounts behind one address therefore share that address's 120 per minute.
  - **Per-key cap:** each key has at most 2 searches in flight at once. That is enough for the Search page's counts request plus its list request.
  - **Waiting:** a request over the per-key cap, or one that finds no permit free, waits up to 250 ms in arrival order. After that it gets 503 `unavailable` with "Search is busy; try again in a moment" and `Retry-After: 1`.
  - **Refunds:** on a 503, each charged bucket is refunded at most once per second, so polling faster than `Retry-After` uses up the quota.
  - **Gate size:** `SEARCH_CONCURRENCY` now defaults to 3, so one key can never hold every permit.
- **Source maps (L4).** A path ending in `.map` returns 404 only in these cases:
  - it is under `/assets/`;
  - it is a single segment at the root;
  - it is a real file under `WEB_DIST`;
  - it is malformed.

  Every other path is a client route and is served the page, for example `/tags/road.map`.

## F042 additions
Block users, first half (F042a; spec: `docs/features/F042-block-users.md`; § 0 there settles every ambiguity). All earlier rules apply. There are four new endpoints, one new response field, one new rate-limit bucket, a 403 rule on nine write endpoints, and filters on five read endpoints. "A" is the blocker and "B" the blocked user.

### Types
```ts
type BlockResponse = { blocked: boolean }     // the caller's block of that user after the request

type BlockedUser = {
  user: UserRef;
  blockedAt: string;                         // RFC3339 millis Z
}

type BlockedIds = {
  ids: string[];                             // every user id the caller has blocked, newest first; at most 1000
}

type UserProfileResponse = {
  ...F036,
  blocked: boolean;                          // 🔓 the viewer has blocked this user; false when anonymous or viewing yourself.
                                             // Never says whether this user blocked the viewer. Older servers omit it (treat as false).
}
```

### Endpoints
| Method | Path | Body / Query | Response |
|---|---|---|---|
| PUT 🔒 | /api/users/{username}/block | – | `BlockResponse` (`blocked: true`) |
| DELETE 🔒 | /api/users/{username}/block | – | `BlockResponse` (`blocked: false`) |
| GET 🔒 | /api/users/me/blocks | `page`, `perPage` (default 20, 1–100) | `Page<BlockedUser>` |
| GET 🔒 | /api/users/me/blocks/ids | – | `BlockedIds` |

**`PUT /api/users/{username}/block`**, checked in this order:
1. Auth → 401.
2. `Limit::Block` → 429 `rate_limited` with `Retry-After`.
3. Unknown username (case-insensitive) → 404 `not_found` `User not found`.
4. Yourself → 422 `validation` `You can't block yourself`.
5. Already blocked → 200 `{ blocked: true }`, and nothing changes.
6. The caller already has **1,000** blocks → 422 `validation` `You can block at most 1000 users`.
7. In one transaction:
   - the block is stored;
   - the follows in **both** directions are removed (`followers`/`following` counts change). A's follow notification in B's unread inbox is retracted, as an unfollow does;
   - every notification event caused by B in A's notifications is deleted, read or unread. Notifications left with no event are deleted. Coalesced ones keep their other actors.
8. 200 `{ blocked: true }`.

Hearts, heart counts, reply counts, posts, replies, comments, screenshots, collections, ratings, favorites, scores and F018 mutes are not changed. B isn't notified.

**`DELETE /api/users/{username}/block`:** steps 1–4 as above, then 200 `{ blocked: false }`, whether or not a block existed. Nothing is restored: no follows, no notifications.

**`GET /api/users/me/blocks`:** auth → 401. `page`/`perPage` are parsed with the shared paging rules (400 `bad_request` on garbage; `perPage` clamped to 1–100). Items are newest block first, with `total`.

**`GET /api/users/me/blocks/ids`:** auth → 401. Returns all of the caller's blocked ids, newest first.

### Interaction rule (403)
While a block exists **in either direction** between the caller and another user, the endpoints below answer **403 `forbidden` `You can't interact with this user`**. The message is identical in every case and never says who blocked whom. The check comes after the endpoint's existing 401, 404 and 429 checks (so it reveals nothing about targets that don't exist) and before any write. Endpoints that already validated the body before their 404 step (post and reply creation, comments, collections) keep that order, so a malformed body can get its 422 before the 403 (review 16 L5).

| Endpoint | The other user(s) checked |
|---|---|
| `PUT /api/users/{username}/follow` | the target |
| `PUT /api/posts/{id}/heart` | the post's author |
| `PUT /api/comments/{id}/heart` | the comment's author |
| `POST /api/posts/{id}/replies` | the post's author, and the author of `replyToId` |
| `POST /api/games/{id}/comments` | the game's owner; for a reply also the thread root's author and the parent comment's author |
| `POST /api/games/{id}/screenshots` | the game's owner |
| `POST /api/posts` with `gameId` or `collectionId` | the attached game's or collection's owner |
| `PUT /api/collections/{id}/games/{gameId}` | the game's owner |
| `POST /api/collections` with `gameId` | the game's owner |

- **Never refused by a block:**
  - `DELETE …/follow`, `DELETE …/heart`, deleting your own content, and `POST /api/reports`;
  - ratings, favorites, plays, scores, and `PUT /api/users/me/featured`;
  - every read;
  - every owner and admin moderation tool (comment delete, pin, unpin, lock, unlock, comment settings, post lock, admin deletes and clears).
- Admins can block and be blocked. Their own follows, replies, hearts and comments follow this rule like anyone's.
- **Notifications:** no notification of any kind is written while a block exists in either direction between the recipient and the actor. This includes F046 `mention` when it ships. Unblocking doesn't bring back skipped or deleted notifications.

### Changed endpoints (read side)
These apply only to a signed-in viewer A, for users A has blocked. Anonymous requests are unchanged.
- **`GET /api/feed`:** `gamePublished`/`gameUpdated` items shown because A favorited one of B's games are left out. Other kinds already come only from followed users, and a block removes the follow.
- **`GET /api/feed/suggestions`:** never suggests a user A has blocked, nor a user who has blocked A.
- **`GET /api/search/people`** and the `people` count of **`GET /api/search`:** B is left out, and `total` and the count agree.
- **`GET /api/creators`:** B is left out, and `total` is reduced by the number of left-out creators, so pages stay consistent.
- **`GET /api/creators/spotlight`:** when the day's creator is B, the response is `{ day, creator: null, games: [] }` for A.
- **`GET /api/users/{username}`:** gains `blocked`.
- **Unchanged:** every post, reply, comment, screenshot, tag and follower list, and (until F040) collection lists. They return B's content to A as before (since F040, Explore collections and collection search leave out blocked curators; see § F040), and clients collapse it (see "Web clients"). F041 link previews never depend on a viewer and are unchanged.

### Rate limits
- `PUT` and `DELETE /api/users/{username}/block`: **`Limit::Block`, 60 per 10 minutes, per user**, shared.
- `GET /api/users/me/blocks` and `…/ids`: no limit.

### Web clients
- **Profiles:** `/u/{username}` has `Block`/`Unblock` controls in the header for signed-in visitors other than the user. Blocking asks for confirmation first.
- **Blocked profile view:** a blocked profile shows a notice with `View profile` before its sections.
- **Collapsed items:** posts, post replies, comments and screenshot tiles by a blocked user are collapsed to `Hidden: you blocked @{username}.` with a `Show` button. They are never removed from a list.
- **Settings:** Settings has a **Blocked users** section, 20 per page, with `Unblock`. There are no new routes.
- **Desktop:** the same UI. No desktop-specific behaviour.

### Privacy
- Blocks are private to the blocker. No endpoint returns who blocked a user, including to admins. `blocked` and both list endpoints describe only the caller's own blocks.
- The blocked user isn't notified. They can notice that interactions fail with the 403 above, and that the follows between them are gone.
- Blocks never appear in reports, admin rows, link previews or the feed.

## F046 additions
@mentions in posts, post replies and game comments (spec: `docs/features/F046-mentions.md`; § 0 there settles every ambiguity). All earlier rules apply, including F042 (blocks). There is one new endpoint, three new response fields, one new notification kind with a setting, and two new rate-limit buckets. No request body changes: mentions are parsed from the existing `body`.

### Grammar (normative; clients implement the same rules)
Mentions are parsed from the **stored** body of a post, a post reply or a comment (top-level or reply). Captions, alt text, bios, titles, descriptions and notes are never parsed. A token is `@` + a name, where:
1. **Name:** a maximal run of `[A-Za-z0-9_]` of length 3–24. Other lengths aren't tokens; names are never truncated.
2. **Left boundary:** the `@` is at index 0, or follows U+0020, U+000A, U+00A0, U+3000, `(`, `[`, `{`, `<`, `"` or `'`.
3. **Right boundary:** the character after the name isn't `@`.
4. **Not in a URL:** the word containing the `@` (a maximal run of characters other than U+0020, U+000A, U+00A0 and U+3000) doesn't contain `://`.

- **Matching:** names match `username` case-insensitively.
- **Candidates:** the distinct lowercased names in order of first appearance, **at most 5 per item**. Later distinct names are ignored, and an unknown name still uses its slot.
- **Never an error:** parsing never rejects or changes a body.

### Types
```ts
type Post = {
  ...F045 and F038,
  mentions: UserRef[];          // users resolved when the post was written, in first-appearance order; at most 5; [] when none
}

type PostReply = {
  ...F031,
  mentions: UserRef[];          // as Post.mentions
}

type Comment = {
  ...F017 and F018,
  mentions: UserRef[];          // as Post.mentions (top-level comments and replies)
}

type NotificationKind = ...F031 | "mention";

type Notification = {
  ...F031,
  mentionIn: "post" | "postReply" | "comment" | null;   // mention only; null for every other kind
}

type NotificationSettings = {
  ...F031,
  mentions: boolean;            // "mention" kind; default true
}

type MentionSuggestion = {
  user: UserRef;
  following: boolean;           // the caller follows this user
}

type MentionSuggestions = { items: MentionSuggestion[] }   // at most 8
```
- **Resolution is fixed at write time:** `mentions` lists the users that matched when the item was written. It doesn't change when someone later registers a typed name. A deleted user is removed from it. Items written before F046 have `mentions: []`.
- **Viewer-independent:** `mentions` is the same for every viewer, signed out included, and appears in every response that returns a `Post`, `PostReply` or `Comment` (lists, permalinks, the feed's `postCreated` items, pinned posts, threads, `GET /api/comments/{id}` and create responses).
- **Linking:** clients link a token (by the grammar, ignoring the cap) when its lowercased name equals the lowercased `username` of an entry in `mentions`, to `/u/{username}`, with the text as typed. Everything else is plain text. Comments still don't link URLs.
- **Older servers:** clients must treat a missing `mentions` as `[]`, a missing `mentionIn` as `null` and a missing `mentions` setting as "not supported" (hide the switch). They must ignore unknown notification kinds (F007).

### Notifications (`mention`)
- **One notification per (recipient, item).** Group keys are `mention:post:{postId}`, `mention:reply:{replyId}` and `mention:comment:{commentId}`. `actorCount` = `eventCount` = 1. Notifications never coalesce.
- **Fields:**

| `mentionIn` | `game` | `postId` | `commentId` | `threadId` | `excerpt` | `path` |
|---|---|---|---|---|---|---|
| `post` | null | the post | null | null | post body, first 140 | `/p/{postId}` |
| `postReply` | null | the reply's post | null | null | reply body, first 140 | `/p/{postId}?reply={replyId}` |
| `comment` | the game | null | the mentioning comment | the thread root | comment body, first 140 | `/games/{gameId}?comment={commentId}` |

- **Written** after the item is stored, for each resolved user, except when:
  1. the user is the author;
  2. the user already gets a more specific notification for the same item, even if their settings or mutes then suppress it:
     - a post reply's post author and `replyTo` user (`postReply`);
     - a top-level comment's game owner (`comment`);
     - a comment reply's thread root author and `replyTo` user (`reply`);
  3. it is a comment on an unpublished game;
  4. the author's `Limit::MentionNotify` bucket is empty;
  5. a block exists in either direction (F042);
  6. the recipient's `mentions` setting is off;
  7. (comment mentions only) the recipient muted the game or the thread (F018).
- **Deleting the item** deletes its mention notifications, read or unread. Mentions are evaluated at create and, since F053/F057, re-resolved on every edit (see § F053 and § F057).
- **Mutes:** `PUT /api/notifications/mutes/threads/{commentId}` (thread mute) also marks the recipient's unread `mention` notifications of that thread as read. Game mutes cover comment mentions on that game. Post and reply mentions can't be muted per post (F040).
- **Client texts:**
  - `{actor} mentioned you in a post`;
  - `{actor} mentioned you in a reply`;
  - `{actor} mentioned you in a comment on {game title}`;
  - `{actor} mentioned you` when `mentionIn` is unknown.

  Desktop OS notifications use the same text and never include `excerpt`.

### Endpoints
| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET 🔒 | /api/mention-suggestions | `q` (1–24 of `[A-Za-z0-9_]`, one optional leading `@`) | `MentionSuggestions` |

**`GET /api/mention-suggestions`**, checked in this order:
1. Auth → 401.
2. `Limit::MentionSuggest` → 429 `rate_limited` with `Retry-After`.
3. A missing or invalid `q` → 400 `bad_request` `q must be 1-24 letters, digits or underscores`.
4. 200 with users whose `username` starts with `q` (case-insensitive), at most 8. The order:
   1. an exact match first;
   2. then users the caller follows, by lowercased username;
   3. then everyone else, by lowercased username.

   The caller, users the caller blocked and users who blocked the caller are never included. Display names aren't matched.

**Changed:** `GET`/`PUT /api/notifications/settings` gain `mentions`. Every endpoint returning `Post`, `PostReply` or `Comment` gains `mentions`. `POST /api/posts`, `POST /api/posts/{id}/replies` and `POST /api/games/{id}/comments` store mentions and notify; their status codes and errors are unchanged.

### Blocks (F042)
- A body that mentions a user you blocked, or who blocked you, is accepted, and the user is in `mentions` and links. No `mention` notification is written in either direction.
- Suggestions leave out blocks in both directions.

### Rate limits
- **`Limit::MentionNotify`: 50 mention notifications per hour, per author.** It never returns 429. When it is empty, the item is still stored with its `mentions`, and the remaining notifications are skipped.
- **`Limit::MentionSuggest`: 120 per minute, per user,** for `GET /api/mention-suggestions`. It is its own bucket, separate from `Limit::Search`, and the endpoint doesn't use the search gate (503).

### Web clients
- **Links:** post, reply and comment bodies link resolved mentions to `/u/{username}` (in-app links).
- **Composers** (post, reply, comment) suggest usernames after `@` + 1 character:
  - a 150 ms debounce;
  - an ARIA listbox; ArrowUp/ArrowDown, Enter inserts, and Escape closes;
  - insertion of `@{username} `;
  - a hint when more than 5 people are mentioned.
- **Settings:** a `Mentions of me` switch.
- **Help:** one entry in the Posts topic.

### Privacy
- There are no private profiles. A mention exposes only the public `UserRef` of a user who exists.
- No endpoint lists the items that mention a user.
- Suggestions are signed-in only and return no counts or emails.
- F041 link previews are unchanged: a post's description shows `@name` as typed.

## Review-fix additions (REVIEW-2026-12-14-16)
- **Pending post images (M1).** This replaces the "8 pending images → 422" rule in § F038.
  - **Uploads are never refused for the cap.** `POST /api/post-images` keeps at most 8 unexpired pending images per user. On a successful upload, the user's oldest pending images (by `created_at`, then insertion order) are deleted so that, with the new one, there are 8. The evicted rows are deleted in the same `BEGIN IMMEDIATE` as the insert, and their files are removed after commit.
  - **The response is the normal 201.** It doesn't say that anything was evicted.
  - **Never evicted:** expired pending images (swept as before), posted images, and other users' images.
  - **Only on success:** any 401, 413, 422, 429, 503 or 5xx leaves the user's pending images untouched. Every upload still spends a rate-limit token.
  - **An evicted id behaves like an unknown one:**
    - `DELETE /api/post-images/{id}` returns 404 `Image not found`.
    - Attaching it to a post returns the existing `Image {k} is no longer available; upload it again` 422. The web composer marks that tile as failed with Retry.
- **Client cleanup of pending images.**
  - The web composer records its unposted upload ids in `localStorage["webgame.posts.pending.{userId}"]`.
  - On `pagehide` it deletes them with `fetch` keepalive. On its next mount it deletes leftovers older than 90 s that belong to other page loads.
  - While a post is in flight, its images are deleted only if the post fails.
- **Deleting a post.** `remove_post` (author or admin delete, and the report `delete` action) runs in `BEGIN IMMEDIATE`, so a concurrent write can no longer cause a 500 (L1).

## F049 additions
Search indexes (F049), the tag collections snapshot (F050), and the feed and comments costs (F052). Spec: `docs/features/F049-search-fts-and-query-costs.md`, whose § 0 settles every ambiguity. All earlier rules apply.

There are **no new endpoints, fields, status codes, error texts or rate-limit buckets**, and no response shape changes. Responses are identical to today's, except for the tag collections staleness described below.

### Search matching (normative; unchanged)
This writes down the F033 rule. The implementation now uses full-text candidate indexes, and results, orders, `total` values and capped counts must stay identical.
- **The term:** `q` is trimmed and at most 100 code points. Since review 17 this is enforced on `GET /api/games` too (after the rate limit): a longer `q` answers 400 `bad_request` "q must be at most 100 characters", as on `/api/search`. A blank `q` still means no search.
- **Games** (`GET /api/games?q=`, and the games count of `GET /api/search`). A published game matches when any of these holds:
  - its `title` contains `q`;
  - its `description` contains `q`;
  - one of its tags contains the Unicode lowercase of `q`.

  "Contains" compares ASCII letters case-insensitively and every other character exactly: `É` ≠ `é`, `ß` ≠ `ss`, and K (U+212A) ≠ `K`. `%`, `_` and `\` are literal. Every `sort`, `tag` and `owner` combination keeps its order and tie-breaks.
- **Collections** (`/api/search/collections` and the collections count of `GET /api/search`): a public collection with at least one published game matches when its `title` or `description` contains `q`, under the same comparison. The F033 tiers and tie-breaks are unchanged.
- **People and tags:** unchanged. They still match with the same comparison.
- **Short queries:** 1–2 code points return exactly what they returned before. There is no minimum length, no new 400 and no hint.

### Search gate and rate limits (unchanged)
- `Limit::Search` (120 per minute per key) is unchanged.
- `SEARCH_CONCURRENCY` (default 3), the per-key cap of 2, the 250 ms wait and the 503 `unavailable` with `Search is busy; try again in a moment` and `Retry-After: 1` are unchanged.
- They still apply to `/api/search*`, `GET /api/games` with a non-empty `q`, and `GET /api/tags/{tag}/collections`. That last one has the one exception below.

### `GET /api/tags/{tag}/collections` (F050)
- **Check order:**
  1. `page` → `perPage` (400);
  2. a blank or over-long tag gives an empty page (no token);
  3. `Limit::Search` (429).

  These are unchanged.
- **Hot tags:** the 16 tags carried by the most games (all games, published or not; ties by tag ascending). For them, the server keeps a snapshot of the first **480** entries of the list, in list order, and the list's `total`. The snapshot is refreshed every 5 × `CREATORS_TTL_SECS` (default 300 s). With `CREATORS_TTL_SECS = 0` there is no snapshot, and every request reads live data under the search gate.
- **Served from the snapshot**, for a hot tag, when `offset ≥ total` or `min(offset + perPage, total) ≤ 480`:
  - **No search permit is taken, so these requests never get the search 503.** They still spend a `Limit::Search` token.
  - `total` and the order are as of the last refresh.
  - Every returned collection is re-checked at request time: it must exist, be public and still hold at least one published game carrying the tag. Collections that fail the check are left out, so a page can hold fewer than `perPage` items while `total` is unchanged.
  - A collection that newly qualifies, or whose match count changed, shows up in its new place at the next refresh.
- **Everything else** (other tags, pages past entry 480, no snapshot available, or `CREATORS_TTL_SECS = 0`) reads live data under the search gate, exactly as before.
- **Privacy is unchanged:** private collections, unpublished games and tags used only on unpublished games are never revealed, and the snapshot is never exposed directly.

### Feed and comments (unchanged)
- `GET /api/feed` returns the same items in the same order for every `kinds`, `cursor` and `limit`.
- `GET /api/games/{id}/comments` returns the same `total` (top-level comments that aren't pinned) and `totalAll` (all comments and replies).
- Only the cost changes (ARCHITECTURE § F049).

## F040 additions
Post mutes and hearts on post replies (F040), with blocking from content, blocked curators' collections and follow-list Follow buttons (F042b, folded in). Spec: `docs/features/F040-post-mutes-reply-hearts-and-blocks-2.md`, whose § 0 settles every ambiguity. All earlier rules apply, including F018 (mutes), F031 (hearts) and F042 (blocks). There are four new endpoints, one new notification kind, new response fields, one changed error message, and filters on two more read endpoints. No new rate-limit bucket. "A" is the viewer or blocker, "B" a user A blocked, and "P" a post.

### Types
```ts
type PostReply = {
  ...F046,
  hearts: number;               // distinct users who hearted the reply (>= 0)
  myHeart: boolean;             // the viewer hearted it; false when anonymous
}

type PostReplyHeartResponse = { hearted: boolean; hearts: number }   // the state and count after the request

type Post = {
  ...F046,
  notificationsMuted?: boolean; // GET /api/posts/{id} ONLY: the viewer muted this post; false when not or when anonymous.
                                // Absent from every other response that returns a Post.
}

type NotificationKind = ...F046 | "postReplyHeart";

type MuteTarget = "game" | "thread" | "post";

type MutedPost = {
  id: string;
  author: UserRef;
}

type NotificationMute = {
  target: MuteTarget;
  game: NotificationGame | null;  // game and thread rows: the game (as F018); post rows: null
  threadId: string | null;        // thread rows only
  post: MutedPost | null;         // post rows only; null for game and thread rows
  excerpt: string | null;         // thread: as F018; post: the first 80 code points of the post body, null when the body is empty; game: null
  path: string;                   // game and thread: as F018; post: "/p/{postId}"
  createdAt: string;
}

type FollowListUser = UserRef & {
  isFollowing: boolean;           // the viewer follows this user; false when anonymous and on the viewer's own row
}
```
- Clients must treat a missing `hearts`/`myHeart` as "reply hearts not supported" (no heart), a missing `notificationsMuted` as "post muting not supported here" (no button), and a missing `isFollowing` as `false`.
- Clients must still ignore notifications with an unknown `kind` (F007) and mute rows with an unknown `target`.

### Endpoints
| Method | Path | Body | Response |
|---|---|---|---|
| PUT 🔒 | /api/post-replies/{id}/heart | – | `PostReplyHeartResponse` (`hearted: true`; idempotent) |
| DELETE 🔒 | /api/post-replies/{id}/heart | – | `PostReplyHeartResponse` (`hearted: false`; idempotent) |
| PUT 🔒 | /api/notifications/mutes/posts/{postId} | – | `MuteState` (`muted: true`; idempotent) |
| DELETE 🔒 | /api/notifications/mutes/posts/{postId} | – | `MuteState` (`muted: false`; idempotent) |

Request bodies are ignored on all four.

**`PUT /api/post-replies/{id}/heart`**, checked in this order:
1. Auth → 401.
2. Unknown reply → 404 `not_found` `Reply not found`.
3. `Limit::Heart` (shared with post and comment hearts) → 429 `rate_limited` with `Retry-After`.
4. The caller wrote the reply → 422 `validation` `You can't heart your own reply`.
5. A block in either direction between the caller and **the reply's author** → 403 `forbidden` `You can't interact with this user` (F042). The post's author isn't checked.
6. Already hearted → 200, nothing changes. Otherwise the heart is stored and the reply's author is notified (`postReplyHeart`, below).
7. 200 `{ hearted: true, hearts }`.

Hearting works on locked posts.

**`DELETE /api/post-replies/{id}/heart`:** steps 1–3, then the caller's heart is removed if any (its unread `postReplyHeart` event is retracted), then 200 `{ hearted: false, hearts }`. Never refused by a block.

**`PUT /api/notifications/mutes/posts/{postId}`**, checked in this order:
1. Auth → 401.
2. `Limit::Notifications` → 429.
3. `postId` longer than 64 bytes or unknown → 404 `not_found` `Post not found`.
4. Already muted → 200 (no cap check; `createdAt` unchanged; step 6 still runs).
5. The caller already has **500** mutes (games, threads and posts together; below) → 422 `validation` `You can mute at most 500 games, threads and posts; unmute some in Settings`.
6. Mute, and mark every **unread** notification of the caller with `postId` = P as read (any kind). Returns `{ muted: true, unread }`.

A post deleted between step 3 and the write → 404. Any signed-in user can mute any post, blocks included.

**`DELETE /api/notifications/mutes/posts/{postId}`:** auth → 401; `Limit::Notifications` → 429; then the caller's mute of P is removed if any. Never 404. It marks nothing unread and restores nothing. Returns `{ muted: false, unread }`.

### Post mute scope (server side; checked when a notification is written)
| Mute | Suppresses, for the muting user only |
|---|---|
| post `P` | every notification whose `postId` is P: `postReply`, `postHeart`, `postReplyHeart`, and `mention` with `mentionIn` `post` or `postReply` |

- Comment mentions, `follow` and every game kind are never affected. F018 game and thread mutes still don't affect post kinds.
- As in F018: the kind's setting and every mute both apply; a muted event neither creates a notification nor joins an unread group; a heart re-toggle while muted restores nothing.
- Mutes last until removed, or until the post or the user is deleted.

### Shared mute cap (changes F018)
- A user has at most **500 mutes in total**: game and thread mutes on games they can currently see (the review 6 rule) plus every post mute. The cap is checked only when adding a mute.
- `PUT …/mutes/games/{gameId}`, `PUT …/mutes/threads/{commentId}` and `PUT …/mutes/posts/{postId}` all answer 422 `validation` **`You can mute at most 500 games, threads and posts; unmute some in Settings`**. This replaces the F018 message.

### `postReplyHeart` notifications
| Kind | Written when | Recipient | Group | Joins an unread group? |
|---|---|---|---|---|
| `postReplyHeart` | `PUT /api/post-replies/{id}/heart` adds a heart | the reply's author (never the hearter) | per reply | yes; per-actor dedupe, retract on un-heart (the F031 `postHeart` rules) |

- **Fields:** `actors` = the hearters (up to 3, newest first), `actorCount`, `eventCount` = `actorCount`, `game: null`, `postId` = the reply's post, `commentId: null`, `threadId: null`, `excerpt` = the reply body's first 140 code points, `ownsThread: false`, `creatorHeart: false`, `mentionIn: null`, `path` = `/p/{postId}?reply={replyId}`.
- **Setting:** `postHearts` (no new field).
- **Deleting** the reply or its post deletes the notification, read or unread.
- **Client text:** `{actor} hearted your reply`, with the shared actor phrase (`Mia and Sam`, `Mia and 2 others`). Desktop OS notifications use the same text and never include `excerpt`.

### Changed endpoints
- **`GET /api/posts/{id}/replies`** and **`POST /api/posts/{id}/replies`:** every `PostReply` gains `hearts` and `myHeart` (a new reply: `0`, `false`).
- **`GET /api/posts/{id}`:** gains `notificationsMuted`.
- **`GET /api/notifications/mutes`:** lists post mutes too. `items` are newest first by `createdAt`; on a tie, game and thread rows come before post rows; within each group the earlier tie-breaks apply (insertion order desc for game and thread rows, `postId` desc for post rows). `total` = `items.length`.
- **`GET /api/users/{username}/followers`** and **`…/following`:** 🔓 with an optional viewer. Items are `FollowListUser` (a `UserRef` plus `isFollowing`). Order, `total` and paging are unchanged, and no row is filtered.
- **`GET /api/collections`** (Explore collections): for a signed-in viewer, collections whose owner the viewer blocked are left out, and `total` is reduced by the number left out, so pages stay consistent. Anonymous requests are unchanged.
- **`GET /api/search/collections`** and the **`collections` count of `GET /api/search`:** for a signed-in viewer, collections whose owner the viewer blocked are left out; `total` and the count agree. This applies to short (`LIKE`) and long (FTS) terms alike. Anonymous requests are unchanged.
- **Unchanged:** `GET /api/tags/{tag}/collections` and `GET /api/games/{id}/collections` still return B's collections to A (clients collapse them), so their `total` stays viewer-independent and the F050 snapshot rules are unchanged. `GET /api/users/{username}/collections` and `GET /api/collections/{id}` are unchanged.

### Blocks (F042b)
- **The 403 rule** (API § F042 "Interaction rule") gains one row:

  | Endpoint | The other user(s) checked |
  |---|---|
  | `PUT /api/post-replies/{id}/heart` | the reply's author |

- **Never refused by a block:** `DELETE /api/post-replies/{id}/heart`, and every mute and unmute.
- **Notifications:** `postReplyHeart` follows the F042 rule (never written while a block exists either way; purged from A's inbox at block time).

### Rate limits
- Reply hearts use **`Limit::Heart`** (shared with post and comment hearts).
- Post mutes use **`Limit::Notifications`** (shared with the F018 mutes).
- No new bucket.

### Web clients
- **Reply hearts:** every reply in a post thread has a heart toggle (`Heart reply by {name}`, `aria-pressed`), interactive when signed in and not your own.
- **Mute post:** the post permalink has `Mute post` / `Unmute post` for signed-in viewers. Post notifications on `/notifications` have `Mute this post`. Settings → Notifications → Muted lists post mutes (`Post by {name}`) with `Unmute`.
- **Block from content:** posts, post replies and comments by other people have `Block` (`Block @{username}`), which opens the F042 confirm dialog. After a block, everything by that user on the page collapses at once.
- **Collections:** collection cards by a blocked user are collapsed (`Hidden: you blocked @{username}.` with `Show collection`).
- **Follow lists:** every row has a Follow button (`Blocked` for users you blocked; `You` on your own row).
- **Desktop:** the same UI. No desktop-specific behaviour.

### Privacy
- Post mutes are private: only `notificationsMuted` and the caller's own mutes list expose them. They never appear in reports, admin rows, previews or other users' responses.
- Reply heart counts are public, like post hearts. No endpoint lists who hearted a reply.
- `isFollowing` describes only the caller's own follows.
- The collection filters use only the viewer's own blocks (one direction), as people search does, and never reveal who blocked whom.

## F053 additions
Editing posts and post replies. Spec: `docs/features/F053-edit-posts-and-replies.md`, whose § 0 settles every ambiguity. All earlier rules apply, including F030/F038 (body and alt rules), F031 (locks), F042 (blocks) and F046 (mentions). There are two new endpoints, new fields on `Post`, `PostReply` and `Report`, and one new rate-limit bucket. Game comments (F006) weren't editable in F053; F057 added comment editing (see § F057).

### Types
```ts
type Post = {
  ...F040,
  editedAt: string | null;      // last edit that changed something (RFC3339 millis Z); null = never edited
  canEdit: boolean;             // the viewer is the author and createdAt is less than 24 hours ago; false when anonymous
}

type PostReply = {
  ...F040,
  editedAt: string | null;      // as Post.editedAt
  canEdit: boolean;             // the viewer is the reply's author, createdAt is less than 24 hours ago, and the post
                                // isn't locked (or the viewer is the post's author or an admin); false when anonymous
}

type EditPostImageRef = {
  id: string;                   // one of the post's images
  alt?: string | null;          // the new description; null and absent mean "" (F038 alt rules)
}

type EditPostRequest = {
  body: string;                 // the whole new body (F030 body rules; may be "" when the post has images, F038)
  images?: EditPostImageRef[] | null;  // only the images whose alt changes; null, absent and [] mean none. At most 4.
  baseEditedAt?: string | null; // the editedAt the editor was opened with; absent = null
}

type EditPostReplyRequest = {
  body: string;                 // the whole new body (F030 body rules; never empty)
  baseEditedAt?: string | null;
}

type Report = {
  ...F038,
  targetText: string | null;      // post and postReply reports created since F053 (and comment reports since F057, see § F057): the whole body at report time
                                  // ("" for an image-only post); null for other types and older reports
  targetEditedAt: string | null;  // post and postReply reports: the target's current editedAt while it exists; else null
}
```
- `editedAt` and `canEdit` are returned by **every** response that returns a `Post` or `PostReply` (lists, the feed, pinned posts, the permalink, threads, create, lock, pin and edit responses).
- Clients must treat a missing `canEdit` as `false` (no Edit) and a missing `editedAt` as `null` (no label), and missing report fields as `null`.

### Endpoints
| Method | Path | Body | Response |
|---|---|---|---|
| PATCH 🔒 author | /api/posts/{id} | `EditPostRequest` | 200 `Post` (as the author sees it; without `notificationsMuted`) |
| PATCH 🔒 author | /api/post-replies/{id} | `EditPostReplyRequest` | 200 `PostReply` |

**`PATCH /api/posts/{id}`**, checked in this order:
1. Auth → 401.
2. Malformed JSON → 400 `bad_request`. Not an object, `body` missing, or a field with the wrong JSON type → 422 `validation` (JSON extractor), as for create.
3. Unknown post → 404 `not_found` `Post not found`.
4. The caller isn't the author → 403 `forbidden` (admins included).
5. `Limit::PostEdit` → 429 `rate_limited` with `Retry-After`.
6. `createdAt` is 24 hours ago or more → 422 `validation` `Posts can be edited for 24 hours after posting`.
7. Body rules (F030; empty allowed only when the post has at least one image) → 422 with the create messages (`body must be 1–500 characters`, `body must be at most 12 lines`, `body must be plain text`).
8. Image list, first failure wins: more than 4 entries → 422 `A post can have at most 4 images`; a repeated `id` → 422 `Each image can be listed only once`; each `alt` → 422 with the F038 messages (`alt must be at most 400 characters`, `alt must be plain text`).
9. In one transaction:
   1. the post is gone → 404 `Post not found`; the window closed meanwhile → 422 (step 6 message);
   2. the stored `editedAt` differs from `baseEditedAt` → 409 `conflict` `This post was changed somewhere else. Close the editor and try again.`;
   3. an entry's `id` isn't one of this post's images → 422 `Image {k} isn't part of this post` (k = its 1-based index in `images`);
   4. **no change** (the normalised body equals the stored body, and every listed alt equals the stored alt) → 200 with the post as stored; `editedAt` is unchanged and nothing else happens;
   5. otherwise the body and the listed alts are written, `editedAt` = now, or 1 ms after the stored `editedAt` if that is later (review 18: it always increases), and (when the body changed) mentions are re-resolved (below).
10. 200 `Post`.

Images can't be added, removed or reordered, and the attachment can't change. A post's lock, pin, hearts, replies, mutes and `createdAt` are unchanged.

**`PATCH /api/post-replies/{id}`**, checked in this order:
1. Auth → 401.
2. Malformed JSON → 400 `bad_request`. Not an object, `body` missing, or a field with the wrong JSON type → 422 `validation` (JSON extractor), as for create.
3. Unknown reply → 404 `not_found` `Reply not found`.
4. The caller isn't the reply's author → 403 `forbidden` (admins and the post's author included).
5. `Limit::PostEdit` → 429.
6. `createdAt` is 24 hours ago or more → 422 `Replies can be edited for 24 hours after posting`.
7. A block in either direction between the caller and the post's author or the `replyTo` user → 403 `forbidden` `You can't interact with this user` (F042).
8. The post is locked and the caller is neither the post's author nor an admin → 422 `Replies are turned off for this post`.
9. Body rules (F030, never empty) → 422.
10. In one transaction: gone → 404; window → 422 (step 6); lock → 422 (step 8); `baseEditedAt` mismatch → 409 `conflict` `This reply was changed somewhere else. Close the editor and try again.`; no change → 200 as stored; otherwise the body is written, `editedAt` = now (or 1 ms after the stored `editedAt` if that is later, review 18), and mentions are re-resolved.
11. 200 `PostReply` (`myHeart: false`).

### Mentions on edit (F046, changed)
When an edit changes the body, its mentions are resolved again from the new body with the F046 grammar, cap and today's users, replacing the old ones (`mentions` in responses follows). Comparing the users before and after:
- **Added users** get a `mention` notification under the F046 rules (the same group, `mentionIn`, skip list, `Limit::MentionNotify`, blocks, the `mentions` setting and post mutes), with one difference: **at most one `mention` notification per user and item ever exists**. If the user already has one for this item, read or unread, nothing new is written; if it was withdrawn (below), it comes back unread in its original place.
- **Removed users** lose their **unread** `mention` notification for this item (it is withdrawn: no longer listed or counted). A read one is kept and shows the item's current text.
- Users mentioned before and after are untouched. An edit never re-notifies anyone.

### Other effects of an edit
- No notification is written about the edit itself, and the feed gets no new item; every list keeps its order.
- Notification excerpts, mute-list excerpts and link previews (F041) show the new text at once.
- Reports keep `targetText` from report time; `targetEditedAt` shows a later edit. Editing is allowed while a report is open.

### Changed endpoints
- Every endpoint that returns `Post` or `PostReply`: gains `editedAt` and `canEdit`.
- `POST /api/reports` (target types `post` and `postReply`): stores `targetText`. `GET /api/admin/reports` and `POST /api/admin/reports/{id}/resolve`: every `Report` gains `targetText` and `targetEditedAt`.

### Rate limits
- **`Limit::PostEdit`: 30 per 10 minutes, per user**, shared by `PATCH /api/posts/{id}` and `PATCH /api/post-replies/{id}`. A no-op save spends a token. Separate from `Limit::Post` and `Limit::PostReply`.

### Web clients
- Your own posts and replies show **`Edit`** for 24 hours (`Edit your post`, `Edit your reply`). It opens an inline editor with the text (and, for posts, the image descriptions); `Save` and `Cancel`. Toasts: `Post updated`, `Reply updated`.
- Edited items show **`Edited`** after the time, with the edit time as a tooltip and for screen readers.
- The admin report queue quotes the reported text and notes when the item was edited after it was reported.
- **Desktop:** the same UI. No desktop-specific behaviour.

### Privacy
- Earlier versions of a post or reply aren't stored, except the reported text in a report, which only admins see.
- `editedAt` is public, like `createdAt`. `canEdit` describes only the caller.

## F055 additions
Saved posts: a private bookmark on posts and a list of the caller's saved posts. Spec: `docs/features/F055-saved-posts-and-comment-edits.md` (Part A), whose § 0 settles every ambiguity. All earlier rules apply. There are three new endpoints, one new `Post` field and one new rate-limit bucket. Saving is private: nothing about a save is ever shown to anyone but the saver.

### Types
```ts
type Post = {
  ...F053,
  saved: boolean;               // the viewer saved this post; false when anonymous
}

type PostSaveResponse = { saved: boolean }     // the caller's save of that post after the request

type SavedPost = {
  post: Post;                   // as the caller sees it (saved: true)
  savedAt: string;              // when the caller saved it (RFC3339 millis Z)
}

type SavedPostsPage = {
  items: SavedPost[];           // newest save first
  nextCursor: string | null;    // opaque; null when there are no more items
}
```
- `saved` is returned by **every** response that returns a `Post` (lists, the feed, pinned posts, the permalink, create, edit, lock and pin responses, and `SavedPost.post`).
- Clients must treat a missing `saved` as "not supported" (no Save control).

### Endpoints
| Method | Path | Body / Query | Response |
|---|---|---|---|
| PUT 🔒 | /api/posts/{id}/save | – | 200 `PostSaveResponse` (`saved: true`) |
| DELETE 🔒 | /api/posts/{id}/save | – | 200 `PostSaveResponse` (`saved: false`) |
| GET 🔒 | /api/users/me/saved-posts | `cursor`, `limit` | 200 `SavedPostsPage` |

**`PUT /api/posts/{id}/save`** (idempotent), checked in this order:
1. Auth → 401.
2. Unknown post → 404 `not_found` `Post not found`.
3. `Limit::PostSave` → 429 `rate_limited` with `Retry-After`.
4. In one transaction:
   1. already saved → 200 `{ saved: true }`, and nothing changes (the save keeps its place in the list);
   2. the caller already has **1,000** saves → 422 `validation` `You can save at most 1000 posts`;
   3. the post was deleted meanwhile → 404 `Post not found`;
   4. otherwise the save is stored with `savedAt` = now, or 1 ms after the caller's newest save if that is later (review 18), so the list order is the save order. The list is ordered by `savedAt` newest first; equal `savedAt` by post id.
5. 200 `{ saved: true }`.

It is never refused by a block in either direction (API § F042 "Never refused by a block" gains post saves). It is allowed on your own posts. It writes no notification, no feed or activity event, and no counter.

**`DELETE /api/posts/{id}/save`** (idempotent):
1. Auth → 401.
2. `Limit::PostSave` → 429.
3. The caller's save of that post is removed if it exists.
4. 200 `{ saved: false }`, whether or not a save or the post existed.

**`GET /api/users/me/saved-posts`**, checked in this order:
1. Auth → 401.
2. `cursor`: absent or blank → the first page; otherwise a cursor from an earlier `nextCursor`, else 400 `bad_request` `cursor is invalid` (since review 18 the cursor is a per-user keyset holding only the caller's own `savedAt` and post id; old integer cursors are invalid). Cursors are opaque; clients must not build or parse them.
3. `limit`: 1–50, clamped, default 20; a non-integer → 400 `bad_request` `limit must be an integer`.
4. 200 `SavedPostsPage`: the caller's saves, **newest save first** (unsaving and saving again moves a post to the top), strictly after `cursor`. `nextCursor` is set from the page's last row when more rows exist, else `null`.

- **Deleted posts** drop out at once (the save is removed with the post). A post deleted between the two reads of one request is skipped without changing `nextCursor`, so a page can be shorter than `limit`.
- **Blocks don't filter the list.** Posts by users the caller blocked are returned like everywhere else; clients collapse them (F042).
- Only the caller's own saves are ever listed. No endpoint lists anyone else's.
- No rate limit.

### Rate limits
- **`Limit::PostSave`: 120 per 10 minutes, per user**, shared by `PUT` and `DELETE /api/posts/{id}/save`. Separate from `Limit::Save` (cloud game saves) and `Limit::Heart`.

### Web clients
- Posts have **`Save post`** / **`Unsave post`** in their More actions menu (`⋯`, F056) for signed-in users. Toasts: `Post saved` (action `View saved posts`), `Removed from saved posts` (action `Undo`).
- **`/me/saved`** (`Saved posts`, signed in): the saved posts, newest first, 20 at a time with `Load more`. It is linked from the account menu and the menu sheet.
- **Desktop:** View → **Saved posts** opens `/me/saved`.

### Privacy
- Saves are private to the saver: there are no save counts, no notifications, no feed items, and no endpoint or admin view that shows who saved what.
- `Post.saved` describes only the caller. Deleting your account deletes your saves.

## F057 additions
Editing game comments and comment replies. Spec: `docs/features/F055-saved-posts-and-comment-edits.md` (Part B), whose § 0 settles every ambiguity. All earlier rules apply, including F006 (body rules, threads), F017 (locks, owner tools), F018 (thread mutes), F020 (comment modes, slow mode), F042 (blocks), F046 (mentions) and F053 (edit window, mention diff, report snapshot). There is one new endpoint, and there are new fields on `Comment`. `Report` changes for `comment` reports.

### Types
```ts
type Comment = {
  ...F046,
  editedAt: string | null;      // last edit that changed the text (RFC3339 millis Z); null = never edited
  canEdit: boolean;             // the viewer is the author, createdAt is less than 24 hours ago, and either the viewer
                                // is the game's current owner or an admin, or the game's comment mode isn't "off" and
                                // the comment's thread isn't locked; false when anonymous
}

type EditCommentRequest = {
  body: string;                 // the whole new text (F006 comment body rules)
  baseEditedAt?: string | null; // the editedAt the editor was opened with; absent = null
}

type Report = {
  ...F053,
  targetText: string | null;      // now also for comment reports created since F057: the whole comment at report time
  targetEditedAt: string | null;  // now also for comment reports: the comment's current editedAt while it exists
}
```
- `editedAt` and `canEdit` are returned on **every** `Comment`: list pages (threads, previews, pinned), `GET /api/comments/{id}` (comment and thread), `GET /api/comments/{id}/replies`, create and edit responses.
- Clients must treat a missing `canEdit` as `false` (no Edit) and a missing `editedAt` as `null` (no label).

### Endpoints
| Method | Path | Body | Response |
|---|---|---|---|
| PATCH 🔒 author | /api/comments/{id} | `EditCommentRequest` | 200 `Comment` (as the author sees it) |

**`PATCH /api/comments/{id}`**, checked in this order:
1. Auth → 401.
2. Malformed JSON → 400 `bad_request`. Not an object, `body` missing, or a field with the wrong JSON type → 422 `validation` (JSON extractor), as for create.
3. Unknown comment, or its game isn't visible to the caller (unpublished and not theirs) → 404 `not_found` `Comment not found`.
4. The caller isn't the comment's author → 403 `forbidden` (the game's owner and admins included).
5. `Limit::PostEdit` → 429 `rate_limited` with `Retry-After`.
6. `createdAt` is 24 hours ago or more → 422 `validation` `Comments can be edited for 24 hours after posting`.
7. A block in either direction between the caller and the game's owner or, for a reply, the thread root's author or the `replyTo` user → 403 `forbidden` `You can't interact with this user` (F042; the table in API § F042 "Interaction rule" gains this row).
8. The game's comment mode is `off` and the caller is neither the game's current owner nor an admin → 422 `Comments are turned off for this game`. Mode `repliesOnly` doesn't refuse edits, top-level included.
9. The comment's thread is locked (the root's lock; it applies to the root and every reply) and the caller is neither the game's current owner nor an admin → 422 `This thread is locked`.
10. Body rules (F006): trimmed, 1–2000 code points → else 422 `Comment must be 1-2000 characters`.
11. In one transaction:
    1. the comment is gone → 404 `Comment not found`; the window closed meanwhile → 422 (step 6); the thread was locked meanwhile → 422 (step 9);
    2. the stored `editedAt` differs from `baseEditedAt` → 409 `conflict` `This comment was changed somewhere else. Close the editor and try again.`;
    3. **no change** (the trimmed body equals the stored body) → 200 with the comment as stored; `editedAt` is unchanged and nothing else happens;
    4. otherwise the body is written, `editedAt` = now, or 1 ms after the stored `editedAt` if that is later (review 18), and mentions are re-resolved (below).
12. 200 `Comment`.

- **Slow mode** (F020) doesn't apply to edits: they neither wait nor restart the interval, and `waitSecs` is unaffected.
- A comment's pin, lock, hearts, replies, `parentId`, `replyTo`, `createdAt` and position in every order are unchanged. A pinned comment stays pinned.
- No notification is written about the edit itself. Notification and mute-list excerpts read the current text.

### Mentions on comment edit (F046 and F053)
The F053 rules ("Mentions on edit") apply to comments. When the text changes, mentions are resolved again. Added users get a `mention` notification under the F046 rules for comments (the same group, `mentionIn: "comment"`, thread mutes, the `mentions` setting, blocks, `Limit::MentionNotify`, nothing on unpublished games), with at most one per user and comment ever. Removed users lose their unread one. The F046 skip list applies as on create:
- a top-level comment never mention-notifies the game's owner;
- a reply never mention-notifies the thread root's author or the `replyTo` user.

### Changed endpoints
- Every endpoint that returns `Comment`: gains `editedAt` and `canEdit`.
- `POST /api/reports` with `targetType: "comment"`: stores `targetText` (the whole comment). `GET /api/admin/reports` and `POST /api/admin/reports/{id}/resolve`: `targetEditedAt` is now also set for `comment` reports.

### Rate limits
- **`Limit::PostEdit`** (30 per 10 minutes, per user) is now shared by `PATCH /api/posts/{id}`, `PATCH /api/post-replies/{id}` and `PATCH /api/comments/{id}`. Comment edits don't spend `Limit::Comment`. A no-op save spends a token.

### Web clients
- Your own comments and comment replies have **`Edit`** in their More actions menu (`⋯`, F056) for 24 hours, unless comments are off or the thread is locked (owners and admins excepted). It opens an inline editor with `Cancel` and `Save`, and the toast is `Comment updated`.
- Edited comments show **`Edited`** after the time, with the edit time as a tooltip and for screen readers.
- The admin report queue quotes the reported comment text and notes when it was edited after it was reported.
- **Desktop:** the same UI. No desktop-specific behaviour.

### Privacy
- Earlier versions of a comment aren't stored, except the reported text in a report, which only admins see.
- `editedAt` is public, like `createdAt`. `canEdit` describes only the caller.

## F054 additions
#tags in posts and post replies, and the posts that use a tag on its tag page. Spec: `docs/features/F054-hashtags-in-posts.md`, whose § 0 settles every ambiguity. All earlier rules apply, including F030/F031 (bodies), F036 (tag pages and the tag path rule), F042 (blocks), F046 (the mention grammar this mirrors) and F053 (post edits). There are two new endpoints and one new rate-limit bucket. **No request or response shape changes on existing endpoints:** tags are parsed from the existing `body`, and clients link them from the body.

### Grammar (normative; clients implement the same rules)
Tags are parsed from the **stored** body of a **post** or a **post reply**. Comments, alt text, bios, titles, descriptions and notes are never parsed. A token is `#` + a name, where:
1. **Run:** the maximal run of `[A-Za-z0-9_-]` directly after the `#`.
2. **Left boundary:** the `#` is at index 0, or follows U+0020, U+000A, U+00A0, U+3000, `(`, `[`, `{`, `<`, `"` or `'`.
3. **Right boundary:** the character after the run, if any, isn't `#`, `@`, or a code point in U+00C0–U+024F other than U+00D7 and U+00F7.
4. **Name:** the run with trailing `-` and `_` removed; 2–24 characters, with at least one ASCII letter.
5. **Not in a URL:** the word containing the `#` (a maximal run of characters other than U+0020, U+000A, U+00A0 and U+3000) doesn't contain `://`.

- **The tag** is the name in ASCII lowercase. Every such tag also satisfies the F003 game tag rules, so it names the same tag page (`/tags/{tag}`) as the game tag.
- **Candidates:** the distinct tags in order of first appearance, **at most 5 per post or reply**. Later distinct tags are ignored.
- **Never an error:** parsing never rejects or changes a body.
- **Valid tag name:** a string `t` is a valid tag name when parsing `#` + `t` gives exactly `[t]`.

### Linking (clients)
- In post and post reply bodies, every token whose tag is one of the item's candidates links to `/tags/{encodeURIComponent(tag)}`, with the text as typed. Everything else stays text. Comments don't link tags.
- Links are computed from the body; there is no response field. A tag links whether or not a game carries it.

### Storage and edits (server side; no new client calls)
- Each **post's** candidates are stored when the post is created, in its transaction. Replies' tags are never stored or listed.
- When `PATCH /api/posts/{id}` changes the body, the post's tags are replaced with the new body's candidates in the edit transaction. Alt-only edits and no-op saves don't change them. Reply edits store nothing.
- A post leaves every list when it is deleted (by its author, an admin, a report `delete`, or account deletion).
- Posts written before F054 are tagged by a one-time background job at server start. Until it finishes, some older posts may be missing from tag lists.
- Tags write no notifications, no feed items and no activity events.

### Types
```ts
type TagPostsPage = {
  items: Post[];                // as the caller sees them; newest post first
  nextCursor: string | null;    // opaque; null when there are no more items
}

type TagSuggestions = {
  items: TagCount[];            // at most 8; count = published games carrying the tag
}
```

### Endpoints
| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET 🔓 | /api/tags/{tag}/posts | `cursor`, `limit` | 200 `TagPostsPage` |
| GET 🔒 | /api/tag-suggestions | `q` | 200 `TagSuggestions` |

**`GET /api/tags/{tag}/posts`** (posts that use a tag), checked in this order:
1. `cursor`: absent or blank → the first page. Otherwise (as shipped) an opaque cursor from an earlier `nextCursor`, built with the shared base64url keyset encoder of saved posts (see ARCHITECTURE "Review 18 fix notes"); anything else → 400 `bad_request` `cursor is invalid`. The originally specced plain form was `{createdAt}_{postId}`: 24 characters of RFC3339 millis `Z` (`YYYY-MM-DDTHH:MM:SS.mmmZ`), `_`, then 1–64 characters of `[0-9A-Za-z-]`; else 400 `bad_request` `cursor is invalid`. Cursors are opaque; clients must not build or parse them.
2. `limit`: 1–50, clamped, default 20; a non-integer → 400 `bad_request` `limit must be an integer`.
3. `{tag}` is the percent-decoded path segment, trimmed and lowercased (the F036 rule). If it isn't a valid tag name (above), → 200 `{ "items": [], "nextCursor": null }`.
4. 200 `TagPostsPage`: the posts whose stored tags include `{tag}`, ordered by the post's `createdAt` desc, then post id desc, strictly after `cursor`. `nextCursor` is set from the page's last row when more rows exist, else `null`.

- **Editing a post never changes its position** (the order is by `createdAt`). A post deleted between the two reads of one request is skipped without changing `nextCursor`, so a page can be shorter than `limit`.
- **Blocks don't filter the list** (as on every post list); clients collapse posts by users the caller blocked (F042).
- `Post` fields that depend on the viewer (`canDelete`, `canEdit`, `myHeart`, `saved`, the attachment's visibility) follow their features. Anonymous requests are allowed.
- **No `total`**, no rate limit and no search gate.

**`GET /api/tag-suggestions`**, checked in this order:
1. Auth → 401.
2. `Limit::TagSuggest` → 429 `rate_limited` with `Retry-After`.
3. `q`: one optional leading `#`, then 1–24 characters of `[A-Za-z0-9_-]`; missing or anything else → 400 `bad_request` `q must be 1-24 letters, digits, hyphens or underscores`.
4. The tags snapshot was never built → 503 `unavailable` (the snapshot rule of review 14 M1).
5. 200 `TagSuggestions`: tags of published games that start with lowercased `q` (without the `#`) and are valid tag names, at most 8. The exact match first, then `count` desc, then `tag` asc. Served from the tags snapshot, so up to `CREATORS_TTL_SECS` stale.

### Unchanged
- `GET /api/feed` and every other post list.
- `GET /api/tags`, `GET /api/search/tags`, the tags count of `GET /api/search` and `GET /api/tags/{tag}/collections`: they still count and list tags of published games only. A tag used only in posts isn't in the tags index.
- F041 link previews of `/tags/{tag}` (games only) and of posts (the text as typed).
- Notification excerpts, mute-list excerpts and admin report quotes show the text as typed.

### Rate limits
- **`Limit::TagSuggest`: 120 per minute, per user,** for `GET /api/tag-suggestions`. Its own bucket, separate from `Limit::MentionSuggest` and `Limit::Search`; the endpoint doesn't use the search gate.
- `GET /api/tags/{tag}/posts`: no limit, like `GET /api/games/{id}/posts`.

### Web clients
- **Links:** `#tags` in post and reply bodies link to the tag page (`.pf-hashtag`, styled like mentions).
- **Tag pages** (`/tags/{tag}`) gain **`Posts with #{tag}`** between the game grid and the collections: 5 posts at a time with `Show more posts`, and `No posts with #{tag} yet. Add #{tag} to a post to show it here.` when there are none. It isn't shown for tags that aren't valid tag names (such as `tower defense`).
- **Composers** (post, post edit, reply) suggest game tags after `#` + 1 character, with the F046 list behaviour (`Suggested tags`), inserting `#{tag} `, and the hint `Only the first 5 #tags are linked.` above 5 distinct tags. The comment form doesn't.
- **Help:** one entry in the Posts topic, after the mentions entry.
- **Desktop:** the same UI. No desktop-specific behaviour.

### Privacy
- Posts are public; a tag list shows only public posts and reveals nothing new about anyone.
- No endpoint lists the tags of replies or comments. Logs never contain bodies or tags.


## F060 additions
Online multiplayer (spec: `docs/features/F060-online-multiplayer.md`, normative for the wire protocol and limits).
- `Game.multiplayer: { mode: "coop"|"pvp", minPlayers: number, maxPlayers: number } | null`.
- `POST /api/games/{id}/net/ticket` (auth): returns `{ ticket, expiresAt }`. The ticket is single-use and lasts 30 s. Returns 404 if the game isn't visible to you, 409 if it has no `multiplayer` block, and 429 past `Limit::NetTicket` (30/min).
- `GET /api/games/{id}/net?ticket=…`: WebSocket relay of JSON text frames (at most 8 KiB each) with in-memory rooms. Returns 401 for a bad ticket.
- Migration `0041_f060.sql` (`games.mp_mode`, `mp_min`, `mp_max`).

## F051 additions
Share a screenshot as a post (spec: `docs/features/F051-screenshot-posts-and-home-picks.md`, Part A; § 0 there settles every ambiguity). All earlier rules apply, including F005/F015 (screenshots and their visibility), F038 (post images, the pipeline, slots and refunds) and review 16 M1 (the pending eviction). There is one new endpoint and no new rate-limit bucket. No existing request or response changes.

### Types
```ts
type ShareScreenshotRequest = {
  screenshotId: string;                // 1–100 characters; one of the caller's own screenshots
}

type ScreenshotPostImage = PostImageUpload & {
  alt: string;                         // the screenshot's caption when it passes the F038 alt rules, else "". Not stored: send it in CreatePostImageRef.alt
  gameId: string | null;               // the screenshot's game when it is published now, else null
}
```

### Endpoints
| Method | Path | Body | Response |
|---|---|---|---|
| POST 🔒 | /api/post-images/from-screenshot | `ShareScreenshotRequest` (JSON) | 201 `ScreenshotPostImage` |

**`POST /api/post-images/from-screenshot`** creates a **pending post image** (the F038 meaning: unposted, expires 24 hours after creation, attached by `POST /api/posts` `images`) from a stored screenshot. Checked in this order:
1. Auth → 401.
2. `Limit::PostImage` → 429 `rate_limited` with `Retry-After`.
3. The body isn't JSON or isn't an object → the JSON extractor's error (as on every JSON endpoint). `screenshotId` missing, not a string, empty or longer than 100 characters → 422 `validation` `screenshotId is required`.
4. The screenshot doesn't exist, its author isn't the caller, or its game is neither published nor owned by the caller → 404 `not_found` `Screenshot not found`. The token stays spent. A stored screenshot file larger than 16 MiB (16,777,216 bytes, by its recorded size) → 422 `validation` `Screenshot is too large to share`, before any slot or read. The token stays spent.
5. Up to 20 expired pending images (anyone's) are deleted. This never fails the request.
6. More than 2 image decodes running server-wide → 503 `unavailable` `The server is busy, try again in a few seconds` with `Retry-After: 5`. The token is refunded.
7. The stored screenshot file can't be read → 404 `not_found` `Screenshot not found`. The token is refunded. At most 16 MiB + 1 byte is read: a file found larger than 16 MiB → 422 `validation` `Screenshot is too large to share`, and the token stays spent.
8. The stored full-size screenshot is decoded and re-encoded with the F038 post image rules (EXIF orientation, longer side scaled down to 2,048, PNG stays PNG unless over 4 MiB, else JPEG quality 90; a JPEG quality 80 thumbnail within 960 × 960; no metadata). A 422 keeps the token; a 5xx refunds it.
9. The new pending image is stored with the review-16 rule: the caller's oldest unexpired pending images beyond the newest 7 are deleted (rows and files) in the same transaction. A 5xx refunds the token.
10. 201 `ScreenshotPostImage`.

- The image is a **copy**: it has its own id and files. Deleting the screenshot later doesn't change the image or a post using it, and deleting the post doesn't change the screenshot.
- The result is used exactly like an upload: `DELETE /api/post-images/{id}` discards it, and `POST /api/posts` attaches it (`images: [{ id, alt }]`), with every F038 rule.
- No block check: the image names nobody. A game attached to the same post keeps its F042 check in `POST /api/posts`.
- `DELETE /api/post-images/from-screenshot` → 405 (the path is not an image id).

### Rate limits
- `POST /api/post-images/from-screenshot` shares **`Limit::PostImage`** (30 per hour, per user) with `POST /api/post-images`: refunded on a busy 503, an unreadable file and 5xx; kept on other 4xx.

### Web routes
- **`/u/{username}/posts?screenshot={screenshotId}`** (your own profile only): the Posts section's composer adds that screenshot as an image (through the endpoint above), then removes `screenshot` from the URL (replacing the history entry). When the response has a `gameId`, the composer has no attachment and there is no `?attach=`, the game is attached. On someone else's profile the parameter is ignored. `?attach=` keeps working and wins.

### Web clients
- **Composer:** `From screenshots` (after `Attach`) opens `Add from your screenshots`, a multi-select grid of the caller's screenshots (`GET /api/users/{me}/screenshots`, 24 per page) limited to the images that still fit (4 per post). Each pick becomes an image tile that reads `Adding…` until the server answers; the caption becomes the default description.
- **Screenshot lightbox:** `Share as a post` (the screenshot's author only) opens `/u/{me}/posts?screenshot={id}`.
- **Help:** `Can I share a screenshot in a post?` in the Screenshots topic.
- **Desktop:** the same UI. No desktop-specific behaviour.

### Privacy
- Only the author can share a screenshot, and only one they can see in their own gallery. Every other case gets the same 404.
- The re-encoded copy keeps no metadata. It is as public as the post it is attached to; an unposted copy is reachable only by its random URL and expires after 24 hours.

## F047 additions
Curated home picks (spec: `docs/features/F051-screenshot-posts-and-home-picks.md`, Part B; § 0 there settles every ambiguity). All earlier rules apply, including F029/F032 (featured lists and the home page) and v2 moderation (`AdminUser`). There are three new endpoints, one migration (`0043_f047.sql`) and no new rate-limit bucket. No existing request or response changes.

### Types
```ts
type HomeFeaturedSource = "pick" | "topRated"

type HomeFeaturedItem = {
  game: GameSummary;                   // always a published game
  source: HomeFeaturedSource;          // "pick" = chosen by an admin; "topRated" = filled from the sort=top order
}

type HomeFeatured = {
  items: HomeFeaturedItem[];           // 0–4: visible picks in place order, then top-rated games not already listed
}

type HomePick = {
  game: GameSummary;                   // published or not
  position: number;                    // 0–3, the place on the home page (0 = first)
  visible: boolean;                    // false while the game is unpublished (hidden from the home page, kept)
  pickedAt: string;                    // RFC3339 millis Z; kept when the list is reordered
  pickedBy: UserRef | null;            // the admin who added it; null after that account is deleted
}

type AdminHomePicks = {
  items: HomePick[];                   // 0–4, in position order
}

type HomePicksRequest = {
  gameIds: string[];                   // 0–4 game ids, in display order; [] clears every pick
}
```

### Endpoints
| Method | Path | Body | Response |
|---|---|---|---|
| GET 🔓 | /api/home/featured | – | 200 `HomeFeatured` |
| GET 🔒 admin | /api/admin/home-picks | – | 200 `AdminHomePicks` |
| PUT 🔒 admin | /api/admin/home-picks | `HomePicksRequest` | 200 `AdminHomePicks` |

**`GET /api/home/featured`** (the home page's Featured block):
- **Items:** first every saved pick whose game is **published now**, in position order (`source: "pick"`); then published games in the `GET /api/games?sort=top` order (`ratingAvg`-based score desc, `ratingCount` desc, `createdAt` desc, `id`), skipping games already listed (`source: "topRated"`), until there are 4 items or no games are left.
- With no visible picks the items equal `GET /api/games?sort=top&perPage=4`, in order.
- The same response for every viewer (anonymous allowed). Not filtered by blocks, like `GET /api/games`. No query parameters, no rate limit.

**`GET /api/admin/home-picks`:** auth → 401; not an admin → 403 `forbidden` `Administrator access required`; 200 with every saved pick, hidden ones included.

**`PUT /api/admin/home-picks`**, checked in this order; the first failure wins and nothing is written on any error:

| Check | Status, code, message |
|---|---|
| signed out | 401 `unauthorized` |
| not an admin | 403 `forbidden` `Administrator access required` |
| body isn't an object with a `gameIds` array of strings | 422 `validation` (the JSON extractor's message) |
| more than 4 items | 422 `validation` `gameIds must have at most 4 items` |
| an id equal to an earlier one (`{i}` = the later index, 0-based) | 422 `validation` `gameIds[{i}] is a duplicate` |
| an id that is neither a published game nor an already saved pick, in order | 422 `validation` `gameIds[{i}] is not a published game` |

- Ids are compared exactly (no trimming or case folding).
- An already saved pick may be kept or moved while its game is unpublished. A new id must be a published game; unknown and unpublished new ids get the same message.
- On success the list **replaces** the saved one atomically, in the given order. Kept ids keep `pickedAt` and `pickedBy`; new ids get the current time and the caller. `[]` clears every pick.
- Concurrent saves serialise; the last one wins completely.
- The response is the saved list, as `GET` returns it.

### Picks and game changes
- Deleting a game deletes its pick. Unpublishing hides it from `GET /api/home/featured` at once (it stays saved, `visible: false`) and republishing shows it again.
- Deleting the admin's account keeps their picks (`pickedBy: null`). Picks don't depend on the picker still being an admin.
- Picking or unpicking writes no notification, feed item or activity event.

### Rate limits
- None on the three endpoints (admin writes, like `PUT /api/users/me/featured`; the public read is a few small indexed reads).

### Web routes
- **`/admin/home-picks`** (signed in; admins only, others see the `Admins only` state): the Home picks page, linked from the Moderation page header (`Home picks`). With `WEB_DIST` set it falls back to `index.html` like every SPA route.

### Web clients
- **Home page:** the Featured block reads `GET /api/home/featured` and labels picks `Staff pick` (the hero and side items) and a top-rated hero `#1 top rated`. On a 404 (an older server) it falls back to `GET /api/games?sort=top&perPage=4`.
- **Game pages:** admins see a `Home page` panel on published games with `Feature on home` / `Remove from home` and `Manage home picks`.
- **Desktop:** the same UI. No desktop-specific behaviour.

### Privacy
- The home page shows published games only. Hidden picks, `pickedAt` and `pickedBy` are visible to admins only.
- The owner of a picked game isn't notified.

## F058 additions
Post with a tag. Spec: `docs/features/F058-post-with-a-tag-and-opaque-notification-ids.md`, Part A (§ 0.1–0.6 are normative). **No endpoint, request or response changes.** This section defines one web route parameter and the tag page link.

### Web routes
- **`/u/{username}/posts?tag={tag}`** (your own profile only): the Posts section's composer prefills `#{tag} `.
  - **Accepted value:** after ASCII-lowercasing (`A`–`Z` only), it must be a valid tag name under the F054 grammar ("Valid tag name": parsing `#` + `t` gives exactly `[t]`). Anything else (`#puzzle`, `tower defense`, `1`, non-ASCII letters, empty) is ignored and left in the URL.
  - **Applied once** after the signed-in user is known and any device draft has been restored:
    - an empty field becomes `#{tag} `, with the caret after it;
    - a non-empty field (typed or a restored draft) gets ` #{tag} ` appended, without the leading space when it already ends with U+0020 or U+000A;
    - the field is left unchanged when it already uses the tag (any case), already has 5 or more distinct tags, or would exceed 500 code points.
  - **Afterwards:** the textarea is focused and scrolled into view, and `tag` is removed from the URL, replacing the history entry.
  - **Drafts:** the prefill alone doesn't write a draft.
  - **Other parameters:** `?attach=` and `?screenshot=` apply independently in the same visit.
  - **Ignored** on other users' profiles and when signed out.
  - **Free text is not accepted:** there is no `?text=`.

### Web clients
- **Tag pages** (`/tags/{tag}`, tags that are valid tag names): for signed-in viewers, the `Posts with #{tag}` section head shows a link **`Post with #{tag}`** to `/u/{me}/posts?tag={tag}`. It shows in the loaded, empty and first-error states; it isn't there while the section is hidden, on a 404 from an older server, or for signed-out visitors.
- **Empty text:** signed in, `No posts with #{tag} yet.`; signed out, unchanged (`No posts with #{tag} yet. Add #{tag} to a post to show it here.`).
- **Help** (topic `posts`, `How do #tags work in posts?`) ends with `On a tag's page, Post with #tag opens your composer with the tag already typed.`
- **Desktop:** the same UI.

## F062 additions
Opaque notification ids. Spec: `docs/features/F058-post-with-a-tag-and-opaque-notification-ids.md`, Part B (§ 0.7–0.11 are normative). **No response shape changes:** `Notification.id` stays a `string`. Its format, the order's tie-break and one validation message change. Clients that already treat the id as opaque, which includes every shipped web and desktop build, need no change.

### `Notification.id`
```ts
type Notification = {
  id: string;   // F062: 24 lowercase hex characters ([0-9a-f]{24}), random, unique, opaque.
                // Assigned when the notification is created; stable for its whole life (a new event joining
                // an unread group keeps it). Servers before F062 sent a decimal string.
                // Clients must not parse, sort or do arithmetic on it; equality only.
  // ...every other field unchanged
}
```
- The id carries no information about other users' notifications or about platform volume.

### `GET /api/notifications`
- **Order:** `updatedAt desc`, then `id desc`, comparing `id` as a string (byte order). Only rows with the same millisecond `updatedAt` are affected by the tie-break.
- **`cursor`:** still opaque, still the shared keyset encoding of the caller's own last row, now `(updatedAt, id)` with the F062 id. Malformed → 400 `bad_request` `Invalid cursor` (unchanged).
- **Legacy cursors (transition):** a cursor issued by a server before F062 (key = the old decimal id) is accepted. It returns the rows strictly older than its `updatedAt`, so rows sharing that exact millisecond may be skipped once. Clients dedupe by `id` as before.

### `POST /api/notifications/read`
```ts
type MarkReadRequest = {
  ids?: string[];   // 1–100 notification ids (F062 form, or the legacy decimal form during the transition);
                    // absent = every unread notification of the caller
  upTo: string;     // unchanged
}
```
| Condition | Response |
|---|---|
| `ids` not an array of strings, empty, or more than 100 entries | 422 `validation` (unchanged) |
| an entry that is neither 24 lowercase hex characters nor a canonical positive decimal (1–19 digits, no leading zero, at most 9223372036854775807) | 400 `bad_request` `Each id must be a notification id` (was `Each id must be a positive integer`) |

- A legacy decimal entry matches the notification with that pre-F062 id. Every id, in either form, only ever matches the **caller's** notifications. Others are ignored without an error, as before. The response is unchanged (`{ unread }`).
- The legacy forms (decimal `ids` entries and legacy cursors) will be removed in a later round. New responses never contain them.

### Unchanged
- Every other notification endpoint, the unread count, settings, mutes, kinds, paths, retention and rate limits.
- Retention note: the per-recipient cap of 200 keeps the first 200 notifications of the list order above (tie-break included).

## F059 additions
Follow tags. Spec: `docs/features/F059-follow-tags.md` (§ 0 is normative). Following a #tag adds new posts that use it, and newly published games that carry it, to the follower's feed. Followed tags are private.

### Types
```ts
type TagFollowResponse = {
  tag: string;          // the canonical tag: trimmed, ASCII-lowercased, without '#'
  following: boolean;   // the state after the request
}

type FollowedTag = {
  tag: string;          // a valid tag name (F054 grammar), lowercase, without '#'
  followedAt: string;   // RFC3339 UTC, millisecond precision
}

type FollowedTagsResponse = {
  items: FollowedTag[]; // 0–50 entries, newest follow first (followedAt desc, then tag asc in byte order)
  max: number;          // 50: the most tags a user can follow
}

type FeedItem = {
  // ...F002 and later fields unchanged
  reason: "following" | "favorite" | "tag";
                        // F059 "tag": shown only because the viewer follows a tag the item has.
                        // Kinds "postCreated" and "gamePublished" only.
  tag: string | null;   // F059: the followed tag (lowercase, without '#') when reason is "tag"; null otherwise.
                        // Several followed tags on one item: the first in byte order. Servers before F059 omit it.
}
```
- Clients must treat an unknown `reason` like `"following"` (no label). Every shipped client already does.

### Endpoints
| Method | Path | Query / Body | Response |
|---|---|---|---|
| PUT 🔒 | /api/tags/{tag}/follow | – | 200 `TagFollowResponse` `{ following: true }` (idempotent) |
| DELETE 🔒 | /api/tags/{tag}/follow | – | 200 `TagFollowResponse` `{ following: false }` (idempotent; 200 when not following) |
| GET 🔒 | /api/users/me/followed-tags | – | 200 `FollowedTagsResponse` |

**`{tag}`:** percent-decoded, trimmed, then ASCII-lowercased (`A`–`Z` only). It must then be a **valid tag name** under the F054 grammar: 2–24 characters of `[a-z0-9_-]`, at least one letter, not ending in `-` or `_`. `#` is not part of the name, so `%23puzzle` is invalid.

**`PUT /api/tags/{tag}/follow`**, checks in order:
| # | Condition | Response |
|---|---|---|
| 1 | no or invalid token | 401 `unauthorized` |
| 2 | `Limit::TagFollow` exhausted | 429 `rate_limited` (with `Retry-After`) |
| 3 | `{tag}` isn't a valid tag name | 422 `validation` `Tags you follow have 2-24 characters: a-z, 0-9, - and _, with at least one letter.` |
| 4 | already following | 200 `{ tag, following: true }`, no write |
| 5 | already following 50 tags | 422 `validation` `You can follow at most 50 tags` |
| 6 | otherwise | the row is written (guarded by the cap in the same statement), 200 `{ tag, following: true }` |

**`DELETE /api/tags/{tag}/follow`:** checks 1–3 as above, then the row is deleted if it exists, and the response is 200 `{ tag, following: false }`.

**`GET /api/users/me/followed-tags`:** check 1, then 200. No rate limit (one indexed read of at most 50 rows). Only ever the caller's own tags: there is no endpoint that lists another user's followed tags, and no response carries a per-tag follower count.

### Feed (`GET /api/feed`, changed)
- **New source** (F002 "Feed sources" gains a third alternative for condition 1). An event is also included when **all** apply:
  1. its kind is `postCreated` and the post's F054 tags (`post_tags`: the first 5 distinct #tags of its current body) include a tag the viewer follows; **or** its kind is `gamePublished` and the game carried a followed tag when it was first published **and still carries it**;
  2. its actor is not the viewer;
  3. no block exists between the viewer and the actor, **in either direction**;
  4. for `gamePublished`: the game is currently published;
  5. its kind is in the requested `kinds`.
- **Precedence and dedupe:** an event that one of the earlier sources includes keeps that source's `reason` (`following`, then `favorite`) and `tag: null`, and is listed once. `reason: "tag"` marks events that only a followed tag includes.
- **Edits:** a post edit that adds or removes a followed tag adds or removes the post from this source. The post keeps its position (its event id). Games that gain a tag after their first publish are not included.
- **Unchanged:**
  - `cursor`, `nextCursor` and `FeedItem.id`: the event id, a decimal string. Items are still ordered by it, newest first.
  - `limit`.
  - `kinds`: the item kinds only. There is no `tags` value, and an unknown value is still 400.
  - Every other kind and rule, and `Limit::Feed`.
- `GET /api/feed/suggestions` is unchanged.

### Rate limits
- `Limit::TagFollow`: `PUT`/`DELETE /api/tags/{tag}/follow`, shared, 60 per 10 min, per user. It's separate from `Limit::Follow` (users).

### Web clients
- **Tag pages** (`/tags/{tag}`, valid tag names only): the header has a `Follow` / `Following` button (names `Follow #{tag}`, `Following #{tag}`, `Unfollow #{tag}`) before `Copy link`. Signed out, it opens `/login?next=…`. It's hidden on a 404 from an older server.
- **Settings:** a `Followed tags` panel (between Muted and Blocked users) lists the tags with `Unfollow`.
- **Feed:** `reason: "tag"` items show `From #{tag}`, linking to the tag page.
- **Desktop:** the same UI.

### Privacy
- Who follows which tag is visible only to that user. No notification is sent, and nothing about followed tags appears on profiles, tag pages, search or link previews.
- Deleting an account deletes its followed tags.

## F061 additions
Staff pick notifications. Spec: `docs/features/F061-staff-pick-notifications-and-opaque-feed-ids.md`, Part A (§ 0.1–0.5 are normative). There's one new notification kind with a setting. No new endpoint, no new rate-limit bucket. Migration `0047_f061_f063.sql`.

### Types
```ts
type NotificationKind = ...F040 | "homePicked";

type NotificationSettings = {
  ...F046,
  homePicks: boolean;           // "homePicked" kind; default true
}
```

### Notifications (`homePicked`)
- **Meaning:** an admin added one of the recipient's games to the home picks (F047).
- **Fields:**

| Field | Value |
|---|---|
| `actors` | `[]`: the picking admin is never named (F047 keeps `pickedBy` admin-only) |
| `actorCount` / `eventCount` | `0` / `1` |
| `game` | the picked game |
| `path` | `/` |
| `commentId`, `threadId`, `excerpt`, `collection`, `screenshot`, `postId`, `mentionIn` | `null` |
| `ownsThread`, `creatorHeart` | `false` |

- **Written** by `PUT /api/admin/home-picks`, after a successful save, for each game id in the request that **wasn't saved before that request**, to the game's owner. Not written:
  1. for ids that were already saved (kept, moved or reordered);
  2. when the owner is the admin making the request;
  3. when the owner's `homePicks` setting is off;
  4. when the owner muted the game (F018);
  5. on any error response (nothing is written).
- **Blocks don't apply.** A block between the owner and the admin, in either direction, neither prevents nor removes it. Nothing about it depends on which admin picked the game, including that admin's account being deleted later.
- **Once per game:** while a `homePicked` notification for (owner, game) is stored, read or unread, a later pick of the same game writes nothing new.
- **Withdrawal:** a save that removes the game from the picks (including `gameIds: []`) withdraws the owner's notification **if it is unread**. It's then neither listed nor counted. If the game is picked again later, the withdrawn notification is restored with its original `id` and `updatedAt`, and it's unread. A read notification is never changed.
- **Game changes:** deleting the game deletes the notification. While the game is unpublished it's listed for its owner only (the F007 rule for game kinds).
- **Supersedes** the F047 sentences "Picking or unpicking writes no notification, feed item or activity event" (picking now writes this notification; still no feed item or activity event) and "The owner of a picked game isn't notified".

### Settings
- `GET`/`PUT /api/notifications/settings` gain `homePicks`. A non-boolean → 422 `validation` `homePicks must be a boolean`. Turning it off stops **new** `homePicked` notifications and restores; existing ones stay until they expire (F007).

### Web clients
- **Summary:** `{game title} is a staff pick on the home page` (`a game` when the title is missing). The desktop OS notification body is the same text.
- **Row:** the game's thumbnail in the avatar slot (`★` without a thumbnail), and a `★` kind icon. There's no Mute action.
- **Settings → Notifications:** `My games picked for the home page` (hint `An admin features a game you made on the home page.`), after `My games added to collections`. It's hidden when the server omits `homePicks`.
- **Home picks page:** the description ends with `Creators are notified when their game is added.`
- **Older clients** ignore the unknown kind (F007).

## F063 additions
Opaque feed ids. Spec: `docs/features/F061-staff-pick-notifications-and-opaque-feed-ids.md`, Part B (§ 0.6–0.9 are normative). **No response shape changes:** `FeedItem.id` and `FeedPage.nextCursor` stay `string`. Their format and one validation message change. Clients that treat them as opaque, which includes every shipped web and desktop build, need no change.

### `FeedItem.id` and `nextCursor`
```ts
type FeedItem = {
  id: string;            // F063: 40 lowercase hex characters ([0-9a-f]{40}), opaque. Deterministic: the same item has the
                         // same id for every viewer and on every request while the server's secret is unchanged.
                         // Servers before F063 sent a decimal string. Clients compare it for equality only.
  // ...every other field unchanged
}

type FeedPage = {
  items: FeedItem[];
  nextCursor: string | null;   // F063: the same 40-hex form, for the page's last row (equal to the last item's id when
                               // that row is listed); null when there are no more items
}
```
- Neither carries information about other users' activity or about platform volume. Neither can be decoded without the server's key.
- **Key rotation:** changing the server's `JWT_SECRET` changes every feed id and makes earlier cursors invalid (400 below). Clients recover by reloading the first page.

### `GET /api/feed` `cursor`
- Absent or blank (after trimming) → the first page.
- A value from an earlier `nextCursor` (or an item's `id`) → the items strictly older than that row, in the unchanged order. This holds even when that row no longer exists, for example after coalescing.
- **Legacy cursors (transition):** a decimal cursor issued by a server before F063 (1–19 ASCII digits, a positive 64-bit integer) is still accepted, with the old meaning. It only ever reaches items that existed before the server was upgraded: a value above that point acts as the newest pre-upgrade position.
- Anything else, including a changed character or a cursor from a server with another key → 400 `bad_request` `cursor is invalid` (was `cursor must be a positive integer`).
- The legacy form will be removed in a later round. New responses never contain it.

### Supersedes
- F002 `FeedItem.id` "opaque cursor value (decimal string)" and the `cursor` rule "Not a positive integer string → 400" (above).
- F059 "Unchanged: `cursor`, `nextCursor` and `FeedItem.id`: the event id, a decimal string." The order is unchanged; the format is as above.

### Unchanged
- `limit`, `kinds`, `reason`, `tag`, the sources, coalescing, `Limit::Feed` and `GET /api/feed/suggestions`.

## F064 additions
Explore posts: a public Posts page with Popular (this week) and Latest. Spec: `docs/features/F064-explore-posts.md` (§ 0 is normative). All earlier rules apply, including F030/F031/F038 (posts), F042 (blocks), F054 (the tag posts keyset) and F059 (blocks on strangers' posts). There's one new endpoint and no new rate-limit bucket. **No request or response shape changes on existing endpoints.** Migration `0049_f064.sql` (one index).

### Types
```ts
type PostSort = "popular" | "latest";

type ExplorePostsPage = {
  items: Post[];                // as the caller sees them, in the list's order
  nextCursor: string | null;    // opaque; only valid for the same sort; null when there are no more items
}
```

### Endpoints
| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET 🔓 | /api/posts | `sort`, `cursor`, `limit` | 200 `ExplorePostsPage` |

`POST /api/posts` (create) is unchanged. It shares the path.

**`GET /api/posts`**, checked in this order:
1. `sort`: absent, blank or `popular` → Popular; `latest` → Latest. Anything else → 400 `bad_request` `Unknown sort '{sort}' (expected popular or latest)`, with `{sort}` cut to its first 40 characters.
2. `cursor`: absent or blank → the first page. Otherwise it must be a `nextCursor` this endpoint issued for the same sort (the forms are below). Anything else → 400 `bad_request` `cursor is invalid`.
3. `limit`: 1–50, clamped, default 20. A non-integer → 400 `bad_request` `limit must be an integer`.
4. **Popular only:** if the popular snapshot has never been built and an inline build fails → 503 `unavailable` with `Retry-After` (1–60 s) and `The popular posts list is temporarily unavailable; try again in {n} seconds`.
5. 200 `ExplorePostsPage`.

**Latest:**
- Every post, ordered by `createdAt` desc, then post id desc, strictly after `cursor`.
- `nextCursor` comes from the page's last row when more rows exist, else `null`. It's the opaque keyset form of `GET /api/tags/{tag}/posts` (§ F054): the shared base64url encoding of the last row's `createdAt` and post id.
- Editing a post never changes its position. A post deleted between the two reads of one request is skipped without changing `nextCursor`, so a page can be shorter than `limit`.

**Popular:**
- **Eligible posts** have `createdAt` within the 7 days before the snapshot was built, and `hearts + replyCount ≥ 1`.
- **Order:** `hearts + replyCount` desc, then `createdAt` desc, then post id desc.
- **Per author:** at most 2 posts per author (their first 2 in that order).
- **Size:** at most 100 posts in total.
- **Freshness:** the list (membership and order) is a snapshot refreshed every `CREATORS_TTL_SECS` (default 60 s), so it can be up to one interval stale. The `Post` objects are read on every request, so counts, edits and images are current. Posts deleted since the snapshot are skipped, so a page can be shorter than `limit`.
- **Cursor:** an opaque value carrying the number of posts already returned (1–100) and the snapshot's build time.
  - If the snapshot was rebuilt between two pages, the next page continues at the same offset in the new snapshot, so a post can repeat or be skipped at that boundary. Clients dedupe by `id`.
  - `nextCursor` is `null` when no visible posts are left.

**Both sorts:**
- **Blocks (signed in):** posts whose author the caller has blocked, or who has blocked the caller, are left out. In Popular, offsets count only the posts the caller can see. Anonymous requests aren't filtered. The caller's own posts are included.
- `Post` fields that depend on the viewer (`canDelete`, `canEdit`, `myHeart`, `saved`, the attachment's visibility) follow their features.
- **No `total`**, no rate limit and no search gate.

### Clarifies
- F042 "Unchanged: every post … list" and F054 "Blocks don't filter the list (as on every post list)" now apply to every post list **except** `GET /api/posts`, which filters as above. Profile, game, collection, tag and saved posts lists are unchanged: clients collapse.

### Web routes
- `/posts`: the Posts page, public. `?sort=latest` selects Latest. Any other or missing `sort` shows Popular, and the Popular link omits it. With `WEB_DIST` set it falls back to `index.html`, like every SPA route. F041 previews don't match it, so it gets the unchanged `index.html`.

### Web clients
- **Posts page:**
  - title `Posts`, description `What players and creators are posting.`;
  - tabs `Popular` / `Latest` (`nav` `Sort posts`);
  - on Popular, the hint `The most hearted and replied-to posts of the last 7 days.`;
  - signed in, `Write a post` (to the caller's profile Posts section);
  - 20 posts per page with `Show more posts`, and `No more posts.` at the end;
  - empty states (spec § 0.5): `No popular posts yet` / `No posts yet`.
- **Home page:** a `Popular posts` section after the creator spotlight, with 3 posts and `See all posts →` (to `/posts`). It's hidden while loading, on any error and when empty.
- **Navigation:** `Posts` in the header (between Creators and Feed), in the menu sheet's Explore group, in the footer's Play column, and in the desktop app's View menu (after Creators). It's shown signed out too.
- **Help:** `Who sees my posts?` now reads `Posts are public: they show on your profile, in your followers' feeds and on the Posts page. A post about a game or a collection also appears on that game's or collection's page.`
- **Desktop:** the same UI. View → Posts opens `/posts`.

### Privacy
- Every post is already public on its author's profile. These lists show nothing new about anyone, and reveal no totals, rowids or other users' blocks.
- The per-viewer block filter is computed per request, and the popular snapshot never depends on a viewer.
- Logs never contain bodies.
