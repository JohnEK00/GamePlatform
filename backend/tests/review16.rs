//! REVIEW-2026-12-14-16 backend findings:
//! - L1: `remove_post` takes the write lock up front (`BEGIN IMMEDIATE`). With a deferred
//!   `BEGIN` its first statement (the image-id read) started a snapshot, and a write committed
//!   by another connection before its `UPDATE` failed it at once with `SQLITE_BUSY_SNAPSHOT`,
//!   a 500 that the busy timeout never retried.
//! - M1 (server side): the post-image upload evicts under `BEGIN IMMEDIATE` too, so the same
//!   race can't fail it.

mod common;

use std::io::Cursor;
use std::time::Duration;

use axum::http::{Method, StatusCode};
use common::*;
use image::{DynamicImage, ImageFormat, Rgb, RgbImage};
use serde_json::{Value, json};

fn png(w: u32, h: u32) -> Vec<u8> {
    let mut out = Vec::new();
    DynamicImage::ImageRgb8(RgbImage::from_fn(w, h, |x, y| Rgb([x as u8, y as u8, 40])))
        .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
        .unwrap();
    out
}

fn id_of(v: &Value) -> String {
    v["id"].as_str().unwrap().to_string()
}

async fn upload(t: &TestApp, tok: &str) -> Resp {
    t.multipart(
        Method::POST,
        "/api/post-images",
        Some(tok),
        &[Part::File("image", "photo.png", "image/png", &png(80, 64))],
    )
    .await
}

async fn image_id(t: &TestApp, tok: &str) -> String {
    let r = upload(t, tok).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    id_of(&r.json())
}

async fn post(t: &TestApp, tok: &str, body: Value) -> Resp {
    t.json(Method::POST, "/api/posts", Some(tok), body).await
}

async fn post_ok(t: &TestApp, tok: &str, body: Value) -> String {
    let r = post(t, tok, body).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    id_of(&r.json())
}

async fn delete(t: &TestApp, uri: &str, tok: &str) -> Resp {
    t.send(Method::DELETE, uri, Some(tok), None, vec![], &[])
        .await
}

fn image_files(t: &TestApp, id: &str) -> usize {
    let dir = t.state.storage.post_images_dir();
    [
        format!("{id}.png"),
        format!("{id}.jpg"),
        format!("{id}_t.jpg"),
    ]
    .iter()
    .filter(|n| dir.join(n).exists())
    .count()
}

async fn exists(t: &TestApp, sql: &str, id: &str) -> bool {
    sqlx::query_scalar::<_, i64>(sql)
        .bind(id)
        .fetch_optional(&t.state.db)
        .await
        .unwrap()
        .is_some()
}

/// How long the racing writer holds its uncommitted write: long enough for the request to
/// reach its transaction (and, before the fix, take its read snapshot and block on the write).
const HOLD: Duration = Duration::from_millis(400);

/// L1, deterministic: another connection holds an uncommitted write while `DELETE
/// /api/posts/{id}` runs, then commits. The delete waits for the lock and succeeds (204), and
/// the post, its image row and its files are gone.
#[tokio::test]
async fn l1_post_delete_survives_a_concurrent_write() {
    let t = setup().await;
    let (tok, _) = t.register("sam").await;
    let img = image_id(&t, &tok).await;
    let doomed = post_ok(
        &t,
        &tok,
        json!({ "body": "bye", "images": [{ "id": img, "alt": "a" }] }),
    )
    .await;
    let other = post_ok(&t, &tok, json!({ "body": "stays" })).await;
    assert_eq!(image_files(&t, &img), 2);

    let mut writer = t.state.db.begin_with("BEGIN IMMEDIATE").await.unwrap();
    sqlx::query("UPDATE posts SET body = 'edited elsewhere' WHERE id = ?")
        .bind(&other)
        .execute(&mut *writer)
        .await
        .unwrap();
    let uri = format!("/api/posts/{doomed}");
    let (r, ()) = tokio::join!(delete(&t, &uri, &tok), async move {
        tokio::time::sleep(HOLD).await;
        writer.commit().await.unwrap();
    });
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.text());

    assert!(!exists(&t, "SELECT 1 FROM posts WHERE id = ?", &doomed).await);
    assert!(!exists(&t, "SELECT 1 FROM post_images WHERE id = ?", &img).await);
    assert_eq!(image_files(&t, &img), 0);
    let body: String = sqlx::query_scalar("SELECT body FROM posts WHERE id = ?")
        .bind(&other)
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert_eq!(body, "edited elsewhere");
}

/// L1, the moderation path: resolving a post report with `delete` goes through the same
/// `remove_post` and also survives a concurrent write.
#[tokio::test]
async fn l1_report_delete_survives_a_concurrent_write() {
    let t = setup_with(|c| c.admin_usernames = vec!["boss".into()]).await;
    let (tok, _) = t.register("sam").await;
    let (leo, _) = t.register("leo").await;
    let (boss, _) = t.register("boss").await;
    let doomed = post_ok(&t, &tok, json!({ "body": "rude" })).await;
    let other = post_ok(&t, &tok, json!({ "body": "fine" })).await;
    let r = t
        .json(
            Method::POST,
            "/api/reports",
            Some(&leo),
            json!({ "targetType": "post", "targetId": doomed, "reason": "spam" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    let report = id_of(&r.json());

    let mut writer = t.state.db.begin_with("BEGIN IMMEDIATE").await.unwrap();
    sqlx::query("UPDATE posts SET body = 'edited elsewhere' WHERE id = ?")
        .bind(&other)
        .execute(&mut *writer)
        .await
        .unwrap();
    let uri = format!("/api/admin/reports/{report}/resolve");
    let (r, ()) = tokio::join!(
        t.json(
            Method::POST,
            &uri,
            Some(&boss),
            json!({ "action": "delete" })
        ),
        async move {
            tokio::time::sleep(HOLD).await;
            writer.commit().await.unwrap();
        }
    );
    assert!(r.status.is_success(), "{}: {}", r.status, r.text());
    assert!(!exists(&t, "SELECT 1 FROM posts WHERE id = ?", &doomed).await);
}

/// L1, stress: post deletes interleaved with other writes (new posts, hearts, uploads) by other
/// users. Nothing is a 5xx, and every delete is a 204.
#[tokio::test]
async fn l1_post_deletes_racing_writes_never_500() {
    let t = setup().await;
    let (sam, _) = t.register("sam").await;
    let (leo, _) = t.register("leo").await;
    let (ava, _) = t.register("ava").await;
    let target = post_ok(&t, &ava, json!({ "body": "heart me" })).await;
    for round in 0..8 {
        let img = image_id(&t, &sam).await;
        let doomed = post_ok(
            &t,
            &sam,
            json!({ "body": format!("round {round}"), "images": [{ "id": img }] }),
        )
        .await;
        let uri = format!("/api/posts/{doomed}");
        let heart = format!("/api/posts/{target}/heart");
        let (d, p, h, u) = tokio::join!(
            delete(&t, &uri, &sam),
            post(&t, &leo, json!({ "body": format!("leo {round}") })),
            async {
                let method = if round % 2 == 0 {
                    Method::PUT
                } else {
                    Method::DELETE
                };
                t.send(method, &heart, Some(&leo), None, vec![], &[]).await
            },
            upload(&t, &ava),
        );
        for (label, r) in [("post", &p), ("heart", &h), ("upload", &u)] {
            assert!(
                !r.status.is_server_error(),
                "round {round} {label}: {} {}",
                r.status,
                r.text()
            );
        }
        assert_eq!(
            d.status,
            StatusCode::NO_CONTENT,
            "round {round}: {}",
            d.text()
        );
        assert_eq!(image_files(&t, &img), 0, "round {round}");
    }
}

/// M1: the evicting upload, like `remove_post`, waits out a concurrent write instead of failing.
#[tokio::test]
async fn m1_evicting_upload_survives_a_concurrent_write() {
    let t = setup().await;
    let (tok, uid) = t.register("sam").await;
    let other = post_ok(&t, &tok, json!({ "body": "stays" })).await;
    let mut ids = Vec::new();
    for _ in 0..8 {
        ids.push(image_id(&t, &tok).await);
    }
    // Clearly the oldest, but unexpired (older than 24 h it would be swept, not evicted).
    let oldest = (chrono::Utc::now() - chrono::Duration::hours(1))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    sqlx::query("UPDATE post_images SET created_at = ? WHERE id = ?")
        .bind(oldest)
        .bind(&ids[0])
        .execute(&t.state.db)
        .await
        .unwrap();

    let mut writer = t.state.db.begin_with("BEGIN IMMEDIATE").await.unwrap();
    sqlx::query("UPDATE posts SET body = 'edited elsewhere' WHERE id = ?")
        .bind(&other)
        .execute(&mut *writer)
        .await
        .unwrap();
    let (r, ()) = tokio::join!(upload(&t, &tok), async move {
        tokio::time::sleep(HOLD).await;
        writer.commit().await.unwrap();
    });
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    assert!(!exists(&t, "SELECT 1 FROM post_images WHERE id = ?", &ids[0]).await);
    assert_eq!(image_files(&t, &ids[0]), 0);
    let pending: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM post_images WHERE uploader_id = ? AND post_id IS NULL",
    )
    .bind(&uid)
    .fetch_one(&t.state.db)
    .await
    .unwrap();
    assert_eq!(pending, 8);
}
