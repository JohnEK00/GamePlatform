//! Review 14 M1: periodic in-memory snapshot of every tag of a published game with its count.
//!
//! Before, `GET /api/tags` grouped every published game's tags on every home and browse view,
//! and the tags index (`GET /api/search/tags` without `q`) grouped them twice per page (page
//! plus total). One refresh now runs that aggregation once and keeps the result in both orders:
//! - `count`: `count DESC, tag ASC` (`GET /api/tags` takes the first 50);
//! - `name`: `tag ASC`.
//!
//! It serves `GET /api/tags`, the unfiltered tags index (both sorts and `total`) and the
//! unfiltered tags count of `GET /api/search`. A filtered `q` still runs live SQL.
//!
//! Staleness: at most one `CREATORS_TTL_SECS` plus a refresh (a newly published game's tags,
//! or an unpublished game's, show up at the next refresh). It refreshes with the creators and
//! explore snapshots ([`crate::creators_snapshot::spawn_refresh`]) and shares their freshness,
//! backoff and "never built" 503 ([`crate::snapshot`]).

use sqlx::SqlitePool;

use crate::models::TagCount;
use crate::routes::search::{TagSort, tags_all_sql};
use crate::snapshot::{Snapshot, SnapshotCache};

/// `GET /api/tags` returns at most this many tags.
pub const TOP_TAGS: usize = 50;

/// Every `(tag, count)` of published games, in both orders.
#[derive(Debug, Default, Clone)]
pub struct TagsSnapshot {
    /// `count DESC, tag ASC`.
    by_count: Vec<TagCount>,
    /// Indexes into `by_count`, in `tag ASC` order.
    by_name: Vec<usize>,
}

impl TagsSnapshot {
    /// Build from rows in any order. Tags are unique (they come from a `GROUP BY`).
    pub fn from_rows(rows: Vec<(String, i64)>) -> Self {
        let mut by_count: Vec<TagCount> = rows
            .into_iter()
            .map(|(tag, count)| TagCount { tag, count })
            .collect();
        // `String`'s order is byte order, which is SQLite's BINARY collation.
        by_count.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.tag.cmp(&b.tag)));
        let mut by_name: Vec<usize> = (0..by_count.len()).collect();
        by_name.sort_by(|&a, &b| by_count[a].tag.cmp(&by_count[b].tag));
        Self { by_count, by_name }
    }

    /// Distinct tags (the index `total`).
    pub fn len(&self) -> usize {
        self.by_count.len()
    }

    pub fn is_empty(&self) -> bool {
        self.by_count.is_empty()
    }

    /// F041: the count of one tag (exact, byte-wise match), by binary search over `by_name`
    /// (`tag ASC` in byte order).
    pub fn count_of(&self, tag: &str) -> Option<i64> {
        self.by_name
            .binary_search_by(|&i| self.by_count[i].tag.as_str().cmp(tag))
            .ok()
            .map(|pos| self.by_count[self.by_name[pos]].count)
    }

    /// The `GET /api/tags` list.
    pub fn top(&self) -> Vec<TagCount> {
        self.by_count.iter().take(TOP_TAGS).cloned().collect()
    }

    /// One page in `sort` order (`offset` and `limit` are clamped to the snapshot).
    pub fn page(&self, sort: TagSort, offset: i64, limit: i64) -> Vec<TagCount> {
        let start = usize::try_from(offset.max(0)).unwrap_or(usize::MAX);
        let len = usize::try_from(limit.max(0)).unwrap_or(usize::MAX);
        match sort {
            TagSort::Count => self
                .by_count
                .iter()
                .skip(start)
                .take(len)
                .cloned()
                .collect(),
            TagSort::Name => self
                .by_name
                .iter()
                .skip(start)
                .take(len)
                .map(|&i| self.by_count[i].clone())
                .collect(),
        }
    }
}

/// Compute the snapshot (one statement: [`tags_all_sql`]).
pub async fn load(db: &SqlitePool) -> sqlx::Result<TagsSnapshot> {
    let rows: Vec<(String, i64)> = sqlx::query_as(&tags_all_sql()).fetch_all(db).await?;
    Ok(TagsSnapshot::from_rows(rows))
}

impl Snapshot for TagsSnapshot {
    const NAME: &'static str = "tags";

    fn load(db: &SqlitePool) -> impl std::future::Future<Output = sqlx::Result<Self>> + Send {
        load(db)
    }
}

/// The tags snapshot (in `AppState`).
pub type TagsCache = SnapshotCache<TagsSnapshot>;

#[cfg(test)]
mod tests {
    use super::*;

    fn tc(v: &[TagCount]) -> Vec<(&str, i64)> {
        v.iter().map(|t| (t.tag.as_str(), t.count)).collect()
    }

    #[test]
    fn orders_and_paging() {
        let s = TagsSnapshot::from_rows(vec![
            ("puzzle".into(), 2),
            ("arcade".into(), 5),
            ("zen".into(), 2),
            ("b".into(), 2),
            ("Z".into(), 1),
        ]);
        assert_eq!(s.len(), 5);
        assert_eq!(
            tc(&s.page(TagSort::Count, 0, 10)),
            [("arcade", 5), ("b", 2), ("puzzle", 2), ("zen", 2), ("Z", 1)]
        );
        assert_eq!(
            tc(&s.page(TagSort::Name, 0, 10)),
            [("Z", 1), ("arcade", 5), ("b", 2), ("puzzle", 2), ("zen", 2)]
        );
        assert_eq!(tc(&s.page(TagSort::Count, 1, 2)), [("b", 2), ("puzzle", 2)]);
        assert_eq!(tc(&s.page(TagSort::Name, 4, 2)), [("zen", 2)]);
        assert!(s.page(TagSort::Name, 5, 2).is_empty());
        assert!(s.page(TagSort::Count, i64::MAX, i64::MAX).is_empty());
        assert!(s.page(TagSort::Count, -3, 0).is_empty());
        assert_eq!(s.top().len(), 5);
        assert!(TagsSnapshot::default().is_empty());
    }

    #[test]
    fn count_of_finds_exact_tags() {
        let s = TagsSnapshot::from_rows(vec![
            ("puzzle".into(), 3),
            ("arcade".into(), 5),
            ("Z".into(), 1),
            ("a/b".into(), 2),
            ("é".into(), 4),
        ]);
        assert_eq!(s.count_of("puzzle"), Some(3));
        assert_eq!(s.count_of("arcade"), Some(5));
        assert_eq!(s.count_of("Z"), Some(1));
        assert_eq!(s.count_of("a/b"), Some(2));
        assert_eq!(s.count_of("é"), Some(4));
        assert_eq!(s.count_of("z"), None);
        assert_eq!(s.count_of("Puzzle"), None);
        assert_eq!(s.count_of("puzzl"), None);
        assert_eq!(s.count_of(""), None);
        assert_eq!(TagsSnapshot::default().count_of("puzzle"), None);
        let many = TagsSnapshot::from_rows((0..500).map(|i| (format!("t{i}"), i)).collect());
        for i in 0..500 {
            assert_eq!(many.count_of(&format!("t{i}")), Some(i));
        }
    }

    #[test]
    fn top_is_capped() {
        let s = TagsSnapshot::from_rows((0..60).map(|i| (format!("t{i:02}"), i)).collect());
        let top = s.top();
        assert_eq!(top.len(), TOP_TAGS);
        assert_eq!(top[0].tag, "t59");
        assert_eq!(top[49].tag, "t10");
    }
}
