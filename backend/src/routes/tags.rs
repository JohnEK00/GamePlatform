//! GET /api/tags

use axum::Json;
use axum::extract::State;

use crate::AppState;
use crate::error::AppResult;
use crate::models::TagCount;

/// The 50 most used tags of published games (`count DESC, tag ASC`). Review 14 M1: served from
/// the tags snapshot ([`crate::tags_snapshot`]), so it is up to `CREATORS_TTL_SECS` stale.
pub async fn list_tags(State(state): State<AppState>) -> AppResult<Json<Vec<TagCount>>> {
    let snap = state
        .tags
        .read(&state.db, state.config.creators_ttl)
        .await?;
    Ok(Json(snap.top()))
}
