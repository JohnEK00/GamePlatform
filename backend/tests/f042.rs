//! F042a block users (docs/API.md § F042 additions, spec `docs/features/F042-block-users.md`).

mod common;

use std::io::Cursor;
use std::time::{Duration, Instant};

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{Value, json};
use webgame_server::blocks::*;
use webgame_server::notifications::{self as notif, Dedupe, Kind, NewNotification};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn s(v: &Value) -> String {
    v.as_str()
        .unwrap_or_else(|| panic!("not a string: {v}"))
        .to_string()
}

async fn empty(t: &TestApp, method: Method, uri: &str, tok: Option<&str>) -> Resp {
    t.send(method, uri, tok, None, vec![], &[]).await
}

async fn block(t: &TestApp, tok: &str, username: &str) -> Resp {
    empty(
        t,
        Method::PUT,
        &format!("/api/users/{username}/block"),
        Some(tok),
    )
    .await
}

async fn unblock(t: &TestApp, tok: &str, username: &str) -> Resp {
    empty(
        t,
        Method::DELETE,
        &format!("/api/users/{username}/block"),
        Some(tok),
    )
    .await
}

async fn block_ok(t: &TestApp, tok: &str, username: &str) {
    let r = block(t, tok, username).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(r.json(), json!({ "blocked": true }));
}

async fn unblock_ok(t: &TestApp, tok: &str, username: &str) {
    let r = unblock(t, tok, username).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(r.json(), json!({ "blocked": false }));
}

#[track_caller]
fn assert_blocked(r: &Resp, label: &str) {
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{label}: {}", r.text());
    assert_eq!(
        r.json(),
        json!({ "error": { "code": "forbidden", "message": BLOCKED_MESSAGE } }),
        "{label}"
    );
}

#[track_caller]
fn assert_error(r: &Resp, status: StatusCode, code: &str, message: &str) {
    assert_eq!(r.status, status, "{}", r.text());
    assert_eq!(r.json()["error"]["code"], code, "{}", r.text());
    assert_eq!(r.json()["error"]["message"], message, "{}", r.text());
}

async fn count(t: &TestApp, sql: &str, binds: &[&str]) -> i64 {
    let mut q = sqlx::query_scalar::<_, i64>(sql);
    for b in binds {
        q = q.bind(*b);
    }
    q.fetch_one(&t.state.db).await.unwrap()
}

async fn exec(t: &TestApp, sql: &str) {
    sqlx::query(sql).execute(&t.state.db).await.unwrap();
}

async fn game(t: &TestApp, tok: &str, title: &str) -> String {
    s(&t.create_game(tok, title, "", true).await["id"])
}

async fn create(t: &TestApp, tok: &str, uri: &str, body: Value) -> Resp {
    t.json(Method::POST, uri, Some(tok), body).await
}

async fn created_id(t: &TestApp, tok: &str, uri: &str, body: Value) -> String {
    let r = create(t, tok, uri, body).await;
    assert_eq!(r.status, StatusCode::CREATED, "{uri}: {}", r.text());
    s(&r.json()["id"])
}

async fn post_ok(t: &TestApp, tok: &str, body: Value) -> String {
    created_id(t, tok, "/api/posts", body).await
}

async fn comment_ok(t: &TestApp, tok: &str, gid: &str, parent: Option<&str>) -> String {
    created_id(
        t,
        tok,
        &format!("/api/games/{gid}/comments"),
        json!({ "body": "a comment", "parentId": parent }),
    )
    .await
}

async fn reply_ok(t: &TestApp, tok: &str, pid: &str, reply_to: Option<&str>) -> String {
    created_id(
        t,
        tok,
        &format!("/api/posts/{pid}/replies"),
        json!({ "body": "a reply", "replyToId": reply_to }),
    )
    .await
}

async fn collection_ok(t: &TestApp, tok: &str, game_id: Option<&str>) -> String {
    created_id(
        t,
        tok,
        "/api/collections",
        json!({ "title": "Picks", "gameId": game_id }),
    )
    .await
}

fn shot_png() -> Vec<u8> {
    let img = image::DynamicImage::ImageRgb8(image::RgbImage::from_fn(96, 64, |x, y| {
        image::Rgb([(x % 256) as u8, (y % 256) as u8, 90])
    }));
    let mut out = Vec::new();
    img.write_to(&mut Cursor::new(&mut out), image::ImageFormat::Png)
        .unwrap();
    out
}

async fn screenshot(t: &TestApp, tok: &str, gid: &str) -> Resp {
    let png = shot_png();
    t.multipart(
        Method::POST,
        &format!("/api/games/{gid}/screenshots"),
        Some(tok),
        &[Part::File("image", "shot.png", "image/png", &png)],
    )
    .await
}

async fn follow(t: &TestApp, tok: &str, username: &str) -> Resp {
    empty(
        t,
        Method::PUT,
        &format!("/api/users/{username}/follow"),
        Some(tok),
    )
    .await
}

async fn follows(t: &TestApp, a: &str, b: &str) -> bool {
    count(
        t,
        "SELECT COUNT(*) FROM follows WHERE follower_id = ? AND followee_id = ?",
        &[a, b],
    )
    .await
        == 1
}

/// Live (unretracted) events by `actor` in `recipient`'s notifications.
async fn events(t: &TestApp, recipient: &str, actor: &str) -> i64 {
    count(
        t,
        "SELECT COUNT(*) FROM notification_events e JOIN notifications n ON n.id = e.notification_id \
         WHERE n.recipient_id = ? AND e.actor_id = ? AND e.retracted_at IS NULL",
        &[recipient, actor],
    )
    .await
}

/// Every event (retracted too) by `actor` in `recipient`'s notifications, by kind.
async fn events_by_kind(t: &TestApp, recipient: &str, actor: &str) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT DISTINCT n.kind FROM notification_events e \
         JOIN notifications n ON n.id = e.notification_id \
         WHERE n.recipient_id = ? AND e.actor_id = ? ORDER BY n.kind",
    )
    .bind(recipient)
    .bind(actor)
    .fetch_all(&t.state.db)
    .await
    .unwrap()
}

async fn get_ok(t: &TestApp, uri: &str, tok: Option<&str>) -> Value {
    let r = t.get(uri, tok).await;
    assert_eq!(r.status, StatusCode::OK, "{uri}: {}", r.text());
    r.json()
}

fn ids_of(page: &Value, path: &[&str]) -> Vec<String> {
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| {
            let mut v = i;
            for p in path {
                v = &v[*p];
            }
            s(v)
        })
        .collect()
}

async fn admin_app() -> TestApp {
    setup_with(|c| c.admin_usernames = vec!["boss".into()]).await
}

// ---------------------------------------------------------------------------
// Block endpoints
// ---------------------------------------------------------------------------

#[tokio::test]
async fn block_endpoints_and_errors() {
    let t = setup().await;
    let (a, a_id) = t.register("alice").await;
    let (_b, b_id) = t.register("Bob").await;

    block_ok(&t, &a, "Bob").await;
    // Again (case-insensitive): 200 and still one row.
    block_ok(&t, &a, "bob").await;
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM user_blocks WHERE blocker_id = ?",
            &[&a_id]
        )
        .await,
        1
    );
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?",
            &[&a_id, &b_id]
        )
        .await,
        1
    );

    assert_error(
        &block(&t, &a, "nobody").await,
        StatusCode::NOT_FOUND,
        "not_found",
        "User not found",
    );
    assert_error(
        &block(&t, &a, "ALICE").await,
        StatusCode::UNPROCESSABLE_ENTITY,
        "validation",
        "You can't block yourself",
    );
    assert_error(
        &unblock(&t, &a, "nobody").await,
        StatusCode::NOT_FOUND,
        "not_found",
        "User not found",
    );
    assert_error(
        &unblock(&t, &a, "alice").await,
        StatusCode::UNPROCESSABLE_ENTITY,
        "validation",
        "You can't block yourself",
    );
    for method in [Method::PUT, Method::DELETE] {
        let r = empty(&t, method, "/api/users/bob/block", None).await;
        assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    }
    for uri in ["/api/users/me/blocks", "/api/users/me/blocks/ids"] {
        assert_eq!(t.get(uri, None).await.status, StatusCode::UNAUTHORIZED);
    }

    unblock_ok(&t, &a, "bob").await;
    // No block: still 200 `{ blocked: false }`.
    unblock_ok(&t, &a, "bob").await;
    assert_eq!(count(&t, "SELECT COUNT(*) FROM user_blocks", &[]).await, 0);
}

#[tokio::test]
async fn block_cap_is_one_thousand() {
    let t = setup().await;
    let (a, a_id) = t.register("alice").await;
    t.register("bob").await;
    exec(
        &t,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 999) \
         INSERT INTO users (id, username, username_lower, email, email_lower, password_hash, \
           display_name, created_at) \
         SELECT printf('x%04d', i), printf('X%d', i), printf('x%d', i), printf('x%d@x', i), \
                printf('x%d@x', i), 'h', 'X', '2026-01-01T00:00:00.000Z' FROM n",
    )
    .await;
    exec(
        &t,
        &format!(
            "INSERT INTO user_blocks (blocker_id, blocked_id, created_at) \
             SELECT '{a_id}', id, '2026-01-01T00:00:00.000Z' FROM users WHERE id LIKE 'x%'"
        ),
    )
    .await;
    assert_error(
        &block(&t, &a, "bob").await,
        StatusCode::UNPROCESSABLE_ENTITY,
        "validation",
        "You can block at most 1000 users",
    );
    // An existing block at the cap is still 200 (step 5 comes first).
    block_ok(&t, &a, "x5").await;
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM user_blocks WHERE blocker_id = ?",
            &[&a_id]
        )
        .await,
        1000
    );
    unblock_ok(&t, &a, "x5").await;
    block_ok(&t, &a, "bob").await;
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM user_blocks WHERE blocker_id = ?",
            &[&a_id]
        )
        .await,
        1000
    );
}

#[tokio::test]
async fn block_rate_limit_is_shared() {
    let t = setup_with(|c| c.rate_limit = true).await;
    let (a, _) = t.register("alice").await;
    t.register("bob").await;
    for i in 0..60 {
        let r = if i % 2 == 0 {
            block(&t, &a, "bob").await
        } else {
            unblock(&t, &a, "bob").await
        };
        assert_eq!(r.status, StatusCode::OK, "#{i}: {}", r.text());
    }
    for r in [block(&t, &a, "bob").await, unblock(&t, &a, "bob").await] {
        assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(r.error_code(), "rate_limited");
        assert!(r.header("retry-after").parse::<u64>().unwrap() >= 1);
    }
    // Charged before the user lookup.
    assert_eq!(
        block(&t, &a, "nobody").await.status,
        StatusCode::TOO_MANY_REQUESTS
    );
    // The reads have no limit.
    for _ in 0..5 {
        get_ok(&t, "/api/users/me/blocks", Some(&a)).await;
    }
    t.clock.advance(Duration::from_secs(600));
    block_ok(&t, &a, "bob").await;
}

#[tokio::test]
async fn block_lists_and_ids() {
    let t = setup().await;
    let (a, a_id) = t.register("alice").await;
    let (c, _) = t.register("carol").await;
    let mut ids = Vec::new();
    for name in ["user1", "user2", "user3", "user4", "user5"] {
        let (_, id) = t.register(name).await;
        block_ok(&t, &a, name).await;
        ids.push(id);
    }
    // Carol's block never shows in Alice's lists.
    block_ok(&t, &c, "user1").await;
    // Distinct, known times: u1 oldest … u5 newest.
    for (i, id) in ids.iter().enumerate() {
        sqlx::query(
            "UPDATE user_blocks SET created_at = ? WHERE blocker_id = ? AND blocked_id = ?",
        )
        .bind(format!("2026-03-0{}T00:00:00.000Z", i + 1))
        .bind(&a_id)
        .bind(id)
        .execute(&t.state.db)
        .await
        .unwrap();
    }
    let newest: Vec<String> = ids.iter().rev().cloned().collect();

    let page = get_ok(&t, "/api/users/me/blocks", Some(&a)).await;
    assert_eq!(page["total"], 5);
    assert_eq!(page["page"], 1);
    assert_eq!(page["perPage"], 20);
    assert_eq!(ids_of(&page, &["user", "id"]), newest);
    let first = &page["items"][0];
    assert_eq!(first["user"]["username"], "user5");
    assert_eq!(first["blockedAt"], "2026-03-05T00:00:00.000Z");
    assert!(first["user"].get("displayName").is_some());

    let p2 = get_ok(&t, "/api/users/me/blocks?page=2&perPage=2", Some(&a)).await;
    assert_eq!(p2["total"], 5);
    assert_eq!(p2["perPage"], 2);
    assert_eq!(ids_of(&p2, &["user", "id"]), newest[2..4].to_vec());
    let p3 = get_ok(&t, "/api/users/me/blocks?page=3&perPage=2", Some(&a)).await;
    assert_eq!(ids_of(&p3, &["user", "id"]), newest[4..].to_vec());
    assert_eq!(p3["total"], 5);
    let past = get_ok(&t, "/api/users/me/blocks?page=9&perPage=2", Some(&a)).await;
    assert!(past["items"].as_array().unwrap().is_empty());
    assert_eq!(past["total"], 5);
    let clamped = get_ok(&t, "/api/users/me/blocks?perPage=0", Some(&a)).await;
    assert_eq!(clamped["perPage"], 1);
    let clamped = get_ok(&t, "/api/users/me/blocks?perPage=500", Some(&a)).await;
    assert_eq!(clamped["perPage"], 100);
    for q in ["perPage=abc", "page=x"] {
        let r = t.get(&format!("/api/users/me/blocks?{q}"), Some(&a)).await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST, "{q}");
        assert_eq!(r.error_code(), "bad_request");
    }

    let all = get_ok(&t, "/api/users/me/blocks/ids", Some(&a)).await;
    assert_eq!(all, json!({ "ids": newest }));
    let carol = get_ok(&t, "/api/users/me/blocks/ids", Some(&c)).await;
    assert_eq!(carol["ids"].as_array().unwrap().len(), 1);
}

// ---------------------------------------------------------------------------
// Block-time effects
// ---------------------------------------------------------------------------

/// The F033 trigger-kept follower count of a user.
const FC: &str = "SELECT followers_count FROM users WHERE id = ?";

#[tokio::test]
async fn block_removes_follows_both_ways_and_retracts_the_follow_notification() {
    let t = setup().await;
    let (a, a_id) = t.register("alice").await;
    let (b, b_id) = t.register("bob").await;
    assert_eq!(follow(&t, &a, "bob").await.status, StatusCode::OK);
    assert_eq!(follow(&t, &b, "alice").await.status, StatusCode::OK);
    assert_eq!(events(&t, &b_id, &a_id).await, 1);
    let count_of = |v: &Value, k: &str| v[k].as_i64().unwrap();
    let pa = get_ok(&t, "/api/users/alice", None).await;
    let pb = get_ok(&t, "/api/users/bob", None).await;
    assert_eq!(
        (count_of(&pa, "followers"), count_of(&pb, "followers")),
        (1, 1)
    );
    assert_eq!(count(&t, FC, &[&a_id]).await, 1);

    block_ok(&t, &a, "bob").await;
    assert!(!follows(&t, &a_id, &b_id).await);
    assert!(!follows(&t, &b_id, &a_id).await);
    let pa = get_ok(&t, "/api/users/alice", None).await;
    let pb = get_ok(&t, "/api/users/bob", None).await;
    assert_eq!(
        (count_of(&pa, "followers"), count_of(&pb, "followers")),
        (0, 0)
    );
    assert_eq!(
        (count_of(&pa, "following"), count_of(&pb, "following")),
        (0, 0)
    );
    // F033 trigger-kept counts too.
    assert_eq!(count(&t, FC, &[&a_id]).await, 0);
    assert_eq!(count(&t, FC, &[&b_id]).await, 0);
    // A's follow event in B's unread inbox is retracted (the unfollow rule).
    assert_eq!(events(&t, &b_id, &a_id).await, 0);
    let unread = get_ok(&t, "/api/notifications/unread-count", Some(&b)).await;
    assert_eq!(unread["unread"], 0, "{unread}");
    // B's follow event in A's inbox is gone entirely (the purge).
    assert!(events_by_kind(&t, &a_id, &b_id).await.is_empty());
}

#[tokio::test]
async fn block_purges_every_event_of_the_blocked_user() {
    let t = setup().await;
    let (a, a_id) = t.register("alice").await;
    let (b, b_id) = t.register("bob").await;
    let (c, c_id) = t.register("carol").await;
    let g = game(&t, &a, "Alice Game").await;
    let a_post = post_ok(&t, &a, json!({ "body": "hello" })).await;
    let a_comment = comment_ok(&t, &a, &g, None).await;

    // Bob does every kind of thing to Alice.
    assert_eq!(follow(&t, &b, "alice").await.status, StatusCode::OK);
    let b_reply = reply_ok(&t, &b, &a_post, None).await;
    let r = empty(
        &t,
        Method::PUT,
        &format!("/api/posts/{a_post}/heart"),
        Some(&b),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    comment_ok(&t, &b, &g, None).await;
    comment_ok(&t, &b, &g, Some(&a_comment)).await;
    let r = empty(
        &t,
        Method::PUT,
        &format!("/api/comments/{a_comment}/heart"),
        Some(&b),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(screenshot(&t, &b, &g).await.status, StatusCode::CREATED);
    collection_ok(&t, &b, Some(&g)).await;
    // Carol comments on the same game: one coalesced `comment` notification with B and C.
    comment_ok(&t, &c, &g, None).await;

    let kinds = events_by_kind(&t, &a_id, &b_id).await;
    for k in [
        "addedToCollection",
        "comment",
        "follow",
        "heart",
        "postHeart",
        "postReply",
        "reply",
        "screenshotPosted",
    ] {
        assert!(kinds.contains(&k.to_string()), "{k} missing: {kinds:?}");
    }
    // Half of them read.
    exec(
        &t,
        &format!(
            "UPDATE notifications SET read_at = '2026-01-01T00:00:00.000Z' \
             WHERE recipient_id = '{a_id}' AND kind IN ('follow', 'postReply', 'heart', 'comment')"
        ),
    )
    .await;
    let c_comment_events = count(
        &t,
        "SELECT COUNT(*) FROM notification_events e JOIN notifications n \
         ON n.id = e.notification_id WHERE n.recipient_id = ? AND n.kind = 'comment' \
         AND e.actor_id = ?",
        &[&a_id, &c_id],
    )
    .await;
    assert_eq!(c_comment_events, 1);
    let hearts_before = get_ok(&t, &format!("/api/posts/{a_post}"), None).await;

    block_ok(&t, &a, "bob").await;

    assert!(events_by_kind(&t, &a_id, &b_id).await.is_empty());
    // The coalesced one keeps Carol; the B-only ones are deleted.
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM notification_events e JOIN notifications n \
             ON n.id = e.notification_id WHERE n.recipient_id = ? AND n.kind = 'comment' \
             AND e.actor_id = ?",
            &[&a_id, &c_id],
        )
        .await,
        1
    );
    for kind in ["postHeart", "postReply", "follow", "screenshotPosted"] {
        assert_eq!(
            count(
                &t,
                "SELECT COUNT(*) FROM notifications WHERE recipient_id = ? AND kind = ?",
                &[&a_id, kind]
            )
            .await,
            0,
            "{kind}"
        );
    }
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM notifications n WHERE NOT EXISTS \
             (SELECT 1 FROM notification_events e WHERE e.notification_id = n.id)",
            &[]
        )
        .await,
        0
    );
    let list = get_ok(&t, "/api/notifications", Some(&a)).await;
    assert!(!list.to_string().contains(&b_id), "{list}");

    // Hearts, heart counts and reply counts are unchanged; Bob's reply stays.
    let after = get_ok(&t, &format!("/api/posts/{a_post}"), None).await;
    assert_eq!(after["hearts"], hearts_before["hearts"]);
    assert_eq!(after["hearts"], 1);
    assert_eq!(after["replyCount"], hearts_before["replyCount"]);
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM post_replies WHERE id = ?",
            &[&b_reply]
        )
        .await,
        1
    );
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM comment_hearts WHERE comment_id = ?",
            &[&a_comment]
        )
        .await,
        1
    );
}

// ---------------------------------------------------------------------------
// Refusals (both directions) and what stays allowed
// ---------------------------------------------------------------------------

/// `actor` tries every interaction with `other` (Carol is a third party). Each is refused with
/// the generic 403.
async fn assert_all_refused(
    t: &TestApp,
    actor: &str,
    other: &str,
    other_name: &str,
    carol: &str,
    carol_game: &str,
) {
    let other_game = game(t, other, "Other Game").await;
    let other_post = post_ok(t, other, json!({ "body": "mine" })).await;
    let other_coll = collection_ok(t, other, None).await;
    let other_comment = comment_ok(t, other, carol_game, None).await;
    let carol_post = post_ok(t, carol, json!({ "body": "carol's" })).await;
    let other_reply_on_carol = reply_ok(t, other, &carol_post, None).await;
    let carol_comment = comment_ok(t, carol, carol_game, None).await;
    let other_answer = comment_ok(t, other, carol_game, Some(&carol_comment)).await;
    let actor_coll = collection_ok(t, actor, None).await;

    assert_blocked(&follow(t, actor, other_name).await, "follow");
    assert_blocked(
        &empty(
            t,
            Method::PUT,
            &format!("/api/posts/{other_post}/heart"),
            Some(actor),
        )
        .await,
        "post heart",
    );
    assert_blocked(
        &empty(
            t,
            Method::PUT,
            &format!("/api/comments/{other_comment}/heart"),
            Some(actor),
        )
        .await,
        "comment heart",
    );
    assert_blocked(
        &create(
            t,
            actor,
            &format!("/api/posts/{other_post}/replies"),
            json!({ "body": "hi" }),
        )
        .await,
        "reply to the post",
    );
    assert_blocked(
        &create(
            t,
            actor,
            &format!("/api/posts/{carol_post}/replies"),
            json!({ "body": "hi", "replyToId": other_reply_on_carol }),
        )
        .await,
        "answer the reply in carol's thread",
    );
    assert_blocked(
        &create(
            t,
            actor,
            &format!("/api/games/{other_game}/comments"),
            json!({ "body": "hi" }),
        )
        .await,
        "comment on the game",
    );
    assert_blocked(
        &create(
            t,
            actor,
            &format!("/api/games/{carol_game}/comments"),
            json!({ "body": "hi", "parentId": other_comment }),
        )
        .await,
        "reply in the other's thread",
    );
    assert_blocked(
        &create(
            t,
            actor,
            &format!("/api/games/{carol_game}/comments"),
            json!({ "body": "hi", "parentId": other_answer }),
        )
        .await,
        "answer the other's reply",
    );
    assert_blocked(&screenshot(t, actor, &other_game).await, "screenshot");
    assert_blocked(
        &create(
            t,
            actor,
            "/api/posts",
            json!({ "body": "look", "gameId": other_game }),
        )
        .await,
        "post attaching the game",
    );
    assert_blocked(
        &create(
            t,
            actor,
            "/api/posts",
            json!({ "body": "look", "collectionId": other_coll }),
        )
        .await,
        "post attaching the collection",
    );
    assert_blocked(
        &empty(
            t,
            Method::PUT,
            &format!("/api/collections/{actor_coll}/games/{other_game}"),
            Some(actor),
        )
        .await,
        "add the game to a collection",
    );
    assert_blocked(
        &create(
            t,
            actor,
            "/api/collections",
            json!({ "title": "x", "gameId": other_game }),
        )
        .await,
        "create a collection with the game",
    );
    // Nothing was written.
    for (sql, id) in [
        (
            "SELECT COUNT(*) FROM post_hearts WHERE post_id = ?",
            &other_post,
        ),
        (
            "SELECT COUNT(*) FROM post_replies WHERE post_id = ?",
            &other_post,
        ),
        (
            "SELECT COUNT(*) FROM comments WHERE game_id = ?",
            &other_game,
        ),
        (
            "SELECT COUNT(*) FROM screenshots WHERE game_id = ?",
            &other_game,
        ),
        (
            "SELECT COUNT(*) FROM collection_games WHERE game_id = ?",
            &other_game,
        ),
        ("SELECT COUNT(*) FROM posts WHERE game_id = ?", &other_game),
        (
            "SELECT COUNT(*) FROM comment_hearts WHERE comment_id = ?",
            &other_comment,
        ),
    ] {
        assert_eq!(count(t, sql, &[id]).await, 0, "{sql}");
    }
}

#[tokio::test]
async fn every_write_path_is_refused_in_both_directions() {
    let t = setup().await;
    let (a, _) = t.register("alice").await;
    let (b, _) = t.register("bob").await;
    let (c, _) = t.register("carol").await;
    let carol_game = game(&t, &c, "Carol Game").await;
    block_ok(&t, &a, "bob").await;
    // The blocker.
    assert_all_refused(&t, &a, &b, "bob", &c, &carol_game).await;
    // The blocked user.
    assert_all_refused(&t, &b, &a, "alice", &c, &carol_game).await;

    // After unblock both can interact again.
    unblock_ok(&t, &a, "bob").await;
    assert_eq!(follow(&t, &b, "alice").await.status, StatusCode::OK);
    assert_eq!(follow(&t, &a, "bob").await.status, StatusCode::OK);
    let pa = post_ok(&t, &a, json!({ "body": "back" })).await;
    reply_ok(&t, &b, &pa, None).await;
}

#[tokio::test]
async fn allowed_while_blocked() {
    let t = admin_app().await;
    let (a, a_id) = t.register("alice").await;
    let (b, b_id) = t.register("bob").await;
    let (boss, _) = t.register("boss").await;
    let g = game(&t, &a, "Alice Game").await;
    let a_post = post_ok(&t, &a, json!({ "body": "hello" })).await;
    let r = empty(
        &t,
        Method::PUT,
        &format!("/api/posts/{a_post}/heart"),
        Some(&b),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    let b_reply = reply_ok(&t, &b, &a_post, None).await;
    let b_comment = comment_ok(&t, &b, &g, None).await;
    let b_post = post_ok(&t, &b, json!({ "body": "bob's" })).await;
    assert_eq!(follow(&t, &b, "alice").await.status, StatusCode::OK);

    block_ok(&t, &a, "bob").await;

    // Unfollow and un-heart.
    let r = empty(&t, Method::DELETE, "/api/users/alice/follow", Some(&b)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let r = empty(
        &t,
        Method::DELETE,
        &format!("/api/posts/{a_post}/heart"),
        Some(&b),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(r.json()["hearts"], 0);
    // Reports.
    let r = create(
        &t,
        &b,
        "/api/reports",
        json!({ "targetType": "post", "targetId": a_post, "reason": "spam" }),
    )
    .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    // Rating and favoriting.
    let r = t
        .json(
            Method::PUT,
            &format!("/api/games/{g}/rating"),
            Some(&b),
            json!({ "score": 4 }),
        )
        .await;
    assert!(r.status.is_success(), "{}", r.text());
    let r = empty(
        &t,
        Method::PUT,
        &format!("/api/games/{g}/favorite"),
        Some(&b),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);

    // The owner pins, locks and deletes Bob's comment on her game; Bob gets no `pinned`.
    let r = empty(
        &t,
        Method::PUT,
        &format!("/api/comments/{b_comment}/pin"),
        Some(&a),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM notifications WHERE recipient_id = ? AND kind = 'pinned'",
            &[&b_id]
        )
        .await,
        0
    );
    let r = empty(
        &t,
        Method::PUT,
        &format!("/api/comments/{b_comment}/lock"),
        Some(&a),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let r = empty(
        &t,
        Method::DELETE,
        &format!("/api/comments/{b_comment}"),
        Some(&a),
    )
    .await;
    assert!(r.status.is_success(), "{}", r.text());

    // Deleting your own content.
    let r = empty(
        &t,
        Method::DELETE,
        &format!("/api/post-replies/{b_reply}"),
        Some(&b),
    )
    .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.text());

    // An admin blocked by Bob still deletes Bob's post.
    block_ok(&t, &b, "boss").await;
    let r = empty(
        &t,
        Method::DELETE,
        &format!("/api/posts/{b_post}"),
        Some(&boss),
    )
    .await;
    assert!(r.status.is_success(), "{}", r.text());
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM posts WHERE id = ?", &[&b_post]).await,
        0
    );
    // An admin's own social actions follow the rule.
    assert_blocked(&follow(&t, &boss, "bob").await, "admin follow");
    let _ = a_id;
}

#[tokio::test]
async fn refusal_comes_after_404_and_429() {
    let t = setup_with(|c| c.rate_limit = true).await;
    let (a, _) = t.register("alice").await;
    let (b, _) = t.register("bob").await;
    let g = game(&t, &a, "Alice Game").await;
    block_ok(&t, &a, "bob").await;

    let r = create(&t, &b, "/api/games/nope/comments", json!({ "body": "x" })).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    let r = create(&t, &b, "/api/posts/nope/replies", json!({ "body": "x" })).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    assert_eq!(follow(&t, &b, "nobody").await.status, StatusCode::NOT_FOUND);
    let r = create(
        &t,
        &b,
        &format!("/api/games/{g}/comments"),
        json!({ "body": "x", "parentId": "nope" }),
    )
    .await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);

    // `Limit::Comment` (30 per 10 min) is charged first: 29 more 403s, then 429.
    for i in 0..29 {
        let r = create(
            &t,
            &b,
            &format!("/api/games/{g}/comments"),
            json!({ "body": "x" }),
        )
        .await;
        assert_blocked(&r, &format!("comment #{i}"));
    }
    let r = create(
        &t,
        &b,
        &format!("/api/games/{g}/comments"),
        json!({ "body": "x" }),
    )
    .await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{}", r.text());
}

#[tokio::test]
async fn follow_after_unblock_succeeds() {
    let t = setup().await;
    let (a, a_id) = t.register("alice").await;
    let (b, b_id) = t.register("bob").await;
    block_ok(&t, &b, "alice").await;
    assert_blocked(&follow(&t, &a, "bob").await, "blocked");
    unblock_ok(&t, &b, "alice").await;
    let r = follow(&t, &a, "bob").await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json()["following"], true);
    assert!(follows(&t, &a_id, &b_id).await);
}

// ---------------------------------------------------------------------------
// Follow race
// ---------------------------------------------------------------------------

#[tokio::test]
async fn guarded_follow_insert_never_lands_while_blocked() {
    let t = setup().await;
    let (_a, a_id) = t.register("alice").await;
    let (_b, b_id) = t.register("bob").await;
    exec(
        &t,
        &format!(
            "INSERT INTO user_blocks (blocker_id, blocked_id, created_at) \
             VALUES ('{b_id}', '{a_id}', '2026-01-01T00:00:00.000Z')"
        ),
    )
    .await;
    // The statement alone (as if the pre-check had passed just before the block).
    for (x, y) in [(&a_id, &b_id), (&b_id, &a_id)] {
        let n = sqlx::query(FOLLOW_INSERT_SQL)
            .bind(x)
            .bind(y)
            .bind("2026-01-01T00:00:00.000Z")
            .execute(&t.state.db)
            .await
            .unwrap()
            .rows_affected();
        assert_eq!(n, 0);
    }
    assert_eq!(count(&t, "SELECT COUNT(*) FROM follows", &[]).await, 0);
}

/// Follows racing blocks: after both finish, a block row and a follow row never coexist.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn follow_racing_a_block_never_survives_it() {
    let t = setup().await;
    let (a, a_id) = t.register("alice").await;
    let (b, b_id) = t.register("bob").await;
    for round in 0..25 {
        let (f, bl) = tokio::join!(follow(&t, &b, "alice"), block(&t, &a, "bob"));
        assert_eq!(bl.status, StatusCode::OK, "round {round}: {}", bl.text());
        assert!(
            f.status == StatusCode::OK || f.status == StatusCode::FORBIDDEN,
            "round {round}: {}",
            f.text()
        );
        assert!(!follows(&t, &b_id, &a_id).await, "round {round}");
        assert!(!follows(&t, &a_id, &b_id).await, "round {round}");
        unblock_ok(&t, &a, "bob").await;
    }
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

fn notification(recipient: &str, actor: &str, kind: Kind, gid: &str) -> NewNotification {
    NewNotification {
        recipient_id: recipient.to_string(),
        kind,
        group_key: format!("test:{}:{gid}", kind.as_str()),
        game_id: Some(gid.to_string()),
        comment_id: None,
        actor_id: actor.to_string(),
        event_comment_id: None,
        event_screenshot_id: None,
        dedupe: match kind {
            Kind::Pinned => Dedupe::Group,
            Kind::Heart | Kind::Follow | Kind::PostHeart => Dedupe::Actor,
            _ => Dedupe::None,
        },
        thread_id: None,
        collection_id: None,
        post_id: None,
        event_post_reply_id: None,
        now: chrono::Utc::now(),
    }
}

#[tokio::test]
async fn no_notification_of_any_kind_while_blocked() {
    let t = setup().await;
    let (a, a_id) = t.register("alice").await;
    let (_b, b_id) = t.register("bob").await;
    let g = game(&t, &a, "Alice Game").await;
    block_ok(&t, &a, "bob").await;
    for (recipient, actor) in [(&a_id, &b_id), (&b_id, &a_id)] {
        for kind in Kind::ALL {
            notif::notify_pool(&t.state.db, &notification(recipient, actor, kind, &g)).await;
        }
        assert!(
            events_by_kind(&t, recipient, actor).await.is_empty(),
            "{recipient} <- {actor}"
        );
    }
    unblock_ok(&t, &a, "bob").await;
    for (recipient, actor) in [(&a_id, &b_id), (&b_id, &a_id)] {
        for kind in Kind::ALL {
            notif::notify_pool(&t.state.db, &notification(recipient, actor, kind, &g)).await;
        }
        assert_eq!(
            events_by_kind(&t, recipient, actor).await.len(),
            Kind::ALL.len(),
            "{recipient} <- {actor}"
        );
    }
}

// ---------------------------------------------------------------------------
// Read filters
// ---------------------------------------------------------------------------

async fn replace(t: &TestApp, tok: &str, gid: &str) {
    let zip = valid_bundle();
    let r = t
        .multipart(
            Method::PUT,
            &format!("/api/games/{gid}/bundle"),
            Some(tok),
            &[Part::File("bundle", "g.zip", "application/zip", &zip)],
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
}

async fn favorite(t: &TestApp, tok: &str, gid: &str) {
    let r = empty(
        t,
        Method::PUT,
        &format!("/api/games/{gid}/favorite"),
        Some(tok),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
}

fn feed_actors(page: &Value) -> Vec<(String, String)> {
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| (s(&i["kind"]), s(&i["actor"]["username"])))
        .collect()
}

#[tokio::test]
async fn feed_drops_the_blocked_users_items() {
    let t = setup().await;
    let (a, _) = t.register("alice").await;
    let (b, _) = t.register("bob").await;
    let (c, _) = t.register("carol").await;
    let bg = game(&t, &b, "Bob Game").await;
    let ag = game(&t, &a, "Alice Game").await;
    favorite(&t, &a, &bg).await;
    favorite(&t, &b, &ag).await;
    replace(&t, &b, &bg).await;
    assert_eq!(follow(&t, &a, "bob").await.status, StatusCode::OK);
    assert_eq!(follow(&t, &a, "carol").await.status, StatusCode::OK);
    post_ok(&t, &b, json!({ "body": "bob's post" })).await;
    post_ok(&t, &c, json!({ "body": "carol's post" })).await;

    let before = feed_actors(&get_ok(&t, "/api/feed", Some(&a)).await);
    assert!(
        before.contains(&("gameUpdated".into(), "bob".into())),
        "{before:?}"
    );
    assert!(
        before.contains(&("postCreated".into(), "bob".into())),
        "{before:?}"
    );
    assert!(
        before.contains(&("postCreated".into(), "carol".into())),
        "{before:?}"
    );

    block_ok(&t, &a, "bob").await;
    let after = feed_actors(&get_ok(&t, "/api/feed", Some(&a)).await);
    assert!(after.iter().all(|(_, u)| u != "bob"), "{after:?}");
    assert!(
        after.contains(&("postCreated".into(), "carol".into())),
        "{after:?}"
    );
    // Branch (b) alone (Bob was unfollowed, so only the favorite could bring him back).
    let only_b = feed_actors(&get_ok(&t, "/api/feed?kinds=gameUpdated", Some(&a)).await);
    assert!(only_b.is_empty(), "{only_b:?}");

    // Bob's feed still shows Alice's update of a game he favorited.
    replace(&t, &a, &ag).await;
    let bob_feed = feed_actors(&get_ok(&t, "/api/feed", Some(&b)).await);
    assert!(
        bob_feed.contains(&("gameUpdated".into(), "alice".into())),
        "{bob_feed:?}"
    );
}

#[tokio::test]
async fn suggestions_skip_blocks_both_ways() {
    let t = setup().await;
    let (a, _) = t.register("alice").await;
    let (b, _) = t.register("bob").await;
    let (c, _) = t.register("carol").await;
    let ag = game(&t, &a, "Alice Game").await;
    let bg = game(&t, &b, "Bob Game").await;
    game(&t, &c, "Carol Game").await;
    favorite(&t, &a, &bg).await;
    favorite(&t, &b, &ag).await;
    let names = |v: &Value| -> Vec<String> {
        v.as_array()
            .unwrap()
            .iter()
            .map(|x| s(&x["user"]["username"]))
            .collect()
    };
    let sa = names(&get_ok(&t, "/api/feed/suggestions", Some(&a)).await);
    let sb = names(&get_ok(&t, "/api/feed/suggestions", Some(&b)).await);
    assert!(sa.contains(&"bob".into()), "{sa:?}");
    assert!(sb.contains(&"alice".into()), "{sb:?}");

    block_ok(&t, &a, "bob").await;
    let sa = names(&get_ok(&t, "/api/feed/suggestions", Some(&a)).await);
    let sb = names(&get_ok(&t, "/api/feed/suggestions", Some(&b)).await);
    assert_eq!(sa, ["carol"]);
    assert_eq!(sb, ["carol"]);
}

#[tokio::test]
async fn people_search_drops_blocked_users_for_the_blocker() {
    let t = setup().await;
    let (a, _) = t.register("alice").await;
    let (b, _) = t.register("zedbob").await;
    t.register("zedcarl").await;
    block_ok(&t, &a, "zedbob").await;

    let people = |v: &Value| ids_of(v, &["user", "username"]);
    let mine = get_ok(&t, "/api/search/people?q=zed", Some(&a)).await;
    assert_eq!(people(&mine), ["zedcarl"]);
    assert_eq!(mine["total"], 1);
    let counts = get_ok(&t, "/api/search?q=zed", Some(&a)).await;
    assert_eq!(counts["people"], 1);
    // The `total` from the count statement (page 2) agrees.
    let p2 = get_ok(&t, "/api/search/people?q=zed&page=2&perPage=1", Some(&a)).await;
    assert_eq!(p2["total"], 1);

    // Bob still finds Alice; anonymous sees everyone.
    let theirs = get_ok(&t, "/api/search/people?q=alice", Some(&b)).await;
    assert_eq!(people(&theirs), ["alice"]);
    let anon = get_ok(&t, "/api/search/people?q=zed", None).await;
    assert_eq!(anon["total"], 2);
    assert_eq!(get_ok(&t, "/api/search?q=zed", None).await["people"], 2);
}

#[tokio::test]
async fn creators_skip_blocked_creators() {
    let t = setup().await;
    let (v, _) = t.register("viewer").await;
    let mut names = Vec::new();
    for i in 0..10 {
        let name = format!("maker{i}");
        let (tok, _) = t.register(&name).await;
        game(&t, &tok, "G").await;
        names.push(name);
    }
    for n in ["maker2", "maker5", "maker9"] {
        block_ok(&t, &v, n).await;
    }
    let anon = get_ok(&t, "/api/creators?sort=new&perPage=100", None).await;
    assert_eq!(anon["total"], 10);
    let full: Vec<String> = ids_of(&anon, &["user", "username"]);
    let want: Vec<String> = full
        .iter()
        .filter(|n| !["maker2", "maker5", "maker9"].contains(&n.as_str()))
        .cloned()
        .collect();

    let mut seen = Vec::new();
    for page in 1..=3 {
        let p = get_ok(
            &t,
            &format!("/api/creators?sort=new&perPage=3&page={page}"),
            Some(&v),
        )
        .await;
        assert_eq!(p["total"], 7);
        seen.extend(ids_of(&p, &["user", "username"]));
    }
    assert_eq!(seen, want);
    let last = get_ok(&t, "/api/creators?sort=new&perPage=3&page=3", Some(&v)).await;
    assert_eq!(last["items"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn spotlight_is_empty_for_a_viewer_who_blocked_the_pick() {
    let t = setup().await;
    let (v, _) = t.register("viewer").await;
    let (m, _) = t.register("maker").await;
    game(&t, &m, "Only").await;
    let anon = get_ok(&t, "/api/creators/spotlight", None).await;
    assert_eq!(anon["creator"]["user"]["username"], "maker");
    block_ok(&t, &v, "maker").await;
    let mine = get_ok(&t, "/api/creators/spotlight", Some(&v)).await;
    assert_eq!(
        mine,
        json!({ "day": anon["day"], "creator": null, "games": [] })
    );
    let anon2 = get_ok(&t, "/api/creators/spotlight", None).await;
    assert_eq!(anon2["creator"]["user"]["username"], "maker");
}

// ---------------------------------------------------------------------------
// Privacy
// ---------------------------------------------------------------------------

#[tokio::test]
async fn profile_blocked_is_only_the_viewers_own_block() {
    let t = admin_app().await;
    let (a, _) = t.register("alice").await;
    let (b, _) = t.register("bob").await;
    let (boss, _) = t.register("boss").await;
    block_ok(&t, &a, "bob").await;
    block_ok(&t, &b, "boss").await;

    assert_eq!(
        get_ok(&t, "/api/users/bob", Some(&a)).await["blocked"],
        true
    );
    for (tok, user) in [
        (Some(b.as_str()), "alice"),
        (None, "bob"),
        (Some(b.as_str()), "bob"),
        (Some(a.as_str()), "alice"),
        (Some(boss.as_str()), "bob"),
        (Some(boss.as_str()), "alice"),
        (None, "boss"),
    ] {
        let p = get_ok(&t, &format!("/api/users/{user}"), tok).await;
        assert_eq!(p["blocked"], false, "{user} as {tok:?}");
    }
    // Being blocked never shows up: Bob's own lists have only his block of the admin, and the
    // admin has no list of who blocked whom.
    let bob_ids = get_ok(&t, "/api/users/me/blocks/ids", Some(&b)).await;
    assert_eq!(bob_ids["ids"].as_array().unwrap().len(), 1);
    let boss_ids = get_ok(&t, "/api/users/me/blocks/ids", Some(&boss)).await;
    assert_eq!(boss_ids, json!({ "ids": [] }));
    let boss_list = get_ok(&t, "/api/users/me/blocks", Some(&boss)).await;
    assert_eq!(boss_list["total"], 0);
    let reports = get_ok(&t, "/api/admin/reports", Some(&boss)).await;
    assert!(!reports.to_string().to_lowercase().contains("block"));
    for uri in ["/api/users/alice/block", "/api/users/bob/blocks"] {
        let r = t.get(uri, Some(&boss)).await;
        assert!(
            r.status == StatusCode::METHOD_NOT_ALLOWED || r.status == StatusCode::NOT_FOUND,
            "{uri}: {}",
            r.status
        );
    }
}

// ---------------------------------------------------------------------------
// Query plans with statistics, and cost
// ---------------------------------------------------------------------------

async fn exec_db(db: &sqlx::SqlitePool, sql: &str) {
    let start = Instant::now();
    sqlx::query(sql).execute(db).await.unwrap();
    let took = start.elapsed();
    if took > Duration::from_secs(2) {
        let head: String = sql.chars().take(90).collect();
        eprintln!("slow statement ({took:?}): {head}");
    }
}

#[derive(Clone, Copy)]
struct Scale {
    users: u32,
    games: u32,
    /// Blocks beyond `u000000`'s 1,000 (`u000001`..`u001000`).
    blocks: u32,
    follows: u32,
    favorites: u32,
    notifications: u32,
    posts: u32,
}

/// Users `u%06d` (`user{i}`), games `g{i}` owned by `u(i % (users/4))` (every 7th unpublished),
/// a `gamePublished` and a `gameUpdated` event per game, favorites, follows, blocks,
/// notifications with 1–5 events each, and posts with `postCreated` events.
async fn populate(db: &sqlx::SqlitePool, sc: Scale) {
    let Scale {
        users,
        games,
        blocks,
        follows,
        favorites,
        notifications,
        posts,
    } = sc;
    let owners = users / 4;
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
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO games (id, owner_id, title, description, entry, width, height, \
               created_at, updated_at, first_published_at, published, plays, actions_json, \
               controls_hint) \
             SELECT 'g' || i, printf('u%06d', i % {owners}), printf('Game %d', i), '', \
                    'main.js', 800, 600, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    CASE WHEN i % 7 = 3 THEN 0 ELSE 1 END, i % 97, '[]', '' FROM n",
            games - 1
        ),
    )
    .await;
    exec_db(
        db,
        "INSERT INTO activity_events (actor_id, kind, game_id, version, day, created_at) \
         SELECT owner_id, k.kind, id, k.v, substr(created_at, 1, 10), created_at \
         FROM games CROSS JOIN (SELECT 'gamePublished' AS kind, 1 AS v \
                                UNION ALL SELECT 'gameUpdated', 2) k \
         ORDER BY created_at, id",
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT OR IGNORE INTO favorites (user_id, game_id, created_at) \
             SELECT printf('u%06d', i % {users}), 'g' || ((i * 31 + 7) % {games}), \
                    '2026-01-01T00:00:00.000Z' FROM n",
            favorites - 1
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) \
             SELECT printf('u%06d', i % {users}), printf('u%06d', (i * 13 + 5 + i / {users}) % {users}), \
                    '2026-01-01T00:00:00.000Z' \
             FROM n WHERE (i * 13 + 5 + i / {users}) % {users} <> i % {users}",
            follows - 1
        ),
    )
    .await;
    // `u000000` blocked 1,000 users; the rest spread over everyone.
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000) \
         INSERT INTO user_blocks (blocker_id, blocked_id, created_at) \
         SELECT 'u000000', printf('u%06d', i), \
                strftime('%Y-%m-%dT%H:%M:%fZ', '2026-02-01', '+' || i || ' seconds') FROM n",
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT OR IGNORE INTO user_blocks (blocker_id, blocked_id, created_at) \
             SELECT printf('u%06d', 1 + i % ({users} - 1)), \
                    printf('u%06d', (i * 7919 + 17) % {users}), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-02-01', '+' || i || ' seconds') \
             FROM n WHERE 1 + i % ({users} - 1) <> (i * 7919 + 17) % {users}",
            blocks - 1
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO notifications (recipient_id, kind, group_key, created_at, updated_at, \
               read_at) \
             SELECT printf('u%06d', i % 50), 'comment', 'grp:' || i, \
                    '2026-03-01T00:00:00.000Z', \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-03-01', '+' || i || ' seconds'), \
                    CASE WHEN i % 2 = 0 THEN '2026-03-02T00:00:00.000Z' END FROM n",
            notifications - 1
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 4) \
             INSERT OR IGNORE INTO notification_events (notification_id, actor_id, created_at) \
             SELECT n.id, printf('u%06d', 100 + (n.id * 3 + k.j * 11) % ({users} - 100)), \
                    n.updated_at \
             FROM notifications n JOIN k ON k.j <= n.id % 5"
        ),
    )
    .await;
    if posts > 0 {
        exec_db(
            db,
            &format!(
                "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
                 INSERT INTO posts (id, author_id, body, created_at) \
                 SELECT 'p' || i, printf('u%06d', i % {users}), 'hello ' || i, \
                        strftime('%Y-%m-%dT%H:%M:%fZ', '2026-04-01', '+' || i || ' seconds') \
                 FROM n",
                posts - 1
            ),
        )
        .await;
        exec_db(
            db,
            "INSERT INTO activity_events (actor_id, kind, post_id, day, created_at) \
             SELECT author_id, 'postCreated', id, substr(created_at, 1, 10), created_at \
             FROM posts ORDER BY created_at",
        )
        .await;
    }
    analyze_full(db).await;
}

/// No `SCAN` of `user_blocks`, `follows`, `notifications` or `notification_events`, under their
/// names or the given aliases.
fn no_scan(plan: &[String], aliases: &[&str], label: &str) {
    let tables = [
        "user_blocks",
        "follows",
        "notifications",
        "notification_events",
    ];
    for d in plan {
        if let Some(rest) = d.strip_prefix("SCAN ") {
            let name = rest.split_whitespace().next().unwrap_or("");
            assert!(
                !tables.contains(&name) && !aliases.contains(&name),
                "{label}: {d}: {plan:?}"
            );
        }
    }
}

fn temp_free(plan: &[String], label: &str) {
    assert!(
        !has(plan, |d| d.contains("TEMP B-TREE")),
        "{label}: {plan:?}"
    );
}

#[track_caller]
fn contains(plan: &[String], want: &str, label: &str) {
    assert!(
        has(plan, |d| d.contains(want)),
        "{label}: want {want}: {plan:?}"
    );
}

const PK_PAIR: &str = "sqlite_autoindex_user_blocks_1 (blocker_id=? AND blocked_id=?)";
const PK_BLOCKER: &str = "sqlite_autoindex_user_blocks_1 (blocker_id=?)";

/// With `ANALYZE` (STAT4 when compiled in) statistics present, every F042 statement and every
/// changed read reaches `user_blocks` through its named index and scans none of the social
/// tables, on a connection opened after `ANALYZE` and on one opened (and used) before it.
#[tokio::test]
async fn f042_query_plans_with_statistics() {
    use webgame_server::routes::feed::{
        FEED_SQL, suggestions_favored_sql, suggestions_popular_sql,
    };
    use webgame_server::routes::search::{people_capped_sql, people_page_sql, people_total_sql};

    let t = setup().await;
    let db = &t.state.db;
    let mut stale = stats_conn(&t).await;
    let _: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_blocks")
        .fetch_one(&mut stale)
        .await
        .unwrap();
    populate(
        db,
        Scale {
            users: 5000,
            games: 3000,
            blocks: 19000,
            follows: 30000,
            favorites: 10000,
            notifications: 2000,
            posts: 0,
        },
    )
    .await;
    let n_blocks = count(&t, "SELECT COUNT(*) FROM user_blocks", &[]).await;
    assert!(n_blocks >= 19_000, "{n_blocks}");
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM user_blocks WHERE blocker_id = 'u000000'",
            &[]
        )
        .await,
        1000
    );
    assert!(count(&t, "SELECT COUNT(*) FROM follows", &[]).await >= 29_000);
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM notifications", &[]).await,
        2000
    );
    let mut fresh = stats_conn(&t).await;
    let stat1: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_stat1")
        .fetch_one(&mut fresh)
        .await
        .unwrap();
    assert!(stat1 > 0, "statistics present");

    let now = "2026-06-01T00:00:00.000Z";
    let kinds = r#"["gamePublished","gameUpdated","personalBest","achievementUnlocked","collectionUpdated","screenshotPosted","postCreated"]"#;
    // F052: `?5`, the kinds branch (a) can return.
    let game_kinds = r#"["gamePublished","gameUpdated","personalBest","achievementUnlocked","screenshotPosted"]"#;
    for (when, conn) in [("after", &mut fresh), ("before", &mut stale)] {
        for (a, b) in [
            ("u000000", "u000500"),
            ("u000007", "u004999"),
            ("u000000", "nobody"),
        ] {
            let pair = [B::S(a), B::S(b)];
            let label = format!("{a}/{b}, opened {when}");
            let plan = plan_of(conn, BLOCKED_EITHER_SQL, &pair).await;
            assert_eq!(
                plan.iter().filter(|d| d.contains(PK_PAIR)).count(),
                2,
                "either {label}: {plan:?}"
            );
            no_scan(&plan, &[], &label);
            let plan = plan_of(conn, BLOCKED_ONE_SQL, &pair).await;
            contains(&plan, PK_PAIR, &format!("one {label}"));
            no_scan(&plan, &[], &label);
            let plan = plan_of(conn, FOLLOW_INSERT_SQL, &[B::S(a), B::S(b), B::S(now)]).await;
            assert_eq!(
                plan.iter().filter(|d| d.contains(PK_PAIR)).count(),
                2,
                "follow insert {label}: {plan:?}"
            );
            no_scan(&plan, &[], &label);
            let plan = plan_of(conn, UNFOLLOW_PAIR_SQL, &pair).await;
            contains(
                &plan,
                "sqlite_autoindex_follows_1 (follower_id=? AND followee_id=?)",
                &format!("unfollow {label}"),
            );
            no_scan(&plan, &[], &label);
            let plan = plan_of(conn, UNBLOCK_SQL, &pair).await;
            contains(&plan, PK_PAIR, &format!("unblock {label}"));
            no_scan(&plan, &[], &label);
            let plan = plan_of(conn, PURGE_EVENTS_SQL, &pair).await;
            contains(
                &plan,
                "SEARCH n USING COVERING INDEX idx_notifications_recipient_updated (recipient_id=?)",
                &format!("purge {label}"),
            );
            contains(
                &plan,
                "idx_notification_events_dedupe (notification_id=? AND actor_id=?)",
                &format!("purge {label}"),
            );
            no_scan(&plan, &["n", "e"], &label);
        }
        for blocker in ["u000000", "u000007", "nobody"] {
            let label = format!("{blocker}, opened {when}");
            let plan = plan_of(conn, BLOCK_COUNT_SQL, &[B::S(blocker)]).await;
            contains(&plan, PK_BLOCKER, &format!("count {label}"));
            no_scan(&plan, &[], &label);
            let plan = plan_of(
                conn,
                BLOCK_INSERT_SQL,
                &[B::S(blocker), B::S("u004321"), B::S(now), B::I(BLOCKS_MAX)],
            )
            .await;
            contains(&plan, PK_BLOCKER, &format!("insert {label}"));
            no_scan(&plan, &[], &label);
            for offset in [0, 900] {
                let plan = plan_of(
                    conn,
                    BLOCKS_PAGE_SQL,
                    &[B::S(blocker), B::I(100), B::I(offset)],
                )
                .await;
                let label = format!("page {label} +{offset}");
                contains(
                    &plan,
                    "SEARCH b USING COVERING INDEX idx_user_blocks_blocker_created (blocker_id=?)",
                    &label,
                );
                contains(
                    &plan,
                    "SEARCH u USING INDEX sqlite_autoindex_users_1 (id=?)",
                    &label,
                );
                temp_free(&plan, &label);
                no_scan(&plan, &["b", "u"], &label);
            }
            let plan = plan_of(conn, BLOCKED_IDS_SQL, &[B::S(blocker)]).await;
            contains(
                &plan,
                "idx_user_blocks_blocker_created (blocker_id=?)",
                &format!("ids {label}"),
            );
            temp_free(&plan, &label);
            no_scan(&plan, &[], &label);
        }
        // The feed, every kind, with and without a cursor: the review-2 shape plus the block
        // probe in branch (b).
        for viewer in ["u000000", "u000007"] {
            for cursor in [B::Null, B::I(1000)] {
                let label = format!("feed {viewer} {cursor:?}, opened {when}");
                let plan = plan_of(
                    conn,
                    FEED_SQL,
                    &[
                        B::S(viewer),
                        cursor,
                        B::I(51),
                        B::S(kinds),
                        B::S(game_kinds),
                    ],
                )
                .await;
                for line in &plan {
                    let l = line.to_ascii_lowercase();
                    assert!(
                        !(l.starts_with("scan e") || l.contains("scan activity_events")),
                        "{label}: {plan:?}"
                    );
                    assert!(
                        !(l.starts_with("scan g") || l.contains("scan games")),
                        "{label}: {plan:?}"
                    );
                    assert!(!l.contains("posts"), "{label}: {plan:?}");
                }
                // Feed cost round: the followed-users branch.
                contains(
                    &plan,
                    "USING INDEX idx_activity_actor_feed (actor_id=? AND id<?)",
                    &label,
                );
                contains(
                    &plan,
                    "USING INDEX idx_activity_game_kind (game_id=? AND kind=? AND id<?)",
                    &label,
                );
                contains(&plan, "idx_favorites_user_game", &label);
                contains(
                    &plan,
                    &format!("SEARCH bl USING COVERING INDEX {PK_PAIR}"),
                    &label,
                );
                no_scan(&plan, &["bl", "f"], &label);
            }
        }
        // Suggestions: both directions through the two indexes.
        for viewer in ["u000000", "u000007"] {
            let label = format!("suggestions {viewer}, opened {when}");
            let fav = plan_of(conn, &suggestions_favored_sql(), &[B::S(viewer), B::I(6)]).await;
            let pop = plan_of(
                conn,
                &suggestions_popular_sql(),
                &[B::S(viewer), B::S("[]"), B::I(6)],
            )
            .await;
            for plan in [&fav, &pop] {
                contains(plan, PK_BLOCKER, &label);
                contains(plan, "idx_user_blocks_blocked (blocked_id=?)", &label);
                no_scan(plan, &[], &label);
            }
        }
        // People search: the expected `users` scan, a primary-key probe per match.
        for viewer in [B::S("u000000"), B::Null] {
            let label = format!("people {viewer:?}, opened {when}");
            let like = [B::S("user1"), B::S("user1%"), B::S("%user1%")];
            let page = plan_of(
                conn,
                &people_page_sql(),
                &[like[0], like[1], like[2], B::I(24), B::I(0), viewer],
            )
            .await;
            let total = plan_of(
                conn,
                &people_total_sql(),
                &[like[0], like[1], like[2], viewer],
            )
            .await;
            let capped = plan_of(
                conn,
                &people_capped_sql(),
                &[like[0], like[1], like[2], viewer],
            )
            .await;
            for plan in [&page, &total, &capped] {
                assert!(has(plan, |d| d.starts_with("SCAN u")), "{label}: {plan:?}");
                contains(
                    plan,
                    &format!("SEARCH bl USING COVERING INDEX {PK_PAIR}"),
                    &label,
                );
                no_scan(plan, &["bl"], &label);
            }
        }
    }

    // The block transaction's purge agrees with a plain reading.
    let target: (String, String) = sqlx::query_as(
        "SELECT n.recipient_id, e.actor_id FROM notifications n \
         JOIN notification_events e ON e.notification_id = n.id LIMIT 1",
    )
    .fetch_one(db)
    .await
    .unwrap();
    let before = count(
        &t,
        "SELECT COUNT(*) FROM notification_events e JOIN notifications n ON n.id = e.notification_id \
         WHERE n.recipient_id = ? AND e.actor_id = ?",
        &[&target.0, &target.1],
    )
    .await;
    assert!(before > 0);
    let total_before = count(&t, "SELECT COUNT(*) FROM notification_events", &[]).await;
    let gone = sqlx::query(PURGE_EVENTS_SQL)
        .bind(&target.0)
        .bind(&target.1)
        .execute(db)
        .await
        .unwrap()
        .rows_affected() as i64;
    assert_eq!(gone, before);
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM notification_events", &[]).await,
        total_before - before
    );
}

/// Mean end-to-end time of `runs` requests; each must answer `expect`.
#[allow(clippy::too_many_arguments)]
async fn time_req(
    router: &axum::Router,
    state: &webgame_server::AppState,
    method: Method,
    uris: &[String],
    tok: &str,
    body: Option<Value>,
    expect: StatusCode,
) -> (Duration, Value) {
    use http_body_util::BodyExt;
    use tower::ServiceExt;
    let mut total = Duration::ZERO;
    let mut last = Value::Null;
    for uri in uris {
        let mut req = axum::http::Request::builder()
            .method(method.clone())
            .uri(uri.as_str())
            .header("authorization", format!("Bearer {tok}"));
        let payload = match &body {
            Some(b) => {
                req = req.header("content-type", "application/json");
                axum::body::Body::from(serde_json::to_vec(b).unwrap())
            }
            None => axum::body::Body::empty(),
        };
        let start = Instant::now();
        let res = router
            .clone()
            .oneshot(req.body(payload).unwrap())
            .await
            .unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        total += start.elapsed();
        state.fan_out.idle().await;
        assert_eq!(status, expect, "{uri}: {}", String::from_utf8_lossy(&bytes));
        last = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    }
    (total / uris.len() as u32, last)
}

fn repeat(uri: &str, runs: u32) -> Vec<String> {
    (0..runs).map(|_| uri.to_string()).collect()
}

/// F042 cost at the F036 scale (20,000 users, 300,000 posts) plus about 100,000 blocks, a viewer
/// with 1,000 blocks (300 of them creators) who follows 500 users and favorited 200 games, and a
/// recipient with 200 notifications of 5 events each. Each request must average under 1 s. Run
/// on demand: `cargo test --release --test f042 -- --ignored --nocapture f042_cost`.
#[tokio::test]
#[ignore]
async fn f042_cost() {
    let budget = Duration::from_secs(1);
    let t = setup().await;
    let (viewer, viewer_id) = t.register("viewer").await;
    let (plain, plain_id) = t.register("plain").await;
    let (inbox, inbox_id) = t.register("inbox").await;
    let start = Instant::now();
    let db = &t.state.db;
    populate(
        db,
        Scale {
            users: 20000,
            games: 20000,
            blocks: 99000,
            follows: 60000,
            favorites: 40000,
            notifications: 2000,
            posts: 300000,
        },
    )
    .await;
    // Games are owned by u000000..u004999 (all creators). The viewer blocks 300 of them and
    // 700 other users; the plain viewer has the same follows and favorites and no blocks.
    for (who, blocks) in [(&viewer_id, true), (&plain_id, false)] {
        if blocks {
            exec_db(
                db,
                &format!(
                    "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 999) \
                     INSERT INTO user_blocks (blocker_id, blocked_id, created_at) \
                     SELECT '{who}', CASE WHEN i < 300 THEN printf('u%06d', i) \
                                          ELSE printf('u%06d', 10000 + i) END, \
                            strftime('%Y-%m-%dT%H:%M:%fZ', '2026-05-01', '+' || i || ' seconds') \
                     FROM n"
                ),
            )
            .await;
        }
        exec_db(
            db,
            &format!(
                "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 499) \
                 INSERT INTO follows (follower_id, followee_id, created_at) \
                 SELECT '{who}', printf('u%06d', 300 + i), '2026-01-01T00:00:00.000Z' FROM n"
            ),
        )
        .await;
        exec_db(
            db,
            &format!(
                "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 199) \
                 INSERT INTO favorites (user_id, game_id, created_at) \
                 SELECT '{who}', 'g' || (i * 25), '2026-01-01T00:00:00.000Z' FROM n"
            ),
        )
        .await;
    }
    // The inbox: 200 notifications of 5 events, by 20 actors (`u015000`..), 50 each.
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 199) \
             INSERT INTO notifications (recipient_id, kind, group_key, created_at, updated_at) \
             SELECT '{inbox_id}', 'comment', 'inbox:' || i, '2026-03-01T00:00:00.000Z', \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-03-01', '+' || i || ' seconds') FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 4) \
             INSERT INTO notification_events (notification_id, actor_id, created_at) \
             SELECT n.id, printf('u%06d', 15000 + (CAST(substr(n.group_key, 7) AS INTEGER) + k.j) % 20), \
                    n.updated_at \
             FROM notifications n JOIN k WHERE n.recipient_id = '{inbox_id}'"
        ),
    )
    .await;
    analyze_full(db).await;
    println!("populate + ANALYZE: {:?}", start.elapsed());
    println!(
        "users {}, posts {}, games {}, blocks {}, follows {}, inbox events {}",
        count(&t, "SELECT COUNT(*) FROM users", &[]).await,
        count(&t, "SELECT COUNT(*) FROM posts", &[]).await,
        count(&t, "SELECT COUNT(*) FROM games", &[]).await,
        count(&t, "SELECT COUNT(*) FROM user_blocks", &[]).await,
        count(&t, "SELECT COUNT(*) FROM follows", &[]).await,
        count(
            &t,
            "SELECT COUNT(*) FROM notification_events e JOIN notifications n \
             ON n.id = e.notification_id WHERE n.recipient_id = ?",
            &[&inbox_id]
        )
        .await,
    );

    let mut config = (*t.state.config).clone();
    config.creators_ttl = Duration::from_secs(300);
    let state = webgame_server::AppState::new(config).await.unwrap();
    let router = webgame_server::app(state.clone());
    let runs = 20;
    let get = |uri: &str, tok: &str| {
        let uris = repeat(uri, runs);
        let tok = tok.to_string();
        let router = router.clone();
        let state = state.clone();
        async move {
            time_req(
                &router,
                &state,
                Method::GET,
                &uris,
                &tok,
                None,
                StatusCode::OK,
            )
            .await
        }
    };

    let mut results: Vec<(String, Duration)> = Vec::new();
    for (who, tok) in [("blocks", &viewer), ("no blocks", &plain)] {
        let (feed, v) = get("/api/feed?limit=50", tok).await;
        assert_eq!(v["items"].as_array().unwrap().len(), 50);
        let (people, v) = get("/api/search/people?q=user1", tok).await;
        assert!(v["total"].as_i64().unwrap() > 1000);
        let (counts, _) = get("/api/search?q=user1", tok).await;
        println!(
            "[{who}] feed page (50): {feed:?}; people page: {people:?}; search counts: {counts:?}"
        );
        results.push((format!("feed {who}"), feed));
        results.push((format!("people {who}"), people));
        results.push((format!("counts {who}"), counts));
    }
    let (first, v) = get("/api/creators", &viewer).await;
    let total = v["total"].as_i64().unwrap();
    assert_eq!(total, 5000 - 300);
    let last_page = (total + 23) / 24;
    let (last, v) = get(&format!("/api/creators?page={last_page}"), &viewer).await;
    assert_eq!(
        v["items"].as_array().unwrap().len() as i64,
        total - (last_page - 1) * 24
    );
    let (spot, _) = get("/api/creators/spotlight", &viewer).await;
    let (bpage, v) = get("/api/users/me/blocks?perPage=100", &viewer).await;
    assert_eq!(v["items"].as_array().unwrap().len(), 100);
    assert_eq!(v["total"], 1000);
    let (ids, v) = get("/api/users/me/blocks/ids", &viewer).await;
    assert_eq!(v["ids"].as_array().unwrap().len(), 1000);
    println!(
        "creators page 1: {first:?}; creators page {last_page}: {last:?}; spotlight: {spot:?}; \
         blocks page (100): {bpage:?}; ids (1000): {ids:?}"
    );

    // One block with its purge (each actor has events in 50 of the 200 notifications).
    let uris: Vec<String> = (0..20)
        .map(|i| format!("/api/users/user{}/block", 15000 + i))
        .collect();
    let (blk, _) = time_req(
        &router,
        &state,
        Method::PUT,
        &uris,
        &inbox,
        None,
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM notifications WHERE recipient_id = ?",
            &[&inbox_id]
        )
        .await,
        0
    );
    // One comment post (with its block check) on a creator the viewer didn't block.
    let (comment, _) = time_req(
        &router,
        &state,
        Method::POST,
        &repeat("/api/games/g301/comments", runs),
        &viewer,
        Some(json!({ "body": "nice" })),
        StatusCode::CREATED,
    )
    .await;
    println!("block with purge: {blk:?}; comment post: {comment:?}");

    results.extend([
        ("creators first".to_string(), first),
        ("creators last".to_string(), last),
        ("spotlight".to_string(), spot),
        ("blocks page".to_string(), bpage),
        ("blocks ids".to_string(), ids),
        ("block".to_string(), blk),
        ("comment".to_string(), comment),
    ]);
    for (label, d) in results {
        assert!(d < budget, "{label}: {d:?}");
    }
}
