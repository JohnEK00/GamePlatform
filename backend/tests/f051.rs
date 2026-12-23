//! F051 + F047: share a screenshot as a post, and curated home picks (docs/API.md § F051 and
//! § F047 additions, docs/ARCHITECTURE.md § F051 + F047 additions, spec
//! `docs/features/F051-screenshot-posts-and-home-picks.md` § 0 and § 6).

mod common;
/// `f051_cost` (`#[ignore]`) and the plan-test data.
#[path = "f051/cost.rs"]
mod cost;

use std::io::Cursor;
use std::time::Duration;

use axum::http::{Method, StatusCode};
use chrono::{DateTime, Utc};
use common::*;
use image::{DynamicImage, ImageFormat, Rgb, RgbImage};
use serde_json::{Value, json};

const SHARE: &str = "/api/post-images/from-screenshot";
const PICKS: &str = "/api/admin/home-picks";
const FEATURED: &str = "/api/home/featured";
const NOT_FOUND: &str = "Screenshot not found";
const ID_REQUIRED: &str = "screenshotId is required";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn s(v: &Value) -> String {
    v.as_str()
        .unwrap_or_else(|| panic!("not a string: {v}"))
        .to_string()
}

#[track_caller]
fn assert_err(r: &Resp, status: StatusCode, code: &str, message: &str) {
    assert_eq!(r.status, status, "{}", r.text());
    assert_eq!(r.error_code(), code, "{}", r.text());
    assert_eq!(r.json()["error"]["message"], message, "{}", r.text());
}

fn encode(img: RgbImage, format: ImageFormat) -> Vec<u8> {
    let mut out = Vec::new();
    DynamicImage::ImageRgb8(img)
        .write_to(&mut Cursor::new(&mut out), format)
        .unwrap();
    out
}

fn picture(w: u32, h: u32, format: ImageFormat) -> Vec<u8> {
    encode(
        RgbImage::from_fn(w, h, |x, y| Rgb([(x % 256) as u8, (y % 256) as u8, 90])),
        format,
    )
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

async fn game(t: &TestApp, tok: &str, title: &str, published: bool) -> String {
    s(&t.create_game(tok, title, "arcade", published).await["id"])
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

/// Post a screenshot through the F005 endpoint; returns its id.
async fn shot_api(t: &TestApp, tok: &str, gid: &str, img: &[u8], caption: &str) -> String {
    let r = t
        .multipart(
            Method::POST,
            &format!("/api/games/{gid}/screenshots"),
            Some(tok),
            &[
                Part::File("image", "shot.png", "image/png", img),
                Part::Text("caption", caption),
            ],
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    s(&r.json()["id"])
}

/// A stored screenshot written directly (row and full-size file), for sizes and counts the
/// F005 endpoint's body limit and caps don't allow in a test.
async fn shot_direct(
    t: &TestApp,
    id: &str,
    gid: &str,
    author: &str,
    format: ImageFormat,
    (w, h): (u32, u32),
    caption: &str,
) {
    let ext = if format == ImageFormat::Png {
        "png"
    } else {
        "jpg"
    };
    let bytes = picture(w, h, format);
    let dir = t.state.storage.screenshots_dir();
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(format!("{id}.{ext}")), &bytes).unwrap();
    sqlx::query(
        "INSERT INTO screenshots (id, game_id, author_id, caption, ext, width, height, bytes, \
           game_version, created_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, '2026-12-01T00:00:00.000Z')",
    )
    .bind(id)
    .bind(gid)
    .bind(author)
    .bind(caption)
    .bind(ext)
    .bind(w.min(4096))
    .bind(h.min(4096))
    .bind(bytes.len() as i64)
    .execute(&t.state.db)
    .await
    .unwrap();
}

async fn share(t: &TestApp, tok: Option<&str>, id: &str) -> Resp {
    t.json(Method::POST, SHARE, tok, json!({ "screenshotId": id }))
        .await
}

async fn share_ok(t: &TestApp, tok: &str, id: &str) -> Value {
    let r = share(t, Some(tok), id).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    r.json()
}

async fn upload(t: &TestApp, tok: &str) -> Resp {
    let png = picture(80, 64, ImageFormat::Png);
    t.multipart(
        Method::POST,
        "/api/post-images",
        Some(tok),
        &[Part::File("image", "photo.png", "image/png", &png)],
    )
    .await
}

fn post_dir(t: &TestApp) -> std::path::PathBuf {
    t.state.storage.post_images_dir()
}

/// Every file of post image `id`.
fn files_of(t: &TestApp, id: &str) -> Vec<String> {
    ["png", "jpg"]
        .iter()
        .map(|e| format!("{id}.{e}"))
        .chain([format!("{id}_t.jpg")])
        .filter(|n| post_dir(t).join(n).exists())
        .collect()
}

fn shot_files(t: &TestApp, id: &str) -> Vec<String> {
    let dir = t.state.storage.screenshots_dir();
    ["png", "jpg"]
        .iter()
        .map(|e| format!("{id}.{e}"))
        .chain([format!("{id}_t.jpg")])
        .filter(|n| dir.join(n).exists())
        .collect()
}

async fn pending_count(t: &TestApp, uid: &str) -> i64 {
    count(
        t,
        "SELECT COUNT(*) FROM post_images WHERE uploader_id = ? AND post_id IS NULL",
        &[uid],
    )
    .await
}

async fn admin_app() -> TestApp {
    setup_with(|c| c.admin_usernames = vec!["boss".into(), "chief".into()]).await
}

async fn put_picks<S: AsRef<str>>(t: &TestApp, tok: Option<&str>, ids: &[S]) -> Resp {
    let ids: Vec<&str> = ids.iter().map(AsRef::as_ref).collect();
    t.json(Method::PUT, PICKS, tok, json!({ "gameIds": ids }))
        .await
}

async fn put_picks_ok<S: AsRef<str>>(t: &TestApp, tok: &str, ids: &[S]) -> Value {
    let r = put_picks(t, Some(tok), ids).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    r.json()
}

fn pick_ids(v: &Value) -> Vec<String> {
    v["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| s(&i["game"]["id"]))
        .collect()
}

fn featured_view(v: &Value) -> Vec<(String, String)> {
    v["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| (s(&i["game"]["id"]), s(&i["source"])))
        .collect()
}

/// Give a game `count` ratings with `sum` stars in all (the stored aggregates the `sort=top`
/// order reads).
async fn rate(t: &TestApp, gid: &str, count: i64, sum: i64) {
    sqlx::query("UPDATE games SET rating_count = ?1, rating_sum = ?2 WHERE id = ?3")
        .bind(count)
        .bind(sum)
        .bind(gid)
        .execute(&t.state.db)
        .await
        .unwrap();
}

// ---------------------------------------------------------------------------
// Part A: POST /api/post-images/from-screenshot
// ---------------------------------------------------------------------------

#[tokio::test]
async fn share_auth_and_body_errors() {
    let t = setup().await;
    let (tok, _) = t.register("mia").await;
    let gid = game(&t, &tok, "Kiln Clash", true).await;
    let sid = shot_api(&t, &tok, &gid, &picture(64, 64, ImageFormat::Png), "hi").await;

    let r = share(&t, None, &sid).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED, "{}", r.text());
    assert_eq!(r.error_code(), "unauthorized");

    for body in [
        json!({}),
        json!({ "screenshotId": 5 }),
        json!({ "screenshotId": null }),
        json!({ "screenshotId": "" }),
        json!({ "screenshotId": "x".repeat(101) }),
    ] {
        let r = t.json(Method::POST, SHARE, Some(&tok), body.clone()).await;
        assert_err(
            &r,
            StatusCode::UNPROCESSABLE_ENTITY,
            "validation",
            ID_REQUIRED,
        );
    }
    // Not JSON / not an object: the extractor's errors.
    let r = t
        .send(
            Method::POST,
            SHARE,
            Some(&tok),
            Some("application/json"),
            b"{nope".to_vec(),
            &[],
        )
        .await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST, "{}", r.text());
    let r = t
        .json(Method::POST, SHARE, Some(&tok), json!([sid.clone()]))
        .await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.text());
    assert_eq!(r.error_code(), "validation");
    // A 100-character unknown id passes the body check and is a 404.
    let r = share(&t, Some(&tok), &"x".repeat(100)).await;
    assert_err(&r, StatusCode::NOT_FOUND, "not_found", NOT_FOUND);
    assert_eq!(count(&t, "SELECT COUNT(*) FROM post_images", &[]).await, 0);
}

#[tokio::test]
async fn who_can_share_which_screenshot() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let (sam, _) = t.register("sam").await;
    let img = picture(64, 64, ImageFormat::Png);
    let sams_game = game(&t, &sam, "Sam's Game", true).await;
    let mias_published = game(&t, &mia, "Mia Published", true).await;
    let mias_draft = game(&t, &mia, "Mia Draft", false).await;

    let on_sams = shot_api(&t, &mia, &sams_game, &img, "on sam's").await;
    let on_published = shot_api(&t, &mia, &mias_published, &img, "mine").await;
    let on_draft = shot_api(&t, &mia, &mias_draft, &img, "wip").await;
    let sams_own = shot_api(&t, &sam, &sams_game, &img, "sam's").await;

    // Someone else's screenshot and an unknown id: one 404.
    for id in [sams_own.as_str(), "no-such-shot"] {
        let r = share(&t, Some(&mia), id).await;
        assert_err(&r, StatusCode::NOT_FOUND, "not_found", NOT_FOUND);
    }
    // Sam can't share Mia's screenshots either (even on his own game).
    let r = share(&t, Some(&sam), &on_sams).await;
    assert_err(&r, StatusCode::NOT_FOUND, "not_found", NOT_FOUND);

    // A published game → gameId; own unpublished game → 201 with gameId null.
    let v = share_ok(&t, &mia, &on_published).await;
    assert_eq!(v["gameId"], mias_published.as_str());
    let v = share_ok(&t, &mia, &on_draft).await;
    assert!(v["gameId"].is_null(), "{v}");
    assert_eq!(v["alt"], "wip");
    let v = share_ok(&t, &mia, &on_sams).await;
    assert_eq!(v["gameId"], sams_game.as_str());

    // Sam unpublishes his game: Mia's screenshot of it can't be shared any more.
    set_published(&t, &sam, &sams_game, false).await;
    let r = share(&t, Some(&mia), &on_sams).await;
    assert_err(&r, StatusCode::NOT_FOUND, "not_found", NOT_FOUND);
    // Republished → shareable again.
    set_published(&t, &sam, &sams_game, true).await;
    share_ok(&t, &mia, &on_sams).await;

    // Blocks don't apply.
    let r = empty(&t, Method::PUT, "/api/users/sam/block", Some(&mia)).await;
    assert!(r.status.is_success(), "{}", r.text());
    share_ok(&t, &mia, &on_sams).await;
}

#[tokio::test]
async fn share_returns_a_new_pending_image() {
    let t = setup().await;
    let (mia, uid) = t.register("mia").await;
    let gid = game(&t, &mia, "Kiln Clash", true).await;
    let sid = shot_api(
        &t,
        &mia,
        &gid,
        &picture(1600, 900, ImageFormat::Png),
        "Boss fight",
    )
    .await;

    let before = Utc::now();
    let v = share_ok(&t, &mia, &sid).await;
    let after = Utc::now();
    let id = s(&v["id"]);
    assert_ne!(id, sid);
    assert_eq!(v["imageUrl"], format!("/media/post-images/{id}.png"));
    assert_eq!(v["thumbUrl"], format!("/media/post-images/{id}_t.jpg"));
    assert_eq!(
        (v["width"].as_u64(), v["height"].as_u64()),
        (Some(1600), Some(900))
    );
    assert_eq!(v["alt"], "Boss fight");
    assert_eq!(v["gameId"], gid.as_str());
    let expires: DateTime<Utc> = s(&v["expiresAt"]).parse().unwrap();
    let ttl = chrono::Duration::hours(24);
    assert!(
        expires >= before + ttl - chrono::Duration::seconds(1) && expires <= after + ttl,
        "{expires}"
    );
    // Exactly the documented keys.
    let mut keys: Vec<&str> = v.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort();
    assert_eq!(
        keys,
        [
            "alt",
            "expiresAt",
            "gameId",
            "height",
            "id",
            "imageUrl",
            "thumbUrl",
            "width"
        ]
    );
    // A pending row of the caller, its own files, and the screenshot's files untouched.
    assert_eq!(pending_count(&t, &uid).await, 1);
    assert_eq!(files_of(&t, &id).len(), 2);
    assert_eq!(shot_files(&t, &sid).len(), 2);
    let r = t.get(&format!("/media/post-images/{id}.png"), None).await;
    assert_eq!(r.status, StatusCode::OK);
    let full = image::load_from_memory(&r.body).unwrap();
    assert_eq!((full.width(), full.height()), (1600, 900));

    // A 4096x2304 JPEG screenshot → 2048x1152, a JPEG, a thumbnail within 960.
    shot_direct(
        &t,
        "bigshot",
        &gid,
        &uid,
        ImageFormat::Jpeg,
        (4096, 2304),
        "",
    )
    .await;
    let v = share_ok(&t, &mia, "bigshot").await;
    let id = s(&v["id"]);
    assert_eq!(
        (v["width"].as_u64(), v["height"].as_u64()),
        (Some(2048), Some(1152))
    );
    assert_eq!(v["imageUrl"], format!("/media/post-images/{id}.jpg"));
    assert_eq!(v["alt"], "");
    let thumb = image::open(post_dir(&t).join(format!("{id}_t.jpg"))).unwrap();
    assert!(thumb.width() <= 960 && thumb.height() <= 960);
    assert_eq!(thumb.width(), 960);
    // A caption the alt rules reject (a bidi override) → alt "".
    shot_direct(
        &t,
        "oddcaption",
        &gid,
        &uid,
        ImageFormat::Png,
        (64, 64),
        "evil \u{202E} text",
    )
    .await;
    assert_eq!(share_ok(&t, &mia, "oddcaption").await["alt"], "");
}

#[tokio::test]
async fn shared_image_posts_and_lives_on_its_own() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let gid = game(&t, &mia, "Kiln Clash", true).await;
    let img = picture(320, 180, ImageFormat::Png);
    let first = shot_api(&t, &mia, &gid, &img, "first").await;
    let second = shot_api(&t, &mia, &gid, &img, "second").await;

    // Share and post; the post carries the image with the alt sent.
    let v = share_ok(&t, &mia, &first).await;
    let image_id = s(&v["id"]);
    let r = t
        .json(
            Method::POST,
            "/api/posts",
            Some(&mia),
            json!({ "body": "look", "images": [{ "id": image_id, "alt": v["alt"] }] }),
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    let post = r.json();
    let images = post["images"].as_array().unwrap();
    assert_eq!(images.len(), 1);
    assert_eq!(images[0]["id"], image_id.as_str());
    assert_eq!(images[0]["alt"], "first");
    let pid = s(&post["id"]);

    // Deleting the screenshot leaves the post image and its files.
    let r = empty(
        &t,
        Method::DELETE,
        &format!("/api/screenshots/{first}"),
        Some(&mia),
    )
    .await;
    assert!(r.status.is_success(), "{}", r.text());
    assert!(shot_files(&t, &first).is_empty());
    assert_eq!(files_of(&t, &image_id).len(), 2);
    let post = get_ok(&t, &format!("/api/posts/{pid}"), None).await;
    assert_eq!(post["images"][0]["id"], image_id.as_str());

    // Deleting a post made from the second screenshot leaves that screenshot.
    let v = share_ok(&t, &mia, &second).await;
    let r = t
        .json(
            Method::POST,
            "/api/posts",
            Some(&mia),
            json!({ "body": "again", "images": [{ "id": v["id"], "alt": "" }] }),
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    let pid2 = s(&r.json()["id"]);
    let r = empty(
        &t,
        Method::DELETE,
        &format!("/api/posts/{pid2}"),
        Some(&mia),
    )
    .await;
    assert!(r.status.is_success(), "{}", r.text());
    assert_eq!(shot_files(&t, &second).len(), 2);
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM screenshots WHERE id = ?",
            &[&second]
        )
        .await,
        1
    );
}

#[tokio::test]
async fn share_rate_limit_and_refunds() {
    let t = setup_with(|c| c.rate_limit = true).await;
    let (mia, uid) = t.register("mia").await;
    let gid = game(&t, &mia, "Kiln Clash", true).await;
    shot_direct(&t, "shot1", &gid, &uid, ImageFormat::Png, (80, 64), "one").await;
    shot_direct(&t, "shot2", &gid, &uid, ImageFormat::Png, (80, 64), "two").await;

    // Both decode slots held → 503 + Retry-After: 5, refunded.
    let permits = t
        .state
        .image_slots
        .clone()
        .try_acquire_many_owned(2)
        .unwrap();
    let r = share(&t, Some(&mia), "shot1").await;
    assert_err(
        &r,
        StatusCode::SERVICE_UNAVAILABLE,
        "unavailable",
        "The server is busy, try again in a few seconds",
    );
    assert_eq!(r.header("retry-after"), "5");
    drop(permits);
    // A missing file → 404, refunded.
    std::fs::remove_file(t.state.storage.screenshots_dir().join("shot2.png")).unwrap();
    let r = share(&t, Some(&mia), "shot2").await;
    assert_err(&r, StatusCode::NOT_FOUND, "not_found", NOT_FOUND);
    assert_eq!(count(&t, "SELECT COUNT(*) FROM post_images", &[]).await, 0);

    // 30 per hour, shared with uploads: a 404 (charged), an upload, then 28 shares.
    let r = share(&t, Some(&mia), "nope").await;
    assert_err(&r, StatusCode::NOT_FOUND, "not_found", NOT_FOUND);
    let r = upload(&t, &mia).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    for _ in 0..28 {
        share_ok(&t, &mia, "shot1").await;
    }
    let r = share(&t, Some(&mia), "shot1").await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{}", r.text());
    assert_eq!(r.error_code(), "rate_limited");
    assert!(!r.header("retry-after").is_empty());
    let r = upload(&t, &mia).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{}", r.text());
    // The limit comes before the body check.
    let r = t.json(Method::POST, SHARE, Some(&mia), json!({})).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{}", r.text());
    t.clock.advance(Duration::from_secs(120));
    share_ok(&t, &mia, "shot1").await;
}

/// Review 19 L1: a row over the share cap is refused from its `bytes` before the slot and the
/// read; the cap is inclusive; a stale row whose file is over the cap is refused by the bounded
/// read. Both are 422 with the token kept.
#[tokio::test]
async fn share_refuses_a_stored_screenshot_over_the_cap() {
    use webgame_server::routes::post_images::{SHARE_SCREENSHOT_MAX_BYTES, SHARE_TOO_LARGE};
    let cap = SHARE_SCREENSHOT_MAX_BYTES as i64;
    let t = setup_with(|c| c.rate_limit = true).await;
    let (mia, uid) = t.register("mia").await;
    let gid = game(&t, &mia, "Kiln Clash", true).await;
    shot_direct(&t, "big", &gid, &uid, ImageFormat::Png, (80, 64), "big").await;
    shot_direct(&t, "edge", &gid, &uid, ImageFormat::Png, (80, 64), "edge").await;
    shot_direct(&t, "stale", &gid, &uid, ImageFormat::Png, (80, 64), "stale").await;
    let set_bytes = |id: &'static str, n: i64| {
        let db = t.state.db.clone();
        async move {
            sqlx::query("UPDATE screenshots SET bytes = ?1 WHERE id = ?2")
                .bind(n)
                .bind(id)
                .execute(&db)
                .await
                .unwrap();
        }
    };

    // Over the cap by the row: 422 even with both slots held (checked before the slot), and
    // the file is never read (removing it changes nothing).
    set_bytes("big", cap + 1).await;
    let permits = t
        .state
        .image_slots
        .clone()
        .try_acquire_many_owned(2)
        .unwrap();
    let r = share(&t, Some(&mia), "big").await;
    assert_err(
        &r,
        StatusCode::UNPROCESSABLE_ENTITY,
        "validation",
        SHARE_TOO_LARGE,
    );
    drop(permits);
    std::fs::remove_file(t.state.storage.screenshots_dir().join("big.png")).unwrap();
    let r = share(&t, Some(&mia), "big").await;
    assert_err(
        &r,
        StatusCode::UNPROCESSABLE_ENTITY,
        "validation",
        SHARE_TOO_LARGE,
    );

    // Exactly the cap is allowed.
    set_bytes("edge", cap).await;
    share_ok(&t, &mia, "edge").await;

    // A stale row (small `bytes`) whose file is now over the cap: the bounded read refuses it.
    std::fs::write(
        t.state.storage.screenshots_dir().join("stale.png"),
        vec![0u8; SHARE_SCREENSHOT_MAX_BYTES as usize + 1],
    )
    .unwrap();
    let r = share(&t, Some(&mia), "stale").await;
    assert_err(
        &r,
        StatusCode::UNPROCESSABLE_ENTITY,
        "validation",
        SHARE_TOO_LARGE,
    );
    assert_eq!(pending_count(&t, &uid).await, 1);

    // The three 422s kept their tokens: 3 + 1 share so far, so 26 more fit and the 27th is 429.
    shot_direct(&t, "ok", &gid, &uid, ImageFormat::Png, (80, 64), "ok").await;
    for _ in 0..26 {
        share_ok(&t, &mia, "ok").await;
    }
    let r = share(&t, Some(&mia), "ok").await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{}", r.text());
}

#[tokio::test]
async fn shares_keep_at_most_eight_pending() {
    let t = setup().await;
    let (mia, uid) = t.register("mia").await;
    let gid = game(&t, &mia, "Kiln Clash", true).await;
    shot_direct(&t, "shot1", &gid, &uid, ImageFormat::Png, (80, 64), "").await;
    let mut ids = Vec::new();
    for _ in 0..9 {
        ids.push(s(&share_ok(&t, &mia, "shot1").await["id"]));
        // Distinct created_at millis, so "oldest" is unambiguous.
        tokio::time::sleep(Duration::from_millis(3)).await;
    }
    assert_eq!(pending_count(&t, &uid).await, 8);
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM post_images WHERE id = ?",
            &[&ids[0]]
        )
        .await,
        0
    );
    assert!(files_of(&t, &ids[0]).is_empty());
    for id in &ids[1..] {
        assert_eq!(files_of(&t, id).len(), 2, "{id}");
    }
}

#[tokio::test]
async fn delete_a_shared_image_and_the_static_route() {
    let t = setup().await;
    let (mia, uid) = t.register("mia").await;
    let gid = game(&t, &mia, "Kiln Clash", true).await;
    shot_direct(&t, "shot1", &gid, &uid, ImageFormat::Png, (80, 64), "").await;
    let id = s(&share_ok(&t, &mia, "shot1").await["id"]);
    let r = empty(
        &t,
        Method::DELETE,
        &format!("/api/post-images/{id}"),
        Some(&mia),
    )
    .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.text());
    assert!(files_of(&t, &id).is_empty());
    assert_eq!(pending_count(&t, &uid).await, 0);
    let r = empty(&t, Method::DELETE, SHARE, Some(&mia)).await;
    assert_eq!(r.status, StatusCode::METHOD_NOT_ALLOWED, "{}", r.text());
}

// ---------------------------------------------------------------------------
// Part B: home picks
// ---------------------------------------------------------------------------

/// Six published games and an unpublished best-rated one. With the score `(sum + 6) / (count +
/// 2)`, the `sort=top` order of the published ones is a (20 ratings, 100 stars: 4.82), b (20,
/// 80: 3.91), c (20, 60: 3.0), d (20, 50: 2.55), f (1 rating of 1 star: 2.33), e (20, 20:
/// 1.18). Returns (admin token, ids a to f, the creator's token, the unpublished game).
async fn picks_fixture(t: &TestApp) -> (String, Vec<String>, String, String) {
    let (boss, _) = t.register("boss").await;
    let (dev, _) = t.register("dev").await;
    let mut ids = Vec::new();
    for (title, count, sum) in [
        ("a", 20, 100),
        ("b", 20, 80),
        ("c", 20, 60),
        ("d", 20, 50),
        ("e", 20, 20),
        ("f", 1, 1),
    ] {
        let gid = game(t, &dev, title, true).await;
        rate(t, &gid, count, sum).await;
        ids.push(gid);
    }
    let hidden = game(t, &dev, "hidden", false).await;
    rate(t, &hidden, 50, 250).await;
    (boss, ids, dev, hidden)
}

#[tokio::test]
async fn featured_without_picks_is_the_top_rated_block() {
    let t = admin_app().await;
    // An empty platform.
    let v = get_ok(&t, FEATURED, None).await;
    assert_eq!(v, json!({ "items": [] }));

    let (boss, ids, _dev, _hidden) = picks_fixture(&t).await;
    let top = get_ok(&t, "/api/games?sort=top&perPage=4", None).await;
    let top_ids: Vec<String> = top["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|g| s(&g["id"]))
        .collect();
    assert_eq!(top_ids, ids[..4].to_vec());
    let v = get_ok(&t, FEATURED, None).await;
    assert_eq!(
        featured_view(&v),
        top_ids
            .iter()
            .map(|id| (id.clone(), "topRated".to_string()))
            .collect::<Vec<_>>()
    );
    // The same GameSummary as the list.
    assert_eq!(v["items"][0]["game"], top["items"][0]);
    // Anonymous and signed in are identical.
    assert_eq!(get_ok(&t, FEATURED, Some(&boss)).await, v);
}

#[tokio::test]
async fn featured_with_picks_hidden_and_deleted() {
    let t = admin_app().await;
    let (boss, ids, dev, _hidden) = picks_fixture(&t).await;
    let (a, b, c, d, e) = (&ids[0], &ids[1], &ids[2], &ids[3], &ids[4]);

    // Two picks, one of them the #1 top-rated: the picks, then the fill skipping it.
    put_picks_ok(&t, &boss, &[e, a]).await;
    let v = get_ok(&t, FEATURED, None).await;
    let want = |v: &[(&String, &str)]| -> Vec<(String, String)> {
        v.iter()
            .map(|(id, src)| (id.to_string(), src.to_string()))
            .collect()
    };
    assert_eq!(
        featured_view(&v),
        want(&[(e, "pick"), (a, "pick"), (b, "topRated"), (c, "topRated")])
    );

    // Unpublishing a pick hides it at once; republishing brings it back.
    set_published(&t, &dev, e, false).await;
    let v = get_ok(&t, FEATURED, None).await;
    assert_eq!(
        featured_view(&v),
        want(&[
            (a, "pick"),
            (b, "topRated"),
            (c, "topRated"),
            (d, "topRated")
        ])
    );
    let admin = get_ok(&t, PICKS, Some(&boss)).await;
    assert_eq!(pick_ids(&admin), vec![e.clone(), a.clone()]);
    assert_eq!(admin["items"][0]["visible"], false);
    assert_eq!(admin["items"][1]["visible"], true);
    set_published(&t, &dev, e, true).await;
    let v = get_ok(&t, FEATURED, None).await;
    assert_eq!(featured_view(&v)[0], (e.clone(), "pick".to_string()));

    // Deleting a picked game deletes its pick.
    let r = empty(&t, Method::DELETE, &format!("/api/games/{e}"), Some(&dev)).await;
    assert!(r.status.is_success(), "{}", r.text());
    assert_eq!(count(&t, "SELECT COUNT(*) FROM home_picks", &[]).await, 1);
    let v = get_ok(&t, FEATURED, None).await;
    assert_eq!(
        featured_view(&v),
        want(&[
            (a, "pick"),
            (b, "topRated"),
            (c, "topRated"),
            (d, "topRated")
        ])
    );
}

#[tokio::test]
async fn admin_endpoints_need_an_admin() {
    let t = admin_app().await;
    let (boss, ids, dev, _) = picks_fixture(&t).await;
    for r in [
        t.get(PICKS, None).await,
        put_picks(&t, None, &[&ids[0]]).await,
    ] {
        assert_eq!(r.status, StatusCode::UNAUTHORIZED, "{}", r.text());
        assert_eq!(r.error_code(), "unauthorized");
    }
    for r in [
        t.get(PICKS, Some(&dev)).await,
        put_picks(&t, Some(&dev), &[&ids[0]]).await,
        // 403 comes before the body check.
        t.json(Method::PUT, PICKS, Some(&dev), json!({ "gameIds": 5 }))
            .await,
    ] {
        assert_err(
            &r,
            StatusCode::FORBIDDEN,
            "forbidden",
            "Administrator access required",
        );
    }
    assert_eq!(get_ok(&t, PICKS, Some(&boss)).await, json!({ "items": [] }));
}

#[tokio::test]
async fn put_checks_in_order_and_writes_nothing_on_error() {
    let t = admin_app().await;
    let (boss, ids, _dev, hidden) = picks_fixture(&t).await;
    let saved = put_picks_ok(&t, &boss, &[&ids[0], &ids[1]]).await;

    // Not an object with a gameIds array of strings.
    for body in [
        json!({}),
        json!({ "gameIds": "x" }),
        json!({ "gameIds": [1] }),
        json!([]),
    ] {
        let r = t.json(Method::PUT, PICKS, Some(&boss), body.clone()).await;
        assert_eq!(
            r.status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{body}: {}",
            r.text()
        );
        assert_eq!(r.error_code(), "validation");
        assert_eq!(get_ok(&t, PICKS, Some(&boss)).await, saved);
    }
    let id = |k: usize| ids[k].as_str();
    let spaced = format!(" {}", ids[1]);
    let cases: Vec<(Vec<&str>, &str)> = vec![
        (
            vec![id(0), id(1), id(2), id(3), id(4)],
            "gameIds must have at most 4 items",
        ),
        // The count check wins over a duplicate.
        (
            vec![id(0), id(0), id(0), id(0), id(0)],
            "gameIds must have at most 4 items",
        ),
        (vec![id(2), id(3), id(2)], "gameIds[2] is a duplicate"),
        // The duplicate check wins over an unknown id.
        (vec!["nope", id(3), id(3)], "gameIds[2] is a duplicate"),
        (vec!["nope"], "gameIds[0] is not a published game"),
        (
            vec![id(2), hidden.as_str()],
            "gameIds[1] is not a published game",
        ),
        // Ids are compared exactly.
        (
            vec![id(0), spaced.as_str()],
            "gameIds[1] is not a published game",
        ),
    ];
    for (body, message) in cases {
        let r = put_picks(&t, Some(&boss), &body).await;
        assert_err(&r, StatusCode::UNPROCESSABLE_ENTITY, "validation", message);
        assert_eq!(get_ok(&t, PICKS, Some(&boss)).await, saved);
    }
}

#[tokio::test]
async fn put_keeps_hidden_picks_and_pick_metadata() {
    let t = admin_app().await;
    let (boss, ids, dev, _hidden) = picks_fixture(&t).await;
    let (chief, chief_id) = t.register("chief").await;
    let (a, b, c, d) = (&ids[0], &ids[1], &ids[2], &ids[3]);

    let v = put_picks_ok(&t, &chief, &[a, b]).await;
    assert_eq!(pick_ids(&v), vec![a.clone(), b.clone()]);
    let items = v["items"].as_array().unwrap();
    assert_eq!(items[0]["position"], 0);
    assert_eq!(items[1]["position"], 1);
    assert_eq!(items[0]["pickedBy"]["username"], "chief");
    assert_eq!(items[0]["game"]["title"], "a");
    let a_at = s(&items[0]["pickedAt"]);
    assert!(a_at.ends_with('Z') && a_at.len() == 24, "{a_at}");
    // The exact documented keys.
    let mut keys: Vec<&str> = items[0]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort();
    assert_eq!(
        keys,
        ["game", "pickedAt", "pickedBy", "position", "visible"]
    );

    // `a` unpublished: still saved and hidden; it can be kept and moved, and a new id added.
    set_published(&t, &dev, a, false).await;
    tokio::time::sleep(Duration::from_millis(5)).await;
    let v = put_picks_ok(&t, &boss, &[b, c, a]).await;
    assert_eq!(pick_ids(&v), vec![b.clone(), c.clone(), a.clone()]);
    let items = v["items"].as_array().unwrap();
    assert_eq!(items[2]["visible"], false);
    assert_eq!(items[2]["position"], 2);
    // Kept ids keep their time and picker; the new one is now and the caller.
    assert_eq!(s(&items[2]["pickedAt"]), a_at);
    assert_eq!(items[2]["pickedBy"]["username"], "chief");
    assert_eq!(items[0]["pickedBy"]["username"], "chief");
    assert_eq!(items[1]["pickedBy"]["username"], "boss");
    assert!(s(&items[1]["pickedAt"]) > a_at);
    // The GET shape equals the PUT response.
    assert_eq!(get_ok(&t, PICKS, Some(&boss)).await, v);

    // Once dropped, a hidden game can't come back while unpublished.
    put_picks_ok(&t, &boss, &[b, c]).await;
    let r = put_picks(&t, Some(&boss), &[b, c, a]).await;
    assert_err(
        &r,
        StatusCode::UNPROCESSABLE_ENTITY,
        "validation",
        "gameIds[2] is not a published game",
    );

    // Deleting the picking admin keeps the pick with pickedBy null.
    exec(&t, "DELETE FROM users WHERE id = ?", &[&chief_id]).await;
    let v = get_ok(&t, PICKS, Some(&boss)).await;
    assert_eq!(pick_ids(&v), vec![b.clone(), c.clone()]);
    assert!(v["items"][0]["pickedBy"].is_null(), "{v}");
    // Reordering keeps it null.
    let v = put_picks_ok(&t, &boss, &[c, b, d]).await;
    assert!(v["items"][1]["pickedBy"].is_null(), "{v}");
    assert_eq!(v["items"][0]["pickedBy"]["username"], "boss");

    // [] clears every pick.
    let v = put_picks_ok::<&str>(&t, &boss, &[]).await;
    assert_eq!(v, json!({ "items": [] }));
    assert_eq!(count(&t, "SELECT COUNT(*) FROM home_picks", &[]).await, 0);
}

/// Runs `a` and `b` together while another connection holds the write lock, released after
/// both have had time to pass their pre-checks and reach `BEGIN IMMEDIATE` (the
/// `tests/review18.rs` `race` helper).
async fn race(
    t: &TestApp,
    a: impl std::future::Future<Output = Resp>,
    b: impl std::future::Future<Output = Resp>,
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

/// The saved picks as `(game_id, position, picked_by)` in place order.
async fn pick_rows(t: &TestApp) -> Vec<(String, i64, Option<String>)> {
    sqlx::query_as("SELECT game_id, position, picked_by FROM home_picks ORDER BY position, game_id")
        .fetch_all(&t.state.db)
        .await
        .unwrap()
}

/// Review 19 L2: two concurrent `PUT /api/admin/home-picks` serialise and the last one wins
/// completely (API § F047): both 200, the rows are exactly one request's list at positions
/// `0..n` with that request's admin on every new pick, never a mix.
#[tokio::test]
async fn two_concurrent_home_pick_puts_one_list_wins() {
    let t = admin_app().await;
    let (boss, ids, _dev, _hidden) = picks_fixture(&t).await;
    let (chief, chief_id) = t.register("chief").await;
    let boss_id: String = sqlx::query_scalar("SELECT id FROM users WHERE username = 'boss'")
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    let (a, b, c, d) = (&ids[0], &ids[1], &ids[2], &ids[3]);
    // A saved pick both lists drop, so a mix would also show as a leftover row.
    put_picks_ok(&t, &boss, &[d]).await;

    for round in 0..3 {
        let (ra, rb) = race(
            &t,
            put_picks(&t, Some(&boss), &[a, b]),
            put_picks(&t, Some(&chief), &[c]),
        )
        .await;
        assert_eq!(ra.status, StatusCode::OK, "{round}: {}", ra.text());
        assert_eq!(rb.status, StatusCode::OK, "{round}: {}", rb.text());

        let rows = pick_rows(&t).await;
        let boss_list = vec![
            (a.clone(), 0, Some(boss_id.clone())),
            (b.clone(), 1, Some(boss_id.clone())),
        ];
        let chief_list = vec![(c.clone(), 0, Some(chief_id.clone()))];
        // Every id is new to both lists (the reset saved only `d`), so the picker is exact too.
        let boss_won = rows == boss_list;
        assert!(
            boss_won || rows == chief_list,
            "{round}: mixed state {rows:?}"
        );

        // The last writer's response is the final state; each response is one whole list.
        let last = get_ok(&t, PICKS, Some(&boss)).await;
        let (winner, other) = if boss_won { (&ra, &rb) } else { (&rb, &ra) };
        assert_eq!(winner.json(), last, "{round}");
        let other_ids = pick_ids(&other.json());
        assert!(
            other_ids == vec![a.clone(), b.clone()] || other_ids == vec![c.clone()],
            "{round}: {other_ids:?}"
        );
        let positions: Vec<i64> = last["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["position"].as_i64().unwrap())
            .collect();
        assert_eq!(positions, (0..positions.len() as i64).collect::<Vec<_>>());
        // Reset between rounds.
        put_picks_ok(&t, &boss, &[d]).await;
    }
}

// ---------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------

/// No `SCAN` of `games`, `screenshots` or `users`, under their names or the given aliases.
#[track_caller]
fn no_scan(plan: &[String], aliases: &[&str], label: &str) {
    for d in plan {
        if let Some(rest) = d.strip_prefix("SCAN ") {
            let name = rest.split_whitespace().next().unwrap_or("");
            assert!(
                !["games", "screenshots", "users"].contains(&name) && !aliases.contains(&name),
                "{label}: {d}: {plan:?}"
            );
        }
    }
}

#[track_caller]
fn position(plan: &[String], pred: impl Fn(&str) -> bool, label: &str) -> usize {
    plan.iter()
        .position(|d| pred(d))
        .unwrap_or_else(|| panic!("{label}: {plan:?}"))
}

#[track_caller]
fn contains(plan: &[String], want: &str, label: &str) {
    assert!(
        has(plan, |d| d.contains(want)),
        "{label}: want {want}: {plan:?}"
    );
}

#[track_caller]
fn no_temp(plan: &[String], label: &str) {
    assert!(
        !has(plan, |d| d.contains("TEMP B-TREE")),
        "{label}: {plan:?}"
    );
}

const GAMES_PK: &str = "sqlite_autoindex_games_1 (id=?)";

#[tokio::test]
async fn f051_query_plans_with_statistics() {
    use webgame_server::routes::home::{
        HOME_PICKS_CLEAR_SQL, HOME_PICKS_INSERT_SQL, HOME_PICKS_PUBLISHED_SQL, HOME_PICKS_SQL,
        HOME_TOP_FILL, HOME_TOP_IDS_SQL, games_by_ids_sql,
    };
    use webgame_server::routes::post_images::{
        EXPIRED_PENDING_SQL, PENDING_EVICT_SQL, SCREENSHOT_SHARE_SQL,
    };

    let t = setup().await;
    let db = &t.state.db;
    let mut stale = stats_conn(&t).await;
    let _: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM home_picks")
        .fetch_one(&mut stale)
        .await
        .unwrap();
    cost::populate_f051(db, true).await;
    analyze_full(db).await;
    for (table, want) in [
        ("users", cost::USERS),
        ("games", cost::GAMES),
        ("screenshots", cost::SCREENSHOTS),
        ("home_picks", 4),
    ] {
        assert_eq!(
            cost::count_db(db, &format!("SELECT COUNT(*) FROM {table}")).await,
            want,
            "{table}"
        );
    }
    assert!(
        cost::count_db(db, "SELECT COUNT(DISTINCT rating_count) FROM games").await > 50,
        "ratings spread"
    );
    let mut fresh = stats_conn(&t).await;
    let stat1: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_stat1")
        .fetch_one(&mut fresh)
        .await
        .unwrap();
    assert!(stat1 > 0, "statistics present");

    let ids8 =
        serde_json::to_string(&(1..=8).map(|i| format!("g{}", i * 7)).collect::<Vec<_>>()).unwrap();
    let picks4 = r#"["g1","g2","g3","g4"]"#;
    for (when, conn) in [("after", &mut fresh), ("before", &mut stale)] {
        for (sid, author) in [("s0", "u000000"), ("s123", "u001353"), ("nope", "u000001")] {
            let label = format!("share {sid}, opened {when}");
            let plan = plan_of(conn, SCREENSHOT_SHARE_SQL, &[B::S(sid), B::S(author)]).await;
            let si = position(
                &plan,
                |d| d.starts_with("SEARCH s USING INDEX sqlite_autoindex_screenshots_1 (id=?)"),
                &label,
            );
            let gi = position(
                &plan,
                |d| d.starts_with("SEARCH g USING INDEX") && d.contains(GAMES_PK),
                &label,
            );
            assert!(si < gi, "{label}: {plan:?}");
            no_scan(&plan, &["s", "g"], &label);
        }

        let label = format!("home picks, opened {when}");
        let plan = plan_of(conn, HOME_PICKS_SQL, &[]).await;
        contains(&plan, "idx_home_picks_position", &label);
        contains(
            &plan,
            "SEARCH u USING INDEX sqlite_autoindex_users_1 (id=?)",
            &label,
        );
        no_temp(&plan, &label);
        no_scan(&plan, &["u"], &label);

        let label = format!("home top ids, opened {when}");
        let plan = plan_of(conn, HOME_TOP_IDS_SQL, &[B::I(HOME_TOP_FILL)]).await;
        // The spec says `COVERING INDEX`, but `rating_score` is a VIRTUAL generated column and
        // SQLite never treats an index on one as covering: it reads the index in order (no
        // sort) and looks up each of the 8 rows by rowid. Either form is accepted.
        assert!(
            has(&plan, |d| {
                d.starts_with("SEARCH games USING ")
                    && d.contains("INDEX idx_games_pub_top (published=?)")
            }),
            "{label}: {plan:?}"
        );
        no_temp(&plan, &label);
        no_scan(&plan, &[], &label);

        for json in [ids8.as_str(), picks4, "[]"] {
            let label = format!("games by ids {json}, opened {when}");
            let plan = plan_of(conn, &games_by_ids_sql(), &[B::S(json)]).await;
            contains(&plan, &format!("SEARCH g USING INDEX {GAMES_PK}"), &label);
            no_scan(&plan, &["g", "u"], &label);

            let label = format!("published ids {json}, opened {when}");
            let plan = plan_of(conn, HOME_PICKS_PUBLISHED_SQL, &[B::S(json)]).await;
            let j = position(&plan, |d| d.starts_with("SCAN j"), &label);
            let g = position(
                &plan,
                |d| d.starts_with("SEARCH g USING INDEX") && d.contains(GAMES_PK),
                &label,
            );
            assert!(j < g, "{label}: {plan:?}");
            no_scan(&plan, &["g"], &label);
        }

        let plan = plan_of(conn, HOME_PICKS_CLEAR_SQL, &[]).await;
        no_scan(&plan, &[], "clear");
        let plan = plan_of(
            conn,
            HOME_PICKS_INSERT_SQL,
            &[
                B::S("g1"),
                B::I(0),
                B::S("u000000"),
                B::S("2026-12-23T00:00:00.000Z"),
            ],
        )
        .await;
        no_scan(&plan, &[], "insert");

        // The F038 pending statements keep their plans.
        let label = format!("pending evict, opened {when}");
        let plan = plan_of(
            conn,
            PENDING_EVICT_SQL,
            &[B::S("u000001"), B::S("2026-12-22T00:00:00.000Z"), B::I(7)],
        )
        .await;
        contains(&plan, "idx_post_images_pending", &label);
        no_scan(&plan, &[], &label);
        let label = format!("expired pending, opened {when}");
        let plan = plan_of(
            conn,
            EXPIRED_PENDING_SQL,
            &[B::S("2026-12-22T00:00:00.000Z"), B::I(20)],
        )
        .await;
        contains(&plan, "idx_post_images_expiry", &label);
        no_scan(&plan, &[], &label);
    }
}
