//! F057: edit comments (docs/API.md § F057 additions, docs/ARCHITECTURE.md § F057 additions,
//! spec `docs/features/F055-saved-posts-and-comment-edits.md` Part B and § 6).

mod common;
/// `f057_cost` (`#[ignore]`).
#[path = "f057/cost.rs"]
mod cost;
/// The `f040_cost` scale and timing helpers (its own `f040_cost` test is compiled in too, as
/// `f040_cost::f040_cost`; `--ignored f057_cost` doesn't select it).
#[path = "f040/cost.rs"]
mod f040_cost;
/// The `f053_cost` scale additions (its `f053_cost` test is compiled in too).
#[path = "f053/cost.rs"]
mod f053_cost;

use std::time::Duration;

use axum::http::{Method, StatusCode};
use chrono::Utc;
use common::*;
use serde_json::{Value, json};
use webgame_server::ratelimit::Limit;
use webgame_server::routes::comments::{can_edit_comment, comment_edit_locked_out};
use webgame_server::routes::posts::edit_cutoff;

const WINDOW: &str = "Comments can be edited for 24 hours after posting";
const CONFLICT: &str = "This comment was changed somewhere else. Close the editor and try again.";
const FORBIDDEN: &str = "You do not have permission to do that";
const BLOCKED: &str = "You can't interact with this user";
const LOCKED: &str = "This thread is locked";
const OFF: &str = "Comments are turned off for this game";
const LEN: &str = "Comment must be 1-2000 characters";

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

async fn ok_empty(t: &TestApp, method: Method, uri: &str, tok: &str) {
    let r = empty(t, method, uri, Some(tok)).await;
    assert!(r.status.is_success(), "{uri}: {} {}", r.status, r.text());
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

#[track_caller]
fn assert_422(r: &Resp, message: &str) {
    assert_error(r, StatusCode::UNPROCESSABLE_ENTITY, "validation", message);
}

#[track_caller]
fn ok(r: &Resp) -> Value {
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    r.json()
}

async fn created(t: &TestApp, tok: &str, uri: &str, body: Value) -> Value {
    let r = t.json(Method::POST, uri, Some(tok), body).await;
    assert_eq!(r.status, StatusCode::CREATED, "{uri}: {}", r.text());
    r.json()
}

/// A published game of `tok`'s; returns its id.
async fn game(t: &TestApp, tok: &str) -> String {
    s(&t.create_game(tok, "Fox Run", "", true).await["id"])
}

/// A comment (a reply when `parent` is set); returns the `Comment`.
async fn comment(t: &TestApp, tok: &str, gid: &str, body: &str, parent: Option<&str>) -> Value {
    created(
        t,
        tok,
        &format!("/api/games/{gid}/comments"),
        json!({ "body": body, "parentId": parent }),
    )
    .await
}

async fn patch(t: &TestApp, tok: Option<&str>, cid: &str, body: Value) -> Resp {
    t.json(Method::PATCH, &format!("/api/comments/{cid}"), tok, body)
        .await
}

async fn edit_ok(t: &TestApp, tok: &str, cid: &str, body: Value) -> Value {
    ok(&patch(t, Some(tok), cid, body).await)
}

fn stamp_ago(d: chrono::Duration) -> String {
    (Utc::now() - d).to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

async fn backdate(t: &TestApp, cid: &str, d: chrono::Duration) {
    exec(
        t,
        "UPDATE comments SET created_at = ? WHERE id = ?",
        &[&stamp_ago(d), cid],
    )
    .await;
}

async fn settings(t: &TestApp, tok: &str, gid: &str, mode: &str, slow: i64) {
    let r = t
        .json(
            Method::PUT,
            &format!("/api/games/{gid}/comment-settings"),
            Some(tok),
            json!({ "mode": mode, "slowModeSecs": slow }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
}

async fn list(t: &TestApp, gid: &str, tok: Option<&str>) -> Value {
    get_ok(t, &format!("/api/games/{gid}/comments"), tok).await
}

/// Every comment of a list page (pinned, roots and their previews).
fn all_comments(page: &Value) -> Vec<Value> {
    let mut out = Vec::new();
    let mut threads: Vec<&Value> = page["items"].as_array().unwrap().iter().collect();
    if page["pinned"].is_object() {
        threads.push(&page["pinned"]);
    }
    for th in threads {
        out.push(th.clone());
        for r in th["replies"].as_array().unwrap() {
            out.push(r.clone());
        }
    }
    out
}

fn find(page: &Value, id: &str) -> Value {
    all_comments(page)
        .into_iter()
        .find(|c| c["id"] == id)
        .unwrap_or_else(|| panic!("no {id}: {page}"))
}

fn names(v: &Value) -> Vec<String> {
    v["mentions"]
        .as_array()
        .unwrap_or_else(|| panic!("no mentions: {v}"))
        .iter()
        .map(|u| s(&u["username"]))
        .collect()
}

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

async fn stored_mentions(t: &TestApp, recipient: &str) -> i64 {
    count(
        t,
        "SELECT COUNT(*) FROM notifications WHERE recipient_id = ? AND kind = 'mention'",
        &[recipient],
    )
    .await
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

async fn admin_app() -> TestApp {
    setup_with(|c| c.admin_usernames = vec!["boss".into()]).await
}

// ---------------------------------------------------------------------------
// Unit: `canEdit`
// ---------------------------------------------------------------------------

#[test]
fn can_edit_comment_rules() {
    let now = Utc::now();
    let cutoff = edit_cutoff(now);
    let stamp =
        |d: chrono::Duration| (now - d).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let fresh = stamp(chrono::Duration::hours(23) + chrono::Duration::minutes(59));
    let old = stamp(chrono::Duration::hours(24) + chrono::Duration::seconds(1));
    let open = comment_edit_locked_out(false, false, "on", false);
    assert!(!open);
    // The window.
    assert!(can_edit_comment(Some("a"), "a", &fresh, &cutoff, open));
    assert!(!can_edit_comment(Some("a"), "a", &old, &cutoff, open));
    // Only the author; never anonymous.
    assert!(!can_edit_comment(Some("b"), "a", &fresh, &cutoff, open));
    assert!(!can_edit_comment(None, "a", &fresh, &cutoff, open));
    // Mode `off`, not exempt → false; `repliesOnly` doesn't refuse.
    assert!(comment_edit_locked_out(false, false, "off", false));
    assert!(!comment_edit_locked_out(false, false, "repliesOnly", false));
    // A locked thread (the root's lock, for the root and its replies alike) → false.
    assert!(comment_edit_locked_out(false, false, "on", true));
    assert!(!can_edit_comment(
        Some("a"),
        "a",
        &fresh,
        &cutoff,
        comment_edit_locked_out(false, false, "on", true)
    ));
    // The game's owner (who wrote it) and an admin author are exempt.
    for (admin, owner) in [(false, true), (true, false)] {
        for (mode, locked) in [("off", false), ("on", true), ("off", true)] {
            let out = comment_edit_locked_out(admin, owner, mode, locked);
            assert!(!out, "{admin} {owner} {mode} {locked}");
            assert!(can_edit_comment(Some("a"), "a", &fresh, &cutoff, out));
        }
    }
    // Exempt or not, the window still applies.
    assert!(!can_edit_comment(Some("a"), "a", &old, &cutoff, false));
}

// ---------------------------------------------------------------------------
// Edits
// ---------------------------------------------------------------------------

#[tokio::test]
async fn edit_changes_only_the_text() {
    let t = setup().await;
    let (owner, _) = t.register("creator").await;
    let (kai, _) = t.register("kai").await;
    let (sam, _) = t.register("sam").await;
    let gid = game(&t, &owner).await;
    let c = comment(&t, &kai, &gid, "Grat game", None).await;
    let cid = s(&c["id"]);
    assert_eq!(c["editedAt"], Value::Null);
    assert_eq!(c["canEdit"], true);
    let sam_reply = s(&comment(&t, &sam, &gid, "agreed", Some(&cid)).await["id"]);
    let r = comment(&t, &kai, &gid, "thx", Some(&sam_reply)).await;
    let rid = s(&r["id"]);
    assert_eq!(r["replyTo"]["username"], "sam");
    assert_eq!(r["canEdit"], true);
    ok_empty(&t, Method::PUT, &format!("/api/comments/{cid}/heart"), &sam).await;
    ok_empty(&t, Method::PUT, &format!("/api/comments/{cid}/pin"), &owner).await;
    let before = get_ok(&t, &format!("/api/comments/{cid}"), Some(&kai)).await["comment"].clone();
    let reply_before =
        get_ok(&t, &format!("/api/comments/{rid}"), Some(&kai)).await["comment"].clone();
    let pinned_notifs = count(
        &t,
        "SELECT COUNT(*) FROM notifications WHERE kind = 'pinned'",
        &[],
    )
    .await;
    assert_eq!(pinned_notifs, 1);
    let all_notifs = count(&t, "SELECT COUNT(*) FROM notification_events", &[]).await;

    let started = Utc::now();
    let v = edit_ok(
        &t,
        &kai,
        &cid,
        json!({ "body": "  Great game\n", "baseEditedAt": null }),
    )
    .await;
    assert_eq!(v["body"], "Great game");
    let edited = s(&v["editedAt"]);
    assert!(edited.ends_with('Z') && edited.len() == 24, "{edited}");
    assert!(
        chrono::DateTime::parse_from_rfc3339(&edited).unwrap()
            >= started - chrono::Duration::seconds(1)
    );
    assert_eq!(v["canEdit"], true);
    for k in [
        "id",
        "gameId",
        "createdAt",
        "hearts",
        "pinned",
        "locked",
        "parentId",
        "replyTo",
        "author",
        "isCreator",
        "canDelete",
        "myHeart",
        "creatorHeart",
    ] {
        assert_eq!(v[k], before[k], "{k}");
    }
    assert_eq!(v["hearts"], 1);
    assert_eq!(v["pinned"], true);
    assert_eq!(v["locked"], false);
    // No notification about the edit itself (no new `pinned`, `comment`, `reply`, `heart`).
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM notification_events", &[]).await,
        all_notifs
    );

    // The reply: `parentId` and `replyTo` are kept.
    let rv = edit_ok(&t, &kai, &rid, json!({ "body": "thanks!" })).await;
    for k in ["parentId", "replyTo", "createdAt", "author"] {
        assert_eq!(rv[k], reply_before[k], "{k}");
    }
    let reply_edited = s(&rv["editedAt"]);

    // Every read shows the new text and `editedAt`; `canEdit` only for the author.
    for (tok, can_edit) in [
        (Some(kai.as_str()), true),
        (Some(sam.as_str()), false),
        (Some(owner.as_str()), false),
        (None, false),
    ] {
        let page = list(&t, &gid, tok).await;
        let pinned = &page["pinned"];
        assert_eq!(pinned["id"], cid.as_str());
        assert_eq!(pinned["body"], "Great game");
        assert_eq!(pinned["editedAt"], edited.as_str());
        assert_eq!(pinned["canEdit"], can_edit);
        let prev = find(&page, &rid);
        assert_eq!(prev["body"], "thanks!");
        assert_eq!(prev["editedAt"], reply_edited.as_str());
        assert_eq!(prev["canEdit"], can_edit);
        let ctx = get_ok(&t, &format!("/api/comments/{rid}"), tok).await;
        assert_eq!(ctx["comment"]["body"], "thanks!");
        assert_eq!(ctx["comment"]["canEdit"], can_edit);
        assert_eq!(ctx["thread"]["body"], "Great game");
        assert_eq!(ctx["thread"]["editedAt"], edited.as_str());
        let replies = get_ok(&t, &format!("/api/comments/{cid}/replies"), tok).await;
        let item = replies["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == rid.as_str())
            .unwrap()
            .clone();
        assert_eq!(item["body"], "thanks!");
        assert_eq!(item["canEdit"], can_edit);
        // Sam's own reply: editable by Sam only.
        let sam_item = replies["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == sam_reply.as_str())
            .unwrap()
            .clone();
        assert_eq!(sam_item["editedAt"], Value::Null);
        assert_eq!(sam_item["canEdit"], tok == Some(sam.as_str()));
    }
    // Order is unchanged (replies oldest first).
    let replies = get_ok(&t, &format!("/api/comments/{cid}/replies"), None).await;
    let order: Vec<String> = replies["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| s(&r["id"]))
        .collect();
    assert_eq!(order, [sam_reply, rid]);
}

#[tokio::test]
async fn edit_no_op_and_body_rules() {
    let t = setup().await;
    let (owner, _) = t.register("creator").await;
    let (kai, _) = t.register("kai").await;
    let gid = game(&t, &owner).await;
    let cid = s(&comment(&t, &kai, &gid, "Hello world", None).await["id"]);
    // Only surrounding spaces differ: a no-op.
    let v = edit_ok(&t, &kai, &cid, json!({ "body": "  Hello world \n" })).await;
    assert_eq!(v["body"], "Hello world");
    assert_eq!(v["editedAt"], Value::Null);
    let stored: Option<String> = sqlx::query_scalar("SELECT edited_at FROM comments WHERE id = ?")
        .bind(&cid)
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert_eq!(stored, None);
    // The create rules and message (no line cap, no plain-text check).
    for body in [String::new(), "  \n\t ".to_string(), "é".repeat(2001)] {
        assert_422(
            &patch(&t, Some(&kai), &cid, json!({ "body": body })).await,
            LEN,
        );
    }
    let v = edit_ok(&t, &kai, &cid, json!({ "body": "é".repeat(2000) })).await;
    assert_eq!(v["body"].as_str().unwrap().chars().count(), 2000);
    let base = v["editedAt"].clone();
    let many = ["l"; 40].join("\n") + "\ta";
    let v = edit_ok(
        &t,
        &kai,
        &cid,
        json!({ "body": many, "baseEditedAt": base }),
    )
    .await;
    assert_eq!(v["body"], many.as_str());
}

#[tokio::test]
async fn edit_auth_errors_and_json() {
    let t = admin_app().await;
    let (owner, _) = t.register("creator").await;
    let (kai, _) = t.register("kai").await;
    let (sam, _) = t.register("sam").await;
    let (boss, _) = t.register("boss").await;
    let gid = game(&t, &owner).await;
    let cid = s(&comment(&t, &kai, &gid, "mine", None).await["id"]);
    let body = json!({ "body": "changed" });
    assert_eq!(
        patch(&t, None, &cid, body.clone()).await.status,
        StatusCode::UNAUTHORIZED
    );
    // Another user, the game's owner and an admin: 403 (they delete instead).
    for tok in [&sam, &owner, &boss] {
        assert_error(
            &patch(&t, Some(tok), &cid, body.clone()).await,
            StatusCode::FORBIDDEN,
            "forbidden",
            FORBIDDEN,
        );
    }
    for tok in [&owner, &boss] {
        let v = get_ok(&t, &format!("/api/comments/{cid}"), Some(tok)).await;
        assert_eq!(v["comment"]["canEdit"], false);
        assert_eq!(v["comment"]["canDelete"], true);
    }
    assert_error(
        &patch(&t, Some(&kai), "nope", body.clone()).await,
        StatusCode::NOT_FOUND,
        "not_found",
        "Comment not found",
    );
    // JSON: malformed → 400; `body` missing or a wrong type → 422 (the JSON extractor).
    let r = t
        .send(
            Method::PATCH,
            &format!("/api/comments/{cid}"),
            Some(&kai),
            Some("application/json"),
            b"{".to_vec(),
            &[],
        )
        .await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST, "{}", r.text());
    assert_eq!(r.error_code(), "bad_request");
    for bad in [
        json!({}),
        json!({ "body": 5 }),
        json!({ "body": "x", "baseEditedAt": 3 }),
        json!([]),
    ] {
        let r = patch(&t, Some(&kai), &cid, bad.clone()).await;
        assert_eq!(
            r.status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{bad}: {}",
            r.text()
        );
        assert_eq!(r.error_code(), "validation");
    }
    // A comment on a game unpublished since: 404 for its (non-owner) author.
    exec(&t, "UPDATE games SET published = 0 WHERE id = ?", &[&gid]).await;
    assert_error(
        &patch(&t, Some(&kai), &cid, body.clone()).await,
        StatusCode::NOT_FOUND,
        "not_found",
        "Comment not found",
    );
    // The owner still edits their own comment there (no mention notification is written).
    let own = s(&comment(&t, &owner, &gid, "draft note", None).await["id"]);
    let v = edit_ok(&t, &owner, &own, json!({ "body": "draft note @kai" })).await;
    assert_eq!(names(&v), ["kai"]);
    assert!(mention_notifs(&t, &kai).await.is_empty());
    let v = get_ok(&t, &format!("/api/comments/{cid}"), Some(&owner)).await;
    assert_eq!(v["comment"]["body"], "mine");
    assert_eq!(v["comment"]["editedAt"], Value::Null);
}

#[tokio::test]
async fn edit_window_and_conflicts() {
    let t = setup().await;
    let (owner, _) = t.register("creator").await;
    let (kai, _) = t.register("kai").await;
    let gid = game(&t, &owner).await;
    let old = s(&comment(&t, &kai, &gid, "old", None).await["id"]);
    let fresh = s(&comment(&t, &kai, &gid, "fresh", None).await["id"]);
    let old_reply = s(&comment(&t, &kai, &gid, "old reply", Some(&fresh)).await["id"]);
    backdate(
        &t,
        &old,
        chrono::Duration::hours(24) + chrono::Duration::seconds(1),
    )
    .await;
    backdate(
        &t,
        &old_reply,
        chrono::Duration::hours(24) + chrono::Duration::seconds(1),
    )
    .await;
    backdate(
        &t,
        &fresh,
        chrono::Duration::hours(23) + chrono::Duration::minutes(59),
    )
    .await;
    // Replies get the same message: they are comments.
    for id in [&old, &old_reply] {
        assert_422(
            &patch(&t, Some(&kai), id, json!({ "body": "new" })).await,
            WINDOW,
        );
    }
    let page = list(&t, &gid, Some(&kai)).await;
    assert_eq!(find(&page, &old)["canEdit"], false);
    assert_eq!(find(&page, &old_reply)["canEdit"], false);
    assert_eq!(find(&page, &fresh)["canEdit"], true);
    let v = edit_ok(&t, &kai, &fresh, json!({ "body": "fresher" })).await;
    let e1 = s(&v["editedAt"]);

    // Stale `baseEditedAt` (also with the stored text), or absent on an edited comment: 409.
    for body in [
        json!({ "body": "again", "baseEditedAt": null }),
        json!({ "body": "fresher", "baseEditedAt": null }),
        json!({ "body": "again" }),
        json!({ "body": "again", "baseEditedAt": "2026-01-01T00:00:00.000Z" }),
    ] {
        assert_error(
            &patch(&t, Some(&kai), &fresh, body).await,
            StatusCode::CONFLICT,
            "conflict",
            CONFLICT,
        );
    }
    let v = edit_ok(
        &t,
        &kai,
        &fresh,
        json!({ "body": "again", "baseEditedAt": e1 }),
    )
    .await;
    let e2 = s(&v["editedAt"]);
    assert!(e2 >= e1);
    assert_error(
        &patch(
            &t,
            Some(&kai),
            &fresh,
            json!({ "body": "x", "baseEditedAt": e1 }),
        )
        .await,
        StatusCode::CONFLICT,
        "conflict",
        CONFLICT,
    );
    // The window comes after the author check.
    let (sam, _) = t.register("sam").await;
    assert_eq!(
        patch(&t, Some(&sam), &old, json!({ "body": "x" }))
            .await
            .status,
        StatusCode::FORBIDDEN
    );
    // Deleted meanwhile: 404, nothing resurrected (its replies went with it).
    ok_empty(&t, Method::DELETE, &format!("/api/comments/{fresh}"), &kai).await;
    for id in [&fresh, &old_reply] {
        assert_error(
            &patch(
                &t,
                Some(&kai),
                id,
                json!({ "body": "zombie", "baseEditedAt": e2 }),
            )
            .await,
            StatusCode::NOT_FOUND,
            "not_found",
            "Comment not found",
        );
    }
}

#[tokio::test]
async fn edit_shares_limit_post_edit() {
    let t = setup_with(|c| c.rate_limit = true).await;
    let (owner, _) = t.register("creator").await;
    let (kai, _) = t.register("kai").await;
    let (sam, _) = t.register("sam").await;
    let gid = game(&t, &owner).await;
    let cid = s(&comment(&t, &kai, &gid, "comment", None).await["id"]);
    let pid = s(&created(&t, &kai, "/api/posts", json!({ "body": "post" })).await["id"]);
    // 20 post edits (no-ops spend a token too) ...
    for i in 0..20 {
        let r = t
            .json(
                Method::PATCH,
                &format!("/api/posts/{pid}"),
                Some(&kai),
                json!({ "body": "post" }),
            )
            .await;
        assert_eq!(r.status, StatusCode::OK, "{i}: {}", r.text());
    }
    // ... then 10 comment edits; the 11th is 429.
    for i in 0..10 {
        let r = patch(&t, Some(&kai), &cid, json!({ "body": "comment" })).await;
        assert_eq!(r.status, StatusCode::OK, "{i}: {}", r.text());
    }
    let r = patch(&t, Some(&kai), &cid, json!({ "body": "comment" })).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{}", r.text());
    assert_eq!(r.error_code(), "rate_limited");
    assert!(r.header("retry-after").parse::<u64>().unwrap() >= 1);
    // The 403 comes before the bucket.
    assert_eq!(
        patch(&t, Some(&sam), &cid, json!({ "body": "x" }))
            .await
            .status,
        StatusCode::FORBIDDEN
    );
    // `Limit::Comment` wasn't spent: 29 more comments (30 in the window), then 429.
    for i in 0..29 {
        comment(&t, &kai, &gid, &format!("more {i}"), None).await;
    }
    let r = t
        .json(
            Method::POST,
            &format!("/api/games/{gid}/comments"),
            Some(&kai),
            json!({ "body": "31st" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
    t.clock.advance(Duration::from_secs(600));
    ok(&patch(&t, Some(&kai), &cid, json!({ "body": "comment" })).await);
}

#[tokio::test]
async fn comment_modes_and_slow_mode() {
    let t = admin_app().await;
    let (owner, _) = t.register("creator").await;
    let (kai, _) = t.register("kai").await;
    let (boss, _) = t.register("boss").await;
    // Slow mode counts from a user's last post, so its part uses someone who hasn't posted.
    let (lea, lea_id) = t.register("lea").await;
    let gid = game(&t, &owner).await;
    let top = s(&comment(&t, &kai, &gid, "top", None).await["id"]);
    let reply = s(&comment(&t, &kai, &gid, "reply", Some(&top)).await["id"]);
    let own = s(&comment(&t, &owner, &gid, "owner's", None).await["id"]);
    let admins = s(&comment(&t, &boss, &gid, "admin's", None).await["id"]);

    // `repliesOnly`: edits are allowed, top-level included.
    settings(&t, &owner, &gid, "repliesOnly", 0).await;
    assert_eq!(
        find(&list(&t, &gid, Some(&kai)).await, &top)["canEdit"],
        true
    );
    edit_ok(&t, &kai, &top, json!({ "body": "top (edited)" })).await;
    edit_ok(&t, &kai, &reply, json!({ "body": "reply (edited)" })).await;

    // `off`: refused for a non-exempt author; the owner and an admin edit their own.
    settings(&t, &owner, &gid, "off", 0).await;
    let page = list(&t, &gid, Some(&kai)).await;
    assert_eq!(find(&page, &top)["canEdit"], false);
    assert_eq!(find(&page, &reply)["canEdit"], false);
    for id in [&top, &reply] {
        let base = find(&page, id)["editedAt"].clone();
        assert_422(
            &patch(
                &t,
                Some(&kai),
                id,
                json!({ "body": "nope", "baseEditedAt": base }),
            )
            .await,
            OFF,
        );
    }
    assert_eq!(
        find(&list(&t, &gid, Some(&owner)).await, &own)["canEdit"],
        true
    );
    edit_ok(&t, &owner, &own, json!({ "body": "owner's (edited)" })).await;
    assert_eq!(
        find(&list(&t, &gid, Some(&boss)).await, &admins)["canEdit"],
        true
    );
    edit_ok(&t, &boss, &admins, json!({ "body": "admin's (edited)" })).await;

    // Slow mode: an edit right after posting neither waits nor restarts the interval.
    settings(&t, &owner, &gid, "on", 3600).await;
    let slow = s(&comment(&t, &lea, &gid, "slow", None).await["id"]);
    let times = |t: &TestApp| {
        let db = t.state.db.clone();
        let lea_id = lea_id.clone();
        let gid = gid.clone();
        async move {
            sqlx::query_scalar::<_, String>(
                "SELECT last_posted_at FROM comment_post_times WHERE game_id = ? AND user_id = ?",
            )
            .bind(gid)
            .bind(lea_id)
            .fetch_all(&db)
            .await
            .unwrap()
        }
    };
    let before = times(&t).await;
    assert_eq!(before.len(), 1);
    let wait_before = list(&t, &gid, Some(&lea)).await["settings"]["waitSecs"].clone();
    assert!(wait_before.as_i64().unwrap() > 3500, "{wait_before}");
    edit_ok(&t, &lea, &slow, json!({ "body": "slow (edited)" })).await;
    assert_eq!(times(&t).await, before);
    let wait_after = list(&t, &gid, Some(&lea)).await["settings"]["waitSecs"].clone();
    assert!(wait_after.as_i64().unwrap() <= wait_before.as_i64().unwrap());
    // The next post still waits as before.
    let r = t
        .json(
            Method::POST,
            &format!("/api/games/{gid}/comments"),
            Some(&lea),
            json!({ "body": "too soon" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{}", r.text());
    assert_eq!(r.error_code(), "slow_mode");
}

#[tokio::test]
async fn locked_threads() {
    let t = admin_app().await;
    let (owner, _) = t.register("creator").await;
    let (kai, _) = t.register("kai").await;
    let (sam, _) = t.register("sam").await;
    let (boss, _) = t.register("boss").await;
    let gid = game(&t, &owner).await;
    let root = s(&comment(&t, &kai, &gid, "root", None).await["id"]);
    let sam_reply = s(&comment(&t, &sam, &gid, "sam's", Some(&root)).await["id"]);
    let owner_reply = s(&comment(&t, &owner, &gid, "owner's", Some(&root)).await["id"]);
    let boss_reply = s(&comment(&t, &boss, &gid, "boss's", Some(&root)).await["id"]);
    let other = s(&comment(&t, &kai, &gid, "another thread", None).await["id"]);
    ok_empty(
        &t,
        Method::PUT,
        &format!("/api/comments/{root}/lock"),
        &owner,
    )
    .await;

    // The root's author and a reply's author: 422.
    assert_422(
        &patch(&t, Some(&kai), &root, json!({ "body": "x" })).await,
        LOCKED,
    );
    assert_422(
        &patch(&t, Some(&sam), &sam_reply, json!({ "body": "x" })).await,
        LOCKED,
    );
    // The owner and an admin edit their own replies; other threads are unaffected.
    let v = edit_ok(&t, &owner, &owner_reply, json!({ "body": "owner's!" })).await;
    assert_eq!(v["canEdit"], true);
    let v = edit_ok(&t, &boss, &boss_reply, json!({ "body": "boss's!" })).await;
    assert_eq!(v["canEdit"], true);
    edit_ok(&t, &kai, &other, json!({ "body": "fine" })).await;
    // `canEdit` follows.
    let replies = |tok: String| {
        let t = &t;
        let root = root.clone();
        async move { get_ok(t, &format!("/api/comments/{root}/replies"), Some(&tok)).await }
    };
    let can = |page: &Value, id: &str| {
        page["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == id)
            .unwrap()["canEdit"]
            .clone()
    };
    assert_eq!(can(&replies(sam.clone()).await, &sam_reply), false);
    assert_eq!(can(&replies(owner.clone()).await, &owner_reply), true);
    let page = list(&t, &gid, Some(&kai)).await;
    assert_eq!(find(&page, &root)["canEdit"], false);
    assert_eq!(find(&page, &root)["locked"], true);
    assert_eq!(find(&page, &other)["canEdit"], true);
    // Unlocked again: editable.
    ok_empty(
        &t,
        Method::DELETE,
        &format!("/api/comments/{root}/lock"),
        &owner,
    )
    .await;
    edit_ok(&t, &sam, &sam_reply, json!({ "body": "sam's!" })).await;
}

/// The lock is re-read inside the edit transaction: a lock committed after the pre-checks
/// passed (while the edit waits for the write lock) still refuses the edit.
#[tokio::test]
async fn a_lock_between_the_checks_and_the_write_is_seen() {
    let t = setup().await;
    let (owner, _) = t.register("creator").await;
    let (kai, _) = t.register("kai").await;
    let gid = game(&t, &owner).await;
    let root = s(&comment(&t, &kai, &gid, "root", None).await["id"]);
    let reply = s(&comment(&t, &kai, &gid, "reply", Some(&root)).await["id"]);
    for target in [&root, &reply] {
        // Another connection holds the write lock with the thread locked but not committed:
        // the edit's reads still see it unlocked (WAL), and its `BEGIN IMMEDIATE` waits.
        let mut conn = t.state.db.acquire().await.unwrap();
        sqlx::query("BEGIN IMMEDIATE")
            .execute(&mut *conn)
            .await
            .unwrap();
        sqlx::query("UPDATE comments SET locked_at = '2026-01-01T00:00:00.000Z' WHERE id = ?")
            .bind(&root)
            .execute(&mut *conn)
            .await
            .unwrap();
        let edit = patch(&t, Some(&kai), target, json!({ "body": "sneaky" }));
        let commit = async {
            tokio::time::sleep(Duration::from_millis(400)).await;
            sqlx::query("COMMIT").execute(&mut *conn).await.unwrap();
        };
        let (r, ()) = tokio::join!(edit, commit);
        assert_422(&r, LOCKED);
        drop(conn);
        let v = get_ok(&t, &format!("/api/comments/{target}"), None).await;
        assert_ne!(v["comment"]["body"], "sneaky");
        exec(
            &t,
            "UPDATE comments SET locked_at = NULL WHERE id = ?",
            &[&root],
        )
        .await;
    }
}

#[tokio::test]
async fn edits_follow_the_create_block_check() {
    let t = setup().await;
    let (owner, _) = t.register("creator").await;
    let (kai, _) = t.register("kai").await;
    let (sam, _) = t.register("sam").await;
    let (amy, _) = t.register("amy").await;
    let (zed, _) = t.register("zed").await;
    let gid = game(&t, &owner).await;
    let root = s(&comment(&t, &sam, &gid, "root", None).await["id"]);
    let amy_reply = s(&comment(&t, &amy, &gid, "first", Some(&root)).await["id"]);
    let rid = s(&comment(&t, &kai, &gid, "hi @zed", Some(&amy_reply)).await["id"]);
    let top = s(&comment(&t, &kai, &gid, "top @zed", None).await["id"]);
    let body = json!({ "body": "hi again @zed" });
    // The game's owner, the root's author and the `replyTo` user, each either way.
    for (blocker, blocked) in [
        (&owner, "kai"),
        (&kai, "creator"),
        (&sam, "kai"),
        (&kai, "sam"),
        (&amy, "kai"),
        (&kai, "amy"),
    ] {
        block(&t, blocker, blocked).await;
        assert_error(
            &patch(&t, Some(&kai), &rid, body.clone()).await,
            StatusCode::FORBIDDEN,
            "forbidden",
            BLOCKED,
        );
        unblock(&t, blocker, blocked).await;
    }
    // A top-level comment checks the game's owner only.
    block(&t, &owner, "kai").await;
    assert_error(
        &patch(&t, Some(&kai), &top, body.clone()).await,
        StatusCode::FORBIDDEN,
        "forbidden",
        BLOCKED,
    );
    unblock(&t, &owner, "kai").await;
    block(&t, &sam, "kai").await;
    ok(&patch(&t, Some(&kai), &top, body.clone()).await);
    unblock(&t, &sam, "kai").await;
    // An unrelated mentioned user: allowed (stored, linked, not notified).
    block(&t, &zed, "kai").await;
    let v = ok(&patch(&t, Some(&kai), &rid, body.clone()).await);
    assert_eq!(v["body"], "hi again @zed");
    assert_eq!(names(&v), ["zed"]);
    assert!(mention_notifs(&t, &zed).await.is_empty());
}

#[tokio::test]
async fn can_edit_is_on_every_comment_response() {
    let t = setup().await;
    let (owner, _) = t.register("creator").await;
    let (kai, _) = t.register("kai").await;
    let gid = game(&t, &owner).await;
    let c = comment(&t, &kai, &gid, "root", None).await;
    let root = s(&c["id"]);
    let r = comment(&t, &kai, &gid, "reply", Some(&root)).await;
    let rid = s(&r["id"]);
    // Create responses.
    for v in [&c, &r] {
        assert_eq!(v["canEdit"], true, "{v}");
        assert_eq!(v["editedAt"], Value::Null, "{v}");
    }
    ok_empty(
        &t,
        Method::PUT,
        &format!("/api/comments/{root}/pin"),
        &owner,
    )
    .await;
    let other = s(&comment(&t, &kai, &gid, "other", None).await["id"]);
    for (tok, want) in [
        (Some(kai.as_str()), true),
        (Some(owner.as_str()), false),
        (None, false),
    ] {
        let page = list(&t, &gid, tok).await;
        // Pinned, its previews, the list items.
        assert_eq!(page["pinned"]["canEdit"], want);
        assert_eq!(page["pinned"]["replies"][0]["canEdit"], want);
        assert_eq!(find(&page, &other)["canEdit"], want);
        for c in all_comments(&page) {
            assert!(
                c["canEdit"].is_boolean() && c.get("editedAt").is_some(),
                "{c}"
            );
        }
        let top = get_ok(&t, &format!("/api/games/{gid}/comments?sort=top"), tok).await;
        assert_eq!(find(&top, &other)["canEdit"], want);
        // Replies page and context.
        let replies = get_ok(&t, &format!("/api/comments/{root}/replies"), tok).await;
        assert_eq!(replies["items"][0]["canEdit"], want);
        let ctx = get_ok(&t, &format!("/api/comments/{rid}"), tok).await;
        assert_eq!(ctx["comment"]["canEdit"], want);
        assert_eq!(ctx["thread"]["canEdit"], want);
        assert_eq!(ctx["thread"]["replies"][0]["canEdit"], want);
    }
}

// ---------------------------------------------------------------------------
// Mentions
// ---------------------------------------------------------------------------

#[tokio::test]
async fn comment_mentions_are_re_resolved() {
    let t = setup().await;
    let (owner, _) = t.register("creator").await;
    let (kai, _) = t.register("kai").await;
    let (mia, mia_id) = t.register("mia").await;
    let (sam, sam_id) = t.register("sam").await;
    let gid = game(&t, &owner).await;
    let root = s(&comment(&t, &owner, &gid, "root", None).await["id"]);
    let c = comment(&t, &kai, &gid, "Hi @mia", Some(&root)).await;
    let cid = s(&c["id"]);
    assert_eq!(mention_notifs(&t, &mia).await.len(), 1);
    let original = mention_notifs(&t, &mia).await[0].clone();

    // Adding Sam: one `mention` for Sam (comment, the thread's ids); Mia nothing new.
    let v = edit_ok(&t, &kai, &cid, json!({ "body": "Hi @mia and @sam" })).await;
    assert_eq!(names(&v), ["mia", "sam"]);
    let mut base = v["editedAt"].clone();
    let n = mention_notifs(&t, &sam).await;
    assert_eq!(n.len(), 1);
    assert_eq!(n[0]["mentionIn"], "comment");
    assert_eq!(n[0]["game"]["id"], gid.as_str());
    assert_eq!(n[0]["commentId"], cid.as_str());
    assert_eq!(n[0]["threadId"], root.as_str());
    assert_eq!(n[0]["excerpt"], "Hi @mia and @sam");
    assert_eq!(mention_notifs(&t, &mia).await.len(), 1);
    assert_eq!(stored_mentions(&t, &mia_id).await, 1);

    // Removed before it was read: withdrawn.
    let v = edit_ok(
        &t,
        &kai,
        &cid,
        json!({ "body": "Hi @sam", "baseEditedAt": base }),
    )
    .await;
    base = v["editedAt"].clone();
    assert!(mention_notifs(&t, &mia).await.is_empty());
    // Back: restored in place.
    let v = edit_ok(
        &t,
        &kai,
        &cid,
        json!({ "body": "Hi @mia", "baseEditedAt": base }),
    )
    .await;
    base = v["editedAt"].clone();
    let back = mention_notifs(&t, &mia).await;
    assert_eq!(back.len(), 1);
    assert_eq!(back[0]["id"], original["id"]);
    assert_eq!(back[0]["read"], false);
    assert!(mention_notifs(&t, &sam).await.is_empty());
    // Toggling five times: still one notification each.
    for i in 0..5 {
        let body = if i % 2 == 0 {
            "Hi @mia @sam"
        } else {
            "Hi @sam"
        };
        let v = edit_ok(
            &t,
            &kai,
            &cid,
            json!({ "body": body, "baseEditedAt": base }),
        )
        .await;
        base = v["editedAt"].clone();
    }
    assert_eq!(stored_mentions(&t, &mia_id).await, 1);
    assert_eq!(stored_mentions(&t, &sam_id).await, 1);
    assert_eq!(mention_notifs(&t, &mia).await.len(), 1);
    // A read one is untouched when the mention is removed.
    mark_all_read(&t, &mia).await;
    let v = edit_ok(
        &t,
        &kai,
        &cid,
        json!({ "body": "Hi nobody", "baseEditedAt": base }),
    )
    .await;
    base = v["editedAt"].clone();
    let kept = mention_notifs(&t, &mia).await;
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0]["read"], true);
    edit_ok(
        &t,
        &kai,
        &cid,
        json!({ "body": "Hi @mia", "baseEditedAt": base }),
    )
    .await;
    assert_eq!(stored_mentions(&t, &mia_id).await, 1);
    // No `comment`, `reply` or `heart` notification about the edits.
    let kinds: Vec<String> = notifs(&t, &owner)
        .await
        .iter()
        .map(|n| s(&n["kind"]))
        .collect();
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM notification_events e JOIN notifications n \
             ON n.id = e.notification_id WHERE n.kind = 'reply'",
            &[]
        )
        .await,
        1,
        "{kinds:?}"
    );
}

#[tokio::test]
async fn comment_mentions_skip_the_create_recipients() {
    let t = setup().await;
    let (owner, owner_id) = t.register("creator").await;
    let (kai, _) = t.register("kai").await;
    let (sam, sam_id) = t.register("sam").await;
    let (amy, amy_id) = t.register("amy").await;
    let (zed, zed_id) = t.register("zed").await;
    let gid = game(&t, &owner).await;
    // A top-level edit adding the game's owner: no `mention`.
    let top = s(&comment(&t, &kai, &gid, "top", None).await["id"]);
    let v = edit_ok(&t, &kai, &top, json!({ "body": "top @creator @zed" })).await;
    assert_eq!(names(&v), ["creator", "zed"]);
    assert_eq!(stored_mentions(&t, &owner_id).await, 0);
    assert_eq!(stored_mentions(&t, &zed_id).await, 1);
    // A reply edit adding the root's author or the `replyTo` user: no `mention`.
    let root = s(&comment(&t, &sam, &gid, "root", None).await["id"]);
    let amy_reply = s(&comment(&t, &amy, &gid, "first", Some(&root)).await["id"]);
    let rid = s(&comment(&t, &kai, &gid, "answer", Some(&amy_reply)).await["id"]);
    let v = edit_ok(&t, &kai, &rid, json!({ "body": "@sam @amy @creator" })).await;
    assert_eq!(names(&v), ["sam", "amy", "creator"]);
    assert_eq!(stored_mentions(&t, &sam_id).await, 0);
    assert_eq!(stored_mentions(&t, &amy_id).await, 0);
    // The owner isn't skipped for a reply (the create rule).
    assert_eq!(stored_mentions(&t, &owner_id).await, 1);
    let _ = (sam, amy, zed);
}

#[tokio::test]
async fn added_comment_mentions_follow_mutes_settings_blocks_and_the_limit() {
    let t = setup_with(|c| c.rate_limit = true).await;
    let (owner, _) = t.register("creator").await;
    let (kai, kai_id) = t.register("kai").await;
    let (muter, muter_id) = t.register("muter").await;
    let (quiet, quiet_id) = t.register("quiet").await;
    let (blocker, blocker_id) = t.register("blocker").await;
    let (_, fresh_id) = t.register("fresh").await;
    let gid = game(&t, &owner).await;
    let root = s(&comment(&t, &kai, &gid, "root", None).await["id"]);
    ok_empty(
        &t,
        Method::PUT,
        &format!("/api/notifications/mutes/threads/{root}"),
        &muter,
    )
    .await;
    let r = t
        .json(
            Method::PUT,
            "/api/notifications/settings",
            Some(&quiet),
            json!({ "mentions": false }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    block(&t, &blocker, "kai").await;
    let v = edit_ok(&t, &kai, &root, json!({ "body": "@muter @quiet @blocker" })).await;
    assert_eq!(names(&v), ["muter", "quiet", "blocker"]);
    for id in [&muter_id, &quiet_id, &blocker_id] {
        assert_eq!(stored_mentions(&t, id).await, 0, "{id}");
    }
    // An empty `Limit::MentionNotify`: 200, nobody notified.
    for _ in 0..50 {
        let _ = t
            .state
            .limiter
            .check(Limit::MentionNotify, &format!("user:{kai_id}"));
    }
    let base = v["editedAt"].clone();
    let v = edit_ok(
        &t,
        &kai,
        &root,
        json!({ "body": "@muter @quiet @blocker @fresh", "baseEditedAt": base }),
    )
    .await;
    assert_eq!(names(&v).len(), 4);
    assert_eq!(stored_mentions(&t, &fresh_id).await, 0);
    let _ = blocker;
    let _ = quiet;
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

#[tokio::test]
async fn comment_reports_keep_the_reported_text() {
    let t = admin_app().await;
    let (owner, _) = t.register("creator").await;
    let (kai, _) = t.register("kai").await;
    let (sam, _) = t.register("sam").await;
    let (boss, _) = t.register("boss").await;
    let gid = game(&t, &owner).await;
    let long = "é".repeat(300);
    let cid = s(&comment(&t, &kai, &gid, &long, None).await["id"]);
    let r = created(
        &t,
        &sam,
        "/api/reports",
        json!({ "targetType": "comment", "targetId": cid, "reason": "spam" }),
    )
    .await;
    assert_eq!(r["targetText"], long.as_str());
    assert_eq!(r["targetPreview"].as_str().unwrap().chars().count(), 140);
    assert_eq!(r["targetEditedAt"], Value::Null);
    let report_id = s(&r["id"]);
    // Editing with an open report is allowed.
    let v = edit_ok(&t, &kai, &cid, json!({ "body": "benign now" })).await;
    let edited = s(&v["editedAt"]);
    let row = |list: Value| {
        list["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == report_id.as_str())
            .unwrap()
            .clone()
    };
    let rv = row(get_ok(&t, "/api/admin/reports?status=open", Some(&boss)).await);
    assert_eq!(rv["targetText"], long.as_str());
    assert_eq!(rv["targetEditedAt"], edited.as_str());
    // Deleted: `targetEditedAt` null; the text is kept.
    let resolved = ok(&t
        .json(
            Method::POST,
            &format!("/api/admin/reports/{report_id}/resolve"),
            Some(&boss),
            json!({ "action": "delete" }),
        )
        .await);
    assert_eq!(resolved["targetText"], long.as_str());
    assert_eq!(resolved["targetEditedAt"], Value::Null);
    // Post and reply reports are unchanged.
    let pid = s(&created(&t, &kai, "/api/posts", json!({ "body": "a post" })).await["id"]);
    let pr = created(
        &t,
        &sam,
        "/api/reports",
        json!({ "targetType": "post", "targetId": pid, "reason": "spam" }),
    )
    .await;
    assert_eq!(pr["targetText"], "a post");
    assert_eq!(pr["targetEditedAt"], Value::Null);
}

/// Migration 0039 split the admin list into a status form and an all-statuses form; both give
/// the old `(?1 IS NULL OR status = ?1) ORDER BY created_at DESC, rowid DESC` rows, totals and
/// order, ties on `created_at` included, on every page.
#[tokio::test]
async fn admin_report_pages_keep_their_order() {
    let t = admin_app().await;
    let (boss, boss_id) = t.register("boss").await;
    exec(
        &t,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 59) \
         INSERT INTO reports (id, target_type, target_id, target_game_id, target_preview, \
           reason, details, reporter_id, status, created_at) \
         SELECT printf('rep%02d', (i * 37) % 60), 'user', ?1, NULL, 'p', 'spam', '', ?1, \
                CASE WHEN i % 3 = 0 THEN 'resolved' ELSE 'open' END, \
                printf('2026-06-01T00:00:%02d.000Z', i / 4) FROM n",
        &[&boss_id],
    )
    .await;
    for status in [None, Some("open"), Some("resolved")] {
        let want: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM reports WHERE (?1 IS NULL OR status = ?1) \
             ORDER BY created_at DESC, rowid DESC",
        )
        .bind(status)
        .fetch_all(&t.state.db)
        .await
        .unwrap();
        let mut got = Vec::new();
        for page in 1..=9 {
            let q = status.map_or(String::new(), |s| format!("&status={s}"));
            let v = get_ok(
                &t,
                &format!("/api/admin/reports?perPage=7&page={page}{q}"),
                Some(&boss),
            )
            .await;
            assert_eq!(v["total"], want.len() as i64, "{status:?}");
            got.extend(v["items"].as_array().unwrap().iter().map(|r| s(&r["id"])));
        }
        assert_eq!(got, want, "{status:?}");
    }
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

/// The plan-test data (spec § 6): 5,000 users, 2,000 games (100 with mode `off`), 80,000
/// comments (50,000 roots, 30,000 replies; 10,000 edited, 300 locked roots, 100 pinned), 30,000
/// `comment_mentions` and 3,000 reports (1,000 on comments). Then a full `ANALYZE`.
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
               created_at, updated_at, published, actions_json, controls_hint, comment_mode) \
             SELECT 'g' || i, printf('u%06d', i % {users}), 'Game ' || i, '', 'main.js', 800, \
                    600, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 1, '[]', '', \
                    CASE WHEN i % 20 = 0 THEN 'off' ELSE 'on' END FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 49999) \
             INSERT INTO comments (id, game_id, user_id, body, created_at, edited_at, locked_at, \
               pinned_at) \
             SELECT 'c' || i, 'g' || (i % 2000), printf('u%06d', (i * 7) % {users}), 'nice ' || i, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-05-01', '+' || i || ' seconds'), \
                    CASE WHEN i % 8 = 0 THEN \
                      strftime('%Y-%m-%dT%H:%M:%fZ', '2026-05-02', '+' || i || ' seconds') END, \
                    CASE WHEN i % 50 = 1 AND i < 15000 THEN '2026-06-01T00:00:00.000Z' END, \
                    CASE WHEN i < 100 THEN '2026-06-02T00:00:00.000Z' END \
             FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 50000 UNION ALL SELECT i + 1 FROM n WHERE i < 79999) \
             INSERT INTO comments (id, game_id, user_id, body, created_at, edited_at, parent_id, \
               reply_to_user_id) \
             SELECT 'c' || i, 'g' || (((i - 50000) % 50000) % 2000), \
                    printf('u%06d', (i * 11) % {users}), 'reply ' || i, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-05-03', '+' || i || ' seconds'), \
                    CASE WHEN i % 8 = 0 THEN \
                      strftime('%Y-%m-%dT%H:%M:%fZ', '2026-05-04', '+' || i || ' seconds') END, \
                    'c' || ((i - 50000) % 50000), \
                    CASE WHEN i % 3 = 0 THEN printf('u%06d', (i * 13) % {users}) END \
             FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 9999), \
               k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 2) \
             INSERT INTO comment_mentions (comment_id, user_id, position) \
             SELECT 'c' || (i * 8), printf('u%06d', (i * 7 + j * 13 + 1) % {users}), j \
             FROM n CROSS JOIN k"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 2999) \
             INSERT INTO reports (id, target_type, target_id, target_game_id, target_preview, \
               reason, details, reporter_id, status, created_at, target_text) \
             SELECT 'rep' || i, \
                    CASE WHEN i < 1000 THEN 'comment' WHEN i < 2000 THEN 'postReply' ELSE 'user' END, \
                    CASE WHEN i < 1000 THEN 'c' || (i * 79) WHEN i < 2000 THEN 'r' || i \
                         ELSE printf('u%06d', i % {users}) END, \
                    CASE WHEN i < 1000 THEN 'g' || ((i * 79) % 2000) END, \
                    'preview', 'spam', '', printf('u%06d', (i + 1) % {users}), \
                    CASE WHEN i % 3 = 0 THEN 'resolved' ELSE 'open' END, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-06-01', '+' || i || ' seconds'), \
                    CASE WHEN i < 2000 THEN 'reported text' END \
             FROM n"
        ),
    )
    .await;
    analyze_full(db).await;
}

/// No `SCAN` of the F057 tables, under their names or the given aliases.
#[track_caller]
fn no_scan(plan: &[String], aliases: &[&str], label: &str) {
    let tables = [
        "comments",
        "comment_mentions",
        "games",
        "notifications",
        "reports",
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
fn position(plan: &[String], want: &str, label: &str) -> usize {
    plan.iter()
        .position(|d| d.contains(want))
        .unwrap_or_else(|| panic!("{label}: want {want}: {plan:?}"))
}

/// The F057 columns of `comment_select()` as they appear in the joined statement string.
const F057_COLUMNS: &str = ", c.edited_at AS edited_at, g.comment_mode AS game_comment_mode, \
     (CASE WHEN c.parent_id IS NULL THEN c.locked_at \
     ELSE (SELECT pr.locked_at FROM comments pr INDEXED BY sqlite_autoindex_comments_1 WHERE pr.id = c.parent_id) \
     END) IS NOT NULL AS thread_locked ";

/// `SUBQUERY n` without its number (numbers shift when a subquery is added).
/// Also `(subquery-n)` → `(subquery)`.
fn normalise(plan: &[String]) -> Vec<String> {
    plan.iter()
        .map(|d| {
            let d = match d.find("SUBQUERY ") {
                Some(i) if d[i + 9..].chars().all(|c| c.is_ascii_digit()) => d[..i + 8].to_string(),
                _ => d.clone(),
            };
            match d.find("(subquery-") {
                Some(i) => {
                    let rest = &d[i + 10..];
                    let digits = rest.chars().take_while(char::is_ascii_digit).count();
                    format!("{}(subquery{}", &d[..i], &rest[digits..])
                }
                None => d,
            }
        })
        .collect()
}

#[tokio::test]
async fn f057_query_plans_with_statistics() {
    use webgame_server::mentions::{COMMENT_MENTION_IDS_SQL, COMMENT_MENTIONS_CLEAR_SQL};
    use webgame_server::routes::comments::{
        CommentSort, EDIT_COMMENT_ROW_SQL, UPDATE_COMMENT_SQL, comment_by_id_sql,
        comments_page_sql, pinned_comment_sql, replies_page_sql, reply_previews_sql,
    };
    use webgame_server::routes::reports::{admin_reports_page_sql, report_by_id_sql};

    let t = setup().await;
    let db = &t.state.db;
    let mut stale = stats_conn(&t).await;
    let _: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM comments")
        .fetch_one(&mut stale)
        .await
        .unwrap();
    populate_plans(db).await;
    for (table, want) in [
        ("users", 5000),
        ("games", 2000),
        ("comments", 80000),
        ("comment_mentions", 30000),
        ("reports", 3000),
    ] {
        assert_eq!(
            count_db(db, &format!("SELECT COUNT(*) FROM {table}")).await,
            want,
            "{table}"
        );
    }
    for (sql, want) in [
        (
            "SELECT COUNT(*) FROM comments WHERE parent_id IS NOT NULL",
            30000,
        ),
        (
            "SELECT COUNT(*) FROM comments WHERE edited_at IS NOT NULL",
            10000,
        ),
        (
            "SELECT COUNT(*) FROM comments WHERE locked_at IS NOT NULL",
            300,
        ),
        (
            "SELECT COUNT(*) FROM comments WHERE pinned_at IS NOT NULL",
            100,
        ),
        ("SELECT COUNT(*) FROM games WHERE comment_mode = 'off'", 100),
        (
            "SELECT COUNT(*) FROM reports WHERE target_type = 'comment'",
            1000,
        ),
        (
            "SELECT COUNT(*) FROM comments r JOIN comments p ON p.id = r.parent_id \
             WHERE p.game_id <> r.game_id",
            0,
        ),
    ] {
        assert_eq!(count_db(db, sql).await, want, "{sql}");
    }
    let mut fresh = stats_conn(&t).await;
    let stat1: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_stat1")
        .fetch_one(&mut fresh)
        .await
        .unwrap();
    assert!(stat1 > 0, "statistics present");

    let now = "2026-08-01T00:00:00.000Z";
    let pk = "sqlite_autoindex_comments_1 (id=?)";
    let pr_line = format!("SEARCH pr USING INDEX {pk}");
    let roots_json = serde_json::to_string(&["c1", "c51", "c2001", "c49999"]).unwrap();
    for (when, conn) in [("after", &mut fresh), ("before", &mut stale)] {
        for cid in ["c1", "c8", "c50000", "c79999", "nope"] {
            let label = format!("edit {cid}, opened {when}");
            let plan = plan_of(conn, EDIT_COMMENT_ROW_SQL, &[B::S(cid)]).await;
            let c = position(&plan, &format!("SEARCH c USING INDEX {pk}"), &label);
            let g = position(
                &plan,
                "SEARCH g USING INDEX sqlite_autoindex_games_1 (id=?)",
                &label,
            );
            let rt = position(&plan, &format!("SEARCH rt USING INDEX {pk}"), &label);
            assert!(c < g && g < rt, "{label}: {plan:?}");
            no_scan(&plan, &["c", "g", "rt"], &label);
            let plan = plan_of(conn, UPDATE_COMMENT_SQL, &[B::S(cid), B::S("x"), B::S(now)]).await;
            position(&plan, pk, &label);
            no_scan(&plan, &[], &label);
            for sql in [COMMENT_MENTION_IDS_SQL, COMMENT_MENTIONS_CLEAR_SQL] {
                let plan = plan_of(conn, sql, &[B::S(cid)]).await;
                position(
                    &plan,
                    "sqlite_autoindex_comment_mentions_1 (comment_id=?)",
                    &label,
                );
                no_scan(&plan, &[], &label);
            }
        }

        // The read statements: their pre-F057 plans plus one `pr` probe of the root.
        let viewer = [B::S("u000007"), B::I(0)];
        let reads: Vec<(String, String, Vec<B>)> = vec![
            (
                "page new".into(),
                comments_page_sql(CommentSort::New),
                vec![B::S("g1"), B::I(20), B::I(0)],
            ),
            (
                "page top".into(),
                comments_page_sql(CommentSort::Top),
                vec![B::S("g1"), B::I(20), B::I(0)],
            ),
            ("pinned".into(), pinned_comment_sql(), vec![B::S("g1")]),
            (
                "replies".into(),
                replies_page_sql(),
                vec![B::S("c1"), B::I(50), B::I(0)],
            ),
            (
                "by id (reply)".into(),
                comment_by_id_sql(),
                vec![B::S("c50001")],
            ),
            ("by id (root)".into(), comment_by_id_sql(), vec![B::S("c1")]),
            (
                "previews".into(),
                reply_previews_sql(),
                vec![B::S(&roots_json), B::I(3)],
            ),
        ];
        for (name, sql, binds) in &reads {
            let label = format!("{name}, opened {when}");
            assert!(sql.contains(F057_COLUMNS), "{label}: {sql}");
            let pre = sql.replacen(F057_COLUMNS, "", 1);
            let all: Vec<B> = viewer.iter().chain(binds.iter()).copied().collect();
            let before = plan_of(conn, &pre, &all).await;
            let after = plan_of(conn, sql, &all).await;
            if when == "after" {
                println!("{label}\n  before: {before:?}\n  after:  {after:?}");
            }
            let at = position(&after, &pr_line, &label);
            assert_eq!(
                after.iter().filter(|d| d.contains(&pr_line)).count(),
                1,
                "{label}: {after:?}"
            );
            assert!(
                at > 0 && after[at - 1].starts_with("CORRELATED SCALAR SUBQUERY"),
                "{label}: {after:?}"
            );
            let mut stripped = after.clone();
            stripped.drain(at - 1..=at);
            assert_eq!(normalise(&stripped), normalise(&before), "{label}");
            assert!(
                !has(&after, |d| d.contains("TEMP B-TREE"))
                    || has(&before, |d| d.contains("TEMP B-TREE")),
                "{label}: {after:?}"
            );
            no_scan(&after, &["c", "g", "pr"], &label);
            if name == "page top" {
                position(&after, "idx_comments_game_hearts", &label);
                assert!(
                    !has(&after, |d| d.contains("TEMP B-TREE")),
                    "{label}: {after:?}"
                );
            }
        }

        // Reports: the F053 plans plus the `tc` probe.
        let tc = format!("SEARCH tc USING INDEX {pk} LEFT-JOIN");
        let tp = "SEARCH tp USING INDEX sqlite_autoindex_posts_1 (id=?) LEFT-JOIN";
        let tr = "SEARCH tr USING INDEX sqlite_autoindex_post_replies_1 (id=?) LEFT-JOIN";
        for rid in ["rep0", "rep1500", "rep2500", "nothing"] {
            let label = format!("report {rid}, opened {when}");
            let plan = plan_of(conn, &report_by_id_sql(), &[B::S(rid)]).await;
            for want in [tc.as_str(), tp, tr] {
                assert!(has(&plan, |d| d == want), "{label}: {want}: {plan:?}");
            }
            no_scan(&plan, &["tc", "tp", "tr", "pi"], &label);
        }
        for status in [B::Null, B::S("open")] {
            let label = format!("admin reports {status:?}, opened {when}");
            let by_status = matches!(status, B::S(_));
            let plan = plan_of(
                conn,
                &admin_reports_page_sql(by_status),
                &[status, B::I(24), B::I(0)],
            )
            .await;
            for want in [tc.as_str(), tp, tr] {
                assert!(has(&plan, |d| d == want), "{label}: {want}: {plan:?}");
            }
            position(
                &plan,
                "SEARCH r USING INTEGER PRIMARY KEY (rowid=?)",
                &label,
            );
            // Migration 0039: the page is read in order from an index, with no sort; every join
            // runs for the page's rows only.
            let page_scan = if by_status {
                "SEARCH reports USING COVERING INDEX idx_reports_status_created_at (status=?)"
            } else {
                "SCAN reports USING COVERING INDEX idx_reports_created_at"
            };
            let outer = position(&plan, "SCAN page", &label);
            assert!(
                plan[..outer].iter().any(|d| d == page_scan),
                "{label}: {plan:?}"
            );
            assert!(
                !plan[..outer].iter().any(|d| d.contains("TEMP B-TREE")),
                "{label}: {plan:?}"
            );
            for d in &plan {
                for alias in ["tc", "tp", "tr", "pi", "r", "comments"] {
                    assert!(
                        !d.starts_with(&format!("SCAN {alias} ")) && *d != format!("SCAN {alias}"),
                        "{label}: {d}: {plan:?}"
                    );
                }
            }
        }
    }
}
