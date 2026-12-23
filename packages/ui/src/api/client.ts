import type {
  ApiErrorCode,
  AuthResponse,
  CloudSave,
  ControlBindings,
  ControlBindingsResponse,
  PutControlsResponse,
  Collection,
  CollectionItemResponse,
  CollectionRemoveResponse,
  CollectionSummary,
  CreateCollectionRequest,
  GameCollectionsPage,
  MyCollection,
  PutCollectionGameRequest,
  UpdateCollectionRequest,
  Comment,
  CommentContext,
  CommentListPage,
  CommentListQuery,
  CommentSettings,
  EditCommentRequest,
  PostSaveResponse,
  SavedPostsPage,
  CreateGameInput,
  CreateReportRequest,
  CreatorStats,
  FavoriteResponse,
  FeedPage,
  FeedQuery,
  FollowResponse,
  SuggestedCreator,
  Creator,
  CreatorQuery,
  CreatorSpotlight,
  FeaturedGamesRequest,
  FeaturedGamesResponse,
  ListCollectionsQuery,
  UserRef,
  Game,
  GameAchievement,
  GameStats,
  GameVersion,
  HeartResponse,
  ListReportsQuery,
  PutSaveResponse,
  Report,
  ReportAction,
  UnlockAchievementResponse,
  UserAchievement,
  GameSummary,
  HealthResponse,
  ListGamesQuery,
  LoginRequest,
  Page,
  RelatedGame,
  PageQuery,
  PlayHistoryItem,
  BlockResponse,
  BlockedIds,
  BlockedUser,
  MentionSuggestions,
  ThreadState,
  PlayResponse,
  PreviewTokenResponse,
  NetTicketResponse,
  RatingResponse,
  RegisterRequest,
  Score,
  ScoreSubmitResult,
  ScreenshotPage,
  UserScreenshot,
  Screenshot,
  Leaderboard,
  LeaderboardPeriod,
  LeaderboardQuery,
  TagCount,
  TagPostsPage,
  TagSuggestions,
  ShareScreenshotRequest,
  ScreenshotPostImage,
  HomeFeatured,
  AdminHomePicks,
  HomePicksRequest,
  UpdateGameRequest,
  UpdateMeRequest,
  UploadProgress,
  User,
  UserProfileResponse,
  MarkReadRequest,
  MarkReadResponse,
  NotificationListQuery,
  NotificationPage,
  NotificationSettings,
  UnreadCount,
  MuteState,
  NotificationMuteList,
  CreatePostRequest,
  Post,
  PostImageUpload,
  PostReply,
  CreatePostReplyRequest,
  EditPostRequest,
  EditPostReplyRequest,
  PostHeartResponse,
  PostReplyHeartResponse,
  FollowListUser,
  SearchCounts,
  PersonResult,
  SearchQuery,
  TagSearchQuery,
  TagFollowResponse,
  FollowedTagsResponse,
} from "./types";

const STATUS_CODES: Record<number, ApiErrorCode> = {
  400: "bad_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  409: "conflict",
  413: "payload_too_large",
  422: "validation",
  429: "rate_limited",
  500: "internal",
  503: "unavailable",
};

/** Parses a Retry-After header (delta-seconds or HTTP date) into whole seconds (>= 1), or undefined. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  if (value == null) return undefined;
  const v = value.trim();
  if (!v) return undefined;
  if (/^\d+(\.\d+)?$/.test(v)) return Math.max(1, Math.ceil(Number(v)));
  const t = Date.parse(v);
  if (Number.isNaN(t)) return undefined;
  return Math.max(1, Math.ceil((t - now) / 1000));
}

/** Human message for a 429 response. */
export function rateLimitMessage(retryAfter: number | undefined): string {
  return retryAfter ? `Slow down, try again in ${retryAfter}s.` : "Slow down, try again in a moment.";
}

/** Error thrown by every ApiClient method on a non-2xx response or a network failure. */
export class ApiError extends Error {
  readonly code: ApiErrorCode | (string & {});
  /** HTTP status; 0 for network errors. */
  readonly status: number;
  /** Seconds to wait before retrying (429 and 503 responses with a Retry-After header). */
  readonly retryAfter?: number;

  constructor(code: ApiErrorCode | (string & {}), message: string, status: number, retryAfter?: number) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    if (retryAfter !== undefined) this.retryAfter = retryAfter;
  }

  /** `retryAfterHeader` is the raw Retry-After header value, if any. */
  static fromResponse(status: number, body: unknown, statusText = "", retryAfterHeader?: string | null): ApiError {
    const err = (body as { error?: { code?: unknown; message?: unknown } } | null)?.error;
    const code =
      err && typeof err.code === "string" ? err.code : STATUS_CODES[status] ?? (status >= 500 ? "internal" : "unknown");
    if (status === 429 && code === "slow_mode") {
      // F020: keep the code and the server's message ("Slow mode is on: you can post again in N seconds").
      const retryAfter = parseRetryAfter(retryAfterHeader);
      const msg =
        err && typeof err.message === "string" && err.message
          ? err.message
          : retryAfter
            ? `Slow mode is on: you can post again in ${retryAfter} seconds`
            : "Slow mode is on: you can post again in a moment";
      return new ApiError("slow_mode", msg, status, retryAfter);
    }
    if (status === 429 || code === "rate_limited") {
      const retryAfter = parseRetryAfter(retryAfterHeader);
      return new ApiError("rate_limited", rateLimitMessage(retryAfter), status, retryAfter);
    }
    const message =
      err && typeof err.message === "string" && err.message
        ? err.message
        : statusText || `Request failed with status ${status}`;
    // A 503 `unavailable` with Retry-After (a busy gate or slot) is transient: keep the wait so callers can retry.
    return new ApiError(code, message, status, status === 503 ? parseRetryAfter(retryAfterHeader) : undefined);
  }
}

export function isApiError(e: unknown): e is ApiError {
  return e instanceof ApiError;
}

export type ApiClientOptions = {
  /** API origin, e.g. "http://localhost:8080". Empty string = same origin. */
  baseUrl: string;
  token?: string | null;
  /** Custom fetch implementation (defaults to the global fetch at call time). */
  fetch?: typeof fetch;
};

type Query = Record<string, string | number | boolean | null | undefined>;

/** Builds "?a=1&b=2", skipping undefined/null/"" values. Returns "" if nothing to add. */
export function buildQuery(q: Query | undefined): string {
  if (!q) return "";
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === "") continue;
    params.append(k, String(v));
  }
  const s = params.toString();
  return s ? `?${s}` : "";
}

/** Resolves a server-relative URL ("/media/x.png") against an API base URL. Absolute URLs pass through. */
export function resolveApiUrl(baseUrl: string, path: string): string;
export function resolveApiUrl(baseUrl: string, path: string | null | undefined): string | null;
export function resolveApiUrl(baseUrl: string, path: string | null | undefined): string | null {
  if (path == null || path === "") return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//")) return path;
  const base = baseUrl.replace(/\/+$/, "");
  return base + (path.startsWith("/") ? path : `/${path}`);
}

/**
 * F060: the WebSocket URL for an API `path`. An absolute http(s) base maps to ws(s); an empty or relative base is
 * resolved against `origin` (defaults to `window.location`), whose http(s) scheme maps the same way.
 */
export function toWebSocketUrl(baseUrl: string, path: string, origin?: string): string {
  let base = (baseUrl ?? "").trim().replace(/\/+$/, "");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(base)) {
    const o = origin ?? (typeof window !== "undefined" && window.location ? window.location.origin : "");
    const root = o.replace(/\/+$/, "");
    base = base.startsWith("//") ? `${root.split("//")[0]}${base}` : `${root}${base && !base.startsWith("/") ? "/" : ""}${base}`;
  }
  const full = base + (path.startsWith("/") ? path : `/${path}`);
  return full.replace(/^https:/i, "wss:").replace(/^http:/i, "ws:");
}

type RequestOptions = {
  method?: string;
  query?: Query;
  json?: unknown;
  signal?: AbortSignal;
  /** Use `fetch` keepalive when the body fits the browser's keepalive quota (see KEEPALIVE_MAX_BODY_BYTES). */
  keepalive?: boolean;
};

/**
 * Largest request body sent with `keepalive: true`. Browsers cap the bodies of all in-flight keepalive
 * requests at 64 KiB; we leave a little room for other keepalive traffic and fall back to a normal fetch above it.
 */
export const KEEPALIVE_MAX_BODY_BYTES = 60 * 1024;

/** Typed client for the WebGameApp REST API (docs/API.md). */
export class ApiClient {
  baseUrl: string;
  token: string | null;
  private readonly fetchImpl?: typeof fetch;

  constructor(opts: ApiClientOptions) {
    this.baseUrl = (opts.baseUrl ?? "").replace(/\/+$/, "");
    this.token = opts.token ?? null;
    this.fetchImpl = opts.fetch;
  }

  setToken(token: string | null): void {
    this.token = token;
  }

  /** Resolve a server-relative URL (thumbnailUrl, avatarUrl, playUrl, ...) against baseUrl. */
  url(path: string): string;
  url(path: string | null | undefined): string | null;
  url(path: string | null | undefined): string | null {
    return resolveApiUrl(this.baseUrl, path);
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    const h: Record<string, string> = { Accept: "application/json", ...extra };
    if (this.token) h.Authorization = `Bearer ${this.token}`;
    return h;
  }

  /** Low-level JSON request. Returns undefined for 204. */
  async request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    const f = this.fetchImpl ?? globalThis.fetch;
    const init: RequestInit = {
      method: opts.method ?? "GET",
      headers: this.headers(opts.json !== undefined ? { "Content-Type": "application/json" } : undefined),
      signal: opts.signal,
    };
    if (opts.json !== undefined) init.body = JSON.stringify(opts.json);
    if (opts.keepalive) {
      const size = typeof init.body === "string" ? new TextEncoder().encode(init.body).length : 0;
      if (size <= KEEPALIVE_MAX_BODY_BYTES) init.keepalive = true;
    }
    let res: Response;
    try {
      res = await f(this.baseUrl + path + buildQuery(opts.query), init);
    } catch (e) {
      if ((e as Error)?.name === "AbortError") throw e;
      throw new ApiError("network", "Could not reach the server. Check your connection.", 0);
    }
    const text = res.status === 204 ? "" : await res.text();
    let body: unknown = undefined;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        if (res.ok) throw new ApiError("unknown", "The server sent an invalid response.", res.status);
      }
    }
    if (!res.ok) throw ApiError.fromResponse(res.status, body, res.statusText, res.headers?.get?.("Retry-After"));
    return body as T;
  }

  /** Multipart upload via XMLHttpRequest (for upload progress). */
  upload<T>(method: "POST" | "PUT", path: string, form: FormData, onProgress?: UploadProgress): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open(method, this.baseUrl + path);
      const headers = this.headers();
      for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
      if (onProgress) {
        xhr.upload.onprogress = (e) => {
          const total = e.lengthComputable ? e.total : 0;
          onProgress({ loaded: e.loaded, total, fraction: total ? e.loaded / total : 0 });
        };
      }
      xhr.onerror = () => reject(new ApiError("network", "Upload failed: could not reach the server.", 0));
      xhr.onabort = () => reject(new ApiError("network", "Upload aborted.", 0));
      xhr.onload = () => {
        let body: unknown = undefined;
        if (xhr.responseText) {
          try {
            body = JSON.parse(xhr.responseText);
          } catch {
            /* ignore */
          }
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          onProgress?.({ loaded: 1, total: 1, fraction: 1 });
          resolve(body as T);
        } else {
          let retryAfter: string | null = null;
          try {
            retryAfter = xhr.getResponseHeader("Retry-After");
          } catch {
            /* header not exposed */
          }
          reject(ApiError.fromResponse(xhr.status, body, xhr.statusText, retryAfter));
        }
      };
      xhr.send(form);
    });
  }

  // ---------- Auth ----------
  register(body: RegisterRequest): Promise<AuthResponse> {
    return this.request("/api/auth/register", { method: "POST", json: body });
  }
  login(body: LoginRequest): Promise<AuthResponse> {
    return this.request("/api/auth/login", { method: "POST", json: body });
  }
  me(): Promise<User> {
    return this.request("/api/auth/me");
  }

  // ---------- Users ----------
  /** `query` pages the profile's `games` list (server default 24 per page). */
  getUser(username: string, query: PageQuery = {}): Promise<UserProfileResponse> {
    return this.request(`/api/users/${encodeURIComponent(username)}`, { query: { page: query.page, perPage: query.perPage } });
  }
  updateMe(body: UpdateMeRequest): Promise<User> {
    return this.request("/api/users/me", { method: "PATCH", json: body });
  }
  uploadAvatar(avatar: Blob, onProgress?: UploadProgress): Promise<User> {
    const form = new FormData();
    form.append("avatar", avatar, fileName(avatar, "avatar"));
    return this.upload("PUT", "/api/users/me/avatar", form, onProgress);
  }
  /** F028: PUT /api/users/me/banner (multipart field `banner`, PNG/JPEG/WebP ≤ 2 MB; cropped to 3:1 server-side). */
  uploadBanner(banner: Blob, onProgress?: UploadProgress): Promise<User> {
    const form = new FormData();
    form.append("banner", banner, fileName(banner, "banner"));
    return this.upload("PUT", "/api/users/me/banner", form, onProgress);
  }
  /** F028: DELETE /api/users/me/banner (idempotent). */
  deleteBanner(): Promise<User> {
    return this.request("/api/users/me/banner", { method: "DELETE" });
  }

  // ---------- Games ----------
  listGames(query: ListGamesQuery = {}, signal?: AbortSignal): Promise<Page<GameSummary>> {
    return this.request("/api/games", { query, signal });
  }
  /** F003: "More like this" for a game (`limit` 1–24 server-side, default 8). */
  getRelatedGames(id: string, query: { limit?: number } = {}, signal?: AbortSignal): Promise<RelatedGame[]> {
    return this.request(`/api/games/${encodeURIComponent(id)}/related`, { query: { limit: query.limit }, signal });
  }
  getGame(id: string): Promise<Game> {
    return this.request(`/api/games/${encodeURIComponent(id)}`);
  }
  createGame(input: CreateGameInput, onProgress?: UploadProgress): Promise<Game> {
    const form = new FormData();
    form.append("title", input.title);
    form.append("description", input.description ?? "");
    form.append("tags", (input.tags ?? []).join(","));
    form.append("published", input.published === false ? "false" : "true");
    form.append("bundle", input.bundle, fileName(input.bundle, "bundle.zip"));
    if (input.thumbnail) form.append("thumbnail", input.thumbnail, fileName(input.thumbnail, "thumbnail"));
    if (input.notes && input.notes.trim()) form.append("notes", input.notes);
    return this.upload("POST", "/api/games", form, onProgress);
  }
  updateGame(id: string, body: UpdateGameRequest): Promise<Game> {
    return this.request(`/api/games/${encodeURIComponent(id)}`, { method: "PATCH", json: body });
  }
  /**
   * F004: `opts.notes` (sent when non-empty after trim) and `opts.expectedVersion` (the version the page was
   * based on; a mismatch returns 409 `conflict`).
   */
  replaceBundle(
    id: string,
    bundle: Blob,
    onProgress?: UploadProgress,
    opts: { notes?: string; expectedVersion?: number } = {},
  ): Promise<Game> {
    const form = new FormData();
    form.append("bundle", bundle, fileName(bundle, "bundle.zip"));
    if (opts.notes && opts.notes.trim()) form.append("notes", opts.notes);
    if (opts.expectedVersion !== undefined && opts.expectedVersion !== null) {
      form.append("expectedVersion", String(Math.trunc(opts.expectedVersion)));
    }
    return this.upload("PUT", `/api/games/${encodeURIComponent(id)}/bundle`, form, onProgress);
  }
  /**
   * F013 (owner only): the current version's files as a .zip. `version` comes from `X-Game-Version` (falling
   * back to `getGame` when a proxy strips it), `filename` from `Content-Disposition` (else `game-v{version}.zip`).
   * Servers without F013 (405, or a 404 without an error body) reject with code `unsupported`.
   */
  async downloadBundle(id: string, signal?: AbortSignal): Promise<{ blob: Blob; version: number; filename: string }> {
    const f = this.fetchImpl ?? globalThis.fetch;
    let res: Response;
    try {
      res = await f(`${this.baseUrl}/api/games/${encodeURIComponent(id)}/bundle`, {
        method: "GET",
        headers: this.headers({ Accept: "application/zip, application/json" }),
        signal,
      });
    } catch (e) {
      if ((e as Error)?.name === "AbortError") throw e;
      throw new ApiError("network", "Could not reach the server. Check your connection.", 0);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      let body: unknown = undefined;
      if (text) {
        try {
          body = JSON.parse(text);
        } catch {
          /* not JSON */
        }
      }
      const hasError = !!(body as { error?: unknown } | undefined)?.error;
      if (res.status === 405 || (res.status === 404 && !hasError))
        throw new ApiError("unsupported", "This server doesn't support opening games in the Studio.", res.status);
      throw ApiError.fromResponse(res.status, body, res.statusText, res.headers?.get?.("Retry-After"));
    }
    const blob = await res.blob();
    const rawVersion = (res.headers?.get?.("X-Game-Version") ?? "").trim();
    let version = /^\d+$/.test(rawVersion) ? Number(rawVersion) : 0;
    if (!Number.isSafeInteger(version) || version < 1) version = (await this.getGame(id)).version;
    const filename = parseContentDispositionFilename(res.headers?.get?.("Content-Disposition")) ?? `game-v${version}.zip`;
    return { blob, version, filename };
  }
  replaceThumbnail(id: string, thumbnail: Blob, onProgress?: UploadProgress): Promise<Game> {
    const form = new FormData();
    form.append("thumbnail", thumbnail, fileName(thumbnail, "thumbnail"));
    return this.upload("PUT", `/api/games/${encodeURIComponent(id)}/thumbnail`, form, onProgress);
  }
  deleteGame(id: string): Promise<void> {
    return this.request(`/api/games/${encodeURIComponent(id)}`, { method: "DELETE" });
  }
  recordPlay(id: string): Promise<PlayResponse> {
    return this.request(`/api/games/${encodeURIComponent(id)}/play`, { method: "POST" });
  }
  /** Owner-only: mint a short-lived preview token for an unpublished game. Never put the session token in an iframe URL. */
  createPreviewToken(id: string): Promise<PreviewTokenResponse> {
    return this.request(`/api/games/${encodeURIComponent(id)}/preview-token`, { method: "POST" });
  }
  /** F060: a single-use, 30 s ticket for the game's relay socket (auth). 404 not visible, 409 no multiplayer, 429. */
  createNetTicket(id: string): Promise<NetTicketResponse> {
    return this.request(`/api/games/${encodeURIComponent(id)}/net/ticket`, { method: "POST" });
  }
  /** F060: `ws(s)://…/api/games/{id}/net?ticket=…` for the relay socket, derived from baseUrl (see `toWebSocketUrl`). */
  netSocketUrl(id: string, ticket: string): string {
    return toWebSocketUrl(this.baseUrl, `/api/games/${encodeURIComponent(id)}/net${buildQuery({ ticket })}`);
  }
  rateGame(id: string, score: number): Promise<RatingResponse> {
    return this.request(`/api/games/${encodeURIComponent(id)}/rating`, { method: "PUT", json: { score } });
  }
  clearRating(id: string): Promise<RatingResponse> {
    return this.request(`/api/games/${encodeURIComponent(id)}/rating`, { method: "DELETE" });
  }
  /**
   * F006: top-level comments (newest first) with up to 3 replies each. `total` counts threads, `totalAll`
   * everything. Older servers omit the F006 fields; read the result through `normalizeCommentListPage`.
   */
  listComments(id: string, query: CommentListQuery = {}): Promise<CommentListPage> {
    // F017: `sort` only when given (buildQuery skips undefined).
    return this.request(`/api/games/${encodeURIComponent(id)}/comments`, { query });
  }
  /** F006: `parentId` (a top-level comment or a reply on the same game) posts a reply; omitted when not given. */
  postComment(id: string, body: string, parentId?: string | null): Promise<Comment> {
    const json = parentId ? { body, parentId } : { body };
    return this.request(`/api/games/${encodeURIComponent(id)}/comments`, { method: "POST", json });
  }
  /** F006: a comment (top-level or reply) with its thread, for permalinks. */
  getComment(commentId: string, signal?: AbortSignal): Promise<CommentContext> {
    return this.request(`/api/comments/${encodeURIComponent(commentId)}`, { signal });
  }
  /** F006: a thread's replies, oldest first; server default 50 per page (1–100). `total` = the thread's reply count. */
  listReplies(commentId: string, query: PageQuery = {}, signal?: AbortSignal): Promise<Page<Comment>> {
    return this.request(`/api/comments/${encodeURIComponent(commentId)}/replies`, {
      query: { page: query.page, perPage: query.perPage },
      signal,
    });
  }
  /** F006: heart a comment (idempotent). */
  heartComment(commentId: string): Promise<HeartResponse> {
    return this.request(`/api/comments/${encodeURIComponent(commentId)}/heart`, { method: "PUT" });
  }
  /** F006: remove the viewer's heart (idempotent). */
  unheartComment(commentId: string): Promise<HeartResponse> {
    return this.request(`/api/comments/${encodeURIComponent(commentId)}/heart`, { method: "DELETE" });
  }
  /** F006 convenience: PUT or DELETE depending on `heart`. */
  setCommentHeart(commentId: string, heart: boolean): Promise<HeartResponse> {
    return heart ? this.heartComment(commentId) : this.unheartComment(commentId);
  }
  deleteComment(commentId: string): Promise<void> {
    return this.request(`/api/comments/${encodeURIComponent(commentId)}`, { method: "DELETE" });
  }
  /**
   * F057: the author edits their comment or comment reply for 24 hours after posting. 200 `Comment` as the author sees
   * it; 409 `conflict` when `baseEditedAt` is stale; 422 window, mode `off`, locked thread or body rules; 429.
   */
  editComment(commentId: string, req: EditCommentRequest): Promise<Comment> {
    return this.request(`/api/comments/${encodeURIComponent(commentId)}`, { method: "PATCH", json: req });
  }
  /** F017 (game owner or admin): pin a top-level comment; replaces the game's previous pin (`unpinnedId`). Idempotent. */
  pinComment(commentId: string): Promise<ThreadState> {
    return this.request(`/api/comments/${encodeURIComponent(commentId)}/pin`, { method: "PUT" });
  }
  /** F017 (game owner or admin): unpin a comment. Idempotent. */
  unpinComment(commentId: string): Promise<ThreadState> {
    return this.request(`/api/comments/${encodeURIComponent(commentId)}/pin`, { method: "DELETE" });
  }
  /** F017 (game owner or admin): lock a thread against new replies (except by the owner and admins). Idempotent. */
  lockComment(commentId: string): Promise<ThreadState> {
    return this.request(`/api/comments/${encodeURIComponent(commentId)}/lock`, { method: "PUT" });
  }
  /** F017 (game owner or admin): unlock a thread. Idempotent. */
  unlockComment(commentId: string): Promise<ThreadState> {
    return this.request(`/api/comments/${encodeURIComponent(commentId)}/lock`, { method: "DELETE" });
  }
  /** F020 (game owner or admin): who can comment and slow mode. Both fields are required; returns the stored values. */
  updateCommentSettings(gameId: string, settings: CommentSettings): Promise<CommentSettings> {
    return this.request(`/api/games/${encodeURIComponent(gameId)}/comment-settings`, {
      method: "PUT",
      json: { mode: settings.mode, slowModeSecs: settings.slowModeSecs },
    });
  }
  listScores(id: string, limit?: number, period?: LeaderboardPeriod): Promise<Score[]> {
    return this.request(`/api/games/${encodeURIComponent(id)}/scores`, { query: { limit, period } });
  }
  /** F001: per-period leaderboard with the viewer's own row and a player count. */
  getLeaderboard(id: string, query: LeaderboardQuery = {}, signal?: AbortSignal): Promise<Leaderboard> {
    return this.request(`/api/games/${encodeURIComponent(id)}/leaderboard`, {
      query: { period: query.period, limit: query.limit },
      signal,
    });
  }
  /** F001: returns a ScoreSubmitResult (a superset of Score). */
  submitScore(id: string, score: number): Promise<ScoreSubmitResult> {
    return this.request(`/api/games/${encodeURIComponent(id)}/scores`, { method: "POST", json: { score } });
  }
  listTags(): Promise<TagCount[]> {
    return this.request("/api/tags");
  }

  // ---------- F033: Search ----------
  /** F033: result counts of the search tabs (`q` required; each count capped at 1000). */
  getSearchCounts(q: string, signal?: AbortSignal): Promise<SearchCounts> {
    return this.request("/api/search", { query: { q }, signal });
  }
  /** F033: people whose username or display name contains `q`. Sends only present keys, in the order q, page, perPage. */
  searchPeople(query: SearchQuery, signal?: AbortSignal): Promise<Page<PersonResult>> {
    return this.request("/api/search/people", { query: { q: query.q, page: query.page, perPage: query.perPage }, signal });
  }
  /** F033: public collections (with a published game) whose title or description contains `q`. Keys in the order q, page, perPage. */
  searchCollections(query: SearchQuery, signal?: AbortSignal): Promise<Page<CollectionSummary>> {
    return this.request("/api/search/collections", { query: { q: query.q, page: query.page, perPage: query.perPage }, signal });
  }
  /** F033: the tags index (no `q`) or the tags containing `q`. Keys in the order q, sort, page, perPage. */
  searchTags(query: TagSearchQuery = {}, signal?: AbortSignal): Promise<Page<TagCount>> {
    return this.request("/api/search/tags", { query: { q: query.q, sort: query.sort, page: query.page, perPage: query.perPage }, signal });
  }
  health(): Promise<HealthResponse> {
    return this.request("/api/health");
  }

  // ---------- v2: Favorites ----------
  favoriteGame(id: string): Promise<FavoriteResponse> {
    return this.request(`/api/games/${encodeURIComponent(id)}/favorite`, { method: "PUT" });
  }
  unfavoriteGame(id: string): Promise<FavoriteResponse> {
    return this.request(`/api/games/${encodeURIComponent(id)}/favorite`, { method: "DELETE" });
  }
  /** Convenience: PUT or DELETE depending on `favorite`. */
  setFavorite(id: string, favorite: boolean): Promise<FavoriteResponse> {
    return favorite ? this.favoriteGame(id) : this.unfavoriteGame(id);
  }
  listMyFavorites(query: PageQuery = {}): Promise<Page<GameSummary>> {
    return this.request("/api/users/me/favorites", { query });
  }

  // ---------- v2: Achievements ----------
  listGameAchievements(id: string): Promise<GameAchievement[]> {
    return this.request(`/api/games/${encodeURIComponent(id)}/achievements`);
  }
  unlockAchievement(id: string, achievementId: string): Promise<UnlockAchievementResponse> {
    return this.request(`/api/games/${encodeURIComponent(id)}/achievements/${encodeURIComponent(achievementId)}`, { method: "POST" });
  }
  listUserAchievements(username: string, limit?: number): Promise<UserAchievement[]> {
    return this.request(`/api/users/${encodeURIComponent(username)}/achievements`, { query: { limit } });
  }

  // ---------- v2: Cloud saves ----------
  getSave(id: string, signal?: AbortSignal): Promise<CloudSave> {
    return this.request(`/api/games/${encodeURIComponent(id)}/save`, { signal });
  }
  /**
   * `opts.keepalive`: send with `fetch(…, { keepalive: true })` so the request survives the page being closed
   * (use it for the pagehide / unmount flush). Bodies over {@link KEEPALIVE_MAX_BODY_BYTES} can't use keepalive
   * (browser quota) and go out as a normal request instead.
   */
  putSave(id: string, data: Record<string, unknown>, opts: { keepalive?: boolean } = {}): Promise<PutSaveResponse> {
    return this.request(`/api/games/${encodeURIComponent(id)}/save`, { method: "PUT", json: { data }, keepalive: opts.keepalive });
  }
  deleteSave(id: string): Promise<void> {
    return this.request(`/api/games/${encodeURIComponent(id)}/save`, { method: "DELETE" });
  }

  // ---------- F016: synced control bindings ----------
  /** The caller's bindings for a game: `{ bindings: null, updatedAt: null }` when none were ever stored. */
  getControls(id: string, signal?: AbortSignal): Promise<ControlBindingsResponse> {
    return this.request(`/api/games/${encodeURIComponent(id)}/controls`, { signal });
  }
  /**
   * Stores the caller's bindings for a game; returns the normalised copy. `opts.keepalive` as for
   * {@link ApiClient.putSave} (use it for the unmount / pagehide flush).
   */
  putControls(id: string, bindings: ControlBindings, opts: { keepalive?: boolean } = {}): Promise<PutControlsResponse> {
    return this.request(`/api/games/${encodeURIComponent(id)}/controls`, { method: "PUT", json: { bindings }, keepalive: opts.keepalive });
  }

  // ---------- v2: Analytics ----------
  getMyStats(): Promise<CreatorStats> {
    return this.request("/api/users/me/stats");
  }
  getGameStats(id: string): Promise<GameStats> {
    return this.request(`/api/games/${encodeURIComponent(id)}/stats`);
  }

  // ---------- v2: Moderation ----------
  createReport(body: CreateReportRequest): Promise<Report> {
    return this.request("/api/reports", { method: "POST", json: body });
  }
  listReports(query: ListReportsQuery = {}): Promise<Page<Report>> {
    return this.request("/api/admin/reports", { query });
  }
  resolveReport(reportId: string, action: ReportAction): Promise<Report> {
    return this.request(`/api/admin/reports/${encodeURIComponent(reportId)}/resolve`, { method: "POST", json: { action } });
  }

  // ---------- F002: Follows & feed ----------
  followUser(username: string): Promise<FollowResponse> {
    return this.request(`/api/users/${encodeURIComponent(username)}/follow`, { method: "PUT" });
  }
  unfollowUser(username: string): Promise<FollowResponse> {
    return this.request(`/api/users/${encodeURIComponent(username)}/follow`, { method: "DELETE" });
  }
  /** Convenience: PUT or DELETE depending on `follow`. */
  setFollowing(username: string, follow: boolean): Promise<FollowResponse> {
    return follow ? this.followUser(username) : this.unfollowUser(username);
  }
  /** F040: items carry `isFollowing` for the viewer (older servers omit it). */
  listFollowers(username: string, query: PageQuery = {}): Promise<Page<FollowListUser>> {
    return this.request(`/api/users/${encodeURIComponent(username)}/followers`, { query: { page: query.page, perPage: query.perPage } });
  }
  listFollowing(username: string, query: PageQuery = {}): Promise<Page<FollowListUser>> {
    return this.request(`/api/users/${encodeURIComponent(username)}/following`, { query: { page: query.page, perPage: query.perPage } });
  }
  /** F035: the Explore creators directory (public). Sends only present keys, in the order sort, page, perPage. */
  listCreators(query: CreatorQuery = {}, signal?: AbortSignal): Promise<Page<Creator>> {
    return this.request("/api/creators", { query: { sort: query.sort, page: query.page, perPage: query.perPage }, signal });
  }
  /** F032: today's creator spotlight (public; one creator per UTC day, up to 3 of their games). */
  getCreatorSpotlight(signal?: AbortSignal): Promise<CreatorSpotlight> {
    return this.request("/api/creators/spotlight", { signal });
  }
  /** F029: replaces the signed-in user's featured games (0-4 ids, in display order; `[]` clears). */
  setFeaturedGames(gameIds: string[]): Promise<FeaturedGamesResponse> {
    const body: FeaturedGamesRequest = { gameIds };
    return this.request("/api/users/me/featured", { method: "PUT", json: body });
  }
  /** Newest first. `kinds` is sent comma-separated and omitted when empty. */
  getFeed(query: FeedQuery = {}, signal?: AbortSignal): Promise<FeedPage> {
    const kinds = query.kinds && query.kinds.length > 0 ? query.kinds.join(",") : undefined;
    return this.request("/api/feed", { query: { cursor: query.cursor, limit: query.limit, kinds }, signal });
  }
  getFeedSuggestions(): Promise<SuggestedCreator[]> {
    return this.request("/api/feed/suggestions");
  }

  // ---------- F004: Version history ----------
  /** Highest version first; server default 20 per page (max 100). */
  listGameVersions(id: string, query: PageQuery = {}): Promise<Page<GameVersion>> {
    return this.request(`/api/games/${encodeURIComponent(id)}/versions`, { query: { page: query.page, perPage: query.perPage } });
  }
  /** Owner-only: fix a version's release notes. */
  updateVersionNotes(id: string, version: number, notes: string): Promise<GameVersion> {
    return this.request(`/api/games/${encodeURIComponent(id)}/versions/${encodeURIComponent(String(version))}`, {
      method: "PATCH",
      json: { notes },
    });
  }

  // ---------- F005: Screenshots ----------
  /** Newest first; `perPage` 1–50 server-side (default 12). */
  listScreenshots(gameId: string, query: PageQuery = {}, signal?: AbortSignal): Promise<ScreenshotPage> {
    return this.request(`/api/games/${encodeURIComponent(gameId)}/screenshots`, { query: { page: query.page, perPage: query.perPage }, signal });
  }
  /** F015: a user's screenshots across games (published or owned by the viewer), newest first. perPage: default 12, 1–50. */
  listUserScreenshots(username: string, query: PageQuery = {}, signal?: AbortSignal): Promise<Page<UserScreenshot>> {
    return this.request(`/api/users/${encodeURIComponent(username)}/screenshots`, { query: { page: query.page, perPage: query.perPage }, signal });
  }
  /**
   * Multipart `image` (png/jpg/webp ≤ 2MB) + `caption` (sent when non-empty after trim). Only ever pass an image
   * the UI re-encoded itself (see `launderImage`), never a Blob that came from a game.
   */
  postScreenshot(gameId: string, image: Blob, caption = "", onProgress?: UploadProgress): Promise<Screenshot> {
    const form = new FormData();
    const ext = image.type === "image/jpeg" ? "jpg" : image.type === "image/webp" ? "webp" : "png";
    form.append("image", image, `screenshot.${ext}`);
    if (caption.trim()) form.append("caption", caption.trim());
    return this.upload("POST", `/api/games/${encodeURIComponent(gameId)}/screenshots`, form, onProgress);
  }
  deleteScreenshot(id: string): Promise<void> {
    return this.request(`/api/screenshots/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  // ---------- F007: Notifications ----------
  /** Newest first (updatedAt desc). `unread: true` lists unread only (the param is omitted otherwise). */
  listNotifications(query: NotificationListQuery = {}, signal?: AbortSignal): Promise<NotificationPage> {
    return this.request("/api/notifications", {
      query: { cursor: query.cursor, limit: query.limit, unread: query.unread ? true : undefined },
      signal,
    });
  }
  /** The poll: unread count (capped at 100), newest unread `updatedAt`, suggested poll delay. */
  unreadNotificationCount(signal?: AbortSignal): Promise<UnreadCount> {
    return this.request("/api/notifications/unread-count", { signal });
  }
  /** Marks the caller's unread notifications with `updatedAt <= upTo` (only `ids`, when given) as read. */
  markNotificationsRead(body: MarkReadRequest): Promise<MarkReadResponse> {
    const json: MarkReadRequest = body.ids !== undefined ? { ids: body.ids, upTo: body.upTo } : { upTo: body.upTo };
    return this.request("/api/notifications/read", { method: "POST", json });
  }
  getNotificationSettings(): Promise<NotificationSettings> {
    return this.request("/api/notifications/settings");
  }
  /** Send only the changed fields; returns the settings after the change. */
  updateNotificationSettings(partial: Partial<NotificationSettings>): Promise<NotificationSettings> {
    return this.request("/api/notifications/settings", { method: "PUT", json: partial });
  }

  // ---------- F018: Notification mutes ----------
  /** The caller's mutes (createdAt desc). 404 on servers without F018. */
  listNotificationMutes(): Promise<NotificationMuteList> {
    return this.request("/api/notifications/mutes");
  }
  /** Idempotent. Marks the caller's unread notifications about the game read; returns the new unread count. */
  muteGame(gameId: string): Promise<MuteState> {
    return this.request(`/api/notifications/mutes/games/${encodeURIComponent(gameId)}`, { method: "PUT" });
  }
  /** Idempotent; never 404s. */
  unmuteGame(gameId: string): Promise<MuteState> {
    return this.request(`/api/notifications/mutes/games/${encodeURIComponent(gameId)}`, { method: "DELETE" });
  }
  /** `commentId` must be a top-level comment (a reply → 422). Idempotent. */
  muteThread(commentId: string): Promise<MuteState> {
    return this.request(`/api/notifications/mutes/threads/${encodeURIComponent(commentId)}`, { method: "PUT" });
  }
  /** Idempotent; never 404s. */
  unmuteThread(commentId: string): Promise<MuteState> {
    return this.request(`/api/notifications/mutes/threads/${encodeURIComponent(commentId)}`, { method: "DELETE" });
  }
  /** F040: idempotent. Marks the caller's unread notifications about the post read; 404 `Post not found`; 422 cap. */
  mutePost(postId: string): Promise<MuteState> {
    return this.request(`/api/notifications/mutes/posts/${encodeURIComponent(postId)}`, { method: "PUT" });
  }
  /** F040: idempotent; never 404s. */
  unmutePost(postId: string): Promise<MuteState> {
    return this.request(`/api/notifications/mutes/posts/${encodeURIComponent(postId)}`, { method: "DELETE" });
  }

  // ---------- F008: Collections ----------
  /**
   * F032: the public explore list (public collections with at least 3 published games, most recently updated
   * first). Sends only present keys, in the order page, perPage.
   */
  listCollections(query: ListCollectionsQuery = {}, signal?: AbortSignal): Promise<Page<CollectionSummary>> {
    return this.request("/api/collections", { query: { page: query.page, perPage: query.perPage }, signal });
  }
  /** 201 `Collection`. With `gameId`, that game is the first item. */
  createCollection(body: CreateCollectionRequest): Promise<Collection> {
    return this.request("/api/collections", { method: "POST", json: body });
  }
  /** Private collections are 404 for everyone but the owner and admins. */
  getCollection(id: string, signal?: AbortSignal): Promise<Collection> {
    return this.request(`/api/collections/${encodeURIComponent(id)}`, { signal });
  }
  /** Owner only. Send only the changed fields. */
  updateCollection(id: string, patch: UpdateCollectionRequest): Promise<Collection> {
    return this.request(`/api/collections/${encodeURIComponent(id)}`, { method: "PATCH", json: patch });
  }
  /** Owner or admin. 204. */
  deleteCollection(id: string): Promise<void> {
    return this.request(`/api/collections/${encodeURIComponent(id)}`, { method: "DELETE" });
  }
  /** Owner only: add a game (appended) or, when already present, replace its note (`body.note` given). No body when omitted. */
  putCollectionGame(id: string, gameId: string, body?: PutCollectionGameRequest): Promise<CollectionItemResponse> {
    return this.request(`/api/collections/${encodeURIComponent(id)}/games/${encodeURIComponent(gameId)}`, {
      method: "PUT",
      json: body,
    });
  }
  /** Owner only. Idempotent (`removed: false` when absent). */
  deleteCollectionGame(id: string, gameId: string): Promise<CollectionRemoveResponse> {
    return this.request(`/api/collections/${encodeURIComponent(id)}/games/${encodeURIComponent(gameId)}`, { method: "DELETE" });
  }
  /** Owner only: the full new order (every current item id, unavailable ones included); 409 when the set differs. */
  reorderCollection(id: string, gameIds: string[]): Promise<Collection> {
    return this.request(`/api/collections/${encodeURIComponent(id)}/order`, { method: "PUT", json: { gameIds } });
  }
  /** `updatedAt` desc; server default 24 per page (1–100). Others only see public, non-empty collections. */
  listUserCollections(username: string, query: PageQuery = {}, signal?: AbortSignal): Promise<Page<CollectionSummary>> {
    return this.request(`/api/users/${encodeURIComponent(username)}/collections`, {
      query: { page: query.page, perPage: query.perPage },
      signal,
    });
  }
  /** All of the caller's collections (max 50); `gameId` fills `containsGame`. */
  listMyCollections(gameId?: string, signal?: AbortSignal): Promise<MyCollection[]> {
    return this.request("/api/users/me/collections", { query: { gameId }, signal });
  }
  /** Public collections containing the game (`limit` 1–24 server-side, default 6). */
  listGameCollections(gameId: string, limit?: number, signal?: AbortSignal): Promise<GameCollectionsPage> {
    return this.request(`/api/games/${encodeURIComponent(gameId)}/collections`, { query: { limit }, signal });
  }

  // ---------- F030: Posts ----------
  /** 201 `Post` as the author sees it. 422 for body/attachment rules and the 24-hour cap; 429 `Limit::Post`. */
  createPost(body: CreatePostRequest): Promise<Post> {
    return this.request("/api/posts", { method: "POST", json: body });
  }
  /**
   * F038: POST /api/post-images (multipart field `image`, PNG/JPEG/WebP ≤ 2 MB). 201 `PostImageUpload`, a pending
   * image for 24 hours. 422 type/decode/dimensions and the 8-pending cap, 413, 429 `Limit::PostImage`, 503 busy.
   */
  uploadPostImage(file: Blob, onProgress?: UploadProgress): Promise<PostImageUpload> {
    const form = new FormData();
    form.append("image", file, fileName(file, "image"));
    return this.upload("POST", "/api/post-images", form, onProgress);
  }
  /**
   * F038: DELETE /api/post-images/{id}: the caller's own pending image. 204; 404 `Image not found`.
   * `opts.keepalive` (review 16, M1): send with `fetch(…, { keepalive: true })` so it survives the page closing (the
   * composer's pagehide cleanup).
   */
  deletePostImage(id: string, opts: { keepalive?: boolean } = {}): Promise<void> {
    return this.request(`/api/post-images/${encodeURIComponent(id)}`, { method: "DELETE", keepalive: opts.keepalive });
  }
  /** Public; 404 `Post not found`. */
  getPost(id: string, signal?: AbortSignal): Promise<Post> {
    return this.request(`/api/posts/${encodeURIComponent(id)}`, { signal });
  }
  /** Author or admin. 204. */
  deletePost(id: string): Promise<void> {
    return this.request(`/api/posts/${encodeURIComponent(id)}`, { method: "DELETE" });
  }
  /** Public, newest first. perPage: default 20, 1–50. */
  listUserPosts(username: string, query: PageQuery = {}, signal?: AbortSignal): Promise<Page<Post>> {
    return this.request(`/api/users/${encodeURIComponent(username)}/posts`, {
      query: { page: query.page, perPage: query.perPage },
      signal,
    });
  }

  // ---------- F031: Post replies and hearts ----------
  /** Public, oldest first. perPage: default 50, 1–200. `total` = the post's `replyCount`. 404 `Post not found`. */
  listPostReplies(postId: string, query: PageQuery = {}, signal?: AbortSignal): Promise<Page<PostReply>> {
    return this.request(`/api/posts/${encodeURIComponent(postId)}/replies`, {
      query: { page: query.page, perPage: query.perPage },
      signal,
    });
  }
  /** 201 `PostReply` as the caller sees it. 422 body rules, lock and the 200-reply cap; 404 post / reply; 429. */
  createPostReply(postId: string, body: CreatePostReplyRequest): Promise<PostReply> {
    return this.request(`/api/posts/${encodeURIComponent(postId)}/replies`, { method: "POST", json: body });
  }
  /** The reply's author, the post's author or an admin. 204. */
  deletePostReply(id: string): Promise<void> {
    return this.request(`/api/post-replies/${encodeURIComponent(id)}`, { method: "DELETE" });
  }
  /**
   * F053: the author edits their post (body and image descriptions) for 24 hours after posting. 200 `Post` (without
   * `notificationsMuted`); 409 `conflict` when `baseEditedAt` is stale.
   */
  editPost(id: string, req: EditPostRequest): Promise<Post> {
    return this.request(`/api/posts/${encodeURIComponent(id)}`, { method: "PATCH", json: req });
  }
  /** F053: the author edits their reply for 24 hours after posting. 200 `PostReply`. */
  editPostReply(id: string, req: EditPostReplyRequest): Promise<PostReply> {
    return this.request(`/api/post-replies/${encodeURIComponent(id)}`, { method: "PATCH", json: req });
  }
  /** Heart a post (idempotent). 422 on your own post. */
  heartPost(id: string): Promise<PostHeartResponse> {
    return this.request(`/api/posts/${encodeURIComponent(id)}/heart`, { method: "PUT" });
  }
  /** Remove the viewer's heart (idempotent). */
  unheartPost(id: string): Promise<PostHeartResponse> {
    return this.request(`/api/posts/${encodeURIComponent(id)}/heart`, { method: "DELETE" });
  }
  /** PUT or DELETE depending on `heart`. */
  setPostHeart(id: string, heart: boolean): Promise<PostHeartResponse> {
    return heart ? this.heartPost(id) : this.unheartPost(id);
  }
  /**
   * F040: PUT (heart) or DELETE (un-heart) `/api/post-replies/{id}/heart`; idempotent. PUT: 404 `Reply not found`,
   * 422 on your own reply, 403 while a block exists with the reply's author, 429 `Limit::Heart`.
   */
  setPostReplyHeart(id: string, heart: boolean): Promise<PostReplyHeartResponse> {
    return this.request(`/api/post-replies/${encodeURIComponent(id)}/heart`, { method: heart ? "PUT" : "DELETE" });
  }
  /** Author or admin: turn replies off (idempotent). Returns the post as the caller sees it. */
  lockPost(id: string): Promise<Post> {
    return this.request(`/api/posts/${encodeURIComponent(id)}/lock`, { method: "PUT" });
  }
  /** Author or admin: turn replies on (idempotent). */
  unlockPost(id: string): Promise<Post> {
    return this.request(`/api/posts/${encodeURIComponent(id)}/lock`, { method: "DELETE" });
  }

  // ---------- F055: Saved posts ----------
  /** Save a post (idempotent). 404 `Post not found`, 422 at the 1000 cap, 429 `Limit::PostSave`. Never refused by a block. */
  savePost(id: string): Promise<PostSaveResponse> {
    return this.request(`/api/posts/${encodeURIComponent(id)}/save`, { method: "PUT" });
  }
  /** Remove the caller's save (idempotent; 200 `{ saved: false }` whether or not it existed). 429 `Limit::PostSave`. */
  unsavePost(id: string): Promise<PostSaveResponse> {
    return this.request(`/api/posts/${encodeURIComponent(id)}/save`, { method: "DELETE" });
  }
  /**
   * Private: the caller's saved posts, newest save first. `cursor` is the previous page's opaque `nextCursor` (omitted
   * when null or empty); `limit` 1-50, default 20. 404 on servers without F055.
   */
  listSavedPosts(query: { cursor?: string | null; limit?: number } = {}, signal?: AbortSignal): Promise<SavedPostsPage> {
    return this.request("/api/users/me/saved-posts", { query: { cursor: query.cursor || undefined, limit: query.limit }, signal });
  }

  // ---------- F042: Blocks ----------
  /** Idempotent. 404 unknown user, 422 yourself or the 1000 cap, 429 `Limit::Block`. */
  blockUser(username: string): Promise<BlockResponse> {
    return this.request(`/api/users/${encodeURIComponent(username)}/block`, { method: "PUT" });
  }
  /** Idempotent: `{ blocked: false }` whether or not a block existed. */
  unblockUser(username: string): Promise<BlockResponse> {
    return this.request(`/api/users/${encodeURIComponent(username)}/block`, { method: "DELETE" });
  }
  // ---------- F059: Follow tags ----------
  /** F059: PUT (follow) or DELETE (unfollow) `/api/tags/{tag}/follow`; both idempotent. 422 for an invalid tag or the cap. */
  setTagFollowing(tag: string, follow: boolean): Promise<TagFollowResponse> {
    return this.request(`/api/tags/${encodeURIComponent(tag)}/follow`, { method: follow ? "PUT" : "DELETE" });
  }
  /** F059: the caller's followed tags, newest follow first (private). 404 on servers without F059. */
  getFollowedTags(signal?: AbortSignal): Promise<FollowedTagsResponse> {
    return this.request("/api/users/me/followed-tags", { signal });
  }

  /** Private: the caller's blocks, newest first. perPage: default 20, 1-100. 404 on servers without F042. */
  listBlockedUsers(query: PageQuery = {}, signal?: AbortSignal): Promise<Page<BlockedUser>> {
    return this.request("/api/users/me/blocks", { query: { page: query.page, perPage: query.perPage }, signal });
  }
  /** Private: every user id the caller has blocked (newest first, at most 1000). 404 on servers without F042. */
  listBlockedIds(signal?: AbortSignal): Promise<BlockedIds> {
    return this.request("/api/users/me/blocks/ids", { signal });
  }

  // ---------- F046: @mentions ----------
  /**
   * Signed in: up to 8 users whose username starts with `q` (1-24 of `[A-Za-z0-9_]`, one optional leading `@`). An
   * exact match first, then followed users, then others. 400 invalid `q`, 429 `Limit::MentionSuggest`, 404 on servers
   * without F046.
   */
  mentionSuggestions(q: string, signal?: AbortSignal): Promise<MentionSuggestions> {
    return this.request(`/api/mention-suggestions?q=${encodeURIComponent(q)}`, { signal });
  }

  // ---------- F043: Play history; F044: posts about a game or collection ----------
  /** Private: the caller's played games, most recent first. perPage: default 24, 1-48. 401 without a token. */
  listPlayHistory(query: PageQuery = {}, signal?: AbortSignal): Promise<Page<PlayHistoryItem>> {
    return this.request("/api/users/me/history", { query: { page: query.page, perPage: query.perPage }, signal });
  }
  /** 204, also when the game isn't in the history or doesn't exist. */
  removeFromPlayHistory(gameId: string): Promise<void> {
    return this.request(`/api/users/me/history/${encodeURIComponent(gameId)}`, { method: "DELETE" });
  }
  /** 204, also when already empty. Plays, scores, achievements and saves are kept. */
  clearPlayHistory(): Promise<void> {
    return this.request("/api/users/me/history", { method: "DELETE" });
  }
  /** Public posts with this game attached, newest first. perPage: default 20, 1-50. 404 `Game not found`. */
  listGamePosts(gameId: string, query: PageQuery = {}, signal?: AbortSignal): Promise<Page<Post>> {
    return this.request(`/api/games/${encodeURIComponent(gameId)}/posts`, { query: { page: query.page, perPage: query.perPage }, signal });
  }
  /** Public posts with this collection attached, newest first. perPage: default 20, 1-50. 404 `Collection not found`. */
  listCollectionPosts(collectionId: string, query: PageQuery = {}, signal?: AbortSignal): Promise<Page<Post>> {
    return this.request(`/api/collections/${encodeURIComponent(collectionId)}/posts`, {
      query: { page: query.page, perPage: query.perPage },
      signal,
    });
  }

  // ---------- F036: tag pages; F045: pinned posts ----------
  /** Author only (admins too get 403): pin the post to the author's profile, replacing any other pin (idempotent). */
  pinPost(id: string): Promise<Post> {
    return this.request(`/api/posts/${encodeURIComponent(id)}/pin`, { method: "PUT" });
  }
  /** Author only: unpin the post (idempotent). */
  unpinPost(id: string): Promise<Post> {
    return this.request(`/api/posts/${encodeURIComponent(id)}/pin`, { method: "DELETE" });
  }
  /**
   * Public collections with at least one published game carrying `tag` (trimmed and lowercased server-side). Most
   * tagged games first. perPage: default 12, 1-48. A blank, over-long or unknown tag is an empty page.
   */
  listTagCollections(tag: string, query: PageQuery = {}, signal?: AbortSignal): Promise<Page<CollectionSummary>> {
    return this.request(`/api/tags/${encodeURIComponent(tag)}/collections`, {
      query: { page: query.page, perPage: query.perPage },
      signal,
    });
  }

  // ---------- F054: #tags in posts ----------
  /**
   * Public. Posts whose body uses `#{tag}`, newest post first. `limit` 1-50 (default 20); `cursor` is the opaque
   * `nextCursor` of the previous page (omitted when null or empty). A tag that can't be a #tag gives an empty page.
   */
  listTagPosts(tag: string, query: { cursor?: string | null; limit?: number } = {}, signal?: AbortSignal): Promise<TagPostsPage> {
    return this.request(`/api/tags/${encodeURIComponent(tag)}/posts`, { query: { cursor: query.cursor || undefined, limit: query.limit }, signal });
  }
  /** Signed in. Up to 8 game tags starting with `q` (an optional leading `#`, then 1-24 of `[A-Za-z0-9_-]`). */
  tagSuggestions(q: string, signal?: AbortSignal): Promise<TagSuggestions> {
    return this.request(`/api/tag-suggestions?q=${encodeURIComponent(q)}`, { signal });
  }

  // ---------- F051: share a screenshot as a post ----------
  /**
   * Signed in. Copies one of the caller's own screenshots into a pending post image (the F038 rules: 24 h, the
   * pending cap, `Limit::PostImage`). 201 `ScreenshotPostImage`; 404 `Screenshot not found`; 422; 429; 503 busy.
   */
  postImageFromScreenshot(screenshotId: string, signal?: AbortSignal): Promise<ScreenshotPostImage> {
    const body: ShareScreenshotRequest = { screenshotId };
    return this.request("/api/post-images/from-screenshot", { method: "POST", json: body, signal });
  }

  // ---------- F047: curated home picks ----------
  /** Public. The home Featured block: visible picks in place order, then top-rated games (0-4 items). */
  homeFeatured(signal?: AbortSignal): Promise<HomeFeatured> {
    return this.request("/api/home/featured", { signal });
  }
  /** Admin. Every saved pick in position order, hidden (unpublished) ones included. */
  adminHomePicks(signal?: AbortSignal): Promise<AdminHomePicks> {
    return this.request("/api/admin/home-picks", { signal });
  }
  /** Admin. Replaces the picks (0-4 game ids, in display order; `[]` clears). 200 with the saved list. */
  putAdminHomePicks(gameIds: string[]): Promise<AdminHomePicks> {
    const body: HomePicksRequest = { gameIds };
    return this.request("/api/admin/home-picks", { method: "PUT", json: body });
  }
}

/** `filename="…"` (or a bare `filename=…`) from a Content-Disposition header, reduced to a safe base name. */
function parseContentDispositionFilename(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = /filename\s*=\s*(?:"([^"]*)"|([^;\s]+))/i.exec(header);
  const raw = m ? (m[1] ?? m[2] ?? "") : "";
  const base = raw.split(/[\\/]/).pop()?.replace(/[\u0000-\u001f]/g, "").trim() ?? "";
  return base && base !== "." && base !== ".." ? base : null;
}

function fileName(b: Blob, fallback: string): string {
  const n = (b as File).name;
  return typeof n === "string" && n ? n : fallback;
}
