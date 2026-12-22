//! F030 user posts (docs/API.md § F030 additions, docs/ARCHITECTURE.md § F030 additions):
//! `POST /api/posts`, `GET`/`DELETE /api/posts/{id}` and `GET /api/users/{username}/posts`.
//!
//! Posts are public plain text (1–500 code points, at most 12 lines) with an optional
//! attachment of one published game or one public collection. Creating a post writes a
//! `postCreated` activity event in the same transaction; deleting it cascades the event. The
//! attachment is resolved for each viewer at read time ([`posts_for`]).
//!
//! F031 (docs/API.md § F031 additions): every `Post` carries `hearts`, `myHeart`, `replyCount`
//! and `locked`; this module also has the heart (`PUT`/`DELETE /api/posts/{id}/heart`) and
//! lock (`PUT`/`DELETE /api/posts/{id}/lock`) handlers. Replies live in `post_replies.rs`.
//!
//! F045 (docs/API.md § F036 additions): every `Post` carries `pinned`; the author-only pin
//! handlers (`PUT`/`DELETE /api/posts/{id}/pin`) and [`load_pinned_post`] live here.
//!
//! F053 (docs/API.md § F053 additions): every `Post` carries `editedAt` and `canEdit`; the
//! author edits a post for 24 hours with `PATCH /api/posts/{id}` ([`edit_post`]).
//!
//! F055 (docs/API.md § F055 additions): every `Post` carries `saved` (the viewer's private save,
//! [`MY_SAVES_SQL`]); the save handlers live in `saved_posts.rs`.

use std::collections::HashMap;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use sqlx::sqlite::SqliteRow;

use crate::AppState;
use crate::activity;
use crate::auth::{AuthUser, MaybeAuthUser};
use crate::blocks;
use crate::error::{AppError, AppResult};
use crate::extract::{ApiJson, ApiPath, ApiQuery};
use crate::hashtags;
use crate::mentions::{self, MentionItem, NotifyItem};
use crate::models::{
    CollectionSummary, GAME_SELECT, GameSummary, Page, UserRef, game_row_from_row, now_rfc3339,
    user_ref_from_row,
};
use crate::notifications::{self as notif, Dedupe, Kind, NewNotification, post_group};
use crate::ratelimit::Limit;
use crate::routes::collections::{
    COLLECTION_SELECT, collections_from_rows, load_collection, summaries_for,
};
use crate::routes::games::{fetch_visible_game, limit_user, page_offset, parse_paging};
use crate::routes::screenshots::is_admin;
use crate::routes::users::is_forbidden_label_char;
use crate::screenshots::{post_image_url, post_thumb_url, remove_image_set};

pub const POST_BODY_MAX: usize = 500;
pub const POST_LINES_MAX: usize = 12;
pub const POSTS_PER_DAY_MAX: i64 = 25;
pub const POSTS_PER_PAGE_DEFAULT: i64 = 20;
pub const POSTS_PER_PAGE_MAX: i64 = 50;
/// F038: images per post.
pub const POST_IMAGES_MAX: usize = 4;
/// F038: alt text code points.
pub const ALT_MAX: usize = 400;
/// F053: posts and replies can be edited while `created_at > now − 24 h`.
pub const EDIT_WINDOW_HOURS: i64 = 24;

const NOT_FOUND: &str = "Post";
const POST_EDIT_WINDOW: &str = "Posts can be edited for 24 hours after posting";
const POST_EDIT_CONFLICT: &str =
    "This post was changed somewhere else. Close the editor and try again.";

/// F053: `now − 24 h` in the stored format (RFC3339 millis `Z`). An item is editable while its
/// `created_at` is greater (string compare: every stored time has this one format).
pub fn edit_cutoff(now: chrono::DateTime<Utc>) -> String {
    (now - Duration::hours(EDIT_WINDOW_HOURS)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// F053 `Post.canEdit`: the viewer is the author and the post was created after `cutoff`
/// ([`edit_cutoff`]); false when anonymous.
pub fn can_edit_post(
    viewer: Option<&str>,
    author_id: &str,
    created_at: &str,
    cutoff: &str,
) -> bool {
    viewer == Some(author_id) && created_at > cutoff
}

// ---------------------------------------------------------------------------
// F053 edit statements (ARCHITECTURE § F053 "Edit statements")
// ---------------------------------------------------------------------------

/// F053 (`?1` post): the first statement of the edit transaction (`BEGIN IMMEDIATE`); also the
/// pre-transaction lookup.
pub const EDIT_POST_ROW_SQL: &str = "SELECT author_id, body, created_at, edited_at FROM posts INDEXED BY sqlite_autoindex_posts_1 WHERE id = ?1";

/// F053 (`?1` post): the post's images, to validate listed ids and detect alt changes.
pub const POST_IMAGE_ALTS_SQL: &str = "SELECT id, alt FROM post_images INDEXED BY idx_post_images_post_pos WHERE post_id = ?1 ORDER BY position";

/// F053 (`?1` post, `?2` body, `?3` now): once per changing edit (alt-only edits rewrite the
/// same body).
pub const UPDATE_POST_SQL: &str = "UPDATE posts SET body = ?2, edited_at = ?3 WHERE id = ?1";

/// F053 (`?1` image, `?2` post, `?3` alt): once per changed alt; scoped by `post_id`.
pub const UPDATE_POST_IMAGE_ALT_SQL: &str = "UPDATE post_images INDEXED BY sqlite_autoindex_post_images_1 SET alt = ?3 WHERE id = ?1 AND post_id = ?2";

// ---------------------------------------------------------------------------
// Body rules
// ---------------------------------------------------------------------------

/// API § F030 "Body rules", in order: `\r\n`/`\r` → `\n` and trim; 1–500 code points; at most
/// 12 lines; no character from the shared forbidden set other than `\n` (which includes
/// U+2028/U+2029, so they can't bypass the line cap). Returns the text to store.
pub fn validate_post_body(raw: &str) -> AppResult<String> {
    validate_post_text(raw, false)
}

/// The F030 body rules; with `allow_empty` (F038: a post with at least one image) the trimmed
/// text may also be empty (0–500 code points). The message is the same either way.
pub fn validate_post_text(raw: &str, allow_empty: bool) -> AppResult<String> {
    let normalised = raw.replace("\r\n", "\n").replace('\r', "\n");
    let text = normalised.trim();
    let n = text.chars().count();
    if (n == 0 && !allow_empty) || n > POST_BODY_MAX {
        return Err(AppError::validation("body must be 1–500 characters"));
    }
    if text.matches('\n').count() > POST_LINES_MAX - 1 {
        return Err(AppError::validation("body must be at most 12 lines"));
    }
    if text
        .chars()
        .any(|c| c != '\n' && is_forbidden_label_char(c))
    {
        return Err(AppError::validation("body must be plain text"));
    }
    Ok(text.to_string())
}

/// F038 (spec § 0.5) alt text rules, in order: `None` → `""`, trimmed (`str::trim`); at most
/// 400 code points; no character from the shared forbidden set (`\n` included: alt text is one
/// line). Returns the text to store.
pub fn validate_alt(raw: Option<&str>) -> AppResult<String> {
    let text = raw.unwrap_or("").trim();
    if text.chars().count() > ALT_MAX {
        return Err(AppError::validation(format!(
            "alt must be at most {ALT_MAX} characters"
        )));
    }
    if text.chars().any(is_forbidden_label_char) {
        return Err(AppError::validation("alt must be plain text"));
    }
    Ok(text.to_string())
}

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

/// F038 `PostImage` (API § F038 "Types").
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PostImage {
    pub id: String,
    pub image_url: String,
    pub thumb_url: String,
    pub width: i64,
    pub height: i64,
    /// `""` = no description.
    pub alt: String,
}

/// F038 `CreatePostImageRef`: a pending upload of the caller's, with optional alt text.
#[derive(Debug, Deserialize)]
pub struct CreatePostImageRef {
    pub id: String,
    #[serde(default)]
    pub alt: Option<String>,
}

/// `PostAttachment`: for type `"game"` only `game` may be set, for `"collection"` only
/// `collection`; a target the viewer can't see (or that was deleted) is `None`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PostAttachment {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub game: Option<GameSummary>,
    pub collection: Option<CollectionSummary>,
}

/// F053 `EditPostImageRef`: one of the post's images and its new description (`null` and
/// absent mean `""`).
#[derive(Debug, Deserialize)]
pub struct EditPostImageRef {
    pub id: String,
    #[serde(default)]
    pub alt: Option<String>,
}

/// F053 `EditPostRequest`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditPostBody {
    pub body: String,
    /// Only the images whose alt changes; `null`, absent and `[]` mean none.
    #[serde(default)]
    pub images: Option<Vec<EditPostImageRef>>,
    /// The `editedAt` the editor was opened with; absent = `null`.
    #[serde(default)]
    pub base_edited_at: Option<String>,
}

/// `Post` (API § F030 "Types").
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Post {
    pub id: String,
    pub author: UserRef,
    pub body: String,
    pub attachment: Option<PostAttachment>,
    pub created_at: String,
    /// The viewer is the author or an admin; false when anonymous.
    pub can_delete: bool,
    /// `/p/{id}` (in-app route).
    pub path: String,
    /// F031: distinct users who hearted the post (>= 0).
    pub hearts: i64,
    /// F031: the viewer hearted it; false when anonymous.
    pub my_heart: bool,
    /// F055: the viewer saved this post; false when anonymous
    pub saved: bool,
    /// F031: replies on the post (0–200).
    pub reply_count: i64,
    /// F031: replies turned off by the author or an admin (only they can still reply).
    pub locked: bool,
    /// F045: the author pinned this post to their profile (at most one per author).
    pub pinned: bool,
    /// F038: 0–4 images in position order
    pub images: Vec<PostImage>,
    /// F046: the users resolved when the post was written, in first-appearance order (0–5).
    pub mentions: Vec<UserRef>,
    /// F053: the last edit that changed something; `None` (null) when never edited.
    pub edited_at: Option<String>,
    /// F053: the viewer is the author and `createdAt` is less than 24 hours ago; false when
    /// anonymous.
    pub can_edit: bool,
    /// F040: `GET /api/posts/{id}` only (the viewer muted this post; false when not or when
    /// anonymous). `None`, so absent, on every other response: lists pay no per-item probe.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notifications_muted: Option<bool>,
}

/// `PostHeartResponse` (API § F031).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PostHeartResponse {
    pub hearted: bool,
    pub hearts: i64,
}

/// `CreatePostRequest`. `null` and absent attachment ids both mean "none".
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePostBody {
    pub body: String,
    #[serde(default)]
    pub game_id: Option<String>,
    #[serde(default)]
    pub collection_id: Option<String>,
    /// F038: 0–4 pending uploads; `null`, absent and `[]` all mean none.
    #[serde(default)]
    pub images: Option<Vec<CreatePostImageRef>>,
}

/// Post columns + author (`a_` prefix). Append `WHERE …` (always a filter on `p`).
///
/// `CROSS JOIN` pins `posts` as the outer loop (SQLite never reorders it). With the F031
/// columns the planner otherwise may scan `users` first and sort the profile page in a temp
/// B-tree instead of walking `idx_posts_author_created`.
pub const POST_SELECT: &str = "SELECT p.id, p.author_id, p.body, p.attachment_type, p.game_id, \
     p.collection_id, p.created_at, p.hearts, p.reply_count, p.locked_at, p.pinned_at, \
     p.edited_at, u.id AS a_id, u.username AS a_username, u.display_name AS a_display_name, \
     u.avatar_ext AS a_avatar_ext, u.avatar_version AS a_avatar_version \
     FROM posts p CROSS JOIN users u ON u.id = p.author_id";

/// F040 `GET /api/posts/{id}`: [`POST_SELECT`] plus `notifications_muted`, the
/// [`crate::notifications::POST_MUTED_SQL`] probe as a column (`?1` post id, `?2` viewer id
/// or NULL: false when anonymous).
pub fn post_permalink_sql() -> String {
    POST_SELECT.replacen(
        " FROM posts p ",
        ", (?2 IS NOT NULL AND EXISTS (SELECT 1 FROM post_mutes pm \
           INDEXED BY sqlite_autoindex_post_mutes_1 \
           WHERE pm.user_id = ?2 AND pm.post_id = p.id)) AS notifications_muted \
         FROM posts p ",
        1,
    ) + " WHERE p.id = ?1"
}

/// The posts of a keyset page (`?1` JSON array of post ids): the feed's post batch form, one
/// primary-key probe per id. Rows come back in any order; callers map them to page order and
/// skip missing posts. Used by the F055 saved posts and the F054 tag posts lists.
pub fn posts_by_ids_sql() -> String {
    format!("{POST_SELECT} WHERE p.id IN (SELECT value FROM json_each(?1))")
}

/// F030 profile list page (`?1` author id, `?2` limit, `?3` offset). A test asserts the plan
/// walks `idx_posts_author_created` without a temp B-tree sort.
pub fn user_posts_page_sql() -> String {
    format!(
        "{POST_SELECT} WHERE p.author_id = ?1 ORDER BY p.created_at DESC, p.id LIMIT ?2 OFFSET ?3"
    )
}

/// F043/F044 posts about a game (`?1` game id, `?2` limit, `?3` offset). Walks
/// `idx_posts_game_created`; `POST_SELECT`'s `CROSS JOIN` keeps `posts` outside.
pub fn game_posts_page_sql() -> String {
    format!(
        "{POST_SELECT} WHERE p.game_id = ?1 ORDER BY p.created_at DESC, p.id LIMIT ?2 OFFSET ?3"
    )
}

/// F043/F044 posts about a collection (`?1` collection id, `?2` limit, `?3` offset). Walks
/// `idx_posts_collection_created`.
pub fn collection_posts_page_sql() -> String {
    format!(
        "{POST_SELECT} WHERE p.collection_id = ?1 ORDER BY p.created_at DESC, p.id \
         LIMIT ?2 OFFSET ?3"
    )
}

/// F043/F044 totals (`?1` target id), answered from the per-target indexes.
pub const GAME_POSTS_COUNT_SQL: &str = "SELECT COUNT(*) FROM posts WHERE game_id = ?1";
pub const COLLECTION_POSTS_COUNT_SQL: &str = "SELECT COUNT(*) FROM posts WHERE collection_id = ?1";

/// F031 `myHeart` for a page of posts (`?1` viewer id, `?2` JSON array of distinct post ids):
/// the ids that the viewer hearted. Driven from the id list, one primary-key probe
/// `(post_id, user_id)` each; with `ANALYZE` statistics the earlier
/// `WHERE user_id = ?1 AND post_id IN (…)` form was planned as `SCAN post_hearts`. A test
/// checks the plan.
pub const MY_HEARTS_SQL: &str = "SELECT j.value FROM json_each(?2) j \
     CROSS JOIN post_hearts h INDEXED BY sqlite_autoindex_post_hearts_1 \
     ON h.post_id = j.value AND h.user_id = ?1";

/// F055 `Post.saved` (`?1` viewer, `?2` JSON array of the response's distinct post ids): the ids
/// the viewer saved, once per [`posts_for`] call when signed in. Driven from the id list, one
/// `(user_id, post_id)` primary-key probe each.
pub const MY_SAVES_SQL: &str = "SELECT j.value FROM json_each(?2) j \
     CROSS JOIN post_saves s INDEXED BY sqlite_autoindex_post_saves_1 \
     ON s.user_id = ?1 AND s.post_id = j.value";

/// F045 the author's pinned post (`?1` author id): [`POST_SELECT`] with the partial index
/// named on `posts`. The `WHERE` repeats `pinned_at IS NOT NULL`, which the partial index needs.
pub fn pinned_post_sql() -> String {
    format!(
        "{} WHERE p.author_id = ?1 AND p.pinned_at IS NOT NULL",
        POST_SELECT.replacen(
            "FROM posts p ",
            "FROM posts p INDEXED BY idx_posts_author_pinned ",
            1
        )
    )
}

/// F045 pin, step 1 (`?1` author id, `?2` post id): clear the author's other pin first, so the
/// unique partial index never sees two pinned rows for one author.
pub const UNPIN_OTHERS_SQL: &str = "UPDATE posts INDEXED BY idx_posts_author_pinned \
     SET pinned_at = NULL WHERE author_id = ?1 AND pinned_at IS NOT NULL AND id <> ?2";

/// F045 pin, step 2 (`?1` author id, `?2` post id, `?3` now): keeps the first `pinned_at`.
/// 0 rows (the post was deleted meanwhile) → 404 and the transaction rolls back.
pub const PIN_SQL: &str = "UPDATE posts SET pinned_at = COALESCE(pinned_at, ?3) \
     WHERE id = ?2 AND author_id = ?1";

/// F045 unpin (`?1` post id, `?2` author id).
pub const UNPIN_SQL: &str = "UPDATE posts SET pinned_at = NULL WHERE id = ?1 AND author_id = ?2";

/// F030 guarded insert: the post is written only while the author has fewer than
/// [`POSTS_PER_DAY_MAX`] posts created after `?8` (now − 24 h).
const GUARDED_INSERT_SQL: &str = "\
    INSERT INTO posts (id, author_id, body, attachment_type, game_id, collection_id, created_at) \
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 \
    WHERE (SELECT COUNT(*) FROM posts WHERE author_id = ?2 AND created_at > ?8) < ?9";

/// F038 attach one pending image (`?1` post id, `?2` position, `?3` alt, `?4` image id, `?5`
/// author id, `?6` cutoff = now − 24 h). Inside `create_post`'s `BEGIN IMMEDIATE` transaction,
/// after the guarded insert; 0 rows (unknown, someone else's, posted or expired) → 422 and the
/// whole post rolls back.
pub const ATTACH_IMAGE_SQL: &str = "\
UPDATE post_images INDEXED BY sqlite_autoindex_post_images_1
SET post_id = ?1, position = ?2, alt = ?3
WHERE id = ?4 AND uploader_id = ?5 AND post_id IS NULL AND created_at > ?6";

/// F038 the images of a page of posts (`?1` JSON array of the post ids), once per
/// [`posts_for`] call; grouped by `post_id` and sorted by `position` in Rust.
pub const POST_IMAGES_FOR_SQL: &str = "\
SELECT pi.post_id, pi.position, pi.id, pi.ext, pi.width, pi.height, pi.alt
FROM json_each(?1) j
CROSS JOIN post_images pi INDEXED BY idx_post_images_post_pos ON pi.post_id = j.value";

/// F038 a post's image ids (`?1` post id): [`remove_post`], inside its transaction before the
/// delete, so the files can be removed after the commit.
pub const POST_IMAGE_IDS_SQL: &str =
    "SELECT id FROM post_images INDEXED BY idx_post_images_post_pos WHERE post_id = ?1";

fn json_list(v: &[String]) -> AppResult<String> {
    serde_json::to_string(v).map_err(|e| AppError::Internal(format!("json: {e}")))
}

fn push_unique(list: &mut Vec<String>, v: Option<String>) {
    if let Some(v) = v
        && !list.contains(&v)
    {
        list.push(v);
    }
}

/// F038: the images of the posts `ids`, by post id, each list in position order. One
/// statement ([`POST_IMAGES_FOR_SQL`]).
pub(crate) async fn images_for(
    state: &AppState,
    ids: &[String],
) -> AppResult<HashMap<String, Vec<PostImage>>> {
    let mut out: HashMap<String, Vec<(i64, PostImage)>> = HashMap::new();
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = sqlx::query(POST_IMAGES_FOR_SQL)
        .bind(json_list(ids)?)
        .fetch_all(&state.db)
        .await?;
    for r in &rows {
        let post_id: String = r.try_get("post_id")?;
        let position: i64 = r.try_get("position")?;
        let id: String = r.try_get("id")?;
        let ext: String = r.try_get("ext")?;
        out.entry(post_id).or_default().push((
            position,
            PostImage {
                image_url: post_image_url(&id, &ext),
                thumb_url: post_thumb_url(&id),
                width: r.try_get("width")?,
                height: r.try_get("height")?,
                alt: r.try_get("alt")?,
                id,
            },
        ));
    }
    Ok(out
        .into_iter()
        .map(|(k, mut v)| {
            v.sort_by_key(|(p, _)| *p);
            (k, v.into_iter().map(|(_, i)| i).collect())
        })
        .collect())
}

/// Posts for `rows` (selected with [`POST_SELECT`]) as `viewer` sees them, in row order. A
/// fixed number of queries per call (ARCHITECTURE § F030 "Read assembly"): `is_admin` once,
/// one game query, one collection query plus [`summaries_for`], (F031) one `myHeart` query and
/// (F055) one `saved` query ([`MY_SAVES_SQL`]) when the viewer is signed in, and (F038) one
/// images query.
pub(crate) async fn posts_for(
    state: &AppState,
    rows: &[SqliteRow],
    viewer: Option<&str>,
) -> AppResult<Vec<Post>> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let admin = is_admin(state, viewer).await?;
    let post_ids: Vec<String> = rows
        .iter()
        .map(|r| r.try_get::<String, _>("id"))
        .collect::<Result<_, _>>()?;

    let mut game_ids: Vec<String> = Vec::new();
    let mut collection_ids: Vec<String> = Vec::new();
    for r in rows {
        push_unique(&mut game_ids, r.try_get("game_id")?);
        push_unique(&mut collection_ids, r.try_get("collection_id")?);
    }

    let mut games: HashMap<String, GameSummary> = HashMap::new();
    if !game_ids.is_empty() {
        let game_rows = sqlx::query(&format!(
            "{GAME_SELECT} WHERE g.id IN (SELECT value FROM json_each(?))"
        ))
        .bind(json_list(&game_ids)?)
        .fetch_all(&state.db)
        .await?;
        for gr in &game_rows {
            let g = game_row_from_row(gr)?;
            if g.visible_to(viewer) {
                games.insert(g.id.clone(), g.summary());
            }
        }
    }

    let mut collections: HashMap<String, CollectionSummary> = HashMap::new();
    if !collection_ids.is_empty() {
        let crow = sqlx::query(&format!(
            "{COLLECTION_SELECT} WHERE c.id IN (SELECT value FROM json_each(?))"
        ))
        .bind(json_list(&collection_ids)?)
        .fetch_all(&state.db)
        .await?;
        let visible: Vec<_> = collections_from_rows(&crow)?
            .into_iter()
            .filter(|c| c.visible_to(viewer, admin))
            .collect();
        for s in summaries_for(state, &visible, viewer).await? {
            collections.insert(s.id.clone(), s);
        }
    }

    let mut distinct: Vec<String> = Vec::with_capacity(post_ids.len());
    for id in &post_ids {
        push_unique(&mut distinct, Some(id.clone()));
    }

    // F031: which of these posts the viewer hearted. F055: and saved (one probe per distinct
    // post).
    let mut hearted: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut saved: std::collections::HashSet<String> = std::collections::HashSet::new();
    if let Some(v) = viewer {
        hearted = sqlx::query_scalar::<_, String>(MY_HEARTS_SQL)
            .bind(v)
            .bind(json_list(&post_ids)?)
            .fetch_all(&state.db)
            .await?
            .into_iter()
            .collect();
        saved = sqlx::query_scalar::<_, String>(MY_SAVES_SQL)
            .bind(v)
            .bind(json_list(&distinct)?)
            .fetch_all(&state.db)
            .await?
            .into_iter()
            .collect();
    }

    // F038: every post's images, the same for every viewer.
    let images = images_for(state, &distinct).await?;
    // F046: every post's mentions, the same for every viewer (one statement).
    let mentions = mentions::for_posts(&state.db, &distinct).await?;
    // F053: `canEdit` from the row (no query).
    let cutoff = edit_cutoff(Utc::now());

    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        let id: String = r.try_get("id")?;
        let author_id: String = r.try_get("author_id")?;
        let kind: Option<String> = r.try_get("attachment_type")?;
        let attachment = match kind.as_deref() {
            None => None,
            Some("game") => Some(PostAttachment {
                kind: "game",
                game: r
                    .try_get::<Option<String>, _>("game_id")?
                    .and_then(|gid| games.get(&gid).cloned()),
                collection: None,
            }),
            Some("collection") => Some(PostAttachment {
                kind: "collection",
                game: None,
                collection: r
                    .try_get::<Option<String>, _>("collection_id")?
                    .and_then(|cid| collections.get(&cid).cloned()),
            }),
            Some(other) => {
                tracing::warn!(post_id = %id, attachment_type = other, "unknown post attachment type");
                None
            }
        };
        let can_delete = match viewer {
            None => false,
            Some(v) => admin || v == author_id,
        };
        let created_at: String = r.try_get("created_at")?;
        let can_edit = can_edit_post(viewer, &author_id, &created_at, &cutoff);
        out.push(Post {
            path: format!("/p/{id}"),
            author: user_ref_from_row(r, "a_")?,
            body: r.try_get("body")?,
            attachment,
            created_at,
            can_delete,
            edited_at: r.try_get("edited_at")?,
            can_edit,
            hearts: r.try_get("hearts")?,
            my_heart: hearted.contains(&id),
            saved: saved.contains(&id),
            reply_count: r.try_get("reply_count")?,
            locked: r.try_get::<Option<String>, _>("locked_at")?.is_some(),
            pinned: r.try_get::<Option<String>, _>("pinned_at")?.is_some(),
            images: images.get(&id).cloned().unwrap_or_default(),
            mentions: mentions.get(&id).cloned().unwrap_or_default(),
            notifications_muted: None,
            id,
        });
    }
    Ok(out)
}

pub(crate) async fn load_post(state: &AppState, id: &str, viewer: Option<&str>) -> AppResult<Post> {
    let row = sqlx::query(&format!("{POST_SELECT} WHERE p.id = ?"))
        .bind(id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found(NOT_FOUND))?;
    posts_for(state, std::slice::from_ref(&row), viewer)
        .await?
        .pop()
        .ok_or_else(|| AppError::not_found(NOT_FOUND))
}

/// F045: the author's pinned post as `viewer` sees it, or `None`. One index probe, plus the
/// [`posts_for`] batch when a post is pinned.
pub(crate) async fn load_pinned_post(
    state: &AppState,
    author_id: &str,
    viewer: Option<&str>,
) -> AppResult<Option<Post>> {
    let row = sqlx::query(&pinned_post_sql())
        .bind(author_id)
        .fetch_optional(&state.db)
        .await?;
    match row {
        None => Ok(None),
        Some(row) => Ok(posts_for(state, std::slice::from_ref(&row), viewer)
            .await?
            .pop()),
    }
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

/// `POST /api/posts` (🔒): auth → JSON → `Limit::Post` (429) → body rules (422; F038: empty
/// allowed with images) → attachment (422/404) → (F038) image list rules (422) → one
/// `BEGIN IMMEDIATE` transaction: guarded insert under the 24-hour cap (422), (F038) each image
/// attached in list order (422 `Image {k} is no longer available…`, everything rolled back) and
/// the `postCreated` event → 201.
pub async fn create_post(
    State(state): State<AppState>,
    user: AuthUser,
    ApiJson(req): ApiJson<CreatePostBody>,
) -> AppResult<(StatusCode, Json<Post>)> {
    limit_user(&state, Limit::Post, &user.id)?;
    let image_refs = req.images.unwrap_or_default();
    // F038: with at least one image the body may be empty.
    let body = validate_post_text(&req.body, !image_refs.is_empty())?;
    if req.game_id.is_some() && req.collection_id.is_some() {
        return Err(AppError::validation(
            "A post can have at most one attachment",
        ));
    }
    let (attachment_type, game_id, collection_id, attached_owner) =
        if let Some(gid) = req.game_id.as_deref() {
            let game = fetch_visible_game(&state, gid, Some(&user.id)).await?;
            if !game.published {
                return Err(AppError::validation("Only published games can be attached"));
            }
            (Some("game"), Some(game.id), None, Some(game.owner_id))
        } else if let Some(cid) = req.collection_id.as_deref() {
            let admin = is_admin(&state, Some(&user.id)).await?;
            let c = load_collection(&state, cid, Some(&user.id), admin).await?;
            if c.visibility != "public" {
                return Err(AppError::validation(
                    "Only public collections can be attached",
                ));
            }
            (Some("collection"), None, Some(c.id), Some(c.owner_id))
        } else {
            (None, None, None, None)
        };
    // F042: 403 while a block exists either way with the attachment's owner (after the
    // attachment's 404/422, before the F038 image rules).
    blocks::ensure_can_interact(&state, &user.id, &[attached_owner.as_deref()]).await?;

    // F038 step 6: the image list rules, first failure wins.
    if image_refs.len() > POST_IMAGES_MAX {
        return Err(AppError::validation(format!(
            "A post can have at most {POST_IMAGES_MAX} images"
        )));
    }
    for (i, r) in image_refs.iter().enumerate() {
        if image_refs[..i].iter().any(|o| o.id == r.id) {
            return Err(AppError::validation("Each image can be added only once"));
        }
    }
    let alts = image_refs
        .iter()
        .map(|r| validate_alt(r.alt.as_deref()))
        .collect::<AppResult<Vec<String>>>()?;

    let id = uuid::Uuid::new_v4().to_string();
    let now_dt = Utc::now();
    let now = now_dt.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let cutoff =
        (now_dt - Duration::hours(24)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    let inserted = sqlx::query(GUARDED_INSERT_SQL)
        .bind(&id)
        .bind(&user.id)
        .bind(&body)
        .bind(attachment_type)
        .bind(&game_id)
        .bind(&collection_id)
        .bind(&now)
        .bind(&cutoff)
        .bind(POSTS_PER_DAY_MAX)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    if inserted == 0 {
        return Err(AppError::validation(format!(
            "You can post at most {POSTS_PER_DAY_MAX} times in 24 hours"
        )));
    }
    // F038 step 7: attach each image in list order. A failure drops `tx`, which rolls back the
    // post and every earlier attach, so the images stay pending and the cap is unchanged.
    for (k, (r, alt)) in image_refs.iter().zip(&alts).enumerate() {
        let attached = sqlx::query(ATTACH_IMAGE_SQL)
            .bind(&id)
            .bind(k as i64)
            .bind(alt)
            .bind(&r.id)
            .bind(&user.id)
            .bind(&cutoff)
            .execute(&mut *tx)
            .await?
            .rows_affected();
        if attached == 0 {
            return Err(AppError::validation(format!(
                "Image {} is no longer available; upload it again",
                k + 1
            )));
        }
    }
    // F046: the mentions, resolved once, in the post's transaction (a failure rolls it back).
    let mentioned = mentions::store(&mut tx, MentionItem::Post(&id), &body).await?;
    // F054: the post's #tags, in the same transaction (a failure rolls the post back).
    hashtags::store(&mut tx, &id, &body).await?;
    activity::record_post_created(&mut tx, &user.id, &id, &now).await;
    tx.commit().await?;
    // F046: best effort, after the commit (posts have no other notifications).
    mentions::notify(
        &state,
        &user.id,
        NotifyItem::post(&id),
        mentioned,
        &[],
        Dedupe::None,
    )
    .await;

    let post = load_post(&state, &id, Some(&user.id)).await?;
    Ok((StatusCode::CREATED, Json(post)))
}

/// `GET /api/posts/{id}` (🔓, no rate limit). F040: the only response with
/// `notificationsMuted` (one `post_mutes` probe when signed in).
pub async fn get_post(
    State(state): State<AppState>,
    viewer: MaybeAuthUser,
    ApiPath(id): ApiPath<String>,
) -> AppResult<Json<Post>> {
    // F040: `notificationsMuted` is a column of the post's own row statement (one primary-key
    // probe of `post_mutes`), so the permalink keeps its statement count.
    let row = sqlx::query(&post_permalink_sql())
        .bind(&id)
        .bind(viewer.id())
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found(NOT_FOUND))?;
    let muted: bool = row.try_get("notifications_muted")?;
    let mut post = posts_for(&state, std::slice::from_ref(&row), viewer.id())
        .await?
        .pop()
        .ok_or_else(|| AppError::not_found(NOT_FOUND))?;
    post.notifications_muted = Some(muted);
    Ok(Json(post))
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PostsQuery {
    pub page: Option<String>,
    pub per_page: Option<String>,
}

/// `GET /api/users/{username}/posts?page=&perPage=` (🔓, no rate limit): every post of the
/// user, newest first. The user is looked up before paging is parsed.
pub async fn list_user_posts(
    State(state): State<AppState>,
    viewer: MaybeAuthUser,
    ApiPath(username): ApiPath<String>,
    ApiQuery(query): ApiQuery<PostsQuery>,
) -> AppResult<Json<Page<Post>>> {
    let author: String = sqlx::query_scalar("SELECT id FROM users WHERE username_lower = ?")
        .bind(username.to_lowercase())
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("User"))?;
    let (page, per_page) = parse_paging(
        query.page.as_deref(),
        query.per_page.as_deref(),
        POSTS_PER_PAGE_DEFAULT,
    )?;
    let per_page = per_page.clamp(1, POSTS_PER_PAGE_MAX);
    let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM posts WHERE author_id = ?1")
        .bind(&author)
        .fetch_one(&state.db)
        .await?;
    let rows = sqlx::query(&user_posts_page_sql())
        .bind(&author)
        .bind(per_page)
        .bind(page_offset(page, per_page))
        .fetch_all(&state.db)
        .await?;
    let items = posts_for(&state, &rows, viewer.id()).await?;
    Ok(Json(Page {
        items,
        total,
        page,
        per_page,
    }))
}

/// One page of posts attached to a target, shared by the F043/F044 lists.
async fn attached_posts_page(
    state: &AppState,
    viewer: Option<&str>,
    target_id: &str,
    query: &PostsQuery,
    page_sql: &str,
    count_sql: &str,
) -> AppResult<Page<Post>> {
    let (page, per_page) = parse_paging(
        query.page.as_deref(),
        query.per_page.as_deref(),
        POSTS_PER_PAGE_DEFAULT,
    )?;
    let per_page = per_page.clamp(1, POSTS_PER_PAGE_MAX);
    let total: i64 = sqlx::query_scalar(count_sql)
        .bind(target_id)
        .fetch_one(&state.db)
        .await?;
    let rows = sqlx::query(page_sql)
        .bind(target_id)
        .bind(per_page)
        .bind(page_offset(page, per_page))
        .fetch_all(&state.db)
        .await?;
    let items = posts_for(state, &rows, viewer).await?;
    Ok(Page {
        items,
        total,
        page,
        per_page,
    })
}

/// `GET /api/games/{id}/posts?page=&perPage=` (🔓, no rate limit): posts with this game
/// attached, newest first. 404 `Game not found` (the `GET /api/games/{id}` rule) → `page` →
/// `perPage`.
pub async fn list_game_posts(
    State(state): State<AppState>,
    viewer: MaybeAuthUser,
    ApiPath(id): ApiPath<String>,
    ApiQuery(query): ApiQuery<PostsQuery>,
) -> AppResult<Json<Page<Post>>> {
    let game = fetch_visible_game(&state, &id, viewer.id()).await?;
    let page = attached_posts_page(
        &state,
        viewer.id(),
        &game.id,
        &query,
        &game_posts_page_sql(),
        GAME_POSTS_COUNT_SQL,
    )
    .await?;
    Ok(Json(page))
}

/// `GET /api/collections/{id}/posts?page=&perPage=` (🔓, no rate limit): posts with this
/// collection attached, newest first. 404 `Collection not found` (the
/// `GET /api/collections/{id}` rule: public, owner or admin) → `page` → `perPage`.
pub async fn list_collection_posts(
    State(state): State<AppState>,
    viewer: MaybeAuthUser,
    ApiPath(id): ApiPath<String>,
    ApiQuery(query): ApiQuery<PostsQuery>,
) -> AppResult<Json<Page<Post>>> {
    let admin = is_admin(&state, viewer.id()).await?;
    let c = load_collection(&state, &id, viewer.id(), admin).await?;
    let page = attached_posts_page(
        &state,
        viewer.id(),
        &c.id,
        &query,
        &collection_posts_page_sql(),
        COLLECTION_POSTS_COUNT_SQL,
    )
    .await?;
    Ok(Json(page))
}

/// Delete a post (`DELETE /api/posts/{id}` and the report `delete` action), in one
/// transaction: open `post` reports on it and (F031) open `postReply` reports on its replies
/// are resolved with `delete`, then the row is deleted. Cascades: its `postCreated` event, its
/// replies, hearts and both post kinds' notifications. An unknown id is a no-op.
///
/// F038: the post's image ids are read in the transaction (the rows cascade with the post), and
/// their files are removed after the commit (best effort; a crash in between leaves orphans for
/// the startup sweep).
///
/// Review 16 L1: `BEGIN IMMEDIATE` takes the write lock before the image-id read. A deferred
/// `BEGIN` would start a read snapshot there, and a write committed by another connection
/// before the `UPDATE` would then fail it at once with `SQLITE_BUSY_SNAPSHOT` (a 500; the busy
/// timeout doesn't apply). Now a concurrent writer just makes it wait under `busy_timeout`.
pub async fn remove_post(state: &AppState, id: &str) -> AppResult<()> {
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    let image_ids: Vec<String> = sqlx::query_scalar(POST_IMAGE_IDS_SQL)
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
    sqlx::query(
        "UPDATE reports SET status = 'resolved', resolution = 'delete', resolved_at = ?2 \
         WHERE status = 'open' AND ((target_type = 'post' AND target_id = ?1) \
           OR (target_type = 'postReply' AND target_id IN \
             (SELECT id FROM post_replies WHERE post_id = ?1)))",
    )
    .bind(id)
    .bind(now_rfc3339())
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM posts WHERE id = ?1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let dir = state.storage.post_images_dir();
    for image_id in &image_ids {
        remove_image_set(&dir, image_id).await;
    }
    // F041: the post stops previewing at once.
    state.previews.clear();
    Ok(())
}

/// `DELETE /api/posts/{id}` (🔒 author or admin, no rate limit): 404 → 403 → 204.
pub async fn delete_post(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(id): ApiPath<String>,
) -> AppResult<StatusCode> {
    let author: String = sqlx::query_scalar("SELECT author_id FROM posts WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found(NOT_FOUND))?;
    if author != user.id && !is_admin(&state, Some(&user.id)).await? {
        return Err(AppError::forbidden());
    }
    remove_post(&state, &id).await?;
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------------
// F053 edits
// ---------------------------------------------------------------------------

/// [`EDIT_POST_ROW_SQL`]: `(author_id, body, created_at, edited_at)`.
type EditPostRow = (String, String, String, Option<String>);

/// `PATCH /api/posts/{id}` (🔒 author), in the API § F053 order: auth (401) → JSON (400/422) →
/// 404 → author, admins included (403) → `Limit::PostEdit` (429) → window (422) → body rules
/// (422; empty allowed when the post has images) → image list rules (422) → one
/// `BEGIN IMMEDIATE` transaction: row re-read (404 / window 422) → `baseEditedAt` (409) → listed
/// ids among the post's images (422) → no-op (200 as stored, rolled back) → body and changed
/// alts written, `edited_at` = max(now, stored + 1 ms), mentions re-resolved and (F054) #tags
/// replaced when the body changed → commit. After
/// the commit: the mention diff's notifications and withdrawals, the preview cache cleared.
pub async fn edit_post(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(id): ApiPath<String>,
    ApiJson(req): ApiJson<EditPostBody>,
) -> AppResult<Json<Post>> {
    let row: Option<EditPostRow> = sqlx::query_as(EDIT_POST_ROW_SQL)
        .bind(&id)
        .fetch_optional(&state.db)
        .await?;
    let (author_id, _, created_at, _) = row.ok_or_else(|| AppError::not_found(NOT_FOUND))?;
    if author_id != user.id {
        return Err(AppError::forbidden());
    }
    limit_user(&state, Limit::PostEdit, &user.id)?;
    if created_at.as_str() <= edit_cutoff(Utc::now()).as_str() {
        return Err(AppError::validation(POST_EDIT_WINDOW));
    }
    // Images can't be added or removed, so whether the post has any can't change.
    let has_images = !sqlx::query_scalar::<_, String>(POST_IMAGE_IDS_SQL)
        .bind(&id)
        .fetch_all(&state.db)
        .await?
        .is_empty();
    let body = validate_post_text(&req.body, has_images)?;

    let refs = req.images.unwrap_or_default();
    if refs.len() > POST_IMAGES_MAX {
        return Err(AppError::validation(format!(
            "A post can have at most {POST_IMAGES_MAX} images"
        )));
    }
    for (i, r) in refs.iter().enumerate() {
        if refs[..i].iter().any(|o| o.id == r.id) {
            return Err(AppError::validation("Each image can be listed only once"));
        }
    }
    let alts = refs
        .iter()
        .map(|r| validate_alt(r.alt.as_deref()))
        .collect::<AppResult<Vec<String>>>()?;

    let now = Utc::now();
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    let row: Option<EditPostRow> = sqlx::query_as(EDIT_POST_ROW_SQL)
        .bind(&id)
        .fetch_optional(&mut *tx)
        .await?;
    let (_, stored_body, created_at, edited_at) =
        row.ok_or_else(|| AppError::not_found(NOT_FOUND))?;
    if created_at <= edit_cutoff(now) {
        return Err(AppError::validation(POST_EDIT_WINDOW));
    }
    if edited_at != req.base_edited_at {
        return Err(AppError::Conflict(POST_EDIT_CONFLICT.into()));
    }
    let stored_alts: Vec<(String, String)> = sqlx::query_as(POST_IMAGE_ALTS_SQL)
        .bind(&id)
        .fetch_all(&mut *tx)
        .await?;
    if body.is_empty() && stored_alts.is_empty() {
        // Defensive: the pre-check saw images, and images can't be removed from a post.
        return Err(AppError::validation("body must be 1–500 characters"));
    }
    let mut changed_alts: Vec<(&str, &str)> = Vec::new();
    for (k, (r, alt)) in refs.iter().zip(&alts).enumerate() {
        let stored = stored_alts
            .iter()
            .find(|(image_id, _)| *image_id == r.id)
            .ok_or_else(|| {
                AppError::validation(format!("Image {} isn't part of this post", k + 1))
            })?;
        if stored.1 != *alt {
            changed_alts.push((r.id.as_str(), alt.as_str()));
        }
    }
    let body_changed = body != stored_body;
    if !body_changed && changed_alts.is_empty() {
        // No-op: nothing is written (dropping `tx` rolls back) and nothing else happens.
        drop(tx);
        return Ok(Json(load_post(&state, &id, Some(&user.id)).await?));
    }
    // Strictly after the stored stamp, so an editor holding the previous `editedAt` always
    // conflicts, even for two edits in one millisecond.
    sqlx::query(UPDATE_POST_SQL)
        .bind(&id)
        .bind(&body)
        .bind(notif::stamp_after(now, edited_at.as_deref()))
        .execute(&mut *tx)
        .await?;
    for (image_id, alt) in &changed_alts {
        sqlx::query(UPDATE_POST_IMAGE_ALT_SQL)
            .bind(image_id)
            .bind(&id)
            .bind(alt)
            .execute(&mut *tx)
            .await?;
    }
    let diff = if body_changed {
        let diff = mentions::restore_for_edit(&mut tx, MentionItem::Post(&id), &body).await?;
        // F054: the new body's #tags replace the old ones (rows keep the post's createdAt).
        hashtags::restore_for_edit(&mut tx, &id, &body).await?;
        Some(diff)
    } else {
        None
    };
    tx.commit().await?;

    if let Some(diff) = diff {
        mentions::apply_edit(&state, &user.id, NotifyItem::post(&id), diff, &[]).await;
    }
    // F041: a shared link previews the new text at once.
    state.previews.clear();
    Ok(Json(load_post(&state, &id, Some(&user.id)).await?))
}

// ---------------------------------------------------------------------------
// F031 hearts and lock
// ---------------------------------------------------------------------------

/// The parts of a post the F031 handlers check.
#[derive(Debug, Clone)]
pub(crate) struct PostMeta {
    pub author_id: String,
    pub locked: bool,
}

/// F031: the post's author and lock state; 404 `Post not found` for an unknown id.
pub(crate) async fn post_meta(state: &AppState, id: &str) -> AppResult<PostMeta> {
    let row: Option<(String, Option<String>)> =
        sqlx::query_as("SELECT author_id, locked_at FROM posts WHERE id = ?")
            .bind(id)
            .fetch_optional(&state.db)
            .await?;
    let (author_id, locked_at) = row.ok_or_else(|| AppError::not_found(NOT_FOUND))?;
    Ok(PostMeta {
        author_id,
        locked: locked_at.is_some(),
    })
}

/// The post's current heart count; 404 when it vanished meanwhile.
async fn post_hearts(state: &AppState, id: &str) -> AppResult<i64> {
    sqlx::query_scalar("SELECT hearts FROM posts WHERE id = ?")
        .bind(id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found(NOT_FOUND))
}

/// `PUT /api/posts/{id}/heart` (🔒, idempotent): auth → 404 → `Limit::Heart` (429) → own post
/// (422) → insert (a new heart notifies the author, actor dedupe) → `{ hearted: true, hearts }`.
pub async fn heart_post(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(id): ApiPath<String>,
) -> AppResult<Json<PostHeartResponse>> {
    let meta = post_meta(&state, &id).await?;
    limit_user(&state, Limit::Heart, &user.id)?;
    if meta.author_id == user.id {
        return Err(AppError::validation("You can't heart your own post"));
    }
    // F042: 403 while a block exists either way with the author.
    blocks::ensure_can_interact(&state, &user.id, &[Some(&meta.author_id)]).await?;
    // Never INSERT OR REPLACE: its implicit delete would skip the counter trigger.
    let inserted = sqlx::query(
        "INSERT OR IGNORE INTO post_hearts (post_id, user_id, created_at) \
         SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM posts WHERE id = ?1)",
    )
    .bind(&id)
    .bind(&user.id)
    .bind(now_rfc3339())
    .execute(&state.db)
    .await?
    .rows_affected();
    if inserted > 0 {
        notif::notify_pool(
            &state.db,
            &NewNotification {
                recipient_id: meta.author_id.clone(),
                kind: Kind::PostHeart,
                group_key: post_group(&id),
                game_id: None,
                comment_id: None,
                actor_id: user.id.clone(),
                event_comment_id: None,
                event_screenshot_id: None,
                dedupe: Dedupe::Actor,
                thread_id: None,
                collection_id: None,
                post_id: Some(id.clone()),
                event_post_reply_id: None,
                now: Utc::now(),
            },
        )
        .await;
    }
    Ok(Json(PostHeartResponse {
        hearted: true,
        hearts: post_hearts(&state, &id).await?,
    }))
}

/// `DELETE /api/posts/{id}/heart` (🔒, idempotent): auth → 404 → `Limit::Heart` (429) → delete
/// (a removed heart retracts the author's unread event) → `{ hearted: false, hearts }`.
pub async fn unheart_post(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(id): ApiPath<String>,
) -> AppResult<Json<PostHeartResponse>> {
    let meta = post_meta(&state, &id).await?;
    limit_user(&state, Limit::Heart, &user.id)?;
    let removed = sqlx::query("DELETE FROM post_hearts WHERE post_id = ? AND user_id = ?")
        .bind(&id)
        .bind(&user.id)
        .execute(&state.db)
        .await?
        .rows_affected();
    if removed > 0 {
        notif::retract_pool(
            &state.db,
            &meta.author_id,
            Kind::PostHeart,
            &post_group(&id),
            &user.id,
        )
        .await;
    }
    Ok(Json(PostHeartResponse {
        hearted: false,
        hearts: post_hearts(&state, &id).await?,
    }))
}

/// Shared by lock / unlock: auth → 404 → author or admin (403) → `Limit::ThreadTools` (429).
async fn check_lock_rights(state: &AppState, user: &AuthUser, id: &str) -> AppResult<()> {
    let meta = post_meta(state, id).await?;
    if meta.author_id != user.id && !is_admin(state, Some(&user.id)).await? {
        return Err(AppError::forbidden());
    }
    limit_user(state, Limit::ThreadTools, &user.id)?;
    Ok(())
}

/// `PUT /api/posts/{id}/lock` (🔒 author/admin, idempotent): turn replies off. Keeps the first
/// `locked_at`. No notifications.
pub async fn lock_post(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(id): ApiPath<String>,
) -> AppResult<Json<Post>> {
    check_lock_rights(&state, &user, &id).await?;
    sqlx::query("UPDATE posts SET locked_at = COALESCE(locked_at, ?2) WHERE id = ?1")
        .bind(&id)
        .bind(now_rfc3339())
        .execute(&state.db)
        .await?;
    Ok(Json(load_post(&state, &id, Some(&user.id)).await?))
}

/// `DELETE /api/posts/{id}/lock` (🔒 author/admin, idempotent): turn replies back on.
pub async fn unlock_post(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(id): ApiPath<String>,
) -> AppResult<Json<Post>> {
    check_lock_rights(&state, &user, &id).await?;
    sqlx::query("UPDATE posts SET locked_at = NULL WHERE id = ?1")
        .bind(&id)
        .execute(&state.db)
        .await?;
    Ok(Json(load_post(&state, &id, Some(&user.id)).await?))
}

// ---------------------------------------------------------------------------
// F045 pins
// ---------------------------------------------------------------------------

/// Shared by pin / unpin: auth → 404 → author only, admins included (403) →
/// `Limit::ThreadTools` (429).
async fn check_pin_rights(state: &AppState, user: &AuthUser, id: &str) -> AppResult<()> {
    let meta = post_meta(state, id).await?;
    if meta.author_id != user.id {
        return Err(AppError::forbidden());
    }
    limit_user(state, Limit::ThreadTools, &user.id)?;
    Ok(())
}

/// `PUT /api/posts/{id}/pin` (🔒 author, idempotent): pin the post to the author's profile.
/// One `BEGIN IMMEDIATE` transaction clears the author's other pin, then sets this one (keeping
/// the first `pinned_at`). A post deleted meanwhile → 404, and dropping `tx` rolls back, so the
/// earlier pin is kept. No notifications, no feed events.
pub async fn pin_post(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(id): ApiPath<String>,
) -> AppResult<Json<Post>> {
    check_pin_rights(&state, &user, &id).await?;
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    sqlx::query(UNPIN_OTHERS_SQL)
        .bind(&user.id)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    let pinned = sqlx::query(PIN_SQL)
        .bind(&user.id)
        .bind(&id)
        .bind(now_rfc3339())
        .execute(&mut *tx)
        .await?
        .rows_affected();
    if pinned == 0 {
        return Err(AppError::not_found(NOT_FOUND));
    }
    tx.commit().await?;
    Ok(Json(load_post(&state, &id, Some(&user.id)).await?))
}

/// `DELETE /api/posts/{id}/pin` (🔒 author, idempotent): unpin; an unpinned post is unchanged.
pub async fn unpin_post(
    State(state): State<AppState>,
    user: AuthUser,
    ApiPath(id): ApiPath<String>,
) -> AppResult<Json<Post>> {
    check_pin_rights(&state, &user, &id).await?;
    sqlx::query(UNPIN_SQL)
        .bind(&id)
        .bind(&user.id)
        .execute(&state.db)
        .await?;
    Ok(Json(load_post(&state, &id, Some(&user.id)).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(raw: &str) -> String {
        match validate_post_body(raw) {
            Err(AppError::Validation(m)) => m,
            other => panic!("expected a validation error for {raw:?}, got {other:?}"),
        }
    }

    #[test]
    fn normalises_and_trims() {
        assert_eq!(validate_post_body("  hi\r\nthere  ").unwrap(), "hi\nthere");
        assert_eq!(validate_post_body("a\rb").unwrap(), "a\nb");
        assert_eq!(validate_post_body("\n\nx\n\n").unwrap(), "x");
        // Interior blank lines are kept.
        assert_eq!(validate_post_body("a\n\nb").unwrap(), "a\n\nb");
    }

    #[test]
    fn length_counts_code_points() {
        let len = "body must be 1–500 characters";
        assert_eq!(msg(""), len);
        assert_eq!(msg("   \r\n\t "), len);
        assert_eq!(msg(&"é".repeat(501)), len);
        assert!(validate_post_body(&"é".repeat(500)).is_ok());
        assert!(validate_post_body(&"😀".repeat(500)).is_ok());
        assert!(validate_post_body("x").is_ok());
    }

    #[test]
    fn line_cap_boundary() {
        let twelve = ["l"; 12].join("\n");
        assert!(validate_post_body(&twelve).is_ok());
        let thirteen = ["l"; 13].join("\r\n");
        assert_eq!(msg(&thirteen), "body must be at most 12 lines");
        // Trailing newlines are trimmed before counting.
        assert!(validate_post_body(&format!("{twelve}\n\n\n")).is_ok());
    }

    #[test]
    fn forbidden_characters() {
        let plain = "body must be plain text";
        for s in [
            "a\tb",
            "a\u{202E}b",
            "a\u{200B}b",
            "a\u{7}b",
            "a\u{7F}b",
            "a\u{9F}b",
            "a\u{2060}b",
            "a\u{2066}b",
            "a\u{FEFF}b",
            "a\u{061C}b",
            "a\u{115F}b",
            "a\u{1160}b",
            "a\u{180E}b",
            "a\u{2028}b",
            "a\u{2029}b",
            "a\u{3164}b",
            "a\u{FFA0}b",
        ] {
            assert_eq!(msg(s), plain, "{s:?}");
        }
        assert!(validate_post_body("a\nb").is_ok());
        // Review 11: U+2028 can't be used to get around the 12-line cap.
        let sep = ["l"; 13].join("\u{2028}");
        assert_eq!(msg(&sep), plain);
    }

    #[test]
    fn review11_extended_set_and_separator_bypass() {
        let plain = "body must be plain text";
        // Each character added to the shared set in review 11 (L2).
        for c in [
            '\u{61C}', '\u{115F}', '\u{1160}', '\u{180E}', '\u{2028}', '\u{2029}', '\u{3164}',
            '\u{FFA0}',
        ] {
            assert_eq!(msg(&format!("a{c}b")), plain, "U+{:04X}", c as u32);
        }
        // 30 lines joined with LINE SEPARATOR / PARAGRAPH SEPARATOR no longer get past the
        // 12-line cap.
        assert_eq!(msg(&["l"; 30].join("\u{2028}")), plain);
        assert_eq!(msg(&["l"; 30].join("\u{2029}")), plain);
        // Their neighbours stay allowed.
        for c in [
            '\u{61B}', '\u{61D}', '\u{115E}', '\u{1161}', '\u{180D}', '\u{180F}', '\u{2027}',
            '\u{3163}', '\u{3165}', '\u{FF9F}', '\u{FFA1}',
        ] {
            assert!(
                validate_post_body(&format!("a{c}b")).is_ok(),
                "U+{:04X}",
                c as u32
            );
        }
    }

    #[test]
    fn f038_validate_post_text() {
        assert_eq!(validate_post_text("", true).unwrap(), "");
        assert_eq!(validate_post_text("  \r\n ", true).unwrap(), "");
        assert_eq!(validate_post_text(" hi ", true).unwrap(), "hi");
        assert!(validate_post_text(&"é".repeat(500), true).is_ok());
        let len = "body must be 1–500 characters";
        for allow in [true, false] {
            match validate_post_text(&"é".repeat(501), allow) {
                Err(AppError::Validation(m)) => assert_eq!(m, len),
                other => panic!("{other:?}"),
            }
            match validate_post_text("a\tb", allow) {
                Err(AppError::Validation(m)) => assert_eq!(m, "body must be plain text"),
                other => panic!("{other:?}"),
            }
        }
        // Without images the F030 rule is unchanged.
        match validate_post_text("", false) {
            Err(AppError::Validation(m)) => assert_eq!(m, len),
            other => panic!("{other:?}"),
        }
        assert_eq!(msg(""), len);
    }

    fn alt_msg(raw: &str) -> String {
        match validate_alt(Some(raw)) {
            Err(AppError::Validation(m)) => m,
            other => panic!("expected a validation error for {raw:?}, got {other:?}"),
        }
    }

    #[test]
    fn f038_validate_alt() {
        assert_eq!(validate_alt(None).unwrap(), "");
        assert_eq!(validate_alt(Some("")).unwrap(), "");
        assert_eq!(validate_alt(Some("  a cat  ")).unwrap(), "a cat");
        assert_eq!(
            validate_alt(Some(&"é".repeat(400)))
                .unwrap()
                .chars()
                .count(),
            400
        );
        // Trimmed before counting.
        assert!(validate_alt(Some(&format!("  {}  ", "x".repeat(400)))).is_ok());
        assert_eq!(
            alt_msg(&"é".repeat(401)),
            "alt must be at most 400 characters"
        );
        for s in ["a\nb", "a\tb", "a\u{202E}b", "a\u{200B}b", "a\u{2028}b"] {
            assert_eq!(alt_msg(s), "alt must be plain text", "{s:?}");
        }
        // Length before characters.
        assert_eq!(
            alt_msg(&format!("a\t{}", "x".repeat(400))),
            "alt must be at most 400 characters"
        );
    }

    #[test]
    fn f053_edit_cutoff_and_can_edit() {
        use chrono::TimeZone;
        let now =
            Utc.with_ymd_and_hms(2026, 12, 18, 15, 4, 5).unwrap() + Duration::milliseconds(678);
        let cutoff = edit_cutoff(now);
        assert_eq!(cutoff, "2026-12-17T15:04:05.678Z");
        let stamp = |d: Duration| (now - d).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let fresh = stamp(Duration::hours(23) + Duration::minutes(59));
        let old = stamp(Duration::hours(24) + Duration::seconds(1));
        let exact = stamp(Duration::hours(24));
        assert!(can_edit_post(Some("a"), "a", &fresh, &cutoff));
        assert!(!can_edit_post(Some("a"), "a", &old, &cutoff));
        // Exactly 24 hours ago is closed (`created_at > cutoff`).
        assert!(!can_edit_post(Some("a"), "a", &exact, &cutoff));
        assert!(!can_edit_post(Some("b"), "a", &fresh, &cutoff));
        assert!(!can_edit_post(None, "a", &fresh, &cutoff));
    }

    #[test]
    fn rule_order() {
        // Length before lines before characters.
        let long_lines = format!("x\ty{}", "\na".repeat(300));
        assert_eq!(msg(&long_lines), "body must be 1–500 characters");
        let many_lines_tab = format!("x\ty{}", "\na".repeat(13));
        assert_eq!(msg(&many_lines_tab), "body must be at most 12 lines");
    }
}
