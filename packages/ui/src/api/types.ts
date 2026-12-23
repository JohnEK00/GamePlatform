// Types mirroring docs/API.md (REST API contract v1 + v2 additions). Keep in sync with the contract.

export type UserRef = {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
};

export type UserRole = "user" | "admin";

export type User = UserRef & {
  bio: string;
  /** RFC3339 */
  createdAt: string;
  /** v2. Admins see the moderation queue. */
  role: UserRole;
  /**
   * F028: "/media/banners/{userId}.jpg?v={n}" (resolve against the API base); null = no banner.
   * Older servers omit it: treat as unsupported (hide banner settings) and as no banner.
   */
  bannerUrl?: string | null;
  /** F028: 0–3 links in the owner's order. Older servers omit it: hide the links editor, show no links. */
  links?: ProfileLink[];
};

/** F028: one profile link. */
export type ProfileLink = {
  /** Trimmed, 0–30 chars, no control chars; "" = clients show the URL's host (without "www."). */
  label: string;
  /** Absolute http(s) URL, ≤ 200 chars; the server lowercases only the scheme. */
  url: string;
};

/** F028: profile totals, computed for the viewer (same visibility as the lists they summarise). */
export type ProfileStats = {
  /** Sum of GameSummary.plays over the games counted in gamesTotal. */
  plays: number;
  /** Unlocked achievements on games published or owned by the viewer. */
  achievements: number;
  /** == total of GET /api/users/{u}/screenshots for the same viewer. */
  screenshots: number;
  /** == total of GET /api/users/{u}/collections for the same viewer. */
  collections: number;
  /** F030. Older servers omit it: hide the Posts section. */
  posts?: number;
};

export type AuthResponse = { token: string; user: User };

export type GameSummary = {
  id: string;
  title: string;
  description: string;
  tags: string[];
  owner: UserRef;
  /** Server-relative path, e.g. "/media/thumbnails/{id}.png?v=3" */
  thumbnailUrl: string | null;
  plays: number;
  ratingAvg: number;
  ratingCount: number;
  published: boolean;
  createdAt: string;
  updatedAt: string;
  /** v2: number of users who favorited the game. */
  favorites: number;
  /**
   * F003: counted non-owner plays in the last 7 UTC days (approximate snapshot).
   * Older servers omit it; treat a missing value as 0.
   */
  playsWeek: number;
  /**
   * F004: RFC3339 UTC of the latest bundle replace made while the game was published; null if none.
   * Older servers omit it; treat a missing value as null.
   */
  lastUpdatedAt?: string | null;
  /**
   * F060: online multiplayer from game.json; null without the block. Documented on `Game`; list endpoints may carry it
   * too (cards show the badge when present). Older servers omit it: treat as null.
   */
  multiplayer?: GameMultiplayer | null;
};

/** F060: `Game.multiplayer` (game.json `multiplayer`, normalised). */
export type GameMultiplayer = {
  mode: "coop" | "pvp";
  /** 1..maxPlayers (informational; games decide when to start). */
  minPlayers: number;
  /** 2..8 */
  maxPlayers: number;
};

/** F060: `POST /api/games/{id}/net/ticket`. Single use, valid for 30 s. */
export type NetTicketResponse = { ticket: string; expiresAt: string };

/** F003: an item of `GET /api/games/{id}/related`. */
export type RelatedGame = GameSummary & {
  /** "tags": shares >= 1 tag with the source game; "trending": fill-up. */
  reason: "tags" | "trending";
  /** Shared tags in the SOURCE game's tag order; [] when reason is "trending". */
  sharedTags: string[];
};

export type Game = GameSummary & {
  width: number;
  height: number;
  /** Increments on each bundle upload */
  version: number;
  entry: string;
  /** "/play/{id}" */
  playUrl: string;
  /** Only when authenticated */
  myRating: number | null;
  isOwner: boolean;
  /** v2, only meaningful when authenticated (false when anonymous). */
  isFavorite: boolean;
  /** v2: achievement definitions from the current version's game.json. */
  achievements: AchievementDef[];
  /** F001: leaderboard semantics from game.json (defaults when absent). */
  leaderboard: LeaderboardConfig;
  /** F004: the current version's history row. Older servers omit it. */
  latestVersion?: GameVersion;
  /**
   * F009: declared controls of the CURRENT version's game.json, normalised, in declared order; [] when absent.
   * Servers older than F009 omit it (treat as []).
   */
  actions?: ControlAction[];
  /** F009: normalised game.json `controls` text (0–300 chars, plain text); "" when absent. Older servers omit it. */
  controlsHint?: string;
  /**
   * F018: the viewer muted notifications about this game (`GET /api/games/{id}` only; false when anonymous).
   * Older servers omit it: hide the mute button.
   */
  notificationsMuted?: boolean;
  /** F020: who can comment and slow mode (the same for every viewer). Older servers omit it: hide the settings UI. */
  commentSettings?: CommentSettings;
};

/** F020: who may post new comments on a game. */
export type CommentMode = "on" | "repliesOnly" | "off";

/** F020: slow-mode interval in seconds; 0 = slow mode off. */
export type SlowModeSecs = 0 | 30 | 60 | 300 | 900 | 3600;

/** F020: `PUT /api/games/{id}/comment-settings` body and response, and `Game.commentSettings`. */
export type CommentSettings = {
  /** "on" by default. */
  mode: CommentMode;
  /** 0 by default. */
  slowModeSecs: SlowModeSecs;
};

/** F020: `CommentListPage.settings`, viewer-specific. */
export type CommentSettingsView = CommentSettings & {
  /** The viewer is the game's current owner or an admin: may change the settings, exempt from mode and slow mode. */
  canManage: boolean;
  /** Whole seconds until the viewer may post again under slow mode (0..slowModeSecs). Relative to the server's clock. */
  waitSecs: number;
};

/** F009: gamepad buttons an action can use (the engine's `GamepadButtons` names without `Home`). */
export type GamepadButtonName =
  | "A"
  | "B"
  | "X"
  | "Y"
  | "LB"
  | "RB"
  | "LT"
  | "RT"
  | "Back"
  | "Start"
  | "LS"
  | "RS"
  | "Up"
  | "Down"
  | "Left"
  | "Right";

/** F009: one declared game action (GAME_FORMAT.md § F009). */
export type ControlAction = {
  /** ^[a-z0-9_-]{1,32}$, unique per game */
  id: string;
  /** 1–40 chars, trimmed, no control or bidi characters. Plain text. */
  name: string;
  /** 0–3 unique bindable codes (KeyboardEvent.code, or Mouse0..2), e.g. "KeyA", "Space". */
  keys: string[];
  /** 0–2 unique; keys.length + gamepad.length >= 1 */
  gamepad: GamepadButtonName[];
};

/** F009: player key overrides: action id → bindable codes (replaces that action's default keys). */
export type ControlOverrides = Record<string, string[]>;

/** F016: player gamepad overrides: action id → gamepad button names (replaces that action's default buttons). */
export type GamepadOverrides = Record<string, GamepadButtonName[]>;

/** F016: a player's control bindings for one game (API.md § F016). */
export type ControlBindings = {
  /** Up to 32 ids; each value 0–3 unique bindable codes (Mouse0..2 allowed). */
  keys: ControlOverrides;
  /** Up to 32 ids; each value 0–2 unique gamepad button names (no `Home`). */
  gamepad: GamepadOverrides;
};

/** F016: `GET /api/games/{id}/controls`. Both null when the caller never stored bindings for the game. */
export type ControlBindingsResponse = { bindings: ControlBindings | null; updatedAt: string | null };

/** F016: `PUT /api/games/{id}/controls` → the normalised copy that was stored. */
export type PutControlsResponse = { bindings: ControlBindings; updatedAt: string };

/** F004: one row of a game's version history. */
export type GameVersion = {
  /** >= 1 */
  version: number;
  /** Plain text, 0–1000 chars, "
" line breaks; "" = no notes. Never render as HTML. */
  notes: string;
  /** RFC3339 UTC: when this version went live. */
  createdAt: string;
  /** version === the game's current version */
  current: boolean;
};

/** F004: what a (possibly coalesced) gameUpdated feed item covers. */
export type FeedUpdate = {
  /** Lowest version covered; === FeedItem.version when only one. */
  fromVersion: number;
  /** Covered versions with non-empty notes, newest first, at most 3. */
  changes: { version: number; notes: string }[];
};

export type Page<T> = { items: T[]; total: number; page: number; perPage: number };

/**
 * F006 fields (`parentId` … `canDelete`) are on every comment newer servers return. Older servers omit them:
 * read them through `normalizeComment` (null / 0 / false defaults).
 */
export type Comment = {
  id: string;
  gameId: string;
  author: UserRef;
  body: string;
  createdAt: string;
  /** F006: null = top-level; otherwise always the id of a top-level comment (one level of nesting). */
  parentId: string | null;
  /** F006: replies only, the author of the reply that was answered; null otherwise or if that user was deleted. */
  replyTo: UserRef | null;
  /** F006: the author is the game's current owner. */
  isCreator: boolean;
  /** F006: distinct users who hearted this comment. */
  hearts: number;
  /** F006: the viewer hearted it (false when anonymous). */
  myHeart: boolean;
  /** F006: the game's current owner hearted it. */
  creatorHeart: boolean;
  /** F006: the viewer may delete it (author, game owner or admin; false when anonymous). */
  canDelete: boolean;
  /** F017: top-level only, this is the game's pinned comment (always false on replies). Older servers omit it (false). */
  pinned: boolean;
  /** F017: top-level only, the thread is locked against new replies (always false on replies). Older servers omit it (false). */
  locked: boolean;
  /** F017: top-level only, the viewer is the game's current owner or an admin (may pin/lock). Older servers omit it (false). */
  canModerate: boolean;
  /**
   * F018: top-level only, the viewer muted notifications for this thread (false on replies and when anonymous).
   * Older servers omit it: hide the mute button.
   */
  threadMuted?: boolean;
  /**
   * F046. Older servers omit it: no links. The users resolved when the comment was written, in first-appearance order
   * (at most 5; [] when none).
   */
  mentions?: UserRef[];
  /**
   * F057. Older servers omit them: no Edit, no label. The time of the last edit that changed the text (RFC3339 millis
   * Z); null = never edited.
   */
  editedAt?: string | null;
  /**
   * F057. Older servers omit them: no Edit, no label. The viewer is the author, the 24-hour window is open, and either
   * the viewer is the game's owner or an admin, or comments aren't off and the thread isn't locked.
   */
  canEdit?: boolean;
};

/** F057: `PATCH /api/comments/{id}` (the author, for 24 hours after posting). */
export type EditCommentRequest = {
  /** The whole new text (F006 comment body rules). */
  body: string;
  /** The `editedAt` the editor was opened with; absent = null. A mismatch returns 409 `conflict`. */
  baseEditedAt?: string | null;
};

/** F017: thread order of `GET /api/games/{id}/comments`. */
export type CommentSort = "new" | "top";

/** F017: `PUT` / `DELETE /api/comments/{id}/pin|lock`. */
export type ThreadState = {
  /** The comment acted on. */
  id: string;
  pinned: boolean;
  locked: boolean;
  /** `PUT …/pin` only: the comment that was pinned before and is now unpinned; else null. */
  unpinnedId: string | null;
};

/** F006: a top-level comment with a preview of its replies. */
export type CommentThread = Comment & {
  /** All replies in the thread. Older servers omit it (treat as 0). */
  replyCount: number;
  /** The oldest replies, oldest first, at most 3. Older servers omit it (treat as []). */
  replies: Comment[];
};

/** F006: `GET /api/games/{id}/comments`. `total` counts top-level comments only. */
export type CommentListPage = Page<CommentThread> & {
  /** Comments + replies on the game. Older servers omit it (treat as `total`). */
  totalAll: number;
  /**
   * F017: the game's pinned thread (never in `items` or `total`), on every page; null when none. Older servers omit
   * it (treat as null).
   */
  pinned: CommentThread | null;
  /**
   * F020: the game's comment settings as seen by the viewer, on every page (read it from page 1). Older servers omit
   * it: read the page through `normalizeCommentListPage` (defaults `on` / 0 / false / 0).
   */
  settings: CommentSettingsView;
};

/** F006: `GET /api/comments/{id}`. `thread.id === comment.id` when the comment is top-level. */
export type CommentContext = { comment: Comment; thread: CommentThread };

/** F006: `PUT` / `DELETE /api/comments/{id}/heart`. */
export type HeartResponse = { hearted: boolean; hearts: number; creatorHeart: boolean };

export type Score = {
  id: string;
  user: UserRef;
  score: number;
  createdAt: string;
  rank: number;
};

export type TagCount = { tag: string; count: number };

export type ApiErrorCode =
  | "bad_request"
  | "validation"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "payload_too_large"
  /** 429, with a Retry-After header (seconds). */
  | "rate_limited"
  /** F020: 429 on `POST …/comments` while the poster waits under slow mode; with Retry-After (seconds). */
  | "slow_mode"
  | "internal"
  /** 503, e.g. engine runtime not built. */
  | "unavailable"
  /** Client-side: the request never reached the server. */
  | "network"
  /** Client-side: unparseable / unexpected response. */
  | "unknown";

export type ApiErrorBody = { error: { code: string; message: string } };

// ---- Request shapes ----

export type RegisterRequest = { username: string; email: string; password: string };
/** `login` is a username or an email. */
export type LoginRequest = { login: string; password: string };

export type UserProfileResponse = {
  user: User;
  /** The user's games (paged server-side: `?page=&perPage=`, default 24). */
  games: GameSummary[];
  /** Total number of games for paging `games` (newer servers only). */
  gamesTotal?: number;
  /** F002: users following this user. */
  followers: number;
  /** F002: users this user follows. */
  following: number;
  /** F002: the viewer follows this user; false when anonymous or viewing yourself. */
  isFollowing: boolean;
  /** F028: totals for the viewer. Older servers omit it (hide plays/achievements and section counts). */
  stats?: ProfileStats;
  /** F029/F032: 0-4 published games, in the user's order (the read rule). Older servers omit it. */
  featured?: GameSummary[];
  /**
   * F045: the user's pinned post as this viewer sees it; null when none. Older servers omit it (no pinned slot, no
   * Pin buttons).
   */
  pinnedPost?: Post | null;
  /**
   * F042. The viewer has blocked this user; false when anonymous or viewing yourself. Never says whether this user
   * blocked the viewer. Older servers omit it: not blocked.
   */
  blocked?: boolean;
};
export type UpdateMeRequest = {
  displayName?: string;
  bio?: string;
  /** F028: omitted or null = unchanged; [] = clear; max 3. */
  links?: ProfileLink[] | null;
};

/** F032 `"updated"`: only games with `lastUpdatedAt` (F004), newest update first. */
export type GameSort =
  | "new"
  | "popular"
  | "top"
  | "favorites"
  | "trending"
  | "updated"
  /** F033: best match for `q` first (title equals, starts with, contains, a tag, then description). Without `q` it orders like `new`. */
  | "relevance";

export type ListGamesQuery = {
  q?: string;
  tag?: string;
  /** A username, or "me" for your own games incl. unpublished (requires auth). */
  owner?: string;
  sort?: GameSort;
  page?: number;
  /** max 100 */
  perPage?: number;
};

export type CreateGameInput = {
  /** 1–80 chars */
  title: string;
  /** ≤ 5000 chars */
  description?: string;
  /** ≤ 8 tags, each ≤ 24 chars; sent comma-separated, lowercased by the server */
  tags?: string[];
  /** default true */
  published?: boolean;
  /** zip, ≤ 50MB */
  bundle: Blob;
  /** png/jpg/webp ≤ 2MB */
  thumbnail?: Blob | null;
  /** F004: version 1's release notes (sent only when non-empty after trim). */
  notes?: string;
};

export type UpdateGameRequest = {
  title?: string;
  description?: string;
  tags?: string[];
  published?: boolean;
};

export type PlayResponse = { plays: number };
/** Short-lived (10 min) preview-scoped JWT, only usable for `/play/{id}?token=`. */
export type PreviewTokenResponse = { token: string; expiresAt: string };

export type RatingResponse = { ratingAvg: number; ratingCount: number; myRating: number | null };

export type PageQuery = { page?: number; perPage?: number };
/** F017: `GET /api/games/{id}/comments` (`sort` is sent only when given). */
export type CommentListQuery = PageQuery & { sort?: CommentSort };

export type HealthResponse = { status: "ok"; version: string };

/** Upload progress callback: `loaded`/`total` in bytes, `fraction` in 0..1. */
export type UploadProgress = (p: { loaded: number; total: number; fraction: number }) => void;

// ---- v2: favorites ----

export type FavoriteResponse = { favorited: boolean; favorites: number };

// ---- v2: achievements ----

export type AchievementDef = {
  id: string;
  name: string;
  description: string;
  /** Server-relative URL or null */
  iconUrl: string | null;
};

export type GameAchievement = AchievementDef & {
  unlockedBy: number;
  /** Only when authenticated: when *you* unlocked it. */
  unlockedAt: string | null;
};

export type UserAchievement = AchievementDef & { gameId: string; gameTitle: string; unlockedAt: string };

export type UnlockAchievementResponse = { achievement: UserAchievement; new: boolean };

// ---- v2: cloud saves ----

export type CloudSave = { data: Record<string, unknown> | null; updatedAt: string | null };
export type PutSaveResponse = { updatedAt: string };

// ---- v2: analytics ----

/** `date` is YYYY-MM-DD (UTC). Always 30 entries, oldest first, zero-filled. */
export type DailyPlays = { date: string; plays: number };

export type CreatorStats = {
  totals: {
    games: number;
    published: number;
    plays: number;
    favorites: number;
    comments: number;
    ratingCount: number;
    /** Weighted across games, 0 if none. */
    ratingAvg: number;
  };
  daily: DailyPlays[];
};

export type GameStats = {
  plays: number;
  favorites: number;
  comments: number;
  /** Distinct users with a score, save or achievement. */
  uniquePlayers: number;
  daily: DailyPlays[];
};

// ---- v2: moderation ----

export type ReportReason = "spam" | "offensive" | "broken" | "copyright" | "other";
/** F005: "screenshot" added; F008: "collection" added. Render unknown types with Dismiss only. */
export type ReportTargetType =
  | "game"
  | "comment"
  | "screenshot"
  | "collection"
  /** F028: targetId = the user's id; targetPreview = "@{username}"; targetGameId = null. */
  | "user"
  /** F030: targetId = the post id; targetPreview = the body's first 140 code points; targetGameId = null. */
  | "post"
  /** F031: targetId = the reply id; targetPreview = the reply body's first 140 code points; targetGameId = null. */
  | "postReply";
export type ReportStatus = "open" | "resolved";
export type ReportAction =
  | "dismiss"
  | "unpublish"
  | "delete"
  /** F028: user reports only. Resets display name, bio, links, avatar and banner. */
  | "clearProfile";

export type Report = {
  id: string;
  targetType: ReportTargetType;
  targetId: string;
  /**
   * Game title, the first 140 chars of the comment, (F005) the screenshot caption / "Screenshot by {name}", or (F008)
   * the first 140 chars of the collection title at report time.
   */
  targetPreview: string;
  /** F008: null for "collection" reports; a game id for every other type. */
  targetGameId: string | null;
  reason: ReportReason;
  details: string;
  reporter: UserRef;
  status: ReportStatus;
  resolution: ReportAction | null;
  createdAt: string;
  resolvedAt: string | null;
  /**
   * F005: the screenshot's thumbUrl while it exists (server-relative); null for other target types and deleted
   * screenshots. Older servers omit it; treat a missing value as null.
   */
  targetImageUrl: string | null;
  /**
   * Review 3 (L7): the screenshot's full-size imageUrl while it exists (server-relative); null for other target
   * types and deleted screenshots. Older servers omit it; fall back to `targetImageUrl`.
   */
  targetImageFullUrl: string | null;
  /**
   * F031: "post" → the post id; "postReply" → the reply's post; null for other types. Older servers omit it (treat
   * as null).
   */
  targetPostId?: string | null;
  /**
   * F053: "post" and "postReply" reports created since F053: the whole body at report time ("" for an image-only
   * post); null for other types and older reports. Older servers omit it (treat as null).
   */
  targetText?: string | null;
  /**
   * F053: "post" and "postReply" reports: the target's current `editedAt` while it exists; else null. Older servers
   * omit it (treat as null).
   */
  targetEditedAt?: string | null;
};

export type CreateReportRequest = {
  targetType: ReportTargetType;
  targetId: string;
  reason: ReportReason;
  /** max 1000 chars */
  details?: string;
};

export type ListReportsQuery = PageQuery & { status?: ReportStatus };

// ---- F001: leaderboards 2.0 ----

export type LeaderboardPeriod = "day" | "week" | "all";

export type LeaderboardConfig = {
  /** "desc": higher is better (default); "asc": lower is better. */
  order: "desc" | "asc";
  /** "time": score is milliseconds. */
  format: "number" | "time";
  /** Column label; "" = UI default. Max 24 chars. */
  label: string;
};

export type Leaderboard = {
  period: LeaderboardPeriod;
  /** RFC3339 UTC, inclusive; null for "all". */
  periodStart: string | null;
  /** RFC3339 UTC, exclusive; null for "all". */
  periodEnd: string | null;
  config: LeaderboardConfig;
  /** Each user's best in the window, best first; rank = rank in this window. */
  entries: Score[];
  totalPlayers: number;
  /** The viewer's best in the window, null if anonymous or no score. */
  me: Score | null;
};

export type LeaderboardQuery = { period?: LeaderboardPeriod; limit?: number };

export type ScoreSubmitResult = Score & {
  personalBest: boolean;
  ranks: { day: number; week: number; all: number };
};

// ---- F002: follows and the activity feed ----

/** F059: `PUT`/`DELETE /api/tags/{tag}/follow`. */
export type TagFollowResponse = {
  /** The canonical tag: trimmed, ASCII-lowercased, without '#'. */
  tag: string;
  /** The state after the request. */
  following: boolean;
};

/** F059: one entry of `GET /api/users/me/followed-tags`. */
export type FollowedTag = {
  /** A valid tag name (F054 grammar), lowercase, without '#'. */
  tag: string;
  /** RFC3339 UTC, millisecond precision. */
  followedAt: string;
};

/** F059: `GET /api/users/me/followed-tags` (private: only ever the caller's own tags). */
export type FollowedTagsResponse = {
  /** 0-50 entries, newest follow first (followedAt desc, then tag asc in byte order). */
  items: FollowedTag[];
  /** 50: the most tags a user can follow. */
  max: number;
};

export type FollowResponse = {
  following: boolean;
  /** The target's follower count after the change. */
  followers: number;
};

/**
 * F040: an item of `GET /api/users/{u}/followers` and `.../following`. `isFollowing`: the viewer follows this user
 * (false when anonymous and on the viewer's own row). Older servers omit it: treat as false.
 */
export type FollowListUser = UserRef & { isFollowing?: boolean };

/** F021 adds "collectionUpdated"; F015 adds "screenshotPosted"; F030 adds "postCreated". */
export type FeedItemKind =
  | "gamePublished"
  | "gameUpdated"
  | "personalBest"
  | "achievementUnlocked"
  | "collectionUpdated"
  | "screenshotPosted"
  | "postCreated";

/** F021: one game of a `collectionUpdated` item. */
export type FeedCollectionGame = {
  game: GameSummary;
  /** The curator's current note (plain text, 0–140 chars, single line); "" = none. Never render as HTML. */
  note: string;
};

/** F021: the collection of a `collectionUpdated` item. */
export type FeedCollection = {
  /** Collection id (UUID v4). */
  id: string;
  /** The collection's CURRENT title (plain text). */
  title: string;
  /** "/c/{id}" */
  path: string;
  /** 1–4 entries, newest added first. */
  games: FeedCollectionGame[];
  /** All games of the item (>= games.length >= 1). */
  gameCount: number;
};

export type FeedItem = {
  /**
   * Opaque; 40 lowercase hex characters since F063 (older servers: a decimal string). Equality only; never parse or
   * sort it.
   */
  id: string;
  /** Clients must ignore unknown kinds (more may be added later). */
  kind: FeedItemKind;
  /** The game owner for gamePublished/gameUpdated; the player otherwise. */
  actor: UserRef;
  /** F030: null only for postCreated (its attachment is in `post`); a GameSummary for every other kind. */
  game: GameSummary | null;
  /**
   * "favorite": shown only because the viewer favorited the game (gamePublished/gameUpdated only).
   * F059 "tag": shown only because the viewer follows a tag the item has (postCreated/gamePublished only).
   * Precedence: following > favorite > tag. Treat an unknown reason like "following" (no label).
   */
  reason: "following" | "favorite" | "tag";
  /**
   * F059: the followed tag when reason is "tag" (lowercase, without '#'; the first in byte order when several match);
   * null otherwise; older servers omit it.
   */
  tag?: string | null;
  /** RFC3339 UTC; for coalesced items, the latest occurrence. */
  createdAt: string;
  /** gamePublished/gameUpdated: the game version at event time; else null. */
  version: number | null;
  /** personalBest only; else null. */
  score: {
    /** The new best. */
    value: number;
    /** True when it was the actor's first score on this game. */
    first: boolean;
    /** The game's CURRENT config (F001), for formatting. */
    leaderboard: LeaderboardConfig;
  } | null;
  /** achievementUnlocked only. `count`: unlocks by the actor in this game that UTC day (>= 1); the def is the latest. */
  achievement: (AchievementDef & { count: number }) | null;
  /** F004: gameUpdated only; missing on older servers (treat as null). */
  update?: FeedUpdate | null;
  /** F021: collectionUpdated only; null for every other kind. Older servers omit it (treat as null). */
  collection?: FeedCollection | null;
  /** F015: screenshotPosted only; null for every other kind. Older servers omit it (treat as null). */
  screenshots?: FeedScreenshots | null;
  /** F030: postCreated only; null for every other kind. Older servers omit it (treat as null). */
  post?: Post | null;
};

/** F030: a feed item of any kind other than postCreated (its game is always set). */
export type GameFeedItem = FeedItem & { game: GameSummary };

/** F015: the screenshots of a `screenshotPosted` item (computed at read time). */
export type FeedScreenshots = {
  /** All of the actor's screenshots of this game on the item's UTC day; 1–20, >= items.length. */
  count: number;
  /** 1–4 entries, newest first (createdAt desc, then id asc); canDelete per viewer. */
  items: Screenshot[];
};

export type FeedPage = {
  items: FeedItem[];
  /**
   * Opaque; 40 lowercase hex characters since F063 (older servers: a decimal string). Equality only; never parse or
   * sort it. Send it back verbatim as `cursor`; null when there are no more items.
   */
  nextCursor: string | null;
};

export type FeedQuery = {
  /** A FeedItem.id from a previous page; returns strictly older items. */
  cursor?: string;
  /** 1–50, default 20. */
  limit?: number;
  /** Empty or absent = all kinds. */
  kinds?: FeedItemKind[];
};

export type SuggestedCreator = {
  user: UserRef;
  /** "favorited": owns games the viewer favorited. */
  reason: "favorited" | "popular";
  /** Their published game count (>= 1). */
  games: number;
};

// ---- F035: explore creators ----

/** F035: `GET /api/creators?sort=`. Absent or empty = "popular" server-side. */
export type CreatorSort = "popular" | "active" | "new";

/** F035: one card of the Explore creators page (a user with at least one published game). */
export type Creator = {
  user: UserRef;
  /** F028 "/media/banners/{userId}.jpg?v={n}" (resolve against the API base); null = no banner. */
  bannerUrl: string | null;
  /** The first 160 code points of the bio ("" when empty); plain text, may contain "\n". Never render as HTML. */
  bioExcerpt: string;
  /** Published games (>= 1). */
  games: number;
  /** Sum of plays over those games. */
  plays: number;
  followers: number;
  /** The viewer follows this creator; false when anonymous and on the viewer's own card. */
  isFollowing: boolean;
  /** RFC3339 millis Z */
  firstPublishedAt: string;
  /** RFC3339 millis Z */
  lastActiveAt: string;
};

/** F035: `listCreators` query. Only present keys are sent, in the order sort, page, perPage. */
export type CreatorQuery = { sort?: CreatorSort; page?: number; perPage?: number };

// ---- F032: home and discover 2 (with F029 featured games) ----

/** F032: `GET /api/creators/spotlight`, one creator per UTC day, the same for every viewer. */
export type CreatorSpotlight = {
  /** "YYYY-MM-DD", the current UTC date the pick belongs to. */
  day: string;
  /** F035 Creator (isFollowing per viewer); null when there are no creators. */
  creator: Creator | null;
  /** 0-3 of the creator's own published games: their own featured games first, then by plays. */
  games: GameSummary[];
};

/** F032: `listCollections` query (public explore list). Only present keys are sent, in the order page, perPage. */
export type ListCollectionsQuery = { page?: number; perPage?: number };

/** F029: `PUT /api/users/me/featured` body: 0-4 game ids, in display order. */
export type FeaturedGamesRequest = { gameIds: string[] };
/** F029: the saved list after the read rule (published games only). */
export type FeaturedGamesResponse = { featured: GameSummary[] };

// ---- F005: screenshots ----

export type Screenshot = {
  id: string;
  gameId: string;
  author: UserRef;
  /** Plain text, 0–140 chars, single line; "" = none. Never render as HTML. */
  caption: string;
  /** "/media/screenshots/{id}.png" or ".jpg" (server-relative). */
  imageUrl: string;
  /** "/media/screenshots/{id}_t.jpg", fits in 480×480. */
  thumbUrl: string;
  /** Of imageUrl, 64–4096. */
  width: number;
  height: number;
  /** The game's version when it was posted. */
  gameVersion: number;
  /** RFC3339 UTC */
  createdAt: string;
  /** The viewer is the author, the game owner or an admin; false when anonymous. */
  canDelete: boolean;
};

export type ScreenshotPage = Page<Screenshot>;

/** F015: the game of a profile screenshot. */
export type ScreenshotGameRef = { id: string; title: string };
/** F015: an item of `GET /api/users/{username}/screenshots`. */
export type UserScreenshot = Screenshot & { game: ScreenshotGameRef };

// ---- F007: in-app notifications ----

/** F018 adds "pinned"; F021 adds "addedToCollection"; F024 adds "screenshotPosted". */
export type NotificationKind =
  | "comment"
  | "reply"
  | "heart"
  | "follow"
  | "gamePublished"
  | "pinned"
  | "addedToCollection"
  | "screenshotPosted"
  /** F031 */
  | "postReply"
  | "postHeart"
  /** F046 */
  | "mention"
  /** F040: a heart on the recipient's post reply (setting `postHearts`). */
  | "postReplyHeart"
  /** F061: an admin added the recipient's game to the home picks (no actors; setting `homePicks`). */
  | "homePicked";

/** F024: the newest remaining screenshot of a `screenshotPosted` notification. */
export type NotificationScreenshot = {
  /** Screenshot id (UUID v4). */
  id: string;
  /** "/media/screenshots/{id}_t.jpg"; resolve against the API base. */
  thumbUrl: string;
};

/** F021: the collection of an `addedToCollection` notification. */
export type NotificationCollection = {
  id: string;
  /** The collection's CURRENT title (plain text written by another user). */
  title: string;
  /** "/c/{id}" */
  path: string;
};

export type NotificationGame = { id: string; title: string; thumbnailUrl: string | null };

export type Notification = {
  /**
   * Opaque; 24 lowercase hex characters since F062 (older servers: a decimal string). Never parse, sort or compare it
   * except for equality. Stable for the notification's lifetime.
   */
  id: string;
  /** Clients must ignore unknown kinds (see `isKnownNotification`). */
  kind: NotificationKind;
  /** 1–3 most recent distinct actors, newest first. */
  actors: UserRef[];
  /** Distinct actors in the group, >= 1. */
  actorCount: number;
  /** Events in the group, >= actorCount (comment/reply: comments posted; else = actorCount). */
  eventCount: number;
  /** Null only for "follow". */
  game: NotificationGame | null;
  /** comment: the newest comment; reply: the newest reply; heart: the hearted comment; else null. */
  commentId: string | null;
  /** First 140 chars of commentId's current body; plain text (render as text only); null when commentId is null. */
  excerpt: string | null;
  /** reply: the recipient wrote the thread's top-level comment; false otherwise. */
  ownsThread: boolean;
  /** heart: the game's current owner is among the actors; false otherwise. */
  creatorHeart: boolean;
  read: boolean;
  /** RFC3339 millis Z, first event of the group. */
  createdAt: string;
  /** RFC3339 millis Z, latest event of the group (the ordering key). */
  updatedAt: string;
  /** In-app route to open. */
  path: string;
  /**
   * F018: reply → the thread's top-level comment; heart → the top-level comment of the hearted comment's thread;
   * pinned → the pinned comment; else null. Older servers omit it (treat as null).
   */
  threadId?: string | null;
  /** F021: addedToCollection only; null for every other kind. Older servers omit it (treat as null). */
  collection?: NotificationCollection | null;
  /** F024: screenshotPosted only; null for every other kind. Older servers omit it (treat as null). */
  screenshot?: NotificationScreenshot | null;
  /**
   * F031: postReply / postHeart: the post; F040: postReplyHeart (the reply's post) and post / reply mentions; null for
   * every other kind. Older servers omit it (treat as null).
   */
  postId?: string | null;
  /** F046: mention only (where the mention is); null for every other kind. Older servers omit it (treat as null). */
  mentionIn?: "post" | "postReply" | "comment" | null;
};

export type NotificationPage = {
  /** updatedAt desc, then id desc. */
  items: Notification[];
  /** Opaque; null when there are no more items. */
  nextCursor: string | null;
  /** Same value as UnreadCount.unread. */
  unread: number;
};

export type UnreadCount = {
  /** Visible unread notifications, capped at 100 (show "99+" at 100). */
  unread: number;
  /** updatedAt of the newest visible unread notification; null when unread = 0. */
  latestAt: string | null;
  /** Suggested delay before the next poll. */
  pollAfterSecs: number;
};

/** All default to true. */
export type NotificationSettings = {
  /** "comment" kind */
  comments: boolean;
  /** "reply" kind */
  replies: boolean;
  /** "heart" kind */
  hearts: boolean;
  /** "follow" kind */
  follows: boolean;
  /** "gamePublished" kind */
  newGames: boolean;
  /** F018: "pinned" kind. Older servers omit it: hide the switch. */
  pins?: boolean;
  /** F021: "addedToCollection" kind. Older servers omit it: hide the switch. */
  collections?: boolean;
  /** F024: "screenshotPosted" kind. Older servers omit it: hide the switch. */
  screenshots?: boolean;
  /** F031: "postReply" kind. Older servers omit it: hide the switch. */
  postReplies?: boolean;
  /** F031: "postHeart" kind (F040: and "postReplyHeart"). Older servers omit it: hide the switch. */
  postHearts?: boolean;
  /** F046: "mention" kind. Older servers omit it: hide the switch. */
  mentions?: boolean;
  /** F061: "homePicked" kind. Older servers omit it: hide the switch. */
  homePicks?: boolean;
};

// ---- F018: notification mutes ----

/** F040 adds "post". Clients ignore mute rows with an unknown target. */
export type MuteTarget = "game" | "thread" | "post";

/** F040: the post of a post mute row. */
export type MutedPost = {
  id: string;
  author: UserRef;
};

export type NotificationMute = {
  target: MuteTarget;
  /** The game (for threads: the thread's game). F040: null on post rows. */
  game: NotificationGame | null;
  /** thread: the top-level comment id; game and post: null. */
  threadId: string | null;
  /** F040: post rows only; null (or absent on older servers) for game and thread rows. */
  post?: MutedPost | null;
  /**
   * thread: first 80 chars of the top-level comment's current body (plain text); post: the first 80 code points of
   * the post body, null when the body is empty; game: null.
   */
  excerpt: string | null;
  /** game: "/games/{gameId}"; thread: "/games/{gameId}?comment={threadId}"; post: "/p/{postId}". */
  path: string;
  /** RFC3339 millis Z, when it was muted. */
  createdAt: string;
};

export type NotificationMuteList = {
  /** createdAt desc; only mutes whose game is visible to the caller. */
  items: NotificationMute[];
  /** items.length (no paging). */
  total: number;
};

export type MuteState = {
  /** The state after the request. */
  muted: boolean;
  /** UnreadCount.unread after the request (mutes mark matching notifications read). */
  unread: number;
};

export type MarkReadRequest = {
  /** 1–100 notification ids; absent = every unread notification of the caller. */
  ids?: string[];
  /** RFC3339; only rows with updatedAt <= upTo are marked (race guard). */
  upTo: string;
};

export type MarkReadResponse = { unread: number };

export type NotificationListQuery = {
  /** A `nextCursor` from a previous page (opaque). */
  cursor?: string;
  /** 1–50, default 20. */
  limit?: number;
  /** true = unread only. */
  unread?: boolean;
};

// ---- F008: collections ----

export type CollectionVisibility = "public" | "private";

export type CollectionSummary = {
  /** UUID v4 */
  id: string;
  /** 1–60 chars, single line. Plain text. */
  title: string;
  /** 0–500 chars, may contain "
" (at most 8 lines); "" = none. Plain text. */
  description: string;
  visibility: CollectionVisibility;
  owner: UserRef;
  /** Items whose game is visible to the viewer. */
  gameCount: number;
  /** 0–4 thumbnail URLs (server-relative) of the first visible games with a thumbnail, in collection order. */
  coverUrls: string[];
  /** RFC3339 UTC */
  createdAt: string;
  /** RFC3339 UTC; bumped by every successful change. */
  updatedAt: string;
  /** "/c/{id}" (in-app route) */
  path: string;
};

export type CollectionItem = {
  gameId: string;
  /** null: the game is not visible to the viewer (only ever returned to the collection's owner). */
  game: GameSummary | null;
  /** 0–140 chars, single line; "" = none. Plain text. */
  note: string;
  /** RFC3339 UTC */
  addedAt: string;
};

export type Collection = CollectionSummary & {
  /** Collection order; all items (max 100), not paged. */
  items: CollectionItem[];
  /** The viewer owns the collection (false when anonymous). */
  isOwner: boolean;
  /** The viewer is the owner or an admin (false when anonymous). */
  canDelete: boolean;
};

export type MyCollection = CollectionSummary & {
  /** The `gameId` query game is in this collection; false without `gameId`. */
  containsGame: boolean;
  /** All items including unavailable ones (what the 100 cap counts). */
  itemCount: number;
};

export type GameCollectionsPage = {
  items: CollectionSummary[];
  /** Public collections containing the game. */
  total: number;
};

export type CollectionItemResponse = {
  /** true: newly inserted; false: already present (note updated if given). */
  added: boolean;
  item: CollectionItem;
  /** After the change, as the owner sees it. */
  gameCount: number;
  /** The collection's updatedAt after the change. */
  updatedAt: string;
};

export type CollectionRemoveResponse = { removed: boolean; gameCount: number; updatedAt: string };

export type CreateCollectionRequest = {
  title: string;
  description?: string;
  /** default "public" */
  visibility?: CollectionVisibility;
  /** Becomes the first item (empty note). */
  gameId?: string;
};

export type UpdateCollectionRequest = { title?: string; description?: string; visibility?: CollectionVisibility };

/** An absent `note` keeps the stored note. */
export type PutCollectionGameRequest = { note?: string };

export type ReorderCollectionRequest = { gameIds: string[] };

// ---- F030: user posts ----

/** F030: what a post is attached to. Clients render nothing for an unknown type. */
export type PostAttachmentType = "game" | "collection";

/**
 * F030: a post's attachment, resolved for the viewer. For type "game", `collection` is always null, and vice versa.
 * A target that was deleted, unpublished or made private after posting reads as null; the post is still returned.
 */
export type PostAttachment = {
  /** Fixed when the post is created. */
  type: PostAttachmentType;
  /** type "game": the game when visible to the viewer (published, or owned by the viewer); else null. */
  game: GameSummary | null;
  /** type "collection": the collection when visible to the viewer (public, or owner/admin); else null. */
  collection: CollectionSummary | null;
};

/** F030: a short plain-text post. */
export type Post = {
  /** UUID v4 */
  id: string;
  author: UserRef;
  /** Plain text, 1–500 code points, 1–12 lines ("\n" separated). Never render as HTML. */
  body: string;
  /** null = the post has no attachment. */
  attachment: PostAttachment | null;
  /** RFC3339 millis Z */
  createdAt: string;
  /** The viewer is the author or an admin; false when anonymous. */
  canDelete: boolean;
  /** "/p/{id}" (in-app route) */
  path: string;
  /** F031. Older servers omit them: hide hearts and replies. Distinct users who hearted the post (>= 0). */
  hearts?: number;
  /** F031. The viewer hearted the post; false when anonymous. */
  myHeart?: boolean;
  /** F031. Replies on the post (0–200). */
  replyCount?: number;
  /** F031. Replies turned off by the author or an admin (only they can still reply). */
  locked?: boolean;
  /** F045. Older servers omit it. The author pinned this post to their profile (at most one per author). */
  pinned?: boolean;
  /** F038. Older servers omit it: no images. 0–4, in the order they were posted; the same for every viewer. */
  images?: PostImage[];
  /**
   * F046. Older servers omit it: no links. The users resolved when the post was written, in first-appearance order
   * (at most 5; [] when none).
   */
  mentions?: UserRef[];
  /**
   * F040. `GET /api/posts/{id}` only; absent = muting not supported here. The viewer muted this post's notifications
   * (false when not, and when anonymous).
   */
  notificationsMuted?: boolean;
  /**
   * F053. Older servers omit them: no Edit, no label. The time of the last edit that changed something (RFC3339
   * millis Z); null = never edited.
   */
  editedAt?: string | null;
  /** F053. Older servers omit them: no Edit, no label. The viewer is the author and the 24-hour window is open. */
  canEdit?: boolean;
  /** F055. The viewer saved this post. Older servers omit it: no Save entry. False when anonymous. */
  saved?: boolean;
};

/** F055: `PUT` / `DELETE /api/posts/{id}/save`. The caller's save of that post after the request. */
export type PostSaveResponse = { saved: boolean };

/** F055: one item of `GET /api/users/me/saved-posts`. */
export type SavedPost = {
  /** As the caller sees it (`saved: true`). */
  post: Post;
  /** When the caller saved it (RFC3339 millis Z). */
  savedAt: string;
};

/** F055: `GET /api/users/me/saved-posts` (cursor paging). */
export type SavedPostsPage = {
  /** Newest save first. */
  items: SavedPost[];
  /** Opaque; null when there are no more items. */
  nextCursor: string | null;
};

/** F038: one image of a post. */
export type PostImage = {
  /** UUID v4 */
  id: string;
  /** "/media/post-images/{id}.png" or ".jpg" (full size, longer side ≤ 2048). */
  imageUrl: string;
  /** "/media/post-images/{id}_t.jpg" (fits 960×960, never upscaled). */
  thumbUrl: string;
  /** Of the stored full image (after scaling and EXIF orientation). */
  width: number;
  height: number;
  /** "" = no description; plain text, one line, ≤ 400 code points. */
  alt: string;
};

/** F038: `POST /api/post-images` (201). A pending image until a post uses it. */
export type PostImageUpload = {
  /** UUID v4; pass it in `CreatePostRequest.images`. */
  id: string;
  imageUrl: string;
  thumbUrl: string;
  width: number;
  height: number;
  /** RFC3339 millis Z: upload time + 24 h; after it, the id can't be posted. */
  expiresAt: string;
};

/** F038: an image of `CreatePostRequest.images`. */
export type CreatePostImageRef = {
  /** A `PostImageUpload` id of the caller's, not yet posted, not expired. */
  id: string;
  /** null / absent = ""; plain text, one line, ≤ 400 code points. */
  alt?: string | null;
};

/** F031: one reply on a post (a flat thread, oldest first). */
export type PostReply = {
  /** UUID v4 */
  id: string;
  postId: string;
  author: UserRef;
  /** The author of the reply that was answered; null otherwise or if that user was deleted. */
  replyTo: UserRef | null;
  /** Plain text, the F030 body rules. Never render as HTML. */
  body: string;
  /** RFC3339 millis Z */
  createdAt: string;
  /** The reply's author wrote the post. */
  byPostAuthor: boolean;
  /** The viewer is the reply's author, the post's author or an admin; false when anonymous. */
  canDelete: boolean;
  /** "/p/{postId}?reply={id}" (in-app route) */
  path: string;
  /** F046. Older servers omit it: no links. As `Post.mentions`. */
  mentions?: UserRef[];
  /** F040. Older servers omit them: no heart. Distinct users who hearted the reply (>= 0). */
  hearts?: number;
  /** F040. The viewer hearted the reply; false when anonymous. */
  myHeart?: boolean;
  /** F053. Older servers omit them: no Edit, no label. As `Post.editedAt`. */
  editedAt?: string | null;
  /**
   * F053. Older servers omit them: no Edit, no label. The viewer is the reply's author, the 24-hour window is open,
   * and the post isn't locked (or the viewer is the post's author or an admin).
   */
  canEdit?: boolean;
};

/** F040: `PUT` / `DELETE /api/post-replies/{id}/heart`. The state and count after the request. */
export type PostReplyHeartResponse = { hearted: boolean; hearts: number };

/** F031: `POST /api/posts/{id}/replies`. */
export type CreatePostReplyRequest = {
  /** Required. */
  body: string;
  /** A reply of the same post; null or absent = answering the post. */
  replyToId?: string | null;
};

/** F031: `PUT` / `DELETE /api/posts/{id}/heart`. `hearts` is the count after the change. */
export type PostHeartResponse = { hearted: boolean; hearts: number };

/** F030: `POST /api/posts`. At most one of `gameId` / `collectionId` may be a string. */
export type CreatePostRequest = {
  /** Required. */
  body: string;
  gameId?: string | null;
  collectionId?: string | null;
  /** F038: 0–4; null, absent and [] mean none. With at least one image the body may be empty. */
  images?: CreatePostImageRef[] | null;
};

/** F053: an image of `EditPostRequest.images` (only images whose description changes). */
export type EditPostImageRef = {
  /** One of the post's images. */
  id: string;
  /** The new description; null and absent mean "" (F038 alt rules). */
  alt?: string | null;
};

/** F053: `PATCH /api/posts/{id}` (the author, for 24 hours after posting). */
export type EditPostRequest = {
  /** The whole new body (F030 body rules; may be "" when the post has images, F038). */
  body: string;
  /** Only the images whose alt changes; null, absent and [] mean none. At most 4. */
  images?: EditPostImageRef[] | null;
  /** The `editedAt` the editor was opened with; absent = null. A mismatch returns 409 `conflict`. */
  baseEditedAt?: string | null;
};

/** F053: `PATCH /api/post-replies/{id}` (the reply's author, for 24 hours after posting). */
export type EditPostReplyRequest = {
  /** The whole new body (F030 body rules; never empty). */
  body: string;
  /** As `EditPostRequest.baseEditedAt`. */
  baseEditedAt?: string | null;
};

// ---------- F033: Search ----------

/** F033: the `?type=` of `/search` (client-side only). */
export type SearchType = "games" | "people" | "collections" | "tags";

/** F033: the order of `GET /api/search/tags`. */
export type TagSort = "count" | "name";

/** F033: `GET /api/search?q=`, the result counts of the search tabs. */
export type SearchCounts = {
  /** The trimmed q as received (no @/# stripping, no case change). */
  q: string;
  /** 0-1000 each; 1000 means "1000 or more". */
  games: number;
  people: number;
  collections: number;
  tags: number;
};

/** F033: one item of `GET /api/search/people`. */
export type PersonResult = {
  user: UserRef;
  /** The first 160 code points of the bio as stored ("" when empty); plain text, may contain "\n". */
  bioExcerpt: string;
  /** >= 0: the user's published games. */
  games: number;
  /** Users following this user. */
  followers: number;
  /** The viewer follows this user; false when anonymous and for yourself. */
  isFollowing: boolean;
};

/** F033: `GET /api/search/people` and `/api/search/collections` (`q` required). */
export type SearchQuery = { q: string; page?: number; perPage?: number };

/** F033: `GET /api/search/tags` (`q` optional: empty = every tag). */
export type TagSearchQuery = { q?: string; sort?: TagSort; page?: number; perPage?: number };

// ---------- F043: Play history ----------

/** F043: one item of `GET /api/users/me/history` (private to the caller). */
export type PlayHistoryItem = {
  /** As `GET /api/games` returns it (published, or a draft the caller owns). */
  game: GameSummary;
  /** RFC3339 millis Z: the caller's most recent play of this game. */
  lastPlayedAt: string;
  /** `game.lastUpdatedAt` is set and later than `lastPlayedAt`. Clients read a missing or non-boolean value as false. */
  updatedSincePlayed: boolean;
};

// ---------- F042: Blocks ----------

/** F042: the caller's block of that user after `PUT`/`DELETE /api/users/{username}/block`. */
export type BlockResponse = { blocked: boolean };

/** F042: one item of `GET /api/users/me/blocks` (newest block first). */
export type BlockedUser = {
  user: UserRef;
  /** RFC3339 millis Z. */
  blockedAt: string;
};

/** F042: `GET /api/users/me/blocks/ids`: every user id the caller has blocked, newest first (at most 1000). */
export type BlockedIds = { ids: string[] };

// ---------- F046: @mentions ----------

/** F046: one item of `GET /api/mention-suggestions`. */
export type MentionSuggestion = {
  user: UserRef;
  /** The caller follows this user. */
  following: boolean;
};

/** F046: `GET /api/mention-suggestions?q=` (at most 8 items). */
export type MentionSuggestions = { items: MentionSuggestion[] };

// ---------- F054: #tags in posts ----------

/** F054: `GET /api/tags/{tag}/posts` (cursor paging; posts that use the tag). */
export type TagPostsPage = {
  /** As the caller sees them; newest post first. */
  items: Post[];
  /** Opaque; null when there are no more items. */
  nextCursor: string | null;
};

/** F054: `GET /api/tag-suggestions?q=` (at most 8 items; `count` = published games carrying the tag). */
export type TagSuggestions = { items: TagCount[] };

// ---------- F051: share a screenshot as a post ----------

/** F051: `POST /api/post-images/from-screenshot` body. */
export type ShareScreenshotRequest = {
  /** 1-100 characters; one of the caller's own screenshots. */
  screenshotId: string;
};

/** F051: 201 of `POST /api/post-images/from-screenshot`: a pending post image copied from a screenshot. */
export type ScreenshotPostImage = PostImageUpload & {
  /** The screenshot's caption when it passes the F038 alt rules, else "". Not stored: send it in `CreatePostImageRef.alt`. */
  alt: string;
  /** The screenshot's game when it is published now, else null. */
  gameId: string | null;
};

// ---------- F047: curated home picks ----------

/** F047: "pick" = chosen by an admin; "topRated" = filled from the sort=top order. */
export type HomeFeaturedSource = "pick" | "topRated";

/** F047: one item of the home Featured block. */
export type HomeFeaturedItem = {
  /** Always a published game. */
  game: GameSummary;
  source: HomeFeaturedSource;
};

/** F047: `GET /api/home/featured` (0-4 items: visible picks in place order, then top-rated games). */
export type HomeFeatured = { items: HomeFeaturedItem[] };

/** F047: one saved pick (admins only). */
export type HomePick = {
  /** Published or not. */
  game: GameSummary;
  /** 0-3, the place on the home page (0 = first). */
  position: number;
  /** False while the game is unpublished (hidden from the home page, kept). */
  visible: boolean;
  /** RFC3339 millis Z; kept when the list is reordered. */
  pickedAt: string;
  /** The admin who added it; null after that account is deleted. */
  pickedBy: UserRef | null;
};

/** F047: `GET`/`PUT /api/admin/home-picks` (0-4 items, in position order). */
export type AdminHomePicks = { items: HomePick[] };

/** F047: `PUT /api/admin/home-picks` body: 0-4 game ids in display order; `[]` clears every pick. */
export type HomePicksRequest = { gameIds: string[] };
