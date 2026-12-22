//! Review 18 (docs/reviews/REVIEW-2026-12-22-18.md), backend findings:
//! - L1: the saved-posts cursor is a per-user keyset (tests in `tests/f055.rs`).
//! - L2: concurrency: two saves at 999 saves, and two edits of one post, reply or comment with the
//!   same `baseEditedAt`; `editedAt` is strictly increasing.
//!
//! The races follow `f057::a_lock_between_the_checks_and_the_write_is_seen`: another connection
//! holds the write lock while both requests start, so both pass their pre-checks (WAL reads)
//! and then wait at `BEGIN IMMEDIATE`; the lock is released and they write one after the other.

mod common;

use std::future::Future;
use std::time::Duration;

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{Value, json};

fn s(v: &Value) -> String {
    v.as_str()
        .unwrap_or_else(|| panic!("not a string: {v}"))
        .to_string()
}

async fn exec(t: &TestApp, sql: &str, binds: &[&str]) {
    let mut q = sqlx::query(sql);
    for b in binds {
        q = q.bind(*b);
    }
    q.execute(&t.state.db).await.unwrap();
}

async fn count(t: &TestApp, sql: &str, binds: &[&str]) -> i64 {
    let mut q = sqlx::query_scalar::<_, i64>(sql);
    for b in binds {
        q = q.bind(*b);
    }
    q.fetch_one(&t.state.db).await.unwrap()
}

async fn created(t: &TestApp, tok: &str, uri: &str, body: Value) -> Value {
    let r = t.json(Method::POST, uri, Some(tok), body).await;
    assert_eq!(r.status, StatusCode::CREATED, "{uri}: {}", r.text());
    r.json()
}

/// Runs `a` and `b` together while another connection holds the write lock, released after
/// both have had time to pass their pre-checks and reach their write transaction.
async fn race(
    t: &TestApp,
    a: impl Future<Output = Resp>,
    b: impl Future<Output = Resp>,
) -> (Resp, Resp) {
    let mut conn = t.state.db.acquire().await.unwrap();
    sqlx::query("BEGIN IMMEDIATE")
        .execute(&mut *conn)
        .await
        .unwrap();
    let release = async {
        tokio::time::sleep(Duration::from_millis(400)).await;
        sqlx::query("ROLLBACK").execute(&mut *conn).await.unwrap();
    };
    let (ra, rb, ()) = tokio::join!(a, b, release);
    drop(conn);
    (ra, rb)
}

/// Exactly one of `(a, b)` is 200 and the other is `status` with `code`; returns
/// `(the 200's body, whether it was a)`.
#[track_caller]
fn one_wins(a: &Resp, b: &Resp, status: StatusCode, code: &str) -> (Value, bool) {
    let (win, lose, first) = match (a.status, b.status) {
        (StatusCode::OK, _) => (a, b, true),
        (_, StatusCode::OK) => (b, a, false),
        _ => panic!(
            "no 200: {} {} / {} {}",
            a.status,
            a.text(),
            b.status,
            b.text()
        ),
    };
    assert_eq!(lose.status, status, "{}", lose.text());
    assert_eq!(lose.error_code(), code, "{}", lose.text());
    (win.json(), first)
}

// ---------------------------------------------------------------------------
// Saves at the cap
// ---------------------------------------------------------------------------

#[tokio::test]
async fn two_concurrent_saves_at_999_only_one_passes_the_cap() {
    let t = setup().await;
    let (mia, mia_id) = t.register("mia").await;
    let (_, kai_id) = t.register("kai").await;
    exec(
        &t,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 1000) \
         INSERT INTO posts (id, author_id, body, created_at) \
         SELECT 'cap' || i, ?1, 'post ' || i, \
                strftime('%Y-%m-%dT%H:%M:%fZ', '2026-04-01', '+' || i || ' seconds') FROM n",
        &[&kai_id],
    )
    .await;
    // 999 saves: everything but cap999 and cap1000.
    exec(
        &t,
        "INSERT INTO post_saves (user_id, post_id, created_at) \
         SELECT ?1, id, created_at FROM posts WHERE id NOT IN ('cap999', 'cap1000') ORDER BY rowid",
        &[&mia_id],
    )
    .await;
    let saves = "SELECT COUNT(*) FROM post_saves WHERE user_id = ?";
    assert_eq!(count(&t, saves, &[&mia_id]).await, 999);
    let save = |pid: &'static str| {
        let t = &t;
        let mia = mia.clone();
        async move {
            t.send(
                Method::PUT,
                &format!("/api/posts/{pid}/save"),
                Some(&mia),
                None,
                vec![],
                &[],
            )
            .await
        }
    };
    let (a, b) = race(&t, save("cap999"), save("cap1000")).await;
    let (v, first) = one_wins(&a, &b, StatusCode::UNPROCESSABLE_ENTITY, "validation");
    assert_eq!(v, json!({ "saved": true }));
    let loser = if first { &b } else { &a };
    assert_eq!(
        loser.json()["error"]["message"],
        "You can save at most 1000 posts"
    );
    assert_eq!(count(&t, saves, &[&mia_id]).await, 1000);
    let winner = if first { "cap999" } else { "cap1000" };
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM post_saves WHERE user_id = ? AND post_id = ?",
            &[&mia_id, winner]
        )
        .await,
        1
    );
}

// ---------------------------------------------------------------------------
// Concurrent edits with one baseEditedAt
// ---------------------------------------------------------------------------

async fn patch(t: &TestApp, tok: &str, uri: &str, body: Value) -> Resp {
    t.json(Method::PATCH, uri, Some(tok), body).await
}

/// Two edits of `uri` with the same `baseEditedAt` (`null`, then a real stamp): one 200, one
/// 409, and the stored item (`pick` of `GET read_uri`) has the winner's text and stamp.
async fn race_edits(t: &TestApp, tok: &str, uri: &str, read_uri: &str, pick: fn(&Value) -> Value) {
    let mut base = Value::Null;
    for round in 0..2 {
        let (one, two) = (format!("one {round}"), format!("two {round}"));
        let (a, b) = race(
            t,
            patch(t, tok, uri, json!({ "body": one, "baseEditedAt": base })),
            patch(t, tok, uri, json!({ "body": two, "baseEditedAt": base })),
        )
        .await;
        let (v, first) = one_wins(&a, &b, StatusCode::CONFLICT, "conflict");
        let want = if first { &one } else { &two };
        assert_eq!(v["body"], want.as_str(), "{uri}: {v}");
        let edited_at = s(&v["editedAt"]);
        if let Value::String(prev) = &base {
            assert!(edited_at > *prev, "{uri}: {prev} {edited_at}");
        }
        let stored = t.get(read_uri, Some(tok)).await;
        assert_eq!(stored.status, StatusCode::OK, "{}", stored.text());
        let stored = stored.json();
        let item = pick(&stored);
        assert_eq!(item["body"], want.as_str(), "{uri}: {stored}");
        assert_eq!(item["editedAt"], edited_at.as_str(), "{uri}: {stored}");
        base = Value::String(edited_at);
    }
}

#[tokio::test]
async fn two_concurrent_post_edits_one_wins_one_conflicts() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let pid = s(&created(&t, &mia, "/api/posts", json!({ "body": "start" })).await["id"]);
    let uri = format!("/api/posts/{pid}");
    race_edits(&t, &mia, &uri, &uri, |v| v.clone()).await;
}

#[tokio::test]
async fn two_concurrent_reply_edits_one_wins_one_conflicts() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let (kai, _) = t.register("kai").await;
    let pid = s(&created(&t, &mia, "/api/posts", json!({ "body": "post" })).await["id"]);
    let rid = s(&created(
        &t,
        &kai,
        &format!("/api/posts/{pid}/replies"),
        json!({ "body": "start" }),
    )
    .await["id"]);
    // Read back through the reply list (one reply: `items[0]`).
    race_edits(
        &t,
        &kai,
        &format!("/api/post-replies/{rid}"),
        &format!("/api/posts/{pid}/replies"),
        |v| v["items"][0].clone(),
    )
    .await;
}

#[tokio::test]
async fn two_concurrent_comment_edits_one_wins_one_conflicts() {
    let t = setup().await;
    let (owner, _) = t.register("creator").await;
    let (kai, _) = t.register("kai").await;
    let gid = s(&t.create_game(&owner, "Fox Run", "", true).await["id"]);
    let cid = s(&created(
        &t,
        &kai,
        &format!("/api/games/{gid}/comments"),
        json!({ "body": "start" }),
    )
    .await["id"]);
    let uri = format!("/api/comments/{cid}");
    race_edits(&t, &kai, &uri, &uri, |v| v["comment"].clone()).await;
}

// ---------------------------------------------------------------------------
// editedAt is strictly increasing
// ---------------------------------------------------------------------------

/// Back-to-back edits (often in one millisecond) get strictly increasing stamps, and every
/// earlier stamp is stale afterwards.
async fn rapid_edits(t: &TestApp, tok: &str, uri: &str) {
    let mut stamps: Vec<String> = Vec::new();
    for i in 0..8 {
        let base = stamps
            .last()
            .map_or(Value::Null, |e| Value::String(e.clone()));
        let r = patch(
            t,
            tok,
            uri,
            json!({ "body": format!("v{i}"), "baseEditedAt": base }),
        )
        .await;
        assert_eq!(r.status, StatusCode::OK, "{uri} {i}: {}", r.text());
        stamps.push(s(&r.json()["editedAt"]));
    }
    assert!(stamps.windows(2).all(|w| w[0] < w[1]), "{uri}: {stamps:?}");
    for (i, stale) in stamps[..stamps.len() - 1].iter().enumerate() {
        let r = patch(
            t,
            tok,
            uri,
            json!({ "body": "stale", "baseEditedAt": stale }),
        )
        .await;
        assert_eq!(r.status, StatusCode::CONFLICT, "{uri} {i}: {}", r.text());
    }
}

#[tokio::test]
async fn edited_at_is_strictly_increasing_for_posts_replies_and_comments() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let (kai, _) = t.register("kai").await;
    let pid = s(&created(&t, &mia, "/api/posts", json!({ "body": "post" })).await["id"]);
    let rid = s(&created(
        &t,
        &kai,
        &format!("/api/posts/{pid}/replies"),
        json!({ "body": "reply" }),
    )
    .await["id"]);
    let gid = s(&t.create_game(&mia, "Fox Run", "", true).await["id"]);
    let cid = s(&created(
        &t,
        &kai,
        &format!("/api/games/{gid}/comments"),
        json!({ "body": "comment" }),
    )
    .await["id"]);
    rapid_edits(&t, &mia, &format!("/api/posts/{pid}")).await;
    rapid_edits(&t, &kai, &format!("/api/post-replies/{rid}")).await;
    rapid_edits(&t, &kai, &format!("/api/comments/{cid}")).await;

    // A stored stamp ahead of the clock (clock skew): the next edit still moves past it.
    let ahead = "2099-01-01T00:00:00.000Z";
    exec(
        &t,
        "UPDATE posts SET edited_at = ? WHERE id = ?",
        &[ahead, &pid],
    )
    .await;
    let r = patch(
        &t,
        &mia,
        &format!("/api/posts/{pid}"),
        json!({ "body": "after skew", "baseEditedAt": ahead }),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(r.json()["editedAt"], "2099-01-01T00:00:00.001Z");
}
