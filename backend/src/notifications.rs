//! F007 in-app notifications (API.md § F007, ARCHITECTURE.md § F007).
//!
//! Write path: fan-out on write, one `notifications` row per (recipient, kind, group) while
//! unread, with one `notification_events` row per contributing action. Like `activity.rs`,
//! every writer is best effort: it runs after the triggering write succeeded, inside a nested
//! transaction (a SAVEPOINT when the caller already is in one), logs failures with
//! `tracing::warn!` and never fails the request.
//!
//! Read path: the page / count / mark-read queries and the batched lookups used by
//! `routes/notifications.rs`.
//!
//! F062: `Notification.id` is the random `public_id` (24 lowercase hex characters), never the
//! rowid; the list keyset and mark-read use it. Internals (events, dedupe, retraction, prune
//! batches, the per-page batch queries) keep using the rowid. Legacy decimal ids and cursors of
//! pre-F062 servers are still accepted ([`NotificationRef::Legacy`]).

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Duration, SecondsFormat, Utc};
use serde::Serialize;
use sqlx::{Connection, Row, SqliteConnection, SqlitePool};

use crate::models::{
    NotificationCollection, NotificationScreenshot, UserRef, thumbnail_url, user_ref_from_row,
};

/// Notification kinds. The API strings come from [`Kind::as_str`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Kind {
    Comment,
    Reply,
    Heart,
    Follow,
    GamePublished,
    /// F018: a creator (or an admin) pinned the recipient's comment.
    Pinned,
    /// F021: a curator added the recipient's game to a public collection.
    AddedToCollection,
    /// F024: a player posted a screenshot of the recipient's game.
    ScreenshotPosted,
    /// F031: someone replied to the recipient's post, or answered their reply on a post.
    PostReply,
    /// F031: someone hearted the recipient's post.
    PostHeart,
    /// F046: someone mentioned the recipient in a post, a post reply or a comment.
    Mention,
    /// F040: someone hearted the recipient's post reply.
    PostReplyHeart,
    /// F061: an admin added the recipient's game to the home picks (written by
    /// `PUT /api/admin/home-picks`, group `game:{id}`, `Dedupe::Group`).
    ///
    /// **The first platform kind** (spec § 0.3): no person is the actor. The event stores the
    /// **recipient** as `actor_id`, so the picking admin is never written to `notifications` or
    /// `notification_events`, and nothing about the notification depends on that admin: the
    /// block check is `blocked_either(O, O)` (false), `blocks::PURGE_EVENTS_SQL` never matches
    /// (its actor is someone the recipient blocked, never the recipient), and deleting the
    /// admin's account doesn't touch it. [`notify`] / [`notify_pool`] skip `recipient == actor`
    /// for every kind except this one. The page builder lists it with `actors: []`,
    /// `actorCount: 0` and `eventCount: 1`. Future platform kinds should follow the same rule.
    HomePicked,
}

impl Kind {
    pub const ALL: [Kind; 13] = [
        Kind::Comment,
        Kind::Reply,
        Kind::Heart,
        Kind::Follow,
        Kind::GamePublished,
        Kind::Pinned,
        Kind::AddedToCollection,
        Kind::ScreenshotPosted,
        Kind::PostReply,
        Kind::PostHeart,
        Kind::Mention,
        Kind::PostReplyHeart,
        Kind::HomePicked,
    ];

    /// The `NotificationKind` string (also the stored `kind` column). Since F018 the column has
    /// no CHECK constraint: this enum is the only list of kinds.
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Comment => "comment",
            Kind::Reply => "reply",
            Kind::Heart => "heart",
            Kind::Follow => "follow",
            Kind::GamePublished => "gamePublished",
            Kind::Pinned => "pinned",
            Kind::AddedToCollection => "addedToCollection",
            Kind::ScreenshotPosted => "screenshotPosted",
            Kind::PostReply => "postReply",
            Kind::PostHeart => "postHeart",
            Kind::Mention => "mention",
            Kind::PostReplyHeart => "postReplyHeart",
            Kind::HomePicked => "homePicked",
        }
    }

    /// The `notification_settings` column that mutes this kind (a fixed match; never built
    /// from input, so it is safe to splice into SQL).
    pub fn setting_column(self) -> &'static str {
        match self {
            Kind::Comment => "comments",
            Kind::Reply => "replies",
            Kind::Heart => "hearts",
            Kind::Follow => "follows",
            Kind::GamePublished => "new_games",
            Kind::Pinned => "pins",
            Kind::AddedToCollection => "collections",
            Kind::ScreenshotPosted => "screenshots",
            Kind::PostReply => "post_replies",
            Kind::PostHeart => "post_hearts",
            Kind::Mention => "mentions",
            // F040: reply hearts share the `postHearts` setting.
            Kind::PostReplyHeart => "post_hearts",
            // F061
            Kind::HomePicked => "home_picks",
        }
    }

    pub fn parse(s: &str) -> Option<Kind> {
        Kind::ALL.into_iter().find(|k| k.as_str() == s)
    }
}

/// Group keys (built here, never from input).
pub fn game_group(game_id: &str) -> String {
    format!("game:{game_id}")
}

pub fn thread_group(root_id: &str) -> String {
    format!("thread:{root_id}")
}

pub fn comment_group(comment_id: &str) -> String {
    format!("comment:{comment_id}")
}

/// F018: the `pinned` group of one comment.
pub fn pin_group(comment_id: &str) -> String {
    format!("pin:{comment_id}")
}

/// F021: the `addedToCollection` group of one (collection, game).
pub fn collection_group(collection_id: &str, game_id: &str) -> String {
    format!("coll:{collection_id}:{game_id}")
}

/// F031: the `postReply` / `postHeart` group of one post (groups are per kind).
pub fn post_group(post_id: &str) -> String {
    format!("post:{post_id}")
}

/// F040: the `postReplyHeart` group of one post reply.
pub fn reply_heart_group(reply_id: &str) -> String {
    format!("reply:{reply_id}")
}

/// F046: the `mention` group of one post (one notification per recipient and item).
pub fn mention_post_group(post_id: &str) -> String {
    format!("mention:post:{post_id}")
}

/// F046: the `mention` group of one post reply.
pub fn mention_reply_group(reply_id: &str) -> String {
    format!("mention:reply:{reply_id}")
}

/// F046: the `mention` group of one comment (top-level or reply).
pub fn mention_comment_group(comment_id: &str) -> String {
    format!("mention:comment:{comment_id}")
}

/// F046 `Notification.mentionIn`, from a `mention` group key's prefix (`None` when unknown).
pub fn mention_in(group_key: &str) -> Option<&'static str> {
    if group_key.starts_with("mention:post:") {
        Some("post")
    } else if group_key.starts_with("mention:reply:") {
        Some("postReply")
    } else if group_key.starts_with("mention:comment:") {
        Some("comment")
    } else {
        None
    }
}

pub const FOLLOW_GROUP: &str = "follow";

/// Recipients per `gamePublished` fan-out transaction.
pub const FAN_OUT_CHUNK: usize = 500;
/// Excerpt length in Unicode scalar values.
pub const EXCERPT_CHARS: i64 = 140;
/// The unread count is capped here (clients show "99+").
pub const UNREAD_CAP: i64 = 100;
/// Retention (API § F007).
pub const READ_RETENTION_DAYS: i64 = 30;
pub const MAX_AGE_DAYS: i64 = 90;
pub const PER_RECIPIENT_CAP: i64 = 200;

/// RFC3339 with milliseconds and `Z`: the format of every stored timestamp.
pub fn stamp(t: DateTime<Utc>) -> String {
    t.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// [`stamp`] of `max(now, prev + 1 ms)`: a stamp strictly after `prev` (a stored [`stamp`]), so
/// two writes in one millisecond, or a write whose `now` was read before it waited for the write
/// lock, still get increasing stamps. Used for `editedAt` (posts, replies, comments) and a
/// save's `savedAt`. An unparsable `prev` is ignored.
pub fn stamp_after(now: DateTime<Utc>, prev: Option<&str>) -> String {
    let next = prev
        .and_then(|p| DateTime::parse_from_rfc3339(p).ok())
        .map(|p| p.with_timezone(&Utc) + Duration::milliseconds(1));
    match next {
        Some(next) if next > now => stamp(next),
        _ => stamp(now),
    }
}

/// How [`notify`] deduplicates (ARCHITECTURE § F018 "Write path").
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dedupe {
    /// Comments, replies: every event counts.
    None,
    /// Hearts, follows: skip when this actor already has an event in any notification of
    /// (recipient, kind, group), read or unread; a retracted one is restored instead (L1).
    Actor,
    /// F018 pins: at most one notification per (recipient, kind, group) while any row for it
    /// is stored; a withdrawn one is restored instead (retracted events of every actor).
    Group,
}

impl Dedupe {
    /// The `?8` bind of the write statements.
    fn code(self) -> i64 {
        match self {
            Dedupe::None => 0,
            Dedupe::Actor => 1,
            Dedupe::Group => 2,
        }
    }
}

/// One notification event to record.
#[derive(Debug, Clone)]
pub struct NewNotification {
    pub recipient_id: String,
    pub kind: Kind,
    pub group_key: String,
    pub game_id: Option<String>,
    /// `heart`: the hearted comment; `reply`: the thread root; `pinned`: the pinned comment;
    /// else `None`.
    pub comment_id: Option<String>,
    pub actor_id: String,
    /// `comment`/`reply`: the newly posted comment; else `None`.
    pub event_comment_id: Option<String>,
    /// F024 `screenshotPosted`: the posted screenshot; else `None`.
    pub event_screenshot_id: Option<String>,
    pub dedupe: Dedupe,
    /// F018: the top-level comment of the related thread, for thread mutes (`reply`: the root;
    /// `heart`: the hearted comment's parent, or itself when top-level; `pinned`: the comment;
    /// else `None`).
    pub thread_id: Option<String>,
    /// F021: the collection of an `addedToCollection` notification; else `None`.
    pub collection_id: Option<String>,
    /// F031: the post of a `postReply` / `postHeart` notification (F046: and of post or reply
    /// mentions; F040: and the reply's post of `postReplyHeart`); else `None`. F040: a post mute
    /// of this post suppresses the notification.
    pub post_id: Option<String>,
    /// F031 `postReply`: the new reply (F040 `postReplyHeart`: the hearted reply); else `None`.
    pub event_post_reply_id: Option<String>,
    pub now: DateTime<Utc>,
}

/// `MUTED(?1, ?5, ?9, ?11)`, parenthesised:
/// - F018: a game mute of `?5`, or a mute of thread `?9` (thread mutes also store their game).
///   `?5 IS NULL` (follow, post kinds) never matches; `?9 IS NULL` matches game mutes only.
/// - F040: or a post mute of `?11` (the notification's `post_id`) by the recipient, one
///   primary-key probe of `post_mutes`. `?11 IS NULL` (every kind without a post) never matches.
pub const MUTED: &str = "(EXISTS (SELECT 1 FROM notification_mutes m \
     WHERE m.user_id = ?1 AND m.game_id = ?5 AND (m.thread_id IS NULL OR m.thread_id = ?9)) \
     OR (?11 IS NOT NULL AND EXISTS (SELECT 1 FROM post_mutes pm \
       INDEXED BY sqlite_autoindex_post_mutes_1 WHERE pm.user_id = ?1 AND pm.post_id = ?11)))";

/// The restore statement of [`try_notify`] (binds `?1`–`?11` in [`NewNotification`] order:
/// recipient, kind, group, actor, game, comment, now, dedupe code, thread, collection, post;
/// `?6`, `?7` and `?10` are unused). `{col}` is the kind's fixed setting column.
pub fn restore_sql(kind: Kind) -> String {
    let col = kind.setting_column();
    format!(
        "UPDATE notification_events SET retracted_at = NULL \
         WHERE retracted_at IS NOT NULL AND (?8 = 2 OR actor_id = ?4) \
         AND notification_id IN \
         (SELECT id FROM notifications WHERE recipient_id = ?1 AND kind = ?2 \
          AND group_key = ?3) \
         AND NOT EXISTS (SELECT 1 FROM notification_settings s WHERE s.user_id = ?1 \
           AND s.{col} = 0) \
         AND NOT {MUTED}"
    )
}

/// The insert statement of [`try_notify`] (binds `?1`–`?11` as [`restore_sql`]). F062: a new
/// row gets its random public id ([`PUBLIC_ID_SQL`]); the upsert keeps the existing one.
pub fn insert_sql(kind: Kind) -> String {
    let col = kind.setting_column();
    format!(
        "INSERT INTO notifications (recipient_id, kind, group_key, game_id, comment_id, \
         collection_id, post_id, created_at, updated_at, public_id) \
         SELECT ?1, ?2, ?3, ?5, ?6, ?10, ?11, ?7, ?7, {PUBLIC_ID_SQL} \
         WHERE NOT EXISTS (SELECT 1 FROM notification_settings s WHERE s.user_id = ?1 \
           AND s.{col} = 0) \
         AND NOT {MUTED} \
         AND (?8 = 0 \
           OR (?8 = 1 AND NOT EXISTS (SELECT 1 FROM notifications d \
             JOIN notification_events e ON e.notification_id = d.id \
             WHERE d.recipient_id = ?1 AND d.kind = ?2 AND d.group_key = ?3 \
             AND e.actor_id = ?4)) \
           OR (?8 = 2 AND NOT EXISTS (SELECT 1 FROM notifications d \
             WHERE d.recipient_id = ?1 AND d.kind = ?2 AND d.group_key = ?3))) \
         ON CONFLICT (recipient_id, kind, group_key) WHERE read_at IS NULL \
         DO UPDATE SET updated_at = excluded.updated_at \
         RETURNING id"
    )
}

/// Record one event for one recipient (best effort; failures are logged). `conn` must not be
/// inside a transaction: the write runs in its own `BEGIN IMMEDIATE` transaction (M1).
///
/// F061: an event whose actor is its recipient is skipped, except for the platform kind
/// [`Kind::HomePicked`], which stores the recipient as its actor by design.
pub async fn notify(conn: &mut SqliteConnection, n: &NewNotification) {
    if n.recipient_id == n.actor_id && n.kind != Kind::HomePicked {
        return;
    }
    if let Err(e) = try_notify(conn, n).await {
        tracing::warn!(kind = n.kind.as_str(), error = %e, "failed to record notification");
    }
}

/// [`notify`] on a fresh pooled connection.
pub async fn notify_pool(pool: &SqlitePool, n: &NewNotification) {
    if n.recipient_id == n.actor_id && n.kind != Kind::HomePicked {
        return;
    }
    if let Some(mut conn) = crate::activity::acquire(pool).await {
        notify(&mut conn, n).await;
    }
}

/// M1: `BEGIN IMMEDIATE` takes the write lock up front (waiting under `busy_timeout`), so no
/// read snapshot can go stale before the first write; the dedupe check lives inside the
/// upsert itself.
///
/// F042: the first statement is the block check (`blocks::BLOCKED_EITHER_SQL`): while a block
/// exists in either direction between the recipient and the actor, nothing is written and no
/// retracted event is restored. It runs before the settings and mute checks, for every kind.
///
/// F040: the mute check ([`MUTED`]) also covers post mutes, through the notification's
/// `post_id` (`?11`, bound in both statements).
async fn try_notify(conn: &mut SqliteConnection, n: &NewNotification) -> sqlx::Result<()> {
    let kind = n.kind.as_str();
    let now = stamp(n.now);
    let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
    if crate::blocks::blocked_either(&mut tx, &n.recipient_id, &n.actor_id).await? {
        return tx.commit().await;
    }
    let dedupe = n.dedupe.code();
    if n.dedupe != Dedupe::None {
        // L1: the actor re-joins a group they were retracted from (actor dedupe), or a
        // withdrawn group comes back (group dedupe: every actor's events): restore and keep
        // `updated_at`, so the item neither moves nor counts as new activity. Review 5 L5,
        // F018 and F040: not when the recipient has turned the kind off or muted the game,
        // thread or post since (the insert below is suppressed too).
        let restored = sqlx::query(&restore_sql(n.kind))
            .bind(&n.recipient_id)
            .bind(kind)
            .bind(&n.group_key)
            .bind(&n.actor_id)
            .bind(&n.game_id)
            .bind(&n.comment_id)
            .bind(&now)
            .bind(dedupe)
            .bind(&n.thread_id)
            .bind(&n.collection_id)
            .bind(&n.post_id)
            .execute(&mut *tx)
            .await?
            .rows_affected();
        if restored > 0 {
            return tx.commit().await;
        }
    }
    let id: Option<i64> = sqlx::query_scalar(&insert_sql(n.kind))
        .bind(&n.recipient_id)
        .bind(kind)
        .bind(&n.group_key)
        .bind(&n.actor_id)
        .bind(&n.game_id)
        .bind(&n.comment_id)
        .bind(&now)
        .bind(dedupe)
        .bind(&n.thread_id)
        .bind(&n.collection_id)
        .bind(&n.post_id)
        .fetch_optional(&mut *tx)
        .await?;
    let Some(id) = id else {
        // Off in the recipient's settings, muted (F018), or already seen (dedupe).
        return tx.commit().await;
    };
    sqlx::query(
        "INSERT OR IGNORE INTO notification_events (notification_id, actor_id, comment_id, \
         screenshot_id, post_reply_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(id)
    .bind(&n.actor_id)
    .bind(&n.event_comment_id)
    .bind(&n.event_screenshot_id)
    .bind(&n.event_post_reply_id)
    .bind(&now)
    .execute(&mut *tx)
    .await?;
    tx.commit().await
}

/// Retract `actor_id`'s events from the recipient's **unread** notification of the group
/// (un-heart, unfollow). L1: the event is tombstoned (`retracted_at`), not deleted, so a
/// re-heart / re-follow restores it without re-notifying. Best effort.
pub async fn retract(
    conn: &mut SqliteConnection,
    recipient_id: &str,
    kind: Kind,
    group_key: &str,
    actor_id: &str,
) {
    let res = sqlx::query(
        "UPDATE notification_events SET retracted_at = ?5 \
         WHERE actor_id = ?4 AND retracted_at IS NULL AND notification_id IN \
         (SELECT id FROM notifications WHERE recipient_id = ?1 AND kind = ?2 \
          AND group_key = ?3 AND read_at IS NULL)",
    )
    .bind(recipient_id)
    .bind(kind.as_str())
    .bind(group_key)
    .bind(actor_id)
    .bind(stamp(Utc::now()))
    .execute(&mut *conn)
    .await;
    if let Err(e) = res {
        tracing::warn!(kind = kind.as_str(), error = %e, "failed to retract notification");
    }
}

/// [`retract`] on a fresh pooled connection.
pub async fn retract_pool(
    pool: &SqlitePool,
    recipient_id: &str,
    kind: Kind,
    group_key: &str,
    actor_id: &str,
) {
    if let Some(mut conn) = crate::activity::acquire(pool).await {
        retract(&mut conn, recipient_id, kind, group_key, actor_id).await;
    }
}

/// The [`withdraw_pool`] statement (`?1` recipient, `?2` kind, `?3` group, `?4` now); public
/// for the F053 plan test.
pub const WITHDRAW_SQL: &str = "UPDATE notification_events SET retracted_at = ?4 \
     WHERE retracted_at IS NULL AND notification_id IN \
     (SELECT id FROM notifications WHERE recipient_id = ?1 AND kind = ?2 \
      AND group_key = ?3 AND read_at IS NULL)";

/// F018: withdraw the recipient's **unread** notification of the group (a pin removed before
/// the author read it): every live event is tombstoned, so it is neither listed nor counted. A
/// read notification is never changed. Best effort, autocommit. F053: also a removed mention.
pub async fn withdraw_pool(pool: &SqlitePool, recipient_id: &str, kind: Kind, group_key: &str) {
    let res = sqlx::query(WITHDRAW_SQL)
        .bind(recipient_id)
        .bind(kind.as_str())
        .bind(group_key)
        .bind(stamp(Utc::now()))
        .execute(pool)
        .await;
    if let Err(e) = res {
        tracing::warn!(kind = kind.as_str(), error = %e, "failed to withdraw notification");
    }
}

// ---------------------------------------------------------------------------
// gamePublished fan-out (L2: background, resumable)
// ---------------------------------------------------------------------------

/// A chunk is retried this many times in a row before the fan-out is parked until the next
/// startup ([`resume_fan_outs`]) or the next un-park ([`FAN_OUT_UNPARK_EVERY`]).
pub const FAN_OUT_MAX_ATTEMPTS: i64 = 5;
const FAN_OUT_RETRY_DELAY: std::time::Duration = std::time::Duration::from_millis(50);

/// Queue the `gamePublished` fan-out of a first publish. Call inside the publishing
/// transaction (so the entry commits with `first_published_at`), then [`FanOut::kick`] after
/// the commit.
pub async fn queue_game_published(
    conn: &mut SqliteConnection,
    game_id: &str,
    owner_id: &str,
    now: &str,
) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO notification_fanouts (game_id, owner_id, created_at) VALUES (?, ?, ?) \
         ON CONFLICT (game_id) DO NOTHING",
    )
    .bind(game_id)
    .bind(owner_id)
    .bind(now)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

type Tasks = std::sync::Arc<std::sync::Mutex<Vec<tokio::task::JoinHandle<()>>>>;

/// Runs queued fan-outs off the request path, one worker at a time. Tests await
/// [`FanOut::idle`] instead of polling.
#[derive(Clone, Default)]
pub struct FanOut {
    tasks: Tasks,
    worker: std::sync::Arc<tokio::sync::Mutex<()>>,
}

impl FanOut {
    /// Spawn a worker that drains every pending fan-out (a no-op when none is queued).
    pub fn kick(&self, db: &SqlitePool) {
        let db = db.clone();
        let worker = self.worker.clone();
        let handle = tokio::spawn(async move {
            let _guard = worker.lock().await;
            drain_fan_outs(&db).await;
        });
        let mut tasks = self.tasks.lock().unwrap_or_else(|e| e.into_inner());
        tasks.retain(|t| !t.is_finished());
        tasks.push(handle);
    }

    /// Resolves once every worker spawned so far has finished.
    pub async fn idle(&self) {
        loop {
            let tasks = {
                let mut guard = self.tasks.lock().unwrap_or_else(|e| e.into_inner());
                std::mem::take(&mut *guard)
            };
            if tasks.is_empty() {
                return;
            }
            for t in tasks {
                let _ = t.await;
            }
        }
    }
}

/// Startup: un-park fan-outs that ran out of attempts and resume every pending one.
pub async fn resume_fan_outs(db: &SqlitePool, fan_out: &FanOut) {
    if let Err(e) = sqlx::query("UPDATE notification_fanouts SET attempts = 0 WHERE attempts > 0")
        .execute(db)
        .await
    {
        tracing::warn!(error = %e, "failed to reset notification fan-out attempts");
    }
    fan_out.kick(db);
}

/// Review 5 L9: a parked fan-out is retried at most this often (by the housekeeping loop,
/// [`crate::trending::Housekeeping`]), so a long-running server doesn't strand it until the
/// next restart.
pub const FAN_OUT_UNPARK_EVERY: std::time::Duration = std::time::Duration::from_secs(600);

/// Give parked fan-outs (out of attempts) a fresh set of attempts. Returns the rows un-parked.
pub async fn unpark_fan_outs(db: &SqlitePool) -> u64 {
    match sqlx::query("UPDATE notification_fanouts SET attempts = 0 WHERE attempts >= ?")
        .bind(FAN_OUT_MAX_ATTEMPTS)
        .execute(db)
        .await
    {
        Ok(r) => r.rows_affected(),
        Err(e) => {
            tracing::warn!(error = %e, "failed to un-park notification fan-outs");
            0
        }
    }
}

/// Process queued fan-outs chunk by chunk until none is left (or every remaining one is
/// parked). Returns the number of chunks committed.
pub async fn drain_fan_outs(db: &SqlitePool) -> u64 {
    let mut chunks = 0;
    loop {
        let next: Option<(String, i64)> = match sqlx::query_as(
            "SELECT game_id, attempts FROM notification_fanouts WHERE attempts < ? \
             ORDER BY created_at, game_id LIMIT 1",
        )
        .bind(FAN_OUT_MAX_ATTEMPTS)
        .fetch_optional(db)
        .await
        {
            Ok(v) => v,
            Err(e) => {
                tracing::warn!(error = %e, "failed to read pending notification fan-outs");
                return chunks;
            }
        };
        let Some((game_id, attempts)) = next else {
            return chunks;
        };
        match fan_out_chunk(db, &game_id, Utc::now()).await {
            Ok(()) => chunks += 1,
            Err(e) => {
                tracing::warn!(game_id, error = %e, "gamePublished fan-out chunk failed");
                let bumped = sqlx::query(
                    "UPDATE notification_fanouts SET attempts = attempts + 1 WHERE game_id = ?",
                )
                .bind(&game_id)
                .execute(db)
                .await;
                if bumped.is_err() {
                    // Progress can't be recorded either; leave the rest to the next kick.
                    return chunks;
                }
                if attempts + 1 < FAN_OUT_MAX_ATTEMPTS {
                    let factor = u32::try_from(attempts + 1).unwrap_or(1);
                    tokio::time::sleep(FAN_OUT_RETRY_DELAY * factor).await;
                }
            }
        }
    }
}

/// The `gamePublished` fan-out insert (`?1` JSON array of recipients, `?2` group, `?3` game,
/// `?4` now, `?5` the owner). F062: each new row gets its own public id; the upsert keeps it.
pub fn fan_out_insert_sql() -> String {
    format!(
        "INSERT INTO notifications (recipient_id, kind, group_key, game_id, comment_id, \
         created_at, updated_at, public_id) \
         SELECT r.value, 'gamePublished', ?2, ?3, NULL, ?4, ?4, {PUBLIC_ID_SQL} \
         FROM json_each(?1) r \
         WHERE r.value <> ?5 AND NOT EXISTS (SELECT 1 FROM notification_settings s \
           WHERE s.user_id = r.value AND s.new_games = 0) \
         AND NOT EXISTS (SELECT 1 FROM notification_mutes m \
           WHERE m.user_id = r.value AND m.game_id = ?3 AND m.thread_id IS NULL) \
         ON CONFLICT (recipient_id, kind, group_key) WHERE read_at IS NULL \
         DO UPDATE SET updated_at = excluded.updated_at"
    )
}

/// One chunk of at most [`FAN_OUT_CHUNK`] followers of one queued game, in one
/// `BEGIN IMMEDIATE` transaction that also advances (or removes) the cursor.
async fn fan_out_chunk(db: &SqlitePool, game_id: &str, now: DateTime<Utc>) -> sqlx::Result<()> {
    let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
    let row: Option<(String, String, String)> = sqlx::query_as(
        "SELECT owner_id, after_follower, created_at FROM notification_fanouts \
         WHERE game_id = ?",
    )
    .bind(game_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((owner_id, after, published_at)) = row else {
        // Finished meanwhile, or the game was deleted.
        return tx.commit().await;
    };
    let followers: Vec<String> = sqlx::query_scalar(
        "SELECT follower_id FROM follows WHERE followee_id = ?1 AND follower_id > ?2 \
         AND created_at <= ?3 ORDER BY follower_id LIMIT ?4",
    )
    .bind(&owner_id)
    .bind(&after)
    .bind(&published_at)
    .bind(FAN_OUT_CHUNK as i64)
    .fetch_all(&mut *tx)
    .await?;
    if !followers.is_empty() {
        let recipients = serde_json::to_string(&followers).unwrap_or_else(|_| "[]".into());
        let group = game_group(game_id);
        let now = stamp(now);
        // Exactly once per (recipient, game): the cursor commits with the chunk, so no dedupe.
        // F062: `randomblob` runs per row, so every recipient gets its own public id.
        sqlx::query(&fan_out_insert_sql())
            .bind(&recipients)
            .bind(&group)
            .bind(game_id)
            .bind(&now)
            .bind(&owner_id)
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "INSERT OR IGNORE INTO notification_events (notification_id, actor_id, comment_id, \
             created_at) \
             SELECT n.id, ?3, NULL, ?4 FROM notifications n \
             WHERE n.recipient_id IN (SELECT value FROM json_each(?1)) \
             AND n.kind = 'gamePublished' AND n.group_key = ?2 AND n.read_at IS NULL",
        )
        .bind(&recipients)
        .bind(&group)
        .bind(&owner_id)
        .bind(&now)
        .execute(&mut *tx)
        .await?;
    }
    if followers.len() < FAN_OUT_CHUNK {
        sqlx::query("DELETE FROM notification_fanouts WHERE game_id = ?")
            .bind(game_id)
            .execute(&mut *tx)
            .await?;
    } else if let Some(last) = followers.last() {
        sqlx::query(
            "UPDATE notification_fanouts SET after_follower = ?, attempts = 0 WHERE game_id = ?",
        )
        .bind(last)
        .bind(game_id)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await
}

// ---------------------------------------------------------------------------
// Retention (L3: lock-friendly)
// ---------------------------------------------------------------------------

/// A notification `n` with at least one live (not retracted) event, i.e. one that is listed.
const LIVE: &str = "EXISTS (SELECT 1 FROM notification_events e \
     WHERE e.notification_id = n.id AND e.retracted_at IS NULL)";

/// Ids per short delete statement.
pub const PRUNE_BATCH: usize = 500;

/// The per-recipient cap's excess read (`?1` recipient, `?2` = [`PER_RECIPIENT_CAP`]): the
/// recipient's visible rows past the first 200 of the list order (`updated_at DESC,
/// public_id DESC`, F062), with the `(updated_at, public_id)` of each.
pub fn prune_excess_sql() -> String {
    format!(
        "SELECT id, updated_at, public_id FROM notifications n WHERE recipient_id = ? AND {LIVE} \
         ORDER BY updated_at DESC, public_id DESC LIMIT -1 OFFSET ?"
    )
}

/// The per-recipient cap's candidates (`?1` = [`PER_RECIPIENT_CAP`]): recipients with more rows
/// than the cap, visible or not (one pass over an index, no per-row probe).
pub const PRUNE_CANDIDATES_SQL: &str =
    "SELECT recipient_id FROM notifications GROUP BY recipient_id HAVING COUNT(*) > ?1";

/// The per-recipient cap's delete condition: at or after the first excess row in the list
/// order (`?2` its `updated_at`, `?3` its public id).
pub const PRUNE_CAP_COND: &str = "updated_at < ?2 OR (updated_at = ?2 AND public_id <= ?3)";

/// Delete `ids` that still satisfy `cond` (which may use `?2` and `?3`) in one short
/// autocommit statement. `b3` is the cap boundary's public id (`None` for the other rules).
async fn delete_ids(
    pool: &SqlitePool,
    ids: &[i64],
    cond: &str,
    b2: &str,
    b3: Option<&str>,
) -> sqlx::Result<u64> {
    let json = serde_json::to_string(ids).unwrap_or_else(|_| "[]".into());
    Ok(sqlx::query(&format!(
        "DELETE FROM notifications WHERE id IN (SELECT value FROM json_each(?1)) AND ({cond})"
    ))
    .bind(json)
    .bind(b2)
    .bind(b3)
    .execute(pool)
    .await?
    .rows_affected())
}

/// Retention (API § F007): read > 30 days, any > 90 days, and beyond the newest 200 per
/// recipient. Notifications without events are removed by the `0014` trigger when their last
/// event goes. L3: candidate ids are read first (no write lock), then deleted in batches of
/// [`PRUNE_BATCH`] in short transactions that re-check the rule. Returns the rows deleted.
pub async fn prune(pool: &SqlitePool, now: DateTime<Utc>) -> sqlx::Result<u64> {
    let read_cutoff = stamp(now - Duration::days(READ_RETENTION_DAYS));
    let age_cutoff = stamp(now - Duration::days(MAX_AGE_DAYS));
    let mut total = 0;
    let rules: [(&str, &str, &str); 2] = [
        (
            "SELECT id FROM notifications WHERE read_at IS NOT NULL AND read_at < ?1 LIMIT ?2",
            "read_at IS NOT NULL AND read_at < ?2",
            &read_cutoff,
        ),
        (
            "SELECT id FROM notifications WHERE updated_at < ?1 LIMIT ?2",
            "updated_at < ?2",
            &age_cutoff,
        ),
    ];
    for (select, cond, cutoff) in rules {
        loop {
            let ids: Vec<i64> = sqlx::query_scalar(select)
                .bind(cutoff)
                .bind(PRUNE_BATCH as i64)
                .fetch_all(pool)
                .await?;
            if ids.is_empty() {
                break;
            }
            let n = delete_ids(pool, &ids, cond, cutoff, None).await?;
            total += n;
            if ids.len() < PRUNE_BATCH || n == 0 {
                break;
            }
            tokio::task::yield_now().await;
        }
    }

    // Per-recipient cap: only recipients above it, each read via
    // idx_notifications_recipient_updated. Review 5 L5: only visible rows (with a live event)
    // count and are ranked; tombstone-only rows (fully retracted toggles) are invisible, so
    // they never push real notifications out. They age out under the 90-day rule.
    // F062: ranked by the list order (`updated_at DESC, public_id DESC`), so the 200 a user keeps
    // are the 200 they see first.
    // F062 cost: the candidates are the recipients with more than the cap of rows of any kind
    // (an index-only count, [`PRUNE_CANDIDATES_SQL`]); visible rows are a subset, so every
    // recipient over the cap in visible rows is among them, and the excess read below (visible
    // rows only) is empty for the others. Before, a `LIVE` probe ran for every stored row.
    let over: Vec<String> = sqlx::query_scalar(PRUNE_CANDIDATES_SQL)
        .bind(PER_RECIPIENT_CAP)
        .fetch_all(pool)
        .await?;
    let excess_sql = prune_excess_sql();
    for recipient in over {
        // `public_id` is never NULL (the 0044 backstop trigger); if it were, the boundary would
        // only delete rows strictly older than its stamp.
        let excess: Vec<(i64, String, Option<String>)> = sqlx::query_as(&excess_sql)
            .bind(&recipient)
            .bind(PER_RECIPIENT_CAP)
            .fetch_all(pool)
            .await?;
        // Rows bumped above the first excess row since the read are kept.
        let Some((_, first_at, first_public)) = excess.first().cloned() else {
            continue;
        };
        let ids: Vec<i64> = excess.into_iter().map(|(id, _, _)| id).collect();
        for batch in ids.chunks(PRUNE_BATCH) {
            total += delete_ids(
                pool,
                batch,
                PRUNE_CAP_COND,
                &first_at,
                first_public.as_deref(),
            )
            .await?;
            tokio::task::yield_now().await;
        }
    }
    Ok(total)
}

// ---------------------------------------------------------------------------
// F018 mutes
// ---------------------------------------------------------------------------

/// Mutes per user: games, threads and (F040) posts together (API § F018, § F040).
pub const MUTES_PER_USER: i64 = 500;

/// F040: the 422 message of all three mute routes when the shared cap is reached.
pub const MUTE_CAP_MESSAGE: &str =
    "You can mute at most 500 games, threads and posts; unmute some in Settings";

/// Review 6 L3: the cap counts only mutes whose game the user can still see (the same rule as
/// [`list_mutes`]), so mutes on games that were unpublished later neither block new mutes nor
/// disagree with the listed `total`. Hidden mutes stay in place (they apply again if the game
/// is republished) and `DELETE` removes them regardless of visibility. Binds: `?1` = user id.
pub const VISIBLE_MUTE_COUNT: &str = "SELECT COUNT(*) FROM notification_mutes vm \
     JOIN games vg ON vg.id = vm.game_id \
     WHERE vm.user_id = ?1 AND (vg.published = 1 OR vg.owner_id = ?1)";

/// F040 `?1` user, `?2` post: `Post.notificationsMuted` and the "already muted" step.
pub const POST_MUTED_SQL: &str = "SELECT 1 FROM post_mutes INDEXED BY sqlite_autoindex_post_mutes_1 \
     WHERE user_id = ?1 AND post_id = ?2";

/// F040 `?1` user: the post half of the shared cap (posts are always visible, so every post
/// mute counts).
pub const POST_MUTE_COUNT_SQL: &str = "SELECT COUNT(*) FROM post_mutes \
     INDEXED BY sqlite_autoindex_post_mutes_1 WHERE user_id = ?1";

/// F040 `?1` user, `?2` post, `?3` now, `?4` = [`MUTES_PER_USER`]. 0 rows: the post still
/// exists → the cap (422), else it was deleted (404).
pub fn post_mute_insert_sql() -> String {
    format!(
        "INSERT INTO post_mutes (user_id, post_id, created_at) \
         SELECT ?1, ?2, ?3 \
         WHERE ({VISIBLE_MUTE_COUNT}) + ({POST_MUTE_COUNT_SQL}) < ?4 \
           AND EXISTS (SELECT 1 FROM posts INDEXED BY sqlite_autoindex_posts_1 WHERE id = ?2) \
         ON CONFLICT (user_id, post_id) DO NOTHING"
    )
}

/// F040 `?1` user, `?2` post, `?3` now: every unread notification of the user about the post.
/// `idx_notifications_post` is the F031 partial index (`post_id IS NOT NULL`).
pub const MUTE_POST_MARK_READ_SQL: &str = "UPDATE notifications INDEXED BY idx_notifications_post \
     SET read_at = ?3 WHERE post_id = ?2 AND recipient_id = ?1 AND read_at IS NULL";

/// F040 `?1` user, `?2` post.
pub const UNMUTE_POST_SQL: &str = "DELETE FROM post_mutes WHERE user_id = ?1 AND post_id = ?2";

/// F040 `?1` user, `?2` = [`MUTE_EXCERPT_CHARS`]: the caller's post mutes, newest first.
pub const POST_MUTES_LIST_SQL: &str = "SELECT pm.post_id, pm.created_at, \
     substr(p.body, 1, ?2) AS excerpt, \
     u.id AS a_id, u.username AS a_username, u.display_name AS a_display_name, \
     u.avatar_ext AS a_avatar_ext, u.avatar_version AS a_avatar_version \
     FROM post_mutes pm INDEXED BY idx_post_mutes_user_created \
     CROSS JOIN posts p INDEXED BY sqlite_autoindex_posts_1 ON p.id = pm.post_id \
     CROSS JOIN users u INDEXED BY sqlite_autoindex_users_1 ON u.id = p.author_id \
     WHERE pm.user_id = ?1 \
     ORDER BY pm.created_at DESC, pm.post_id DESC";

/// The F018 game insert (`?1` user, `?2` game, `?3` now, `?4` cap). F040: the guard counts
/// visible game and thread mutes plus post mutes.
pub fn game_mute_insert_sql() -> String {
    format!(
        "INSERT INTO notification_mutes (user_id, game_id, thread_id, created_at) \
         SELECT ?1, ?2, NULL, ?3 \
         WHERE ({VISIBLE_MUTE_COUNT}) + ({POST_MUTE_COUNT_SQL}) < ?4 \
         AND EXISTS (SELECT 1 FROM games WHERE id = ?2)"
    )
}

/// The F018 thread insert (`?1` user, `?2` comment, `?3` now, `?4` cap), with the F040 guard.
pub fn thread_mute_insert_sql() -> String {
    format!(
        "INSERT INTO notification_mutes (user_id, game_id, thread_id, created_at) \
         SELECT ?1, c.game_id, c.id, ?3 FROM comments c \
         WHERE c.id = ?2 AND c.parent_id IS NULL \
         AND ({VISIBLE_MUTE_COUNT}) + ({POST_MUTE_COUNT_SQL}) < ?4 \
         RETURNING game_id"
    )
}

/// The result of a mute write.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MuteResult {
    /// Muted now or already (matching unread notifications were marked read).
    Muted,
    /// The caller already has [`MUTES_PER_USER`] mutes (422).
    CapReached,
    /// The target was deleted since the route's lookup (404).
    Gone,
}

/// `PUT …/mutes/games/{gameId}` after the route's visibility check: one `BEGIN IMMEDIATE`
/// transaction (already muted? → insert under the cap → mark read).
pub async fn mute_game(
    db: &SqlitePool,
    user_id: &str,
    game_id: &str,
    now: DateTime<Utc>,
) -> sqlx::Result<MuteResult> {
    let now = stamp(now);
    let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
    let muted: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM notification_mutes WHERE user_id = ?1 AND game_id = ?2 \
         AND thread_id IS NULL",
    )
    .bind(user_id)
    .bind(game_id)
    .fetch_optional(&mut *tx)
    .await?;
    if muted.is_none() {
        // The `EXISTS` guard turns a game deleted since the lookup into a 404 instead of a
        // foreign key error.
        let inserted = sqlx::query(&game_mute_insert_sql())
            .bind(user_id)
            .bind(game_id)
            .bind(&now)
            .bind(MUTES_PER_USER)
            .execute(&mut *tx)
            .await?
            .rows_affected();
        if inserted == 0 {
            let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM games WHERE id = ?")
                .bind(game_id)
                .fetch_optional(&mut *tx)
                .await?;
            return Ok(if exists.is_some() {
                MuteResult::CapReached
            } else {
                MuteResult::Gone
            });
        }
    }
    sqlx::query(
        "UPDATE notifications SET read_at = ?3 \
         WHERE recipient_id = ?1 AND read_at IS NULL AND game_id = ?2",
    )
    .bind(user_id)
    .bind(game_id)
    .bind(&now)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(MuteResult::Muted)
}

/// [`mute_thread`]'s mark-read (`?1` user, `?2` thread root, `?3` now, `?4` the thread's game):
/// the recipient's unread notifications in the thread's scope. F046: `mention` notifications of
/// comments store the thread root in `comment_id`, like `reply` and `pinned`.
pub const MUTE_THREAD_MARK_READ_SQL: &str = "UPDATE notifications SET read_at = ?3 \
     WHERE recipient_id = ?1 AND read_at IS NULL AND game_id = ?4 \
     AND ((kind IN ('reply', 'pinned', 'mention') AND comment_id = ?2) \
       OR (kind = 'heart' AND comment_id IN \
         (SELECT ?2 UNION ALL SELECT id FROM comments WHERE parent_id = ?2)))";

/// `PUT …/mutes/threads/{commentId}` after the route's lookup, visibility and top-level
/// checks: one `BEGIN IMMEDIATE` transaction (already muted? → insert under the cap → mark the
/// thread's scope read).
pub async fn mute_thread(
    db: &SqlitePool,
    user_id: &str,
    comment_id: &str,
    now: DateTime<Utc>,
) -> sqlx::Result<MuteResult> {
    let now = stamp(now);
    let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
    let mut game_id: Option<String> = sqlx::query_scalar(
        "SELECT game_id FROM notification_mutes WHERE user_id = ?1 AND thread_id = ?2",
    )
    .bind(user_id)
    .bind(comment_id)
    .fetch_optional(&mut *tx)
    .await?;
    if game_id.is_none() {
        game_id = sqlx::query_scalar(&thread_mute_insert_sql())
            .bind(user_id)
            .bind(comment_id)
            .bind(&now)
            .bind(MUTES_PER_USER)
            .fetch_optional(&mut *tx)
            .await?;
    }
    let Some(game_id) = game_id else {
        let exists: Option<i64> =
            sqlx::query_scalar("SELECT 1 FROM comments WHERE id = ? AND parent_id IS NULL")
                .bind(comment_id)
                .fetch_optional(&mut *tx)
                .await?;
        return Ok(if exists.is_some() {
            MuteResult::CapReached
        } else {
            MuteResult::Gone
        });
    };
    sqlx::query(MUTE_THREAD_MARK_READ_SQL)
        .bind(user_id)
        .bind(comment_id)
        .bind(&now)
        .bind(&game_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(MuteResult::Muted)
}

/// Remove the caller's game mute (a no-op when there is none).
pub async fn unmute_game(db: &SqlitePool, user_id: &str, game_id: &str) -> sqlx::Result<()> {
    sqlx::query(
        "DELETE FROM notification_mutes WHERE user_id = ?1 AND game_id = ?2 \
         AND thread_id IS NULL",
    )
    .bind(user_id)
    .bind(game_id)
    .execute(db)
    .await?;
    Ok(())
}

/// Remove the caller's thread mute (a no-op when there is none).
pub async fn unmute_thread(db: &SqlitePool, user_id: &str, comment_id: &str) -> sqlx::Result<()> {
    sqlx::query("DELETE FROM notification_mutes WHERE user_id = ?1 AND thread_id = ?2")
        .bind(user_id)
        .bind(comment_id)
        .execute(db)
        .await?;
    Ok(())
}

/// F040 `PUT …/mutes/posts/{postId}` after the route's lookup: one `BEGIN IMMEDIATE`
/// transaction ([`POST_MUTED_SQL`] → not muted: [`post_mute_insert_sql`] under the shared cap,
/// 0 rows → the cap or a deleted post → [`MUTE_POST_MARK_READ_SQL`]).
pub async fn mute_post(
    db: &SqlitePool,
    user_id: &str,
    post_id: &str,
    now: DateTime<Utc>,
) -> sqlx::Result<MuteResult> {
    let now = stamp(now);
    let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
    let muted: Option<i64> = sqlx::query_scalar(POST_MUTED_SQL)
        .bind(user_id)
        .bind(post_id)
        .fetch_optional(&mut *tx)
        .await?;
    if muted.is_none() {
        let inserted = sqlx::query(&post_mute_insert_sql())
            .bind(user_id)
            .bind(post_id)
            .bind(&now)
            .bind(MUTES_PER_USER)
            .execute(&mut *tx)
            .await?
            .rows_affected();
        if inserted == 0 {
            let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM posts WHERE id = ?")
                .bind(post_id)
                .fetch_optional(&mut *tx)
                .await?;
            return Ok(if exists.is_some() {
                MuteResult::CapReached
            } else {
                MuteResult::Gone
            });
        }
    }
    sqlx::query(MUTE_POST_MARK_READ_SQL)
        .bind(user_id)
        .bind(post_id)
        .bind(&now)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(MuteResult::Muted)
}

/// F040: remove the caller's post mute (a no-op when there is none).
pub async fn unmute_post(db: &SqlitePool, user_id: &str, post_id: &str) -> sqlx::Result<()> {
    sqlx::query(UNMUTE_POST_SQL)
        .bind(user_id)
        .bind(post_id)
        .execute(db)
        .await?;
    Ok(())
}

/// F040 `MutedPost`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MutedPost {
    pub id: String,
    pub author: UserRef,
}

/// `NotificationMute` (API § F018, § F040).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationMute {
    pub target: &'static str,
    /// Game and thread rows: the game; post rows: `null`.
    pub game: Option<NotificationGame>,
    pub thread_id: Option<String>,
    /// F040: post rows only; `null` for game and thread rows.
    pub post: Option<MutedPost>,
    pub excerpt: Option<String>,
    pub path: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationMuteList {
    pub items: Vec<NotificationMute>,
    pub total: i64,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MuteState {
    pub muted: bool,
    pub unread: i64,
}

/// Mute excerpt length in Unicode scalar values.
pub const MUTE_EXCERPT_CHARS: i64 = 80;

/// The caller's mutes: game and thread mutes whose game is visible to them, and (F040) every
/// post mute, newest first. Each source is read in its own order and merged by `createdAt`
/// desc; on a tie, game and thread rows come first.
pub async fn list_mutes(db: &SqlitePool, user_id: &str) -> sqlx::Result<Vec<NotificationMute>> {
    let games = list_game_mutes(db, user_id).await?;
    let posts = list_post_mutes(db, user_id).await?;
    Ok(merge_mutes(games, posts))
}

/// Merge two lists that are each sorted newest first: `createdAt` desc, ties from `first`
/// before `second`, each list's own order kept.
pub fn merge_mutes(
    first: Vec<NotificationMute>,
    second: Vec<NotificationMute>,
) -> Vec<NotificationMute> {
    let mut out = Vec::with_capacity(first.len() + second.len());
    let mut a = first.into_iter().peekable();
    let mut b = second.into_iter().peekable();
    loop {
        let take_first = match (a.peek(), b.peek()) {
            (Some(x), Some(y)) => x.created_at >= y.created_at,
            (Some(_), None) => true,
            (None, Some(_)) => false,
            (None, None) => break,
        };
        let next = if take_first { a.next() } else { b.next() };
        out.extend(next);
    }
    out
}

/// F040: the caller's post mutes ([`POST_MUTES_LIST_SQL`]).
async fn list_post_mutes(db: &SqlitePool, user_id: &str) -> sqlx::Result<Vec<NotificationMute>> {
    let rows = sqlx::query(POST_MUTES_LIST_SQL)
        .bind(user_id)
        .bind(MUTE_EXCERPT_CHARS)
        .fetch_all(db)
        .await?;
    let mut out = Vec::with_capacity(rows.len());
    for r in &rows {
        let post_id: String = r.try_get("post_id")?;
        let excerpt: Option<String> = r.try_get("excerpt")?;
        out.push(NotificationMute {
            target: "post",
            game: None,
            thread_id: None,
            path: format!("/p/{post_id}"),
            post: Some(MutedPost {
                author: user_ref_from_row(r, "a_")?,
                id: post_id,
            }),
            excerpt: excerpt.filter(|e| !e.is_empty()),
            created_at: r.try_get("created_at")?,
        });
    }
    Ok(out)
}

/// F018: the caller's game and thread mutes whose game is visible to them, newest first.
async fn list_game_mutes(db: &SqlitePool, user_id: &str) -> sqlx::Result<Vec<NotificationMute>> {
    type Row = (
        String,
        Option<String>,
        String,
        String,
        Option<String>,
        i64,
        Option<String>,
    );
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT m.game_id, m.thread_id, m.created_at, g.title, g.thumbnail_ext, \
           g.thumbnail_version, substr(c.body, 1, ?2) AS excerpt \
         FROM notification_mutes m \
         JOIN games g ON g.id = m.game_id \
         LEFT JOIN comments c ON c.id = m.thread_id \
         WHERE m.user_id = ?1 AND (g.published = 1 OR g.owner_id = ?1) \
         ORDER BY m.created_at DESC, m.id DESC",
    )
    .bind(user_id)
    .bind(MUTE_EXCERPT_CHARS)
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .map(
            |(game_id, thread_id, created_at, title, thumb_ext, thumb_version, excerpt)| {
                let path = match &thread_id {
                    Some(t) => format!("/games/{game_id}?comment={t}"),
                    None => format!("/games/{game_id}"),
                };
                NotificationMute {
                    target: if thread_id.is_some() {
                        "thread"
                    } else {
                        "game"
                    },
                    game: Some(NotificationGame {
                        thumbnail_url: thumbnail_url(&game_id, thumb_ext.as_deref(), thumb_version),
                        id: game_id,
                        title,
                    }),
                    excerpt: thread_id.as_ref().and(excerpt),
                    thread_id,
                    post: None,
                    path,
                    created_at,
                }
            },
        )
        .collect())
}

// ---------------------------------------------------------------------------
// Read path
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationGame {
    pub id: String,
    pub title: String,
    pub thumbnail_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Notification {
    /// F062: the opaque public id (`notifications.public_id`, 24 lowercase hex characters),
    /// stable for the notification's life. Not the rowid.
    pub id: String,
    pub kind: &'static str,
    pub actors: Vec<UserRef>,
    pub actor_count: i64,
    pub event_count: i64,
    pub game: Option<NotificationGame>,
    pub comment_id: Option<String>,
    /// F018: `reply`: the thread root; `heart`: the hearted comment's top-level comment;
    /// `pinned`: the pinned comment; else `None`.
    pub thread_id: Option<String>,
    pub excerpt: Option<String>,
    pub owns_thread: bool,
    pub creator_heart: bool,
    pub read: bool,
    pub created_at: String,
    pub updated_at: String,
    pub path: String,
    /// F021: `addedToCollection` only; `null` for every other kind.
    pub collection: Option<NotificationCollection>,
    /// F024: `screenshotPosted` only; `null` for every other kind.
    pub screenshot: Option<NotificationScreenshot>,
    /// F031: postReply/postHeart only (F046: and post/postReply mentions); null otherwise.
    pub post_id: Option<String>,
    /// F046: `mention` only (`"post"`, `"postReply"` or `"comment"`); null for other kinds.
    pub mention_in: Option<&'static str>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationPage {
    pub items: Vec<Notification>,
    pub next_cursor: Option<String>,
    pub unread: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnreadCount {
    pub unread: i64,
    pub latest_at: Option<String>,
    pub poll_after_secs: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationSettings {
    pub comments: bool,
    pub replies: bool,
    pub hearts: bool,
    pub follows: bool,
    pub new_games: bool,
    /// F018: the `pinned` kind.
    pub pins: bool,
    /// F021: the `addedToCollection` kind.
    pub collections: bool,
    /// F024: the `screenshotPosted` kind.
    pub screenshots: bool,
    /// F031: the `postReply` kind.
    pub post_replies: bool,
    /// F031: the `postHeart` kind.
    pub post_hearts: bool,
    /// F046: the `mention` kind.
    pub mentions: bool,
    /// F061: the `homePicked` kind.
    pub home_picks: bool,
}

impl Default for NotificationSettings {
    fn default() -> Self {
        Self {
            comments: true,
            replies: true,
            hearts: true,
            follows: true,
            new_games: true,
            pins: true,
            collections: true,
            screenshots: true,
            post_replies: true,
            post_hearts: true,
            mentions: true,
            home_picks: true,
        }
    }
}

/// F062: the length of a public notification id ([`is_public_id`]).
pub const PUBLIC_ID_LEN: usize = 24;

/// F062: the SQL expression of a new public id (96 random bits as 24 lowercase hex characters),
/// evaluated per inserted row. The 0044 backstop trigger uses the same expression.
pub const PUBLIC_ID_SQL: &str = "lower(hex(randomblob(12)))";

/// F062: whether `s` has the form of a public id (`Notification.id`): exactly
/// [`PUBLIC_ID_LEN`] bytes of `[0-9a-f]`.
pub fn is_public_id(s: &str) -> bool {
    s.len() == PUBLIC_ID_LEN && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// F062 legacy form (the pre-F062 `Notification.id`, the rowid): a canonical positive decimal
/// `i64` (1–19 ASCII digits, no sign, no leading zero, at most `i64::MAX`).
pub fn parse_legacy_id(s: &str) -> Option<i64> {
    if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse::<i64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == s)
}

/// A notification id from a client: the F062 public id, or (during the transition, API § F062)
/// the legacy decimal rowid. Either form only ever matches the caller's own rows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NotificationRef {
    Public(String),
    Legacy(i64),
}

/// `Some` for a public id ([`is_public_id`]) or a legacy one ([`parse_legacy_id`]); else `None`.
pub fn parse_notification_ref(s: &str) -> Option<NotificationRef> {
    if is_public_id(s) {
        Some(NotificationRef::Public(s.to_string()))
    } else {
        parse_legacy_id(s).map(NotificationRef::Legacy)
    }
}

/// A position in the recipient's `updatedAt desc, id desc` order: the per-user keyset of the
/// page's last row. Both parts are that row's own `updatedAt` and `Notification.id` (F062: the
/// public id), which the caller already received, so a cursor holds nothing about anyone else's
/// notifications.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cursor {
    pub updated_at: String,
    /// Always [`NotificationRef::Public`] in cursors this server issues; a legacy key (a cursor
    /// from a pre-F062 server) continues strictly before its stamp ([`Cursor::bounds`]).
    pub key: NotificationRef,
}

impl Cursor {
    /// Opaque form: the shared keyset encoding ([`crate::cursor::encode`]) of
    /// `(updatedAt, Notification.id)`.
    pub fn encode(&self) -> String {
        match &self.key {
            NotificationRef::Public(id) => crate::cursor::encode(&self.updated_at, id),
            NotificationRef::Legacy(id) => crate::cursor::encode(&self.updated_at, &id.to_string()),
        }
    }

    /// `None` unless `s` is a shared keyset cursor ([`crate::cursor::decode`]: a canonical stored
    /// stamp) whose key is a public id or a legacy decimal id ([`parse_notification_ref`]).
    pub fn decode(s: &str) -> Option<Cursor> {
        let (updated_at, key) = crate::cursor::decode(s)?;
        let key = parse_notification_ref(&key)?;
        Some(Cursor { updated_at, key })
    }

    /// The `(?3, ?4)` binds of [`notifications_page_sql`]. A legacy key binds `""` as the public
    /// id half, so the page continues strictly before the cursor's stamp (API § F062).
    pub fn bounds(&self) -> (&str, &str) {
        match &self.key {
            NotificationRef::Public(id) => (self.updated_at.as_str(), id.as_str()),
            NotificationRef::Legacy(_) => (self.updated_at.as_str(), ""),
        }
    }
}

/// The first page's keyset bound: after every stored `updated_at` (they start with a digit) and
/// every public id (lowercase hex sorts before `~`).
pub const FIRST_PAGE: (&str, &str) = ("~", "~");

/// One list page (`?1` recipient, `?2` 1 = unread only, `?3`/`?4` the cursor's
/// `(updated_at, public_id)` ([`Cursor::bounds`]) or [`FIRST_PAGE`], `?5` limit + 1): a seek into
/// the recipient's range of `idx_notifications_recipient_updated` strictly after the cursor,
/// newest first, so a deep page reads only its own rows (plus rows the visibility filter skips).
/// `n.id` (the rowid) still keys the per-page batch queries; `n.public_id` is `Notification.id`.
pub fn notifications_page_sql() -> String {
    format!(
        "SELECT n.id, n.public_id, n.kind, n.game_id, n.comment_id, n.read_at, n.created_at, \
           n.updated_at, g.title, g.owner_id, g.thumbnail_ext, g.thumbnail_version, \
           EXISTS (SELECT 1 FROM notification_events e WHERE e.notification_id = n.id \
             AND e.actor_id = g.owner_id AND e.retracted_at IS NULL) AS creator_heart, \
           n.collection_id, col.title AS col_title, n.post_id, n.group_key \
         FROM notifications n INDEXED BY idx_notifications_recipient_updated \
         LEFT JOIN games g ON g.id = n.game_id \
         LEFT JOIN collections col ON col.id = n.collection_id \
         WHERE n.recipient_id = ?1 AND (n.updated_at, n.public_id) < (?3, ?4) AND {VISIBLE} \
           AND (?2 = 0 OR n.read_at IS NULL) \
         ORDER BY n.updated_at DESC, n.public_id DESC LIMIT ?5"
    )
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// Base64url without padding (the opaque cursor encoding; also F055 saved posts).
pub fn b64url_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [
            chunk[0],
            chunk.get(1).copied().unwrap_or(0),
            chunk.get(2).copied().unwrap_or(0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        let chars = chunk.len() + 1;
        for i in 0..chars {
            out.push(B64[((n >> (18 - 6 * i)) & 63) as usize] as char);
        }
    }
    out
}

/// The inverse of [`b64url_encode`]; `None` when malformed, empty or over 256 characters.
pub fn b64url_decode(s: &str) -> Option<Vec<u8>> {
    if s.is_empty() || s.len() % 4 == 1 || s.len() > 256 {
        return None;
    }
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    for chunk in s.as_bytes().chunks(4) {
        let mut n: u32 = 0;
        for (i, c) in chunk.iter().enumerate() {
            let v = B64.iter().position(|x| x == c)? as u32;
            n |= v << (18 - 6 * i);
        }
        let bytes = chunk.len() - 1;
        for i in 0..bytes {
            out.push((n >> (16 - 8 * i)) as u8);
        }
    }
    Some(out)
}

/// Shared visibility filter (binds `?1` = recipient). F021: a notification with a collection
/// is visible only while that collection exists and is public.
const VISIBLE: &str = "(n.game_id IS NULL OR g.published = 1 OR g.owner_id = ?1) \
     AND EXISTS (SELECT 1 FROM notification_events e WHERE e.notification_id = n.id \
       AND e.retracted_at IS NULL) \
     AND (n.collection_id IS NULL OR EXISTS (SELECT 1 FROM collections vc \
       WHERE vc.id = n.collection_id AND vc.visibility = 'public'))";

/// `(unread, latestAt)`: visible unread notifications (capped at [`UNREAD_CAP`]).
pub async fn unread_count(db: &SqlitePool, recipient: &str) -> sqlx::Result<(i64, Option<String>)> {
    sqlx::query_as(&format!(
        "SELECT COUNT(*), MAX(updated_at) FROM ( \
           SELECT n.updated_at FROM notifications n LEFT JOIN games g ON g.id = n.game_id \
           WHERE n.recipient_id = ?1 AND n.read_at IS NULL AND {VISIBLE} \
           ORDER BY n.updated_at DESC LIMIT ?2)"
    ))
    .bind(recipient)
    .bind(UNREAD_CAP)
    .fetch_one(db)
    .await
}

/// `POST /api/notifications/read` without `ids` (`?1` recipient, `?2` now, `?3` upTo).
pub const MARK_READ_ALL_SQL: &str = "UPDATE notifications SET read_at = ?2 \
     WHERE recipient_id = ?1 AND read_at IS NULL AND updated_at <= ?3";

/// F062: mark-read by public ids (`?1` recipient, `?2` now, `?3` upTo, `?4` JSON array of public
/// ids): one unique-index probe per id, then the caller filter.
pub const MARK_READ_PUBLIC_SQL: &str = "UPDATE notifications \
     INDEXED BY idx_notifications_public_id SET read_at = ?2 \
     WHERE public_id IN (SELECT value FROM json_each(?4)) \
       AND recipient_id = ?1 AND read_at IS NULL AND updated_at <= ?3";

/// F062 legacy form: mark-read by pre-F062 ids, the rowids (`?1` recipient, `?2` now, `?3` upTo,
/// `?4` JSON array of integers). Removed with the legacy forms (API § F062). `NOT INDEXED` pins
/// the plan to one rowid probe per id (with statistics, a recipient with few rows would
/// otherwise get a range scan of `idx_notifications_recipient_updated`).
pub const MARK_READ_LEGACY_SQL: &str = "UPDATE notifications NOT INDEXED SET read_at = ?2 \
     WHERE id IN (SELECT value FROM json_each(?4)) \
       AND recipient_id = ?1 AND read_at IS NULL AND updated_at <= ?3";

/// Mark the recipient's unread rows with `updated_at <= up_to` (and in `ids`, when given) as
/// read. `up_to` must already be in the stored format. F062: `ids` may mix public and legacy
/// ids; each form runs its own statement (in one transaction when both run), and both only
/// ever match the recipient's rows. Returns the number of rows changed.
pub async fn mark_read(
    db: &SqlitePool,
    recipient: &str,
    ids: Option<&[NotificationRef]>,
    up_to: &str,
    now: DateTime<Utc>,
) -> sqlx::Result<u64> {
    let now = stamp(now);
    let Some(ids) = ids else {
        return Ok(sqlx::query(MARK_READ_ALL_SQL)
            .bind(recipient)
            .bind(&now)
            .bind(up_to)
            .execute(db)
            .await?
            .rows_affected());
    };
    let mut public: Vec<&str> = Vec::new();
    let mut legacy: Vec<i64> = Vec::new();
    for id in ids {
        match id {
            NotificationRef::Public(p) => public.push(p),
            NotificationRef::Legacy(l) => legacy.push(*l),
        }
    }
    let mut statements: Vec<(&str, String)> = Vec::with_capacity(2);
    if !public.is_empty() {
        let json = serde_json::to_string(&public).unwrap_or_else(|_| "[]".into());
        statements.push((MARK_READ_PUBLIC_SQL, json));
    }
    if !legacy.is_empty() {
        let json = serde_json::to_string(&legacy).unwrap_or_else(|_| "[]".into());
        statements.push((MARK_READ_LEGACY_SQL, json));
    }
    let mut changed = 0;
    match statements.as_slice() {
        [] => {}
        [(sql, json)] => {
            let mut conn = db.acquire().await?;
            changed = mark_read_ids(&mut conn, sql, recipient, &now, up_to, json).await?;
        }
        _ => {
            let mut tx = db.begin().await?;
            for (sql, json) in &statements {
                changed += mark_read_ids(&mut tx, sql, recipient, &now, up_to, json).await?;
            }
            tx.commit().await?;
        }
    }
    Ok(changed)
}

/// One of [`MARK_READ_PUBLIC_SQL`] / [`MARK_READ_LEGACY_SQL`] with its binds.
async fn mark_read_ids(
    conn: &mut SqliteConnection,
    sql: &str,
    recipient: &str,
    now: &str,
    up_to: &str,
    ids_json: &str,
) -> sqlx::Result<u64> {
    Ok(sqlx::query(sql)
        .bind(recipient)
        .bind(now)
        .bind(up_to)
        .bind(ids_json)
        .execute(&mut *conn)
        .await?
        .rows_affected())
}

pub async fn load_settings(db: &SqlitePool, user_id: &str) -> sqlx::Result<NotificationSettings> {
    let row = sqlx::query(
        "SELECT comments, replies, hearts, follows, new_games, pins, collections, screenshots, \
         post_replies, post_hearts, mentions, home_picks FROM notification_settings \
         WHERE user_id = ?",
    )
    .bind(user_id)
    .fetch_optional(db)
    .await?;
    Ok(match row {
        None => NotificationSettings::default(),
        Some(r) => NotificationSettings {
            comments: r.try_get("comments")?,
            replies: r.try_get("replies")?,
            hearts: r.try_get("hearts")?,
            follows: r.try_get("follows")?,
            new_games: r.try_get("new_games")?,
            pins: r.try_get("pins")?,
            collections: r.try_get("collections")?,
            screenshots: r.try_get("screenshots")?,
            post_replies: r.try_get("post_replies")?,
            post_hearts: r.try_get("post_hearts")?,
            mentions: r.try_get("mentions")?,
            home_picks: r.try_get("home_picks")?,
        },
    })
}

/// A partial settings update (`None` = unchanged).
#[derive(Debug, Clone, Copy, Default)]
pub struct SettingsPatch {
    pub comments: Option<bool>,
    pub replies: Option<bool>,
    pub hearts: Option<bool>,
    pub follows: Option<bool>,
    pub new_games: Option<bool>,
    pub pins: Option<bool>,
    /// F021
    pub collections: Option<bool>,
    /// F024
    pub screenshots: Option<bool>,
    /// F031
    pub post_replies: Option<bool>,
    /// F031
    pub post_hearts: Option<bool>,
    /// F046
    pub mentions: Option<bool>,
    /// F061
    pub home_picks: Option<bool>,
}

impl SettingsPatch {
    pub fn is_empty(&self) -> bool {
        self.comments.is_none()
            && self.replies.is_none()
            && self.hearts.is_none()
            && self.follows.is_none()
            && self.new_games.is_none()
            && self.pins.is_none()
            && self.collections.is_none()
            && self.screenshots.is_none()
            && self.post_replies.is_none()
            && self.post_hearts.is_none()
            && self.mentions.is_none()
            && self.home_picks.is_none()
    }
}

/// Apply a partial update atomically (one upsert; absent fields keep their value).
pub async fn update_settings(
    db: &SqlitePool,
    user_id: &str,
    patch: SettingsPatch,
    now: DateTime<Utc>,
) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO notification_settings \
           (user_id, comments, replies, hearts, follows, new_games, pins, collections, \
            screenshots, post_replies, post_hearts, mentions, home_picks, updated_at) \
         VALUES (?1, COALESCE(?2, 1), COALESCE(?3, 1), COALESCE(?4, 1), COALESCE(?5, 1), \
           COALESCE(?6, 1), COALESCE(?8, 1), COALESCE(?9, 1), COALESCE(?10, 1), \
           COALESCE(?11, 1), COALESCE(?12, 1), COALESCE(?13, 1), COALESCE(?14, 1), ?7) \
         ON CONFLICT (user_id) DO UPDATE SET \
           comments = COALESCE(?2, comments), replies = COALESCE(?3, replies), \
           hearts = COALESCE(?4, hearts), follows = COALESCE(?5, follows), \
           new_games = COALESCE(?6, new_games), pins = COALESCE(?8, pins), \
           collections = COALESCE(?9, collections), \
           screenshots = COALESCE(?10, screenshots), \
           post_replies = COALESCE(?11, post_replies), \
           post_hearts = COALESCE(?12, post_hearts), \
           mentions = COALESCE(?13, mentions), \
           home_picks = COALESCE(?14, home_picks), updated_at = ?7",
    )
    .bind(user_id)
    .bind(patch.comments)
    .bind(patch.replies)
    .bind(patch.hearts)
    .bind(patch.follows)
    .bind(patch.new_games)
    .bind(stamp(now))
    .bind(patch.pins)
    .bind(patch.collections)
    .bind(patch.screenshots)
    .bind(patch.post_replies)
    .bind(patch.post_hearts)
    .bind(patch.mentions)
    .bind(patch.home_picks)
    .execute(db)
    .await?;
    Ok(())
}

/// One list page for the recipient. `limit` must already be clamped (1–50).
pub async fn list_page(
    db: &SqlitePool,
    recipient: &str,
    unread_only: bool,
    cursor: Option<&Cursor>,
    limit: i64,
) -> sqlx::Result<(Vec<Notification>, Option<String>)> {
    let (after_at, after_id) = cursor.map_or(FIRST_PAGE, Cursor::bounds);
    let rows = sqlx::query(&notifications_page_sql())
        .bind(recipient)
        .bind(i64::from(unread_only))
        .bind(after_at)
        .bind(after_id)
        .bind(limit + 1)
        .fetch_all(db)
        .await?;

    struct Base {
        /// The rowid: keys the batch queries below (never sent to clients).
        id: i64,
        /// F062: `Notification.id` and the cursor's key.
        public_id: String,
        kind: Kind,
        game_id: Option<String>,
        comment_id: Option<String>,
        read: bool,
        created_at: String,
        updated_at: String,
        title: Option<String>,
        thumb_ext: Option<String>,
        thumb_version: Option<i64>,
        creator_heart: bool,
        collection_id: Option<String>,
        collection_title: Option<String>,
        post_id: Option<String>,
        /// F046: `mention` only, from the group key.
        mention_in: Option<&'static str>,
    }
    let mut bases = Vec::with_capacity(rows.len());
    for r in &rows {
        let kind: String = r.try_get("kind")?;
        // Since F018 the column has no CHECK: `Kind` (the only writer's source of kinds) is the
        // guard, and unknown stored kinds are skipped here.
        let Some(kind) = Kind::parse(&kind) else {
            continue;
        };
        bases.push(Base {
            id: r.try_get("id")?,
            public_id: r.try_get("public_id")?,
            kind,
            game_id: r.try_get("game_id")?,
            comment_id: r.try_get("comment_id")?,
            read: r.try_get::<Option<String>, _>("read_at")?.is_some(),
            created_at: r.try_get("created_at")?,
            updated_at: r.try_get("updated_at")?,
            title: r.try_get("title")?,
            thumb_ext: r.try_get("thumbnail_ext")?,
            thumb_version: r.try_get("thumbnail_version")?,
            creator_heart: r.try_get("creator_heart")?,
            collection_id: r.try_get("collection_id")?,
            collection_title: r.try_get("col_title")?,
            post_id: r.try_get("post_id")?,
            mention_in: if kind == Kind::Mention {
                mention_in(&r.try_get::<String, _>("group_key")?)
            } else {
                None
            },
        });
    }
    let more = bases.len() as i64 > limit;
    bases.truncate(limit.max(0) as usize);
    let next_cursor = if more {
        bases.last().map(|b| {
            Cursor {
                updated_at: b.updated_at.clone(),
                key: NotificationRef::Public(b.public_id.clone()),
            }
            .encode()
        })
    } else {
        None
    };
    if bases.is_empty() {
        return Ok((Vec::new(), next_cursor));
    }

    let ids: Vec<i64> = bases.iter().map(|b| b.id).collect();
    let ids_json = serde_json::to_string(&ids).unwrap_or_else(|_| "[]".into());

    // Counts.
    let counts: HashMap<i64, (i64, i64)> = sqlx::query_as::<_, (i64, i64, i64)>(
        "SELECT notification_id, COUNT(*), COUNT(DISTINCT actor_id) FROM notification_events \
         WHERE notification_id IN (SELECT value FROM json_each(?1)) AND retracted_at IS NULL \
         GROUP BY notification_id",
    )
    .bind(&ids_json)
    .fetch_all(db)
    .await?
    .into_iter()
    .map(|(id, events, actors)| (id, (events, actors)))
    .collect();

    // Up to 3 most recent distinct actors (ties by insertion order, newest first). F061: the
    // platform kind `homePicked` has no actors (its stored actor is the recipient), so its rows
    // are left out here, and so out of the users batch below.
    let actor_ids: Vec<i64> = bases
        .iter()
        .filter(|b| b.kind != Kind::HomePicked)
        .map(|b| b.id)
        .collect();
    let actor_ids_json = if actor_ids.len() == ids.len() {
        ids_json.clone()
    } else {
        serde_json::to_string(&actor_ids).unwrap_or_else(|_| "[]".into())
    };
    let actor_rows: Vec<(i64, String)> = sqlx::query_as(
        "SELECT notification_id, actor_id FROM ( \
           SELECT notification_id, actor_id, ROW_NUMBER() OVER (PARTITION BY notification_id \
             ORDER BY MAX(created_at) DESC, MAX(id) DESC) AS rn \
           FROM notification_events WHERE notification_id IN (SELECT value FROM json_each(?1)) \
             AND retracted_at IS NULL \
           GROUP BY notification_id, actor_id) \
         WHERE rn <= 3 ORDER BY notification_id, rn",
    )
    .bind(&actor_ids_json)
    .fetch_all(db)
    .await?;
    let mut actors_of: HashMap<i64, Vec<String>> = HashMap::new();
    for (nid, actor) in actor_rows {
        actors_of.entry(nid).or_default().push(actor);
    }

    // Newest comment of comment/reply groups (F046: and of comment mentions, whose one event
    // holds the mentioning comment).
    let threaded: Vec<i64> = bases
        .iter()
        .filter(|b| {
            matches!(b.kind, Kind::Comment | Kind::Reply) || b.mention_in == Some("comment")
        })
        .map(|b| b.id)
        .collect();
    let mut newest: HashMap<i64, String> = HashMap::new();
    if !threaded.is_empty() {
        let threaded_json = serde_json::to_string(&threaded).unwrap_or_else(|_| "[]".into());
        newest = sqlx::query_as::<_, (i64, String)>(
            "SELECT notification_id, comment_id FROM ( \
               SELECT notification_id, comment_id, ROW_NUMBER() OVER ( \
                 PARTITION BY notification_id ORDER BY created_at DESC, id DESC) AS rn \
               FROM notification_events \
               WHERE notification_id IN (SELECT value FROM json_each(?1)) \
                 AND comment_id IS NOT NULL AND retracted_at IS NULL) \
             WHERE rn = 1",
        )
        .bind(&threaded_json)
        .fetch_all(db)
        .await?
        .into_iter()
        .collect();
    }

    // F024: newest remaining screenshot of screenshotPosted groups.
    let shot_ids: Vec<i64> = bases
        .iter()
        .filter(|b| b.kind == Kind::ScreenshotPosted)
        .map(|b| b.id)
        .collect();
    let mut newest_shot: HashMap<i64, String> = HashMap::new();
    if !shot_ids.is_empty() {
        let shot_json = serde_json::to_string(&shot_ids).unwrap_or_else(|_| "[]".into());
        newest_shot = sqlx::query_as::<_, (i64, String)>(
            "SELECT notification_id, screenshot_id FROM ( \
               SELECT notification_id, screenshot_id, ROW_NUMBER() OVER ( \
                 PARTITION BY notification_id ORDER BY created_at DESC, id DESC) AS rn \
               FROM notification_events \
               WHERE notification_id IN (SELECT value FROM json_each(?1)) \
                 AND screenshot_id IS NOT NULL AND retracted_at IS NULL) \
             WHERE rn = 1",
        )
        .bind(&shot_json)
        .fetch_all(db)
        .await?
        .into_iter()
        .collect();
    }

    // F031: the newest live reply of postReply groups, then the posts (author, excerpt) and the
    // replies (excerpt). Only when the page has post kinds.
    // F046: reply mentions join the newest-live-reply batch, post mentions the post batch.
    // F040: `postReplyHeart` joins the newest-live-reply batch (its events hold the reply).
    let post_reply_ids: Vec<i64> = bases
        .iter()
        .filter(|b| {
            matches!(b.kind, Kind::PostReply | Kind::PostReplyHeart)
                || b.mention_in == Some("postReply")
        })
        .map(|b| b.id)
        .collect();
    let mut newest_reply: HashMap<i64, String> = HashMap::new();
    if !post_reply_ids.is_empty() {
        let pr_json = serde_json::to_string(&post_reply_ids).unwrap_or_else(|_| "[]".into());
        newest_reply = sqlx::query_as::<_, (i64, String)>(
            "SELECT notification_id, post_reply_id FROM ( \
               SELECT notification_id, post_reply_id, ROW_NUMBER() OVER ( \
                 PARTITION BY notification_id ORDER BY created_at DESC, id DESC) AS rn \
               FROM notification_events \
               WHERE notification_id IN (SELECT value FROM json_each(?1)) \
                 AND post_reply_id IS NOT NULL AND retracted_at IS NULL) \
             WHERE rn = 1",
        )
        .bind(&pr_json)
        .fetch_all(db)
        .await?
        .into_iter()
        .collect();
    }
    let post_ids: Vec<String> = bases
        .iter()
        .filter(|b| {
            matches!(b.kind, Kind::PostReply | Kind::PostHeart) || b.mention_in == Some("post")
        })
        .filter_map(|b| b.post_id.clone())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    // post id → (author id, excerpt)
    let mut posts: HashMap<String, (String, String)> = HashMap::new();
    if !post_ids.is_empty() {
        let pj = serde_json::to_string(&post_ids).unwrap_or_else(|_| "[]".into());
        posts = sqlx::query_as::<_, (String, String, String)>(
            "SELECT id, author_id, substr(body, 1, ?2) FROM posts \
             WHERE id IN (SELECT value FROM json_each(?1))",
        )
        .bind(&pj)
        .bind(EXCERPT_CHARS)
        .fetch_all(db)
        .await?
        .into_iter()
        .map(|(id, author, excerpt)| (id, (author, excerpt)))
        .collect();
    }
    let mut reply_excerpts: HashMap<String, String> = HashMap::new();
    if !newest_reply.is_empty() {
        let rj = serde_json::to_string(&newest_reply.values().collect::<Vec<_>>())
            .unwrap_or_else(|_| "[]".into());
        reply_excerpts = sqlx::query_as::<_, (String, String)>(
            "SELECT id, substr(body, 1, ?2) FROM post_replies \
             WHERE id IN (SELECT value FROM json_each(?1))",
        )
        .bind(&rj)
        .bind(EXCERPT_CHARS)
        .fetch_all(db)
        .await?
        .into_iter()
        .collect();
    }

    // Target comments (excerpts) and thread roots (ownsThread).
    let target_of = |b: &Base| -> Option<String> {
        match b.kind {
            Kind::Comment | Kind::Reply => newest.get(&b.id).cloned(),
            Kind::Heart | Kind::Pinned => b.comment_id.clone(),
            Kind::Mention if b.mention_in == Some("comment") => newest.get(&b.id).cloned(),
            Kind::Mention
            | Kind::Follow
            | Kind::GamePublished
            | Kind::AddedToCollection
            | Kind::ScreenshotPosted
            | Kind::PostReply
            | Kind::PostHeart
            | Kind::PostReplyHeart
            | Kind::HomePicked => None,
        }
    };
    let mut comment_ids: HashSet<String> = HashSet::new();
    for b in &bases {
        if let Some(c) = target_of(b) {
            comment_ids.insert(c);
        }
        if b.kind == Kind::Reply
            && let Some(root) = &b.comment_id
        {
            comment_ids.insert(root.clone());
        }
    }
    struct CommentInfo {
        author: String,
        parent_id: Option<String>,
        excerpt: String,
    }
    let mut comments: HashMap<String, CommentInfo> = HashMap::new();
    if !comment_ids.is_empty() {
        let cj = serde_json::to_string(&comment_ids.iter().collect::<Vec<_>>())
            .unwrap_or_else(|_| "[]".into());
        comments = sqlx::query_as::<_, (String, String, Option<String>, String)>(
            "SELECT id, user_id, parent_id, substr(body, 1, ?2) FROM comments \
             WHERE id IN (SELECT value FROM json_each(?1))",
        )
        .bind(&cj)
        .bind(EXCERPT_CHARS)
        .fetch_all(db)
        .await?
        .into_iter()
        .map(|(id, author, parent_id, excerpt)| {
            (
                id,
                CommentInfo {
                    author,
                    parent_id,
                    excerpt,
                },
            )
        })
        .collect();
    }

    // Users: every listed actor plus the recipient (for the follow path).
    let mut user_ids: HashSet<String> = actors_of.values().flatten().cloned().collect();
    user_ids.insert(recipient.to_string());
    let uj =
        serde_json::to_string(&user_ids.iter().collect::<Vec<_>>()).unwrap_or_else(|_| "[]".into());
    let user_rows = sqlx::query(
        "SELECT id, username, display_name, avatar_ext, avatar_version FROM users \
         WHERE id IN (SELECT value FROM json_each(?1))",
    )
    .bind(&uj)
    .fetch_all(db)
    .await?;
    let mut users: HashMap<String, UserRef> = HashMap::new();
    for r in &user_rows {
        let u = user_ref_from_row(r, "")?;
        users.insert(u.id.clone(), u);
    }
    let recipient_name = users
        .get(recipient)
        .map(|u| u.username.clone())
        .unwrap_or_default();

    let mut items = Vec::with_capacity(bases.len());
    for b in &bases {
        let (events, actor_count) = counts.get(&b.id).copied().unwrap_or((0, 0));
        let actors: Vec<UserRef> = actors_of
            .get(&b.id)
            .map(|v| v.iter().filter_map(|a| users.get(a).cloned()).collect())
            .unwrap_or_default();
        let game = match (&b.game_id, &b.title) {
            (Some(gid), Some(title)) => Some(NotificationGame {
                id: gid.clone(),
                title: title.clone(),
                thumbnail_url: thumbnail_url(
                    gid,
                    b.thumb_ext.as_deref(),
                    b.thumb_version.unwrap_or(0),
                ),
            }),
            _ => None,
        };
        let comment_id = target_of(b);
        let post = b.post_id.as_ref().and_then(|p| posts.get(p));
        let excerpt = match b.kind {
            Kind::PostReply | Kind::PostReplyHeart => newest_reply
                .get(&b.id)
                .and_then(|r| reply_excerpts.get(r))
                .cloned(),
            Kind::PostHeart => post.map(|(_, excerpt)| excerpt.clone()),
            Kind::Mention if b.mention_in == Some("post") => {
                post.map(|(_, excerpt)| excerpt.clone())
            }
            Kind::Mention if b.mention_in == Some("postReply") => newest_reply
                .get(&b.id)
                .and_then(|r| reply_excerpts.get(r))
                .cloned(),
            _ => comment_id
                .as_ref()
                .and_then(|c| comments.get(c))
                .map(|c| c.excerpt.clone()),
        };
        let owns_thread = match b.kind {
            Kind::Reply => b
                .comment_id
                .as_ref()
                .and_then(|root| comments.get(root))
                .is_some_and(|c| c.author == recipient),
            Kind::PostReply => post.is_some_and(|(author, _)| author == recipient),
            _ => false,
        };
        let thread_id = match b.kind {
            Kind::Reply | Kind::Pinned => b.comment_id.clone(),
            Kind::Heart => b.comment_id.as_ref().and_then(|c| {
                comments
                    .get(c)
                    .map(|info| info.parent_id.clone().unwrap_or_else(|| c.clone()))
            }),
            // F046: a comment mention stores the thread root in `comment_id`.
            Kind::Mention if b.mention_in == Some("comment") => b.comment_id.clone(),
            Kind::Mention
            | Kind::Comment
            | Kind::Follow
            | Kind::GamePublished
            | Kind::AddedToCollection
            | Kind::ScreenshotPosted
            | Kind::PostReply
            | Kind::PostHeart
            | Kind::PostReplyHeart
            | Kind::HomePicked => None,
        };
        let gid = b.game_id.as_deref().unwrap_or("");
        let path = match b.kind {
            Kind::Comment | Kind::Reply | Kind::Heart | Kind::Pinned => match &comment_id {
                Some(c) => format!("/games/{gid}?comment={c}"),
                None => format!("/games/{gid}"),
            },
            Kind::Follow => format!("/u/{recipient_name}/followers"),
            Kind::GamePublished => format!("/games/{gid}"),
            Kind::AddedToCollection => {
                format!("/c/{}", b.collection_id.as_deref().unwrap_or(""))
            }
            Kind::ScreenshotPosted => format!("/games/{gid}?section=screenshots"),
            Kind::PostReply | Kind::PostReplyHeart => {
                let pid = b.post_id.as_deref().unwrap_or("");
                match newest_reply.get(&b.id) {
                    Some(r) => format!("/p/{pid}?reply={r}"),
                    None => format!("/p/{pid}"),
                }
            }
            Kind::PostHeart => format!("/p/{}", b.post_id.as_deref().unwrap_or("")),
            Kind::Mention => {
                let pid = b.post_id.as_deref().unwrap_or("");
                match (b.mention_in, &comment_id, newest_reply.get(&b.id)) {
                    (Some("comment"), Some(c), _) => format!("/games/{gid}?comment={c}"),
                    (Some("comment"), None, _) => format!("/games/{gid}"),
                    (Some("postReply"), _, Some(r)) => format!("/p/{pid}?reply={r}"),
                    _ => format!("/p/{pid}"),
                }
            }
            // F061: the home page, where the pick shows.
            Kind::HomePicked => "/".to_string(),
        };
        let collection = match (b.kind, &b.collection_id, &b.collection_title) {
            (Kind::AddedToCollection, Some(cid), Some(title)) => Some(NotificationCollection {
                id: cid.clone(),
                title: title.clone(),
                path: format!("/c/{cid}"),
            }),
            _ => None,
        };
        // F061: the platform kind has no actors and one event (spec § 0.4).
        let (actor_count, event_count) = match b.kind {
            Kind::HomePicked => (0, 1),
            Kind::Comment
            | Kind::Reply
            | Kind::ScreenshotPosted
            | Kind::PostReply
            | Kind::Mention => (actor_count, events),
            _ => (actor_count, actor_count),
        };
        let screenshot = match b.kind {
            Kind::ScreenshotPosted => newest_shot.get(&b.id).map(|id| NotificationScreenshot {
                thumb_url: crate::screenshots::thumb_url(id),
                id: id.clone(),
            }),
            _ => None,
        };
        items.push(Notification {
            id: b.public_id.clone(),
            kind: b.kind.as_str(),
            actors,
            actor_count,
            event_count,
            game,
            comment_id,
            thread_id,
            excerpt,
            owns_thread,
            creator_heart: b.kind == Kind::Heart && b.creator_heart,
            read: b.read,
            created_at: b.created_at.clone(),
            updated_at: b.updated_at.clone(),
            path,
            collection,
            screenshot,
            post_id: match b.kind {
                Kind::PostReply | Kind::PostHeart | Kind::PostReplyHeart => b.post_id.clone(),
                Kind::Mention if b.mention_in != Some("comment") => b.post_id.clone(),
                _ => None,
            },
            mention_in: b.mention_in,
        });
    }
    Ok((items, next_cursor))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stamp_after_is_strictly_after_the_previous_stamp() {
        let at = |s: &str| DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&Utc);
        let now = at("2026-12-22T10:00:00.500Z");
        // No previous stamp, an older one, or garbage: now.
        for prev in [None, Some("2026-12-22T09:00:00.000Z"), Some("nope")] {
            assert_eq!(
                stamp_after(now, prev),
                "2026-12-22T10:00:00.500Z",
                "{prev:?}"
            );
        }
        // Same millisecond, or a clock behind the stored stamp: previous + 1 ms.
        assert_eq!(
            stamp_after(now, Some("2026-12-22T10:00:00.500Z")),
            "2026-12-22T10:00:00.501Z"
        );
        assert_eq!(
            stamp_after(now, Some("2026-12-22T10:00:01.999Z")),
            "2026-12-22T10:00:02.000Z"
        );
        // Sub-millisecond `now` truncates like `stamp`, and is still after `prev`.
        let fine = at("2026-12-22T10:00:00.501900Z");
        assert_eq!(
            stamp_after(fine, Some("2026-12-22T10:00:00.500Z")),
            "2026-12-22T10:00:00.501Z"
        );
    }

    #[test]
    fn base64url_round_trip() {
        for s in ["", "a", "ab", "abc", "abcd", "2026-01-01T00:00:00.000Z|42"] {
            let e = b64url_encode(s.as_bytes());
            assert!(!e.contains('=') && !e.contains('+') && !e.contains('/'));
            if !s.is_empty() {
                assert_eq!(b64url_decode(&e).unwrap(), s.as_bytes());
            }
        }
        assert!(b64url_decode("a").is_none());
        assert!(b64url_decode("ab$c").is_none());
    }

    const HEX: &str = "3f9a0c1e5b7d24680ace1357";
    const AT: &str = "2026-01-01T00:00:00.000Z";

    #[test]
    fn public_ids() {
        assert_eq!(HEX.len(), PUBLIC_ID_LEN);
        assert!(is_public_id(HEX));
        assert!(is_public_id(&"0".repeat(24)));
        assert!(is_public_id(&"f".repeat(24)));
        for bad in [
            "",
            &HEX[..23],
            &format!("{HEX}0"),
            "3F9A0C1E5B7D24680ACE1357",
            "3f9a0c1e5b7d24680ace135A",
            "3f9a0c1e5b7d24680ace135g",
            "3f9a0c1e5b7d24680ace135\u{e9}",
            "3f9a0c1e5b7d24680ace13\u{e9}",
            " 3f9a0c1e5b7d24680ace135",
        ] {
            assert!(!is_public_id(bad), "{bad}");
        }
    }

    #[test]
    fn notification_refs() {
        assert_eq!(
            parse_notification_ref(HEX),
            Some(NotificationRef::Public(HEX.into()))
        );
        assert_eq!(
            parse_notification_ref("12"),
            Some(NotificationRef::Legacy(12))
        );
        assert_eq!(
            parse_notification_ref("9223372036854775807"),
            Some(NotificationRef::Legacy(i64::MAX))
        );
        // 24 decimal digits are also 24 hex characters: the public form wins (no 24-digit
        // decimal is a valid i64 anyway).
        assert_eq!(
            parse_notification_ref(&"1".repeat(24)),
            Some(NotificationRef::Public("1".repeat(24)))
        );
        for bad in [
            "",
            "012",
            "0",
            "-1",
            "+1",
            "1.0",
            " 1",
            "abc",
            "12345678901234567890",
            "9223372036854775808",
            "3F9A0C1E5B7D24680ACE1357",
            &HEX[..23],
        ] {
            assert_eq!(parse_notification_ref(bad), None, "{bad}");
        }
        assert_eq!(parse_legacy_id("7"), Some(7));
        assert_eq!(parse_legacy_id("07"), None);
    }

    #[test]
    fn cursor_round_trip_and_rejects() {
        let c = Cursor {
            updated_at: AT.into(),
            key: NotificationRef::Public(HEX.into()),
        };
        assert_eq!(Cursor::decode(&c.encode()), Some(c.clone()));
        // The shared keyset encoding of the row's own (updatedAt, Notification.id).
        assert_eq!(c.encode(), crate::cursor::encode(AT, HEX));
        assert_eq!(c.bounds(), (AT, HEX));
        // A pre-F062 cursor (decimal key) decodes to a legacy key, bound strictly before its
        // stamp.
        let legacy = Cursor::decode(&crate::cursor::encode(AT, "7")).unwrap();
        assert_eq!(legacy.key, NotificationRef::Legacy(7));
        assert_eq!(legacy.bounds(), (AT, ""));
        assert_eq!(legacy.encode(), crate::cursor::encode(AT, "7"));
        let enc = |s: &str| b64url_encode(s.as_bytes());
        for bad in [
            "".to_string(),
            "!!!".to_string(),
            "abc".to_string(),
            enc("nope|1"),
            enc(&format!("nope|{HEX}")),
            enc(&format!("{AT}|0")),
            enc(&format!("{AT}|07")),
            enc(&format!("{AT}|-7")),
            enc(&format!("{AT}|p7")),
            enc(&format!("{AT}|{}", &HEX[..23])),
            enc(&format!("{AT}|{HEX}0")),
            enc(&format!("{AT}|{}", HEX.to_uppercase())),
            enc("2026-01-01T00:00:00Z|7"),
            enc(&format!("2026-01-01T00:00:00.000+00:00|{HEX}")),
            enc(&format!("{AT}|7|8")),
            enc(&format!("{AT}|99999999999999999999")),
        ] {
            assert!(Cursor::decode(&bad).is_none(), "{bad}");
        }
        // The first page bound sorts after every stamp and every public id.
        assert!(FIRST_PAGE.0 > "9999" && FIRST_PAGE.1 > "ffffffffffffffffffffffff");
    }

    #[test]
    fn kinds() {
        for k in Kind::ALL {
            assert_eq!(Kind::parse(k.as_str()), Some(k));
        }
        assert_eq!(Kind::GamePublished.setting_column(), "new_games");
        assert_eq!(Kind::Pinned.as_str(), "pinned");
        assert_eq!(Kind::Pinned.setting_column(), "pins");
        assert_eq!(pin_group("c1"), "pin:c1");
        // F061: the 13th kind.
        assert_eq!(Kind::ALL.len(), 13);
        assert_eq!(Kind::HomePicked.as_str(), "homePicked");
        assert_eq!(Kind::HomePicked.setting_column(), "home_picks");
        assert_eq!(Kind::parse("homePicked"), Some(Kind::HomePicked));
        assert_eq!(Kind::ALL.last(), Some(&Kind::HomePicked));
        assert_eq!(Kind::PostReplyHeart.as_str(), "postReplyHeart");
        assert_eq!(Kind::PostReplyHeart.setting_column(), "post_hearts");
        assert_eq!(Kind::parse("postReplyHeart"), Some(Kind::PostReplyHeart));
        assert_eq!(reply_heart_group("r1"), "reply:r1");
        assert_eq!(Kind::Mention.as_str(), "mention");
        assert_eq!(Kind::Mention.setting_column(), "mentions");
        assert_eq!(Kind::parse("mention"), Some(Kind::Mention));
        assert_eq!(mention_post_group("p1"), "mention:post:p1");
        assert_eq!(mention_reply_group("r1"), "mention:reply:r1");
        assert_eq!(mention_comment_group("c1"), "mention:comment:c1");
        assert_eq!(mention_in("mention:post:p1"), Some("post"));
        assert_eq!(mention_in("mention:reply:r1"), Some("postReply"));
        assert_eq!(mention_in("mention:comment:c1"), Some("comment"));
        assert_eq!(mention_in("mention:other:x"), None);
        assert_eq!(Kind::PostReply.as_str(), "postReply");
        assert_eq!(Kind::PostReply.setting_column(), "post_replies");
        assert_eq!(Kind::PostHeart.as_str(), "postHeart");
        assert_eq!(Kind::PostHeart.setting_column(), "post_hearts");
        assert_eq!(Kind::parse("postReply"), Some(Kind::PostReply));
        assert_eq!(Kind::parse("postHeart"), Some(Kind::PostHeart));
        assert_eq!(post_group("p1"), "post:p1");
        assert_eq!(Kind::ScreenshotPosted.as_str(), "screenshotPosted");
        assert_eq!(Kind::ScreenshotPosted.setting_column(), "screenshots");
        assert_eq!(
            Kind::parse("screenshotPosted"),
            Some(Kind::ScreenshotPosted)
        );
        assert_eq!(Kind::AddedToCollection.as_str(), "addedToCollection");
        assert_eq!(Kind::AddedToCollection.setting_column(), "collections");
        assert_eq!(collection_group("c1", "g1"), "coll:c1:g1");
        assert_eq!(Kind::parse("x"), None);
    }

    #[test]
    fn muted_fragment_has_both_branches_parenthesised() {
        assert!(MUTED.starts_with('(') && MUTED.ends_with(')'));
        assert!(MUTED.contains("FROM notification_mutes m"));
        assert!(MUTED.contains("m.game_id = ?5"));
        assert!(MUTED.contains("m.thread_id = ?9"));
        assert!(MUTED.contains(
            "OR (?11 IS NOT NULL AND EXISTS (SELECT 1 FROM post_mutes pm \
             INDEXED BY sqlite_autoindex_post_mutes_1 WHERE pm.user_id = ?1 AND pm.post_id = ?11))"
        ));
        // The fragment is negated as a whole in both statements.
        for sql in [restore_sql(Kind::PostReply), insert_sql(Kind::PostReply)] {
            assert!(sql.contains(&format!("NOT {MUTED}")), "{sql}");
        }
        assert!(MUTE_CAP_MESSAGE.contains("500 games, threads and posts"));
    }

    fn mute(target: &'static str, at: &str, tag: &str) -> NotificationMute {
        NotificationMute {
            target,
            game: None,
            thread_id: None,
            post: None,
            excerpt: Some(tag.into()),
            path: String::new(),
            created_at: at.into(),
        }
    }

    #[test]
    fn mutes_merge_newest_first_with_games_first_on_ties() {
        let games = vec![
            mute("game", "2026-01-03", "g3"),
            mute("thread", "2026-01-02", "t2"),
            mute("game", "2026-01-02", "g2"),
            mute("game", "2026-01-01", "g1"),
        ];
        let posts = vec![
            mute("post", "2026-01-04", "p4"),
            mute("post", "2026-01-02", "pb"),
            mute("post", "2026-01-02", "pa"),
            mute("post", "2026-01-00", "p0"),
        ];
        let got: Vec<String> = merge_mutes(games, posts)
            .into_iter()
            .map(|m| m.excerpt.unwrap())
            .collect();
        assert_eq!(got, ["p4", "g3", "t2", "g2", "pb", "pa", "g1", "p0"]);
        assert!(merge_mutes(Vec::new(), Vec::new()).is_empty());
    }

    #[test]
    fn writers_set_the_public_id_and_upserts_keep_it() {
        for sql in [insert_sql(Kind::Reply), fan_out_insert_sql()] {
            assert!(sql.contains("updated_at, public_id)"), "{sql}");
            assert!(
                sql.contains(&format!("?4, {PUBLIC_ID_SQL}"))
                    || sql.contains(&format!("?7, {PUBLIC_ID_SQL}")),
                "{sql}"
            );
            assert!(
                sql.ends_with("DO UPDATE SET updated_at = excluded.updated_at")
                    || sql.ends_with("DO UPDATE SET updated_at = excluded.updated_at RETURNING id"),
                "{sql}"
            );
        }
    }
}
