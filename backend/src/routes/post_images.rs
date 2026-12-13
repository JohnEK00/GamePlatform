//! F038 post images (docs/API.md § F038 additions, docs/ARCHITECTURE.md § F038 additions):
//! `POST /api/post-images` (upload a pending image) and `DELETE /api/post-images/{id}` (discard
//! one of your pending images), plus the expiry sweep for unposted uploads.
//!
//! An upload is **pending** (`post_id` and `position` NULL) until `POST /api/posts` attaches it
//! (`routes::posts`). Pending images expire [`PENDING_TTL_HOURS`] after upload; each user has at
//! most [`PENDING_MAX`] unexpired ones. There is no background task: every upload sweeps up to
//! [`EXPIRED_SWEEP_BATCH`] expired images, and the startup sweep removes the rest.

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use chrono::{Duration, SecondsFormat, Utc};
use serde::Serialize;

use crate::AppState;
use crate::auth::AuthUser;
use crate::error::{AppError, AppResult};
use crate::extract::{ApiMultipart, ApiPath};
use crate::ratelimit::Limit;
use crate::routes::games::limit_user;
use crate::routes::screenshots::busy;
use crate::screenshots::{
    post_image_url, post_thumb_url, process_post_image, remove_image_set, write_image_set,
};
use crate::storage::validate_image;

/// Unexpired pending images per user.
pub const PENDING_MAX: i64 = 8;
/// A pending image expires this long after upload.
pub const PENDING_TTL_HOURS: i64 = 24;
/// Expired pending images (anyone's) deleted by each upload.
pub const EXPIRED_SWEEP_BATCH: i64 = 20;

/// The pending-cap pre-check (`?1` uploader id, `?2` cutoff = now − 24 h).
pub const PENDING_COUNT_SQL: &str = "\
SELECT COUNT(*) FROM post_images INDEXED BY idx_post_images_pending
WHERE uploader_id = ?1 AND post_id IS NULL AND created_at > ?2";

/// The guarded insert (`?1` id, `?2` uploader id, `?3` ext, `?4` width, `?5` height, `?6`
/// bytes, `?7` now, `?8` cutoff = now − 24 h, `?9` cap = 8); 0 rows → the cap 422.
pub const PENDING_INSERT_SQL: &str = "\
INSERT INTO post_images (id, uploader_id, ext, width, height, bytes, created_at)
SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
WHERE (SELECT COUNT(*) FROM post_images INDEXED BY idx_post_images_pending
       WHERE uploader_id = ?2 AND post_id IS NULL AND created_at > ?8) < ?9";

/// Expired pending images, oldest first (`?1` cutoff, `?2` limit; -1 = all).
pub const EXPIRED_PENDING_SQL: &str = "\
SELECT id FROM post_images INDEXED BY idx_post_images_expiry
WHERE post_id IS NULL AND created_at <= ?1
ORDER BY created_at
LIMIT ?2";

/// The sweep's delete of one expired image (`?1` id); its files are removed only when this
/// deleted a row, so an image attached meanwhile is never touched.
pub const SWEEP_DELETE_SQL: &str = "DELETE FROM post_images WHERE id = ?1 AND post_id IS NULL";

/// `DELETE /api/post-images/{id}` (`?1` image id, `?2` caller id); 0 rows → 404.
pub const DELETE_PENDING_SQL: &str =
    "DELETE FROM post_images WHERE id = ?1 AND uploader_id = ?2 AND post_id IS NULL";

/// `PostImageUpload` (API § F038 "Types").
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PostImageUpload {
    pub id: String,
    pub image_url: String,
    pub thumb_url: String,
    pub width: u32,
    pub height: u32,
    /// RFC3339 millis Z: upload time + 24 h.
    pub expires_at: String,
}

fn rfc3339(t: chrono::DateTime<Utc>) -> String {
    t.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// The expiry cutoff for `now`: pending images created at or before it are expired.
pub fn pending_cutoff(now: chrono::DateTime<Utc>) -> String {
    rfc3339(now - Duration::hours(PENDING_TTL_HOURS))
}

fn cap_error() -> AppError {
    AppError::validation(format!(
        "You have {PENDING_MAX} images waiting to be posted; post or remove some first"
    ))
}

/// Delete up to `limit` expired pending images (`-1` = all), oldest first: each row, then its
/// files (only when the row was still pending and got deleted). Returns how many were deleted.
pub async fn sweep_expired_pending(state: &AppState, limit: i64) -> AppResult<usize> {
    let cutoff = pending_cutoff(Utc::now());
    let ids: Vec<String> = sqlx::query_scalar(EXPIRED_PENDING_SQL)
        .bind(&cutoff)
        .bind(limit)
        .fetch_all(&state.db)
        .await?;
    let dir = state.storage.post_images_dir();
    let mut removed = 0;
    for id in ids {
        let deleted = sqlx::query(SWEEP_DELETE_SQL)
            .bind(&id)
            .execute(&state.db)
            .await?
            .rows_affected();
        if deleted > 0 {
            remove_image_set(&dir, &id).await;
            removed += 1;
        }
    }
    Ok(removed)
}

/// `POST /api/post-images` (🔒), spec § 4 backend-dev 5: auth → `Limit::PostImage` (429) →
/// multipart field `image` (422) → size and type (413 / 422) → sweep 20 expired → pending cap
/// (422) → image slot (503, refunded) → decode and re-encode (422 charged, 5xx refunded) → files
/// (5xx refunded) → guarded insert (5xx refunded; 0 rows → the cap 422, charged) → 201.
pub async fn upload_post_image(
    State(state): State<AppState>,
    user: AuthUser,
    ApiMultipart(mut multipart): ApiMultipart,
) -> AppResult<Response> {
    // 2: the rate limit, before the body is read.
    limit_user(&state, Limit::PostImage, &user.id)?;

    // 3: multipart; fields other than `image` are ignored.
    let mut image = None;
    while let Some(field) = multipart.next_field().await? {
        if field.name() == Some("image") {
            image = Some(field.bytes().await?);
        }
    }
    let bytes = image
        .filter(|b| !b.is_empty())
        .ok_or_else(|| AppError::validation("image file is required"))?;

    // 4: size and magic bytes.
    validate_image(&bytes, "image")?;

    // 5: expired uploads (anyone's); never fails the request.
    if let Err(e) = sweep_expired_pending(&state, EXPIRED_SWEEP_BATCH).await {
        tracing::warn!(error = %e, "post image expiry sweep failed");
    }

    // 6: the pending cap (re-checked by the guarded insert).
    let pending: i64 = sqlx::query_scalar(PENDING_COUNT_SQL)
        .bind(&user.id)
        .bind(pending_cutoff(Utc::now()))
        .fetch_one(&state.db)
        .await?;
    if pending >= PENDING_MAX {
        return Err(cap_error());
    }

    // 7-8: a decode slot, then decode and re-encode off the async runtime. The token is
    // refunded on a busy 503 and on any server-side failure; a 422 stays charged.
    let refund = || {
        state
            .limiter
            .refund(Limit::PostImage, &format!("user:{}", user.id))
    };
    let Ok(permit) = state.image_slots.clone().try_acquire_owned() else {
        refund();
        return Ok(busy());
    };
    let processed = match tokio::task::spawn_blocking(move || {
        let _permit = permit;
        process_post_image(&bytes)
    })
    .await
    {
        Ok(Ok(p)) => p,
        Ok(Err(e)) => {
            if e.status().is_server_error() {
                refund();
            }
            return Err(e);
        }
        Err(e) => {
            refund();
            return Err(e.into());
        }
    };

    // 9: files.
    let id = uuid::Uuid::new_v4().to_string();
    let dir = state.storage.post_images_dir();
    if let Err(e) = write_image_set(&dir, &id, &processed).await {
        refund();
        return Err(e.into());
    }

    // 10: the guarded insert.
    let now = Utc::now();
    let inserted = sqlx::query(PENDING_INSERT_SQL)
        .bind(&id)
        .bind(&user.id)
        .bind(processed.ext)
        .bind(processed.width)
        .bind(processed.height)
        .bind(processed.full.len() as i64)
        .bind(rfc3339(now))
        .bind(pending_cutoff(now))
        .bind(PENDING_MAX)
        .execute(&state.db)
        .await;
    let rows = match inserted {
        Ok(r) => r.rows_affected(),
        Err(e) => {
            remove_image_set(&dir, &id).await;
            refund();
            return Err(e.into());
        }
    };
    if rows == 0 {
        remove_image_set(&dir, &id).await;
        return Err(cap_error());
    }

    // 11.
    let body = PostImageUpload {
        image_url: post_image_url(&id, processed.ext),
        thumb_url: post_thumb_url(&id),
        width: processed.width,
        height: processed.height,
        expires_at: rfc3339(now + Duration::hours(PENDING_TTL_HOURS)),
        id,
    };
    Ok((StatusCode::CREATED, Json(body)).into_response())
}

/// `DELETE /api/post-images/{id}` (🔒 uploader, no rate limit): only the caller's own pending
/// image; anything else (unknown, someone else's, already posted) → 404 `Image not found`.
/// 204 deletes the row and its files.
pub async fn delete_post_image(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(id): ApiPath<String>,
) -> AppResult<StatusCode> {
    let deleted = sqlx::query(DELETE_PENDING_SQL)
        .bind(&id)
        .bind(&user.id)
        .execute(&state.db)
        .await?
        .rows_affected();
    if deleted == 0 {
        return Err(AppError::not_found("Image"));
    }
    remove_image_set(&state.storage.post_images_dir(), &id).await;
    Ok(StatusCode::NO_CONTENT)
}
