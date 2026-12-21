//! F049: full-text candidate indexes for game and collection search (docs/ARCHITECTURE.md
//! § F049 additions, spec `docs/features/F049-search-fts-and-query-costs.md` § 0.2–0.7).
//!
//! `games_fts(title, description, tags)` and `collections_fts(title, description)` (migration
//! `0035_f049.sql`) are FTS5 tables with the `trigram case_sensitive 0` tokenizer, keyed by the
//! base table's `rowid` and kept in sync by triggers. They only produce **candidates**: every
//! statement that uses them still checks each candidate row with the unchanged F033 `LIKE`
//! predicate, so results, orders, totals and capped counts are identical to the `LIKE`-only
//! statements.
//!
//! Why the candidates are a superset of the `LIKE` matches: `LIKE` matches when the text contains
//! `q`, comparing ASCII letters case-insensitively and every other character exactly. The
//! trigram tokenizer folds the text and the query with one per-character function that maps each
//! ASCII letter to its lowercase, so the folded text contains the folded query, and the phrase's
//! trigrams occur at consecutive positions. The tags branch matches `q.to_lowercase()`, the same
//! string today's tag pattern is built from (`İ` lowercases to `i̇`, which the fold of `İ` is not).
//!
//! Terms of fewer than [`FTS_MIN_CHARS`] code points, or containing U+0000 (which would end the
//! FTS query string early), are not [`eligible`]: those searches run today's `LIKE` statements.
//! Nor are terms over [`FTS_MAX_CHARS`] (the routes already answer 400 for those).
//!
//! [`check_and_repair`] runs at startup (`AppState::new`): a `VACUUM` may renumber the rowids of
//! tables without an `INTEGER PRIMARY KEY`, and a restored backup or a manual edit can leave the
//! tables out of step.

use sqlx::SqlitePool;

/// Trigram matching needs at least this many code points.
pub const FTS_MIN_CHARS: usize = 3;

/// Longest term that may use the FTS tables (review 17 M1, defence in depth): every code point
/// becomes one trigram term of the phrase, so the routes' `q` cap
/// ([`crate::routes::search::SEARCH_Q_MAX`]) is enforced here too.
pub const FTS_MAX_CHARS: usize = crate::routes::search::SEARCH_Q_MAX;

/// Whether a search term can use the FTS tables: [`FTS_MIN_CHARS`] to [`FTS_MAX_CHARS`] code
/// points and no U+0000.
pub fn eligible(term: &str) -> bool {
    !term.contains('\0')
        && (FTS_MIN_CHARS..=FTS_MAX_CHARS).contains(&term.chars().take(FTS_MAX_CHARS + 1).count())
}

/// An FTS5 phrase: `"` + `s` with every `"` doubled + `"`. Inside a phrase every FTS5 operator
/// (`OR`, `NEAR`, `*`, `^`, `:`, `-`, parentheses) is literal text.
pub fn phrase(s: &str) -> String {
    format!("\"{}\"", s.replace('"', "\"\""))
}

/// The games match expression (one bound parameter):
/// `{title description} : "<q>" OR tags : "<q.to_lowercase()>"`.
pub fn games_match(q: &str) -> String {
    format!(
        "{{title description}} : {} OR tags : {}",
        phrase(q),
        phrase(&q.to_lowercase())
    )
}

/// The collections match expression: `"<q>"` (both columns).
pub fn collections_match(q: &str) -> String {
    phrase(q)
}

/// The games FTS `FROM` (without the owner join). `CROSS JOIN` fixes the order and
/// `NOT INDEXED` keeps every `games` index out of the plan while still allowing the rowid probe:
/// the FTS scan, then `g` by rowid.
pub const GAMES_FTS_FROM: &str = "games_fts f CROSS JOIN games g NOT INDEXED ON g.rowid = f.rowid";

/// The collections FTS `FROM` (without the owner join).
pub const COLLECTIONS_FTS_FROM: &str =
    "collections_fts f CROSS JOIN collections c NOT INDEXED ON c.rowid = f.rowid";

/// 1 when `games_fts` is in sync: equal row counts, and every game has an FTS row with its
/// `rowid`, `title` and `description` (`tags` is written by the triggers only and not compared).
pub const FTS_CHECK_GAMES_SQL: &str = "\
    SELECT (SELECT COUNT(*) FROM games) = (SELECT COUNT(*) FROM games_fts) \
       AND NOT EXISTS (SELECT 1 FROM games g \
                       WHERE NOT EXISTS (SELECT 1 FROM games_fts f \
                                         WHERE f.rowid = g.rowid AND f.title = g.title \
                                           AND f.description = g.description))";

/// 1 when `collections_fts` is in sync (as [`FTS_CHECK_GAMES_SQL`]).
pub const FTS_CHECK_COLLECTIONS_SQL: &str = "\
    SELECT (SELECT COUNT(*) FROM collections) = (SELECT COUNT(*) FROM collections_fts) \
       AND NOT EXISTS (SELECT 1 FROM collections c \
                       WHERE NOT EXISTS (SELECT 1 FROM collections_fts f \
                                         WHERE f.rowid = c.rowid AND f.title = c.title \
                                           AND f.description = c.description))";

/// The migration's `games_fts` backfill (after `DELETE FROM games_fts`).
pub const FTS_BACKFILL_GAMES_SQL: &str = "\
    INSERT INTO games_fts (rowid, title, description, tags) \
    SELECT g.rowid, g.title, g.description, \
           COALESCE((SELECT group_concat(t.tag, ' ' ORDER BY t.tag) FROM game_tags t \
                     WHERE t.game_id = g.id), '') \
    FROM games g";

/// The migration's `collections_fts` backfill (after `DELETE FROM collections_fts`).
pub const FTS_BACKFILL_COLLECTIONS_SQL: &str = "\
    INSERT INTO collections_fts (rowid, title, description) \
    SELECT c.rowid, c.title, c.description FROM collections c";

/// What [`check_and_repair`] rebuilt.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FtsRepair {
    pub games: bool,
    pub collections: bool,
}

struct Table {
    name: &'static str,
    base: &'static str,
    check: &'static str,
    backfill: &'static str,
}

const GAMES: Table = Table {
    name: "games_fts",
    base: "games",
    check: FTS_CHECK_GAMES_SQL,
    backfill: FTS_BACKFILL_GAMES_SQL,
};

const COLLECTIONS: Table = Table {
    name: "collections_fts",
    base: "collections",
    check: FTS_CHECK_COLLECTIONS_SQL,
    backfill: FTS_BACKFILL_COLLECTIONS_SQL,
};

/// Startup consistency check (after the migrations, before the snapshot builds). A table that
/// is out of sync is rebuilt in one `BEGIN IMMEDIATE` and logged at `warn` with both row counts.
/// A failed check or rebuild is logged at `error` and never stops the server (searches then
/// still return correct rows, but can miss rows the FTS table lacks). Never returns an error.
pub async fn check_and_repair(db: &SqlitePool) -> FtsRepair {
    FtsRepair {
        games: check_table(db, &GAMES).await,
        collections: check_table(db, &COLLECTIONS).await,
    }
}

/// `true` when the table was rebuilt.
async fn check_table(db: &SqlitePool, t: &Table) -> bool {
    let in_sync = match sqlx::query_scalar::<_, i64>(t.check).fetch_one(db).await {
        Ok(v) => v == 1,
        Err(e) => {
            tracing::error!(table = t.name, error = %e, "FTS consistency check failed");
            return false;
        }
    };
    if in_sync {
        return false;
    }
    let counts = sqlx::query_as::<_, (i64, i64)>(&format!(
        "SELECT (SELECT COUNT(*) FROM {}), (SELECT COUNT(*) FROM {})",
        t.base, t.name
    ))
    .fetch_one(db)
    .await
    .unwrap_or((-1, -1));
    tracing::warn!(
        table = t.name,
        base_rows = counts.0,
        fts_rows = counts.1,
        "FTS table out of sync with its base table; rebuilding"
    );
    match rebuild(db, t).await {
        Ok(()) => true,
        Err(e) => {
            tracing::error!(table = t.name, error = %e, "FTS rebuild failed");
            false
        }
    }
}

async fn rebuild(db: &SqlitePool, t: &Table) -> sqlx::Result<()> {
    let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
    sqlx::query(&format!("DELETE FROM {}", t.name))
        .execute(&mut *tx)
        .await?;
    sqlx::query(t.backfill).execute(&mut *tx).await?;
    tx.commit().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phrase_quotes_everything() {
        assert_eq!(phrase("abc"), "\"abc\"");
        assert_eq!(phrase("say \"hi\""), "\"say \"\"hi\"\"\"");
        assert_eq!(phrase("\""), "\"\"\"\"");
        assert_eq!(phrase(r"a\b"), r#""a\b""#);
        assert_eq!(phrase("100%"), "\"100%\"");
        assert_eq!(phrase("a_b"), "\"a_b\"");
        assert_eq!(phrase("NEAR(a b) OR x*"), "\"NEAR(a b) OR x*\"");
    }

    #[test]
    fn games_match_lowercases_the_tags_branch() {
        assert_eq!(
            games_match("Pixel"),
            "{title description} : \"Pixel\" OR tags : \"pixel\""
        );
        assert_eq!(
            games_match("İSTANBUL"),
            "{title description} : \"İSTANBUL\" OR tags : \"i\u{307}stanbul\""
        );
        assert_eq!(
            games_match("a\"b"),
            "{title description} : \"a\"\"b\" OR tags : \"a\"\"b\""
        );
        assert_eq!(collections_match("Café"), "\"Café\"");
    }

    #[test]
    fn eligibility() {
        assert!(!eligible(""));
        assert!(!eligible("a"));
        assert!(!eligible("ab"));
        assert!(eligible("abc"));
        assert!(!eligible("a\0bc"));
        assert!(eligible("ééé"));
        assert!(!eligible("é"));
        assert!(!eligible("\u{1F600}\u{1F680}"));
        assert!(eligible("\u{1F600}\u{1F680}\u{1F3AE}"));
        assert_eq!(FTS_MIN_CHARS, 3);
        // Review 17 M1: the upper bound, in code points.
        assert_eq!(FTS_MAX_CHARS, 100);
        assert!(eligible(&"a".repeat(100)));
        assert!(!eligible(&"a".repeat(101)));
        assert!(eligible(&"é".repeat(100)));
        assert!(!eligible(&"é".repeat(101)));
        assert!(!eligible(&"pixel ".repeat(60_000)));
    }
}
