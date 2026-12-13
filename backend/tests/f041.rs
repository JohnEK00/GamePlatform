//! F041: link previews (spec: docs/features/F041-link-previews-and-route-focus.md § 0, § 6).

mod common;

use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime};

use axum::http::{HeaderMap, Method, StatusCode};
use common::*;
use serde_json::{Value, json};
use tempfile::TempDir;

const ORIGIN: &str = "https://arcade.test";

const HEAD_PREFIX: &str = "<!doctype html>\n<html lang=\"en\">\n  <head>\n    <meta charset=\"UTF-8\" />\n    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\" />\n    <meta name=\"theme-color\" content=\"#1b1035\" />\n    ";

const META_BLOCK: &str = "<!-- pf:meta -->\n    <title>Pixelforge Arcade</title>\n    <meta name=\"description\" content=\"Pixelforge Arcade — play and share tiny WebGL games.\" />\n    <meta property=\"og:site_name\" content=\"Pixelforge Arcade\" />\n    <meta property=\"og:type\" content=\"website\" />\n    <meta property=\"og:title\" content=\"Pixelforge Arcade\" />\n    <meta property=\"og:description\" content=\"Pixelforge Arcade — play and share tiny WebGL games.\" />\n    <meta name=\"twitter:card\" content=\"summary\" />\n    <!-- /pf:meta -->";

const TAIL: &str = "\n    <link rel=\"icon\" type=\"image/svg+xml\" href=\"/favicon.svg\" />\n  </head>\n  <body>\n    <div id=\"root\"></div>\n    <script type=\"module\" src=\"/assets/app.js\"></script>\n  </body>\n</html>\n";

/// The § 0.7 fixture template.
fn fixture() -> String {
    format!("{HEAD_PREFIX}{META_BLOCK}{TAIL}")
}

struct Web {
    t: TestApp,
    web: PathBuf,
    _web_dir: TempDir,
}

impl std::ops::Deref for Web {
    type Target = TestApp;
    fn deref(&self) -> &TestApp {
        &self.t
    }
}

impl Web {
    fn index(&self) -> Vec<u8> {
        std::fs::read(self.web.join("index.html")).unwrap()
    }

    async fn page(&self, uri: &str) -> Resp {
        let r = self.get(uri, None).await;
        assert_eq!(r.status, StatusCode::OK, "{uri}");
        r
    }

    /// The injected block of a previewed page (between the fixture's prefix and tail).
    async fn block(&self, uri: &str) -> String {
        let r = self.page(uri).await;
        let text = r.text();
        assert_ne!(r.body, self.index(), "{uri} was not previewed");
        let block = text
            .strip_prefix(HEAD_PREFIX)
            .and_then(|s| s.strip_suffix(TAIL))
            .unwrap_or_else(|| panic!("{uri}: prefix or tail changed: {text}"))
            .to_string();
        assert!(!text.contains("<!-- pf:meta -->"), "{uri}");
        assert!(!text.contains("<!-- /pf:meta -->"), "{uri}");
        assert_eq!(text.matches("<title>").count(), 1, "{uri}");
        assert_eq!(text.matches("<script").count(), 1, "{uri}");
        block
    }

    /// The page is the template, byte for byte (not previewed).
    async fn assert_default(&self, uri: &str) {
        let r = self.page(uri).await;
        assert_eq!(r.body, self.index(), "{uri}: {}", r.text());
        assert!(!r.header("last-modified").is_empty(), "{uri}");
        assert_eq!(r.header("cache-control"), "no-cache", "{uri}");
    }
}

async fn web_app_with(index: &str, origin: Option<&str>, admin: bool) -> Web {
    let web_dir = test_dir();
    let web = web_dir.path().to_path_buf();
    std::fs::create_dir_all(web.join("assets")).unwrap();
    std::fs::write(web.join("index.html"), index).unwrap();
    std::fs::write(web.join("assets/app.js"), "console.log(1)").unwrap();
    std::fs::write(
        web.join("favicon.svg"),
        "<svg xmlns=\"http://www.w3.org/2000/svg\"/>",
    )
    .unwrap();
    let dist = web.clone();
    let origin = origin.map(str::to_string);
    let t = setup_with(move |c| {
        c.web_dist = Some(dist);
        c.public_origin = origin;
        if admin {
            c.admin_usernames = vec!["boss".into()];
        }
    })
    .await;
    Web {
        t,
        web,
        _web_dir: web_dir,
    }
}

async fn web_app() -> Web {
    web_app_with(&fixture(), Some(ORIGIN), false).await
}

fn s(v: &Value) -> String {
    v.as_str().unwrap().to_string()
}

async fn ok_json(t: &TestApp, method: Method, uri: &str, tok: &str, body: Value) -> Value {
    let r = t.json(method, uri, Some(tok), body).await;
    assert!(r.status.is_success(), "{uri}: {} {}", r.status, r.text());
    if r.body.is_empty() {
        Value::Null
    } else {
        r.json()
    }
}

async fn exec(t: &TestApp, sql: &str) {
    sqlx::query(sql).execute(&t.state.db).await.unwrap();
}

/// Store a value the API would reject (stored data predating a validation rule, or written
/// another way): the preview must still be clean.
async fn set_text(t: &TestApp, table: &str, column: &str, id: &str, value: &str) {
    sqlx::query(&format!("UPDATE {table} SET {column} = ? WHERE id = ?"))
        .bind(value)
        .bind(id)
        .execute(&t.state.db)
        .await
        .unwrap();
}

async fn display_name(t: &TestApp, tok: &str, name: &str) {
    ok_json(
        t,
        Method::PATCH,
        "/api/users/me",
        tok,
        json!({ "displayName": name }),
    )
    .await;
}

async fn game(t: &TestApp, tok: &str, title: &str, tags: &str, published: bool) -> String {
    s(&t.create_game(tok, title, tags, published).await["id"])
}

async fn thumb(t: &TestApp, gid: &str, version: i64) {
    exec(
        t,
        &format!(
            "UPDATE games SET thumbnail_ext = 'png', thumbnail_version = {version} \
             WHERE id = '{gid}'"
        ),
    )
    .await;
}

async fn patch_game(t: &TestApp, tok: &str, gid: &str, body: Value) {
    ok_json(t, Method::PATCH, &format!("/api/games/{gid}"), tok, body).await;
}

async fn collection(t: &TestApp, tok: &str, title: &str, vis: &str, games: &[&str]) -> String {
    let cid = s(&ok_json(
        t,
        Method::POST,
        "/api/collections",
        tok,
        json!({ "title": title, "visibility": vis }),
    )
    .await["id"]);
    for gid in games {
        let r = t
            .send(
                Method::PUT,
                &format!("/api/collections/{cid}/games/{gid}"),
                Some(tok),
                None,
                vec![],
                &[],
            )
            .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    }
    cid
}

async fn post(t: &TestApp, tok: &str, body: Value) -> String {
    s(&ok_json(t, Method::POST, "/api/posts", tok, body).await["id"])
}

fn line(tag: &str) -> String {
    format!("    {tag}\n")
}

fn uuid() -> String {
    uuid::Uuid::new_v4().to_string()
}

// ---------------------------------------------------------------------------
// Games
// ---------------------------------------------------------------------------

#[tokio::test]
async fn game_preview_with_thumbnail() {
    let w = web_app().await;
    let (tok, _) = w.register("sam").await;
    display_name(&w, &tok, "Sam").await;
    let gid = game(&w, &tok, "Space Dodge", "", true).await;
    thumb(&w, &gid, 1).await;

    let b = w.block(&format!("/games/{gid}")).await;
    let img = format!("{ORIGIN}/media/thumbnails/{gid}.png?v=1");
    let url = format!("{ORIGIN}/games/{gid}");
    let want = [
        "<title>Space Dodge · Pixelforge Arcade</title>".to_string(),
        r#"<meta name="description" content="Space Dodge description" />"#.into(),
        format!(r#"<link rel="canonical" href="{url}" />"#),
        r#"<meta property="og:site_name" content="Pixelforge Arcade" />"#.into(),
        r#"<meta property="og:type" content="website" />"#.into(),
        r#"<meta property="og:title" content="Space Dodge" />"#.into(),
        r#"<meta property="og:description" content="Space Dodge description" />"#.into(),
        format!(r#"<meta property="og:url" content="{url}" />"#),
        format!(r#"<meta property="og:image" content="{img}" />"#),
        r#"<meta property="og:image:alt" content="Space Dodge" />"#.into(),
        r#"<meta name="twitter:card" content="summary_large_image" />"#.into(),
        r#"<meta name="twitter:title" content="Space Dodge" />"#.into(),
        r#"<meta name="twitter:description" content="Space Dodge description" />"#.into(),
        format!(r#"<meta name="twitter:image" content="{img}" />"#),
        r#"<meta name="twitter:image:alt" content="Space Dodge" />"#.into(),
    ];
    assert_eq!(b, want.iter().map(|l| line(l)).collect::<String>());

    // A new thumbnail version is a new URL (after the cache's TTL or a clear).
    thumb(&w, &gid, 2).await;
    w.state.previews.clear();
    let b = w.block(&format!("/games/{gid}")).await;
    assert!(b.contains("png?v=2"), "{b}");

    // Without a thumbnail: no image tags, summary card.
    let g2 = game(&w, &tok, "Rock Hop", "", true).await;
    let b = w.block(&format!("/games/{g2}")).await;
    assert!(!b.contains("og:image"), "{b}");
    assert!(!b.contains("twitter:image"), "{b}");
    assert!(b.contains(r#"<meta name="twitter:card" content="summary" />"#));

    // An empty description falls back.
    patch_game(&w, &tok, &g2, json!({ "description": "" })).await;
    let b = w.block(&format!("/games/{g2}/")).await;
    assert!(
        b.contains(r#"<meta name="description" content="A game by Sam on Pixelforge Arcade." />"#),
        "{b}"
    );
    // A blank display name falls back to the username.
    exec(
        &w,
        "UPDATE users SET display_name = '  ' WHERE username = 'sam'",
    )
    .await;
    w.state.previews.clear();
    let b = w.block(&format!("/GAMES/{g2}")).await;
    assert!(b.contains("A game by sam on Pixelforge Arcade."), "{b}");
}

// ---------------------------------------------------------------------------
// Hidden, unknown and invalid targets
// ---------------------------------------------------------------------------

/// Headers that must match between two default responses.
fn stable_headers(h: &HeaderMap) -> Vec<(String, String)> {
    let mut v: Vec<(String, String)> = h
        .iter()
        .filter(|(k, _)| k.as_str() != "date")
        .map(|(k, v)| (k.to_string(), v.to_str().unwrap().to_string()))
        .collect();
    v.sort();
    v
}

#[tokio::test]
async fn hidden_and_unknown_targets_are_byte_identical() {
    let w = web_app().await;
    let (tok, _) = w.register("sam").await;
    let draft = game(&w, &tok, "Secret Draft", "hush", false).await;
    thumb(&w, &draft, 1).await;
    let shown = game(&w, &tok, "Shown", "", true).await;
    let private = collection(&w, &tok, "Hidden Shelf", "private", &[&shown]).await;

    let reference = w.get("/", None).await;
    assert_eq!(reference.body, w.index());
    let last_modified = reference.header("last-modified");
    assert!(!last_modified.is_empty());
    let reference_headers = stable_headers(&reference.headers);
    let gz_reference = w
        .send(
            Method::GET,
            "/",
            None,
            None,
            vec![],
            &[("accept-encoding", "gzip")],
        )
        .await;
    assert_eq!(gz_reference.header("content-encoding"), "gzip");

    let paths = [
        format!("/games/{draft}"),
        format!("/games/{}", uuid()),
        "/games/bad!id".to_string(),
        format!("/c/{private}"),
        format!("/c/{}", uuid()),
        format!("/p/{}", uuid()),
        "/u/nosuchuser".to_string(),
        "/tags/nosuchtag".to_string(),
        "/tags/hush".to_string(),
        "/tags/%20".to_string(),
        "/tags/%zz".to_string(),
        format!("/games/{draft}/edit"),
        "/u/sam/followers".to_string(),
    ];
    for path in &paths {
        // Twice: the second answer comes from the cached miss.
        for _ in 0..2 {
            let r = w.page(path).await;
            assert_eq!(r.body, w.index(), "{path}");
            assert_eq!(stable_headers(&r.headers), reference_headers, "{path}");
            let r = w
                .send(
                    Method::GET,
                    path,
                    None,
                    None,
                    vec![],
                    &[("if-modified-since", &last_modified)],
                )
                .await;
            assert_eq!(r.status, StatusCode::NOT_MODIFIED, "{path}");
            assert!(r.body.is_empty());
            let r = w
                .send(
                    Method::GET,
                    path,
                    None,
                    None,
                    vec![],
                    &[("accept-encoding", "gzip")],
                )
                .await;
            // (The gzip framing depends on how the file reads were chunked, so only the
            // headers are compared; the plain bodies above are byte-identical.)
            assert_eq!(&r.body[..2], &[0x1f, 0x8b], "{path}");
            assert_eq!(
                stable_headers(&r.headers),
                stable_headers(&gz_reference.headers),
                "{path}"
            );
        }
    }

    // The owner's draft: Authorization and cookies are ignored.
    let r = w
        .send(
            Method::GET,
            &format!("/games/{draft}"),
            Some(&tok),
            None,
            vec![],
            &[("cookie", &format!("token={tok}; session={tok}"))],
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.body, w.index());
    assert!(!r.text().contains("Secret Draft"));
    assert_eq!(stable_headers(&r.headers), reference_headers);
    let r = w.get(&format!("/c/{private}"), Some(&tok)).await;
    assert_eq!(r.body, w.index());
    assert!(!r.text().contains("Hidden Shelf"));
}

#[tokio::test]
async fn misses_are_cached_until_a_clear() {
    let w = web_app().await;
    let (_, uid) = w.register("sam").await;
    let insert = |id: &str, title: &str| {
        format!(
            "INSERT INTO games (id, owner_id, title, description, entry, width, height, \
               created_at, updated_at, published, actions_json, controls_hint) \
             VALUES ('{id}', '{uid}', '{title}', '', 'main.js', 1, 1, \
               '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 1, '[]', '')"
        )
    };
    exec(&w, &insert("zzz", "Later")).await;
    w.assert_default("/games/zzz2").await;
    // A row that appears after the miss is cached stays hidden until the TTL or a clear.
    exec(&w, &insert("zzz2", "Appeared")).await;
    w.assert_default("/games/zzz2").await;
    assert!(w.state.previews.get("g:zzz2").is_some_and(|v| v.is_none()));
    // A direct change (no hook) keeps the cached block too.
    assert!(w.block("/games/zzz").await.contains("<title>Later "));
    exec(&w, "UPDATE games SET title = 'Renamed' WHERE id = 'zzz'").await;
    assert!(w.block("/games/zzz").await.contains("<title>Later "));
    w.state.previews.clear();
    assert!(w.block("/games/zzz").await.contains("<title>Renamed "));
    assert!(w.block("/games/zzz2").await.contains("<title>Appeared "));
}

// ---------------------------------------------------------------------------
// Writes clear the cache
// ---------------------------------------------------------------------------

async fn report(t: &TestApp, tok: &str, target_type: &str, id: &str) -> String {
    s(&ok_json(
        t,
        Method::POST,
        "/api/reports",
        tok,
        json!({ "targetType": target_type, "targetId": id, "reason": "offensive" }),
    )
    .await["id"])
}

async fn resolve(t: &TestApp, admin: &str, rid: &str, action: &str) {
    ok_json(
        t,
        Method::POST,
        &format!("/api/admin/reports/{rid}/resolve"),
        admin,
        json!({ "action": action }),
    )
    .await;
}

#[tokio::test]
async fn writes_take_effect_at_once() {
    let w = web_app_with(&fixture(), Some(ORIGIN), true).await;
    let (admin, _) = w.register("boss").await;
    let (tok, uid) = w.register("sam").await;
    let (other, _) = w.register("pat").await;

    // games::update_game: unpublish.
    let g1 = game(&w, &tok, "Going Dark", "", true).await;
    assert!(
        w.block(&format!("/games/{g1}"))
            .await
            .contains("Going Dark")
    );
    patch_game(&w, &tok, &g1, json!({ "published": false })).await;
    w.assert_default(&format!("/games/{g1}")).await;
    // ... and a retitle.
    patch_game(&w, &tok, &g1, json!({ "published": true })).await;
    assert!(
        w.block(&format!("/games/{g1}"))
            .await
            .contains("Going Dark")
    );
    patch_game(&w, &tok, &g1, json!({ "title": "Back Again" })).await;
    assert!(
        w.block(&format!("/games/{g1}"))
            .await
            .contains("<title>Back Again ")
    );

    // games::remove_game.
    let g2 = game(&w, &tok, "Doomed", "", true).await;
    assert!(w.block(&format!("/games/{g2}")).await.contains("Doomed"));
    let r = w
        .send(
            Method::DELETE,
            &format!("/api/games/{g2}"),
            Some(&tok),
            None,
            vec![],
            &[],
        )
        .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    w.assert_default(&format!("/games/{g2}")).await;

    // The admin `unpublish` action.
    let g3 = game(&w, &tok, "Moderated", "", true).await;
    assert!(w.block(&format!("/games/{g3}")).await.contains("Moderated"));
    let rid = report(&w, &other, "game", &g3).await;
    resolve(&w, &admin, &rid, "unpublish").await;
    w.assert_default(&format!("/games/{g3}")).await;

    // collections::update_collection: private.
    let shelf = game(&w, &tok, "Shelf Game", "", true).await;
    let c1 = collection(&w, &tok, "Soon Private", "public", &[&shelf]).await;
    assert!(w.block(&format!("/c/{c1}")).await.contains("Soon Private"));
    ok_json(
        &w,
        Method::PATCH,
        &format!("/api/collections/{c1}"),
        &tok,
        json!({ "visibility": "private" }),
    )
    .await;
    w.assert_default(&format!("/c/{c1}")).await;

    // collections::remove_collection.
    let c2 = collection(&w, &tok, "Soon Gone", "public", &[]).await;
    assert!(w.block(&format!("/c/{c2}")).await.contains("Soon Gone"));
    let r = w
        .send(
            Method::DELETE,
            &format!("/api/collections/{c2}"),
            Some(&tok),
            None,
            vec![],
            &[],
        )
        .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    w.assert_default(&format!("/c/{c2}")).await;

    // posts::remove_post.
    let pid = post(&w, &tok, json!({ "body": "bye soon" })).await;
    assert!(w.block(&format!("/p/{pid}")).await.contains("bye soon"));
    let r = w
        .send(
            Method::DELETE,
            &format!("/api/posts/{pid}"),
            Some(&tok),
            None,
            vec![],
            &[],
        )
        .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    w.assert_default(&format!("/p/{pid}")).await;

    // users::clear_profile (admin).
    ok_json(
        &w,
        Method::PATCH,
        "/api/users/me",
        &tok,
        json!({ "displayName": "Sam Rude", "bio": "an offensive bio" }),
    )
    .await;
    exec(
        &w,
        &format!("UPDATE users SET avatar_ext = 'png', banner_ext = 'jpg' WHERE id = '{uid}'"),
    )
    .await;
    let b = w.block("/u/sam").await;
    assert!(
        b.contains("an offensive bio") && b.contains("Sam Rude"),
        "{b}"
    );
    assert!(b.contains("/media/banners/"), "{b}");
    let rid = report(&w, &other, "user", &uid).await;
    resolve(&w, &admin, &rid, "clearProfile").await;
    let b = w.block("/u/sam").await;
    assert!(!b.contains("offensive") && !b.contains("Rude"), "{b}");
    assert!(!b.contains("/media/"), "{b}");
    assert!(
        b.contains("<title>sam (@sam) · Pixelforge Arcade</title>"),
        "{b}"
    );
}

// ---------------------------------------------------------------------------
// Posts
// ---------------------------------------------------------------------------

#[tokio::test]
async fn post_previews_and_hidden_attachments() {
    let w = web_app().await;
    let (tok, uid) = w.register("sam").await;
    display_name(&w, &tok, "Sam").await;
    exec(
        &w,
        &format!("UPDATE users SET avatar_ext = 'png', avatar_version = 3 WHERE id = '{uid}'"),
    )
    .await;

    // A 300-character body with newlines.
    let body: String = (0..6)
        .map(|i| format!("{}{}", char::from(b'a' + i), "x".repeat(48)))
        .collect::<Vec<_>>()
        .join("\n");
    assert_eq!(body.chars().count(), 299);
    let body = format!("{body}!");
    let pid = post(&w, &tok, json!({ "body": body })).await;
    let b = w.block(&format!("/p/{pid}")).await;
    let want_d: String = body.replace('\n', " ").chars().take(199).collect();
    assert!(
        b.contains(&format!(
            r#"<meta name="description" content="{}…" />"#,
            want_d.trim_end()
        )),
        "{b}"
    );
    assert!(b.contains("<title>Post by Sam (@sam) · Pixelforge Arcade</title>"));
    assert!(b.contains(r#"<meta property="og:type" content="article" />"#));
    assert!(b.contains(&format!(r#"href="{ORIGIN}/p/{pid}""#)));
    // No attachment: the author's avatar, summary card.
    let avatar = format!("{ORIGIN}/media/avatars/{uid}.png?v=3");
    assert!(b.contains(&format!(
        r#"<meta property="og:image" content="{avatar}" />"#
    )));
    assert!(b.contains(r#"<meta property="og:image:alt" content="Sam" />"#));
    assert!(b.contains(r#"<meta name="twitter:card" content="summary" />"#));
    let desc_line = b.lines().nth(1).unwrap();
    assert_eq!(
        desc_line
            .split("content=\"")
            .nth(1)
            .unwrap()
            .trim_end_matches("\" />")
            .chars()
            .count(),
        200
    );

    // An attached published game: its thumbnail, large.
    let gid = game(&w, &tok, "Attached Hit", "", true).await;
    thumb(&w, &gid, 1).await;
    let pg = post(&w, &tok, json!({ "body": "play it", "gameId": gid })).await;
    let b = w.block(&format!("/p/{pg}")).await;
    let gthumb = format!("{ORIGIN}/media/thumbnails/{gid}.png?v=1");
    assert!(b.contains(&format!(
        r#"<meta property="og:image" content="{gthumb}" />"#
    )));
    assert!(b.contains(r#"<meta property="og:image:alt" content="Attached Hit" />"#));
    assert!(b.contains(r#"content="summary_large_image""#));
    // Unpublished: the avatar, and the game's title appears nowhere.
    patch_game(&w, &tok, &gid, json!({ "published": false })).await;
    let r = w.page(&format!("/p/{pg}")).await;
    assert!(!r.text().contains("Attached Hit"));
    assert!(!r.text().contains(&gid));
    assert!(r.text().contains(&avatar));
    assert!(r.text().contains(r#"content="summary""#));

    // An attached collection: its first cover; private → the avatar, no title.
    let g2 = game(&w, &tok, "Cover Star", "", true).await;
    thumb(&w, &g2, 4).await;
    let cid = collection(&w, &tok, "Best Of", "public", &[&g2]).await;
    let pc = post(&w, &tok, json!({ "body": "my list", "collectionId": cid })).await;
    let b = w.block(&format!("/p/{pc}")).await;
    assert!(
        b.contains(&format!("{ORIGIN}/media/thumbnails/{g2}.png?v=4")),
        "{b}"
    );
    assert!(b.contains(r#"<meta property="og:image:alt" content="Best Of" />"#));
    ok_json(
        &w,
        Method::PATCH,
        &format!("/api/collections/{cid}"),
        &tok,
        json!({ "visibility": "private" }),
    )
    .await;
    let r = w.page(&format!("/p/{pc}")).await;
    assert!(!r.text().contains("Best Of"));
    assert!(!r.text().contains(&g2));
    assert!(r.text().contains(&avatar));

    // No avatar either: no image at all.
    exec(&w, "UPDATE users SET avatar_ext = NULL").await;
    w.state.previews.clear();
    let b = w.block(&format!("/p/{pc}")).await;
    assert!(!b.contains("image"), "{b}");
    assert!(b.contains(r#"content="summary""#));
}

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

#[tokio::test]
async fn collection_cover_skips_unpublished_games() {
    let w = web_app().await;
    let (tok, _) = w.register("sam").await;
    display_name(&w, &tok, "Sam").await;
    let first = game(&w, &tok, "First", "", true).await;
    let no_thumb = game(&w, &tok, "No Thumb", "", true).await;
    let second = game(&w, &tok, "Second", "", true).await;
    thumb(&w, &first, 1).await;
    thumb(&w, &second, 2).await;
    let cid = collection(
        &w,
        &tok,
        "Weekend Picks",
        "public",
        &[&first, &no_thumb, &second],
    )
    .await;
    let b = w.block(&format!("/c/{cid}")).await;
    assert!(b.contains("<title>Weekend Picks · Pixelforge Arcade</title>"));
    assert!(b.contains(
        r#"<meta name="description" content="A collection by Sam on Pixelforge Arcade." />"#
    ));
    assert!(
        b.contains(&format!("{ORIGIN}/media/thumbnails/{first}.png?v=1")),
        "{b}"
    );
    assert!(b.contains(r#"<meta property="og:image:alt" content="Weekend Picks" />"#));
    assert!(b.contains(&format!(
        r#"<link rel="canonical" href="{ORIGIN}/c/{cid}" />"#
    )));

    patch_game(&w, &tok, &first, json!({ "published": false })).await;
    let r = w.page(&format!("/c/{cid}")).await;
    assert!(
        r.text()
            .contains(&format!("{ORIGIN}/media/thumbnails/{second}.png?v=2"))
    );
    assert!(!r.text().contains(&first));

    set_text(
        &w,
        "collections",
        "description",
        &cid,
        "Short \u{202E}games\nfor a weekend",
    )
    .await;
    w.state.previews.clear();
    let b = w.block(&format!("/c/{cid}")).await;
    assert!(
        b.contains(r#"<meta name="description" content="Short games for a weekend" />"#),
        "{b}"
    );
}

// ---------------------------------------------------------------------------
// Profiles
// ---------------------------------------------------------------------------

#[tokio::test]
async fn profile_images_sections_and_fallbacks() {
    let w = web_app().await;
    let (tok, uid) = w.register("Mia").await;
    display_name(&w, &tok, "Mia R").await;

    // Neither banner nor avatar.
    let b = w.block("/u/mia").await;
    assert!(
        b.contains("<title>Mia R (@Mia) · Pixelforge Arcade</title>"),
        "{b}"
    );
    assert!(b.contains(
        r#"<meta name="description" content="Mia R on Pixelforge Arcade: games, posts and collections." />"#
    ));
    assert!(b.contains(r#"<meta property="og:type" content="profile" />"#));
    assert!(b.contains(&format!(
        r#"<link rel="canonical" href="{ORIGIN}/u/Mia" />"#
    )));
    assert!(!b.contains("image"), "{b}");
    assert!(b.contains(r#"content="summary""#));

    // Avatar only: summary card.
    exec(
        &w,
        &format!("UPDATE users SET avatar_ext = 'webp', avatar_version = 2 WHERE id = '{uid}'"),
    )
    .await;
    w.state.previews.clear();
    let b = w.block("/u/mia").await;
    assert!(b.contains(&format!(
        r#"<meta property="og:image" content="{ORIGIN}/media/avatars/{uid}.webp?v=2" />"#
    )));
    assert!(b.contains(r#"<meta property="og:image:alt" content="Mia R" />"#));
    assert!(b.contains(r#"<meta name="twitter:card" content="summary" />"#));

    // A banner wins, large.
    exec(
        &w,
        &format!("UPDATE users SET banner_ext = 'jpg', banner_version = 5 WHERE id = '{uid}'"),
    )
    .await;
    ok_json(
        &w,
        Method::PATCH,
        "/api/users/me",
        &tok,
        json!({ "bio": "Making tiny\n\ngames." }),
    )
    .await;
    w.state.previews.clear();
    let b = w.block("/u/mia/").await;
    assert!(b.contains(&format!(
        r#"<meta property="og:image" content="{ORIGIN}/media/banners/{uid}.jpg?v=5" />"#
    )));
    assert!(b.contains(r#"<meta property="og:image:alt" content="Mia R&#39;s banner" />"#));
    assert!(b.contains(r#"<meta name="twitter:card" content="summary_large_image" />"#));
    assert!(b.contains(r#"<meta name="description" content="Making tiny games." />"#));

    // Sections: stored username case, lowercase section.
    let b = w.block("/u/MIA/Posts").await;
    assert!(b.contains(&format!(
        r#"<meta property="og:url" content="{ORIGIN}/u/Mia/posts" />"#
    )));
    for section in ["games", "screenshots", "collections"] {
        let b = w.block(&format!("/u/mia/{section}/")).await;
        assert!(b.contains(&format!("{ORIGIN}/u/Mia/{section}\"")), "{b}");
    }
    w.assert_default("/u/mia/followers").await;
    w.assert_default("/u/mia/following").await;
    w.assert_default("/u/mi").await;
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

#[tokio::test]
async fn tag_previews() {
    let w = web_app().await;
    let (tok, _) = w.register("sam").await;
    let mut ids = Vec::new();
    for (i, title) in ["Old Puzzle", "Mid Puzzle", "New Puzzle", "Plain Puzzle"]
        .iter()
        .enumerate()
    {
        let gid = game(&w, &tok, title, "puzzle", true).await;
        exec(
            &w,
            &format!(
                "UPDATE games SET created_at = '2026-01-0{}T00:00:00.000Z' WHERE id = '{gid}'",
                i + 1
            ),
        )
        .await;
        ids.push(gid);
    }
    thumb(&w, &ids[0], 1).await;
    thumb(&w, &ids[1], 1).await;
    thumb(&w, &ids[2], 1).await;
    // ids[3] is newest but has no thumbnail; make "New Puzzle" lose its publish.
    patch_game(&w, &tok, &ids[2], json!({ "published": false })).await;
    // A newer unpublished game with a thumbnail is skipped.
    let hidden = game(&w, &tok, "Hidden Puzzle", "puzzle", false).await;
    thumb(&w, &hidden, 1).await;

    let b = w.block("/tags/Puzzle").await;
    assert!(
        b.contains("<title>#puzzle · Pixelforge Arcade</title>"),
        "{b}"
    );
    assert!(b.contains(
        r#"<meta name="description" content="3 games tagged #puzzle on Pixelforge Arcade." />"#
    ));
    assert!(b.contains(&format!(
        r#"<meta property="og:image" content="{ORIGIN}/media/thumbnails/{}.png?v=1" />"#,
        ids[1]
    )));
    assert!(b.contains(r#"<meta property="og:image:alt" content="Mid Puzzle" />"#));
    assert!(b.contains(&format!(
        r#"<link rel="canonical" href="{ORIGIN}/tags/puzzle" />"#
    )));
    assert!(!b.contains("Hidden Puzzle"));

    game(&w, &tok, "Solo", "solo", true).await;
    let b = w.block("/tags/solo/").await;
    assert!(
        b.contains("1 game tagged #solo on Pixelforge Arcade."),
        "{b}"
    );
    assert!(!b.contains("image"), "{b}");

    game(&w, &tok, "Slash", "a/b, tower defense, c++, é", true).await;
    let b = w.block("/tags/a%2Fb").await;
    assert!(b.contains(&format!(r#"href="{ORIGIN}/tags/a%2Fb""#)), "{b}");
    assert!(b.contains("<title>#a/b · "));
    let b = w.block("/tags/Tower%20Defense").await;
    assert!(
        b.contains(&format!(r#"href="{ORIGIN}/tags/tower%20defense""#)),
        "{b}"
    );
    let b = w.block("/tags/c%2B%2B").await;
    assert!(
        b.contains(&format!(r#"href="{ORIGIN}/tags/c%2B%2B""#)),
        "{b}"
    );
    let b = w.block("/tags/%C3%A9").await;
    assert!(
        b.contains(&format!(r#"href="{ORIGIN}/tags/%C3%A9""#)),
        "{b}"
    );

    // Thousands separators.
    let uid: String = sqlx::query_scalar("SELECT id FROM users WHERE username = 'sam'")
        .fetch_one(&w.state.db)
        .await
        .unwrap();
    exec(
        &w,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 1233) \
             INSERT INTO games (id, owner_id, title, description, entry, width, height, \
               created_at, updated_at, published, actions_json, controls_hint) \
             SELECT 'm' || i, '{uid}', 'M' || i, '', 'main.js', 1, 1, \
               '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z', 1, '[]', '' FROM n"
        ),
    )
    .await;
    exec(
        &w,
        "INSERT INTO game_tags (game_id, tag, position) SELECT id, 'many', 0 FROM games \
         WHERE id LIKE 'm%'",
    )
    .await;
    let b = w.block("/tags/many").await;
    assert!(
        b.contains("1,234 games tagged #many on Pixelforge Arcade."),
        "{b}"
    );

    w.assert_default("/tags/nosuchtag").await;
    w.assert_default(&format!("/tags/{}", "t".repeat(25))).await;
    w.assert_default("/tags").await;
}

/// Review 15 L4: a tag ending in `.map` is a tag page (with its preview), not a source map.
#[tokio::test]
async fn tag_ending_in_map_is_previewed() {
    let w = web_app().await;
    let (tok, _) = w.register("sam").await;
    game(&w, &tok, "Atlas", "road.map, mind.map", true).await;
    for (uri, tag) in [
        ("/tags/road.map", "road.map"),
        ("/tags/Mind.Map", "mind.map"),
        ("/tags/road%2Emap", "road.map"),
    ] {
        let b = w.block(uri).await;
        assert!(
            b.contains(&format!("<title>#{tag} · Pixelforge Arcade</title>")),
            "{b}"
        );
        assert!(
            b.contains(&format!(
                r#"<link rel="canonical" href="{ORIGIN}/tags/{tag}" />"#
            )),
            "{b}"
        );
    }
    w.assert_default("/tags/nothing.map").await;
    w.assert_default("/u/someone.map").await;
    // Real source maps are still 404.
    for uri in ["/assets/app.js.map", "/app.js.map"] {
        let r = w.get(uri, None).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND, "{uri}");
    }
}

// ---------------------------------------------------------------------------
// Escaping and injection attempts
// ---------------------------------------------------------------------------

fn assert_inert(b: &str) {
    for bad in ["<script", "<style", "<base", "http-equiv", "<!--", "-->"] {
        assert!(!b.to_ascii_lowercase().contains(bad), "{bad} in {b}");
    }
    for l in b.lines() {
        // Values never break out of their double-quoted attribute.
        assert_eq!(l.matches('"').count() % 2, 0, "{l}");
        assert!(!l.contains('\''), "{l}");
        assert!(
            l.starts_with("    <title>") && l.ends_with("</title>")
                || l.starts_with("    <meta ") && l.ends_with(" />")
                || l.starts_with("    <link rel=\"canonical\" ") && l.ends_with(" />"),
            "{l}"
        );
        // Exactly one tag per line.
        assert_eq!(
            l.matches('<').count(),
            if l.contains("<title>") { 2 } else { 1 },
            "{l}"
        );
    }
}

#[tokio::test]
async fn escaping_and_injection_attempts() {
    let w = web_app().await;
    let (tok, uid) = w.register("sam").await;
    display_name(&w, &tok, "\"><script>x</script>").await;
    let gid = game(&w, &tok, "<b>\"Tom & Jerry's\"</b>", "", true).await;
    thumb(&w, &gid, 1).await;
    patch_game(
        &w,
        &tok,
        &gid,
        json!({ "description": "evil\u{202E}txt\nline\u{2028}two\u{200B}\u{2066}end" }),
    )
    .await;
    let b = w.block(&format!("/games/{gid}")).await;
    assert!(b.contains(
        "<title>&lt;b&gt;&quot;Tom &amp; Jerry&#39;s&quot;&lt;/b&gt; · Pixelforge Arcade</title>"
    ));
    assert!(b.contains(
        r#"<meta property="og:image:alt" content="&lt;b&gt;&quot;Tom &amp; Jerry&#39;s&quot;&lt;/b&gt;" />"#
    ));
    assert!(b.contains(r#"<meta name="description" content="evil txt line two end" />"#));
    assert!(!b.contains('\u{202E}') && !b.contains('\u{2066}') && !b.contains('\u{200B}'));
    assert_inert(&b);

    let g2 = game(
        &w,
        &tok,
        "--> </title><script>alert(1)</script><!--",
        "",
        true,
    )
    .await;
    patch_game(&w, &tok, &g2, json!({ "description": "" })).await;
    let b = w.block(&format!("/games/{g2}")).await;
    assert!(b.contains(
        "<title>--&gt; &lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;!-- · Pixelforge Arcade</title>"
    ), "{b}");
    // The display name is escaped in the fallback description.
    assert!(
        b.contains("A game by &quot;&gt;&lt;script&gt;x&lt;/script&gt; on Pixelforge Arcade."),
        "{b}"
    );
    assert_inert(&b);

    // Bidi in a profile and in a post.
    set_text(&w, "users", "display_name", &uid, "Ev\u{202E}il' onload=x").await;
    set_text(&w, "users", "bio", &uid, "a\u{0007}b\u{FEFF}c \"q\"").await;
    w.state.previews.clear();
    let b = w.block("/u/sam").await;
    assert!(
        b.contains("<title>Ev il&#39; onload=x (@sam) · Pixelforge Arcade</title>"),
        "{b}"
    );
    assert!(b.contains(r#"content="a b c &quot;q&quot;""#), "{b}");
    let pid = post(&w, &tok, json!({ "body": "placeholder" })).await;
    set_text(
        &w,
        "posts",
        "body",
        &pid,
        "</title><style>*{}</style>\u{202E}",
    )
    .await;
    let b = w.block(&format!("/p/{pid}")).await;
    assert!(
        b.contains(
            r#"<meta name="description" content="&lt;/title&gt;&lt;style&gt;*{}&lt;/style&gt;" />"#
        ),
        "{b}"
    );
    // `onload=x` sits inside a quoted value, escaped; no raw quote can close it.
    assert!(!b.contains("' onload"), "{b}");
    for l in b.lines() {
        assert_eq!(l.matches('"').count() % 2, 0, "{l}");
    }
}

// ---------------------------------------------------------------------------
// Without PUBLIC_ORIGIN, without markers
// ---------------------------------------------------------------------------

#[tokio::test]
async fn no_origin_means_no_urls_or_images() {
    let w = web_app_with(&fixture(), None, false).await;
    let (tok, _) = w.register("sam").await;
    let gid = game(&w, &tok, "Space Dodge", "", true).await;
    thumb(&w, &gid, 1).await;
    // A forged Host is never used.
    let r = w
        .send(
            Method::GET,
            &format!("/games/{gid}"),
            None,
            None,
            vec![],
            &[
                ("host", "evil.example"),
                ("x-forwarded-host", "evil.example"),
                ("x-forwarded-proto", "https"),
            ],
        )
        .await;
    let text = r.text();
    assert!(!text.contains("evil"));
    let b = w.block(&format!("/games/{gid}")).await;
    assert!(b.contains("<title>Space Dodge · Pixelforge Arcade</title>"));
    assert!(b.contains(r#"<meta property="og:description" content="Space Dodge description" />"#));
    for absent in [
        "canonical",
        "og:url",
        "og:image",
        "twitter:image",
        "http",
        "/media/",
    ] {
        assert!(!b.contains(absent), "{absent}: {b}");
    }
    assert!(b.contains(r#"<meta name="twitter:card" content="summary" />"#));
    assert_eq!(b.lines().count(), 9);
}

#[tokio::test]
async fn templates_without_markers_are_never_modified() {
    let half_open = fixture().replace("<!-- /pf:meta -->", "");
    let reversed = format!("{HEAD_PREFIX}<!-- /pf:meta --><!-- pf:meta -->{TAIL}");
    for index in [
        "<!doctype html><html><head><title>SPA</title></head><body></body></html>".to_string(),
        half_open,
        reversed,
    ] {
        let w = web_app_with(&index, Some(ORIGIN), false).await;
        let (tok, _) = w.register("sam").await;
        let gid = game(&w, &tok, "Space Dodge", "puzzle", true).await;
        let pid = post(&w, &tok, json!({ "body": "hi" })).await;
        for path in [
            format!("/games/{gid}"),
            "/u/sam".to_string(),
            format!("/p/{pid}"),
            "/tags/puzzle".to_string(),
            "/".to_string(),
        ] {
            let r = w.page(&path).await;
            assert_eq!(r.text(), index, "{path}");
            assert!(!r.header("last-modified").is_empty(), "{path}");
        }
        // Nothing was even looked up.
        assert!(w.state.previews.is_empty());
    }
}

// ---------------------------------------------------------------------------
// Headers, HEAD, other SPA paths, template reload
// ---------------------------------------------------------------------------

#[tokio::test]
async fn injected_headers_head_and_other_paths() {
    let w = web_app().await;
    let (tok, _) = w.register("sam").await;
    let gid = game(&w, &tok, "Space Dodge", "", true).await;
    let uri = format!("/games/{gid}");

    let r = w.page(&uri).await;
    assert_eq!(r.header("content-type"), "text/html; charset=utf-8");
    assert_eq!(r.header("cache-control"), "no-cache");
    assert!(
        r.header("vary")
            .to_ascii_lowercase()
            .contains("accept-encoding")
    );
    assert!(r.headers.get("last-modified").is_none());
    assert!(r.headers.get("etag").is_none());
    let full = r.body.clone();

    // Validators don't apply: always the fresh page.
    let r = w
        .send(
            Method::GET,
            &uri,
            None,
            None,
            vec![],
            &[
                ("if-modified-since", "Fri, 01 Jan 2100 00:00:00 GMT"),
                ("if-none-match", "*"),
            ],
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.body, full);

    let gz = w
        .send(
            Method::GET,
            &uri,
            None,
            None,
            vec![],
            &[("accept-encoding", "gzip")],
        )
        .await;
    assert_eq!(gz.status, StatusCode::OK);
    assert_eq!(gz.header("content-encoding"), "gzip");
    assert_eq!(&gz.body[..2], &[0x1f, 0x8b]);
    assert!(gz.headers.get("last-modified").is_none());

    let head = w.send(Method::HEAD, &uri, None, None, vec![], &[]).await;
    assert_eq!(head.status, StatusCode::OK);
    assert!(head.body.is_empty());
    assert_eq!(head.header("content-length"), full.len().to_string());
    assert_eq!(head.header("content-type"), "text/html; charset=utf-8");
    assert_eq!(head.header("cache-control"), "no-cache");
    assert!(head.headers.get("last-modified").is_none());

    // Unchanged paths.
    for path in ["/", "/index.html", "/browse", "/games", "/u", "/settings/"] {
        w.assert_default(path).await;
    }
    let r = w.page("/favicon.svg").await;
    assert!(r.text().starts_with("<svg"));
    assert!(r.header("content-type").starts_with("image/svg+xml"));
    let r = w.get("/assets/app.js", None).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.text(), "console.log(1)");
    let r = w.get("/assets/missing.js", None).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    assert_eq!(r.header("cache-control"), "no-store");
    let r = w.get("/x.map", None).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    // Review 15 L4: below the root, a `.map` path that is no real file is a client route
    // (`/games/{id}.map` resolves no game, so it is the plain page).
    w.assert_default(&format!("/games/{gid}.map")).await;
    // Backend routes still win.
    let r = w.get(&format!("/games/{gid}/files/main.js"), None).await;
    assert_eq!(r.status, StatusCode::OK);
    let r = w.get("/api/nope", None).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    // A preview query string is ignored.
    let r = w.page(&format!("{uri}?comment=x&utm=1")).await;
    assert_eq!(r.body, full);
}

#[tokio::test]
async fn template_is_reloaded_when_the_file_changes() {
    let w = web_app().await;
    let (tok, _) = w.register("sam").await;
    let gid = game(&w, &tok, "Space Dodge", "", true).await;
    let uri = format!("/games/{gid}");
    assert!(w.block(&uri).await.contains("Space Dodge"));

    let path = w.web.join("index.html");
    let later = SystemTime::now() + Duration::from_secs(120);
    let new_tail = TAIL.replace("/assets/app.js", "/assets/app-v2.js");
    std::fs::write(&path, format!("{HEAD_PREFIX}{META_BLOCK}{new_tail}")).unwrap();
    std::fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(later)
        .unwrap();
    let r = w.page(&uri).await;
    let text = r.text();
    assert!(text.contains("/assets/app-v2.js"), "{text}");
    assert!(text.contains("<title>Space Dodge · Pixelforge Arcade</title>"));

    // Markers removed by a deploy: previews stop, the file is served unchanged.
    let plain = "<!doctype html><html><head><title>Old build</title></head></html>";
    std::fs::write(&path, plain).unwrap();
    std::fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(later + Duration::from_secs(60))
        .unwrap();
    assert_eq!(w.page(&uri).await.text(), plain);

    // index.html missing: the old 404 path.
    std::fs::remove_file(&path).unwrap();
    let r = w.get(&uri, None).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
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
    games: u32,
    /// Extra tags per game from `tag1`..`tag199` (`tag0` is on every 10th game, `rare` on 10).
    tags: u32,
    collections: u32,
    posts: u32,
}

/// Users (1 in 5 with a banner, 1 in 3 with an avatar), games (1 in 5 unpublished, 6 in 7
/// with a thumbnail), tags, collections (1 in 4 private, 10 games each) and posts (game and
/// collection attachments), then `ANALYZE`.
async fn populate(db: &sqlx::SqlitePool, sc: Scale) {
    let Scale {
        users,
        games,
        tags,
        collections,
        posts,
    } = sc;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO users (id, username, username_lower, email, email_lower, password_hash, \
               display_name, bio, avatar_ext, banner_ext, created_at) \
             SELECT printf('u%06d', i), printf('User%d', i), printf('user%d', i), \
                    printf('e%d', i), printf('e%d', i), 'h', printf('Player %d', i), \
                    CASE WHEN i % 2 = 0 THEN 'I make games.' ELSE '' END, \
                    CASE WHEN i % 3 = 0 THEN 'png' END, \
                    CASE WHEN i % 5 = 0 THEN 'jpg' END, \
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
               created_at, updated_at, first_published_at, published, plays, \
               actions_json, controls_hint, thumbnail_ext, thumbnail_version) \
             SELECT 'g' || i, printf('u%06d', i % {users}), printf('Game %d', i), \
                    CASE WHEN i % 3 = 0 THEN '' ELSE 'A fine game.' END, \
                    'main.js', 800, 600, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    CASE WHEN i % 5 = 0 THEN 0 ELSE 1 END, i % 97, '[]', '', \
                    CASE WHEN i % 7 = 0 THEN NULL ELSE 'png' END, 1 FROM n",
            games - 1
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT OR IGNORE INTO game_tags (game_id, tag, position) \
             SELECT 'g' || i, 'tag0', 0 FROM n WHERE i % 10 = 3",
            games - 1
        ),
    )
    .await;
    if tags > 0 {
        exec_db(
            db,
            &format!(
                "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {g1}), \
                   k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < {k1}) \
                 INSERT OR IGNORE INTO game_tags (game_id, tag, position) \
                 SELECT 'g' || i, 'tag' || (1 + (i * 7 + j * 29) % 199), j + 1 \
                 FROM n JOIN k",
                g1 = games - 1,
                k1 = tags - 1
            ),
        )
        .await;
    }
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 9) \
             INSERT OR IGNORE INTO game_tags (game_id, tag, position) \
             SELECT 'g' || (7 + i * ({games} / 10)), 'rare', 99 FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO collections (id, owner_id, title, description, visibility, created_at, \
               updated_at) \
             SELECT 'c' || i, printf('u%06d', i % {users}), printf('Collection %d', i), '', \
                    CASE WHEN i % 4 = 0 THEN 'private' ELSE 'public' END, \
                    '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z' FROM n",
            collections - 1
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {c1}), \
               k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 9) \
             INSERT OR IGNORE INTO collection_games (collection_id, game_id, position, added_at) \
             SELECT 'c' || i, 'g' || ((i * 37 + j * 1009) % {games}), j, \
                    '2026-01-01T00:00:00.000Z' \
             FROM n JOIN k",
            c1 = collections - 1
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO posts (id, author_id, body, attachment_type, game_id, collection_id, \
               created_at) \
             SELECT 'p' || i, printf('u%06d', i % {users}), 'hello ' || i, \
                    CASE WHEN i % 10 = 9 THEN NULL WHEN i % 2 = 0 THEN 'game' \
                      ELSE 'collection' END, \
                    CASE WHEN i % 10 <> 9 AND i % 2 = 0 THEN 'g' || ((i / 2) % {games}) END, \
                    CASE WHEN i % 10 <> 9 AND i % 2 = 1 \
                      THEN 'c' || ((i / 2) % {collections}) END, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-04-01', '+' || i || ' seconds') \
             FROM n",
            posts - 1
        ),
    )
    .await;
    analyze_full(db).await;
}

async fn count(t: &TestApp, sql: &str) -> i64 {
    sqlx::query_scalar(sql)
        .fetch_one(&t.state.db)
        .await
        .unwrap()
}

fn no_scan(plan: &[String], label: &str) {
    assert!(!has(plan, |d| d.starts_with("SCAN")), "{label}: {plan:?}");
}

fn only_order_by_temp(plan: &[String], label: &str) {
    assert!(
        !has(plan, |d| d.contains("TEMP B-TREE")
            && !d.ends_with("ORDER BY")),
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

const GAMES_PK: &str = "SEARCH g USING INDEX sqlite_autoindex_games_1 (id=?)";
const USERS_PK: &str = "SEARCH u USING INDEX sqlite_autoindex_users_1 (id=?)";

/// With `ANALYZE` (STAT4 when compiled in) statistics present, each F041 statement searches
/// its driving table through the named index and never scans, on a connection opened after
/// `ANALYZE` and on one opened (and used) before.
#[tokio::test]
async fn f041_query_plans_with_statistics() {
    use webgame_server::previews::*;
    let t = setup().await;
    let db = &t.state.db;
    let mut stale = stats_conn(&t).await;
    let _: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
        .fetch_one(&mut stale)
        .await
        .unwrap();
    populate(
        db,
        Scale {
            users: 5000,
            games: 30000,
            tags: 0,
            collections: 20000,
            posts: 30000,
        },
    )
    .await;
    let mut fresh = stats_conn(&t).await;
    let stat1: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_stat1")
        .fetch_one(&mut fresh)
        .await
        .unwrap();
    assert!(stat1 > 0, "statistics present");
    let stat4: i64 = sqlx::query_scalar("SELECT sqlite_compileoption_used('ENABLE_STAT4')")
        .fetch_one(&mut fresh)
        .await
        .unwrap();
    if stat4 == 1 {
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_stat4")
            .fetch_one(&mut fresh)
            .await
            .unwrap();
        assert!(n > 0, "STAT4 samples present");
    }
    assert!(count(&t, "SELECT COUNT(*) FROM collection_games").await >= 190_000);
    let top = count(&t, "SELECT COUNT(*) FROM game_tags WHERE tag = 'tag0'").await;
    assert_eq!(top, 3000);
    assert!(
        count(
            &t,
            "SELECT COUNT(*) FROM users WHERE banner_ext IS NOT NULL"
        )
        .await
            >= 1000
    );

    for (when, conn) in [("after", &mut fresh), ("before", &mut stale)] {
        for gid in ["g1", "g5", "nothing"] {
            let label = format!("game {gid}, opened {when}");
            let plan = plan_of(conn, GAME_PREVIEW_SQL, &[B::S(gid)]).await;
            exact(&plan, GAMES_PK, &label);
            exact(&plan, USERS_PK, &label);
            no_scan(&plan, &label);
            temp_free(&plan, &label);
        }
        for name in ["user1", "user5", "nobody"] {
            let label = format!("profile {name}, opened {when}");
            let plan = plan_of(conn, PROFILE_PREVIEW_SQL, &[B::S(name)]).await;
            exact(
                &plan,
                "SEARCH u USING INDEX sqlite_autoindex_users_2 (username_lower=?)",
                &label,
            );
            no_scan(&plan, &label);
            temp_free(&plan, &label);
        }
        for pid in ["p1", "p2", "p9", "nothing"] {
            let label = format!("post {pid}, opened {when}");
            let plan = plan_of(conn, POST_PREVIEW_SQL, &[B::S(pid)]).await;
            exact(
                &plan,
                "SEARCH p USING INDEX sqlite_autoindex_posts_1 (id=?)",
                &label,
            );
            exact(&plan, USERS_PK, &label);
            no_scan(&plan, &label);
            temp_free(&plan, &label);
        }
        for cid in ["c0", "c1", "nothing"] {
            let label = format!("collection {cid}, opened {when}");
            let plan = plan_of(conn, COLLECTION_PREVIEW_SQL, &[B::S(cid)]).await;
            exact(
                &plan,
                "SEARCH c USING INDEX sqlite_autoindex_collections_1 (id=?)",
                &label,
            );
            exact(&plan, USERS_PK, &label);
            no_scan(&plan, &label);
            temp_free(&plan, &label);

            let label = format!("cover {cid}, opened {when}");
            let plan = plan_of(conn, COLLECTION_COVER_SQL, &[B::S(cid)]).await;
            exact(
                &plan,
                "SEARCH cg USING INDEX idx_collection_games_order (collection_id=?)",
                &label,
            );
            exact(&plan, GAMES_PK, &label);
            no_scan(&plan, &label);
            only_order_by_temp(&plan, &label);
        }
        for tag in ["tag0", "rare", "nothing"] {
            let label = format!("tag image {tag}, opened {when}");
            let plan = plan_of(conn, TAG_IMAGE_SQL, &[B::S(tag)]).await;
            exact(
                &plan,
                "SEARCH t USING COVERING INDEX idx_game_tags_tag_game (tag=?)",
                &label,
            );
            exact(&plan, GAMES_PK, &label);
            no_scan(&plan, &label);
            only_order_by_temp(&plan, &label);
        }
    }

    // The statements agree with a plain reading of the rules.
    let mut conn = stats_conn(&t).await;
    for cid in ["c1", "c2", "c3", "c5"] {
        let want: Option<String> = sqlx::query_scalar(
            "SELECT g.id FROM collection_games cg JOIN games g ON g.id = cg.game_id \
             WHERE cg.collection_id = ? AND g.published = 1 AND g.thumbnail_ext IS NOT NULL \
             ORDER BY cg.position, cg.added_at, cg.game_id LIMIT 1",
        )
        .bind(cid)
        .fetch_optional(&mut conn)
        .await
        .unwrap();
        let got: Option<String> = sqlx::query_scalar(COLLECTION_COVER_SQL)
            .bind(cid)
            .fetch_optional(&mut conn)
            .await
            .unwrap();
        assert_eq!(got, want, "{cid}");
    }
    for tag in ["tag0", "rare"] {
        let want: Option<String> = sqlx::query_scalar(
            "SELECT g.id FROM games g JOIN game_tags t ON t.game_id = g.id \
             WHERE t.tag = ? AND g.published = 1 AND g.thumbnail_ext IS NOT NULL \
             ORDER BY g.created_at DESC, g.id LIMIT 1",
        )
        .bind(tag)
        .fetch_optional(&mut conn)
        .await
        .unwrap();
        let got: Option<String> = sqlx::query_scalar(TAG_IMAGE_SQL)
            .bind(tag)
            .fetch_optional(&mut conn)
            .await
            .unwrap();
        assert_eq!(got, want, "{tag}");
        assert!(got.is_some());
    }
    let hidden: Option<String> = sqlx::query_scalar(GAME_PREVIEW_SQL)
        .bind("g5")
        .fetch_optional(&mut conn)
        .await
        .unwrap();
    assert_eq!(hidden, None, "g5 is unpublished");
    let private: Option<String> = sqlx::query_scalar(COLLECTION_PREVIEW_SQL)
        .bind("c0")
        .fetch_optional(&mut conn)
        .await
        .unwrap();
    assert_eq!(private, None, "c0 is private");
}

/// Times `runs` GETs of `uri`; `cold` clears the preview cache before each. Returns the mean
/// and the last body.
async fn time_page(
    router: &axum::Router,
    state: &webgame_server::AppState,
    uri: &str,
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
        let start = Instant::now();
        let res = router
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .uri(uri)
                    .body(axum::body::Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK, "{uri}");
        let body = res.into_body().collect().await.unwrap().to_bytes();
        total += start.elapsed();
        last = String::from_utf8(body.to_vec()).unwrap();
    }
    (total / runs, last)
}

/// F041 cost at the F036 scale (20,000 users, 30,000 games with 8 tags each, 40,000
/// collections with 10 games each, 300,000 posts), with statistics present. Each end-to-end
/// `GET` must average under 1 s, cold (cache cleared before every run) and warm. Run on
/// demand: `cargo test --release --test f041 -- --ignored --nocapture f041_cost`.
#[tokio::test]
#[ignore]
async fn f041_cost() {
    let budget = Duration::from_secs(1);
    let web_dir = test_dir();
    std::fs::write(web_dir.path().join("index.html"), fixture()).unwrap();
    let dist = web_dir.path().to_path_buf();
    let t = setup_with(move |c| {
        c.web_dist = Some(dist);
        c.public_origin = Some(ORIGIN.into());
    })
    .await;
    let start = Instant::now();
    populate(
        &t.state.db,
        Scale {
            users: 20000,
            games: 30000,
            tags: 8,
            collections: 40000,
            posts: 300000,
        },
    )
    .await;
    println!("populate + ANALYZE: {:?}", start.elapsed());
    println!(
        "collection_games rows: {}, tag0 games: {}, rare games: {}, posts: {}",
        count(&t, "SELECT COUNT(*) FROM collection_games").await,
        count(&t, "SELECT COUNT(*) FROM game_tags WHERE tag = 'tag0'").await,
        count(&t, "SELECT COUNT(*) FROM game_tags WHERE tag = 'rare'").await,
        count(&t, "SELECT COUNT(*) FROM posts").await,
    );

    // A server start after the statistics exist, with a real snapshot TTL (the tags snapshot
    // is built at startup, as in production).
    let mut config = (*t.state.config).clone();
    config.creators_ttl = Duration::from_secs(300);
    let state = webgame_server::AppState::new(config).await.unwrap();
    let router = webgame_server::app(state.clone());

    let runs = 20;
    // g1: published, thumbnail; User5: banner; p3: collection c1 (public); c1; tags.
    for (label, uri, expect) in [
        ("game", "/games/g1", "<title>Game 1 "),
        (
            "profile with a banner",
            "/u/user5",
            "/media/banners/u000005.jpg",
        ),
        ("post with a collection", "/p/p3", "<title>Post by "),
        ("collection", "/c/c1", "<title>Collection 1 "),
        ("top tag", "/tags/tag0", "<title>#tag0 "),
        ("rare tag", "/tags/rare", "<title>#rare "),
    ] {
        let (cold, body) = time_page(&router, &state, uri, runs, true).await;
        assert!(body.contains(expect), "{uri}: {body}");
        let (warm, _) = time_page(&router, &state, uri, runs, false).await;
        println!("GET {uri} ({label}): cold {cold:?}, warm {warm:?}");
        if cold > Duration::from_millis(50) {
            println!("  note: cold {label} is over 50 ms");
        }
        assert!(cold < budget, "{uri} cold: {cold:?}");
        assert!(warm < budget, "{uri} warm: {warm:?}");
    }
}
