//! F036 (+ F045): tag pages (`GET /api/tags/{tag}/collections`) and pinned posts
//! (`PUT`/`DELETE /api/posts/{id}/pin`, `Post.pinned`, `UserProfileResponse.pinnedPost`), with
//! the `0031_f036.sql` migration and its query plans (API § F036 additions, ARCHITECTURE § F036
//! additions).

mod common;

use std::time::{Duration, Instant};

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{Value, json};
use webgame_server::routes::posts::{UNPIN_OTHERS_SQL, pinned_post_sql, user_posts_page_sql};
use webgame_server::routes::tags::{
    tag_collections_page_sql, tag_collections_rows_sql, tag_collections_total_sql,
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn s(v: &Value) -> String {
    v.as_str()
        .unwrap_or_else(|| panic!("not a string: {v}"))
        .to_string()
}

fn assert_err(r: &Resp, status: StatusCode, code: &str, message: &str) {
    assert_eq!(r.status, status, "{}", r.text());
    let v = r.json();
    assert_eq!(v["error"]["code"], code, "{}", r.text());
    assert_eq!(v["error"]["message"], message, "{}", r.text());
}

async fn get_ok(t: &TestApp, uri: &str, tok: Option<&str>) -> Value {
    let r = t.get(uri, tok).await;
    assert_eq!(r.status, StatusCode::OK, "{uri}: {}", r.text());
    r.json()
}

fn items(v: &Value) -> &Vec<Value> {
    v["items"]
        .as_array()
        .unwrap_or_else(|| panic!("no items: {v}"))
}

fn ids(v: &Value) -> Vec<String> {
    items(v).iter().map(|p| s(&p["id"])).collect()
}

async fn admin_app() -> TestApp {
    setup_with(|c| c.admin_usernames = vec!["boss".into()]).await
}

async fn empty(t: &TestApp, method: Method, uri: &str, tok: Option<&str>) -> Resp {
    t.send(method, uri, tok, None, vec![], &[]).await
}

async fn new_post(t: &TestApp, tok: &str, body: Value) -> String {
    let r = t.json(Method::POST, "/api/posts", Some(tok), body).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    s(&r.json()["id"])
}

async fn text_post(t: &TestApp, tok: &str, text: &str) -> String {
    new_post(t, tok, json!({ "body": text })).await
}

async fn pin(t: &TestApp, tok: Option<&str>, pid: &str, on: bool) -> Resp {
    let m = if on { Method::PUT } else { Method::DELETE };
    empty(t, m, &format!("/api/posts/{pid}/pin"), tok).await
}

async fn pin_ok(t: &TestApp, tok: &str, pid: &str, on: bool) -> Value {
    let r = pin(t, Some(tok), pid, on).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let v = r.json();
    assert_eq!(v["id"], pid);
    assert_eq!(v["pinned"], on, "{v}");
    v
}

async fn lock(t: &TestApp, tok: &str, pid: &str, on: bool) -> Resp {
    let m = if on { Method::PUT } else { Method::DELETE };
    empty(t, m, &format!("/api/posts/{pid}/lock"), Some(tok)).await
}

async fn profile(t: &TestApp, username: &str, tok: Option<&str>) -> Value {
    get_ok(t, &format!("/api/users/{username}"), tok).await
}

async fn pinned_at(t: &TestApp, pid: &str) -> Option<String> {
    sqlx::query_scalar("SELECT pinned_at FROM posts WHERE id = ?")
        .bind(pid)
        .fetch_one(&t.state.db)
        .await
        .unwrap()
}

async fn count(t: &TestApp, sql: &str) -> i64 {
    sqlx::query_scalar(sql)
        .fetch_one(&t.state.db)
        .await
        .unwrap()
}

async fn game(t: &TestApp, tok: &str, title: &str, tags: &str, published: bool) -> String {
    s(&t.create_game(tok, title, tags, published).await["id"])
}

async fn set_published(t: &TestApp, tok: &str, gid: &str, published: bool) {
    let r = t
        .json(
            Method::PATCH,
            &format!("/api/games/{gid}"),
            Some(tok),
            json!({ "published": published }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
}

async fn collection(
    t: &TestApp,
    tok: &str,
    title: &str,
    visibility: &str,
    games: &[&str],
) -> String {
    let r = t
        .json(
            Method::POST,
            "/api/collections",
            Some(tok),
            json!({ "title": title, "visibility": visibility }),
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    let cid = s(&r.json()["id"]);
    for gid in games {
        let r = empty(
            t,
            Method::PUT,
            &format!("/api/collections/{cid}/games/{gid}"),
            Some(tok),
        )
        .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    }
    cid
}

async fn set_updated(t: &TestApp, cid: &str, at: &str) {
    sqlx::query("UPDATE collections SET updated_at = ? WHERE id = ?")
        .bind(at)
        .bind(cid)
        .execute(&t.state.db)
        .await
        .unwrap();
}

// ---------------------------------------------------------------------------
// Pins
// ---------------------------------------------------------------------------

#[tokio::test]
async fn pin_unpin_and_profile() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let p1 = text_post(&t, &mia, "first").await;
    let p2 = text_post(&t, &mia, "second").await;
    let p3 = text_post(&t, &mia, "third").await;

    // No pin yet: `pinnedPost` is present and null.
    let v = profile(&t, "mia", None).await;
    assert!(v.as_object().unwrap().contains_key("pinnedPost"));
    assert_eq!(v["pinnedPost"], Value::Null);
    let before = get_ok(&t, "/api/users/mia/posts", None).await;
    assert!(items(&before).iter().all(|p| p["pinned"] == false));

    pin_ok(&t, &mia, &p1, true).await;
    let v = profile(&t, "mia", None).await;
    assert_eq!(v["pinnedPost"]["id"], p1);
    assert_eq!(v["pinnedPost"]["pinned"], true);
    // The profile list keeps its order and total.
    let list = get_ok(&t, "/api/users/mia/posts", None).await;
    assert_eq!(ids(&list), ids(&before));
    assert_eq!(list["total"], 3);
    for p in items(&list) {
        assert_eq!(p["pinned"], p["id"] == p1, "{p}");
    }

    // Pinning a second post replaces the first.
    pin_ok(&t, &mia, &p2, true).await;
    assert_eq!(
        get_ok(&t, &format!("/api/posts/{p1}"), None).await["pinned"],
        false
    );
    assert_eq!(profile(&t, "mia", None).await["pinnedPost"]["id"], p2);
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM posts WHERE pinned_at IS NOT NULL").await,
        1
    );

    // Idempotent: the same pinned_at.
    let first = pinned_at(&t, &p2).await.unwrap();
    tokio::time::sleep(Duration::from_millis(5)).await;
    pin_ok(&t, &mia, &p2, true).await;
    assert_eq!(pinned_at(&t, &p2).await.unwrap(), first);

    // Unpin; unpinning an unpinned post is a 200 no-op. Bodies are ignored.
    pin_ok(&t, &mia, &p2, false).await;
    assert_eq!(profile(&t, "mia", None).await["pinnedPost"], Value::Null);
    pin_ok(&t, &mia, &p2, false).await;
    let r = t
        .send(
            Method::DELETE,
            &format!("/api/posts/{p3}/pin"),
            Some(&mia),
            Some("application/json"),
            b"not json".to_vec(),
            &[],
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(r.json()["pinned"], false);
    assert_eq!(pinned_at(&t, &p3).await, None);
}

#[tokio::test]
async fn pin_check_order() {
    let t = admin_app().await;
    let (mia, _) = t.register("mia").await;
    let (leo, _) = t.register("leo").await;
    let (boss, _) = t.register("boss").await;
    let pid = text_post(&t, &mia, "mine").await;

    for on in [true, false] {
        let r = pin(&t, None, "nope", on).await;
        assert_eq!(r.status, StatusCode::UNAUTHORIZED, "{}", r.text());
        assert_eq!(r.error_code(), "unauthorized");
        // 404 before 403.
        assert_err(
            &pin(&t, Some(&leo), "nope", on).await,
            StatusCode::NOT_FOUND,
            "not_found",
            "Post not found",
        );
        assert_eq!(
            pin(&t, Some(&leo), &pid, on).await.error_code(),
            "forbidden"
        );
        let r = pin(&t, Some(&boss), &pid, on).await;
        assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.text());
        assert_eq!(r.error_code(), "forbidden");
    }
    assert_eq!(pinned_at(&t, &pid).await, None);
    // An admin's own post is pinnable like anyone's.
    let own = text_post(&t, &boss, "admin post").await;
    pin_ok(&t, &boss, &own, true).await;
}

#[tokio::test]
async fn pin_shares_the_thread_tools_bucket() {
    let t = setup_with(|c| c.rate_limit = true).await;
    let (mia, _) = t.register("mia").await;
    let (leo, _) = t.register("leo").await;
    let pid = text_post(&t, &mia, "x").await;
    for i in 0..30 {
        assert_eq!(
            lock(&t, &mia, &pid, i % 2 == 0).await.status,
            StatusCode::OK
        );
        assert_eq!(
            pin(&t, Some(&mia), &pid, i % 2 == 0).await.status,
            StatusCode::OK
        );
    }
    let r = pin(&t, Some(&mia), &pid, true).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{}", r.text());
    assert_eq!(r.error_code(), "rate_limited");
    assert!(!r.header("retry-after").is_empty());
    assert_eq!(
        lock(&t, &mia, &pid, true).await.status,
        StatusCode::TOO_MANY_REQUESTS
    );
    // 404 and 403 come before the bucket.
    assert_eq!(
        pin(&t, Some(&mia), "nope", true).await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        pin(&t, Some(&leo), &pid, true).await.status,
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn deleting_the_pinned_post_removes_the_pin() {
    let t = admin_app().await;
    let (mia, _) = t.register("mia").await;
    let (boss, _) = t.register("boss").await;
    let p1 = text_post(&t, &mia, "one").await;
    let p2 = text_post(&t, &mia, "two").await;
    pin_ok(&t, &mia, &p1, true).await;
    let r = empty(&t, Method::DELETE, &format!("/api/posts/{p1}"), Some(&mia)).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.text());
    assert_eq!(profile(&t, "mia", None).await["pinnedPost"], Value::Null);
    assert_eq!(
        pin(&t, Some(&mia), &p1, true).await.status,
        StatusCode::NOT_FOUND
    );

    // The author can pin another one; an admin delete removes that pin too.
    pin_ok(&t, &mia, &p2, true).await;
    let r = empty(&t, Method::DELETE, &format!("/api/posts/{p2}"), Some(&boss)).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.text());
    assert_eq!(
        profile(&t, "mia", Some(&mia)).await["pinnedPost"],
        Value::Null
    );
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM posts WHERE pinned_at IS NOT NULL").await,
        0
    );
}

#[tokio::test]
async fn concurrent_pins_leave_exactly_one() {
    let t = setup().await;
    let (mia, mia_id) = t.register("mia").await;
    let mut posts = Vec::new();
    for i in 0..6 {
        posts.push(text_post(&t, &mia, &format!("post {i}")).await);
    }
    for round in 0..3 {
        let a = &posts[round * 2];
        let b = &posts[round * 2 + 1];
        let (ra, rb) = tokio::join!(pin(&t, Some(&mia), a, true), pin(&t, Some(&mia), b, true));
        assert_eq!(ra.status, StatusCode::OK, "{}", ra.text());
        assert_eq!(rb.status, StatusCode::OK, "{}", rb.text());
        let pinned: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM posts WHERE author_id = ? AND pinned_at IS NOT NULL",
        )
        .bind(&mia_id)
        .fetch_all(&t.state.db)
        .await
        .unwrap();
        assert_eq!(pinned.len(), 1, "{pinned:?}");
        assert!(pinned[0] == *a || pinned[0] == *b);
        assert_eq!(
            profile(&t, "mia", None).await["pinnedPost"]["id"],
            pinned[0]
        );
    }
}

#[tokio::test]
async fn pinned_post_follows_the_viewer() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let (leo, _) = t.register("leo").await;
    let gid = game(&t, &mia, "Puzzler", "puzzle", true).await;
    let pid = new_post(&t, &mia, json!({ "body": "play it", "gameId": gid })).await;
    pin_ok(&t, &mia, &pid, true).await;
    let r = empty(
        &t,
        Method::PUT,
        &format!("/api/posts/{pid}/heart"),
        Some(&leo),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());

    let anon = profile(&t, "mia", None).await["pinnedPost"].clone();
    assert_eq!(anon["id"], pid);
    assert_eq!(anon["canDelete"], false);
    assert_eq!(anon["myHeart"], false);
    assert_eq!(anon["hearts"], 1);
    assert_eq!(anon["attachment"]["game"]["id"], gid);
    let as_leo = profile(&t, "mia", Some(&leo)).await["pinnedPost"].clone();
    assert_eq!(as_leo["myHeart"], true);
    assert_eq!(as_leo["canDelete"], false);
    let as_mia = profile(&t, "mia", Some(&mia)).await["pinnedPost"].clone();
    assert_eq!(as_mia["canDelete"], true);

    // The attached game is unpublished: hidden from others, still visible to its owner.
    set_published(&t, &mia, &gid, false).await;
    let anon = profile(&t, "mia", None).await["pinnedPost"].clone();
    assert_eq!(anon["attachment"]["type"], "game");
    assert_eq!(anon["attachment"]["game"], Value::Null);
    let as_mia = profile(&t, "mia", Some(&mia)).await["pinnedPost"].clone();
    assert_eq!(as_mia["attachment"]["game"]["id"], gid);
}

#[tokio::test]
async fn every_post_carries_pinned() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let (leo, _) = t.register("leo").await;
    let r = empty(&t, Method::PUT, "/api/users/mia/follow", Some(&leo)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let gid = game(&t, &mia, "Puzzler", "puzzle", true).await;
    let other = new_post(&t, &mia, json!({ "body": "older", "gameId": gid })).await;
    let pid = new_post(&t, &mia, json!({ "body": "pin me", "gameId": gid })).await;
    pin_ok(&t, &mia, &pid, true).await;

    assert_eq!(
        get_ok(&t, &format!("/api/posts/{pid}"), None).await["pinned"],
        true
    );
    assert_eq!(
        get_ok(&t, &format!("/api/posts/{other}"), None).await["pinned"],
        false
    );

    let feed = get_ok(&t, "/api/feed", Some(&leo)).await;
    let posts: Vec<&Value> = items(&feed)
        .iter()
        .filter(|i| i["kind"] == "postCreated")
        .collect();
    assert_eq!(posts.len(), 2, "{feed}");
    for i in posts {
        assert_eq!(i["post"]["pinned"], i["post"]["id"] == pid, "{i}");
    }

    let list = get_ok(&t, &format!("/api/games/{gid}/posts"), None).await;
    assert_eq!(list["total"], 2);
    for p in items(&list) {
        assert_eq!(p["pinned"], p["id"] == pid, "{p}");
    }
    // The lock endpoint returns it too.
    let r = lock(&t, &mia, &pid, true).await;
    assert_eq!(r.json()["pinned"], true);
}

// ---------------------------------------------------------------------------
// Tag collections
// ---------------------------------------------------------------------------

struct TagFixture {
    t: TestApp,
    mia: String,
    leo: String,
    gp1: String,
    /// In list order: h, a, max(b, c), min(b, c), f.
    expected: Vec<String>,
    /// Holds gp2 and the arcade game, not gp1.
    c: String,
    f: String,
}

async fn tag_fixture() -> TagFixture {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let (leo, _) = t.register("leo").await;
    let gp1 = game(&t, &mia, "P1", "puzzle", true).await;
    let gp2 = game(&t, &mia, "P2", "Puzzle, arcade", true).await;
    let ga = game(&t, &mia, "A", "arcade", true).await;
    let gdraft = game(&t, &mia, "Draft", "puzzle", false).await;

    let h = collection(&t, &leo, "H", "public", &[&gp1, &gp2, &ga]).await;
    let a = collection(&t, &leo, "A", "public", &[&gp1, &gp2]).await;
    let b = collection(&t, &leo, "B", "public", &[&gp1]).await;
    let c = collection(&t, &leo, "C", "public", &[&gp2, &ga]).await;
    let _d = collection(&t, &leo, "D private", "private", &[&gp1, &gp2]).await;
    let _e = collection(&t, &mia, "E draft only", "public", &[&gdraft]).await;
    let f = collection(&t, &mia, "F", "public", &[&gdraft, &gp1]).await;
    let _g = collection(&t, &leo, "G arcade", "public", &[&ga]).await;
    let _empty = collection(&t, &leo, "Empty", "public", &[]).await;

    set_updated(&t, &h, "2026-04-01T00:00:00.000Z").await;
    set_updated(&t, &a, "2026-01-01T00:00:00.000Z").await;
    set_updated(&t, &b, "2026-03-01T00:00:00.000Z").await;
    set_updated(&t, &c, "2026-03-01T00:00:00.000Z").await;
    set_updated(&t, &f, "2026-02-01T00:00:00.000Z").await;
    let (hi, lo) = if b > c {
        (b, c.clone())
    } else {
        (c.clone(), b)
    };
    TagFixture {
        expected: vec![h, a, hi, lo, f.clone()],
        t,
        mia,
        leo,
        gp1,
        c,
        f,
    }
}

#[tokio::test]
async fn tag_collections_membership_and_order() {
    let fx = tag_fixture().await;
    let t = &fx.t;
    let v = get_ok(t, "/api/tags/puzzle/collections", None).await;
    assert_eq!(ids(&v), fx.expected, "{v}");
    assert_eq!(v["total"], 5);
    assert_eq!(v["page"], 1);
    assert_eq!(v["perPage"], 12);
    // CollectionSummary shape.
    let first = &items(&v)[0];
    assert_eq!(first["visibility"], "public");
    assert_eq!(first["owner"]["username"], "leo");
    assert_eq!(first["gameCount"], 3);
    assert_eq!(first["path"], format!("/c/{}", fx.expected[0]));
    assert!(!first.as_object().unwrap().contains_key("matches"));

    // Private collections are never listed, not even for their owner.
    let as_leo = get_ok(t, "/api/tags/puzzle/collections", Some(&fx.leo)).await;
    assert_eq!(ids(&as_leo), fx.expected);

    // gameCount follows the F008 viewer rule: the owner sees their draft counted.
    let f_of = |v: &Value| {
        items(v)
            .iter()
            .find(|c| c["id"] == fx.f.as_str())
            .unwrap()
            .clone()
    };
    assert_eq!(f_of(&v)["gameCount"], 1);
    let as_mia = get_ok(t, "/api/tags/puzzle/collections", Some(&fx.mia)).await;
    assert_eq!(ids(&as_mia), fx.expected);
    assert_eq!(f_of(&as_mia)["gameCount"], 2);

    // The arcade tag: h and a (through gp2), c, and g (only an arcade game); not d (private).
    let arcade = get_ok(t, "/api/tags/arcade/collections", None).await;
    assert_eq!(arcade["total"], 4);
    // h and c both hold two arcade games; h was updated later.
    assert_eq!(ids(&arcade)[0], fx.expected[0]);
    assert_eq!(ids(&arcade)[1], fx.c);

    // Unpublishing the only tagged game of a collection drops it.
    set_published(t, &fx.mia, &fx.gp1, false).await;
    let v = get_ok(t, "/api/tags/puzzle/collections", None).await;
    assert_eq!(v["total"], 3, "{v}");
    assert!(!ids(&v).contains(&fx.f));
}

#[tokio::test]
async fn tag_collections_normalisation_and_literals() {
    let fx = tag_fixture().await;
    let t = &fx.t;
    let base = get_ok(t, "/api/tags/puzzle/collections", None).await;
    for uri in [
        "/api/tags/PUZZLE/collections",
        "/api/tags/%20puzzle%20/collections",
        "/api/tags/Puzzle/collections",
    ] {
        assert_eq!(get_ok(t, uri, None).await, base, "{uri}");
    }

    let odd = game(t, &fx.mia, "Odd", "a/b, 100%, c++", true).await;
    let cid = collection(t, &fx.leo, "Odd one", "public", &[&odd]).await;
    for uri in [
        "/api/tags/a%2Fb/collections",
        "/api/tags/A%2FB/collections",
        "/api/tags/100%25/collections",
        "/api/tags/c%2B%2B/collections",
    ] {
        let v = get_ok(t, uri, None).await;
        assert_eq!(ids(&v), vec![cid.clone()], "{uri}");
    }
    // Exact matches only: `%` and `_` are literal.
    for uri in [
        "/api/tags/1%25/collections",
        "/api/tags/_00%25/collections",
        "/api/tags/%25/collections",
        "/api/tags/a/collections",
        "/api/tags/puzz/collections",
    ] {
        let v = get_ok(t, uri, None).await;
        assert_eq!(v["total"], 0, "{uri}: {v}");
        assert_eq!(items(&v).len(), 0);
    }

    // Unknown, blank and over-long tags: an empty page.
    let long = "a".repeat(25);
    for uri in [
        "/api/tags/nothing-here/collections".to_string(),
        "/api/tags/%20/collections".to_string(),
        format!("/api/tags/{long}/collections"),
    ] {
        let v = get_ok(t, &uri, None).await;
        assert_eq!(v["total"], 0, "{uri}");
        assert_eq!(items(&v).len(), 0);
        assert_eq!(v["perPage"], 12);
    }
}

#[tokio::test]
async fn tag_collections_paging() {
    let fx = tag_fixture().await;
    let t = &fx.t;
    // Page 1 full: the total runs.
    let v = get_ok(t, "/api/tags/puzzle/collections?perPage=2", None).await;
    assert_eq!(ids(&v), fx.expected[..2]);
    assert_eq!(v["total"], 5);
    assert_eq!(v["perPage"], 2);
    // Page 2 and the short last page.
    let v = get_ok(t, "/api/tags/puzzle/collections?page=2&perPage=2", None).await;
    assert_eq!(ids(&v), fx.expected[2..4]);
    assert_eq!(v["total"], 5);
    let v = get_ok(t, "/api/tags/puzzle/collections?page=3&perPage=2", None).await;
    assert_eq!(ids(&v), fx.expected[4..]);
    assert_eq!(v["total"], 5);
    // Past the end.
    let v = get_ok(t, "/api/tags/puzzle/collections?page=9&perPage=2", None).await;
    assert!(items(&v).is_empty());
    assert_eq!(v["total"], 5);
    assert_eq!(v["page"], 9);
    // Page 1 short: the total is the row count.
    let v = get_ok(t, "/api/tags/puzzle/collections?perPage=6", None).await;
    assert_eq!(ids(&v), fx.expected);
    assert_eq!(v["total"], 5);
    // Clamps.
    let v = get_ok(t, "/api/tags/puzzle/collections?perPage=500", None).await;
    assert_eq!(v["perPage"], 48);
    let v = get_ok(t, "/api/tags/puzzle/collections?perPage=0&page=-3", None).await;
    assert_eq!(v["perPage"], 1);
    assert_eq!(v["page"], 1);
    assert_eq!(ids(&v), fx.expected[..1]);
    let v = get_ok(t, "/api/tags/puzzle/collections?page=99999999", None).await;
    assert_eq!(v["page"], 1_000_000);
    // Errors: page before perPage, and before the tag checks.
    assert_err(
        &t.get("/api/tags/puzzle/collections?page=x&perPage=y", None)
            .await,
        StatusCode::BAD_REQUEST,
        "bad_request",
        "page must be an integer",
    );
    assert_err(
        &t.get("/api/tags/puzzle/collections?perPage=y", None).await,
        StatusCode::BAD_REQUEST,
        "bad_request",
        "perPage must be an integer",
    );
    let long = "a".repeat(25);
    assert_eq!(
        t.get(&format!("/api/tags/{long}/collections?page=x"), None)
            .await
            .status,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn game_shelf_after_the_index_swap() {
    let fx = tag_fixture().await;
    let t = &fx.t;
    let v = get_ok(t, &format!("/api/games/{}/collections", fx.gp1), None).await;
    let mut got = ids(&v);
    got.sort();
    // h, a, b and f hold gp1 publicly (c doesn't hold it; d is private).
    let mut want: Vec<String> = fx
        .expected
        .iter()
        .filter(|id| **id != fx.c)
        .cloned()
        .collect();
    want.sort();
    assert_eq!(got, want);
    assert_eq!(v["total"], 4);

    // Deleting the game still cascades its collection_games rows.
    let r = empty(
        t,
        Method::DELETE,
        &format!("/api/games/{}", fx.gp1),
        Some(&fx.mia),
    )
    .await;
    assert!(r.status.is_success(), "{}", r.text());
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM collection_games WHERE game_id = ?")
        .bind(&fx.gp1)
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert_eq!(left, 0);
    let idx: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'collection_games' \
         AND name LIKE 'idx_collection_games_game%'",
    )
    .fetch_all(&t.state.db)
    .await
    .unwrap();
    assert_eq!(idx, ["idx_collection_games_game_coll"]);
}

// ---------------------------------------------------------------------------
// Tag collections: the shared `Limit::Search` bucket and the search gate
// ---------------------------------------------------------------------------

const TAG_URI: &str = "/api/tags/puzzle/collections";

fn assert_busy(r: &Resp, label: &str) {
    assert_err(
        r,
        StatusCode::SERVICE_UNAVAILABLE,
        "unavailable",
        "Search is busy; try again in a moment",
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
    assert!(!r.header("retry-after").is_empty(), "{label}");
}

/// A published puzzle game in a public collection; returns (token, game id, collection id).
async fn small_tag_catalogue(t: &TestApp) -> (String, String, String) {
    let (mia, _) = t.register("mia").await;
    let gid = game(t, &mia, "Puzzler", "puzzle", true).await;
    let cid = collection(t, &mia, "Puzzles", "public", &[&gid]).await;
    (mia, gid, cid)
}

/// 120 requests a minute per client, shared with `/api/search*` and `GET /api/games?q=`.
/// `page`/`perPage` errors come first; blank and over-long tags cost no token.
#[tokio::test]
async fn tag_collections_take_the_shared_search_token() {
    let t = setup_with(|c| c.rate_limit = true).await;
    let (mia, _, cid) = small_tag_catalogue(&t).await;
    for i in 0..120 {
        let uri = if i % 2 == 0 {
            TAG_URI
        } else {
            "/api/search?q=pu"
        };
        get_ok(&t, uri, None).await;
    }
    // Free: no token.
    for uri in [
        "/api/tags/%20/collections".to_string(),
        format!("/api/tags/{}/collections", "a".repeat(25)),
    ] {
        let v = get_ok(&t, &uri, None).await;
        assert_eq!(v["total"], 0, "{uri}");
    }
    // 400 before the limit.
    assert_err(
        &t.get("/api/tags/puzzle/collections?page=x", None).await,
        StatusCode::BAD_REQUEST,
        "bad_request",
        "page must be an integer",
    );
    assert_err(
        &t.get("/api/tags/puzzle/collections?perPage=y", None).await,
        StatusCode::BAD_REQUEST,
        "bad_request",
        "perPage must be an integer",
    );
    assert_limited(&t.get(TAG_URI, None).await, "tag after 120");
    assert_limited(
        &t.get("/api/tags/nothing/collections", None).await,
        "unknown tag",
    );
    assert_limited(&t.get("/api/search?q=pu", None).await, "search shares it");
    // Review 15 M1: signed in on the same address, the address's bucket is spent too.
    assert_limited(&t.get(TAG_URI, Some(&mia)).await, "signed in, same address");
    // Other endpoints are unaffected.
    get_ok(&t, "/api/games?tag=puzzle", None).await;
    get_ok(&t, "/api/users/mia", None).await;

    // The bucket refills.
    t.clock.advance(Duration::from_secs(60));
    let v = get_ok(&t, TAG_URI, None).await;
    assert_eq!(ids(&v), [cid]);
}

/// With every search permit taken the live list answers 503 at once, ordinary pages still work,
/// and releasing the permits restores it. F050: a hot tag's page that the snapshot covers takes
/// no permit (200); a tag that isn't hot, and a hot tag's page past the 480th entry, still 503.
#[tokio::test]
async fn tag_collections_saturated_gate() {
    // Review 17 L1: with `CREATORS_TTL_SECS = 0` the snapshot is never used, so this test runs
    // with a TTL and refreshes the snapshot by hand once the data is in.
    let t = setup_with(|c| c.creators_ttl = std::time::Duration::from_secs(3600)).await;
    let (mia, gid, cid) = small_tag_catalogue(&t).await;
    // `arcade` (hot, not in `cid`) on 481 more public collections, so its list is longer than
    // the snapshot's 480 ids.
    let arcade = game(&t, &mia, "Arcader", "arcade", true).await;
    sqlx::query(
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 480) \
         INSERT INTO collections (id, owner_id, title, description, visibility, created_at, \
           updated_at) \
         SELECT 'arc' || i, (SELECT owner_id FROM games WHERE id = ?1), 'Arcade', '', 'public', \
                '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z' FROM n",
    )
    .bind(&arcade)
    .execute(&t.state.db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO collection_games (collection_id, game_id, position, added_at) \
         SELECT id, ?1, 0, '2026-01-01T00:00:00.000Z' FROM collections WHERE id LIKE 'arc%'",
    )
    .bind(&arcade)
    .execute(&t.state.db)
    .await
    .unwrap();
    let pid = text_post(&t, &mia, "hi").await;
    assert!(t.state.tag_collections.refresh_now(&t.state.db).await);
    get_ok(&t, TAG_URI, None).await;
    assert_eq!(
        t.state.search_slots.available_permits(),
        3,
        "permits returned"
    );

    let held = t
        .state
        .search_slots
        .clone()
        .try_acquire_many_owned(3)
        .unwrap();
    // Hot and covered by the snapshot: no permit needed.
    for tok in [None, Some(mia.as_str())] {
        let v = get_ok(&t, TAG_URI, tok).await;
        assert_eq!(ids(&v), std::slice::from_ref(&cid), "{tok:?}");
        assert_eq!(v["total"], 1);
    }
    let v = get_ok(&t, "/api/tags/arcade/collections?page=40", None).await;
    assert_eq!(items(&v).len(), 12);
    assert_eq!(v["total"], 481);
    // Not hot, or past the snapshot's 480 entries: the live path, under the gate.
    assert_busy(
        &t.get("/api/tags/nothing-here/collections?page=3", None)
            .await,
        "unknown tag",
    );
    assert_busy(
        &t.get("/api/tags/arcade/collections?page=41", None).await,
        "hot tag past entry 480",
    );
    // Validation and the free short-circuits run before the gate.
    assert_eq!(
        t.get("/api/tags/puzzle/collections?page=x", None)
            .await
            .status,
        StatusCode::BAD_REQUEST
    );
    let v = get_ok(&t, "/api/tags/%20/collections", None).await;
    assert_eq!(v["total"], 0);
    // Not search: no permit needed.
    for uri in [
        "/api/games".to_string(),
        "/api/games?tag=puzzle".to_string(),
        format!("/api/games/{gid}"),
        format!("/api/games/{gid}/collections"),
        format!("/api/collections/{cid}"),
        "/api/tags".to_string(),
        "/api/users/mia".to_string(),
        "/api/users/mia/posts".to_string(),
        format!("/api/posts/{pid}"),
    ] {
        get_ok(&t, &uri, None).await;
    }
    pin_ok(&t, &mia, &pid, true).await;
    assert_eq!(
        profile(&t, "mia", None).await["pinnedPost"]["id"],
        pid.as_str()
    );

    drop(held);
    let v = get_ok(&t, TAG_URI, None).await;
    assert_eq!(ids(&v), [cid]);
    assert_eq!(t.state.search_slots.available_permits(), 3);
}

/// A 503 gives the token back (review 15 M1: at most once a second per bucket); the limit is
/// checked before the gate, so a limited client gets 429 even while the gate is full.
#[tokio::test]
async fn tag_collections_busy_refunds_and_the_limit_comes_first() {
    let t = setup_with(|c| {
        c.rate_limit = true;
        c.search_wait = Duration::ZERO;
    })
    .await;
    small_tag_catalogue(&t).await;
    let held = t
        .state
        .search_slots
        .clone()
        .try_acquire_many_owned(3)
        .unwrap();
    // F050: `puzzle` is a hot tag served from the snapshot without a permit, so the busy path
    // is exercised with a tag that isn't hot.
    for _ in 0..200 {
        assert_busy(
            &t.get("/api/tags/nothing-here/collections", None).await,
            "busy",
        );
        t.clock.advance(Duration::from_secs(1));
    }
    drop(held);
    for _ in 0..120 {
        get_ok(&t, TAG_URI, None).await;
    }
    let held = t
        .state
        .search_slots
        .clone()
        .try_acquire_many_owned(3)
        .unwrap();
    assert_limited(&t.get(TAG_URI, None).await, "limited while busy");
    drop(held);
}

// ---------------------------------------------------------------------------
// Query plans with statistics, and cost
// ---------------------------------------------------------------------------

async fn exec(db: &sqlx::SqlitePool, sql: &str) {
    let start = Instant::now();
    sqlx::query(sql).execute(db).await.unwrap();
    let took = start.elapsed();
    if took > Duration::from_secs(1) {
        let head: String = sql.chars().take(90).collect();
        eprintln!("slow statement ({took:?}): {head}");
    }
}

struct Scale {
    users: u32,
    games: u32,
    /// Tags per game, from `tag1`..`tag199`, plus `tag0` on every 10th game and `rare` on 10.
    tags: u32,
    collections: u32,
    posts: u32,
    /// Posts `p0`..`p{pinned-1}` are pinned (one per author; `pinned <= users`).
    pinned: u32,
}

/// Populates users, games (1 in 5 unpublished), tags, collections (1 in 4 private, 10 games
/// each), posts and pins, then runs `ANALYZE`.
async fn populate(db: &sqlx::SqlitePool, sc: &Scale) {
    let Scale {
        users,
        games,
        tags,
        collections,
        posts,
        pinned,
    } = *sc;
    exec(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO users (id, username, username_lower, email, email_lower, password_hash, \
               display_name, created_at) \
             SELECT printf('u%06d', i), printf('user%d', i), printf('user%d', i), \
                    printf('e%d', i), printf('e%d', i), 'h', printf('Player %d', i), \
                    '2026-01-01T00:00:00.000Z' FROM n",
            users - 1
        ),
    )
    .await;
    exec(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO games (id, owner_id, title, description, entry, width, height, \
               created_at, updated_at, first_published_at, published, plays, \
               actions_json, controls_hint) \
             SELECT 'g' || i, printf('u%06d', i % {users}), printf('Game %d', i), '', \
                    'main.js', 800, 600, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    CASE WHEN i % 5 = 0 THEN 0 ELSE 1 END, i % 97, '[]', '' FROM n",
            games - 1
        ),
    )
    .await;
    exec(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {g1}), \
               k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < {k1}) \
             INSERT OR IGNORE INTO game_tags (game_id, tag, position) \
             SELECT 'g' || i, \
                    CASE WHEN j = 0 AND i % 10 = 3 THEN 'tag0' \
                      ELSE 'tag' || (1 + (i * 7 + j * 29) % 199) END, j \
             FROM n JOIN k",
            g1 = games - 1,
            k1 = tags - 1
        ),
    )
    .await;
    exec(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 9) \
             INSERT OR IGNORE INTO game_tags (game_id, tag, position) \
             SELECT 'g' || (7 + i * ({games} / 10)), 'rare', 99 FROM n"
        ),
    )
    .await;
    exec(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO collections (id, owner_id, title, description, visibility, created_at, \
               updated_at) \
             SELECT 'c' || i, printf('u%06d', i % {users}), printf('Collection %d', i), '', \
                    CASE WHEN i % 4 = 0 THEN 'private' ELSE 'public' END, \
                    '2026-01-01T00:00:00.000Z', \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', \
                      '+' || ((i * 13) % 100000) || ' minutes') FROM n",
            collections - 1
        ),
    )
    .await;
    exec(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {c1}), \
               k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 9) \
             INSERT OR IGNORE INTO collection_games (collection_id, game_id, position, added_at) \
             SELECT 'c' || i, 'g' || ((i * 37 + j * 1009) % {games}), j, \
                    '2026-01-01T00:00:00.000Z' \
             FROM n JOIN k",
            c1 = collections - 1
        ),
    )
    .await;
    exec(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO posts (id, author_id, body, attachment_type, game_id, collection_id, \
               created_at, pinned_at) \
             SELECT 'p' || i, printf('u%06d', i % {users}), 'hello', \
                    CASE WHEN i % 10 = 9 THEN NULL WHEN i % 2 = 0 THEN 'game' \
                      ELSE 'collection' END, \
                    CASE WHEN i % 10 <> 9 AND i % 2 = 0 THEN 'g' || ((i / 2) % {games}) END, \
                    CASE WHEN i % 10 <> 9 AND i % 2 = 1 \
                      THEN 'c' || ((i / 2) % {collections}) END, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-04-01', '+' || i || ' seconds'), \
                    CASE WHEN i < {pinned} THEN '2026-05-01T00:00:00.000Z' END \
             FROM n",
            posts - 1
        ),
    )
    .await;
    // Review 15: a full ANALYZE on one connection (the pool may hand out the one `optimize`
    // left with an `analysis_limit`, which skips STAT4).
    analyze_full(db).await;
}

fn scans(plan: &[String], alias: &str) -> bool {
    let bare = format!("SCAN {alias}");
    let spaced = format!("SCAN {alias} ");
    has(plan, |d| d == bare || d.starts_with(&spaced))
}

fn by_key(plan: &[String], alias: &str) -> bool {
    let prefix = format!("SEARCH {alias} USING");
    has(plan, |d| d.starts_with(&prefix) && d.ends_with("(id=?)"))
}

fn assert_tag_plan(plan: &[String], label: &str) {
    assert!(
        has(plan, |d| d
            == "SEARCH t USING COVERING INDEX idx_game_tags_tag_game (tag=?)"),
        "{label}: {plan:?}"
    );
    assert!(by_key(plan, "g"), "{label}: {plan:?}");
    assert!(
        has(plan, |d| d
            == "SEARCH cg USING COVERING INDEX idx_collection_games_game_coll (game_id=?)"),
        "{label}: {plan:?}"
    );
    assert!(by_key(plan, "c"), "{label}: {plan:?}");
    for alias in ["t", "g", "cg", "c"] {
        assert!(!scans(plan, alias), "{label}: SCAN {alias}: {plan:?}");
    }
    assert!(
        !has(plan, |d| d.contains("USE TEMP B-TREE")
            && !d.ends_with("FOR GROUP BY")
            && !d.ends_with("FOR ORDER BY")),
        "{label}: {plan:?}"
    );
}

/// The F008 game page shelf, as `collections::list_game_collections` runs it.
const SHELF_COUNT_SQL: &str = "SELECT COUNT(*) FROM collection_games cg \
     JOIN collections c ON c.id = cg.collection_id \
     WHERE cg.game_id = ? AND c.visibility = 'public'";
const SHELF_PAGE_SQL: &str = "SELECT c.id, c.owner_id, c.title, c.description, \
     c.visibility, c.created_at, c.updated_at, \
     u.id AS o_id, u.username AS o_username, u.display_name AS o_display_name, \
     u.avatar_ext AS o_avatar_ext, u.avatar_version AS o_avatar_version \
     FROM collection_games cg JOIN collections c ON c.id = cg.collection_id \
     JOIN users u ON u.id = c.owner_id \
     WHERE cg.game_id = ? AND c.visibility = 'public' \
     ORDER BY c.updated_at DESC, c.id DESC LIMIT ?";

/// With `ANALYZE` (STAT4 when compiled in) statistics present, every F036 statement keeps its
/// intended plan, on a connection opened after `ANALYZE` and on one opened (and used) before.
#[tokio::test]
async fn f036_query_plans_with_statistics() {
    let t = setup().await;
    let db = &t.state.db;
    let mut stale = stats_conn(&t).await;
    let _: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
        .fetch_one(&mut stale)
        .await
        .unwrap();
    populate(
        db,
        &Scale {
            users: 3000,
            games: 30000,
            tags: 3,
            collections: 20000,
            posts: 30000,
            pinned: 1000,
        },
    )
    .await;
    let mut fresh = stats_conn(&t).await;
    let stat1: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_stat1")
        .fetch_one(&mut fresh)
        .await
        .unwrap();
    assert!(stat1 > 0, "statistics present");
    let stat4: i64 = sqlx::query_scalar("SELECT sqlite_compileoption_used('ENABLE_STAT4')")
        .fetch_one(&mut fresh)
        .await
        .unwrap();
    if stat4 == 1 {
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_stat4")
            .fetch_one(&mut fresh)
            .await
            .unwrap();
        assert!(n > 0, "STAT4 samples present");
    }
    assert!(count(&t, "SELECT COUNT(*) FROM collection_games").await >= 190_000);
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM posts WHERE pinned_at IS NOT NULL").await,
        1000
    );
    let top = count(&t, "SELECT COUNT(*) FROM game_tags WHERE tag = 'tag0'").await;
    assert!((2500..=3500).contains(&top), "{top}");
    assert!(
        count(
            &t,
            "SELECT COUNT(*) FROM collections WHERE visibility = 'public' AND published_games > 0"
        )
        .await
            > 10_000
    );

    for (when, conn) in [("after", &mut fresh), ("before", &mut stale)] {
        for tag in ["tag0", "tag5", "rare", "nothing"] {
            let binds = [B::S(tag), B::I(12), B::I(0)];
            let plan = plan_of(conn, &tag_collections_page_sql(), &binds).await;
            assert_tag_plan(&plan, &format!("tag page, {tag}, opened {when}"));
            let plan = plan_of(conn, &tag_collections_total_sql(), &binds[..1]).await;
            assert_tag_plan(&plan, &format!("tag total, {tag}, opened {when}"));
        }

        let label = format!("rows load, opened {when}");
        let plan = plan_of(
            conn,
            &tag_collections_rows_sql(),
            &[B::S(r#"["c1","c2","c7"]"#)],
        )
        .await;
        assert!(by_key(&plan, "c"), "{label}: {plan:?}");
        assert!(by_key(&plan, "u"), "{label}: {plan:?}");
        assert!(
            !scans(&plan, "c") && !scans(&plan, "u"),
            "{label}: {plan:?}"
        );

        for author in ["u000001", "u002500"] {
            let label = format!("pinned post, {author}, opened {when}");
            let plan = plan_of(conn, &pinned_post_sql(), &[B::S(author)]).await;
            assert!(
                has(&plan, |d| d
                    == "SEARCH p USING INDEX idx_posts_author_pinned (author_id=?)"),
                "{label}: {plan:?}"
            );
            assert!(by_key(&plan, "u"), "{label}: {plan:?}");
            assert!(!has(&plan, |d| d.starts_with("SCAN")), "{label}: {plan:?}");

            let label = format!("unpin others, {author}, opened {when}");
            let plan = plan_of(conn, UNPIN_OTHERS_SQL, &[B::S(author), B::S("p1")]).await;
            assert!(
                has(&plan, |d| d
                    == "SEARCH posts USING INDEX idx_posts_author_pinned (author_id=?)"),
                "{label}: {plan:?}"
            );

            let label = format!("user posts page, {author}, opened {when}");
            let plan = plan_of(
                conn,
                &user_posts_page_sql(),
                &[B::S(author), B::I(20), B::I(0)],
            )
            .await;
            assert!(
                has(&plan, |d| d.starts_with("SEARCH p USING")
                    && d.contains("idx_posts_author_created (author_id=?)")),
                "{label}: {plan:?}"
            );
            assert!(
                !has(&plan, |d| d.contains("idx_posts_author_pinned")),
                "{label}: {plan:?}"
            );
            assert!(
                !has(&plan, |d| d.contains("USE TEMP B-TREE")),
                "{label}: {plan:?}"
            );
        }

        for gid in ["g3", "g1234"] {
            let label = format!("game shelf, {gid}, opened {when}");
            for (sql, binds) in [
                (SHELF_PAGE_SQL, vec![B::S(gid), B::I(6)]),
                (SHELF_COUNT_SQL, vec![B::S(gid)]),
            ] {
                let plan = plan_of(conn, sql, &binds).await;
                assert!(
                    has(&plan, |d| d.starts_with("SEARCH cg USING")
                        && d.contains("idx_collection_games_game_coll (game_id=?)")),
                    "{label}: {plan:?}"
                );
                assert!(
                    !scans(&plan, "c") && !scans(&plan, "cg"),
                    "{label}: {plan:?}"
                );
            }
        }
    }

    // The statements agree with a plain reading of the rule.
    let mut conn = stats_conn(&t).await;
    let want: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM collections c WHERE c.visibility = 'public' AND EXISTS \
         (SELECT 1 FROM collection_games cg JOIN games g ON g.id = cg.game_id \
          JOIN game_tags t ON t.game_id = g.id \
          WHERE cg.collection_id = c.id AND g.published = 1 AND t.tag = 'tag0')",
    )
    .fetch_one(&mut conn)
    .await
    .unwrap();
    let got: i64 = sqlx::query_scalar(&tag_collections_total_sql())
        .bind("tag0")
        .fetch_one(&mut conn)
        .await
        .unwrap();
    assert_eq!(got, want);
    assert!(got > 0);
}

/// Times one request `runs` times through `router`; returns the mean and the body.
async fn time_req(
    router: &axum::Router,
    method: Method,
    uri: &str,
    token: Option<&str>,
    runs: u32,
) -> (Duration, Value) {
    use tower::ServiceExt;
    let mut last = Value::Null;
    let start = Instant::now();
    let mut min = Duration::MAX;
    for _ in 0..runs {
        let one = Instant::now();
        let mut req = axum::http::Request::builder()
            .method(method.clone())
            .uri(uri);
        if let Some(tok) = token {
            req = req.header("authorization", format!("Bearer {tok}"));
        }
        let res = router
            .clone()
            .oneshot(req.body(axum::body::Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK, "{uri}");
        let body = axum::body::to_bytes(res.into_body(), usize::MAX)
            .await
            .unwrap();
        last = serde_json::from_slice(&body).unwrap();
        min = min.min(one.elapsed());
    }
    if runs > 1 {
        println!("  {method} {uri}: fastest {min:?}");
    }
    (start.elapsed() / runs, last)
}

/// F036 cost at a realistic scale (20,000 users, 30,000 games with 8 tags each, 40,000
/// collections with 10 games each, 300,000 posts with 5,000 pinned), with statistics present.
/// Asserts a 1 s budget per measurement. Run on demand:
/// `cargo test --release --test f036 -- --ignored --nocapture f036_cost`.
#[tokio::test]
#[ignore]
async fn f036_cost() {
    let budget = Duration::from_secs(1);
    let t = setup().await;
    let db = &t.state.db;
    let start = Instant::now();
    populate(
        db,
        &Scale {
            users: 20000,
            games: 30000,
            tags: 8,
            collections: 40000,
            posts: 300000,
            pinned: 5000,
        },
    )
    .await;
    println!("populate + ANALYZE: {:?}", start.elapsed());
    println!(
        "collection_games rows: {}, tag0 games: {}, rare games: {}",
        count(&t, "SELECT COUNT(*) FROM collection_games").await,
        count(&t, "SELECT COUNT(*) FROM game_tags WHERE tag = 'tag0'").await,
        count(&t, "SELECT COUNT(*) FROM game_tags WHERE tag = 'rare'").await
    );

    let runs = 20;
    let mut conn = stats_conn(&t).await;
    for tag in ["tag0", "rare"] {
        for (label, sql, binds) in [
            (
                "page",
                tag_collections_page_sql(),
                vec![B::S(tag), B::I(12), B::I(0)],
            ),
            ("total", tag_collections_total_sql(), vec![B::S(tag)]),
        ] {
            for d in plan_of(&mut conn, &sql, &binds).await {
                println!("tag {label} ({tag}) plan: {d}");
            }
            let (mean, rows) = time_sql(&mut conn, &sql, &binds, runs).await;
            println!("tag collections {label} ({tag}): {mean:?} ({rows} rows)");
            assert!(mean < budget, "tag {label} ({tag}): {mean:?}");
        }
    }

    // A server start after the statistics exist. F050: with a production snapshot TTL, so the
    // hot tags' collections lists are built at startup (with the tests' TTL of 0 every request
    // would rebuild the whole tag collections snapshot inline).
    let mut config = (*t.state.config).clone();
    config.creators_ttl = Duration::from_secs(300);
    let state = webgame_server::AppState::new(config).await.unwrap();
    let router = webgame_server::app(state.clone());
    let secret = &state.config.jwt_secret;
    // u000003 wrote p3 (pinned) and p20003.
    let author = webgame_server::auth::create_token(secret, "u000003").unwrap();
    let viewer = webgame_server::auth::create_token(secret, "u000008").unwrap();

    // The same statements on a pool connection of that server.
    {
        let mut pooled = state.db.acquire().await.unwrap();
        for (label, sql, binds) in [
            (
                "page",
                tag_collections_page_sql(),
                vec![B::S("tag0"), B::I(6), B::I(0)],
            ),
            ("total", tag_collections_total_sql(), vec![B::S("tag0")]),
        ] {
            let (mean, rows) = time_sql(&mut pooled, &sql, &binds, runs).await;
            println!("tag collections {label} (tag0), pool connection: {mean:?} ({rows} rows)");
            assert!(mean < budget, "pooled tag {label}: {mean:?}");
        }
    }

    for (uri, token) in [
        ("/api/tags/tag0/collections?perPage=6", None),
        (
            "/api/tags/tag0/collections?perPage=6",
            Some(viewer.as_str()),
        ),
        ("/api/tags/tag0/collections?page=50&perPage=6", None),
        ("/api/tags/rare/collections?perPage=6", None),
        ("/api/users/user1", None),
        ("/api/users/user1", Some(viewer.as_str())),
    ] {
        let (mean, v) = time_req(&router, Method::GET, uri, token, runs).await;
        println!(
            "GET {uri} ({}): {mean:?} per request (total {}, {} items, pinned {})",
            if token.is_some() {
                "signed in"
            } else {
                "anonymous"
            },
            v["total"],
            v["items"].as_array().map_or(0, Vec::len),
            v["pinnedPost"]["id"]
        );
        assert!(mean < budget, "{uri}: {mean:?}");
    }

    let mut total = Duration::ZERO;
    for i in 0..runs {
        let pid = if i % 2 == 0 { "p20003" } else { "p3" };
        let (mean, v) = time_req(
            &router,
            Method::PUT,
            &format!("/api/posts/{pid}/pin"),
            Some(&author),
            1,
        )
        .await;
        assert_eq!(v["pinned"], true);
        total += mean;
    }
    let mean = total / runs;
    println!("PUT /api/posts/{{id}}/pin: {mean:?} per request");
    assert!(mean < budget, "pin: {mean:?}");
}
