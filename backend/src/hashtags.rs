//! F054 #tags in posts (docs/API.md § F054 additions, docs/ARCHITECTURE.md § F054 additions, spec
//! `docs/features/F054-hashtags-in-posts.md` § 0).
//!
//! - [`tokens`], [`parse`], [`is_tag`]: the grammar (spec § 0.1), shared with the web client's
//!   `hashtags.ts` (the same vectors are tested on both sides).
//! - [`store`] / [`restore_for_edit`]: the write hook, inside a post's create or edit
//!   `BEGIN IMMEDIATE` transaction. Replies are never stored.
//! - [`backfill`] / [`spawn_backfill`]: the one-time startup job that tags posts written before
//!   F054 (spec § 0.7).
//!
//! Logs never contain bodies or tags (spec § 5 "Privacy").

use std::time::{Duration, Instant};

use sqlx::SqliteConnection;

use crate::AppState;
use crate::models::now_rfc3339;

/// Distinct tags considered per post or reply (spec § 0.1 "Candidates").
pub const HASHTAGS_MAX: usize = 5;
/// Name length bounds (rule 4). `TAG_MAX` is the F003 game tag limit
/// (`routes::games::TAG_LEN_MAX`; a unit test checks it).
pub const TAG_MIN: usize = 2;
pub const TAG_MAX: usize = 24;

/// Posts read per backfill batch (and per write transaction).
pub const BACKFILL_BATCH: i64 = 200;
/// The `backfills` row the F054 job writes when its walk ends.
pub const BACKFILL_NAME: &str = "f054_post_tags";

/// `?1` post id, `?2` JSON array of 1-5 distinct tags: inside the post's create or edit
/// transaction, skipped when [`parse`] is empty. Candidates are distinct, so the primary key
/// can't conflict.
pub const POST_TAGS_INSERT_SQL: &str = "\
INSERT INTO post_tags (post_id, tag, created_at)
SELECT p.id, j.value, p.created_at
FROM json_each(?2) j
CROSS JOIN posts p INDEXED BY sqlite_autoindex_posts_1 ON p.id = ?1";

/// `?1` post id: the edit transaction, before [`POST_TAGS_INSERT_SQL`].
pub const POST_TAGS_CLEAR_SQL: &str = "DELETE FROM post_tags WHERE post_id = ?1";

/// `?1` tag, `?2` cursor createdAt or [`FIRST_PAGE_AT`], `?3` cursor post id or `''`, `?4`
/// limit + 1: the tag page's keyset range, newest post first, from the covering index.
pub const TAG_POSTS_PAGE_SQL: &str = "\
SELECT t.post_id, t.created_at
FROM post_tags t INDEXED BY idx_post_tags_tag_created
WHERE t.tag = ?1 AND t.created_at <= ?2 AND (t.created_at < ?2 OR t.post_id < ?3)
ORDER BY t.created_at DESC, t.post_id DESC
LIMIT ?4";

/// The first page's `?2` (after every stored `created_at`); `?3` is `''`.
pub const FIRST_PAGE_AT: &str = "9999-12-31T23:59:59.999Z";

/// `?1` name.
pub const BACKFILL_DONE_SQL: &str = "SELECT 1 FROM backfills WHERE name = ?1";

/// `?1` last post id seen (`''` at the start), `?2` batch size ([`BACKFILL_BATCH`]).
pub const BACKFILL_BATCH_SQL: &str = "\
SELECT id, body FROM posts INDEXED BY sqlite_autoindex_posts_1
WHERE id > ?1
ORDER BY id
LIMIT ?2";

/// `?1` post id, `?2` JSON array of tags, `?3` the body they were parsed from: 0 rows when the
/// body changed since the batch read (the edit already wrote the right rows).
pub const POST_TAGS_BACKFILL_SQL: &str = "\
INSERT OR IGNORE INTO post_tags (post_id, tag, created_at)
SELECT p.id, j.value, p.created_at
FROM json_each(?2) j
CROSS JOIN posts p INDEXED BY sqlite_autoindex_posts_1 ON p.id = ?1
WHERE p.body = ?3";

/// `?1` name, `?2` now.
pub const BACKFILL_MARK_SQL: &str =
    "INSERT OR IGNORE INTO backfills (name, done_at) VALUES (?1, ?2)";

// ---------------------------------------------------------------------------
// Grammar
// ---------------------------------------------------------------------------

/// A run character (rule 1): `[A-Za-z0-9_-]`.
pub fn is_run_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

/// The four characters that separate words (rule 5) and may precede a token (rule 2).
fn is_space(c: char) -> bool {
    matches!(c, ' ' | '\n' | '\u{A0}' | '\u{3000}')
}

/// Rule 2: the characters allowed right before the `#` (the F046 set).
fn is_left_boundary(c: char) -> bool {
    is_space(c) || matches!(c, '(' | '[' | '{' | '<' | '"' | '\'')
}

/// Rule 3: a character that may not follow the run: `#`, `@`, or a Latin letter outside ASCII
/// (U+00C0–U+024F except U+00D7 `×` and U+00F7 `÷`).
fn blocks_right(c: char) -> bool {
    c == '#' || c == '@' || (('\u{C0}'..='\u{24F}').contains(&c) && c != '\u{D7}' && c != '\u{F7}')
}

/// Every hashtag token of `body` (spec § 0.1 rules 1-5, no cap) as `(start, end, name)` in `char`
/// indices: `start` is the `#`, `end` is one past the name (trailing `-`/`_` excluded), and
/// `name` is as typed.
pub fn tokens(body: &str) -> Vec<(usize, usize, String)> {
    let chars: Vec<char> = body.chars().collect();
    if !chars.contains(&'#') {
        return Vec::new();
    }
    // Rule 5: mark every character whose word contains "://".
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
        if chars[start..end].windows(3).any(|w| w == [':', '/', '/']) {
            in_url[start..end].fill(true);
        }
        start = end;
    }
    let mut out = Vec::new();
    for (i, &c) in chars.iter().enumerate() {
        if c != '#' || (i > 0 && !is_left_boundary(chars[i - 1])) || in_url[i] {
            continue;
        }
        let mut run_end = i + 1;
        while run_end < chars.len() && is_run_char(chars[run_end]) {
            run_end += 1;
        }
        if run_end < chars.len() && blocks_right(chars[run_end]) {
            continue;
        }
        let mut name_end = run_end;
        while name_end > i + 1 && matches!(chars[name_end - 1], '-' | '_') {
            name_end -= 1;
        }
        let name = &chars[i + 1..name_end];
        if !(TAG_MIN..=TAG_MAX).contains(&name.len()) || !name.iter().any(char::is_ascii_alphabetic)
        {
            continue;
        }
        out.push((i, name_end, name.iter().collect()));
    }
    out
}

/// The candidates of `body`: the distinct ASCII-lowercased token names in order of first
/// appearance, at most [`HASHTAGS_MAX`]. Never rejects or changes a body.
pub fn parse(body: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for (_, _, name) in tokens(body) {
        let lower = name.to_ascii_lowercase();
        if !out.contains(&lower) {
            out.push(lower);
            if out.len() == HASHTAGS_MAX {
                break;
            }
        }
    }
    out
}

/// A valid tag name: parsing `#` + `tag` gives exactly `[tag]`. That holds exactly when `tag`
/// is 2–24 characters of `[a-z0-9_-]` with at least one letter and doesn't end in `-` or `_`
/// (then the run is the whole tag and nothing follows it); checked without allocating, since
/// the suggestions filter a whole snapshot range with it. A unit test checks the equivalence.
pub fn is_tag(tag: &str) -> bool {
    let b = tag.as_bytes();
    (TAG_MIN..=TAG_MAX).contains(&b.len())
        && b.iter()
            .all(|&c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-' || c == b'_')
        && b.iter().any(u8::is_ascii_lowercase)
        && !matches!(b[b.len() - 1], b'-' | b'_')
}

// ---------------------------------------------------------------------------
// Write hook
// ---------------------------------------------------------------------------

/// Store the #tags of a new post's `body`, inside its transaction (after its insert). Nothing
/// runs when the body has no candidates.
pub async fn store(tx: &mut SqliteConnection, post_id: &str, body: &str) -> sqlx::Result<()> {
    let tags = parse(body);
    if tags.is_empty() {
        return Ok(());
    }
    // Tags are `[a-z0-9_-]` only, so this can't fail; bound as one value, never spliced.
    let json = serde_json::to_string(&tags).unwrap_or_else(|_| "[]".into());
    sqlx::query(POST_TAGS_INSERT_SQL)
        .bind(post_id)
        .bind(json)
        .execute(&mut *tx)
        .await?;
    Ok(())
}

/// Replace a post's #tags with those of its new `body`, inside its edit transaction (only when
/// the body changed). The rows keep the post's `created_at`, so the post keeps its place.
pub async fn restore_for_edit(
    tx: &mut SqliteConnection,
    post_id: &str,
    body: &str,
) -> sqlx::Result<()> {
    sqlx::query(POST_TAGS_CLEAR_SQL)
        .bind(post_id)
        .execute(&mut *tx)
        .await?;
    store(tx, post_id, body).await?;
    // F059: the post's `tag_activity` rows follow its new tags (same event id, so it keeps its
    // place in followers' feeds). A failure fails the edit, as the `post_tags` write does.
    crate::activity::sync_post_tag_activity(tx, post_id).await
}

// ---------------------------------------------------------------------------
// Startup backfill (spec § 0.7)
// ---------------------------------------------------------------------------

/// One [`BACKFILL_BATCH_SQL`] page: `(post id, body)` after `after`, in primary-key order.
pub async fn read_batch(state: &AppState, after: &str) -> sqlx::Result<Vec<(String, String)>> {
    sqlx::query_as(BACKFILL_BATCH_SQL)
        .bind(after)
        .bind(BACKFILL_BATCH)
        .fetch_all(&state.db)
        .await
}

/// Tag one batch read by [`read_batch`]: one `BEGIN IMMEDIATE` transaction running
/// [`POST_TAGS_BACKFILL_SQL`] for each body with candidates (none when no body has any).
/// Returns the number of posts that gained rows. A post whose body changed since the read gets
/// nothing (the body guard), and rows already written are kept (`OR IGNORE`). F059: each post
/// that gained rows also gets its `tag_activity` rows (`TAG_ACTIVITY_POST_FILL_SQL`).
pub async fn tag_batch(state: &AppState, rows: &[(String, String)]) -> sqlx::Result<usize> {
    let work: Vec<(&str, &str, String)> = rows
        .iter()
        .filter(|(_, body)| body.contains('#'))
        .filter_map(|(id, body)| {
            let tags = parse(body);
            (!tags.is_empty()).then(|| {
                let json = serde_json::to_string(&tags).unwrap_or_else(|_| "[]".into());
                (id.as_str(), body.as_str(), json)
            })
        })
        .collect();
    if work.is_empty() {
        return Ok(0);
    }
    let mut tagged = 0;
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    for (id, body, json) in work {
        let added = sqlx::query(POST_TAGS_BACKFILL_SQL)
            .bind(id)
            .bind(json)
            .bind(body)
            .execute(&mut *tx)
            .await?
            .rows_affected();
        if added > 0 {
            tagged += 1;
            // F059: the post's `tag_activity` rows, in the same transaction.
            sqlx::query(crate::activity::TAG_ACTIVITY_POST_FILL_SQL)
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
    }
    tx.commit().await?;
    Ok(tagged)
}

/// [`backfill`], also returning how long each batch's [`tag_batch`] took (the cost test's
/// per-transaction budget). Batches without candidates open no transaction and aren't timed.
pub async fn backfill_timed(state: &AppState) -> anyhow::Result<(usize, Vec<Duration>)> {
    let done: Option<i64> = sqlx::query_scalar(BACKFILL_DONE_SQL)
        .bind(BACKFILL_NAME)
        .fetch_optional(&state.db)
        .await?;
    if done.is_some() {
        return Ok((0, Vec::new()));
    }
    let mut tagged = 0;
    let mut times = Vec::new();
    let mut after = String::new();
    loop {
        let rows = read_batch(state, &after).await?;
        let has_work = rows
            .iter()
            .any(|(_, body)| body.contains('#') && !parse(body).is_empty());
        let start = Instant::now();
        tagged += tag_batch(state, &rows).await?;
        if has_work {
            times.push(start.elapsed());
        }
        let full = rows.len() as i64 == BACKFILL_BATCH;
        if let Some((last, _)) = rows.last() {
            after.clone_from(last);
        }
        if !full {
            break;
        }
        tokio::task::yield_now().await;
    }
    sqlx::query(BACKFILL_MARK_SQL)
        .bind(BACKFILL_NAME)
        .bind(now_rfc3339())
        .execute(&state.db)
        .await?;
    tracing::info!(posts = tagged, "F054 backfill: post tags filled");
    Ok((tagged, times))
}

/// Tag every post written before F054 (spec § 0.7), unless `backfills` already has
/// [`BACKFILL_NAME`] (then 0 at once). Walks `posts` in primary-key order, [`BACKFILL_BATCH`] at
/// a time, one write transaction per batch with a `yield_now` between batches, then marks the
/// job done. Returns the number of posts that gained rows. Idempotent: an interrupted walk is
/// simply repeated at the next start.
pub async fn backfill(state: &AppState) -> anyhow::Result<usize> {
    Ok(backfill_timed(state).await?.0)
}

/// Spawn [`backfill`] in the background at startup (the F009 pattern). An error stops it and is
/// logged at `warn`; the next start walks again.
pub fn spawn_backfill(state: &AppState) -> tokio::task::JoinHandle<()> {
    let state = state.clone();
    tokio::spawn(async move {
        if let Err(e) = backfill(&state).await {
            tracing::warn!(error = %e, "F054 backfill failed; retried at next start");
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cands(body: &str) -> Vec<String> {
        parse(body)
    }

    /// Spec § 0.1 "Shared vectors", verbatim (the client's `hashtags.test.ts` has the same).
    #[test]
    fn shared_vectors() {
        let l24 = "abcdefghijklmnopqrstuvwx";
        assert_eq!(l24.len(), 24);
        let l25 = format!("{l24}y");
        let cases: Vec<(String, Vec<&str>)> = vec![
            ("#puzzle games".into(), vec!["puzzle"]),
            ("Love #Puzzle and #PUZZLE".into(), vec!["puzzle"]),
            (
                "#pixel-art #tower_defense".into(),
                vec!["pixel-art", "tower_defense"],
            ),
            ("#rpg. #rpg- #rpg_".into(), vec!["rpg"]),
            ("#rpg--x".into(), vec!["rpg--x"]),
            ("#1 fan, issue #12, #2048".into(), vec![]),
            ("#2d".into(), vec!["2d"]),
            ("#a #-- #__".into(), vec![]),
            (format!("#{l24}"), vec![l24]),
            (format!("#{l25}"), vec![]),
            (format!("#{l24}--"), vec![l24]),
            ("C# and F#, a#b ##tag".into(), vec![]),
            ("#tag#two #mia@example.com".into(), vec![]),
            ("https://x.io/#tag (https://x.io)#tag".into(), vec![]),
            (
                "(#one) \"#two\" '#three' [#four] {#five} <#six>".into(),
                vec!["one", "two", "three", "four", "five"],
            ),
            ("#café #rätsel #パズル".into(), vec![]),
            ("#puzzle😀".into(), vec!["puzzle"]),
            ("😀 #puzzle".into(), vec!["puzzle"]),
            ("line\n#tag".into(), vec!["tag"]),
            ("a\u{A0}#tag".into(), vec!["tag"]),
            ("a\u{3000}#tag".into(), vec!["tag"]),
            ("a\t#tag".into(), vec![]),
            ("@mia #mia".into(), vec!["mia"]),
            (
                "#aa #bb #cc #dd #ee #ff #aa".into(),
                vec!["aa", "bb", "cc", "dd", "ee"],
            ),
        ];
        for (body, want) in cases {
            assert_eq!(cands(&body), want, "{body:?}");
        }
    }

    #[test]
    fn token_indices_and_boundaries() {
        // Char indices: the emoji is one `char` (two UTF-16 units on the client).
        assert_eq!(tokens("😀 #puzzle"), vec![(2, 9, "puzzle".to_string())]);
        assert_eq!(tokens("#puzzle😀"), vec![(0, 7, "puzzle".to_string())]);
        // `end` is one past the name, without the trailing `-`/`_`; the name is as typed.
        assert_eq!(tokens("#Rpg-- x"), vec![(0, 4, "Rpg".to_string())]);
        // Every occurrence of a candidate is a token.
        assert_eq!(
            tokens("#puzzle and #Puzzle")
                .iter()
                .map(|t| t.0)
                .collect::<Vec<_>>(),
            [0, 12]
        );
        // U+00D7 and U+00F7 end a run like punctuation; other Latin letters don't.
        assert_eq!(cands("#rpg×"), ["rpg"]);
        assert_eq!(cands("#rpg÷2"), ["rpg"]);
        assert!(cands("#rpgÀ").is_empty());
        assert!(cands("#rpgɏ").is_empty());
        assert_eq!(cands("#rpgɐ"), ["rpg"]);
        // Tab and other whitespace aren't boundaries.
        assert!(cands("a\t#tag").is_empty());
        assert!(cands("a\r#tag").is_empty());
        // Look-alikes: a Cyrillic letter ends the run at once.
        assert!(cands("#рuzzle").is_empty());
        // A URL word anywhere hides every # in it; the next word is fine.
        assert_eq!(cands("see http://x.io/#a #ok"), ["ok"]);
        assert!(tokens("").is_empty());
        assert!(tokens("no tags here").is_empty());
    }

    #[test]
    fn is_tag_rules() {
        for t in ["puzzle", "pixel-art", "2d", "tower_defense", "rpg--x"] {
            assert!(is_tag(t), "{t}");
        }
        let l25 = "a".repeat(25);
        for t in [
            "tower defense",
            "Puzzle",
            "rpg-",
            "1",
            "a",
            "é",
            l25.as_str(),
            "",
            "#puzzle",
            "12",
            "puzzle!",
        ] {
            assert!(!is_tag(t), "{t}");
        }
        assert!(is_tag(&"a".repeat(24)));
    }

    /// `is_tag` is exactly "parsing `#` + tag gives `[tag]`" (API § F054 "Valid tag name").
    #[test]
    fn is_tag_matches_the_parse_definition() {
        let by_parse = |t: &str| {
            let p = parse(&format!("#{t}"));
            p.len() == 1 && p[0] == t
        };
        let alphabet = ['a', 'Z', '1', '-', '_', ' ', '#', '@', 'é', '×', '.', 'k'];
        let mut inputs: Vec<String> = vec![String::new()];
        for len in 1..=3 {
            let mut next = Vec::new();
            for s in inputs.iter().filter(|s| s.chars().count() == len - 1) {
                for c in alphabet {
                    next.push(format!("{s}{c}"));
                }
            }
            inputs.extend(next);
        }
        for t in [
            "a",
            "K",
            "puzzle",
            "Puzzle",
            "pixel-art",
            "x://y",
            "rpg--x",
            "a b",
        ] {
            for n in [1, 12, 23, 24, 25] {
                inputs.push(t.repeat(n));
            }
        }
        inputs.push("é".repeat(3));
        inputs.push("pуzzle".into());
        for t in &inputs {
            assert_eq!(is_tag(t), by_parse(t), "{t:?}");
        }
    }

    #[test]
    fn tag_max_is_the_game_tag_limit() {
        assert_eq!(TAG_MAX, crate::routes::games::TAG_LEN_MAX);
    }
}
