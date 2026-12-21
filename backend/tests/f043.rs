//! F043 (+ F044): private play history (`GET`/`DELETE /api/users/me/history`,
//! `DELETE /api/users/me/history/{gameId}`, the history write in `POST /api/games/{id}/play`)
//! and the posts lists of a game or collection (`GET /api/games/{id}/posts`,
//! `GET /api/collections/{id}/posts`), with the `0029_f043.sql` migration and its query plans
//! (API § F043 additions, ARCHITECTURE § F043 additions).

mod common;

use std::time::{Duration, Instant};

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{Value, json};
use webgame_server::routes::history::{
    HISTORY_COUNT_SQL, HISTORY_PAGE_SQL, history_games_sql, record_history,
};
use webgame_server::routes::posts::{
    COLLECTION_POSTS_COUNT_SQL, GAME_POSTS_COUNT_SQL, collection_posts_page_sql,
    game_posts_page_sql,
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn s(v: &Value) -> String {
    v.as_str()
        .unwrap_or_else(|| panic!("not a string: {v}"))
        .to_string()
}

fn assert_err(r: &Resp, status: StatusCode, code: &str, message: &str) {
    assert_eq!(r.status, status, "{}", r.text());
    let v = r.json();
    assert_eq!(v["error"]["code"], code, "{}", r.text());
    assert_eq!(v["error"]["message"], message, "{}", r.text());
}

async fn get_ok(t: &TestApp, uri: &str, tok: Option<&str>) -> Value {
    let r = t.get(uri, tok).await;
    assert_eq!(r.status, StatusCode::OK, "{uri}: {}", r.text());
    r.json()
}

fn items(v: &Value) -> &Vec<Value> {
    v["items"]
        .as_array()
        .unwrap_or_else(|| panic!("no items: {v}"))
}

fn ids(v: &Value) -> Vec<String> {
    items(v).iter().map(|p| s(&p["id"])).collect()
}

fn game_ids(v: &Value) -> Vec<String> {
    items(v).iter().map(|i| s(&i["game"]["id"])).collect()
}

async fn admin_app() -> TestApp {
    setup_with(|c| c.admin_usernames = vec!["boss".into()]).await
}

async fn game(t: &TestApp, tok: &str, title: &str, published: bool) -> String {
    s(&t.create_game(tok, title, "", published).await["id"])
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

async fn delete_game(t: &TestApp, tok: &str, gid: &str) {
    let r = empty(t, Method::DELETE, &format!("/api/games/{gid}"), tok).await;
    assert!(r.status.is_success(), "{}", r.text());
}

async fn replace_bundle(t: &TestApp, tok: &str, gid: &str) {
    let zip = valid_bundle();
    let r = t
        .multipart(
            Method::PUT,
            &format!("/api/games/{gid}/bundle"),
            Some(tok),
            &[Part::File("bundle", "game.zip", "application/zip", &zip)],
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
}

async fn collection(t: &TestApp, tok: &str, title: &str, visibility: &str) -> String {
    let r = t
        .json(
            Method::POST,
            "/api/collections",
            Some(tok),
            json!({ "title": title, "visibility": visibility }),
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    s(&r.json()["id"])
}

async fn set_visibility(t: &TestApp, tok: &str, cid: &str, visibility: &str) {
    let r = t
        .json(
            Method::PATCH,
            &format!("/api/collections/{cid}"),
            Some(tok),
            json!({ "visibility": visibility }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
}

async fn empty(t: &TestApp, method: Method, uri: &str, tok: &str) -> Resp {
    t.send(method, uri, Some(tok), None, vec![], &[]).await
}

async fn play(t: &TestApp, tok: Option<&str>, gid: &str) -> Resp {
    t.send(
        Method::POST,
        &format!("/api/games/{gid}/play"),
        tok,
        None,
        vec![],
        &[],
    )
    .await
}

async fn play_ok(t: &TestApp, tok: &str, gid: &str) -> i64 {
    let r = play(t, Some(tok), gid).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    r.json()["plays"].as_i64().unwrap()
}

async fn history(t: &TestApp, tok: &str, query: &str) -> Value {
    get_ok(t, &format!("/api/users/me/history{query}"), Some(tok)).await
}

async fn remove(t: &TestApp, tok: &str, gid: &str) {
    let r = empty(
        t,
        Method::DELETE,
        &format!("/api/users/me/history/{gid}"),
        tok,
    )
    .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.text());
    assert!(r.body.is_empty());
}

async fn clear(t: &TestApp, tok: &str) {
    let r = empty(t, Method::DELETE, "/api/users/me/history", tok).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.text());
}

/// `last_played_at` of one row, `None` when there is none.
async fn row_time(t: &TestApp, uid: &str, gid: &str) -> Option<String> {
    sqlx::query_scalar("SELECT last_played_at FROM play_history WHERE user_id = ? AND game_id = ?")
        .bind(uid)
        .bind(gid)
        .fetch_optional(&t.state.db)
        .await
        .unwrap()
}

async fn set_row_time(t: &TestApp, uid: &str, gid: &str, at: &str) {
    sqlx::query("UPDATE play_history SET last_played_at = ? WHERE user_id = ? AND game_id = ?")
        .bind(at)
        .bind(uid)
        .bind(gid)
        .execute(&t.state.db)
        .await
        .unwrap();
}

async fn count(t: &TestApp, sql: &str) -> i64 {
    sqlx::query_scalar(sql)
        .fetch_one(&t.state.db)
        .await
        .unwrap()
}

/// A post inserted directly (bypasses the 25-a-day cap), with a chosen `created_at`.
async fn insert_post(
    t: &TestApp,
    id: &str,
    author: &str,
    game: Option<&str>,
    collection: Option<&str>,
    created_at: &str,
) {
    let kind = match (game, collection) {
        (Some(_), _) => Some("game"),
        (_, Some(_)) => Some("collection"),
        _ => None,
    };
    sqlx::query(
        "INSERT INTO posts (id, author_id, body, attachment_type, game_id, collection_id, \
         created_at) VALUES (?, ?, 'hello', ?, ?, ?, ?)",
    )
    .bind(id)
    .bind(author)
    .bind(kind)
    .bind(game)
    .bind(collection)
    .bind(created_at)
    .execute(&t.state.db)
    .await
    .unwrap();
}

fn at(minute: u32) -> String {
    format!("2026-06-01T00:{minute:02}:00.000Z")
}

// ---------------------------------------------------------------------------
// Migration backfill
// ---------------------------------------------------------------------------

#[tokio::test]
async fn migration_backfills_latest_signed_in_play() {
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    use std::str::FromStr;

    let dir = common::test_dir();
    let data = dir.path().join("data");
    std::fs::create_dir_all(&data).unwrap();
    let url = format!(
        "sqlite://{}?mode=rwc",
        data.join("webgame.db").to_string_lossy().replace('\\', "/")
    );
    {
        let opts = SqliteConnectOptions::from_str(&url)
            .unwrap()
            .foreign_keys(true);
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(opts)
            .await
            .unwrap();
        let mut m = sqlx::migrate!("./migrations");
        m.migrations = std::borrow::Cow::Owned(
            m.migrations
                .iter()
                .filter(|x| x.version <= 28)
                .cloned()
                .collect(),
        );
        m.run(&db).await.unwrap();
        let ts = "2026-01-01T00:00:00.000Z";
        let mut sqls = vec![
            format!(
                "INSERT INTO users (id, username, username_lower, email, email_lower, \
                 password_hash, display_name, created_at) VALUES \
                 ('u1', 'Una', 'una', 'u1@x', 'u1@x', 'h', 'Una', '{ts}'), \
                 ('u2', 'Ben', 'ben', 'u2@x', 'u2@x', 'h', 'Ben', '{ts}')"
            ),
            format!(
                "INSERT INTO games (id, owner_id, title, entry, width, height, created_at, \
                 updated_at) VALUES ('g1', 'u1', 'G1', 'main.js', 800, 600, '{ts}', '{ts}'), \
                 ('g2', 'u1', 'G2', 'main.js', 800, 600, '{ts}', '{ts}')"
            ),
        ];
        for (uid, gid, when) in [
            ("'u1'", "g1", "2026-02-01T00:00:00.000Z"),
            ("'u1'", "g1", "2026-02-03T00:00:00.000Z"),
            ("'u1'", "g1", "2026-02-02T00:00:00.000Z"),
            ("'u1'", "g2", "2026-02-04T00:00:00.000Z"),
            ("'u2'", "g1", "2026-02-05T00:00:00.000Z"),
            ("NULL", "g2", "2026-03-01T00:00:00.000Z"),
        ] {
            sqls.push(format!(
                "INSERT INTO play_events (game_id, user_id, day, created_at) \
                 VALUES ('{gid}', {uid}, substr('{when}', 1, 10), '{when}')"
            ));
        }
        for sql in sqls {
            sqlx::query(&sql).execute(&db).await.unwrap();
        }
        db.close().await;
    }

    let mut config = webgame_server::Config::for_data_dir(&data);
    config.database_url = url;
    let state = webgame_server::AppState::new(config).await.unwrap();
    let rows: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT user_id, game_id, last_played_at FROM play_history ORDER BY user_id, game_id",
    )
    .fetch_all(&state.db)
    .await
    .unwrap();
    let want = [
        ("u1", "g1", "2026-02-03T00:00:00.000Z"),
        ("u1", "g2", "2026-02-04T00:00:00.000Z"),
        ("u2", "g1", "2026-02-05T00:00:00.000Z"),
    ];
    assert_eq!(rows.len(), want.len(), "{rows:?}");
    for (r, w) in rows.iter().zip(want) {
        assert_eq!((r.0.as_str(), r.1.as_str(), r.2.as_str()), w);
    }
    // The F030 single-column indexes are gone, the per-target ones exist.
    let names: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'posts' ORDER BY name",
    )
    .fetch_all(&state.db)
    .await
    .unwrap();
    assert!(names.contains(&"idx_posts_game_created".to_string()));
    assert!(names.contains(&"idx_posts_collection_created".to_string()));
    assert!(!names.contains(&"idx_posts_game".to_string()), "{names:?}");
    assert!(
        !names.contains(&"idx_posts_collection".to_string()),
        "{names:?}"
    );
}

// ---------------------------------------------------------------------------
// Recording
// ---------------------------------------------------------------------------

#[tokio::test]
async fn plays_record_history() {
    let t = setup().await;
    let (own_tok, _own) = t.register("owner").await;
    let (tok, me) = t.register("mia").await;
    let g = game(&t, &own_tok, "Kiln Clash", true).await;
    let draft = game(&t, &own_tok, "Draft", false).await;

    // A counted play creates the row.
    assert_eq!(play_ok(&t, &tok, &g).await, 1);
    let first = row_time(&t, &me, &g).await.expect("row after the play");
    assert!(first.ends_with('Z') && first.len() == 24, "{first}");

    // A deduplicated play (count unchanged) still moves the time forward.
    set_row_time(&t, &me, &g, "2020-01-01T00:00:00.000Z").await;
    assert_eq!(play_ok(&t, &tok, &g).await, 1);
    let second = row_time(&t, &me, &g).await.unwrap();
    assert!(second.as_str() > "2020-01-01T00:00:00.000Z", "{second}");
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM play_events").await,
        1,
        "the dedupe still holds"
    );

    // Anonymous plays write nothing.
    let r = play(&t, None, &g).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(count(&t, "SELECT COUNT(*) FROM play_history").await, 1);

    // A play of an invisible game (404) writes nothing.
    let r = play(&t, Some(&tok), &draft).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    assert_eq!(row_time(&t, &me, &draft).await, None);
    let r = play(&t, Some(&tok), "nope").await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    assert_eq!(count(&t, "SELECT COUNT(*) FROM play_history").await, 1);

    // The owner's own draft counts.
    play_ok(&t, &own_tok, &draft).await;
    let v = history(&t, &own_tok, "").await;
    assert_eq!(game_ids(&v), std::slice::from_ref(&draft));
    assert_eq!(items(&v)[0]["game"]["published"], false);

    // Never backwards.
    set_row_time(&t, &me, &g, "2026-06-01T00:00:00.000Z").await;
    record_history(&t.state, &me, &g, "2026-05-01T00:00:00.000Z").await;
    assert_eq!(
        row_time(&t, &me, &g).await.as_deref(),
        Some("2026-06-01T00:00:00.000Z")
    );
    record_history(&t.state, &me, &g, "2026-07-01T00:00:00.000Z").await;
    assert_eq!(
        row_time(&t, &me, &g).await.as_deref(),
        Some("2026-07-01T00:00:00.000Z")
    );
    // A failing write (unknown game, FK) is swallowed.
    record_history(&t.state, &me, "missing", "2026-07-01T00:00:00.000Z").await;
    assert_eq!(row_time(&t, &me, "missing").await, None);
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

#[tokio::test]
async fn history_list_order_paging_and_errors() {
    let t = setup().await;
    let (own_tok, _) = t.register("owner").await;
    let (tok, me) = t.register("mia").await;

    let r = t.get("/api/users/me/history", None).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    assert_eq!(r.error_code(), "unauthorized");
    // 401 before `page`.
    let r = t.get("/api/users/me/history?page=x", None).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    let r = t.get("/api/users/me/history", Some("garbage")).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);

    for (q, m) in [
        ("?page=x", "page must be an integer"),
        ("?perPage=x", "perPage must be an integer"),
        ("?page=x&perPage=y", "page must be an integer"),
    ] {
        let r = t
            .get(&format!("/api/users/me/history{q}"), Some(&tok))
            .await;
        assert_err(&r, StatusCode::BAD_REQUEST, "bad_request", m);
    }

    let empty_v = history(&t, &tok, "").await;
    assert_eq!(empty_v["total"], 0);
    assert_eq!(empty_v["page"], 1);
    assert_eq!(empty_v["perPage"], 24);
    assert!(items(&empty_v).is_empty());
    let v = history(&t, &tok, "?perPage=500&page=0").await;
    assert_eq!(
        (v["page"].as_i64(), v["perPage"].as_i64()),
        (Some(1), Some(48))
    );
    let v = history(&t, &tok, "?perPage=0&page=99999999").await;
    assert_eq!(
        (v["page"].as_i64(), v["perPage"].as_i64()),
        (Some(1_000_000), Some(1))
    );

    // Five games; two share a time (id tiebreak).
    let mut gs = Vec::new();
    for i in 0..5 {
        gs.push(game(&t, &own_tok, &format!("G{i}"), true).await);
    }
    for (i, g) in gs.iter().enumerate() {
        record_history(&t.state, &me, g, &at(10 + i as u32)).await;
    }
    set_row_time(&t, &me, &gs[0], &at(14)).await;
    let mut tied = [gs[0].clone(), gs[4].clone()];
    tied.sort();
    let want = [
        tied[0].clone(),
        tied[1].clone(),
        gs[3].clone(),
        gs[2].clone(),
        gs[1].clone(),
    ];
    let v = history(&t, &tok, "").await;
    assert_eq!(game_ids(&v), want);
    assert_eq!(v["total"], 5);
    let item = &items(&v)[2];
    assert_eq!(item["lastPlayedAt"], at(13));
    assert_eq!(item["updatedSincePlayed"], false);
    assert_eq!(item["game"]["title"], "G3");
    assert_eq!(item["game"]["owner"]["username"], "owner");
    let keys: Vec<&String> = item.as_object().unwrap().keys().collect();
    assert_eq!(keys.len(), 3, "{keys:?}");

    // `total` with the count skipped (short first page) and with it run.
    let v = history(&t, &tok, "?perPage=10").await;
    assert_eq!(v["total"], 5);
    let v = history(&t, &tok, "?perPage=5").await;
    assert_eq!(v["total"], 5);
    let v = history(&t, &tok, "?perPage=2").await;
    assert_eq!(game_ids(&v), want[..2]);
    assert_eq!(v["total"], 5);
    let v = history(&t, &tok, "?perPage=2&page=3").await;
    assert_eq!(game_ids(&v), want[4..]);
    assert_eq!(v["total"], 5);
    let v = history(&t, &tok, "?perPage=2&page=9").await;
    assert!(items(&v).is_empty());
    assert_eq!(v["total"], 5);

    // Another user's history is separate.
    let (other_tok, _) = t.register("ben").await;
    assert_eq!(history(&t, &other_tok, "").await["total"], 0);
}

#[tokio::test]
async fn history_visibility_republish_and_delete() {
    let t = setup().await;
    let (own_tok, owner) = t.register("owner").await;
    let (tok, me) = t.register("mia").await;
    let a = game(&t, &own_tok, "A", true).await;
    let b = game(&t, &own_tok, "B", true).await;
    let mine = game(&t, &tok, "Mine", false).await;
    record_history(&t.state, &me, &a, &at(1)).await;
    record_history(&t.state, &me, &b, &at(2)).await;
    record_history(&t.state, &me, &mine, &at(3)).await;
    record_history(&t.state, &owner, &a, &at(1)).await;

    let v = history(&t, &tok, "").await;
    assert_eq!(game_ids(&v), [mine.clone(), b.clone(), a.clone()]);
    assert_eq!(items(&v)[0]["game"]["published"], false);

    // Unpublished by its owner: hidden and not counted (both count paths), but kept.
    set_published(&t, &own_tok, &b, false).await;
    let v = history(&t, &tok, "").await;
    assert_eq!(game_ids(&v), [mine.clone(), a.clone()]);
    assert_eq!(v["total"], 2);
    let v = history(&t, &tok, "?perPage=1").await;
    assert_eq!(v["total"], 2);
    assert!(row_time(&t, &me, &b).await.is_some());
    // The owner still sees their own draft in their history.
    record_history(&t.state, &owner, &b, &at(5)).await;
    let v = history(&t, &own_tok, "").await;
    assert_eq!(game_ids(&v), [b.clone(), a.clone()]);

    // Republished: back.
    set_published(&t, &own_tok, &b, true).await;
    let v = history(&t, &tok, "").await;
    assert_eq!(game_ids(&v), [mine.clone(), b.clone(), a.clone()]);

    // Deleted: gone for good.
    delete_game(&t, &own_tok, &a).await;
    let v = history(&t, &tok, "").await;
    assert_eq!(game_ids(&v), [mine.clone(), b.clone()]);
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM play_history WHERE game_id NOT IN (SELECT id FROM games)"
        )
        .await,
        0
    );

    // Deleting the account cascades.
    sqlx::query("DELETE FROM users WHERE id = ?")
        .bind(&me)
        .execute(&t.state.db)
        .await
        .unwrap();
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM play_history WHERE user_id NOT IN (SELECT id FROM users)"
        )
        .await,
        0
    );
}

#[tokio::test]
async fn updated_since_played_follows_a_bundle_replace() {
    let t = setup().await;
    let (own_tok, _) = t.register("owner").await;
    let (tok, _) = t.register("mia").await;
    let g = game(&t, &own_tok, "Kiln Clash", true).await;
    play_ok(&t, &tok, &g).await;
    let v = history(&t, &tok, "").await;
    assert_eq!(items(&v)[0]["updatedSincePlayed"], false);

    tokio::time::sleep(Duration::from_millis(5)).await;
    replace_bundle(&t, &own_tok, &g).await;
    let v = history(&t, &tok, "").await;
    let item = &items(&v)[0];
    assert!(item["game"]["lastUpdatedAt"].is_string(), "{item}");
    assert_eq!(item["updatedSincePlayed"], true);

    // Playing again (deduplicated) clears it.
    tokio::time::sleep(Duration::from_millis(5)).await;
    play_ok(&t, &tok, &g).await;
    let v = history(&t, &tok, "").await;
    assert_eq!(items(&v)[0]["updatedSincePlayed"], false);
}

// ---------------------------------------------------------------------------
// Remove and clear
// ---------------------------------------------------------------------------

#[tokio::test]
async fn remove_and_clear() {
    let t = setup().await;
    let (own_tok, owner) = t.register("owner").await;
    let (tok, me) = t.register("mia").await;
    let (ben_tok, ben) = t.register("ben").await;
    let a = game(&t, &own_tok, "A", true).await;
    let b = game(&t, &own_tok, "B", true).await;
    for (tk, _) in [(&tok, &me), (&ben_tok, &ben)] {
        play_ok(&t, tk, &a).await;
        play_ok(&t, tk, &b).await;
    }
    sqlx::query(
        "INSERT INTO scores (id, game_id, user_id, score, created_at) \
         VALUES ('s1', ?, ?, 10, '2026-01-01T00:00:00.000Z')",
    )
    .bind(&a)
    .bind(&me)
    .execute(&t.state.db)
    .await
    .unwrap();

    // 401s.
    for (m, uri) in [
        (Method::DELETE, "/api/users/me/history".to_string()),
        (Method::DELETE, format!("/api/users/me/history/{a}")),
    ] {
        let r = t.send(m, &uri, None, None, vec![], &[]).await;
        assert_eq!(r.status, StatusCode::UNAUTHORIZED, "{uri}");
    }

    let before_plays = count(&t, "SELECT SUM(plays) FROM games").await;
    let before_events = count(&t, "SELECT COUNT(*) FROM play_events").await;
    let stats_before = get_ok(&t, &format!("/api/games/{a}/stats"), Some(&own_tok)).await;

    remove(&t, &tok, &a).await;
    assert_eq!(
        game_ids(&history(&t, &tok, "").await),
        std::slice::from_ref(&b)
    );
    remove(&t, &tok, &a).await; // again
    remove(&t, &tok, "no-such-game").await; // unknown
    remove(&t, &tok, "a%2Fb").await;
    // Ben's rows are untouched.
    assert_eq!(history(&t, &ben_tok, "").await["total"], 2);

    clear(&t, &tok).await;
    let v = history(&t, &tok, "").await;
    assert_eq!(v["total"], 0);
    assert!(items(&v).is_empty());
    clear(&t, &tok).await; // already empty
    assert_eq!(history(&t, &ben_tok, "").await["total"], 2);
    assert!(row_time(&t, &ben, &a).await.is_some());
    assert_eq!(row_time(&t, &owner, &a).await, None);

    // Plays, events, stats and scores are unchanged.
    assert_eq!(
        count(&t, "SELECT SUM(plays) FROM games").await,
        before_plays
    );
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM play_events").await,
        before_events
    );
    let stats_after = get_ok(&t, &format!("/api/games/{a}/stats"), Some(&own_tok)).await;
    assert_eq!(stats_before, stats_after);
    assert_eq!(count(&t, "SELECT COUNT(*) FROM scores").await, 1);
}

// ---------------------------------------------------------------------------
// Game posts
// ---------------------------------------------------------------------------

#[tokio::test]
async fn game_posts_list() {
    let t = setup().await;
    let (own_tok, owner) = t.register("owner").await;
    let (tok, me) = t.register("mia").await;
    let g = game(&t, &own_tok, "G", true).await;
    let other = game(&t, &own_tok, "Other", true).await;
    let draft = game(&t, &own_tok, "Draft", false).await;
    let c = collection(&t, &own_tok, "C", "public").await;

    // Unknown game → 404 before a bad `page`.
    let r = t.get("/api/games/nope/posts?page=x", None).await;
    assert_err(&r, StatusCode::NOT_FOUND, "not_found", "Game not found");
    let r = t.get(&format!("/api/games/{g}/posts?page=x"), None).await;
    assert_err(
        &r,
        StatusCode::BAD_REQUEST,
        "bad_request",
        "page must be an integer",
    );
    let r = t
        .get(&format!("/api/games/{g}/posts?perPage=x"), None)
        .await;
    assert_err(
        &r,
        StatusCode::BAD_REQUEST,
        "bad_request",
        "perPage must be an integer",
    );

    // 25 posts about `g` (two share a time), plus noise.
    for i in 0..25u32 {
        let author = if i % 2 == 0 { &owner } else { &me };
        insert_post(&t, &format!("p{i:02}"), author, Some(&g), None, &at(i)).await;
    }
    insert_post(&t, "pzz", &me, Some(&g), None, &at(24)).await;
    insert_post(&t, "x-other", &me, Some(&other), None, &at(50)).await;
    insert_post(&t, "x-col", &me, None, Some(&c), &at(51)).await;
    insert_post(&t, "x-none", &me, None, None, &at(52)).await;

    let v = get_ok(&t, &format!("/api/games/{g}/posts"), None).await;
    assert_eq!(v["total"], 26);
    assert_eq!(v["page"], 1);
    assert_eq!(v["perPage"], 20);
    let got = ids(&v);
    assert_eq!(got.len(), 20);
    assert_eq!(&got[..4], ["p24", "pzz", "p23", "p22"]);
    let v = get_ok(&t, &format!("/api/games/{g}/posts?page=2"), None).await;
    assert_eq!(ids(&v), ["p05", "p04", "p03", "p02", "p01", "p00"]);
    let v = get_ok(&t, &format!("/api/games/{g}/posts?perPage=500"), None).await;
    assert_eq!(v["perPage"], 50);
    assert_eq!(ids(&v).len(), 26);
    let v = get_ok(&t, &format!("/api/games/{g}/posts?perPage=0&page=0"), None).await;
    assert_eq!(
        (v["page"].as_i64(), v["perPage"].as_i64()),
        (Some(1), Some(1))
    );

    // Each item is the GET /api/posts/{id} shape for this viewer.
    // (F040: but for `notificationsMuted`, which only the permalink carries.)
    let mut single = get_ok(&t, "/api/posts/p24", Some(&tok)).await;
    assert_eq!(
        single.as_object_mut().unwrap().remove("notificationsMuted"),
        Some(Value::Bool(false))
    );
    let listed = get_ok(&t, &format!("/api/games/{g}/posts?perPage=1"), Some(&tok)).await;
    assert_eq!(items(&listed)[0], single);
    assert_eq!(single["attachment"]["type"], "game");
    assert_eq!(single["attachment"]["game"]["id"], g.as_str());

    // canDelete and myHeart per viewer.
    let r = empty(&t, Method::PUT, "/api/posts/p24/heart", &tok).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let first = |v: &Value| items(v)[0].clone();
    let anon = first(&get_ok(&t, &format!("/api/games/{g}/posts"), None).await);
    assert_eq!(
        (anon["canDelete"].clone(), anon["myHeart"].clone()),
        (json!(false), json!(false))
    );
    let mia = first(&get_ok(&t, &format!("/api/games/{g}/posts"), Some(&tok)).await);
    assert_eq!(
        (mia["canDelete"].clone(), mia["myHeart"].clone()),
        (json!(false), json!(true))
    );
    let own = first(&get_ok(&t, &format!("/api/games/{g}/posts"), Some(&own_tok)).await);
    assert_eq!(
        (own["canDelete"].clone(), own["myHeart"].clone()),
        (json!(true), json!(false))
    );
    assert_eq!(own["hearts"], 1);

    // A deleted post leaves the list and the count.
    let r = empty(&t, Method::DELETE, "/api/posts/p24", &own_tok).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    let v = get_ok(&t, &format!("/api/games/{g}/posts"), None).await;
    assert_eq!(v["total"], 25);
    assert_eq!(ids(&v)[0], "pzz");

    // A draft: 404 for others, 200 for the owner (posts attached while it was published).
    insert_post(&t, "d1", &owner, Some(&draft), None, &at(1)).await;
    for tk in [None, Some(tok.as_str())] {
        let r = t.get(&format!("/api/games/{draft}/posts"), tk).await;
        assert_err(&r, StatusCode::NOT_FOUND, "not_found", "Game not found");
    }
    let v = get_ok(&t, &format!("/api/games/{draft}/posts"), Some(&own_tok)).await;
    assert_eq!(ids(&v), ["d1"]);
    assert_eq!(v["total"], 1);

    // Deleting a game detaches its posts (ON DELETE SET NULL): they belong to no list.
    delete_game(&t, &own_tok, &other).await;
    let gid: Option<String> = sqlx::query_scalar("SELECT game_id FROM posts WHERE id = 'x-other'")
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert_eq!(gid, None);
    let r = t.get(&format!("/api/games/{other}/posts"), None).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
}

// ---------------------------------------------------------------------------
// Collection posts
// ---------------------------------------------------------------------------

#[tokio::test]
async fn collection_posts_list() {
    let t = admin_app().await;
    let (own_tok, owner) = t.register("curator").await;
    let (tok, me) = t.register("mia").await;
    let (boss_tok, _) = t.register("boss").await;
    let g = game(&t, &own_tok, "G", true).await;
    let c = collection(&t, &own_tok, "C", "public").await;
    let c2 = collection(&t, &own_tok, "C2", "public").await;

    let r = t.get("/api/collections/nope/posts?page=x", None).await;
    assert_err(
        &r,
        StatusCode::NOT_FOUND,
        "not_found",
        "Collection not found",
    );
    let r = t
        .get(&format!("/api/collections/{c}/posts?page=x"), None)
        .await;
    assert_err(
        &r,
        StatusCode::BAD_REQUEST,
        "bad_request",
        "page must be an integer",
    );

    for i in 0..22u32 {
        let author = if i % 2 == 0 { &owner } else { &me };
        insert_post(&t, &format!("c{i:02}"), author, None, Some(&c), &at(i)).await;
    }
    insert_post(&t, "czz", &me, None, Some(&c), &at(21)).await;
    insert_post(&t, "x-c2", &me, None, Some(&c2), &at(40)).await;
    insert_post(&t, "x-game", &me, Some(&g), None, &at(41)).await;

    let v = get_ok(&t, &format!("/api/collections/{c}/posts"), None).await;
    assert_eq!(v["total"], 23);
    assert_eq!(v["perPage"], 20);
    assert_eq!(&ids(&v)[..3], ["c21", "czz", "c20"]);
    let v = get_ok(&t, &format!("/api/collections/{c}/posts?page=2"), None).await;
    assert_eq!(ids(&v), ["c02", "c01", "c00"]);
    let v = get_ok(&t, &format!("/api/collections/{c}/posts?perPage=99"), None).await;
    assert_eq!(v["perPage"], 50);
    let item = &items(&v)[0];
    assert_eq!(item["attachment"]["type"], "collection");
    assert_eq!(item["attachment"]["collection"]["id"], c.as_str());
    assert_eq!(item["canDelete"], false);
    let v = get_ok(&t, &format!("/api/collections/{c}/posts"), Some(&tok)).await;
    assert_eq!(items(&v)[1]["canDelete"], true, "mia wrote czz");
    let v = get_ok(&t, &format!("/api/collections/{c}/posts"), Some(&boss_tok)).await;
    assert!(items(&v).iter().all(|p| p["canDelete"] == true));

    // Private: 404 for others, 200 for the owner and an admin.
    set_visibility(&t, &own_tok, &c, "private").await;
    for tk in [None, Some(tok.as_str())] {
        let r = t.get(&format!("/api/collections/{c}/posts"), tk).await;
        assert_err(
            &r,
            StatusCode::NOT_FOUND,
            "not_found",
            "Collection not found",
        );
    }
    for tk in [&own_tok, &boss_tok] {
        let v = get_ok(&t, &format!("/api/collections/{c}/posts"), Some(tk)).await;
        assert_eq!(v["total"], 23);
    }

    // A deleted post leaves the list.
    let r = empty(&t, Method::DELETE, "/api/posts/czz", &tok).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    let v = get_ok(&t, &format!("/api/collections/{c}/posts"), Some(&own_tok)).await;
    assert_eq!(v["total"], 22);
    assert!(!ids(&v).contains(&"czz".to_string()));
}

// ---------------------------------------------------------------------------
// Query plans with statistics, and cost
// ---------------------------------------------------------------------------

async fn exec(db: &sqlx::SqlitePool, sql: &str) {
    let start = Instant::now();
    sqlx::query(sql).execute(db).await.unwrap();
    let took = start.elapsed();
    if took > Duration::from_secs(1) {
        let head: String = sql.chars().take(90).collect();
        eprintln!("slow statement ({took:?}): {head}");
    }
}

/// `users` users, `games` games (1 in 5 unpublished), `collections` collections (1 in 4
/// private), `per_user` history rows per user, and `posts` posts split between game and
/// collection attachments (1 in 10 without one). Ends with `ANALYZE`.
async fn populate(
    db: &sqlx::SqlitePool,
    users: u32,
    games: u32,
    collections: u32,
    per_user: u32,
    posts: u32,
) {
    exec(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO users (id, username, username_lower, email, email_lower, password_hash, \
               display_name, created_at) \
             SELECT printf('u%06d', i), printf('user%d', i), printf('user%d', i), \
                    printf('e%d', i), printf('e%d', i), 'h', printf('Player %d', i), \
                    '2026-01-01T00:00:00.000Z' FROM n",
            users - 1
        ),
    )
    .await;
    exec(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO games (id, owner_id, title, description, entry, width, height, \
               created_at, updated_at, first_published_at, last_updated_at, published, plays, \
               actions_json, controls_hint) \
             SELECT 'g' || i, printf('u%06d', i % {users}), printf('Game %d', i), '', \
                    'main.js', 800, 600, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    CASE WHEN i % 3 = 0 \
                      THEN strftime('%Y-%m-%dT%H:%M:%fZ', '2026-02-01', '+' || i || ' minutes') \
                    END, \
                    CASE WHEN i % 5 = 0 THEN 0 ELSE 1 END, i % 97, '[]', '' FROM n",
            games - 1
        ),
    )
    .await;
    exec(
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
    exec(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {u1}), \
               k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < {k1}) \
             INSERT OR IGNORE INTO play_history (user_id, game_id, last_played_at) \
             SELECT printf('u%06d', i), 'g' || ((i * 31 + j * 17) % {games}), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-03-01', \
                      '+' || ((i * 7 + j * 13) % 50000) || ' minutes') \
             FROM n JOIN k",
            u1 = users - 1,
            k1 = per_user - 1
        ),
    )
    .await;
    exec(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO posts (id, author_id, body, attachment_type, game_id, collection_id, \
               created_at) \
             SELECT 'p' || i, printf('u%06d', i % {users}), 'hello', \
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

fn first_search(plan: &[String]) -> String {
    plan.iter()
        .find(|d| d.starts_with("SCAN") || d.starts_with("SEARCH"))
        .cloned()
        .unwrap_or_default()
}

fn assert_history_plan(plan: &[String], label: &str) {
    let first = first_search(plan);
    assert!(
        first.starts_with("SEARCH h USING")
            && first.contains("INDEX idx_play_history_user_last (user_id=?)"),
        "{label}: {plan:?}"
    );
    assert!(
        has(plan, |d| d.starts_with("SEARCH g USING")
            && d.contains("(id=?)")),
        "{label}: {plan:?}"
    );
    assert!(!has(plan, |d| d.starts_with("SCAN")), "{label}: {plan:?}");
    assert!(
        !has(plan, |d| d.contains("USE TEMP B-TREE")),
        "{label}: {plan:?}"
    );
}

fn assert_posts_plan(plan: &[String], index: &str, label: &str) {
    assert!(
        has(plan, |d| d.starts_with("SEARCH p USING")
            && d.contains(index)),
        "{label}: {plan:?}"
    );
    assert!(
        has(plan, |d| d.starts_with("SEARCH u USING")
            && d.contains("(id=?)")),
        "{label}: {plan:?}"
    );
    assert!(!has(plan, |d| d.starts_with("SCAN")), "{label}: {plan:?}");
    assert!(
        !has(plan, |d| d.contains("USE TEMP B-TREE")),
        "{label}: {plan:?}"
    );
}

/// With `ANALYZE` (STAT4 when compiled in) statistics present, every F043 statement keeps its
/// intended plan, on a connection opened after `ANALYZE` and on one opened (and used) before.
#[tokio::test]
async fn f043_query_plans_with_statistics() {
    let t = setup().await;
    let db = &t.state.db;
    let mut stale = stats_conn(&t).await;
    let _: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
        .fetch_one(&mut stale)
        .await
        .unwrap();
    populate(db, 2000, 3000, 2000, 12, 20000).await;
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
    assert!(count(&t, "SELECT COUNT(*) FROM play_history").await >= 20000);
    assert!(count(&t, "SELECT COUNT(*) FROM posts").await >= 20000);

    for (when, conn) in [("after", &mut fresh), ("before", &mut stale)] {
        for user in ["u000001", "u001999"] {
            let page = [B::S(user), B::I(24), B::I(0)];
            let plan = plan_of(conn, HISTORY_PAGE_SQL, &page).await;
            assert_history_plan(&plan, &format!("history page, {user}, opened {when}"));
            let plan = plan_of(conn, HISTORY_COUNT_SQL, &page[..1]).await;
            assert_history_plan(&plan, &format!("history count, {user}, opened {when}"));
        }

        let gids = r#"["g1","g2","g3","g10","g25"]"#;
        let plan = plan_of(conn, &history_games_sql(), &[B::S(gids)]).await;
        let label = format!("history games, opened {when}");
        assert!(
            has(&plan, |d| d.starts_with("SEARCH g USING")
                && d.contains("(id=?)")),
            "{label}: {plan:?}"
        );
        assert!(
            has(&plan, |d| d.starts_with("SEARCH u USING")
                && d.contains("(id=?)")),
            "{label}: {plan:?}"
        );
        assert!(
            !has(&plan, |d| d.starts_with("SCAN g")
                || d.starts_with("SCAN u")),
            "{label}: {plan:?}"
        );

        for target in ["g2", "g4"] {
            let binds = [B::S(target), B::I(20), B::I(0)];
            let plan = plan_of(conn, &game_posts_page_sql(), &binds).await;
            assert_posts_plan(
                &plan,
                "idx_posts_game_created (game_id=?)",
                &format!("game posts, {target}, opened {when}"),
            );
            let plan = plan_of(conn, GAME_POSTS_COUNT_SQL, &binds[..1]).await;
            assert!(
                has(&plan, |d| d.contains("idx_posts_game_created (game_id=?)")),
                "game posts count, opened {when}: {plan:?}"
            );
        }
        for target in ["c3", "c5"] {
            let binds = [B::S(target), B::I(20), B::I(0)];
            let plan = plan_of(conn, &collection_posts_page_sql(), &binds).await;
            assert_posts_plan(
                &plan,
                "idx_posts_collection_created (collection_id=?)",
                &format!("collection posts, {target}, opened {when}"),
            );
            let plan = plan_of(conn, COLLECTION_POSTS_COUNT_SQL, &binds[..1]).await;
            assert!(
                has(&plan, |d| d
                    .contains("idx_posts_collection_created (collection_id=?)")),
                "collection posts count, opened {when}: {plan:?}"
            );
        }
    }

    // The FK actions still work after the index swap.
    let attached = count(&t, "SELECT COUNT(*) FROM posts WHERE game_id = 'g2'").await;
    assert!(attached > 0);
    exec(db, "DELETE FROM games WHERE id = 'g2'").await;
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM posts WHERE game_id = 'g2'").await,
        0
    );
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM posts WHERE attachment_type = 'game' AND game_id IS NULL"
        )
        .await,
        attached
    );
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM play_history WHERE game_id = 'g2'").await,
        0
    );
    exec(db, "DELETE FROM collections WHERE id = 'c3'").await;
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM posts WHERE collection_id = 'c3'").await,
        0
    );
}

/// Times one GET `runs` times through `router` with a token; returns the mean and the body.
async fn time_get(
    router: &axum::Router,
    uri: &str,
    token: Option<&str>,
    runs: u32,
) -> (Duration, Value) {
    use tower::ServiceExt;
    let mut last = Value::Null;
    let start = Instant::now();
    for _ in 0..runs {
        let mut req = axum::http::Request::builder().uri(uri);
        if let Some(tok) = token {
            req = req.header("authorization", format!("Bearer {tok}"));
        }
        let res = router
            .clone()
            .oneshot(req.body(axum::body::Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK, "{uri}");
        let body = axum::body::to_bytes(res.into_body(), usize::MAX)
            .await
            .unwrap();
        last = serde_json::from_slice(&body).unwrap();
    }
    (start.elapsed() / runs, last)
}

/// F043 cost at a realistic scale (20,000 users, 30,000 games, 20,000 collections, 600,000
/// history rows, 300,000 posts), with statistics present. Run on demand:
/// `cargo test --release --test f043 -- --ignored --nocapture f043_cost`.
#[tokio::test]
#[ignore]
async fn f043_cost() {
    let t = setup().await;
    let db = &t.state.db;
    let start = Instant::now();
    populate(db, 20000, 30000, 20000, 30, 300000).await;
    println!("populate + ANALYZE: {:?}", start.elapsed());

    // A heavy player: 2,000 history rows, about 1 in 5 for unpublished games.
    exec(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 1999) \
         INSERT OR IGNORE INTO play_history (user_id, game_id, last_played_at) \
         SELECT 'u000007', 'g' || (i * 11), \
                strftime('%Y-%m-%dT%H:%M:%fZ', '2026-05-01', '+' || i || ' minutes') FROM n",
    )
    .await;
    analyze_full(db).await;

    // A server start after the statistics exist, and a token for the heavy player.
    let state = webgame_server::AppState::new((*t.state.config).clone())
        .await
        .unwrap();
    let router = webgame_server::app(state.clone());
    let secret = &state.config.jwt_secret;
    let tok = webgame_server::auth::create_token(secret, "u000007").unwrap();
    let light = webgame_server::auth::create_token(secret, "u000008").unwrap();

    let runs = 20;
    for (uri, token) in [
        ("/api/users/me/history?perPage=4", Some(light.as_str())),
        ("/api/users/me/history", Some(light.as_str())),
        ("/api/users/me/history?perPage=4", Some(tok.as_str())),
        ("/api/users/me/history", Some(tok.as_str())),
        (
            "/api/users/me/history?perPage=48&page=40",
            Some(tok.as_str()),
        ),
        ("/api/games/g2/posts?perPage=5", None),
        ("/api/games/g2/posts?perPage=50&page=2", None),
        ("/api/collections/c3/posts?perPage=5", None),
        ("/api/collections/c3/posts?perPage=50", Some(tok.as_str())),
    ] {
        let (mean, v) = time_get(&router, uri, token, runs).await;
        println!(
            "{uri} ({}): {mean:?} per request (total {}, {} items)",
            if token.is_some() {
                "signed in"
            } else {
                "anonymous"
            },
            v["total"],
            v["items"].as_array().map_or(0, Vec::len)
        );
    }

    let mut conn = stats_conn(&t).await;
    let statements: Vec<(&str, String, Vec<B>)> = vec![
        (
            "history page (heavy)",
            HISTORY_PAGE_SQL.to_string(),
            vec![B::S("u000007"), B::I(24), B::I(0)],
        ),
        (
            "history count (heavy)",
            HISTORY_COUNT_SQL.to_string(),
            vec![B::S("u000007")],
        ),
        (
            "game posts page",
            game_posts_page_sql(),
            vec![B::S("g2"), B::I(20), B::I(0)],
        ),
        (
            "game posts count",
            GAME_POSTS_COUNT_SQL.to_string(),
            vec![B::S("g2")],
        ),
        (
            "collection posts page",
            collection_posts_page_sql(),
            vec![B::S("c3"), B::I(20), B::I(0)],
        ),
    ];
    for (label, sql, binds) in &statements {
        for d in plan_of(&mut conn, sql, binds).await {
            println!("{label} plan: {d}");
        }
        let (mean, rows) = time_sql(&mut conn, sql, binds, runs).await;
        println!("{label}: {mean:?} ({rows} rows)");
    }

    // The write: one upsert per accepted play.
    let start = Instant::now();
    for i in 0..1000 {
        record_history(&state, "u000009", &format!("g{}", i * 7), &at(i % 60)).await;
    }
    println!("record_history: {:?} per call", start.elapsed() / 1000);
}
