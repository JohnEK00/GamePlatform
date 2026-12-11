//! REVIEW-2026-12-10-13 backend findings:
//! - M1: `GET /api/collections` reads the explore snapshot (`collections_snapshot`) for `total`
//!   and the order; the page's rows are read live by id and re-checked.
//! - L1: the spotlight pick is memoised per UTC day.
//! - L2: an admin `clearProfile` patches the creators snapshot at once.
//! - L3: snapshot failure paths (stale snapshot kept, backoff, 503 when never built).

mod common;

use std::time::{Duration, Instant};

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use chrono::Utc;
use common::*;
use serde_json::{Value, json};
use tower::ServiceExt;
use webgame_server::AppState;
use webgame_server::routes::collections::{explore_ids_sql, explore_page_sql};
use webgame_server::routes::creators::{spotlight_index, utc_day_number};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn s(v: &Value) -> String {
    v.as_str()
        .unwrap_or_else(|| panic!("not a string: {v}"))
        .to_string()
}

fn ids(v: &Value) -> Vec<String> {
    v["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| s(&c["id"]))
        .collect()
}

async fn exec(db: &sqlx::SqlitePool, sql: &str) {
    let start = Instant::now();
    sqlx::query(sql).execute(db).await.unwrap();
    let took = start.elapsed();
    if took > Duration::from_secs(1) {
        let head: String = sql.chars().take(90).collect();
        eprintln!("slow statement ({took:?}): {head}");
    }
}

async fn get_ok(t: &TestApp, uri: &str, tok: Option<&str>) -> Value {
    let r = t.get(uri, tok).await;
    assert_eq!(r.status, StatusCode::OK, "{uri}: {}", r.text());
    r.json()
}

async fn insert_user(t: &TestApp, uid: &str, username: &str) {
    sqlx::query(
        "INSERT INTO users (id, username, username_lower, email, email_lower, password_hash, \
         display_name, created_at) VALUES (?1, ?2, ?3, ?1, ?1, 'h', ?2, '2026-01-01T00:00:00.000Z')",
    )
    .bind(uid)
    .bind(username)
    .bind(username.to_lowercase())
    .execute(&t.state.db)
    .await
    .unwrap();
}

async fn insert_game(t: &TestApp, gid: &str, owner: &str, published: bool) {
    sqlx::query(
        "INSERT INTO games (id, owner_id, title, entry, width, height, created_at, updated_at, \
         first_published_at, published, plays, actions_json, controls_hint) \
         VALUES (?1, ?2, ?1, 'main.js', 800, 600, '2026-03-01T00:00:00.000Z', \
         '2026-03-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z', ?3, 0, '[]', '')",
    )
    .bind(gid)
    .bind(owner)
    .bind(published)
    .execute(&t.state.db)
    .await
    .unwrap();
}

async fn insert_collection(t: &TestApp, cid: &str, owner: &str, visibility: &str, updated: u32) {
    sqlx::query(
        "INSERT INTO collections (id, owner_id, title, visibility, created_at, updated_at) \
         VALUES (?1, ?2, ?1, ?3, '2026-01-01T00:00:00.000Z', ?4)",
    )
    .bind(cid)
    .bind(owner)
    .bind(visibility)
    .bind(format!("2026-05-{updated:02}T00:00:00.000Z"))
    .execute(&t.state.db)
    .await
    .unwrap();
}

async fn add_to(t: &TestApp, cid: &str, games: &[&str]) {
    for (i, g) in games.iter().enumerate() {
        sqlx::query(
            "INSERT INTO collection_games (collection_id, game_id, position, added_at) \
             VALUES (?, ?, ?, '2026-01-01T00:00:00.000Z')",
        )
        .bind(cid)
        .bind(g)
        .bind(i as i64)
        .execute(&t.state.db)
        .await
        .unwrap();
    }
}

/// A GET against a router built from a second `AppState` (no `TestApp`).
async fn get_raw(router: &Router, uri: &str) -> (StatusCode, String, Value) {
    let res = router
        .clone()
        .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = res.status();
    let retry = res
        .headers()
        .get("retry-after")
        .map(|v| v.to_str().unwrap().to_string())
        .unwrap_or_default();
    let body = axum::body::to_bytes(res.into_body(), usize::MAX)
        .await
        .unwrap();
    (status, retry, serde_json::from_slice(&body).unwrap())
}

fn assert_unavailable(status: StatusCode, retry: &str, body: &Value, list: &str) {
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{body}");
    assert_eq!(body["error"]["code"], "unavailable", "{body}");
    let secs: u64 = retry
        .parse()
        .unwrap_or_else(|_| panic!("Retry-After {retry:?}"));
    assert!((1..=60).contains(&secs), "{secs}");
    assert_eq!(
        body["error"]["message"],
        format!("The {list} list is temporarily unavailable; try again in {secs} seconds")
    );
}

// ---------------------------------------------------------------------------
// M1: explore collections snapshot
// ---------------------------------------------------------------------------

/// With a TTL: `total`, membership and order wait for the refresh; the rows are re-checked
/// live, so a collection that stops qualifying disappears at once.
#[tokio::test]
async fn explore_is_served_from_the_snapshot_with_a_live_recheck() {
    let t = setup_with(|c| c.creators_ttl = Duration::from_secs(3600)).await;
    assert_eq!(t.state.explore.refresh_count(), 1, "startup build");
    insert_user(&t, "u1", "ava").await;
    for g in ["p1", "p2", "p3", "p4"] {
        insert_game(&t, g, "u1", true).await;
    }
    insert_collection(&t, "ca", "u1", "public", 1).await;
    add_to(&t, "ca", &["p1", "p2", "p3"]).await;
    insert_collection(&t, "cb", "u1", "public", 2).await;
    add_to(&t, "cb", &["p2", "p3", "p4"]).await;

    // The startup snapshot was empty.
    let v = get_ok(&t, "/api/collections", None).await;
    assert_eq!(v["total"], 0);
    assert_eq!(v["items"], json!([]));

    assert!(t.state.explore.refresh_now(&t.state.db).await);
    let v = get_ok(&t, "/api/collections", None).await;
    assert_eq!(ids(&v), ["cb", "ca"]);
    assert_eq!(v["total"], 2);
    assert_eq!(v["items"][0]["owner"]["username"], "ava");
    assert_eq!(v["items"][0]["gameCount"], 3);

    // A newer `updatedAt` moves "ca" up only at the next refresh; the title is live.
    exec(
        &t.state.db,
        "UPDATE collections SET updated_at = '2026-05-09T00:00:00.000Z', title = 'Renamed' \
         WHERE id = 'ca'",
    )
    .await;
    let v = get_ok(&t, "/api/collections", None).await;
    assert_eq!(ids(&v), ["cb", "ca"]);
    assert_eq!(v["items"][1]["title"], "Renamed");
    t.state.explore.refresh_now(&t.state.db).await;
    assert_eq!(
        ids(&get_ok(&t, "/api/collections", None).await),
        ["ca", "cb"]
    );

    // Made private: gone at once (`total` catches up at the refresh).
    exec(
        &t.state.db,
        "UPDATE collections SET visibility = 'private' WHERE id = 'cb'",
    )
    .await;
    let v = get_ok(&t, "/api/collections", None).await;
    assert_eq!(ids(&v), ["ca"]);
    assert_eq!(v["total"], 2);
    t.state.explore.refresh_now(&t.state.db).await;
    assert_eq!(get_ok(&t, "/api/collections", None).await["total"], 1);

    // Down to 2 published games: gone at once.
    exec(
        &t.state.db,
        "UPDATE games SET published = 0 WHERE id = 'p1'",
    )
    .await;
    let v = get_ok(&t, "/api/collections", None).await;
    assert_eq!(v["items"], json!([]));
    assert_eq!(v["total"], 1);
    t.state.explore.refresh_now(&t.state.db).await;
    assert_eq!(get_ok(&t, "/api/collections", None).await["total"], 0);

    // A newly eligible collection waits for the refresh.
    exec(
        &t.state.db,
        "UPDATE games SET published = 1 WHERE id = 'p1'",
    )
    .await;
    let v = get_ok(&t, "/api/collections", None).await;
    assert_eq!(v["total"], 0);
    t.state.explore.refresh_now(&t.state.db).await;
    let v = get_ok(&t, "/api/collections", None).await;
    assert_eq!(ids(&v), ["ca"]);

    // An out-of-range page costs no row query and keeps `total`.
    let v = get_ok(&t, "/api/collections?page=1000000&perPage=48", None).await;
    assert_eq!(v["items"], json!([]));
    assert_eq!(v["total"], 1);
    assert_eq!(v["page"], 1_000_000);
    assert_eq!(t.state.explore.refresh_count(), 6, "reads never refresh");
}

/// `EXPLAIN QUERY PLAN` details (`?1` bound to a one-id JSON array, `?2` to 0).
async fn plan_of(db: &sqlx::SqlitePool, sql: &str) -> Vec<String> {
    sqlx::query_as::<_, (i64, i64, i64, String)>(&format!("EXPLAIN QUERY PLAN {sql}"))
        .bind("[\"x\"]")
        .bind(0_i64)
        .fetch_all(db)
        .await
        .unwrap()
        .into_iter()
        .map(|r| r.3)
        .collect()
}

/// The page statement is a primary-key lookup per id; the refresh uses the list index; and
/// with `ANALYZE` statistics both run the published-game count from `collection_games` by
/// collection, then `games` by id (never `idx_games_pub_new`, which walks every published game
/// per collection).
#[tokio::test]
async fn explore_query_plans() {
    let t = setup().await;
    let db = &t.state.db;
    exec(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 199) \
         INSERT INTO users (id, username, username_lower, email, email_lower, password_hash, \
           display_name, created_at) \
         SELECT printf('u%04d', i), printf('user%d', i), printf('user%d', i), \
                printf('e%d', i), printf('e%d', i), 'h', 'U', '2026-01-01T00:00:00.000Z' FROM n",
    )
    .await;
    exec(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 2999) \
         INSERT INTO games (id, owner_id, title, entry, width, height, created_at, updated_at, \
           first_published_at, published, plays, actions_json, controls_hint) \
         SELECT 'g' || i, printf('u%04d', i % 200), 't', 'main.js', 800, 600, \
                '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', \
                '2026-01-01T00:00:00.000Z', CASE WHEN i % 5 = 0 THEN 0 ELSE 1 END, 0, '[]', '' \
         FROM n",
    )
    .await;
    exec(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 3999) \
         INSERT INTO collections (id, owner_id, title, visibility, created_at, updated_at) \
         SELECT 'c' || i, printf('u%04d', i % 200), 't', \
                CASE WHEN i % 4 = 0 THEN 'private' ELSE 'public' END, \
                '2026-01-01T00:00:00.000Z', printf('2026-02-01T00:%02d:%02d.000Z', i / 60 % 60, i % 60) \
         FROM n",
    )
    .await;
    exec(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 3999), \
           k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 7) \
         INSERT OR IGNORE INTO collection_games (collection_id, game_id, position, added_at) \
         SELECT 'c' || i, 'g' || ((i * 7 + j * 13) % 3000), j, '2026-01-01T00:00:00.000Z' \
         FROM n JOIN k ON j < CASE WHEN i % 10 = 0 THEN 8 ELSE 2 END",
    )
    .await;
    exec(db, "ANALYZE").await;

    let subquery_by_pk = |plan: &[String]| {
        assert!(
            plan.iter().any(|d| d.starts_with("SEARCH cg USING")
                && d.contains("sqlite_autoindex_collection_games_1 (collection_id=?)")),
            "{plan:?}"
        );
        assert!(
            plan.iter()
                .any(|d| d.starts_with("SEARCH g USING") && d.contains("(id=?)")),
            "{plan:?}"
        );
        assert!(
            !plan.iter().any(|d| d.contains("idx_games_pub_new")),
            "{plan:?}"
        );
    };
    let page = plan_of(db, &explore_page_sql()).await;
    assert!(
        page.iter().any(|d| d.starts_with("SEARCH c USING")),
        "{page:?}"
    );
    assert!(!page.iter().any(|d| d.starts_with("SCAN c")), "{page:?}");
    subquery_by_pk(&page);
    let ids = plan_of(db, &explore_ids_sql()).await;
    assert!(
        ids.iter()
            .any(|d| d.contains("idx_collections_public_updated")),
        "{ids:?}"
    );
    subquery_by_pk(&ids);

    // The snapshot holds exactly the eligible ids, in list order.
    assert!(t.state.explore.refresh_now(db).await);
    let want: Vec<String> = sqlx::query_scalar(
        "SELECT c.id FROM collections c WHERE c.visibility = 'public' AND \
           (SELECT COUNT(*) FROM collection_games cg JOIN games g ON g.id = cg.game_id \
            WHERE cg.collection_id = c.id AND +g.published = 1) >= 3 \
         ORDER BY c.updated_at DESC, c.id DESC",
    )
    .fetch_all(db)
    .await
    .unwrap();
    assert!(!want.is_empty());
    let snap = t.state.explore.current().unwrap();
    assert_eq!(snap.len(), want.len());
    assert_eq!(snap.page(0, i64::MAX), want.as_slice());
}

/// Cost before and after M1 on the reviewer's `coll.mjs` catalogue (5,000 users, 30,000
/// games with 80% published, 40,000 collections with 75% public, 1 in 10 holding 8 games and
/// the rest 2). Run on demand:
/// `cargo test --test review13 -- --ignored --nocapture collections_cost`.
#[tokio::test]
#[ignore]
async fn collections_cost() {
    let t = setup_with(|c| c.creators_ttl = Duration::from_secs(3600)).await;
    let db = &t.state.db;
    exec(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 4999) \
         INSERT INTO users (id, username, username_lower, email, email_lower, password_hash, \
           display_name, created_at) \
         SELECT printf('u%06d', i), printf('user%d', i), printf('user%d', i), \
                printf('e%d', i), printf('e%d', i), 'h', printf('User %d', i), \
                '2026-01-01T00:00:00.000Z' FROM n",
    )
    .await;
    exec(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 29999) \
         INSERT INTO games (id, owner_id, title, entry, width, height, created_at, updated_at, \
           first_published_at, published, plays, actions_json, controls_hint) \
         SELECT 'g' || i, printf('u%06d', i % 5000), 't', 'main.js', 800, 600, \
                '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', \
                '2026-01-01T00:00:00.000Z', CASE WHEN i % 5 = 0 THEN 0 ELSE 1 END, i % 97, \
                '[]', '' FROM n",
    )
    .await;
    exec(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 39999) \
         INSERT INTO collections (id, owner_id, title, visibility, created_at, updated_at) \
         SELECT 'c' || i, printf('u%06d', i % 5000), 't', \
                CASE WHEN i % 4 = 0 THEN 'private' ELSE 'public' END, \
                strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes') FROM n",
    )
    .await;
    exec(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 39999), \
           k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 7) \
         INSERT OR IGNORE INTO collection_games (collection_id, game_id, position, added_at) \
         SELECT 'c' || i, 'g' || ((i * 7 + j * 13) % 30000), j, '2026-01-01T00:00:00.000Z' \
         FROM n JOIN k ON j < CASE WHEN i % 10 = 0 THEN 8 ELSE 2 END",
    )
    .await;
    exec(db, "ANALYZE").await;

    // Before: the pre-fix handler's two statements. As shipped (`JOIN`), this SQLite plans the
    // subquery from `idx_games_pub_new` once statistics exist, and the COUNT does not finish
    // in minutes here, so it is only planned, not run. The timed "before" uses the reviewer's
    // plan (`collection_games` first), forced with `CROSS JOIN`.
    let old_where = |join: &str| {
        format!(
            "WHERE c.visibility = 'public' \
               AND (SELECT COUNT(*) FROM collection_games cg {join} games g ON g.id = cg.game_id \
                    WHERE cg.collection_id = c.id AND g.published = 1) >= 3"
        )
    };
    let old_count = |join: &str| format!("SELECT COUNT(*) FROM collections c {}", old_where(join));
    let old_page = format!(
        "SELECT c.id, c.owner_id, c.title, c.description, c.visibility, c.created_at, \
         c.updated_at, u.id AS o_id, u.username AS o_username, u.display_name AS o_display_name, \
         u.avatar_ext AS o_avatar_ext, u.avatar_version AS o_avatar_version \
         FROM collections c JOIN users u ON u.id = c.owner_id {} \
         ORDER BY c.updated_at DESC, c.id DESC LIMIT ?1 OFFSET ?2",
        old_where("CROSS JOIN")
    );
    for (label, sql) in [
        ("before count, as shipped", old_count("JOIN")),
        ("before count, reviewer's plan", old_count("CROSS JOIN")),
        ("after refresh", explore_ids_sql()),
        ("after page", explore_page_sql()),
    ] {
        for d in plan_of(db, &sql).await {
            eprintln!("{label} plan: {d}");
        }
    }
    let old_count = old_count("CROSS JOIN");
    {
        // The page with 48 real ids, and the F008 summaries statement for them.
        let ids: Vec<String> = sqlx::query_scalar(&format!("{} LIMIT 48", explore_ids_sql()))
            .fetch_all(db)
            .await
            .unwrap();
        let ids_json = serde_json::to_string(&ids).unwrap();
        let place = vec!["?"; ids.len()].join(", ");
        let summaries = |join: &str| {
            format!(
                "SELECT cg.collection_id, g.id, g.thumbnail_ext, g.thumbnail_version \
                 FROM collection_games cg {join} games g ON g.id = cg.game_id \
                 WHERE cg.collection_id IN ({place}) AND (g.published = 1 OR g.owner_id = ?) \
                 ORDER BY cg.collection_id, cg.position, cg.added_at, cg.game_id"
            )
        };
        for (label, sql, json) in [
            ("page(48)", explore_page_sql(), true),
            ("summaries(48) before, JOIN", summaries("JOIN"), false),
            (
                "summaries(48) after, CROSS JOIN",
                summaries("CROSS JOIN"),
                false,
            ),
        ] {
            let explain = format!("EXPLAIN QUERY PLAN {sql}");
            let mut q = sqlx::query_as::<_, (i64, i64, i64, String)>(&explain);
            if json {
                q = q.bind(ids_json.clone());
            } else {
                for id in &ids {
                    q = q.bind(id.clone());
                }
                q = q.bind(None::<String>);
            }
            for (_, _, _, d) in q.fetch_all(db).await.unwrap() {
                eprintln!("{label} plan: {d}");
            }
            for run in 1..=3 {
                let start = Instant::now();
                let mut q = sqlx::query(&sql);
                if json {
                    q = q.bind(ids_json.clone());
                } else {
                    for id in &ids {
                        q = q.bind(id.clone());
                    }
                    q = q.bind(None::<String>);
                }
                let n = q.fetch_all(db).await.unwrap().len();
                eprintln!("{label} run {run}: {n} rows in {:?}", start.elapsed());
            }
        }
    }
    let runs = 20u32;
    let time_old = |limit: i64, offset: i64| {
        let (count, page) = (old_count.clone(), old_page.clone());
        let db = db.clone();
        async move {
            let start = Instant::now();
            for _ in 0..runs {
                let _: i64 = sqlx::query_scalar(&count).fetch_one(&db).await.unwrap();
                sqlx::query(&page)
                    .bind(limit)
                    .bind(offset)
                    .fetch_all(&db)
                    .await
                    .unwrap();
            }
            start.elapsed() / runs
        }
    };
    let before_home = time_old(3, 0).await;
    eprintln!("before, home page: {before_home:?}");
    let before_deep = time_old(48, 48 * 999_999).await;
    eprintln!("before, out-of-range page: {before_deep:?}");

    let start = Instant::now();
    assert!(t.state.explore.refresh_now(db).await);
    let refresh = start.elapsed();

    let app = &t;
    let time_new = move |uri: &'static str| {
        let t = app;
        async move {
            let start = Instant::now();
            for _ in 0..runs {
                let r = t.get(uri, None).await;
                assert_eq!(r.status, StatusCode::OK);
            }
            start.elapsed() / runs
        }
    };
    let after_home = time_new("/api/collections?perPage=3").await;
    let after_mid = time_new("/api/collections?page=20&perPage=48").await;
    let after_deep = time_new("/api/collections?page=1000000&perPage=48").await;
    let total = get_ok(&t, "/api/collections", None).await["total"].clone();
    println!(
        "eligible collections={total}: before (COUNT + page SQL per request) home {before_home:?}, \
         deep page {before_deep:?}; refresh {refresh:?}; after (HTTP request incl. summaries) \
         home {after_home:?}, page 20 of 48 {after_mid:?}, out-of-range page {after_deep:?}"
    );
}

// ---------------------------------------------------------------------------
// L1: spotlight memo per UTC day
// ---------------------------------------------------------------------------

/// `N` and the id positions change during the day; the pick stays. When the picked creator
/// loses their last published game, the next read picks again.
#[tokio::test]
async fn spotlight_is_stable_within_a_utc_day() {
    same_utc_day(|| async {
        // TTL 0: every read rebuilds, so only the memo can keep the pick.
        let t = setup().await;
        let mut creators: Vec<String> = Vec::new();
        for id in ["m1", "m2", "m3"] {
            insert_user(&t, id, id).await;
            insert_game(&t, &format!("{id}-g"), id, true).await;
            creators.push(id.to_string());
        }
        let day = utc_day_number(Utc::now());
        let fresh = |c: &[String]| {
            let mut c = c.to_vec();
            c.sort();
            c[spotlight_index(day, c.len() as i64) as usize].clone()
        };
        let v = get_ok(&t, "/api/creators/spotlight", None).await;
        let first = s(&v["creator"]["user"]["id"]);
        assert_eq!(first, fresh(&creators));

        // New creators whose ids sort first shift every position and grow N.
        let mut moved = false;
        for k in 0..12 {
            let id = format!("a{k:02}");
            insert_user(&t, &id, &id).await;
            insert_game(&t, &format!("{id}-g"), &id, true).await;
            creators.push(id);
            moved |= fresh(&creators) != first;
            let v = get_ok(&t, "/api/creators/spotlight", None).await;
            assert_eq!(
                s(&v["creator"]["user"]["id"]),
                first,
                "N = {}",
                creators.len()
            );
            assert_eq!(v["games"][0]["id"], format!("{first}-g"));
        }
        assert!(moved, "the test never changed the unmemoised pick");

        // The pick loses its only published game: re-pick from the current creators.
        exec(
            &t.state.db,
            &format!("UPDATE games SET published = 0 WHERE owner_id = '{first}'"),
        )
        .await;
        creators.retain(|c| c != &first);
        let v = get_ok(&t, "/api/creators/spotlight", None).await;
        let second = s(&v["creator"]["user"]["id"]);
        assert_ne!(second, first);
        assert_eq!(second, fresh(&creators));
        // The new pick sticks too, even when the first creator is eligible again.
        exec(
            &t.state.db,
            &format!("UPDATE games SET published = 1 WHERE owner_id = '{first}'"),
        )
        .await;
        let v = get_ok(&t, "/api/creators/spotlight", None).await;
        assert_eq!(s(&v["creator"]["user"]["id"]), second);
    })
    .await;
}

// ---------------------------------------------------------------------------
// L2: clearProfile and the creators snapshot
// ---------------------------------------------------------------------------

#[tokio::test]
async fn clear_profile_reaches_creators_and_spotlight_at_once() {
    let t = setup_with(|c| {
        c.creators_ttl = Duration::from_secs(3600);
        c.admin_usernames = vec!["boss".into()];
    })
    .await;
    let (admin, _) = t.register("boss").await;
    let (u_tok, uid) = t.register("uma").await;
    let (p_tok, _) = t.register("pat").await;
    t.create_game(&u_tok, "Kept", "", true).await;
    sqlx::query(
        "UPDATE users SET display_name = 'Bad Name', bio = 'bad bio', avatar_ext = 'png', \
         banner_ext = 'png' WHERE id = ?",
    )
    .bind(&uid)
    .execute(&t.state.db)
    .await
    .unwrap();
    assert!(t.state.creators.refresh_now(&t.state.db).await);
    let refreshes = t.state.creators.refresh_count();

    let v = get_ok(&t, "/api/creators", None).await;
    let c = &v["items"][0];
    assert_eq!(c["user"]["displayName"], "Bad Name");
    assert_eq!(c["bioExcerpt"], "bad bio");
    assert!(
        c["user"]["avatarUrl"].is_string() && c["bannerUrl"].is_string(),
        "{c}"
    );
    let sp = get_ok(&t, "/api/creators/spotlight", None).await;
    assert_eq!(sp["creator"]["user"]["displayName"], "Bad Name");

    let r = t
        .json(
            Method::POST,
            "/api/reports",
            Some(&p_tok),
            json!({ "targetType": "user", "targetId": uid, "reason": "offensive" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    let rid = s(&r.json()["id"]);
    let r = t
        .json(
            Method::POST,
            &format!("/api/admin/reports/{rid}/resolve"),
            Some(&admin),
            json!({ "action": "clearProfile" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());

    for c in [
        get_ok(&t, "/api/creators", None).await["items"][0].clone(),
        get_ok(&t, "/api/creators/spotlight", None).await["creator"].clone(),
    ] {
        assert_eq!(c["user"]["id"], uid.as_str());
        assert_eq!(c["user"]["displayName"], "uma", "{c}");
        assert_eq!(c["bioExcerpt"], "", "{c}");
        assert!(c["user"]["avatarUrl"].is_null(), "{c}");
        assert!(c["bannerUrl"].is_null(), "{c}");
        assert_eq!(c["games"], 1, "{c}");
    }
    assert_eq!(
        t.state.creators.refresh_count(),
        refreshes,
        "patched, not rebuilt"
    );
    // The next refresh agrees with the patch.
    t.state.creators.refresh_now(&t.state.db).await;
    let c = get_ok(&t, "/api/creators", None).await["items"][0].clone();
    assert_eq!(c["user"]["displayName"], "uma");
    assert!(c["bannerUrl"].is_null());
}

// ---------------------------------------------------------------------------
// L3: snapshot failure paths
// ---------------------------------------------------------------------------

/// A failed refresh keeps the previous snapshot and starts the backoff: reads inside it never
/// retry inline (TTL 0, so every other read would rebuild).
#[tokio::test]
async fn a_failed_refresh_keeps_the_snapshot_and_backs_off() {
    let t = setup().await;
    insert_user(&t, "u1", "ava").await;
    insert_game(&t, "g1", "u1", true).await;
    assert_eq!(get_ok(&t, "/api/creators", None).await["total"], 1);
    let (ok0, fail0) = (
        t.state.creators.refresh_count(),
        t.state.creators.failure_count(),
    );

    exec(&t.state.db, "ALTER TABLE follows RENAME TO follows_off").await;
    insert_user(&t, "u2", "ben").await;
    insert_game(&t, "g2", "u2", true).await;
    for uri in ["/api/creators", "/api/creators/spotlight", "/api/creators"] {
        let v = get_ok(&t, uri, None).await;
        if uri == "/api/creators" {
            assert_eq!(v["total"], 1, "previous snapshot");
        } else {
            assert_eq!(v["creator"]["user"]["id"], "u1");
        }
    }
    assert_eq!(t.state.creators.failure_count(), fail0 + 1, "one attempt");
    assert_eq!(t.state.creators.refresh_count(), ok0);
    assert!(t.state.creators.in_backoff());

    // Fixed: reads still wait out the backoff; an explicit refresh recovers.
    exec(&t.state.db, "ALTER TABLE follows_off RENAME TO follows").await;
    assert_eq!(get_ok(&t, "/api/creators", None).await["total"], 1);
    assert!(t.state.creators.refresh_now(&t.state.db).await);
    assert!(!t.state.creators.in_backoff());
    assert_eq!(get_ok(&t, "/api/creators", None).await["total"], 2);

    // The explore snapshot keeps its previous value the same way.
    for g in ["g3", "g4"] {
        insert_game(&t, g, "u1", true).await;
    }
    insert_collection(&t, "ca", "u1", "public", 1).await;
    add_to(&t, "ca", &["g1", "g3", "g4"]).await;
    assert!(t.state.explore.refresh_now(&t.state.db).await);
    assert_eq!(t.state.explore.current().unwrap().len(), 1);
    exec(
        &t.state.db,
        "ALTER TABLE collection_games RENAME TO collection_games_off",
    )
    .await;
    assert!(!t.state.explore.refresh_now(&t.state.db).await);
    assert_eq!(t.state.explore.current().unwrap().len(), 1);
    assert_eq!(t.state.explore.failure_count(), 1);
    exec(
        &t.state.db,
        "ALTER TABLE collection_games_off RENAME TO collection_games",
    )
    .await;
}

/// The background task: a failed refresh keeps serving the old snapshot, and the task retries
/// (after `min(TTL, 60 s)`) and recovers on its own.
#[tokio::test]
async fn the_background_refresh_survives_a_failure() {
    let t = setup_with(|c| c.creators_ttl = Duration::from_secs(1)).await;
    assert_eq!(t.state.creators.refresh_count(), 1, "startup build");
    insert_user(&t, "u1", "ava").await;
    insert_game(&t, "g1", "u1", true).await;
    exec(&t.state.db, "ALTER TABLE follows RENAME TO follows_off").await;

    let task = webgame_server::creators_snapshot::spawn_refresh(&t.state).unwrap();
    let deadline = Instant::now() + Duration::from_secs(20);
    while t.state.creators.failure_count() == 0 {
        assert!(Instant::now() < deadline, "no background attempt");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(t.state.creators.refresh_count(), 1);
    assert_eq!(get_ok(&t, "/api/creators", None).await["total"], 0, "old");

    exec(&t.state.db, "ALTER TABLE follows_off RENAME TO follows").await;
    while t.state.creators.refresh_count() < 2 {
        assert!(Instant::now() < deadline, "no retry after the failure");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    task.abort();
    assert_eq!(get_ok(&t, "/api/creators", None).await["total"], 1);
}

/// The startup build fails: the three discover endpoints answer 503 `unavailable` with
/// `Retry-After` (not an empty 200) and don't retry inside the backoff; once a refresh
/// succeeds they serve normally.
#[tokio::test]
async fn a_failed_startup_build_is_a_503_not_an_empty_list() {
    let t = setup_with(|c| c.creators_ttl = Duration::from_secs(3600)).await;
    insert_user(&t, "u1", "ava").await;
    insert_game(&t, "g1", "u1", true).await;
    exec(&t.state.db, "ALTER TABLE follows RENAME TO follows_off").await;
    exec(
        &t.state.db,
        "ALTER TABLE collection_games RENAME TO collection_games_off",
    )
    .await;

    // A second server start on the same database.
    let state = AppState::new((*t.state.config).clone()).await.unwrap();
    assert!(state.creators.current().is_none());
    assert!(state.explore.current().is_none());
    assert_eq!(state.creators.failure_count(), 1);
    assert_eq!(state.explore.failure_count(), 1);
    let router = webgame_server::app(state.clone());
    for (uri, list) in [
        ("/api/creators", "creators"),
        ("/api/creators/spotlight", "creators"),
        ("/api/collections", "collections"),
    ] {
        let (status, retry, body) = get_raw(&router, uri).await;
        assert_unavailable(status, &retry, &body, list);
    }
    assert_eq!(state.creators.failure_count(), 1, "no retry in the backoff");
    assert_eq!(state.explore.failure_count(), 1);

    exec(&t.state.db, "ALTER TABLE follows_off RENAME TO follows").await;
    exec(
        &t.state.db,
        "ALTER TABLE collection_games_off RENAME TO collection_games",
    )
    .await;
    assert!(state.creators.refresh_now(&state.db).await);
    assert!(state.explore.refresh_now(&state.db).await);
    let (status, _, body) = get_raw(&router, "/api/creators").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["total"], 1);
    let (status, _, body) = get_raw(&router, "/api/collections").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["total"], 0);
}

/// TTL 0 and nothing built yet: the read tries an inline build first (the failure count
/// moves), then answers 503.
#[tokio::test]
async fn ttl_zero_first_read_retries_inline_then_503() {
    let t = setup().await;
    exec(&t.state.db, "ALTER TABLE follows RENAME TO follows_off").await;
    let r = t.get("/api/creators", None).await;
    assert_unavailable(r.status, &r.header("retry-after"), &r.json(), "creators");
    assert_eq!(t.state.creators.failure_count(), 1);
    exec(&t.state.db, "ALTER TABLE follows_off RENAME TO follows").await;
}
