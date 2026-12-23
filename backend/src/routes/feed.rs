//! F002 activity feed: GET /api/feed and GET /api/feed/suggestions (fan-out on read).

use std::collections::HashMap;

use axum::Json;
use axum::extract::State;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use sqlx::sqlite::SqliteRow;

use crate::AppState;
use crate::activity::{
    KIND_ACHIEVEMENT, KIND_COLLECTION_UPDATED, KIND_GAME_PUBLISHED, KIND_GAME_UPDATED,
    KIND_PERSONAL_BEST, KIND_POST_CREATED, KIND_SCREENSHOT_POSTED, KINDS,
};
use crate::auth::AuthUser;
use crate::cursor::BAD_CURSOR;
use crate::error::{AppError, AppResult};
use crate::extract::ApiQuery;
use crate::feed_ids::{FeedCursor, FeedIdKey, parse_feed_cursor};
use crate::models::{
    AchievementDef, FeedCollection, FeedCollectionGame, GAME_SELECT, GameRow, GameSummary,
    LeaderboardConfig, UserRef, achievement_icon_url, game_row_from_row, user_ref_from_row,
};
use crate::ratelimit::Limit;
use crate::routes::games::limit_user;
use crate::routes::posts::{POST_SELECT, Post, posts_for};
use crate::routes::screenshots::{
    FEED_SCREENSHOTS_SQL, Screenshot, Viewer, is_admin, screenshot_from_row,
};

pub const FEED_LIMIT_DEFAULT: i64 = 20;
pub const FEED_LIMIT_MAX: i64 = 50;
pub const SUGGESTIONS_MAX: i64 = 6;
/// F004: at most this many notes per `gameUpdated` item.
pub const FEED_CHANGES_MAX: usize = 3;
/// F021: at most this many games per `collectionUpdated` item (`gameCount` counts all).
pub const FEED_COLLECTION_GAMES_MAX: usize = 4;
/// F015: at most this many screenshots per `screenshotPosted` item (`count` counts all).
pub const FEED_SCREENSHOTS_MAX: usize = 4;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedScore {
    pub value: i64,
    pub first: bool,
    pub leaderboard: LeaderboardConfig,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedAchievement {
    #[serde(flatten)]
    pub def: AchievementDef,
    pub count: i64,
}

/// F004 `FeedUpdate.changes[]`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedChange {
    pub version: i64,
    pub notes: String,
}

/// F004 `FeedUpdate`: the versions covered by a (possibly coalesced) `gameUpdated` item.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedUpdate {
    pub from_version: i64,
    pub changes: Vec<FeedChange>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedItem {
    /// F063: 40 lowercase hex characters, the keyed encoding of the event id (`feed_ids`); never
    /// the rowid.
    pub id: String,
    pub kind: String,
    pub actor: UserRef,
    /// F030: `None` for `postCreated` only (its attachment is in `post`).
    pub game: Option<GameSummary>,
    /// `"following"`, `"favorite"` or (F059) `"tag"`: an item only a followed tag brings in.
    pub reason: &'static str,
    pub created_at: String,
    pub version: Option<i64>,
    pub score: Option<FeedScore>,
    pub achievement: Option<FeedAchievement>,
    /// F004: non-null for `gameUpdated` only.
    pub update: Option<FeedUpdate>,
    /// F021: non-null for `collectionUpdated` only.
    pub collection: Option<FeedCollection>,
    /// F015: non-null for `screenshotPosted` only.
    pub screenshots: Option<FeedScreenshots>,
    /// F030: non-null for `postCreated` only.
    pub post: Option<Post>,
    /// F059: the followed tag (lowercase, without `#`) when `reason` is `"tag"`; `null`
    /// otherwise. Always serialized.
    pub tag: Option<String>,
}

/// F015 `FeedScreenshots`: the actor's screenshots of the game on the item's UTC day.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedScreenshots {
    pub count: i64,
    pub items: Vec<Screenshot>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedPage {
    pub items: Vec<FeedItem>,
    pub next_cursor: Option<String>,
}

#[derive(Deserialize, Default)]
pub struct FeedQuery {
    pub cursor: Option<String>,
    pub limit: Option<String>,
    pub kinds: Option<String>,
}

fn nonempty(v: Option<&str>) -> Option<&str> {
    v.map(str::trim).filter(|s| !s.is_empty())
}

/// F063 (no binds): the highest event id issued before migration `0047_f061_f063.sql`, read
/// only for a legacy decimal cursor (spec § 0.8).
pub const FEED_LEGACY_CAP_SQL: &str = "SELECT max_event_id FROM feed_legacy_cursor WHERE id = 1";

/// F063: the event id bound as `?2` for the request's `cursor` (spec § 0.9): an opaque token
/// gives its id; a legacy decimal `n` gives `min(n, max_event_id + 1)`, so it never reaches an
/// event created after the upgrade (no rowid oracle). A missing cap row → 400.
async fn feed_cursor(state: &AppState, key: &FeedIdKey, v: Option<&str>) -> AppResult<Option<i64>> {
    Ok(match parse_feed_cursor(key, v)? {
        None => None,
        Some(FeedCursor::Opaque(id)) => Some(id),
        Some(FeedCursor::Legacy(n)) => {
            let max: Option<i64> = sqlx::query_scalar(FEED_LEGACY_CAP_SQL)
                .fetch_optional(&state.db)
                .await?;
            let max = max.ok_or_else(|| AppError::BadRequest(BAD_CURSOR.into()))?;
            Some(n.min(max.saturating_add(1)))
        }
    })
}

/// `limit`: default 20, clamped to 1-50; non-integer → 400.
pub fn parse_feed_limit(v: Option<&str>) -> AppResult<i64> {
    Ok(match nonempty(v) {
        None => FEED_LIMIT_DEFAULT,
        Some(s) => s
            .parse::<i64>()
            .map_err(|_| AppError::BadRequest("limit must be an integer".into()))?,
    }
    .clamp(1, FEED_LIMIT_MAX))
}

/// `kinds`: comma list of feed kinds (blank entries ignored); empty → all; unknown → 400.
pub fn parse_kinds(v: Option<&str>) -> AppResult<Vec<&'static str>> {
    let mut out: Vec<&'static str> = Vec::new();
    for part in v.unwrap_or("").split(',').map(str::trim) {
        if part.is_empty() {
            continue;
        }
        let kind = KINDS
            .iter()
            .find(|k| **k == part)
            .ok_or_else(|| AppError::BadRequest(format!("Unknown feed kind '{part}'")))?;
        if !out.contains(kind) {
            out.push(kind);
        }
    }
    if out.is_empty() {
        out.extend(KINDS);
    }
    Ok(out)
}

fn json_list<T: Serialize>(v: &[T]) -> AppResult<String> {
    serde_json::to_string(v).map_err(|e| AppError::Internal(format!("json: {e}")))
}

/// F052: the kinds branch (a) of [`FEED_SQL`] can return (its `games` join drops the rest:
/// `collectionUpdated` and `postCreated` rows have no `game_id`).
pub const FEED_GAME_KINDS: [&str; 5] = [
    KIND_GAME_PUBLISHED,
    KIND_GAME_UPDATED,
    KIND_PERSONAL_BEST,
    KIND_ACHIEVEMENT,
    KIND_SCREENSHOT_POSTED,
];

/// F052 `?5`: the requested kinds that are in [`FEED_GAME_KINDS`], in [`KINDS`] order.
pub fn feed_game_kinds(kinds: &[&str]) -> Vec<&'static str> {
    KINDS
        .iter()
        .copied()
        .filter(|k| FEED_GAME_KINDS.contains(k) && kinds.contains(k))
        .collect()
}

/// Feed page query (N1). Two index-driven branches, each yielding at most `limit + 1` ids
/// (`?3`) newest first with every filter applied inside the branch (feed cost round: the former
/// branches (a), (c) and (d) are one branch, (f)):
///   (f) followed users' events: `follows` PK → `idx_activity_actor_feed (actor_id, id DESC,
///       kind, game_id, post_id)`, one seek per followed user, walking that user's events below
///       the cursor newest first. The kind filter (`?4`), `game_id` and `post_id` are read from
///       the index; only `achievementUnlocked`, `screenshotPosted` and `collectionUpdated` rows
///       read the table row (for `ach_id`, `day`, `collection_id` and `game_ids`). Then by
///       kind:
///       - `postCreated` (F030): `post_id` is set (the post's FK cascade guarantees it exists);
///       - `collectionUpdated` (F021): primary-key probes of `collections` (public, still the
///         actor's) and an `EXISTS` over the row's `game_ids` (still in the collection, added
///         that day, published);
///       - the [`FEED_GAME_KINDS`] (`?5`, F052): the game is published (a games primary-key
///         probe); F015
///         `screenshotPosted` rows additionally probe `idx_screenshots_author_game
///         (author_id, game_id)` (at most 20 rows per pair) for a shot still on the row's day,
///         and `achievementUnlocked` rows probe `achievements`;
///   (b) favorited games' publish/update events: `idx_favorites_user_game` →
///       `idx_activity_game_kind (game_id, kind, id DESC)`; F042: events by a user the viewer
///       blocked are dropped (one `user_blocks` primary-key probe per candidate). Branch (f)
///       needs no block filter: it goes through `follows`, which a block empties in both
///       directions.
/// `CROSS JOIN` fixes the join order and `INDEXED BY` the indices, so the plan never depends
/// on planner statistics. The per-row probes are correlated `EXISTS` subqueries, never joins,
/// so no plan builds a Bloom filter over `games`. The unary `+` on `c.visibility` and
/// `c.owner_id` keeps the collections probe on the primary key (F032's
/// `idx_collections_public_updated` otherwise tipped it onto `idx_collections_owner_updated`).
/// The union is de-duplicated by id and the outer query only joins the at most
/// `2 · (limit + 1)` picked rows. The work grows with the activity of the creators the viewer
/// follows and the games they favorited (before the cursor), never with total platform
/// activity. `tests/review2.rs` asserts the plan.
/// Binds: ?1 viewer id, ?2 cursor (exclusive, nullable), ?3 limit + 1, ?4 kinds JSON list,
/// ?5 (F052) the kinds of ?4 in [`FEED_GAME_KINDS`] as a JSON list ([`feed_game_kinds`]).
pub const FEED_SQL: &str = "\
    WITH picked(id) AS ( \
      SELECT id FROM ( \
        SELECT e.id FROM follows f INDEXED BY sqlite_autoindex_follows_1 \
        CROSS JOIN activity_events e INDEXED BY idx_activity_actor_feed \
        WHERE f.follower_id = ?1 AND e.actor_id = f.followee_id \
          AND e.id < COALESCE(?2, 9223372036854775807) \
          AND e.actor_id <> ?1 \
          AND e.kind IN (SELECT value FROM json_each(?4)) \
          AND CASE e.kind \
            WHEN 'postCreated' THEN e.post_id IS NOT NULL \
            WHEN 'collectionUpdated' THEN \
              EXISTS (SELECT 1 FROM collections c \
                      WHERE c.id = e.collection_id AND +c.visibility = 'public' \
                        AND +c.owner_id = e.actor_id) \
              AND EXISTS (SELECT 1 FROM json_each(e.game_ids) j \
                          JOIN collection_games cg ON cg.collection_id = e.collection_id \
                            AND cg.game_id = j.value \
                          JOIN games g2 INDEXED BY sqlite_autoindex_games_1 \
                            ON g2.id = cg.game_id \
                          WHERE substr(cg.added_at, 1, 10) = e.day AND g2.published = 1) \
            ELSE e.kind IN (SELECT value FROM json_each(?5)) \
              AND EXISTS (SELECT 1 FROM games g INDEXED BY sqlite_autoindex_games_1 \
                          WHERE g.id = e.game_id AND g.published = 1) \
              AND (e.kind <> 'achievementUnlocked' OR EXISTS ( \
                    SELECT 1 FROM achievements a \
                    WHERE a.game_id = e.game_id AND a.ach_id = e.ach_id)) \
              AND (e.kind <> 'screenshotPosted' OR EXISTS ( \
                    SELECT 1 FROM screenshots s INDEXED BY idx_screenshots_author_game \
                    WHERE s.author_id = e.actor_id AND s.game_id = e.game_id \
                      AND substr(s.created_at, 1, 10) = e.day)) \
          END \
        ORDER BY e.id DESC LIMIT ?3) \
      UNION \
      SELECT id FROM ( \
        SELECT e.id FROM favorites fv INDEXED BY idx_favorites_user_game \
        CROSS JOIN activity_events e INDEXED BY idx_activity_game_kind \
        CROSS JOIN games g \
        WHERE fv.user_id = ?1 AND e.game_id = fv.game_id \
          AND e.kind IN ('gamePublished', 'gameUpdated') \
          AND e.id < COALESCE(?2, 9223372036854775807) \
          AND e.actor_id <> ?1 \
          AND NOT EXISTS (SELECT 1 FROM user_blocks bl INDEXED BY sqlite_autoindex_user_blocks_1 \
                          WHERE bl.blocker_id = ?1 AND bl.blocked_id = e.actor_id) \
          AND e.kind IN (SELECT value FROM json_each(?4)) \
          AND g.id = e.game_id AND g.published = 1 \
        ORDER BY e.id DESC LIMIT ?3) \
    ) \
    SELECT e.id, e.kind, e.game_id, e.version, e.score, e.first_score, e.ach_id, \
      e.ach_count, e.created_at, COALESCE(e.from_version, e.version) AS from_version, \
      e.collection_id, e.game_ids, e.day, e.post_id, \
      EXISTS (SELECT 1 FROM follows f \
              WHERE f.follower_id = ?1 AND f.followee_id = e.actor_id) AS followed, \
      a.name AS a_name, a.description AS a_description, a.icon AS a_icon, \
      u.id AS u_id, u.username AS u_username, u.display_name AS u_display_name, \
      u.avatar_ext AS u_avatar_ext, u.avatar_version AS u_avatar_version \
    FROM picked p \
    CROSS JOIN activity_events e ON e.id = p.id \
    CROSS JOIN users u ON u.id = e.actor_id \
    LEFT JOIN achievements a ON a.game_id = e.game_id AND a.ach_id = e.ach_id \
    ORDER BY e.id DESC LIMIT ?3";

/// F059 (`?1` viewer): the viewer's followed tags in tag order (the binds of
/// [`feed_tags_sql`]).
pub const FOLLOWED_TAGS_OF_SQL: &str =
    "SELECT tag FROM followed_tags WHERE user_id = ?1 ORDER BY tag";

/// F059: the kinds a followed tag can bring into the feed.
pub const FEED_TAG_KINDS: [&str; 2] = [KIND_GAME_PUBLISHED, KIND_POST_CREATED];

/// F059 `?4` of [`feed_tags_sql`]: the requested kinds that are in [`FEED_TAG_KINDS`], in
/// [`KINDS`] order. Empty: the tag statement doesn't run.
pub fn feed_tag_kinds(kinds: &[&str]) -> Vec<&'static str> {
    KINDS
        .iter()
        .copied()
        .filter(|k| FEED_TAG_KINDS.contains(k) && kinds.contains(k))
        .collect()
}

/// F059: the arm counts [`feed_tags_sql`] is prepared with (at most 7 statement variants). The
/// last is `routes::tag_follows::FOLLOWED_TAGS_MAX`.
pub const FEED_TAG_ARM_BUCKETS: [usize; 7] = [1, 2, 4, 8, 16, 32, 50];

/// F059: the smallest bucket ≥ `n` followed tags; `0` for `n == 0`. Above 50 (unreachable under
/// the cap) it panics in debug builds and gives 50 in release, so extra tags are never read.
pub fn feed_tag_arms(n: usize) -> usize {
    if n == 0 {
        return 0;
    }
    debug_assert!(n <= 50, "{n} followed tags is over the cap");
    FEED_TAG_ARM_BUCKETS
        .iter()
        .copied()
        .find(|&b| b >= n)
        .unwrap_or(50)
}

/// One arm of [`feed_tags_sql`] for the tag bound at `?{param}`.
fn feed_tag_arm(param: usize) -> String {
    format!(
        "SELECT t.activity_id AS id
    FROM tag_activity t INDEXED BY idx_tag_activity_tag_id
    WHERE t.tag = ?{param}
      AND t.activity_id < COALESCE(?2, 9223372036854775807)
      AND t.kind IN (SELECT value FROM json_each(?4))
      AND t.actor_id <> ?1
      AND NOT EXISTS (SELECT 1 FROM user_blocks b1 INDEXED BY sqlite_autoindex_user_blocks_1
                      WHERE b1.blocker_id = ?1 AND b1.blocked_id = t.actor_id)
      AND NOT EXISTS (SELECT 1 FROM user_blocks b2 INDEXED BY sqlite_autoindex_user_blocks_1
                      WHERE b2.blocker_id = t.actor_id AND b2.blocked_id = ?1)
      AND (t.game_id IS NULL OR (
            EXISTS (SELECT 1 FROM games g WHERE g.id = t.game_id AND g.published = 1)
            AND EXISTS (SELECT 1 FROM game_tags gt INDEXED BY sqlite_autoindex_game_tags_1
                        WHERE gt.game_id = t.game_id AND gt.tag = t.tag)))"
    )
}

/// One arm of [`feed_tag_games_sql`] for the tag bound at `?{param}` (review 20 M1): the arm of
/// [`feed_tags_sql`] on the partial index `idx_tag_activity_game` (`gamePublished` rows only),
/// with the kind filter as the index's literal `t.kind = 'gamePublished'` instead of `?4`. The
/// other filters are the same text.
fn feed_tag_game_arm(param: usize) -> String {
    format!(
        "SELECT t.activity_id AS id
    FROM tag_activity t INDEXED BY idx_tag_activity_game
    WHERE t.tag = ?{param}
      AND t.kind = 'gamePublished'
      AND t.activity_id < COALESCE(?2, 9223372036854775807)
      AND t.actor_id <> ?1
      AND NOT EXISTS (SELECT 1 FROM user_blocks b1 INDEXED BY sqlite_autoindex_user_blocks_1
                      WHERE b1.blocker_id = ?1 AND b1.blocked_id = t.actor_id)
      AND NOT EXISTS (SELECT 1 FROM user_blocks b2 INDEXED BY sqlite_autoindex_user_blocks_1
                      WHERE b2.blocker_id = t.actor_id AND b2.blocked_id = ?1)
      AND (t.game_id IS NULL OR (
            EXISTS (SELECT 1 FROM games g WHERE g.id = t.game_id AND g.published = 1)
            AND EXISTS (SELECT 1 FROM game_tags gt INDEXED BY sqlite_autoindex_game_tags_1
                        WHERE gt.game_id = t.game_id AND gt.tag = t.tag)))"
    )
}

/// F059 tag source (ARCHITECTURE § Feed cost round, verbatim): one arm per followed tag, each
/// scanning `idx_tag_activity_tag_id` for its tag below the cursor, newest first, with every
/// § 0.1 filter inside the arm. The arms are one `UNION` compound ordered by id descending with
/// `LIMIT ?3`: SQLite merges the arms (`MERGE (UNION)`), pulling each arm's rows only as the
/// merge needs them, de-duplicating ids as it goes and stopping at the `limit + 1`th distinct
/// id. So the arms deliver about `limit + 1` passing rows plus one look-ahead row per arm,
/// instead of up to `arms · (limit + 1)`. The index rows read are those plus every row an arm
/// rejects on the way: the viewer's own and blocked authors' events, games no longer
/// published or no longer carrying the tag, and rows of a kind not in `?4`. The last are the
/// tag's `gamePublished` rows when only `postCreated` is requested (a tag has far fewer games
/// than posts); a request without `postCreated` uses [`feed_tag_games_sql`] instead, which
/// never reads post rows (review 20 M1). The picked ids are joined with [`FEED_SQL`]'s outer
/// columns (`0 AS followed`), and `via_tag` is
/// the event's first followed tag in byte order whose arm accepts it (`MIN(tag)` over its
/// `tag_activity` rows with a followed tag that the game, for a game event, still carries; the
/// other § 0.1 filters are the event's own, the same in every arm). Only the number of arms (a
/// [`FEED_TAG_ARM_BUCKETS`] value) is spliced in; tags are always bound.
/// Binds: ?1 viewer, ?2 cursor (exclusive, nullable), ?3 limit + 1, ?4 [`feed_tag_kinds`] as a
/// JSON list, ?5 … ?{4+arms} the followed tags in tag order, padded with `''` up to `arms`.
pub fn feed_tags_sql(arms: usize) -> String {
    feed_tags_compound(arms, 5, feed_tag_arm)
}

/// Review 20 M1: [`feed_tags_sql`] for a request whose [`feed_tag_kinds`] is exactly
/// `["gamePublished"]` (the feed's Games tab, `kinds=gamePublished,gameUpdated`). Each arm
/// seeks the partial index `idx_tag_activity_game (tag, activity_id DESC, actor_id, game_id)
/// WHERE kind = 'gamePublished'` (migration `0048_tag_activity_kind.sql`), so it reads only
/// its tag's game rows; on `idx_tag_activity_tag_id` it walked every post row of the tag
/// below the cursor first. Same rows, columns, merge and `via_tag` as [`feed_tags_sql`] with
/// `?4 = ["gamePublished"]`.
/// Binds: ?1 viewer, ?2 cursor (exclusive, nullable), ?3 limit + 1, ?4 … ?{3+arms} the
/// followed tags in tag order, padded with `''` up to `arms` (no kinds list).
pub fn feed_tag_games_sql(arms: usize) -> String {
    feed_tags_compound(arms, 4, feed_tag_game_arm)
}

/// The statement of [`feed_tags_sql`] and [`feed_tag_games_sql`]: `arms` copies of `arm`, the
/// first tag bound at `?{first}`.
fn feed_tags_compound(arms: usize, first: usize, arm: fn(usize) -> String) -> String {
    let tags = (0..arms)
        .map(|k| format!("?{}", first + k))
        .collect::<Vec<_>>()
        .join(", ");
    let arms = (0..arms)
        .map(|k| arm(first + k))
        .collect::<Vec<_>>()
        .join("\n  UNION\n  ");
    format!(
        "WITH picked(id) AS (
  {arms}
  ORDER BY 1 DESC LIMIT ?3
)
SELECT e.id, e.kind, e.game_id, e.version, e.score, e.first_score, e.ach_id,
  e.ach_count, e.created_at, COALESCE(e.from_version, e.version) AS from_version,
  e.collection_id, e.game_ids, e.day, e.post_id,
  0 AS followed,
  a.name AS a_name, a.description AS a_description, a.icon AS a_icon,
  u.id AS u_id, u.username AS u_username, u.display_name AS u_display_name,
  u.avatar_ext AS u_avatar_ext, u.avatar_version AS u_avatar_version,
  (SELECT MIN(v.tag) FROM tag_activity v INDEXED BY sqlite_autoindex_tag_activity_1
   WHERE v.activity_id = e.id AND +v.tag IN ({tags})
     AND (v.game_id IS NULL OR EXISTS (
           SELECT 1 FROM game_tags vt INDEXED BY sqlite_autoindex_game_tags_1
           WHERE vt.game_id = v.game_id AND vt.tag = v.tag))) AS via_tag
FROM picked p
CROSS JOIN activity_events e ON e.id = p.id
CROSS JOIN users u ON u.id = e.actor_id
LEFT JOIN achievements a ON a.game_id = e.game_id AND a.ach_id = e.ach_id
ORDER BY e.id DESC LIMIT ?3"
    )
}

/// F059 merge (pure): `main` ([`FEED_SQL`]'s rows) and `tags` ([`feed_tags_sql`]'s), each newest
/// first, merged by `id` descending. On an id in both, the `main` row is kept and the `tags` row
/// dropped (the § 0.4 precedence: `following` > `favorite` > `tag`). Then truncated to `keep`.
/// The `bool` is "from the tag statement only".
pub fn merge_feed_rows<R>(
    main: Vec<R>,
    tags: Vec<R>,
    id: impl Fn(&R) -> i64,
    keep: usize,
) -> Vec<(R, bool)> {
    let mut out = Vec::with_capacity(keep.min(main.len() + tags.len()));
    let mut main = main.into_iter().peekable();
    let mut tags = tags.into_iter().peekable();
    while out.len() < keep {
        let pick_main = match (main.peek(), tags.peek()) {
            (None, None) => break,
            (Some(_), None) => true,
            (None, Some(_)) => false,
            (Some(m), Some(t)) => {
                let (mi, ti) = (id(m), id(t));
                if mi == ti {
                    tags.next();
                    true
                } else {
                    mi > ti
                }
            }
        };
        if pick_main {
            out.extend(main.next().map(|r| (r, false)));
        } else {
            out.extend(tags.next().map(|r| (r, true)));
        }
    }
    out
}

/// Rows paired with their `id` column, for [`merge_feed_rows`].
fn with_ids(rows: Vec<SqliteRow>) -> AppResult<Vec<(i64, SqliteRow)>> {
    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        out.push((r.try_get::<i64, _>("id")?, r));
    }
    Ok(out)
}

/// F059: the rows of [`feed_tags_sql`] (newest first, at most `limit + 1`), or `None` when the
/// tag source doesn't apply: no requested kind is in [`FEED_TAG_KINDS`] (then nothing is read),
/// or the viewer follows no tag (one [`FOLLOWED_TAGS_OF_SQL`] read).
async fn feed_tag_rows(
    state: &AppState,
    viewer: &str,
    cursor: Option<i64>,
    limit: i64,
    kinds: &[&str],
) -> AppResult<Option<Vec<SqliteRow>>> {
    let tag_kinds = feed_tag_kinds(kinds);
    if tag_kinds.is_empty() {
        return Ok(None);
    }
    let tags: Vec<String> = sqlx::query_scalar(FOLLOWED_TAGS_OF_SQL)
        .bind(viewer)
        .fetch_all(&state.db)
        .await?;
    if tags.is_empty() {
        return Ok(None);
    }
    let arms = feed_tag_arms(tags.len());
    // Review 20 M1: without `postCreated`, the arms seek the game-only partial index.
    let games_only = tag_kinds == [KIND_GAME_PUBLISHED];
    let sql = if games_only {
        feed_tag_games_sql(arms)
    } else {
        feed_tags_sql(arms)
    };
    let mut q = sqlx::query(&sql).bind(viewer).bind(cursor).bind(limit + 1);
    if !games_only {
        q = q.bind(json_list(&tag_kinds)?);
    }
    for k in 0..arms {
        q = q.bind(tags.get(k).map_or("", String::as_str));
    }
    Ok(Some(q.fetch_all(&state.db).await?))
}

/// GET /api/feed?cursor=&limit=&kinds= (🔒, `Limit::Feed`).
pub async fn get_feed(
    State(state): State<AppState>,
    user: AuthUser,
    ApiQuery(query): ApiQuery<FeedQuery>,
) -> AppResult<Json<FeedPage>> {
    limit_user(&state, Limit::Feed, &user.id)?;
    // F063: ids and cursors are the keyed encoding of the event id (`feed_ids`).
    let key = FeedIdKey::from_secret(&state.config.jwt_secret);
    let cursor = feed_cursor(&state, &key, query.cursor.as_deref()).await?;
    let limit = parse_feed_limit(query.limit.as_deref())?;
    let kinds = parse_kinds(query.kinds.as_deref())?;

    let rows = sqlx::query(FEED_SQL)
        .bind(&user.id)
        .bind(cursor)
        .bind(limit + 1)
        .bind(json_list(&kinds)?)
        .bind(json_list(&feed_game_kinds(&kinds))?)
        .fetch_all(&state.db)
        .await?;

    // F059: the followed-tags source, merged in Rust (spec § 0.6). Each row carries the tag it
    // came through when only the tag statement returned it.
    let picked: Vec<(SqliteRow, Option<String>)> =
        match feed_tag_rows(&state, &user.id, cursor, limit, &kinds).await? {
            None => rows.into_iter().map(|r| (r, None)).collect(),
            Some(tag_rows) => {
                let main = with_ids(rows)?;
                let tags = with_ids(tag_rows)?;
                let mut out = Vec::new();
                for ((_, r), from_tags) in
                    merge_feed_rows(main, tags, |(id, _)| *id, limit as usize + 1)
                {
                    let via = if from_tags {
                        r.try_get::<Option<String>, _>("via_tag")?
                    } else {
                        None
                    };
                    out.push((r, via));
                }
                out
            }
        };

    let has_more = picked.len() as i64 > limit;
    let page = &picked[..picked.len().min(limit as usize)];
    let rows: Vec<&SqliteRow> = page.iter().map(|(r, _)| r).collect();

    // F021: the announced game ids of each `collectionUpdated` row (by row id) and the page's
    // collections.
    let mut announced: HashMap<i64, Vec<String>> = HashMap::new();
    let mut collection_ids: Vec<String> = Vec::new();
    for r in &rows {
        let kind: String = r.try_get("kind")?;
        if kind != KIND_COLLECTION_UPDATED {
            continue;
        }
        let id: i64 = r.try_get("id")?;
        let raw: Option<String> = r.try_get("game_ids")?;
        let ids: Vec<String> = raw
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();
        announced.insert(id, ids);
        if let Some(cid) = r.try_get::<Option<String>, _>("collection_id")?
            && !collection_ids.contains(&cid)
        {
            collection_ids.push(cid);
        }
    }

    // Games of this page in one query (F021: including every announced game).
    let mut game_ids: Vec<String> = Vec::new();
    for r in &rows {
        if let Some(gid) = r.try_get::<Option<String>, _>("game_id")?
            && !game_ids.contains(&gid)
        {
            game_ids.push(gid);
        }
    }
    for ids in announced.values() {
        for gid in ids {
            if !game_ids.contains(gid) {
                game_ids.push(gid.clone());
            }
        }
    }
    let game_rows = sqlx::query(&format!(
        "{GAME_SELECT} WHERE g.id IN (SELECT value FROM json_each(?))"
    ))
    .bind(json_list(&game_ids)?)
    .fetch_all(&state.db)
    .await?;
    let games: HashMap<String, GameRow> = game_rows
        .iter()
        .map(|r| game_row_from_row(r).map(|g| (g.id.clone(), g)))
        .collect::<Result<_, _>>()?;

    // F021: the page's public collections and their items (two batched queries).
    let mut collections: HashMap<String, String> = HashMap::new();
    let mut items_of: HashMap<(String, String), (String, String)> = HashMap::new();
    if !collection_ids.is_empty() {
        let cj = json_list(&collection_ids)?;
        let rows: Vec<(String, String)> = sqlx::query_as(
            "SELECT id, title FROM collections \
             WHERE id IN (SELECT value FROM json_each(?)) AND visibility = 'public'",
        )
        .bind(&cj)
        .fetch_all(&state.db)
        .await?;
        collections.extend(rows);
        let rows: Vec<(String, String, String, String)> = sqlx::query_as(
            "SELECT collection_id, game_id, note, added_at FROM collection_games \
             WHERE collection_id IN (SELECT value FROM json_each(?))",
        )
        .bind(&cj)
        .fetch_all(&state.db)
        .await?;
        for (cid, gid, note, added_at) in rows {
            items_of.insert((cid, gid), (note, added_at));
        }
    }

    // F004: non-empty notes of this page's updated games in one query; sliced per item below.
    let mut updated_ids: Vec<String> = Vec::new();
    for r in &rows {
        let kind: String = r.try_get("kind")?;
        if kind != KIND_GAME_UPDATED {
            continue;
        }
        if let Some(gid) = r.try_get::<Option<String>, _>("game_id")?
            && !updated_ids.contains(&gid)
        {
            updated_ids.push(gid);
        }
    }
    let mut notes_by_game: HashMap<String, Vec<(i64, String)>> = HashMap::new();
    if !updated_ids.is_empty() {
        let note_rows: Vec<(String, i64, String)> = sqlx::query_as(
            "SELECT game_id, version, notes FROM game_versions \
             WHERE game_id IN (SELECT value FROM json_each(?)) AND notes <> '' \
             ORDER BY version DESC",
        )
        .bind(json_list(&updated_ids)?)
        .fetch_all(&state.db)
        .await?;
        for (gid, version, notes) in note_rows {
            notes_by_game.entry(gid).or_default().push((version, notes));
        }
    }

    // F015: the screenshots of this page's `screenshotPosted` rows in one query, grouped by
    // `[actorId, gameId, day]` in query order (newest first within a group).
    let mut shot_keys: Vec<[String; 3]> = Vec::new();
    for r in &rows {
        let kind: String = r.try_get("kind")?;
        if kind != KIND_SCREENSHOT_POSTED {
            continue;
        }
        let Some(gid) = r.try_get::<Option<String>, _>("game_id")? else {
            continue;
        };
        let key = [r.try_get("u_id")?, gid, r.try_get("day")?];
        if !shot_keys.contains(&key) {
            shot_keys.push(key);
        }
    }
    let mut shots_of: HashMap<[String; 3], (i64, Vec<Screenshot>)> = HashMap::new();
    if !shot_keys.is_empty() {
        let viewer = Viewer {
            id: Some(&user.id),
            admin: is_admin(&state, Some(&user.id)).await?,
        };
        let shot_rows = sqlx::query(FEED_SCREENSHOTS_SQL)
            .bind(json_list(&shot_keys)?)
            .fetch_all(&state.db)
            .await?;
        for sr in &shot_rows {
            let key = [
                sr.try_get("p_actor")?,
                sr.try_get("p_game")?,
                sr.try_get("p_day")?,
            ];
            let group = shots_of.entry(key).or_default();
            group.0 += 1;
            if group.1.len() < FEED_SCREENSHOTS_MAX {
                group.1.push(screenshot_from_row(sr, &viewer)?);
            }
        }
    }

    // F030: the page's posts in one query, assembled for the viewer.
    let mut post_ids: Vec<String> = Vec::new();
    for r in &rows {
        let kind: String = r.try_get("kind")?;
        if kind != KIND_POST_CREATED {
            continue;
        }
        if let Some(pid) = r.try_get::<Option<String>, _>("post_id")?
            && !post_ids.contains(&pid)
        {
            post_ids.push(pid);
        }
    }
    let mut posts: HashMap<String, Post> = HashMap::new();
    if !post_ids.is_empty() {
        let post_rows = sqlx::query(&format!(
            "{POST_SELECT} WHERE p.id IN (SELECT value FROM json_each(?))"
        ))
        .bind(json_list(&post_ids)?)
        .fetch_all(&state.db)
        .await?;
        for p in posts_for(&state, &post_rows, Some(&user.id)).await? {
            posts.insert(p.id.clone(), p);
        }
    }

    let mut items = Vec::with_capacity(rows.len());
    for (r, via) in page {
        let kind: String = r.try_get("kind")?;
        // F059: an item only a followed tag brought in (spec § 0.4).
        let tag = via.clone();
        let id: i64 = r.try_get("id")?;
        if kind == KIND_POST_CREATED {
            let Some(post) = r
                .try_get::<Option<String>, _>("post_id")?
                .and_then(|pid| posts.remove(&pid))
            else {
                continue; // deleted since the page query
            };
            items.push(FeedItem {
                id: key.encode(id),
                actor: user_ref_from_row(r, "u_")?,
                game: None,
                reason: if tag.is_some() { "tag" } else { "following" },
                created_at: post.created_at.clone(),
                version: None,
                score: None,
                achievement: None,
                update: None,
                collection: None,
                screenshots: None,
                post: Some(post),
                kind,
                tag,
            });
            continue;
        }
        let mut screenshots = None;
        if kind == KIND_SCREENSHOT_POSTED {
            let key: [String; 3] = [
                r.try_get("u_id")?,
                r.try_get::<Option<String>, _>("game_id")?
                    .unwrap_or_default(),
                r.try_get("day")?,
            ];
            let Some((count, shots)) = shots_of.remove(&key) else {
                continue; // every shot of that day was deleted since the page query
            };
            screenshots = Some(FeedScreenshots {
                count,
                items: shots,
            });
        }
        let followed: i64 = r.try_get("followed")?;
        let mut collection = None;
        let (game_id, game) = if kind == KIND_COLLECTION_UPDATED {
            // F021 "Games of an item": announced, still in the collection, added on the
            // item's day, published; newest add first (the array order).
            let Some(cid) = r.try_get::<Option<String>, _>("collection_id")? else {
                continue;
            };
            let Some(title) = collections.get(&cid) else {
                continue; // deleted or made private since the page query
            };
            let day: String = r.try_get("day")?;
            let kept: Vec<(&GameRow, &String)> = announced
                .get(&id)
                .into_iter()
                .flatten()
                .filter_map(|gid| {
                    let (note, added_at) = items_of.get(&(cid.clone(), gid.clone()))?;
                    let game = games.get(gid).filter(|g| g.published)?;
                    (added_at.get(..10) == Some(day.as_str())).then_some((game, note))
                })
                .collect();
            let Some((first, _)) = kept.first() else {
                continue;
            };
            let first = *first;
            collection = Some(FeedCollection {
                path: format!("/c/{cid}"),
                id: cid,
                title: title.clone(),
                game_count: kept.len() as i64,
                games: kept
                    .iter()
                    .take(FEED_COLLECTION_GAMES_MAX)
                    .map(|(g, note)| FeedCollectionGame {
                        game: g.summary(),
                        note: (*note).clone(),
                    })
                    .collect(),
            });
            (first.id.clone(), first)
        } else {
            let Some(game_id) = r.try_get::<Option<String>, _>("game_id")? else {
                continue;
            };
            let Some(game) = games.get(&game_id) else {
                continue; // deleted between the two queries
            };
            (game_id, game)
        };
        let score = if kind == KIND_PERSONAL_BEST {
            Some(FeedScore {
                value: r.try_get::<Option<i64>, _>("score")?.unwrap_or(0),
                first: r.try_get::<i64, _>("first_score")? != 0,
                leaderboard: game.leaderboard.clone(),
            })
        } else {
            None
        };
        let achievement = if kind == KIND_ACHIEVEMENT {
            let icon: Option<String> = r.try_get("a_icon")?;
            Some(FeedAchievement {
                def: AchievementDef {
                    id: r
                        .try_get::<Option<String>, _>("ach_id")?
                        .unwrap_or_default(),
                    name: r
                        .try_get::<Option<String>, _>("a_name")?
                        .unwrap_or_default(),
                    description: r
                        .try_get::<Option<String>, _>("a_description")?
                        .unwrap_or_default(),
                    icon_url: achievement_icon_url(&game_id, icon.as_deref()),
                },
                count: r.try_get::<i64, _>("ach_count")?.max(1),
            })
        } else {
            None
        };
        let update = if kind == KIND_GAME_UPDATED {
            let version: i64 = r.try_get::<Option<i64>, _>("version")?.unwrap_or(0);
            let from_version: i64 = r
                .try_get::<Option<i64>, _>("from_version")?
                .unwrap_or(version);
            let changes = notes_by_game
                .get(&game_id)
                .map(|vs| {
                    vs.iter()
                        .filter(|(v, _)| (from_version..=version).contains(v))
                        .take(FEED_CHANGES_MAX)
                        .map(|(v, n)| FeedChange {
                            version: *v,
                            notes: n.clone(),
                        })
                        .collect()
                })
                .unwrap_or_default();
            Some(FeedUpdate {
                from_version,
                changes,
            })
        } else {
            None
        };
        items.push(FeedItem {
            id: key.encode(id),
            actor: user_ref_from_row(r, "u_")?,
            game: Some(game.summary()),
            reason: if tag.is_some() {
                "tag"
            } else if followed != 0 {
                "following"
            } else {
                "favorite"
            },
            created_at: r.try_get("created_at")?,
            version: match kind.as_str() {
                "gamePublished" | "gameUpdated" => r.try_get("version")?,
                _ => None,
            },
            score,
            achievement,
            update,
            collection,
            screenshots,
            post: None,
            kind,
            tag,
        });
    }
    // The cursor is the last *row* of this page, so a row skipped above never stalls paging.
    // F063: the same token as that row's `FeedItem.id`.
    let next_cursor = if has_more {
        rows.last()
            .map(|r| r.try_get::<i64, _>("id"))
            .transpose()?
            .map(|id| key.encode(id))
    } else {
        None
    };
    Ok(Json(FeedPage { items, next_cursor }))
}

#[derive(Serialize)]
pub struct SuggestedCreator {
    pub user: UserRef,
    pub reason: &'static str,
    pub games: i64,
}

const SUGGEST_USER_COLS: &str = "u.id AS u_id, u.username AS u_username, \
     u.display_name AS u_display_name, u.avatar_ext AS u_avatar_ext, \
     u.avatar_version AS u_avatar_version, \
     (SELECT COUNT(*) FROM games pg WHERE pg.owner_id = u.id AND pg.published = 1) AS n_games";

/// F042: never a user the viewer blocked, nor a user who blocked the viewer (both
/// suggestion queries).
const SUGGEST_NOT_BLOCKED: &str = "\
    AND g.owner_id NOT IN (SELECT blocked_id FROM user_blocks INDEXED BY sqlite_autoindex_user_blocks_1 \
                           WHERE blocker_id = ?1) \
    AND g.owner_id NOT IN (SELECT blocker_id FROM user_blocks INDEXED BY idx_user_blocks_blocked \
                           WHERE blocked_id = ?1)";

/// Suggestions, first query (`?1` viewer, `?2` limit): owners of games the viewer favorited.
pub fn suggestions_favored_sql() -> String {
    format!(
        "SELECT {SUGGEST_USER_COLS} FROM ( \
           SELECT g.owner_id, COUNT(*) AS n, MAX(f.created_at) AS last, MAX(f.rowid) AS last_rid \
           FROM favorites f JOIN games g ON g.id = f.game_id \
           WHERE f.user_id = ?1 AND g.published = 1 AND g.owner_id <> ?1 \
             AND g.owner_id NOT IN (SELECT followee_id FROM follows WHERE follower_id = ?1) \
             {SUGGEST_NOT_BLOCKED} \
           GROUP BY g.owner_id \
         ) fo JOIN users u ON u.id = fo.owner_id \
         ORDER BY fo.n DESC, fo.last DESC, fo.last_rid DESC LIMIT ?2"
    )
}

/// Suggestions, second query (`?1` viewer, `?2` JSON list of already picked ids, `?3`
/// limit): owners by total plays.
pub fn suggestions_popular_sql() -> String {
    format!(
        "SELECT {SUGGEST_USER_COLS} FROM ( \
           SELECT g.owner_id, SUM(g.plays) AS plays FROM games g \
           WHERE g.published = 1 AND g.owner_id <> ?1 \
             AND g.owner_id NOT IN (SELECT followee_id FROM follows WHERE follower_id = ?1) \
             {SUGGEST_NOT_BLOCKED} \
             AND g.owner_id NOT IN (SELECT value FROM json_each(?2)) \
           GROUP BY g.owner_id \
         ) po JOIN users u ON u.id = po.owner_id \
         ORDER BY po.plays DESC, u.username_lower ASC LIMIT ?3"
    )
}

/// GET /api/feed/suggestions (🔒, `Limit::Feed`): up to 6 creators to follow.
/// 1. Owners of published games the viewer favorited (by number of such favorites, then most
///    recent favorite). 2. Filled up with owners by total plays of their published games.
///    Never the viewer, users already followed, or users without a published game.
pub async fn get_suggestions(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Vec<SuggestedCreator>>> {
    limit_user(&state, Limit::Feed, &user.id)?;
    let mut out: Vec<SuggestedCreator> = Vec::new();

    let favored = sqlx::query(&suggestions_favored_sql())
        .bind(&user.id)
        .bind(SUGGESTIONS_MAX)
        .fetch_all(&state.db)
        .await?;
    for r in &favored {
        out.push(SuggestedCreator {
            user: user_ref_from_row(r, "u_")?,
            reason: "favorited",
            games: r.try_get("n_games")?,
        });
    }

    let missing = SUGGESTIONS_MAX - out.len() as i64;
    if missing > 0 {
        let picked: Vec<&str> = out.iter().map(|s| s.user.id.as_str()).collect();
        let popular = sqlx::query(&suggestions_popular_sql())
            .bind(&user.id)
            .bind(json_list(&picked)?)
            .bind(missing)
            .fetch_all(&state.db)
            .await?;
        for r in &popular {
            out.push(SuggestedCreator {
                user: user_ref_from_row(r, "u_")?,
                reason: "popular",
                games: r.try_get("n_games")?,
            });
        }
    }
    Ok(Json(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn feed_game_kinds_plus_the_two_others_are_all_kinds() {
        let mut all: Vec<&str> = FEED_GAME_KINDS.to_vec();
        all.extend([KIND_COLLECTION_UPDATED, KIND_POST_CREATED]);
        all.sort_unstable();
        let mut kinds = KINDS.to_vec();
        kinds.sort_unstable();
        assert_eq!(all, kinds);
        assert!(!FEED_GAME_KINDS.contains(&KIND_COLLECTION_UPDATED));
        assert!(!FEED_GAME_KINDS.contains(&KIND_POST_CREATED));
    }

    #[test]
    fn game_kinds_bind_keeps_kinds_order() {
        assert_eq!(feed_game_kinds(&KINDS), FEED_GAME_KINDS);
        assert!(feed_game_kinds(&[KIND_POST_CREATED]).is_empty());
        assert_eq!(
            feed_game_kinds(&[
                KIND_SCREENSHOT_POSTED,
                KIND_COLLECTION_UPDATED,
                KIND_GAME_UPDATED
            ]),
            [KIND_GAME_UPDATED, KIND_SCREENSHOT_POSTED]
        );
    }

    #[test]
    fn f059_feed_tag_kinds() {
        // All.
        assert_eq!(feed_tag_kinds(&KINDS), FEED_TAG_KINDS);
        // None.
        assert!(feed_tag_kinds(&[KIND_COLLECTION_UPDATED]).is_empty());
        assert!(feed_tag_kinds(&[KIND_SCREENSHOT_POSTED, KIND_GAME_UPDATED]).is_empty());
        assert!(feed_tag_kinds(&[]).is_empty());
        // Mixed, and the `KINDS` order whatever the request's.
        assert_eq!(
            feed_tag_kinds(&[KIND_GAME_UPDATED, KIND_GAME_PUBLISHED]),
            [KIND_GAME_PUBLISHED]
        );
        assert_eq!(
            feed_tag_kinds(&[KIND_POST_CREATED, KIND_ACHIEVEMENT, KIND_GAME_PUBLISHED]),
            [KIND_GAME_PUBLISHED, KIND_POST_CREATED]
        );
        assert_eq!(feed_tag_kinds(&[KIND_POST_CREATED]), [KIND_POST_CREATED]);
    }

    #[test]
    fn f059_feed_tag_arms() {
        for (n, want) in [
            (0, 0),
            (1, 1),
            (2, 2),
            (3, 4),
            (8, 8),
            (17, 32),
            (33, 50),
            (50, 50),
        ] {
            assert_eq!(feed_tag_arms(n), want, "{n}");
        }
        assert_eq!(
            *FEED_TAG_ARM_BUCKETS.last().unwrap() as i64,
            crate::routes::tag_follows::FOLLOWED_TAGS_MAX
        );
    }

    #[test]
    #[cfg(debug_assertions)]
    #[should_panic]
    fn f059_feed_tag_arms_panics_over_the_cap_in_debug() {
        feed_tag_arms(51);
    }

    #[test]
    fn f059_feed_tags_sql_arms_and_binds() {
        for n in FEED_TAG_ARM_BUCKETS {
            let sql = feed_tags_sql(n);
            assert_eq!(
                sql.matches("INDEXED BY idx_tag_activity_tag_id").count(),
                n,
                "{n}"
            );
            assert_eq!(sql.matches("\n  UNION\n").count(), n - 1, "{n}");
            assert!(!sql.contains("UNION ALL"), "{n}");
            for k in 5..=4 + n {
                assert_eq!(
                    sql.matches(&format!("t.tag = ?{k}\n")).count(),
                    1,
                    "{n}: ?{k}"
                );
            }
            // `via_tag` lists every tag bind once, in order.
            let list = (5..=4 + n)
                .map(|k| format!("?{k}"))
                .collect::<Vec<_>>()
                .join(", ");
            assert!(sql.contains(&format!("+v.tag IN ({list})")), "{n}");
            assert!(!sql.contains(&format!("?{}", 5 + n)), "{n}");
        }
    }

    /// Review 20 M1: the game-only statement is the same statement with each arm on the
    /// partial index, the literal kind instead of `?4`, and the tags from `?4`.
    #[test]
    fn review20_feed_tag_games_sql_arms_and_binds() {
        let game_arm = |p: usize| {
            feed_tag_arm(p)
                .replace(
                    "INDEXED BY idx_tag_activity_tag_id",
                    "INDEXED BY idx_tag_activity_game",
                )
                .replace(
                    "\n      AND t.activity_id < COALESCE(?2, 9223372036854775807)\n      \
                     AND t.kind IN (SELECT value FROM json_each(?4))",
                    "\n      AND t.kind = 'gamePublished'\n      \
                     AND t.activity_id < COALESCE(?2, 9223372036854775807)",
                )
        };
        for p in [4, 5, 53] {
            assert_eq!(feed_tag_game_arm(p), game_arm(p), "{p}");
        }
        for n in FEED_TAG_ARM_BUCKETS {
            let sql = feed_tag_games_sql(n);
            assert_eq!(
                sql.matches("INDEXED BY idx_tag_activity_game\n").count(),
                n,
                "{n}"
            );
            assert!(!sql.contains("idx_tag_activity_tag_id"), "{n}");
            assert!(!sql.contains("json_each"), "{n}");
            assert_eq!(sql.matches("t.kind = 'gamePublished'").count(), n, "{n}");
            for k in 4..=3 + n {
                assert_eq!(
                    sql.matches(&format!("t.tag = ?{k}\n")).count(),
                    1,
                    "{n}: ?{k}"
                );
            }
            let list = (4..=3 + n)
                .map(|k| format!("?{k}"))
                .collect::<Vec<_>>()
                .join(", ");
            assert!(sql.contains(&format!("+v.tag IN ({list})")), "{n}");
            assert!(!sql.contains(&format!("?{}", 4 + n)), "{n}");
            // Everything after the arms is the other statement's text.
            let tail = |s: &str| s[s.find("  ORDER BY 1 DESC LIMIT ?3").unwrap()..].to_string();
            let other_list = (5..=4 + n)
                .map(|k| format!("?{k}"))
                .collect::<Vec<_>>()
                .join(", ");
            let other = tail(&feed_tags_sql(n)).replace(
                &format!("+v.tag IN ({other_list})"),
                &format!("+v.tag IN ({list})"),
            );
            assert_eq!(tail(&sql), other, "{n}");
        }
    }

    /// The tag statement's outer columns are [`FEED_SQL`]'s (from `e.id, e.kind` to
    /// `u.avatar_version AS u_avatar_version`), apart from the `followed` expression, so the
    /// row readers work on both.
    #[test]
    fn f059_feed_tags_sql_has_the_feed_columns() {
        let norm = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
        let cols = |sql: &str| {
            let sql = norm(sql);
            let start = sql.rfind("SELECT e.id, e.kind").unwrap();
            let end = sql.rfind("u.avatar_version AS u_avatar_version").unwrap();
            sql[start..end].to_string()
        };
        let main = cols(FEED_SQL);
        let tags = cols(&feed_tags_sql(2));
        let followed = "EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ?1 AND \
                        f.followee_id = e.actor_id) AS followed";
        assert!(main.contains(followed), "{main}");
        assert_eq!(main.replace(followed, "0 AS followed"), tags);
        let sql = norm(&feed_tags_sql(1));
        assert!(sql.contains(
            "u.avatar_version AS u_avatar_version, (SELECT MIN(v.tag) FROM tag_activity v"
        ));
        assert!(sql.contains("AS via_tag FROM picked p"));
    }

    /// F063: the feed statements are byte-identical to their text after the review 20 M1 fix
    /// (migration `0048_tag_activity_kind.sql`; `FEED_SQL` and `feed_tags_sql` as of `9ecfef2`).
    /// The digests were recorded from the unmodified file before F063 touched `get_feed`.
    #[test]
    fn f063_feed_statements_are_unchanged() {
        use sha2::{Digest, Sha256};
        let sha = |s: &str| {
            Sha256::digest(s.as_bytes())
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        };
        let cases = [
            (
                "FEED_SQL",
                FEED_SQL.to_string(),
                "4d4a5c0d750fb7cfafdceb31d8a9d2a3865ac77f8b0db24d6e302ba205ec47ed",
            ),
            (
                "feed_tags_sql(1)",
                feed_tags_sql(1),
                "0acd98fbfc611a3ce5c6c82bc299cdfe321a6f7a219dc803dde7b335d7491293",
            ),
            (
                "feed_tags_sql(8)",
                feed_tags_sql(8),
                "8de140a64710e48a8c7b1d68c606b8bd9f590223c5010e08e9e395bfe5adb7e8",
            ),
            (
                "feed_tags_sql(50)",
                feed_tags_sql(50),
                "f6a0fcb8259c115a8bb787728bb14a16bf4a1499982cd2d275156f3ad5b6560f",
            ),
            (
                "feed_tag_games_sql(1)",
                feed_tag_games_sql(1),
                "328421943c257ce82df68b4e90faab6f25453903bdce86731181ff43a6d04c23",
            ),
            (
                "feed_tag_games_sql(8)",
                feed_tag_games_sql(8),
                "87bef92d40c2ae94344a48ca088e7b9bf7dcd9af49841d62cb005bc020882f44",
            ),
            (
                "feed_tag_games_sql(50)",
                feed_tag_games_sql(50),
                "b98ce405a1c641579953efce029d26852103cfe535c109ed376f6ec5108ed932",
            ),
        ];
        let got: Vec<String> = cases
            .iter()
            .map(|(name, sql, _)| format!("{name} {}", sha(sql)))
            .collect();
        for (name, sql, want) in &cases {
            assert_eq!(sha(sql), *want, "{name}; all: {got:#?}");
        }
    }

    fn merged(main: &[i64], tags: &[i64], keep: usize) -> Vec<(i64, bool)> {
        merge_feed_rows(main.to_vec(), tags.to_vec(), |x| *x, keep)
    }

    #[test]
    fn f059_merge_feed_rows() {
        // Interleave, newest first.
        assert_eq!(
            merged(&[9, 6, 3], &[8, 5, 1], 10),
            [
                (9, false),
                (8, true),
                (6, false),
                (5, true),
                (3, false),
                (1, true)
            ]
        );
        // Duplicates keep the main row, counted once.
        assert_eq!(
            merged(&[9, 7, 5], &[9, 8, 5, 4], 10),
            [(9, false), (8, true), (7, false), (5, false), (4, true)]
        );
        // Truncation after the merge (a duplicate never uses a place twice).
        assert_eq!(
            merged(&[9, 7, 5], &[9, 8, 5, 4], 3),
            [(9, false), (8, true), (7, false)]
        );
        assert_eq!(merged(&[9, 7], &[9, 7], 2), [(9, false), (7, false)]);
        assert_eq!(merged(&[9, 7], &[8], 0), []);
        // An empty side.
        assert_eq!(merged(&[], &[3, 2], 5), [(3, true), (2, true)]);
        assert_eq!(merged(&[3, 2], &[], 1), [(3, false)]);
        assert_eq!(merged(&[], &[], 5), []);
    }
}
