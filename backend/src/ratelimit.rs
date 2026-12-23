//! In-memory token-bucket rate limiting (docs/API.md "Rate limits").
//!
//! Buckets are keyed by `(limit, key)` where `key` is the user id for authenticated requests
//! and the client IP otherwise (an IPv6 client by its /64, see [`ip_bucket`]). The client IP comes from the socket address
//! (`ConnectInfo<SocketAddr>`), or from `X-Forwarded-For` / `X-Real-IP` only when
//! `TRUST_PROXY` (a trusted-hop count) is set; see [`client_ip`].

use std::collections::HashMap;
use std::net::{IpAddr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::extract::{ConnectInfo, FromRequestParts};
use axum::http::request::Parts;

use crate::AppState;
use crate::error::AppError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Limit {
    /// login + register: 10/min per IP
    Auth,
    /// game create + bundle replace: 20/hour
    Upload,
    /// comments and F006 replies (shared): 30 per 10 min, per user
    Comment,
    /// reports: 10/hour
    Report,
    /// score submit: 60/min
    Score,
    /// save PUT: 60/min
    Save,
    /// leaderboard reads (`GET …/leaderboard`): 120/min, per user or per IP when anonymous
    Leaderboard,
    /// play recording (`POST …/play`): 30/min, per user or per IP when anonymous
    Play,
    /// follow + unfollow (`PUT`/`DELETE …/follow`, shared): 60 per 10 min, per user
    Follow,
    /// feed reads (`GET /api/feed` + `/api/feed/suggestions`, shared): 60/min, per user
    Feed,
    /// F004 release-notes edits (`PATCH …/versions/{version}`): 30 per 10 min, per user
    VersionNotes,
    /// F013 bundle downloads (`GET …/bundle`): 30/hour, per user
    BundleDownload,
    /// v1 score list reads (`GET …/scores`; own bucket, separate from `Leaderboard`): 120/min,
    /// per user or per IP when anonymous
    ScoreList,
    /// image uploads (`PUT …/thumbnail` + `PUT /api/users/me/avatar`, shared): 20/hour, per user
    Image,
    /// F005 screenshot posts (`POST …/screenshots`; own bucket, separate from `Image`): 10/hour,
    /// per user
    Screenshot,
    /// F006 comment hearts (`PUT`/`DELETE …/heart`, shared) and (F031) `…/posts/{id}/heart`:
    /// 120 per 10 min, per user
    Heart,
    /// F007 notification endpoints (list, unread count, mark read, settings GET/PUT, shared):
    /// 120/min, per user
    Notifications,
    /// F017 creator thread tools (`PUT`/`DELETE …/pin` + `…/lock`), shared with the F020
    /// `PUT /api/games/{id}/comment-settings` and (F031) `…/posts/{id}/lock`: 60 per 10 min,
    /// per user
    ThreadTools,
    /// F008 collection writes, shared by the seven write endpoints: `POST /api/collections`,
    /// `PATCH`/`DELETE /api/collections/{id}`, `PUT`/`DELETE /api/collections/{id}/games/{gameId}`
    /// and `PUT /api/collections/{id}/order`: 120 per 10 min, per user. Reads are unlimited.
    Collections,
    /// Review 6 L2: comment list reads (`GET /api/games/{id}/comments`, every sort): 120/min,
    /// per user or per IP when anonymous. Thread pages (`…/replies`) are not limited.
    CommentList,
    /// F016 control bindings `PUT …/controls`: 60/min, per user
    Controls,
    /// F030 post creation (`POST /api/posts`): 10 per 10 min, per user
    Post,
    /// F031 post replies (`POST /api/posts/{id}/replies`): 30 per 10 min, per user
    PostReply,
    /// F033 search reads (GET /api/search, …/people, …/collections, …/tags, shared): 120/min,
    /// per user or per IP when anonymous
    Search,
    /// F038 post image uploads (`POST /api/post-images`; own bucket, separate from `Image`): 30/hour, per user
    PostImage,
    /// F042 block + unblock (`PUT`/`DELETE …/block`, shared): 60 per 10 min, per user
    Block,
    /// F046 mention notifications written per author (no 429; skipped when empty): 50 per hour, per user
    MentionNotify,
    /// F046 GET /api/mention-suggestions: 120 per minute, per user
    MentionSuggest,
    /// F053 post and reply edits (`PATCH /api/posts/{id}` + `PATCH /api/post-replies/{id}` + `PATCH /api/comments/{id}`, shared): 30 per 10 min, per user
    PostEdit,
    /// F055 post saves (`PUT`/`DELETE /api/posts/{id}/save`, shared): 120 per 10 min, per user
    PostSave,
    /// F054 tag suggestions (`GET /api/tag-suggestions`): 120 per min, per user
    TagSuggest,
    /// F059 tag follow + unfollow (`PUT`/`DELETE /api/tags/{tag}/follow`, shared): 60 per 10 min, per user
    TagFollow,
}

impl Limit {
    /// (capacity, refill period)
    pub fn quota(self) -> (u32, Duration) {
        match self {
            Limit::Auth => (10, Duration::from_secs(60)),
            Limit::Upload => (20, Duration::from_secs(3600)),
            Limit::Comment => (30, Duration::from_secs(600)),
            Limit::Report => (10, Duration::from_secs(3600)),
            Limit::Score => (60, Duration::from_secs(60)),
            Limit::Save => (60, Duration::from_secs(60)),
            Limit::Leaderboard => (120, Duration::from_secs(60)),
            Limit::Play => (30, Duration::from_secs(60)),
            Limit::Follow => (60, Duration::from_secs(600)),
            Limit::Feed => (60, Duration::from_secs(60)),
            Limit::VersionNotes => (30, Duration::from_secs(600)),
            Limit::BundleDownload => (30, Duration::from_secs(3600)),
            Limit::ScoreList => (120, Duration::from_secs(60)),
            Limit::Image => (20, Duration::from_secs(3600)),
            Limit::Screenshot => (10, Duration::from_secs(3600)),
            Limit::Heart => (120, Duration::from_secs(600)),
            Limit::Notifications => (120, Duration::from_secs(60)),
            Limit::ThreadTools => (60, Duration::from_secs(600)),
            Limit::Collections => (120, Duration::from_secs(600)),
            Limit::CommentList => (120, Duration::from_secs(60)),
            Limit::Controls => (60, Duration::from_secs(60)),
            Limit::Post => (10, Duration::from_secs(600)),
            Limit::PostReply => (30, Duration::from_secs(600)),
            Limit::Search => (120, Duration::from_secs(60)),
            Limit::PostImage => (30, Duration::from_secs(3600)),
            Limit::Block => (60, Duration::from_secs(600)),
            Limit::MentionNotify => (50, Duration::from_secs(3600)),
            Limit::MentionSuggest => (120, Duration::from_secs(60)),
            Limit::PostEdit => (30, Duration::from_secs(600)),
            Limit::PostSave => (120, Duration::from_secs(600)),
            Limit::TagSuggest => (120, Duration::from_secs(60)),
            Limit::TagFollow => (60, Duration::from_secs(600)),
        }
    }
}

struct Bucket {
    tokens: f64,
    last: Instant,
}

const PRUNE_THRESHOLD: usize = 10_000;

/// Monotonic time source of the rate limiter (M2): [`Clock::real`] in production, a
/// [`ManualClock`] in tests so bucket refills are deterministic.
#[derive(Clone)]
pub struct Clock(Arc<dyn Fn() -> Instant + Send + Sync>);

impl Clock {
    /// `Instant::now()`.
    pub fn real() -> Self {
        Self(Arc::new(Instant::now))
    }

    pub fn from_fn(f: impl Fn() -> Instant + Send + Sync + 'static) -> Self {
        Self(Arc::new(f))
    }

    pub fn now(&self) -> Instant {
        (self.0)()
    }
}

impl Default for Clock {
    fn default() -> Self {
        Self::real()
    }
}

impl std::fmt::Debug for Clock {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Clock")
    }
}

/// A clock that only moves when [`ManualClock::advance`] is called (tests).
#[derive(Clone, Debug)]
pub struct ManualClock {
    base: Instant,
    offset: Arc<Mutex<Duration>>,
}

impl Default for ManualClock {
    fn default() -> Self {
        Self::new()
    }
}

impl ManualClock {
    pub fn new() -> Self {
        Self {
            base: Instant::now(),
            offset: Arc::new(Mutex::new(Duration::ZERO)),
        }
    }

    pub fn now(&self) -> Instant {
        self.base + *self.offset.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn advance(&self, by: Duration) {
        *self.offset.lock().unwrap_or_else(|p| p.into_inner()) += by;
    }

    /// A [`Clock`] reading this manual clock.
    pub fn clock(&self) -> Clock {
        let me = self.clone();
        Clock::from_fn(move || me.now())
    }
}

#[derive(Clone)]
pub struct RateLimiter {
    enabled: bool,
    clock: Clock,
    buckets: Arc<Mutex<HashMap<(Limit, String), Bucket>>>,
    /// Review 15 M1: when each bucket last had a busy refund ([`RateLimiter::refund_busy`]).
    busy_refunds: Arc<Mutex<HashMap<(Limit, String), Instant>>>,
}

/// Review 15 M1: a bucket gets at most one busy refund per this interval.
pub const BUSY_REFUND_INTERVAL: Duration = Duration::from_secs(1);

impl RateLimiter {
    /// A limiter on the real clock.
    pub fn new(enabled: bool) -> Self {
        Self::with_clock(enabled, Clock::real())
    }

    pub fn with_clock(enabled: bool, clock: Clock) -> Self {
        Self {
            enabled,
            clock,
            buckets: Arc::new(Mutex::new(HashMap::new())),
            busy_refunds: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn enabled(&self) -> bool {
        self.enabled
    }

    /// Take one token for `key`, or fail with 429 `rate_limited` + `Retry-After`.
    pub fn check(&self, limit: Limit, key: &str) -> Result<(), AppError> {
        if !self.enabled {
            return Ok(());
        }
        self.check_at(limit, key, self.clock.now())
    }

    /// Return a token taken by [`RateLimiter::check`] (the request was not served for a
    /// reason that is not the client's fault, e.g. 503 busy). Never exceeds the capacity.
    pub fn refund(&self, limit: Limit, key: &str) {
        if !self.enabled {
            return;
        }
        let cap = f64::from(limit.quota().0);
        let mut map = self.buckets.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(b) = map.get_mut(&(limit, key.to_string())) {
            b.tokens = (b.tokens + 1.0).min(cap);
        }
    }

    /// Review 15 M1: take one token from every bucket in `keys`, all or nothing. If any bucket
    /// is empty nothing is taken and the 429 carries the longest `Retry-After` of the empty
    /// ones. Duplicate keys are charged once.
    pub fn check_all(&self, limit: Limit, keys: &[String]) -> Result<(), AppError> {
        if !self.enabled {
            return Ok(());
        }
        let now = self.clock.now();
        let (cap, period) = limit.quota();
        let cap = f64::from(cap);
        let rate = cap / period.as_secs_f64();
        let mut map = self.buckets.lock().unwrap_or_else(|p| p.into_inner());
        prune(&mut map, now);
        let mut unique: Vec<&String> = Vec::with_capacity(keys.len());
        for k in keys {
            if !unique.contains(&k) {
                unique.push(k);
            }
        }
        let mut wait = 0u64;
        for k in &unique {
            let bucket = map.entry((limit, (*k).clone())).or_insert(Bucket {
                tokens: cap,
                last: now,
            });
            refill(bucket, now, rate, cap);
            if bucket.tokens < 1.0 - 1e-9 {
                wait = wait.max(retry_after(bucket.tokens, rate));
            }
        }
        if wait > 0 {
            return Err(AppError::RateLimited { retry_after: wait });
        }
        for k in unique {
            if let Some(b) = map.get_mut(&(limit, k.clone())) {
                b.tokens = (b.tokens - 1.0).max(0.0);
            }
        }
        Ok(())
    }

    /// Review 15 M1: the refund of a request turned away because a shared resource was busy.
    /// Each bucket gets at most one such refund per [`BUSY_REFUND_INTERVAL`]; later busy
    /// answers inside the interval keep their token, so polling a busy resource faster than
    /// its `Retry-After` costs the poller. Returns whether the token was given back.
    pub fn refund_busy(&self, limit: Limit, key: &str) -> bool {
        if !self.enabled {
            return false;
        }
        let now = self.clock.now();
        {
            let mut seen = self.busy_refunds.lock().unwrap_or_else(|p| p.into_inner());
            if seen.len() >= PRUNE_THRESHOLD {
                seen.retain(|_, t| now.saturating_duration_since(*t) < BUSY_REFUND_INTERVAL);
            }
            let id = (limit, key.to_string());
            if seen
                .get(&id)
                .is_some_and(|t| now.saturating_duration_since(*t) < BUSY_REFUND_INTERVAL)
            {
                return false;
            }
            seen.insert(id, now);
        }
        self.refund(limit, key);
        true
    }

    fn check_at(&self, limit: Limit, key: &str, now: Instant) -> Result<(), AppError> {
        let (cap, period) = limit.quota();
        let cap = cap as f64;
        let rate = cap / period.as_secs_f64(); // tokens per second
        let mut map = self.buckets.lock().unwrap_or_else(|p| p.into_inner());
        prune(&mut map, now);
        let bucket = map.entry((limit, key.to_string())).or_insert(Bucket {
            tokens: cap,
            last: now,
        });
        refill(bucket, now, rate, cap);
        // A refill split over several calls can land a hair under a whole token (f64
        // rounding), so compare with a tolerance far below one request.
        if bucket.tokens >= 1.0 - 1e-9 {
            bucket.tokens = (bucket.tokens - 1.0).max(0.0);
            Ok(())
        } else {
            Err(AppError::RateLimited {
                retry_after: retry_after(bucket.tokens, rate),
            })
        }
    }
}

/// Drop buckets that have refilled completely (they carry no state) once the map is large.
fn prune(map: &mut HashMap<(Limit, String), Bucket>, now: Instant) {
    if map.len() >= PRUNE_THRESHOLD {
        map.retain(|(l, _), b| {
            let (c, p) = l.quota();
            let r = c as f64 / p.as_secs_f64();
            b.tokens + now.saturating_duration_since(b.last).as_secs_f64() * r < c as f64
        });
    }
}

fn refill(bucket: &mut Bucket, now: Instant, rate: f64, cap: f64) {
    let elapsed = now.saturating_duration_since(bucket.last).as_secs_f64();
    bucket.tokens = (bucket.tokens + elapsed * rate).min(cap);
    bucket.last = now;
}

/// Whole seconds until a bucket holding `tokens` has one (at least 1).
fn retry_after(tokens: f64, rate: f64) -> u64 {
    ((1.0 - tokens) / rate).ceil().max(1.0) as u64
}

/// Window within which repeated plays of one game by one viewer count once.
pub const PLAY_DEDUPE_WINDOW: Duration = Duration::from_secs(600);

/// In-memory "counted recently" set keyed by `(game id, viewer key)`.
#[derive(Clone, Default)]
pub struct PlayDedupe {
    seen: Arc<Mutex<HashMap<(String, String), Instant>>>,
}

impl PlayDedupe {
    pub fn new() -> Self {
        Self::default()
    }

    /// `true` if this play should be counted (none counted for the pair within the window);
    /// records it as counted.
    pub fn should_count(&self, game_id: &str, viewer: &str) -> bool {
        self.should_count_at(game_id, viewer, Instant::now())
    }

    fn should_count_at(&self, game_id: &str, viewer: &str, now: Instant) -> bool {
        let mut map = self.seen.lock().unwrap_or_else(|p| p.into_inner());
        if map.len() >= PRUNE_THRESHOLD {
            map.retain(|_, t| now.saturating_duration_since(*t) < PLAY_DEDUPE_WINDOW);
        }
        let key = (game_id.to_string(), viewer.to_string());
        match map.get(&key) {
            Some(t) if now.saturating_duration_since(*t) < PLAY_DEDUPE_WINDOW => false,
            _ => {
                map.insert(key, now);
                true
            }
        }
    }

    /// Forget a counted play (used when the DB write fails).
    pub fn forget(&self, game_id: &str, viewer: &str) {
        let mut map = self.seen.lock().unwrap_or_else(|p| p.into_inner());
        map.remove(&(game_id.to_string(), viewer.to_string()));
    }
}

/// Best-effort client IP (never fails). `"unknown"` when no address is available.
#[derive(Debug, Clone)]
pub struct ClientIp(pub String);

/// Client IP for rate limiting.
///
/// `trust_proxy` is the number of trusted reverse-proxy hops. With `n > 0`, the address is the
/// n-th `X-Forwarded-For` entry counted from the right (each trusted proxy appends the address
/// it received the request from, so entries left of that are client-controlled). If the header
/// (all `X-Forwarded-For` lines combined) has fewer than `n` entries, the connection address is
/// used. `X-Real-IP` is consulted only when no `X-Forwarded-For` header is present.
pub fn client_ip(parts: &Parts, trust_proxy: usize) -> String {
    let socket = || {
        parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|ConnectInfo(addr)| addr.ip().to_string())
            .unwrap_or_else(|| "unknown".to_string())
    };
    if trust_proxy == 0 {
        return socket();
    }
    let xff: Vec<&str> = parts
        .headers
        .get_all("x-forwarded-for")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .map(str::trim)
        .collect();
    let has_xff = parts.headers.contains_key("x-forwarded-for");
    let picked = if has_xff {
        xff.len()
            .checked_sub(trust_proxy)
            .and_then(|i| xff.get(i).copied())
    } else {
        parts
            .headers
            .get("x-real-ip")
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
    };
    match picked.filter(|v| !v.is_empty()) {
        Some(ip) => ip.chars().take(64).collect(),
        None => socket(),
    }
}

impl FromRequestParts<AppState> for ClientIp {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        Ok(ClientIp(client_ip(parts, state.config.trust_proxy)))
    }
}

/// The per-IP bucket of a client address (review 14 H1). An IPv6 client is keyed by its /64
/// (`2001:db8:1:2::/64`): one subscriber normally holds a whole /64, so keying the full address
/// would give a single client 2^64 buckets. An IPv4-mapped IPv6 address (`::ffff:a.b.c.d`, as a
/// dual-stack socket reports IPv4 peers) is keyed as its IPv4 address. IPv4 addresses and
/// anything that does not parse as an IP (`unknown`, an odd proxy header) are kept as they are.
pub fn ip_bucket(ip: &str) -> String {
    match ip.parse::<IpAddr>() {
        Ok(IpAddr::V6(v6)) => match v6.to_ipv4_mapped() {
            Some(v4) => v4.to_string(),
            None => {
                let prefix = u128::from(v6) & !((1u128 << 64) - 1);
                format!("{}/64", Ipv6Addr::from(prefix))
            }
        },
        Ok(IpAddr::V4(v4)) => v4.to_string(),
        Err(_) => ip.to_string(),
    }
}

/// Key for a limit: `user:{id}` when authenticated, else `ip:{bucket}` ([`ip_bucket`]: the
/// IPv4 address, or the IPv6 /64).
pub fn key_for(user_id: Option<&str>, ip: &ClientIp) -> String {
    match user_id {
        Some(id) => format!("user:{id}"),
        None => format!("ip:{}", ip_bucket(&ip.0)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bucket_refills() {
        let rl = RateLimiter::new(true);
        let t0 = Instant::now();
        for _ in 0..10 {
            rl.check_at(Limit::Auth, "a", t0).unwrap();
        }
        let err = rl.check_at(Limit::Auth, "a", t0).unwrap_err();
        match err {
            AppError::RateLimited { retry_after } => assert_eq!(retry_after, 6),
            other => panic!("{other:?}"),
        }
        // Another key is independent.
        rl.check_at(Limit::Auth, "b", t0).unwrap();
        // 6 seconds refill one token (10/min).
        rl.check_at(Limit::Auth, "a", t0 + Duration::from_secs(6))
            .unwrap();
        assert!(
            rl.check_at(Limit::Auth, "a", t0 + Duration::from_secs(6))
                .is_err()
        );
    }

    fn parts(headers: &[(&str, &str)]) -> Parts {
        let mut b = axum::http::Request::builder();
        for (k, v) in headers {
            b = b.header(*k, *v);
        }
        let (mut p, _) = b.body(()).unwrap().into_parts();
        p.extensions
            .insert(ConnectInfo(SocketAddr::from(([192, 0, 2, 1], 1234))));
        p
    }

    #[test]
    fn client_ip_trusted_hops() {
        let xff = [("x-forwarded-for", "6.6.6.6, 1.1.1.1, 10.0.0.5")];
        assert_eq!(client_ip(&parts(&xff), 0), "192.0.2.1");
        assert_eq!(client_ip(&parts(&xff), 1), "10.0.0.5");
        assert_eq!(client_ip(&parts(&xff), 2), "1.1.1.1");
        assert_eq!(client_ip(&parts(&xff), 3), "6.6.6.6");
        // Fewer entries than trusted hops: fall back to the connection address.
        assert_eq!(client_ip(&parts(&xff), 4), "192.0.2.1");
        // Multiple header lines are combined in order.
        let multi = [
            ("x-forwarded-for", "6.6.6.6"),
            ("x-forwarded-for", "1.1.1.1"),
        ];
        assert_eq!(client_ip(&parts(&multi), 1), "1.1.1.1");
        // X-Real-IP only without X-Forwarded-For.
        let both = [("x-forwarded-for", "1.1.1.1"), ("x-real-ip", "9.9.9.9")];
        assert_eq!(client_ip(&parts(&both), 1), "1.1.1.1");
        assert_eq!(client_ip(&parts(&both), 2), "192.0.2.1");
        assert_eq!(client_ip(&parts(&[("x-real-ip", "9.9.9.9")]), 1), "9.9.9.9");
        assert_eq!(client_ip(&parts(&[]), 1), "192.0.2.1");
        // Empty entry at the trusted position is ignored.
        assert_eq!(
            client_ip(&parts(&[("x-forwarded-for", "1.1.1.1, ")]), 1),
            "192.0.2.1"
        );
    }

    #[test]
    fn ipv6_clients_are_keyed_by_64() {
        let key = |ip: &str| key_for(None, &ClientIp(ip.to_string()));
        // IPv4 unchanged.
        assert_eq!(key("192.0.2.1"), "ip:192.0.2.1");
        assert_ne!(key("192.0.2.1"), key("192.0.2.2"));
        // One /64, whatever the interface id, and however the address is written.
        assert_eq!(key("2001:db8:1:2::1"), "ip:2001:db8:1:2::/64");
        assert_eq!(
            key("2001:db8:1:2:ffff:ffff:ffff:ffff"),
            "ip:2001:db8:1:2::/64"
        );
        assert_eq!(
            key("2001:0DB8:0001:0002:0:0:0:abcd"),
            "ip:2001:db8:1:2::/64"
        );
        // A neighbouring /64 is another client.
        assert_eq!(key("2001:db8:1:3::1"), "ip:2001:db8:1:3::/64");
        assert_eq!(key("::1"), "ip:::/64");
        assert_eq!(key("fe80::1:2:3:4"), "ip:fe80::/64");
        // IPv4-mapped IPv6 (dual-stack sockets) is the IPv4 client, not one shared /64.
        assert_eq!(key("::ffff:192.0.2.1"), "ip:192.0.2.1");
        assert_ne!(key("::ffff:192.0.2.1"), key("::ffff:198.51.100.7"));
        // Not an IP: kept as is.
        assert_eq!(key("unknown"), "ip:unknown");
        assert_eq!(key("[2001:db8::1]:443"), "ip:[2001:db8::1]:443");
        // Users are keyed by id.
        assert_eq!(
            key_for(Some("u1"), &ClientIp("2001:db8::1".into())),
            "user:u1"
        );
    }

    #[test]
    fn ipv6_64_shares_one_bucket() {
        let rl = RateLimiter::new(true);
        let t0 = Instant::now();
        for i in 0..10 {
            let ip = ClientIp(format!("2001:db8:aa:bb::{i:x}"));
            rl.check_at(Limit::Auth, &key_for(None, &ip), t0).unwrap();
        }
        let other_host = ClientIp("2001:db8:aa:bb:dead:beef:0:1".into());
        assert!(
            rl.check_at(Limit::Auth, &key_for(None, &other_host), t0)
                .is_err()
        );
        let other_net = ClientIp("2001:db8:aa:bc::1".into());
        rl.check_at(Limit::Auth, &key_for(None, &other_net), t0)
            .unwrap();
        let v4 = ClientIp("203.0.113.9".into());
        rl.check_at(Limit::Auth, &key_for(None, &v4), t0).unwrap();
    }

    #[test]
    fn play_dedupe_window() {
        let d = PlayDedupe::new();
        let t0 = Instant::now();
        assert!(d.should_count_at("g", "ip:1", t0));
        assert!(!d.should_count_at("g", "ip:1", t0 + Duration::from_secs(599)));
        assert!(d.should_count_at("g", "ip:2", t0));
        assert!(d.should_count_at("h", "ip:1", t0));
        assert!(d.should_count_at("g", "ip:1", t0 + Duration::from_secs(600)));
    }

    #[test]
    fn manual_clock_drives_refill_and_refund() {
        let clock = ManualClock::new();
        let rl = RateLimiter::with_clock(true, clock.clock());
        for _ in 0..10 {
            rl.check(Limit::Auth, "a").unwrap();
        }
        assert!(rl.check(Limit::Auth, "a").is_err());
        clock.advance(Duration::from_millis(5999));
        assert!(rl.check(Limit::Auth, "a").is_err());
        clock.advance(Duration::from_millis(1));
        rl.check(Limit::Auth, "a").unwrap();
        assert!(rl.check(Limit::Auth, "a").is_err());
        // A refund gives the token back, but never above the capacity.
        rl.refund(Limit::Auth, "a");
        rl.check(Limit::Auth, "a").unwrap();
        rl.check(Limit::Auth, "b").unwrap();
        for _ in 0..5 {
            rl.refund(Limit::Auth, "b");
        }
        for _ in 0..10 {
            rl.check(Limit::Auth, "b").unwrap();
        }
        assert!(rl.check(Limit::Auth, "b").is_err());
    }

    #[test]
    fn check_all_is_all_or_nothing() {
        let clock = ManualClock::new();
        let rl = RateLimiter::with_clock(true, clock.clock());
        let both = ["user:u".to_string(), "ip:1".to_string()];
        for _ in 0..10 {
            rl.check(Limit::Auth, "ip:1").unwrap();
        }
        // The IP bucket is empty: nothing is taken from the user's.
        assert!(matches!(
            rl.check_all(Limit::Auth, &both),
            Err(AppError::RateLimited { retry_after: 6 })
        ));
        for _ in 0..10 {
            rl.check(Limit::Auth, "user:u").unwrap();
        }
        assert!(rl.check(Limit::Auth, "user:u").is_err());
        // Duplicates are charged once.
        let dup = ["ip:2".to_string(), "ip:2".to_string()];
        for _ in 0..10 {
            rl.check_all(Limit::Auth, &dup).unwrap();
        }
        assert!(rl.check_all(Limit::Auth, &dup).is_err());
    }

    #[test]
    fn busy_refunds_once_per_interval() {
        let clock = ManualClock::new();
        let rl = RateLimiter::with_clock(true, clock.clock());
        for _ in 0..10 {
            rl.check(Limit::Auth, "a").unwrap();
        }
        assert!(rl.refund_busy(Limit::Auth, "a"));
        assert!(!rl.refund_busy(Limit::Auth, "a"));
        assert!(rl.refund_busy(Limit::Auth, "b"), "per key");
        rl.check(Limit::Auth, "a").unwrap();
        assert!(rl.check(Limit::Auth, "a").is_err());
        clock.advance(BUSY_REFUND_INTERVAL - Duration::from_millis(1));
        assert!(!rl.refund_busy(Limit::Auth, "a"));
        clock.advance(Duration::from_millis(1));
        assert!(rl.refund_busy(Limit::Auth, "a"));
    }

    #[test]
    fn disabled_never_limits() {
        let rl = RateLimiter::new(false);
        for _ in 0..100 {
            rl.check(Limit::Auth, "a").unwrap();
        }
    }
}
