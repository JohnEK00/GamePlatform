//! F002 follows: PUT/DELETE /api/users/{username}/follow, GET …/followers and …/following.

use std::collections::HashSet;

use axum::Json;
use axum::extract::State;
use serde::Serialize;
use sqlx::SqlitePool;

use crate::AppState;
use crate::auth::{AuthUser, MaybeAuthUser};
use crate::blocks;
use crate::error::{AppError, AppResult};
use crate::extract::{ApiPath, ApiQuery};
use crate::models::{Page, UserRef, now_rfc3339, user_ref_from_row};
use crate::notifications::{self as notif, Dedupe, Kind, NewNotification};
use crate::ratelimit::Limit;
use crate::routes::comments::PageQuery;
use crate::routes::creators::IS_FOLLOWING_SQL;
use crate::routes::games::{limit_user, page_offset, parse_paging};

/// A user may follow at most this many users.
pub const FOLLOW_CAP: i64 = 2000;

#[derive(Serialize)]
pub struct FollowResponse {
    pub following: bool,
    /// The target's follower count after the change.
    pub followers: i64,
}

/// `(followers, following)` of a user.
pub async fn follow_counts(db: &SqlitePool, user_id: &str) -> AppResult<(i64, i64)> {
    let row: (i64, i64) = sqlx::query_as(
        "SELECT (SELECT COUNT(*) FROM follows WHERE followee_id = ?1), \
                (SELECT COUNT(*) FROM follows WHERE follower_id = ?1)",
    )
    .bind(user_id)
    .fetch_one(db)
    .await?;
    Ok(row)
}

pub async fn is_following(db: &SqlitePool, follower: &str, followee: &str) -> AppResult<bool> {
    let r: Option<i64> =
        sqlx::query_scalar("SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?")
            .bind(follower)
            .bind(followee)
            .fetch_optional(db)
            .await?;
    Ok(r.is_some())
}

/// Resolve a username case-insensitively to a user id (404 `not_found` "User").
pub async fn resolve_user_id(db: &SqlitePool, username: &str) -> AppResult<String> {
    sqlx::query_scalar("SELECT id FROM users WHERE username_lower = ?")
        .bind(username.to_ascii_lowercase())
        .fetch_optional(db)
        .await?
        .ok_or_else(|| AppError::not_found("User"))
}

async fn target_for(state: &AppState, user: &AuthUser, username: &str) -> AppResult<String> {
    limit_user(state, Limit::Follow, &user.id)?;
    let target = resolve_user_id(&state.db, username).await?;
    if target == user.id {
        return Err(AppError::validation("You cannot follow yourself"));
    }
    Ok(target)
}

async fn follower_count(db: &SqlitePool, user_id: &str) -> AppResult<i64> {
    Ok(
        sqlx::query_scalar("SELECT COUNT(*) FROM follows WHERE followee_id = ?")
            .bind(user_id)
            .fetch_one(db)
            .await?,
    )
}

/// PUT /api/users/{username}/follow (🔒, idempotent).
pub async fn put_follow(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(username): ApiPath<String>,
) -> AppResult<Json<FollowResponse>> {
    let target = target_for(&state, &user, &username).await?;
    // F042: 403 while a block exists either way (after the 429/404/422 steps).
    blocks::ensure_can_interact(&state, &user.id, &[Some(&target)]).await?;
    if !is_following(&state.db, &user.id, &target).await? {
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM follows WHERE follower_id = ?")
            .bind(&user.id)
            .fetch_one(&state.db)
            .await?;
        if n >= FOLLOW_CAP {
            return Err(AppError::validation(format!(
                "You can follow at most {FOLLOW_CAP} users"
            )));
        }
        // F042: guarded by blocks in the same statement, so a block committed after the
        // pre-check still wins (both take the write lock).
        let inserted = sqlx::query(blocks::FOLLOW_INSERT_SQL)
            .bind(&user.id)
            .bind(&target)
            .bind(now_rfc3339())
            .execute(&state.db)
            .await?
            .rows_affected()
            > 0;
        if !inserted && !is_following(&state.db, &user.id, &target).await? {
            return Err(AppError::Forbidden(blocks::BLOCKED_MESSAGE.into()));
        }
        if inserted {
            // F007: once per follower while an earlier event of theirs is kept.
            let n = NewNotification {
                recipient_id: target.clone(),
                kind: Kind::Follow,
                group_key: notif::FOLLOW_GROUP.to_string(),
                game_id: None,
                comment_id: None,
                actor_id: user.id.clone(),
                event_comment_id: None,
                event_screenshot_id: None,
                dedupe: Dedupe::Actor,
                thread_id: None,
                collection_id: None,
                post_id: None,
                event_post_reply_id: None,
                now: chrono::Utc::now(),
            };
            notif::notify_pool(&state.db, &n).await;
        }
    }
    Ok(Json(FollowResponse {
        following: true,
        followers: follower_count(&state.db, &target).await?,
    }))
}

/// DELETE /api/users/{username}/follow (🔒, idempotent; 200 even if not following).
pub async fn delete_follow(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(username): ApiPath<String>,
) -> AppResult<Json<FollowResponse>> {
    let target = target_for(&state, &user, &username).await?;
    let removed = sqlx::query("DELETE FROM follows WHERE follower_id = ? AND followee_id = ?")
        .bind(&user.id)
        .bind(&target)
        .execute(&state.db)
        .await?
        .rows_affected()
        > 0;
    if removed {
        notif::retract_pool(
            &state.db,
            &target,
            Kind::Follow,
            notif::FOLLOW_GROUP,
            &user.id,
        )
        .await;
    }
    Ok(Json(FollowResponse {
        following: false,
        followers: follower_count(&state.db, &target).await?,
    }))
}

/// F040 `FollowListUser`: a `UserRef` plus whether the viewer follows that user.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowListUser {
    #[serde(flatten)]
    pub user: UserRef,
    /// The viewer follows this user; false when anonymous and on the viewer's own row.
    pub is_following: bool,
}

/// One page of the users on the `other` side of `follows` rows whose `side` is `user_id`,
/// newest follow first. F040: with a viewer, one `creators::IS_FOLLOWING_SQL` batch per
/// non-empty page sets `isFollowing`; rows are never filtered.
async fn list_side(
    state: &AppState,
    viewer: Option<&str>,
    username: &str,
    query: PageQuery,
    side: &str,
    other: &str,
) -> AppResult<Json<Page<FollowListUser>>> {
    let (page, per_page) = parse_paging(query.page.as_deref(), query.per_page.as_deref(), 24)?;
    let user_id = resolve_user_id(&state.db, username).await?;
    // `side`/`other` are the two static column names, never user input.
    let total: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) FROM follows WHERE {side} = ?"))
        .bind(&user_id)
        .fetch_one(&state.db)
        .await?;
    let rows = sqlx::query(&format!(
        "SELECT u.id AS u_id, u.username AS u_username, u.display_name AS u_display_name, \
           u.avatar_ext AS u_avatar_ext, u.avatar_version AS u_avatar_version \
         FROM follows f JOIN users u ON u.id = f.{other} \
         WHERE f.{side} = ? ORDER BY f.created_at DESC, f.rowid DESC LIMIT ? OFFSET ?"
    ))
    .bind(&user_id)
    .bind(per_page)
    .bind(page_offset(page, per_page))
    .fetch_all(&state.db)
    .await?;
    let users = rows
        .iter()
        .map(|r| user_ref_from_row(r, "u_"))
        .collect::<Result<Vec<_>, _>>()?;
    let followed: HashSet<String> = match viewer {
        Some(v) if !users.is_empty() => {
            let ids: Vec<&str> = users.iter().map(|u| u.id.as_str()).collect();
            let ids_json = serde_json::to_string(&ids)
                .map_err(|e| AppError::Internal(format!("json: {e}")))?;
            sqlx::query_scalar::<_, String>(IS_FOLLOWING_SQL)
                .bind(v)
                .bind(ids_json)
                .fetch_all(&state.db)
                .await?
                .into_iter()
                .collect()
        }
        _ => HashSet::new(),
    };
    let items = users
        .into_iter()
        .map(|user| FollowListUser {
            is_following: viewer != Some(user.id.as_str()) && followed.contains(&user.id),
            user,
        })
        .collect();
    Ok(Json(Page {
        items,
        total,
        page,
        per_page,
    }))
}

/// GET /api/users/{username}/followers: who follows the user (F040: optional viewer).
pub async fn list_followers(
    State(state): State<AppState>,
    viewer: MaybeAuthUser,
    ApiPath(username): ApiPath<String>,
    ApiQuery(query): ApiQuery<PageQuery>,
) -> AppResult<Json<Page<FollowListUser>>> {
    list_side(
        &state,
        viewer.id(),
        &username,
        query,
        "followee_id",
        "follower_id",
    )
    .await
}

/// GET /api/users/{username}/following: whom the user follows (F040: optional viewer).
pub async fn list_following(
    State(state): State<AppState>,
    viewer: MaybeAuthUser,
    ApiPath(username): ApiPath<String>,
    ApiQuery(query): ApiQuery<PageQuery>,
) -> AppResult<Json<Page<FollowListUser>>> {
    list_side(
        &state,
        viewer.id(),
        &username,
        query,
        "follower_id",
        "followee_id",
    )
    .await
}
