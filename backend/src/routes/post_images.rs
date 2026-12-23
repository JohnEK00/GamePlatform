//! F038 post images (docs/API.md § F038 additions, docs/ARCHITECTURE.md § F038 additions):
//! `POST /api/post-images` (upload a pending image) and `DELETE /api/post-images/{id}` (discard
//! one of your pending images), plus the expiry sweep for unposted uploads.
//!
//! An upload is **pending** (`post_id` and `position` NULL) until `POST /api/posts` attaches it
//! (`routes::posts`). Pending images expire [`PENDING_TTL_HOURS`] after upload; each user keeps
//! at most [`PENDING_MAX`] unexpired ones: an upload beyond that evicts the user's oldest pending
//! image (review 16 M1) instead of failing. There is no background task: every upload sweeps up
//! to [`EXPIRED_SWEEP_BATCH`] expired images, and the startup sweep removes the rest.

use std::path::PathBuf;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use chrono::{Duration, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use sqlx::Row;

use crate::AppState;
use crate::auth::AuthUser;
use crate::error::{AppError, AppResult};
use crate::extract::{ApiJson, ApiMultipart, ApiPath};
use crate::ratelimit::Limit;
use crate::routes::games::limit_user;
use crate::routes::posts::validate_alt;
use crate::routes::screenshots::busy;
use crate::screenshots::{
    Processed, post_image_url, post_thumb_url, process_post_image, remove_image_set,
    write_image_set,
};
use crate::storage::validate_image;

/// Unexpired pending images per user.
pub const PENDING_MAX: i64 = 8;
/// A pending image expires this long after upload.
pub const PENDING_TTL_HOURS: i64 = 24;
/// Expired pending images (anyone's) deleted by each upload.
pub const EXPIRED_SWEEP_BATCH: i64 = 20;
/// Review 19 L1: the largest stored screenshot file a share reads (16 MiB, inclusive).
///
/// Stored screenshots are the F005 re-encode of a ≤ 2 MiB upload: RGB8, at most 4,096 px per
/// side, PNG with the fast encoder or JPEG quality 90. A real screenshot re-encodes to a few
/// MiB, but a well-compressed upload can grow toward the raw 48 MiB of a 4096² RGB8 image under
/// the fast PNG encoder. 16 MiB (8× the upload cap) keeps every realistic screenshot and bounds
/// the input a share holds next to one decode's [`crate::screenshots::DECODE_BUDGET`]. Checked
/// on the row's `bytes` before the slot is taken, and again while reading (a stale row).
pub const SHARE_SCREENSHOT_MAX_BYTES: u64 = 16 * 1024 * 1024;
/// The 422 message of a screenshot over [`SHARE_SCREENSHOT_MAX_BYTES`].
pub const SHARE_TOO_LARGE: &str = "Screenshot is too large to share";

/// Review 16 M1, the eviction pick (`?1` uploader id, `?2` cutoff = now − 24 h, `?3` keep =
/// [`PENDING_MAX`] − 1): the user's unexpired pending images except the newest `?3`, i.e. the
/// oldest ones that must go so the new upload fits under the cap (normally none or one).
pub const PENDING_EVICT_SQL: &str = "\
SELECT id FROM post_images INDEXED BY idx_post_images_pending
WHERE uploader_id = ?1 AND post_id IS NULL AND created_at > ?2
ORDER BY created_at DESC, rowid DESC
LIMIT -1 OFFSET ?3";

/// The pending insert (`?1` id, `?2` uploader id, `?3` ext, `?4` width, `?5` height, `?6`
/// bytes, `?7` now), after the eviction in the same `BEGIN IMMEDIATE` transaction.
pub const PENDING_INSERT_SQL: &str = "\
INSERT INTO post_images (id, uploader_id, ext, width, height, bytes, created_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)";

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

/// Review 16 M1: one `BEGIN IMMEDIATE` transaction (the write lock up front, like the other
/// capped writes, so a concurrent write can't fail it with a stale snapshot): delete the
/// uploader's pending images beyond the newest [`PENDING_MAX`] − 1, then insert `id`. Returns
/// the evicted ids, whose files the caller removes after the commit.
async fn insert_evicting(
    state: &AppState,
    uploader: &str,
    id: &str,
    processed: &Processed,
    now: chrono::DateTime<Utc>,
) -> AppResult<Vec<String>> {
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    let candidates: Vec<String> = sqlx::query_scalar(PENDING_EVICT_SQL)
        .bind(uploader)
        .bind(pending_cutoff(now))
        .bind(PENDING_MAX - 1)
        .fetch_all(&mut *tx)
        .await?;
    let mut evicted = Vec::with_capacity(candidates.len());
    for old in candidates {
        let gone = sqlx::query(SWEEP_DELETE_SQL)
            .bind(&old)
            .execute(&mut *tx)
            .await?
            .rows_affected();
        if gone > 0 {
            evicted.push(old);
        }
    }
    sqlx::query(PENDING_INSERT_SQL)
        .bind(id)
        .bind(uploader)
        .bind(processed.ext)
        .bind(processed.width)
        .bind(processed.height)
        .bind(processed.full.len() as i64)
        .bind(rfc3339(now))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(evicted)
}

/// Where the shared tail ([`finish_pending_image`]) gets the bytes to decode.
enum ImageInput {
    /// An uploaded file, already size- and type-checked.
    Upload(axum::body::Bytes),
    /// F051: a stored screenshot file, read after the slot is taken. `path` is built from the
    /// row's id and CHECK-constrained ext, never from the request; `screenshot_id` is for logs;
    /// `size_hint` is the row's `bytes` (already ≤ [`SHARE_SCREENSHOT_MAX_BYTES`]).
    Screenshot {
        path: PathBuf,
        screenshot_id: String,
        size_hint: u64,
    },
}

/// How reading a stored screenshot failed.
enum ReadError {
    /// Missing or unreadable.
    Io(std::io::Error),
    /// Larger than [`SHARE_SCREENSHOT_MAX_BYTES`] although the row said otherwise.
    TooLarge,
}

/// Read at most [`SHARE_SCREENSHOT_MAX_BYTES`] + 1 bytes of `path` (review 19 L1), so a file
/// that grew past its row's `bytes` is refused without being held whole.
async fn read_capped(path: &std::path::Path, size_hint: u64) -> Result<Vec<u8>, ReadError> {
    use tokio::io::AsyncReadExt;
    let file = tokio::fs::File::open(path).await.map_err(ReadError::Io)?;
    let limit = SHARE_SCREENSHOT_MAX_BYTES + 1;
    // The hint avoids regrowth for an accurate row; one spare byte detects end of file.
    let capacity = usize::try_from(size_hint.min(SHARE_SCREENSHOT_MAX_BYTES) + 1).unwrap_or(0);
    let mut buf = Vec::with_capacity(capacity);
    file.take(limit)
        .read_to_end(&mut buf)
        .await
        .map_err(ReadError::Io)?;
    if buf.len() as u64 > SHARE_SCREENSHOT_MAX_BYTES {
        return Err(ReadError::TooLarge);
    }
    Ok(buf)
}

/// How the shared tail ended without a stored image.
enum TailError {
    /// Both image slots busy: 503 `Retry-After: 5` (the token is already refunded).
    Busy,
    /// Any other error (the refund rule already applied).
    App(AppError),
}

/// The upload/share shared tail (ARCHITECTURE § F051 + F047 additions), so the two handlers
/// can't drift: image slot (busy → refund + 503) → read the input (F051: an unreadable
/// screenshot file → refund + 404) → `process_post_image` off the runtime (422 kept, 5xx
/// refunded) → files (5xx refunded) → review-16 `insert_evicting` (5xx refunded, files removed)
/// → the evicted images' files removed. Returns the new id, the processed image and the time
/// it was stored.
async fn finish_pending_image(
    state: &AppState,
    user_id: &str,
    input: ImageInput,
) -> Result<(String, Processed, chrono::DateTime<Utc>), TailError> {
    let refund = || {
        state
            .limiter
            .refund(Limit::PostImage, &format!("user:{user_id}"))
    };
    let Ok(permit) = state.image_slots.clone().try_acquire_owned() else {
        refund();
        return Err(TailError::Busy);
    };
    let bytes = match input {
        ImageInput::Upload(bytes) => bytes,
        ImageInput::Screenshot {
            path,
            screenshot_id,
            size_hint,
        } => match read_capped(&path, size_hint).await {
            Ok(bytes) => axum::body::Bytes::from(bytes),
            Err(ReadError::Io(e)) => {
                tracing::warn!(screenshot_id, error = %e, "stored screenshot file unreadable");
                refund();
                return Err(TailError::App(AppError::not_found("Screenshot")));
            }
            Err(ReadError::TooLarge) => {
                // A 422 keeps the token, like the size check before the slot.
                tracing::warn!(screenshot_id, "stored screenshot file larger than its row");
                return Err(TailError::App(AppError::validation(SHARE_TOO_LARGE)));
            }
        },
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
            return Err(TailError::App(e));
        }
        Err(e) => {
            refund();
            return Err(TailError::App(e.into()));
        }
    };

    // Files.
    let id = uuid::Uuid::new_v4().to_string();
    let dir = state.storage.post_images_dir();
    if let Err(e) = write_image_set(&dir, &id, &processed).await {
        refund();
        return Err(TailError::App(e.into()));
    }

    // Evict and insert under the write lock, so two uploads can't both keep 8 others.
    let now = Utc::now();
    let evicted = match insert_evicting(state, user_id, &id, &processed, now).await {
        Ok(evicted) => evicted,
        Err(e) => {
            remove_image_set(&dir, &id).await;
            refund();
            return Err(TailError::App(e));
        }
    };
    // The evicted rows are gone; their files follow (best effort, like `remove_post`).
    for old in &evicted {
        remove_image_set(&dir, old).await;
    }
    Ok((id, processed, now))
}

fn upload_body(id: String, processed: &Processed, now: chrono::DateTime<Utc>) -> PostImageUpload {
    PostImageUpload {
        image_url: post_image_url(&id, processed.ext),
        thumb_url: post_thumb_url(&id),
        width: processed.width,
        height: processed.height,
        expires_at: rfc3339(now + Duration::hours(PENDING_TTL_HOURS)),
        id,
    }
}

/// `POST /api/post-images` (🔒), spec § 4 backend-dev 5: auth → `Limit::PostImage` (429) →
/// multipart field `image` (422) → size and type (413 / 422) → sweep 20 expired → image slot
/// (503, refunded) → decode and re-encode (422 charged, 5xx refunded) → files (5xx refunded) →
/// one `BEGIN IMMEDIATE` transaction: evict the oldest pending images beyond the newest 7, then
/// insert (5xx refunded) → the evicted images' files are removed → 201.
///
/// Review 16 M1: the pending cap never rejects an upload. Only a successful upload evicts, so a
/// failed one (429, 413, 422, 503, 5xx) leaves the user's pending images alone.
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

    // 6-10: the shared tail.
    let (id, processed, now) =
        match finish_pending_image(&state, &user.id, ImageInput::Upload(bytes)).await {
            Ok(done) => done,
            Err(TailError::Busy) => return Ok(busy()),
            Err(TailError::App(e)) => return Err(e),
        };

    // 11.
    let body = upload_body(id, &processed, now);
    Ok((StatusCode::CREATED, Json(body)).into_response())
}

/// F051 `SCREENSHOT_SHARE_SQL` (`?1` screenshot id, `?2` caller id): the caller's own
/// screenshot whose game is published or theirs (ARCHITECTURE § F051 + F047 additions).
pub const SCREENSHOT_SHARE_SQL: &str = "\
SELECT s.id, s.ext, s.caption, s.game_id, s.bytes, g.published
FROM screenshots s INDEXED BY sqlite_autoindex_screenshots_1
CROSS JOIN games g INDEXED BY sqlite_autoindex_games_1 ON g.id = s.game_id
WHERE s.id = ?1 AND s.author_id = ?2 AND (g.published = 1 OR g.owner_id = ?2)";

/// Longest accepted `screenshotId` (characters).
pub const SCREENSHOT_ID_MAX: usize = 100;

/// F051 `ShareScreenshotRequest`. `screenshotId` is read as any JSON value so a missing or
/// non-string value gets the § 0.3 step 3 message rather than the extractor's.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareScreenshotBody {
    #[serde(default)]
    pub screenshot_id: Option<serde_json::Value>,
}

/// F051 `ScreenshotPostImage`: a `PostImageUpload` plus the default alt and the game to attach.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenshotPostImage {
    #[serde(flatten)]
    pub upload: PostImageUpload,
    /// The screenshot's caption when it passes the F038 alt rules, else `""` (not stored).
    pub alt: String,
    /// The screenshot's game when it is published now, else `null`.
    pub game_id: Option<String>,
}

/// The default alt of a shared screenshot: its caption when `validate_alt` accepts it, else `""`.
pub fn default_alt(caption: &str) -> String {
    validate_alt(Some(caption)).unwrap_or_default()
}

/// `screenshotId` when it is a string of 1–[`SCREENSHOT_ID_MAX`] characters.
fn parse_screenshot_id(raw: Option<serde_json::Value>) -> AppResult<String> {
    match raw {
        Some(serde_json::Value::String(id))
            if !id.is_empty() && id.chars().count() <= SCREENSHOT_ID_MAX =>
        {
            Ok(id)
        }
        _ => Err(AppError::validation("screenshotId is required")),
    }
}

/// `POST /api/post-images/from-screenshot` (🔒, F051 spec § 0.3): auth → `Limit::PostImage`
/// (429) → body (422) → `SCREENSHOT_SHARE_SQL` (404, token kept) → the row's `bytes` over
/// [`SHARE_SCREENSHOT_MAX_BYTES`] (422, token kept) → sweep 20 expired → the shared tail with the
/// stored screenshot file as input, read with the same cap (busy 503 and an unreadable file 404
/// refunded; a file over the cap 422 kept) → 201 `ScreenshotPostImage`.
pub async fn share_screenshot(
    State(state): State<AppState>,
    user: AuthUser,
    body: Result<ApiJson<serde_json::Map<String, serde_json::Value>>, AppError>,
) -> AppResult<Response> {
    // 2: the rate limit comes before the body is looked at.
    limit_user(&state, Limit::PostImage, &user.id)?;

    // 3: the JSON extractor's error for a body that isn't a JSON object, then the id.
    let ApiJson(map) = body?;
    let body: ShareScreenshotBody = serde_json::from_value(serde_json::Value::Object(map))
        .map_err(|e| AppError::validation(e.to_string()))?;
    let screenshot_id = parse_screenshot_id(body.screenshot_id)?;

    // 4: only the caller's own screenshot of a published game or their own game.
    let row = sqlx::query(SCREENSHOT_SHARE_SQL)
        .bind(&screenshot_id)
        .bind(&user.id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Screenshot"))?;
    let id: String = row.try_get("id")?;
    let ext: String = row.try_get("ext")?;
    let caption: String = row.try_get("caption")?;
    let game_id: String = row.try_get("game_id")?;
    let published = row.try_get::<i64, _>("published")? != 0;
    if ext != "png" && ext != "jpg" {
        // CHECK-constrained; never build a path from anything else.
        return Err(AppError::Internal(format!(
            "screenshot {id}: unexpected ext"
        )));
    }
    // Review 19 L1: refuse a file over the share cap before the slot and the read (a 4xx: the
    // token stays spent). A negative size can't be stored; treat it as over the cap.
    let size = u64::try_from(row.try_get::<i64, _>("bytes")?).unwrap_or(u64::MAX);
    if size > SHARE_SCREENSHOT_MAX_BYTES {
        return Err(AppError::validation(SHARE_TOO_LARGE));
    }

    // 5: expired uploads (anyone's); never fails the request.
    if let Err(e) = sweep_expired_pending(&state, EXPIRED_SWEEP_BATCH).await {
        tracing::warn!(error = %e, "post image expiry sweep failed");
    }

    // 6-9: the shared tail, reading the stored full-size screenshot after taking the slot.
    let path = state.storage.screenshots_dir().join(format!("{id}.{ext}"));
    let input = ImageInput::Screenshot {
        path,
        screenshot_id: id,
        size_hint: size,
    };
    let (new_id, processed, now) = match finish_pending_image(&state, &user.id, input).await {
        Ok(done) => done,
        Err(TailError::Busy) => return Ok(busy()),
        Err(TailError::App(e)) => return Err(e),
    };

    // 10.
    let body = ScreenshotPostImage {
        upload: upload_body(new_id, &processed, now),
        alt: default_alt(&caption),
        game_id: published.then_some(game_id),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn screenshot_post_image_serialises_flat_camel_case() {
        let v = serde_json::to_value(ScreenshotPostImage {
            upload: PostImageUpload {
                id: "i1".into(),
                image_url: "/media/post-images/i1.png".into(),
                thumb_url: "/media/post-images/i1_t.jpg".into(),
                width: 1600,
                height: 900,
                expires_at: "2026-12-24T00:00:00.000Z".into(),
            },
            alt: "Boss fight".into(),
            game_id: Some("g1".into()),
        })
        .unwrap();
        assert_eq!(
            v,
            serde_json::json!({
                "id": "i1",
                "imageUrl": "/media/post-images/i1.png",
                "thumbUrl": "/media/post-images/i1_t.jpg",
                "width": 1600,
                "height": 900,
                "expiresAt": "2026-12-24T00:00:00.000Z",
                "alt": "Boss fight",
                "gameId": "g1",
            })
        );
        let v = serde_json::to_value(ScreenshotPostImage {
            upload: PostImageUpload {
                id: "i2".into(),
                image_url: String::new(),
                thumb_url: String::new(),
                width: 1,
                height: 1,
                expires_at: String::new(),
            },
            alt: String::new(),
            game_id: None,
        })
        .unwrap();
        assert!(v["gameId"].is_null());
        assert_eq!(v["alt"], "");
    }

    #[test]
    fn default_alt_is_the_caption_when_it_passes_the_alt_rules() {
        assert_eq!(default_alt("Boss fight"), "Boss fight");
        assert_eq!(default_alt("  padded  "), "padded");
        assert_eq!(default_alt(""), "");
        // A forbidden character (a bidi override) → "".
        assert_eq!(default_alt("evil \u{202E} caption"), "");
        assert_eq!(default_alt("line\nbreak"), "");
    }

    #[test]
    fn screenshot_id_rules() {
        use serde_json::json;
        let ok = |v: serde_json::Value| parse_screenshot_id(Some(v));
        assert_eq!(ok(json!("s1")).unwrap(), "s1");
        assert_eq!(ok(json!("x".repeat(100))).unwrap().len(), 100);
        for bad in [
            json!(""),
            json!("x".repeat(101)),
            json!(5),
            json!(null),
            json!(["s1"]),
        ] {
            assert!(ok(bad).is_err());
        }
        assert!(parse_screenshot_id(None).is_err());
    }
}
