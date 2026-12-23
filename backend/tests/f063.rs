//! F063 opaque feed ids (docs/API.md § F063 additions, docs/ARCHITECTURE.md § F061 + F063
//! additions, spec `docs/features/F061-staff-pick-notifications-and-opaque-feed-ids.md` Part B,
//! § 0.6–0.9 and § 6). The construction's unit tests are in `src/feed_ids.rs`.

mod common;

#[path = "f063/cost.rs"]
mod cost;

use std::borrow::Cow;

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use common::*;
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;
use webgame_server::feed_ids::FeedIdKey;
use webgame_server::routes::feed::FEED_LEGACY_CAP_SQL;
use webgame_server::{AppState, Config, app};

fn is_token(v: &str) -> bool {
    v.len() == 40 && v.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

async fn follow_ok(t: &TestApp, tok: &str, username: &str) {
    let r = t
        .send(
            Method::PUT,
            &format!("/api/users/{username}/follow"),
            Some(tok),
            None,
            vec![],
            &[],
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
}

async fn feed(t: &TestApp, tok: &str, query: &str) -> Value {
    let r = t.get(&format!("/api/feed{query}"), Some(tok)).await;
    assert_eq!(r.status, StatusCode::OK, "{query}: {}", r.text());
    r.json()
}

fn ids_of(page: &Value) -> Vec<String> {
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["id"].as_str().unwrap().to_string())
        .collect()
}

async fn game(t: &TestApp, tok: &str) -> String {
    t.create_game(tok, "Game", "", true).await["id"]
        .as_str()
        .unwrap()
        .to_string()
}

async fn event_ids(db: &sqlx::SqlitePool) -> Vec<i64> {
    sqlx::query_scalar("SELECT id FROM activity_events ORDER BY id DESC")
        .fetch_all(db)
        .await
        .unwrap()
}

async fn set_cap(t: &TestApp, max: i64) {
    sqlx::query("UPDATE feed_legacy_cursor SET max_event_id = ? WHERE id = 1")
        .bind(max)
        .execute(&t.state.db)
        .await
        .unwrap();
}

fn assert_bad_cursor(r: &Resp, what: &str) {
    assert_eq!(r.status, StatusCode::BAD_REQUEST, "{what}: {}", r.text());
    assert_eq!(r.error_code(), "bad_request", "{what}");
    assert_eq!(r.json()["error"]["message"], "cursor is invalid", "{what}");
}

/// One request to `router` (another app instance on the same database).
async fn call(
    router: &Router,
    method: Method,
    uri: &str,
    tok: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut req = Request::builder()
        .method(method)
        .uri(uri)
        .header("host", "localhost:8080");
    if let Some(t) = tok {
        req = req.header("authorization", format!("Bearer {t}"));
    }
    let body = match body {
        Some(b) => {
            req = req.header("content-type", "application/json");
            Body::from(serde_json::to_vec(&b).unwrap())
        }
        None => Body::empty(),
    };
    let res = router
        .clone()
        .oneshot(req.body(body).unwrap())
        .await
        .unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

/// A viewer following alice, who published `n` games (`n` `gamePublished` events), and a
/// second viewer following alice too. Returns (viewer, second viewer, alice).
async fn fixture(t: &TestApp, n: usize) -> (String, String, String) {
    let (me, _) = t.register("viewer").await;
    let (other, _) = t.register("other").await;
    let (alice, _) = t.register("alice").await;
    follow_ok(t, &me, "alice").await;
    follow_ok(t, &other, "alice").await;
    for _ in 0..n {
        game(t, &alice).await;
    }
    (me, other, alice)
}

#[tokio::test]
async fn ids_are_opaque_deterministic_and_shared() {
    let t = setup().await;
    let (me, other, _) = fixture(&t, 6).await;
    let rowids = event_ids(&t.state.db).await;
    assert_eq!(rowids.len(), 6);

    let page = feed(&t, &me, "?limit=4").await;
    let ids = ids_of(&page);
    assert_eq!(ids.len(), 4);
    for id in &ids {
        assert!(is_token(id), "{id}");
    }
    // The order is the event order (decoded with the server key).
    let decoded: Vec<i64> = ids.iter().map(|i| feed_event_id(&t, i)).collect();
    assert_eq!(decoded, rowids[..4]);
    // nextCursor is the last item's id (the last row is listed).
    assert_eq!(page["nextCursor"], ids[3].as_str());

    // Two requests, and two viewers, give the same ids.
    assert_eq!(ids_of(&feed(&t, &me, "?limit=4").await), ids);
    assert_eq!(ids_of(&feed(&t, &other, "?limit=4").await), ids);
    assert_eq!(ids_of(&feed(&t, &me, "?limit=50").await)[..4], ids[..]);

    // No response carries a decimal event id.
    for q in ["?limit=4", "?limit=50", "?limit=1"] {
        let r = t.get(&format!("/api/feed{q}"), Some(&me)).await;
        let body = r.text();
        let v = r.json();
        for rowid in &rowids {
            assert!(!body.contains(&format!("\"id\":\"{rowid}\"")), "{body}");
            assert!(
                !body.contains(&format!("\"nextCursor\":\"{rowid}\"")),
                "{body}"
            );
        }
        for id in ids_of(&v) {
            assert!(id.parse::<i64>().is_err(), "{id}");
        }
        if let Some(c) = v["nextCursor"].as_str() {
            assert!(is_token(c), "{c}");
        }
    }
}

#[tokio::test]
async fn paging_through_opaque_cursors_is_exact() {
    let t = setup().await;
    let (me, _, _) = fixture(&t, 8).await;
    let rowids = event_ids(&t.state.db).await;
    let mut seen: Vec<i64> = Vec::new();
    let mut cursor: Option<String> = None;
    let mut pages = 0;
    loop {
        let q = match &cursor {
            Some(c) => format!("?limit=3&cursor={c}"),
            None => "?limit=3".into(),
        };
        let page = feed(&t, &me, &q).await;
        pages += 1;
        let ids = ids_of(&page);
        seen.extend(ids.iter().map(|i| feed_event_id(&t, i)));
        match page["nextCursor"].as_str() {
            Some(c) => {
                assert_eq!(c, ids.last().unwrap().as_str());
                cursor = Some(c.to_string());
            }
            None => break,
        }
    }
    assert_eq!(pages, 3);
    assert_eq!(seen, rowids);
    // A cursor with surrounding blanks is trimmed; a blank one is the first page.
    let first = feed(&t, &me, "?limit=3").await;
    let c = first["nextCursor"].as_str().unwrap();
    let a = feed(&t, &me, &format!("?limit=3&cursor=%20{c}%20")).await;
    let b = feed(&t, &me, &format!("?limit=3&cursor={c}")).await;
    assert_eq!(a, b);
    assert_eq!(feed(&t, &me, "?limit=3&cursor=%20%20").await, first);
    assert_eq!(feed(&t, &me, "?limit=3&cursor=").await, first);
}

#[tokio::test]
async fn paging_is_exact_when_the_cursor_row_was_coalesced_away() {
    same_utc_day(coalescing_body).await;
}

async fn submit(t: &TestApp, tok: &str, gid: &str, score: i64) -> Value {
    let r = t
        .json(
            Method::POST,
            &format!("/api/games/{gid}/scores"),
            Some(tok),
            json!({ "score": score }),
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    r.json()
}

async fn coalescing_body() {
    let t = setup().await;
    let (owner, _) = t.register("owner").await;
    let (sam, _) = t.register("sam").await;
    let (fan, _) = t.register("fan").await;
    follow_ok(&t, &fan, "owner").await;
    follow_ok(&t, &fan, "sam").await;
    let manifest = json!({ "name": "PB", "entry": "main.js", "width": 320, "height": 240,
        "leaderboard": { "order": "asc", "format": "time", "label": "Best time" } });
    let zip = make_zip(&[
        (
            "game.json",
            serde_json::to_vec(&manifest).unwrap().as_slice(),
        ),
        ("main.js", b"export default {};"),
    ]);
    let r = t
        .multipart(
            Method::POST,
            "/api/games",
            Some(&owner),
            &[
                Part::Text("title", "PB Game"),
                Part::Text("published", "true"),
                Part::File("bundle", "g.zip", "application/zip", &zip),
            ],
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    let g = r.json()["id"].as_str().unwrap().to_string();
    for _ in 0..3 {
        game(&t, &owner).await;
    }
    assert_eq!(submit(&t, &sam, &g, 9000).await["personalBest"], true);
    for _ in 0..2 {
        game(&t, &owner).await;
    }

    // Page 1 ends on sam's personalBest.
    let page1 = feed(&t, &fan, "?limit=3").await;
    let items = page1["items"].as_array().unwrap();
    assert_eq!(items[2]["kind"], "personalBest");
    let cursor = page1["nextCursor"].as_str().unwrap().to_string();
    assert_eq!(cursor, items[2]["id"].as_str().unwrap());
    let pb_id = feed_event_id(&t, &cursor);

    // A new best the same day: the old row is deleted, a new one inserted at the top.
    assert_eq!(submit(&t, &sam, &g, 8000).await["personalBest"], true);
    let gone: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM activity_events WHERE id = ?")
        .bind(pb_id)
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert_eq!(gone, 0, "coalesced away");

    // Page 2 from page 1's cursor is the brute-force reference: everything strictly older.
    let all = feed(&t, &fan, "?limit=50").await;
    let reference: Vec<String> = ids_of(&all)
        .into_iter()
        .filter(|i| feed_event_id(&t, i) < pb_id)
        .collect();
    assert_eq!(reference.len(), 4);
    let page2 = feed(&t, &fan, &format!("?limit=3&cursor={cursor}")).await;
    assert_eq!(ids_of(&page2), reference[..3]);
    let page3 = feed(
        &t,
        &fan,
        &format!("?limit=3&cursor={}", page2["nextCursor"].as_str().unwrap()),
    )
    .await;
    assert_eq!(ids_of(&page3), reference[3..]);
    assert!(page3["nextCursor"].is_null());
    // The new best is at the top of a fresh first page.
    assert_eq!(all["items"][0]["kind"], "personalBest");
    assert_eq!(all["items"][0]["score"]["value"], 8000);
}

#[tokio::test]
async fn legacy_cursors_are_clamped() {
    let t = setup().await;
    let (me, _, _) = fixture(&t, 6).await;
    let rowids = event_ids(&t.state.db).await; // newest first
    let tokens: Vec<String> = ids_of(&feed(&t, &me, "?limit=50").await);
    assert_eq!(tokens.len(), 6);
    // The migration ran on an empty database: no event was ever public as a decimal.
    let cap: i64 = sqlx::query_scalar(FEED_LEGACY_CAP_SQL)
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert_eq!(cap, 0);
    let page = feed(&t, &me, &format!("?cursor={}", rowids[0] + 1)).await;
    assert!(page["items"].as_array().unwrap().is_empty());
    assert!(page["nextCursor"].is_null());
    let page = feed(&t, &me, "?cursor=9223372036854775807").await;
    assert!(page["items"].as_array().unwrap().is_empty());

    // As if events up to the middle one had been served as decimals before the upgrade.
    let mid = rowids[3];
    set_cap(&t, mid).await;
    // A genuine legacy cursor: strictly older items, ids in the new form.
    let page = feed(&t, &me, &format!("?cursor={mid}")).await;
    assert_eq!(ids_of(&page), tokens[4..]);
    // Leading zeros keep the old meaning.
    let page = feed(&t, &me, &format!("?cursor=000{mid}")).await;
    assert_eq!(ids_of(&page), tokens[4..]);
    // Above the cap: the newest pre-upgrade position, never an event created after it.
    for c in [
        "9223372036854775807".to_string(),
        (rowids[0] + 100).to_string(),
        rowids[1].to_string(),
    ] {
        let page = feed(&t, &me, &format!("?cursor={c}")).await;
        assert_eq!(ids_of(&page), tokens[3..], "{c}");
    }
    // Paging on from a legacy page uses opaque cursors.
    let page = feed(&t, &me, "?cursor=9223372036854775807&limit=2").await;
    assert_eq!(ids_of(&page), tokens[3..5]);
    let next = page["nextCursor"].as_str().unwrap();
    assert!(is_token(next));
    assert_eq!(
        ids_of(&feed(&t, &me, &format!("?cursor={next}&limit=2")).await),
        tokens[5..]
    );

    // Back to 0: any legacy cursor gives an empty page.
    set_cap(&t, 0).await;
    for c in ["1", "5", "9223372036854775807"] {
        let page = feed(&t, &me, &format!("?cursor={c}")).await;
        assert!(page["items"].as_array().unwrap().is_empty(), "{c}");
    }
    // Opaque cursors don't read the cap.
    let page = feed(&t, &me, &format!("?cursor={}", tokens[1])).await;
    assert_eq!(ids_of(&page), tokens[2..]);

    // Without the cap row a legacy cursor is invalid; opaque ones still work.
    sqlx::query("DELETE FROM feed_legacy_cursor")
        .execute(&t.state.db)
        .await
        .unwrap();
    let r = t.get("/api/feed?cursor=5", Some(&me)).await;
    assert_bad_cursor(&r, "no cap row");
    let page = feed(&t, &me, &format!("?cursor={}", tokens[1])).await;
    assert_eq!(ids_of(&page), tokens[2..]);
}

#[tokio::test]
async fn invalid_cursors_are_400() {
    let t = setup().await;
    let (me, _, _) = fixture(&t, 3).await;
    let tokens = ids_of(&feed(&t, &me, "?limit=50").await);
    let good = &tokens[0];
    // Every single-character change at a few positions.
    let mut tampered = Vec::new();
    for pos in [0, 11, 12, 23, 24, 39] {
        let mut b = good.clone().into_bytes();
        b[pos] = if b[pos] == b'0' { b'1' } else { b'0' };
        tampered.push(String::from_utf8(b).unwrap());
    }
    let foreign = FeedIdKey::from_secret("another server").encode(feed_event_id(&t, good));
    let mut bad: Vec<String> = vec![
        foreign,
        good.to_uppercase(),
        good[..39].to_string(),
        format!("{good}0"),
        "0".into(),
        "-5".into(),
        "abc".into(),
        "1.5".into(),
        "99999999999999999999".into(),
        "9223372036854775808".into(),
        "+5".into(),
    ];
    bad.extend(tampered);
    for c in &bad {
        let r = t
            .get(&format!("/api/feed?cursor={}", urlencode(c)), Some(&me))
            .await;
        assert_bad_cursor(&r, c);
    }
}

fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b == b'-' || b == b'.' {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

#[tokio::test]
async fn ids_follow_the_server_secret() {
    let t = setup_with(|c| c.jwt_secret = "f063 shared secret".into()).await;
    let (me, _, _) = fixture(&t, 5).await;
    let page = feed(&t, &me, "?limit=3").await;
    let ids = ids_of(&page);
    let cursor = page["nextCursor"].as_str().unwrap().to_string();

    // A second server with the same secret on the same database: the same ids and cursors.
    let twin = app(AppState::new((*t.state.config).clone()).await.unwrap());
    let (status, v) = call(&twin, Method::GET, "/api/feed?limit=3", Some(&me), None).await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(ids_of(&v), ids);
    let (status, v2) = call(
        &twin,
        Method::GET,
        &format!("/api/feed?limit=3&cursor={cursor}"),
        Some(&me),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        ids_of(&v2),
        ids_of(&feed(&t, &me, &format!("?limit=3&cursor={cursor}")).await)
    );

    // Another secret: different ids, and the first server's cursor is rejected.
    let mut config: Config = (*t.state.config).clone();
    config.jwt_secret = "f063 another secret".into();
    let other = app(AppState::new(config).await.unwrap());
    let (status, login) = call(
        &other,
        Method::POST,
        "/api/auth/login",
        None,
        Some(json!({ "login": "viewer", "password": "password123" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{login}");
    let tok = login["token"].as_str().unwrap();
    let (status, v3) = call(&other, Method::GET, "/api/feed?limit=3", Some(tok), None).await;
    assert_eq!(status, StatusCode::OK);
    let other_ids = ids_of(&v3);
    assert_eq!(other_ids.len(), 3);
    for (a, b) in ids.iter().zip(&other_ids) {
        assert_ne!(a, b);
        assert!(is_token(b));
    }
    // Same events underneath.
    let key = FeedIdKey::from_secret("f063 another secret");
    let under: Vec<i64> = other_ids.iter().map(|i| key.decode(i).unwrap()).collect();
    let mine: Vec<i64> = ids.iter().map(|i| feed_event_id(&t, i)).collect();
    assert_eq!(under, mine);
    let (status, err) = call(
        &other,
        Method::GET,
        &format!("/api/feed?limit=3&cursor={cursor}"),
        Some(tok),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{err}");
    assert_eq!(err["error"]["message"], "cursor is invalid");
}

#[tokio::test]
async fn legacy_cap_plan() {
    let t = setup().await;
    let mut conn = stats_conn(&t).await;
    let plan = plan_of(&mut conn, FEED_LEGACY_CAP_SQL, &[]).await;
    assert!(
        has(&plan, |d| d
            == "SEARCH feed_legacy_cursor USING INTEGER PRIMARY KEY (rowid=?)"),
        "{plan:?}"
    );
    assert!(!has(&plan, |d| d.starts_with("SCAN")), "{plan:?}");
}

// ---------------------------------------------------------------------------
// Migration 0047 on a database that already has 0048 (sqlx applies missing versions)
// ---------------------------------------------------------------------------

/// The migrations embedded in the server, without `0047_f061_f063.sql`.
fn migrator_without_0047() -> sqlx::migrate::Migrator {
    let mut m = sqlx::migrate!("./migrations");
    let kept: Vec<_> = m
        .migrations
        .iter()
        .filter(|x| x.version != 47)
        .cloned()
        .collect();
    assert!(kept.iter().any(|x| x.version == 48));
    assert_eq!(kept.len() + 1, m.migrations.len());
    m.migrations = Cow::Owned(kept);
    m
}

async fn applied(db: &sqlx::SqlitePool) -> Vec<i64> {
    sqlx::query_scalar("SELECT version FROM _sqlx_migrations ORDER BY rowid")
        .fetch_all(db)
        .await
        .unwrap()
}

async fn table_exists(db: &sqlx::SqlitePool, name: &str) -> bool {
    let n: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?")
            .bind(name)
            .fetch_one(db)
            .await
            .unwrap();
    n == 1
}

#[tokio::test]
async fn migration_0047_applies_after_0048_on_a_fresh_database() {
    let dir = test_dir();
    let mut config = Config::for_data_dir(dir.path().join("data"));
    let engine = dir.path().join("engine");
    std::fs::create_dir_all(&engine).unwrap();
    std::fs::write(engine.join("engine.js"), "export function boot() {}").unwrap();
    config.engine_dist = engine;
    std::fs::create_dir_all(&config.data_dir).unwrap();
    {
        use std::str::FromStr;
        let opts = sqlx::sqlite::SqliteConnectOptions::from_str(&config.database_url)
            .unwrap()
            .create_if_missing(true)
            .foreign_keys(true);
        let pool = sqlx::SqlitePool::connect_with(opts).await.unwrap();
        migrator_without_0047().run(&pool).await.unwrap();
        let versions = applied(&pool).await;
        assert!(
            versions.contains(&48) && !versions.contains(&47),
            "{versions:?}"
        );
        assert!(!table_exists(&pool, "feed_legacy_cursor").await);
        pool.close().await;
    }
    let state = AppState::new(config).await.unwrap();
    let versions = applied(&state.db).await;
    assert_eq!(
        versions.last(),
        Some(&47),
        "0047 is applied last: {versions:?}"
    );
    assert!(versions.contains(&48));
    let cap: i64 = sqlx::query_scalar(FEED_LEGACY_CAP_SQL)
        .fetch_one(&state.db)
        .await
        .unwrap();
    assert_eq!(cap, 0);
}

#[tokio::test]
async fn migration_0047_on_an_existing_database_with_0048_and_events() {
    let t = setup_with(|c| c.jwt_secret = "f063 migration".into()).await;
    let (me, _, alice) = fixture(&t, 4).await;
    // Mia's settings row exists before 0047 (one switch off).
    let r = t
        .json(
            Method::PUT,
            "/api/notifications/settings",
            Some(&me),
            json!({ "mentions": false }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);
    // The newest event is deleted with its game: sqlite_sequence stays above MAX(id).
    let newest_game: String =
        sqlx::query_scalar("SELECT game_id FROM activity_events ORDER BY id DESC LIMIT 1")
            .fetch_one(&t.state.db)
            .await
            .unwrap();
    let r = t
        .send(
            Method::DELETE,
            &format!("/api/games/{newest_game}"),
            Some(&alice),
            None,
            vec![],
            &[],
        )
        .await;
    assert!(r.status.is_success(), "{}", r.text());
    let seq: i64 =
        sqlx::query_scalar("SELECT seq FROM sqlite_sequence WHERE name = 'activity_events'")
            .fetch_one(&t.state.db)
            .await
            .unwrap();
    let rowids = event_ids(&t.state.db).await;
    assert_eq!(rowids.len(), 3);
    assert!(seq > rowids[0], "{seq} {rowids:?}");

    // Back to the state of a database that has 0048 but not 0047.
    for sql in [
        "DROP TABLE feed_legacy_cursor",
        "ALTER TABLE notification_settings DROP COLUMN home_picks",
        "DELETE FROM _sqlx_migrations WHERE version = 47",
    ] {
        sqlx::query(sql).execute(&t.state.db).await.unwrap();
    }
    let versions = applied(&t.state.db).await;
    assert!(versions.contains(&48) && !versions.contains(&47));
    t.state.db.close().await;

    // The upgraded server applies 0047 after 0048.
    let config = (*t.state.config).clone();
    let TestApp { dir, .. } = t;
    let state = AppState::new(config).await.unwrap();
    let t = TestApp {
        router: app(state.clone()),
        state,
        dir,
        clock: webgame_server::ratelimit::ManualClock::new(),
    };
    let versions = applied(&t.state.db).await;
    assert_eq!(versions.last(), Some(&47), "{versions:?}");
    let cap: i64 = sqlx::query_scalar(FEED_LEGACY_CAP_SQL)
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert_eq!(
        cap, seq,
        "the highest id ever issued, deleted rows included"
    );

    // The existing settings row keeps its values and gains homePicks = true.
    let v = t.get("/api/notifications/settings", Some(&me)).await.json();
    assert_eq!(v["mentions"], false);
    assert_eq!(v["homePicks"], true);

    // The feed: opaque ids; every pre-upgrade decimal cursor still pages as before.
    let tokens = ids_of(&feed(&t, &me, "?limit=50").await);
    let decoded: Vec<i64> = tokens.iter().map(|i| feed_event_id(&t, i)).collect();
    assert_eq!(decoded, rowids);
    let page = feed(&t, &me, &format!("?cursor={}", rowids[0])).await;
    assert_eq!(ids_of(&page), tokens[1..]);
    let page = feed(&t, &me, "?cursor=9223372036854775807").await;
    assert_eq!(ids_of(&page), tokens);

    // A new event after the upgrade is above the cap: listed, but no legacy cursor reaches it.
    game(&t, &alice).await;
    let newest = event_ids(&t.state.db).await[0];
    assert!(newest > cap);
    let all = ids_of(&feed(&t, &me, "?limit=50").await);
    assert_eq!(feed_event_id(&t, &all[0]), newest);
    for c in ["9223372036854775807".to_string(), (newest + 1).to_string()] {
        let page = feed(&t, &me, &format!("?cursor={c}")).await;
        assert_eq!(ids_of(&page), tokens, "{c}");
    }
}
