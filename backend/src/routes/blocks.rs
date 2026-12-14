//! F042a block endpoints (docs/API.md § F042 additions): `PUT`/`DELETE
//! /api/users/{username}/block`, `GET /api/users/me/blocks` and `GET /api/users/me/blocks/ids`.
//! Every statement is scoped to the caller's own blocks; nothing lists who blocked a user.

use axum::Json;
use axum::extract::State;
use serde::Serialize;

use crate::AppState;
use crate::auth::AuthUser;
use crate::blocks;
use crate::error::{AppError, AppResult};
use crate::extract::{ApiPath, ApiQuery};
use crate::models::{Page, UserRef, user_ref_from_row};
use crate::ratelimit::Limit;
use crate::routes::comments::PageQuery;
use crate::routes::follows::resolve_user_id;
use crate::routes::games::{limit_user, page_offset, parse_paging};

pub const BLOCKS_PER_PAGE_DEFAULT: i64 = 20;
pub const BLOCKS_PER_PAGE_MAX: i64 = 100;

/// `BlockResponse`: the caller's block of that user after the request.
#[derive(Debug, Serialize)]
pub struct BlockResponse {
    pub blocked: bool,
}

/// `BlockedUser`: one row of `GET /api/users/me/blocks`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockedUser {
    pub user: UserRef,
    pub blocked_at: String,
}

/// `BlockedIds`: every id the caller has blocked, newest first.
#[derive(Debug, Serialize)]
pub struct BlockedIds {
    pub ids: Vec<String>,
}

/// Steps 2–4 shared by `PUT` and `DELETE`: `Limit::Block` (429), the user (404), yourself (422).
async fn target_for(state: &AppState, user: &AuthUser, username: &str) -> AppResult<String> {
    limit_user(state, Limit::Block, &user.id)?;
    let target = resolve_user_id(&state.db, username).await?;
    if target == user.id {
        return Err(AppError::validation("You can't block yourself"));
    }
    Ok(target)
}

/// PUT /api/users/{username}/block (🔒, idempotent).
pub async fn put_block(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(username): ApiPath<String>,
) -> AppResult<Json<BlockResponse>> {
    let target = target_for(&state, &user, &username).await?;
    blocks::block(&state, &user.id, &target).await?;
    Ok(Json(BlockResponse { blocked: true }))
}

/// DELETE /api/users/{username}/block (🔒, idempotent; restores nothing).
pub async fn delete_block(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(username): ApiPath<String>,
) -> AppResult<Json<BlockResponse>> {
    let target = target_for(&state, &user, &username).await?;
    blocks::unblock(&state.db, &user.id, &target).await?;
    Ok(Json(BlockResponse { blocked: false }))
}

/// GET /api/users/me/blocks?page=&perPage= (🔒): newest block first.
pub async fn list_blocks(
    State(state): State<AppState>,
    user: AuthUser,
    ApiQuery(query): ApiQuery<PageQuery>,
) -> AppResult<Json<Page<BlockedUser>>> {
    let (page, per_page) = parse_paging(
        query.page.as_deref(),
        query.per_page.as_deref(),
        BLOCKS_PER_PAGE_DEFAULT,
    )?;
    let per_page = per_page.clamp(1, BLOCKS_PER_PAGE_MAX);
    let offset = page_offset(page, per_page);
    let rows = sqlx::query(blocks::BLOCKS_PAGE_SQL)
        .bind(&user.id)
        .bind(per_page)
        .bind(offset)
        .fetch_all(&state.db)
        .await?;
    let total = if page == 1 && (rows.len() as i64) < per_page {
        rows.len() as i64
    } else {
        sqlx::query_scalar(blocks::BLOCK_COUNT_SQL)
            .bind(&user.id)
            .fetch_one(&state.db)
            .await?
    };
    let items = rows
        .iter()
        .map(|r| {
            Ok(BlockedUser {
                user: user_ref_from_row(r, "u_")?,
                blocked_at: sqlx::Row::try_get(r, "blocked_at")?,
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()?;
    Ok(Json(Page {
        items,
        total,
        page,
        per_page,
    }))
}

/// GET /api/users/me/blocks/ids (🔒): all of the caller's blocked ids, newest first.
pub async fn list_block_ids(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<BlockedIds>> {
    Ok(Json(BlockedIds {
        ids: blocks::blocked_ids(&state.db, &user.id).await?,
    }))
}
