//! Review 13 M1: periodic in-memory snapshot of the F032 `GET /api/collections` list.
//!
//! Before, every request counted the eligible collections (`total`) with a correlated
//! published-game count per public collection, and deep pages walked the same filter up to
//! their offset: linear in public collections (REVIEW-2026-12-10-13 M1, about 50 ms at 30,000).
//!
//! Now one refresh runs that filter once and keeps only the eligible collection ids, in the
//! list order (`updated_at DESC, id DESC`). A request:
//! - takes `total` from the snapshot and slices its page of ids (nothing for an out-of-range
//!   page);
//! - reads those collections (at most 48) by primary key, re-checking the full eligibility
//!   rule live ([`crate::routes::collections::explore_page_sql`]), so a collection made private,
//!   deleted or left with fewer than 3 published games is never served;
//! - returns them in snapshot order, then reads `gameCount`/`coverUrls` and the owner live.
//!
//! Staleness (at most one `CREATORS_TTL_SECS` plus a refresh): a newly eligible collection, a
//! new `updatedAt` order and `total` wait for the next refresh; a page can come back shorter
//! than `perPage` when one of its collections stopped qualifying since the refresh. Titles,
//! descriptions, owners and counts are always live. Freshness, backoff and the "never built"
//! 503 are shared with the creators snapshot ([`crate::snapshot`]).

//!
//! F040 (F042b): the snapshot also keeps each collection's owner id, so a signed-in viewer's
//! blocked curators are skipped in Rust ([`ExploreSnapshot::page_excluding`]) and `total` drops
//! by their entries ([`ExploreSnapshot::count_owned_by`]). Owners never change, so the
//! exclusion is exact for every row in the snapshot.

use std::collections::HashSet;

use sqlx::SqlitePool;

use crate::routes::collections::explore_rows_sql;
use crate::snapshot::{Snapshot, SnapshotCache};

/// Eligible collection ids in list order, with (F040) their owners.
#[derive(Debug, Default, Clone)]
pub struct ExploreSnapshot {
    ids: Vec<String>,
    /// Parallel to `ids`.
    owners: Vec<String>,
}

impl ExploreSnapshot {
    /// A snapshot without owner ids (every collection reads as owned by nobody, so
    /// [`Self::page_excluding`] excludes nothing).
    pub fn from_ids(ids: Vec<String>) -> Self {
        let owners = vec![String::new(); ids.len()];
        Self { ids, owners }
    }

    /// F040: `(collection id, owner id)` pairs in list order.
    pub fn from_rows(rows: Vec<(String, String)>) -> Self {
        let (ids, owners) = rows.into_iter().unzip();
        Self { ids, owners }
    }

    /// The F032 `total`.
    pub fn len(&self) -> usize {
        self.ids.len()
    }

    pub fn is_empty(&self) -> bool {
        self.ids.is_empty()
    }

    /// One page of ids (`offset` and `limit` are clamped to the snapshot).
    pub fn page(&self, offset: i64, limit: i64) -> &[String] {
        let start = usize::try_from(offset.max(0))
            .unwrap_or(usize::MAX)
            .min(self.ids.len());
        let len = usize::try_from(limit.max(0)).unwrap_or(usize::MAX);
        let end = start.saturating_add(len).min(self.ids.len());
        &self.ids[start..end]
    }

    /// F040: like [`Self::page`], but walking the order without the collections owned by
    /// `excluded` (the viewer's blocks), so `offset` counts only the rows the viewer sees. One
    /// pass; nothing is allocated beyond the page.
    pub fn page_excluding(
        &self,
        offset: i64,
        limit: i64,
        excluded: &HashSet<String>,
    ) -> Vec<String> {
        let start = usize::try_from(offset.max(0)).unwrap_or(usize::MAX);
        let len = usize::try_from(limit.max(0)).unwrap_or(usize::MAX);
        self.ids
            .iter()
            .zip(&self.owners)
            .filter(|(_, owner)| !excluded.contains(*owner))
            .skip(start)
            .take(len)
            .map(|(id, _)| id.clone())
            .collect()
    }

    /// F040: how many entries are owned by `owners` (the explore `total` is
    /// `len() - count_owned_by(blocked)`). One pass.
    pub fn count_owned_by(&self, owners: &HashSet<String>) -> usize {
        self.owners.iter().filter(|o| owners.contains(*o)).count()
    }
}

/// Compute the snapshot (one statement: [`explore_rows_sql`]).
pub async fn load(db: &SqlitePool) -> sqlx::Result<ExploreSnapshot> {
    let rows: Vec<(String, String)> = sqlx::query_as(&explore_rows_sql()).fetch_all(db).await?;
    Ok(ExploreSnapshot::from_rows(rows))
}

impl Snapshot for ExploreSnapshot {
    const NAME: &'static str = "collections";

    fn load(db: &SqlitePool) -> impl std::future::Future<Output = sqlx::Result<Self>> + Send {
        load(db)
    }
}

/// The explore-collections snapshot (in `AppState`).
pub type ExploreCache = SnapshotCache<ExploreSnapshot>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paging_is_clamped() {
        let s = ExploreSnapshot::from_ids(vec!["a".into(), "b".into(), "c".into()]);
        assert_eq!(s.len(), 3);
        assert_eq!(s.page(0, 2), ["a", "b"]);
        assert_eq!(s.page(2, 2), ["c"]);
        assert!(s.page(3, 2).is_empty());
        assert!(s.page(i64::MAX, i64::MAX).is_empty());
        assert_eq!(s.page(1, i64::MAX), ["b", "c"]);
        assert!(s.page(0, 0).is_empty());
        assert!(ExploreSnapshot::default().is_empty());
    }

    fn set(v: &[&str]) -> HashSet<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    /// c0..c9; owners: c1, c2 by b1; c5 by b2; c9 by b3; the rest by others.
    fn sample() -> ExploreSnapshot {
        let owner = |i: usize| match i {
            1 | 2 => "b1".to_string(),
            5 => "b2".to_string(),
            9 => "b3".to_string(),
            i => format!("o{i}"),
        };
        ExploreSnapshot::from_rows((0..10).map(|i| (format!("c{i}"), owner(i))).collect())
    }

    #[test]
    fn page_excluding_skips_blocked_owners() {
        let s = sample();
        let blocked = set(&["b1", "b2", "b3", "nobody"]);
        // Visible order: c0 c3 c4 c6 c7 c8.
        assert_eq!(s.page_excluding(0, 2, &blocked), ["c0", "c3"]);
        // Offsets count visible rows only, across excluded ones.
        assert_eq!(s.page_excluding(2, 2, &blocked), ["c4", "c6"]);
        // The last page is short.
        assert_eq!(s.page_excluding(4, 4, &blocked), ["c7", "c8"]);
        assert!(s.page_excluding(6, 2, &blocked).is_empty());
        assert!(s.page_excluding(i64::MAX, i64::MAX, &blocked).is_empty());
        assert!(s.page_excluding(0, 0, &blocked).is_empty());
        assert_eq!(s.count_owned_by(&blocked), 4);
        assert_eq!(s.len() - s.count_owned_by(&blocked), 6);
    }

    #[test]
    fn page_excluding_everything_and_nothing() {
        let s = sample();
        let all: HashSet<String> = (0..10)
            .map(|i| match i {
                1 | 2 => "b1".to_string(),
                5 => "b2".to_string(),
                9 => "b3".to_string(),
                i => format!("o{i}"),
            })
            .collect();
        assert!(s.page_excluding(0, 48, &all).is_empty());
        assert_eq!(s.count_owned_by(&all), 10);
        // An empty set: the same as `page`.
        let none = HashSet::new();
        assert_eq!(s.page_excluding(3, 4, &none), s.page(3, 4));
        assert_eq!(s.page_excluding(0, 48, &none), s.page(0, 48));
        assert_eq!(s.count_owned_by(&none), 0);
        // Owners unknown (`from_ids`): nothing is excluded.
        let bare = ExploreSnapshot::from_ids(vec!["a".into(), "b".into()]);
        assert_eq!(bare.page_excluding(0, 5, &set(&["b1"])), ["a", "b"]);
        assert_eq!(bare.count_owned_by(&set(&["b1"])), 0);
    }
}
