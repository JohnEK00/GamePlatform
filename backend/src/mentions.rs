//! F046 @mentions (docs/API.md § F046 additions, docs/ARCHITECTURE.md § F046 additions, spec
//! `docs/features/F046-mentions.md` § 0).
//!
//! - [`parse`]: the grammar (spec § 0.2), shared with the web client's `mentions.ts`.
//! - [`store`]: the write hook, inside the item's own `BEGIN IMMEDIATE` transaction. Candidates
//!   are resolved once, at write time, and the rows are only ever removed by cascade.
//! - [`for_posts`], [`for_replies`], [`for_comments`]: one batched read per response.
//! - [`notify`]: the `mention` notifications, best effort, after the item's commit (spec § 0.6).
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
pub async fn notify(
    state: &AppState,
    actor: &str,
    item: NotifyItem,
    mentioned: Vec<String>,
    skip: &[&str],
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
                dedupe: Dedupe::None,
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
}
