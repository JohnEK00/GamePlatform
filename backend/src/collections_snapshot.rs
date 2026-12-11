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

use sqlx::SqlitePool;

use crate::routes::collections::explore_ids_sql;
use crate::snapshot::{Snapshot, SnapshotCache};

/// Eligible collection ids in list order.
#[derive(Debug, Default, Clone)]
pub struct ExploreSnapshot {
    ids: Vec<String>,
}

impl ExploreSnapshot {
    pub fn from_ids(ids: Vec<String>) -> Self {
        Self { ids }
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
}

/// Compute the snapshot (one statement: [`explore_ids_sql`]).
pub async fn load(db: &SqlitePool) -> sqlx::Result<ExploreSnapshot> {
    let ids: Vec<String> = sqlx::query_scalar(&explore_ids_sql()).fetch_all(db).await?;
    Ok(ExploreSnapshot::from_ids(ids))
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
}
