//! F055: saved posts (docs/API.md § F055 additions, docs/ARCHITECTURE.md § F055 additions, spec
//! `docs/features/F055-saved-posts-and-comment-edits.md` Part A and § 6).

mod common;
/// `f055_cost` (`#[ignore]`).
#[path = "f055/cost.rs"]
mod cost;
/// The `f040_cost` scale and timing helpers (its own `f040_cost` test is compiled in too, as
/// `f040_cost::f040_cost`; `--ignored f055_cost` doesn't select it).
#[path = "f040/cost.rs"]
mod f040_cost;
/// The `f053_cost` scale additions (its `f053_cost` test is compiled in too).
#[path = "f053/cost.rs"]
mod f053_cost;

use std::time::Duration;

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{Value, json};

const BAD_CURSOR: &str = "cursor must be a positive integer";
const BAD_LIMIT: &str = "limit must be an integer";
const CAP: &str = "You can save at most 1000 posts";

fn s(v: &Value) -> String {
    v.as_str()
        .unwrap_or_else(|| panic!("not a string: {v}"))
        .to_string()
}

async fn empty(t: &TestApp, method: Method, uri: &str, tok: Option<&str>) -> Resp {
    t.send(method, uri, tok, None, vec![], &[]).await
}

async fn get_ok(t: &TestApp, uri: &str, tok: Option<&str>) -> Value {
    let r = t.get(uri, tok).await;
    assert_eq!(r.status, StatusCode::OK, "{uri}: {}", r.text());
    r.json()
}

async fn ok_empty(t: &TestApp, method: Method, uri: &str, tok: &str) -> Value {
    let r = empty(t, method, uri, Some(tok)).await;
    assert!(r.status.is_success(), "{uri}: {} {}", r.status, r.text());
    if r.body.is_empty() {
        Value::Null
    } else {
        r.json()
    }
}

async fn count(t: &TestApp, sql: &str, binds: &[&str]) -> i64 {
    let mut q = sqlx::query_scalar::<_, i64>(sql);
    for b in binds {
        q = q.bind(*b);
    }
    q.fetch_one(&t.state.db).await.unwrap()
}

async fn exec(t: &TestApp, sql: &str, binds: &[&str]) {
    let mut q = sqlx::query(sql);
    for b in binds {
        q = q.bind(*b);
    }
    q.execute(&t.state.db).await.unwrap();
}

#[track_caller]
fn assert_error(r: &Resp, status: StatusCode, code: &str, message: &str) {
    assert_eq!(r.status, status, "{}", r.text());
    assert_eq!(r.error_code(), code, "{}", r.text());
    assert_eq!(r.json()["error"]["message"], message, "{}", r.text());
}

async fn created(t: &TestApp, tok: &str, uri: &str, body: Value) -> Value {
    let r = t.json(Method::POST, uri, Some(tok), body).await;
    assert_eq!(r.status, StatusCode::CREATED, "{uri}: {}", r.text());
    r.json()
}

async fn post(t: &TestApp, tok: &str, body: &str) -> String {
    s(&created(t, tok, "/api/posts", json!({ "body": body })).await["id"])
}

fn save_uri(pid: &str) -> String {
    format!("/api/posts/{pid}/save")
}

async fn save(t: &TestApp, tok: Option<&str>, pid: &str) -> Resp {
    empty(t, Method::PUT, &save_uri(pid), tok).await
}

async fn unsave(t: &TestApp, tok: Option<&str>, pid: &str) -> Resp {
    empty(t, Method::DELETE, &save_uri(pid), tok).await
}

#[track_caller]
fn saved_is(r: &Resp, want: bool) {
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(r.json(), json!({ "saved": want }));
}

async fn list(t: &TestApp, tok: &str, query: &str) -> Value {
    get_ok(t, &format!("/api/users/me/saved-posts{query}"), Some(tok)).await
}

fn item_ids(page: &Value) -> Vec<String> {
    page["items"]
        .as_array()
        .unwrap_or_else(|| panic!("no items: {page}"))
        .iter()
        .map(|i| s(&i["post"]["id"]))
        .collect()
}

async fn save_rows(t: &TestApp, user: &str) -> Vec<(i64, String)> {
    sqlx::query_as("SELECT id, post_id FROM post_saves WHERE user_id = ? ORDER BY id")
        .bind(user)
        .fetch_all(&t.state.db)
        .await
        .unwrap()
}

// ---------------------------------------------------------------------------
// Save and unsave
// ---------------------------------------------------------------------------

#[tokio::test]
async fn save_and_unsave_are_idempotent() {
    let t = setup().await;
    let (mia, mia_id) = t.register("mia").await;
    let (kai, _) = t.register("kai").await;
    let pid = post(&t, &kai, "dev log").await;

    saved_is(&save(&t, Some(&mia), &pid).await, true);
    let first = save_rows(&t, &mia_id).await;
    assert_eq!(first.len(), 1);
    // A second save changes nothing: same row, same id (same place in the list).
    saved_is(&save(&t, Some(&mia), &pid).await, true);
    assert_eq!(save_rows(&t, &mia_id).await, first);

    saved_is(&unsave(&t, Some(&mia), &pid).await, false);
    assert!(save_rows(&t, &mia_id).await.is_empty());
    // Again, and on an unknown id: still 200, nothing revealed.
    saved_is(&unsave(&t, Some(&mia), &pid).await, false);
    saved_is(&unsave(&t, Some(&mia), "nope").await, false);

    // Anonymous → 401 on both.
    for r in [save(&t, None, &pid).await, unsave(&t, None, &pid).await] {
        assert_eq!(r.status, StatusCode::UNAUTHORIZED, "{}", r.text());
    }
    // An unknown post → 404 on PUT.
    assert_error(
        &save(&t, Some(&mia), "nope").await,
        StatusCode::NOT_FOUND,
        "not_found",
        "Post not found",
    );
    assert!(save_rows(&t, &mia_id).await.is_empty());

    // Your own post.
    let own = post(&t, &mia, "mine").await;
    saved_is(&save(&t, Some(&mia), &own).await, true);
    // No notification, no feed or activity event, no counter.
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM notifications", &[]).await,
        0
    );
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM activity_events WHERE kind <> 'postCreated'",
            &[]
        )
        .await,
        0
    );
}

#[tokio::test]
async fn saves_are_never_refused_by_a_block() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let (kai, _) = t.register("kai").await;
    let (sam, _) = t.register("sam").await;
    let kai_post = post(&t, &kai, "by kai").await;
    let sam_post = post(&t, &sam, "by sam").await;
    // Mia blocked Kai; Sam blocked Mia.
    ok_empty(&t, Method::PUT, "/api/users/kai/block", &mia).await;
    ok_empty(&t, Method::PUT, "/api/users/mia/block", &sam).await;
    saved_is(&save(&t, Some(&mia), &kai_post).await, true);
    saved_is(&save(&t, Some(&mia), &sam_post).await, true);
    // The list isn't filtered: both are there (clients collapse Kai's).
    let page = list(&t, &mia, "").await;
    assert_eq!(item_ids(&page), [sam_post.clone(), kai_post.clone()]);
    // Unblocking changes nothing; unsaving still works.
    ok_empty(&t, Method::DELETE, "/api/users/kai/block", &mia).await;
    saved_is(&unsave(&t, Some(&mia), &kai_post).await, false);
    assert_eq!(item_ids(&list(&t, &mia, "").await), [sam_post]);
}

#[tokio::test]
async fn the_cap_is_1000_saves() {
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
    exec(
        &t,
        "INSERT INTO post_saves (user_id, post_id, created_at) \
         SELECT ?1, id, created_at FROM posts WHERE id <> 'cap1000' ORDER BY rowid",
        &[&mia_id],
    )
    .await;
    assert_eq!(save_rows(&t, &mia_id).await.len(), 1000);
    let r = save(&t, Some(&mia), "cap1000").await;
    assert_error(&r, StatusCode::UNPROCESSABLE_ENTITY, "validation", CAP);
    assert_eq!(save_rows(&t, &mia_id).await.len(), 1000);
    // Re-saving a saved post at the cap is still 200.
    saved_is(&save(&t, Some(&mia), "cap7").await, true);
    // An unknown post is still 404 first.
    assert_eq!(
        save(&t, Some(&mia), "nope").await.status,
        StatusCode::NOT_FOUND
    );
    // One unsave frees a slot.
    saved_is(&unsave(&t, Some(&mia), "cap7").await, false);
    saved_is(&save(&t, Some(&mia), "cap1000").await, true);
    assert_eq!(save_rows(&t, &mia_id).await.len(), 1000);
}

#[tokio::test]
async fn post_save_has_its_own_rate_limit_bucket() {
    let t = setup_with(|c| c.rate_limit = true).await;
    let (mia, _) = t.register("mia").await;
    let (kai, _) = t.register("kai").await;
    let pid = post(&t, &kai, "toggle me").await;
    let game = t.create_game(&kai, "Fox Run", "", true).await;
    let gid = s(&game["id"]);
    // 120 toggles in 10 minutes, shared by PUT and DELETE.
    for i in 0..120 {
        let r = if i % 2 == 0 {
            save(&t, Some(&mia), &pid).await
        } else {
            unsave(&t, Some(&mia), &pid).await
        };
        assert_eq!(r.status, StatusCode::OK, "{i}: {}", r.text());
    }
    for r in [
        save(&t, Some(&mia), &pid).await,
        unsave(&t, Some(&mia), &pid).await,
    ] {
        assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{}", r.text());
        assert_eq!(r.error_code(), "rate_limited");
        assert!(r.header("retry-after").parse::<u64>().unwrap() >= 1);
    }
    // The 404 comes before the bucket on PUT (an unknown post isn't charged).
    assert_eq!(
        save(&t, Some(&mia), "nope").await.status,
        StatusCode::NOT_FOUND
    );
    // `Limit::Heart` and `Limit::Save` (cloud saves) weren't spent.
    ok_empty(&t, Method::PUT, &format!("/api/posts/{pid}/heart"), &mia).await;
    let r = t
        .json(
            Method::PUT,
            &format!("/api/games/{gid}/save"),
            Some(&mia),
            json!({ "data": { "level": 3 } }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    // Another user has their own bucket; the list isn't limited.
    saved_is(&save(&t, Some(&kai), &pid).await, true);
    for _ in 0..5 {
        list(&t, &mia, "").await;
    }
    // After the window, saving works again.
    t.clock.advance(Duration::from_secs(600));
    saved_is(&save(&t, Some(&mia), &pid).await, true);
}

// ---------------------------------------------------------------------------
// Post.saved
// ---------------------------------------------------------------------------

#[tokio::test]
async fn post_saved_is_set_on_every_post_response() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let (kai, _) = t.register("kai").await;
    let (sam, _) = t.register("sam").await;
    let game = t.create_game(&mia, "Fox Run", "", true).await;
    let gid = s(&game["id"]);
    let r = t
        .json(
            Method::POST,
            "/api/collections",
            Some(&mia),
            json!({ "title": "Faves", "visibility": "public" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    let cid = s(&r.json()["id"]);
    ok_empty(&t, Method::PUT, "/api/users/mia/follow", &kai).await;
    let p = created(
        &t,
        &mia,
        "/api/posts",
        json!({ "body": "about my game", "gameId": gid }),
    )
    .await;
    assert_eq!(p["saved"], false);
    let pid = s(&p["id"]);
    let cp = s(&created(
        &t,
        &mia,
        "/api/posts",
        json!({ "body": "about my list", "collectionId": cid }),
    )
    .await["id"]);
    // Mia saves her own posts; Kai saves the game post.
    for id in [&pid, &cp] {
        saved_is(&save(&t, Some(&mia), id).await, true);
    }
    saved_is(&save(&t, Some(&kai), &pid).await, true);
    ok_empty(&t, Method::PUT, &format!("/api/posts/{pid}/pin"), &mia).await;

    let find = |list: &Value, id: &str| -> Value {
        list["items"]
            .as_array()
            .unwrap_or_else(|| panic!("no items: {list}"))
            .iter()
            .find(|i| i["id"] == id)
            .unwrap_or_else(|| panic!("no {id}: {list}"))
            .clone()
    };
    for (tok, want) in [
        (Some(mia.as_str()), true),
        (Some(sam.as_str()), false),
        (None, false),
    ] {
        let label = format!("{:?}", tok.map(|_| "signed in"));
        let v = get_ok(&t, &format!("/api/posts/{pid}"), tok).await;
        assert_eq!(v["saved"], want, "permalink {label}");
        let v = get_ok(&t, "/api/users/mia/posts", tok).await;
        assert_eq!(find(&v, &pid)["saved"], want, "profile {label}");
        assert_eq!(find(&v, &cp)["saved"], want, "profile {label}");
        let v = get_ok(&t, "/api/users/mia", tok).await;
        assert_eq!(v["pinnedPost"]["id"], pid.as_str(), "{v}");
        assert_eq!(v["pinnedPost"]["saved"], want, "pinned {label}");
        let v = get_ok(&t, &format!("/api/games/{gid}/posts"), tok).await;
        assert_eq!(find(&v, &pid)["saved"], want, "game posts {label}");
        let v = get_ok(&t, &format!("/api/collections/{cid}/posts"), tok).await;
        assert_eq!(find(&v, &cp)["saved"], want, "collection posts {label}");
    }
    // Kai's view: saved on the permalink and in the feed; Mia's collection post isn't saved by
    // Kai.
    assert_eq!(
        get_ok(&t, &format!("/api/posts/{pid}"), Some(&kai)).await["saved"],
        true
    );
    let feed = get_ok(&t, "/api/feed?limit=50", Some(&kai)).await;
    let items = feed["items"].as_array().unwrap();
    let feed_post = |id: &str| {
        items
            .iter()
            .find(|i| i["kind"] == "postCreated" && i["post"]["id"] == id)
            .unwrap_or_else(|| panic!("no postCreated {id}: {feed}"))["post"]
            .clone()
    };
    assert_eq!(feed_post(&pid)["saved"], true);
    assert_eq!(feed_post(&cp)["saved"], false);
    // The author's edit, lock and pin responses.
    let r = t
        .json(
            Method::PATCH,
            &format!("/api/posts/{pid}"),
            Some(&mia),
            json!({ "body": "about my game!" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(r.json()["saved"], true);
    for (method, uri) in [
        (Method::PUT, format!("/api/posts/{pid}/lock")),
        (Method::DELETE, format!("/api/posts/{pid}/lock")),
        (Method::PUT, format!("/api/posts/{pid}/pin")),
        (Method::DELETE, format!("/api/posts/{pid}/pin")),
    ] {
        let v = ok_empty(&t, method, &uri, &mia).await;
        assert_eq!(v["saved"], true, "{uri}: {v}");
    }
    // A fresh post is unsaved for its author too; unsaving flips it back.
    let fresh = created(&t, &mia, "/api/posts", json!({ "body": "fresh" })).await;
    assert_eq!(fresh["saved"], false);
    saved_is(&unsave(&t, Some(&mia), &pid).await, false);
    assert_eq!(
        get_ok(&t, &format!("/api/posts/{pid}"), Some(&mia)).await["saved"],
        false
    );
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

#[tokio::test]
async fn saved_posts_list_order_paging_and_cursor() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let (kai, _) = t.register("kai").await;
    let mut ids = Vec::new();
    for i in 0..5 {
        ids.push(post(&t, &kai, &format!("post {i}")).await);
    }
    for id in &ids {
        saved_is(&save(&t, Some(&mia), id).await, true);
    }
    // Newest save first.
    let page = list(&t, &mia, "").await;
    let newest_first: Vec<String> = ids.iter().rev().cloned().collect();
    assert_eq!(item_ids(&page), newest_first);
    assert_eq!(page["nextCursor"], Value::Null);
    for item in page["items"].as_array().unwrap() {
        assert_eq!(item["post"]["saved"], true);
        let at = s(&item["savedAt"]);
        assert!(at.ends_with('Z') && at.len() == 24, "{at}");
        assert!(item["post"]["author"]["username"] == "kai");
    }
    // Unsave and save again: the post moves to the top.
    saved_is(&unsave(&t, Some(&mia), &ids[1]).await, false);
    saved_is(&save(&t, Some(&mia), &ids[1]).await, true);
    let order = vec![
        ids[1].clone(),
        ids[4].clone(),
        ids[3].clone(),
        ids[2].clone(),
        ids[0].clone(),
    ];
    assert_eq!(item_ids(&list(&t, &mia, "").await), order);

    // limit=2: three pages.
    let p1 = list(&t, &mia, "?limit=2").await;
    assert_eq!(item_ids(&p1), order[..2]);
    let c1 = s(&p1["nextCursor"]);
    let p2 = list(&t, &mia, &format!("?limit=2&cursor={c1}")).await;
    assert_eq!(item_ids(&p2), order[2..4]);
    let c2 = s(&p2["nextCursor"]);
    assert!(c2.parse::<i64>().unwrap() < c1.parse::<i64>().unwrap());
    let p3 = list(&t, &mia, &format!("?limit=2&cursor={c2}")).await;
    assert_eq!(item_ids(&p3), order[4..]);
    assert_eq!(p3["nextCursor"], Value::Null);
    // A blank cursor is the first page; the limit is clamped.
    assert_eq!(item_ids(&list(&t, &mia, "?cursor=&limit=99").await), order);
    assert_eq!(item_ids(&list(&t, &mia, "?limit=0").await), order[..1]);
    // Removing an item while reading never shifts the next page.
    saved_is(&unsave(&t, Some(&mia), &order[2]).await, false);
    let p2 = list(&t, &mia, &format!("?limit=2&cursor={c1}")).await;
    assert_eq!(item_ids(&p2), order[3..5]);
    assert_eq!(p2["nextCursor"], Value::Null);

    // 400s.
    for (q, msg) in [
        ("?cursor=0", BAD_CURSOR),
        ("?cursor=-1", BAD_CURSOR),
        ("?cursor=x", BAD_CURSOR),
        ("?limit=x", BAD_LIMIT),
    ] {
        let r = t
            .get(&format!("/api/users/me/saved-posts{q}"), Some(&mia))
            .await;
        assert_error(&r, StatusCode::BAD_REQUEST, "bad_request", msg);
    }
    // Signed in only.
    assert_eq!(
        t.get("/api/users/me/saved-posts", None).await.status,
        StatusCode::UNAUTHORIZED
    );
    // Only the caller's saves.
    let empty_page = list(&t, &kai, "").await;
    assert_eq!(empty_page, json!({ "items": [], "nextCursor": null }));
}

#[tokio::test]
async fn deleted_posts_and_users_leave_the_list() {
    let t = setup().await;
    let (mia, mia_id) = t.register("mia").await;
    let (kai, kai_id) = t.register("kai").await;
    let (sam, _) = t.register("sam").await;
    let (zed, zed_id) = t.register("zed").await;
    let game = t.create_game(&sam, "Fox Run", "", true).await;
    let gid = s(&game["id"]);
    let by_kai = post(&t, &kai, "kai's").await;
    let by_sam = post(&t, &sam, "sam's").await;
    let attached = s(&created(
        &t,
        &sam,
        "/api/posts",
        json!({ "body": "my game", "gameId": gid }),
    )
    .await["id"]);
    let by_zed = post(&t, &zed, "zed's").await;
    for id in [&by_kai, &by_sam, &attached, &by_zed] {
        saved_is(&save(&t, Some(&mia), id).await, true);
    }
    saved_is(&save(&t, Some(&sam), &by_kai).await, true);
    assert_eq!(
        list(&t, &mia, "").await["items"].as_array().unwrap().len(),
        4
    );

    // A deleted post disappears (cascade).
    ok_empty(&t, Method::DELETE, &format!("/api/posts/{by_sam}"), &sam).await;
    assert_eq!(
        item_ids(&list(&t, &mia, "").await),
        [by_zed.clone(), attached.clone(), by_kai.clone()]
    );
    // An unpublished attachment: listed, with `attachment.game: null`.
    let r = t
        .json(
            Method::PATCH,
            &format!("/api/games/{gid}"),
            Some(&sam),
            json!({ "published": false }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let page = list(&t, &mia, "").await;
    let item = page["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["post"]["id"] == attached.as_str())
        .unwrap()
        .clone();
    assert_eq!(item["post"]["attachment"]["type"], "game");
    assert_eq!(item["post"]["attachment"]["game"], Value::Null);
    // A deleted author: their posts and so the saves go.
    exec(&t, "DELETE FROM users WHERE id = ?", &[&zed_id]).await;
    assert_eq!(
        item_ids(&list(&t, &mia, "").await),
        [attached, by_kai.clone()]
    );
    // A deleted saver: their rows go.
    exec(&t, "DELETE FROM users WHERE id = ?", &[&mia_id]).await;
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM post_saves WHERE user_id = ?",
            &[&mia_id]
        )
        .await,
        0
    );
    // Others' saves are untouched.
    assert_eq!(item_ids(&list(&t, &sam, "").await), [by_kai]);
    let _ = kai_id;
}

#[tokio::test]
async fn a_post_deleted_between_the_reads_is_skipped() {
    // The list reads the page's save rows, then the posts. A post gone by the second read is
    // skipped and `nextCursor` stays the page's last row (spec § 0.4). Simulated by a save row
    // whose post is missing (foreign keys off for that insert only).
    let t = setup().await;
    let (mia, mia_id) = t.register("mia").await;
    let (kai, _) = t.register("kai").await;
    let a = post(&t, &kai, "a").await;
    let b = post(&t, &kai, "b").await;
    saved_is(&save(&t, Some(&mia), &a).await, true);
    {
        let mut conn = t.state.db.acquire().await.unwrap();
        sqlx::query("PRAGMA foreign_keys = OFF")
            .execute(&mut *conn)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO post_saves (user_id, post_id, created_at) \
             VALUES (?, 'ghost', '2026-01-01T00:00:00.000Z')",
        )
        .bind(&mia_id)
        .execute(&mut *conn)
        .await
        .unwrap();
        sqlx::query("PRAGMA foreign_keys = ON")
            .execute(&mut *conn)
            .await
            .unwrap();
    }
    saved_is(&save(&t, Some(&mia), &b).await, true);
    // Rows newest first: b, ghost, a. Page 1 of 2 holds b and the ghost (skipped).
    let p1 = list(&t, &mia, "?limit=2").await;
    assert_eq!(item_ids(&p1), [b]);
    let rows = save_rows(&t, &mia_id).await;
    assert_eq!(s(&p1["nextCursor"]), rows[1].0.to_string());
    let p2 = list(
        &t,
        &mia,
        &format!("?limit=2&cursor={}", s(&p1["nextCursor"])),
    )
    .await;
    assert_eq!(item_ids(&p2), [a]);
    assert_eq!(p2["nextCursor"], Value::Null);
}

// ---------------------------------------------------------------------------
// Plans with statistics (spec § 6)
// ---------------------------------------------------------------------------

async fn exec_db(db: &sqlx::SqlitePool, sql: &str) {
    sqlx::query(sql).execute(db).await.unwrap();
}

async fn count_db(db: &sqlx::SqlitePool, sql: &str) -> i64 {
    sqlx::query_scalar::<_, i64>(sql)
        .fetch_one(db)
        .await
        .unwrap()
}

/// The plan-test data (spec § 6): 5,000 users, 20,000 posts and 60,000 saves (`u000000`, "mia",
/// with 1,000; the other 59,000 spread over 2,000 users), then a full `ANALYZE`.
async fn populate_plans(db: &sqlx::SqlitePool) {
    let users = 5000;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO users (id, username, username_lower, email, email_lower, password_hash, \
               display_name, bio, created_at) \
             SELECT printf('u%06d', i), printf('user%d', i), printf('user%d', i), \
                    printf('e%d', i), printf('e%d', i), 'h', printf('Player %d', i), '', \
                    '2026-01-01T00:00:00.000Z' FROM n",
            users - 1
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 19999) \
             INSERT INTO posts (id, author_id, body, created_at) \
             SELECT 'p' || i, printf('u%06d', i % {users}), 'hello ' || i, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-04-01', '+' || i || ' seconds') FROM n"
        ),
    )
    .await;
    // 59,000 saves by u000001–u002000 (29 or 30 each, distinct posts per user), then mia's
    // 1,000 (the newest ids).
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 58999) \
         INSERT INTO post_saves (user_id, post_id, created_at) \
         SELECT printf('u%06d', 1 + i % 2000), 'p' || (((i / 2000) * 641 + i % 2000) % 20000), \
                strftime('%Y-%m-%dT%H:%M:%fZ', '2026-05-01', '+' || i || ' seconds') FROM n",
    )
    .await;
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 999) \
         INSERT INTO post_saves (user_id, post_id, created_at) \
         SELECT 'u000000', 'p' || ((i * 17) % 20000), \
                strftime('%Y-%m-%dT%H:%M:%fZ', '2026-06-01', '+' || i || ' seconds') FROM n",
    )
    .await;
    analyze_full(db).await;
}

/// No `SCAN` of `post_saves` or `posts`, under their names or the given aliases.
#[track_caller]
fn no_scan(plan: &[String], aliases: &[&str], label: &str) {
    for d in plan {
        if let Some(rest) = d.strip_prefix("SCAN ") {
            let name = rest.split_whitespace().next().unwrap_or("");
            assert!(
                !["post_saves", "posts"].contains(&name) && !aliases.contains(&name),
                "{label}: {d}: {plan:?}"
            );
        }
    }
}

#[track_caller]
fn contains(plan: &[String], want: &str, label: &str) {
    assert!(
        has(plan, |d| d.contains(want)),
        "{label}: want {want}: {plan:?}"
    );
}

#[track_caller]
fn position(plan: &[String], pred: impl Fn(&str) -> bool, label: &str) -> usize {
    plan.iter()
        .position(|d| pred(d))
        .unwrap_or_else(|| panic!("{label}: {plan:?}"))
}

#[tokio::test]
async fn f055_query_plans_with_statistics() {
    use webgame_server::routes::posts::{MY_SAVES_SQL, POST_SELECT, user_posts_page_sql};
    use webgame_server::routes::saved_posts::{
        SAVE_COUNT_SQL, SAVE_EXISTS_SQL, SAVE_INSERT_SQL, SAVED_PAGE_SQL, UNSAVE_SQL,
        saved_posts_batch_sql,
    };

    let t = setup().await;
    let db = &t.state.db;
    let mut stale = stats_conn(&t).await;
    let _: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM post_saves")
        .fetch_one(&mut stale)
        .await
        .unwrap();
    populate_plans(db).await;
    for (table, want) in [("users", 5000), ("posts", 20000), ("post_saves", 60000)] {
        assert_eq!(
            count_db(db, &format!("SELECT COUNT(*) FROM {table}")).await,
            want,
            "{table}"
        );
    }
    assert_eq!(
        count_db(
            db,
            "SELECT COUNT(*) FROM post_saves WHERE user_id = 'u000000'"
        )
        .await,
        1000
    );
    assert_eq!(
        count_db(db, "SELECT COUNT(DISTINCT user_id) FROM post_saves").await,
        2001
    );
    let mut fresh = stats_conn(&t).await;
    let stat1: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_stat1")
        .fetch_one(&mut fresh)
        .await
        .unwrap();
    assert!(stat1 > 0, "statistics present");

    let now = "2026-08-01T00:00:00.000Z";
    let saves_pk = "sqlite_autoindex_post_saves_1 (user_id=? AND post_id=?)";
    let posts_pk = "sqlite_autoindex_posts_1 (id=?)";
    let batch =
        serde_json::to_string(&(0..50).map(|i| format!("p{}", i * 7)).collect::<Vec<_>>()).unwrap();
    let page_ids =
        serde_json::to_string(&(0..20).map(|i| format!("p{}", i * 17)).collect::<Vec<_>>())
            .unwrap();
    for (when, conn) in [("after", &mut fresh), ("before", &mut stale)] {
        for (user, pid) in [
            ("u000000", "p17"),
            ("u000000", "p3"),
            ("u000001", "p1"),
            ("u004999", "p19999"),
            ("nobody", "nope"),
        ] {
            let label = format!("{user} {pid}, opened {when}");
            let plan = plan_of(conn, SAVE_EXISTS_SQL, &[B::S(user), B::S(pid)]).await;
            contains(&plan, &format!("COVERING INDEX {saves_pk}"), &label);
            no_scan(&plan, &[], &label);
            let plan = plan_of(conn, SAVE_COUNT_SQL, &[B::S(user)]).await;
            contains(
                &plan,
                "COVERING INDEX idx_post_saves_user_id (user_id=?)",
                &label,
            );
            no_scan(&plan, &[], &label);
            let plan = plan_of(conn, SAVE_INSERT_SQL, &[B::S(user), B::S(pid), B::S(now)]).await;
            contains(&plan, posts_pk, &label);
            no_scan(&plan, &[], &label);
            let plan = plan_of(conn, UNSAVE_SQL, &[B::S(user), B::S(pid)]).await;
            contains(&plan, saves_pk, &label);
            no_scan(&plan, &[], &label);
            // The post-delete cascade.
            let plan = plan_of(
                conn,
                "DELETE FROM post_saves WHERE post_id = ?1",
                &[B::S(pid)],
            )
            .await;
            contains(&plan, "idx_post_saves_post (post_id=?)", &label);
            no_scan(&plan, &[], &label);

            // `Post.saved`: `json_each` outer, then one primary-key probe of `s` per id.
            let plan = plan_of(conn, MY_SAVES_SQL, &[B::S(user), B::S(&page_ids)]).await;
            let j = position(&plan, |d| d.starts_with("SCAN j"), &label);
            let s_probe = position(
                &plan,
                |d| d.starts_with("SEARCH s USING") && d.contains(saves_pk),
                &label,
            );
            assert!(j < s_probe, "{label}: {plan:?}");
            no_scan(&plan, &["s"], &label);

            // The list page: an index range in id order, no sort.
            for cursor in [i64::MAX, 59500, 1] {
                let plan =
                    plan_of(conn, SAVED_PAGE_SQL, &[B::S(user), B::I(cursor), B::I(21)]).await;
                assert!(
                    has(&plan, |d| d
                        .contains("idx_post_saves_user_id (user_id=? AND rowid<?)")
                        || d.contains("idx_post_saves_user_id (user_id=? AND id<?)")),
                    "{label} cursor {cursor}: {plan:?}"
                );
                assert!(
                    !has(&plan, |d| d.contains("TEMP B-TREE")),
                    "{label}: {plan:?}"
                );
                no_scan(&plan, &["s"], &label);
            }
        }
        let label = format!("batch, opened {when}");
        let plan = plan_of(conn, &saved_posts_batch_sql(), &[B::S(&page_ids)]).await;
        contains(&plan, &format!("SEARCH p USING INDEX {posts_pk}"), &label);
        no_scan(&plan, &["p"], &label);
        // Regressions: the profile page and the feed's post batch.
        for author in ["u000007", "u004999"] {
            let label = format!("user posts {author}, opened {when}");
            let plan = plan_of(
                conn,
                &user_posts_page_sql(),
                &[B::S(author), B::I(20), B::I(0)],
            )
            .await;
            contains(&plan, "idx_posts_author_created", &label);
            assert!(
                !has(&plan, |d| d.contains("TEMP B-TREE")),
                "{label}: {plan:?}"
            );
            no_scan(&plan, &["p"], &label);
        }
        let label = format!("feed batch, opened {when}");
        let plan = plan_of(
            conn,
            &format!("{POST_SELECT} WHERE p.id IN (SELECT value FROM json_each(?))"),
            &[B::S(&batch)],
        )
        .await;
        contains(&plan, posts_pk, &label);
        no_scan(&plan, &["p"], &label);
    }
}
