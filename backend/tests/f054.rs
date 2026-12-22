//! F054: #tags in posts (docs/API.md § F054 additions, docs/ARCHITECTURE.md § F054 additions,
//! spec `docs/features/F054-hashtags-in-posts.md` § 0 and § 6).

mod common;
/// `f054_cost` (`#[ignore]`).
#[path = "f054/cost.rs"]
mod cost;
/// The `f040_cost` scale and timing helpers (its own `f040_cost` test is compiled in too, as
/// `f040_cost::f040_cost`; `--ignored f054_cost` doesn't select it).
#[path = "f040/cost.rs"]
mod f040_cost;
/// The `f053_cost` scale additions (its `f053_cost` test is compiled in too).
#[path = "f053/cost.rs"]
mod f053_cost;

use std::io::Cursor;
use std::time::Duration;

use axum::http::{Method, StatusCode};
use common::*;
use image::{DynamicImage, ImageFormat, Rgb, RgbImage};
use serde_json::{Value, json};
use webgame_server::cursor;
use webgame_server::hashtags;

const BAD_CURSOR: &str = "cursor is invalid";
const BAD_LIMIT: &str = "limit must be an integer";
const BAD_Q: &str = "q must be 1-24 letters, digits, hyphens or underscores";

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

async fn ok_empty(t: &TestApp, method: Method, uri: &str, tok: &str) {
    let r = empty(t, method, uri, Some(tok)).await;
    assert!(r.status.is_success(), "{uri}: {} {}", r.status, r.text());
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

/// A text post; returns the `Post`.
async fn post(t: &TestApp, tok: &str, body: &str) -> Value {
    created(t, tok, "/api/posts", json!({ "body": body })).await
}

async fn post_id(t: &TestApp, tok: &str, body: &str) -> String {
    s(&post(t, tok, body).await["id"])
}

async fn edit(t: &TestApp, tok: &str, pid: &str, body: Value) -> Value {
    let r = t
        .json(Method::PATCH, &format!("/api/posts/{pid}"), Some(tok), body)
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    r.json()
}

/// The stored `(tag, created_at)` rows of a post, by tag.
async fn rows_of(t: &TestApp, pid: &str) -> Vec<(String, String)> {
    sqlx::query_as("SELECT tag, created_at FROM post_tags WHERE post_id = ? ORDER BY tag")
        .bind(pid)
        .fetch_all(&t.state.db)
        .await
        .unwrap()
}

async fn tags_of(t: &TestApp, pid: &str) -> Vec<String> {
    rows_of(t, pid)
        .await
        .into_iter()
        .map(|(tag, _)| tag)
        .collect()
}

async fn all_rows(t: &TestApp) -> i64 {
    count(t, "SELECT COUNT(*) FROM post_tags", &[]).await
}

/// `GET /api/tags/{path}/posts{query}`.
async fn tag_page(t: &TestApp, path: &str, query: &str, tok: Option<&str>) -> Value {
    get_ok(t, &format!("/api/tags/{path}/posts{query}"), tok).await
}

fn ids(page: &Value) -> Vec<String> {
    page["items"]
        .as_array()
        .unwrap_or_else(|| panic!("no items: {page}"))
        .iter()
        .map(|p| s(&p["id"]))
        .collect()
}

/// Sets a post's `created_at`, and its stored tags' copy, to `at`.
async fn set_created(t: &TestApp, pid: &str, at: &str) {
    exec(
        t,
        "UPDATE posts SET created_at = ? WHERE id = ?",
        &[at, pid],
    )
    .await;
    exec(
        t,
        "UPDATE post_tags SET created_at = ? WHERE post_id = ?",
        &[at, pid],
    )
    .await;
}

/// A fixed base three hours ago (inside the 24-hour edit window), on a whole minute.
fn base() -> chrono::DateTime<chrono::Utc> {
    static BASE: std::sync::OnceLock<chrono::DateTime<chrono::Utc>> = std::sync::OnceLock::new();
    *BASE.get_or_init(|| {
        let now = chrono::Utc::now() - chrono::Duration::hours(3);
        now - chrono::Duration::seconds(i64::from(chrono::Timelike::second(&now)))
            - chrono::Duration::nanoseconds(i64::from(chrono::Timelike::nanosecond(&now)))
    })
}

/// `base() + secs` as a stored stamp.
fn at_secs(secs: i64) -> String {
    (base() + chrono::Duration::seconds(secs)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn at(minute: i64) -> String {
    at_secs(minute * 60)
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

/// A game row with tags, inserted directly (`published` as given).
async fn game_with_tags(t: &TestApp, id: &str, owner: &str, published: bool, tags: &[&str]) {
    exec(
        t,
        "INSERT INTO games (id, owner_id, title, description, entry, width, height, created_at, \
           updated_at, first_published_at, published, actions_json, controls_hint) \
         VALUES (?1, ?2, ?1, '', 'main.js', 800, 600, '2026-01-01T00:00:00.000Z', \
           '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', ?3, '[]', '')",
        &[id, owner, if published { "1" } else { "0" }],
    )
    .await;
    for (k, tag) in tags.iter().enumerate() {
        exec(
            t,
            "INSERT INTO game_tags (game_id, tag, position) VALUES (?, ?, ?)",
            &[id, tag, &k.to_string()],
        )
        .await;
    }
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

#[tokio::test]
async fn create_stores_the_first_five_distinct_tags_of_posts_only() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let p = post(&t, &mia, "#puzzle #Pixel-Art #puzzle").await;
    let pid = s(&p["id"]);
    let created_at = s(&p["createdAt"]);
    assert_eq!(
        rows_of(&t, &pid).await,
        [
            ("pixel-art".to_string(), created_at.clone()),
            ("puzzle".to_string(), created_at)
        ]
    );
    // The response is unchanged: no new field.
    assert!(
        p.get("tags").is_none() && p.get("hashtags").is_none(),
        "{p}"
    );

    let seven = post_id(&t, &mia, "#aa #bb #cc #dd #ee #ff #gg #aa").await;
    assert_eq!(tags_of(&t, &seven).await, ["aa", "bb", "cc", "dd", "ee"]);

    let none = post_id(&t, &mia, "no tags, C# and #1 and https://x.io/#frag").await;
    assert!(tags_of(&t, &none).await.is_empty());

    // A reply's tags are never stored (and replies have no rows of their own).
    let before = all_rows(&t).await;
    let r = created(
        &t,
        &mia,
        &format!("/api/posts/{none}/replies"),
        json!({ "body": "#puzzle #arcade in a reply" }),
    )
    .await;
    assert_eq!(all_rows(&t).await, before);
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM post_tags WHERE post_id = ?",
            &[&s(&r["id"])]
        )
        .await,
        0
    );
    // Editing the reply stores nothing either.
    let r2 = t
        .json(
            Method::PATCH,
            &format!("/api/post-replies/{}", s(&r["id"])),
            Some(&mia),
            json!({ "body": "#rpg now" }),
        )
        .await;
    assert_eq!(r2.status, StatusCode::OK, "{}", r2.text());
    assert_eq!(all_rows(&t).await, before);
    assert_eq!(
        ids(&tag_page(&t, "rpg", "", None).await),
        Vec::<String>::new()
    );
}

#[tokio::test]
async fn body_edits_replace_the_tags_and_keep_the_place() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let edited = post_id(&t, &mia, "#puzzle #rpg").await;
    let newer = post_id(&t, &mia, "#arcade news").await;
    set_created(&t, &edited, &at(1)).await;
    set_created(&t, &newer, &at(2)).await;
    assert_eq!(
        ids(&tag_page(&t, "puzzle", "", None).await),
        vec![edited.clone()]
    );

    let v = edit(
        &t,
        &mia,
        &edited,
        json!({ "body": "#rpg #arcade", "baseEditedAt": null }),
    )
    .await;
    assert!(v["editedAt"].is_string());
    assert_eq!(
        rows_of(&t, &edited).await,
        [("arcade".to_string(), at(1)), ("rpg".to_string(), at(1))]
    );
    // It leaves the puzzle list at once, and joins arcade in its createdAt place, not on top.
    assert!(ids(&tag_page(&t, "puzzle", "", None).await).is_empty());
    assert_eq!(
        ids(&tag_page(&t, "arcade", "", None).await),
        [newer.clone(), edited.clone()]
    );
    // An edit to a later body keeps the place too.
    let v = edit(
        &t,
        &mia,
        &edited,
        json!({ "body": "#arcade only, edited again", "baseEditedAt": v["editedAt"] }),
    )
    .await;
    assert_eq!(tags_of(&t, &edited).await, ["arcade"]);
    assert_eq!(
        ids(&tag_page(&t, "arcade", "", None).await),
        [newer, edited.clone()]
    );

    // A no-op save doesn't touch the rows (a sentinel row survives it).
    exec(
        &t,
        "INSERT INTO post_tags (post_id, tag, created_at) VALUES (?, 'sentinel', ?)",
        &[&edited, &at(1)],
    )
    .await;
    let base = v["editedAt"].clone();
    let same = edit(
        &t,
        &mia,
        &edited,
        json!({ "body": "#arcade only, edited again", "baseEditedAt": base }),
    )
    .await;
    assert_eq!(same["editedAt"], base);
    assert_eq!(tags_of(&t, &edited).await, ["arcade", "sentinel"]);

    // An alt-only edit doesn't either.
    let img = image_id(&t, &mia).await;
    let with_image = s(&created(
        &t,
        &mia,
        "/api/posts",
        json!({ "body": "#screens here", "images": [{ "id": img }] }),
    )
    .await["id"]);
    exec(
        &t,
        "INSERT INTO post_tags (post_id, tag, created_at) VALUES (?, 'sentinel', ?)",
        &[&with_image, &at(1)],
    )
    .await;
    let v = edit(
        &t,
        &mia,
        &with_image,
        json!({ "body": "#screens here", "images": [{ "id": img, "alt": "A level" }], "baseEditedAt": null }),
    )
    .await;
    assert_eq!(v["images"][0]["alt"], "A level");
    assert_eq!(tags_of(&t, &with_image).await, ["screens", "sentinel"]);
    // A body edit clears everything, sentinel included, and stores the new candidates.
    edit(
        &t,
        &mia,
        &with_image,
        json!({ "body": "#Screens #more", "baseEditedAt": v["editedAt"] }),
    )
    .await;
    assert_eq!(tags_of(&t, &with_image).await, ["more", "screens"]);
    // Removing every tag clears the rows.
    let base =
        get_ok(&t, &format!("/api/posts/{with_image}"), Some(&mia)).await["editedAt"].clone();
    edit(
        &t,
        &mia,
        &with_image,
        json!({ "body": "no tags now", "baseEditedAt": base }),
    )
    .await;
    assert!(tags_of(&t, &with_image).await.is_empty());
}

#[tokio::test]
async fn deletes_remove_the_rows() {
    let t = setup_with(|c| c.admin_usernames = vec!["boss".into()]).await;
    let (mia, _) = t.register("mia").await;
    let (kai, kai_id) = t.register("kai").await;
    let (boss, _) = t.register("boss").await;
    let (sam, _) = t.register("sam").await;
    let by_author = post_id(&t, &mia, "#puzzle mine").await;
    let by_admin = post_id(&t, &mia, "#puzzle admin deletes").await;
    let reported = post_id(&t, &mia, "#puzzle reported").await;
    let by_kai = post_id(&t, &kai, "#puzzle #arcade kai").await;
    let kept = post_id(&t, &sam, "#puzzle stays").await;
    assert_eq!(all_rows(&t).await, 6);

    ok_empty(&t, Method::DELETE, &format!("/api/posts/{by_author}"), &mia).await;
    assert!(tags_of(&t, &by_author).await.is_empty());
    ok_empty(&t, Method::DELETE, &format!("/api/posts/{by_admin}"), &boss).await;
    assert!(tags_of(&t, &by_admin).await.is_empty());

    let rep = created(
        &t,
        &sam,
        "/api/reports",
        json!({ "targetType": "post", "targetId": reported, "reason": "spam" }),
    )
    .await;
    let r = t
        .json(
            Method::POST,
            &format!("/api/admin/reports/{}/resolve", s(&rep["id"])),
            Some(&boss),
            json!({ "action": "delete" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert!(tags_of(&t, &reported).await.is_empty());

    // Account deletion (the user row's cascade).
    exec(&t, "DELETE FROM users WHERE id = ?", &[&kai_id]).await;
    assert!(tags_of(&t, &by_kai).await.is_empty());
    let _ = kai;

    assert_eq!(all_rows(&t).await, 1);
    assert_eq!(ids(&tag_page(&t, "puzzle", "", None).await), [kept]);
    assert!(ids(&tag_page(&t, "arcade", "", None).await).is_empty());
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

#[tokio::test]
async fn list_order_ties_and_edits() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let a = post_id(&t, &mia, "#puzzle a").await;
    let b = post_id(&t, &mia, "#puzzle b").await;
    let c = post_id(&t, &mia, "#puzzle c").await;
    set_created(&t, &a, &at(3)).await;
    set_created(&t, &b, &at(1)).await;
    set_created(&t, &c, &at(1)).await;
    // Newest first; b and c tie on createdAt, so the larger post id comes first.
    let (hi, lo) = if b > c { (&b, &c) } else { (&c, &b) };
    let want = vec![a.clone(), hi.clone(), lo.clone()];
    assert_eq!(ids(&tag_page(&t, "puzzle", "", None).await), want);
    // Paging across the tie, one at a time, gives the same order.
    let mut seen = Vec::new();
    let mut query = "?limit=1".to_string();
    loop {
        let p = tag_page(&t, "puzzle", &query, None).await;
        seen.extend(ids(&p));
        match p["nextCursor"].as_str() {
            Some(cur) => query = format!("?limit=1&cursor={cur}"),
            None => break,
        }
    }
    assert_eq!(seen, want);
    // Editing the oldest post (a body change) later doesn't move it.
    let v = edit(
        &t,
        &mia,
        lo,
        json!({ "body": "#puzzle edited", "baseEditedAt": null }),
    )
    .await;
    assert!(s(&v["editedAt"]) > at(3));
    assert_eq!(rows_of(&t, lo).await, [("puzzle".to_string(), at(1))]);
    assert_eq!(ids(&tag_page(&t, "puzzle", "", None).await), want);
}

#[tokio::test]
async fn paging_limits_and_cursors() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let mut want = Vec::new();
    for k in 0..5i64 {
        let pid = post_id(&t, &mia, &format!("#puzzle {k}")).await;
        set_created(&t, &pid, &at(10 - k)).await;
        want.push((pid, at(10 - k)));
    }
    // limit=2 over 5 posts: three pages, cursors from the 2nd and 4th rows, then null.
    let p1 = tag_page(&t, "puzzle", "?limit=2", None).await;
    assert_eq!(ids(&p1), [want[0].0.clone(), want[1].0.clone()]);
    assert_eq!(s(&p1["nextCursor"]), cursor::encode(&want[1].1, &want[1].0));
    let p2 = tag_page(
        &t,
        "puzzle",
        &format!("?limit=2&cursor={}", s(&p1["nextCursor"])),
        None,
    )
    .await;
    assert_eq!(ids(&p2), [want[2].0.clone(), want[3].0.clone()]);
    assert_eq!(s(&p2["nextCursor"]), cursor::encode(&want[3].1, &want[3].0));
    let p3 = tag_page(
        &t,
        "puzzle",
        &format!("?cursor={}&limit=2", s(&p2["nextCursor"])),
        None,
    )
    .await;
    assert_eq!(ids(&p3), [want[4].0.clone()]);
    assert_eq!(p3["nextCursor"], Value::Null);
    // Exactly `limit` rows: no cursor. Blank cursor: the first page.
    assert_eq!(
        tag_page(&t, "puzzle", "?limit=5", None).await["nextCursor"],
        Value::Null
    );
    assert_eq!(
        ids(&tag_page(&t, "puzzle", "?cursor=&limit=5", None).await).len(),
        5
    );
    // The cursor reveals only the row's own createdAt and post id, opaquely.
    let c = s(&p1["nextCursor"]);
    assert!(
        !c.contains(&want[1].0) && !c.contains(&want[1].1) && !c.contains('|'),
        "{c}"
    );

    // Clamping: 0 → 1; above 50 → 50 (55 more posts inserted directly).
    let p = tag_page(&t, "puzzle", "?limit=0", None).await;
    assert_eq!(ids(&p).len(), 1);
    assert!(p["nextCursor"].is_string());
    let author: String = sqlx::query_scalar("SELECT id FROM users WHERE username = 'mia'")
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    for k in 0..55 {
        let pid = format!("bulk-{k:02}");
        let when = at(-100 + k);
        exec(
            &t,
            "INSERT INTO posts (id, author_id, body, created_at) VALUES (?, ?, '#puzzle', ?)",
            &[&pid, &author, &when],
        )
        .await;
        exec(
            &t,
            "INSERT INTO post_tags (post_id, tag, created_at) VALUES (?, 'puzzle', ?)",
            &[&pid, &when],
        )
        .await;
    }
    let p = tag_page(&t, "puzzle", "?limit=51", None).await;
    assert_eq!(ids(&p).len(), 50);
    assert!(p["nextCursor"].is_string());
    let p = tag_page(&t, "puzzle", "", None).await;
    assert_eq!(ids(&p).len(), 20, "default 20");

    // Errors, in the order cursor → limit → tag.
    for (q, msg) in [
        ("?limit=x", BAD_LIMIT),
        ("?limit=1.5", BAD_LIMIT),
        ("?cursor=x", BAD_CURSOR),
        ("?cursor=42", BAD_CURSOR),
        ("?cursor=2026-12-01T10:00:00.000Z_abc-1", BAD_CURSOR),
        ("?cursor=x&limit=x", BAD_CURSOR),
    ] {
        for path in ["puzzle", "tower%20defense"] {
            let r = t.get(&format!("/api/tags/{path}/posts{q}"), None).await;
            assert_error(&r, StatusCode::BAD_REQUEST, "bad_request", msg);
        }
    }
    // A forged but well-formed cursor just starts the range elsewhere.
    let forged = cursor::encode(&at_secs(8 * 60 + 30), "zzz");
    let p = tag_page(&t, "puzzle", &format!("?limit=3&cursor={forged}"), None).await;
    assert_eq!(
        ids(&p),
        [want[2].0.clone(), want[3].0.clone(), want[4].0.clone()]
    );
}

#[tokio::test]
async fn the_tag_path_is_normalised_and_invalid_tags_are_empty() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let pid = post_id(&t, &mia, "#Puzzle time").await;
    for path in ["puzzle", "PUZZLE", "%20puzzle%20", "Puzzle"] {
        assert_eq!(
            ids(&tag_page(&t, path, "", None).await),
            vec![pid.clone()],
            "{path}"
        );
    }
    // Stored tags with any spelling of the path are found; invalid names never query.
    exec(
        &t,
        "INSERT INTO post_tags (post_id, tag, created_at) VALUES (?, 'rpg-', '2026-01-01T00:00:00.000Z')",
        &[&pid],
    )
    .await;
    let long = "a".repeat(25);
    for path in [
        "tower%20defense",
        "%C3%A9",
        "1",
        long.as_str(),
        "rpg-",
        "%23puzzle",
        "a",
    ] {
        let v = tag_page(&t, path, "", None).await;
        assert_eq!(v, json!({ "items": [], "nextCursor": null }), "{path}");
    }
    // A tag nobody used: an empty page.
    assert_eq!(
        tag_page(&t, "nosuchtag", "", None).await,
        json!({ "items": [], "nextCursor": null })
    );
}

#[tokio::test]
async fn items_are_posts_as_the_viewer_sees_them() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let (kai, _) = t.register("kai").await;
    let (sam, _) = t.register("sam").await;
    let game = t.create_game(&sam, "Fox Run", "puzzle", true).await;
    let gid = s(&game["id"]);
    let by_kai = post_id(&t, &kai, "#puzzle from kai").await;
    let attached = s(&created(
        &t,
        &sam,
        "/api/posts",
        json!({ "body": "my #puzzle game", "gameId": gid }),
    )
    .await["id"]);
    ok_empty(&t, Method::PUT, &format!("/api/posts/{by_kai}/heart"), &mia).await;
    ok_empty(&t, Method::PUT, &format!("/api/posts/{by_kai}/save"), &mia).await;

    let find = |page: &Value, id: &str| -> Value {
        page["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["id"] == id)
            .unwrap_or_else(|| panic!("no {id}: {page}"))
            .clone()
    };
    // Anonymous: every per-viewer field is false.
    let anon = tag_page(&t, "puzzle", "", None).await;
    assert_eq!(ids(&anon).len(), 2);
    for p in anon["items"].as_array().unwrap() {
        for f in ["myHeart", "saved", "canEdit", "canDelete"] {
            assert_eq!(p[f], false, "{f}: {p}");
        }
    }
    // Signed in: Mia's heart and save; Kai can edit and delete his own.
    let as_mia = tag_page(&t, "puzzle", "", Some(&mia)).await;
    let p = find(&as_mia, &by_kai);
    assert_eq!(
        (p["myHeart"].clone(), p["saved"].clone()),
        (json!(true), json!(true))
    );
    assert_eq!(p["canEdit"], false);
    let as_kai = tag_page(&t, "puzzle", "", Some(&kai)).await;
    let p = find(&as_kai, &by_kai);
    assert_eq!(
        (p["canEdit"].clone(), p["canDelete"].clone()),
        (json!(true), json!(true))
    );
    assert_eq!(p["myHeart"], false);
    // The same Post shape as the permalink.
    let permalink = get_ok(&t, &format!("/api/posts/{by_kai}"), Some(&mia)).await;
    let keys = |v: &Value| -> Vec<String> {
        let mut k: Vec<String> = v
            .as_object()
            .unwrap()
            .keys()
            .filter(|k| k.as_str() != "notificationsMuted")
            .cloned()
            .collect();
        k.sort();
        k
    };
    assert_eq!(keys(&find(&as_mia, &by_kai)), keys(&permalink));

    // A blocked author's post is still listed (clients collapse it).
    ok_empty(&t, Method::PUT, "/api/users/kai/block", &mia).await;
    assert!(ids(&tag_page(&t, "puzzle", "", Some(&mia)).await).contains(&by_kai));

    // An unpublished attachment: null for others, resolved for the owner.
    let r = t
        .json(
            Method::PATCH,
            &format!("/api/games/{gid}"),
            Some(&sam),
            json!({ "published": false }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let p = find(&tag_page(&t, "puzzle", "", Some(&mia)).await, &attached);
    assert_eq!(p["attachment"]["type"], "game");
    assert_eq!(p["attachment"]["game"], Value::Null);
    let p = find(&tag_page(&t, "puzzle", "", Some(&sam)).await, &attached);
    assert_eq!(p["attachment"]["game"]["id"], gid.as_str());
}

#[tokio::test]
async fn a_post_deleted_between_the_reads_is_skipped() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let a = post_id(&t, &mia, "#puzzle a").await;
    let b = post_id(&t, &mia, "#puzzle b").await;
    set_created(&t, &a, &at(1)).await;
    set_created(&t, &b, &at(3)).await;
    {
        let mut conn = t.state.db.acquire().await.unwrap();
        sqlx::query("PRAGMA foreign_keys = OFF")
            .execute(&mut *conn)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO post_tags (post_id, tag, created_at) VALUES ('ghost', 'puzzle', ?)",
        )
        .bind(at(2))
        .execute(&mut *conn)
        .await
        .unwrap();
        sqlx::query("PRAGMA foreign_keys = ON")
            .execute(&mut *conn)
            .await
            .unwrap();
    }
    // Rows: b, ghost, a. Page 1 of 2 holds b and the ghost (skipped); the cursor is the ghost's.
    let p1 = tag_page(&t, "puzzle", "?limit=2", None).await;
    assert_eq!(ids(&p1), [b]);
    assert_eq!(s(&p1["nextCursor"]), cursor::encode(&at(2), "ghost"));
    let p2 = tag_page(
        &t,
        "puzzle",
        &format!("?limit=2&cursor={}", s(&p1["nextCursor"])),
        None,
    )
    .await;
    assert_eq!(ids(&p2), [a]);
    assert_eq!(p2["nextCursor"], Value::Null);
}

#[tokio::test]
async fn the_list_has_no_rate_limit() {
    let t = setup_with(|c| c.rate_limit = true).await;
    let (mia, _) = t.register("mia").await;
    post_id(&t, &mia, "#puzzle").await;
    for i in 0..300 {
        let tok = if i % 2 == 0 { Some(mia.as_str()) } else { None };
        let r = t.get("/api/tags/puzzle/posts?limit=1", tok).await;
        assert_eq!(r.status, StatusCode::OK, "{i}: {}", r.text());
    }
}

// ---------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------

async fn suggest(t: &TestApp, q: &str, tok: Option<&str>) -> Resp {
    t.get(&format!("/api/tag-suggestions{q}"), tok).await
}

fn items(r: &Resp) -> Vec<(String, i64)> {
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    r.json()["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| (s(&i["tag"]), i["count"].as_i64().unwrap()))
        .collect()
}

#[tokio::test]
async fn suggestions_rules_and_order() {
    let t = setup().await;
    let (mia, mia_id) = t.register("mia").await;
    // Counts: puzzle 3, puzzles 3, puzzle-rpg 2, puz 1, puza..puzh 1 each; non-hashtag tags
    // with high counts (`puz quest`, `puz-`, `tower defense`, `rpg-`); an unpublished-only tag.
    let games: Vec<(&str, bool, Vec<&str>)> = vec![
        (
            "g1",
            true,
            vec![
                "puzzle",
                "puzzles",
                "puz quest",
                "puz-",
                "tower defense",
                "rpg-",
            ],
        ),
        (
            "g2",
            true,
            vec!["puzzle", "puzzles", "puzzle-rpg", "puz quest", "puz-"],
        ),
        (
            "g3",
            true,
            vec!["puzzle", "puzzles", "puzzle-rpg", "puz quest", "puz-"],
        ),
        (
            "g4",
            true,
            vec!["puz", "puza", "puzb", "puzc", "puz quest", "puz-"],
        ),
        (
            "g5",
            true,
            vec!["puzd", "puze", "puzf", "puzg", "puzh", "puz quest", "puz-"],
        ),
        ("g6", false, vec!["puzzling", "puzzle", "puzzles"]),
    ];
    for (id, published, tags) in &games {
        game_with_tags(&t, id, &mia_id, *published, tags).await;
    }
    let want: Vec<(String, i64)> = [
        ("puz", 1),
        ("puzzle", 3),
        ("puzzles", 3),
        ("puzzle-rpg", 2),
        ("puza", 1),
        ("puzb", 1),
        ("puzc", 1),
        ("puzd", 1),
    ]
    .iter()
    .map(|(t, c)| (t.to_string(), *c))
    .collect();
    for q in ["?q=puz", "?q=%23puz", "?q=PUZ", "?q=%23Puz"] {
        assert_eq!(items(&suggest(&t, q, Some(&mia)).await), want, "{q}");
    }
    assert_eq!(
        items(&suggest(&t, "?q=puzzle", Some(&mia)).await),
        [
            ("puzzle".to_string(), 3),
            ("puzzles".to_string(), 3),
            ("puzzle-rpg".to_string(), 2)
        ]
    );
    // Non-hashtag names never appear; nor do tags of unpublished games.
    for q in ["?q=tower", "?q=rpg", "?q=puzzli", "?q=zzz"] {
        assert!(items(&suggest(&t, q, Some(&mia)).await).is_empty(), "{q}");
    }
    // The response shape.
    let v = suggest(&t, "?q=puzzles", Some(&mia)).await.json();
    assert_eq!(v, json!({ "items": [{ "tag": "puzzles", "count": 3 }] }));

    // `q` rules (after auth).
    let long = format!("?q={}", "a".repeat(25));
    for q in [
        "",
        "?q=",
        "?q=%23",
        long.as_str(),
        "?q=a%20b",
        "?q=%C3%A9",
        "?q=%23%23a",
        "?q=a!",
    ] {
        let r = suggest(&t, q, Some(&mia)).await;
        assert_error(&r, StatusCode::BAD_REQUEST, "bad_request", BAD_Q);
    }
    // Auth first.
    for q in ["?q=puz", ""] {
        let r = suggest(&t, q, None).await;
        assert_eq!(r.status, StatusCode::UNAUTHORIZED, "{}", r.text());
    }
}

#[tokio::test]
async fn suggestions_have_their_own_rate_limit_bucket() {
    let t = setup_with(|c| c.rate_limit = true).await;
    let (mia, mia_id) = t.register("mia").await;
    t.register("mika").await;
    game_with_tags(&t, "g1", &mia_id, true, &["puzzle"]).await;
    for i in 0..120 {
        let q = if i % 3 == 0 { "?q=" } else { "?q=pu" };
        let r = suggest(&t, q, Some(&mia)).await;
        assert!(
            r.status == StatusCode::OK || r.status == StatusCode::BAD_REQUEST,
            "{i}: {}",
            r.text()
        );
    }
    // The 121st in the minute is 429 with Retry-After (before `q` is checked).
    for q in ["?q=pu", "?q="] {
        let r = suggest(&t, q, Some(&mia)).await;
        assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{q}: {}", r.text());
        assert_eq!(r.error_code(), "rate_limited");
        assert!(r.header("retry-after").parse::<u64>().unwrap() >= 1);
    }
    // `Limit::MentionSuggest` and `Limit::Search` weren't spent.
    let r = t.get("/api/mention-suggestions?q=mi", Some(&mia)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let r = t.get("/api/search?q=puzzle", Some(&mia)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    // Another user has their own bucket; the bucket refills after a minute.
    let (kai, _) = t.register("kai").await;
    assert_eq!(items(&suggest(&t, "?q=pu", Some(&kai)).await).len(), 1);
    t.clock.advance(Duration::from_secs(60));
    assert_eq!(items(&suggest(&t, "?q=pu", Some(&mia)).await).len(), 1);
}

// ---------------------------------------------------------------------------
// Backfill
// ---------------------------------------------------------------------------

/// Posts inserted the pre-F054 way (no `post_tags` rows): `n` posts `old-000`… with `#old` and,
/// for every third, `#third`; every fifth has no tag.
async fn old_posts(t: &TestApp, author: &str, n: usize) {
    for k in 0..n {
        let body = match k {
            k if k % 5 == 4 => format!("plain {k}"),
            k if k % 3 == 0 => format!("#Old and #third {k}"),
            _ => format!("#old {k}"),
        };
        exec(
            t,
            "INSERT INTO posts (id, author_id, body, created_at) VALUES (?, ?, ?, ?)",
            &[
                &format!("old-{k:03}"),
                author,
                &body,
                &format!("2026-10-01T00:00:{:02}.{:03}Z", k / 1000, k % 1000),
            ],
        )
        .await;
    }
}

#[tokio::test]
async fn backfill_tags_older_posts_once() {
    let t = setup().await;
    let (mia, mia_id) = t.register("mia").await;
    // 450 old posts: three batches of 200, 200 and 50.
    old_posts(&t, &mia_id, 450).await;
    // A post created through the API after the migration keeps exactly its rows.
    let fresh = post_id(&t, &mia, "#old #fresh").await;
    assert_eq!(all_rows(&t).await, 2);
    let tagged = hashtags::backfill(&t.state).await.unwrap();
    // 450 - 90 untagged = 360 posts gained rows; the fresh post gained none (OR IGNORE).
    assert_eq!(tagged, 360);
    assert_eq!(tags_of(&t, &fresh).await, ["fresh", "old"]);
    assert_eq!(tags_of(&t, "old-000").await, ["old", "third"]);
    assert_eq!(tags_of(&t, "old-001").await, ["old"]);
    assert!(tags_of(&t, "old-004").await.is_empty());
    // Rows carry the post's createdAt.
    assert_eq!(
        rows_of(&t, "old-001").await,
        [("old".to_string(), "2026-10-01T00:00:00.001Z".to_string())]
    );
    let third = (0..450).filter(|k| k % 5 != 4 && k % 3 == 0).count() as i64;
    assert_eq!(all_rows(&t).await, 2 + 360 + third);
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM backfills WHERE name = 'f054_post_tags'",
            &[]
        )
        .await,
        1
    );
    // Listed newest first, the fresh post on top.
    let p = tag_page(&t, "old", "?limit=3", None).await;
    // (`old-449` has no tag: every fifth post is plain.)
    assert_eq!(
        ids(&p),
        [fresh, "old-448".to_string(), "old-447".to_string()]
    );

    // A second run returns 0 at once (the row exists), even with untagged posts around.
    old_posts_more(&t, &mia_id).await;
    assert_eq!(hashtags::backfill(&t.state).await.unwrap(), 0);
    assert!(tags_of(&t, "late-1").await.is_empty());
    // Without the row it walks again: idempotent, only the new post gains rows.
    exec(&t, "DELETE FROM backfills", &[]).await;
    assert_eq!(hashtags::backfill(&t.state).await.unwrap(), 1);
    assert_eq!(tags_of(&t, "late-1").await, ["late"]);
}

async fn old_posts_more(t: &TestApp, author: &str) {
    exec(
        t,
        "INSERT INTO posts (id, author_id, body, created_at) VALUES ('late-1', ?, '#late', '2026-10-02T00:00:00.000Z')",
        &[author],
    )
    .await;
}

#[tokio::test]
async fn backfill_never_writes_stale_tags() {
    let t = setup().await;
    let (_, mia_id) = t.register("mia").await;
    old_posts(&t, &mia_id, 3).await;
    // The batch is read, then old-001 is edited (its edit wrote its own rows), then the batch is
    // tagged: the body guard leaves old-001 alone.
    let batch = hashtags::read_batch(&t.state, "").await.unwrap();
    assert_eq!(batch.len(), 3);
    exec(
        &t,
        "UPDATE posts SET body = '#new body' WHERE id = 'old-001'",
        &[],
    )
    .await;
    exec(
        &t,
        "INSERT INTO post_tags (post_id, tag, created_at) VALUES ('old-001', 'new', '2026-10-01T00:00:00.001Z')",
        &[],
    )
    .await;
    assert_eq!(hashtags::tag_batch(&t.state, &batch).await.unwrap(), 2);
    assert_eq!(tags_of(&t, "old-001").await, ["new"]);
    assert_eq!(tags_of(&t, "old-000").await, ["old", "third"]);
    assert_eq!(tags_of(&t, "old-002").await, ["old"]);
    // A post deleted after the read gets nothing either.
    let batch = hashtags::read_batch(&t.state, "").await.unwrap();
    exec(&t, "DELETE FROM post_tags", &[]).await;
    exec(&t, "DELETE FROM posts WHERE id = 'old-002'", &[]).await;
    assert_eq!(hashtags::tag_batch(&t.state, &batch).await.unwrap(), 2);
    assert_eq!(all_rows(&t).await, 3);
    // Paging the walk by primary key.
    assert_eq!(
        hashtags::read_batch(&t.state, "old-000")
            .await
            .unwrap()
            .iter()
            .map(|(id, _)| id.as_str())
            .collect::<Vec<_>>(),
        ["old-001"]
    );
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

/// The plan-test data (spec § 6): 5,000 users, 40,000 posts (16,000 with tags over 2,000
/// distinct tags; `puzzle` on 4,000 posts) and 2,000 games with tags, then a full `ANALYZE`.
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
               created_at, updated_at, first_published_at, published, actions_json, controls_hint) \
             SELECT 'g' || i, printf('u%06d', i % {users}), 'Game ' || i, '', 'main.js', 800, 600, \
                    '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', \
                    '2026-01-01T00:00:00.000Z', CASE WHEN i % 10 = 0 THEN 0 ELSE 1 END, '[]', '' \
             FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 1999), \
           k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 2) \
         INSERT OR IGNORE INTO game_tags (game_id, tag, position) \
         SELECT 'g' || i, CASE WHEN j = 0 AND i % 5 = 0 THEN 'puzzle' \
                               ELSE 't' || ((i * 7 + j * 131) % 1999) END, j \
         FROM n CROSS JOIN k",
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 39999) \
             INSERT INTO posts (id, author_id, body, created_at, game_id) \
             SELECT 'p' || i, printf('u%06d', i % {users}), 'hello ' || i, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-04-01', '+' || i || ' seconds'), \
                    CASE WHEN i % 20 = 0 THEN 'g' || (i % 2000) END \
             FROM n"
        ),
    )
    .await;
    // 16,000 tagged posts (`p0`–`p15999`), two tags each where distinct: `puzzle` on every 4th,
    // the rest over `t0`–`t1998` (2,000 distinct tags with `puzzle`).
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 15999), \
           k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 1) \
         INSERT OR IGNORE INTO post_tags (post_id, tag, created_at) \
         SELECT p.id, CASE WHEN j = 0 AND n.i % 4 = 0 THEN 'puzzle' \
                           ELSE 't' || ((n.i * 13 + j * 977) % 1999) END, p.created_at \
         FROM n CROSS JOIN k CROSS JOIN posts p ON p.id = 'p' || n.i",
    )
    .await;
    // One tag on a single (untagged) post.
    exec_db(
        db,
        "INSERT INTO post_tags (post_id, tag, created_at) \
         SELECT id, 'solo', created_at FROM posts WHERE id = 'p39999'",
    )
    .await;
    analyze_full(db).await;
}

/// No `SCAN` of `post_tags` or `posts`, under their names or the given aliases.
#[track_caller]
fn no_scan(plan: &[String], aliases: &[&str], label: &str) {
    for d in plan {
        if let Some(rest) = d.strip_prefix("SCAN ") {
            let name = rest.split_whitespace().next().unwrap_or("");
            assert!(
                !["post_tags", "posts"].contains(&name) && !aliases.contains(&name),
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
fn no_temp(plan: &[String], label: &str) {
    assert!(
        !has(plan, |d| d.contains("TEMP B-TREE")),
        "{label}: {plan:?}"
    );
}

#[track_caller]
fn position(plan: &[String], pred: impl Fn(&str) -> bool, label: &str) -> usize {
    plan.iter()
        .position(|d| pred(d))
        .unwrap_or_else(|| panic!("{label}: {plan:?}"))
}

/// `json_each` outer, then `p` by its primary key.
#[track_caller]
fn json_then_posts_pk(plan: &[String], label: &str) {
    let j = position(plan, |d| d.starts_with("SCAN j"), label);
    let p = position(
        plan,
        |d| d.starts_with("SEARCH p USING") && d.contains("sqlite_autoindex_posts_1 (id=?)"),
        label,
    );
    assert!(j < p, "{label}: {plan:?}");
}

#[tokio::test]
async fn f054_query_plans_with_statistics() {
    use hashtags::{
        BACKFILL_BATCH, BACKFILL_BATCH_SQL, BACKFILL_DONE_SQL, BACKFILL_MARK_SQL, FIRST_PAGE_AT,
        POST_TAGS_BACKFILL_SQL, POST_TAGS_CLEAR_SQL, POST_TAGS_INSERT_SQL, TAG_POSTS_PAGE_SQL,
    };
    use webgame_server::routes::posts::{
        POST_SELECT, game_posts_page_sql, posts_by_ids_sql, user_posts_page_sql,
    };

    let t = setup().await;
    let db = &t.state.db;
    let mut stale = stats_conn(&t).await;
    let _: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM post_tags")
        .fetch_one(&mut stale)
        .await
        .unwrap();
    populate_plans(db).await;
    for (table, want) in [("users", 5000), ("posts", 40000), ("games", 2000)] {
        assert_eq!(
            count_db(db, &format!("SELECT COUNT(*) FROM {table}")).await,
            want,
            "{table}"
        );
    }
    assert_eq!(
        count_db(db, "SELECT COUNT(DISTINCT post_id) FROM post_tags").await,
        16001
    );
    assert_eq!(
        count_db(db, "SELECT COUNT(DISTINCT tag) FROM post_tags").await,
        2001
    );
    assert_eq!(
        count_db(db, "SELECT COUNT(*) FROM post_tags WHERE tag = 'puzzle'").await,
        4000
    );
    assert!(count_db(db, "SELECT COUNT(*) FROM post_tags").await > 30000);
    let mut fresh = stats_conn(&t).await;
    let stat1: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_stat1")
        .fetch_one(&mut fresh)
        .await
        .unwrap();
    assert!(stat1 > 0, "statistics present");

    let tags_json = r#"["puzzle","pixel-art","t5","t17","rpg"]"#;
    let page_ids =
        serde_json::to_string(&(0..20).map(|i| format!("p{}", i * 17)).collect::<Vec<_>>())
            .unwrap();
    let batch =
        serde_json::to_string(&(0..50).map(|i| format!("p{}", i * 7)).collect::<Vec<_>>()).unwrap();
    for (when, conn) in [("after", &mut fresh), ("before", &mut stale)] {
        for pid in ["p0", "p17", "p39999", "nope"] {
            let label = format!("{pid}, opened {when}");
            let plan = plan_of(conn, POST_TAGS_INSERT_SQL, &[B::S(pid), B::S(tags_json)]).await;
            json_then_posts_pk(&plan, &format!("insert {label}"));
            no_scan(&plan, &["p"], &label);
            let plan = plan_of(
                conn,
                POST_TAGS_BACKFILL_SQL,
                &[B::S(pid), B::S(tags_json), B::S("#puzzle #rpg")],
            )
            .await;
            json_then_posts_pk(&plan, &format!("backfill insert {label}"));
            no_scan(&plan, &["p"], &label);
            for sql in [
                POST_TAGS_CLEAR_SQL,
                "DELETE FROM post_tags WHERE post_id = ?1",
            ] {
                let plan = plan_of(conn, sql, &[B::S(pid)]).await;
                contains(&plan, "sqlite_autoindex_post_tags_1 (post_id=?)", &label);
                no_scan(&plan, &[], &label);
            }
        }
        // The tag page: the covering index read backwards, for a hot, a rare and a missing tag,
        // on the first page and deep in the range.
        let mut bad = Vec::new();
        for tag in ["puzzle", "t5", "solo", "nosuchtag"] {
            for (at, after) in [
                (FIRST_PAGE_AT, ""),
                ("2026-04-01T02:00:00.000Z", "p7200"),
                ("2026-04-01T00:00:10.000Z", "p10"),
            ] {
                let label = format!("tag page {tag} {at} {after}, opened {when}");
                let plan = plan_of(
                    conn,
                    TAG_POSTS_PAGE_SQL,
                    &[B::S(tag), B::S(at), B::S(after), B::I(21)],
                )
                .await;
                // A tag with no rows at all: with STAT4 samples SQLite estimates an empty range
                // and may order it with a temp B-tree, which then sorts nothing. Every tag that
                // has rows (hot, rare, a single row) must read the index backwards, unsorted.
                let sort_ok = tag == "nosuchtag";
                if !has(&plan, |d| {
                    d.contains("COVERING INDEX idx_post_tags_tag_created (tag=? AND created_at<?)")
                }) || (!sort_ok && has(&plan, |d| d.contains("TEMP B-TREE")))
                {
                    bad.push(format!("{label}: {plan:?}"));
                }
                no_scan(&plan, &["t"], &label);
            }
        }
        assert!(bad.is_empty(), "{}", bad.join("\n"));
        let label = format!("posts by ids, opened {when}");
        let plan = plan_of(conn, &posts_by_ids_sql(), &[B::S(&page_ids)]).await;
        contains(
            &plan,
            "SEARCH p USING INDEX sqlite_autoindex_posts_1 (id=?)",
            &label,
        );
        no_scan(&plan, &["p"], &label);
        for after in ["", "p17", "p9999"] {
            let label = format!("backfill batch after {after:?}, opened {when}");
            let plan = plan_of(
                conn,
                BACKFILL_BATCH_SQL,
                &[B::S(after), B::I(BACKFILL_BATCH)],
            )
            .await;
            contains(&plan, "sqlite_autoindex_posts_1 (id>?)", &label);
            no_temp(&plan, &label);
            no_scan(&plan, &[], &label);
        }
        for sql in [BACKFILL_DONE_SQL] {
            let plan = plan_of(conn, sql, &[B::S("f054_post_tags")]).await;
            contains(
                &plan,
                "sqlite_autoindex_backfills_1 (name=?)",
                "backfill done",
            );
        }
        let plan = plan_of(
            conn,
            BACKFILL_MARK_SQL,
            &[B::S("f054_post_tags"), B::S("2026-12-22T00:00:00.000Z")],
        )
        .await;
        no_scan(&plan, &["backfills"], "backfill mark");
        // Regressions: the profile page, the game posts page and the feed's post batch.
        for author in ["u000007", "u004999"] {
            let label = format!("user posts {author}, opened {when}");
            let plan = plan_of(
                conn,
                &user_posts_page_sql(),
                &[B::S(author), B::I(20), B::I(0)],
            )
            .await;
            contains(&plan, "idx_posts_author_created (author_id=?)", &label);
            no_temp(&plan, &label);
            no_scan(&plan, &["p"], &label);
        }
        for game in ["g20", "g1999"] {
            let label = format!("game posts {game}, opened {when}");
            let plan = plan_of(
                conn,
                &game_posts_page_sql(),
                &[B::S(game), B::I(20), B::I(0)],
            )
            .await;
            contains(&plan, "idx_posts_game_created (game_id=?)", &label);
            no_temp(&plan, &label);
            no_scan(&plan, &["p"], &label);
        }
        let label = format!("feed batch, opened {when}");
        let plan = plan_of(
            conn,
            &format!("{POST_SELECT} WHERE p.id IN (SELECT value FROM json_each(?))"),
            &[B::S(&batch)],
        )
        .await;
        contains(&plan, "sqlite_autoindex_posts_1 (id=?)", &label);
        no_scan(&plan, &["p"], &label);
    }
}
