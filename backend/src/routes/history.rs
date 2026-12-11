//! F043 private play history (docs/API.md § F043 additions, docs/ARCHITECTURE.md § F043
//! additions): `GET`/`DELETE /api/users/me/history`, `DELETE /api/users/me/history/{gameId}`,
//! and [`record_history`], the best-effort write behind `POST /api/games/{id}/play`.
//!
//! History lives in `play_history`, separate from `play_events`, so removing a game or clearing
//! the list never changes plays, stats, trending, scores, achievements or saves. Every statement
//! is scoped to the caller's own `user_id`.

use std::collections::HashMap;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use serde::Serialize;

use crate::AppState;
use crate::auth::AuthUser;
use crate::error::{AppError, AppResult};
use crate::extract::{ApiPath, ApiQuery};
use crate::models::{GAME_SELECT, GameRow, GameSummary, Page, game_row_from_row};
use crate::routes::games::{page_offset, parse_paging};
use crate::routes::posts::PostsQuery;

pub const HISTORY_PER_PAGE_DEFAULT: i64 = 24;
pub const HISTORY_PER_PAGE_MAX: i64 = 48;

/// The monotonic upsert (`?1` user, `?2` game, `?3` now): `last_played_at` never moves back.
pub const RECORD_HISTORY_SQL: &str = "\
    INSERT INTO play_history (user_id, game_id, last_played_at) VALUES (?1, ?2, ?3) \
    ON CONFLICT (user_id, game_id) DO UPDATE SET last_played_at = excluded.last_played_at \
    WHERE excluded.last_played_at > play_history.last_played_at";

/// History page (`?1` caller id, `?2` limit, `?3` offset). `CROSS JOIN` keeps `play_history`
/// as the outer loop and `INDEXED BY` pins its index, so neither can change with statistics.
pub const HISTORY_PAGE_SQL: &str = "\
    SELECT h.game_id, h.last_played_at \
    FROM play_history h INDEXED BY idx_play_history_user_last \
    CROSS JOIN games g ON g.id = h.game_id \
    WHERE h.user_id = ?1 AND (g.published = 1 OR g.owner_id = ?1) \
    ORDER BY h.last_played_at DESC, h.game_id \
    LIMIT ?2 OFFSET ?3";

/// History total (`?1` caller id); skipped when page 1 returns fewer than `perPage` rows.
pub const HISTORY_COUNT_SQL: &str = "\
    SELECT COUNT(*) \
    FROM play_history h INDEXED BY idx_play_history_user_last \
    CROSS JOIN games g ON g.id = h.game_id \
    WHERE h.user_id = ?1 AND (g.published = 1 OR g.owner_id = ?1)";

/// The page's games (`?1` JSON array of game ids), mapped back in page order in Rust.
pub fn history_games_sql() -> String {
    format!("{GAME_SELECT} WHERE g.id IN (SELECT value FROM json_each(?1))")
}

/// `PlayHistoryItem` (API § F043 "Types").
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayHistoryItem {
    pub game: GameSummary,
    pub last_played_at: String,
    pub updated_since_played: bool,
}

/// `true` when the game has a `last_updated_at` later than the play (both `now_rfc3339()`
/// strings, so a string comparison orders them).
pub fn updated_since_played(game: &GameRow, last_played_at: &str) -> bool {
    game.last_updated_at
        .as_deref()
        .is_some_and(|u| u > last_played_at)
}

/// Record a signed-in play in the caller's history (best effort). Errors are logged and
/// swallowed, so a failing write never changes the play response.
pub async fn record_history(state: &AppState, user_id: &str, game_id: &str, now: &str) {
    if let Err(e) = sqlx::query(RECORD_HISTORY_SQL)
        .bind(user_id)
        .bind(game_id)
        .bind(now)
        .execute(&state.db)
        .await
    {
        tracing::warn!(game_id, error = %e, "play history write failed");
    }
}

/// `GET /api/users/me/history?page=&perPage=` (🔒): 401 → `page` → `perPage`.
pub async fn list_history(
    State(state): State<AppState>,
    user: AuthUser,
    ApiQuery(query): ApiQuery<PostsQuery>,
) -> AppResult<Json<Page<PlayHistoryItem>>> {
    let (page, per_page) = parse_paging(
        query.page.as_deref(),
        query.per_page.as_deref(),
        HISTORY_PER_PAGE_DEFAULT,
    )?;
    let per_page = per_page.clamp(1, HISTORY_PER_PAGE_MAX);
    let rows: Vec<(String, String)> = sqlx::query_as(HISTORY_PAGE_SQL)
        .bind(&user.id)
        .bind(per_page)
        .bind(page_offset(page, per_page))
        .fetch_all(&state.db)
        .await?;

    let total = if page == 1 && (rows.len() as i64) < per_page {
        rows.len() as i64
    } else {
        sqlx::query_scalar(HISTORY_COUNT_SQL)
            .bind(&user.id)
            .fetch_one(&state.db)
            .await?
    };

    let mut games: HashMap<String, GameRow> = HashMap::new();
    if !rows.is_empty() {
        let ids: Vec<&str> = rows.iter().map(|(id, _)| id.as_str()).collect();
        let ids_json =
            serde_json::to_string(&ids).map_err(|e| AppError::Internal(format!("json: {e}")))?;
        let game_rows = sqlx::query(&history_games_sql())
            .bind(ids_json)
            .fetch_all(&state.db)
            .await?;
        for r in &game_rows {
            let g = game_row_from_row(r)?;
            games.insert(g.id.clone(), g);
        }
    }

    let items = rows
        .into_iter()
        .filter_map(|(game_id, last_played_at)| {
            // A game deleted between the two reads is skipped.
            let g = games.get(&game_id)?;
            Some(PlayHistoryItem {
                updated_since_played: updated_since_played(g, &last_played_at),
                game: g.summary(),
                last_played_at,
            })
        })
        .collect();

    Ok(Json(Page {
        items,
        total,
        page,
        per_page,
    }))
}

/// `DELETE /api/users/me/history/{gameId}` (🔒): always 204, so it never says whether a game
/// exists. Only the caller's row can be touched.
pub async fn remove_history_item(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(game_id): ApiPath<String>,
) -> AppResult<StatusCode> {
    sqlx::query("DELETE FROM play_history WHERE user_id = ?1 AND game_id = ?2")
        .bind(&user.id)
        .bind(&game_id)
        .execute(&state.db)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `DELETE /api/users/me/history` (🔒): always 204.
pub async fn clear_history(State(state): State<AppState>, user: AuthUser) -> AppResult<StatusCode> {
    sqlx::query("DELETE FROM play_history WHERE user_id = ?1")
        .bind(&user.id)
        .execute(&state.db)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
