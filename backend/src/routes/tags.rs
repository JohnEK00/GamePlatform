//! GET /api/tags, (F036) GET /api/tags/{tag}/collections, and (F054) GET /api/tags/{tag}/posts
//! and GET /api/tag-suggestions.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock};

use axum::Json;
use axum::extract::State;
use serde::{Deserialize, Serialize};
use sqlx::Row;

use crate::AppState;
use crate::auth::{AuthUser, MaybeAuthUser};
use crate::cursor;
use crate::error::{AppError, AppResult};
use crate::extract::{ApiPath, ApiQuery};
use crate::hashtags::{self, FIRST_PAGE_AT, TAG_MAX, TAG_POSTS_PAGE_SQL};
use crate::models::{CollectionSummary, Page, TagCount};
use crate::ratelimit::{ClientIp, Limit};
use crate::routes::collections::{
    COLLECTION_SELECT, CollectionRow, collections_from_rows, summaries_for,
};
use crate::routes::feed::parse_feed_limit;
use crate::routes::games::{TAG_LEN_MAX, limit_user, page_offset, parse_paging};
use crate::routes::posts::{Post, PostsQuery, posts_by_ids_sql, posts_for};
use crate::routes::search;
use crate::tag_collections_snapshot::TagCollectionsSnapshot;

pub const TAG_COLLECTIONS_PER_PAGE_DEFAULT: i64 = 12;
pub const TAG_COLLECTIONS_PER_PAGE_MAX: i64 = 48;

/// The 50 most used tags of published games (`count DESC, tag ASC`). Review 14 M1: served from
/// the tags snapshot ([`crate::tags_snapshot`]), so it is up to `CREATORS_TTL_SECS` stale.
pub async fn list_tags(State(state): State<AppState>) -> AppResult<Json<Vec<TagCount>>> {
    let snap = state
        .tags
        .read(&state.db, state.config.creators_ttl)
        .await?;
    Ok(Json(snap.top()))
}

/// F036: the public collections holding at least one published game with the tag (`?1`),
/// with how many such games each holds. `CROSS JOIN` fixes the order (the tag's `game_tags`
/// range, `games` by key, the covering `collection_games` index, then `collections` by key),
/// both secondary indexes are named, and `+g.published` / `+c.visibility` keep the planner off
/// `idx_games_pub_*` and `idx_collections_public_updated` (ARCHITECTURE § F036 additions).
const TAG_COLLECTIONS_FROM: &str = "FROM (SELECT cg.collection_id AS collection_id, \
       COUNT(*) AS matches \
       FROM game_tags t INDEXED BY idx_game_tags_tag_game \
       CROSS JOIN games g ON g.id = t.game_id \
       CROSS JOIN collection_games cg INDEXED BY idx_collection_games_game_coll \
         ON cg.game_id = t.game_id \
       WHERE t.tag = ?1 AND +g.published = 1 \
       GROUP BY cg.collection_id) m \
     CROSS JOIN collections c ON c.id = m.collection_id \
     WHERE +c.visibility = 'public'";

/// F036 page (`?1` normalised tag, `?2` limit, `?3` offset): `(collection_id, matches)` in
/// list order (matches desc, `updated_at` desc, `id` desc).
pub fn tag_collections_page_sql() -> String {
    format!(
        "SELECT m.collection_id, m.matches {TAG_COLLECTIONS_FROM} \
         ORDER BY m.matches DESC, c.updated_at DESC, c.id DESC LIMIT ?2 OFFSET ?3"
    )
}

/// F036 total (`?1` normalised tag); skipped when page 1 returns fewer than `perPage` rows.
pub fn tag_collections_total_sql() -> String {
    format!("SELECT COUNT(*) {TAG_COLLECTIONS_FROM}")
}

/// F036 the page's rows (`?1` JSON array of collection ids).
pub fn tag_collections_rows_sql() -> String {
    format!("{COLLECTION_SELECT} WHERE c.id IN (SELECT value FROM json_each(?1))")
}

/// F050 snapshot statement (`?1` normalised tag, `?2` = [`crate::tag_collections_snapshot::SNAPSHOT_IDS`]): the F036 page
/// statement with the list's `total` on every row.
pub fn tag_collections_snapshot_sql() -> String {
    format!(
        "SELECT m.collection_id, COUNT(*) OVER () AS total {TAG_COLLECTIONS_FROM} \
         ORDER BY m.matches DESC, c.updated_at DESC, c.id DESC LIMIT ?2"
    )
}

/// F050 rows of a snapshot page (`?1` JSON array of the slice, `?2` normalised tag), re-checked
/// at request time: public, and (review 17 L2) still holding a published game with the tag, as
/// the F036 list requires. `json_each` first, then `c` and `u` by primary key; the `EXISTS`
/// walks the collection's items (`cg` by its primary key, at most 100), probes `t` by its
/// primary key and `g` by key, so the whole re-check is at most 48 × 100 probes.
pub static TAG_SNAPSHOT_ROWS_SQL: LazyLock<String> = LazyLock::new(|| {
    let select = COLLECTION_SELECT.replacen(
        "FROM collections c JOIN users u",
        "FROM json_each(?1) j \
         CROSS JOIN collections c INDEXED BY sqlite_autoindex_collections_1 ON c.id = j.value \
         CROSS JOIN users u",
        1,
    );
    assert_ne!(
        select, COLLECTION_SELECT,
        "COLLECTION_SELECT's FROM clause changed"
    );
    format!(
        "{select} WHERE +c.visibility = 'public' AND c.published_games > 0 \
         AND EXISTS (SELECT 1 FROM collection_games cg \
           CROSS JOIN game_tags t ON t.game_id = cg.game_id AND t.tag = ?2 \
           CROSS JOIN games g ON g.id = cg.game_id \
           WHERE cg.collection_id = c.id AND +g.published = 1)"
    )
});

/// `GET /api/tags/{tag}/collections?page=&perPage=` (🔓): public collections featuring the
/// tag's published games. `gameCount`/`coverUrls` follow the F008 viewer rule.
///
/// Check order: `page` → `perPage` (400); a blank or over-long tag is an empty page at once
/// (no query, no token); then a `Limit::Search` token from the shared bucket (429); then the
/// statements run under a search permit ([`search::gated`]: two per client, a short FIFO wait,
/// then 503 with at most one token refund per second).
/// The top tag's list sorts every matching collection, so it is bounded like search (review 14
/// H1) instead of being able to hold every pool connection.
///
/// F050: after the token, a page of a hot tag that the snapshot covers
/// ([`TagCollectionsSnapshot::window`]) is served from it with no search permit: its rows are
/// loaded by primary key and re-checked ([`TAG_SNAPSHOT_ROWS_SQL`]), and `total` is the
/// snapshot's. Other tags, pages past the stored ids, a missing snapshot and
/// `CREATORS_TTL_SECS = 0` take the live path.
pub async fn list_tag_collections(
    State(state): State<AppState>,
    viewer: MaybeAuthUser,
    ip: ClientIp,
    ApiPath(tag): ApiPath<String>,
    ApiQuery(query): ApiQuery<PostsQuery>,
) -> AppResult<Json<Page<CollectionSummary>>> {
    let (page, per_page) = parse_paging(
        query.page.as_deref(),
        query.per_page.as_deref(),
        TAG_COLLECTIONS_PER_PAGE_DEFAULT,
    )?;
    let per_page = per_page.clamp(1, TAG_COLLECTIONS_PER_PAGE_MAX);
    let tag = tag.trim().to_lowercase();
    if tag.is_empty() || tag.chars().count() > TAG_LEN_MAX {
        return Ok(Json(Page {
            items: Vec::new(),
            total: 0,
            page,
            per_page,
        }));
    }
    let key = search::check_limit(&state, &viewer, &ip)?;
    if let Some(page) = snapshot_page(&state, viewer.id(), &tag, page, per_page).await? {
        return Ok(Json(page));
    }
    let work = tag_collections_page(
        state.clone(),
        viewer.id().map(str::to_string),
        tag,
        page,
        per_page,
    );
    Ok(Json(search::gated(&state, &key, work).await?))
}

/// F050: the page from the tag collections snapshot, or `None` when the snapshot is missing or
/// doesn't cover the request. The current snapshot is used as it is (the background task
/// refreshes it). Review 17 L1: with `CREATORS_TTL_SECS = 0` (tests, development) the snapshot
/// is skipped entirely and every request takes the live, gated path, instead of rebuilding all
/// [`crate::tag_collections_snapshot::HOT_TAGS`] lists inline per request with no permit.
async fn snapshot_page(
    state: &AppState,
    viewer: Option<&str>,
    tag: &str,
    page: i64,
    per_page: i64,
) -> AppResult<Option<Page<CollectionSummary>>> {
    if state.config.creators_ttl.is_zero() {
        return Ok(None);
    }
    let snap: Option<Arc<TagCollectionsSnapshot>> = state.tag_collections.current();
    let Some(snap) = snap else {
        return Ok(None);
    };
    let Some((ids, total)) = snap.window(tag, page_offset(page, per_page), per_page) else {
        return Ok(None);
    };
    let respond = |items: Vec<CollectionSummary>| {
        Some(Page {
            items,
            total,
            page,
            per_page,
        })
    };
    if ids.is_empty() {
        return Ok(respond(Vec::new()));
    }
    let ids_json =
        serde_json::to_string(ids).map_err(|e| AppError::Internal(format!("json: {e}")))?;
    let rows = sqlx::query(&TAG_SNAPSHOT_ROWS_SQL)
        .bind(ids_json)
        .bind(tag)
        .fetch_all(&state.db)
        .await?;
    let mut by_id: HashMap<String, CollectionRow> = collections_from_rows(&rows)?
        .into_iter()
        .map(|c| (c.id.clone(), c))
        .collect();
    // Snapshot order; rows that failed the re-check are left out (a shorter page).
    let ordered: Vec<CollectionRow> = ids.iter().filter_map(|id| by_id.remove(id)).collect();
    let items = summaries_for(state, &ordered, viewer).await?;
    Ok(respond(items))
}

// ---------------------------------------------------------------------------
// F054 tag posts and tag suggestions
// ---------------------------------------------------------------------------

/// Suggestions per response (spec § 0.6).
pub const TAG_SUGGEST_LIMIT: usize = 8;

const BAD_TAG_Q: &str = "q must be 1-24 letters, digits, hyphens or underscores";

#[derive(Debug, Deserialize, Default)]
pub struct TagPostsQuery {
    pub cursor: Option<String>,
    pub limit: Option<String>,
}

/// `TagPostsPage`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagPostsPage {
    /// As the caller sees them; newest post first.
    pub items: Vec<Post>,
    /// Opaque; `None` (null) when there are no more items.
    pub next_cursor: Option<String>,
}

/// `TagSuggestions` (at most [`TAG_SUGGEST_LIMIT`] items).
#[derive(Debug, Serialize)]
pub struct TagSuggestions {
    pub items: Vec<TagCount>,
}

#[derive(Debug, Deserialize, Default)]
pub struct TagSuggestQuery {
    pub q: Option<String>,
}

/// The tag posts `cursor`: absent or blank → `None` (the first page); otherwise the opaque
/// keyset of an earlier `nextCursor` ([`cursor::encode`] of the last row's `(createdAt,
/// postId)`, the saved-posts encoding), with a post id of `[0-9A-Za-z-]`; anything else → 400
/// `bad_request` `cursor is invalid`.
pub fn parse_tag_cursor(v: Option<&str>) -> AppResult<Option<(String, String)>> {
    let parsed = cursor::parse(v)?;
    if let Some((_, post_id)) = &parsed
        && post_id.contains('_')
    {
        return Err(AppError::BadRequest(cursor::BAD_CURSOR.into()));
    }
    Ok(parsed)
}

/// `q` of the tag suggestions without one optional leading `#`, lowercased: 1-24 of
/// `[A-Za-z0-9_-]`, else `None`.
pub fn parse_tag_q(raw: Option<&str>) -> Option<String> {
    let raw = raw?;
    let q = raw.strip_prefix('#').unwrap_or(raw);
    let n = q.chars().count();
    if n == 0 || n > TAG_MAX || !q.chars().all(hashtags::is_run_char) {
        return None;
    }
    Some(q.to_ascii_lowercase())
}

/// One [`TAG_POSTS_PAGE_SQL`] row: `(post id, created at)`.
type TagPostRow = (String, String);

/// `GET /api/tags/{tag}/posts?cursor=&limit=` (🔓, no rate limit, no search gate), in the API
/// § F054 order: `cursor` (400) → `limit` (400) → the tag (trimmed, lowercased; not a valid tag
/// name → the empty page with no query) → [`TAG_POSTS_PAGE_SQL`] with `limit + 1` →
/// [`posts_by_ids_sql`] → [`posts_for`] → page order. A post deleted between the two reads is
/// skipped without changing `nextCursor`. Blocks don't filter the list (clients collapse).
pub async fn list_tag_posts(
    State(state): State<AppState>,
    viewer: MaybeAuthUser,
    ApiPath(tag): ApiPath<String>,
    ApiQuery(query): ApiQuery<TagPostsQuery>,
) -> AppResult<Json<TagPostsPage>> {
    let cursor = parse_tag_cursor(query.cursor.as_deref())?;
    let limit = parse_feed_limit(query.limit.as_deref())?;
    let tag = tag.trim().to_lowercase();
    if !hashtags::is_tag(&tag) {
        return Ok(Json(TagPostsPage {
            items: Vec::new(),
            next_cursor: None,
        }));
    }
    let (after_at, after_post) = match &cursor {
        Some((at, pid)) => (at.as_str(), pid.as_str()),
        None => (FIRST_PAGE_AT, ""),
    };
    let mut rows: Vec<TagPostRow> = sqlx::query_as(TAG_POSTS_PAGE_SQL)
        .bind(&tag)
        .bind(after_at)
        .bind(after_post)
        .bind(limit + 1)
        .fetch_all(&state.db)
        .await?;
    let keep = usize::try_from(limit.max(0)).unwrap_or(usize::MAX);
    let next_cursor = if rows.len() > keep {
        rows.truncate(keep);
        rows.last().map(|(pid, at)| cursor::encode(at, pid))
    } else {
        None
    };
    if rows.is_empty() {
        return Ok(Json(TagPostsPage {
            items: Vec::new(),
            next_cursor,
        }));
    }
    let ids: Vec<&str> = rows.iter().map(|(pid, _)| pid.as_str()).collect();
    let json = serde_json::to_string(&ids).map_err(|e| AppError::Internal(format!("json: {e}")))?;
    let post_rows = sqlx::query(&posts_by_ids_sql())
        .bind(json)
        .fetch_all(&state.db)
        .await?;
    let mut posts: HashMap<String, Post> = posts_for(&state, &post_rows, viewer.id())
        .await?
        .into_iter()
        .map(|p| (p.id.clone(), p))
        .collect();
    let items = rows
        .into_iter()
        .filter_map(|(pid, _)| posts.remove(&pid))
        .collect();
    Ok(Json(TagPostsPage { items, next_cursor }))
}

/// `GET /api/tag-suggestions?q=` (🔒), in the API § F054 order: auth (401) →
/// `Limit::TagSuggest` (429) → `q` (400) → the tags snapshot (503 when never built) →
/// [`crate::tags_snapshot::TagsSnapshot::suggest`]. No SQL per request.
pub async fn tag_suggestions(
    State(state): State<AppState>,
    user: AuthUser,
    ApiQuery(query): ApiQuery<TagSuggestQuery>,
) -> AppResult<Json<TagSuggestions>> {
    limit_user(&state, Limit::TagSuggest, &user.id)?;
    let prefix =
        parse_tag_q(query.q.as_deref()).ok_or_else(|| AppError::BadRequest(BAD_TAG_Q.into()))?;
    let snap = state
        .tags
        .read(&state.db, state.config.creators_ttl)
        .await?;
    Ok(Json(TagSuggestions {
        items: snap.suggest(&prefix, TAG_SUGGEST_LIMIT),
    }))
}

/// The statements of one tag collections page (run under a search permit).
async fn tag_collections_page(
    state: AppState,
    viewer: Option<String>,
    tag: String,
    page: i64,
    per_page: i64,
) -> AppResult<Page<CollectionSummary>> {
    let respond = |total: i64, items: Vec<CollectionSummary>| Page {
        items,
        total,
        page,
        per_page,
    };
    let ids: Vec<String> = sqlx::query(&tag_collections_page_sql())
        .bind(&tag)
        .bind(per_page)
        .bind(page_offset(page, per_page))
        .fetch_all(&state.db)
        .await?
        .iter()
        .map(|r| r.try_get::<String, _>(0))
        .collect::<Result<_, _>>()?;
    let total: i64 = if page == 1 && (ids.len() as i64) < per_page {
        ids.len() as i64
    } else {
        sqlx::query_scalar(&tag_collections_total_sql())
            .bind(&tag)
            .fetch_one(&state.db)
            .await?
    };
    if ids.is_empty() {
        return Ok(respond(total, Vec::new()));
    }

    let ids_json =
        serde_json::to_string(&ids).map_err(|e| AppError::Internal(format!("json: {e}")))?;
    let rows = sqlx::query(&tag_collections_rows_sql())
        .bind(ids_json)
        .fetch_all(&state.db)
        .await?;
    let mut by_id: HashMap<String, CollectionRow> = collections_from_rows(&rows)?
        .into_iter()
        .filter(|c| c.visibility == "public")
        .map(|c| (c.id.clone(), c))
        .collect();
    // Page order; ids that vanished (or went private) between the two statements are skipped.
    let ordered: Vec<CollectionRow> = ids.iter().filter_map(|id| by_id.remove(id)).collect();
    let items = summaries_for(&state, &ordered, viewer.as_deref()).await?;
    Ok(respond(total, items))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notifications::b64url_encode;

    fn bad_request(r: AppResult<impl std::fmt::Debug>) -> String {
        match r {
            Err(AppError::BadRequest(m)) => m,
            other => panic!("expected a 400, got {other:?}"),
        }
    }

    #[test]
    fn tag_cursor_rules() {
        assert_eq!(parse_tag_cursor(None).unwrap(), None);
        assert_eq!(parse_tag_cursor(Some("")).unwrap(), None);
        assert_eq!(parse_tag_cursor(Some(" ")).unwrap(), None);
        let at = "2026-12-22T10:00:00.000Z";
        for pid in [
            "abc-1",
            "0b7e2c1a-5f43-4c56-9d1e-2a3b4c5d6e7f",
            &"x".repeat(64),
        ] {
            assert_eq!(
                parse_tag_cursor(Some(&cursor::encode(at, pid))).unwrap(),
                Some((at.to_string(), pid.to_string()))
            );
        }
        let enc = |s: &str| b64url_encode(s.as_bytes());
        for bad in [
            // The plain `{createdAt}_{postId}` form of the spec text is not accepted (the
            // cursor is the opaque saved-posts encoding).
            format!("{at}_abc-1"),
            enc(&format!("{at}abc-1")),
            enc("2026-12-22T10:00:00.00Z|abc-1"),
            enc("2026-13-22T10:00:00.000Z|abc-1"),
            enc("2026-12-2xT10:00:00.000Z|abc-1"),
            enc(&format!("{at}|")),
            enc(&format!("{at}|{}", "x".repeat(65))),
            enc(&format!("{at}|abc_1")),
            enc(&format!("{at}|abc%1")),
            "%%%".to_string(),
        ] {
            assert_eq!(
                bad_request(parse_tag_cursor(Some(&bad))),
                "cursor is invalid",
                "{bad}"
            );
        }
    }

    #[test]
    fn tag_q_rules() {
        assert_eq!(parse_tag_q(Some("Puz")).as_deref(), Some("puz"));
        assert_eq!(parse_tag_q(Some("#puz")).as_deref(), Some("puz"));
        assert_eq!(parse_tag_q(Some("pixel-ar")).as_deref(), Some("pixel-ar"));
        assert_eq!(parse_tag_q(Some("a_1")).as_deref(), Some("a_1"));
        assert_eq!(parse_tag_q(Some("1")).as_deref(), Some("1"));
        assert_eq!(
            parse_tag_q(Some(&format!("#{}", "a".repeat(24)))).map(|s| s.len()),
            Some(24)
        );
        for bad in ["", "#", "##puz", "a b", "é", "puz!", &"a".repeat(25)] {
            assert_eq!(parse_tag_q(Some(bad)), None, "{bad:?}");
        }
        assert_eq!(parse_tag_q(None), None);
    }
}
