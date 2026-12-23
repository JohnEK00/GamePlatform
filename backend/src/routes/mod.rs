//! Router assembly: `/api` (strict CORS) + public hosting routes (`*` CORS).

pub mod achievements;
pub mod auth;
pub mod blocks;
pub mod collections;
pub mod comments;
pub mod controls;
pub mod creators;
pub mod favorites;
pub mod feed;
pub mod files;
pub mod follows;
pub mod games;
pub mod history;
pub mod home;
pub mod mentions;
pub mod notifications;
pub mod play;
pub mod post_images;
pub mod post_replies;
pub mod posts;
pub mod related;
pub mod reports;
pub mod saved_posts;
pub mod saves;
pub mod scores;
pub mod screenshots;
pub mod search;
pub mod stats;
pub mod tag_follows;
pub mod tags;
pub mod users;
pub mod versions;

use std::sync::Arc;

use axum::extract::{DefaultBodyLimit, Request};
use axum::http::{HeaderName, HeaderValue, Method, header};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use serde_json::json;
use tower_http::cors::{AllowOrigin, Any, CorsLayer};
use tower_http::services::ServeDir;
use tower_http::trace::TraceLayer;

use crate::AppState;
use crate::error::AppError;
use crate::previews;

pub const UPLOAD_BODY_LIMIT: usize = 60 * 1024 * 1024;
pub const IMAGE_BODY_LIMIT: usize = 3 * 1024 * 1024;
/// F016: `PUT /api/games/{id}/controls` bodies above this → 413 `payload_too_large`.
pub const CONTROLS_BODY_LIMIT: usize = 16 * 1024;
/// F013: the version a downloaded bundle belongs to (lowercase for `HeaderName::from_static`).
pub const GAME_VERSION_HEADER: &str = "x-game-version";

async fn health() -> Json<serde_json::Value> {
    Json(json!({ "status": "ok", "version": env!("CARGO_PKG_VERSION") }))
}

async fn api_not_found() -> AppError {
    AppError::NotFound("No such API endpoint".into())
}

pub fn api_router() -> Router<AppState> {
    let upload_limit = DefaultBodyLimit::max(UPLOAD_BODY_LIMIT);
    let image_limit = DefaultBodyLimit::max(IMAGE_BODY_LIMIT);
    Router::new()
        .route("/health", get(health))
        // auth
        .route("/auth/register", post(auth::register))
        .route("/auth/login", post(auth::login))
        .route("/auth/me", get(auth::me))
        // users
        .route("/users/me", axum::routing::patch(users::update_me))
        .route(
            "/users/me/avatar",
            put(users::upload_avatar).layer(image_limit),
        )
        // F028: static, so it wins over `/users/{username}`.
        .route(
            "/users/me/banner",
            put(users::upload_banner)
                .delete(users::delete_banner)
                .layer(image_limit),
        )
        .route("/users/me/favorites", get(favorites::my_favorites))
        // F008: static, so it wins over `/users/{username}/collections` ("me" is not a valid
        // username).
        .route(
            "/users/me/collections",
            get(collections::list_my_collections),
        )
        .route("/users/me/stats", get(stats::my_stats))
        // F029/F032: featured games on the caller's profile.
        .route("/users/me/featured", put(users::put_featured))
        // F043: private play history (static, so it wins over `/users/{username}`).
        .route(
            "/users/me/history",
            get(history::list_history).delete(history::clear_history),
        )
        .route(
            "/users/me/history/{gameId}",
            delete(history::remove_history_item),
        )
        // F055: the caller's saved posts (static, so it wins over `/users/{username}/…`).
        .route("/users/me/saved-posts", get(saved_posts::list_saved_posts))
        // F042: the caller's own blocks (static, so they win over `/users/{username}/…`).
        .route("/users/me/blocks", get(blocks::list_blocks))
        .route("/users/me/blocks/ids", get(blocks::list_block_ids))
        // F059: the caller's followed tags (static, so it wins over `/users/{username}/…`).
        .route(
            "/users/me/followed-tags",
            get(tag_follows::list_followed_tags),
        )
        .route("/users/{username}", get(users::get_user))
        .route(
            "/users/{username}/collections",
            get(collections::list_user_collections),
        )
        // F015: public; no `/users/me/screenshots` alias.
        .route(
            "/users/{username}/screenshots",
            get(screenshots::list_user_screenshots),
        )
        .route(
            "/users/{username}/achievements",
            get(achievements::list_user_achievements),
        )
        // F030 posts (public reads; no `/users/me/posts` alias)
        .route("/users/{username}/posts", get(posts::list_user_posts))
        .route("/posts", post(posts::create_post))
        // F038 post images: pending uploads, then attached by `POST /api/posts`.
        .route(
            "/post-images",
            post(post_images::upload_post_image).layer(image_limit),
        )
        // F051: share one of your screenshots as a pending post image (JSON, no multipart
        // layer); static, so it wins over `/post-images/{id}`.
        .route(
            "/post-images/from-screenshot",
            post(post_images::share_screenshot),
        )
        .route("/post-images/{id}", delete(post_images::delete_post_image))
        .route(
            "/posts/{id}",
            get(posts::get_post)
                .delete(posts::delete_post)
                .patch(posts::edit_post),
        )
        // F031 post replies, hearts and lock
        .route(
            "/posts/{id}/replies",
            get(post_replies::list_post_replies).post(post_replies::create_post_reply),
        )
        .route(
            "/post-replies/{id}",
            delete(post_replies::delete_post_reply).patch(post_replies::edit_post_reply),
        )
        // F040 hearts on post replies
        .route(
            "/post-replies/{id}/heart",
            put(post_replies::heart_post_reply).delete(post_replies::unheart_post_reply),
        )
        .route(
            "/posts/{id}/heart",
            put(posts::heart_post).delete(posts::unheart_post),
        )
        .route(
            "/posts/{id}/lock",
            put(posts::lock_post).delete(posts::unlock_post),
        )
        // F045: pin a post to the author's profile (author only, `Limit::ThreadTools`).
        .route(
            "/posts/{id}/pin",
            put(posts::pin_post).delete(posts::unpin_post),
        )
        // F055: private saves (`Limit::PostSave`).
        .route(
            "/posts/{id}/save",
            put(saved_posts::save_post).delete(saved_posts::unsave_post),
        )
        // F002 follows + feed
        .route(
            "/users/{username}/follow",
            put(follows::put_follow).delete(follows::delete_follow),
        )
        // F042 block users
        .route(
            "/users/{username}/block",
            put(blocks::put_block).delete(blocks::delete_block),
        )
        .route("/users/{username}/followers", get(follows::list_followers))
        .route("/users/{username}/following", get(follows::list_following))
        .route("/feed", get(feed::get_feed))
        .route("/feed/suggestions", get(feed::get_suggestions))
        // F046 username suggestions for the composers
        .route("/mention-suggestions", get(mentions::suggest))
        // F054 game tag suggestions after `#` (`Limit::TagSuggest`; the tags snapshot)
        .route("/tag-suggestions", get(tags::tag_suggestions))
        // F007 notifications (literal paths, so a later `/notifications/{id}` can't clash)
        .route("/notifications", get(notifications::list))
        .route(
            "/notifications/unread-count",
            get(notifications::unread_count),
        )
        .route("/notifications/read", post(notifications::mark_read))
        .route(
            "/notifications/settings",
            get(notifications::get_settings).put(notifications::put_settings),
        )
        // F018 mutes
        .route("/notifications/mutes", get(notifications::list_mutes))
        .route(
            "/notifications/mutes/games/{gameId}",
            put(notifications::mute_game).delete(notifications::unmute_game),
        )
        .route(
            "/notifications/mutes/threads/{commentId}",
            put(notifications::mute_thread).delete(notifications::unmute_thread),
        )
        // F040 post mutes
        .route(
            "/notifications/mutes/posts/{postId}",
            put(notifications::mute_post).delete(notifications::unmute_post),
        )
        // games
        .route(
            "/games",
            get(games::list_games)
                .post(games::create_game)
                .layer(upload_limit),
        )
        .route(
            "/games/{id}",
            get(games::get_game)
                .patch(games::update_game)
                .delete(games::delete_game),
        )
        .route(
            "/games/{id}/bundle",
            get(games::download_bundle)
                .put(games::upload_bundle)
                .layer(upload_limit),
        )
        .route(
            "/games/{id}/thumbnail",
            put(games::upload_thumbnail).layer(image_limit),
        )
        .route("/games/{id}/versions", get(versions::list_versions))
        .route(
            "/games/{id}/versions/{version}",
            axum::routing::patch(versions::update_version_notes),
        )
        .route("/games/{id}/play", post(games::record_play))
        .route("/games/{id}/related", get(related::related_games))
        // F043/F044: posts with this game attached (public, no rate limit).
        .route("/games/{id}/posts", get(posts::list_game_posts))
        .route("/games/{id}/preview-token", post(games::preview_token))
        .route(
            "/games/{id}/rating",
            put(games::put_rating).delete(games::delete_rating),
        )
        .route(
            "/games/{id}/comments",
            get(comments::list_comments).post(comments::create_comment),
        )
        .route(
            "/comments/{id}",
            get(comments::get_comment)
                .delete(comments::delete_comment)
                .patch(comments::edit_comment),
        )
        .route(
            "/games/{id}/comment-settings",
            put(comments::put_comment_settings),
        )
        .route("/comments/{id}/replies", get(comments::list_replies))
        .route(
            "/comments/{id}/heart",
            put(comments::heart).delete(comments::unheart),
        )
        // F017 creator thread tools
        .route(
            "/comments/{id}/pin",
            put(comments::pin).delete(comments::unpin),
        )
        .route(
            "/comments/{id}/lock",
            put(comments::lock).delete(comments::unlock),
        )
        // F005 screenshots
        .route(
            "/games/{id}/screenshots",
            get(screenshots::list_screenshots)
                .post(screenshots::create_screenshot)
                .layer(image_limit),
        )
        .route("/screenshots/{id}", delete(screenshots::delete_screenshot))
        .route(
            "/games/{id}/scores",
            get(scores::list_scores).post(scores::submit_score),
        )
        .route("/games/{id}/leaderboard", get(scores::get_leaderboard))
        .route(
            "/games/{id}/favorite",
            put(favorites::put_favorite).delete(favorites::delete_favorite),
        )
        .route(
            "/games/{id}/achievements",
            get(achievements::list_game_achievements),
        )
        .route(
            "/games/{id}/achievements/{achievement_id}",
            post(achievements::unlock_achievement),
        )
        .route(
            "/games/{id}/save",
            get(saves::get_save)
                .put(saves::put_save)
                .delete(saves::delete_save),
        )
        // F016 synced control bindings
        .route(
            "/games/{id}/controls",
            get(controls::get_controls)
                .put(controls::put_controls)
                .layer(DefaultBodyLimit::max(CONTROLS_BODY_LIMIT)),
        )
        .route("/games/{id}/stats", get(stats::game_stats))
        // F008 collections
        // F032: GET is the public explore list.
        .route(
            "/collections",
            get(collections::list_collections).post(collections::create_collection),
        )
        .route(
            "/collections/{id}",
            get(collections::get_collection)
                .patch(collections::update_collection)
                .delete(collections::delete_collection),
        )
        .route(
            "/collections/{id}/games/{game_id}",
            put(collections::put_collection_game).delete(collections::delete_collection_game),
        )
        .route(
            "/collections/{id}/order",
            put(collections::put_collection_order),
        )
        // F043/F044: posts with this collection attached (public, no rate limit).
        .route("/collections/{id}/posts", get(posts::list_collection_posts))
        .route(
            "/games/{id}/collections",
            get(collections::list_game_collections),
        )
        .route("/reports", post(reports::create_report))
        .route("/admin/reports", get(reports::admin_list_reports))
        .route(
            "/admin/reports/{id}/resolve",
            post(reports::admin_resolve_report),
        )
        // F047 curated home picks (admin, no rate limit)
        .route(
            "/admin/home-picks",
            get(home::admin_get_home_picks).put(home::admin_put_home_picks),
        )
        .route("/tags", get(tags::list_tags))
        // F036 tag pages: public collections featuring a tag's games (public; the shared
        // `Limit::Search` bucket and the search gate, like search).
        .route("/tags/{tag}/collections", get(tags::list_tag_collections))
        // F054 posts using a #tag (public; no rate limit and no search gate, like game posts)
        .route("/tags/{tag}/posts", get(tags::list_tag_posts))
        // F059 follow tags (🔒, `Limit::TagFollow`, shared by PUT and DELETE; private)
        .route(
            "/tags/{tag}/follow",
            put(tag_follows::put_tag_follow).delete(tag_follows::delete_tag_follow),
        )
        // F033 search (public; `Limit::Search`, shared by the four)
        .route("/search", get(search::search_counts))
        .route("/search/people", get(search::search_people))
        .route("/search/collections", get(search::search_collections))
        .route("/search/tags", get(search::search_tags))
        // F035 explore creators (public, no rate limit)
        .route("/creators", get(creators::list_creators))
        // F032 creator of the day (public, no rate limit)
        .route("/creators/spotlight", get(creators::get_spotlight))
        // F047 the home page's Featured block: staff picks, then top-rated (public, no rate
        // limit)
        .route("/home/featured", get(home::get_home_featured))
        .fallback(api_not_found)
}

pub fn public_router(state: &AppState) -> Router<AppState> {
    Router::new()
        .route("/play/studio", get(play::studio_page))
        .route("/play/{id}", get(play::play_page))
        .route(
            "/runtime/{*path}",
            get(files::runtime_file).layer(files::compression()),
        )
        .route(
            "/games/{id}/files/{*path}",
            get(files::game_file).layer(files::compression()),
        )
        .nest_service(
            "/media/thumbnails",
            ServeDir::new(state.storage.thumbnails_dir()),
        )
        .nest_service("/media/avatars", ServeDir::new(state.storage.avatars_dir()))
        .nest_service(
            "/media/screenshots",
            Router::new()
                .fallback_service(ServeDir::new(state.storage.screenshots_dir()))
                .layer(axum::middleware::map_response(screenshot_media_headers)),
        )
        // F028: profile banners get the screenshot media headers (re-encoded, moderated).
        .nest_service(
            "/media/banners",
            Router::new()
                .fallback_service(ServeDir::new(state.storage.banners_dir()))
                .layer(axum::middleware::map_response(screenshot_media_headers)),
        )
        // F038: post images get the screenshot media headers (re-encoded, moderated).
        .nest_service(
            "/media/post-images",
            Router::new()
                .fallback_service(ServeDir::new(state.storage.post_images_dir()))
                .layer(axum::middleware::map_response(screenshot_media_headers)),
        )
}

/// L8: `Cache-Control` of stored screenshot files (full image and thumbnail). The bytes never
/// change, but a moderation delete must reach caches: without `immutable` and with a 1 hour
/// lifetime, browsers and shared caches revalidate (cheap `If-Modified-Since` → 304) and get
/// the 404 within an hour of a delete.
pub const SCREENSHOT_CACHE_CONTROL: &str = "public, max-age=3600";

/// F005: stored screenshots must never be sniffed or run as a document. Successful responses
/// are cacheable for [`SCREENSHOT_CACHE_CONTROL`]; anything else (404 after a delete) is
/// `no-store`.
async fn screenshot_media_headers(mut res: axum::response::Response) -> axum::response::Response {
    let ok = res.status().is_success() || res.status() == axum::http::StatusCode::NOT_MODIFIED;
    let h = res.headers_mut();
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(if ok {
            SCREENSHOT_CACHE_CONTROL
        } else {
            "no-store"
        }),
    );
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("sandbox"),
    );
    res
}

fn api_cors(origins: &[String]) -> CorsLayer {
    let list: Vec<HeaderValue> = origins
        .iter()
        .filter_map(|o| HeaderValue::from_str(o).ok())
        .collect();
    CorsLayer::new()
        .allow_origin(AllowOrigin::list(list))
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
        ])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE])
        // F013: the bundle download's version and file name are read cross-origin.
        .expose_headers([
            HeaderName::from_static(GAME_VERSION_HEADER),
            header::CONTENT_DISPOSITION,
            header::RETRY_AFTER,
        ])
        .max_age(std::time::Duration::from_secs(3600))
}

fn public_cors() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([Method::GET, Method::HEAD, Method::OPTIONS])
        .allow_headers(Any)
}

async fn not_found_fallback() -> AppError {
    AppError::NotFound("Not found".into())
}

/// Review 5 M1: `Cache-Control` of the content-hashed build output under `WEB_DIST/assets/`.
pub const SPA_ASSET_CACHE_CONTROL: &str = "public, max-age=31536000, immutable";

/// The web app (`WEB_DIST`), review 5 M1:
/// - `/assets/*` (Vite's content-hashed files) are served with [`SPA_ASSET_CACHE_CONTROL`];
///   a missing asset is a plain 404 (never `index.html`, which would then be cached as JS).
/// - Everything else falls back to `index.html` (client-side routes) with `no-cache`, so a
///   deploy is picked up on the next load.
/// - `*.map` is never served (404), even if a build left source maps in `WEB_DIST`. Review 15
///   L4: the rule covers `/assets/**`, root-level paths and real files only, so a client route
///   such as `/tags/road.map` still gets the page ([`is_blocked_source_map`]).
/// - Text responses are gzipped ([`files::compression`]); `ServeDir` validates with
///   `Last-Modified`, which is the same for both encodings.
///
/// F041: `/`, `/index.html` and every path that isn't a real file go through
/// [`previews::spa_page`], which injects link-preview tags for matched, resolved targets and
/// otherwise serves `index.html` exactly as before (`ServeFile`, with `Last-Modified` and 304s).
fn spa_router(state: AppState, dir: &std::path::Path) -> Router {
    use axum::handler::Handler;
    let page = previews::spa_page.with_state(state.clone());
    Router::new()
        .route("/", get(previews::spa_page))
        .route("/index.html", get(previews::spa_page))
        .nest_service("/assets", ServeDir::new(dir.join("assets")))
        .fallback_service(
            ServeDir::new(dir)
                .append_index_html_on_directories(false)
                .fallback(page),
        )
        .layer(axum::middleware::from_fn({
            let dir = Arc::new(dir.to_path_buf());
            move |req: Request, next: axum::middleware::Next| spa_headers(dir.clone(), req, next)
        }))
        .layer(files::compression())
        .with_state(state)
}

/// Percent-decode a URL path for the `.map` check (invalid escapes are kept as they are).
fn percent_decode(path: &str) -> String {
    let b = path.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%'
            && i + 2 < b.len()
            && let Some(v) = std::str::from_utf8(&b[i + 1..i + 3])
                .ok()
                .and_then(|h| u8::from_str_radix(h, 16).ok())
        {
            out.push(v);
            i += 3;
            continue;
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Review 15 L4: whether a request (its percent-decoded path) is a source map that must 404.
/// Only `/assets/**`, root-level files (`/x.js.map`) and a real file under `WEB_DIST` count;
/// any other path ending in `.map` is a client route (`/tags/road.map`) and gets the page.
/// A path with a `.`/`..` segment, a backslash, a colon or a NUL is treated as a source map
/// (never a client route, never looked up on disk).
async fn is_blocked_source_map(decoded: &str, dir: &std::path::Path) -> bool {
    let lower = decoded.to_ascii_lowercase();
    if !lower.trim_end_matches('/').ends_with(".map") {
        return false;
    }
    if lower.starts_with("/assets/") {
        return true;
    }
    let segments: Vec<&str> = decoded.split('/').filter(|s| !s.is_empty()).collect();
    if segments.len() <= 1 {
        return true;
    }
    if segments
        .iter()
        .any(|s| *s == "." || *s == ".." || s.contains(['\\', ':', '\0']))
    {
        return true;
    }
    let file = segments.iter().fold(dir.to_path_buf(), |p, s| p.join(s));
    tokio::fs::metadata(&file).await.is_ok_and(|m| m.is_file())
}

async fn spa_headers(
    dir: Arc<std::path::PathBuf>,
    req: Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    let decoded = percent_decode(req.uri().path());
    if is_blocked_source_map(&decoded, &dir).await {
        return not_found_fallback().await.into_response();
    }
    let path = decoded.to_ascii_lowercase();
    let hashed = path.starts_with("/assets/");
    let mut res = next.run(req).await;
    let ok = res.status().is_success() || res.status() == axum::http::StatusCode::NOT_MODIFIED;
    let cache = match (hashed, ok) {
        (true, true) => SPA_ASSET_CACHE_CONTROL,
        (true, false) => "no-store",
        (false, _) => "no-cache",
    };
    let h = res.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    // Also on 304s and small files, which the compression layer doesn't mark.
    if !h.contains_key(header::VARY) {
        h.insert(header::VARY, HeaderValue::from_static("accept-encoding"));
    }
    res
}

pub fn router(state: AppState) -> Router {
    let mut app = Router::new()
        .nest(
            "/api",
            api_router().layer(api_cors(&state.config.cors_origins)),
        )
        .merge(public_router(&state).layer(public_cors()));

    app = match &state.config.web_dist {
        Some(dir) => app.fallback_service(spa_router(state.clone(), dir)),
        None => app.fallback(not_found_fallback),
    };

    // Log method + path only (never the query string, which may carry a preview token).
    let trace = TraceLayer::new_for_http().make_span_with(|req: &Request| {
        tracing::info_span!("http", method = %req.method(), path = %req.uri().path())
    });

    app.layer(trace).with_state(state)
}
