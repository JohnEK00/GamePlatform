//! F046 @mentions (docs/API.md § F046 additions, docs/ARCHITECTURE.md § F046 additions, spec
//! `docs/features/F046-mentions.md` § 0).
//!
//! - [`parse`]: the grammar (spec § 0.2), shared with the web client's `mentions.ts`.
//! - [`store`]: the write hook, inside the item's own `BEGIN IMMEDIATE` transaction. Candidates
//!   are resolved once, at write time, and the rows are only ever removed by cascade.
//! - [`for_posts`], [`for_replies`], [`for_comments`]: one batched read per response.
//! - [`notify`]: the `mention` notifications, best effort, after the item's commit (spec § 0.6).
//! - F053 edits: [`restore_for_edit`] (inside the edit transaction) and [`apply_edit`] (after
//!   its commit) re-resolve an edited post's, reply's or (F057) comment's mentions and notify /
//!   withdraw the diff.
//!
//! Logs never contain mention pairs (spec § 0.11).

use std::collections::{HashMap, HashSet};

use chrono::Utc;
use sqlx::{Row, SqliteConnection, SqlitePool};

use crate::AppState;
use crate::error::{AppError, AppResult};
use crate::models::{UserRef, user_ref_from_row};
use crate::notifications::{self as notif, Dedupe, Kind, NewNotification};
use crate::ratelimit::Limit;

/// Distinct candidates considered per item (spec § 0.2 "The cap").
pub const MENTIONS_MAX: usize = 5;
/// Name length bounds (the `validate_username` length).
pub const NAME_MIN: usize = 3;
pub const NAME_MAX: usize = 24;

/// `?1` post id, `?2` JSON array of 0-5 distinct lowercased candidates. Inside the item's
/// `BEGIN IMMEDIATE` transaction, after its insert; skipped when `?2` would be `[]`. Candidates
/// are distinct, so the primary key can't conflict.
pub const POST_MENTIONS_INSERT_SQL: &str = "\
INSERT INTO post_mentions (post_id, user_id, position)
SELECT ?1, u.id, j.key
FROM json_each(?2) j
CROSS JOIN users u INDEXED BY sqlite_autoindex_users_2 ON u.username_lower = j.value
RETURNING user_id, position";

/// [`POST_MENTIONS_INSERT_SQL`] for `post_reply_mentions` (`?1` reply id).
pub const REPLY_MENTIONS_INSERT_SQL: &str = "\
INSERT INTO post_reply_mentions (reply_id, user_id, position)
SELECT ?1, u.id, j.key
FROM json_each(?2) j
CROSS JOIN users u INDEXED BY sqlite_autoindex_users_2 ON u.username_lower = j.value
RETURNING user_id, position";

/// [`POST_MENTIONS_INSERT_SQL`] for `comment_mentions` (`?1` comment id).
pub const COMMENT_MENTIONS_INSERT_SQL: &str = "\
INSERT INTO comment_mentions (comment_id, user_id, position)
SELECT ?1, u.id, j.key
FROM json_each(?2) j
CROSS JOIN users u INDEXED BY sqlite_autoindex_users_2 ON u.username_lower = j.value
RETURNING user_id, position";

/// F053 (`?1` post): the old set, inside the edit transaction.
pub const POST_MENTION_IDS_SQL: &str = "SELECT user_id FROM post_mentions INDEXED BY sqlite_autoindex_post_mentions_1 WHERE post_id = ?1 ORDER BY position";
/// F053 (`?1` post).
pub const POST_MENTIONS_CLEAR_SQL: &str = "DELETE FROM post_mentions WHERE post_id = ?1";
/// F053 (`?1` reply).
pub const REPLY_MENTION_IDS_SQL: &str = "SELECT user_id FROM post_reply_mentions INDEXED BY sqlite_autoindex_post_reply_mentions_1 WHERE reply_id = ?1 ORDER BY position";
/// F053 (`?1` reply).
pub const REPLY_MENTIONS_CLEAR_SQL: &str = "DELETE FROM post_reply_mentions WHERE reply_id = ?1";
/// F057 (`?1` comment): the old set, inside the edit transaction.
pub const COMMENT_MENTION_IDS_SQL: &str = "SELECT user_id FROM comment_mentions INDEXED BY sqlite_autoindex_comment_mentions_1 WHERE comment_id = ?1 ORDER BY position";
/// F057 (`?1` comment).
pub const COMMENT_MENTIONS_CLEAR_SQL: &str = "DELETE FROM comment_mentions WHERE comment_id = ?1";

/// `?1` = JSON array of the response's post ids: once per response, sorted by position in Rust.
pub const POST_MENTIONS_FOR_SQL: &str = "\
SELECT m.post_id AS item_id, m.position,
       u.id AS u_id, u.username AS u_username, u.display_name AS u_display_name,
       u.avatar_ext AS u_avatar_ext, u.avatar_version AS u_avatar_version
FROM json_each(?1) j
CROSS JOIN post_mentions m INDEXED BY sqlite_autoindex_post_mentions_1 ON m.post_id = j.value
CROSS JOIN users u INDEXED BY sqlite_autoindex_users_1 ON u.id = m.user_id";

/// [`POST_MENTIONS_FOR_SQL`] on `post_reply_mentions` (`?1` = reply ids).
pub const REPLY_MENTIONS_FOR_SQL: &str = "\
SELECT m.reply_id AS item_id, m.position,
       u.id AS u_id, u.username AS u_username, u.display_name AS u_display_name,
       u.avatar_ext AS u_avatar_ext, u.avatar_version AS u_avatar_version
FROM json_each(?1) j
CROSS JOIN post_reply_mentions m INDEXED BY sqlite_autoindex_post_reply_mentions_1 ON m.reply_id = j.value
CROSS JOIN users u INDEXED BY sqlite_autoindex_users_1 ON u.id = m.user_id";

/// [`POST_MENTIONS_FOR_SQL`] on `comment_mentions` (`?1` = comment ids).
pub const COMMENT_MENTIONS_FOR_SQL: &str = "\
SELECT m.comment_id AS item_id, m.position,
       u.id AS u_id, u.username AS u_username, u.display_name AS u_display_name,
       u.avatar_ext AS u_avatar_ext, u.avatar_version AS u_avatar_version
FROM json_each(?1) j
CROSS JOIN comment_mentions m INDEXED BY sqlite_autoindex_comment_mentions_1 ON m.comment_id = j.value
CROSS JOIN users u INDEXED BY sqlite_autoindex_users_1 ON u.id = m.user_id";

/// `?1` caller id, `?2` lower(q), `?3` lower(q) || '~', `?4` limit = 8. `'~'` (U+007E) sorts
/// after every username character (`[0-9_a-z]`), so `[?2, ?3)` is the prefix range.
pub const SUGGEST_FOLLOWED_SQL: &str = "\
SELECT u.id AS u_id, u.username AS u_username, u.display_name AS u_display_name,
       u.avatar_ext AS u_avatar_ext, u.avatar_version AS u_avatar_version, u.username_lower
FROM follows f INDEXED BY sqlite_autoindex_follows_1
CROSS JOIN users u INDEXED BY sqlite_autoindex_users_1 ON u.id = f.followee_id
WHERE f.follower_id = ?1
  AND u.username_lower >= ?2 AND u.username_lower < ?3
  AND NOT EXISTS (SELECT 1 FROM user_blocks bl INDEXED BY sqlite_autoindex_user_blocks_1
                  WHERE bl.blocker_id = ?1 AND bl.blocked_id = u.id)
  AND NOT EXISTS (SELECT 1 FROM user_blocks bk INDEXED BY sqlite_autoindex_user_blocks_1
                  WHERE bk.blocker_id = u.id AND bk.blocked_id = ?1)
ORDER BY u.username_lower
LIMIT ?4";

/// Binds as [`SUGGEST_FOLLOWED_SQL`], `?4` = 16: an index range in username order, with no sort
/// step.
pub const SUGGEST_OTHERS_SQL: &str = "\
SELECT u.id AS u_id, u.username AS u_username, u.display_name AS u_display_name,
       u.avatar_ext AS u_avatar_ext, u.avatar_version AS u_avatar_version, u.username_lower
FROM users u INDEXED BY sqlite_autoindex_users_2
WHERE u.username_lower >= ?2 AND u.username_lower < ?3
  AND u.id <> ?1
  AND NOT EXISTS (SELECT 1 FROM user_blocks bl INDEXED BY sqlite_autoindex_user_blocks_1
                  WHERE bl.blocker_id = ?1 AND bl.blocked_id = u.id)
  AND NOT EXISTS (SELECT 1 FROM user_blocks bk INDEXED BY sqlite_autoindex_user_blocks_1
                  WHERE bk.blocker_id = u.id AND bk.blocked_id = ?1)
ORDER BY u.username_lower
LIMIT ?4";

// ---------------------------------------------------------------------------
// Grammar
// ---------------------------------------------------------------------------

/// A username character (`[A-Za-z0-9_]`).
pub fn is_name_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// The four characters that separate words (rule 4) and may precede a token (rule 2).
fn is_space(c: char) -> bool {
    matches!(c, ' ' | '\n' | '\u{A0}' | '\u{3000}')
}

/// Rule 2: the characters allowed right before the `@`.
fn is_left_boundary(c: char) -> bool {
    is_space(c) || matches!(c, '(' | '[' | '{' | '<' | '"' | '\'')
}

/// Every mention token of `body` (spec § 0.2 rules 1-4, no cap) as `(start, end, name)` in `char`
/// indices: `start` is the `@`, `end` is one past the name.
pub fn tokens(body: &str) -> Vec<(usize, usize, String)> {
    let chars: Vec<char> = body.chars().collect();
    // Rule 4: mark every character whose word contains "://".
    let mut in_url = vec![false; chars.len()];
    let mut start = 0;
    while start < chars.len() {
        if is_space(chars[start]) {
            start += 1;
            continue;
        }
        let mut end = start;
        while end < chars.len() && !is_space(chars[end]) {
            end += 1;
        }
        let word = &chars[start..end];
        if word.windows(3).any(|w| w == [':', '/', '/']) {
            in_url[start..end].fill(true);
        }
        start = end;
    }
    let mut out = Vec::new();
    for (i, &c) in chars.iter().enumerate() {
        if c != '@' {
            continue;
        }
        if i > 0 && !is_left_boundary(chars[i - 1]) {
            continue;
        }
        let mut j = i + 1;
        while j < chars.len() && is_name_char(chars[j]) {
            j += 1;
        }
        let len = j - i - 1;
        if !(NAME_MIN..=NAME_MAX).contains(&len) {
            continue;
        }
        if j < chars.len() && chars[j] == '@' {
            continue;
        }
        if in_url[i] {
            continue;
        }
        out.push((i, j, chars[i + 1..j].iter().collect()));
    }
    out
}

/// The candidates of `body`: the distinct lowercased token names in order of first appearance,
/// at most [`MENTIONS_MAX`]. Never rejects or changes a body.
pub fn parse(body: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for (_, _, name) in tokens(body) {
        let lower = name.to_ascii_lowercase();
        if !out.contains(&lower) {
            out.push(lower);
            if out.len() == MENTIONS_MAX {
                break;
            }
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Write hook
// ---------------------------------------------------------------------------

/// The item a body belongs to (its id).
#[derive(Debug, Clone, Copy)]
pub enum MentionItem<'a> {
    Post(&'a str),
    Reply(&'a str),
    Comment(&'a str),
}

/// Resolve and store the mentions of `body` for `item`, inside the item's transaction. Returns
/// the mentioned user ids in `position` order (only the candidates that matched a user).
pub async fn store(
    tx: &mut SqliteConnection,
    item: MentionItem<'_>,
    body: &str,
) -> sqlx::Result<Vec<String>> {
    let candidates = parse(body);
    if candidates.is_empty() {
        return Ok(Vec::new());
    }
    let (sql, id) = match item {
        MentionItem::Post(id) => (POST_MENTIONS_INSERT_SQL, id),
        MentionItem::Reply(id) => (REPLY_MENTIONS_INSERT_SQL, id),
        MentionItem::Comment(id) => (COMMENT_MENTIONS_INSERT_SQL, id),
    };
    // Names are `[a-z0-9_]` only, so this can't fail; bound as one value, never spliced.
    let json = serde_json::to_string(&candidates).unwrap_or_else(|_| "[]".into());
    let mut rows: Vec<(String, i64)> = sqlx::query_as(sql)
        .bind(id)
        .bind(json)
        .fetch_all(&mut *tx)
        .await?;
    rows.sort_by_key(|(_, p)| *p);
    Ok(rows.into_iter().map(|(u, _)| u).collect())
}

/// F053: who an edit adds and removes (user ids).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MentionDiff {
    /// New − old, in the new `position` order.
    pub added: Vec<String>,
    /// Old − new, in the old `position` order.
    pub removed: Vec<String>,
}

impl MentionDiff {
    /// The diff of two id lists, each in `position` order.
    pub fn between(old: &[String], new: &[String]) -> Self {
        Self {
            added: new.iter().filter(|u| !old.contains(u)).cloned().collect(),
            removed: old.iter().filter(|u| !new.contains(u)).cloned().collect(),
        }
    }
}

/// F053: re-resolve the mentions of an edited item inside its edit transaction: read the old
/// ids, clear the rows, [`store`] the new body's, and return the diff. F057: comments too.
pub async fn restore_for_edit(
    tx: &mut SqliteConnection,
    item: MentionItem<'_>,
    body: &str,
) -> sqlx::Result<MentionDiff> {
    let (ids_sql, clear_sql, id) = match item {
        MentionItem::Post(id) => (POST_MENTION_IDS_SQL, POST_MENTIONS_CLEAR_SQL, id),
        MentionItem::Reply(id) => (REPLY_MENTION_IDS_SQL, REPLY_MENTIONS_CLEAR_SQL, id),
        MentionItem::Comment(id) => (COMMENT_MENTION_IDS_SQL, COMMENT_MENTIONS_CLEAR_SQL, id),
    };
    let old: Vec<String> = sqlx::query_scalar(ids_sql)
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
    sqlx::query(clear_sql).bind(id).execute(&mut *tx).await?;
    let new = store(tx, item, body).await?;
    Ok(MentionDiff::between(&old, &new))
}

// ---------------------------------------------------------------------------
// Read batches
// ---------------------------------------------------------------------------

async fn mentions_for(
    db: &SqlitePool,
    sql: &str,
    ids: &[String],
) -> AppResult<HashMap<String, Vec<UserRef>>> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let mut seen: HashSet<&str> = HashSet::with_capacity(ids.len());
    let distinct: Vec<&str> = ids
        .iter()
        .map(String::as_str)
        .filter(|id| seen.insert(id))
        .collect();
    let json =
        serde_json::to_string(&distinct).map_err(|e| AppError::Internal(format!("json: {e}")))?;
    let rows = sqlx::query(sql).bind(json).fetch_all(db).await?;
    let mut grouped: HashMap<String, Vec<(i64, UserRef)>> = HashMap::new();
    for r in &rows {
        let item: String = r.try_get("item_id")?;
        let position: i64 = r.try_get("position")?;
        grouped
            .entry(item)
            .or_default()
            .push((position, user_ref_from_row(r, "u_")?));
    }
    Ok(grouped
        .into_iter()
        .map(|(k, mut v)| {
            v.sort_by_key(|(p, _)| *p);
            (k, v.into_iter().map(|(_, u)| u).collect())
        })
        .collect())
}

/// The mentioned users of the posts `ids`, by post id, in `position` order. One statement; no
/// query when `ids` is empty.
pub async fn for_posts(
    db: &SqlitePool,
    ids: &[String],
) -> AppResult<HashMap<String, Vec<UserRef>>> {
    mentions_for(db, POST_MENTIONS_FOR_SQL, ids).await
}

/// [`for_posts`] for post replies.
pub async fn for_replies(
    db: &SqlitePool,
    ids: &[String],
) -> AppResult<HashMap<String, Vec<UserRef>>> {
    mentions_for(db, REPLY_MENTIONS_FOR_SQL, ids).await
}

/// [`for_posts`] for comments (top-level and replies).
pub async fn for_comments(
    db: &SqlitePool,
    ids: &[String],
) -> AppResult<HashMap<String, Vec<UserRef>>> {
    mentions_for(db, COMMENT_MENTIONS_FOR_SQL, ids).await
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

/// Where a `mention` notification points (spec § 0.5 "Stored columns").
#[derive(Debug, Clone)]
pub struct NotifyItem {
    /// `mention:{post|reply|comment}:{id}`.
    pub group_key: String,
    /// Post and reply mentions: the post (`notifications.post_id`).
    pub post_id: Option<String>,
    /// Reply mentions: the reply (`notification_events.post_reply_id`).
    pub reply_id: Option<String>,
    /// Comment mentions: the game.
    pub game_id: Option<String>,
    /// Comment mentions: the thread root (`notifications.comment_id` and the mute thread).
    pub root_id: Option<String>,
    /// Comment mentions: the mentioning comment (`notification_events.comment_id`).
    pub comment_id: Option<String>,
    /// Comment mentions: the game is published (spec § 0.6 step 3). Always true for posts and
    /// replies.
    pub published_game: bool,
}

impl NotifyItem {
    pub fn post(post_id: &str) -> Self {
        Self {
            group_key: notif::mention_post_group(post_id),
            post_id: Some(post_id.to_string()),
            reply_id: None,
            game_id: None,
            root_id: None,
            comment_id: None,
            published_game: true,
        }
    }

    pub fn reply(post_id: &str, reply_id: &str) -> Self {
        Self {
            group_key: notif::mention_reply_group(reply_id),
            post_id: Some(post_id.to_string()),
            reply_id: Some(reply_id.to_string()),
            game_id: None,
            root_id: None,
            comment_id: None,
            published_game: true,
        }
    }

    /// `root_id` is the comment itself when it is top-level.
    pub fn comment(game_id: &str, root_id: &str, comment_id: &str, published_game: bool) -> Self {
        Self {
            group_key: notif::mention_comment_group(comment_id),
            post_id: None,
            reply_id: None,
            game_id: Some(game_id.to_string()),
            root_id: Some(root_id.to_string()),
            comment_id: Some(comment_id.to_string()),
            published_game,
        }
    }
}

/// The recipients [`notify`] attempts, before the rate limit (spec § 0.6 steps 1-3): the
/// mentioned users in order, without the author and the `skip` list; none for a comment on an
/// unpublished game.
pub fn recipients<'a>(
    actor: &str,
    item: &NotifyItem,
    mentioned: &'a [String],
    skip: &[&str],
) -> Vec<&'a str> {
    if !item.published_game {
        return Vec::new();
    }
    mentioned
        .iter()
        .map(String::as_str)
        .filter(|m| *m != actor && !skip.contains(m))
        .collect()
}

/// Write the `mention` notifications of one item, best effort, after its commit and after its
/// other notifications (spec § 0.6). Each attempt is charged to the author's
/// `Limit::MentionNotify`; when it is empty the rest are skipped silently (never a 429). Blocks,
/// the `mentions` setting and the F018 mutes apply in `notifications::try_notify`.
///
/// F053: `dedupe` is [`Dedupe::None`] on create and [`Dedupe::Group`] for the users an edit
/// adds (at most one `mention` notification per user and item ever; a withdrawn one is
/// restored in place).
pub async fn notify(
    state: &AppState,
    actor: &str,
    item: NotifyItem,
    mentioned: Vec<String>,
    skip: &[&str],
    dedupe: Dedupe,
) {
    let key = format!("user:{actor}");
    let now = Utc::now();
    for recipient in recipients(actor, &item, &mentioned, skip) {
        if state.limiter.check(Limit::MentionNotify, &key).is_err() {
            return;
        }
        notif::notify_pool(
            &state.db,
            &NewNotification {
                recipient_id: recipient.to_string(),
                kind: Kind::Mention,
                group_key: item.group_key.clone(),
                game_id: item.game_id.clone(),
                comment_id: item.root_id.clone(),
                actor_id: actor.to_string(),
                event_comment_id: item.comment_id.clone(),
                event_screenshot_id: None,
                dedupe,
                thread_id: item.root_id.clone(),
                collection_id: None,
                post_id: item.post_id.clone(),
                event_post_reply_id: item.reply_id.clone(),
                now,
            },
        )
        .await;
    }
}

/// F053: the notification side of an edit, best effort, after its commit. The added users are
/// notified under the F046 rules with group dedupe; each removed user (other than the actor and
/// the `skip` list) loses their **unread** `mention` notification of the item (the F018
/// withdraw; a read one is left alone). Withdrawing isn't rate-limited.
pub async fn apply_edit(
    state: &AppState,
    actor: &str,
    item: NotifyItem,
    diff: MentionDiff,
    skip: &[&str],
) {
    let group_key = item.group_key.clone();
    notify(state, actor, item, diff.added, skip, Dedupe::Group).await;
    for user in diff
        .removed
        .iter()
        .filter(|u| u.as_str() != actor && !skip.contains(&u.as_str()))
    {
        notif::withdraw_pool(&state.db, user, Kind::Mention, &group_key).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The shared parser vectors (spec § 6), identical to `mentions.test.ts`.
    #[test]
    fn shared_vectors() {
        let cases: &[(&str, &[&str])] = &[
            ("@mia hi", &["mia"]),
            ("hi @Mia and @MIA", &["mia"]),
            ("mia@example.com", &[]),
            ("@mia@example.com", &[]),
            ("see https://example.com/@mia", &[]),
            ("https://x.io/(@mia)", &[]),
            ("(https://x.io)@mia", &[]),
            ("(@mia) \"@sam\" '@kai'", &["mia", "sam", "kai"]),
            ("@mia. @sam, @kai's", &["mia", "sam", "kai"]),
            ("@mia-2 @mia_2", &["mia", "mia_2"]),
            ("#@mia x@mia @@mia .@mia", &[]),
            ("@ab @abcdefghijklmnopqrstuvwxyz", &[]),
            ("@abcdefghijklmnopqrstuvwx", &["abcdefghijklmnopqrstuvwx"]),
            ("line\n@mia", &["mia"]),
            ("a @mia b\u{3000}@sam", &["mia", "sam"]),
            (
                "@a1b @b2c @c3d @d4e @e5f @f6g",
                &["a1b", "b2c", "c3d", "d4e", "e5f"],
            ),
            ("@mia @mia @sam", &["mia", "sam"]),
        ];
        for (body, want) in cases {
            assert_eq!(parse(body), *want, "{body:?}");
        }
    }

    #[test]
    fn more_boundaries() {
        assert_eq!(parse("@mia!"), ["mia"]);
        assert_eq!(parse("[@mia] {@sam} <@kai>"), ["mia", "sam", "kai"]);
        assert_eq!(parse("a\u{A0}@mia"), ["mia"]);
        // A 25-character run is not truncated.
        assert!(parse(&format!("@{}", "a".repeat(25))).is_empty());
        // Tab and CR are not boundaries (bodies are normalised to LF).
        assert!(parse("a\t@mia").is_empty());
        // Non-ASCII letters end the run (look-alikes are never tokens).
        assert!(parse("@міа").is_empty());
        assert_eq!(parse("@miaé"), ["mia"]);
        // Emoji before the token: char indices, not bytes.
        let t = tokens("😀 @mia");
        assert_eq!(t, vec![(2, 6, "mia".to_string())]);
        // A URL word elsewhere doesn't affect other words.
        assert_eq!(parse("https://x.io @mia"), ["mia"]);
        assert!(parse("").is_empty());
        assert!(parse("@").is_empty());
        // Unknown names still use a slot (the parser doesn't know which exist).
        assert_eq!(
            parse("@aaa @bbb @ccc @ddd @eee @fff @aaa").len(),
            MENTIONS_MAX
        );
    }

    #[test]
    fn recipients_rules() {
        let m: Vec<String> = ["a", "b", "c", "d"].iter().map(|s| s.to_string()).collect();
        let post = NotifyItem::post("p1");
        assert_eq!(recipients("a", &post, &m, &[]), ["b", "c", "d"]);
        assert_eq!(recipients("a", &post, &m, &["c"]), ["b", "d"]);
        let unpublished = NotifyItem::comment("g", "c1", "c2", false);
        assert!(recipients("x", &unpublished, &m, &[]).is_empty());
        let published = NotifyItem::comment("g", "c1", "c2", true);
        assert_eq!(published.group_key, "mention:comment:c2");
        assert_eq!(recipients("x", &published, &m, &["a", "b"]), ["c", "d"]);
        assert_eq!(NotifyItem::reply("p", "r").group_key, "mention:reply:r");
    }

    fn v(ids: &[&str]) -> Vec<String> {
        ids.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn f053_mention_diff() {
        // Identical.
        assert_eq!(
            MentionDiff::between(&v(&["mia", "sam"]), &v(&["mia", "sam"])),
            MentionDiff::default()
        );
        // All added, in the new order.
        assert_eq!(
            MentionDiff::between(&[], &v(&["sam", "mia", "kai"])),
            MentionDiff {
                added: v(&["sam", "mia", "kai"]),
                removed: vec![]
            }
        );
        // All removed, in the old order.
        assert_eq!(
            MentionDiff::between(&v(&["kai", "mia"]), &[]),
            MentionDiff {
                added: vec![],
                removed: v(&["kai", "mia"])
            }
        );
        // Reordered: no change.
        assert_eq!(
            MentionDiff::between(&v(&["mia", "sam", "kai"]), &v(&["kai", "mia", "sam"])),
            MentionDiff::default()
        );
        // One name swapped.
        assert_eq!(
            MentionDiff::between(&v(&["mia", "sma", "kai"]), &v(&["mia", "sam", "kai"])),
            MentionDiff {
                added: v(&["sam"]),
                removed: v(&["sma"])
            }
        );
        // Both empty.
        assert_eq!(MentionDiff::between(&[], &[]), MentionDiff::default());
    }

    /// F057: the comment arm reads the old set, clears it, stores the new body's and returns
    /// the diff (against the migrated schema in memory).
    #[tokio::test]
    async fn f057_restore_for_edit_comment_arm() {
        let db = crate::db::connect("sqlite::memory:").await.unwrap();
        for name in ["owner", "mia", "sam", "kai"] {
            sqlx::query(
                "INSERT INTO users (id, username, username_lower, email, email_lower, \
                 password_hash, display_name, bio, created_at) \
                 VALUES (?1, ?1, ?1, ?1, ?1, 'h', ?1, '', '2026-01-01T00:00:00.000Z')",
            )
            .bind(name)
            .execute(&db)
            .await
            .unwrap();
        }
        sqlx::query(
            "INSERT INTO games (id, owner_id, title, description, entry, width, height, \
             created_at, updated_at, published, actions_json, controls_hint) \
             VALUES ('g1', 'owner', 'G', '', 'main.js', 800, 600, '2026-01-01T00:00:00.000Z', \
             '2026-01-01T00:00:00.000Z', 1, '[]', '')",
        )
        .execute(&db)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO comments (id, game_id, user_id, body, created_at) \
             VALUES ('c1', 'g1', 'owner', 'Hi @mia and @sam', '2026-01-01T00:00:00.000Z')",
        )
        .execute(&db)
        .await
        .unwrap();
        let mut tx = db.begin().await.unwrap();
        let first = store(&mut tx, MentionItem::Comment("c1"), "Hi @mia and @sam")
            .await
            .unwrap();
        assert_eq!(first, v(&["mia", "sam"]));
        let diff = restore_for_edit(&mut tx, MentionItem::Comment("c1"), "Hi @sam and @kai")
            .await
            .unwrap();
        assert_eq!(
            diff,
            MentionDiff {
                added: v(&["kai"]),
                removed: v(&["mia"])
            }
        );
        let rows: Vec<String> = sqlx::query_scalar(COMMENT_MENTION_IDS_SQL)
            .bind("c1")
            .fetch_all(&mut *tx)
            .await
            .unwrap();
        assert_eq!(rows, v(&["sam", "kai"]));
        tx.commit().await.unwrap();
    }
}
