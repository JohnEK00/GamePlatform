//! Review 17 (docs/reviews/REVIEW-2026-12-21-17.md), backend findings:
//! - M1: `GET /api/games?q=` applies the 100-code-point `q` cap of `/api/search*`.
//! - L1: with `CREATORS_TTL_SECS = 0` the tag collections route never builds the snapshot.
//! - L2: the snapshot rows are re-checked for a published game carrying the tag.

mod common;

use std::time::Duration;

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{Value, json};

fn s(v: &Value) -> String {
    v.as_str()
        .unwrap_or_else(|| panic!("not a string: {v}"))
        .to_string()
}

fn ids(v: &Value) -> Vec<String> {
    v["items"]
        .as_array()
        .unwrap_or_else(|| panic!("no items: {v}"))
        .iter()
        .map(|c| s(&c["id"]))
        .collect()
}

async fn get_ok(t: &TestApp, uri: &str) -> Value {
    let r = t.get(uri, None).await;
    assert_eq!(r.status, StatusCode::OK, "{uri}: {}", r.text());
    r.json()
}

/// `q` with `n` code points: multi-byte letters, so a byte count would get it wrong.
fn q_of(n: usize) -> String {
    "é".repeat(n)
}

fn encode(q: &str) -> String {
    q.chars()
        .map(|c| {
            let mut buf = [0u8; 4];
            c.encode_utf8(&mut buf)
                .bytes()
                .map(|b| format!("%{b:02X}"))
                .collect::<String>()
        })
        .collect()
}

// ---------------------------------------------------------------------------
// M1
// ---------------------------------------------------------------------------

#[tokio::test]
async fn games_q_over_100_code_points_is_a_400_like_search() {
    let t = setup().await;
    let (tok, _) = t.register("mia").await;
    t.create_game(&tok, "Pixel Quest", "arcade", true).await;

    let long = encode(&q_of(101));
    let games = t.get(&format!("/api/games?q={long}"), None).await;
    assert_eq!(games.status, StatusCode::BAD_REQUEST, "{}", games.text());
    assert_eq!(games.error_code(), "bad_request");
    assert_eq!(
        games.json()["error"]["message"],
        "q must be at most 100 characters"
    );
    // The same error body as `/api/search`.
    let search = t.get(&format!("/api/search?q={long}"), None).await;
    assert_eq!(search.status, StatusCode::BAD_REQUEST);
    assert_eq!(games.json(), search.json());
    // Every sort, a tag and `owner` too; surrounding whitespace is trimmed first.
    for extra in [
        "&sort=relevance",
        "&sort=trending",
        "&tag=arcade",
        "&owner=mia",
    ] {
        let r = t.get(&format!("/api/games?q={long}{extra}"), None).await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST, "{extra}: {}", r.text());
    }
    let padded = format!("%20%20{}%20%20", encode(&q_of(100)));
    let v = get_ok(&t, &format!("/api/games?q={padded}")).await;
    assert_eq!(v["total"], 0);

    // Exactly 100 code points: 200 (no match), also with relevance; a matching 100-character
    // term with ASCII letters (FTS-eligible) finds the game.
    for extra in ["", "&sort=relevance", "&sort=new"] {
        let v = get_ok(&t, &format!("/api/games?q={}{extra}", encode(&q_of(100)))).await;
        assert_eq!(v["items"], json!([]), "{extra}");
    }
    let text: String = "pixel ".repeat(17).chars().take(100).collect();
    assert_eq!(text.chars().count(), 100);
    let (tok2, _) = t.register("ana").await;
    let gid = s(&t.create_game(&tok2, "Long", "", true).await["id"]);
    let r = t
        .json(
            Method::PATCH,
            &format!("/api/games/{gid}"),
            Some(&tok2),
            json!({ "description": format!("x {text} y") }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let v = get_ok(&t, &format!("/api/games?q={}", text.replace(' ', "%20"))).await;
    assert_eq!(ids(&v), [gid]);
    let r = t
        .get(&format!("/api/games?q={}x", text.replace(' ', "%20")), None)
        .await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST, "{}", r.text());

    // Without `q` (or a blank one) nothing changes.
    for uri in ["/api/games", "/api/games?q=", "/api/games?q=%20%20"] {
        let v = get_ok(&t, uri).await;
        assert_eq!(v["total"], 2, "{uri}");
    }
}

/// The rate limit comes before `q` (API "Order of checks"): an over-long `q` spends a token.
#[tokio::test]
async fn games_q_cap_comes_after_the_rate_limit() {
    let t = setup_with(|c| c.rate_limit = true).await;
    let uri = format!("/api/games?q={}", encode(&q_of(101)));
    for i in 0..120 {
        let r = t.get(&uri, None).await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST, "#{i}: {}", r.text());
    }
    let r = t.get(&uri, None).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{}", r.text());
    assert_eq!(r.error_code(), "rate_limited");
}

// ---------------------------------------------------------------------------
// L1
// ---------------------------------------------------------------------------

#[tokio::test]
async fn ttl_zero_tag_collections_never_build_the_snapshot() {
    let t = setup().await;
    assert!(t.state.config.creators_ttl.is_zero());
    let (tok, _) = t.register("mia").await;
    let g1 = s(&t.create_game(&tok, "Haunt", "horror", true).await["id"]);
    let r = t
        .json(
            Method::POST,
            "/api/collections",
            Some(&tok),
            json!({ "title": "Scary", "visibility": "public" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    let cid = s(&r.json()["id"]);
    let r = t
        .send(
            Method::PUT,
            &format!("/api/collections/{cid}/games/{g1}"),
            Some(&tok),
            None,
            vec![],
            &[],
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());

    // A hot tag and a non-hot one: served live, and the snapshot is never built.
    for _ in 0..3 {
        let v = get_ok(&t, "/api/tags/horror/collections").await;
        assert_eq!(ids(&v), std::slice::from_ref(&cid));
        assert_eq!(v["total"], 1);
        let v = get_ok(&t, "/api/tags/nothing/collections").await;
        assert_eq!(v["total"], 0);
    }
    assert_eq!(t.state.tag_collections.refresh_count(), 0);
    assert_eq!(t.state.tag_collections.failure_count(), 0);
    assert!(t.state.tag_collections.current().is_none());

    // It is the gated live path: with every search permit held, even the hot tag is busy.
    let held = t
        .state
        .search_slots
        .clone()
        .try_acquire_many_owned(3)
        .unwrap();
    let r = t.get("/api/tags/horror/collections", None).await;
    assert_eq!(r.status, StatusCode::SERVICE_UNAVAILABLE, "{}", r.text());
    drop(held);
    assert_eq!(t.state.tag_collections.refresh_count(), 0);
}

// ---------------------------------------------------------------------------
// L2
// ---------------------------------------------------------------------------

#[tokio::test]
async fn snapshot_rows_recheck_the_tag_match() {
    let t = setup_with(|c| c.creators_ttl = Duration::from_secs(3600)).await;
    let (tok, _) = t.register("mia").await;
    let game = |title: &'static str, tags: &'static str| {
        let t = &t;
        let tok = &tok;
        async move { s(&t.create_game(tok, title, tags, true).await["id"]) }
    };
    let collection = |title: &'static str, games: Vec<String>| {
        let t = &t;
        let tok = &tok;
        async move {
            let r = t
                .json(
                    Method::POST,
                    "/api/collections",
                    Some(tok),
                    json!({ "title": title, "visibility": "public" }),
                )
                .await;
            assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
            let cid = s(&r.json()["id"]);
            for gid in games {
                let r = t
                    .send(
                        Method::PUT,
                        &format!("/api/collections/{cid}/games/{gid}"),
                        Some(tok),
                        None,
                        vec![],
                        &[],
                    )
                    .await;
                assert_eq!(r.status, StatusCode::OK, "{}", r.text());
            }
            cid
        }
    };
    // Each collection holds one horror game and one untagged published game.
    let unpub = game("Unpub", "horror").await;
    let untag = game("Untag", "horror").await;
    let removed = game("Removed", "horror").await;
    let keep = game("Keep", "horror").await;
    let mut cols = Vec::new();
    for (title, g) in [
        ("C unpublish", &unpub),
        ("C untag", &untag),
        ("C remove", &removed),
        ("C keep", &keep),
    ] {
        let other = game("Other", "").await;
        cols.push(collection(title, vec![g.clone(), other]).await);
    }
    let [c_unpub, c_untag, c_removed, c_keep] = <[String; 4]>::try_from(cols).unwrap();

    assert!(t.state.tag_collections.refresh_now(&t.state.db).await);
    let snap = t.state.tag_collections.current().unwrap();
    assert!(
        snap.window("horror", 0, 12).is_some(),
        "horror is hot: {:?}",
        snap.order
    );
    let uri = "/api/tags/horror/collections";
    let v = get_ok(&t, uri).await;
    let mut all = ids(&v);
    all.sort();
    let mut want = vec![
        c_unpub.clone(),
        c_untag.clone(),
        c_removed.clone(),
        c_keep.clone(),
    ];
    want.sort();
    assert_eq!(all, want);
    assert_eq!(v["total"], 4);

    // Served from the snapshot (no permit needed) from here on.
    let held = t
        .state
        .search_slots
        .clone()
        .try_acquire_many_owned(3)
        .unwrap();
    let refreshes = t.state.tag_collections.refresh_count();

    // Unpublish the only horror game: the collection still has a published game, but it
    // drops out at once. The total refreshes later.
    let r = t
        .json(
            Method::PATCH,
            &format!("/api/games/{unpub}"),
            Some(&tok),
            json!({ "published": false }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let v = get_ok(&t, uri).await;
    assert!(!ids(&v).contains(&c_unpub), "{v}");
    assert_eq!(ids(&v).len(), 3);
    assert_eq!(v["total"], 4);

    // Untag the only horror game.
    let r = t
        .json(
            Method::PATCH,
            &format!("/api/games/{untag}"),
            Some(&tok),
            json!({ "tags": [] }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let v = get_ok(&t, uri).await;
    assert!(!ids(&v).contains(&c_untag), "{v}");
    assert_eq!(ids(&v).len(), 2);

    // Remove the only horror game from the collection.
    let r = t
        .send(
            Method::DELETE,
            &format!("/api/collections/{c_removed}/games/{removed}"),
            Some(&tok),
            None,
            vec![],
            &[],
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let v = get_ok(&t, uri).await;
    assert_eq!(ids(&v), std::slice::from_ref(&c_keep));
    assert_eq!(v["total"], 4);
    assert_eq!(t.state.tag_collections.refresh_count(), refreshes);
    drop(held);

    // Republishing brings it back at once (it is still in the snapshot's ids).
    let r = t
        .json(
            Method::PATCH,
            &format!("/api/games/{unpub}"),
            Some(&tok),
            json!({ "published": true }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let v = get_ok(&t, uri).await;
    let mut got = ids(&v);
    got.sort();
    let mut want = vec![c_unpub.clone(), c_keep.clone()];
    want.sort();
    assert_eq!(got, want);

    // After the refresh the total catches up and matches the live list.
    assert!(t.state.tag_collections.refresh_now(&t.state.db).await);
    let v = get_ok(&t, uri).await;
    assert_eq!(v["total"], 2);
    assert_eq!(ids(&v).len(), 2);
}
