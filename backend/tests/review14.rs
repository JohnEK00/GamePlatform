//! REVIEW-2026-12-11-14 backend findings:
//! - H1: the search gate (`SEARCH_CONCURRENCY` permits, 503 `unavailable` + `Retry-After: 1`),
//!   `Limit::Search` on `GET /api/games?q=`, IPv6 clients keyed by /64, and the
//!   `collections.published_games` counter (migration 0030) behind the collections search.
//! - M1: the tags snapshot behind `GET /api/tags`, the unfiltered tags index and the unfiltered
//!   tags count of `GET /api/search`.

mod common;

use std::time::Duration;

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{Value, json};
use webgame_server::routes::search::{TagSort, tags_capped_sql, tags_page_sql, tags_total_sql};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async fn exec(db: &sqlx::SqlitePool, sql: &str) {
    sqlx::query(sql).execute(db).await.unwrap();
}

async fn get_ok(t: &TestApp, uri: &str, tok: Option<&str>) -> Value {
    let r = t.get(uri, tok).await;
    assert_eq!(r.status, StatusCode::OK, "{uri}: {}", r.text());
    r.json()
}

async fn insert_user(t: &TestApp, id: &str, username: &str) {
    sqlx::query(
        "INSERT INTO users (id, username, username_lower, email, email_lower, password_hash, \
         display_name, created_at) VALUES (?1, ?2, ?2, ?1, ?1, 'h', ?2, \
         '2026-01-01T00:00:00.000Z')",
    )
    .bind(id)
    .bind(username)
    .execute(&t.state.db)
    .await
    .unwrap();
}

async fn insert_game(t: &TestApp, id: &str, owner: &str, published: bool, tags: &[&str]) {
    sqlx::query(
        "INSERT INTO games (id, owner_id, title, description, entry, width, height, created_at, \
         updated_at, first_published_at, published, actions_json, controls_hint) \
         VALUES (?1, ?2, ?1, '', 'main.js', 800, 600, '2026-03-01T00:00:00.000Z', \
         '2026-03-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z', ?3, '[]', '')",
    )
    .bind(id)
    .bind(owner)
    .bind(published)
    .execute(&t.state.db)
    .await
    .unwrap();
    for (i, tag) in tags.iter().enumerate() {
        sqlx::query("INSERT INTO game_tags (game_id, tag, position) VALUES (?, ?, ?)")
            .bind(id)
            .bind(tag)
            .bind(i as i64)
            .execute(&t.state.db)
            .await
            .unwrap();
    }
}

async fn insert_collection(t: &TestApp, id: &str, owner: &str, title: &str) {
    sqlx::query(
        "INSERT INTO collections (id, owner_id, title, description, visibility, created_at, \
         updated_at) VALUES (?1, ?2, ?3, '', 'public', '2026-01-01T00:00:00.000Z', \
         '2026-01-01T00:00:00.000Z')",
    )
    .bind(id)
    .bind(owner)
    .bind(title)
    .execute(&t.state.db)
    .await
    .unwrap();
}

async fn add_to(t: &TestApp, cid: &str, gid: &str) {
    sqlx::query(
        "INSERT INTO collection_games (collection_id, game_id, position, added_at) \
         VALUES (?, ?, (SELECT COUNT(*) FROM collection_games WHERE collection_id = ?), \
         '2026-01-01T00:00:00.000Z')",
    )
    .bind(cid)
    .bind(gid)
    .bind(cid)
    .execute(&t.state.db)
    .await
    .unwrap();
}

fn assert_busy(r: &Resp, uri: &str) {
    assert_eq!(
        r.status,
        StatusCode::SERVICE_UNAVAILABLE,
        "{uri}: {}",
        r.text()
    );
    let v = r.json();
    assert_eq!(v["error"]["code"], "unavailable", "{uri}");
    assert_eq!(
        v["error"]["message"], "Search is busy; try again in a moment",
        "{uri}"
    );
    assert_eq!(r.header("retry-after"), "1", "{uri}");
}

/// Every search request shape the gate covers.
const GATED: [&str; 6] = [
    "/api/search?q=pu",
    "/api/search/people?q=ava",
    "/api/search/collections?q=picks",
    "/api/search/tags?q=pu",
    "/api/games?q=pu",
    "/api/games?q=pu&sort=relevance&page=2",
];

async fn small_catalogue(t: &TestApp) {
    insert_user(t, "u1", "ava").await;
    insert_game(t, "g1", "u1", true, &["puzzle"]).await;
    insert_collection(t, "c1", "u1", "Picks").await;
    add_to(t, "c1", "g1").await;
}

// ---------------------------------------------------------------------------
// H1: the search gate
// ---------------------------------------------------------------------------

/// With every permit taken, each search request answers 503 at once, while ordinary pages,
/// the snapshot-served tags index and validation errors are unaffected. Releasing the permits
/// restores search.
#[tokio::test]
async fn saturated_gate_is_a_503_and_ordinary_pages_still_work() {
    let t = setup().await;
    small_catalogue(&t).await;
    assert_eq!(
        t.state.search_slots.available_permits(),
        3,
        "default 3 (review 15)"
    );
    for uri in GATED {
        get_ok(&t, uri, None).await;
    }
    assert_eq!(
        t.state.search_slots.available_permits(),
        3,
        "permits returned"
    );

    let held = t
        .state
        .search_slots
        .clone()
        .try_acquire_many_owned(3)
        .unwrap();
    for uri in GATED {
        assert_busy(&t.get(uri, None).await, uri);
    }
    // Signed in too.
    let (tok, _) = t.register("mia").await;
    assert_busy(&t.get("/api/search?q=pu", Some(&tok)).await, "signed in");
    // Validation runs before the gate.
    let r = t.get("/api/search?q=", None).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    let r = t.get("/api/games?q=pu&sort=bogus", None).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    // Not search: no permit needed.
    for uri in [
        "/api/games",
        "/api/games?q=%20%20",
        "/api/games?sort=popular",
        "/api/games?tag=puzzle",
        "/api/games/g1",
        "/api/tags",
        "/api/search/tags",
        "/api/search/tags?sort=name&page=2",
        "/api/search/people?q=%40",
        "/api/collections",
        "/api/creators",
    ] {
        get_ok(&t, uri, None).await;
    }
    get_ok(&t, "/api/games?owner=me", Some(&tok)).await;

    drop(held);
    for uri in GATED {
        get_ok(&t, uri, None).await;
    }
}

/// `SEARCH_CONCURRENCY` sets the permit count; one free permit serves one search at a time.
#[tokio::test]
async fn gate_size_follows_search_concurrency() {
    // Not the default (3 since review 15), so the setting is what is tested.
    let t = setup_with(|c| c.search_concurrency = 4).await;
    small_catalogue(&t).await;
    assert_eq!(t.state.search_slots.available_permits(), 4);
    let held = t
        .state
        .search_slots
        .clone()
        .try_acquire_many_owned(3)
        .unwrap();
    // One permit left: sequential searches all pass.
    for uri in GATED {
        get_ok(&t, uri, None).await;
    }
    assert_eq!(t.state.search_slots.available_permits(), 1);
    let last = t.state.search_slots.clone().try_acquire_owned().unwrap();
    assert_busy(&t.get("/api/search?q=pu", None).await, "full");
    drop((held, last));
    assert_eq!(t.state.search_slots.available_permits(), 4);
}

/// A 503 from the gate gives the `Limit::Search` token back, but (review 15 M1) at most once
/// per second per bucket: polling faster than `Retry-After` spends the quota. The limit itself
/// is checked first, so a limited client gets 429, not 503.
#[tokio::test]
async fn busy_refunds_the_search_token_and_the_limit_comes_first() {
    let t = setup_with(|c| {
        c.rate_limit = true;
        c.search_wait = Duration::ZERO;
    })
    .await;
    small_catalogue(&t).await;
    let held = t
        .state
        .search_slots
        .clone()
        .try_acquire_many_owned(3)
        .unwrap();
    // One busy answer a second is free (the clock moves 1 s between them).
    for i in 0..200 {
        let uri = GATED[i % GATED.len()];
        assert_busy(&t.get(uri, None).await, uri);
        t.clock.advance(Duration::from_secs(1));
    }
    drop(held);
    // The whole bucket is still there.
    for i in 0..120 {
        get_ok(&t, GATED[i % GATED.len()], None).await;
    }
    let held = t
        .state
        .search_slots
        .clone()
        .try_acquire_many_owned(3)
        .unwrap();
    let r = t.get("/api/search?q=pu", None).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{}", r.text());
    assert_eq!(r.error_code(), "rate_limited");
    drop(held);
}

// ---------------------------------------------------------------------------
// H1: `Limit::Search` on `GET /api/games?q=`
// ---------------------------------------------------------------------------

#[tokio::test]
async fn games_q_takes_the_shared_search_token() {
    let t = setup_with(|c| c.rate_limit = true).await;
    small_catalogue(&t).await;
    for i in 0..120 {
        let uri = if i % 2 == 0 {
            "/api/games?q=pu"
        } else {
            "/api/games?q=g&sort=relevance"
        };
        get_ok(&t, uri, None).await;
    }
    for uri in ["/api/games?q=pu", "/api/search?q=pu", "/api/search/tags"] {
        let r = t.get(uri, None).await;
        assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{uri}");
        assert_eq!(r.error_code(), "rate_limited");
        assert_eq!(r.header("retry-after"), "1");
    }
    // The limit comes before validation (as on `/api/search*`).
    let r = t.get("/api/games?q=pu&sort=bogus", None).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
    // Without `q` (or with a blank one) `GET /api/games` is not limited.
    for _ in 0..5 {
        get_ok(&t, "/api/games", None).await;
        get_ok(&t, "/api/games?q=", None).await;
        get_ok(&t, "/api/games?q=%20&sort=relevance", None).await;
        get_ok(&t, "/api/games?tag=puzzle", None).await;
    }
    // Review 15 M1: a signed-in user on the same address also spends the address's bucket.
    let (tok, _) = t.register("mia").await;
    let r = t.get("/api/games?q=pu", Some(&tok)).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{}", r.text());
    // 120/min refills one token every 0.5 s.
    t.clock.advance(Duration::from_millis(500));
    get_ok(&t, "/api/games?q=pu", None).await;
    assert_eq!(
        t.get("/api/search?q=pu", None).await.status,
        StatusCode::TOO_MANY_REQUESTS
    );
}

// ---------------------------------------------------------------------------
// H1: IPv6 clients keyed by /64
// ---------------------------------------------------------------------------

async fn search_from(t: &TestApp, ip: &str) -> StatusCode {
    t.send(
        Method::GET,
        "/api/search/tags",
        None,
        None,
        vec![],
        &[("x-forwarded-for", ip)],
    )
    .await
    .status
}

#[tokio::test]
async fn ipv6_addresses_in_one_64_share_a_bucket() {
    let t = setup_with(|c| {
        c.rate_limit = true;
        c.trust_proxy = 1;
    })
    .await;
    // 120 requests, each from another address of one /64.
    for i in 0..120u32 {
        let ip = format!("2001:db8:7:9:{:x}:{:x}::{:x}", i, i * 7, i + 1);
        assert_eq!(search_from(&t, &ip).await, StatusCode::OK, "{ip}");
    }
    for ip in ["2001:db8:7:9::ffff", "2001:DB8:7:9:abcd:ef01:2345:6789"] {
        assert_eq!(
            search_from(&t, ip).await,
            StatusCode::TOO_MANY_REQUESTS,
            "{ip}"
        );
    }
    // The neighbouring /64 and IPv4 clients have their own buckets.
    assert_eq!(search_from(&t, "2001:db8:7:a::1").await, StatusCode::OK);
    assert_eq!(search_from(&t, "203.0.113.5").await, StatusCode::OK);
    // IPv4 is unchanged: one address per bucket.
    for _ in 0..120 {
        assert_eq!(search_from(&t, "198.51.100.1").await, StatusCode::OK);
    }
    assert_eq!(
        search_from(&t, "198.51.100.1").await,
        StatusCode::TOO_MANY_REQUESTS
    );
    // An IPv4-mapped address is that IPv4 client.
    assert_eq!(
        search_from(&t, "::ffff:198.51.100.1").await,
        StatusCode::TOO_MANY_REQUESTS
    );
    assert_eq!(search_from(&t, "198.51.100.2").await, StatusCode::OK);
}

// ---------------------------------------------------------------------------
// H1: collections.published_games
// ---------------------------------------------------------------------------

/// Every collection's stored count equals a live count.
async fn assert_counters(t: &TestApp, step: &str) {
    let rows: Vec<(String, i64, i64)> = sqlx::query_as(
        "SELECT c.id, c.published_games, \
           (SELECT COUNT(*) FROM collection_games cg JOIN games g ON g.id = cg.game_id \
            WHERE cg.collection_id = c.id AND g.published = 1) \
         FROM collections c ORDER BY c.id",
    )
    .fetch_all(&t.state.db)
    .await
    .unwrap();
    for (id, stored, live) in rows {
        assert_eq!(stored, live, "{step}: collection {id}");
    }
}

async fn counter(t: &TestApp, cid: &str) -> i64 {
    sqlx::query_scalar("SELECT published_games FROM collections WHERE id = ?")
        .bind(cid)
        .fetch_one(&t.state.db)
        .await
        .unwrap()
}

#[tokio::test]
async fn published_games_follows_every_change() {
    let t = setup().await;
    let db = &t.state.db;
    insert_user(&t, "u1", "ava").await;
    insert_user(&t, "u2", "ben").await;
    insert_game(&t, "g1", "u2", true, &[]).await;
    insert_game(&t, "g2", "u2", false, &[]).await;
    insert_game(&t, "g3", "u1", true, &[]).await;
    insert_collection(&t, "c1", "u1", "One").await;
    insert_collection(&t, "c2", "u1", "Two").await;
    assert_eq!(counter(&t, "c1").await, 0);

    add_to(&t, "c1", "g1").await;
    add_to(&t, "c1", "g2").await;
    assert_eq!(counter(&t, "c1").await, 1);
    assert_counters(&t, "added").await;

    exec(db, "UPDATE games SET published = 1 WHERE id = 'g2'").await;
    assert_eq!(counter(&t, "c1").await, 2);
    exec(db, "UPDATE games SET published = 0 WHERE id = 'g1'").await;
    assert_eq!(counter(&t, "c1").await, 1);
    // No change of state, no change of count.
    exec(
        db,
        "UPDATE games SET published = 0, title = 'x' WHERE id = 'g1'",
    )
    .await;
    exec(db, "UPDATE games SET published = 1 WHERE id = 'g2'").await;
    assert_eq!(counter(&t, "c1").await, 1);
    assert_counters(&t, "publish toggles").await;

    // A repeated add (the app's ON CONFLICT DO NOTHING) inserts nothing and counts nothing.
    exec(
        db,
        "INSERT INTO collection_games (collection_id, game_id, position, added_at) \
         VALUES ('c1', 'g2', 9, 'x') ON CONFLICT DO NOTHING",
    )
    .await;
    assert_eq!(counter(&t, "c1").await, 1);

    exec(
        db,
        "DELETE FROM collection_games WHERE collection_id = 'c1' AND game_id = 'g2'",
    )
    .await;
    assert_eq!(counter(&t, "c1").await, 0);
    // Removing an unpublished game changes nothing.
    exec(
        db,
        "DELETE FROM collection_games WHERE collection_id = 'c1' AND game_id = 'g1'",
    )
    .await;
    assert_eq!(counter(&t, "c1").await, 0);
    add_to(&t, "c1", "g1").await;
    exec(db, "UPDATE games SET published = 1 WHERE id = 'g1'").await;
    assert_eq!(counter(&t, "c1").await, 1);
    assert_counters(&t, "removes").await;

    // One game in two collections.
    add_to(&t, "c2", "g1").await;
    add_to(&t, "c2", "g3").await;
    add_to(&t, "c2", "g2").await;
    assert_eq!(counter(&t, "c2").await, 3);
    exec(db, "UPDATE games SET published = 0 WHERE id = 'g1'").await;
    assert_eq!((counter(&t, "c1").await, counter(&t, "c2").await), (0, 2));
    exec(db, "UPDATE games SET published = 1 WHERE id = 'g1'").await;
    assert_eq!((counter(&t, "c1").await, counter(&t, "c2").await), (1, 3));

    // Deleting a published game (the FK cascade removes its collection rows) counts once.
    exec(db, "DELETE FROM games WHERE id = 'g3'").await;
    assert_eq!((counter(&t, "c1").await, counter(&t, "c2").await), (1, 2));
    assert_counters(&t, "game deleted").await;
    // Deleting an unpublished game in a collection changes nothing.
    exec(db, "UPDATE games SET published = 0 WHERE id = 'g2'").await;
    assert_eq!(counter(&t, "c2").await, 1);
    exec(db, "DELETE FROM games WHERE id = 'g2'").await;
    assert_eq!(counter(&t, "c2").await, 1);
    assert_counters(&t, "unpublished game deleted").await;

    // Deleting the games' owner cascades through games to collection_games.
    exec(db, "DELETE FROM users WHERE id = 'u2'").await;
    assert_eq!((counter(&t, "c1").await, counter(&t, "c2").await), (0, 0));
    assert_counters(&t, "owner deleted").await;

    // Deleting a collection (cascade from its rows) is fine.
    insert_game(&t, "g4", "u1", true, &[]).await;
    add_to(&t, "c1", "g4").await;
    assert_eq!(counter(&t, "c1").await, 1);
    exec(db, "DELETE FROM collections WHERE id = 'c1'").await;
    assert_counters(&t, "collection deleted").await;
    // And the collection owner's account.
    add_to(&t, "c2", "g4").await;
    exec(db, "DELETE FROM users WHERE id = 'u1'").await;
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM collections")
        .fetch_one(db)
        .await
        .unwrap();
    assert_eq!(left, 0);
}

/// Through the API: a game published, unpublished (owner edit and admin moderation path are
/// the same UPDATE) and deleted keeps the counter right.
#[tokio::test]
async fn published_games_through_the_api() {
    let t = setup().await;
    let (tok, uid) = t.register("ava").await;
    let game = t.create_game(&tok, "Puzzle Box", "puzzle", true).await;
    let gid = game["id"].as_str().unwrap().to_string();
    let hidden = t.create_game(&tok, "Draft", "", false).await;
    let hid = hidden["id"].as_str().unwrap().to_string();
    insert_collection(&t, "c1", &uid, "Picks").await;
    add_to(&t, "c1", &gid).await;
    add_to(&t, "c1", &hid).await;
    assert_eq!(counter(&t, "c1").await, 1);

    let r = t
        .json(
            Method::PATCH,
            &format!("/api/games/{gid}"),
            Some(&tok),
            json!({ "published": false }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(counter(&t, "c1").await, 0);
    let v = get_ok(&t, "/api/search/collections?q=picks", None).await;
    assert_eq!(v["total"], 0);

    let r = t
        .json(
            Method::PATCH,
            &format!("/api/games/{hid}"),
            Some(&tok),
            json!({ "published": true }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(counter(&t, "c1").await, 1);
    let v = get_ok(&t, "/api/search/collections?q=picks", None).await;
    assert_eq!(v["total"], 1);
    assert_eq!(
        get_ok(&t, "/api/search?q=picks", None).await["collections"],
        1
    );

    let r = t
        .send(
            Method::DELETE,
            &format!("/api/games/{hid}"),
            Some(&tok),
            None,
            vec![],
            &[],
        )
        .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.text());
    assert_eq!(counter(&t, "c1").await, 0);
    assert_counters(&t, "api").await;
    let v = get_ok(&t, "/api/search/collections?q=picks", None).await;
    assert_eq!(v["total"], 0);
    assert_eq!(
        get_ok(&t, "/api/search?q=picks", None).await["collections"],
        0
    );
}

/// Migration 0030 backfills the counter from existing rows and installs the triggers.
#[tokio::test]
async fn migration_backfills_published_games() {
    let t = setup().await;
    let db = &t.state.db;
    for trg in [
        "trg_collection_games_insert",
        "trg_collection_games_delete",
        "trg_games_published_collections",
        "trg_games_delete_collections",
    ] {
        exec(db, &format!("DROP TRIGGER {trg}")).await;
    }
    exec(db, "ALTER TABLE collections DROP COLUMN published_games").await;
    insert_user(&t, "u1", "ava").await;
    insert_game(&t, "g1", "u1", true, &[]).await;
    insert_game(&t, "g2", "u1", true, &[]).await;
    insert_game(&t, "g3", "u1", false, &[]).await;
    insert_collection(&t, "c1", "u1", "One").await;
    insert_collection(&t, "c2", "u1", "Two").await;
    insert_collection(&t, "c3", "u1", "Three").await;
    for (c, g) in [("c1", "g1"), ("c1", "g2"), ("c1", "g3"), ("c2", "g3")] {
        add_to(&t, c, g).await;
    }

    sqlx::raw_sql(include_str!("../migrations/0030_review14.sql"))
        .execute(db)
        .await
        .unwrap();
    assert_eq!(counter(&t, "c1").await, 2);
    assert_eq!(counter(&t, "c2").await, 0);
    assert_eq!(counter(&t, "c3").await, 0);
    // The triggers are back.
    exec(db, "UPDATE games SET published = 1 WHERE id = 'g3'").await;
    assert_eq!((counter(&t, "c1").await, counter(&t, "c2").await), (3, 1));
    assert_counters(&t, "after migration").await;
}

// ---------------------------------------------------------------------------
// M1: the tags snapshot
// ---------------------------------------------------------------------------

/// `GET /api/tags` before review 14.
const OLD_API_TAGS_SQL: &str = "SELECT t.tag, COUNT(*) AS cnt FROM game_tags t \
     JOIN games g ON g.id = t.game_id WHERE g.published = 1 \
     GROUP BY t.tag ORDER BY cnt DESC, t.tag ASC LIMIT 50";

fn tag_pairs(v: &Value) -> Vec<(String, i64)> {
    v.as_array()
        .unwrap_or_else(|| panic!("not an array: {v}"))
        .iter()
        .map(|t| {
            (
                t["tag"].as_str().unwrap().to_string(),
                t["count"].as_i64().unwrap(),
            )
        })
        .collect()
}

/// A catalogue with many ties and tags whose byte order differs from a naive one.
async fn tag_catalogue(t: &TestApp) {
    insert_user(t, "u1", "ava").await;
    let odd = ["a-b", "a_b", "ab", "a0", "zz", "é", "ä", "~"];
    for i in 0..45u32 {
        let mut tags = vec![
            format!("t{:02}", i % 7),
            format!("s{:02}", 10 + i % 13),
            format!("x{i}"),
        ];
        tags.push(odd[i as usize % odd.len()].to_string());
        let refs: Vec<&str> = tags.iter().map(String::as_str).collect();
        insert_game(t, &format!("g{i}"), "u1", true, &refs).await;
    }
    // Unpublished games' tags never count.
    insert_game(t, "h1", "u1", false, &["hidden-only", "t00", "ab"]).await;
    insert_game(t, "h2", "u1", false, &["hidden-only"]).await;
}

#[tokio::test]
async fn tags_snapshot_matches_the_old_sql() {
    let t = setup().await;
    tag_catalogue(&t).await;
    let db = &t.state.db;

    // GET /api/tags.
    let old: Vec<(String, i64)> = sqlx::query_as(OLD_API_TAGS_SQL)
        .fetch_all(db)
        .await
        .unwrap();
    assert_eq!(old.len(), 50);
    let v = get_ok(&t, "/api/tags", None).await;
    assert_eq!(tag_pairs(&v), old);
    assert!(!tag_pairs(&v).iter().any(|(tag, _)| tag == "hidden-only"));

    // The tags index, both sorts, every page at several page sizes.
    let total: i64 = sqlx::query_scalar(&tags_total_sql(false))
        .fetch_one(db)
        .await
        .unwrap();
    assert!(total > 70, "{total}");
    for (sort, name) in [(TagSort::Count, "count"), (TagSort::Name, "name")] {
        for per_page in [1i64, 7, 50, 100, 200] {
            let pages = (total + per_page - 1) / per_page;
            for page in 1..=pages + 1 {
                let offset = (page - 1) * per_page;
                let old: Vec<(String, i64)> = sqlx::query_as(&tags_page_sql(false, sort))
                    .bind(per_page)
                    .bind(offset)
                    .fetch_all(db)
                    .await
                    .unwrap();
                let uri = format!("/api/search/tags?sort={name}&page={page}&perPage={per_page}");
                let v = get_ok(&t, &uri, None).await;
                assert_eq!(tag_pairs(&v["items"]), old, "{uri}");
                assert_eq!(v["total"], total, "{uri}");
                assert_eq!(v["page"], page, "{uri}");
                assert_eq!(v["perPage"], per_page, "{uri}");
            }
        }
    }
    // Defaults (sort=count, perPage=100) and `q` that is only `#`.
    let v = get_ok(&t, "/api/search/tags", None).await;
    let old: Vec<(String, i64)> = sqlx::query_as(&tags_page_sql(false, TagSort::Count))
        .bind(100)
        .bind(0)
        .fetch_all(db)
        .await
        .unwrap();
    assert_eq!(tag_pairs(&v["items"]), old);
    let v = get_ok(&t, "/api/search/tags?q=%23", None).await;
    assert_eq!(tag_pairs(&v["items"]), old);

    // The unfiltered count of GET /api/search (`q` = `#`).
    let capped: i64 = sqlx::query_scalar(&tags_capped_sql(false))
        .fetch_one(db)
        .await
        .unwrap();
    let v = get_ok(&t, "/api/search?q=%23", None).await;
    assert_eq!(v["tags"], capped.min(1000));
    assert_eq!(v["tags"], total);
    // Filtered searches still run live SQL.
    let v = get_ok(&t, "/api/search/tags?q=hidden", None).await;
    assert_eq!(v["total"], 0);
    let v = get_ok(&t, "/api/search/tags?q=%23T0", None).await;
    assert_eq!(v["total"], 7);
}

/// The unfiltered tags count is capped at 1000 like the others.
#[tokio::test]
async fn tags_snapshot_count_is_capped() {
    let t = setup().await;
    insert_user(&t, "u1", "ava").await;
    insert_game(&t, "g1", "u1", true, &[]).await;
    exec(
        &t.state.db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 1004) \
         INSERT INTO game_tags (game_id, tag, position) SELECT 'g1', printf('tag%04d', i), i \
         FROM n",
    )
    .await;
    let v = get_ok(&t, "/api/search?q=%23", None).await;
    assert_eq!(v["tags"], 1000);
    let v = get_ok(&t, "/api/search/tags?sort=name&page=6&perPage=200", None).await;
    assert_eq!(v["total"], 1005);
    let items = tag_pairs(&v["items"]);
    assert_eq!(items.len(), 5);
    assert_eq!(items[4], ("tag1004".to_string(), 1));
    assert_eq!(
        get_ok(&t, "/api/tags", None)
            .await
            .as_array()
            .unwrap()
            .len(),
        50
    );
}

/// With a TTL the snapshot is built at startup and refreshed by the creators task (here by
/// hand): reads never rebuild it, so a publish shows up at the next refresh.
#[tokio::test]
async fn tags_snapshot_refreshes_on_the_creators_ttl() {
    let t = setup_with(|c| c.creators_ttl = Duration::from_secs(3600)).await;
    assert_eq!(t.state.tags.refresh_count(), 1, "startup build");
    insert_user(&t, "u1", "ava").await;
    insert_game(&t, "g1", "u1", true, &["puzzle", "arcade"]).await;

    let v = get_ok(&t, "/api/tags", None).await;
    assert_eq!(tag_pairs(&v), []);
    assert_eq!(get_ok(&t, "/api/search/tags", None).await["total"], 0);
    assert_eq!(get_ok(&t, "/api/search?q=%23", None).await["tags"], 0);

    assert!(t.state.tags.refresh_now(&t.state.db).await);
    let v = get_ok(&t, "/api/tags", None).await;
    assert_eq!(
        tag_pairs(&v),
        [("arcade".to_string(), 1), ("puzzle".to_string(), 1)]
    );
    assert_eq!(get_ok(&t, "/api/search/tags", None).await["total"], 2);
    assert_eq!(get_ok(&t, "/api/search?q=%23", None).await["tags"], 2);
    // Filtered search is live.
    insert_game(&t, "g2", "u1", true, &["puzzle"]).await;
    let v = get_ok(&t, "/api/search/tags?q=puz", None).await;
    assert_eq!(v["items"][0]["count"], 2);
    assert_eq!(tag_pairs(&get_ok(&t, "/api/tags", None).await)[1].1, 1);

    exec(&t.state.db, "UPDATE games SET published = 0").await;
    assert!(t.state.tags.refresh_now(&t.state.db).await);
    assert_eq!(tag_pairs(&get_ok(&t, "/api/tags", None).await), []);
    assert_eq!(t.state.tags.refresh_count(), 3, "reads never refresh");
}

/// Never built: the snapshot's 503 (as for creators and collections), then normal service
/// once a build succeeds.
#[tokio::test]
async fn tags_snapshot_never_built_is_a_503() {
    let t = setup().await;
    insert_user(&t, "u1", "ava").await;
    insert_game(&t, "g1", "u1", true, &["puzzle"]).await;
    exec(&t.state.db, "ALTER TABLE game_tags RENAME TO game_tags_off").await;
    // (`GET /api/search?q=%23` would fail earlier: its games count reads `game_tags` live.)
    for uri in [
        "/api/tags",
        "/api/search/tags",
        "/api/search/tags?sort=name",
    ] {
        let r = t.get(uri, None).await;
        assert_eq!(r.status, StatusCode::SERVICE_UNAVAILABLE, "{uri}");
        let v = r.json();
        assert_eq!(v["error"]["code"], "unavailable", "{uri}");
        let secs: u64 = r.header("retry-after").parse().unwrap();
        assert!((1..=60).contains(&secs), "{secs}");
        assert_eq!(
            v["error"]["message"],
            format!("The tags list is temporarily unavailable; try again in {secs} seconds")
        );
    }
    assert_eq!(
        t.state.tags.failure_count(),
        1,
        "no retry inside the backoff"
    );
    exec(&t.state.db, "ALTER TABLE game_tags_off RENAME TO game_tags").await;
    assert!(t.state.tags.refresh_now(&t.state.db).await);
    let v = get_ok(&t, "/api/tags", None).await;
    assert_eq!(tag_pairs(&v), [("puzzle".to_string(), 1)]);
}
