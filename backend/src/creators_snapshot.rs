//! Review 12 M1: periodic in-memory snapshot of the F035 creator rows, serving
//! `GET /api/creators` and the F032 `GET /api/creators/spotlight`.
//!
//! Computing the creator list means one pass over every published game, a follower count per
//! creator and a full sort, which costs tens of milliseconds per request on a large catalogue
//! (REVIEW-2026-11-19-12 M1). Instead, the rows are computed once per refresh with
//! [`crate::routes::creators::creator_sql`], pre-sorted for the three F035 orders and kept in
//! memory behind an `Arc`. Requests clone the `Arc`, slice their page and compute only
//! `isFollowing` for the page's ids (one query).
//!
//! Freshness, single flight, failure backoff and the "never built" 503: see
//! [`crate::snapshot`]. With `CREATORS_TTL_SECS` (default
//! [`crate::config::DEFAULT_CREATORS_TTL_SECS`] = 60) > 0, new creators, new or unpublished
//! games, plays, follower counts and profile changes (name, avatar, banner, bio) show up on
//! these two endpoints after the next refresh, so at most one TTL late. Exception (review 13
//! L2): an admin `clearProfile` patches the user's row at once ([`CreatorsCache::clear_profile`]).
//!
//! Review 13 L1: the spotlight pick is memoised per UTC day ([`CreatorsCache::spotlight_pick`]).

use std::cmp::Ordering as CmpOrdering;
use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use sqlx::{Row, SqlitePool};

use crate::AppState;
use crate::error::AppResult;
use crate::models::{banner_url, user_ref_from_row};
use crate::routes::creators::{Creator, CreatorSort, creator_sql, spotlight_index};
use crate::snapshot::{Snapshot, SnapshotCache, lock, next_wait};
use crate::tag_collections_snapshot::TAG_COLLECTIONS_EVERY;

/// One computed creator row, as served (with `is_following = false`).
#[derive(Debug, Clone)]
pub struct SnapshotRow {
    pub creator: Creator,
    /// `users.username_lower`, the final tie-break of every order.
    pub username_lower: String,
}

/// An immutable snapshot: the rows ordered by user id ascending (the F032 spotlight order),
/// plus the row indexes in each F035 order.
#[derive(Debug, Default, Clone)]
pub struct CreatorsSnapshot {
    rows: Vec<SnapshotRow>,
    popular: Vec<usize>,
    active: Vec<usize>,
    new: Vec<usize>,
}

fn by_name(a: &SnapshotRow, b: &SnapshotRow) -> CmpOrdering {
    a.username_lower.cmp(&b.username_lower)
}

impl CreatorsSnapshot {
    /// Build from rows in any order. The comparisons are the F035 `ORDER BY` strings: SQLite's
    /// default BINARY collation compares UTF-8 bytes, which is Rust's `str` order.
    pub fn from_rows(mut rows: Vec<SnapshotRow>) -> Self {
        rows.sort_by(|a, b| a.creator.user.id.cmp(&b.creator.user.id));
        let order = |cmp: &dyn Fn(&SnapshotRow, &SnapshotRow) -> CmpOrdering| {
            let mut idx: Vec<usize> = (0..rows.len()).collect();
            idx.sort_by(|&a, &b| cmp(&rows[a], &rows[b]));
            idx
        };
        let popular = order(&|a, b| {
            b.creator
                .followers
                .cmp(&a.creator.followers)
                .then(b.creator.plays.cmp(&a.creator.plays))
                .then_with(|| by_name(a, b))
        });
        let active = order(&|a, b| {
            b.creator
                .last_active_at
                .cmp(&a.creator.last_active_at)
                .then_with(|| by_name(a, b))
        });
        let new = order(&|a, b| {
            b.creator
                .first_published_at
                .cmp(&a.creator.first_published_at)
                .then_with(|| by_name(a, b))
        });
        Self {
            rows,
            popular,
            active,
            new,
        }
    }

    /// Number of creators (the F035 `total`, the F032 `N`).
    pub fn len(&self) -> usize {
        self.rows.len()
    }

    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }

    /// One page in `sort` order (`offset` and `limit` are clamped to the snapshot).
    pub fn page(&self, sort: CreatorSort, offset: i64, limit: i64) -> Vec<Creator> {
        let idx = self.order(sort);
        let start = usize::try_from(offset.max(0))
            .unwrap_or(usize::MAX)
            .min(idx.len());
        let len = usize::try_from(limit.max(0)).unwrap_or(usize::MAX);
        idx[start..]
            .iter()
            .take(len)
            .map(|&i| self.rows[i].creator.clone())
            .collect()
    }

    /// F042: like [`Self::page`], but walking the `sort` order without the creators in
    /// `excluded` (the viewer's blocks), so `offset` counts only the rows the viewer sees. One
    /// pass over the order; nothing is allocated beyond the page.
    pub fn page_excluding(
        &self,
        sort: CreatorSort,
        offset: i64,
        limit: i64,
        excluded: &HashSet<String>,
    ) -> Vec<Creator> {
        let start = usize::try_from(offset.max(0)).unwrap_or(usize::MAX);
        let len = usize::try_from(limit.max(0)).unwrap_or(usize::MAX);
        self.order(sort)
            .iter()
            .map(|&i| &self.rows[i].creator)
            .filter(|c| !excluded.contains(&c.user.id))
            .skip(start)
            .take(len)
            .cloned()
            .collect()
    }

    /// F042: how many of `ids` are creators in this snapshot (the creators `total` is
    /// `len() - count_present(blocked)`). Each id counts once.
    pub fn count_present(&self, ids: &HashSet<String>) -> usize {
        ids.iter().filter(|id| self.position(id).is_some()).count()
    }

    fn order(&self, sort: CreatorSort) -> &[usize] {
        match sort {
            CreatorSort::Popular => &self.popular,
            CreatorSort::Active => &self.active,
            CreatorSort::New => &self.new,
        }
    }

    /// The creator at `index` in user-id order (F032 spotlight).
    pub fn by_id_index(&self, index: usize) -> Option<Creator> {
        self.rows.get(index).map(|r| r.creator.clone())
    }

    /// Position of `user_id` in user-id order (`None` when not a creator in this snapshot).
    fn position(&self, user_id: &str) -> Option<usize> {
        self.rows
            .binary_search_by(|r| r.creator.user.id.as_str().cmp(user_id))
            .ok()
    }

    /// The creator with this user id, if they are in the snapshot.
    pub fn by_id(&self, user_id: &str) -> Option<Creator> {
        self.position(user_id).and_then(|i| self.by_id_index(i))
    }

    /// Review 13 L2: a copy with `user_id`'s profile fields cleared as the admin
    /// `clearProfile` action does (display name ← username, no avatar, banner or bio). `None`
    /// when the user isn't in the snapshot. No order depends on these fields.
    fn with_profile_cleared(&self, user_id: &str) -> Option<Self> {
        let i = self.position(user_id)?;
        let mut next = self.clone();
        let c = &mut next.rows[i].creator;
        c.user.display_name = c.user.username.clone();
        c.user.avatar_url = None;
        c.banner_url = None;
        c.bio_excerpt.clear();
        Some(next)
    }
}

impl Snapshot for CreatorsSnapshot {
    const NAME: &'static str = "creators";

    fn load(db: &SqlitePool) -> impl std::future::Future<Output = sqlx::Result<Self>> + Send {
        load(db)
    }
}

/// Compute the snapshot rows (one statement: [`creator_sql`] without a limit).
pub async fn load(db: &SqlitePool) -> sqlx::Result<CreatorsSnapshot> {
    let rows = sqlx::query(&creator_sql(false, "u.id ASC"))
        .bind(-1_i64)
        .bind(0_i64)
        .fetch_all(db)
        .await?;
    let mut out = Vec::with_capacity(rows.len());
    for r in &rows {
        let user = user_ref_from_row(r, "u_")?;
        let banner_ext: Option<String> = r.try_get("banner_ext")?;
        let banner_version: i64 = r.try_get("banner_version")?;
        let bio: Option<String> = r.try_get("bio_excerpt")?;
        out.push(SnapshotRow {
            username_lower: r.try_get("u_username_lower")?,
            creator: Creator {
                banner_url: banner_url(&user.id, banner_ext.as_deref(), banner_version),
                user,
                bio_excerpt: bio.unwrap_or_default(),
                games: r.try_get("games")?,
                plays: r.try_get("plays")?,
                followers: r.try_get("followers")?,
                is_following: false,
                first_published_at: r.try_get("first_pub")?,
                last_active_at: r.try_get("last_act")?,
            },
        });
    }
    Ok(CreatorsSnapshot::from_rows(out))
}

/// Process-wide creator snapshot (in `AppState`): the shared [`SnapshotCache`] (reached
/// through `Deref`: `refresh_now`, `current`, `refresh_count`, `failure_count`, …) plus the
/// review 13 L1 spotlight memo.
#[derive(Clone, Default)]
pub struct CreatorsCache {
    snap: SnapshotCache<CreatorsSnapshot>,
    /// `(UTC day number, user id)` of the day's spotlight pick. In memory only: a restart
    /// forgets it, and the first read after the restart picks again.
    spotlight: Arc<Mutex<Option<(i64, String)>>>,
}

impl std::ops::Deref for CreatorsCache {
    type Target = SnapshotCache<CreatorsSnapshot>;

    fn deref(&self) -> &Self::Target {
        &self.snap
    }
}

impl CreatorsCache {
    pub fn new() -> Self {
        Self::default()
    }

    /// Review 13 L1: the F032 spotlight creator for UTC day `day` from `snap`.
    /// - The first call on day `day` picks index `spotlight_index(day, N)` in user-id order
    ///   and remembers `(day, user id)`.
    /// - Later calls on the same day return that creator (with the snapshot's current row) for
    ///   as long as they are still in the snapshot, whatever happens to `N` or the id order.
    /// - If they have left the snapshot (no published game left), the call picks again with
    ///   the current `N` and remembers the new pick.
    /// - A new day picks again. `None` when there are no creators.
    pub fn spotlight_pick(&self, snap: &CreatorsSnapshot, day: i64) -> Option<Creator> {
        let mut memo = lock(&self.spotlight);
        if let Some((d, id)) = memo.as_ref()
            && *d == day
            && let Some(c) = snap.by_id(id)
        {
            return Some(c);
        }
        if snap.is_empty() {
            return None;
        }
        let index = spotlight_index(day, snap.len() as i64);
        let c = snap.by_id_index(usize::try_from(index).ok()?)?;
        *memo = Some((day, c.user.id.clone()));
        Some(c)
    }

    /// Review 13 L2: after an admin `clearProfile`, clear the user's name, avatar, banner and
    /// bio in the snapshot at once instead of at the next refresh. Waits for a running refresh
    /// first, so that refresh can't put the old values back; any later refresh reads the
    /// cleared row.
    pub async fn clear_profile(&self, user_id: &str) {
        self.snap.patch(|s| s.with_profile_cleared(user_id)).await;
    }
}

/// Request-path read of the creators snapshot (see [`SnapshotCache::read`]): 503
/// `unavailable` with `Retry-After` when no snapshot could ever be built.
pub async fn snapshot(state: &AppState) -> AppResult<Arc<CreatorsSnapshot>> {
    state
        .creators
        .read(&state.db, state.config.creators_ttl)
        .await
}

/// Background refresh of the discover snapshots every `CREATORS_TTL_SECS`: the creators
/// snapshot (then the spotlight memo for the current UTC day), the review 13 M1 explore
/// collections snapshot and the review 14 M1 tags snapshot, plus the F050 tag collections
/// snapshot on every [`TAG_COLLECTIONS_EVERY`]th tick (ticks are counted whatever their
/// outcome). Retries after `min(TTL, FAILURE_BACKOFF)` when any refresh of the tick fails; `None`
/// when the TTL is 0. Startup already built them all in `AppState::new`.
pub fn spawn_refresh(state: &AppState) -> Option<tokio::task::JoinHandle<()>> {
    let ttl = state.config.creators_ttl;
    (!ttl.is_zero()).then(|| {
        let db = state.db.clone();
        let creators = state.creators.clone();
        let explore = state.explore.clone();
        let tags = state.tags.clone();
        let tag_collections = state.tag_collections.clone();
        tokio::spawn(async move {
            let mut wait = ttl;
            let mut tick: u64 = 0;
            loop {
                tokio::time::sleep(wait).await;
                tick = tick.wrapping_add(1);
                let ok = creators.refresh_now(&db).await;
                if let Some(snap) = creators.current() {
                    let day = crate::routes::creators::utc_day_number(chrono::Utc::now());
                    creators.spotlight_pick(&snap, day);
                }
                let ok = explore.refresh_now(&db).await && ok;
                let ok = tags.refresh_now(&db).await && ok;
                let ok = if tick.is_multiple_of(TAG_COLLECTIONS_EVERY) {
                    tag_collections.refresh_now(&db).await && ok
                } else {
                    ok
                };
                wait = next_wait(ok, ttl);
            }
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::UserRef;

    fn row(
        id: &str,
        name: &str,
        followers: i64,
        plays: i64,
        first: &str,
        last: &str,
    ) -> SnapshotRow {
        SnapshotRow {
            username_lower: name.to_string(),
            creator: Creator {
                user: UserRef {
                    id: id.into(),
                    username: name.into(),
                    display_name: name.into(),
                    avatar_url: None,
                },
                banner_url: None,
                bio_excerpt: String::new(),
                games: 1,
                plays,
                followers,
                is_following: false,
                first_published_at: first.into(),
                last_active_at: last.into(),
            },
        }
    }

    fn names(v: &[Creator]) -> Vec<&str> {
        v.iter().map(|c| c.user.username.as_str()).collect()
    }

    #[test]
    fn orders_and_paging() {
        let s = CreatorsSnapshot::from_rows(vec![
            row("c", "carl", 1, 5, "2026-01-03", "2026-02-01"),
            row("a", "anna", 2, 0, "2026-01-01", "2026-02-01"),
            row("b", "bob", 1, 9, "2026-01-03", "2026-03-01"),
        ]);
        assert_eq!(s.len(), 3);
        assert_eq!(
            names(&s.page(CreatorSort::Popular, 0, 10)),
            ["anna", "bob", "carl"]
        );
        assert_eq!(
            names(&s.page(CreatorSort::Active, 0, 10)),
            ["bob", "anna", "carl"]
        );
        assert_eq!(
            names(&s.page(CreatorSort::New, 0, 10)),
            ["bob", "carl", "anna"]
        );
        assert_eq!(names(&s.page(CreatorSort::Popular, 1, 1)), ["bob"]);
        assert!(s.page(CreatorSort::Popular, 3, 10).is_empty());
        assert!(s.page(CreatorSort::Popular, i64::MAX, 10).is_empty());
        assert_eq!(s.by_id_index(0).unwrap().user.id, "a");
        assert_eq!(s.by_id_index(2).unwrap().user.id, "c");
        assert!(s.by_id_index(3).is_none());
        assert!(CreatorsSnapshot::default().is_empty());
        assert_eq!(s.by_id("b").unwrap().user.username, "bob");
        assert!(s.by_id("z").is_none());
    }

    fn snap(ids: &[&str]) -> CreatorsSnapshot {
        CreatorsSnapshot::from_rows(
            ids.iter()
                .map(|id| row(id, id, 0, 0, "2026-01-01", "2026-01-01"))
                .collect(),
        )
    }

    fn pick(c: &CreatorsCache, s: &CreatorsSnapshot, day: i64) -> Option<String> {
        c.spotlight_pick(s, day).map(|c| c.user.id)
    }

    /// Review 13 L1: the pick is kept for the day while the creator stays eligible.
    #[test]
    fn spotlight_memo_per_day() {
        let c = CreatorsCache::new();
        // Day 20797 (2026-12-10): N = 3 → index 20797 mod 3 = 1 → "m".
        let three = snap(&["d", "m", "t"]);
        assert_eq!(pick(&c, &three, 20_797).as_deref(), Some("m"));
        // N grows to 5 and positions shift: a fresh pick would be index 2 = "d".
        let five = snap(&["a", "b", "d", "m", "t"]);
        assert_eq!(spotlight_index(20_797, 5), 2);
        assert_eq!(pick(&c, &five, 20_797).as_deref(), Some("m"));
        // "m" stops being a creator: re-pick from the current snapshot (N = 4 → index 1).
        let without = snap(&["a", "b", "d", "t"]);
        assert_eq!(pick(&c, &without, 20_797).as_deref(), Some("b"));
        // The new pick is remembered too, even when "m" comes back.
        assert_eq!(pick(&c, &five, 20_797).as_deref(), Some("b"));
        // A new day picks again.
        assert_eq!(pick(&c, &five, 20_798).as_deref(), Some("m"));
        // No creators: nothing, and the next non-empty read picks.
        assert_eq!(pick(&c, &CreatorsSnapshot::default(), 20_799), None);
        assert_eq!(pick(&c, &three, 20_799).as_deref(), Some("d"));
    }

    /// F042: paging over an order while skipping excluded creators.
    #[test]
    fn page_excluding_and_count_present() {
        // Popular order is by name here (equal followers and plays): a b c d e f g.
        let s = snap(&["a", "b", "c", "d", "e", "f", "g"]);
        let set = |ids: &[&str]| -> HashSet<String> { ids.iter().map(|s| s.to_string()).collect() };
        let ex = set(&["b", "e", "zz"]);
        assert_eq!(s.count_present(&ex), 2);
        assert_eq!(s.len() - s.count_present(&ex), 5);
        let all = s.page_excluding(CreatorSort::Popular, 0, 10, &ex);
        assert_eq!(names(&all), ["a", "c", "d", "f", "g"]);
        // Pages of 2: offsets count only visible rows, across the excluded ones.
        assert_eq!(
            names(&s.page_excluding(CreatorSort::Popular, 0, 2, &ex)),
            ["a", "c"]
        );
        assert_eq!(
            names(&s.page_excluding(CreatorSort::Popular, 2, 2, &ex)),
            ["d", "f"]
        );
        // The last page is short.
        assert_eq!(
            names(&s.page_excluding(CreatorSort::Popular, 4, 2, &ex)),
            ["g"]
        );
        assert!(s.page_excluding(CreatorSort::Popular, 5, 2, &ex).is_empty());
        assert!(
            s.page_excluding(CreatorSort::Popular, i64::MAX, 2, &ex)
                .is_empty()
        );
        // Everything excluded.
        let every = set(&["a", "b", "c", "d", "e", "f", "g"]);
        assert_eq!(s.count_present(&every), 7);
        assert!(s.page_excluding(CreatorSort::New, 0, 10, &every).is_empty());
        // Nothing excluded matches `page`.
        assert_eq!(
            names(&s.page_excluding(CreatorSort::Active, 1, 3, &HashSet::new())),
            names(&s.page(CreatorSort::Active, 1, 3))
        );
    }

    /// Review 13 L2: the moderation patch clears only the profile fields of one row.
    #[test]
    fn profile_clear_patch() {
        let mut s = snap(&["a", "b"]);
        for r in &mut s.rows {
            r.creator.user.display_name = "Shown".into();
            r.creator.user.avatar_url = Some("/x".into());
            r.creator.banner_url = Some("/y".into());
            r.creator.bio_excerpt = "bio".into();
        }
        let p = s.with_profile_cleared("b").unwrap();
        let b = p.by_id("b").unwrap();
        assert_eq!(b.user.display_name, "b");
        assert!(b.user.avatar_url.is_none() && b.banner_url.is_none());
        assert_eq!(b.bio_excerpt, "");
        assert_eq!(p.by_id("a").unwrap().user.display_name, "Shown");
        assert!(s.with_profile_cleared("zz").is_none());
    }
}
