//! F050: periodic in-memory snapshot of the tag collections lists of the hot tags
//! (docs/ARCHITECTURE.md § F049 additions, spec § 0.9).
//!
//! `GET /api/tags/{tag}/collections` must aggregate every (published game × collection) pair of
//! the tag to order by `matches`, about 250 ms for the busiest tag at the F036 scale on any
//! connection. For the [`HOT_TAGS`] tags with the most `game_tags` rows (all games, ties by tag
//! ascending), one refresh stores the first [`SNAPSHOT_IDS`] collection ids in list order and
//! the exact `total`. Requests the snapshot covers ([`TagCollectionsSnapshot::window`]) load
//! their rows by primary key (re-checked: public, holding a published game with the tag) and take no search
//! permit; everything else runs the live F036 statements under the search gate.
//!
//! Cadence: built at startup after the tags snapshot, then on every
//! [`TAG_COLLECTIONS_EVERY`]th tick of [`crate::creators_snapshot::spawn_refresh`]. Review 17
//! L1: with `CREATORS_TTL_SECS = 0` it is never built and every request takes the live path.
//! Staleness of `total` and the order: up to one refresh (5 × the TTL plus the refresh time);
//! collections that went private, were deleted or no longer hold a published game with the tag
//! drop out at once (the row re-check, review 17 L2), newly qualifying ones appear at the next
//! refresh.

use std::collections::HashMap;

use sqlx::{Row, SqlitePool};

use crate::routes::tags::tag_collections_snapshot_sql;
use crate::snapshot::{Snapshot, SnapshotCache};

/// Tags kept in the snapshot.
pub const HOT_TAGS: i64 = 16;
/// Collection ids kept per hot tag (40 pages of 12, 80 pages of 6).
pub const SNAPSHOT_IDS: i64 = 480;
/// The snapshot refreshes on every this-many-th creators tick.
pub const TAG_COLLECTIONS_EVERY: u64 = 5;

/// `?1` = [`HOT_TAGS`]: the most used tags (all games), ties by tag. A covering scan of
/// `idx_game_tags_tag_game`, grouped in index order.
pub const HOT_TAGS_SQL: &str = "SELECT tag FROM game_tags INDEXED BY idx_game_tags_tag_game \
     GROUP BY tag ORDER BY COUNT(*) DESC, tag ASC LIMIT ?1";

/// One hot tag's list head.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HotTag {
    /// The first [`SNAPSHOT_IDS`] collection ids in list order.
    pub ids: Vec<String>,
    /// The list's exact `total` at refresh time.
    pub total: i64,
}

#[derive(Debug, Clone, Default)]
pub struct TagCollectionsSnapshot {
    pub tags: HashMap<String, HotTag>,
    /// The hot tags in [`HOT_TAGS_SQL`] order.
    pub order: Vec<String>,
}

impl TagCollectionsSnapshot {
    /// The ids of the page at `offset` (`per_page` long) and the snapshot `total`, when `tag` is
    /// hot and the snapshot covers the request: with `end = min(offset + per_page, total)`,
    /// `offset ≥ total` (an empty page) or `end ≤ ids.len()`. `None`: use the live path.
    pub fn window(&self, tag: &str, offset: i64, per_page: i64) -> Option<(&[String], i64)> {
        let hot = self.tags.get(tag)?;
        let len = i64::try_from(hot.ids.len()).unwrap_or(i64::MAX);
        let offset = offset.max(0);
        let end = offset.saturating_add(per_page.max(0)).min(hot.total);
        if offset < hot.total && end > len {
            return None;
        }
        let start = offset.min(len);
        let stop = end.clamp(start, len);
        // Both are within 0..=len, which came from a usize.
        let (start, stop) = (start as usize, stop as usize);
        Some((&hot.ids[start..stop], hot.total))
    }
}

/// One hot tag's list head ([`tag_collections_snapshot_sql`], `LIMIT` [`SNAPSHOT_IDS`]).
pub async fn load_hot_tag(db: &SqlitePool, tag: &str) -> sqlx::Result<HotTag> {
    let rows = sqlx::query(&tag_collections_snapshot_sql())
        .bind(tag)
        .bind(SNAPSHOT_IDS)
        .fetch_all(db)
        .await?;
    let total = match rows.first() {
        Some(r) => r.try_get::<i64, _>(1)?,
        None => 0,
    };
    let ids = rows
        .iter()
        .map(|r| r.try_get::<String, _>(0))
        .collect::<Result<_, _>>()?;
    Ok(HotTag { ids, total })
}

/// The hot tags ([`HOT_TAGS_SQL`]).
pub async fn hot_tags(db: &SqlitePool) -> sqlx::Result<Vec<String>> {
    sqlx::query_scalar(HOT_TAGS_SQL)
        .bind(HOT_TAGS)
        .fetch_all(db)
        .await
}

/// Compute the snapshot: [`HOT_TAGS_SQL`], then one statement per hot tag, in sequence.
pub async fn load(db: &SqlitePool) -> sqlx::Result<TagCollectionsSnapshot> {
    let order = hot_tags(db).await?;
    let mut tags = HashMap::with_capacity(order.len());
    for tag in &order {
        tags.insert(tag.clone(), load_hot_tag(db, tag).await?);
    }
    Ok(TagCollectionsSnapshot { tags, order })
}

impl Snapshot for TagCollectionsSnapshot {
    const NAME: &'static str = "tag collections";

    fn load(db: &SqlitePool) -> impl std::future::Future<Output = sqlx::Result<Self>> + Send {
        load(db)
    }
}

/// The tag collections snapshot (in `AppState`).
pub type TagCollectionsCache = SnapshotCache<TagCollectionsSnapshot>;

#[cfg(test)]
mod tests {
    use super::*;

    fn snap(tag: &str, n: usize, total: i64) -> TagCollectionsSnapshot {
        let ids: Vec<String> = (0..n).map(|i| format!("c{i}")).collect();
        TagCollectionsSnapshot {
            tags: HashMap::from([(tag.to_string(), HotTag { ids, total })]),
            order: vec![tag.to_string()],
        }
    }

    fn ids(w: Option<(&[String], i64)>) -> Option<(Vec<&str>, i64)> {
        w.map(|(s, t)| (s.iter().map(String::as_str).collect(), t))
    }

    #[test]
    fn window_small_list() {
        let s = snap("puzzle", 5, 5);
        assert_eq!(ids(s.window("puzzle", 0, 2)), Some((vec!["c0", "c1"], 5)));
        assert_eq!(ids(s.window("puzzle", 4, 2)), Some((vec!["c4"], 5)));
        // offset ≥ total: an empty page with the total.
        assert_eq!(ids(s.window("puzzle", 5, 2)), Some((vec![], 5)));
        assert_eq!(ids(s.window("puzzle", 1000, 48)), Some((vec![], 5)));
        // Not hot.
        assert!(s.window("arcade", 0, 12).is_none());
    }

    #[test]
    fn window_edges_with_a_long_list() {
        let n = SNAPSHOT_IDS as usize;
        let s = snap("tag0", n, 30000);
        // end = ids.len(): covered.
        let (page, total) = s.window("tag0", 468, 12).unwrap();
        assert_eq!(page.len(), 12);
        assert_eq!(page[11], "c479");
        assert_eq!(total, 30000);
        // One past the stored ids: live.
        assert!(s.window("tag0", 469, 12).is_none());
        assert!(s.window("tag0", 480, 6).is_none());
        assert!(s.window("tag0", 594, 6).is_none());
        // Past the total: empty, covered.
        assert_eq!(ids(s.window("tag0", 30000, 6)), Some((vec![], 30000)));
        // total = ids.len() exactly.
        let s = snap("tag0", n, n as i64);
        assert_eq!(s.window("tag0", 474, 12).unwrap().0.len(), 6);
        assert_eq!(s.window("tag0", 480, 12).unwrap().0.len(), 0);
    }

    #[test]
    fn window_empty_hot_tag() {
        let s = snap("quiet", 0, 0);
        assert_eq!(ids(s.window("quiet", 0, 12)), Some((vec![], 0)));
        assert_eq!(ids(s.window("quiet", 24, 12)), Some((vec![], 0)));
    }
}
