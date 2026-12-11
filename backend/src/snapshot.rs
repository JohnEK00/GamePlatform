//! Shared machinery for the periodic in-memory snapshots behind the discover endpoints:
//! - review 12 M1: [`crate::creators_snapshot`] (`GET /api/creators`, `/api/creators/spotlight`);
//! - review 13 M1: [`crate::collections_snapshot`] (`GET /api/collections`);
//! - review 14 M1: [`crate::tags_snapshot`] (`GET /api/tags`, the unfiltered tags index).
//!
//! All refresh every `CREATORS_TTL_SECS` (the same pattern as F003 [`crate::trending`]):
//! - TTL > 0: built once at startup ([`crate::AppState::new`]), then by one background task
//!   every TTL ([`crate::creators_snapshot::spawn_refresh`]). Requests only clone the `Arc`.
//! - TTL = 0: no background task; every read rebuilds inline first (tests, development).
//! - Refreshes are single flight. A failed refresh keeps the previous snapshot, is logged,
//!   counts in [`SnapshotCache::failure_count`] and starts a [`FAILURE_BACKOFF`] during which
//!   reads do not retry inline; the background task retries after `min(TTL, FAILURE_BACKOFF)`.
//! - Review 13 L3: when no snapshot was ever built (the startup build failed), a read tries
//!   one inline build (single flight, not during the backoff). If there is still no snapshot,
//!   the read fails with 503 `unavailable` and `Retry-After` = the rest of the backoff, instead
//!   of serving an empty list as a 200.

use std::future::Future;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use sqlx::SqlitePool;

use crate::error::{AppError, AppResult};
pub use crate::trending::FAILURE_BACKOFF;

/// A value computed from the database by one refresh.
pub trait Snapshot: Send + Sync + Sized + 'static {
    /// The list's name in logs and in the 503 message ("creators", "collections").
    const NAME: &'static str;

    fn load(db: &SqlitePool) -> impl Future<Output = sqlx::Result<Self>> + Send;
}

struct Inner<T> {
    snapshot: RwLock<Option<Arc<T>>>,
    last: Mutex<Option<Instant>>,
    last_failure: Mutex<Option<Instant>>,
    flight: tokio::sync::Mutex<()>,
    refreshes: AtomicU64,
    failures: AtomicU64,
}

/// One process-wide snapshot (in `AppState`), cheap to clone.
pub struct SnapshotCache<T> {
    inner: Arc<Inner<T>>,
}

impl<T> Clone for SnapshotCache<T> {
    fn clone(&self) -> Self {
        Self {
            inner: Arc::clone(&self.inner),
        }
    }
}

impl<T> Default for SnapshotCache<T> {
    fn default() -> Self {
        Self {
            inner: Arc::new(Inner {
                snapshot: RwLock::new(None),
                last: Mutex::new(None),
                last_failure: Mutex::new(None),
                flight: tokio::sync::Mutex::new(()),
                refreshes: AtomicU64::new(0),
                failures: AtomicU64::new(0),
            }),
        }
    }
}

pub(crate) fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

/// The background loop's next sleep: the TTL after a success, `min(TTL, FAILURE_BACKOFF)`
/// after a failure.
pub fn next_wait(ok: bool, ttl: Duration) -> Duration {
    if ok { ttl } else { ttl.min(FAILURE_BACKOFF) }
}

/// Whole seconds (at least 1) until `backoff` has passed since `failed_at`.
fn retry_after_secs(failed_at: Option<Instant>, backoff: Duration) -> u64 {
    let left = failed_at.map_or(Duration::ZERO, |t| backoff.saturating_sub(t.elapsed()));
    left.as_secs() + u64::from(left.subsec_nanos() > 0)
}

impl<T: Snapshot> SnapshotCache<T> {
    pub fn new() -> Self {
        Self::default()
    }

    /// Successful refreshes since startup (observability and tests).
    pub fn refresh_count(&self) -> u64 {
        self.inner.refreshes.load(Ordering::Relaxed)
    }

    /// Failed refreshes since startup.
    pub fn failure_count(&self) -> u64 {
        self.inner.failures.load(Ordering::Relaxed)
    }

    /// The current snapshot (`None` before the first successful refresh).
    pub fn current(&self) -> Option<Arc<T>> {
        self.inner
            .snapshot
            .read()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    fn set(&self, s: T) {
        *self
            .inner
            .snapshot
            .write()
            .unwrap_or_else(|p| p.into_inner()) = Some(Arc::new(s));
    }

    fn is_fresh(&self, ttl: Duration) -> bool {
        lock(&self.inner.last).is_some_and(|t| t.elapsed() < ttl)
    }

    /// `true` for [`FAILURE_BACKOFF`] after a failed refresh.
    pub fn in_backoff(&self) -> bool {
        lock(&self.inner.last_failure).is_some_and(|t| t.elapsed() < FAILURE_BACKOFF)
    }

    /// Rebuild now (single flight with any other caller). Returns `true` on success; a failure
    /// is logged, keeps the previous snapshot and starts the backoff. Tests call this to force
    /// a refresh.
    pub async fn refresh_now(&self, db: &SqlitePool) -> bool {
        let _flight = self.inner.flight.lock().await;
        self.run_locked(db).await
    }

    async fn run_locked(&self, db: &SqlitePool) -> bool {
        match T::load(db).await {
            Ok(s) => {
                self.set(s);
                *lock(&self.inner.last) = Some(Instant::now());
                *lock(&self.inner.last_failure) = None;
                self.inner.refreshes.fetch_add(1, Ordering::Relaxed);
                true
            }
            Err(e) => {
                *lock(&self.inner.last_failure) = Some(Instant::now());
                self.inner.failures.fetch_add(1, Ordering::Relaxed);
                tracing::warn!(
                    snapshot = T::NAME,
                    error = %e,
                    "snapshot refresh failed; serving the previous snapshot"
                );
                false
            }
        }
    }

    /// Rebuild when older than `ttl` (or never built), unless in backoff. Concurrent callers
    /// wait for the running rebuild and re-check.
    pub async fn ensure_fresh_with(&self, db: &SqlitePool, ttl: Duration) {
        if self.is_fresh(ttl) || self.in_backoff() {
            return;
        }
        let _flight = self.inner.flight.lock().await;
        if self.is_fresh(ttl) || self.in_backoff() {
            return;
        }
        self.run_locked(db).await;
    }

    /// Replace the current snapshot with `f(current)` when `f` returns `Some`, after any
    /// running refresh has finished (so that refresh can't store older data afterwards). The
    /// refresh time is unchanged. Review 13 L2: moderation patches.
    pub async fn patch(&self, f: impl FnOnce(&T) -> Option<T>) {
        let _flight = self.inner.flight.lock().await;
        if let Some(next) = self.current().and_then(|cur| f(&cur)) {
            self.set(next);
        }
    }

    /// Request-path read with refresh cadence `ttl` (`CREATORS_TTL_SECS`): with `ttl = 0`
    /// rebuild inline first; otherwise use the snapshot as it is, built inline only if none
    /// exists yet. Review 13 L3: 503 `unavailable` with `Retry-After` when no snapshot could
    /// be built at all.
    pub async fn read(&self, db: &SqlitePool, ttl: Duration) -> AppResult<Arc<T>> {
        if ttl.is_zero() {
            self.ensure_fresh_with(db, Duration::ZERO).await;
        } else if self.current().is_none() {
            self.ensure_fresh_with(db, ttl).await;
        }
        self.current().ok_or_else(|| {
            let retry_after =
                retry_after_secs(*lock(&self.inner.last_failure), FAILURE_BACKOFF).max(1);
            AppError::Unavailable {
                message: format!(
                    "The {} list is temporarily unavailable; try again in {retry_after} seconds",
                    T::NAME
                ),
                retry_after,
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn background_wait_after_success_and_failure() {
        let ttl = Duration::from_secs(600);
        assert_eq!(next_wait(true, ttl), ttl);
        assert_eq!(next_wait(false, ttl), FAILURE_BACKOFF);
        let short = Duration::from_secs(5);
        assert_eq!(next_wait(false, short), short);
    }

    #[test]
    fn retry_after_rounds_up() {
        let b = Duration::from_secs(60);
        assert_eq!(retry_after_secs(None, b), 0);
        let now = Instant::now();
        let s = retry_after_secs(Some(now), b);
        assert!((59..=60).contains(&s), "{s}");
        let past = now.checked_sub(Duration::from_secs(120));
        if past.is_some() {
            assert_eq!(retry_after_secs(past, b), 0);
        }
    }
}
