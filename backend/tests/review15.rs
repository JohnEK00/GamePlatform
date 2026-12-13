//! REVIEW-2026-12-13-15 backend findings:
//! - M1: the search gate is fair. At most two searches in flight per rate-limit key (the search
//!   page's counts plus list), signed-in searches also spend the address's bucket, one bounded
//!   first-come-first-served wait (250 ms) for a key slot and a permit, and a busy answer
//!   refunds at most once a second per bucket.
//! - L4: the `.map` source-map rule covers `/assets/**`, root-level paths and real files only,
//!   so client routes such as `/tags/road.map` get the page.

mod common;

use std::time::{Duration, Instant};

use axum::http::{Method, StatusCode};
use common::*;
use tokio::sync::oneshot;
use webgame_server::AppResult;
use webgame_server::ratelimit::ClientIp;
use webgame_server::routes::search::{SearchTicket, gated};

const A: &str = "198.51.100.10";
const B: &str = "203.0.113.20";
const C: &str = "192.0.2.30";

/// Every request shape behind the search gate.
const GATED: [&str; 6] = [
    "/api/search?q=pu",
    "/api/search/people?q=ava",
    "/api/search/collections?q=picks",
    "/api/search/tags?q=pu",
    "/api/games?q=pu",
    "/api/tags/puzzle/collections",
];

async fn search_from(t: &TestApp, uri: &str, tok: Option<&str>, ip: &str) -> Resp {
    t.send(
        Method::GET,
        uri,
        tok,
        None,
        vec![],
        &[("x-forwarded-for", ip)],
    )
    .await
}

fn assert_busy(r: &Resp, label: &str) {
    assert_eq!(
        r.status,
        StatusCode::SERVICE_UNAVAILABLE,
        "{label}: {}",
        r.text()
    );
    assert_eq!(r.error_code(), "unavailable", "{label}");
    assert_eq!(
        r.json()["error"]["message"],
        "Search is busy; try again in a moment",
        "{label}"
    );
    assert_eq!(r.header("retry-after"), "1", "{label}");
}

fn assert_limited(r: &Resp, label: &str) {
    assert_eq!(
        r.status,
        StatusCode::TOO_MANY_REQUESTS,
        "{label}: {}",
        r.text()
    );
    assert_eq!(r.error_code(), "rate_limited", "{label}");
}

fn assert_ok(r: &Resp, label: &str) {
    assert_eq!(r.status, StatusCode::OK, "{label}: {}", r.text());
}

fn ticket(user: Option<&str>, ip: &str) -> SearchTicket {
    SearchTicket::new(user, &ClientIp(ip.to_string()))
}

/// A long search: runs `gated` for `ticket` with work that lasts until the sender fires.
/// Returns once the search holds its permit.
struct Held {
    release: oneshot::Sender<()>,
    task: tokio::task::JoinHandle<AppResult<()>>,
}

async fn hold(t: &TestApp, ticket: SearchTicket) -> Held {
    let (release, rx) = oneshot::channel::<()>();
    let (started_tx, started) = oneshot::channel::<()>();
    let state = t.state.clone();
    let task = tokio::spawn(async move {
        gated(&state, &ticket, async move {
            let _ = started_tx.send(());
            let _ = rx.await;
            Ok(())
        })
        .await
    });
    tokio::time::timeout(Duration::from_secs(5), started)
        .await
        .expect("the held search never started")
        .expect("the held search was turned away");
    Held { release, task }
}

async fn wait_until(what: &str, mut cond: impl FnMut() -> bool) {
    let start = Instant::now();
    while !cond() {
        assert!(
            start.elapsed() < Duration::from_secs(5),
            "timed out: {what}"
        );
        tokio::time::sleep(Duration::from_millis(2)).await;
    }
}

async fn user_id(t: &TestApp, username: &str) -> String {
    sqlx::query_scalar("SELECT id FROM users WHERE username = ?")
        .bind(username)
        .fetch_one(&t.state.db)
        .await
        .unwrap()
}

// ---------------------------------------------------------------------------
// M1: two searches per key (the search page pattern)
// ---------------------------------------------------------------------------

const COUNTS: &str = "/api/search?q=pu";
const PEOPLE: &str = "/api/search/people?q=pu";

/// The search page sends its counts and its tab's list at the same time. With the gate
/// otherwise idle both succeed, for a signed-in user and for an anonymous one, and for both at
/// once.
#[tokio::test]
async fn search_page_counts_and_list_together() {
    let t = setup_with(|c| c.trust_proxy = 1).await;
    let (mia, _) = t.register("mia").await;
    let (counts, list) = tokio::join!(
        search_from(&t, COUNTS, Some(&mia), A),
        search_from(&t, PEOPLE, Some(&mia), A),
    );
    assert_ok(&counts, "mia counts");
    assert_ok(&list, "mia people");
    let (counts, list) = tokio::join!(
        search_from(&t, COUNTS, None, B),
        search_from(&t, PEOPLE, None, B),
    );
    assert_ok(&counts, "anon counts");
    assert_ok(&list, "anon people");
    let (c1, l1, c2, l2) = tokio::join!(
        search_from(&t, COUNTS, Some(&mia), A),
        search_from(&t, PEOPLE, Some(&mia), A),
        search_from(&t, COUNTS, None, B),
        search_from(&t, PEOPLE, None, B),
    );
    for (r, label) in [(c1, "c1"), (l1, "l1"), (c2, "c2"), (l2, "l2")] {
        assert_ok(&r, label);
    }
    assert!(t.state.search_in_flight.is_empty());
    assert_eq!(t.state.search_slots.available_permits(), 3);
}

/// The same pattern, made deterministic: while one of a key's searches is still running (held
/// open), its second search is served at once; both claims count against the key.
#[tokio::test]
async fn a_key_gets_its_second_search_while_the_first_runs() {
    let t = setup_with(|c| {
        c.trust_proxy = 1;
        c.search_wait = Duration::ZERO;
    })
    .await;
    let (mia, _) = t.register("mia").await;
    let mia_id = user_id(&t, "mia").await;

    let m = hold(&t, ticket(Some(&mia_id), A)).await;
    assert_eq!(t.state.search_in_flight.count(&format!("user:{mia_id}")), 1);
    assert_eq!(t.state.search_in_flight.count(&format!("ip:{A}")), 1);
    assert_ok(&search_from(&t, PEOPLE, Some(&mia), A).await, "mia list");
    m.release.send(()).unwrap();
    m.task.await.unwrap().unwrap();

    let a = hold(&t, ticket(None, B)).await;
    assert_ok(&search_from(&t, PEOPLE, None, B).await, "anon list");
    a.release.send(()).unwrap();
    a.task.await.unwrap().unwrap();
    assert!(t.state.search_in_flight.is_empty());
}

/// A third concurrent search from one key waits (bounded by the 250 ms wait), then answers
/// 503; it is served if one of the key's searches finishes during the wait. Other keys are
/// served meanwhile. A signed-in search claims both the user and the address.
#[tokio::test]
async fn a_third_search_from_one_key_waits_then_is_busy() {
    let t = setup_with(|c| {
        c.trust_proxy = 1;
        c.search_concurrency = 4;
        c.search_wait = Duration::from_millis(250);
    })
    .await;
    let (mia, _) = t.register("mia").await;
    let mia_id = user_id(&t, "mia").await;

    let a1 = hold(&t, ticket(None, A)).await;
    let a2 = hold(&t, ticket(None, A)).await;
    assert_eq!(t.state.search_in_flight.count(&format!("ip:{A}")), 2);
    assert_eq!(t.state.search_slots.available_permits(), 2);

    let start = Instant::now();
    assert_busy(&search_from(&t, COUNTS, None, A).await, "third from A");
    let waited = start.elapsed();
    assert!(waited >= Duration::from_millis(240), "{waited:?}");
    assert!(waited < Duration::from_secs(2), "{waited:?}");
    // Signed in on address A: the address is at its cap.
    assert_busy(&search_from(&t, COUNTS, Some(&mia), A).await, "mia@A");
    // Other keys are served, and the same account elsewhere.
    assert_ok(&search_from(&t, COUNTS, None, B).await, "B");
    assert_ok(&search_from(&t, COUNTS, Some(&mia), B).await, "mia@B");
    // The gate itself enforces it.
    let state = t.state.clone();
    assert!(
        gated(&state, &ticket(Some(&mia_id), A), async { Ok(()) })
            .await
            .is_err()
    );

    // One of A's searches finishes during the wait: the waiting third is served.
    let waiter = async {
        let start = Instant::now();
        let r = search_from(&t, COUNTS, None, A).await;
        (r, start.elapsed())
    };
    let finisher = async {
        tokio::time::sleep(Duration::from_millis(80)).await;
        a1.release.send(()).unwrap();
    };
    let ((r, waited), ()) = tokio::join!(waiter, finisher);
    assert_ok(&r, "A served after a slot freed");
    assert!(waited >= Duration::from_millis(80), "{waited:?}");
    a1.task.await.unwrap().unwrap();

    a2.release.send(()).unwrap();
    a2.task.await.unwrap().unwrap();
    assert!(t.state.search_in_flight.is_empty());
    assert_eq!(t.state.search_slots.available_permits(), 4);
}

/// The permit and the key claim stay with the statements, not with the request: a caller that
/// goes away (client disconnect) does not free either until the work finishes.
#[tokio::test]
async fn permit_and_claim_outlive_a_dropped_request() {
    let t = setup_with(|c| {
        c.trust_proxy = 1;
        c.search_wait = Duration::ZERO;
    })
    .await;
    let held = hold(&t, ticket(None, A)).await;
    held.task.abort();
    assert!(held.task.await.unwrap_err().is_cancelled());
    assert_eq!(t.state.search_slots.available_permits(), 2);
    assert_eq!(t.state.search_in_flight.count(&format!("ip:{A}")), 1);
    // The orphaned search still counts: A has only one more slot.
    let other = hold(&t, ticket(None, A)).await;
    assert_busy(&search_from(&t, GATED[0], None, A).await, "A at its cap");
    other.release.send(()).unwrap();
    other.task.await.unwrap().unwrap();

    held.release.send(()).unwrap();
    let state = t.state.clone();
    wait_until("permit returned", || {
        state.search_slots.available_permits() == 3
    })
    .await;
    wait_until("claim released", || state.search_in_flight.is_empty()).await;
    assert_ok(&search_from(&t, GATED[0], None, A).await, "after");
}

// ---------------------------------------------------------------------------
// M1: signed-in searches spend the address's bucket too
// ---------------------------------------------------------------------------

#[tokio::test]
async fn signed_in_searches_spend_the_ip_bucket() {
    let t = setup_with(|c| {
        c.rate_limit = true;
        c.trust_proxy = 1;
    })
    .await;
    let mut toks = Vec::new();
    for name in ["ava", "ben", "cal", "dan"] {
        toks.push(t.register(name).await.0);
    }
    // Three accounts on one address share its 120 a minute.
    for i in 0..120 {
        let uri = GATED[i % GATED.len()];
        assert_ok(&search_from(&t, uri, Some(&toks[i % 3]), A).await, uri);
    }
    assert_limited(
        &search_from(&t, GATED[0], Some(&toks[3]), A).await,
        "fresh account, same address",
    );
    assert_limited(&search_from(&t, GATED[4], None, A).await, "anonymous");
    for tok in &toks[..3] {
        assert_limited(&search_from(&t, GATED[1], Some(tok), A).await, "account");
    }
    // Elsewhere, each account still has its own bucket: ava spent 40 at A.
    assert_ok(&search_from(&t, GATED[0], Some(&toks[0]), B).await, "ava@B");
    for i in 0..79u32 {
        let ip = format!("10.0.{i}.1");
        assert_ok(&search_from(&t, GATED[0], Some(&toks[0]), &ip).await, &ip);
    }
    let fresh = "10.9.9.9";
    assert_limited(
        &search_from(&t, GATED[0], Some(&toks[0]), fresh).await,
        "ava's own bucket",
    );
    // All or nothing: the refused request took nothing from the fresh address.
    for _ in 0..120 {
        assert_ok(&search_from(&t, GATED[2], None, fresh).await, fresh);
    }
    assert_limited(&search_from(&t, GATED[2], None, fresh).await, fresh);
    // Without `q`, `GET /api/games` is still free.
    assert_ok(&search_from(&t, "/api/games", None, A).await, "no q");
    // The bucket refills: 120/min is one token every 0.5 s.
    t.clock.advance(Duration::from_millis(500));
    assert_ok(
        &search_from(&t, GATED[0], Some(&toks[3]), A).await,
        "after refill",
    );
    assert_limited(&search_from(&t, GATED[0], None, A).await, "spent again");
}

// ---------------------------------------------------------------------------
// M1: busy refunds are not a free poll
// ---------------------------------------------------------------------------

#[tokio::test]
async fn polling_a_busy_gate_spends_the_quota() {
    let t = setup_with(|c| {
        c.rate_limit = true;
        c.trust_proxy = 1;
        c.search_wait = Duration::ZERO;
    })
    .await;
    let full = t
        .state
        .search_slots
        .clone()
        .try_acquire_many_owned(3)
        .unwrap();
    // The first busy answer is refunded; the next 120 in the same second are not.
    for i in 0..121 {
        assert_busy(&search_from(&t, GATED[i % GATED.len()], None, A).await, "A");
    }
    assert_limited(&search_from(&t, GATED[0], None, A).await, "A polled out");
    // A second later: 2 tokens refilled, and one more refund.
    t.clock.advance(Duration::from_secs(1));
    for _ in 0..3 {
        assert_busy(&search_from(&t, GATED[0], None, A).await, "A");
    }
    assert_limited(&search_from(&t, GATED[0], None, A).await, "A again");

    // Signed in: both the account's and the address's buckets follow the rule.
    let (mia, _) = t.register("mia").await;
    for _ in 0..121 {
        assert_busy(&search_from(&t, GATED[0], Some(&mia), B).await, "mia@B");
    }
    assert_limited(&search_from(&t, GATED[0], Some(&mia), C).await, "mia@C");
    assert_limited(&search_from(&t, GATED[0], None, B).await, "anon@B");
    drop(full);

    // A key at its own cap follows the same rule: one refund, then polling costs.
    let h1 = hold(&t, ticket(None, C)).await;
    let h2 = hold(&t, ticket(None, C)).await;
    for _ in 0..121 {
        assert_busy(&search_from(&t, GATED[0], None, C).await, "C");
    }
    assert_limited(&search_from(&t, GATED[0], None, C).await, "C polled out");
    for h in [h1, h2] {
        h.release.send(()).unwrap();
        h.task.await.unwrap().unwrap();
    }
}

// ---------------------------------------------------------------------------
// M1: other clients get through while one key floods
// ---------------------------------------------------------------------------

/// With `SEARCH_CONCURRENCY = 3`, a key holding its two searches leaves a permit for others:
/// its flood waits on its own key slots (and gets 503s), while other clients are served, and a
/// permit freed during another client's wait goes to that client.
#[tokio::test]
async fn other_clients_get_through_while_one_key_floods() {
    let t = setup_with(|c| {
        c.trust_proxy = 1;
        c.search_concurrency = 3;
        c.search_wait = Duration::from_millis(250);
    })
    .await;
    // A's two long searches hold two of the three permits; A floods meanwhile.
    let a1 = hold(&t, ticket(None, A)).await;
    let a2 = hold(&t, ticket(None, A)).await;
    let flood = async {
        let mut busy = 0;
        for i in 0..6 {
            let r = search_from(&t, GATED[i % GATED.len()], None, A).await;
            assert_busy(&r, "flood");
            busy += 1;
        }
        busy
    };
    let others = async {
        let mut ok = 0;
        for i in 0..12 {
            let ip = if i % 2 == 0 { B } else { C };
            let r = search_from(&t, GATED[i % GATED.len()], None, ip).await;
            assert_ok(&r, ip);
            ok += 1;
            tokio::task::yield_now().await;
        }
        ok
    };
    let (busy, ok) = tokio::join!(flood, others);
    assert_eq!((busy, ok), (6, 12));

    // Every permit busy (A's two plus someone else's long search). B waits in line, A keeps
    // flooding, and the permit freed during B's wait goes to B, not to A.
    let other = t.state.search_slots.clone().try_acquire_owned().unwrap();
    let waiter = async {
        let start = Instant::now();
        let r = search_from(&t, GATED[0], None, B).await;
        (r, start.elapsed())
    };
    let flood_a = async {
        for i in 0..2 {
            assert_busy(
                &search_from(&t, GATED[i % GATED.len()], None, A).await,
                "flood while B waits",
            );
        }
    };
    let freer = async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        drop(other);
    };
    let ((r, waited), (), ()) = tokio::join!(waiter, flood_a, freer);
    assert_ok(&r, "B served from the queue");
    assert!(waited >= Duration::from_millis(100), "{waited:?}");

    // The wait is bounded: with every permit held past it, the answer is a 503.
    let t2 = setup_with(|c| {
        c.trust_proxy = 1;
        c.search_wait = Duration::from_millis(250);
    })
    .await;
    let full = t2
        .state
        .search_slots
        .clone()
        .try_acquire_many_owned(3)
        .unwrap();
    let start = Instant::now();
    assert_busy(&search_from(&t2, GATED[0], None, B).await, "bounded");
    let waited = start.elapsed();
    assert!(waited >= Duration::from_millis(240), "{waited:?}");
    assert!(waited < Duration::from_secs(2), "{waited:?}");
    assert!(t2.state.search_in_flight.is_empty());
    drop(full);
    assert_ok(&search_from(&t2, GATED[0], None, B).await, "after");

    for a in [a1, a2] {
        a.release.send(()).unwrap();
        a.task.await.unwrap().unwrap();
    }
    assert!(t.state.search_in_flight.is_empty());
}

// ---------------------------------------------------------------------------
// L4: `.map` client routes
// ---------------------------------------------------------------------------

const INDEX: &str = "<!doctype html><html><head><title>App</title></head><body></body></html>";

async fn web_app() -> (TestApp, tempfile::TempDir) {
    let web_dir = test_dir();
    let web = web_dir.path().to_path_buf();
    std::fs::create_dir_all(web.join("assets")).unwrap();
    std::fs::create_dir_all(web.join("sub")).unwrap();
    std::fs::write(web.join("index.html"), INDEX).unwrap();
    std::fs::write(web.join("assets/app.js"), "console.log(1)").unwrap();
    std::fs::write(web.join("assets/app.js.map"), "{}").unwrap();
    std::fs::write(web.join("stray.map"), "{}").unwrap();
    std::fs::write(web.join("sub/real.js.map"), "{}").unwrap();
    let dist = web.clone();
    let t = setup_with(move |c| c.web_dist = Some(dist)).await;
    (t, web_dir)
}

#[tokio::test]
async fn map_rule_spares_client_routes() {
    let (t, _web) = web_app().await;
    // Client routes ending in `.map` get the page.
    for uri in [
        "/tags/road.map",
        "/tags/mind.MAP",
        "/tags/road.map/",
        "/tags/road%2Emap",
        "/u/someone.map",
        "/games/abc.map",
        "/collections/x.map",
        "/posts/p.map",
        "/sub/missing.map",
        "/a/b/c.map",
    ] {
        let r = t.get(uri, None).await;
        assert_eq!(r.status, StatusCode::OK, "{uri}: {}", r.text());
        assert_eq!(r.text(), INDEX, "{uri}");
        assert_eq!(r.header("cache-control"), "no-cache", "{uri}");
    }
    // Source maps stay 404: under `/assets/`, at the root, or a real file anywhere.
    for uri in [
        "/assets/app.js.map",
        "/assets/app.js.MAP",
        "/assets/app.js%2Emap",
        "/assets/missing.map",
        "/assets/deep/er.map",
        "/stray.map",
        "/nothing.map",
        "/nothing.map/",
        "/sub/real.js.map",
        "/sub/real.js.%6dap",
        "/tags/..%2F..%2Fstray.map",
        "/tags/%2e%2e/stray.map",
        "/tags/a%5Cb.map",
    ] {
        let r = t.get(uri, None).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND, "{uri}: {}", r.text());
        assert_eq!(r.error_code(), "not_found", "{uri}");
    }
    // Everything else is unchanged.
    let r = t.get("/assets/app.js", None).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.text(), "console.log(1)");
    let r = t.get("/tags/road", None).await;
    assert_eq!(r.text(), INDEX);
}
