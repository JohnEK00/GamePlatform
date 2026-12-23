//! F040 + F042b: post mutes, hearts on post replies, blocked curators' collections and follow
//! list `isFollowing` (docs/API.md § F040 additions, docs/ARCHITECTURE.md § F040 additions, spec
//! `docs/features/F040-post-mutes-reply-hearts-and-blocks-2.md`).

mod common;
/// `f040_cost` (`#[ignore]`).
#[path = "f040/cost.rs"]
mod cost;

use std::collections::HashSet;
use std::time::{Duration, Instant};

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{Value, json};
use webgame_server::collections_snapshot::ExploreSnapshot;
use webgame_server::notifications::{
    self as notif, Kind, MUTE_CAP_MESSAGE, MUTE_POST_MARK_READ_SQL, POST_MUTE_COUNT_SQL,
    POST_MUTED_SQL, POST_MUTES_LIST_SQL, insert_sql, post_mute_insert_sql, restore_sql,
};
use webgame_server::routes::collections::{explore_ids_sql, explore_rows_sql};
use webgame_server::routes::creators::IS_FOLLOWING_SQL;
use webgame_server::routes::post_replies::{
    MY_REPLY_HEARTS_SQL, REPLY_HEART_INSERT_SQL, REPLY_HEARTS_SQL, REPLY_META_SQL,
    post_replies_page_sql,
};
use webgame_server::routes::search::{
    collections_capped_sql, collections_page_sql, collections_total_sql, like_contains,
    like_escape, like_prefix,
};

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

async fn get_ok(t: &TestApp, uri: &str, tok: Option<&str>) -> Value {
    let r = t.get(uri, tok).await;
    assert_eq!(r.status, StatusCode::OK, "{uri}: {}", r.text());
    r.json()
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

async fn created(t: &TestApp, tok: &str, uri: &str, body: Value) -> Value {
    let r = t.json(Method::POST, uri, Some(tok), body).await;
    assert_eq!(r.status, StatusCode::CREATED, "{uri}: {}", r.text());
    r.json()
}

/// A post by `tok`; returns its id.
async fn post(t: &TestApp, tok: &str, body: &str) -> String {
    s(&created(t, tok, "/api/posts", json!({ "body": body })).await["id"])
}

/// A reply on `pid`; returns the `PostReply`.
async fn reply(t: &TestApp, tok: &str, pid: &str, body: &str, reply_to: Option<&str>) -> Value {
    created(
        t,
        tok,
        &format!("/api/posts/{pid}/replies"),
        json!({ "body": body, "replyToId": reply_to }),
    )
    .await
}

async fn game(t: &TestApp, tok: &str, title: &str) -> String {
    s(&t.create_game(tok, title, "", true).await["id"])
}

fn heart_uri(rid: &str) -> String {
    format!("/api/post-replies/{rid}/heart")
}

fn mute_uri(pid: &str) -> String {
    format!("/api/notifications/mutes/posts/{pid}")
}

async fn heart(t: &TestApp, tok: Option<&str>, rid: &str, on: bool) -> Resp {
    let m = if on { Method::PUT } else { Method::DELETE };
    empty(t, m, &heart_uri(rid), tok).await
}

#[track_caller]
fn assert_heart(r: &Resp, hearted: bool, hearts: i64) {
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(r.json(), json!({ "hearted": hearted, "hearts": hearts }));
}

#[track_caller]
fn assert_error(r: &Resp, status: StatusCode, code: &str, message: &str) {
    assert_eq!(r.status, status, "{}", r.text());
    assert_eq!(r.error_code(), code, "{}", r.text());
    assert_eq!(r.json()["error"]["message"], message);
}

async fn mute(t: &TestApp, tok: &str, pid: &str) -> Value {
    let r = empty(t, Method::PUT, &mute_uri(pid), Some(tok)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    r.json()
}

async fn unmute(t: &TestApp, tok: &str, pid: &str) -> Value {
    let r = empty(t, Method::DELETE, &mute_uri(pid), Some(tok)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    r.json()
}

/// Every listed notification of the recipient, newest first.
async fn notifs(t: &TestApp, tok: &str) -> Vec<Value> {
    get_ok(t, "/api/notifications?limit=50", Some(tok)).await["items"]
        .as_array()
        .unwrap()
        .clone()
}

async fn notifs_of(t: &TestApp, tok: &str, kind: &str) -> Vec<Value> {
    notifs(t, tok)
        .await
        .into_iter()
        .filter(|n| n["kind"] == kind)
        .collect()
}

async fn unread(t: &TestApp, tok: &str) -> i64 {
    get_ok(t, "/api/notifications/unread-count", Some(tok)).await["unread"]
        .as_i64()
        .unwrap()
}

async fn mark_all_read(t: &TestApp, tok: &str) {
    let r = t
        .json(
            Method::POST,
            "/api/notifications/read",
            Some(tok),
            json!({ "upTo": "2999-01-01T00:00:00.000Z" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
}

async fn put_settings(t: &TestApp, tok: &str, body: Value) {
    let r = t
        .json(Method::PUT, "/api/notifications/settings", Some(tok), body)
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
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

async fn follow(t: &TestApp, tok: &str, username: &str) {
    ok_empty(
        t,
        Method::PUT,
        &format!("/api/users/{username}/follow"),
        tok,
    )
    .await;
}

async fn block(t: &TestApp, tok: &str, username: &str) {
    ok_empty(t, Method::PUT, &format!("/api/users/{username}/block"), tok).await;
}

async fn unblock(t: &TestApp, tok: &str, username: &str) {
    ok_empty(
        t,
        Method::DELETE,
        &format!("/api/users/{username}/block"),
        tok,
    )
    .await;
}

fn ids(v: &Value) -> Vec<String> {
    v["items"]
        .as_array()
        .unwrap_or_else(|| panic!("no items: {v}"))
        .iter()
        .map(|i| s(&i["id"]))
        .collect()
}

/// Stored `postReplyHeart` notifications of `recipient` (read or unread, listed or not).
async fn stored(t: &TestApp, recipient: &str, kind: &str) -> i64 {
    count(
        t,
        "SELECT COUNT(*) FROM notifications WHERE recipient_id = ? AND kind = ?",
        &[recipient, kind],
    )
    .await
}

// ---------------------------------------------------------------------------
// Reply hearts
// ---------------------------------------------------------------------------

#[tokio::test]
async fn reply_hearts_toggle_count_and_rules() {
    let t = setup().await;
    let (kai, _) = t.register("kai").await;
    let (sam, sam_id) = t.register("sam").await;
    let (mia, mia_id) = t.register("mia").await;
    let (leo, leo_id) = t.register("leo").await;
    let pid = post(&t, &kai, "a post").await;
    let created_reply = reply(&t, &sam, &pid, "a reply", None).await;
    // The create response: no hearts yet.
    assert_eq!(created_reply["hearts"], 0);
    assert_eq!(created_reply["myHeart"], false);
    let rid = s(&created_reply["id"]);

    assert_heart(&heart(&t, Some(&mia), &rid, true).await, true, 1);
    // Idempotent: still 1, and no second event.
    assert_heart(&heart(&t, Some(&mia), &rid, true).await, true, 1);
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM notification_events e JOIN notifications n \
             ON n.id = e.notification_id WHERE n.recipient_id = ? AND n.kind = 'postReplyHeart'",
            &[&sam_id],
        )
        .await,
        1
    );
    assert_heart(&heart(&t, Some(&mia), &rid, false).await, false, 0);
    assert_heart(&heart(&t, Some(&mia), &rid, false).await, false, 0);

    // 404, 422, 401.
    for on in [true, false] {
        assert_error(
            &heart(&t, Some(&mia), "nope", on).await,
            StatusCode::NOT_FOUND,
            "not_found",
            "Reply not found",
        );
        assert_eq!(
            heart(&t, None, &rid, on).await.status,
            StatusCode::UNAUTHORIZED
        );
    }
    assert_error(
        &heart(&t, Some(&sam), &rid, true).await,
        StatusCode::UNPROCESSABLE_ENTITY,
        "validation",
        "You can't heart your own reply",
    );
    // Removing a heart you never gave is fine, also on your own reply.
    assert_heart(&heart(&t, Some(&sam), &rid, false).await, false, 0);

    // A locked post: hearting a reply still works.
    ok_empty(&t, Method::PUT, &format!("/api/posts/{pid}/lock"), &kai).await;
    assert_heart(&heart(&t, Some(&mia), &rid, true).await, true, 1);
    assert_heart(&heart(&t, Some(&leo), &rid, true).await, true, 2);
    // The post's author can heart too.
    assert_heart(&heart(&t, Some(&kai), &rid, true).await, true, 3);

    // The thread: `hearts` and `myHeart` per viewer.
    let uri = format!("/api/posts/{pid}/replies");
    let mine = get_ok(&t, &uri, Some(&mia)).await;
    assert_eq!(mine["items"][0]["hearts"], 3);
    assert_eq!(mine["items"][0]["myHeart"], true);
    let other = get_ok(&t, &uri, Some(&sam)).await;
    assert_eq!(other["items"][0]["myHeart"], false);
    let anon = get_ok(&t, &uri, None).await;
    assert_eq!(anon["items"][0]["hearts"], 3);
    assert_eq!(anon["items"][0]["myHeart"], false);

    // Deleting a hearting user lowers the count (trigger).
    exec(&t, "DELETE FROM users WHERE id = ?", &[&leo_id]).await;
    let anon = get_ok(&t, &uri, None).await;
    assert_eq!(anon["items"][0]["hearts"], 2);
    // And the reply's own heart rows go with it when the reply is deleted.
    ok_empty(
        &t,
        Method::DELETE,
        &format!("/api/post-replies/{rid}"),
        &sam,
    )
    .await;
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM post_reply_hearts", &[]).await,
        0
    );
    let _ = mia_id;
}

#[tokio::test]
async fn reply_hearts_share_the_heart_bucket() {
    let t = setup_with(|c| c.rate_limit = true).await;
    let (kai, _) = t.register("kai").await;
    let (sam, _) = t.register("sam").await;
    let (mia, _) = t.register("mia").await;
    let pid = post(&t, &kai, "a post").await;
    let rid = s(&reply(&t, &sam, &pid, "a reply", None).await["id"]);
    // 120 post heart toggles spend Mia's `Limit::Heart` bucket.
    for i in 0..120 {
        let m = if i % 2 == 0 {
            Method::PUT
        } else {
            Method::DELETE
        };
        let r = empty(&t, m, &format!("/api/posts/{pid}/heart"), Some(&mia)).await;
        assert_eq!(r.status, StatusCode::OK, "{i}: {}", r.text());
    }
    for on in [true, false] {
        let r = heart(&t, Some(&mia), &rid, on).await;
        assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{}", r.text());
        assert_eq!(r.error_code(), "rate_limited");
        assert!(!r.header("retry-after").is_empty());
    }
    // An unknown reply is a 404 before the bucket.
    assert_eq!(
        heart(&t, Some(&mia), "nope", true).await.status,
        StatusCode::NOT_FOUND
    );
    t.clock.advance(Duration::from_secs(600));
    assert_heart(&heart(&t, Some(&mia), &rid, true).await, true, 1);
}

#[tokio::test]
async fn reply_hearts_and_blocks() {
    let t = setup().await;
    let (kai, _) = t.register("kai").await;
    let (sam, _) = t.register("sam").await;
    let (mia, _) = t.register("mia").await;
    let pid = post(&t, &kai, "a post").await;
    let rid = s(&reply(&t, &sam, &pid, "a reply", None).await["id"]);
    let forbidden = "You can't interact with this user";

    // Mia blocked the reply's author.
    block(&t, &mia, "sam").await;
    assert_error(
        &heart(&t, Some(&mia), &rid, true).await,
        StatusCode::FORBIDDEN,
        "forbidden",
        forbidden,
    );
    // DELETE is never refused.
    assert_heart(&heart(&t, Some(&mia), &rid, false).await, false, 0);
    unblock(&t, &mia, "sam").await;
    // The reply's author blocked Mia.
    block(&t, &sam, "mia").await;
    assert_error(
        &heart(&t, Some(&mia), &rid, true).await,
        StatusCode::FORBIDDEN,
        "forbidden",
        forbidden,
    );
    unblock(&t, &sam, "mia").await;
    // A block with only the post's author doesn't matter.
    block(&t, &kai, "mia").await;
    assert_heart(&heart(&t, Some(&mia), &rid, true).await, true, 1);
    // Self-heart is 422 before the block check.
    block(&t, &sam, "kai").await;
    assert_eq!(
        heart(&t, Some(&sam), &rid, true).await.status,
        StatusCode::UNPROCESSABLE_ENTITY
    );
}

// ---------------------------------------------------------------------------
// `postReplyHeart` notifications
// ---------------------------------------------------------------------------

#[tokio::test]
async fn reply_heart_notifications() {
    let t = setup().await;
    let (leo, _) = t.register("leo").await;
    let (kai, kai_id) = t.register("kai").await;
    let (mia, _) = t.register("mia").await;
    let (sam, _) = t.register("sam").await;
    let pid = post(&t, &leo, "a post").await;
    let body: String = "é".repeat(150);
    let rid = s(&reply(&t, &kai, &pid, &body, None).await["id"]);
    // Leo got `postReply`; Kai has nothing yet.
    assert!(notifs(&t, &kai).await.is_empty());

    assert_heart(&heart(&t, Some(&mia), &rid, true).await, true, 1);
    assert_heart(&heart(&t, Some(&sam), &rid, true).await, true, 2);
    let list = notifs(&t, &kai).await;
    assert_eq!(list.len(), 1, "{list:?}");
    let n = &list[0];
    assert_eq!(n["kind"], "postReplyHeart");
    let actors: Vec<String> = n["actors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| s(&a["username"]))
        .collect();
    assert_eq!(actors, ["sam", "mia"]);
    assert_eq!(n["actorCount"], 2);
    assert_eq!(n["eventCount"], 2);
    assert_eq!(n["game"], Value::Null);
    assert_eq!(n["postId"], pid.as_str());
    assert_eq!(n["commentId"], Value::Null);
    assert_eq!(n["threadId"], Value::Null);
    assert_eq!(n["excerpt"], "é".repeat(140));
    assert_eq!(n["ownsThread"], false);
    assert_eq!(n["creatorHeart"], false);
    assert_eq!(n["mentionIn"], Value::Null);
    assert_eq!(n["collection"], Value::Null);
    assert_eq!(n["screenshot"], Value::Null);
    assert_eq!(n["read"], false);
    assert_eq!(n["path"], format!("/p/{pid}?reply={rid}"));
    // Leo (the post's author) gets nothing about hearts on Kai's reply.
    assert!(notifs_of(&t, &leo, "postReplyHeart").await.is_empty());

    // Un-heart retracts while unread; a re-heart restores without bumping `updatedAt`.
    let updated = n["updatedAt"].clone();
    assert_heart(&heart(&t, Some(&mia), &rid, false).await, false, 1);
    let n = notifs_of(&t, &kai, "postReplyHeart").await;
    assert_eq!(n[0]["actorCount"], 1);
    assert_heart(&heart(&t, Some(&mia), &rid, true).await, true, 2);
    let n = notifs_of(&t, &kai, "postReplyHeart").await;
    assert_eq!(n.len(), 1);
    assert_eq!(n[0]["actorCount"], 2);
    assert_eq!(n[0]["updatedAt"], updated);

    // Deleting the reply deletes the notification (read here).
    mark_all_read(&t, &kai).await;
    ok_empty(
        &t,
        Method::DELETE,
        &format!("/api/post-replies/{rid}"),
        &kai,
    )
    .await;
    assert_eq!(stored(&t, &kai_id, "postReplyHeart").await, 0);
    // ... and unread too.
    let rid2 = s(&reply(&t, &kai, &pid, "second", None).await["id"]);
    assert_heart(&heart(&t, Some(&mia), &rid2, true).await, true, 1);
    assert_eq!(stored(&t, &kai_id, "postReplyHeart").await, 1);
    ok_empty(
        &t,
        Method::DELETE,
        &format!("/api/post-replies/{rid2}"),
        &kai,
    )
    .await;
    assert_eq!(stored(&t, &kai_id, "postReplyHeart").await, 0);

    // Deleting the post deletes it too.
    let rid3 = s(&reply(&t, &kai, &pid, "third", None).await["id"]);
    assert_heart(&heart(&t, Some(&mia), &rid3, true).await, true, 1);
    assert_eq!(stored(&t, &kai_id, "postReplyHeart").await, 1);
    ok_empty(&t, Method::DELETE, &format!("/api/posts/{pid}"), &leo).await;
    assert_eq!(stored(&t, &kai_id, "postReplyHeart").await, 0);
}

#[tokio::test]
async fn reply_heart_setting_and_block_purge() {
    let t = setup().await;
    let (leo, _) = t.register("leo").await;
    let (kai, kai_id) = t.register("kai").await;
    let (mia, _) = t.register("mia").await;
    let (sam, _) = t.register("sam").await;
    let pid = post(&t, &leo, "a post").await;
    let r1 = s(&reply(&t, &kai, &pid, "one", None).await["id"]);
    let r2 = s(&reply(&t, &kai, &pid, "two", None).await["id"]);

    // `postHearts: false` suppresses it (and post hearts keep working the same way).
    put_settings(&t, &kai, json!({ "postHearts": false })).await;
    assert_heart(&heart(&t, Some(&mia), &r1, true).await, true, 1);
    assert_eq!(stored(&t, &kai_id, "postReplyHeart").await, 0);
    put_settings(&t, &kai, json!({ "postHearts": true })).await;
    // A re-toggle after the setting comes back on notifies (nothing was stored).
    assert_heart(&heart(&t, Some(&mia), &r1, false).await, false, 0);
    assert_heart(&heart(&t, Some(&mia), &r1, true).await, true, 1);
    assert_eq!(stored(&t, &kai_id, "postReplyHeart").await, 1);

    // A block purges the blocked user's events: r1 keeps Sam, r2 (Mia only) goes.
    assert_heart(&heart(&t, Some(&sam), &r1, true).await, true, 2);
    assert_heart(&heart(&t, Some(&mia), &r2, true).await, true, 1);
    assert_eq!(stored(&t, &kai_id, "postReplyHeart").await, 2);
    block(&t, &kai, "mia").await;
    let n = notifs_of(&t, &kai, "postReplyHeart").await;
    assert_eq!(n.len(), 1, "{n:?}");
    assert_eq!(n[0]["actorCount"], 1);
    assert_eq!(n[0]["actors"][0]["username"], "sam");
    assert_eq!(n[0]["path"], format!("/p/{pid}?reply={r1}"));
    assert_eq!(stored(&t, &kai_id, "postReplyHeart").await, 1);
}

// ---------------------------------------------------------------------------
// Post mutes
// ---------------------------------------------------------------------------

#[tokio::test]
async fn post_mute_marks_read_and_suppresses() {
    let t = setup().await;
    let (kai, _) = t.register("kai").await;
    let (mia, mia_id) = t.register("mia").await;
    let (sam, _) = t.register("sam").await;
    let (leo, _) = t.register("leo").await;
    let g = game(&t, &kai, "Kai Game").await;

    // P1 by Kai mentions Mia; Mia replies; Sam answers Mia (postReply); Leo mentions Mia in a
    // reply (mention, postReply); Sam hearts Mia's reply (postReplyHeart).
    let p1 = post(&t, &kai, "hello @mia").await;
    let mia_r1 = s(&reply(&t, &mia, &p1, "mine", None).await["id"]);
    reply(&t, &sam, &p1, "answer", Some(&mia_r1)).await;
    reply(&t, &leo, &p1, "ping @mia", None).await;
    assert_heart(&heart(&t, Some(&sam), &mia_r1, true).await, true, 1);
    // P2 by Mia: a heart, a reply and a reply heart.
    let p2 = post(&t, &mia, "my post").await;
    ok_empty(&t, Method::PUT, &format!("/api/posts/{p2}/heart"), &sam).await;
    reply(&t, &sam, &p2, "nice", None).await;
    let mia_r2 = s(&reply(&t, &mia, &p2, "thanks", None).await["id"]);
    assert_heart(&heart(&t, Some(&sam), &mia_r2, true).await, true, 1);
    // Outside both posts: a comment mention and a follow.
    let c = created(
        &t,
        &sam,
        &format!("/api/games/{g}/comments"),
        json!({ "body": "hey @mia" }),
    )
    .await;
    assert!(c["id"].is_string());
    follow(&t, &sam, "mia").await;

    let kinds = |list: &[Value]| -> Vec<String> {
        let mut k: Vec<String> = list
            .iter()
            .filter(|n| n["read"] == false)
            .map(|n| {
                format!(
                    "{}{}",
                    s(&n["kind"]),
                    n["mentionIn"]
                        .as_str()
                        .map(|m| format!(":{m}"))
                        .unwrap_or_default()
                )
            })
            .collect();
        k.sort();
        k
    };
    let before = notifs(&t, &mia).await;
    assert_eq!(
        kinds(&before),
        [
            "follow",
            "mention:comment",
            "mention:post",
            "mention:postReply",
            "postHeart",
            "postReply",
            "postReply",
            "postReplyHeart",
            "postReplyHeart",
        ]
    );
    let unread_before = unread(&t, &mia).await;
    assert_eq!(unread_before, 9);

    // Muting P1 marks its four unread notifications read.
    let st = mute(&t, &mia, &p1).await;
    assert_eq!(st, json!({ "muted": true, "unread": 5 }));
    let after = notifs(&t, &mia).await;
    for n in &after {
        let about_p1 = n["postId"] == p1.as_str();
        assert_eq!(n["read"], about_p1, "{n}");
    }
    // Muting P2 marks its three read; the comment mention and the follow stay unread.
    let st = mute(&t, &mia, &p2).await;
    assert_eq!(st, json!({ "muted": true, "unread": 2 }));
    assert_eq!(
        kinds(&notifs(&t, &mia).await),
        ["follow", "mention:comment"]
    );
    // Again: 200, `createdAt` unchanged.
    let list = get_ok(&t, "/api/notifications/mutes", Some(&mia)).await;
    let created_at = list["items"][0]["createdAt"].clone();
    assert_eq!(mute(&t, &mia, &p2).await["muted"], true);
    let list = get_ok(&t, "/api/notifications/mutes", Some(&mia)).await;
    assert_eq!(list["items"][0]["createdAt"], created_at);
    assert_eq!(list["total"], 2);

    // While muted, nothing new about P1 or P2 is written for Mia...
    let stored_before = count(
        &t,
        "SELECT COUNT(*) FROM notification_events e JOIN notifications n \
         ON n.id = e.notification_id WHERE n.recipient_id = ?",
        &[&mia_id],
    )
    .await;
    reply(&t, &sam, &p1, "again", Some(&mia_r1)).await;
    reply(&t, &leo, &p1, "again @mia", None).await;
    let (ann, _) = t.register("ann").await;
    assert_heart(&heart(&t, Some(&ann), &mia_r1, true).await, true, 2);
    reply(&t, &leo, &p2, "more", None).await;
    ok_empty(&t, Method::PUT, &format!("/api/posts/{p2}/heart"), &leo).await;
    assert_heart(&heart(&t, Some(&leo), &mia_r2, true).await, true, 2);
    let stored_after = count(
        &t,
        "SELECT COUNT(*) FROM notification_events e JOIN notifications n \
         ON n.id = e.notification_id WHERE n.recipient_id = ?",
        &[&mia_id],
    )
    .await;
    assert_eq!(stored_after, stored_before);
    assert_eq!(unread(&t, &mia).await, 2);
    // ... while others still get theirs (Kai, P1's author, gets the new replies).
    let kai_replies = notifs_of(&t, &kai, "postReply").await;
    assert_eq!(kai_replies[0]["eventCount"], 5, "{kai_replies:?}");
    // Another post is unaffected.
    let p3 = post(&t, &mia, "third").await;
    reply(&t, &sam, &p3, "hi", None).await;
    let fresh = notifs_of(&t, &mia, "postReply").await;
    assert!(
        fresh
            .iter()
            .any(|n| n["postId"] == p3.as_str() && n["read"] == false),
        "{fresh:?}"
    );

    // DELETE: `{ muted: false, unread }`; old ones stay read, new ones arrive again.
    let st = unmute(&t, &mia, &p1).await;
    assert_eq!(st["muted"], false);
    assert_eq!(st["unread"], unread(&t, &mia).await);
    let read_p1 = notifs(&t, &mia)
        .await
        .into_iter()
        .filter(|n| n["postId"] == p1.as_str())
        .all(|n| n["read"] == true);
    assert!(read_p1);
    reply(&t, &leo, &p1, "back @mia", None).await;
    let m = notifs_of(&t, &mia, "mention").await;
    assert!(
        m.iter()
            .any(|n| n["postId"] == p1.as_str() && n["read"] == false),
        "{m:?}"
    );
    // Unmuting what isn't muted, and unknown ids, is fine.
    assert_eq!(unmute(&t, &mia, &p1).await["muted"], false);
    assert_eq!(unmute(&t, &mia, "nope").await["muted"], false);
    assert_eq!(unmute(&t, &mia, &"x".repeat(65)).await["muted"], false);
}

#[tokio::test]
async fn heart_retoggle_while_muted_restores_nothing() {
    let t = setup().await;
    let (mia, mia_id) = t.register("mia").await;
    let (sam, _) = t.register("sam").await;
    let (kai, _) = t.register("kai").await;
    let p = post(&t, &mia, "my post").await;
    let r = s(&reply(&t, &mia, &p, "my reply", None).await["id"]);
    let uri = format!("/api/posts/{p}/heart");
    ok_empty(&t, Method::PUT, &uri, &sam).await;
    assert_heart(&heart(&t, Some(&kai), &r, true).await, true, 1);
    // Retracted while unread, then muted (which marks the rows read).
    ok_empty(&t, Method::DELETE, &uri, &sam).await;
    assert_heart(&heart(&t, Some(&kai), &r, false).await, false, 0);
    mute(&t, &mia, &p).await;
    // Re-hearts while muted: the retracted events stay retracted.
    ok_empty(&t, Method::PUT, &uri, &sam).await;
    assert_heart(&heart(&t, Some(&kai), &r, true).await, true, 1);
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM notification_events e JOIN notifications n \
             ON n.id = e.notification_id WHERE n.recipient_id = ? AND e.retracted_at IS NULL",
            &[&mia_id],
        )
        .await,
        0
    );
    assert!(notifs_of(&t, &mia, "postHeart").await.is_empty());
    assert!(notifs_of(&t, &mia, "postReplyHeart").await.is_empty());
    // After unmuting, a re-toggle restores again (the F031 rule).
    unmute(&t, &mia, &p).await;
    ok_empty(&t, Method::DELETE, &uri, &sam).await;
    ok_empty(&t, Method::PUT, &uri, &sam).await;
    assert_eq!(notifs_of(&t, &mia, "postHeart").await.len(), 1);
}

#[tokio::test]
async fn post_mute_errors() {
    let t = setup_with(|c| c.rate_limit = true).await;
    let (mia, _) = t.register("mia").await;
    let (kai, _) = t.register("kai").await;
    let p = post(&t, &kai, "a post").await;
    for id in ["nope".to_string(), "x".repeat(65)] {
        assert_error(
            &empty(&t, Method::PUT, &mute_uri(&id), Some(&mia)).await,
            StatusCode::NOT_FOUND,
            "not_found",
            "Post not found",
        );
    }
    for m in [Method::PUT, Method::DELETE] {
        assert_eq!(
            empty(&t, m, &mute_uri(&p), None).await.status,
            StatusCode::UNAUTHORIZED
        );
    }
    // Any signed-in user can mute any post, blocks included.
    block(&t, &kai, "mia").await;
    assert_eq!(mute(&t, &mia, &p).await["muted"], true);
    // Muting your own post is allowed.
    assert_eq!(mute(&t, &kai, &p).await["muted"], true);
    // `Limit::Notifications` (120 a minute, shared with the F018 routes).
    // Mia spent three: the two 404s (the bucket comes before the lookup) and her mute.
    let mut spent = 3;
    while spent < 120 {
        let r = t.get("/api/notifications/unread-count", Some(&mia)).await;
        assert_eq!(r.status, StatusCode::OK, "{spent}");
        spent += 1;
    }
    for m in [Method::PUT, Method::DELETE] {
        let r = empty(&t, m, &mute_uri(&p), Some(&mia)).await;
        assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{}", r.text());
        assert!(!r.header("retry-after").is_empty());
    }
    t.clock.advance(Duration::from_secs(60));
    assert_eq!(unmute(&t, &mia, &p).await["muted"], false);
}

/// 499 game and thread mutes + 1 post mute = 500: every mute kind then answers 422 with the
/// shared message; unmuting one makes room; a mute on a game unpublished later doesn't count.
#[tokio::test]
async fn shared_cap_of_500() {
    let t = setup().await;
    let (kai, kai_id) = t.register("kai").await;
    let (mia, _) = t.register("mia").await;
    let later_hidden = game(&t, &mia, "Later Hidden").await;
    let g_other = game(&t, &mia, "Other").await;
    let root = s(&created(
        &t,
        &mia,
        &format!("/api/games/{g_other}/comments"),
        json!({ "body": "root" }),
    )
    .await["id"]);
    let p1 = post(&t, &mia, "one").await;
    let p2 = post(&t, &mia, "two").await;

    // One game mute through the API, then 498 synthetic own-game mutes, then one post mute.
    ok_empty(
        &t,
        Method::PUT,
        &format!("/api/notifications/mutes/games/{later_hidden}"),
        &kai,
    )
    .await;
    let ts = "2026-01-01T00:00:00.000Z";
    exec(
        &t,
        "INSERT INTO games (id, owner_id, title, entry, width, height, created_at, updated_at, \
         actions_json, controls_hint) \
         WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 498) \
         SELECT 'syn' || i, ?1, 'Synthetic ' || i, 'main.js', 800, 600, ?2, ?2, '[]', '' FROM n",
        &[&kai_id, ts],
    )
    .await;
    exec(
        &t,
        "INSERT INTO notification_mutes (user_id, game_id, thread_id, created_at) \
         SELECT ?1, id, NULL, ?2 FROM games WHERE id LIKE 'syn%'",
        &[&kai_id, ts],
    )
    .await;
    assert_eq!(mute(&t, &kai, &p1).await["muted"], true);
    assert_eq!(
        get_ok(&t, "/api/notifications/mutes", Some(&kai)).await["total"],
        500
    );

    for uri in [
        mute_uri(&p2),
        format!("/api/notifications/mutes/games/{g_other}"),
        format!("/api/notifications/mutes/threads/{root}"),
    ] {
        assert_error(
            &empty(&t, Method::PUT, &uri, Some(&kai)).await,
            StatusCode::UNPROCESSABLE_ENTITY,
            "validation",
            MUTE_CAP_MESSAGE,
        );
    }
    assert_eq!(
        MUTE_CAP_MESSAGE,
        "You can mute at most 500 games, threads and posts; unmute some in Settings"
    );
    // Re-muting what is muted never 422s.
    assert_eq!(mute(&t, &kai, &p1).await["muted"], true);
    // Unmuting one makes room.
    unmute(&t, &kai, &p1).await;
    assert_eq!(mute(&t, &kai, &p2).await["muted"], true);
    assert_error(
        &empty(&t, Method::PUT, &mute_uri(&p1), Some(&kai)).await,
        StatusCode::UNPROCESSABLE_ENTITY,
        "validation",
        MUTE_CAP_MESSAGE,
    );
    // A mute on a game unpublished later doesn't count.
    let r = t
        .json(
            Method::PATCH,
            &format!("/api/games/{later_hidden}"),
            Some(&mia),
            json!({ "published": false }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(mute(&t, &kai, &p1).await["muted"], true);
    assert_eq!(
        get_ok(&t, "/api/notifications/mutes", Some(&kai)).await["total"],
        500
    );
    // The thread is still over the cap.
    assert_eq!(
        empty(
            &t,
            Method::PUT,
            &format!("/api/notifications/mutes/threads/{root}"),
            Some(&kai)
        )
        .await
        .status,
        StatusCode::UNPROCESSABLE_ENTITY
    );
}

#[tokio::test]
async fn notifications_muted_only_on_the_permalink() {
    let t = setup().await;
    let (kai, _) = t.register("kai").await;
    let (mia, _) = t.register("mia").await;
    follow(&t, &mia, "kai").await;
    let created_post = created(&t, &kai, "/api/posts", json!({ "body": "hello" })).await;
    assert!(created_post.get("notificationsMuted").is_none());
    let p = s(&created_post["id"]);
    let uri = format!("/api/posts/{p}");
    assert_eq!(
        get_ok(&t, &uri, Some(&mia)).await["notificationsMuted"],
        false
    );
    assert_eq!(get_ok(&t, &uri, None).await["notificationsMuted"], false);
    mute(&t, &mia, &p).await;
    assert_eq!(
        get_ok(&t, &uri, Some(&mia)).await["notificationsMuted"],
        true
    );
    // Only the muter's view changes.
    assert_eq!(
        get_ok(&t, &uri, Some(&kai)).await["notificationsMuted"],
        false
    );
    assert_eq!(get_ok(&t, &uri, None).await["notificationsMuted"], false);

    // Absent everywhere else.
    let list = get_ok(&t, "/api/users/kai/posts", Some(&mia)).await;
    assert!(
        list["items"][0].get("notificationsMuted").is_none(),
        "{list}"
    );
    let feed = get_ok(&t, "/api/feed", Some(&mia)).await;
    let item = feed["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["kind"] == "postCreated")
        .unwrap_or_else(|| panic!("{feed}"))
        .clone();
    assert_eq!(item["post"]["id"], p.as_str());
    assert!(item["post"].get("notificationsMuted").is_none());
    let locked = ok_empty(&t, Method::PUT, &format!("/api/posts/{p}/lock"), &kai).await;
    assert_eq!(locked["locked"], true);
    assert!(locked.get("notificationsMuted").is_none());
    let pinned = ok_empty(&t, Method::PUT, &format!("/api/posts/{p}/pin"), &kai).await;
    assert!(pinned.get("notificationsMuted").is_none());
}

#[tokio::test]
async fn mutes_list_merges_post_rows() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let (kai, kai_id) = t.register("kai").await;
    let g1 = game(&t, &mia, "Space Dodge").await;
    let g2 = game(&t, &mia, "Pixel Peaks").await;
    let th = s(&created(
        &t,
        &mia,
        &format!("/api/games/{g2}/comments"),
        json!({ "body": "thread root" }),
    )
    .await["id"]);
    let long_body: String = "é".repeat(100);
    let pa = post(&t, &mia, &long_body).await;
    let pb = post(&t, &mia, "short").await;
    let pc = post(&t, &mia, "newest").await;
    // An image-only post (empty body), inserted directly.
    let pd = "pd-image-only";
    exec(
        &t,
        "INSERT INTO posts (id, author_id, body, created_at) \
         SELECT ?1, id, '', '2026-01-01T00:00:00.000Z' FROM users WHERE username_lower = 'mia'",
        &[pd],
    )
    .await;

    let (t0, t1, t2) = (
        "2026-02-01T00:00:00.000Z",
        "2026-02-02T00:00:00.000Z",
        "2026-02-03T00:00:00.000Z",
    );
    let insert_mute = "INSERT INTO notification_mutes (user_id, game_id, thread_id, created_at) \
                       VALUES (?, ?, ?, ?)";
    // Game and thread rows: g1 at t1, then the thread at t1 (later insert), g2 at t0.
    sqlx::query(insert_mute)
        .bind(&kai_id)
        .bind(&g1)
        .bind(None::<String>)
        .bind(t1)
        .execute(&t.state.db)
        .await
        .unwrap();
    sqlx::query(insert_mute)
        .bind(&kai_id)
        .bind(&g2)
        .bind(&th)
        .bind(t1)
        .execute(&t.state.db)
        .await
        .unwrap();
    sqlx::query(insert_mute)
        .bind(&kai_id)
        .bind(&g2)
        .bind(None::<String>)
        .bind(t0)
        .execute(&t.state.db)
        .await
        .unwrap();
    // Post rows: pc at t2; pa, pb and pd at t1 (ties: postId desc, after game/thread rows).
    for (p, at) in [(pc.as_str(), t2), (&pa, t1), (&pb, t1), (pd, t1)] {
        exec(
            &t,
            "INSERT INTO post_mutes (user_id, post_id, created_at) VALUES (?, ?, ?)",
            &[&kai_id, p, at],
        )
        .await;
    }

    let list = get_ok(&t, "/api/notifications/mutes", Some(&kai)).await;
    assert_eq!(list["total"], 7);
    let items = list["items"].as_array().unwrap();
    let key = |m: &Value| -> String {
        match m["target"].as_str().unwrap() {
            "post" => format!("post:{}", s(&m["post"]["id"])),
            "thread" => format!("thread:{}", s(&m["threadId"])),
            _ => format!("game:{}", s(&m["game"]["id"])),
        }
    };
    let mut tied_posts = [pa.clone(), pb.clone(), pd.to_string()];
    tied_posts.sort();
    tied_posts.reverse();
    let mut want = vec![
        format!("post:{pc}"),
        format!("thread:{th}"),
        format!("game:{g1}"),
    ];
    want.extend(tied_posts.iter().map(|p| format!("post:{p}")));
    want.push(format!("game:{g2}"));
    assert_eq!(items.iter().map(key).collect::<Vec<_>>(), want);

    let row = |pid: &str| -> Value {
        items
            .iter()
            .find(|m| m["target"] == "post" && m["post"]["id"] == pid)
            .unwrap()
            .clone()
    };
    let a = row(&pa);
    let mut keys: Vec<&String> = a.as_object().unwrap().keys().collect();
    keys.sort();
    assert_eq!(
        keys,
        [
            "createdAt",
            "excerpt",
            "game",
            "path",
            "post",
            "target",
            "threadId"
        ]
    );
    assert_eq!(a["game"], Value::Null);
    assert_eq!(a["threadId"], Value::Null);
    assert_eq!(a["excerpt"], "é".repeat(80));
    assert_eq!(a["path"], format!("/p/{pa}"));
    assert_eq!(a["createdAt"], t1);
    assert_eq!(a["post"]["author"]["username"], "mia");
    let mut author_keys: Vec<&String> = a["post"]["author"].as_object().unwrap().keys().collect();
    author_keys.sort();
    assert_eq!(author_keys, ["avatarUrl", "displayName", "id", "username"]);
    assert_eq!(row(&pb)["excerpt"], "short");
    assert_eq!(row(pd)["excerpt"], Value::Null);
    // Game and thread rows: `post: null`.
    for m in items.iter().filter(|m| m["target"] != "post") {
        assert_eq!(m["post"], Value::Null, "{m}");
        assert!(m["game"].is_object(), "{m}");
    }

    // Deleting the post removes the row.
    ok_empty(&t, Method::DELETE, &format!("/api/posts/{pa}"), &mia).await;
    let list = get_ok(&t, "/api/notifications/mutes", Some(&kai)).await;
    assert_eq!(list["total"], 6);
    assert!(
        !list["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["post"]["id"] == pa.as_str())
    );
    // Deleting the user removes their mutes (cascade).
    exec(&t, "DELETE FROM users WHERE id = ?", &[&kai_id]).await;
    assert_eq!(count(&t, "SELECT COUNT(*) FROM post_mutes", &[]).await, 0);
}

// ---------------------------------------------------------------------------
// F042b: collections by blocked curators
// ---------------------------------------------------------------------------

fn stamp_at(i: usize) -> String {
    format!("2026-03-01T00:{:02}:{:02}.000Z", i / 60, i % 60)
}

async fn insert_published_game(t: &TestApp, id: &str, owner: &str, tag: &str) {
    exec(
        t,
        "INSERT INTO games (id, owner_id, title, description, entry, width, height, created_at, \
           updated_at, first_published_at, published, plays, actions_json, controls_hint) \
         VALUES (?1, ?2, ?1, '', 'main.js', 800, 600, '2026-01-01T00:00:00.000Z', \
           '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 1, 0, '[]', '')",
        &[id, owner],
    )
    .await;
    exec(
        t,
        "INSERT INTO game_tags (game_id, tag, position) VALUES (?, ?, 0)",
        &[id, tag],
    )
    .await;
}

async fn insert_collection(t: &TestApp, id: &str, owner: &str, title: &str, i: usize) {
    exec(
        t,
        "INSERT INTO collections (id, owner_id, title, description, visibility, created_at, \
           updated_at) VALUES (?1, ?2, ?3, '', 'public', '2026-01-01T00:00:00.000Z', ?4)",
        &[id, owner, title, &stamp_at(i)],
    )
    .await;
    for (pos, g) in ["fg1", "fg2", "fg3"].iter().enumerate() {
        exec(
            t,
            "INSERT INTO collection_games (collection_id, game_id, position, added_at) \
             VALUES (?, ?, ?, '2026-01-01T00:00:00.000Z')",
            &[id, g, &pos.to_string()],
        )
        .await;
    }
}

#[tokio::test]
async fn explore_collections_skip_blocked_curators() {
    let t = setup().await;
    let (a, _) = t.register("viewer").await;
    let mut owners = Vec::new();
    for name in ["blk1", "blk2", "blk3", "own1", "own2"] {
        let (tok, id) = t.register(name).await;
        owners.push((name, tok, id));
    }
    let o1 = owners[3].2.clone();
    for g in ["fg1", "fg2", "fg3"] {
        insert_published_game(&t, g, &o1, "fortytag").await;
    }
    // 12 eligible collections: blk1 owns 2, blk2 2, blk3 1 (5 blocked), own1 4, own2 3.
    let layout = [
        "own1", "blk1", "own2", "blk2", "own1", "blk3", "own2", "blk1", "own1", "blk2", "own2",
        "own1",
    ];
    for (i, who) in layout.iter().enumerate() {
        let owner = &owners.iter().find(|o| o.0 == *who).unwrap().2;
        insert_collection(&t, &format!("col{i:02}"), owner, &format!("Col {i}"), i).await;
    }
    // Newest `updatedAt` first.
    let all: Vec<String> = (0..12).rev().map(|i| format!("col{i:02}")).collect();
    let visible: Vec<String> = all
        .iter()
        .filter(|id| {
            let i: usize = id[3..].parse().unwrap();
            layout[i].starts_with("own")
        })
        .cloned()
        .collect();
    assert_eq!(visible.len(), 7);

    for b in ["blk1", "blk2", "blk3"] {
        block(&t, &a, b).await;
    }
    let p1 = get_ok(&t, "/api/collections?perPage=5", Some(&a)).await;
    assert_eq!(p1["total"], 7);
    assert_eq!(ids(&p1), visible[..5]);
    let p2 = get_ok(&t, "/api/collections?perPage=5&page=2", Some(&a)).await;
    assert_eq!(p2["total"], 7);
    assert_eq!(ids(&p2), visible[5..]);
    let p3 = get_ok(&t, "/api/collections?perPage=5&page=3", Some(&a)).await;
    assert!(ids(&p3).is_empty());
    assert_eq!(p3["total"], 7);
    // Anonymous and B get the full list.
    let anon = get_ok(&t, "/api/collections?perPage=48", None).await;
    assert_eq!(anon["total"], 12);
    assert_eq!(ids(&anon), all);
    let b1 = get_ok(&t, "/api/collections?perPage=48", Some(&owners[0].1)).await;
    assert_eq!(b1["total"], 12);
    // Unblocking restores them.
    unblock(&t, &a, "blk3").await;
    assert_eq!(get_ok(&t, "/api/collections", Some(&a)).await["total"], 8);
}

#[tokio::test]
async fn collection_search_skips_blocked_curators() {
    let t = setup().await;
    let (a, _) = t.register("viewer").await;
    let (b, b_id) = t.register("bee").await;
    let (_o, o_id) = t.register("oda").await;
    for g in ["fg1", "fg2", "fg3"] {
        insert_published_game(&t, g, &o_id, "zztag").await;
    }
    insert_collection(&t, "cb", &b_id, "zz zebra land", 1).await;
    insert_collection(&t, "co", &o_id, "zz zebra two", 2).await;
    block(&t, &a, "bee").await;

    for q in ["zz", "zebra"] {
        // The viewer: B's collection is absent, the page's total (from the count statement,
        // perPage 1) and the `GET /api/search` count agree.
        for per_page in [1, 24] {
            let v = get_ok(
                &t,
                &format!("/api/search/collections?q={q}&perPage={per_page}"),
                Some(&a),
            )
            .await;
            assert_eq!(ids(&v), ["co"], "{q} {per_page}");
            assert_eq!(v["total"], 1, "{q} {per_page}");
        }
        let counts = get_ok(&t, &format!("/api/search?q={q}"), Some(&a)).await;
        assert_eq!(counts["collections"], 1, "{q}");
        // B and anonymous: present.
        for tok in [Some(b.as_str()), None] {
            let v = get_ok(&t, &format!("/api/search/collections?q={q}&perPage=1"), tok).await;
            assert_eq!(v["total"], 2, "{q}");
            let v = get_ok(&t, &format!("/api/search/collections?q={q}"), tok).await;
            assert_eq!(ids(&v), ["co", "cb"], "{q}");
            let counts = get_ok(&t, &format!("/api/search?q={q}"), tok).await;
            assert_eq!(counts["collections"], 2, "{q}");
        }
    }

    // Tag and game shelves are unchanged for the viewer (the client collapses).
    let tag = get_ok(&t, "/api/tags/zztag/collections", Some(&a)).await;
    let tag_ids = ids(&tag);
    assert!(tag_ids.contains(&"cb".to_string()), "{tag}");
    assert_eq!(tag["total"], 2);
    let shelf = get_ok(&t, "/api/games/fg1/collections", Some(&a)).await;
    let shelf_ids = ids(&shelf);
    assert!(shelf_ids.contains(&"cb".to_string()), "{shelf}");
    let anon_shelf = get_ok(&t, "/api/games/fg1/collections", None).await;
    assert_eq!(anon_shelf["total"], shelf["total"]);
}

// ---------------------------------------------------------------------------
// Follow lists
// ---------------------------------------------------------------------------

fn follow_rows(v: &Value) -> Vec<(String, bool)> {
    v["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|u| (s(&u["username"]), u["isFollowing"].as_bool().unwrap()))
        .collect()
}

#[tokio::test]
async fn follow_lists_have_is_following() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let (_dana, _) = t.register("dana").await;
    let (x, _) = t.register("xan").await;
    let (y, _) = t.register("yul").await;
    let (bob, _) = t.register("bob").await;
    follow(&t, &mia, "xan").await;
    follow(&t, &x, "dana").await;
    follow(&t, &y, "dana").await;
    follow(&t, &bob, "dana").await;
    follow(&t, &mia, "dana").await;
    block(&t, &mia, "bob").await;

    let v = get_ok(&t, "/api/users/dana/followers", Some(&mia)).await;
    assert_eq!(
        follow_rows(&v),
        [
            ("mia".to_string(), false),
            ("bob".to_string(), false),
            ("yul".to_string(), false),
            ("xan".to_string(), true),
        ]
    );
    assert_eq!(v["total"], 4);
    // The whole row: a UserRef plus `isFollowing`.
    let mut keys: Vec<&String> = v["items"][3].as_object().unwrap().keys().collect();
    keys.sort();
    assert_eq!(
        keys,
        ["avatarUrl", "displayName", "id", "isFollowing", "username"]
    );
    // Anonymous: all false, same order and total.
    let anon = get_ok(&t, "/api/users/dana/followers", None).await;
    assert_eq!(
        follow_rows(&anon),
        [
            ("mia".to_string(), false),
            ("bob".to_string(), false),
            ("yul".to_string(), false),
            ("xan".to_string(), false),
        ]
    );
    assert_eq!(anon["total"], 4);
    // Paging is unchanged.
    let p2 = get_ok(&t, "/api/users/dana/followers?perPage=2&page=2", Some(&mia)).await;
    assert_eq!(
        follow_rows(&p2),
        [("yul".to_string(), false), ("xan".to_string(), true)]
    );
    // Following: Mia follows both of her rows.
    let v = get_ok(&t, "/api/users/mia/following", Some(&mia)).await;
    assert_eq!(
        follow_rows(&v),
        [("dana".to_string(), true), ("xan".to_string(), true)]
    );
    // Someone else's view of Mia's following.
    let v = get_ok(&t, "/api/users/mia/following", Some(&x)).await;
    assert_eq!(
        follow_rows(&v),
        [("dana".to_string(), true), ("xan".to_string(), false)]
    );
    // An empty page.
    let v = get_ok(&t, "/api/users/bob/following", Some(&mia)).await;
    assert_eq!(v["total"], 1);
    let v = get_ok(&t, "/api/users/yul/followers", Some(&mia)).await;
    assert!(follow_rows(&v).is_empty());
}

// ---------------------------------------------------------------------------
// The filtered tag counts (the `search dragon castle` headroom): the same numbers as the
// F033 `GROUP BY` form they replace
// ---------------------------------------------------------------------------

/// The F033 filtered `total` and capped count, as they were written before.
const OLD_TAGS_TOTAL: &str = "SELECT COUNT(DISTINCT t.tag) FROM game_tags t \
     WHERE t.game_id IN (SELECT g.id FROM games g WHERE g.published = 1) \
       AND t.tag LIKE ?2 ESCAPE '\\'";
const OLD_TAGS_CAPPED: &str = "SELECT COUNT(*) FROM (SELECT t.tag FROM game_tags t \
     WHERE t.game_id IN (SELECT g.id FROM games g WHERE g.published = 1) \
       AND t.tag LIKE ?2 ESCAPE '\\' GROUP BY t.tag LIMIT 1001)";

#[tokio::test]
async fn filtered_tag_counts_match_the_group_by_form() {
    use webgame_server::routes::search::{tags_capped_sql, tags_term, tags_total_sql};
    let t = setup().await;
    let (_tok, owner) = t.register("owner").await;
    // 400 games, every third unpublished; four tags each out of 1,400 (so over the 1,000
    // cap), `draftonly` on the unpublished ones, `mixed` on both kinds, and tags with the
    // LIKE metacharacters.
    exec(
        &t,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 399) \
         INSERT INTO games (id, owner_id, title, description, entry, width, height, created_at, \
           updated_at, first_published_at, published, plays, actions_json, controls_hint) \
         SELECT 'tg' || i, ?1, 'G' || i, '', 'main.js', 800, 600, '2026-01-01T00:00:00.000Z', \
           '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', \
           CASE WHEN i % 3 = 0 THEN 0 ELSE 1 END, 0, '[]', '' FROM n",
        &[&owner],
    )
    .await;
    exec(
        &t,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 399), \
           k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 3) \
         INSERT OR IGNORE INTO game_tags (game_id, tag, position) \
         SELECT 'tg' || i, printf('k%04d', (i * 4 + j) % 1400), j FROM n CROSS JOIN k",
        &[],
    )
    .await;
    exec(
        &t,
        "INSERT INTO game_tags (game_id, tag, position) \
         SELECT id, 'draftonly', 4 FROM games WHERE published = 0 \
         UNION ALL SELECT id, 'mixed', 5 FROM games WHERE CAST(substr(id, 3) AS INTEGER) < 7 \
         UNION ALL SELECT 'tg1', '50% off', 6 UNION ALL SELECT 'tg2', 'snake_case', 6 \
         UNION ALL SELECT 'tg4', 'back\\slash', 6",
        &[],
    )
    .await;
    let mut checked = 0;
    for q in [
        "k",
        "k0",
        "k1",
        "k13",
        "draft",
        "draftonly",
        "mixed",
        "ix",
        "%",
        "_",
        "\\",
        "50%",
        "zzz",
        "K00",
        "e_c",
    ] {
        let term = tags_term(q);
        let pattern = webgame_server::routes::search::like_contains(&term);
        let run = |sql: String| {
            let (term, pattern) = (term.clone(), pattern.clone());
            let db = t.state.db.clone();
            async move {
                sqlx::query_scalar::<_, i64>(&sql)
                    .bind(term)
                    .bind(pattern)
                    .fetch_one(&db)
                    .await
                    .unwrap()
            }
        };
        let old_total = run(OLD_TAGS_TOTAL.to_string()).await;
        let old_capped = run(OLD_TAGS_CAPPED.to_string()).await;
        assert_eq!(run(tags_total_sql(true)).await, old_total, "total {q}");
        assert_eq!(run(tags_capped_sql(true)).await, old_capped, "capped {q}");
        if old_total > 0 {
            checked += 1;
        }
        // Through the API too: `GET /api/search` reports the capped count.
        let counts = get_ok(&t, &format!("/api/search?q={}", urlencode(q)), None).await;
        assert_eq!(counts["tags"], old_capped.min(1000), "{q}: {counts}");
    }
    assert!(checked >= 10, "{checked}");
    // The cap, the unpublished-only tag and the mixed one, for the record.
    let total = |q: &str| {
        let db = t.state.db.clone();
        let pattern = webgame_server::routes::search::like_contains(q);
        async move {
            sqlx::query_scalar::<_, i64>(&tags_total_sql(true))
                .bind("")
                .bind(pattern)
                .fetch_one(&db)
                .await
                .unwrap()
        }
    };
    assert!(total("k").await > 1000);
    assert_eq!(total("draftonly").await, 0);
    assert_eq!(total("mixed").await, 1);
}

fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Unit-level checks
// ---------------------------------------------------------------------------

#[test]
fn statement_texts() {
    assert!(POST_MUTED_SQL.contains("INDEXED BY sqlite_autoindex_post_mutes_1"));
    assert!(post_mute_insert_sql().contains(&format!("({POST_MUTE_COUNT_SQL}) < ?4")));
    assert!(post_mute_insert_sql().contains("ON CONFLICT (user_id, post_id) DO NOTHING"));
    for sql in [
        notif::game_mute_insert_sql(),
        notif::thread_mute_insert_sql(),
        post_mute_insert_sql(),
    ] {
        assert!(
            sql.contains(&format!(
                "({}) + ({POST_MUTE_COUNT_SQL}) < ?4",
                notif::VISIBLE_MUTE_COUNT
            )),
            "{sql}"
        );
    }
    assert_eq!(notif::MUTES_PER_USER, 500);
    // F061: `homePicked` is the 13th kind.
    assert_eq!(Kind::ALL.len(), 13);
    assert_eq!(notif::reply_heart_group("r1"), "reply:r1");
    assert_eq!(
        explore_rows_sql(),
        explore_ids_sql().replacen("SELECT c.id FROM", "SELECT c.id, c.owner_id FROM", 1)
    );
    let s = ExploreSnapshot::from_rows(vec![
        ("c1".into(), "a".into()),
        ("c2".into(), "b".into()),
        ("c3".into(), "a".into()),
    ]);
    let blocked: HashSet<String> = ["a".to_string()].into();
    assert_eq!(s.page_excluding(0, 5, &blocked), ["c2"]);
    assert_eq!(s.count_owned_by(&blocked), 2);
}

// ---------------------------------------------------------------------------
// Plans with statistics (spec § 6)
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

async fn count_db(db: &sqlx::SqlitePool, sql: &str) -> i64 {
    sqlx::query_scalar::<_, i64>(sql)
        .fetch_one(db)
        .await
        .unwrap()
}

/// The plan-test data (spec § 6): 5,000 users, 30,000 follows, 2,000 games, 20,000 posts,
/// 40,000 replies, 60,000 reply hearts, 20,000 post mutes (`u000000` with 250), 2,000 game
/// mutes, 20,000 notifications with events (5,000 with a `post_id`), 2,000 blocks and 6,000
/// collections (3,000 public and eligible). Then a full `ANALYZE`.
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
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 1999) \
             INSERT INTO games (id, owner_id, title, description, entry, width, height, \
               created_at, updated_at, first_published_at, published, plays, actions_json, \
               controls_hint) \
             SELECT 'g' || i, printf('u%06d', i % {users}), printf('Game %d', i), '', \
                    'main.js', 800, 600, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', \
                    '2026-01-01T00:00:00.000Z', 1, 0, '[]', '' FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 29999) \
             INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) \
             SELECT printf('u%06d', i % {users}), printf('u%06d', (i * 13 + 5 + i / {users}) % {users}), \
                    '2026-01-01T00:00:00.000Z' \
             FROM n WHERE (i * 13 + 5 + i / {users}) % {users} <> i % {users}"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 1999) \
             INSERT OR IGNORE INTO user_blocks (blocker_id, blocked_id, created_at) \
             SELECT printf('u%06d', i % {users}), printf('u%06d', (i * 7919 + 17) % {users}), \
                    '2026-02-01T00:00:00.000Z' \
             FROM n WHERE i % {users} <> (i * 7919 + 17) % {users}"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 19999) \
             INSERT INTO posts (id, author_id, body, created_at) \
             SELECT 'p' || i, printf('u%06d', i % {users}), 'hello ' || i, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-04-01', '+' || i || ' seconds') \
             FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 39999) \
             INSERT INTO post_replies (id, post_id, author_id, body, created_at) \
             SELECT 'r' || i, 'p' || (i / 200), printf('u%06d', (i * 3) % {users}), 'reply', \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-05-01', '+' || i || ' seconds') \
             FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 59999) \
             INSERT OR IGNORE INTO post_reply_hearts (reply_id, user_id, created_at) \
             SELECT 'r' || ((i * 7) % 40000), printf('u%06d', (i * 13 + i / 40000) % {users}), \
                    '2026-05-02T00:00:00.000Z' FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 249) \
         INSERT INTO post_mutes (user_id, post_id, created_at) \
         SELECT 'u000000', 'p' || i, \
                strftime('%Y-%m-%dT%H:%M:%fZ', '2026-06-01', '+' || i || ' seconds') FROM n",
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 19749) \
             INSERT OR IGNORE INTO post_mutes (user_id, post_id, created_at) \
             SELECT printf('u%06d', 1 + i % ({users} - 1)), 'p' || ((i * 31 + 7) % 20000), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-06-01', '+' || i || ' seconds') FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 1999) \
             INSERT OR IGNORE INTO notification_mutes (user_id, game_id, thread_id, created_at) \
             SELECT printf('u%06d', (i * 11) % {users}), 'g' || i, NULL, \
                    '2026-06-01T00:00:00.000Z' FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 19999) \
             INSERT INTO notifications (recipient_id, kind, group_key, game_id, post_id, \
               read_at, created_at, updated_at) \
             SELECT printf('u%06d', i % {users}), \
                    CASE WHEN i < 5000 THEN 'postReply' ELSE 'comment' END, 'test:' || i, \
                    CASE WHEN i < 5000 THEN NULL ELSE 'g' || (i % 2000) END, \
                    CASE WHEN i < 5000 THEN 'p' || ((i * 3) % 20000) END, \
                    CASE WHEN i % 2 = 0 THEN '2026-07-02T00:00:00.000Z' END, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-07-01', '+' || i || ' seconds'), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-07-01', '+' || i || ' seconds') FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "INSERT INTO notification_events (notification_id, actor_id, created_at) \
             SELECT id, printf('u%06d', (id * 7 + 1) % {users}), created_at FROM notifications"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 5999) \
             INSERT INTO collections (id, owner_id, title, description, visibility, created_at, \
               updated_at) \
             SELECT 'c' || i, printf('u%06d', i % {users}), 'pixel collection ' || i, \
                    'about pixel games', \
                    CASE WHEN i % 2 = 0 THEN 'public' ELSE 'private' END, \
                    '2026-01-01T00:00:00.000Z', \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes') FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 5999), \
           k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 2) \
         INSERT OR IGNORE INTO collection_games (collection_id, game_id, position, added_at) \
         SELECT 'c' || i, 'g' || ((i * 7 + j * 13) % 2000), j, '2026-01-01T00:00:00.000Z' \
         FROM n CROSS JOIN k",
    )
    .await;
    // The filtered tag counts: 200 more games, unpublished, then 8 tags per game out of 200.
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 2000 UNION ALL SELECT i + 1 FROM n WHERE i < 2199) \
             INSERT INTO games (id, owner_id, title, description, entry, width, height, \
               created_at, updated_at, published, plays, actions_json, controls_hint) \
             SELECT 'g' || i, printf('u%06d', i % {users}), printf('Draft %d', i), '', \
                    'main.js', 800, 600, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', \
                    0, 0, '[]', '' FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 2199), \
           k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 7) \
         INSERT OR IGNORE INTO game_tags (game_id, tag, position) \
         SELECT 'g' || i, 'tag' || ((i * 7 + j * 29) % 200), j FROM n CROSS JOIN k",
    )
    .await;
    analyze_full(db).await;
}

/// No `SCAN` of the F040 tables (or `notifications`, `follows`, `user_blocks`), under their
/// names or the given aliases.
#[track_caller]
fn no_scan(plan: &[String], aliases: &[&str], label: &str) {
    let tables = [
        "post_mutes",
        "post_reply_hearts",
        "post_replies",
        "notifications",
        "follows",
        "user_blocks",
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

#[track_caller]
fn contains(plan: &[String], want: &str, label: &str) {
    assert!(
        has(plan, |d| d.contains(want)),
        "{label}: want {want}: {plan:?}"
    );
}

#[track_caller]
fn position(plan: &[String], want: &str, label: &str) -> usize {
    plan.iter()
        .position(|d| d.contains(want))
        .unwrap_or_else(|| panic!("{label}: want {want}: {plan:?}"))
}

const PM_PAIR: &str = "sqlite_autoindex_post_mutes_1 (user_id=? AND post_id=?)";
const BLOCK_PROBE: &str =
    "SEARCH bl USING COVERING INDEX sqlite_autoindex_user_blocks_1 (blocker_id=? AND blocked_id=?)";

#[tokio::test]
async fn f040_query_plans_with_statistics() {
    let t = setup().await;
    let db = &t.state.db;
    let mut stale = stats_conn(&t).await;
    let _: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM post_mutes")
        .fetch_one(&mut stale)
        .await
        .unwrap();
    populate_plans(db).await;
    for (table, min) in [
        ("users", 5000),
        ("posts", 20000),
        ("post_replies", 40000),
        ("post_reply_hearts", 55000),
        ("post_mutes", 19000),
        ("notification_mutes", 1900),
        ("notifications", 20000),
        ("follows", 28000),
        ("user_blocks", 1900),
        ("collections", 6000),
    ] {
        let n = count_db(db, &format!("SELECT COUNT(*) FROM {table}")).await;
        assert!(n >= min, "{table}: {n}");
    }
    assert_eq!(
        count_db(
            db,
            "SELECT COUNT(*) FROM post_mutes WHERE user_id = 'u000000'"
        )
        .await,
        250
    );
    assert_eq!(
        count_db(
            db,
            "SELECT COUNT(*) FROM notifications WHERE post_id IS NOT NULL"
        )
        .await,
        5000
    );
    assert_eq!(
        count_db(
            db,
            "SELECT COUNT(*) FROM collections WHERE visibility = 'public' AND published_games >= 3"
        )
        .await,
        3000
    );
    // The reply heart counters agree with the rows.
    assert_eq!(
        count_db(
            db,
            "SELECT COUNT(*) FROM post_replies r WHERE r.hearts <> \
             (SELECT COUNT(*) FROM post_reply_hearts h WHERE h.reply_id = r.id)"
        )
        .await,
        0
    );
    let mut fresh = stats_conn(&t).await;
    let stat1: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_stat1")
        .fetch_one(&mut fresh)
        .await
        .unwrap();
    assert!(stat1 > 0, "statistics present");

    let now = "2026-08-01T00:00:00.000Z";
    for (when, conn) in [("after", &mut fresh), ("before", &mut stale)] {
        // Post mutes.
        for (user, pid) in [
            ("u000000", "p5"),
            ("u000001", "p19999"),
            ("u004999", "nope"),
        ] {
            let label = format!("post muted {user} {pid}, opened {when}");
            let plan = plan_of(conn, POST_MUTED_SQL, &[B::S(user), B::S(pid)]).await;
            contains(&plan, PM_PAIR, &label);
            no_scan(&plan, &[], &label);
        }
        for user in ["u000000", "u000001"] {
            let label = format!("post mute count {user}, opened {when}");
            let plan = plan_of(conn, POST_MUTE_COUNT_SQL, &[B::S(user)]).await;
            contains(
                &plan,
                "SEARCH post_mutes USING COVERING INDEX sqlite_autoindex_post_mutes_1 (user_id=?)",
                &label,
            );
            no_scan(&plan, &[], &label);

            let label = format!("post mute insert {user}, opened {when}");
            let binds = [B::S(user), B::S("p7"), B::S(now), B::I(500)];
            let plan = plan_of(conn, &post_mute_insert_sql(), &binds).await;
            contains(
                &plan,
                "SEARCH post_mutes USING COVERING INDEX sqlite_autoindex_post_mutes_1 (user_id=?)",
                &label,
            );
            contains(&plan, "sqlite_autoindex_posts_1 (id=?)", &label);
            no_scan(&plan, &["vm"], &label);

            let label = format!("mark read {user}, opened {when}");
            let plan = plan_of(
                conn,
                MUTE_POST_MARK_READ_SQL,
                &[B::S(user), B::S("p7"), B::S(now)],
            )
            .await;
            contains(&plan, "idx_notifications_post (post_id=?)", &label);
            no_scan(&plan, &[], &label);

            let label = format!("post mutes list {user}, opened {when}");
            let plan = plan_of(conn, POST_MUTES_LIST_SQL, &[B::S(user), B::I(80)]).await;
            let pm = position(
                &plan,
                "SEARCH pm USING COVERING INDEX idx_post_mutes_user_created (user_id=?)",
                &label,
            );
            let p = position(
                &plan,
                "SEARCH p USING INDEX sqlite_autoindex_posts_1 (id=?)",
                &label,
            );
            let u = position(
                &plan,
                "SEARCH u USING INDEX sqlite_autoindex_users_1 (id=?)",
                &label,
            );
            assert!(pm < p && p < u, "{label}: {plan:?}");
            assert!(
                !has(&plan, |d| d.contains("TEMP B-TREE")),
                "{label}: {plan:?}"
            );
            no_scan(&plan, &["pm", "p", "u"], &label);
        }
        // The `try_notify` statements: the post branch by the primary key.
        for kind in [Kind::PostReplyHeart, Kind::PostReply, Kind::Mention] {
            let binds = [
                B::S("u000001"),
                B::S(kind.as_str()),
                B::S("reply:r1"),
                B::S("u000002"),
                B::Null,
                B::Null,
                B::S(now),
                B::I(1),
                B::Null,
                B::Null,
                B::S("p0"),
            ];
            for (name, sql) in [("restore", restore_sql(kind)), ("insert", insert_sql(kind))] {
                let label = format!("try_notify {name} {kind:?}, opened {when}");
                let plan = plan_of(conn, &sql, &binds).await;
                contains(
                    &plan,
                    &format!("SEARCH pm USING COVERING INDEX {PM_PAIR}"),
                    &label,
                );
                no_scan(&plan, &["pm", "d", "e"], &label);
            }
        }

        // Reply hearts.
        for rid in ["r1", "r39999", "nope"] {
            let label = format!("reply {rid}, opened {when}");
            for sql in [REPLY_META_SQL, REPLY_HEARTS_SQL] {
                let plan = plan_of(conn, sql, &[B::S(rid)]).await;
                contains(&plan, "sqlite_autoindex_post_replies_1 (id=?)", &label);
                no_scan(&plan, &[], &label);
            }
            let plan = plan_of(
                conn,
                REPLY_HEART_INSERT_SQL,
                &[B::S(rid), B::S("u000001"), B::S(now)],
            )
            .await;
            contains(&plan, "sqlite_autoindex_post_replies_1 (id=?)", &label);
            no_scan(&plan, &[], &label);
        }
        for viewer in ["u000000", "u000013"] {
            let label = format!("my reply hearts {viewer}, opened {when}");
            let ids = serde_json::to_string(
                &(0..200)
                    .map(|i| format!("r{}", 600 + i))
                    .collect::<Vec<_>>(),
            )
            .unwrap();
            let plan = plan_of(conn, MY_REPLY_HEARTS_SQL, &[B::S(viewer), B::S(&ids)]).await;
            let j = position(&plan, "SCAN j", &label);
            let h = position(
                &plan,
                "sqlite_autoindex_post_reply_hearts_1 (reply_id=? AND user_id=?)",
                &label,
            );
            assert!(j < h, "{label}: {plan:?}");
            no_scan(&plan, &["h"], &label);
        }
        for pid in ["p3", "p199", "p19999"] {
            let label = format!("thread {pid}, opened {when}");
            let plan = plan_of(
                conn,
                &post_replies_page_sql(),
                &[B::S(pid), B::I(200), B::I(0)],
            )
            .await;
            contains(&plan, "idx_post_replies_post_created (post_id=?)", &label);
            assert!(
                !has(&plan, |d| d.contains("TEMP B-TREE")),
                "{label}: {plan:?}"
            );
            no_scan(&plan, &["r"], &label);
        }

        // Follow lists.
        let page_ids = serde_json::to_string(
            &(0..24)
                .map(|i| format!("u{:06}", i * 7))
                .collect::<Vec<_>>(),
        )
        .unwrap();
        for viewer in ["u000000", "u004999"] {
            let label = format!("is following {viewer}, opened {when}");
            let plan = plan_of(conn, IS_FOLLOWING_SQL, &[B::S(viewer), B::S(&page_ids)]).await;
            // A point probe per page id. The spec names the primary key; with statistics the
            // planner picks the equivalent `idx_follows_followee_follower` (both columns
            // bound by equality either way), the same plan the F036 creators list has.
            assert!(
                has(&plan, |d| {
                    d.contains("sqlite_autoindex_follows_1 (follower_id=? AND followee_id=?)")
                        || d.contains(
                            "idx_follows_followee_follower (followee_id=? AND follower_id=?)",
                        )
                }),
                "{label}: {plan:?}"
            );
            no_scan(&plan, &[], &label);
        }

        // Explore: the same plan, except that `idx_collections_public_updated` no longer
        // covers the read (`owner_id` comes from the row the index points at).
        let rows = plan_of(conn, &explore_rows_sql(), &[]).await;
        let ids_plan = plan_of(conn, &explore_ids_sql(), &[]).await;
        assert_eq!(
            rows[0], "SCAN c USING INDEX idx_collections_public_updated",
            "explore, opened {when}: {rows:?}"
        );
        assert_eq!(
            ids_plan[0], "SCAN c USING COVERING INDEX idx_collections_public_updated",
            "explore, opened {when}: {ids_plan:?}"
        );
        assert_eq!(rows[1..], ids_plan[1..], "explore, opened {when}");

        // The permalink's row statement with its `notifications_muted` column.
        for (pid, viewer) in [
            ("p5", B::S("u000000")),
            ("p19999", B::S("u000001")),
            ("p5", B::Null),
        ] {
            let label = format!("permalink {pid} {viewer:?}, opened {when}");
            let plan = plan_of(
                conn,
                &webgame_server::routes::posts::post_permalink_sql(),
                &[B::S(pid), viewer],
            )
            .await;
            contains(
                &plan,
                "SEARCH p USING INDEX sqlite_autoindex_posts_1 (id=?)",
                &label,
            );
            contains(
                &plan,
                "SEARCH u USING INDEX sqlite_autoindex_users_1 (id=?)",
                &label,
            );
            contains(
                &plan,
                &format!("SEARCH pm USING COVERING INDEX {PM_PAIR}"),
                &label,
            );
            no_scan(&plan, &["p", "u", "pm"], &label);
        }

        // The filtered tag counts: `game_tags` once by the covering `(tag, game_id)` index,
        // then per matching tag its own rows against the published id list (covering), never
        // a `games` seek per row nor a walk of the published ids into `game_tags`.
        for q in ["tag1", "dragon castle", "ta"] {
            let pattern = like_contains(q);
            for sql in [
                webgame_server::routes::search::tags_total_sql(true),
                webgame_server::routes::search::tags_capped_sql(true),
            ] {
                let label = format!("tags count {q}, opened {when}");
                let plan = plan_of(conn, &sql, &[B::S(q), B::S(&pattern)]).await;
                let t = position(
                    &plan,
                    "SCAN t USING COVERING INDEX idx_game_tags_tag_game",
                    &label,
                );
                let t2 = position(
                    &plan,
                    "SEARCH t2 USING COVERING INDEX idx_game_tags_tag_game (tag=?)",
                    &label,
                );
                let g = position(
                    &plan,
                    "SEARCH g USING COVERING INDEX idx_games_pub_new (published=?)",
                    &label,
                );
                assert!(t < t2 && t2 < g, "{label}: {plan:?}");
                assert!(
                    !has(&plan, |d| d.contains("game_id=?")
                        || d.contains("sqlite_autoindex_games_1")
                        || d.starts_with("SCAN g")
                        || d.contains("TEMP B-TREE")),
                    "{label}: {plan:?}"
                );
            }
        }

        // Collection search, LIKE and FTS, with and without a viewer.
        for (q, viewer) in [
            ("pi", B::S("u000000")),
            ("pixel", B::S("u000000")),
            ("zqxj", B::S("u000001")),
            ("pixel", B::Null),
        ] {
            let label = format!("collections {q} {viewer:?}, opened {when}");
            let fts = webgame_server::fts::eligible(q);
            let m = webgame_server::fts::collections_match(q);
            let (e, p, c) = (like_escape(q), like_prefix(q), like_contains(q));
            let mut page = vec![B::S(&e), B::S(&p), B::S(&c), B::I(24), B::I(24)];
            let mut total = vec![B::S(&e), B::S(&p), B::S(&c)];
            if fts {
                page.push(B::S(&m));
                total.push(B::S(&m));
            }
            page.push(viewer);
            total.push(viewer);
            let mut plans = vec![plan_of(conn, &collections_page_sql(fts), &page).await];
            for sql in [collections_total_sql(fts), collections_capped_sql(fts)] {
                plans.push(plan_of(conn, &sql, &total).await);
            }
            for plan in &plans {
                contains(plan, BLOCK_PROBE, &label);
                no_scan(plan, &["bl"], &label);
                if fts {
                    let f = position(plan, "SCAN f VIRTUAL TABLE INDEX 0:M", &label);
                    let c = position(plan, "SEARCH c USING INTEGER PRIMARY KEY (rowid=?)", &label);
                    assert!(f < c, "{label}: {plan:?}");
                } else {
                    contains(plan, "SCAN c", &label);
                }
            }
        }
    }
}
