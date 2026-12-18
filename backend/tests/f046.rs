//! F046 @mentions (docs/API.md § F046 additions, spec `docs/features/F046-mentions.md`).

mod common;

use std::time::{Duration, Instant};

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{Value, json};
use webgame_server::mentions::{self, *};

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

async fn post(t: &TestApp, tok: &str, body: &str) -> Value {
    created(t, tok, "/api/posts", json!({ "body": body })).await
}

async fn reply(t: &TestApp, tok: &str, pid: &str, body: &str, reply_to: Option<&str>) -> Value {
    created(
        t,
        tok,
        &format!("/api/posts/{pid}/replies"),
        json!({ "body": body, "replyToId": reply_to }),
    )
    .await
}

async fn comment(t: &TestApp, tok: &str, gid: &str, body: &str, parent: Option<&str>) -> Value {
    created(
        t,
        tok,
        &format!("/api/games/{gid}/comments"),
        json!({ "body": body, "parentId": parent }),
    )
    .await
}

async fn game(t: &TestApp, tok: &str, title: &str, published: bool) -> String {
    s(&t.create_game(tok, title, "", published).await["id"])
}

/// The usernames in `v.mentions`, in order.
#[track_caller]
fn names(v: &Value) -> Vec<String> {
    v["mentions"]
        .as_array()
        .unwrap_or_else(|| panic!("no mentions: {v}"))
        .iter()
        .map(|u| s(&u["username"]))
        .collect()
}

/// Every notification of the recipient, newest first (`GET /api/notifications`).
async fn notifs(t: &TestApp, tok: &str) -> Vec<Value> {
    get_ok(t, "/api/notifications?limit=50", Some(tok)).await["items"]
        .as_array()
        .unwrap()
        .clone()
}

async fn mention_notifs(t: &TestApp, tok: &str) -> Vec<Value> {
    notifs(t, tok)
        .await
        .into_iter()
        .filter(|n| n["kind"] == "mention")
        .collect()
}

async fn kinds(t: &TestApp, tok: &str) -> Vec<String> {
    let mut k: Vec<String> = notifs(t, tok).await.iter().map(|n| s(&n["kind"])).collect();
    k.sort();
    k
}

/// Stored `mention` notifications of `recipient` (read or unread, visible or not).
async fn stored_mentions(t: &TestApp, recipient: &str) -> i64 {
    count(
        t,
        "SELECT COUNT(*) FROM notifications WHERE recipient_id = ? AND kind = 'mention'",
        &[recipient],
    )
    .await
}

async fn put_settings(t: &TestApp, tok: &str, body: Value) -> Resp {
    t.json(Method::PUT, "/api/notifications/settings", Some(tok), body)
        .await
}

async fn follow(t: &TestApp, tok: &str, username: &str) {
    let r = empty(
        t,
        Method::PUT,
        &format!("/api/users/{username}/follow"),
        Some(tok),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
}

async fn block(t: &TestApp, tok: &str, username: &str) {
    let r = empty(
        t,
        Method::PUT,
        &format!("/api/users/{username}/block"),
        Some(tok),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
}

async fn unblock(t: &TestApp, tok: &str, username: &str) {
    let r = empty(
        t,
        Method::DELETE,
        &format!("/api/users/{username}/block"),
        Some(tok),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
}

async fn delete_ok(t: &TestApp, tok: &str, uri: &str) {
    let r = empty(t, Method::DELETE, uri, Some(tok)).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{uri}: {}", r.text());
}

async fn admin_app() -> TestApp {
    setup_with(|c| c.admin_usernames = vec!["boss".into()]).await
}

// ---------------------------------------------------------------------------
// Grammar (the shared vectors, also unit-tested in src/mentions.rs)
// ---------------------------------------------------------------------------

#[test]
fn parser_shared_vectors() {
    let cases: &[(&str, &[&str])] = &[
        ("@mia hi", &["mia"]),
        ("hi @Mia and @MIA", &["mia"]),
        ("mia@example.com", &[]),
        ("@mia@example.com", &[]),
        ("see https://example.com/@mia", &[]),
        ("https://x.io/(@mia)", &[]),
        ("(https://x.io)@mia", &[]),
        ("(@mia) \"@sam\" '@kai'", &["mia", "sam", "kai"]),
        ("@mia. @sam, @kai's", &["mia", "sam", "kai"]),
        ("@mia-2 @mia_2", &["mia", "mia_2"]),
        ("#@mia x@mia @@mia .@mia", &[]),
        ("@ab @abcdefghijklmnopqrstuvwxyz", &[]),
        ("@abcdefghijklmnopqrstuvwx", &["abcdefghijklmnopqrstuvwx"]),
        ("line\n@mia", &["mia"]),
        ("a @mia b\u{3000}@sam", &["mia", "sam"]),
        (
            "@a1b @b2c @c3d @d4e @e5f @f6g",
            &["a1b", "b2c", "c3d", "d4e", "e5f"],
        ),
        ("@mia @mia @sam", &["mia", "sam"]),
    ];
    for (body, want) in cases {
        assert_eq!(mentions::parse(body), *want, "{body:?}");
    }
    assert_eq!(MENTIONS_MAX, 5);
}

// ---------------------------------------------------------------------------
// Storage and responses
// ---------------------------------------------------------------------------

#[tokio::test]
async fn post_mentions_in_every_post_response() {
    let t = setup().await;
    let (author, _) = t.register("creator").await;
    let (mia, mia_id) = t.register("mia").await;
    t.register("sam").await;
    follow(&t, &mia, "creator").await;
    let gid = game(&t, &author, "Space", true).await;
    let r = t
        .json(
            Method::POST,
            "/api/posts",
            Some(&author),
            json!({ "body": "Hi @Mia and @nobody and @SAM", "gameId": gid }),
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    let created = r.json();
    let pid = s(&created["id"]);
    assert_eq!(names(&created), ["mia", "sam"]);
    // A whole UserRef, stored case.
    assert_eq!(
        created["mentions"][0],
        json!({ "id": mia_id, "username": "mia", "displayName": "mia", "avatarUrl": null })
    );
    // The body is never changed.
    assert_eq!(created["body"], "Hi @Mia and @nobody and @SAM");

    let permalink = get_ok(&t, &format!("/api/posts/{pid}"), None).await;
    assert_eq!(names(&permalink), ["mia", "sam"]);
    let profile = get_ok(&t, "/api/users/creator/posts", Some(&mia)).await;
    assert_eq!(names(&profile["items"][0]), ["mia", "sam"]);
    let game_posts = get_ok(&t, &format!("/api/games/{gid}/posts"), None).await;
    assert_eq!(names(&game_posts["items"][0]), ["mia", "sam"]);
    let feed = get_ok(&t, "/api/feed", Some(&mia)).await;
    let item = feed["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["kind"] == "postCreated")
        .unwrap_or_else(|| panic!("no postCreated: {feed}"))
        .clone();
    assert_eq!(names(&item["post"]), ["mia", "sam"]);
    // Pinned post.
    let r = empty(
        &t,
        Method::PUT,
        &format!("/api/posts/{pid}/pin"),
        Some(&author),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(names(&r.json()), ["mia", "sam"]);
    // Viewer-independent: the same signed out.
    let anon = get_ok(&t, "/api/users/creator/posts", None).await;
    assert_eq!(anon["items"][0]["mentions"], created["mentions"]);
    // No mentions → [].
    let plain = post(&t, &author, "no names here").await;
    assert_eq!(plain["mentions"], json!([]));
}

#[tokio::test]
async fn reply_mentions_in_every_reply_response() {
    let t = setup().await;
    let (author, _) = t.register("creator").await;
    let (kai, _) = t.register("kai").await;
    t.register("mia").await;
    t.register("sam").await;
    let pid = s(&post(&t, &author, "a post").await["id"]);
    let r = reply(&t, &kai, &pid, "Hi @Mia and @nobody and @SAM", None).await;
    assert_eq!(names(&r), ["mia", "sam"]);
    let thread = get_ok(&t, &format!("/api/posts/{pid}/replies"), None).await;
    assert_eq!(names(&thread["items"][0]), ["mia", "sam"]);
    let r2 = reply(&t, &kai, &pid, "plain", None).await;
    assert_eq!(r2["mentions"], json!([]));
}

#[tokio::test]
async fn comment_mentions_in_every_comment_response() {
    let t = setup().await;
    let (owner, _) = t.register("creator").await;
    let (kai, _) = t.register("kai").await;
    t.register("mia").await;
    t.register("sam").await;
    let gid = game(&t, &owner, "Space", true).await;
    let root = comment(&t, &kai, &gid, "Hi @Mia and @nobody and @SAM", None).await;
    assert_eq!(names(&root), ["mia", "sam"]);
    let rid = s(&root["id"]);
    let rep = comment(&t, &kai, &gid, "and @sam again @mia", Some(&rid)).await;
    assert_eq!(names(&rep), ["sam", "mia"]);
    let rep_id = s(&rep["id"]);

    let list = get_ok(&t, &format!("/api/games/{gid}/comments"), None).await;
    assert_eq!(names(&list["items"][0]), ["mia", "sam"]);
    assert_eq!(names(&list["items"][0]["replies"][0]), ["sam", "mia"]);
    // A pinned root keeps its mentions too.
    let r = empty(
        &t,
        Method::PUT,
        &format!("/api/comments/{rid}/pin"),
        Some(&owner),
    )
    .await;
    assert!(r.status.is_success(), "{}", r.text());
    let list = get_ok(&t, &format!("/api/games/{gid}/comments"), None).await;
    assert_eq!(names(&list["pinned"]), ["mia", "sam"]);
    assert_eq!(names(&list["pinned"]["replies"][0]), ["sam", "mia"]);

    let ctx = get_ok(&t, &format!("/api/comments/{rep_id}"), None).await;
    assert_eq!(names(&ctx["comment"]), ["sam", "mia"]);
    assert_eq!(names(&ctx["thread"]), ["mia", "sam"]);
    assert_eq!(names(&ctx["thread"]["replies"][0]), ["sam", "mia"]);
    let ctx = get_ok(&t, &format!("/api/comments/{rid}"), None).await;
    assert_eq!(names(&ctx["comment"]), ["mia", "sam"]);
    assert_eq!(names(&ctx["thread"]), ["mia", "sam"]);

    let replies = get_ok(&t, &format!("/api/comments/{rid}/replies"), None).await;
    assert_eq!(names(&replies["items"][0]), ["sam", "mia"]);
    let plain = comment(&t, &kai, &gid, "plain", None).await;
    assert_eq!(plain["mentions"], json!([]));
}

#[tokio::test]
async fn only_the_first_five_distinct_names_count() {
    let t = setup().await;
    let (author, _) = t.register("creator").await;
    let mut toks = Vec::new();
    // `eee` doesn't exist but still uses a slot; `fff` (6th) exists and isn't linked.
    for name in ["aaa", "bbb", "ccc", "ddd", "fff"] {
        toks.push(t.register(name).await.0);
    }
    let p = post(&t, &author, "@aaa @bbb @ccc @ddd @eee @fff @aaa").await;
    assert_eq!(names(&p), ["aaa", "bbb", "ccc", "ddd"]);
    for (i, tok) in toks.iter().enumerate() {
        let want = usize::from(i < 4);
        assert_eq!(mention_notifs(&t, tok).await.len(), want, "#{i}");
    }
}

#[tokio::test]
async fn self_mention_links_and_never_notifies() {
    let t = setup().await;
    let (mia, mia_id) = t.register("mia").await;
    let gid = game(&t, &mia, "Mine", true).await;
    let p = post(&t, &mia, "me: @mia").await;
    assert_eq!(names(&p), ["mia"]);
    let c = comment(&t, &mia, &gid, "@MIA here", None).await;
    assert_eq!(names(&c), ["mia"]);
    let r = reply(&t, &mia, &s(&p["id"]), "@mia", None).await;
    assert_eq!(names(&r), ["mia"]);
    assert_eq!(stored_mentions(&t, &mia_id).await, 0);
}

#[tokio::test]
async fn items_written_before_f046_have_no_mentions() {
    let t = setup().await;
    let (_, author_id) = t.register("creator").await;
    let (owner, _) = t.register("owner").await;
    t.register("mia").await;
    let gid = game(&t, &owner, "Old", true).await;
    exec(
        &t,
        "INSERT INTO posts (id, author_id, body, created_at) \
         VALUES ('old1', ?, 'hi @mia', '2026-01-01T00:00:00.000Z')",
        &[&author_id],
    )
    .await;
    exec(
        &t,
        "INSERT INTO post_replies (id, post_id, author_id, body, created_at) \
         VALUES ('oldr', 'old1', ?, 'hi @mia', '2026-01-01T00:00:01.000Z')",
        &[&author_id],
    )
    .await;
    exec(
        &t,
        "INSERT INTO comments (id, game_id, user_id, body, created_at) \
         VALUES ('oldc', ?, ?, 'hi @mia', '2026-01-01T00:00:00.000Z')",
        &[&gid, &author_id],
    )
    .await;
    assert_eq!(
        get_ok(&t, "/api/posts/old1", None).await["mentions"],
        json!([])
    );
    assert_eq!(
        get_ok(&t, "/api/posts/old1/replies", None).await["items"][0]["mentions"],
        json!([])
    );
    assert_eq!(
        get_ok(&t, "/api/comments/oldc", None).await["comment"]["mentions"],
        json!([])
    );
}

#[tokio::test]
async fn a_deleted_user_drops_out_and_a_later_namesake_is_not_linked() {
    let t = setup().await;
    let (author, _) = t.register("creator").await;
    let (owner, _) = t.register("owner").await;
    let (_, mia_id) = t.register("mia").await;
    t.register("sam").await;
    let gid = game(&t, &owner, "G", true).await;
    let pid = s(&post(&t, &author, "@mia @sam").await["id"]);
    reply(&t, &author, &pid, "@mia @sam", None).await;
    let cid = s(&comment(&t, &author, &gid, "@mia @sam", None).await["id"]);
    exec(&t, "DELETE FROM users WHERE id = ?", &[&mia_id]).await;
    let check = |v: Value| assert_eq!(names(&v), ["sam"], "{v}");
    check(get_ok(&t, &format!("/api/posts/{pid}"), None).await);
    check(get_ok(&t, &format!("/api/posts/{pid}/replies"), None).await["items"][0].clone());
    check(get_ok(&t, &format!("/api/comments/{cid}"), None).await["comment"].clone());
    // A new account with the freed name isn't linked to old items.
    t.register("mia").await;
    check(get_ok(&t, &format!("/api/posts/{pid}"), None).await);
    // Rows cascade with the user.
    assert_eq!(
        count(
            &t,
            "SELECT (SELECT COUNT(*) FROM post_mentions WHERE user_id = ?1) \
             + (SELECT COUNT(*) FROM post_reply_mentions WHERE user_id = ?1) \
             + (SELECT COUNT(*) FROM comment_mentions WHERE user_id = ?1)",
            &[&mia_id]
        )
        .await,
        0
    );
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

#[tokio::test]
async fn notification_shapes_per_item_type() {
    let t = setup().await;
    let (author, author_id) = t.register("creator").await;
    let (owner, _) = t.register("owner").await;
    let (mia, _) = t.register("mia").await;
    let gid = game(&t, &owner, "Space Dodge", true).await;

    // Post.
    let body = format!("Thanks @mia for the ideas! {}", "x".repeat(200));
    let pid = s(&post(&t, &author, &body).await["id"]);
    let n = mention_notifs(&t, &mia).await;
    assert_eq!(n.len(), 1, "{n:?}");
    let n = &n[0];
    assert_eq!(n["mentionIn"], "post");
    assert_eq!(n["postId"], pid.as_str());
    assert_eq!(n["path"], format!("/p/{pid}"));
    assert_eq!(
        n["excerpt"],
        body.chars().take(140).collect::<String>().as_str()
    );
    assert_eq!(n["game"], Value::Null);
    assert_eq!(n["commentId"], Value::Null);
    assert_eq!(n["threadId"], Value::Null);
    assert_eq!(n["actors"][0]["id"], author_id.as_str());
    assert_eq!(n["actors"].as_array().unwrap().len(), 1);
    assert_eq!(n["actorCount"], 1);
    assert_eq!(n["eventCount"], 1);
    assert_eq!(n["ownsThread"], false);
    assert_eq!(n["creatorHeart"], false);
    assert_eq!(n["read"], false);

    // Post reply (on someone else's post).
    let other = s(&post(&t, &owner, "owner's post").await["id"]);
    let rid = s(&reply(&t, &author, &other, "@mia look", None).await["id"]);
    let n = mention_notifs(&t, &mia).await;
    assert_eq!(n.len(), 2);
    let n = &n[0];
    assert_eq!(n["mentionIn"], "postReply");
    assert_eq!(n["postId"], other.as_str());
    assert_eq!(n["path"], format!("/p/{other}?reply={rid}"));
    assert_eq!(n["excerpt"], "@mia look");
    assert_eq!(n["game"], Value::Null);
    assert_eq!(n["threadId"], Value::Null);

    // Comment reply: commentId = the mentioning comment, threadId = the root.
    let root = s(&comment(&t, &owner, &gid, "a root", None).await["id"]);
    let cid = s(&comment(&t, &author, &gid, "hey @mia", Some(&root)).await["id"]);
    let n = mention_notifs(&t, &mia).await;
    assert_eq!(n.len(), 3);
    let n = &n[0];
    assert_eq!(n["mentionIn"], "comment");
    assert_eq!(n["game"]["id"], gid.as_str());
    assert_eq!(n["game"]["title"], "Space Dodge");
    assert_eq!(n["commentId"], cid.as_str());
    assert_eq!(n["threadId"], root.as_str());
    assert_eq!(n["postId"], Value::Null);
    assert_eq!(n["path"], format!("/games/{gid}?comment={cid}"));
    assert_eq!(n["excerpt"], "hey @mia");

    // Top-level comment: threadId = itself.
    let top = s(&comment(&t, &author, &gid, "@mia top", None).await["id"]);
    let n = &mention_notifs(&t, &mia).await[0];
    assert_eq!(n["commentId"], top.as_str());
    assert_eq!(n["threadId"], top.as_str());

    // Every other kind has `mentionIn: null`.
    for n in notifs(&t, &owner).await {
        assert_ne!(n["kind"], "mention");
        assert_eq!(n["mentionIn"], Value::Null, "{n}");
    }
    let unread = get_ok(&t, "/api/notifications/unread-count", Some(&mia)).await;
    assert_eq!(unread["unread"], 4);
}

#[tokio::test]
async fn every_item_is_its_own_notification() {
    let t = setup().await;
    let (author, _) = t.register("creator").await;
    let (mia, _) = t.register("mia").await;
    post(&t, &author, "@mia one").await;
    post(&t, &author, "@mia two @mia").await;
    let n = mention_notifs(&t, &mia).await;
    assert_eq!(n.len(), 2);
    assert!(
        n.iter()
            .all(|n| n["eventCount"] == 1 && n["actorCount"] == 1)
    );
}

#[tokio::test]
async fn more_specific_notifications_win() {
    for off in [false, true] {
        let t = setup().await;
        let (author, _) = t.register("creator").await;
        let (pa, _) = t.register("poster").await;
        let (to, _) = t.register("replyto").await;
        let (owner, _) = t.register("owner").await;
        let (root_author, _) = t.register("rootauthor").await;
        if off {
            for (tok, field) in [
                (&pa, "postReplies"),
                (&to, "postReplies"),
                (&owner, "comments"),
                (&root_author, "replies"),
                (&to, "replies"),
            ] {
                let r = put_settings(&t, tok, json!({ field: false })).await;
                assert_eq!(r.status, StatusCode::OK, "{}", r.text());
            }
        }
        let label = format!("settings off: {off}");
        // Post reply: the post's author and the replyTo user get postReply only.
        let pid = s(&post(&t, &pa, "a post").await["id"]);
        let to_reply = s(&reply(&t, &to, &pid, "first", None).await["id"]);
        let r = reply(&t, &author, &pid, "@poster @replyto", Some(&to_reply)).await;
        assert_eq!(names(&r), ["poster", "replyto"]);
        let expect = |k: &[&str]| -> Vec<String> {
            if off {
                Vec::new()
            } else {
                k.iter().map(|s| s.to_string()).collect()
            }
        };
        assert_eq!(kinds(&t, &pa).await, expect(&["postReply"]), "{label}");
        // Top-level comment: the owner gets comment only.
        let gid = game(&t, &owner, "G", true).await;
        let c = comment(&t, &author, &gid, "@owner nice", None).await;
        assert_eq!(names(&c), ["owner"]);
        assert_eq!(kinds(&t, &owner).await, expect(&["comment"]), "{label}");
        // Comment reply: the root's author and the replyTo user get reply only.
        let root = s(&comment(&t, &root_author, &gid, "root", None).await["id"]);
        let mid = s(&comment(&t, &to, &gid, "mid", Some(&root)).await["id"]);
        let c = comment(&t, &author, &gid, "@rootauthor @replyto", Some(&mid)).await;
        assert_eq!(names(&c), ["rootauthor", "replyto"]);
        assert_eq!(kinds(&t, &root_author).await, expect(&["reply"]), "{label}");
        // replyto: postReply (the reply answered theirs) and reply, never mention.
        assert_eq!(
            kinds(&t, &to).await,
            if off {
                Vec::<String>::new()
            } else {
                vec!["postReply".to_string(), "reply".to_string()]
            },
            "{label}"
        );
        for tok in [&pa, &to, &owner, &root_author] {
            assert!(mention_notifs(&t, tok).await.is_empty(), "{label}");
        }
        // The owner mentioned in a reply (not the root author) still gets a mention.
        let c = comment(&t, &author, &gid, "@owner see", Some(&root)).await;
        assert_eq!(names(&c), ["owner"]);
        assert_eq!(mention_notifs(&t, &owner).await.len(), 1, "{label}");
    }
}

#[tokio::test]
async fn comments_on_unpublished_games_are_stored_but_never_notify() {
    let t = setup().await;
    let (owner, _) = t.register("owner").await;
    let (_, mia_id) = t.register("mia").await;
    let gid = game(&t, &owner, "Draft", false).await;
    let c = comment(&t, &owner, &gid, "@mia soon", None).await;
    assert_eq!(names(&c), ["mia"]);
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM comment_mentions WHERE user_id = ?",
            &[&mia_id]
        )
        .await,
        1
    );
    assert_eq!(stored_mentions(&t, &mia_id).await, 0);
}

#[tokio::test]
async fn settings_and_mutes() {
    let t = setup().await;
    let (author, _) = t.register("creator").await;
    let (owner, _) = t.register("owner").await;
    let (mia, mia_id) = t.register("mia").await;
    let gid = game(&t, &owner, "G", true).await;

    // `mentions: false` suppresses only `mention`.
    let r = put_settings(&t, &mia, json!({ "mentions": false })).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json()["mentions"], false);
    let mpid = s(&post(&t, &mia, "mia's post").await["id"]);
    post(&t, &author, "@mia").await;
    reply(&t, &author, &mpid, "@mia hi", None).await;
    assert_eq!(kinds(&t, &mia).await, ["postReply"]);
    put_settings(&t, &mia, json!({ "mentions": true })).await;

    // A game mute suppresses comment mentions on that game.
    let r = empty(
        &t,
        Method::PUT,
        &format!("/api/notifications/mutes/games/{gid}"),
        Some(&mia),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    comment(&t, &author, &gid, "@mia muted", None).await;
    assert_eq!(stored_mentions(&t, &mia_id).await, 0);
    // Post and reply mentions ignore game mutes (even with the game attached).
    let r = t
        .json(
            Method::POST,
            "/api/posts",
            Some(&author),
            json!({ "body": "@mia about G", "gameId": gid }),
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    let opid = s(&post(&t, &owner, "owner post").await["id"]);
    reply(&t, &author, &opid, "@mia reply", None).await;
    assert_eq!(mention_notifs(&t, &mia).await.len(), 2);
    let r = empty(
        &t,
        Method::DELETE,
        &format!("/api/notifications/mutes/games/{gid}"),
        Some(&mia),
    )
    .await;
    assert!(r.status.is_success(), "{}", r.text());

    // A thread mute suppresses comment mentions in that thread, and marks an unread one read.
    let root = s(&comment(&t, &owner, &gid, "root", None).await["id"]);
    let cid = s(&comment(&t, &author, &gid, "@mia in thread", Some(&root)).await["id"]);
    let n = mention_notifs(&t, &mia).await;
    assert_eq!(n[0]["commentId"], cid.as_str());
    assert_eq!(n[0]["read"], false);
    let r = empty(
        &t,
        Method::PUT,
        &format!("/api/notifications/mutes/threads/{root}"),
        Some(&mia),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let n = mention_notifs(&t, &mia).await;
    assert_eq!(n[0]["commentId"], cid.as_str());
    assert_eq!(n[0]["read"], true);
    // The post mentions stay unread.
    assert_eq!(n.iter().filter(|n| n["read"] == false).count(), 2);
    let before = stored_mentions(&t, &mia_id).await;
    comment(&t, &author, &gid, "@mia again", Some(&root)).await;
    assert_eq!(stored_mentions(&t, &mia_id).await, before);
    // Other threads of the game still notify.
    comment(&t, &author, &gid, "@mia elsewhere", None).await;
    assert_eq!(stored_mentions(&t, &mia_id).await, before + 1);
}

#[tokio::test]
async fn settings_endpoint_has_mentions() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let v = get_ok(&t, "/api/notifications/settings", Some(&mia)).await;
    assert_eq!(v["mentions"], true);
    let r = put_settings(&t, &mia, json!({ "mentions": false })).await;
    assert_eq!(r.status, StatusCode::OK);
    let v = get_ok(&t, "/api/notifications/settings", Some(&mia)).await;
    assert_eq!(v["mentions"], false);
    assert_eq!(v["postHearts"], true);
    let r = put_settings(&t, &mia, json!({ "mentions": 1 })).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(r.json()["error"]["message"], "mentions must be a boolean");
    // Other fields leave it alone.
    put_settings(&t, &mia, json!({ "hearts": false })).await;
    let v = get_ok(&t, "/api/notifications/settings", Some(&mia)).await;
    assert_eq!(v["mentions"], false);
}

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

#[tokio::test]
async fn blocks_suppress_mentions_both_ways() {
    let t = setup().await;
    let (a, _) = t.register("author").await;
    let (m, m_id) = t.register("mia").await;
    let (owner, _) = t.register("owner").await;
    let gid = game(&t, &owner, "G", true).await;
    for (blocker, target) in [(&m, "author"), (&a, "mia")] {
        block(&t, blocker, target).await;
        // Never refused, stored and linked, no notification.
        let p = post(&t, &a, "hi @mia").await;
        assert_eq!(names(&p), ["mia"]);
        let opid = s(&post(&t, &owner, "x").await["id"]);
        let r = reply(&t, &a, &opid, "@mia", None).await;
        assert_eq!(names(&r), ["mia"]);
        let c = comment(&t, &a, &gid, "@mia", None).await;
        assert_eq!(names(&c), ["mia"]);
        assert_eq!(stored_mentions(&t, &m_id).await, 0, "{target}");
        unblock(&t, blocker, target).await;
    }
    // After unblocking, a new mention notifies.
    post(&t, &a, "hi again @mia").await;
    assert_eq!(mention_notifs(&t, &m).await.len(), 1);
    // Blocking deletes the existing mention from the blocked user.
    block(&t, &m, "author").await;
    assert_eq!(stored_mentions(&t, &m_id).await, 0);
    unblock(&t, &m, "author").await;
    assert!(mention_notifs(&t, &m).await.is_empty());
}

// ---------------------------------------------------------------------------
// Deletion
// ---------------------------------------------------------------------------

#[tokio::test]
async fn deleting_the_item_withdraws_its_mentions() {
    let t = admin_app().await;
    let (boss, _) = t.register("boss").await;
    let (author, _) = t.register("creator").await;
    let (owner, _) = t.register("owner").await;
    let (mia, mia_id) = t.register("mia").await;
    let gid = game(&t, &owner, "G", true).await;
    let read_all = |t: &TestApp| {
        let db = t.state.db.clone();
        let id = mia_id.clone();
        async move {
            sqlx::query("UPDATE notifications SET read_at = '2026-01-01T00:00:00.000Z' WHERE recipient_id = ?")
                .bind(id)
                .execute(&db)
                .await
                .unwrap();
        }
    };

    // Posts: author delete (unread), admin delete (read).
    for (deleter, read) in [(&author, false), (&boss, true)] {
        let pid = s(&post(&t, &author, "@mia").await["id"]);
        assert_eq!(stored_mentions(&t, &mia_id).await, 1);
        if read {
            read_all(&t).await;
        }
        delete_ok(&t, deleter, &format!("/api/posts/{pid}")).await;
        assert_eq!(stored_mentions(&t, &mia_id).await, 0, "post read {read}");
    }
    // A post's reply mentions go with the post.
    let opid = s(&post(&t, &owner, "x").await["id"]);
    reply(&t, &author, &opid, "@mia", None).await;
    assert_eq!(stored_mentions(&t, &mia_id).await, 1);
    delete_ok(&t, &owner, &format!("/api/posts/{opid}")).await;
    assert_eq!(stored_mentions(&t, &mia_id).await, 0);

    // Replies: the reply's author, the post's author.
    let opid = s(&post(&t, &owner, "y").await["id"]);
    for (deleter, read) in [(&author, false), (&owner, true)] {
        let rid = s(&reply(&t, &author, &opid, "@mia", None).await["id"]);
        assert_eq!(stored_mentions(&t, &mia_id).await, 1);
        if read {
            read_all(&t).await;
        }
        delete_ok(&t, deleter, &format!("/api/post-replies/{rid}")).await;
        assert_eq!(stored_mentions(&t, &mia_id).await, 0, "reply read {read}");
    }

    // Comments: the author, the owner, an admin; top-level and replies.
    let root = s(&comment(&t, &owner, &gid, "root", None).await["id"]);
    for (deleter, read, parent) in [
        (&author, false, None),
        (&owner, true, None),
        (&boss, false, Some(root.as_str())),
        (&author, true, Some(root.as_str())),
    ] {
        let cid = s(&comment(&t, &author, &gid, "@mia", parent).await["id"]);
        assert_eq!(stored_mentions(&t, &mia_id).await, 1);
        if read {
            read_all(&t).await;
        }
        delete_ok(&t, deleter, &format!("/api/comments/{cid}")).await;
        assert_eq!(
            stored_mentions(&t, &mia_id).await,
            0,
            "comment read {read} parent {parent:?}"
        );
    }
    // A thread root delete removes the mentions in its replies.
    comment(&t, &author, &gid, "@mia in reply", Some(&root)).await;
    assert_eq!(stored_mentions(&t, &mia_id).await, 1);
    delete_ok(&t, &owner, &format!("/api/comments/{root}")).await;
    assert_eq!(stored_mentions(&t, &mia_id).await, 0);
    assert!(mention_notifs(&t, &mia).await.is_empty());
    // Mention rows cascade with their items.
    assert_eq!(
        count(
            &t,
            "SELECT (SELECT COUNT(*) FROM post_mentions) \
             + (SELECT COUNT(*) FROM post_reply_mentions) \
             + (SELECT COUNT(*) FROM comment_mentions)",
            &[]
        )
        .await,
        0
    );
}

// ---------------------------------------------------------------------------
// Limit::MentionNotify
// ---------------------------------------------------------------------------

#[tokio::test]
async fn mention_notify_limit_skips_without_429() {
    let t = setup_with(|c| c.rate_limit = true).await;
    let (author, _) = t.register("creator").await;
    let mut ids = Vec::new();
    for name in ["aaa", "bbb", "ccc", "ddd", "eee", "fff"] {
        ids.push(t.register(name).await.1);
    }
    let total = |t: &TestApp| {
        let db = t.state.db.clone();
        async move {
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM notifications WHERE kind = 'mention'",
            )
            .fetch_one(&db)
            .await
            .unwrap()
        }
    };
    // 10 posts (the Limit::Post bucket) x 5 mentions = 50 notifications.
    for i in 0..10 {
        let p = post(&t, &author, &format!("#{i} @aaa @bbb @ccc @ddd @eee")).await;
        assert_eq!(names(&p).len(), 5);
    }
    assert_eq!(total(&t).await, 50);
    // The 51st in the hour: stored and linked (201), not notified.
    let pid = s(&post_as_reply_target(&t).await);
    let r = reply(&t, &author, &pid, "@fff hello", None).await;
    assert_eq!(names(&r), ["fff"]);
    assert_eq!(total(&t).await, 50);
    assert_eq!(stored_mentions(&t, &ids[5]).await, 0);
    // After the window it is written again.
    t.clock.advance(Duration::from_secs(3600));
    reply(&t, &author, &pid, "@fff again", None).await;
    assert_eq!(stored_mentions(&t, &ids[5]).await, 1);
    assert_eq!(total(&t).await, 51);
}

/// A post by a fresh user, for replies (the author's Limit::Post bucket is empty).
async fn post_as_reply_target(t: &TestApp) -> Value {
    let (other, _) = t.register("target").await;
    post(t, &other, "reply here").await["id"].clone()
}

// ---------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------

fn suggestion_names(v: &Value) -> Vec<(String, bool)> {
    v["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| (s(&i["user"]["username"]), i["following"].as_bool().unwrap()))
        .collect()
}

#[tokio::test]
async fn suggestions_rules_and_order() {
    let t = setup().await;
    // The caller sorts between `mia` and `mia_a` ("0" < "_").
    let (me, _) = t.register("mia0").await;
    for name in [
        "mia_h", "mia_a", "mia", "mia_b", "mia_c", "mia_d", "mia_e", "mia_f", "mia_g", "mib",
    ] {
        t.register(name).await;
    }
    follow(&t, &me, "mia_g").await;
    follow(&t, &me, "mia_c").await;
    follow(&t, &me, "mib").await;

    assert_eq!(
        t.get("/api/mention-suggestions?q=mi", None).await.status,
        StatusCode::UNAUTHORIZED
    );
    for bad in [
        "",
        "?q=",
        "?q=aaaaaaaaaaaaaaaaaaaaaaaaa",
        "?q=mi-a",
        "?q=mi%20a",
        "?q=%C3%BC",
        "?q=%40",
    ] {
        let r = t
            .get(&format!("/api/mention-suggestions{bad}"), Some(&me))
            .await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST, "{bad}: {}", r.text());
        assert_eq!(r.error_code(), "bad_request");
        assert_eq!(
            r.json()["error"]["message"],
            "q must be 1-24 letters, digits or underscores"
        );
    }

    let want: Vec<(String, bool)> = [
        ("mia", false),
        ("mia_c", true),
        ("mia_g", true),
        ("mia_a", false),
        ("mia_b", false),
        ("mia_d", false),
        ("mia_e", false),
        ("mia_f", false),
    ]
    .iter()
    .map(|(n, f)| (n.to_string(), *f))
    .collect();
    for q in ["mia", "MIA", "%40mia", "%40Mia"] {
        let v = get_ok(&t, &format!("/api/mention-suggestions?q={q}"), Some(&me)).await;
        assert_eq!(suggestion_names(&v), want, "{q}");
    }
    // A whole UserRef and nothing else.
    let v = get_ok(&t, "/api/mention-suggestions?q=mib", Some(&me)).await;
    let item = &v["items"][0];
    let keys = |o: &Value| {
        let mut k: Vec<String> = o.as_object().unwrap().keys().cloned().collect();
        k.sort();
        k
    };
    assert_eq!(keys(item), ["following", "user"]);
    assert_eq!(
        keys(&item["user"]),
        ["avatarUrl", "displayName", "id", "username"]
    );
    assert_eq!(suggestion_names(&v), [("mib".to_string(), true)]);
    // "mi": no exact match; followed first by name, then others; at most 8; never the caller.
    let v = get_ok(&t, "/api/mention-suggestions?q=mi", Some(&me)).await;
    let got = suggestion_names(&v);
    assert_eq!(got.len(), 8);
    assert_eq!(
        got[..3],
        [
            ("mia_c".to_string(), true),
            ("mia_g".to_string(), true),
            ("mib".to_string(), true)
        ]
    );
    assert_eq!(got[3], ("mia".to_string(), false));
    assert!(got.iter().all(|(n, _)| n != "mia0"));
    // Display names are not matched.
    let r = t
        .json(
            Method::PATCH,
            "/api/users/me",
            Some(&me),
            json!({ "displayName": "zz top" }),
        )
        .await;
    assert!(r.status.is_success(), "{}", r.text());
    let v = get_ok(&t, "/api/mention-suggestions?q=zz", Some(&me)).await;
    assert!(suggestion_names(&v).is_empty());

    // Blocks in either direction remove users.
    block(&t, &me, "mia").await;
    let (mia_c, _) = login(&t, "mia_c").await;
    block(&t, &mia_c, "mia0").await;
    let v = get_ok(&t, "/api/mention-suggestions?q=mia", Some(&me)).await;
    let got: Vec<String> = suggestion_names(&v).into_iter().map(|(n, _)| n).collect();
    assert_eq!(
        got,
        [
            "mia_g", "mia_a", "mia_b", "mia_d", "mia_e", "mia_f", "mia_h"
        ]
    );
    // ...and the blocked users don't see the caller either.
    let (mia, _) = login(&t, "mia").await;
    let v = get_ok(&t, "/api/mention-suggestions?q=mia0", Some(&mia)).await;
    assert!(suggestion_names(&v).is_empty());
    let v = get_ok(&t, "/api/mention-suggestions?q=mia0", Some(&mia_c)).await;
    assert!(suggestion_names(&v).is_empty());
}

async fn login(t: &TestApp, username: &str) -> (String, String) {
    let r = t
        .json(
            Method::POST,
            "/api/auth/login",
            None,
            json!({ "login": username, "password": "password123" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let v = r.json();
    (s(&v["token"]), s(&v["user"]["id"]))
}

#[tokio::test]
async fn suggestions_have_their_own_bucket() {
    let t = setup_with(|c| c.rate_limit = true).await;
    let (me, _) = t.register("mia0").await;
    for i in 0..120 {
        let r = t.get("/api/mention-suggestions?q=mi", Some(&me)).await;
        assert_eq!(r.status, StatusCode::OK, "#{i}: {}", r.text());
    }
    let r = t.get("/api/mention-suggestions?q=mi", Some(&me)).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(r.error_code(), "rate_limited");
    assert!(r.header("retry-after").parse::<u64>().unwrap() >= 1);
    // Charged before `q` is checked.
    let r = t.get("/api/mention-suggestions?q=", Some(&me)).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
    // Separate from Limit::Search.
    let r = t.get("/api/search/people?q=mia", Some(&me)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    t.clock.advance(Duration::from_secs(60));
    let r = t.get("/api/mention-suggestions?q=mi", Some(&me)).await;
    assert_eq!(r.status, StatusCode::OK);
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
    follows: u32,
    /// Follows of `u000000` (`u000001`..).
    viewer_follows: u32,
    posts: u32,
    replies: u32,
    comments: u32,
    /// Rows per mention table.
    mentions: u32,
    blocks: u32,
}

/// Users `u%06d` (`user{i}`), games, follows (`u000000` follows `viewer_follows` users), posts with
/// `postCreated` events, replies (spread over the first 1,000 posts), comments (top-level on the
/// first 100 games, every 4th a reply to an earlier root), mention rows and blocks.
async fn populate(db: &sqlx::SqlitePool, sc: Scale) {
    let Scale {
        users,
        games,
        follows,
        viewer_follows,
        posts,
        replies,
        comments,
        mentions,
        blocks,
    } = sc;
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
             SELECT 'g' || i, printf('u%06d', i % {users}), printf('Game %d', i), '', \
                    'main.js', 800, 600, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', \
                    '2026-01-01T00:00:00.000Z', 1, 0, '[]', '' FROM n",
            games - 1
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < {viewer_follows}) \
             INSERT INTO follows (follower_id, followee_id, created_at) \
             SELECT 'u000000', printf('u%06d', i), '2026-01-01T00:00:00.000Z' FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) \
             SELECT printf('u%06d', 1 + i % ({users} - 1)), printf('u%06d', (i * 13 + 5) % {users}), \
                    '2026-01-01T00:00:00.000Z' \
             FROM n WHERE (i * 13 + 5) % {users} <> 1 + i % ({users} - 1)",
            follows - viewer_follows - 1
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT OR IGNORE INTO user_blocks (blocker_id, blocked_id, created_at) \
             SELECT printf('u%06d', i % {users}), printf('u%06d', (i * 7919 + 17) % {users}), \
                    '2026-02-01T00:00:00.000Z' \
             FROM n WHERE i % {users} <> (i * 7919 + 17) % {users}",
            blocks - 1
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO posts (id, author_id, body, created_at) \
             SELECT 'p' || i, printf('u%06d', i % {users}), 'hello @user' || (i % 97), \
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
    // Replies: 200 on each of the first posts (the thread cap), then spread.
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO post_replies (id, post_id, author_id, body, created_at) \
             SELECT 'r' || i, 'p' || (i / 200), printf('u%06d', (i * 3) % {users}), \
                    'reply @user' || (i % 89), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-05-01', '+' || i || ' seconds') \
             FROM n",
            replies - 1
        ),
    )
    .await;
    // Comments: roots `c{i}` for i % 4 <> 3 on game i % 100; every 4th a reply to `c{i-1}`.
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO comments (id, game_id, user_id, body, created_at, parent_id) \
             SELECT 'c' || i, 'g' || ((CASE WHEN i % 4 = 3 THEN i - 1 ELSE i END) % 100), \
                    printf('u%06d', (i * 7) % {users}), 'nice @user' || (i % 83), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-05-01', '+' || i || ' seconds'), \
                    CASE WHEN i % 4 = 3 THEN 'c' || (i - 1) END \
             FROM n",
            comments - 1
        ),
    )
    .await;
    for (table, key, prefix, items) in [
        ("post_mentions", "post_id", "p", posts),
        ("post_reply_mentions", "reply_id", "r", replies),
        ("comment_mentions", "comment_id", "c", comments),
    ] {
        exec_db(
            db,
            &format!(
                "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
                 INSERT OR IGNORE INTO {table} ({key}, user_id, position) \
                 SELECT '{prefix}' || ((i * 37) % {items}), \
                        printf('u%06d', (i * 31 + 7 + (i / {items}) * 1013) % {users}), \
                        (i / {items}) % 5 \
                 FROM n",
                mentions - 1
            ),
        )
        .await;
    }
    analyze_full(db).await;
}

/// No `SCAN` of the F046 tables (or `users`, `follows`, `user_blocks`), under their names or
/// the given aliases.
#[track_caller]
fn no_scan(plan: &[String], aliases: &[&str], label: &str) {
    let tables = [
        "users",
        "follows",
        "user_blocks",
        "post_mentions",
        "post_reply_mentions",
        "comment_mentions",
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

/// The position of the first plan line containing `want`.
#[track_caller]
fn position(plan: &[String], want: &str, label: &str) -> usize {
    plan.iter()
        .position(|d| d.contains(want))
        .unwrap_or_else(|| panic!("{label}: want {want}: {plan:?}"))
}

const PK_PAIR: &str = "sqlite_autoindex_user_blocks_1 (blocker_id=? AND blocked_id=?)";

/// With `ANALYZE` (STAT4 when compiled in) statistics present, every F046 statement reaches its
/// tables through the named indexes, on a connection opened after `ANALYZE` and on one opened
/// (and used) before it.
#[tokio::test]
async fn f046_query_plans_with_statistics() {
    let t = setup().await;
    let db = &t.state.db;
    let mut stale = stats_conn(&t).await;
    let _: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM post_mentions")
        .fetch_one(&mut stale)
        .await
        .unwrap();
    populate(
        db,
        Scale {
            users: 5000,
            games: 200,
            follows: 30000,
            viewer_follows: 2000,
            posts: 20000,
            replies: 40000,
            comments: 40000,
            mentions: 30000,
            blocks: 2000,
        },
    )
    .await;
    for (table, want) in [
        ("users", 5000),
        ("posts", 20000),
        ("post_replies", 40000),
        ("comments", 40000),
    ] {
        assert_eq!(
            count(&t, &format!("SELECT COUNT(*) FROM {table}"), &[]).await,
            want,
            "{table}"
        );
    }
    for table in ["post_mentions", "post_reply_mentions", "comment_mentions"] {
        let n = count(&t, &format!("SELECT COUNT(*) FROM {table}"), &[]).await;
        assert!(n >= 29_000, "{table}: {n}");
    }
    assert!(count(&t, "SELECT COUNT(*) FROM follows", &[]).await >= 29_000);
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM follows WHERE follower_id = 'u000000'",
            &[]
        )
        .await,
        2000
    );
    assert!(count(&t, "SELECT COUNT(*) FROM user_blocks", &[]).await >= 1900);
    let mut fresh = stats_conn(&t).await;
    let stat1: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_stat1")
        .fetch_one(&mut fresh)
        .await
        .unwrap();
    assert!(stat1 > 0, "statistics present");

    let old_mark_read = webgame_server::notifications::MUTE_THREAD_MARK_READ_SQL
        .replace("('reply', 'pinned', 'mention')", "('reply', 'pinned')");
    assert_ne!(
        old_mark_read,
        webgame_server::notifications::MUTE_THREAD_MARK_READ_SQL
    );
    for (when, conn) in [("after", &mut fresh), ("before", &mut stale)] {
        // Inserts: json_each first, then users by username_lower.
        for (sql, id) in [
            (POST_MENTIONS_INSERT_SQL, "p1"),
            (REPLY_MENTIONS_INSERT_SQL, "r1"),
            (COMMENT_MENTIONS_INSERT_SQL, "c1"),
        ] {
            for cands in [
                r#"["user1","user2","nobody","user4999","x_y"]"#,
                r#"["user7"]"#,
            ] {
                let label = format!("insert {id} {cands}, opened {when}");
                let plan = plan_of(conn, sql, &[B::S(id), B::S(cands)]).await;
                let j = position(&plan, "SCAN j", &label);
                let u = position(
                    &plan,
                    "SEARCH u USING INDEX sqlite_autoindex_users_2 (username_lower=?)",
                    &label,
                );
                assert!(j < u, "{label}: {plan:?}");
                no_scan(&plan, &["u"], &label);
            }
        }
        // Read batches.
        for (sql, index, ids) in [
            (
                POST_MENTIONS_FOR_SQL,
                "SEARCH m USING INDEX sqlite_autoindex_post_mentions_1 (post_id=?)",
                r#"["p1","p2","p19999","nope"]"#,
            ),
            (
                REPLY_MENTIONS_FOR_SQL,
                "SEARCH m USING INDEX sqlite_autoindex_post_reply_mentions_1 (reply_id=?)",
                r#"["r1","r2","r39999"]"#,
            ),
            (
                COMMENT_MENTIONS_FOR_SQL,
                "SEARCH m USING INDEX sqlite_autoindex_comment_mentions_1 (comment_id=?)",
                r#"["c1","c3","c39999"]"#,
            ),
        ] {
            let label = format!("for {ids}, opened {when}");
            let plan = plan_of(conn, sql, &[B::S(ids)]).await;
            let m = position(&plan, index, &label);
            let u = position(
                &plan,
                "SEARCH u USING INDEX sqlite_autoindex_users_1 (id=?)",
                &label,
            );
            assert!(m < u, "{label}: {plan:?}");
            no_scan(&plan, &["m", "u"], &label);
        }
        // Suggestions.
        for (viewer, q) in [
            ("u000000", "user1"),
            ("u000000", "u"),
            ("u004321", "user49"),
        ] {
            let upper = format!("{q}~");
            let label = format!("suggest {viewer} {q}, opened {when}");
            let binds = [B::S(viewer), B::S(q), B::S(&upper), B::I(8)];
            let plan = plan_of(conn, SUGGEST_FOLLOWED_SQL, &binds).await;
            contains(&plan, "sqlite_autoindex_follows_1 (follower_id=?)", &label);
            contains(
                &plan,
                "SEARCH u USING INDEX sqlite_autoindex_users_1 (id=?)",
                &label,
            );
            assert_eq!(
                plan.iter().filter(|d| d.contains(PK_PAIR)).count(),
                2,
                "followed {label}: {plan:?}"
            );
            no_scan(&plan, &["f", "u", "bl", "bk"], &label);
            let binds = [B::S(viewer), B::S(q), B::S(&upper), B::I(16)];
            let plan = plan_of(conn, SUGGEST_OTHERS_SQL, &binds).await;
            contains(
                &plan,
                "SEARCH u USING INDEX sqlite_autoindex_users_2 (username_lower>? AND username_lower<?)",
                &label,
            );
            assert_eq!(
                plan.iter().filter(|d| d.contains(PK_PAIR)).count(),
                2,
                "others {label}: {plan:?}"
            );
            assert!(
                !has(&plan, |d| d.contains("TEMP B-TREE")),
                "others {label}: {plan:?}"
            );
            no_scan(&plan, &["u", "bl", "bk"], &label);
        }
        // The thread mute's mark-read keeps its plan.
        let binds = [
            B::S("u000001"),
            B::S("c0"),
            B::S("2026-06-01T00:00:00.000Z"),
            B::S("g0"),
        ];
        let new = plan_of(
            conn,
            webgame_server::notifications::MUTE_THREAD_MARK_READ_SQL,
            &binds,
        )
        .await;
        let old = plan_of(conn, &old_mark_read, &binds).await;
        assert_eq!(new, old, "mark-read, opened {when}");
        assert!(
            !has(&new, |d| d.starts_with("SCAN notifications")),
            "{new:?}"
        );
    }

    // The batches agree with a plain reading.
    let got = webgame_server::mentions::for_posts(db, &["p1".into(), "p2".into(), "p1".into()])
        .await
        .unwrap();
    for pid in ["p1", "p2"] {
        let plain: Vec<String> = sqlx::query_scalar(
            "SELECT u.username FROM post_mentions m JOIN users u ON u.id = m.user_id \
             WHERE m.post_id = ? ORDER BY m.position",
        )
        .bind(pid)
        .fetch_all(db)
        .await
        .unwrap();
        let batch: Vec<String> = got
            .get(pid)
            .map(|v| v.iter().map(|u| u.username.clone()).collect())
            .unwrap_or_default();
        assert_eq!(batch, plain, "{pid}");
    }
}

/// Mean end-to-end time of `runs` requests; each must answer `expect`.
#[allow(clippy::too_many_arguments)]
async fn time_req(
    router: &axum::Router,
    state: &webgame_server::AppState,
    method: Method,
    uris: &[String],
    tok: &str,
    bodies: Option<&[Value]>,
    expect: StatusCode,
) -> (Duration, Value) {
    use http_body_util::BodyExt;
    use tower::ServiceExt;
    let mut total = Duration::ZERO;
    let mut last = Value::Null;
    for (k, uri) in uris.iter().enumerate() {
        let mut req = axum::http::Request::builder()
            .method(method.clone())
            .uri(uri.as_str())
            .header("authorization", format!("Bearer {tok}"));
        let payload = match bodies {
            Some(b) => {
                req = req.header("content-type", "application/json");
                axum::body::Body::from(serde_json::to_vec(&b[k % b.len()]).unwrap())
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

/// F046 cost at the F036 scale (20,000 users, 300,000 posts) plus 300,000 replies, 300,000
/// comments, 600,000 mention rows over the three tables and a viewer following 5,000 users. Each
/// request must average under 1 s. Run on demand:
/// `cargo test --release --test f046 -- --ignored --nocapture f046_cost`.
#[tokio::test]
#[ignore]
async fn f046_cost() {
    let budget = Duration::from_secs(1);
    let t = setup().await;
    let start = Instant::now();
    let db = &t.state.db;
    populate(
        db,
        Scale {
            users: 20000,
            games: 2000,
            follows: 60000,
            viewer_follows: 5000,
            posts: 300000,
            replies: 300000,
            comments: 300000,
            mentions: 200000,
            blocks: 20000,
        },
    )
    .await;
    // The viewer (`u000000`) signs in as `viewer`: rename it and give it a password.
    let (_, tmp_id) = t.register("viewer").await;
    let hash: String = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = ?")
        .bind(&tmp_id)
        .fetch_one(db)
        .await
        .unwrap();
    exec(&t, "DELETE FROM users WHERE id = ?", &[&tmp_id]).await;
    exec(
        &t,
        "UPDATE users SET username = 'viewer', username_lower = 'viewer', \
         email = 'viewer@example.com', email_lower = 'viewer@example.com', password_hash = ? \
         WHERE id = 'u000000'",
        &[&hash],
    )
    .await;
    // 50 `mention` notifications for the viewer.
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 50) \
         INSERT INTO notifications (recipient_id, kind, group_key, post_id, created_at, updated_at) \
         SELECT 'u000000', 'mention', 'mention:post:p' || i, 'p' || i, \
                '2026-03-01T00:00:00.000Z', \
                strftime('%Y-%m-%dT%H:%M:%fZ', '2026-03-01', '+' || i || ' seconds') FROM n",
    )
    .await;
    exec_db(
        db,
        "INSERT INTO notification_events (notification_id, actor_id, created_at) \
         SELECT id, 'u000001', updated_at FROM notifications WHERE recipient_id = 'u000000'",
    )
    .await;
    // A user `mia` (exact match for the suggestion) and five mention targets.
    exec_db(
        db,
        "UPDATE users SET username = 'mia', username_lower = 'mia' WHERE id = 'u000003'",
    )
    .await;
    analyze_full(db).await;
    println!("populate + ANALYZE: {:?}", start.elapsed());
    let mention_rows = count(
        &t,
        "SELECT (SELECT COUNT(*) FROM post_mentions) + (SELECT COUNT(*) FROM post_reply_mentions) \
         + (SELECT COUNT(*) FROM comment_mentions)",
        &[],
    )
    .await;
    println!(
        "users {}, posts {}, replies {}, comments {}, mention rows {mention_rows}, viewer follows {}",
        count(&t, "SELECT COUNT(*) FROM users", &[]).await,
        count(&t, "SELECT COUNT(*) FROM posts", &[]).await,
        count(&t, "SELECT COUNT(*) FROM post_replies", &[]).await,
        count(&t, "SELECT COUNT(*) FROM comments", &[]).await,
        count(
            &t,
            "SELECT COUNT(*) FROM follows WHERE follower_id = 'u000000'",
            &[]
        )
        .await,
    );
    assert!(mention_rows >= 590_000, "{mention_rows}");

    let (viewer, _) = login(&t, "viewer").await;
    let runs = 20;
    let router = t.router.clone();
    let state = t.state.clone();
    let get = |uri: String| {
        let uris = repeat(&uri, runs);
        let tok = viewer.clone();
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
    let (sa, v) = get("/api/mention-suggestions?q=a".into()).await;
    assert!(v["items"].as_array().unwrap().is_empty());
    let (su, v) = get("/api/mention-suggestions?q=user1".into()).await;
    assert_eq!(v["items"].as_array().unwrap().len(), 8);
    let (smia, v) = get("/api/mention-suggestions?q=mia".into()).await;
    assert_eq!(v["items"][0]["user"]["username"], "mia");
    let (notif_page, v) = get("/api/notifications?limit=50".into()).await;
    let items = v["items"].as_array().unwrap();
    assert_eq!(items.len(), 50);
    assert!(items.iter().all(|n| n["mentionIn"] == "post"));
    let (feed, v) = get("/api/feed?limit=50".into()).await;
    assert_eq!(v["items"].as_array().unwrap().len(), 50);
    println!(
        "suggestions a: {sa:?}; user1: {su:?}; mia: {smia:?}; notifications (50 mention): \
         {notif_page:?}; feed (50): {feed:?}"
    );
    results.extend([
        ("suggest a".to_string(), sa),
        ("suggest user1".to_string(), su),
        ("suggest mia".to_string(), smia),
        ("notifications".to_string(), notif_page),
        ("feed".to_string(), feed),
    ]);

    // The three pages, with mention rows and then without.
    let pages = [
        ("profile posts (20)", "/api/users/user7/posts?perPage=20"),
        ("thread (200)", "/api/posts/p3/replies?perPage=200"),
        // g6: roots `c{i}` (i % 100 = 6) with one reply each (`i % 100 = 7`).
        ("comments page", "/api/games/g6/comments"),
    ];
    let mut with: Vec<Duration> = Vec::new();
    for (label, uri) in pages {
        let (d, v) = get(uri.to_string()).await;
        if label.starts_with("thread") {
            assert_eq!(v["items"].as_array().unwrap().len(), 200);
        }
        assert!(
            v["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|i| !i["mentions"].as_array().unwrap().is_empty()),
            "{label}: no mentions in the page"
        );
        with.push(d);
        results.push((label.to_string(), d));
    }

    // Creating a post with 5 mentions (store and notify).
    let bodies: Vec<Value> = (0..runs)
        .map(|i| json!({ "body": format!("#{i} @user11 @user12 @user13 @user14 @user15") }))
        .collect();
    let (create, v) = time_req(
        &router,
        &state,
        Method::POST,
        &repeat("/api/posts", runs),
        &viewer,
        Some(&bodies),
        StatusCode::CREATED,
    )
    .await;
    assert_eq!(v["mentions"].as_array().unwrap().len(), 5);
    results.push(("create post with 5 mentions".to_string(), create));
    println!("create post (5 mentions, store + notify): {create:?}");

    exec_db(db, "DELETE FROM post_mentions").await;
    exec_db(db, "DELETE FROM post_reply_mentions").await;
    exec_db(db, "DELETE FROM comment_mentions").await;
    for ((label, uri), w) in pages.iter().zip(&with) {
        let (d, _) = get(uri.to_string()).await;
        println!("{label}: with mention rows {w:?}, without {d:?}");
    }
    for (label, d) in results {
        assert!(d < budget, "{label}: {d:?}");
    }
}
