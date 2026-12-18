//! F042a block users (docs/API.md § F042 additions, docs/ARCHITECTURE.md § F042 additions,
//! spec `docs/features/F042-block-users.md` § 0).
//!
//! A block is one `user_blocks` row `(blocker A, blocked B)`. It has two effects:
//! - **no interaction, both directions:** [`ensure_can_interact`] answers 403 on the nine write
//!   paths, the follow insert is guarded ([`FOLLOW_INSERT_SQL`]) and
//!   `notifications::try_notify` writes nothing while a block exists either way;
//! - **hiding, one direction:** the read filters ([`not_blocked_by`], the feed and suggestions
//!   fragments, the creators exclusion) only change A's view.
//!
//! Blocks are private: nothing here reads another user's blocks for a response, and nothing
//! logs a block pair.

use std::collections::HashSet;

use sqlx::{SqliteConnection, SqlitePool};

use crate::AppState;
use crate::error::{AppError, AppResult};
use crate::models::now_rfc3339;
use crate::notifications::{self as notif, Kind};

/// A user may block at most this many users.
pub const BLOCKS_MAX: i64 = 1000;

/// The 403 message of every refused interaction, whoever blocked whom.
pub const BLOCKED_MESSAGE: &str = "You can't interact with this user";

/// `?1`, `?2` = two user ids: 1 when either has blocked the other. The write checks
/// ([`ensure_can_interact`]) and the first statement of `notifications::try_notify`.
pub const BLOCKED_EITHER_SQL: &str = "\
    SELECT EXISTS (SELECT 1 FROM user_blocks INDEXED BY sqlite_autoindex_user_blocks_1 \
                   WHERE blocker_id = ?1 AND blocked_id = ?2) \
        OR EXISTS (SELECT 1 FROM user_blocks INDEXED BY sqlite_autoindex_user_blocks_1 \
                   WHERE blocker_id = ?2 AND blocked_id = ?1)";

/// `?1` blocker, `?2` blocked: the profile `blocked` field, the spotlight, the idempotent PUT.
pub const BLOCKED_ONE_SQL: &str = "\
    SELECT 1 FROM user_blocks INDEXED BY sqlite_autoindex_user_blocks_1 \
    WHERE blocker_id = ?1 AND blocked_id = ?2";

/// `?1` blocker: the list total.
pub const BLOCK_COUNT_SQL: &str = "\
    SELECT COUNT(*) FROM user_blocks INDEXED BY sqlite_autoindex_user_blocks_1 WHERE blocker_id = ?1";

/// `?1` blocker, `?2` blocked, `?3` now, `?4` cap ([`BLOCKS_MAX`]). 0 rows → 422 (the
/// transaction ruled out "already blocked" first).
pub const BLOCK_INSERT_SQL: &str = "\
    INSERT INTO user_blocks (blocker_id, blocked_id, created_at) \
    SELECT ?1, ?2, ?3 \
    WHERE (SELECT COUNT(*) FROM user_blocks INDEXED BY sqlite_autoindex_user_blocks_1 \
           WHERE blocker_id = ?1) < ?4 \
    ON CONFLICT (blocker_id, blocked_id) DO NOTHING";

/// `?1` blocker, `?2` blocked.
pub const UNBLOCK_SQL: &str = "DELETE FROM user_blocks WHERE blocker_id = ?1 AND blocked_id = ?2";

/// `?1` follower, `?2` followee: run for (A, B) and (B, A); `rows_affected` says which existed.
pub const UNFOLLOW_PAIR_SQL: &str = "\
    DELETE FROM follows INDEXED BY sqlite_autoindex_follows_1 \
    WHERE follower_id = ?1 AND followee_id = ?2";

/// `?1` recipient (the blocker), `?2` actor (the blocked user): every event of B in A's
/// notifications, read or unread. `notification_events_last_gone` deletes notifications left
/// empty; coalesced ones keep their other actors.
pub const PURGE_EVENTS_SQL: &str = "\
    DELETE FROM notification_events WHERE id IN ( \
      SELECT e.id \
      FROM notifications n INDEXED BY idx_notifications_recipient_updated \
      CROSS JOIN notification_events e INDEXED BY idx_notification_events_dedupe \
        ON e.notification_id = n.id AND e.actor_id = ?2 \
      WHERE n.recipient_id = ?1)";

/// `?1` blocker, `?2` limit, `?3` offset: `GET /api/users/me/blocks`, newest block first.
pub const BLOCKS_PAGE_SQL: &str = "\
    SELECT b.created_at AS blocked_at, \
           u.id AS u_id, u.username AS u_username, u.display_name AS u_display_name, \
           u.avatar_ext AS u_avatar_ext, u.avatar_version AS u_avatar_version \
    FROM user_blocks b INDEXED BY idx_user_blocks_blocker_created \
    CROSS JOIN users u ON u.id = b.blocked_id \
    WHERE b.blocker_id = ?1 \
    ORDER BY b.created_at DESC, b.blocked_id \
    LIMIT ?2 OFFSET ?3";

/// `?1` blocker: `GET …/blocks/ids` and the Explore creators exclusion (at most
/// [`BLOCKS_MAX`] rows), newest first.
pub const BLOCKED_IDS_SQL: &str = "\
    SELECT blocked_id FROM user_blocks INDEXED BY idx_user_blocks_blocker_created \
    WHERE blocker_id = ?1 \
    ORDER BY created_at DESC, blocked_id";

/// `?1` follower, `?2` followee, `?3` now: the F002 follow insert, guarded by blocks in the
/// same statement (so it runs under the write lock that the block transaction also takes).
/// 0 rows = already following, or blocked (`put_follow` tells them apart with `is_following`).
pub const FOLLOW_INSERT_SQL: &str = "\
    INSERT INTO follows (follower_id, followee_id, created_at) \
    SELECT ?1, ?2, ?3 \
    WHERE NOT EXISTS (SELECT 1 FROM user_blocks INDEXED BY sqlite_autoindex_user_blocks_1 \
                      WHERE blocker_id = ?1 AND blocked_id = ?2) \
      AND NOT EXISTS (SELECT 1 FROM user_blocks INDEXED BY sqlite_autoindex_user_blocks_1 \
                      WHERE blocker_id = ?2 AND blocked_id = ?1) \
    ON CONFLICT (follower_id, followee_id) DO NOTHING";

/// The read filter "not blocked by the viewer": `NOT EXISTS (…)` over `user_blocks` by its
/// primary key. `viewer_param` (a bind such as `?6`) and `user_col` (such as `u.id`) are fixed
/// strings from Rust, never input. Binding `NULL` as the viewer (anonymous) makes it always true.
pub fn not_blocked_by(viewer_param: &str, user_col: &str) -> String {
    format!(
        "NOT EXISTS (SELECT 1 FROM user_blocks bl INDEXED BY sqlite_autoindex_user_blocks_1 \
         WHERE bl.blocker_id = {viewer_param} AND bl.blocked_id = {user_col})"
    )
}

/// F046 the read filter "no block either way" between the viewer and a user: the viewer didn't
/// block the user (`bl`) and the user didn't block the viewer (`bk`), both by `user_blocks`'
/// primary key. `viewer_param` and `user_col` are fixed strings from Rust, never input.
pub fn not_blocked_either(viewer_param: &str, user_col: &str) -> String {
    format!(
        "NOT EXISTS (SELECT 1 FROM user_blocks bl INDEXED BY sqlite_autoindex_user_blocks_1 \
         WHERE bl.blocker_id = {viewer_param} AND bl.blocked_id = {user_col}) \
         AND NOT EXISTS (SELECT 1 FROM user_blocks bk INDEXED BY sqlite_autoindex_user_blocks_1 \
         WHERE bk.blocker_id = {user_col} AND bk.blocked_id = {viewer_param})"
    )
}

/// True when either user has blocked the other ([`BLOCKED_EITHER_SQL`]).
pub async fn blocked_either(conn: &mut SqliteConnection, a: &str, b: &str) -> sqlx::Result<bool> {
    sqlx::query_scalar(BLOCKED_EITHER_SQL)
        .bind(a)
        .bind(b)
        .fetch_one(conn)
        .await
}

/// [`blocked_either`] on the pool.
pub async fn blocked_either_pool(db: &SqlitePool, a: &str, b: &str) -> sqlx::Result<bool> {
    sqlx::query_scalar(BLOCKED_EITHER_SQL)
        .bind(a)
        .bind(b)
        .fetch_one(db)
        .await
}

/// True when `blocker` has blocked `blocked` ([`BLOCKED_ONE_SQL`]; one direction only).
pub async fn has_blocked(db: &SqlitePool, blocker: &str, blocked: &str) -> AppResult<bool> {
    let r: Option<i64> = sqlx::query_scalar(BLOCKED_ONE_SQL)
        .bind(blocker)
        .bind(blocked)
        .fetch_optional(db)
        .await?;
    Ok(r.is_some())
}

/// Every id `blocker` has blocked, newest first ([`BLOCKED_IDS_SQL`]).
pub async fn blocked_ids(db: &SqlitePool, blocker: &str) -> AppResult<Vec<String>> {
    Ok(sqlx::query_scalar(BLOCKED_IDS_SQL)
        .bind(blocker)
        .fetch_all(db)
        .await?)
}

/// The distinct users [`ensure_can_interact`] checks: `others` without `None`, without the
/// actor, and without repeats (first occurrence order).
pub fn others_to_check<'a>(actor: &str, others: &[Option<&'a str>]) -> Vec<&'a str> {
    let mut seen: HashSet<&str> = HashSet::new();
    others
        .iter()
        .flatten()
        .copied()
        .filter(|o| *o != actor && seen.insert(*o))
        .collect()
}

/// 403 `forbidden` [`BLOCKED_MESSAGE`] when a block exists in either direction between `actor`
/// and any of `others` (distinct; the actor and `None` are skipped). Call after the endpoint's
/// own 401/404/429 checks and before body validation and any write.
pub async fn ensure_can_interact(
    state: &AppState,
    actor: &str,
    others: &[Option<&str>],
) -> AppResult<()> {
    for other in others_to_check(actor, others) {
        if blocked_either_pool(&state.db, actor, other).await? {
            return Err(AppError::Forbidden(BLOCKED_MESSAGE.into()));
        }
    }
    Ok(())
}

/// [`ensure_can_interact`] on a connection (for handlers already inside their write
/// transaction, so the check and the write see the same state).
pub async fn ensure_can_interact_conn(
    conn: &mut SqliteConnection,
    actor: &str,
    others: &[Option<&str>],
) -> AppResult<()> {
    for other in others_to_check(actor, others) {
        if blocked_either(&mut *conn, actor, other).await? {
            return Err(AppError::Forbidden(BLOCKED_MESSAGE.into()));
        }
    }
    Ok(())
}

/// The block transaction (spec § 0.4), one `BEGIN IMMEDIATE`:
/// 1. already blocked → commit, done;
/// 2. the insert under the [`BLOCKS_MAX`] cap → 0 rows: rollback, 422;
/// 3. the follows in both directions are removed; A's `follow` event in B's unread inbox is
///    retracted (the unfollow rule);
/// 4. every event of B in A's notifications is deleted, read or unread;
/// 5. commit.
pub async fn block(state: &AppState, blocker: &str, blocked: &str) -> AppResult<()> {
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    let already: Option<i64> = sqlx::query_scalar(BLOCKED_ONE_SQL)
        .bind(blocker)
        .bind(blocked)
        .fetch_optional(&mut *tx)
        .await?;
    if already.is_some() {
        tx.commit().await?;
        return Ok(());
    }
    let inserted = sqlx::query(BLOCK_INSERT_SQL)
        .bind(blocker)
        .bind(blocked)
        .bind(now_rfc3339())
        .bind(BLOCKS_MAX)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    if inserted == 0 {
        tx.rollback().await?;
        return Err(AppError::validation(format!(
            "You can block at most {BLOCKS_MAX} users"
        )));
    }
    let a_followed_b = sqlx::query(UNFOLLOW_PAIR_SQL)
        .bind(blocker)
        .bind(blocked)
        .execute(&mut *tx)
        .await?
        .rows_affected()
        > 0;
    sqlx::query(UNFOLLOW_PAIR_SQL)
        .bind(blocked)
        .bind(blocker)
        .execute(&mut *tx)
        .await?;
    if a_followed_b {
        notif::retract(&mut tx, blocked, Kind::Follow, notif::FOLLOW_GROUP, blocker).await;
    }
    sqlx::query(PURGE_EVENTS_SQL)
        .bind(blocker)
        .bind(blocked)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

/// `DELETE …/block`: idempotent, restores nothing.
pub async fn unblock(db: &SqlitePool, blocker: &str, blocked: &str) -> AppResult<()> {
    sqlx::query(UNBLOCK_SQL)
        .bind(blocker)
        .bind(blocked)
        .execute(db)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn not_blocked_by_text() {
        assert_eq!(
            not_blocked_by("?6", "u.id"),
            "NOT EXISTS (SELECT 1 FROM user_blocks bl INDEXED BY sqlite_autoindex_user_blocks_1 \
             WHERE bl.blocker_id = ?6 AND bl.blocked_id = u.id)"
        );
    }

    #[test]
    fn not_blocked_either_text() {
        assert_eq!(
            not_blocked_either("?1", "u.id"),
            "NOT EXISTS (SELECT 1 FROM user_blocks bl INDEXED BY sqlite_autoindex_user_blocks_1 \
             WHERE bl.blocker_id = ?1 AND bl.blocked_id = u.id) \
             AND NOT EXISTS (SELECT 1 FROM user_blocks bk INDEXED BY sqlite_autoindex_user_blocks_1 \
             WHERE bk.blocker_id = u.id AND bk.blocked_id = ?1)"
        );
    }

    #[test]
    fn others_skip_actor_none_and_repeats() {
        assert_eq!(
            others_to_check("a", &[Some("b"), None, Some("a"), Some("c"), Some("b")]),
            vec!["b", "c"]
        );
        assert!(others_to_check("a", &[None, Some("a")]).is_empty());
        assert!(others_to_check("a", &[]).is_empty());
    }
}
