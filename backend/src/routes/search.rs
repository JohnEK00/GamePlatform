//! F033 search (docs/API.md § F033 additions; SQL in docs/ARCHITECTURE.md § F033 additions):
//! `GET /api/search` (capped counts per result type), `GET /api/search/people`,
//! `GET /api/search/collections` and `GET /api/search/tags` (the tags index when `q` is empty).
//!
//! Every handler checks, in order: `Limit::Search` (429) → `q` → `sort` (tags only) → `page` →
//! `perPage` → the search gate (503, review 14 H1: [`gated`]). All user input is bound; the
//! tier and order SQL are Rust constants.
//!
//! Query plans: joins whose order matters are written as `CROSS JOIN` (which SQLite never
//! reorders), so the plans stay the same once `PRAGMA optimize`/`ANALYZE` statistics exist
//! (review 13 M1). `tests/f033.rs` checks the plans with statistics present.

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex};

use axum::Json;
use axum::extract::State;
use serde::{Deserialize, Serialize};
use sqlx::Row;

use crate::AppState;
use crate::auth::MaybeAuthUser;
use crate::blocks;
use crate::error::{AppError, AppResult};
use crate::extract::ApiQuery;
use crate::fts;
use crate::models::{CollectionSummary, Page, TagCount, UserRef, user_ref_from_row};
use crate::ratelimit::{ClientIp, Limit, key_for};
use crate::routes::collections::{COLLECTION_SELECT, collections_from_rows, summaries_for};
use crate::routes::creators::{BIO_EXCERPT_CHARS, IS_FOLLOWING_SQL};
use crate::routes::games::{ListQuery, list_filter, page_offset, parse_int, parse_paging};

/// Longest `q` in characters (code points) after trimming.
pub const SEARCH_Q_MAX: usize = 100;
/// `GET /api/search` reports at most this many per type ("1000 or more").
pub const SEARCH_COUNT_CAP: i64 = 1000;
pub const PEOPLE_PER_PAGE_DEFAULT: i64 = 24;
pub const PEOPLE_PER_PAGE_MAX: i64 = 48;
pub const COLLECTIONS_PER_PAGE_DEFAULT: i64 = 24;
pub const COLLECTIONS_PER_PAGE_MAX: i64 = 48;
pub const TAGS_PER_PAGE_DEFAULT: i64 = 100;
pub const TAGS_PER_PAGE_MAX: i64 = 200;

// ---------------------------------------------------------------------------
// LIKE helpers
// ---------------------------------------------------------------------------

/// Escape `\`, `%` and `_` for `LIKE … ESCAPE '\'`. On its own (no wildcards) it is the
/// "equals" tier, which keeps `LIKE`'s ASCII case-insensitivity.
pub fn like_escape(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

/// `%{escaped}%`: contains.
pub fn like_contains(s: &str) -> String {
    format!("%{}%", like_escape(s))
}

/// `{escaped}%`: starts with.
pub fn like_prefix(s: &str) -> String {
    format!("{}%", like_escape(s))
}

/// The trimmed `q`. More than [`SEARCH_Q_MAX`] characters → 400; missing or blank when
/// `required` → 400 `q is required`.
pub fn parse_q(raw: Option<&str>, required: bool) -> AppResult<String> {
    let q = raw.unwrap_or("").trim();
    if q.chars().count() > SEARCH_Q_MAX {
        return Err(AppError::BadRequest(format!(
            "q must be at most {SEARCH_Q_MAX} characters"
        )));
    }
    if required && q.is_empty() {
        return Err(AppError::BadRequest("q is required".into()));
    }
    Ok(q.to_string())
}

/// People `q'`: `q` with one leading `@` removed.
pub fn people_term(q: &str) -> &str {
    q.strip_prefix('@').unwrap_or(q)
}

/// Tags `q'`: `q` with one leading `#` removed, lowercased.
pub fn tags_term(q: &str) -> String {
    q.strip_prefix('#').unwrap_or(q).to_lowercase()
}

fn cap(n: i64) -> i64 {
    n.min(SEARCH_COUNT_CAP)
}

/// `SELECT COUNT(*)` over at most `SEARCH_COUNT_CAP + 1` rows of `inner`.
fn capped(inner: &str) -> String {
    format!(
        "SELECT COUNT(*) FROM ({inner} LIMIT {})",
        SEARCH_COUNT_CAP + 1
    )
}

// ---------------------------------------------------------------------------
// SQL (ARCHITECTURE § F033 additions)
// ---------------------------------------------------------------------------

/// `GET /api/search` games count: the `GET /api/games?q=` filter (`games::list_filter` with only
/// `q`) and its binds. F049: from the FTS candidates when `q` is [`fts::eligible`], so the cap
/// stops the join after 1,001 matches.
pub fn games_capped_sql(q: &str) -> AppResult<(String, Vec<String>)> {
    let query = ListQuery {
        q: Some(q.to_string()),
        ..ListQuery::default()
    };
    let filter = list_filter(&query, None)?;
    Ok((
        capped(&format!(
            "SELECT 1 FROM {} {}",
            filter.from_sql(),
            filter.where_sql
        )),
        filter.binds,
    ))
}

/// People match (alias `u`); `?3` = `like_contains(q')`. F042: and not blocked by the viewer
/// bound at `viewer_param` (`NULL` when anonymous: no filter).
fn people_where(viewer_param: &str) -> String {
    format!(
        "(u.username_lower LIKE ?3 ESCAPE '\\' OR u.display_name LIKE ?3 ESCAPE '\\') AND {}",
        blocks::not_blocked_by(viewer_param, "u.id")
    )
}

/// One page of people. `?1` = `like_escape(q')`, `?2` = `like_prefix(q')`,
/// `?3` = `like_contains(q')`, `?4` = limit, `?5` = offset, `?6` = viewer id or `NULL` (F042).
/// A single-table scan of `users`, with one `user_blocks` primary-key probe per match.
pub fn people_page_sql() -> String {
    let filter = people_where("?6");
    format!(
        "SELECT u.id AS u_id, u.username AS u_username, u.display_name AS u_display_name, \
                u.avatar_ext AS u_avatar_ext, u.avatar_version AS u_avatar_version, \
                substr(u.bio, 1, {BIO_EXCERPT_CHARS}) AS bio_excerpt, u.followers_count \
         FROM users u \
         WHERE {filter} \
         ORDER BY CASE WHEN u.username_lower LIKE ?1 ESCAPE '\\' THEN 0 \
                       WHEN u.username_lower LIKE ?2 ESCAPE '\\' THEN 1 \
                       WHEN u.display_name   LIKE ?2 ESCAPE '\\' THEN 2 \
                       ELSE 3 END, \
                  u.followers_count DESC, u.username_lower ASC \
         LIMIT ?4 OFFSET ?5"
    )
}

/// People `total` (binds `?1`–`?3` as for the page, only `?3` is used; `?4` = viewer id or
/// `NULL`, F042).
pub fn people_total_sql() -> String {
    format!("SELECT COUNT(*) FROM users u WHERE {}", people_where("?4"))
}

/// `GET /api/search` people count (binds as [`people_total_sql`]).
pub fn people_capped_sql() -> String {
    capped(&format!(
        "SELECT 1 FROM users u WHERE {}",
        people_where("?4")
    ))
}

/// Published games per user for one page (`idx_games_owner_pub_new`); `?1` = JSON array of ids.
pub const PERSON_GAMES_SQL: &str = "SELECT owner_id, COUNT(*) FROM games \
     WHERE published = 1 AND owner_id IN (SELECT value FROM json_each(?1)) GROUP BY owner_id";

/// Collections match (alias `c`); `?3` = `like_contains(q)`. Public, with at least one published
/// game. Review 14 H1: "at least one published game" is the trigger-maintained
/// `c.published_games` (migration 0030) instead of a correlated `EXISTS` over
/// `collection_games` and `games` per public collection, so the statement is one pass over
/// `collections` with no other table read. `+c.visibility` keeps the scan on the table: the
/// `LIKE` reads every public row anyway and the tier order needs a sort, so walking
/// `idx_collections_public_updated` only adds a lookup per row.
///
/// F040 (F042b): and the owner isn't blocked by the viewer bound at `viewer_param` (`NULL`
/// when anonymous: no filter), one `user_blocks` primary-key probe per matching row.
/// `viewer_param` is a fixed bind name from Rust, never input.
fn collections_where(viewer_param: &str) -> String {
    format!(
        "+c.visibility = 'public' AND c.published_games > 0 \
         AND (c.title LIKE ?3 ESCAPE '\\' OR c.description LIKE ?3 ESCAPE '\\') \
         AND {}",
        blocks::not_blocked_by(viewer_param, "c.owner_id")
    )
}

/// F049: the FTS form's `FROM collections_fts f CROSS JOIN collections c NOT INDEXED …` with the
/// owner `CROSS JOIN`ed after it.
const COLLECTIONS_FTS_SELECT_FROM: &str = "FROM collections_fts f \
     CROSS JOIN collections c NOT INDEXED ON c.rowid = f.rowid CROSS JOIN users u";

/// One page of collections. `?1` = `like_escape(q)`, `?2` = `like_prefix(q)`,
/// `?3` = `like_contains(q)`, `?4` = limit, `?5` = offset. `COLLECTION_SELECT`'s owner join
/// becomes a `CROSS JOIN` (collections first, the owner by primary key). F049: with `fts`, the
/// candidates come from `collections_fts` (`?6` = [`fts::collections_match`]) and each is
/// re-checked with the unchanged [`collections_where`]. F040: the viewer (or `NULL`) is `?6`
/// in the `LIKE` form and `?7` in the FTS form.
pub fn collections_page_sql(fts: bool) -> String {
    let (select, matched, filter) = if fts {
        (
            COLLECTION_SELECT.replacen(
                "FROM collections c JOIN users u",
                COLLECTIONS_FTS_SELECT_FROM,
                1,
            ),
            "collections_fts MATCH ?6 AND ",
            collections_where("?7"),
        )
    } else {
        (
            COLLECTION_SELECT.replacen("JOIN users u", "CROSS JOIN users u", 1),
            "",
            collections_where("?6"),
        )
    };
    format!(
        "{select} WHERE {matched}{filter} \
         ORDER BY CASE WHEN c.title LIKE ?1 ESCAPE '\\' THEN 0 \
                       WHEN c.title LIKE ?2 ESCAPE '\\' THEN 1 \
                       WHEN c.title LIKE ?3 ESCAPE '\\' THEN 2 \
                       ELSE 3 END, \
                  c.updated_at DESC, c.id DESC \
         LIMIT ?4 OFFSET ?5"
    )
}

/// The `FROM … WHERE …` of the collections count statements (FTS: `?4` = the match). F040: the
/// viewer (or `NULL`) is `?4` in the `LIKE` form and `?5` in the FTS form.
fn collections_from_where(fts: bool) -> String {
    if fts {
        format!(
            "FROM {} WHERE collections_fts MATCH ?4 AND {}",
            fts::COLLECTIONS_FTS_FROM,
            collections_where("?5")
        )
    } else {
        format!("FROM collections c WHERE {}", collections_where("?4"))
    }
}

/// Collections `total` (binds `?1`–`?3`; only `?3` is used; F049 FTS: `?4` = the match; F040:
/// then the viewer).
pub fn collections_total_sql(fts: bool) -> String {
    format!("SELECT COUNT(*) {}", collections_from_where(fts))
}

/// `GET /api/search` collections count (binds as [`collections_total_sql`]).
pub fn collections_capped_sql(fts: bool) -> String {
    capped(&format!("SELECT 1 {}", collections_from_where(fts)))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TagSort {
    Count,
    Name,
}

impl TagSort {
    /// Absent or empty → `count`; anything else unknown → 400 `bad_request`.
    pub fn parse(raw: Option<&str>) -> AppResult<Self> {
        match raw {
            None | Some("") | Some("count") => Ok(Self::Count),
            Some("name") => Ok(Self::Name),
            Some(other) => Err(AppError::BadRequest(format!(
                "Unknown sort '{}' (expected count or name)",
                other.chars().take(40).collect::<String>()
            ))),
        }
    }

    fn order(self) -> &'static str {
        match self {
            Self::Count => "cnt DESC, t.tag ASC",
            Self::Name => "t.tag ASC",
        }
    }
}

/// Tags of published games (alias `t`). The ARCHITECTURE text joins `games g`; this is the same
/// set written as `IN`, so there is no join for SQLite to reorder: the published ids are read
/// once from `idx_games_pub_new` (covering) into an ephemeral index, and `game_tags` is read
/// once through a covering index. Both plans SQLite can pick from this (scan `game_tags` and
/// probe the id list, or walk the id list and seek `game_tags` by `game_id`) touch each row
/// once. A `JOIN` from `game_tags` costs two `games` seeks per tag row (about 1.1 s for the
/// index on 90,000 tags, debug build); the reverse `JOIN` was the review 13 hazard.
/// With `filtered`, `?2` = `like_contains(q')`.
fn tags_from_where(filtered: bool) -> &'static str {
    if filtered {
        "FROM game_tags t \
         WHERE t.game_id IN (SELECT g.id FROM games g WHERE g.published = 1) \
           AND t.tag LIKE ?2 ESCAPE '\\'"
    } else {
        "FROM game_tags t WHERE t.game_id IN (SELECT g.id FROM games g WHERE g.published = 1)"
    }
}

/// One page of tags. Filtered: `?1` = `q'`, `?2` = `like_contains(q')`, `?3` = limit,
/// `?4` = offset (the exact tag first). Unfiltered: `?1` = limit, `?2` = offset.
pub fn tags_page_sql(filtered: bool, sort: TagSort) -> String {
    let from = tags_from_where(filtered);
    let order = sort.order();
    if filtered {
        format!(
            "SELECT t.tag, COUNT(*) AS cnt {from} GROUP BY t.tag \
             ORDER BY (t.tag = ?1) DESC, {order} LIMIT ?3 OFFSET ?4"
        )
    } else {
        format!(
            "SELECT t.tag, COUNT(*) AS cnt {from} GROUP BY t.tag ORDER BY {order} LIMIT ?1 OFFSET ?2"
        )
    }
}

/// The distinct tags matching `?2` that at least one published game has: the same set as
/// `SELECT t.tag {tags_from_where(true)} GROUP BY t.tag`, for the two filtered counts.
///
/// With statistics, SQLite runs that `GROUP BY` form by walking the published ids and seeking
/// `game_tags` by `game_id` for each, then sorting for the `GROUP BY` (about 37 ms at the
/// f049_cost scale whatever the term, and 100 ms for a term matching every tag). Here the
/// `LIKE` runs once per row over the covering `(tag, game_id)` index, in tag order (so
/// `DISTINCT` needs no sort), and only a matching tag probes its own rows against the
/// published id list, stopping at the first hit (11 ms for a term matching nothing). The `+`
/// keeps that list from driving the probe (one `(tag, game_id)` seek per published id per
/// tag), and the list keeps a per-row `games` seek out of it (review 13). A tag held only by
/// unpublished games costs one list probe per row, as the scan form would.
const TAGS_MATCHING_PUBLISHED: &str = "\
    SELECT m.tag FROM (SELECT DISTINCT t.tag FROM game_tags t WHERE t.tag LIKE ?2 ESCAPE '\\') m \
    WHERE EXISTS (SELECT 1 FROM game_tags t2 WHERE t2.tag = m.tag \
                  AND +t2.game_id IN (SELECT g.id FROM games g WHERE g.published = 1))";

/// Tags `total` (filtered: binds `?1` = `q'`, `?2` = pattern; unfiltered: no binds).
pub fn tags_total_sql(filtered: bool) -> String {
    if filtered {
        format!("SELECT COUNT(*) FROM ({TAGS_MATCHING_PUBLISHED})")
    } else {
        format!("SELECT COUNT(DISTINCT t.tag) {}", tags_from_where(false))
    }
}

/// Review 14 M1: every tag of a published game with its count, unordered (the tags snapshot,
/// [`crate::tags_snapshot`], sorts it both ways). No binds.
pub fn tags_all_sql() -> String {
    format!(
        "SELECT t.tag, COUNT(*) AS cnt {} GROUP BY t.tag",
        tags_from_where(false)
    )
}

/// `GET /api/search` tags count (binds as [`tags_total_sql`]).
pub fn tags_capped_sql(filtered: bool) -> String {
    if filtered {
        capped(TAGS_MATCHING_PUBLISHED)
    } else {
        capped(&format!(
            "SELECT t.tag {} GROUP BY t.tag",
            tags_from_where(false)
        ))
    }
}

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SearchQuery {
    pub q: Option<String>,
    pub sort: Option<String>,
    pub page: Option<String>,
    pub per_page: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchCounts {
    pub q: String,
    pub games: i64,
    pub people: i64,
    pub collections: i64,
    pub tags: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonResult {
    pub user: UserRef,
    pub bio_excerpt: String,
    pub games: i64,
    pub followers: i64,
    pub is_following: bool,
}

/// `total` when the page alone gives it: a short non-empty page, or a short first page (the
/// `GET /api/games` rule). `None`: run the count statement.
fn total_from_page(page: i64, per_page: i64, offset: i64, n: usize) -> Option<i64> {
    let n = n as i64;
    (n < per_page && (n > 0 || page == 1)).then_some(offset + n)
}

fn json_ids<'a>(ids: impl Iterator<Item = &'a str>) -> AppResult<String> {
    let ids: Vec<&str> = ids.collect();
    serde_json::to_string(&ids).map_err(|e| AppError::Internal(format!("json: {e}")))
}

/// Review 15 M1: the rate-limit keys one search request is charged to and claims in the gate:
/// `user:{id}` when signed in, then always `ip:{bucket}` ([`key_for`] without a user), so
/// accounts behind one address share that address's quota and its [`SEARCHES_PER_KEY`]
/// in-flight searches.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchTicket {
    keys: Vec<String>,
}

impl SearchTicket {
    pub fn new(user_id: Option<&str>, ip: &ClientIp) -> Self {
        let mut keys = Vec::with_capacity(2);
        if user_id.is_some() {
            keys.push(key_for(user_id, ip));
        }
        keys.push(key_for(None, ip));
        Self { keys }
    }

    pub fn keys(&self) -> &[String] {
        &self.keys
    }
}

/// Take a `Limit::Search` token from every bucket of the request's [`SearchTicket`] (all or
/// nothing; 429 with the longest `Retry-After`). Returns the ticket for [`gated`].
pub fn check_limit(
    state: &AppState,
    viewer: &MaybeAuthUser,
    ip: &ClientIp,
) -> AppResult<SearchTicket> {
    let ticket = SearchTicket::new(viewer.id(), ip);
    state.limiter.check_all(Limit::Search, &ticket.keys)?;
    Ok(ticket)
}

/// The 503 of a saturated search gate.
pub fn search_busy() -> AppError {
    AppError::Unavailable {
        message: "Search is busy; try again in a moment".into(),
        retry_after: 1,
    }
}

/// Review 15 M1: at most this many searches per rate-limit key hold or wait for a search
/// permit at once (the search page sends its counts and its tab's list together).
pub const SEARCHES_PER_KEY: usize = 2;

/// Review 15 M1: how many searches each rate-limit key has holding or waiting for a permit.
#[derive(Clone, Default)]
pub struct SearchInFlight {
    counts: Arc<Mutex<HashMap<String, usize>>>,
    /// Woken whenever a claim is released, so searches over the per-key cap can retry.
    released: Arc<tokio::sync::Notify>,
}

impl SearchInFlight {
    /// Claim a slot for every key of `ticket`, all or nothing. `None` if any key already has
    /// [`SEARCHES_PER_KEY`] searches.
    pub fn try_claim(&self, ticket: &SearchTicket) -> Option<InFlightClaim> {
        let mut map = self.counts.lock().unwrap_or_else(|p| p.into_inner());
        if ticket
            .keys
            .iter()
            .any(|k| map.get(k).copied().unwrap_or(0) >= SEARCHES_PER_KEY)
        {
            return None;
        }
        for k in &ticket.keys {
            *map.entry(k.clone()).or_insert(0) += 1;
        }
        Some(InFlightClaim {
            gate: self.clone(),
            keys: ticket.keys.clone(),
        })
    }

    /// [`SearchInFlight::try_claim`], retried whenever a claim is released, until `deadline`.
    pub async fn claim_until(
        &self,
        ticket: &SearchTicket,
        deadline: tokio::time::Instant,
    ) -> Option<InFlightClaim> {
        loop {
            // Register for the wake-up before checking, so a release in between is not missed.
            let released = self.released.notified();
            tokio::pin!(released);
            released.as_mut().enable();
            if let Some(claim) = self.try_claim(ticket) {
                return Some(claim);
            }
            if tokio::time::timeout_at(deadline, released).await.is_err() {
                return None;
            }
        }
    }

    /// Searches `key` has holding or waiting for a permit.
    pub fn count(&self, key: &str) -> usize {
        self.counts
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(key)
            .copied()
            .unwrap_or(0)
    }

    /// Whether `key` has a search holding or waiting for a permit.
    pub fn contains(&self, key: &str) -> bool {
        self.count(key) > 0
    }

    /// Keys with at least one search in flight.
    pub fn len(&self) -> usize {
        self.counts.lock().unwrap_or_else(|p| p.into_inner()).len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// A claim on one slot of each of a ticket's keys; released when dropped.
pub struct InFlightClaim {
    gate: SearchInFlight,
    keys: Vec<String>,
}

impl Drop for InFlightClaim {
    fn drop(&mut self) {
        {
            let mut map = self.gate.counts.lock().unwrap_or_else(|p| p.into_inner());
            for k in &self.keys {
                if let Some(n) = map.get_mut(k) {
                    *n = n.saturating_sub(1);
                    if *n == 0 {
                        map.remove(k);
                    }
                }
            }
        }
        self.gate.released.notify_waiters();
    }
}

/// Review 14 H1 / review 15 M1: run `work` (the search statements of one request) under one of
/// the `SEARCH_CONCURRENCY` permits (`AppState::search_slots`), so search never holds more than
/// that many pool connections and ordinary pages keep the rest. Fairness rules:
///
/// 1. Per-key cap: each key of the ticket (`user:{id}` and/or `ip:{bucket}`) may have at most
///    [`SEARCHES_PER_KEY`] (2) searches holding or waiting for a permit. A search over the cap
///    waits for one of its key's searches to finish.
/// 2. One bounded wait: the request waits at most `Config::search_wait` (250 ms) in total, for
///    its key slot and then a permit. Permits go to waiters in arrival order (tokio's semaphore
///    is FIFO); a permit freed meanwhile goes to the longest waiter, never to a newer poller.
/// 3. Wait expired: 503 `unavailable` with `Retry-After: 1`. Each charged bucket gets its token
///    back at most once per second ([`crate::ratelimit::RateLimiter::refund_busy`]), so
///    retrying at the `Retry-After` pace is free but polling faster spends the quota.
///
/// `work` runs in its own task, which keeps the permit and the key claim until the statements
/// finish even if the client disconnects (dropping the request does not stop a running SQLite
/// statement, so releasing the permit then would let disconnecting clients exceed the cap).
pub async fn gated<T, F>(state: &AppState, ticket: &SearchTicket, work: F) -> AppResult<T>
where
    T: Send + 'static,
    F: Future<Output = AppResult<T>> + Send + 'static,
{
    let busy = || {
        for key in &ticket.keys {
            state.limiter.refund_busy(Limit::Search, key);
        }
        Err(search_busy())
    };
    let slots = state.search_slots.clone();
    let wait = state.config.search_wait;
    let (claim, permit) = if wait.is_zero() {
        let Some(claim) = state.search_in_flight.try_claim(ticket) else {
            return busy();
        };
        (claim, slots.try_acquire_owned().ok())
    } else {
        let deadline = tokio::time::Instant::now() + wait;
        let Some(claim) = state.search_in_flight.claim_until(ticket, deadline).await else {
            return busy();
        };
        let permit = tokio::time::timeout_at(deadline, slots.acquire_owned())
            .await
            .ok()
            .and_then(Result::ok);
        (claim, permit)
    };
    let Some(permit) = permit else {
        drop(claim);
        return busy();
    };
    tokio::spawn(async move {
        let _permit = permit;
        let _claim = claim;
        work.await
    })
    .await
    .map_err(|e| AppError::Internal(format!("search task: {e}")))?
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

/// `GET /api/search?q=` (🔓): capped counts for the four result tabs.
pub async fn search_counts(
    State(state): State<AppState>,
    viewer: MaybeAuthUser,
    ip: ClientIp,
    ApiQuery(query): ApiQuery<SearchQuery>,
) -> AppResult<Json<SearchCounts>> {
    let key = check_limit(&state, &viewer, &ip)?;
    let q = parse_q(query.q.as_deref(), true)?;
    let st = state.clone();
    let viewer_id = viewer.id().map(str::to_string);
    Ok(Json(gated(&state, &key, counts(st, q, viewer_id)).await?))
}

/// F042: `viewer_id` drops the users the viewer blocked from the people count (F040: and the
/// collections whose owner the viewer blocked from the collections count).
async fn counts(state: AppState, q: String, viewer_id: Option<String>) -> AppResult<SearchCounts> {
    // Games: the `GET /api/games?q=` filter (published only, no owner).
    let (games_sql, binds) = games_capped_sql(&q)?;
    let mut gq = sqlx::query_scalar::<_, i64>(&games_sql);
    for b in &binds {
        gq = gq.bind(b);
    }
    let games = gq.fetch_one(&state.db).await?;

    let person = people_term(&q);
    let people = if person.is_empty() {
        0
    } else {
        sqlx::query_scalar::<_, i64>(&people_capped_sql())
            .bind(like_escape(person))
            .bind(like_prefix(person))
            .bind(like_contains(person))
            .bind(&viewer_id)
            .fetch_one(&state.db)
            .await?
    };

    let use_fts = fts::eligible(&q);
    let collections_sql = collections_capped_sql(use_fts);
    let mut cq = sqlx::query_scalar::<_, i64>(&collections_sql)
        .bind(like_escape(&q))
        .bind(like_prefix(&q))
        .bind(like_contains(&q));
    if use_fts {
        cq = cq.bind(fts::collections_match(&q));
    }
    // F040: the viewer's blocked curators are left out (`?4`, or `?5` after the match).
    let collections = cq.bind(&viewer_id).fetch_one(&state.db).await?;

    let tag = tags_term(&q);
    let tags = if tag.is_empty() {
        // Review 14 M1: the unfiltered count comes from the tags snapshot.
        let snap = state
            .tags
            .read(&state.db, state.config.creators_ttl)
            .await?;
        i64::try_from(snap.len()).unwrap_or(i64::MAX)
    } else {
        sqlx::query_scalar::<_, i64>(&tags_capped_sql(true))
            .bind(&tag)
            .bind(like_contains(&tag))
            .fetch_one(&state.db)
            .await?
    };

    Ok(SearchCounts {
        q,
        games: cap(games),
        people: cap(people),
        collections: cap(collections),
        tags: cap(tags),
    })
}

/// `GET /api/search/people?q=&page=&perPage=` (🔓).
pub async fn search_people(
    State(state): State<AppState>,
    viewer: MaybeAuthUser,
    ip: ClientIp,
    ApiQuery(query): ApiQuery<SearchQuery>,
) -> AppResult<Json<Page<PersonResult>>> {
    let key = check_limit(&state, &viewer, &ip)?;
    let q = parse_q(query.q.as_deref(), true)?;
    let (page, per_page) = parse_paging(
        query.page.as_deref(),
        query.per_page.as_deref(),
        PEOPLE_PER_PAGE_DEFAULT,
    )?;
    let per_page = per_page.clamp(1, PEOPLE_PER_PAGE_MAX);
    if people_term(&q).is_empty() {
        return Ok(Json(Page {
            items: Vec::new(),
            total: 0,
            page,
            per_page,
        }));
    }
    let work = people(
        state.clone(),
        q,
        viewer.id().map(str::to_string),
        page,
        per_page,
    );
    Ok(Json(gated(&state, &key, work).await?))
}

async fn people(
    state: AppState,
    q: String,
    viewer_id: Option<String>,
    page: i64,
    per_page: i64,
) -> AppResult<Page<PersonResult>> {
    let person = people_term(&q);
    let (exact, prefix, contains) = (
        like_escape(person),
        like_prefix(person),
        like_contains(person),
    );
    let offset = page_offset(page, per_page);
    let rows = sqlx::query(&people_page_sql())
        .bind(&exact)
        .bind(&prefix)
        .bind(&contains)
        .bind(per_page)
        .bind(offset)
        .bind(&viewer_id)
        .fetch_all(&state.db)
        .await?;
    let total = match total_from_page(page, per_page, offset, rows.len()) {
        Some(n) => n,
        None => {
            sqlx::query_scalar(&people_total_sql())
                .bind(&exact)
                .bind(&prefix)
                .bind(&contains)
                .bind(&viewer_id)
                .fetch_one(&state.db)
                .await?
        }
    };
    let mut items = rows
        .iter()
        .map(|r| -> Result<PersonResult, sqlx::Error> {
            Ok(PersonResult {
                user: user_ref_from_row(r, "u_")?,
                bio_excerpt: r.try_get("bio_excerpt")?,
                games: 0,
                followers: r.try_get("followers_count")?,
                is_following: false,
            })
        })
        .collect::<Result<Vec<_>, _>>()?;

    if !items.is_empty() {
        let ids = json_ids(items.iter().map(|p| p.user.id.as_str()))?;
        let games: HashMap<String, i64> = sqlx::query_as::<_, (String, i64)>(PERSON_GAMES_SQL)
            .bind(&ids)
            .fetch_all(&state.db)
            .await?
            .into_iter()
            .collect();
        for p in &mut items {
            p.games = games.get(&p.user.id).copied().unwrap_or(0);
        }
        if let Some(viewer_id) = viewer_id.as_deref() {
            let followed: Vec<String> = sqlx::query_scalar(IS_FOLLOWING_SQL)
                .bind(viewer_id)
                .bind(&ids)
                .fetch_all(&state.db)
                .await?;
            for p in &mut items {
                p.is_following = p.user.id != viewer_id && followed.contains(&p.user.id);
            }
        }
    }

    Ok(Page {
        items,
        total,
        page,
        per_page,
    })
}

/// `GET /api/search/collections?q=&page=&perPage=` (🔓).
pub async fn search_collections(
    State(state): State<AppState>,
    viewer: MaybeAuthUser,
    ip: ClientIp,
    ApiQuery(query): ApiQuery<SearchQuery>,
) -> AppResult<Json<Page<CollectionSummary>>> {
    let key = check_limit(&state, &viewer, &ip)?;
    let q = parse_q(query.q.as_deref(), true)?;
    let (page, per_page) = parse_paging(
        query.page.as_deref(),
        query.per_page.as_deref(),
        COLLECTIONS_PER_PAGE_DEFAULT,
    )?;
    let per_page = per_page.clamp(1, COLLECTIONS_PER_PAGE_MAX);
    let work = collections(
        state.clone(),
        q,
        viewer.id().map(str::to_string),
        page,
        per_page,
    );
    Ok(Json(gated(&state, &key, work).await?))
}

async fn collections(
    state: AppState,
    q: String,
    viewer_id: Option<String>,
    page: i64,
    per_page: i64,
) -> AppResult<Page<CollectionSummary>> {
    let (exact, prefix, contains) = (like_escape(&q), like_prefix(&q), like_contains(&q));
    let offset = page_offset(page, per_page);
    // F049: FTS candidates when the term is long enough (`?6` on the page, `?4` on the total).
    let matched = fts::eligible(&q).then(|| fts::collections_match(&q));
    let page_sql = collections_page_sql(matched.is_some());
    let mut pq = sqlx::query(&page_sql)
        .bind(&exact)
        .bind(&prefix)
        .bind(&contains)
        .bind(per_page)
        .bind(offset);
    if let Some(m) = &matched {
        pq = pq.bind(m);
    }
    // F040: the viewer (or `NULL`) after the other binds: `?6`, or `?7` after the match.
    let rows = pq.bind(&viewer_id).fetch_all(&state.db).await?;
    let total = match total_from_page(page, per_page, offset, rows.len()) {
        Some(n) => n,
        None => {
            let total_sql = collections_total_sql(matched.is_some());
            let mut tq = sqlx::query_scalar(&total_sql)
                .bind(&exact)
                .bind(&prefix)
                .bind(&contains);
            if let Some(m) = &matched {
                tq = tq.bind(m);
            }
            // F040: `?4`, or `?5` after the match.
            tq.bind(&viewer_id).fetch_one(&state.db).await?
        }
    };
    let rows = collections_from_rows(&rows)?;
    Ok(Page {
        items: summaries_for(&state, &rows, viewer_id.as_deref()).await?,
        total,
        page,
        per_page,
    })
}

/// `GET /api/search/tags?q=&sort=&page=&perPage=` (🔓). An empty `q'` is the tags index.
pub async fn search_tags(
    State(state): State<AppState>,
    viewer: MaybeAuthUser,
    ip: ClientIp,
    ApiQuery(query): ApiQuery<SearchQuery>,
) -> AppResult<Json<Page<TagCount>>> {
    let key = check_limit(&state, &viewer, &ip)?;
    let q = parse_q(query.q.as_deref(), false)?;
    let sort = TagSort::parse(query.sort.as_deref())?;
    // `parse_paging` clamps `perPage` to 100, so only `page` comes from it.
    let (page, _) = parse_paging(query.page.as_deref(), None, TAGS_PER_PAGE_DEFAULT)?;
    let per_page = parse_int(query.per_page.as_deref(), "perPage", TAGS_PER_PAGE_DEFAULT)?
        .clamp(1, TAGS_PER_PAGE_MAX);
    let offset = page_offset(page, per_page);
    let tag = tags_term(&q);

    if tag.is_empty() {
        // Review 14 M1: the tags index is a slice of the tags snapshot. It runs no search
        // statement, so it takes no search permit (a snapshot that has to be built inline is
        // single flight in `SnapshotCache`).
        let snap = state
            .tags
            .read(&state.db, state.config.creators_ttl)
            .await?;
        return Ok(Json(Page {
            items: snap.page(sort, offset, per_page),
            total: i64::try_from(snap.len()).unwrap_or(i64::MAX),
            page,
            per_page,
        }));
    }

    let work = filtered_tags(state.clone(), tag, sort, page, per_page);
    Ok(Json(gated(&state, &key, work).await?))
}

async fn filtered_tags(
    state: AppState,
    tag: String,
    sort: TagSort,
    page: i64,
    per_page: i64,
) -> AppResult<Page<TagCount>> {
    let offset = page_offset(page, per_page);
    let pattern = like_contains(&tag);
    let rows: Vec<(String, i64)> = sqlx::query_as(&tags_page_sql(true, sort))
        .bind(&tag)
        .bind(&pattern)
        .bind(per_page)
        .bind(offset)
        .fetch_all(&state.db)
        .await?;
    let total = match total_from_page(page, per_page, offset, rows.len()) {
        Some(n) => n,
        None => {
            sqlx::query_scalar(&tags_total_sql(true))
                .bind(&tag)
                .bind(&pattern)
                .fetch_one(&state.db)
                .await?
        }
    };

    Ok(Page {
        items: rows
            .into_iter()
            .map(|(tag, count)| TagCount { tag, count })
            .collect(),
        total,
        page,
        per_page,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn like_helpers_escape_wildcards() {
        assert_eq!(like_escape(r"a%b_c\d"), r"a\%b\_c\\d");
        assert_eq!(like_contains("100%"), r"%100\%%");
        assert_eq!(like_prefix("_x"), r"\_x%");
    }

    #[test]
    fn parse_q_rules() {
        assert_eq!(parse_q(Some("  mia "), true).unwrap(), "mia");
        assert_eq!(parse_q(None, false).unwrap(), "");
        assert!(
            matches!(parse_q(None, true), Err(AppError::BadRequest(m)) if m == "q is required")
        );
        assert!(
            matches!(parse_q(Some("   "), true), Err(AppError::BadRequest(m)) if m == "q is required")
        );
        let long: String = "é".repeat(100);
        assert_eq!(parse_q(Some(&long), true).unwrap(), long);
        let too_long = format!("{long}x");
        assert!(matches!(parse_q(Some(&too_long), false),
            Err(AppError::BadRequest(m)) if m == "q must be at most 100 characters"));
        assert_eq!(people_term("@@mia"), "@mia");
        assert_eq!(tags_term("#PUZ"), "puz");
    }
}
