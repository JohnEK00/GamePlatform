//! F055 saved posts (docs/API.md § F055 additions, docs/ARCHITECTURE.md § F055 additions, spec
//! `docs/features/F055-saved-posts-and-comment-edits.md` Part A):
//! `PUT`/`DELETE /api/posts/{id}/save` and `GET /api/users/me/saved-posts`.
//!
//! A save is private to the saver: nothing here writes a notification, a feed or activity event
//! or a counter, no endpoint lists anyone else's saves, and handlers never log (user, post)
//! pairs. Saves are never refused by a block. `Post.saved` is set in
//! [`crate::routes::posts::posts_for`] ([`crate::routes::posts::MY_SAVES_SQL`]).

use std::collections::HashMap;

use axum::Json;
use axum::extract::State;
use serde::{Deserialize, Serialize};

use crate::AppState;
use crate::auth::AuthUser;
use crate::error::{AppError, AppResult};
use crate::extract::{ApiPath, ApiQuery};
use crate::models::now_rfc3339;
use crate::ratelimit::Limit;
use crate::routes::feed::{parse_cursor, parse_feed_limit};
use crate::routes::games::limit_user;
use crate::routes::posts::{POST_SELECT, Post, post_meta, posts_for};

/// Saves per user (spec § 0.3).
pub const SAVES_MAX: i64 = 1000;

/// `?1` user, `?2` post: step 1 of the save transaction (`BEGIN IMMEDIATE`).
pub const SAVE_EXISTS_SQL: &str = "SELECT 1 FROM post_saves INDEXED BY sqlite_autoindex_post_saves_1 WHERE user_id = ?1 AND post_id = ?2";

/// `?1` user: step 2, the [`SAVES_MAX`] cap.
pub const SAVE_COUNT_SQL: &str =
    "SELECT COUNT(*) FROM post_saves INDEXED BY idx_post_saves_user_id WHERE user_id = ?1";

/// `?1` user, `?2` post, `?3` now: step 3; 0 rows = the post is gone (404).
pub const SAVE_INSERT_SQL: &str = "INSERT INTO post_saves (user_id, post_id, created_at) \
     SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM posts INDEXED BY sqlite_autoindex_posts_1 WHERE id = ?2)";

/// `?1` user, `?2` post.
pub const UNSAVE_SQL: &str = "DELETE FROM post_saves WHERE user_id = ?1 AND post_id = ?2";

/// `?1` user, `?2` cursor (the last seen save id, or `i64::MAX` for the first page), `?3` limit
/// + 1: the caller's saves, newest first.
pub const SAVED_PAGE_SQL: &str = "SELECT s.id, s.post_id, s.created_at \
     FROM post_saves s INDEXED BY idx_post_saves_user_id \
     WHERE s.user_id = ?1 AND s.id < ?2 \
     ORDER BY s.id DESC \
     LIMIT ?3";

/// The posts of a page (`?1` JSON array of post ids): the feed's post batch form. Rows come back
/// in any order; [`list_saved_posts`] maps them to page order and skips missing posts.
pub fn saved_posts_batch_sql() -> String {
    format!("{POST_SELECT} WHERE p.id IN (SELECT value FROM json_each(?1))")
}

/// `PostSaveResponse`: the caller's save of that post after the request.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PostSaveResponse {
    pub saved: bool,
}

/// `SavedPost`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedPost {
    /// As the caller sees it (`saved: true`).
    pub post: Post,
    /// When the caller saved it (RFC3339 millis Z).
    pub saved_at: String,
}

/// `SavedPostsPage`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedPostsPage {
    /// Newest save first.
    pub items: Vec<SavedPost>,
    /// Opaque; `None` (null) when there are no more items.
    pub next_cursor: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct SavedPostsQuery {
    pub cursor: Option<String>,
    pub limit: Option<String>,
}

/// One [`SAVED_PAGE_SQL`] row: `(save id, post id, saved at)`.
pub type SavedRow = (i64, String, String);

/// The page of `rows` (fetched with `limit + 1`): the first `limit` rows, and `nextCursor` = the
/// last kept row's save id when a `limit + 1`th row exists, else `None`.
pub fn split_page(mut rows: Vec<SavedRow>, limit: i64) -> (Vec<SavedRow>, Option<String>) {
    let keep = usize::try_from(limit.max(0)).unwrap_or(usize::MAX);
    if rows.len() > keep {
        rows.truncate(keep);
        let next = rows.last().map(|(id, _, _)| id.to_string());
        (rows, next)
    } else {
        (rows, None)
    }
}

/// `PUT /api/posts/{id}/save` (🔒, idempotent), in the API § F055 order: auth (401) → unknown
/// post (404) → `Limit::PostSave` (429) → one `BEGIN IMMEDIATE` transaction: already saved →
/// 200 with nothing changed; [`SAVES_MAX`] reached → 422; the post deleted meanwhile → 404;
/// otherwise stored → `{ saved: true }`. Never refused by a block; allowed on your own posts.
pub async fn save_post(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(id): ApiPath<String>,
) -> AppResult<Json<PostSaveResponse>> {
    post_meta(&state, &id).await?;
    limit_user(&state, Limit::PostSave, &user.id)?;
    // Exists → count → insert in one write transaction, so two saves by one user serialise and
    // can't pass the cap together.
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    let exists: Option<i64> = sqlx::query_scalar(SAVE_EXISTS_SQL)
        .bind(&user.id)
        .bind(&id)
        .fetch_optional(&mut *tx)
        .await?;
    if exists.is_some() {
        // Idempotent: the save keeps its row (and so its place in the list). Dropping `tx`
        // rolls back a transaction that wrote nothing.
        return Ok(Json(PostSaveResponse { saved: true }));
    }
    let count: i64 = sqlx::query_scalar(SAVE_COUNT_SQL)
        .bind(&user.id)
        .fetch_one(&mut *tx)
        .await?;
    if count >= SAVES_MAX {
        return Err(AppError::validation(format!(
            "You can save at most {SAVES_MAX} posts"
        )));
    }
    let inserted = sqlx::query(SAVE_INSERT_SQL)
        .bind(&user.id)
        .bind(&id)
        .bind(now_rfc3339())
        .execute(&mut *tx)
        .await?
        .rows_affected();
    if inserted == 0 {
        return Err(AppError::not_found("Post"));
    }
    tx.commit().await?;
    Ok(Json(PostSaveResponse { saved: true }))
}

/// `DELETE /api/posts/{id}/save` (🔒, idempotent): auth (401) → `Limit::PostSave` (429) → the
/// caller's save of that post is removed if it exists → `{ saved: false }`, whether or not a
/// save or the post existed (nothing is revealed).
pub async fn unsave_post(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(id): ApiPath<String>,
) -> AppResult<Json<PostSaveResponse>> {
    limit_user(&state, Limit::PostSave, &user.id)?;
    sqlx::query(UNSAVE_SQL)
        .bind(&user.id)
        .bind(&id)
        .execute(&state.db)
        .await?;
    Ok(Json(PostSaveResponse { saved: false }))
}

/// `GET /api/users/me/saved-posts?cursor=&limit=` (🔒, no rate limit): auth (401) → `cursor`
/// (400) → `limit` (400) → the caller's saves, newest first, strictly after `cursor`. A post
/// deleted between the two reads is skipped without changing `nextCursor`, so a page can be
/// short. Blocks don't filter the list (clients collapse posts by users the caller blocked).
pub async fn list_saved_posts(
    State(state): State<AppState>,
    user: AuthUser,
    ApiQuery(query): ApiQuery<SavedPostsQuery>,
) -> AppResult<Json<SavedPostsPage>> {
    let cursor = parse_cursor(query.cursor.as_deref())?;
    let limit = parse_feed_limit(query.limit.as_deref())?;
    let rows: Vec<SavedRow> = sqlx::query_as(SAVED_PAGE_SQL)
        .bind(&user.id)
        .bind(cursor.unwrap_or(i64::MAX))
        .bind(limit + 1)
        .fetch_all(&state.db)
        .await?;
    let (rows, next_cursor) = split_page(rows, limit);
    if rows.is_empty() {
        return Ok(Json(SavedPostsPage {
            items: Vec::new(),
            next_cursor,
        }));
    }
    let ids: Vec<&str> = rows.iter().map(|(_, pid, _)| pid.as_str()).collect();
    let json = serde_json::to_string(&ids).map_err(|e| AppError::Internal(format!("json: {e}")))?;
    let post_rows = sqlx::query(&saved_posts_batch_sql())
        .bind(json)
        .fetch_all(&state.db)
        .await?;
    let mut posts: HashMap<String, Post> = posts_for(&state, &post_rows, Some(&user.id))
        .await?
        .into_iter()
        .map(|p| (p.id.clone(), p))
        .collect();
    let items = rows
        .into_iter()
        .filter_map(|(_, post_id, saved_at)| {
            posts
                .remove(&post_id)
                .map(|post| SavedPost { post, saved_at })
        })
        .collect();
    Ok(Json(SavedPostsPage { items, next_cursor }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bad_request(r: AppResult<impl std::fmt::Debug>) -> String {
        match r {
            Err(AppError::BadRequest(m)) => m,
            other => panic!("expected a 400, got {other:?}"),
        }
    }

    #[test]
    fn cursor_and_limit_reuse_the_feed_parsers() {
        assert_eq!(parse_cursor(None).unwrap(), None);
        assert_eq!(parse_cursor(Some("")).unwrap(), None);
        assert_eq!(parse_cursor(Some("  ")).unwrap(), None);
        assert_eq!(parse_cursor(Some("42")).unwrap(), Some(42));
        for bad in ["0", "-1", "x", "1.5", "99999999999999999999"] {
            assert_eq!(
                bad_request(parse_cursor(Some(bad))),
                "cursor must be a positive integer",
                "{bad}"
            );
        }
        assert_eq!(parse_feed_limit(None).unwrap(), 20);
        assert_eq!(parse_feed_limit(Some("")).unwrap(), 20);
        assert_eq!(parse_feed_limit(Some("51")).unwrap(), 50);
        assert_eq!(parse_feed_limit(Some("0")).unwrap(), 1);
        assert_eq!(parse_feed_limit(Some("-5")).unwrap(), 1);
        assert_eq!(parse_feed_limit(Some("7")).unwrap(), 7);
        assert_eq!(
            bad_request(parse_feed_limit(Some("x"))),
            "limit must be an integer"
        );
    }

    fn rows(ids: &[i64]) -> Vec<SavedRow> {
        ids.iter()
            .map(|i| (*i, format!("p{i}"), "2026-01-01T00:00:00.000Z".to_string()))
            .collect()
    }

    #[test]
    fn next_cursor_rule() {
        // Exactly `limit` rows: the last page.
        let (page, next) = split_page(rows(&[9, 7]), 2);
        assert_eq!(page.len(), 2);
        assert_eq!(next, None);
        // `limit + 1` rows: the extra row is dropped; the cursor is the last kept row's id.
        let (page, next) = split_page(rows(&[9, 7, 4]), 2);
        assert_eq!(page.iter().map(|r| r.0).collect::<Vec<_>>(), [9, 7]);
        assert_eq!(next.as_deref(), Some("7"));
        // Fewer rows, and none.
        assert_eq!(split_page(rows(&[3]), 2).1, None);
        let (page, next) = split_page(Vec::new(), 20);
        assert!(page.is_empty());
        assert_eq!(next, None);
    }
}
