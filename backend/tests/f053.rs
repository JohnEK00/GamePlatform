//! F053: edit posts and replies (docs/API.md § F053 additions, docs/ARCHITECTURE.md § F053
//! additions, spec `docs/features/F053-edit-posts-and-replies.md` § 0 and § 6).

mod common;
/// `f053_cost` (`#[ignore]`).
#[path = "f053/cost.rs"]
mod cost;
/// The `f040_cost` scale and timing helpers (its own `f040_cost` test is compiled in too, as
/// `f040_cost::f040_cost`; `--ignored f053_cost` doesn't select it).
#[path = "f040/cost.rs"]
mod f040_cost;

use std::io::Cursor;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use axum::http::{Method, StatusCode};
use chrono::Utc;
use common::*;
use image::{DynamicImage, ImageFormat, Rgb, RgbImage};
use serde_json::{Value, json};
use tempfile::TempDir;
use webgame_server::ratelimit::Limit;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const POST_WINDOW: &str = "Posts can be edited for 24 hours after posting";
const REPLY_WINDOW: &str = "Replies can be edited for 24 hours after posting";
const POST_CONFLICT: &str = "This post was changed somewhere else. Close the editor and try again.";
const REPLY_CONFLICT: &str =
    "This reply was changed somewhere else. Close the editor and try again.";
const FORBIDDEN: &str = "You do not have permission to do that";
const BLOCKED: &str = "You can't interact with this user";
const REPLIES_OFF: &str = "Replies are turned off for this post";
const BODY_LEN: &str = "body must be 1–500 characters";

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

/// A text post; returns the `Post`.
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

async fn patch_post(t: &TestApp, tok: Option<&str>, pid: &str, body: Value) -> Resp {
    t.json(Method::PATCH, &format!("/api/posts/{pid}"), tok, body)
        .await
}

async fn patch_reply(t: &TestApp, tok: Option<&str>, rid: &str, body: Value) -> Resp {
    t.json(
        Method::PATCH,
        &format!("/api/post-replies/{rid}"),
        tok,
        body,
    )
    .await
}

/// A successful post edit from a never-edited (or `base`) state.
async fn edit_post_ok(t: &TestApp, tok: &str, pid: &str, body: Value) -> Value {
    ok(&patch_post(t, Some(tok), pid, body).await)
}

fn stamp_ago(d: chrono::Duration) -> String {
    (Utc::now() - d).to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

async fn backdate(t: &TestApp, table: &str, id: &str, d: chrono::Duration) {
    exec(
        t,
        &format!("UPDATE {table} SET created_at = ? WHERE id = ?"),
        &[&stamp_ago(d), id],
    )
    .await;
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

/// Stored `mention` notifications of the recipient (read, unread or withdrawn).
async fn stored_mentions(t: &TestApp, recipient: &str) -> i64 {
    count(
        t,
        "SELECT COUNT(*) FROM notifications WHERE recipient_id = ? AND kind = 'mention'",
        &[recipient],
    )
    .await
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

fn png(w: u32, h: u32) -> Vec<u8> {
    let mut out = Vec::new();
    DynamicImage::ImageRgb8(RgbImage::from_fn(w, h, |x, y| Rgb([x as u8, y as u8, 90])))
        .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
        .unwrap();
    out
}

async fn image_id(t: &TestApp, tok: &str) -> String {
    let r = t
        .multipart(
            Method::POST,
            "/api/post-images",
            Some(tok),
            &[Part::File("image", "photo.png", "image/png", &png(80, 80))],
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    s(&r.json()["id"])
}

/// A post with `n` fresh images (alts `""`); returns `(post, image ids)`.
async fn image_post(t: &TestApp, tok: &str, n: usize, body: &str) -> (Value, Vec<String>) {
    let mut ids = Vec::new();
    for _ in 0..n {
        ids.push(image_id(t, tok).await);
    }
    let refs: Vec<Value> = ids.iter().map(|i| json!({ "id": i })).collect();
    let v = created(
        t,
        tok,
        "/api/posts",
        json!({ "body": body, "images": refs }),
    )
    .await;
    (v, ids)
}

// ---------------------------------------------------------------------------
// Post edits
// ---------------------------------------------------------------------------

#[tokio::test]
async fn post_edit_changes_the_body_and_keeps_everything_else() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let (kai, _) = t.register("kai").await;
    let game = t.create_game(&mia, "Fox Run", "", true).await;
    let gid = s(&game["id"]);
    let p = created(
        &t,
        &mia,
        "/api/posts",
        json!({ "body": "Check out my gaem", "gameId": gid }),
    )
    .await;
    let pid = s(&p["id"]);
    assert_eq!(p["editedAt"], Value::Null);
    assert_eq!(p["canEdit"], true);
    ok_empty(&t, Method::PUT, &format!("/api/posts/{pid}/heart"), &kai).await;
    reply(&t, &kai, &pid, "nice", None).await;
    ok_empty(&t, Method::PUT, &format!("/api/posts/{pid}/pin"), &mia).await;
    ok_empty(&t, Method::PUT, &format!("/api/posts/{pid}/lock"), &mia).await;
    ok_empty(&t, Method::PUT, "/api/users/mia/follow", &kai).await;
    let before = get_ok(&t, &format!("/api/posts/{pid}"), Some(&mia)).await;

    let started = Utc::now();
    let v = edit_post_ok(
        &t,
        &mia,
        &pid,
        json!({ "body": "  Check out my game\r\n", "baseEditedAt": null }),
    )
    .await;
    assert_eq!(v["body"], "Check out my game");
    let edited = s(&v["editedAt"]);
    assert!(edited.ends_with('Z') && edited.len() == 24, "{edited}");
    let at = chrono::DateTime::parse_from_rfc3339(&edited).unwrap();
    assert!(at >= started - chrono::Duration::seconds(1), "{edited}");
    assert_eq!(v["canEdit"], true);
    // The edit response has no `notificationsMuted` (like the lock response).
    assert!(v.get("notificationsMuted").is_none(), "{v}");
    for k in [
        "id",
        "createdAt",
        "hearts",
        "replyCount",
        "pinned",
        "locked",
        "images",
        "attachment",
        "author",
        "path",
        "canDelete",
    ] {
        assert_eq!(v[k], before[k], "{k}");
    }
    assert_eq!(v["hearts"], 1);
    assert_eq!(v["replyCount"], 1);
    assert_eq!(v["pinned"], true);
    assert_eq!(v["locked"], true);
    assert_eq!(v["attachment"]["game"]["id"], gid.as_str());

    // Every read shows the new body and `editedAt`; `canEdit` only for the author.
    let check = |v: &Value, label: &str, can_edit: bool| {
        assert_eq!(v["body"], "Check out my game", "{label}");
        assert_eq!(v["editedAt"], edited.as_str(), "{label}");
        assert_eq!(v["canEdit"], can_edit, "{label}");
    };
    for (tok, can_edit) in [
        (Some(mia.as_str()), true),
        (Some(kai.as_str()), false),
        (None, false),
    ] {
        let label = format!("{:?}", tok.map(|_| "signed in"));
        check(
            &get_ok(&t, &format!("/api/posts/{pid}"), tok).await,
            &format!("permalink {label}"),
            can_edit,
        );
        check(
            &get_ok(&t, "/api/users/mia/posts", tok).await["items"][0],
            &format!("profile {label}"),
            can_edit,
        );
        check(
            &get_ok(&t, &format!("/api/games/{gid}/posts"), tok).await["items"][0],
            &format!("game posts {label}"),
            can_edit,
        );
    }
    let feed = get_ok(&t, "/api/feed?limit=50", Some(&kai)).await;
    let item = feed["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["kind"] == "postCreated")
        .unwrap_or_else(|| panic!("no postCreated: {feed}"))
        .clone();
    check(&item["post"], "feed", false);
    // The feed has no new item and every list keeps its order.
    assert_eq!(
        feed["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|i| i["kind"] == "postCreated")
            .count(),
        1
    );
    // No notification about the edit itself.
    assert!(
        notifs(&t, &kai)
            .await
            .iter()
            .all(|n| n["kind"] != "mention"),
    );
}

#[tokio::test]
async fn post_edit_no_op_leaves_edited_at_alone() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let pid = s(&post(&t, &mia, "Hello world").await["id"]);
    // The same text after normalisation.
    let v = edit_post_ok(&t, &mia, &pid, json!({ "body": "Hello world   \r\n" })).await;
    assert_eq!(v["editedAt"], Value::Null);
    assert_eq!(v["body"], "Hello world");
    assert_eq!(v["canEdit"], true);
    let stored: Option<String> = sqlx::query_scalar("SELECT edited_at FROM posts WHERE id = ?")
        .bind(&pid)
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert_eq!(stored, None);
    // `images: []` and `null` mean none.
    for images in [json!([]), Value::Null] {
        let v = edit_post_ok(
            &t,
            &mia,
            &pid,
            json!({ "body": "Hello world", "images": images }),
        )
        .await;
        assert_eq!(v["editedAt"], Value::Null);
    }
}

#[tokio::test]
async fn post_edit_alt_text_and_image_rules() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let (p, ids) = image_post(&t, &mia, 2, "").await;
    let pid = s(&p["id"]);
    assert_eq!(p["body"], "");
    let (other, other_ids) = image_post(&t, &mia, 1, "other").await;
    let _ = other;

    // Alt-only: that alt changes, the other image's doesn't, `editedAt` is set.
    let v = edit_post_ok(
        &t,
        &mia,
        &pid,
        json!({ "body": "", "images": [{ "id": ids[0], "alt": "  A red fox " }] }),
    )
    .await;
    assert_eq!(v["images"][0]["id"], ids[0].as_str());
    assert_eq!(v["images"][0]["alt"], "A red fox");
    assert_eq!(v["images"][1]["alt"], "");
    assert_eq!(v["body"], "");
    let e1 = s(&v["editedAt"]);
    // The same alt again: a no-op (the stored alt is compared after `validate_alt`).
    let v = edit_post_ok(
        &t,
        &mia,
        &pid,
        json!({ "body": "", "images": [{ "id": ids[0], "alt": "A red fox" }], "baseEditedAt": e1 }),
    )
    .await;
    assert_eq!(v["editedAt"], e1.as_str());
    // `alt: null` and absent mean "" (clears it).
    let v = edit_post_ok(
        &t,
        &mia,
        &pid,
        json!({ "body": "", "images": [{ "id": ids[0], "alt": null }], "baseEditedAt": e1 }),
    )
    .await;
    assert_eq!(v["images"][0]["alt"], "");
    let e2 = s(&v["editedAt"]);
    assert_ne!(e2, e1);

    // An image-only post saved with an empty body → 200.
    let v = edit_post_ok(&t, &mia, &pid, json!({ "body": "  ", "baseEditedAt": e2 })).await;
    assert_eq!(v["editedAt"], e2.as_str());
    // Image order and ids never change.
    let ids_now: Vec<String> = v["images"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| s(&i["id"]))
        .collect();
    assert_eq!(ids_now, ids);

    // A text-only post can't be emptied.
    let tp = s(&post(&t, &mia, "words").await["id"]);
    assert_422(
        &patch_post(&t, Some(&mia), &tp, json!({ "body": "" })).await,
        BODY_LEN,
    );
    // The create messages.
    for (body, msg) in [
        ("é".repeat(501), BODY_LEN),
        (["l"; 13].join("\n"), "body must be at most 12 lines"),
        ("a\tb".to_string(), "body must be plain text"),
    ] {
        assert_422(
            &patch_post(&t, Some(&mia), &tp, json!({ "body": body })).await,
            msg,
        );
        assert_422(
            &patch_post(&t, Some(&mia), &pid, json!({ "body": body })).await,
            msg,
        );
    }

    // The image list rules, first failure wins.
    let five: Vec<Value> = (0..5).map(|i| json!({ "id": format!("x{i}") })).collect();
    assert_422(
        &patch_post(&t, Some(&mia), &pid, json!({ "body": "", "images": five })).await,
        "A post can have at most 4 images",
    );
    assert_422(
        &patch_post(
            &t,
            Some(&mia),
            &pid,
            json!({ "body": "", "images": [{ "id": ids[0] }, { "id": ids[0] }] }),
        )
        .await,
        "Each image can be listed only once",
    );
    assert_422(
        &patch_post(
            &t,
            Some(&mia),
            &pid,
            json!({ "body": "", "images": [{ "id": ids[0], "alt": "é".repeat(401) }] }),
        )
        .await,
        "alt must be at most 400 characters",
    );
    assert_422(
        &patch_post(
            &t,
            Some(&mia),
            &pid,
            json!({ "body": "", "images": [{ "id": ids[0], "alt": "a\nb" }] }),
        )
        .await,
        "alt must be plain text",
    );
    // Another post's image as entry 2 (inside the transaction, after the base check).
    let r = patch_post(
        &t,
        Some(&mia),
        &pid,
        json!({
            "body": "",
            "images": [{ "id": ids[1], "alt": "x" }, { "id": other_ids[0], "alt": "stolen" }],
            "baseEditedAt": e2,
        }),
    )
    .await;
    assert_422(&r, "Image 2 isn't part of this post");
    // Nothing was written.
    let alts: Vec<String> =
        sqlx::query_scalar("SELECT alt FROM post_images ORDER BY post_id, position")
            .fetch_all(&t.state.db)
            .await
            .unwrap();
    assert!(alts.iter().all(|a| a.is_empty()), "{alts:?}");
    // An unknown id also fails (k = 1).
    let r = patch_post(
        &t,
        Some(&mia),
        &pid,
        json!({ "body": "", "images": [{ "id": "nope", "alt": "x" }], "baseEditedAt": e2 }),
    )
    .await;
    assert_422(&r, "Image 1 isn't part of this post");
    let v = get_ok(&t, &format!("/api/posts/{pid}"), None).await;
    assert_eq!(v["editedAt"], e2.as_str());

    // Body rules come before the image rules.
    let r = patch_post(
        &t,
        Some(&mia),
        &tp,
        json!({ "body": "", "images": (0..5).map(|i| json!({ "id": format!("x{i}") })).collect::<Vec<_>>() }),
    )
    .await;
    assert_422(&r, BODY_LEN);
}

#[tokio::test]
async fn post_edit_auth_errors_and_json() {
    let t = admin_app().await;
    let (mia, _) = t.register("mia").await;
    let (kai, _) = t.register("kai").await;
    let (boss, _) = t.register("boss").await;
    let pid = s(&post(&t, &mia, "mine").await["id"]);
    let body = json!({ "body": "changed" });
    let r = patch_post(&t, None, &pid, body.clone()).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    // Unauthenticated wins over a bad body.
    let r = t
        .send(
            Method::PATCH,
            &format!("/api/posts/{pid}"),
            None,
            Some("application/json"),
            b"{".to_vec(),
            &[],
        )
        .await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    assert_error(
        &patch_post(&t, Some(&kai), &pid, body.clone()).await,
        StatusCode::FORBIDDEN,
        "forbidden",
        FORBIDDEN,
    );
    // Admins can't edit someone else's post either.
    assert_error(
        &patch_post(&t, Some(&boss), &pid, body.clone()).await,
        StatusCode::FORBIDDEN,
        "forbidden",
        FORBIDDEN,
    );
    let me = get_ok(&t, &format!("/api/posts/{pid}"), Some(&boss)).await;
    assert_eq!(me["canEdit"], false);
    assert_eq!(me["canDelete"], true);
    assert_error(
        &patch_post(&t, Some(&mia), "nope", body.clone()).await,
        StatusCode::NOT_FOUND,
        "not_found",
        "Post not found",
    );
    // JSON: malformed → 400; `body` missing or not a string → 422 (the shared JSON extractor,
    // as on create).
    let r = t
        .send(
            Method::PATCH,
            &format!("/api/posts/{pid}"),
            Some(&mia),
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
    ] {
        let r = patch_post(&t, Some(&mia), &pid, bad.clone()).await;
        assert_eq!(
            r.status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{bad}: {}",
            r.text()
        );
        assert_eq!(r.error_code(), "validation");
    }
    let v = get_ok(&t, &format!("/api/posts/{pid}"), None).await;
    assert_eq!(v["body"], "mine");
    assert_eq!(v["editedAt"], Value::Null);
}

#[tokio::test]
async fn post_edit_window() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let old = s(&post(&t, &mia, "old").await["id"]);
    let fresh = s(&post(&t, &mia, "fresh").await["id"]);
    backdate(
        &t,
        "posts",
        &old,
        chrono::Duration::hours(24) + chrono::Duration::seconds(1),
    )
    .await;
    backdate(
        &t,
        "posts",
        &fresh,
        chrono::Duration::hours(23) + chrono::Duration::minutes(59),
    )
    .await;
    assert_422(
        &patch_post(&t, Some(&mia), &old, json!({ "body": "new" })).await,
        POST_WINDOW,
    );
    let v = edit_post_ok(&t, &mia, &fresh, json!({ "body": "new" })).await;
    assert_eq!(v["body"], "new");
    // `canEdit` on every list: false after 24 hours.
    let list = get_ok(&t, "/api/users/mia/posts", Some(&mia)).await;
    for item in list["items"].as_array().unwrap() {
        assert_eq!(item["canEdit"], item["id"] == fresh.as_str(), "{item}");
    }
    assert_eq!(
        get_ok(&t, &format!("/api/posts/{old}"), Some(&mia)).await["canEdit"],
        false
    );
    // The window comes after the author check and the rate limit.
    let (kai, _) = t.register("kai").await;
    assert_eq!(
        patch_post(&t, Some(&kai), &old, json!({ "body": "x" }))
            .await
            .status,
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn post_edit_optimistic_check() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let pid = s(&post(&t, &mia, "one").await["id"]);
    let v = edit_post_ok(
        &t,
        &mia,
        &pid,
        json!({ "body": "two", "baseEditedAt": null }),
    )
    .await;
    let e1 = s(&v["editedAt"]);
    // A stale editor (opened before the first save): 409, even with the stored text.
    for body in [
        json!({ "body": "three", "baseEditedAt": null }),
        json!({ "body": "two", "baseEditedAt": null }),
        json!({ "body": "three" }),
        json!({ "body": "three", "baseEditedAt": "2026-01-01T00:00:00.000Z" }),
    ] {
        assert_error(
            &patch_post(&t, Some(&mia), &pid, body).await,
            StatusCode::CONFLICT,
            "conflict",
            POST_CONFLICT,
        );
    }
    let v = edit_post_ok(
        &t,
        &mia,
        &pid,
        json!({ "body": "three", "baseEditedAt": e1 }),
    )
    .await;
    assert_eq!(v["body"], "three");
    let e2 = s(&v["editedAt"]);
    // Strictly increasing (review 18 L2), so the stale `e1` below always conflicts.
    assert!(e2 > e1, "{e1} {e2}");
    assert_error(
        &patch_post(
            &t,
            Some(&mia),
            &pid,
            json!({ "body": "x", "baseEditedAt": e1 }),
        )
        .await,
        StatusCode::CONFLICT,
        "conflict",
        POST_CONFLICT,
    );
}

#[tokio::test]
async fn post_edit_rate_limit_is_its_own_shared_bucket() {
    let t = setup_with(|c| c.rate_limit = true).await;
    let (mia, _) = t.register("mia").await;
    let (kai, _) = t.register("kai").await;
    let pid = s(&post(&t, &mia, "post").await["id"]);
    let rid = s(&reply(&t, &mia, &pid, "reply", None).await["id"]);
    // 30 edits, shared by posts and replies (no-ops spend a token too).
    for i in 0..30 {
        let r = if i % 3 == 0 {
            patch_reply(&t, Some(&mia), &rid, json!({ "body": "reply" })).await
        } else {
            patch_post(&t, Some(&mia), &pid, json!({ "body": "post" })).await
        };
        assert_eq!(r.status, StatusCode::OK, "{i}: {}", r.text());
    }
    for r in [
        patch_post(&t, Some(&mia), &pid, json!({ "body": "post" })).await,
        patch_reply(&t, Some(&mia), &rid, json!({ "body": "reply" })).await,
    ] {
        assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{}", r.text());
        assert_eq!(r.error_code(), "rate_limited");
        assert!(r.header("retry-after").parse::<u64>().unwrap() >= 1);
    }
    // The 403 comes before the bucket: someone else isn't charged and isn't told.
    assert_eq!(
        patch_post(&t, Some(&kai), &pid, json!({ "body": "x" }))
            .await
            .status,
        StatusCode::FORBIDDEN
    );
    // `Limit::Post` and `Limit::PostReply` weren't spent: 9 more posts (10 in the window) and
    // more replies still work.
    for i in 0..9 {
        post(&t, &mia, &format!("more {i}")).await;
    }
    let r = t
        .json(
            Method::POST,
            "/api/posts",
            Some(&mia),
            json!({ "body": "11th" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
    reply(&t, &mia, &pid, "another", None).await;
    // After the window, editing works again.
    t.clock.advance(Duration::from_secs(600));
    ok(&patch_post(&t, Some(&mia), &pid, json!({ "body": "post" })).await);
}

#[tokio::test]
async fn post_edit_updates_the_link_preview() {
    let web_dir = test_dir();
    let web: PathBuf = web_dir.path().to_path_buf();
    std::fs::write(
        web.join("index.html"),
        "<!doctype html>\n<html>\n  <head>\n    <!-- pf:meta -->\n    <title>Pixelforge Arcade</title>\n    <!-- /pf:meta -->\n  </head>\n  <body></body>\n</html>\n",
    )
    .unwrap();
    let dist = web.clone();
    let t = setup_with(move |c| {
        c.web_dist = Some(dist);
        c.public_origin = Some("https://arcade.test".into());
    })
    .await;
    let _keep: &TempDir = &web_dir;
    let (mia, _) = t.register("mia").await;
    let pid = s(&post(&t, &mia, "first words").await["id"]);
    let page = |t: &TestApp, pid: String| {
        let router = t.router.clone();
        async move {
            use http_body_util::BodyExt;
            use tower::ServiceExt;
            let res = router
                .oneshot(
                    axum::http::Request::builder()
                        .uri(format!("/p/{pid}"))
                        .header("host", "localhost:8080")
                        .body(axum::body::Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::OK);
            String::from_utf8(res.into_body().collect().await.unwrap().to_bytes().to_vec()).unwrap()
        }
    };
    assert!(page(&t, pid.clone()).await.contains("first words"));
    edit_post_ok(&t, &mia, &pid, json!({ "body": "second words" })).await;
    let html = page(&t, pid.clone()).await;
    assert!(html.contains("second words"), "{html}");
    assert!(!html.contains("first words"), "{html}");
}

// ---------------------------------------------------------------------------
// Reply edits
// ---------------------------------------------------------------------------

#[tokio::test]
async fn reply_edit_basics() {
    let t = admin_app().await;
    let (mia, _) = t.register("mia").await;
    let (kai, _) = t.register("kai").await;
    let (boss, _) = t.register("boss").await;
    let pid = s(&post(&t, &mia, "post").await["id"]);
    let r = reply(&t, &kai, &pid, "helo", None).await;
    let rid = s(&r["id"]);
    assert_eq!(r["editedAt"], Value::Null);
    assert_eq!(r["canEdit"], true);

    let v = ok(&patch_reply(&t, Some(&kai), &rid, json!({ "body": " hello \r\n" })).await);
    assert_eq!(v["body"], "hello");
    assert_eq!(v["myHeart"], false);
    assert_eq!(v["canEdit"], true);
    assert_eq!(v["canDelete"], true);
    assert_eq!(v["createdAt"], r["createdAt"]);
    assert_eq!(v["postId"], pid.as_str());
    let e1 = s(&v["editedAt"]);
    // The thread shows it; `canEdit` only for the reply's author.
    for (tok, can_edit) in [
        (Some(kai.as_str()), true),
        (Some(mia.as_str()), false),
        (Some(boss.as_str()), false),
        (None, false),
    ] {
        let list = get_ok(&t, &format!("/api/posts/{pid}/replies"), tok).await;
        let item = &list["items"][0];
        assert_eq!(item["body"], "hello");
        assert_eq!(item["editedAt"], e1.as_str());
        assert_eq!(item["canEdit"], can_edit);
    }
    // No-op.
    let v = ok(&patch_reply(
        &t,
        Some(&kai),
        &rid,
        json!({ "body": "hello", "baseEditedAt": e1 }),
    )
    .await);
    assert_eq!(v["editedAt"], e1.as_str());
    // Never empty; the create messages.
    for (body, msg) in [
        ("   ".to_string(), BODY_LEN),
        ("é".repeat(501), BODY_LEN),
        (["l"; 13].join("\n"), "body must be at most 12 lines"),
        ("a\tb".to_string(), "body must be plain text"),
    ] {
        assert_422(
            &patch_reply(
                &t,
                Some(&kai),
                &rid,
                json!({ "body": body, "baseEditedAt": e1 }),
            )
            .await,
            msg,
        );
    }
    // Auth, ownership (the post's author and admins included), 404.
    assert_eq!(
        patch_reply(&t, None, &rid, json!({ "body": "x" }))
            .await
            .status,
        StatusCode::UNAUTHORIZED
    );
    for tok in [&mia, &boss] {
        assert_error(
            &patch_reply(
                &t,
                Some(tok),
                &rid,
                json!({ "body": "x", "baseEditedAt": e1 }),
            )
            .await,
            StatusCode::FORBIDDEN,
            "forbidden",
            FORBIDDEN,
        );
    }
    assert_error(
        &patch_reply(&t, Some(&kai), "nope", json!({ "body": "x" })).await,
        StatusCode::NOT_FOUND,
        "not_found",
        "Reply not found",
    );
    // Conflict.
    for body in [
        json!({ "body": "again" }),
        json!({ "body": "hello", "baseEditedAt": null }),
    ] {
        assert_error(
            &patch_reply(&t, Some(&kai), &rid, body).await,
            StatusCode::CONFLICT,
            "conflict",
            REPLY_CONFLICT,
        );
    }
    // JSON.
    let r = patch_reply(&t, Some(&kai), &rid, json!({ "baseEditedAt": e1 })).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.text());
    // The window.
    let old = s(&reply(&t, &kai, &pid, "old", None).await["id"]);
    backdate(
        &t,
        "post_replies",
        &old,
        chrono::Duration::hours(24) + chrono::Duration::seconds(1),
    )
    .await;
    assert_422(
        &patch_reply(&t, Some(&kai), &old, json!({ "body": "new" })).await,
        REPLY_WINDOW,
    );
    let list = get_ok(&t, &format!("/api/posts/{pid}/replies"), Some(&kai)).await;
    let old_item = list["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == old.as_str())
        .unwrap()
        .clone();
    assert_eq!(old_item["canEdit"], false);
    let fresh = s(&reply(&t, &kai, &pid, "fresh", None).await["id"]);
    backdate(
        &t,
        "post_replies",
        &fresh,
        chrono::Duration::hours(23) + chrono::Duration::minutes(59),
    )
    .await;
    ok(&patch_reply(&t, Some(&kai), &fresh, json!({ "body": "fresher" })).await);
    // Deleted meanwhile: 404, nothing resurrected.
    ok_empty(
        &t,
        Method::DELETE,
        &format!("/api/post-replies/{fresh}"),
        &kai,
    )
    .await;
    assert_error(
        &patch_reply(&t, Some(&kai), &fresh, json!({ "body": "zombie" })).await,
        StatusCode::NOT_FOUND,
        "not_found",
        "Reply not found",
    );
}

#[tokio::test]
async fn reply_edit_blocks_mirror_create() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let (kai, _) = t.register("kai").await;
    let (sam, _) = t.register("sam").await;
    let (zed, _) = t.register("zed").await;
    let pid = s(&post(&t, &mia, "post").await["id"]);
    let sam_reply = s(&reply(&t, &sam, &pid, "first", None).await["id"]);
    let rid = s(&reply(&t, &kai, &pid, "hi @zed", Some(&sam_reply)).await["id"]);
    let body = json!({ "body": "hi again @zed" });
    // The post's author, then the `replyTo` user, each either way.
    for (blocker, blocked) in [(&mia, "kai"), (&kai, "mia"), (&sam, "kai"), (&kai, "sam")] {
        block(&t, blocker, blocked).await;
        assert_error(
            &patch_reply(&t, Some(&kai), &rid, body.clone()).await,
            StatusCode::FORBIDDEN,
            "forbidden",
            BLOCKED,
        );
        unblock(&t, blocker, blocked).await;
    }
    // An unrelated mentioned user: allowed (stored, not notified).
    block(&t, &zed, "kai").await;
    let v = ok(&patch_reply(&t, Some(&kai), &rid, body.clone()).await);
    assert_eq!(v["body"], "hi again @zed");
    assert_eq!(names(&v), ["zed"]);
}

#[tokio::test]
async fn reply_edit_on_a_locked_post() {
    let t = admin_app().await;
    let (mia, _) = t.register("mia").await;
    let (kai, _) = t.register("kai").await;
    let (boss, _) = t.register("boss").await;
    let pid = s(&post(&t, &mia, "post").await["id"]);
    let kai_reply = s(&reply(&t, &kai, &pid, "kai's", None).await["id"]);
    let mia_reply = s(&reply(&t, &mia, &pid, "mia's", None).await["id"]);
    let boss_reply = s(&reply(&t, &boss, &pid, "boss's", None).await["id"]);
    ok_empty(&t, Method::PUT, &format!("/api/posts/{pid}/lock"), &mia).await;

    assert_422(
        &patch_reply(&t, Some(&kai), &kai_reply, json!({ "body": "edited" })).await,
        REPLIES_OFF,
    );
    let v = ok(&patch_reply(&t, Some(&mia), &mia_reply, json!({ "body": "edited" })).await);
    assert_eq!(v["canEdit"], true);
    let v = ok(&patch_reply(&t, Some(&boss), &boss_reply, json!({ "body": "edited" })).await);
    assert_eq!(v["canEdit"], true);
    let can_edit = |list: &Value, id: &str| {
        list["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|i| i["id"] == id)
            .unwrap()["canEdit"]
            .clone()
    };
    let as_kai = get_ok(&t, &format!("/api/posts/{pid}/replies"), Some(&kai)).await;
    assert_eq!(can_edit(&as_kai, &kai_reply), false);
    let as_mia = get_ok(&t, &format!("/api/posts/{pid}/replies"), Some(&mia)).await;
    assert_eq!(can_edit(&as_mia, &mia_reply), true);
    assert_eq!(can_edit(&as_mia, &kai_reply), false);
    let as_boss = get_ok(&t, &format!("/api/posts/{pid}/replies"), Some(&boss)).await;
    assert_eq!(can_edit(&as_boss, &boss_reply), true);
    // Unlocked again: Kai can edit.
    ok_empty(&t, Method::DELETE, &format!("/api/posts/{pid}/lock"), &mia).await;
    let as_kai = get_ok(&t, &format!("/api/posts/{pid}/replies"), Some(&kai)).await;
    assert_eq!(can_edit(&as_kai, &kai_reply), true);
    ok(&patch_reply(&t, Some(&kai), &kai_reply, json!({ "body": "edited" })).await);
}

// ---------------------------------------------------------------------------
// Mentions
// ---------------------------------------------------------------------------

#[tokio::test]
async fn post_mentions_are_re_resolved() {
    let t = setup().await;
    let (author, _) = t.register("creator").await;
    let (mia, mia_id) = t.register("mia").await;
    let (sam, sam_id) = t.register("sam").await;
    let p = post(&t, &author, "Hi @mia").await;
    let pid = s(&p["id"]);
    assert_eq!(mention_notifs(&t, &mia).await.len(), 1);
    let original = mention_notifs(&t, &mia).await[0].clone();
    assert_eq!(original["read"], false);

    // Adding Sam notifies Sam once; Mia gets nothing new.
    let v = edit_post_ok(&t, &author, &pid, json!({ "body": "Hi @mia and @sam" })).await;
    assert_eq!(names(&v), ["mia", "sam"]);
    let mut base = v["editedAt"].clone();
    let sam_n = mention_notifs(&t, &sam).await;
    assert_eq!(sam_n.len(), 1);
    assert_eq!(sam_n[0]["mentionIn"], "post");
    assert_eq!(sam_n[0]["excerpt"], "Hi @mia and @sam");
    assert_eq!(mention_notifs(&t, &mia).await.len(), 1);
    assert_eq!(stored_mentions(&t, &mia_id).await, 1);

    // Removing Mia withdraws her unread one (list and count).
    let unread_before = unread(&t, &mia).await;
    let v = edit_post_ok(
        &t,
        &author,
        &pid,
        json!({ "body": "Hi @sam", "baseEditedAt": base }),
    )
    .await;
    base = v["editedAt"].clone();
    assert_eq!(names(&v), ["sam"]);
    assert!(mention_notifs(&t, &mia).await.is_empty());
    assert_eq!(unread(&t, &mia).await, unread_before - 1);
    assert_eq!(mention_notifs(&t, &sam).await.len(), 1);

    // Back: restored unread in place, with its original `updatedAt`.
    let v = edit_post_ok(
        &t,
        &author,
        &pid,
        json!({ "body": "Hi @mia", "baseEditedAt": base }),
    )
    .await;
    base = v["editedAt"].clone();
    let back = mention_notifs(&t, &mia).await;
    assert_eq!(back.len(), 1);
    assert_eq!(back[0]["id"], original["id"]);
    assert_eq!(back[0]["read"], false);
    assert_eq!(back[0]["updatedAt"], original["updatedAt"]);
    assert_eq!(unread(&t, &mia).await, unread_before);
    // Sam was removed: withdrawn.
    assert!(mention_notifs(&t, &sam).await.is_empty());

    // Toggling Mia five more times (ending mentioned, with Sam back): still one each.
    for i in 0..5 {
        let body = if i % 2 == 0 {
            "Hi @mia @sam"
        } else {
            "Hi @sam"
        };
        let v = edit_post_ok(
            &t,
            &author,
            &pid,
            json!({ "body": body, "baseEditedAt": base }),
        )
        .await;
        base = v["editedAt"].clone();
    }
    assert_eq!(stored_mentions(&t, &mia_id).await, 1);
    assert_eq!(stored_mentions(&t, &sam_id).await, 1);
    assert_eq!(mention_notifs(&t, &mia).await.len(), 1);
    assert_eq!(mention_notifs(&t, &sam).await.len(), 1);
    let events: i64 = count(
        &t,
        "SELECT COUNT(*) FROM notification_events e JOIN notifications n \
         ON n.id = e.notification_id WHERE n.recipient_id = ? AND n.kind = 'mention'",
        &[&mia_id],
    )
    .await;
    assert_eq!(events, 1);

    // A read notification is kept when the mention is removed, and not duplicated on re-add.
    mark_all_read(&t, &mia).await;
    let v = edit_post_ok(
        &t,
        &author,
        &pid,
        json!({ "body": "Hi nobody", "baseEditedAt": base }),
    )
    .await;
    base = v["editedAt"].clone();
    let kept = mention_notifs(&t, &mia).await;
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0]["read"], true);
    assert_eq!(kept[0]["excerpt"], "Hi nobody");
    edit_post_ok(
        &t,
        &author,
        &pid,
        json!({ "body": "Hi @mia", "baseEditedAt": base }),
    )
    .await;
    let again = mention_notifs(&t, &mia).await;
    assert_eq!(again.len(), 1);
    assert_eq!(again[0]["read"], true);
    assert_eq!(stored_mentions(&t, &mia_id).await, 1);
}

#[tokio::test]
async fn reply_mentions_skip_the_post_author_and_reply_to() {
    let t = setup().await;
    let (mia, mia_id) = t.register("mia").await;
    let (kai, _) = t.register("kai").await;
    let (sam, sam_id) = t.register("sam").await;
    let (zed, zed_id) = t.register("zed").await;
    let pid = s(&post(&t, &mia, "post").await["id"]);
    let first = s(&reply(&t, &sam, &pid, "first", None).await["id"]);
    let rid = s(&reply(&t, &kai, &pid, "answer", Some(&first)).await["id"]);
    let v = ok(&patch_reply(&t, Some(&kai), &rid, json!({ "body": "@mia @sam @zed" })).await);
    assert_eq!(names(&v), ["mia", "sam", "zed"]);
    assert_eq!(stored_mentions(&t, &mia_id).await, 0);
    assert_eq!(stored_mentions(&t, &sam_id).await, 0);
    assert_eq!(stored_mentions(&t, &zed_id).await, 1);
    let n = mention_notifs(&t, &zed).await;
    assert_eq!(n[0]["mentionIn"], "postReply");
    assert_eq!(n[0]["excerpt"], "@mia @sam @zed");
    // Removing them withdraws only Zed's.
    let base = v["editedAt"].clone();
    ok(&patch_reply(
        &t,
        Some(&kai),
        &rid,
        json!({ "body": "nobody", "baseEditedAt": base }),
    )
    .await);
    assert!(mention_notifs(&t, &zed).await.is_empty());
    // The post's author still has their `postReply` notifications.
    assert!(
        notifs(&t, &mia)
            .await
            .iter()
            .any(|n| n["kind"] == "postReply")
    );
    assert!(
        notifs(&t, &sam)
            .await
            .iter()
            .any(|n| n["kind"] == "postReply")
    );
}

#[tokio::test]
async fn added_mentions_follow_blocks_settings_mutes_and_the_limit() {
    let t = setup_with(|c| c.rate_limit = true).await;
    let (author, author_id) = t.register("creator").await;
    let (blocker, blocker_id) = t.register("blocker").await;
    let (quiet, quiet_id) = t.register("quiet").await;
    let (muter, muter_id) = t.register("muter").await;
    let (fresh, fresh_id) = t.register("fresh").await;
    let _ = fresh;
    block(&t, &blocker, "creator").await;
    let r = t
        .json(
            Method::PUT,
            "/api/notifications/settings",
            Some(&quiet),
            json!({ "mentions": false }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let pid = s(&post(&t, &author, "plain").await["id"]);
    ok_empty(
        &t,
        Method::PUT,
        &format!("/api/notifications/mutes/posts/{pid}"),
        &muter,
    )
    .await;
    let v = edit_post_ok(
        &t,
        &author,
        &pid,
        json!({ "body": "@blocker @quiet @muter" }),
    )
    .await;
    assert_eq!(names(&v), ["blocker", "quiet", "muter"]);
    for id in [&blocker_id, &quiet_id, &muter_id] {
        assert_eq!(stored_mentions(&t, id).await, 0, "{id}");
    }
    // An empty `Limit::MentionNotify`: the edit is 200 and nobody is notified.
    for _ in 0..50 {
        let _ = t
            .state
            .limiter
            .check(Limit::MentionNotify, &format!("user:{author_id}"));
    }
    let base = v["editedAt"].clone();
    let v = edit_post_ok(
        &t,
        &author,
        &pid,
        json!({ "body": "@blocker @quiet @muter @fresh", "baseEditedAt": base }),
    )
    .await;
    assert_eq!(names(&v), ["blocker", "quiet", "muter", "fresh"]);
    assert_eq!(stored_mentions(&t, &fresh_id).await, 0);
    // Not notified by later edits either (Fresh is in "old" now).
    t.clock.advance(Duration::from_secs(3600));
    let base = v["editedAt"].clone();
    edit_post_ok(
        &t,
        &author,
        &pid,
        json!({ "body": "@fresh again", "baseEditedAt": base }),
    )
    .await;
    assert_eq!(stored_mentions(&t, &fresh_id).await, 0);
}

#[tokio::test]
async fn a_reused_name_is_linked_and_notified_after_an_edit() {
    let t = setup().await;
    let (author, _) = t.register("creator").await;
    let (_, old_id) = t.register("mia").await;
    let pid = s(&post(&t, &author, "Hi @mia").await["id"]);
    exec(&t, "DELETE FROM users WHERE id = ?", &[&old_id]).await;
    let v = get_ok(&t, &format!("/api/posts/{pid}"), None).await;
    assert!(names(&v).is_empty());
    let (mia2, new_id) = t.register("mia").await;
    assert_ne!(new_id, old_id);
    // A body change re-resolves against today's users.
    let v = edit_post_ok(&t, &author, &pid, json!({ "body": "Hi @mia!" })).await;
    assert_eq!(names(&v), ["mia"]);
    assert_eq!(v["mentions"][0]["id"], new_id.as_str());
    assert_eq!(mention_notifs(&t, &mia2).await.len(), 1);
    let base = v["editedAt"].clone();
    edit_post_ok(
        &t,
        &author,
        &pid,
        json!({ "body": "Hi @mia!!", "baseEditedAt": base }),
    )
    .await;
    assert_eq!(stored_mentions(&t, &new_id).await, 1);
}

#[tokio::test]
async fn alt_only_edits_leave_mentions_alone() {
    let t = setup().await;
    let (author, _) = t.register("creator").await;
    let (p, ids) = image_post(&t, &author, 1, "Hi @zed").await;
    let pid = s(&p["id"]);
    assert!(names(&p).is_empty());
    // Zed signs up after the post: only a body change would link them.
    let (zed, zed_id) = t.register("zed").await;
    let v = edit_post_ok(
        &t,
        &author,
        &pid,
        json!({ "body": "Hi @zed", "images": [{ "id": ids[0], "alt": "a fox" }] }),
    )
    .await;
    assert!(v["editedAt"].is_string());
    assert!(names(&v).is_empty());
    assert_eq!(stored_mentions(&t, &zed_id).await, 0);
    assert!(mention_notifs(&t, &zed).await.is_empty());
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

#[tokio::test]
async fn reports_keep_the_reported_text() {
    let t = admin_app().await;
    let (mia, _) = t.register("mia").await;
    let (sam, _) = t.register("sam").await;
    let (boss, _) = t.register("boss").await;
    let long = "x".repeat(300);
    let pid = s(&post(&t, &mia, &long).await["id"]);
    let report = |target_type: &str, id: &str| json!({ "targetType": target_type, "targetId": id, "reason": "spam" });
    let r = created(&t, &sam, "/api/reports", report("post", &pid)).await;
    assert_eq!(r["targetText"], long.as_str());
    assert_eq!(r["targetPreview"].as_str().unwrap().chars().count(), 140);
    assert_eq!(r["targetEditedAt"], Value::Null);
    let report_id = s(&r["id"]);

    // An image-only post: "".
    let (ip, _) = image_post(&t, &mia, 1, "").await;
    let ir = created(&t, &sam, "/api/reports", report("post", &s(&ip["id"]))).await;
    assert_eq!(ir["targetText"], "");
    assert_eq!(ir["targetPreview"], "Image post");

    // A reply.
    let rid = s(&reply(&t, &mia, &pid, "rude reply", None).await["id"]);
    let rr = created(&t, &sam, "/api/reports", report("postReply", &rid)).await;
    assert_eq!(rr["targetText"], "rude reply");
    assert_eq!(rr["targetEditedAt"], Value::Null);

    // Other types: null.
    let game = t.create_game(&mia, "G", "", true).await;
    let gr = created(&t, &sam, "/api/reports", report("game", &s(&game["id"]))).await;
    let ur = created(
        &t,
        &sam,
        "/api/reports",
        report("user", &user_id_of(&t, "mia").await),
    )
    .await;
    let c = created(
        &t,
        &mia,
        &format!("/api/games/{}/comments", s(&game["id"])),
        json!({ "body": "a comment" }),
    )
    .await;
    let cr = created(&t, &sam, "/api/reports", report("comment", &s(&c["id"]))).await;
    for v in [&gr, &ur] {
        assert_eq!(v["targetText"], Value::Null, "{v}");
        assert_eq!(v["targetEditedAt"], Value::Null, "{v}");
    }
    // F057: comment reports keep the whole comment too (never edited yet: no edit time).
    assert_eq!(cr["targetText"], "a comment", "{cr}");
    assert_eq!(cr["targetEditedAt"], Value::Null, "{cr}");

    // The author edits: the report keeps the text, `targetEditedAt` shows the edit.
    let v = edit_post_ok(&t, &mia, &pid, json!({ "body": "benign now" })).await;
    let edited = s(&v["editedAt"]);
    let rv = ok(&patch_reply(&t, Some(&mia), &rid, json!({ "body": "sorry" })).await);
    let reply_edited = s(&rv["editedAt"]);
    let list = get_ok(&t, "/api/admin/reports?status=open&perPage=50", Some(&boss)).await;
    let find = |id: &str| {
        list["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == id)
            .unwrap()
            .clone()
    };
    let row = find(&report_id);
    assert_eq!(row["targetText"], long.as_str());
    assert_eq!(row["targetEditedAt"], edited.as_str());
    let row = find(&s(&rr["id"]));
    assert_eq!(row["targetText"], "rude reply");
    assert_eq!(row["targetEditedAt"], reply_edited.as_str());
    assert_eq!(find(&s(&gr["id"]))["targetEditedAt"], Value::Null);
    // A report row from before F053: null text.
    exec(
        &t,
        "UPDATE reports SET target_text = NULL WHERE id = ?",
        &[&s(&ir["id"])],
    )
    .await;
    let list2 = get_ok(&t, "/api/admin/reports?status=open&perPage=50", Some(&boss)).await;
    let old = list2["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == ir["id"])
        .unwrap()
        .clone();
    assert_eq!(old["targetText"], Value::Null);
    assert_eq!(old["targetPreview"], "Image post");

    // Deleting the post: `targetEditedAt` null; the text is kept.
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
    assert_eq!(resolved["status"], "resolved");
}

async fn user_id_of(t: &TestApp, username: &str) -> String {
    sqlx::query_scalar("SELECT id FROM users WHERE username_lower = ?")
        .bind(username)
        .fetch_one(&t.state.db)
        .await
        .unwrap()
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

/// The plan-test data (spec § 6): 5,000 users, 20,000 posts (8,000 edited), 40,000 replies
/// (10,000 edited), 30,000 post mention rows, 30,000 reply mention rows, 6,000 post images,
/// 3,000 reports (1,000 on posts, 1,000 on replies) and 20,000 notifications with events (5,000
/// `mention`). Then a full `ANALYZE`.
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
             INSERT INTO posts (id, author_id, body, created_at, edited_at) \
             SELECT 'p' || i, printf('u%06d', i % {users}), 'hello ' || i, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-04-01', '+' || i || ' seconds'), \
                    CASE WHEN i % 5 < 2 THEN \
                      strftime('%Y-%m-%dT%H:%M:%fZ', '2026-04-02', '+' || i || ' seconds') END \
             FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 39999) \
             INSERT INTO post_replies (id, post_id, author_id, body, created_at, edited_at) \
             SELECT 'r' || i, 'p' || (i / 200), printf('u%06d', (i * 3) % {users}), 'reply', \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-05-01', '+' || i || ' seconds'), \
                    CASE WHEN i % 4 = 0 THEN \
                      strftime('%Y-%m-%dT%H:%M:%fZ', '2026-05-02', '+' || i || ' seconds') END \
             FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 9999), \
               k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 2) \
             INSERT OR IGNORE INTO post_mentions (post_id, user_id, position) \
             SELECT 'p' || i, printf('u%06d', (i * 7 + j * 13 + 1) % {users}), j \
             FROM n CROSS JOIN k"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 9999), \
               k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 2) \
             INSERT OR IGNORE INTO post_reply_mentions (reply_id, user_id, position) \
             SELECT 'r' || (i * 4), printf('u%06d', (i * 11 + j * 17 + 2) % {users}), j \
             FROM n CROSS JOIN k"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 5999) \
             INSERT INTO post_images (id, uploader_id, post_id, position, ext, width, height, \
               bytes, alt, created_at) \
             SELECT 'i' || i, printf('u%06d', (i / 3) % {users}), 'p' || (i / 3), i % 3, 'png', \
                    100, 100, 1000, '', '2026-04-01T00:00:00.000Z' FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 2999) \
             INSERT INTO reports (id, target_type, target_id, target_game_id, target_preview, \
               reason, details, reporter_id, status, created_at, target_post_id, target_text) \
             SELECT 'rep' || i, \
                    CASE WHEN i < 1000 THEN 'post' WHEN i < 2000 THEN 'postReply' ELSE 'user' END, \
                    CASE WHEN i < 1000 THEN 'p' || (i * 7) WHEN i < 2000 THEN 'r' || (i * 13) \
                         ELSE printf('u%06d', i % {users}) END, \
                    NULL, 'preview', 'spam', '', printf('u%06d', (i + 1) % {users}), \
                    CASE WHEN i % 3 = 0 THEN 'resolved' ELSE 'open' END, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-06-01', '+' || i || ' seconds'), \
                    CASE WHEN i < 1000 THEN 'p' || (i * 7) WHEN i < 2000 THEN 'p0' END, \
                    CASE WHEN i < 2000 THEN 'reported text' END \
             FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 19999) \
             INSERT INTO notifications (recipient_id, kind, group_key, post_id, read_at, \
               created_at, updated_at) \
             SELECT printf('u%06d', i % {users}), \
                    CASE WHEN i < 5000 THEN 'mention' ELSE 'postReply' END, \
                    CASE WHEN i < 5000 THEN 'mention:post:p' || i ELSE 'test:' || i END, \
                    'p' || (i % 20000), \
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
    analyze_full(db).await;
}

/// No `SCAN` of the F053 tables, under their names or the given aliases.
#[track_caller]
fn no_scan(plan: &[String], aliases: &[&str], label: &str) {
    let tables = [
        "posts",
        "post_replies",
        "post_images",
        "post_mentions",
        "post_reply_mentions",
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

#[tokio::test]
async fn f053_query_plans_with_statistics() {
    use webgame_server::mentions::{
        POST_MENTION_IDS_SQL, POST_MENTIONS_CLEAR_SQL, REPLY_MENTION_IDS_SQL,
        REPLY_MENTIONS_CLEAR_SQL,
    };
    use webgame_server::notifications::WITHDRAW_SQL;
    use webgame_server::routes::post_replies::{
        EDIT_REPLY_ROW_SQL, UPDATE_REPLY_SQL, post_replies_page_sql, reply_by_id_sql,
    };
    use webgame_server::routes::posts::{
        EDIT_POST_ROW_SQL, POST_IMAGE_ALTS_SQL, POST_SELECT, UPDATE_POST_IMAGE_ALT_SQL,
        UPDATE_POST_SQL, user_posts_page_sql,
    };
    use webgame_server::routes::reports::{admin_reports_page_sql, report_by_id_sql};

    let t = setup().await;
    let db = &t.state.db;
    let mut stale = stats_conn(&t).await;
    let _: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM posts")
        .fetch_one(&mut stale)
        .await
        .unwrap();
    populate_plans(db).await;
    for (table, want) in [
        ("users", 5000),
        ("posts", 20000),
        ("post_replies", 40000),
        ("post_mentions", 30000),
        ("post_reply_mentions", 30000),
        ("post_images", 6000),
        ("reports", 3000),
        ("notifications", 20000),
    ] {
        let n = count_db(db, &format!("SELECT COUNT(*) FROM {table}")).await;
        assert_eq!(n, want, "{table}");
    }
    assert_eq!(
        count_db(db, "SELECT COUNT(*) FROM posts WHERE edited_at IS NOT NULL").await,
        8000
    );
    assert_eq!(
        count_db(
            db,
            "SELECT COUNT(*) FROM post_replies WHERE edited_at IS NOT NULL"
        )
        .await,
        10000
    );
    let mut fresh = stats_conn(&t).await;
    let stat1: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_stat1")
        .fetch_one(&mut fresh)
        .await
        .unwrap();
    assert!(stat1 > 0, "statistics present");

    let now = "2026-08-01T00:00:00.000Z";
    let posts_pk = "sqlite_autoindex_posts_1 (id=?)";
    let replies_pk = "sqlite_autoindex_post_replies_1 (id=?)";
    for (when, conn) in [("after", &mut fresh), ("before", &mut stale)] {
        for pid in ["p0", "p3", "p19999", "nope"] {
            let label = format!("edit post {pid}, opened {when}");
            let plan = plan_of(conn, EDIT_POST_ROW_SQL, &[B::S(pid)]).await;
            contains(&plan, posts_pk, &label);
            no_scan(&plan, &[], &label);
            let plan = plan_of(conn, UPDATE_POST_SQL, &[B::S(pid), B::S("body"), B::S(now)]).await;
            contains(&plan, posts_pk, &label);
            no_scan(&plan, &[], &label);
            let plan = plan_of(conn, POST_IMAGE_ALTS_SQL, &[B::S(pid)]).await;
            contains(&plan, "idx_post_images_post_pos (post_id=?)", &label);
            assert!(
                !has(&plan, |d| d.contains("TEMP B-TREE")),
                "{label}: {plan:?}"
            );
            no_scan(&plan, &[], &label);
            let plan = plan_of(
                conn,
                UPDATE_POST_IMAGE_ALT_SQL,
                &[B::S("i7"), B::S(pid), B::S("alt")],
            )
            .await;
            contains(&plan, "sqlite_autoindex_post_images_1 (id=?)", &label);
            no_scan(&plan, &[], &label);
            for sql in [POST_MENTION_IDS_SQL, POST_MENTIONS_CLEAR_SQL] {
                let plan = plan_of(conn, sql, &[B::S(pid)]).await;
                // The primary key is `(post_id, user_id)`, so `ORDER BY position` sorts at
                // most 5 rows in a temp B-tree; the spec only names the index.
                contains(
                    &plan,
                    "sqlite_autoindex_post_mentions_1 (post_id=?)",
                    &label,
                );
                no_scan(&plan, &[], &label);
            }
        }
        for rid in ["r0", "r4", "r39999", "nope"] {
            let label = format!("edit reply {rid}, opened {when}");
            let plan = plan_of(conn, EDIT_REPLY_ROW_SQL, &[B::S(rid)]).await;
            let r = position(&plan, &format!("SEARCH r USING INDEX {replies_pk}"), &label);
            let p = position(&plan, &format!("SEARCH p USING INDEX {posts_pk}"), &label);
            assert!(r < p, "{label}: {plan:?}");
            no_scan(&plan, &["r", "p"], &label);
            let plan = plan_of(
                conn,
                UPDATE_REPLY_SQL,
                &[B::S(rid), B::S("body"), B::S(now)],
            )
            .await;
            contains(&plan, replies_pk, &label);
            no_scan(&plan, &[], &label);
            for sql in [REPLY_MENTION_IDS_SQL, REPLY_MENTIONS_CLEAR_SQL] {
                let plan = plan_of(conn, sql, &[B::S(rid)]).await;
                contains(
                    &plan,
                    "sqlite_autoindex_post_reply_mentions_1 (reply_id=?)",
                    &label,
                );
                no_scan(&plan, &[], &label);
            }
            // The reply-by-id statement keeps its plan with the new columns.
            let plan = plan_of(conn, &reply_by_id_sql(), &[B::S(rid)]).await;
            let r = position(
                &plan,
                "SEARCH r USING INDEX sqlite_autoindex_post_replies_1",
                &label,
            );
            let p = position(&plan, &format!("SEARCH p USING INDEX {posts_pk}"), &label);
            assert!(r < p, "{label}: {plan:?}");
            no_scan(&plan, &["r", "p", "u"], &label);
        }
        // The `withdraw_pool` statement.
        for (user, group) in [
            ("u000001", "mention:post:p1"),
            ("u004999", "mention:reply:r4"),
            ("nobody", "mention:post:nope"),
        ] {
            let label = format!("withdraw {user} {group}, opened {when}");
            let plan = plan_of(
                conn,
                WITHDRAW_SQL,
                &[B::S(user), B::S("mention"), B::S(group), B::S(now)],
            )
            .await;
            assert!(
                has(&plan, |d| d.contains(
                    "idx_notifications_group (recipient_id=? AND kind=? AND group_key=?)"
                ) || d.contains("idx_notifications_open_group")),
                "{label}: {plan:?}"
            );
            contains(&plan, "notification_id=?", &label);
            no_scan(&plan, &[], &label);
        }
        // Reports: the F038 plan plus the two primary-key probes.
        let tp = format!("SEARCH tp USING INDEX {posts_pk} LEFT-JOIN");
        let tr = format!("SEARCH tr USING INDEX {replies_pk} LEFT-JOIN");
        // F057: and the reported comment's.
        let tc = "SEARCH tc USING INDEX sqlite_autoindex_comments_1 (id=?) LEFT-JOIN";
        for rid in ["rep0", "rep1500", "rep2500", "nothing"] {
            let label = format!("report {rid}, opened {when}");
            let plan = plan_of(conn, &report_by_id_sql(), &[B::S(rid)]).await;
            assert!(has(&plan, |d| d == tp), "{label}: {plan:?}");
            assert!(has(&plan, |d| d == tr), "{label}: {plan:?}");
            assert!(has(&plan, |d| d == tc), "{label}: {plan:?}");
            no_scan(&plan, &["tp", "tr", "pi"], &label);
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
            // Migration 0039: the page is read in order from an index, with no sort.
            let page_scan = if by_status {
                "SEARCH reports USING COVERING INDEX idx_reports_status_created_at (status=?)"
            } else {
                "SCAN reports USING COVERING INDEX idx_reports_created_at"
            };
            let outer = plan
                .iter()
                .position(|d| d == "SCAN page")
                .unwrap_or_else(|| panic!("{label}: {plan:?}"));
            assert!(
                plan[..outer].iter().any(|d| d == page_scan),
                "{label}: {plan:?}"
            );
            assert!(
                !plan[..outer].iter().any(|d| d.contains("TEMP B-TREE")),
                "{label}: {plan:?}"
            );
            assert!(has(&plan, |d| d == tp), "{label}: {plan:?}");
            assert!(has(&plan, |d| d == tr), "{label}: {plan:?}");
            assert!(has(&plan, |d| d == tc), "{label}: {plan:?}");
            // The page's rows only: `r` (and so every join) by rowid from the picked page.
            contains(
                &plan,
                "SEARCH r USING INTEGER PRIMARY KEY (rowid=?)",
                &label,
            );
            no_scan(&plan, &["tp", "tr", "pi", "r"], &label);
        }
        // Regressions: the profile page, the thread page and the feed's post batch.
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
        for pid in ["p3", "p199"] {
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
            no_scan(&plan, &["r", "p"], &label);
        }
        let batch =
            serde_json::to_string(&(0..50).map(|i| format!("p{}", i * 7)).collect::<Vec<_>>())
                .unwrap();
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
