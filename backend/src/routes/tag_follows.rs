//! F059 follow tags (docs/API.md § F059 additions, spec `docs/features/F059-follow-tags.md`):
//! `PUT`/`DELETE /api/tags/{tag}/follow` and `GET /api/users/me/followed-tags`.
//!
//! Followed tags are private: every statement is scoped to the caller, nothing lists another
//! user's tags or counts a tag's followers, and nothing notifies anyone. Logs never contain tags.

use axum::Json;
use axum::extract::State;
use serde::Serialize;
use sqlx::SqlitePool;

use crate::AppState;
use crate::auth::AuthUser;
use crate::error::{AppError, AppResult};
use crate::extract::ApiPath;
use crate::hashtags;
use crate::models::now_rfc3339;
use crate::ratelimit::Limit;
use crate::routes::games::limit_user;

/// The most tags one user can follow (spec § 0.2).
pub const FOLLOWED_TAGS_MAX: i64 = 50;

/// 422 for a `{tag}` that isn't a valid tag name.
pub const INVALID_TAG_MESSAGE: &str =
    "Tags you follow have 2-24 characters: a-z, 0-9, - and _, with at least one letter.";
/// 422 for a new follow at the cap.
pub const TAG_CAP_MESSAGE: &str = "You can follow at most 50 tags";

/// `?1` user, `?2` tag.
pub const TAG_FOLLOW_EXISTS_SQL: &str =
    "SELECT 1 FROM followed_tags WHERE user_id = ?1 AND tag = ?2";

/// `?1` user, `?2` tag, `?3` now, `?4` [`FOLLOWED_TAGS_MAX`]: 0 rows = already there or at the cap.
pub const TAG_FOLLOW_INSERT_SQL: &str = "\
INSERT INTO followed_tags (user_id, tag, created_at)
SELECT ?1, ?2, ?3
WHERE (SELECT COUNT(*) FROM followed_tags WHERE user_id = ?1) < ?4
ON CONFLICT (user_id, tag) DO NOTHING";

/// `?1` user, `?2` tag.
pub const TAG_FOLLOW_DELETE_SQL: &str = "DELETE FROM followed_tags WHERE user_id = ?1 AND tag = ?2";

/// `?1` user (GET /api/users/me/followed-tags).
pub const FOLLOWED_TAGS_LIST_SQL: &str = "SELECT tag, created_at FROM followed_tags WHERE user_id = ?1 ORDER BY created_at DESC, tag ASC";

/// `TagFollowResponse`: the canonical tag and the state after the request.
#[derive(Debug, Serialize)]
pub struct TagFollowResponse {
    pub tag: String,
    pub following: bool,
}

/// `FollowedTag`: one row of the caller's list.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowedTag {
    pub tag: String,
    pub followed_at: String,
}

/// `FollowedTagsResponse`.
#[derive(Debug, Serialize)]
pub struct FollowedTagsResponse {
    pub items: Vec<FollowedTag>,
    pub max: i64,
}

/// The canonical `{tag}`: trimmed, ASCII-lowercased (`A`–`Z` only), then a valid tag name under
/// the F054 grammar ([`hashtags::is_tag`]); otherwise 422 `validation`.
pub fn parse_followed_tag(raw: &str) -> AppResult<String> {
    let tag = raw.trim().to_ascii_lowercase();
    if hashtags::is_tag(&tag) {
        Ok(tag)
    } else {
        Err(AppError::validation(INVALID_TAG_MESSAGE))
    }
}

async fn is_following_tag(db: &SqlitePool, user_id: &str, tag: &str) -> AppResult<bool> {
    let r: Option<i64> = sqlx::query_scalar(TAG_FOLLOW_EXISTS_SQL)
        .bind(user_id)
        .bind(tag)
        .fetch_optional(db)
        .await?;
    Ok(r.is_some())
}

/// Checks 2–3 shared by `PUT` and `DELETE` (check 1 is the [`AuthUser`] extractor):
/// `Limit::TagFollow` (429), then the tag (422).
fn tag_for(state: &AppState, user: &AuthUser, raw: &str) -> AppResult<String> {
    limit_user(state, Limit::TagFollow, &user.id)?;
    parse_followed_tag(raw)
}

/// PUT /api/tags/{tag}/follow (🔒, idempotent).
pub async fn put_tag_follow(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(raw): ApiPath<String>,
) -> AppResult<Json<TagFollowResponse>> {
    let tag = tag_for(&state, &user, &raw)?;
    let done = Json(TagFollowResponse {
        tag: tag.clone(),
        following: true,
    });
    if is_following_tag(&state.db, &user.id, &tag).await? {
        return Ok(done);
    }
    let added = sqlx::query(TAG_FOLLOW_INSERT_SQL)
        .bind(&user.id)
        .bind(&tag)
        .bind(now_rfc3339())
        .bind(FOLLOWED_TAGS_MAX)
        .execute(&state.db)
        .await?
        .rows_affected();
    // 0 rows: a concurrent PUT wrote it (200), or the cap (422).
    if added == 1 || is_following_tag(&state.db, &user.id, &tag).await? {
        Ok(done)
    } else {
        Err(AppError::validation(TAG_CAP_MESSAGE))
    }
}

/// DELETE /api/tags/{tag}/follow (🔒, idempotent; 200 when not following).
pub async fn delete_tag_follow(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(raw): ApiPath<String>,
) -> AppResult<Json<TagFollowResponse>> {
    let tag = tag_for(&state, &user, &raw)?;
    sqlx::query(TAG_FOLLOW_DELETE_SQL)
        .bind(&user.id)
        .bind(&tag)
        .execute(&state.db)
        .await?;
    Ok(Json(TagFollowResponse {
        tag,
        following: false,
    }))
}

/// GET /api/users/me/followed-tags (🔒, no rate limit): the caller's tags, newest follow first.
pub async fn list_followed_tags(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<FollowedTagsResponse>> {
    let rows: Vec<(String, String)> = sqlx::query_as(FOLLOWED_TAGS_LIST_SQL)
        .bind(&user.id)
        .fetch_all(&state.db)
        .await?;
    Ok(Json(FollowedTagsResponse {
        items: rows
            .into_iter()
            .map(|(tag, followed_at)| FollowedTag { tag, followed_at })
            .collect(),
        max: FOLLOWED_TAGS_MAX,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_followed_tag_trims_lowercases_and_validates() {
        assert_eq!(parse_followed_tag("Puzzle").unwrap(), "puzzle");
        assert_eq!(parse_followed_tag(" puzzle ").unwrap(), "puzzle");
        assert_eq!(parse_followed_tag("PIXEL-ART").unwrap(), "pixel-art");
        let l25 = "a".repeat(25);
        for bad in [
            "tower defense",
            "#puzzle",
            "1",
            "x",
            l25.as_str(),
            "café",
            "puzzle-",
            "",
            "  ",
            "CAFÉ",
        ] {
            assert!(parse_followed_tag(bad).is_err(), "{bad}");
        }
        assert_eq!(
            TAG_CAP_MESSAGE,
            format!("You can follow at most {FOLLOWED_TAGS_MAX} tags")
        );
    }
}
