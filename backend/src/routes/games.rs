//! /api/games/* (CRUD, bundle/thumbnail upload, plays, ratings)

use std::sync::LazyLock;

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderName, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::Row;

use crate::AppState;
use crate::activity;
use crate::auth::{AuthUser, MaybeAuthUser};
use crate::bundle::{self, AchievementMeta, BundleMeta};
use crate::error::{AppError, AppResult};
use crate::export::{self, ExportError};
use crate::extract::{ApiJson, ApiMultipart, ApiPath, ApiQuery};
use crate::fts;
use crate::models::{
    AchievementDef, GAME_SELECT, Game, GameRow, GameSummary, GameVersion, Page,
    achievement_icon_url, game_row_from_row, now_rfc3339, rating_avg,
};
use crate::ratelimit::{ClientIp, Limit, key_for};
use crate::routes::GAME_VERSION_HEADER;
use crate::routes::history;
use crate::routes::search::{self, like_contains, like_escape, like_prefix};
use crate::storage::validate_image;
use crate::trending;
use crate::versions;

pub const TITLE_MAX: usize = 80;
pub const DESCRIPTION_MAX: usize = 5000;
pub const TAGS_MAX: usize = 8;
pub const TAG_LEN_MAX: usize = 24;

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

pub async fn fetch_game_row(state: &AppState, id: &str) -> AppResult<Option<GameRow>> {
    let row = sqlx::query(&format!("{GAME_SELECT} WHERE g.id = ?"))
        .bind(id)
        .fetch_optional(&state.db)
        .await?;
    Ok(row.as_ref().map(game_row_from_row).transpose()?)
}

/// The game if it exists and the viewer may see it (published or owner), else 404.
pub async fn fetch_visible_game(
    state: &AppState,
    id: &str,
    viewer: Option<&str>,
) -> AppResult<GameRow> {
    match fetch_game_row(state, id).await? {
        Some(g) if g.visible_to(viewer) => Ok(g),
        _ => Err(AppError::not_found("Game")),
    }
}

/// The game if the user owns it: 404 when invisible, 403 when visible but not owned.
pub async fn fetch_owned_game(state: &AppState, id: &str, user_id: &str) -> AppResult<GameRow> {
    let game = fetch_visible_game(state, id, Some(user_id)).await?;
    if game.owner_id != user_id {
        return Err(AppError::forbidden());
    }
    Ok(game)
}

async fn my_rating(
    state: &AppState,
    game_id: &str,
    viewer: Option<&str>,
) -> AppResult<Option<i64>> {
    let Some(uid) = viewer else { return Ok(None) };
    let r: Option<(i64,)> =
        sqlx::query_as("SELECT score FROM ratings WHERE game_id = ? AND user_id = ?")
            .bind(game_id)
            .bind(uid)
            .fetch_optional(&state.db)
            .await?;
    Ok(r.map(|(s,)| s))
}

/// Rate-limit an authenticated action by user id.
pub fn limit_user(state: &AppState, limit: Limit, user_id: &str) -> AppResult<()> {
    state.limiter.check(limit, &format!("user:{user_id}"))
}

async fn is_favorite(state: &AppState, game_id: &str, viewer: Option<&str>) -> AppResult<bool> {
    let Some(uid) = viewer else { return Ok(false) };
    let r: Option<(i64,)> =
        sqlx::query_as("SELECT 1 FROM favorites WHERE game_id = ? AND user_id = ?")
            .bind(game_id)
            .bind(uid)
            .fetch_optional(&state.db)
            .await?;
    Ok(r.is_some())
}

/// Achievement definitions of the current version, in game.json order.
pub async fn achievement_defs(state: &AppState, game_id: &str) -> AppResult<Vec<AchievementDef>> {
    let rows: Vec<(String, String, String, Option<String>)> = sqlx::query_as(
        "SELECT ach_id, name, description, icon FROM achievements WHERE game_id = ? \
         ORDER BY position",
    )
    .bind(game_id)
    .fetch_all(&state.db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(id, name, description, icon)| AchievementDef {
            icon_url: achievement_icon_url(game_id, icon.as_deref()),
            id,
            name,
            description,
        })
        .collect())
}

pub async fn build_game(state: &AppState, id: &str, viewer: Option<&str>) -> AppResult<Game> {
    let row = fetch_visible_game(state, id, viewer).await?;
    let rating = my_rating(state, id, viewer).await?;
    let fav = is_favorite(state, id, viewer).await?;
    let muted = notifications_muted(state, id, viewer).await?;
    let achievements = achievement_defs(state, id).await?;
    let latest = latest_version(state, &row).await?;
    let mut game = row.game(rating, viewer, fav, achievements, latest);
    game.notifications_muted = muted;
    Ok(game)
}

/// F018 `Game.notificationsMuted`: the viewer has a game mute (false when anonymous).
async fn notifications_muted(
    state: &AppState,
    game_id: &str,
    viewer: Option<&str>,
) -> AppResult<bool> {
    let Some(uid) = viewer else { return Ok(false) };
    let r: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM notification_mutes WHERE user_id = ? AND game_id = ? \
         AND thread_id IS NULL",
    )
    .bind(uid)
    .bind(game_id)
    .fetch_optional(&state.db)
    .await?;
    Ok(r.is_some())
}

/// F004: the current version's `game_versions` row (synthesised if missing).
async fn latest_version(state: &AppState, row: &GameRow) -> AppResult<GameVersion> {
    let found: Option<(String, String)> = sqlx::query_as(
        "SELECT notes, created_at FROM game_versions WHERE game_id = ? AND version = ?",
    )
    .bind(&row.id)
    .bind(row.version)
    .fetch_optional(&state.db)
    .await?;
    let (notes, created_at) = found.unwrap_or_else(|| (String::new(), row.updated_at.clone()));
    Ok(GameVersion {
        version: row.version,
        notes,
        created_at,
        current: true,
    })
}

/// Replace the achievement definitions of a game. Unlocks of ids that still exist are kept;
/// unlocks of removed ids are deleted by the FK cascade.
async fn sync_achievements(
    tx: &mut sqlx::SqliteConnection,
    game_id: &str,
    defs: &[AchievementMeta],
) -> AppResult<()> {
    let ids: Vec<&str> = defs.iter().map(|d| d.id.as_str()).collect();
    let ids_json =
        serde_json::to_string(&ids).map_err(|e| AppError::Internal(format!("json: {e}")))?;
    sqlx::query(
        "DELETE FROM achievements WHERE game_id = ? \
         AND ach_id NOT IN (SELECT value FROM json_each(?))",
    )
    .bind(game_id)
    .bind(ids_json)
    .execute(&mut *tx)
    .await?;
    for (i, d) in defs.iter().enumerate() {
        sqlx::query(
            "INSERT INTO achievements (game_id, ach_id, position, name, description, icon) \
             VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (game_id, ach_id) DO UPDATE SET \
             position = excluded.position, name = excluded.name, \
             description = excluded.description, icon = excluded.icon",
        )
        .bind(game_id)
        .bind(&d.id)
        .bind(i as i64)
        .bind(&d.name)
        .bind(&d.description)
        .bind(&d.icon)
        .execute(&mut *tx)
        .await?;
    }
    Ok(())
}

/// F004: write a `game_versions` row (part of the caller's main write, not best effort).
async fn insert_version_row(
    tx: &mut sqlx::SqliteConnection,
    game_id: &str,
    version: i64,
    notes: &str,
    created_at: &str,
) -> AppResult<()> {
    sqlx::query(
        "INSERT OR REPLACE INTO game_versions (game_id, version, notes, created_at) \
         VALUES (?, ?, ?, ?)",
    )
    .bind(game_id)
    .bind(version)
    .bind(notes)
    .bind(created_at)
    .execute(&mut *tx)
    .await?;
    Ok(())
}

pub fn validate_title(title: &str) -> AppResult<String> {
    let t = title.trim();
    let n = t.chars().count();
    if n == 0 || n > TITLE_MAX {
        return Err(AppError::validation(format!(
            "title must be 1-{TITLE_MAX} characters"
        )));
    }
    Ok(t.to_string())
}

pub fn validate_description(desc: &str) -> AppResult<String> {
    let d = desc.trim();
    if d.chars().count() > DESCRIPTION_MAX {
        return Err(AppError::validation(format!(
            "description must be at most {DESCRIPTION_MAX} characters"
        )));
    }
    Ok(d.to_string())
}

/// Trim, lowercase and de-duplicate tags; enforce count/length limits.
pub fn normalise_tags<I, S>(tags: I) -> AppResult<Vec<String>>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut out: Vec<String> = Vec::new();
    for raw in tags {
        let tag = raw.as_ref().trim().to_lowercase();
        if tag.is_empty() {
            continue;
        }
        if tag.contains(',') || tag.chars().any(char::is_control) {
            return Err(AppError::validation(format!("Invalid tag: {tag}")));
        }
        if tag.chars().count() > TAG_LEN_MAX {
            return Err(AppError::validation(format!(
                "Each tag must be at most {TAG_LEN_MAX} characters"
            )));
        }
        if !out.contains(&tag) {
            out.push(tag);
        }
    }
    if out.len() > TAGS_MAX {
        return Err(AppError::validation(format!(
            "At most {TAGS_MAX} tags are allowed"
        )));
    }
    Ok(out)
}

pub fn parse_tags_csv(csv: &str) -> AppResult<Vec<String>> {
    normalise_tags(csv.split(','))
}

fn parse_bool_field(v: &str, field: &str) -> AppResult<bool> {
    match v.trim().to_ascii_lowercase().as_str() {
        "true" | "1" => Ok(true),
        "false" | "0" => Ok(false),
        _ => Err(AppError::validation(format!(
            "{field} must be \"true\" or \"false\""
        ))),
    }
}

async fn replace_tags(
    tx: &mut sqlx::SqliteConnection,
    game_id: &str,
    tags: &[String],
) -> AppResult<()> {
    sqlx::query("DELETE FROM game_tags WHERE game_id = ?")
        .bind(game_id)
        .execute(&mut *tx)
        .await?;
    for (i, tag) in tags.iter().enumerate() {
        sqlx::query("INSERT INTO game_tags (game_id, tag, position) VALUES (?, ?, ?)")
            .bind(game_id)
            .bind(tag)
            .bind(i as i64)
            .execute(&mut *tx)
            .await?;
    }
    Ok(())
}

async fn extract_bundle(
    state: &AppState,
    game_id: &str,
    bytes: Vec<u8>,
) -> AppResult<(BundleMeta, std::path::PathBuf)> {
    let staging = state.storage.staging_dir(game_id);
    let dest = staging.clone();
    let meta =
        tokio::task::spawn_blocking(move || bundle::validate_and_extract(&bytes, &dest)).await??;
    Ok((meta, staging))
}

pub struct NewGame {
    /// `None` → fall back to `name` from game.json.
    pub title: Option<String>,
    pub description: String,
    pub tags: Vec<String>,
    pub published: bool,
    /// F004: version 1's release notes (already parsed with `versions::parse_notes`).
    pub notes: String,
}

/// Validate + extract a bundle and insert a new game. Returns the new game id.
pub async fn create_game_record(
    state: &AppState,
    owner_id: &str,
    new: NewGame,
    bundle_bytes: Vec<u8>,
    thumbnail: Option<(Vec<u8>, &'static str)>,
) -> AppResult<String> {
    let id = uuid::Uuid::new_v4().to_string();
    let game_dir = state.storage.game_dir(&id);
    let published = new.published;
    let result: AppResult<()> = async {
        let (meta, staging) = extract_bundle(state, &id, bundle_bytes).await?;
        let title = match new.title {
            Some(t) => t,
            None => validate_title(meta.name.as_deref().unwrap_or(""))
                .map_err(|_| AppError::validation("title is required"))?,
        };
        tokio::fs::rename(&staging, state.storage.version_dir(&id, 1)).await?;

        let now = now_rfc3339();
        let mut tx = state.db.begin().await?;
        sqlx::query(
            "INSERT INTO games (id, owner_id, title, description, published, version, entry, \
             width, height, score_order, score_format, score_label, actions_json, \
             controls_hint, created_at, updated_at, first_published_at) \
             VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(owner_id)
        .bind(&title)
        .bind(&new.description)
        .bind(new.published as i64)
        .bind(&meta.entry)
        .bind(meta.width)
        .bind(meta.height)
        .bind(&meta.leaderboard.order)
        .bind(&meta.leaderboard.format)
        .bind(&meta.leaderboard.label)
        .bind(meta.actions_json())
        .bind(&meta.controls_hint)
        .bind(&now)
        .bind(&now)
        .bind(new.published.then_some(&now))
        .execute(&mut *tx)
        .await?;
        replace_tags(&mut tx, &id, &new.tags).await?;
        sync_achievements(&mut tx, &id, &meta.achievements).await?;
        insert_version_row(&mut tx, &id, 1, &new.notes, &now).await?;
        if new.published {
            activity::record_game_published(&mut tx, &id, owner_id, 1).await;
            // F007 L2: queued with the publish; fanned out in the background after commit.
            crate::notifications::queue_game_published(&mut tx, &id, owner_id, &now).await?;
        }
        tx.commit().await?;
        Ok(())
    }
    .await;
    if let Err(e) = result {
        let _ = tokio::fs::remove_dir_all(&game_dir).await;
        return Err(e);
    }
    if published {
        // F007 L2: published at creation is the first publish; followers are notified in the
        // background after the commit.
        state.fan_out.kick(&state.db);
    }

    if let Some((bytes, ext)) = thumbnail {
        save_thumbnail(state, &id, &bytes, ext).await?;
    }
    Ok(id)
}

async fn save_thumbnail(state: &AppState, game_id: &str, bytes: &[u8], ext: &str) -> AppResult<()> {
    let dir = state.storage.thumbnails_dir();
    state
        .storage
        .replace_image(&dir, game_id, ext, bytes)
        .await?;
    sqlx::query(
        "UPDATE games SET thumbnail_ext = ?, thumbnail_version = thumbnail_version + 1, \
         updated_at = ? WHERE id = ?",
    )
    .bind(ext)
    .bind(now_rfc3339())
    .bind(game_id)
    .execute(&state.db)
    .await?;
    Ok(())
}

fn check_bundle_size(bytes: &[u8]) -> AppResult<()> {
    if bytes.len() > bundle::MAX_COMPRESSED {
        return Err(AppError::PayloadTooLarge(
            "Bundle must be at most 50MB".into(),
        ));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ListQuery {
    pub q: Option<String>,
    pub tag: Option<String>,
    pub owner: Option<String>,
    pub sort: Option<String>,
    pub page: Option<String>,
    pub per_page: Option<String>,
}

/// An optional integer query value: absent or blank → `default`; otherwise it must parse as an
/// `i64`, else 400 `bad_request` `{name} must be an integer`. F033: also used by search tags.
pub(crate) fn parse_int(v: Option<&str>, name: &str, default: i64) -> AppResult<i64> {
    match v.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(default),
        Some(s) => s
            .parse::<i64>()
            .map_err(|_| AppError::BadRequest(format!("{name} must be an integer"))),
    }
}

/// Highest `page` any offset-paged list accepts; larger values are clamped to it (as
/// `page < 1` is clamped to 1). With `perPage <= 100` the offset stays far below `i64::MAX`.
pub const MAX_PAGE: i64 = 1_000_000;

pub fn parse_paging(
    page: Option<&str>,
    per_page: Option<&str>,
    default_per: i64,
) -> AppResult<(i64, i64)> {
    let page = parse_int(page, "page", 1)?.clamp(1, MAX_PAGE);
    let per = parse_int(per_page, "perPage", default_per)?.clamp(1, 100);
    Ok((page, per))
}

/// SQL `OFFSET` for a 1-based `page`. Saturates instead of overflowing, so it is safe even
/// for values that did not come through `parse_paging`.
pub fn page_offset(page: i64, per_page: i64) -> i64 {
    page.max(1)
        .saturating_sub(1)
        .saturating_mul(per_page.max(0))
}

fn like_pattern(s: &str) -> String {
    like_contains(s)
}

/// F049: [`GAME_SELECT`] driven from the FTS candidates: its `FROM games g JOIN users u` becomes
/// `FROM {GAMES_FTS_FROM} CROSS JOIN users u`, so the plan is always the FTS scan, then `g` by
/// rowid, then `u` by primary key.
pub static GAME_SELECT_FTS: LazyLock<String> = LazyLock::new(|| {
    let fts_from = format!("FROM {} CROSS JOIN users u", fts::GAMES_FTS_FROM);
    let out = GAME_SELECT.replacen("FROM games g JOIN users u", &fts_from, 1);
    assert_ne!(out, GAME_SELECT, "GAME_SELECT's FROM clause changed");
    out
});

/// F049: the FTS page as a deferred join. The inner statement drives from the FTS candidates
/// with today's terms, sorts only narrow rows (the rowid and the order keys) and takes the page,
/// with `COUNT(*) OVER ()` (every match is sorted anyway, so a full page gets its `total` without
/// running the match a second time). The outer statement loads [`GAME_SELECT`]'s columns for the
/// page's rows by rowid and applies the same order again (every order ends with `g.id`, so it is
/// total). Binds: the filter binds, the order binds, limit, offset, then the order binds again.
fn fts_page_sql(where_sql: &str, order: &str) -> String {
    // `TRENDING_ORDER` sorts by `GAME_SELECT`'s `plays_week` alias.
    let plays_week = if order == TRENDING_ORDER {
        ", COALESCE((SELECT tr.plays_week FROM game_trending tr WHERE tr.game_id = g.id), 0) \
           AS plays_week"
    } else {
        ""
    };
    let inner = format!(
        "SELECT g.rowid AS fts_rowid, COUNT(*) OVER () AS fts_total{plays_week} \
         FROM {} {where_sql} ORDER BY {order} LIMIT ? OFFSET ?",
        fts::GAMES_FTS_FROM
    );
    let select = GAME_SELECT
        .replacen(
            "FROM games g JOIN users u",
            &format!(
                "FROM ({inner}) p CROSS JOIN games g ON g.rowid = p.fts_rowid CROSS JOIN users u"
            ),
            1,
        )
        .replacen("SELECT ", "SELECT p.fts_total, ", 1);
    format!("{select} ORDER BY {order}")
}

/// The list filter of one `GET /api/games` request (or the `GET /api/search` games count).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListFilter {
    /// F049: `q` is [`fts::eligible`], so the statements drive from `games_fts`.
    pub fts: bool,
    /// `WHERE …` over the `g` alias (with `fts`, its first term is `games_fts MATCH ?`).
    pub where_sql: String,
    pub binds: Vec<String>,
}

impl ListFilter {
    /// The `FROM` of the count statements: `games g`, or [`fts::GAMES_FTS_FROM`].
    pub fn from_sql(&self) -> &'static str {
        if self.fts {
            fts::GAMES_FTS_FROM
        } else {
            "games g"
        }
    }

    /// The page's `SELECT … FROM …`: [`GAME_SELECT`], or [`GAME_SELECT_FTS`].
    pub fn select_sql(&self) -> &'static str {
        if self.fts {
            GAME_SELECT_FTS.as_str()
        } else {
            GAME_SELECT
        }
    }

    /// The page statement `list_page` runs. Without FTS: `{GAME_SELECT} {where} ORDER BY {order}
    /// LIMIT ? OFFSET ?` (today's). With FTS: the deferred join of [`fts_page_sql`], whose rows
    /// also carry `fts_total`; bind the order binds a second time after limit and offset
    /// ([`ListFilter::page_binds`]).
    pub fn page_sql(&self, order: &str) -> String {
        if self.fts {
            fts_page_sql(&self.where_sql, order)
        } else {
            format!(
                "{GAME_SELECT} {} ORDER BY {order} LIMIT ? OFFSET ?",
                self.where_sql
            )
        }
    }

    /// The binds of [`ListFilter::page_sql`], in order.
    pub fn page_binds(&self, order_binds: &[String], per_page: i64, offset: i64) -> Vec<PageBind> {
        let mut out: Vec<PageBind> = self
            .binds
            .iter()
            .chain(order_binds)
            .map(|s| PageBind::Text(s.clone()))
            .collect();
        out.push(PageBind::Int(per_page));
        out.push(PageBind::Int(offset));
        if self.fts {
            out.extend(order_binds.iter().map(|s| PageBind::Text(s.clone())));
        }
        out
    }
}

/// One bind of [`ListFilter::page_sql`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PageBind {
    Text(String),
    Int(i64),
}

/// `WHERE` clause (over the `g` alias, no joins) and its binds for the list filters.
/// Each shape is index-backed (migration 0004): owner via `idx_games_owner_pub_new` after
/// resolving the username through `users.username_lower`, tag via `idx_game_tags_tag_game`.
/// F049: with an [`fts::eligible`] `q`, the first term is `games_fts MATCH ?` (bound to
/// [`fts::games_match`]) and today's terms follow unchanged and in the same order, so every
/// candidate is re-checked with the F033 `LIKE` predicate. Otherwise the output is today's.
pub fn list_filter(query: &ListQuery, viewer: Option<&str>) -> AppResult<ListFilter> {
    let mut conds: Vec<&str> = Vec::new();
    let mut binds: Vec<String> = Vec::new();
    let q = query.q.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let use_fts = q.is_some_and(fts::eligible);
    if let Some(q) = q.filter(|_| use_fts) {
        conds.push("games_fts MATCH ?");
        binds.push(fts::games_match(q));
    }
    let tag = query
        .tag
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    // With a tag, drive the query from the tag's games (`+` keeps SQLite from walking the
    // whole published index instead and probing each game against the tag list).
    let published = if tag.is_some() {
        "+g.published = 1"
    } else {
        "g.published = 1"
    };

    match query
        .owner
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some("me") => {
            let uid = viewer.ok_or_else(AppError::unauthorized)?;
            conds.push("g.owner_id = ?");
            binds.push(uid.to_string());
        }
        Some(username) => {
            conds.push("g.owner_id = (SELECT id FROM users WHERE username_lower = ?)");
            binds.push(username.to_ascii_lowercase());
            conds.push("g.published = 1");
        }
        None => conds.push(published),
    }
    if let Some(tag) = tag {
        conds.push("g.id IN (SELECT t.game_id FROM game_tags t WHERE t.tag = ?)");
        binds.push(tag.to_lowercase());
    }
    if let Some(q) = q {
        conds.push(
            "(g.title LIKE ? ESCAPE '\\' OR g.description LIKE ? ESCAPE '\\' OR EXISTS \
             (SELECT 1 FROM game_tags t WHERE t.game_id = g.id AND t.tag LIKE ? ESCAPE '\\'))",
        );
        let pat = like_pattern(q);
        binds.push(pat.clone());
        binds.push(pat.clone());
        binds.push(pat.to_lowercase());
    }
    // F032: `sort=updated` lists only games with a bundle replace (F004). Repeating the
    // partial index's `WHERE` term lets `idx_games_pub_updated` serve the page, and the count
    // query shares this clause, so `total` only counts updated games.
    if query.sort.as_deref().map(str::trim) == Some("updated") {
        conds.push("g.last_updated_at IS NOT NULL");
    }
    Ok(ListFilter {
        fts: use_fts,
        where_sql: format!("WHERE {}", conds.join(" AND ")),
        binds,
    })
}

/// F003 `sort=trending` order (needs `GAME_SELECT`'s `plays_week` alias).
pub const TRENDING_ORDER: &str = "COALESCE((SELECT tr.score FROM game_trending tr WHERE tr.game_id = g.id), 0) DESC, \
     plays_week DESC, g.plays DESC, g.created_at DESC, g.id";

/// `ORDER BY` for `sort`; each matches an index of migration 0004 column for column.
pub fn list_order(sort: Option<&str>) -> AppResult<&'static str> {
    Ok(match sort.map(str::trim).unwrap_or("") {
        "" | "new" => "g.created_at DESC, g.id",
        "popular" => "g.plays DESC, g.created_at DESC, g.id",
        "favorites" => "g.favorites_count DESC, g.created_at DESC, g.id",
        // Bayesian-style average: pulls games with few ratings toward a prior of 3.0 (weight
        // 2). `rating_score` is the generated column (rating_sum + 6.0) / (rating_count + 2.0).
        "top" => "g.rating_score DESC, g.rating_count DESC, g.created_at DESC, g.id",
        // F003: snapshot score, then `plays_week` (the GAME_SELECT alias), then all-time plays.
        "trending" => TRENDING_ORDER,
        // F032: newest bundle replace first (`list_filter` drops games never updated).
        "updated" => "g.last_updated_at DESC, g.id",
        // F033: the tiers need binds, so `list_games` swaps in [`RELEVANCE_ORDER`] when `q` is
        // non-empty; without `q` the order is exactly `new`.
        "relevance" => "g.created_at DESC, g.id",
        other => {
            return Err(AppError::BadRequest(format!(
                "Unknown sort '{other}' (expected new, popular, top, favorites, trending, updated \
                 or relevance)"
            )));
        }
    })
}

/// F033 `sort=relevance` with a non-empty `q` (ARCHITECTURE § F033 additions). Four binds, in
/// order: `like_escape(q)`, `like_prefix(q)`, `like_contains(q)`, `like_contains(q)` lowercased.
pub const RELEVANCE_ORDER: &str = "CASE WHEN g.title LIKE ? ESCAPE '\\' THEN 0 \
     WHEN g.title LIKE ? ESCAPE '\\' THEN 1 \
     WHEN g.title LIKE ? ESCAPE '\\' THEN 2 \
     WHEN EXISTS (SELECT 1 FROM game_tags t WHERE t.game_id = g.id \
                  AND t.tag LIKE ? ESCAPE '\\') THEN 3 \
     ELSE 4 END, \
     g.plays DESC, g.created_at DESC, g.id";

/// The `ORDER BY` and its binds for `list_games`: [`RELEVANCE_ORDER`] for `sort=relevance` with a
/// non-empty `q`, else [`list_order`] (no binds).
pub fn list_order_with_binds(query: &ListQuery) -> AppResult<(&'static str, Vec<String>)> {
    let order = list_order(query.sort.as_deref())?;
    let relevance = query.sort.as_deref().map(str::trim) == Some("relevance");
    match query.q.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(q) if relevance => Ok((
            RELEVANCE_ORDER,
            vec![
                like_escape(q),
                like_prefix(q),
                like_contains(q),
                like_contains(q).to_lowercase(),
            ],
        )),
        _ => Ok((order, Vec::new())),
    }
}

/// `GET /api/games`. Review 14 H1: with a non-empty `q` this is a search, so it takes a
/// `Limit::Search` token (the buckets shared with `/api/search*`; review 15 M1: the user's and
/// the IP's when signed in) before anything else and runs its statements under a search
/// permit ([`search::gated`]: 503 when busy).
pub async fn list_games(
    State(state): State<AppState>,
    viewer: MaybeAuthUser,
    ip: ClientIp,
    ApiQuery(query): ApiQuery<ListQuery>,
) -> AppResult<Json<Page<GameSummary>>> {
    let searching = query
        .q
        .as_deref()
        .map(str::trim)
        .is_some_and(|q| !q.is_empty());
    let limit_key = if searching {
        Some(search::check_limit(&state, &viewer, &ip)?)
    } else {
        None
    };
    let (page, per_page) = parse_paging(query.page.as_deref(), query.per_page.as_deref(), 24)?;
    let filter = list_filter(&query, viewer.id())?;
    let (order, order_binds) = list_order_with_binds(&query)?;
    let work = list_page(
        state.clone(),
        ListPlan {
            page,
            per_page,
            filter,
            order,
            order_binds,
        },
    );
    let page = match limit_key {
        Some(key) => search::gated(&state, &key, work).await?,
        None => work.await?,
    };
    Ok(Json(page))
}

/// The validated statements of one `GET /api/games` page.
struct ListPlan {
    page: i64,
    per_page: i64,
    filter: ListFilter,
    order: &'static str,
    order_binds: Vec<String>,
}

async fn list_page(state: AppState, plan: ListPlan) -> AppResult<Page<GameSummary>> {
    let ListPlan {
        page,
        per_page,
        filter,
        order,
        order_binds,
    } = plan;
    if order == TRENDING_ORDER {
        trending::ensure_fresh(&state).await;
    }
    let binds = &filter.binds;
    let where_sql = &filter.where_sql;

    let sql = filter.page_sql(order);
    let offset = page_offset(page, per_page);
    let mut q = sqlx::query(&sql);
    // F033: the relevance binds follow the filter binds (the count query has none).
    for b in filter.page_binds(&order_binds, per_page, offset) {
        q = match b {
            PageBind::Text(s) => q.bind(s),
            PageBind::Int(i) => q.bind(i),
        };
    }
    let rows = q.fetch_all(&state.db).await?;
    let items = rows
        .iter()
        .map(|r| game_row_from_row(r).map(|g| g.summary()))
        .collect::<Result<Vec<_>, _>>()?;

    // A short non-empty page (or a short first page) already gives the total; only count
    // when the page is full or past the end.
    let n = items.len() as i64;
    let total = if n < per_page && (n > 0 || page == 1) {
        offset + n
    } else if let Some(first) = rows.first().filter(|_| filter.fts) {
        // F049: the FTS page carries the filtered row count, so the phrase isn't evaluated a
        // second time.
        first.try_get::<i64, _>("fts_total")?
    } else {
        let count_sql = format!("SELECT COUNT(*) FROM {} {where_sql}", filter.from_sql());
        let mut cq = sqlx::query_scalar::<_, i64>(&count_sql);
        for b in binds {
            cq = cq.bind(b);
        }
        cq.fetch_one(&state.db).await?
    };

    Ok(Page {
        items,
        total,
        page,
        per_page,
    })
}

pub async fn get_game(
    State(state): State<AppState>,
    viewer: MaybeAuthUser,
    ApiPath(id): ApiPath<String>,
) -> AppResult<Json<Game>> {
    Ok(Json(build_game(&state, &id, viewer.id()).await?))
}

pub async fn create_game(
    State(state): State<AppState>,
    user: AuthUser,
    ApiMultipart(mut multipart): ApiMultipart,
) -> AppResult<(StatusCode, Json<Game>)> {
    limit_user(&state, Limit::Upload, &user.id)?;
    let mut title: Option<String> = None;
    let mut description = String::new();
    let mut tags = Vec::new();
    let mut published = true;
    let mut bundle_bytes: Option<Vec<u8>> = None;
    let mut thumbnail: Option<Vec<u8>> = None;
    let mut notes = String::new();

    while let Some(field) = multipart.next_field().await? {
        let name = field.name().unwrap_or("").to_string();
        match name.as_str() {
            "notes" => notes = versions::read_notes_field(field).await?,
            "title" => {
                let t = field.text().await?;
                if !t.trim().is_empty() {
                    title = Some(validate_title(&t)?);
                }
            }
            "description" => description = validate_description(&field.text().await?)?,
            "tags" => tags = parse_tags_csv(&field.text().await?)?,
            "published" => published = parse_bool_field(&field.text().await?, "published")?,
            "bundle" => {
                let b = field.bytes().await?;
                check_bundle_size(&b)?;
                bundle_bytes = Some(b.to_vec());
            }
            "thumbnail" => {
                let b = field.bytes().await?;
                if !b.is_empty() {
                    thumbnail = Some(b.to_vec());
                }
            }
            _ => {}
        }
    }

    let bundle_bytes = bundle_bytes
        .filter(|b| !b.is_empty())
        .ok_or_else(|| AppError::validation("bundle (zip) is required"))?;
    let thumbnail = match thumbnail {
        Some(b) => {
            let ext = validate_image(&b, "thumbnail")?;
            Some((b, ext))
        }
        None => None,
    };

    let new = NewGame {
        title,
        description,
        tags,
        published,
        notes,
    };
    let id = create_game_record(&state, &user.id, new, bundle_bytes, thumbnail).await?;
    let game = build_game(&state, &id, Some(&user.id)).await?;
    Ok((StatusCode::CREATED, Json(game)))
}

#[derive(Deserialize)]
pub struct UpdateGameBody {
    pub title: Option<String>,
    pub description: Option<String>,
    pub tags: Option<Vec<String>>,
    pub published: Option<bool>,
}

pub async fn update_game(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(id): ApiPath<String>,
    ApiJson(body): ApiJson<UpdateGameBody>,
) -> AppResult<Json<Game>> {
    let game = fetch_owned_game(&state, &id, &user.id).await?;

    let title = body.title.as_deref().map(validate_title).transpose()?;
    let description = body
        .description
        .as_deref()
        .map(validate_description)
        .transpose()?;
    let tags = body.tags.map(normalise_tags).transpose()?;

    let mut tx = state.db.begin().await?;
    sqlx::query(
        "UPDATE games SET title = ?, description = ?, published = ?, updated_at = ? WHERE id = ?",
    )
    .bind(title.unwrap_or(game.title))
    .bind(description.unwrap_or(game.description))
    .bind(body.published.unwrap_or(game.published) as i64)
    .bind(now_rfc3339())
    .bind(&id)
    .execute(&mut *tx)
    .await?;
    if let Some(tags) = tags {
        replace_tags(&mut tx, &id, &tags).await?;
    }
    // F002: the first publish (ever) emits `gamePublished`; re-publishing never does.
    let mut first_publish = false;
    if body.published == Some(true) && !game.published {
        let first = sqlx::query(
            "UPDATE games SET first_published_at = ? \
             WHERE id = ? AND published = 1 AND first_published_at IS NULL",
        )
        .bind(now_rfc3339())
        .bind(&id)
        .execute(&mut *tx)
        .await?;
        if first.rows_affected() == 1 {
            activity::record_game_published(&mut tx, &id, &game.owner_id, game.version).await;
            crate::notifications::queue_game_published(
                &mut tx,
                &id,
                &game.owner_id,
                &now_rfc3339(),
            )
            .await?;
            first_publish = true;
        }
    }
    tx.commit().await?;
    // F041: an unpublished or retitled game stops (or changes) its link preview at once.
    state.previews.clear();
    if first_publish {
        // F007 L2: in the background after the commit (resumable via notification_fanouts).
        state.fan_out.kick(&state.db);
    }

    Ok(Json(build_game(&state, &id, Some(&user.id)).await?))
}

pub async fn upload_bundle(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(id): ApiPath<String>,
    ApiMultipart(mut multipart): ApiMultipart,
) -> AppResult<Json<Game>> {
    let game = fetch_owned_game(&state, &id, &user.id).await?;
    limit_user(&state, Limit::Upload, &user.id)?;
    let mut bundle_bytes = None;
    let mut notes = String::new();
    let mut expected_version: Option<i64> = None;
    // F004: `notes` and `expectedVersion` are validated here, before the claim/extraction.
    while let Some(field) = multipart.next_field().await? {
        match field.name() {
            Some("bundle") => {
                let b = field.bytes().await?;
                check_bundle_size(&b)?;
                bundle_bytes = Some(b.to_vec());
            }
            Some("notes") => notes = versions::read_notes_field(field).await?,
            Some("expectedVersion") => {
                expected_version = Some(versions::parse_positive(
                    &field.text().await?,
                    "expectedVersion",
                )?);
            }
            _ => {}
        }
    }
    let bytes = bundle_bytes
        .filter(|b| !b.is_empty())
        .ok_or_else(|| AppError::validation("bundle (zip) is required"))?;

    // R1: one replace per game at a time. A concurrent replace (or one that started from a
    // version that is no longer current) gets 409 and never touches the live files.
    let conflict = || AppError::Conflict("The game was updated concurrently; please retry".into());
    let _claim = state.bundle_locks.try_claim(&id).ok_or_else(conflict)?;
    state.bundle_locks.after_claim().await;
    let current: Option<i64> = sqlx::query_scalar("SELECT version FROM games WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?;
    let old_version = match current {
        Some(v) if expected_version.is_some_and(|ev| ev != v) => {
            return Err(AppError::Conflict(format!(
                "The game is at v{v}; reload and retry"
            )));
        }
        Some(v) if v == game.version => v,
        Some(_) => return Err(conflict()),
        None => return Err(AppError::not_found("Game")),
    };

    // Extract into a unique staging dir; only this request (holding the claim) may then
    // create `v{new}`.
    let (meta, staging) = extract_bundle(&state, &id, bytes).await?;
    let new_version = old_version + 1;
    let new_dir = state.storage.version_dir(&id, new_version);
    // A leftover `v{new}` can only come from a crashed earlier attempt (it never went live).
    let _ = tokio::fs::remove_dir_all(&new_dir).await;
    if let Err(e) = tokio::fs::rename(&staging, &new_dir).await {
        let _ = tokio::fs::remove_dir_all(&staging).await;
        return Err(e.into());
    }

    let res: AppResult<bool> = async {
        // One timestamp for `updated_at`, the version row and `last_updated_at`.
        let now = now_rfc3339();
        let mut tx = state.db.begin().await?;
        // N10: `published` is read inside the transaction (the owner may have unpublished
        // since the request read the game); it decides `last_updated_at` and `gameUpdated`.
        let published: Option<bool> = sqlx::query_scalar(
            "UPDATE games SET version = ?, entry = ?, width = ?, height = ?, score_order = ?, \
             score_format = ?, score_label = ?, actions_json = ?, controls_hint = ?, \
             updated_at = ? WHERE id = ? AND version = ? \
             RETURNING published",
        )
        .bind(new_version)
        .bind(&meta.entry)
        .bind(meta.width)
        .bind(meta.height)
        .bind(&meta.leaderboard.order)
        .bind(&meta.leaderboard.format)
        .bind(&meta.leaderboard.label)
        .bind(meta.actions_json())
        .bind(&meta.controls_hint)
        .bind(&now)
        .bind(&id)
        .bind(old_version)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(published) = published else {
            return Ok(false);
        };
        sync_achievements(&mut tx, &id, &meta.achievements).await?;
        insert_version_row(&mut tx, &id, new_version, &notes, &now).await?;
        if published {
            sqlx::query("UPDATE games SET last_updated_at = ? WHERE id = ?")
                .bind(&now)
                .bind(&id)
                .execute(&mut *tx)
                .await?;
            activity::record_game_updated(&mut tx, &id, &game.owner_id, new_version).await;
        }
        tx.commit().await?;
        Ok(true)
    }
    .await;
    match res {
        Ok(true) => {
            // Only after the commit: the old version is no longer referenced.
            let _ = tokio::fs::remove_dir_all(state.storage.version_dir(&id, old_version)).await;
            // L4: a changed `leaderboard.order` only marked the game's bests stale (boards use
            // the fallback meanwhile); they are rebuilt outside the replace transaction.
            if meta.leaderboard.order != game.leaderboard.order {
                crate::bests::spawn_rebuild(&state);
            }
        }
        Ok(false) => {
            let _ = tokio::fs::remove_dir_all(&new_dir).await;
            return Err(conflict());
        }
        Err(e) => {
            let _ = tokio::fs::remove_dir_all(&new_dir).await;
            return Err(e);
        }
    }

    Ok(Json(build_game(&state, &id, Some(&user.id)).await?))
}

/// F013 `GET /api/games/{id}/bundle` (owner only): the current version's stored files as a
/// zip. Never takes the R1 `bundle_locks` claim, so it can't make a replace fail; a replace
/// that lands during the build turns into a 409 here instead.
pub async fn download_bundle(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(id): ApiPath<String>,
) -> AppResult<Response> {
    let game = fetch_owned_game(&state, &id, &user.id).await?;
    limit_user(&state, Limit::BundleDownload, &user.id)?;
    let Ok(permit) = state.export_slots.clone().try_acquire_owned() else {
        let mut res = AppError::ServiceUnavailable(
            "The server is busy preparing downloads; try again shortly".into(),
        )
        .into_response();
        res.headers_mut()
            .insert(header::RETRY_AFTER, HeaderValue::from(5u32));
        return Ok(res);
    };

    let version = game.version;
    let created_at: Option<String> = sqlx::query_scalar(
        "SELECT created_at FROM game_versions WHERE game_id = ? AND version = ?",
    )
    .bind(&id)
    .bind(version)
    .fetch_optional(&state.db)
    .await?;
    let date = created_at
        .as_deref()
        .and_then(export::zip_date)
        .or_else(|| export::zip_date(&game.updated_at))
        .unwrap_or_default();
    let dir = state.storage.version_dir(&id, version);
    let built = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        export::build_bundle_zip(&dir, date)
    })
    .await?;

    let now: Option<i64> = sqlx::query_scalar("SELECT version FROM games WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?;
    let conflict =
        || AppError::Conflict("The game was updated while preparing the download; retry".into());
    match now {
        None => return Err(AppError::not_found("Game")),
        Some(v) if v != version => return Err(conflict()),
        Some(_) => {}
    }
    let bytes = match built {
        Ok(b) => b,
        Err(ExportError::Vanished) => return Err(conflict()),
        Err(ExportError::TooLarge) => {
            return Err(AppError::PayloadTooLarge(
                "The bundle is too large to download".into(),
            ));
        }
        Err(e) => return Err(AppError::Internal(format!("export: {e}"))),
    };

    let disposition = format!(
        "attachment; filename=\"{}-v{version}.zip\"",
        export::download_slug(&game.title)
    );
    let headers = [
        (
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/zip"),
        ),
        (
            header::CONTENT_DISPOSITION,
            HeaderValue::from_str(&disposition)
                .map_err(|e| AppError::Internal(format!("header: {e}")))?,
        ),
        (
            HeaderName::from_static(GAME_VERSION_HEADER),
            HeaderValue::from(version),
        ),
        (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        (
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ),
        (header::CONTENT_LENGTH, HeaderValue::from(bytes.len())),
    ];
    Ok((headers, bytes).into_response())
}

pub async fn upload_thumbnail(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(id): ApiPath<String>,
    ApiMultipart(mut multipart): ApiMultipart,
) -> AppResult<Json<Game>> {
    fetch_owned_game(&state, &id, &user.id).await?;
    limit_user(&state, Limit::Image, &user.id)?;
    let mut thumb = None;
    while let Some(field) = multipart.next_field().await? {
        if field.name() == Some("thumbnail") {
            thumb = Some(field.bytes().await?);
        }
    }
    let bytes = thumb
        .filter(|b| !b.is_empty())
        .ok_or_else(|| AppError::validation("thumbnail file is required"))?;
    let ext = validate_image(&bytes, "thumbnail")?;
    save_thumbnail(&state, &id, &bytes, ext).await?;
    Ok(Json(build_game(&state, &id, Some(&user.id)).await?))
}

pub async fn delete_game(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(id): ApiPath<String>,
) -> AppResult<StatusCode> {
    fetch_owned_game(&state, &id, &user.id).await?;
    remove_game(&state, &id).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Delete a game row (cascades) and its files.
pub async fn remove_game(state: &AppState, id: &str) -> AppResult<()> {
    // F005: the screenshot rows cascade; collect their ids first to remove the files.
    let shots: Vec<(String,)> = sqlx::query_as("SELECT id FROM screenshots WHERE game_id = ?")
        .bind(id)
        .fetch_all(&state.db)
        .await?;
    sqlx::query("DELETE FROM games WHERE id = ?")
        .bind(id)
        .execute(&state.db)
        .await?;
    // F041: the game (and a post's or collection's image of it) stops previewing at once.
    state.previews.clear();
    for (sid,) in &shots {
        crate::screenshots::remove_screenshot_files(&state.storage, sid).await;
    }
    let _ = tokio::fs::remove_dir_all(state.storage.game_dir(id)).await;
    let thumbs = state.storage.thumbnails_dir();
    state.storage.remove_images(&thumbs, id).await;
    Ok(())
}

#[derive(Serialize)]
pub struct PlaysResponse {
    pub plays: i64,
}

/// POST /api/games/{id}/play. Rate limited (`Limit::Play`, per user or IP), and at most one
/// play per (game, viewer) is counted per [`crate::ratelimit::PLAY_DEDUPE_WINDOW`] (10 min); a deduplicated call still
/// returns 200 with the current count.
pub async fn record_play(
    State(state): State<AppState>,
    viewer: MaybeAuthUser,
    ip: ClientIp,
    ApiPath(id): ApiPath<String>,
) -> AppResult<Json<PlaysResponse>> {
    let key = key_for(viewer.id(), &ip);
    state.limiter.check(Limit::Play, &key)?;
    fetch_visible_game(&state, &id, viewer.id()).await?;
    if !state.play_dedupe.should_count(&id, &key) {
        // F043: a deduplicated play still moves the caller's history forward (best effort).
        if let Some(uid) = viewer.id() {
            history::record_history(&state, uid, &id, &now_rfc3339()).await;
        }
        let plays: i64 = sqlx::query_scalar("SELECT plays FROM games WHERE id = ?")
            .bind(&id)
            .fetch_optional(&state.db)
            .await?
            .ok_or_else(|| AppError::not_found("Game"))?;
        return Ok(Json(PlaysResponse { plays }));
    }
    let now = chrono::Utc::now();
    let now_s = now.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let res: AppResult<i64> = async {
        let mut tx = state.db.begin().await?;
        let plays: i64 =
            sqlx::query_scalar("UPDATE games SET plays = plays + 1 WHERE id = ? RETURNING plays")
                .bind(&id)
                .fetch_optional(&mut *tx)
                .await?
                .ok_or_else(|| AppError::not_found("Game"))?;
        sqlx::query(
            "INSERT INTO play_events (game_id, user_id, day, created_at, viewer_key) \
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(viewer.id())
        .bind(now.format("%Y-%m-%d").to_string())
        .bind(&now_s)
        .bind(trending::viewer_key(&state.config, viewer.id(), &ip.0))
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(plays)
    }
    .await;
    match res {
        Ok(plays) => {
            // F043: after the commit, best effort.
            if let Some(uid) = viewer.id() {
                history::record_history(&state, uid, &id, &now_s).await;
            }
            Ok(Json(PlaysResponse { plays }))
        }
        Err(e) => {
            state.play_dedupe.forget(&id, &key);
            Err(e)
        }
    }
}

#[derive(Deserialize)]
pub struct RatingBody {
    pub score: f64,
}

async fn rating_response(
    state: &AppState,
    game_id: &str,
    user_id: &str,
) -> AppResult<Json<serde_json::Value>> {
    let row = sqlx::query(
        "UPDATE games SET \
           rating_sum = (SELECT COALESCE(SUM(score), 0) FROM ratings WHERE game_id = ?1), \
           rating_count = (SELECT COUNT(*) FROM ratings WHERE game_id = ?1) \
         WHERE id = ?1 RETURNING rating_sum, rating_count",
    )
    .bind(game_id)
    .fetch_one(&state.db)
    .await?;
    let sum: i64 = row.try_get("rating_sum")?;
    let count: i64 = row.try_get("rating_count")?;
    let mine = my_rating(state, game_id, Some(user_id)).await?;
    Ok(Json(json!({
        "ratingAvg": rating_avg(sum, count),
        "ratingCount": count,
        "myRating": mine,
    })))
}

pub async fn put_rating(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(id): ApiPath<String>,
    ApiJson(body): ApiJson<RatingBody>,
) -> AppResult<Json<serde_json::Value>> {
    fetch_visible_game(&state, &id, Some(&user.id)).await?;
    let s = body.score;
    if !s.is_finite() || s.fract() != 0.0 || !(1.0..=5.0).contains(&s) {
        return Err(AppError::validation("score must be an integer from 1 to 5"));
    }
    let now = now_rfc3339();
    sqlx::query(
        "INSERT INTO ratings (user_id, game_id, score, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?) \
         ON CONFLICT (user_id, game_id) DO UPDATE SET score = excluded.score, \
         updated_at = excluded.updated_at",
    )
    .bind(&user.id)
    .bind(&id)
    .bind(s as i64)
    .bind(&now)
    .bind(&now)
    .execute(&state.db)
    .await?;
    rating_response(&state, &id, &user.id).await
}

pub async fn delete_rating(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(id): ApiPath<String>,
) -> AppResult<Json<serde_json::Value>> {
    fetch_visible_game(&state, &id, Some(&user.id)).await?;
    sqlx::query("DELETE FROM ratings WHERE user_id = ? AND game_id = ?")
        .bind(&user.id)
        .bind(&id)
        .execute(&state.db)
        .await?;
    rating_response(&state, &id, &user.id).await
}

// ---------------------------------------------------------------------------
// Preview token
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewTokenResponse {
    pub token: String,
    pub expires_at: String,
}

/// POST /api/games/{id}/preview-token (owner only): short-lived token for `/play/{id}?token=`.
pub async fn preview_token(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(id): ApiPath<String>,
) -> AppResult<Json<PreviewTokenResponse>> {
    let game = fetch_owned_game(&state, &id, &user.id).await?;
    let (token, exp) =
        crate::auth::create_preview_token(&state.config.jwt_secret, &user.id, &game.id)?;
    let expires_at = chrono::DateTime::from_timestamp(exp, 0)
        .ok_or_else(|| AppError::Internal("preview token expiry out of range".into()))?
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    Ok(Json(PreviewTokenResponse { token, expires_at }))
}
