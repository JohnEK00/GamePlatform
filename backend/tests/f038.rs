//! F038: images in posts (spec: docs/features/F038-images-in-posts-and-composer-2.md § 0, § 6).

mod common;

use std::io::Cursor;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use axum::http::{Method, StatusCode};
use chrono::{DateTime, Utc};
use common::*;
use image::{DynamicImage, ImageFormat, Rgb, RgbImage};
use serde_json::{Value, json};
use tempfile::TempDir;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn s(v: &Value) -> String {
    v.as_str()
        .unwrap_or_else(|| panic!("not a string: {v}"))
        .to_string()
}

fn encode(img: RgbImage, format: ImageFormat) -> Vec<u8> {
    let mut out = Vec::new();
    DynamicImage::ImageRgb8(img)
        .write_to(&mut Cursor::new(&mut out), format)
        .unwrap();
    out
}

fn png(w: u32, h: u32) -> Vec<u8> {
    encode(
        RgbImage::from_fn(w, h, |x, y| Rgb([x as u8, y as u8, 90])),
        ImageFormat::Png,
    )
}

fn jpeg_of(img: RgbImage) -> Vec<u8> {
    encode(img, ImageFormat::Jpeg)
}

/// A big-endian EXIF block: Orientation = `orientation`, plus a GPS IFD holding
/// `GPSLatitudeRef = "N"` and an ASCII `GPSMapDatum` marker (`GPSSECRET-WGS84`).
fn exif_block(orientation: u16) -> Vec<u8> {
    let mut t = b"MM\0\x2A\0\0\0\x08".to_vec();
    t.extend_from_slice(&2u16.to_be_bytes());
    t.extend_from_slice(&[0x01, 0x12, 0, 3, 0, 0, 0, 1]);
    t.extend_from_slice(&orientation.to_be_bytes());
    t.extend_from_slice(&[0, 0]);
    t.extend_from_slice(&[0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 38]);
    t.extend_from_slice(&[0, 0, 0, 0]);
    t.extend_from_slice(&2u16.to_be_bytes());
    t.extend_from_slice(&[0, 1, 0, 2, 0, 0, 0, 2, b'N', 0, 0, 0]);
    let datum = b"GPSSECRET-WGS84\0";
    t.extend_from_slice(&[0, 0x12, 0, 2, 0, 0, 0, datum.len() as u8, 0, 0, 0, 68]);
    t.extend_from_slice(&[0, 0, 0, 0]);
    t.extend_from_slice(datum);
    let mut out = b"Exif\0\0".to_vec();
    out.extend_from_slice(&t);
    out
}

/// `jpeg` with an APP1 EXIF segment right after SOI.
fn with_exif(jpeg: &[u8], orientation: u16) -> Vec<u8> {
    let exif = exif_block(orientation);
    let mut out = jpeg[..2].to_vec();
    out.extend_from_slice(&[0xFF, 0xE1]);
    out.extend_from_slice(&((exif.len() + 2) as u16).to_be_bytes());
    out.extend_from_slice(&exif);
    out.extend_from_slice(&jpeg[2..]);
    out
}

fn contains(hay: &[u8], needle: &[u8]) -> bool {
    hay.windows(needle.len()).any(|w| w == needle)
}

fn assert_err(r: &Resp, status: StatusCode, code: &str, message: &str) {
    assert_eq!(r.status, status, "{}", r.text());
    assert_eq!(r.error_code(), code, "{}", r.text());
    assert_eq!(r.json()["error"]["message"], message, "{}", r.text());
}

fn assert_422(r: &Resp, message: &str) {
    assert_err(r, StatusCode::UNPROCESSABLE_ENTITY, "validation", message);
}

async fn upload(t: &TestApp, tok: Option<&str>, bytes: &[u8]) -> Resp {
    t.multipart(
        Method::POST,
        "/api/post-images",
        tok,
        &[Part::File("image", "photo.png", "image/png", bytes)],
    )
    .await
}

async fn upload_ok(t: &TestApp, tok: &str, bytes: &[u8]) -> Value {
    let r = upload(t, Some(tok), bytes).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    r.json()
}

/// Upload a small PNG and return its id.
async fn image_id(t: &TestApp, tok: &str) -> String {
    s(&upload_ok(t, tok, &png(80, 64)).await["id"])
}

async fn post(t: &TestApp, tok: &str, body: Value) -> Resp {
    t.json(Method::POST, "/api/posts", Some(tok), body).await
}

async fn post_ok(t: &TestApp, tok: &str, body: Value) -> Value {
    let r = post(t, tok, body).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    r.json()
}

async fn empty(t: &TestApp, method: Method, uri: &str, tok: Option<&str>) -> Resp {
    t.send(method, uri, tok, None, vec![], &[]).await
}

async fn get_ok(t: &TestApp, uri: &str, tok: Option<&str>) -> Value {
    let r = t.get(uri, tok).await;
    assert_eq!(r.status, StatusCode::OK, "{uri}: {}", r.text());
    r.json()
}

async fn count(t: &TestApp, sql: &str) -> i64 {
    sqlx::query_scalar(sql)
        .fetch_one(&t.state.db)
        .await
        .unwrap()
}

async fn exec(t: &TestApp, sql: &str) {
    sqlx::query(sql).execute(&t.state.db).await.unwrap();
}

fn dir(t: &TestApp) -> PathBuf {
    t.state.storage.post_images_dir()
}

/// Every file of image `id` (full image with either extension, thumbnail).
fn files_of(t: &TestApp, id: &str) -> Vec<String> {
    ["png", "jpg"]
        .iter()
        .map(|e| format!("{id}.{e}"))
        .chain([format!("{id}_t.jpg")])
        .filter(|n| dir(t).join(n).exists())
        .collect()
}

async fn pending_of(t: &TestApp, id: &str) -> Option<Option<String>> {
    sqlx::query_scalar("SELECT post_id FROM post_images WHERE id = ?")
        .bind(id)
        .fetch_optional(&t.state.db)
        .await
        .unwrap()
}

/// Backdate an upload by 24 hours and `extra_secs`.
async fn backdate(t: &TestApp, id: &str, extra_secs: i64) {
    let at = (Utc::now() - chrono::Duration::hours(24) - chrono::Duration::seconds(extra_secs))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    sqlx::query("UPDATE post_images SET created_at = ? WHERE id = ?")
        .bind(at)
        .bind(id)
        .execute(&t.state.db)
        .await
        .unwrap();
}

async fn admin_app() -> TestApp {
    setup_with(|c| c.admin_usernames = vec!["boss".into()]).await
}

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

#[tokio::test]
async fn upload_returns_the_image_and_serves_its_files() {
    let t = setup().await;
    let (tok, _) = t.register("sam").await;
    let v = upload_ok(&t, &tok, &png(300, 200)).await;
    let id = s(&v["id"]);
    assert!(uuid::Uuid::parse_str(&id).is_ok(), "{id}");
    assert_eq!(v["imageUrl"], format!("/media/post-images/{id}.png"));
    assert_eq!(v["thumbUrl"], format!("/media/post-images/{id}_t.jpg"));
    assert_eq!(
        (v["width"].as_i64(), v["height"].as_i64()),
        (Some(300), Some(200))
    );
    let keys: Vec<&String> = v.as_object().unwrap().keys().collect();
    assert_eq!(keys.len(), 6, "{keys:?}");
    let expires = DateTime::parse_from_rfc3339(&s(&v["expiresAt"]))
        .unwrap()
        .with_timezone(&Utc);
    let want = Utc::now() + chrono::Duration::hours(24);
    assert!((expires - want).num_seconds().abs() <= 5, "{expires}");
    assert!(s(&v["expiresAt"]).ends_with('Z') && s(&v["expiresAt"]).len() == 24);

    assert_eq!(
        files_of(&t, &id),
        vec![format!("{id}.png"), format!("{id}_t.jpg")]
    );
    for (url, ct) in [
        (s(&v["imageUrl"]), "image/png"),
        (s(&v["thumbUrl"]), "image/jpeg"),
    ] {
        let r = t.get(&url, None).await;
        assert_eq!(r.status, StatusCode::OK, "{url}");
        assert_eq!(r.header("content-type"), ct);
        assert_eq!(r.header("cache-control"), "public, max-age=3600");
        assert_eq!(r.header("x-content-type-options"), "nosniff");
        assert_eq!(r.header("content-security-policy"), "sandbox");
    }
    // The pending row.
    let (uploader, ext, w, h, bytes): (String, String, i64, i64, i64) = sqlx::query_as(
        "SELECT uploader_id, ext, width, height, bytes FROM post_images WHERE id = ?",
    )
    .bind(&id)
    .fetch_one(&t.state.db)
    .await
    .unwrap();
    assert_eq!((ext.as_str(), w, h), ("png", 300, 200));
    assert!(!uploader.is_empty());
    let on_disk = std::fs::metadata(dir(&t).join(format!("{id}.png")))
        .unwrap()
        .len();
    assert_eq!(bytes as u64, on_disk);
    assert_eq!(pending_of(&t, &id).await, Some(None));

    // A missing file is a no-store 404 with the same safety headers.
    let r = t.get("/media/post-images/nothing.png", None).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    assert_eq!(r.header("cache-control"), "no-store");
    assert_eq!(r.header("x-content-type-options"), "nosniff");

    // JPEG and WebP input are stored as JPEG.
    let v = upload_ok(
        &t,
        &tok,
        &jpeg_of(RgbImage::from_fn(120, 90, |x, _| Rgb([x as u8, 9, 9]))),
    )
    .await;
    assert!(s(&v["imageUrl"]).ends_with(".jpg"));
    let webp = encode(
        RgbImage::from_fn(96, 70, |x, y| Rgb([x as u8, y as u8, 1])),
        ImageFormat::WebP,
    );
    let v = upload_ok(&t, &tok, &webp).await;
    assert!(s(&v["imageUrl"]).ends_with(".jpg"));
    assert_eq!(
        (v["width"].as_i64(), v["height"].as_i64()),
        (Some(96), Some(70))
    );
}

#[tokio::test]
async fn upload_errors() {
    let t = setup().await;
    let (tok, _) = t.register("sam").await;
    let r = upload(&t, None, &png(80, 80)).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);

    let r = t
        .multipart(
            Method::POST,
            "/api/post-images",
            Some(&tok),
            &[Part::Text("caption", "hello")],
        )
        .await;
    assert_422(&r, "image file is required");
    let r = upload(&t, Some(&tok), &[]).await;
    assert_422(&r, "image file is required");

    let mut big = b"\x89PNG\r\n\x1a\n".to_vec();
    big.resize(2 * 1024 * 1024 + 1, 0);
    let r = upload(&t, Some(&tok), &big).await;
    assert_err(
        &r,
        StatusCode::PAYLOAD_TOO_LARGE,
        "payload_too_large",
        "image must be at most 2MB",
    );
    let r = upload(&t, Some(&tok), b"GIF89a\x01\0\x01\0\0\0\0;").await;
    assert_422(&r, "image must be a PNG, JPEG or WebP image");
    let r = upload(&t, Some(&tok), b"\x89PNG\r\n\x1a\nnot really a png").await;
    assert_422(&r, "image could not be decoded");
    let r = upload(&t, Some(&tok), &png(63, 200)).await;
    assert_422(&r, "image must be between 64 and 4096 pixels per side");

    // Nothing was stored.
    assert_eq!(count(&t, "SELECT COUNT(*) FROM post_images").await, 0);
    let left: Vec<_> = std::fs::read_dir(dir(&t)).unwrap().collect();
    assert!(left.is_empty(), "{left:?}");
}

#[tokio::test]
async fn upload_strips_metadata_and_applies_the_orientation() {
    let t = setup().await;
    let (tok, _) = t.register("sam").await;
    // Left half red, right half blue; EXIF orientation 6 (rotate 90° clockwise to display).
    let img = RgbImage::from_fn(200, 100, |x, _| {
        if x < 100 {
            Rgb([250, 0, 0])
        } else {
            Rgb([0, 0, 250])
        }
    });
    let src = with_exif(&jpeg_of(img), 6);
    assert!(contains(&src, b"GPSSECRET"));
    let v = upload_ok(&t, &tok, &src).await;
    let id = s(&v["id"]);
    assert_eq!(
        (v["width"].as_i64(), v["height"].as_i64()),
        (Some(100), Some(200))
    );
    let full = std::fs::read(dir(&t).join(format!("{id}.jpg"))).unwrap();
    let thumb = std::fs::read(dir(&t).join(format!("{id}_t.jpg"))).unwrap();
    for (label, bytes) in [("full", &full), ("thumb", &thumb)] {
        for needle in [
            b"Exif".as_slice(),
            b"GPSSECRET",
            b"http://ns.adobe.com",
            &[0xFF, 0xE1],
            &[0xFF, 0xE2],
        ] {
            assert!(!contains(bytes, needle), "{label}: {needle:?}");
        }
    }
    let out = image::load_from_memory(&full).unwrap().into_rgb8();
    assert_eq!(out.dimensions(), (100, 200));
    let top = out.get_pixel(50, 20).0;
    let bottom = out.get_pixel(50, 180).0;
    assert!(top[0] > 200 && top[2] < 50, "{top:?}");
    assert!(bottom[2] > 200 && bottom[0] < 50, "{bottom:?}");

    // A large PNG is scaled down to 2,048 and its thumbnail fits 960.
    let v = upload_ok(&t, &tok, &png(3000, 1500)).await;
    assert_eq!(
        (v["width"].as_i64(), v["height"].as_i64()),
        (Some(2048), Some(1024))
    );
    let id = s(&v["id"]);
    let thumb = std::fs::read(dir(&t).join(format!("{id}_t.jpg"))).unwrap();
    let ti = image::load_from_memory(&thumb).unwrap();
    assert_eq!((ti.width(), ti.height()), (960, 480));
    let full = std::fs::read(dir(&t).join(format!("{id}.png"))).unwrap();
    for needle in [b"eXIf".as_slice(), b"tEXt", b"iTXt", b"zTXt", b"iCCP"] {
        assert!(!contains(&full, needle), "{needle:?}");
    }
}

/// The user's unexpired pending image ids, oldest first.
async fn pending_ids(t: &TestApp, uid: &str) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT id FROM post_images WHERE uploader_id = ? AND post_id IS NULL \
         AND created_at > ? ORDER BY created_at, rowid",
    )
    .bind(uid)
    .bind(webgame_server::routes::post_images::pending_cutoff(
        Utc::now(),
    ))
    .fetch_all(&t.state.db)
    .await
    .unwrap()
}

/// Make `ids` strictly increasing in upload time (one second apart, oldest first, all within
/// the last hour), so "oldest" doesn't depend on millisecond ties.
async fn spread(t: &TestApp, ids: &[String]) {
    let base = Utc::now() - chrono::Duration::hours(1);
    for (i, id) in ids.iter().enumerate() {
        let at = (base + chrono::Duration::seconds(i as i64))
            .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        sqlx::query("UPDATE post_images SET created_at = ? WHERE id = ?")
            .bind(at)
            .bind(id)
            .execute(&t.state.db)
            .await
            .unwrap();
    }
}

/// Review 16 M1: at 8 unexpired pending images an upload succeeds and evicts the oldest one
/// (row and files); the user never holds more than 8.
#[tokio::test]
async fn pending_cap_evicts_the_oldest() {
    let t = setup().await;
    let (tok, uid) = t.register("sam").await;
    let (other, _) = t.register("leo").await;
    let mut ids = Vec::new();
    for _ in 0..8 {
        ids.push(image_id(&t, &tok).await);
    }
    spread(&t, &ids).await;
    let theirs = image_id(&t, &other).await;

    // The 9th upload is a 201 and evicts ids[0]: row, full image and thumbnail.
    assert_eq!(files_of(&t, &ids[0]).len(), 2);
    let ninth = image_id(&t, &tok).await;
    assert_eq!(pending_of(&t, &ids[0]).await, None);
    assert!(files_of(&t, &ids[0]).is_empty());
    let mut want: Vec<String> = ids[1..].to_vec();
    want.push(ninth.clone());
    assert_eq!(pending_ids(&t, &uid).await, want);
    assert_eq!(files_of(&t, &ninth).len(), 2);
    // An evicted id is gone for good: attaching it is the unknown-image 422, deleting a 404.
    let r = post(
        &t,
        &tok,
        json!({ "body": "", "images": [{ "id": ids[0] }] }),
    )
    .await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.text());
    let r = empty(
        &t,
        Method::DELETE,
        &format!("/api/post-images/{}", ids[0]),
        Some(&tok),
    )
    .await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    // Other users' images are never evicted.
    assert_eq!(pending_of(&t, &theirs).await, Some(None));

    // Next oldest goes next.
    image_id(&t, &tok).await;
    assert_eq!(pending_of(&t, &ids[1]).await, None);
    assert_eq!(pending_ids(&t, &uid).await.len(), 8);

    // Expired uploads don't count (and are swept, not evicted): with one expired, the user is
    // at 7, so the next upload evicts nothing.
    backdate(&t, &ids[7], 1).await;
    let before = pending_ids(&t, &uid).await;
    assert_eq!(before.len(), 7);
    image_id(&t, &tok).await;
    let after = pending_ids(&t, &uid).await;
    assert_eq!(after.len(), 8);
    assert!(before.iter().all(|id| after.contains(id)));

    // Posted images are never evicted: posting one frees a slot.
    let oldest = after[0].clone();
    post_ok(
        &t,
        &tok,
        json!({ "body": "", "images": [{ "id": oldest }] }),
    )
    .await;
    image_id(&t, &tok).await;
    assert_eq!(
        pending_of(&t, &oldest).await.map(|p| p.is_some()),
        Some(true)
    );
    assert_eq!(files_of(&t, &oldest).len(), 2);
    assert_eq!(pending_ids(&t, &uid).await.len(), 8);

    // A failed upload (undecodable) at the cap evicts nothing.
    let before = pending_ids(&t, &uid).await;
    let r = upload(&t, Some(&tok), b"\x89PNG\r\n\x1a\nbroken").await;
    assert_422(&r, "image could not be decoded");
    assert_eq!(pending_ids(&t, &uid).await, before);
}

/// Review 16 M1: two uploads racing at the cap both succeed and the user ends with exactly 8.
#[tokio::test]
async fn pending_cap_eviction_races() {
    let t = setup().await;
    let (tok, uid) = t.register("sam").await;
    let mut ids = Vec::new();
    for _ in 0..8 {
        ids.push(image_id(&t, &tok).await);
    }
    spread(&t, &ids).await;
    let bytes = png(80, 64);
    let (a, b) = tokio::join!(
        upload(&t, Some(&tok), &bytes),
        upload(&t, Some(&tok), &bytes)
    );
    assert_eq!(a.status, StatusCode::CREATED, "{}", a.text());
    assert_eq!(b.status, StatusCode::CREATED, "{}", b.text());
    let now = pending_ids(&t, &uid).await;
    assert_eq!(now.len(), 8);
    assert!(now.contains(&s(&a.json()["id"])) && now.contains(&s(&b.json()["id"])));
    for old in &ids[..2] {
        assert_eq!(pending_of(&t, old).await, None);
        assert!(files_of(&t, old).is_empty());
    }
}

#[tokio::test]
async fn rate_limit_refunds_and_busy() {
    let t = setup_with(|c| c.rate_limit = true).await;
    let (tok, _) = t.register("sam").await;

    // Both decode slots held → 503 + Retry-After: 5, and the token is refunded.
    let permits = t
        .state
        .image_slots
        .clone()
        .try_acquire_many_owned(2)
        .unwrap();
    let r = upload(&t, Some(&tok), &png(80, 64)).await;
    assert_err(
        &r,
        StatusCode::SERVICE_UNAVAILABLE,
        "unavailable",
        "The server is busy, try again in a few seconds",
    );
    assert_eq!(r.header("retry-after"), "5");
    assert_eq!(count(&t, "SELECT COUNT(*) FROM post_images").await, 0);
    drop(permits);

    // 30 per hour: an undecodable image (422, charged), then 29 uploads; past the 8th each
    // evicts the oldest (review 16 M1) but still spends a token. Had the 503 kept its token,
    // the 30th of these would be the 429.
    let r = upload(&t, Some(&tok), b"\x89PNG\r\n\x1a\nbroken").await;
    assert_422(&r, "image could not be decoded");
    for _ in 0..29 {
        image_id(&t, &tok).await;
    }
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM post_images WHERE post_id IS NULL").await,
        8
    );
    let r = upload(&t, Some(&tok), &png(80, 64)).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{}", r.text());
    assert_eq!(r.error_code(), "rate_limited");
    // One token every 120 s.
    assert_eq!(r.header("retry-after"), "120");
    // Its own bucket: screenshots, avatars and posts are unaffected.
    let r = post(&t, &tok, json!({ "body": "still here" })).await;
    assert_eq!(r.status, StatusCode::CREATED);
    t.clock.advance(Duration::from_secs(120));
    let r = upload(&t, Some(&tok), &png(80, 64)).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    let r = upload(&t, Some(&tok), &png(80, 64)).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
    // A 429 evicts nothing.
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM post_images WHERE post_id IS NULL").await,
        8
    );
}

// ---------------------------------------------------------------------------
// Delete pending
// ---------------------------------------------------------------------------

#[tokio::test]
async fn delete_pending_images() {
    let t = setup().await;
    let (tok, _) = t.register("sam").await;
    let (leo, _) = t.register("leo").await;
    let id = image_id(&t, &tok).await;
    let uri = format!("/api/post-images/{id}");

    let r = empty(&t, Method::DELETE, &uri, None).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    // Someone else's → 404, and nothing changes.
    let r = empty(&t, Method::DELETE, &uri, Some(&leo)).await;
    assert_err(&r, StatusCode::NOT_FOUND, "not_found", "Image not found");
    assert_eq!(files_of(&t, &id).len(), 2);

    let r = empty(&t, Method::DELETE, &uri, Some(&tok)).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.text());
    assert!(files_of(&t, &id).is_empty());
    assert_eq!(pending_of(&t, &id).await, None);
    let r = t.get(&format!("/media/post-images/{id}.png"), None).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    let r = empty(&t, Method::DELETE, &uri, Some(&tok)).await;
    assert_err(&r, StatusCode::NOT_FOUND, "not_found", "Image not found");
    let r = empty(&t, Method::DELETE, "/api/post-images/nothing", Some(&tok)).await;
    assert_err(&r, StatusCode::NOT_FOUND, "not_found", "Image not found");

    // A posted image can't be deleted this way and stays in its post.
    let posted = image_id(&t, &tok).await;
    let p = post_ok(
        &t,
        &tok,
        json!({ "body": "hi", "images": [{ "id": posted }] }),
    )
    .await;
    let r = empty(
        &t,
        Method::DELETE,
        &format!("/api/post-images/{posted}"),
        Some(&tok),
    )
    .await;
    assert_err(&r, StatusCode::NOT_FOUND, "not_found", "Image not found");
    assert_eq!(files_of(&t, &posted).len(), 2);
    let v = get_ok(&t, &format!("/api/posts/{}", s(&p["id"])), None).await;
    assert_eq!(v["images"][0]["id"], posted.as_str());
}

// ---------------------------------------------------------------------------
// Posting
// ---------------------------------------------------------------------------

#[tokio::test]
async fn image_posts_and_the_list_rules() {
    let t = setup().await;
    let (tok, _) = t.register("sam").await;

    // Image-only post.
    let id = image_id(&t, &tok).await;
    let v = post_ok(
        &t,
        &tok,
        json!({ "body": "  \n ", "images": [{ "id": id }] }),
    )
    .await;
    assert_eq!(v["body"], "");
    assert_eq!(
        v["images"],
        json!([{
            "id": id,
            "imageUrl": format!("/media/post-images/{id}.png"),
            "thumbUrl": format!("/media/post-images/{id}_t.jpg"),
            "width": 80,
            "height": 64,
            "alt": "",
        }])
    );
    let (post_id, position): (Option<String>, Option<i64>) =
        sqlx::query_as("SELECT post_id, position FROM post_images WHERE id = ?")
            .bind(&id)
            .fetch_one(&t.state.db)
            .await
            .unwrap();
    assert_eq!(post_id.as_deref(), v["id"].as_str());
    assert_eq!(position, Some(0));

    // Without images the body rule is unchanged, also for null / [].
    let len = "body must be 1–500 characters";
    for body in [
        json!({ "body": "" }),
        json!({ "body": "", "images": null }),
        json!({ "body": "", "images": [] }),
    ] {
        assert_422(&post(&t, &tok, body).await, len);
    }
    // Images don't lift the other body rules.
    let id = image_id(&t, &tok).await;
    assert_422(
        &post(
            &t,
            &tok,
            json!({ "body": "é".repeat(501), "images": [{ "id": id }] }),
        )
        .await,
        len,
    );
    assert_422(
        &post(
            &t,
            &tok,
            json!({ "body": "a\tb", "images": [{ "id": id }] }),
        )
        .await,
        "body must be plain text",
    );

    // Four with alts, in request order.
    let mut four = Vec::new();
    for _ in 0..3 {
        four.push(image_id(&t, &tok).await);
    }
    four.insert(1, id.clone());
    let req: Vec<Value> = four
        .iter()
        .enumerate()
        .map(|(i, id)| json!({ "id": id, "alt": format!("  shot {i}  ") }))
        .collect();
    let v = post_ok(&t, &tok, json!({ "body": "four", "images": req })).await;
    let got: Vec<(String, String)> = v["images"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| (s(&i["id"]), s(&i["alt"])))
        .collect();
    let want: Vec<(String, String)> = four
        .iter()
        .enumerate()
        .map(|(i, id)| (id.clone(), format!("shot {i}")))
        .collect();
    assert_eq!(got, want);
    let positions: Vec<(String, i64)> =
        sqlx::query_as("SELECT id, position FROM post_images WHERE post_id = ? ORDER BY position")
            .bind(s(&v["id"]))
            .fetch_all(&t.state.db)
            .await
            .unwrap();
    assert_eq!(
        positions,
        four.iter()
            .enumerate()
            .map(|(i, id)| (id.clone(), i as i64))
            .collect::<Vec<_>>()
    );
    // The same order when read back.
    let back = get_ok(&t, &format!("/api/posts/{}", s(&v["id"])), None).await;
    assert_eq!(back["images"], v["images"]);

    // List rules, first failure wins.
    let mut five = Vec::new();
    for _ in 0..5 {
        five.push(json!({ "id": image_id(&t, &tok).await }));
    }
    assert_422(
        &post(&t, &tok, json!({ "body": "x", "images": five })).await,
        "A post can have at most 4 images",
    );
    let a = s(&five[0]["id"]);
    let b = s(&five[1]["id"]);
    assert_422(
        &post(
            &t,
            &tok,
            json!({ "body": "x", "images": [{ "id": a }, { "id": b }, { "id": a, "alt": "\t" }] }),
        )
        .await,
        "Each image can be added only once",
    );
    assert_422(
        &post(
            &t,
            &tok,
            json!({ "body": "x", "images": [{ "id": a, "alt": "é".repeat(401) }] }),
        )
        .await,
        "alt must be at most 400 characters",
    );
    assert_422(
        &post(
            &t,
            &tok,
            json!({ "body": "x", "images": [{ "id": a, "alt": "fine" }, { "id": b, "alt": "a\nb" }] }),
        )
        .await,
        "alt must be plain text",
    );
    // A 400-code-point alt is fine.
    let v = post_ok(
        &t,
        &tok,
        json!({ "body": "", "images": [{ "id": a, "alt": "é".repeat(400) }] }),
    )
    .await;
    assert_eq!(s(&v["images"][0]["alt"]).chars().count(), 400);

    // Wrong JSON types are extractor 422s.
    for bad in [
        json!({ "body": "x", "images": "x" }),
        json!({ "body": "x", "images": [5] }),
        json!({ "body": "x", "images": [{ "id": b, "alt": 3 }] }),
        json!({ "body": "x", "images": [{ "alt": "no id" }] }),
    ] {
        let r = post(&t, &tok, bad.clone()).await;
        assert_eq!(
            r.status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{bad}: {}",
            r.text()
        );
    }
    // `b` is still pending after all the refusals.
    assert_eq!(pending_of(&t, &b).await, Some(None));
}

#[tokio::test]
async fn unavailable_images_roll_the_post_back() {
    let t = setup().await;
    let (tok, uid) = t.register("sam").await;
    let (leo, _) = t.register("leo").await;

    let foreign = image_id(&t, &leo).await;
    let posted = image_id(&t, &tok).await;
    post_ok(
        &t,
        &tok,
        json!({ "body": "first", "images": [{ "id": posted }] }),
    )
    .await;
    let expired = image_id(&t, &tok).await;
    backdate(&t, &expired, 1).await;
    let mine = image_id(&t, &tok).await;

    // 23 more posts in the last 24 hours (24 with the one above): one left under the cap.
    for i in 0..23 {
        exec(
            &t,
            &format!(
                "INSERT INTO posts (id, author_id, body, created_at) VALUES \
                 ('old{i}', '{uid}', 'x', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 hours'))"
            ),
        )
        .await;
    }
    let posts_before = count(&t, "SELECT COUNT(*) FROM posts").await;
    let events_before = count(&t, "SELECT COUNT(*) FROM activity_events").await;

    let msg1 = "Image 1 is no longer available; upload it again";
    for bad in [
        foreign.as_str(),
        posted.as_str(),
        "unknown-id",
        expired.as_str(),
    ] {
        assert_422(
            &post(&t, &tok, json!({ "body": "x", "images": [{ "id": bad }] })).await,
            msg1,
        );
    }
    // An error on the second image: the first stays pending.
    assert_422(
        &post(
            &t,
            &tok,
            json!({ "body": "", "images": [{ "id": mine, "alt": "ok" }, { "id": foreign }] }),
        )
        .await,
        "Image 2 is no longer available; upload it again",
    );
    assert_eq!(pending_of(&t, &mine).await, Some(None));
    let alt: String = sqlx::query_scalar("SELECT alt FROM post_images WHERE id = ?")
        .bind(&mine)
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert_eq!(alt, "");
    assert_eq!(count(&t, "SELECT COUNT(*) FROM posts").await, posts_before);
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM activity_events").await,
        events_before
    );
    // The foreign image is still Leo's and pending.
    assert_eq!(pending_of(&t, &foreign).await, Some(None));

    // The cap is unaffected: the 25th post goes through, the 26th doesn't.
    let v = post_ok(&t, &tok, json!({ "body": "", "images": [{ "id": mine }] })).await;
    assert_eq!(v["images"][0]["id"], mine.as_str());
    let another = image_id(&t, &tok).await;
    assert_422(
        &post(
            &t,
            &tok,
            json!({ "body": "x", "images": [{ "id": another }] }),
        )
        .await,
        "You can post at most 25 times in 24 hours",
    );
    assert_eq!(pending_of(&t, &another).await, Some(None));
}

#[tokio::test]
async fn images_with_an_attachment_and_every_read() {
    let t = setup().await;
    let (tok, _) = t.register("sam").await;
    let (leo, _) = t.register("leo").await;
    let gid = s(&t.create_game(&tok, "Kiln Clash", "", true).await["id"]);
    let a = image_id(&t, &tok).await;
    let b = image_id(&t, &tok).await;
    let v = post_ok(
        &t,
        &tok,
        json!({ "body": "", "gameId": gid, "images": [{ "id": b, "alt": "Boss arena" }, { "id": a }] }),
    )
    .await;
    let pid = s(&v["id"]);
    assert_eq!(v["attachment"]["game"]["id"], gid.as_str());
    let want = v["images"].clone();
    assert_eq!(want[0]["id"], b.as_str());
    assert_eq!(want[0]["alt"], "Boss arena");
    assert_eq!(want[1]["id"], a.as_str());
    let plain = s(&post_ok(&t, &tok, json!({ "body": "no images" })).await["id"]);

    // Every read carries the same images for every viewer.
    for viewer in [None, Some(tok.as_str()), Some(leo.as_str())] {
        let v = get_ok(&t, &format!("/api/posts/{pid}"), viewer).await;
        assert_eq!(v["images"], want);
        let v = get_ok(&t, &format!("/api/posts/{plain}"), viewer).await;
        assert_eq!(v["images"], json!([]));
        let v = get_ok(&t, "/api/users/sam/posts", viewer).await;
        let by_id = |id: &str| {
            v["items"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["id"] == id)
                .unwrap_or_else(|| panic!("{id}: {v}"))
                .clone()
        };
        assert_eq!(by_id(&plain)["images"], json!([]));
        assert_eq!(by_id(&pid)["images"], want);
        let v = get_ok(&t, &format!("/api/games/{gid}/posts"), viewer).await;
        assert_eq!(v["items"][0]["images"], want);
    }
    // Feed (`postCreated`).
    let r = empty(&t, Method::PUT, "/api/users/sam/follow", Some(&leo)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let v = get_ok(&t, "/api/feed?kinds=postCreated", Some(&leo)).await;
    let item = v["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["post"]["id"] == pid.as_str())
        .unwrap_or_else(|| panic!("{v}"))
        .clone();
    assert_eq!(item["post"]["images"], want);
    // The pinned post on the profile, and the pin / lock responses.
    let r = empty(
        &t,
        Method::PUT,
        &format!("/api/posts/{pid}/pin"),
        Some(&tok),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(r.json()["images"], want);
    let v = get_ok(&t, "/api/users/sam", None).await;
    assert_eq!(v["pinnedPost"]["images"], want);
    let r = empty(
        &t,
        Method::PUT,
        &format!("/api/posts/{pid}/lock"),
        Some(&tok),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(r.json()["images"], want);
}

// ---------------------------------------------------------------------------
// Deletes and moderation
// ---------------------------------------------------------------------------

async fn image_post(t: &TestApp, tok: &str, n: usize, body: &str) -> (String, Vec<String>) {
    let mut ids = Vec::new();
    for _ in 0..n {
        ids.push(image_id(t, tok).await);
    }
    let refs: Vec<Value> = ids.iter().map(|i| json!({ "id": i })).collect();
    let v = post_ok(t, tok, json!({ "body": body, "images": refs })).await;
    (s(&v["id"]), ids)
}

async fn assert_gone(t: &TestApp, pid: &str, ids: &[String]) {
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM post_images WHERE post_id = ?")
            .bind(pid)
            .fetch_one(&t.state.db)
            .await
            .unwrap(),
        0
    );
    for id in ids {
        assert!(files_of(t, id).is_empty(), "{id}");
        assert_eq!(pending_of(t, id).await, None);
        let r = t.get(&format!("/media/post-images/{id}_t.jpg"), None).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND);
        assert_eq!(r.header("cache-control"), "no-store");
    }
}

#[tokio::test]
async fn deletes_and_moderation_remove_the_files() {
    let t = admin_app().await;
    let (tok, _) = t.register("sam").await;
    let (leo, _) = t.register("leo").await;
    let (boss, _) = t.register("boss").await;

    // The author's delete.
    let (pid, ids) = image_post(&t, &tok, 2, "mine").await;
    let keep = image_id(&t, &tok).await;
    let r = empty(&t, Method::DELETE, &format!("/api/posts/{pid}"), Some(&tok)).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    assert_gone(&t, &pid, &ids).await;
    // Other images are untouched.
    assert_eq!(files_of(&t, &keep).len(), 2);

    // An admin's delete.
    let (pid, ids) = image_post(&t, &tok, 3, "").await;
    let r = empty(
        &t,
        Method::DELETE,
        &format!("/api/posts/{pid}"),
        Some(&boss),
    )
    .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    assert_gone(&t, &pid, &ids).await;

    // Reports: the first image on the row; `Image post` for an empty body.
    let (pid, ids) = image_post(&t, &tok, 2, "").await;
    let r = t
        .json(
            Method::POST,
            "/api/reports",
            Some(&leo),
            json!({ "targetType": "post", "targetId": pid, "reason": "spam" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    let rep = r.json();
    assert_eq!(rep["targetPreview"], "Image post");
    assert_eq!(
        rep["targetImageUrl"],
        format!("/media/post-images/{}_t.jpg", ids[0])
    );
    assert_eq!(
        rep["targetImageFullUrl"],
        format!("/media/post-images/{}.png", ids[0])
    );
    let list = get_ok(&t, "/api/admin/reports", Some(&boss)).await;
    assert_eq!(list["items"][0]["id"], rep["id"]);
    assert_eq!(list["items"][0]["targetImageUrl"], rep["targetImageUrl"]);
    // A text post's report: the preview is the body, no image.
    let text = s(&post_ok(&t, &tok, json!({ "body": "words" })).await["id"]);
    let r = t
        .json(
            Method::POST,
            "/api/reports",
            Some(&leo),
            json!({ "targetType": "post", "targetId": text, "reason": "spam" }),
        )
        .await;
    assert_eq!(r.json()["targetPreview"], "words");
    assert_eq!(r.json()["targetImageUrl"], Value::Null);
    assert_eq!(r.json()["targetImageFullUrl"], Value::Null);

    // The report action `delete`.
    let r = t
        .json(
            Method::POST,
            &format!("/api/admin/reports/{}/resolve", s(&rep["id"])),
            Some(&boss),
            json!({ "action": "delete" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let after = r.json();
    assert_eq!(after["targetImageUrl"], Value::Null);
    assert_eq!(after["targetImageFullUrl"], Value::Null);
    assert_eq!(after["targetPreview"], "Image post");
    assert_gone(&t, &pid, &ids).await;
}

// ---------------------------------------------------------------------------
// Sweeps
// ---------------------------------------------------------------------------

/// A pending row for `uploader` created at `at`, with both files.
async fn fake_pending(t: &TestApp, id: &str, uploader: &str, at: &str) {
    sqlx::query(
        "INSERT INTO post_images (id, uploader_id, ext, width, height, bytes, created_at) \
         VALUES (?, ?, 'png', 64, 64, 4, ?)",
    )
    .bind(id)
    .bind(uploader)
    .bind(at)
    .execute(&t.state.db)
    .await
    .unwrap();
    std::fs::write(dir(t).join(format!("{id}.png")), b"full").unwrap();
    std::fs::write(dir(t).join(format!("{id}_t.jpg")), b"thumb").unwrap();
}

#[tokio::test]
async fn expired_uploads_are_swept() {
    let t = setup().await;
    let (tok, uid) = t.register("sam").await;
    let (leo, _) = t.register("leo").await;
    for i in 0..25 {
        fake_pending(
            &t,
            &format!("old{i:02}"),
            &uid,
            &format!("2026-01-01T00:00:{i:02}.000Z"),
        )
        .await;
    }
    // An upload (by anyone) deletes the 20 oldest.
    image_id(&t, &leo).await;
    let left: Vec<String> =
        sqlx::query_scalar("SELECT id FROM post_images WHERE id LIKE 'old%' ORDER BY id")
            .fetch_all(&t.state.db)
            .await
            .unwrap();
    assert_eq!(
        left,
        (20..25).map(|i| format!("old{i}")).collect::<Vec<_>>()
    );
    assert!(files_of(&t, "old00").is_empty());
    assert!(files_of(&t, "old19").is_empty());
    assert_eq!(files_of(&t, "old20").len(), 2);

    // Expired uploads can't be attached even before a sweep.
    assert_422(
        &post(
            &t,
            &tok,
            json!({ "body": "", "images": [{ "id": "old24" }] }),
        )
        .await,
        "Image 1 is no longer available; upload it again",
    );

    // The startup sweep: the remaining expired rows, a file without a row and a stray temp
    // file go; posted and unexpired images stay.
    let fresh = image_id(&t, &tok).await;
    let (pid, posted) = image_post(&t, &tok, 1, "kept").await;
    // An old *posted* image is never expired.
    exec(
        &t,
        &format!(
            "UPDATE post_images SET created_at = '2026-01-01T00:00:00.000Z' WHERE id = '{}'",
            posted[0]
        ),
    )
    .await;
    // Those uploads swept the last 5 old ones; these 3 expire with no upload after them.
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM post_images WHERE id LIKE 'old%'").await,
        0
    );
    for i in 0..3 {
        fake_pending(&t, &format!("late{i}"), &uid, "2026-02-01T00:00:00.000Z").await;
    }
    std::fs::write(dir(&t).join("deadbeef.png"), b"orphan").unwrap();
    std::fs::write(dir(&t).join("deadbeef_t.jpg"), b"orphan").unwrap();
    std::fs::write(dir(&t).join(".x.tmp"), b"tmp").unwrap();
    std::fs::write(dir(&t).join("notes.txt"), b"?").unwrap();
    let removed = webgame_server::sweep_stale_files(&t.state).await.unwrap();
    assert_eq!(removed, 3 + 4);
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM post_images WHERE id LIKE 'late%'").await,
        0
    );
    let mut names: Vec<String> = std::fs::read_dir(dir(&t))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    let leo_image: String = sqlx::query_scalar(
        "SELECT pi.id FROM post_images pi JOIN users u ON u.id = pi.uploader_id \
         WHERE u.username = 'leo'",
    )
    .fetch_one(&t.state.db)
    .await
    .unwrap();
    let mut want: Vec<String> = [&fresh, &posted[0], &leo_image]
        .iter()
        .flat_map(|id| [format!("{id}.png"), format!("{id}_t.jpg")])
        .collect();
    want.sort();
    assert_eq!(names, want);
    let v = get_ok(&t, &format!("/api/posts/{pid}"), None).await;
    assert_eq!(v["images"][0]["id"], posted[0].as_str());
}

// ---------------------------------------------------------------------------
// Link previews (F041)
// ---------------------------------------------------------------------------

const ORIGIN: &str = "https://arcade.test";

const HEAD_PREFIX: &str = "<!doctype html>\n<html lang=\"en\">\n  <head>\n    <meta charset=\"UTF-8\" />\n    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\" />\n    <meta name=\"theme-color\" content=\"#1b1035\" />\n    ";

const META_BLOCK: &str = "<!-- pf:meta -->\n    <title>Pixelforge Arcade</title>\n    <meta name=\"description\" content=\"Pixelforge Arcade — play and share tiny WebGL games.\" />\n    <meta property=\"og:site_name\" content=\"Pixelforge Arcade\" />\n    <meta property=\"og:type\" content=\"website\" />\n    <meta property=\"og:title\" content=\"Pixelforge Arcade\" />\n    <meta property=\"og:description\" content=\"Pixelforge Arcade — play and share tiny WebGL games.\" />\n    <meta name=\"twitter:card\" content=\"summary\" />\n    <!-- /pf:meta -->";

const TAIL: &str = "\n    <link rel=\"icon\" type=\"image/svg+xml\" href=\"/favicon.svg\" />\n  </head>\n  <body>\n    <div id=\"root\"></div>\n    <script type=\"module\" src=\"/assets/app.js\"></script>\n  </body>\n</html>\n";

fn fixture() -> String {
    format!("{HEAD_PREFIX}{META_BLOCK}{TAIL}")
}

async fn web_app() -> (TestApp, TempDir) {
    let web_dir = test_dir();
    let web = web_dir.path().to_path_buf();
    std::fs::create_dir_all(web.join("assets")).unwrap();
    std::fs::write(web.join("index.html"), fixture()).unwrap();
    std::fs::write(web.join("assets/app.js"), "console.log(1)").unwrap();
    let dist = web.clone();
    let t = setup_with(move |c| {
        c.web_dist = Some(dist);
        c.public_origin = Some(ORIGIN.into());
    })
    .await;
    (t, web_dir)
}

async fn block(t: &TestApp, uri: &str) -> String {
    let r = t.get(uri, None).await;
    assert_eq!(r.status, StatusCode::OK, "{uri}");
    let text = r.text();
    text.strip_prefix(HEAD_PREFIX)
        .and_then(|s| s.strip_suffix(TAIL))
        .unwrap_or_else(|| panic!("{uri}: {text}"))
        .to_string()
}

#[tokio::test]
async fn post_previews_use_the_first_image() {
    let (t, _web) = web_app().await;
    let (tok, uid) = t.register("sam").await;
    let r = t
        .json(
            Method::PATCH,
            "/api/users/me",
            Some(&tok),
            json!({ "displayName": "Sam" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);
    exec(
        &t,
        &format!("UPDATE users SET avatar_ext = 'png', avatar_version = 3 WHERE id = '{uid}'"),
    )
    .await;

    // One image with alt text and a body.
    let a = image_id(&t, &tok).await;
    let b = image_id(&t, &tok).await;
    let pid = s(&post_ok(
        &t,
        &tok,
        json!({ "body": "look", "images": [{ "id": a, "alt": "  A red  ship " }, { "id": b }] }),
    )
    .await["id"]);
    let blk = block(&t, &format!("/p/{pid}")).await;
    let img = format!("{ORIGIN}/media/post-images/{a}.png");
    assert!(
        blk.contains(&format!(r#"<meta property="og:image" content="{img}" />"#)),
        "{blk}"
    );
    assert!(blk.contains(&format!(r#"<meta name="twitter:image" content="{img}" />"#)));
    assert!(
        blk.contains(r#"<meta property="og:image:alt" content="A red ship" />"#),
        "{blk}"
    );
    assert!(blk.contains(r#"<meta name="twitter:card" content="summary_large_image" />"#));
    assert!(blk.contains(r#"<meta name="description" content="look" />"#));
    assert!(!blk.contains("/media/avatars/"), "{blk}");

    // The first image wins over a game attachment's thumbnail.
    let gid = s(&t.create_game(&tok, "Kiln Clash", "", true).await["id"]);
    exec(
        &t,
        &format!(
            "UPDATE games SET thumbnail_ext = 'png', thumbnail_version = 1 WHERE id = '{gid}'"
        ),
    )
    .await;
    let c = image_id(&t, &tok).await;
    let pg = s(&post_ok(
        &t,
        &tok,
        json!({ "body": "play", "gameId": gid, "images": [{ "id": c, "alt": "Boss arena" }] }),
    )
    .await["id"]);
    let blk = block(&t, &format!("/p/{pg}")).await;
    assert!(blk.contains(&format!(
        r#"<meta property="og:image" content="{ORIGIN}/media/post-images/{c}.png" />"#
    )));
    assert!(blk.contains(r#"<meta property="og:image:alt" content="Boss arena" />"#));
    assert!(blk.contains("summary_large_image"));
    assert!(!blk.contains("/media/thumbnails/"), "{blk}");

    // An empty alt → the title; an image-only post → `{N} shared an image.`
    let d = image_id(&t, &tok).await;
    let p1 = s(&post_ok(&t, &tok, json!({ "body": "", "images": [{ "id": d }] })).await["id"]);
    let blk = block(&t, &format!("/p/{p1}")).await;
    assert!(
        blk.contains(r#"<meta property="og:image:alt" content="Post by Sam (@sam)" />"#),
        "{blk}"
    );
    assert!(
        blk.contains(r#"<meta name="description" content="Sam shared an image." />"#),
        "{blk}"
    );
    assert!(blk.contains("<title>Post by Sam (@sam) · Pixelforge Arcade</title>"));

    let mut three = Vec::new();
    for _ in 0..3 {
        three.push(json!({ "id": image_id(&t, &tok).await }));
    }
    let p3 = s(&post_ok(&t, &tok, json!({ "body": "", "images": three })).await["id"]);
    let blk = block(&t, &format!("/p/{p3}")).await;
    assert!(
        blk.contains(r#"<meta name="description" content="Sam shared 3 images." />"#),
        "{blk}"
    );

    // A post without images keeps the F041 rule (the avatar).
    let plain = s(&post_ok(&t, &tok, json!({ "body": "words" })).await["id"]);
    let blk = block(&t, &format!("/p/{plain}")).await;
    assert!(blk.contains(&format!("{ORIGIN}/media/avatars/{uid}.png?v=3")));
    assert!(blk.contains(r#"<meta name="twitter:card" content="summary" />"#));

    // Deleting the post stops the preview at once.
    let r = empty(&t, Method::DELETE, &format!("/api/posts/{p1}"), Some(&tok)).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    let r = t.get(&format!("/p/{p1}"), None).await;
    assert_eq!(r.text(), fixture());
}

// ---------------------------------------------------------------------------
// Query plans with statistics, and cost
// ---------------------------------------------------------------------------

async fn exec_db(db: &sqlx::SqlitePool, sql: &str) {
    let start = Instant::now();
    sqlx::query(sql).execute(db).await.unwrap();
    let took = start.elapsed();
    if took > Duration::from_secs(1) {
        let head: String = sql.chars().take(90).collect();
        eprintln!("slow statement ({took:?}): {head}");
    }
}

#[derive(Clone, Copy)]
struct Scale {
    users: u32,
    posts: u32,
    /// Posts `p0`..: 20 per author (`u000000`, `u000001`, …), each with 1–4 images
    /// (`1 + i % 4`, 2.5 on average). The other posts spread over the remaining users, so an
    /// image author's posts all have images.
    image_posts: u32,
    /// Pending uploads, every other one expired.
    pending: u32,
    /// Reports, every other one on a post.
    reports: u32,
}

/// Users, posts, posted and pending images and reports, then a full `ANALYZE`.
async fn populate(db: &sqlx::SqlitePool, sc: Scale) {
    let Scale {
        users,
        posts,
        image_posts,
        pending,
        reports,
    } = sc;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO users (id, username, username_lower, email, email_lower, password_hash, \
               display_name, bio, avatar_ext, created_at) \
             SELECT printf('u%06d', i), printf('User%d', i), printf('user%d', i), \
                    printf('e%d', i), printf('e%d', i), 'h', printf('Player %d', i), '', \
                    CASE WHEN i % 3 = 0 THEN 'png' END, \
                    '2026-01-01T00:00:00.000Z' FROM n",
            users - 1
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO posts (id, author_id, body, created_at) \
             SELECT 'p' || i, \
                    CASE WHEN i < {image_posts} THEN printf('u%06d', i / 20) \
                      ELSE printf('u%06d', {authors} + i % ({users} - {authors})) END, \
                    CASE WHEN i % 5 = 0 THEN '' ELSE 'hello ' || i END, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-04-01', '+' || i || ' seconds') \
             FROM n",
            posts - 1,
            authors = image_posts / 20
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}), \
               k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 3) \
             INSERT INTO post_images (id, uploader_id, post_id, position, ext, width, height, \
               bytes, alt, created_at) \
             SELECT printf('i%06d_%d', i, j), printf('u%06d', i / 20), 'p' || i, j, \
                    CASE WHEN j = 0 THEN 'png' ELSE 'jpg' END, 1600, 900, 250000, \
                    CASE WHEN j = 0 THEN 'Image ' || i ELSE '' END, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-04-01', '+' || i || ' seconds') \
             FROM n JOIN k WHERE j <= i % 4",
            image_posts - 1
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO post_images (id, uploader_id, ext, width, height, bytes, created_at) \
             SELECT printf('q%06d', i), printf('u%06d', (i * 7) % {users}), 'png', 800, 600, \
                    1000, \
                    CASE WHEN i % 2 = 0 \
                      THEN strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' seconds') \
                      ELSE strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-' || (i % 600) || ' minutes') \
                    END \
             FROM n",
            pending - 1
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO reports (id, target_type, target_id, target_game_id, target_preview, \
               reason, details, reporter_id, status, created_at, target_post_id) \
             SELECT 'r' || i, CASE WHEN i % 2 = 0 THEN 'post' ELSE 'user' END, \
                    CASE WHEN i % 2 = 0 THEN 'p' || ((i * 7919) % ({image_posts} * 2)) \
                      ELSE printf('u%06d', i % {users}) END, \
                    NULL, 'preview', 'spam', '', printf('u%06d', (i * 11) % {users}), \
                    CASE WHEN i % 3 = 0 THEN 'resolved' ELSE 'open' END, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-05-01', '+' || i || ' seconds'), \
                    CASE WHEN i % 2 = 0 THEN 'p' || ((i * 7919) % ({image_posts} * 2)) END \
             FROM n",
            reports - 1
        ),
    )
    .await;
    analyze_full(db).await;
}

fn no_image_scan(plan: &[String], label: &str) {
    assert!(
        !has(plan, |d| d.starts_with("SCAN post_images")
            || d == "SCAN pi"
            || d.starts_with("SCAN pi ")),
        "{label}: {plan:?}"
    );
}

fn temp_free(plan: &[String], label: &str) {
    assert!(
        !has(plan, |d| d.contains("TEMP B-TREE")),
        "{label}: {plan:?}"
    );
}

fn exact(plan: &[String], want: &str, label: &str) {
    assert!(has(plan, |d| d == want), "{label}: want {want}: {plan:?}");
}

fn cutoff_now() -> String {
    (Utc::now() - chrono::Duration::hours(24)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// With `ANALYZE` (STAT4 when compiled in) statistics present, every F038 statement reaches
/// `post_images` through its named index and never scans it, on a connection opened after
/// `ANALYZE` and on one opened (and used) before.
#[tokio::test]
async fn f038_query_plans_with_statistics() {
    use webgame_server::previews::POST_IMAGES_PREVIEW_SQL;
    use webgame_server::routes::post_images::*;
    use webgame_server::routes::posts::{
        ATTACH_IMAGE_SQL, POST_IMAGE_IDS_SQL, POST_IMAGES_FOR_SQL, user_posts_page_sql,
    };
    use webgame_server::routes::reports::{admin_reports_page_sql, report_by_id_sql};

    let t = setup().await;
    let db = &t.state.db;
    let mut stale = stats_conn(&t).await;
    let _: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM post_images")
        .fetch_one(&mut stale)
        .await
        .unwrap();
    populate(
        db,
        Scale {
            users: 5000,
            posts: 30000,
            image_posts: 8000,
            pending: 2000,
            reports: 2000,
        },
    )
    .await;
    let posted = count(
        &t,
        "SELECT COUNT(*) FROM post_images WHERE post_id IS NOT NULL",
    )
    .await;
    assert_eq!(posted, 20000);
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM post_images WHERE post_id IS NULL").await,
        2000
    );
    let mut fresh = stats_conn(&t).await;
    let stat1: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_stat1")
        .fetch_one(&mut fresh)
        .await
        .unwrap();
    assert!(stat1 > 0, "statistics present");

    let cutoff = cutoff_now();
    let page_ids =
        serde_json::to_string(&(0..20).map(|i| format!("p{}", i * 3)).collect::<Vec<_>>()).unwrap();
    // Not a covering index: `post_id IS NULL` is the index's own WHERE, but `post_id` isn't one
    // of its columns, so SQLite reads each counted row (at most the 8 unexpired ones, as the
    // range starts at the cutoff). Both forms are an index range, never a scan.
    let pending_search = |d: &str| {
        d == "SEARCH post_images USING INDEX idx_post_images_pending (uploader_id=? AND created_at>?)"
            || d == "SEARCH post_images USING COVERING INDEX idx_post_images_pending (uploader_id=? AND created_at>?)"
    };
    let by_id = "SEARCH post_images USING INDEX sqlite_autoindex_post_images_1 (id=?)";

    for (when, conn) in [("after", &mut fresh), ("before", &mut stale)] {
        for uploader in ["u000007", "u000000", "nobody"] {
            // Review 16 M1: the eviction pick walks the same range backwards, with no sort.
            let label = format!("pending evict {uploader}, opened {when}");
            let plan = plan_of(
                conn,
                PENDING_EVICT_SQL,
                &[B::S(uploader), B::S(&cutoff), B::I(PENDING_MAX - 1)],
            )
            .await;
            assert!(has(&plan, pending_search), "{label}: {plan:?}");
            no_image_scan(&plan, &label);
            temp_free(&plan, &label);
        }
        for limit in [20, -1] {
            let label = format!("expired {limit}, opened {when}");
            let plan = plan_of(conn, EXPIRED_PENDING_SQL, &[B::S(&cutoff), B::I(limit)]).await;
            assert!(
                has(&plan, |d| d
                    == "SEARCH post_images USING INDEX idx_post_images_expiry (created_at<?)"
                    || d == "SEARCH post_images USING COVERING INDEX idx_post_images_expiry (created_at<?)"),
                "{label}: {plan:?}"
            );
            no_image_scan(&plan, &label);
            temp_free(&plan, &label);
        }
        for id in ["q000001", "i000004_0", "nothing"] {
            let label = format!("attach {id}, opened {when}");
            let plan = plan_of(
                conn,
                ATTACH_IMAGE_SQL,
                &[
                    B::S("p1"),
                    B::I(0),
                    B::S(""),
                    B::S(id),
                    B::S("u000007"),
                    B::S(&cutoff),
                ],
            )
            .await;
            exact(&plan, by_id, &label);
            no_image_scan(&plan, &label);

            let label = format!("delete pending {id}, opened {when}");
            let plan = plan_of(conn, DELETE_PENDING_SQL, &[B::S(id), B::S("u000007")]).await;
            exact(&plan, by_id, &label);
            no_image_scan(&plan, &label);

            let label = format!("sweep delete {id}, opened {when}");
            let plan = plan_of(conn, SWEEP_DELETE_SQL, &[B::S(id)]).await;
            exact(&plan, by_id, &label);
            no_image_scan(&plan, &label);
        }
        let label = format!("images for a page, opened {when}");
        let plan = plan_of(conn, POST_IMAGES_FOR_SQL, &[B::S(&page_ids)]).await;
        assert!(
            has(&plan, |d| d.starts_with("SEARCH pi USING ")
                && d.contains("INDEX idx_post_images_post_pos (post_id=?)")),
            "{label}: {plan:?}"
        );
        no_image_scan(&plan, &label);
        for pid in ["p0", "p3", "p29999", "nothing"] {
            let label = format!("image ids {pid}, opened {when}");
            let plan = plan_of(conn, POST_IMAGE_IDS_SQL, &[B::S(pid)]).await;
            assert!(
                has(&plan, |d| d.starts_with("SEARCH post_images USING ")
                    && d.contains("INDEX idx_post_images_post_pos (post_id=?)")),
                "{label}: {plan:?}"
            );
            no_image_scan(&plan, &label);

            let label = format!("preview images {pid}, opened {when}");
            let plan = plan_of(conn, POST_IMAGES_PREVIEW_SQL, &[B::S(pid)]).await;
            assert!(
                has(&plan, |d| d.starts_with("SEARCH pi USING ")
                    && d.contains("INDEX idx_post_images_post_pos (post_id=?)")),
                "{label}: {plan:?}"
            );
            no_image_scan(&plan, &label);
            temp_free(&plan, &label);
        }
        let report_join =
            "SEARCH pi USING INDEX idx_post_images_post_pos (post_id=? AND position=?) LEFT-JOIN";
        // F053: the reported post's and reply's `edited_at`, by primary key.
        let report_tp = "SEARCH tp USING INDEX sqlite_autoindex_posts_1 (id=?) LEFT-JOIN";
        let report_tr = "SEARCH tr USING INDEX sqlite_autoindex_post_replies_1 (id=?) LEFT-JOIN";
        // F057: the reported comment's `edited_at`, by primary key.
        let report_tc = "SEARCH tc USING INDEX sqlite_autoindex_comments_1 (id=?) LEFT-JOIN";
        for rid in ["r0", "r1", "nothing"] {
            let label = format!("report {rid}, opened {when}");
            let plan = plan_of(conn, &report_by_id_sql(), &[B::S(rid)]).await;
            exact(&plan, report_join, &label);
            exact(&plan, report_tp, &label);
            exact(&plan, report_tr, &label);
            exact(&plan, report_tc, &label);
            no_image_scan(&plan, &label);
        }
        for status in [B::Null, B::S("open")] {
            let label = format!("admin reports {status:?}, opened {when}");
            let by_status = matches!(status, B::S(_));
            let plan = plan_of(
                conn,
                &admin_reports_page_sql(by_status),
                &[status, B::I(50), B::I(0)],
            )
            .await;
            // Migration 0039: the page is read in order from an index, with no sort; only the
            // picked rows are sorted again outside (`SCAN page` onwards).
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
            exact(&plan, report_join, &label);
            exact(&plan, report_tp, &label);
            exact(&plan, report_tr, &label);
            exact(&plan, report_tc, &label);
            no_image_scan(&plan, &label);
        }
        // Regression: the profile page keeps its plan.
        for author in ["u000007", "u004999"] {
            let label = format!("user posts {author}, opened {when}");
            let plan = plan_of(
                conn,
                &user_posts_page_sql(),
                &[B::S(author), B::I(20), B::I(0)],
            )
            .await;
            assert!(
                has(&plan, |d| d.contains("idx_posts_author_created")),
                "{label}: {plan:?}"
            );
            temp_free(&plan, &label);
        }
    }

    // The statements agree with a plain reading of the rules.
    let mut conn = stats_conn(&t).await;
    for keep in [0, PENDING_MAX - 1] {
        let got: Vec<String> = sqlx::query_scalar(PENDING_EVICT_SQL)
            .bind("u000007")
            .bind(&cutoff)
            .bind(keep)
            .fetch_all(&mut conn)
            .await
            .unwrap();
        let want: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM post_images WHERE uploader_id = ? AND post_id IS NULL \
             AND created_at > ? ORDER BY created_at DESC, rowid DESC",
        )
        .bind("u000007")
        .bind(&cutoff)
        .fetch_all(&mut conn)
        .await
        .unwrap();
        let want: Vec<String> = want.into_iter().skip(keep as usize).collect();
        assert_eq!(got, want, "keep {keep}");
    }
    let expired: Vec<String> = sqlx::query_scalar(EXPIRED_PENDING_SQL)
        .bind(&cutoff)
        .bind(-1)
        .fetch_all(&mut conn)
        .await
        .unwrap();
    assert_eq!(expired.len(), 1000);
    assert_eq!(expired[0], "q000000");
    let rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT pi.post_id, pi.position FROM json_each(?1) j \
         CROSS JOIN post_images pi INDEXED BY idx_post_images_post_pos ON pi.post_id = j.value",
    )
    .bind(&page_ids)
    .fetch_all(&mut conn)
    .await
    .unwrap();
    let want: i64 = (0..20).map(|i| 1 + (i * 3) % 4).sum();
    assert_eq!(rows.len() as i64, want);
}

/// Mean end-to-end time of `runs` GETs of `uri`; `cold` clears the preview cache before each.
async fn time_get(
    router: &axum::Router,
    state: &webgame_server::AppState,
    uri: &str,
    tok: Option<&str>,
    runs: u32,
    cold: bool,
) -> (Duration, String) {
    use http_body_util::BodyExt;
    use tower::ServiceExt;
    let mut total = Duration::ZERO;
    let mut last = String::new();
    for _ in 0..runs {
        if cold {
            state.previews.clear();
        }
        let mut req = axum::http::Request::builder().uri(uri);
        if let Some(t) = tok {
            req = req.header("authorization", format!("Bearer {t}"));
        }
        let start = Instant::now();
        let res = router
            .clone()
            .oneshot(req.body(axum::body::Body::empty()).unwrap())
            .await
            .unwrap();
        let status = res.status();
        let body = res.into_body().collect().await.unwrap().to_bytes();
        total += start.elapsed();
        last = String::from_utf8(body.to_vec()).unwrap();
        assert_eq!(status, StatusCode::OK, "{uri}: {last}");
    }
    (total / runs, last)
}

/// F038 cost at the F036 scale (20,000 users, 300,000 posts) plus 60,000 posted images on
/// 24,000 posts and 5,000 pending images, with statistics present. Each end-to-end `GET` must
/// average under 1 s. Run on demand:
/// `cargo test --release --test f038 -- --ignored --nocapture f038_cost`.
#[tokio::test]
#[ignore]
async fn f038_cost() {
    use webgame_server::routes::posts::POST_IMAGES_FOR_SQL;
    let budget = Duration::from_secs(1);
    let web_dir = test_dir();
    std::fs::write(web_dir.path().join("index.html"), fixture()).unwrap();
    let dist = web_dir.path().to_path_buf();
    let t = setup_with(move |c| {
        c.web_dist = Some(dist);
        c.public_origin = Some(ORIGIN.into());
        c.admin_usernames = vec!["boss".into()];
    })
    .await;
    let (viewer, viewer_id) = t.register("viewer").await;
    let (boss, _) = t.register("boss").await;
    let start = Instant::now();
    let db = &t.state.db;
    populate(
        db,
        Scale {
            users: 20000,
            posts: 300000,
            image_posts: 24000,
            pending: 5000,
            reports: 2000,
        },
    )
    .await;
    // The viewer follows the first 100 image authors; every post has its `postCreated` event.
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 99) \
             INSERT INTO follows (follower_id, followee_id, created_at) \
             SELECT '{viewer_id}', printf('u%06d', i), '2026-01-01T00:00:00.000Z' FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        "INSERT INTO activity_events (actor_id, kind, post_id, day, created_at) \
         SELECT author_id, 'postCreated', id, substr(created_at, 1, 10), created_at FROM posts",
    )
    .await;
    analyze_full(db).await;
    println!("populate + ANALYZE: {:?}", start.elapsed());
    println!(
        "posts: {}, posted images: {} on {} posts, pending: {}, reports: {}",
        count(&t, "SELECT COUNT(*) FROM posts").await,
        count(
            &t,
            "SELECT COUNT(*) FROM post_images WHERE post_id IS NOT NULL"
        )
        .await,
        count(
            &t,
            "SELECT COUNT(DISTINCT post_id) FROM post_images WHERE post_id IS NOT NULL"
        )
        .await,
        count(&t, "SELECT COUNT(*) FROM post_images WHERE post_id IS NULL").await,
        count(&t, "SELECT COUNT(*) FROM reports").await,
    );

    let mut config = (*t.state.config).clone();
    config.creators_ttl = Duration::from_secs(300);
    let state = webgame_server::AppState::new(config).await.unwrap();
    let router = webgame_server::app(state.clone());

    let runs = 20;
    let (profile, body) = time_get(
        &router,
        &state,
        "/api/users/user7/posts?perPage=20",
        None,
        runs,
        false,
    )
    .await;
    let v: Value = serde_json::from_str(&body).unwrap();
    let items = v["items"].as_array().unwrap();
    assert_eq!(items.len(), 20);
    assert!(
        items
            .iter()
            .all(|p| !p["images"].as_array().unwrap().is_empty())
    );
    let page_ids: Vec<String> = items.iter().map(|p| s(&p["id"])).collect();
    println!("GET profile posts (20 image posts): {profile:?}");

    // The images statement alone on the same page (what `images` adds to it).
    let mut conn = stats_conn(&t).await;
    let (images_q, n) = time_sql(
        &mut conn,
        POST_IMAGES_FOR_SQL,
        &[B::S(&serde_json::to_string(&page_ids).unwrap())],
        runs,
    )
    .await;
    println!(
        "  images query for that page: {images_q:?} ({n} rows); page without it ≈ {:?}",
        profile.saturating_sub(images_q)
    );

    let (feed, body) = time_get(
        &router,
        &state,
        "/api/feed?limit=50&kinds=postCreated",
        Some(&viewer),
        runs,
        false,
    )
    .await;
    let v: Value = serde_json::from_str(&body).unwrap();
    let items = v["items"].as_array().unwrap();
    assert_eq!(items.len(), 50);
    assert!(items.iter().all(|i| i["kind"] == "postCreated"));
    let with_images = items
        .iter()
        .filter(|i| !i["post"]["images"].as_array().unwrap().is_empty())
        .count();
    println!("GET feed (50 postCreated, {with_images} with images): {feed:?}");

    let (permalink, body) = time_get(&router, &state, "/api/posts/p143", None, runs, false).await;
    let v: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["images"].as_array().unwrap().len(), 4);
    println!("GET /api/posts/p143 (4 images): {permalink:?}");

    let (preview, body) = time_get(&router, &state, "/p/p143", None, runs, true).await;
    assert!(
        body.contains(&format!("{ORIGIN}/media/post-images/i000143_0.png")),
        "{body}"
    );
    println!("GET /p/p143 (cold preview): {preview:?}");

    let (reports, body) = time_get(
        &router,
        &state,
        "/api/admin/reports?perPage=50",
        Some(&boss),
        runs,
        false,
    )
    .await;
    let v: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["items"].as_array().unwrap().len(), 50);
    let with_image = v["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| !r["targetImageUrl"].is_null())
        .count();
    assert!(with_image > 0);
    println!("GET admin reports (50 rows, {with_image} with a post image): {reports:?}");

    for (label, d) in [
        ("profile", profile),
        ("feed", feed),
        ("permalink", permalink),
        ("preview", preview),
        ("reports", reports),
    ] {
        assert!(d < budget, "{label}: {d:?}");
    }
}
