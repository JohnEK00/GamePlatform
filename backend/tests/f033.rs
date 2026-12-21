//! F033: search (`GET /api/search`, `/api/search/people`, `/api/search/collections`,
//! `/api/search/tags`), `sort=relevance` on `GET /api/games`, `Limit::Search` and the
//! `users.followers_count` migration (API § F033 additions, ARCHITECTURE § F033 additions).

mod common;

use std::time::{Duration, Instant};

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::Value;
use webgame_server::routes::collections::USER_COLLECTIONS_FILTER;
use webgame_server::routes::search::{
    PERSON_GAMES_SQL, TagSort, collections_capped_sql, collections_page_sql, collections_total_sql,
    games_capped_sql, people_capped_sql, people_page_sql, people_total_sql, tags_all_sql,
    tags_capped_sql, tags_page_sql, tags_total_sql,
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn assert_err(r: &Resp, status: StatusCode, code: &str, message: &str) {
    assert_eq!(r.status, status, "{}", r.text());
    let v = r.json();
    assert_eq!(v["error"]["code"], code, "{}", r.text());
    assert_eq!(v["error"]["message"], message, "{}", r.text());
}

fn assert_400(r: &Resp, message: &str) {
    assert_err(r, StatusCode::BAD_REQUEST, "bad_request", message);
}

async fn get_ok(t: &TestApp, uri: &str, tok: Option<&str>) -> Value {
    let r = t.get(uri, tok).await;
    assert_eq!(r.status, StatusCode::OK, "{uri}: {}", r.text());
    r.json()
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

fn items(v: &Value) -> &Vec<Value> {
    v["items"]
        .as_array()
        .unwrap_or_else(|| panic!("no items: {v}"))
}

fn usernames(v: &Value) -> Vec<String> {
    items(v)
        .iter()
        .map(|p| p["user"]["username"].as_str().unwrap().to_string())
        .collect()
}

fn ids(v: &Value) -> Vec<String> {
    items(v)
        .iter()
        .map(|c| c["id"].as_str().unwrap().to_string())
        .collect()
}

fn titles(v: &Value) -> Vec<String> {
    items(v)
        .iter()
        .map(|g| g["title"].as_str().unwrap().to_string())
        .collect()
}

fn tags(v: &Value) -> Vec<(String, i64)> {
    items(v)
        .iter()
        .map(|t| {
            (
                t["tag"].as_str().unwrap().to_string(),
                t["count"].as_i64().unwrap(),
            )
        })
        .collect()
}

fn person<'a>(v: &'a Value, username: &str) -> &'a Value {
    items(v)
        .iter()
        .find(|p| p["user"]["username"] == username)
        .unwrap_or_else(|| panic!("{username} not in {v}"))
}

async fn insert_user(t: &TestApp, id: &str, username: &str, display: &str, bio: &str) {
    sqlx::query(
        "INSERT INTO users (id, username, username_lower, email, email_lower, password_hash, \
         display_name, bio, created_at) VALUES (?1, ?2, ?3, ?1, ?1, 'h', ?4, ?5, \
         '2026-01-01T00:00:00.000Z')",
    )
    .bind(id)
    .bind(username)
    .bind(username.to_lowercase())
    .bind(display)
    .bind(bio)
    .execute(&t.state.db)
    .await
    .unwrap();
}

struct G<'a> {
    id: &'a str,
    owner: &'a str,
    title: &'a str,
    description: &'a str,
    published: bool,
    plays: i64,
    /// Minute offset of `created_at` (larger = newer).
    minute: u32,
    tags: &'a [&'a str],
}

async fn insert_game(t: &TestApp, g: G<'_>) {
    sqlx::query(
        "INSERT INTO games (id, owner_id, title, description, entry, width, height, created_at, \
         updated_at, first_published_at, published, plays, actions_json, controls_hint) \
         VALUES (?1, ?2, ?3, ?4, 'main.js', 800, 600, ?5, ?5, ?5, ?6, ?7, '[]', '')",
    )
    .bind(g.id)
    .bind(g.owner)
    .bind(g.title)
    .bind(g.description)
    .bind(format!("2026-03-01T00:{:02}:00.000Z", g.minute))
    .bind(g.published)
    .bind(g.plays)
    .execute(&t.state.db)
    .await
    .unwrap();
    for (i, tag) in g.tags.iter().enumerate() {
        sqlx::query("INSERT INTO game_tags (game_id, tag, position) VALUES (?, ?, ?)")
            .bind(g.id)
            .bind(tag)
            .bind(i as i64)
            .execute(&t.state.db)
            .await
            .unwrap();
    }
}

/// A published game with no tags, `plays` 0.
async fn quick_game(t: &TestApp, id: &str, owner: &str, published: bool) {
    insert_game(
        t,
        G {
            id,
            owner,
            title: id,
            description: "",
            published,
            plays: 0,
            minute: 0,
            tags: &[],
        },
    )
    .await;
}

async fn insert_collection(
    t: &TestApp,
    id: &str,
    owner: &str,
    title: &str,
    description: &str,
    visibility: &str,
    day: u32,
) {
    sqlx::query(
        "INSERT INTO collections (id, owner_id, title, description, visibility, created_at, \
         updated_at) VALUES (?1, ?2, ?3, ?4, ?5, '2026-01-01T00:00:00.000Z', ?6)",
    )
    .bind(id)
    .bind(owner)
    .bind(title)
    .bind(description)
    .bind(visibility)
    .bind(format!("2026-05-{day:02}T00:00:00.000Z"))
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

async fn sql_follow(t: &TestApp, follower: &str, followee: &str) {
    sqlx::query(
        "INSERT INTO follows (follower_id, followee_id, created_at) \
         VALUES (?, ?, '2026-01-01T00:00:00.000Z')",
    )
    .bind(follower)
    .bind(followee)
    .execute(&t.state.db)
    .await
    .unwrap();
}

async fn api_follow(t: &TestApp, tok: &str, username: &str, method: Method) {
    let r = t
        .send(
            method,
            &format!("/api/users/{username}/follow"),
            Some(tok),
            None,
            vec![],
            &[],
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
}

/// `(followers_count, COUNT(*) FROM follows)` for a user.
async fn follower_counts(t: &TestApp, uid: &str) -> (i64, i64) {
    let stored: i64 = sqlx::query_scalar("SELECT followers_count FROM users WHERE id = ?")
        .bind(uid)
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    let real: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM follows WHERE followee_id = ?")
        .bind(uid)
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    (stored, real)
}

// ---------------------------------------------------------------------------
// Migration
// ---------------------------------------------------------------------------

#[tokio::test]
async fn migration_backfills_followers_count() {
    let t = setup().await;
    let db = &t.state.db;
    for (id, name) in [("a", "ann"), ("b", "ben"), ("c", "cat")] {
        insert_user(&t, id, name, name, "").await;
    }
    // Back to the pre-0028 schema, with follows already in place.
    exec(db, "DROP TRIGGER trg_follows_insert").await;
    exec(db, "DROP TRIGGER trg_follows_delete").await;
    exec(db, "ALTER TABLE users DROP COLUMN followers_count").await;
    sql_follow(&t, "a", "c").await;
    sql_follow(&t, "b", "c").await;
    sql_follow(&t, "c", "a").await;

    sqlx::raw_sql(include_str!("../migrations/0028_f033.sql"))
        .execute(db)
        .await
        .unwrap();
    assert_eq!(follower_counts(&t, "c").await, (2, 2));
    assert_eq!(follower_counts(&t, "a").await, (1, 1));
    assert_eq!(follower_counts(&t, "b").await, (0, 0));
    // The triggers are back.
    sql_follow(&t, "a", "b").await;
    assert_eq!(follower_counts(&t, "b").await, (1, 1));
}

#[tokio::test]
async fn followers_count_follows_every_follow_change() {
    let t = setup().await;
    let (mia_tok, mia) = t.register("mia").await;
    let (bob_tok, _bob) = t.register("bob").await;
    let (_, ava) = t.register("ava").await;
    assert_eq!(follower_counts(&t, &ava).await, (0, 0));

    api_follow(&t, &mia_tok, "ava", Method::PUT).await;
    assert_eq!(follower_counts(&t, &ava).await, (1, 1));
    // A repeated follow inserts nothing and fires no trigger.
    api_follow(&t, &mia_tok, "ava", Method::PUT).await;
    assert_eq!(follower_counts(&t, &ava).await, (1, 1));
    api_follow(&t, &bob_tok, "ava", Method::PUT).await;
    assert_eq!(follower_counts(&t, &ava).await, (2, 2));
    api_follow(&t, &bob_tok, "ava", Method::DELETE).await;
    assert_eq!(follower_counts(&t, &ava).await, (1, 1));
    // An unfollow of someone not followed changes nothing.
    api_follow(&t, &bob_tok, "ava", Method::DELETE).await;
    assert_eq!(follower_counts(&t, &ava).await, (1, 1));
    api_follow(&t, &bob_tok, "ava", Method::PUT).await;
    assert_eq!(follower_counts(&t, &ava).await, (2, 2));

    // Deleting the follower's account cascades and decrements.
    sqlx::query("DELETE FROM users WHERE id = ?")
        .bind(&mia)
        .execute(&t.state.db)
        .await
        .unwrap();
    assert_eq!(follower_counts(&t, &ava).await, (1, 1));

    // People search reads the column.
    let v = get_ok(&t, "/api/search/people?q=ava", None).await;
    assert_eq!(person(&v, "ava")["followers"], 1);
}

// ---------------------------------------------------------------------------
// Validation and check order
// ---------------------------------------------------------------------------

#[tokio::test]
async fn validation_and_order_of_checks() {
    let t = setup().await;
    let a100 = "a".repeat(100);
    let a101 = "a".repeat(101);
    // 100 two-byte code points are fine; 101 are not.
    let e100 = "%C3%A9".repeat(100);
    let e101 = "%C3%A9".repeat(101);
    let too_long = "q must be at most 100 characters";

    for path in [
        "/api/search",
        "/api/search/people",
        "/api/search/collections",
    ] {
        for q in ["", "?q=", "?q=%20%20", "?q=%09&page=2"] {
            assert_400(&t.get(&format!("{path}{q}"), None).await, "q is required");
        }
        assert_400(&t.get(&format!("{path}?q={a101}"), None).await, too_long);
        assert_400(&t.get(&format!("{path}?q={e101}"), None).await, too_long);
        // Trimmed before the length check.
        get_ok(&t, &format!("{path}?q=%20{a100}%20"), None).await;
        get_ok(&t, &format!("{path}?q={e100}"), None).await;
        // `q` before `page`.
        assert_400(
            &t.get(&format!("{path}?page=x"), None).await,
            "q is required",
        );
        assert_400(
            &t.get(&format!("{path}?q={a101}&page=x"), None).await,
            too_long,
        );
    }
    for path in ["/api/search/people", "/api/search/collections"] {
        assert_400(
            &t.get(&format!("{path}?q=a&page=x"), None).await,
            "page must be an integer",
        );
        assert_400(
            &t.get(&format!("{path}?q=a&perPage=x"), None).await,
            "perPage must be an integer",
        );
        // `page` before `perPage`.
        assert_400(
            &t.get(&format!("{path}?q=a&page=x&perPage=y"), None).await,
            "page must be an integer",
        );
        let v = get_ok(&t, &format!("{path}?q=a"), None).await;
        assert_eq!(
            (v["page"].as_i64(), v["perPage"].as_i64()),
            (Some(1), Some(24))
        );
        let v = get_ok(&t, &format!("{path}?q=a&perPage=100&page=0"), None).await;
        assert_eq!(
            (v["page"].as_i64(), v["perPage"].as_i64()),
            (Some(1), Some(48))
        );
        let v = get_ok(&t, &format!("{path}?q=a&perPage=0&page=99999999"), None).await;
        assert_eq!(
            (v["page"].as_i64(), v["perPage"].as_i64()),
            (Some(1_000_000), Some(1))
        );
    }

    // Tags: `q` optional; sort; paging up to 200.
    let tags = "/api/search/tags";
    for q in ["", "?q=", "?q=%20", "?q=%23"] {
        let v = get_ok(&t, &format!("{tags}{q}"), None).await;
        assert_eq!(
            (v["page"].as_i64(), v["perPage"].as_i64()),
            (Some(1), Some(100))
        );
    }
    assert_400(&t.get(&format!("{tags}?q={a101}"), None).await, too_long);
    let unknown = "Unknown sort 'size' (expected count or name)";
    assert_400(&t.get(&format!("{tags}?sort=size"), None).await, unknown);
    assert_400(
        &t.get(&format!("{tags}?sort=Name"), None).await,
        "Unknown sort 'Name' (expected count or name)",
    );
    assert_400(
        &t.get(&format!("{tags}?sort={}", "z".repeat(60)), None)
            .await,
        &format!("Unknown sort '{}' (expected count or name)", "z".repeat(40)),
    );
    // `q` → `sort` → `page` → `perPage`.
    assert_400(
        &t.get(&format!("{tags}?q={a101}&sort=size"), None).await,
        too_long,
    );
    assert_400(
        &t.get(&format!("{tags}?sort=size&page=x"), None).await,
        unknown,
    );
    assert_400(
        &t.get(&format!("{tags}?page=x&perPage=y"), None).await,
        "page must be an integer",
    );
    assert_400(
        &t.get(&format!("{tags}?perPage=y"), None).await,
        "perPage must be an integer",
    );
    for sort in ["", "count", "name"] {
        get_ok(&t, &format!("{tags}?sort={sort}"), None).await;
    }
    let v = get_ok(&t, &format!("{tags}?perPage=500"), None).await;
    assert_eq!(v["perPage"], 200);
    let v = get_ok(&t, &format!("{tags}?perPage=150"), None).await;
    assert_eq!(v["perPage"], 150);
    let v = get_ok(&t, &format!("{tags}?perPage=-3&page=-1"), None).await;
    assert_eq!(
        (v["page"].as_i64(), v["perPage"].as_i64()),
        (Some(1), Some(1))
    );

    // Unknown keys are ignored; the counts endpoint ignores paging keys.
    get_ok(&t, "/api/search?q=a&page=x&type=people", None).await;
    // An invalid token is anonymous on these public reads.
    get_ok(&t, "/api/search?q=a", Some("garbage")).await;
}

// ---------------------------------------------------------------------------
// Rate limit
// ---------------------------------------------------------------------------

#[tokio::test]
async fn search_rate_limit_is_shared_by_the_four_endpoints() {
    let t = setup_with(|c| c.rate_limit = true).await;
    let uris = [
        "/api/search?q=a",
        "/api/search/people?q=a",
        "/api/search/collections?q=a",
        "/api/search/tags",
    ];
    for i in 0..120 {
        let r = t.get(uris[i % 4], None).await;
        assert_eq!(r.status, StatusCode::OK, "call {}: {}", i + 1, r.text());
    }
    for uri in uris {
        let r = t.get(uri, None).await;
        assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{uri}");
        assert_eq!(r.error_code(), "rate_limited");
        assert_eq!(r.header("retry-after"), "1");
    }
    // The limit is checked before `q`.
    let r = t.get("/api/search?q=", None).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
    // Review 14 H1: `GET /api/games?q=` shares the bucket; `GET /api/games` without `q` and
    // `GET /api/tags` are not limited.
    let r = t.get("/api/games?q=a&sort=relevance", None).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
    for _ in 0..5 {
        get_ok(&t, "/api/games?sort=relevance", None).await;
        get_ok(&t, "/api/tags", None).await;
    }
    // 120/min refills one token every 0.5 s.
    t.clock.advance(Duration::from_millis(499));
    assert_eq!(
        t.get("/api/search/tags", None).await.status,
        StatusCode::TOO_MANY_REQUESTS
    );
    t.clock.advance(Duration::from_millis(1));
    get_ok(&t, "/api/search/tags", None).await;
    assert_eq!(
        t.get("/api/search/people?q=a", None).await.status,
        StatusCode::TOO_MANY_REQUESTS
    );
    // Review 15 M1: a signed-in user on the same address spends the address's bucket too
    // (their own bucket is tested in tests/review15.rs).
    let (tok, _) = t.register("mia").await;
    assert_eq!(
        t.get("/api/search?q=a", Some(&tok)).await.status,
        StatusCode::TOO_MANY_REQUESTS
    );
}

// ---------------------------------------------------------------------------
// Games: sort=relevance
// ---------------------------------------------------------------------------

async fn dodge_games(t: &TestApp) {
    insert_user(t, "own", "owner", "Owner", "").await;
    let games = [
        // (id, title, description, tags, plays, minute, published)
        (
            "g-desc",
            "Night Run",
            "You dodge cars",
            &[][..],
            900,
            9,
            true,
        ),
        (
            "g-tag",
            "Bullet Rain",
            "",
            &["dodge-like"][..],
            800,
            8,
            true,
        ),
        ("g-space", "Space Dodge", "", &[][..], 1, 7, true),
        ("g-ball", "Dodgeball", "", &[][..], 5, 6, true),
        ("g-rush", "Dodge Rush", "", &[][..], 10, 5, true),
        ("g-exact", "Dodge", "", &[][..], 0, 4, true),
        ("g-hidden", "Dodge", "", &[][..], 1000, 3, false),
        ("g-other", "Puzzle Box", "", &["puzzle"][..], 50, 2, true),
        // Same tier and plays as Dodge Rush, older → after it.
        ("g-rush2", "Dodge Rush 2", "", &[][..], 10, 1, true),
    ];
    for (id, title, description, tags, plays, minute, published) in games {
        insert_game(
            t,
            G {
                id,
                owner: "own",
                title,
                description,
                published,
                plays,
                minute,
                tags,
            },
        )
        .await;
    }
}

#[tokio::test]
async fn games_sort_relevance() {
    let t = setup().await;
    dodge_games(&t).await;
    let want = [
        "Dodge",
        "Dodge Rush",
        "Dodge Rush 2",
        "Dodgeball",
        "Space Dodge",
        "Bullet Rain",
        "Night Run",
    ];
    for q in ["dodge", "DODGE", "%20Dodge%20"] {
        let v = get_ok(&t, &format!("/api/games?q={q}&sort=relevance"), None).await;
        assert_eq!(titles(&v), want, "{q}");
        assert_eq!(v["total"], 7);
    }
    // Paging keeps the order, and the full-page path still counts.
    let v = get_ok(
        &t,
        "/api/games?q=dodge&sort=relevance&perPage=3&page=2",
        None,
    )
    .await;
    assert_eq!(titles(&v), ["Dodgeball", "Space Dodge", "Bullet Rain"]);
    assert_eq!(v["total"], 7);
    let v = get_ok(
        &t,
        "/api/games?q=dodge&sort=relevance&perPage=3&page=1",
        None,
    )
    .await;
    assert_eq!(v["total"], 7);
    // The filter is unchanged: same set as sort=new.
    let new = get_ok(&t, "/api/games?q=dodge&sort=new", None).await;
    assert_eq!(new["total"], 7);
    // Combines with `tag`.
    let v = get_ok(&t, "/api/games?q=dodge&sort=relevance&tag=dodge-like", None).await;
    assert_eq!(titles(&v), ["Bullet Rain"]);

    // Without `q`, relevance is `new`.
    for q in ["", "&q=", "&q=%20"] {
        let rel = get_ok(&t, &format!("/api/games?sort=relevance{q}"), None).await;
        let new = get_ok(&t, "/api/games?sort=new", None).await;
        assert_eq!(titles(&rel), titles(&new));
        assert_eq!(rel["total"], new["total"]);
    }

    // LIKE wildcards are literal in the tiers too.
    insert_game(
        &t,
        G {
            id: "g-pct",
            owner: "own",
            title: "100% Dodge",
            description: "",
            published: true,
            plays: 0,
            minute: 0,
            tags: &[],
        },
    )
    .await;
    let v = get_ok(&t, "/api/games?q=100%25&sort=relevance", None).await;
    assert_eq!(titles(&v), ["100% Dodge"]);
    let v = get_ok(&t, "/api/games?q=_odge&sort=relevance", None).await;
    assert_eq!(v["total"], 0);

    assert_400(
        &t.get("/api/games?sort=bogus", None).await,
        "Unknown sort 'bogus' (expected new, popular, top, favorites, trending, updated or relevance)",
    );
}

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

#[tokio::test]
async fn people_search() {
    let t = setup().await;
    let (tok, viewer) = t.register("viewer").await;
    let long_bio: String = "é".repeat(150) + &"x".repeat(50);
    insert_user(&t, "u-mia", "mia", "Mia Exact", &long_bio).await;
    insert_user(&t, "u-miabelle", "MiaBelle", "Belle", "").await;
    insert_user(&t, "u-miac", "miac", "C", "short bio").await;
    insert_user(&t, "u-zed", "zed", "Mia Zed", "").await;
    insert_user(&t, "u-kamiaz", "kamiaz", "K", "").await;
    insert_user(&t, "u-bob", "bob", "Ana Mia", "").await;
    insert_user(&t, "u-fa", "fa", "Fa", "").await;
    insert_user(&t, "u-fb", "fb", "Fb", "").await;
    insert_user(&t, "u-under", "x_y", "Xy", "").await;
    insert_user(&t, "u-xay", "xay", "Xay", "").await;
    // Bio and email never match.
    insert_user(&t, "u-bio", "quiet", "Quiet", "I love mia").await;

    sql_follow(&t, &viewer, "u-miabelle").await;
    sql_follow(&t, "u-fa", "u-miabelle").await;
    sql_follow(&t, "u-fa", "u-miac").await;
    sql_follow(&t, "u-fb", "u-miac").await;
    sql_follow(&t, "u-fb", "u-bob").await;
    sql_follow(&t, "u-miac", &viewer).await;
    quick_game(&t, "m1", "u-miac", true).await;
    quick_game(&t, "m2", "u-miac", true).await;
    quick_game(&t, "m3", "u-miac", false).await;

    let want = ["mia", "MiaBelle", "miac", "zed", "bob", "kamiaz"];
    for q in ["mia", "@mia", "MIA", "%40Mia"] {
        let v = get_ok(&t, &format!("/api/search/people?q={q}"), None).await;
        assert_eq!(usernames(&v), want, "{q}");
        assert_eq!(v["total"], 6);
    }
    let v = get_ok(&t, "/api/search/people?q=mia", Some(&tok)).await;
    assert_eq!(usernames(&v), want);
    let mia = person(&v, "mia");
    assert_eq!(mia["user"]["id"], "u-mia");
    assert_eq!(mia["user"]["displayName"], "Mia Exact");
    assert_eq!(mia["user"]["avatarUrl"], Value::Null);
    assert_eq!(mia["games"], 0, "a user without games is found");
    assert_eq!(mia["followers"], 0);
    let excerpt = mia["bioExcerpt"].as_str().unwrap();
    assert_eq!(excerpt.chars().count(), 160);
    assert_eq!(excerpt, long_bio.chars().take(160).collect::<String>());
    assert_eq!(person(&v, "miac")["bioExcerpt"], "short bio");
    assert_eq!(person(&v, "zed")["bioExcerpt"], "");
    assert_eq!(person(&v, "miac")["games"], 2);
    assert_eq!(person(&v, "miac")["followers"], 2);
    assert_eq!(person(&v, "MiaBelle")["followers"], 2);
    assert_eq!(person(&v, "MiaBelle")["isFollowing"], true);
    for other in ["mia", "miac", "zed", "bob", "kamiaz"] {
        assert_eq!(person(&v, other)["isFollowing"], false, "{other}");
    }
    let keys: Vec<&String> = mia.as_object().unwrap().keys().collect();
    assert_eq!(
        keys.len(),
        5,
        "user, bioExcerpt, games, followers, isFollowing: {keys:?}"
    );
    // Anonymous: never following.
    let v = get_ok(&t, "/api/search/people?q=mia", None).await;
    assert_eq!(person(&v, "MiaBelle")["isFollowing"], false);
    // Yourself: false, and found by your own name.
    let v = get_ok(&t, "/api/search/people?q=viewer", Some(&tok)).await;
    assert_eq!(usernames(&v), ["viewer"]);
    assert_eq!(person(&v, "viewer")["isFollowing"], false);
    assert_eq!(person(&v, "viewer")["followers"], 1);

    // Paging.
    let v = get_ok(&t, "/api/search/people?q=mia&perPage=2&page=2", None).await;
    assert_eq!(usernames(&v), ["miac", "zed"]);
    assert_eq!(v["total"], 6);
    let v = get_ok(&t, "/api/search/people?q=mia&perPage=2&page=9", None).await;
    assert!(items(&v).is_empty());
    assert_eq!(v["total"], 6);

    // `@` alone: an empty page, not an error.
    let v = get_ok(&t, "/api/search/people?q=%40", None).await;
    assert!(items(&v).is_empty());
    assert_eq!(v["total"], 0);
    // Only one `@` is removed.
    let v = get_ok(&t, "/api/search/people?q=%40%40mia", None).await;
    assert_eq!(v["total"], 0);
    // LIKE wildcards are literal.
    let v = get_ok(&t, "/api/search/people?q=_", None).await;
    assert_eq!(usernames(&v), ["x_y"]);
    let v = get_ok(&t, "/api/search/people?q=x_y", None).await;
    assert_eq!(usernames(&v), ["x_y"]);
    let v = get_ok(&t, "/api/search/people?q=%25", None).await;
    assert_eq!(v["total"], 0);
    // Bio and email never match.
    let v = get_ok(&t, "/api/search/people?q=love", None).await;
    assert_eq!(v["total"], 0);
    let v = get_ok(&t, "/api/search/people?q=example.com", None).await;
    assert_eq!(v["total"], 0);
}

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

#[tokio::test]
async fn collections_search() {
    let t = setup().await;
    let (tok, me) = t.register("curator").await;
    let (other_tok, _) = t.register("other").await;
    quick_game(&t, "pub1", &me, true).await;
    quick_game(&t, "pub2", &me, true).await;
    quick_game(&t, "draft", &me, false).await;

    let cols = [
        ("c-exact", "Cozy", "", "public", 1, &["pub1", "draft"][..]),
        ("c-prefix-old", "Cozy games", "", "public", 3, &["pub1"][..]),
        ("c-prefix-new", "cozy picks", "", "public", 5, &["pub2"][..]),
        ("c-contains", "My COZY list", "", "public", 2, &["pub1"][..]),
        ("c-desc", "Weekend", "Very cozy", "public", 9, &["pub2"][..]),
        ("c-private", "Cozy secret", "", "private", 8, &["pub1"][..]),
        (
            "c-draft-only",
            "Cozy draft",
            "",
            "public",
            7,
            &["draft"][..],
        ),
        ("c-empty", "Cozy empty", "", "public", 6, &[][..]),
        ("c-nomatch", "Arcade", "", "public", 4, &["pub1"][..]),
    ];
    for (id, title, desc, vis, day, games) in cols {
        insert_collection(&t, id, &me, title, desc, vis, day).await;
        add_to(&t, id, games).await;
    }
    let want = [
        "c-exact",
        "c-prefix-new",
        "c-prefix-old",
        "c-contains",
        "c-desc",
    ];
    // Search is a public view: the same set for the owner, another user and anonymous.
    for tok in [None, Some(tok.as_str()), Some(other_tok.as_str())] {
        let v = get_ok(&t, "/api/search/collections?q=cozy", tok).await;
        assert_eq!(ids(&v), want);
        assert_eq!(v["total"], 5);
    }
    // `gameCount`/`coverUrls` follow the F008 viewer rule.
    let anon = get_ok(&t, "/api/search/collections?q=cozy", None).await;
    assert_eq!(items(&anon)[0]["gameCount"], 1);
    assert_eq!(items(&anon)[0]["owner"]["username"], "curator");
    assert_eq!(items(&anon)[0]["path"], "/c/c-exact");
    assert_eq!(items(&anon)[0]["visibility"], "public");
    let owner = get_ok(&t, "/api/search/collections?q=cozy", Some(&tok)).await;
    assert_eq!(items(&owner)[0]["gameCount"], 2);

    let v = get_ok(&t, "/api/search/collections?q=cozy&perPage=2&page=2", None).await;
    assert_eq!(ids(&v), ["c-prefix-old", "c-contains"]);
    assert_eq!(v["total"], 5);
    // The owner's name never matches.
    let v = get_ok(&t, "/api/search/collections?q=curator", None).await;
    assert_eq!(v["total"], 0);
    // Wildcards are literal.
    let v = get_ok(&t, "/api/search/collections?q=c_zy", None).await;
    assert_eq!(v["total"], 0);
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

#[tokio::test]
async fn tags_search_and_index() {
    let t = setup().await;
    insert_user(&t, "own", "owner", "Owner", "").await;
    let many: Vec<String> = (0..60).map(|i| format!("t{i:02}")).collect();
    let many_refs: Vec<&str> = many.iter().map(String::as_str).collect();
    let games: [(&str, bool, &[&str]); 7] = [
        ("p1", true, &["puzzle", "mini-puzzle"]),
        ("p2", true, &["puzzle", "mini-puzzle"]),
        ("p3", true, &["puzzle", "puz"]),
        ("p4", true, &many_refs),
        ("h1", false, &["puzzle", "secret"]),
        ("h2", false, &["puzzle"]),
        ("p5", true, &[]),
    ];
    for (id, published, tags) in games {
        insert_game(
            &t,
            G {
                id,
                owner: "own",
                title: id,
                description: "",
                published,
                plays: 0,
                minute: 0,
                tags,
            },
        )
        .await;
    }

    // The index: every tag of a published game, beyond GET /api/tags's 50.
    let v = get_ok(&t, "/api/search/tags", None).await;
    assert_eq!(v["total"], 63);
    let all = tags(&v);
    assert_eq!(all.len(), 63);
    assert_eq!(all[0], ("puzzle".to_string(), 3));
    assert_eq!(all[1], ("mini-puzzle".to_string(), 2));
    assert_eq!(all[2], ("puz".to_string(), 1));
    assert_eq!(all[3], ("t00".to_string(), 1));
    assert!(!all.iter().any(|(t, _)| t == "secret"));
    assert_eq!(
        get_ok(&t, "/api/tags", None)
            .await
            .as_array()
            .unwrap()
            .len(),
        50
    );
    // `#` alone is the index too.
    assert_eq!(
        get_ok(&t, "/api/search/tags?q=%23", None).await["total"],
        63
    );
    let v = get_ok(&t, "/api/search/tags?sort=name&perPage=3&page=2", None).await;
    assert_eq!(
        tags(&v),
        [
            ("t00".to_string(), 1),
            ("t01".to_string(), 1),
            ("t02".to_string(), 1)
        ]
    );
    let v = get_ok(&t, "/api/search/tags?sort=name&perPage=2", None).await;
    assert_eq!(
        tags(&v).into_iter().map(|t| t.0).collect::<Vec<_>>(),
        ["mini-puzzle", "puz"]
    );

    // Filtered: the exact tag first, then the sort.
    for q in ["puz", "%23PUZ", "%20%23puz"] {
        let v = get_ok(&t, &format!("/api/search/tags?q={q}"), None).await;
        assert_eq!(
            tags(&v),
            [
                ("puz".to_string(), 1),
                ("puzzle".to_string(), 3),
                ("mini-puzzle".to_string(), 2)
            ],
            "{q}"
        );
        assert_eq!(v["total"], 3);
    }
    let v = get_ok(&t, "/api/search/tags?q=puz&sort=name", None).await;
    assert_eq!(
        tags(&v).into_iter().map(|t| t.0).collect::<Vec<_>>(),
        ["puz", "mini-puzzle", "puzzle"]
    );
    let v = get_ok(&t, "/api/search/tags?q=puzzle&sort=name", None).await;
    assert_eq!(
        tags(&v).into_iter().map(|t| t.0).collect::<Vec<_>>(),
        ["puzzle", "mini-puzzle"]
    );
    let v = get_ok(&t, "/api/search/tags?q=puz&perPage=1&page=2", None).await;
    assert_eq!(tags(&v), [("puzzle".to_string(), 3)]);
    assert_eq!(v["total"], 3);
    // Unpublished-only tags and wildcards.
    assert_eq!(
        get_ok(&t, "/api/search/tags?q=secret", None).await["total"],
        0
    );
    assert_eq!(get_ok(&t, "/api/search/tags?q=t_0", None).await["total"], 0);
    assert_eq!(get_ok(&t, "/api/search/tags?q=%25", None).await["total"], 0);
}

// ---------------------------------------------------------------------------
// Counts
// ---------------------------------------------------------------------------

#[tokio::test]
async fn counts_match_the_lists() {
    let t = setup().await;
    dodge_games(&t).await;
    insert_user(&t, "u-d1", "dodger", "Dodger", "").await;
    insert_user(&t, "u-d2", "artful", "Artful Dodge", "").await;
    insert_collection(&t, "c1", "own", "Dodge picks", "", "public", 1).await;
    add_to(&t, "c1", &["g-exact"]).await;
    insert_collection(&t, "c2", "own", "Secret dodge", "", "private", 1).await;
    add_to(&t, "c2", &["g-exact"]).await;

    let v = get_ok(&t, "/api/search?q=%20Dodge%20", None).await;
    assert_eq!(v["q"], "Dodge");
    let games = get_ok(&t, "/api/games?q=Dodge&perPage=1", None).await;
    let people = get_ok(&t, "/api/search/people?q=Dodge&perPage=1", None).await;
    let cols = get_ok(&t, "/api/search/collections?q=Dodge&perPage=1", None).await;
    let tg = get_ok(&t, "/api/search/tags?q=Dodge&perPage=1", None).await;
    assert_eq!(v["games"], games["total"]);
    assert_eq!(v["games"], 7);
    assert_eq!(v["people"], people["total"]);
    assert_eq!(v["people"], 2);
    assert_eq!(v["collections"], cols["total"]);
    assert_eq!(v["collections"], 1);
    assert_eq!(v["tags"], tg["total"]);
    assert_eq!(v["tags"], 1);
    let keys: Vec<&String> = v.as_object().unwrap().keys().collect();
    assert_eq!(keys.len(), 5, "{keys:?}");

    // `@` and `#` follow the list rules; `q` is echoed as typed.
    let v = get_ok(&t, "/api/search?q=%40", None).await;
    assert_eq!(v["q"], "@");
    assert_eq!(v["people"], 0);
    let v = get_ok(&t, "/api/search?q=%23", None).await;
    assert_eq!(v["q"], "#");
    assert_eq!(
        v["tags"],
        get_ok(&t, "/api/search/tags", None).await["total"]
    );
    let v = get_ok(&t, "/api/search?q=%23Dodge", None).await;
    assert_eq!(v["tags"], 1);
    assert_eq!(v["games"], 0);
}

#[tokio::test]
async fn counts_are_capped_at_1000() {
    let t = setup().await;
    let db = &t.state.db;
    exec(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 1000) \
         INSERT INTO users (id, username, username_lower, email, email_lower, password_hash, \
           display_name, created_at) \
         SELECT printf('u%04d', i), printf('cap%04d', i), printf('cap%04d', i), \
                printf('e%d', i), printf('e%d', i), 'h', 'U', '2026-01-01T00:00:00.000Z' FROM n",
    )
    .await;
    quick_game(&t, "g1", "u0000", true).await;
    exec(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 1000) \
         INSERT INTO game_tags (game_id, tag, position) SELECT 'g1', printf('cap%04d', i), i FROM n",
    )
    .await;
    let v = get_ok(&t, "/api/search?q=cap", None).await;
    assert_eq!(v["people"], 1000);
    assert_eq!(v["tags"], 1000);
    assert_eq!(v["games"], 1, "the game's tags match");
    assert_eq!(v["collections"], 0);
    // The lists report the real totals.
    assert_eq!(
        get_ok(&t, "/api/search/people?q=cap", None).await["total"],
        1001
    );
    assert_eq!(
        get_ok(&t, "/api/search/tags?q=cap", None).await["total"],
        1001
    );
    // Exactly 1000 is 1000.
    exec(db, "DELETE FROM users WHERE id = 'u1000'").await;
    assert_eq!(get_ok(&t, "/api/search?q=cap", None).await["people"], 1000);
    exec(db, "DELETE FROM users WHERE id = 'u0999'").await;
    assert_eq!(get_ok(&t, "/api/search?q=cap", None).await["people"], 999);
}

// ---------------------------------------------------------------------------
// Query plans with statistics, and cost
// ---------------------------------------------------------------------------

/// A synthetic catalogue: `users` users (each following two others), `games` games (80%
/// published, 3 tags each from a pool of 500), `collections` collections (75% public, 1 in 10
/// holding 8 games, the rest 2).
async fn populate(db: &sqlx::SqlitePool, users: u32, games: u32, collections: u32) {
    exec(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO users (id, username, username_lower, email, email_lower, password_hash, \
               display_name, bio, created_at) \
             SELECT printf('u%06d', i), printf('user%d', i), printf('user%d', i), \
                    printf('e%d', i), printf('e%d', i), 'h', printf('Player %d', i), \
                    'Makes small games', '2026-01-01T00:00:00.000Z' FROM n",
            users - 1
        ),
    )
    .await;
    exec(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {u1}), \
               k(j) AS (SELECT 1 UNION ALL SELECT 7) \
             INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) \
             SELECT printf('u%06d', i), printf('u%06d', (i * j + 3) % {users}), \
                    '2026-01-01T00:00:00.000Z' \
             FROM n JOIN k WHERE (i * j + 3) % {users} <> i",
            u1 = users - 1
        ),
    )
    .await;
    exec(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO games (id, owner_id, title, description, entry, width, height, \
               created_at, updated_at, first_published_at, published, plays, actions_json, \
               controls_hint) \
             SELECT 'g' || i, printf('u%06d', i % {users}), printf('Game %d', i), \
                    printf('A game about level %d', i), 'main.js', 800, 600, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    CASE WHEN i % 5 = 0 THEN 0 ELSE 1 END, i % 97, '[]', '' FROM n",
            games - 1
        ),
    )
    .await;
    exec(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}), \
               k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 2) \
             INSERT OR IGNORE INTO game_tags (game_id, tag, position) \
             SELECT 'g' || i, printf('tag%d', (i * 3 + j * 7) % 500), j FROM n JOIN k",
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
             SELECT 'c' || i, printf('u%06d', i % {users}), printf('Collection %d', i), \
                    printf('Picks number %d', i), \
                    CASE WHEN i % 4 = 0 THEN 'private' ELSE 'public' END, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes') FROM n",
            collections - 1
        ),
    )
    .await;
    exec(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}), \
               k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 7) \
             INSERT OR IGNORE INTO collection_games (collection_id, game_id, position, added_at) \
             SELECT 'c' || i, 'g' || ((i * 7 + j * 13) % {games}), j, \
                    '2026-01-01T00:00:00.000Z' \
             FROM n JOIN k ON j < CASE WHEN i % 10 = 0 THEN 8 ELSE 2 END",
            collections - 1
        ),
    )
    .await;
    exec(db, "ANALYZE").await;
}

// The plan helpers (`B`, `bind_all`, `stats_conn`, `plan_of`, `time_sql`, `has`) live in
// `tests/common/mod.rs` (shared with F043).

/// The `EXISTS` / published-game subquery runs `collection_games` by collection, then `games`
/// by primary key, never from `idx_games_pub_new` / `idx_games_owner_*`.
fn assert_items_by_collection(plan: &[String], label: &str) {
    assert!(
        has(plan, |d| d.starts_with("SEARCH cg USING")
            && d.contains("(collection_id=?)")),
        "{label}: {plan:?}"
    );
    assert!(
        has(plan, |d| d.starts_with("SEARCH g USING")
            && d.contains("(id=?)")),
        "{label}: {plan:?}"
    );
    assert!(
        !has(plan, |d| d.contains("idx_games_pub_new")
            || d.contains("idx_games_owner")
            || d.starts_with("SCAN g")),
        "{label}: {plan:?}"
    );
}

/// Review 14 H1: the collections search reads `collections.published_games` and no
/// `collection_games` / `games` row (no correlated subquery other than the F040 block probe).
fn assert_collections_only(plan: &[String], label: &str) {
    assert!(has(plan, |d| d == "SCAN c"), "{label}: {plan:?}");
    // F040: the one subquery is the viewer's block probe, by `user_blocks`' primary key.
    assert!(has(plan, |d| d == BLOCK_PROBE), "{label}: {plan:?}");
    let rest = without_block_probe(plan);
    assert!(
        !has(&rest, |d| d.contains("SUBQUERY")
            || d.contains(" cg ")
            || d.starts_with("SEARCH g")
            || d.starts_with("SCAN g")),
        "{label}: {plan:?}"
    );
}

/// F040: `bl` by its primary key (the collections block probe).
const BLOCK_PROBE: &str =
    "SEARCH bl USING COVERING INDEX sqlite_autoindex_user_blocks_1 (blocker_id=? AND blocked_id=?)";

/// F040: the plan without the block probe's subquery header and its `bl` search.
fn without_block_probe(plan: &[String]) -> Vec<String> {
    plan.iter()
        .filter(|d| !d.starts_with("SEARCH bl ") && !d.contains("SCALAR SUBQUERY"))
        .cloned()
        .collect()
}

/// The tags statements read `game_tags` once through a covering index and the published ids
/// once (`idx_games_pub_new`, covering) as an `IN` list; no per-row `games` seek, no table scan.
fn assert_tags_plan(plan: &[String], label: &str) {
    assert!(
        has(plan, |d| d.starts_with("SCAN t USING COVERING INDEX")
            || d.starts_with("SEARCH t USING COVERING INDEX")),
        "{label}: {plan:?}"
    );
    assert!(
        has(plan, |d| d.starts_with(
            "SEARCH g USING COVERING INDEX idx_games_pub_new"
        )),
        "{label}: {plan:?}"
    );
    assert!(
        !has(plan, |d| d.starts_with("SCAN g")
            || d.starts_with(
                "SEARCH g USING INDEX sqlite_autoindex_games_1"
            )),
        "{label}: {plan:?}"
    );
}

/// The profile collections statements (`USER_COLLECTIONS_FILTER`, review 13 follow-up).
fn user_collections_sqls(filter: &str) -> [String; 2] {
    [
        format!("SELECT COUNT(*) FROM collections c WHERE {filter}"),
        format!(
            "SELECT c.id FROM collections c WHERE {filter} \
             ORDER BY c.updated_at DESC, c.id DESC LIMIT ?4 OFFSET ?5"
        ),
    ]
}

/// With `ANALYZE` statistics present, every search statement keeps its intended plan: one pass
/// over the searched table, everything else by key. Checked on a connection opened after
/// `ANALYZE` (plans with the statistics) and on one opened before it (keeps its old view, like
/// a long-lived pool connection). Also covers `USER_COLLECTIONS_FILTER` (review 13 follow-up).
#[tokio::test]
async fn search_query_plans_with_statistics() {
    let t = setup().await;
    let db = &t.state.db;
    let mut stale = stats_conn(&t).await;
    let _: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
        .fetch_one(&mut stale)
        .await
        .unwrap();
    populate(db, 2000, 3000, 4000).await;
    let mut fresh = stats_conn(&t).await;
    let stat1: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_stat1")
        .fetch_one(&mut fresh)
        .await
        .unwrap();
    assert!(stat1 > 0, "statistics present");

    for conn in [&mut fresh, &mut stale] {
        // People: one scan of `users`, nothing joined. F042: apart from the viewer's block probe
        // (`bl`, by primary key; `?6` on the page, `?4` on the total).
        let viewer = B::S("u000001");
        let people = [
            B::S("user1"),
            B::S("user1%"),
            B::S("%user1%"),
            B::I(24),
            B::I(0),
            viewer,
        ];
        let people_total = [B::S("user1"), B::S("user1%"), B::S("%user1%"), viewer];
        for (sql, binds) in [
            (people_page_sql(), &people[..]),
            (people_total_sql(), &people_total[..]),
        ] {
            let plan = plan_of(conn, &sql, binds).await;
            assert!(has(&plan, |d| d.starts_with("SCAN u")), "{plan:?}");
            assert!(
                !has(&plan, |d| d.starts_with("SEARCH")
                    && !d.starts_with("SEARCH bl ")),
                "{plan:?}"
            );
        }
        // Games per person: the owner index, never the published walk.
        let ids = r#"["u000001","u000002","u000003"]"#;
        let plan = plan_of(conn, PERSON_GAMES_SQL, &[B::S(ids)]).await;
        assert!(
            has(&plan, |d| d.contains(
                "idx_games_owner_pub_new (owner_id=? AND published=?)"
            )),
            "{plan:?}"
        );
        assert!(!has(&plan, |d| d.contains("idx_games_pub_new")), "{plan:?}");

        // Collections: `collections` outside, the owner by primary key, the subquery by key.
        let cols = [
            B::S("collection 1"),
            B::S("collection 1%"),
            B::S("%collection 1%"),
            B::I(24),
            B::I(0),
        ];
        let plan = plan_of(conn, &collections_page_sql(false), &cols).await;
        let first = plan
            .iter()
            .find(|d| d.starts_with("SCAN") || d.starts_with("SEARCH"))
            .unwrap();
        assert_eq!(first, "SCAN c", "{plan:?}");
        assert!(
            has(&plan, |d| d.starts_with("SEARCH u USING")
                && d.contains("(id=?)")),
            "{plan:?}"
        );
        assert!(!has(&plan, |d| d.starts_with("SCAN u")), "{plan:?}");
        assert_collections_only(&plan, "collections page");
        let plan = plan_of(conn, &collections_total_sql(false), &cols[..3]).await;
        // F040: plus the block probe.
        assert!(
            has(&plan, |d| d == BLOCK_PROBE),
            "collections total: {plan:?}"
        );
        assert_eq!(
            without_block_probe(&plan),
            ["SCAN c"],
            "collections total: {plan:?}"
        );
        let plan = plan_of(conn, &collections_capped_sql(false), &cols[..3]).await;
        assert_collections_only(&plan, "collections count");

        // Tags, filtered and the index.
        for sort in [TagSort::Count, TagSort::Name] {
            let binds = [B::S("tag1"), B::S("%tag1%"), B::I(100), B::I(0)];
            let plan = plan_of(conn, &tags_page_sql(true, sort), &binds).await;
            assert_tags_plan(&plan, "tags page");
            let plan = plan_of(conn, &tags_page_sql(false, sort), &[B::I(100), B::I(0)]).await;
            assert_tags_plan(&plan, "tags index");
        }
        let plan = plan_of(conn, &tags_total_sql(true), &[B::S("tag1"), B::S("%tag1%")]).await;
        assert_tags_plan(&plan, "tags total");
        let plan = plan_of(conn, &tags_total_sql(false), &[]).await;
        assert_tags_plan(&plan, "tags index total");

        // Review 13 follow-up: the profile collections filter, for anonymous, another user
        // and the owner (binds ?1 owner, ?2 viewer, ?3 is_self, ?4 limit, ?5 offset).
        for viewer in [
            [B::S("u000001"), B::Null, B::I(0), B::I(24), B::I(0)],
            [B::S("u000001"), B::S("u000002"), B::I(0), B::I(24), B::I(0)],
            [B::S("u000001"), B::S("u000001"), B::I(1), B::I(24), B::I(0)],
        ] {
            for sql in user_collections_sqls(USER_COLLECTIONS_FILTER) {
                let plan = plan_of(conn, &sql, &viewer).await;
                assert!(
                    has(&plan, |d| d.starts_with("SEARCH c USING")
                        && d.contains("idx_collections_owner_updated (owner_id=?)")),
                    "{plan:?}"
                );
                assert_items_by_collection(&plan, "user collections");
            }
        }
    }
}

/// Times one GET `runs` times through `router`; returns the mean and the last body.
async fn time_get(router: &axum::Router, uri: &str, runs: u32) -> (Duration, Value) {
    use tower::ServiceExt;
    let mut last = Value::Null;
    let start = Instant::now();
    for _ in 0..runs {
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
        let body = axum::body::to_bytes(res.into_body(), usize::MAX)
            .await
            .unwrap();
        last = serde_json::from_slice(&body).unwrap();
    }
    (start.elapsed() / runs, last)
}

/// Review 14 H1: the `search_cost` budget for one request or one statement (mean of the runs).
/// Release is the number that matters; a debug build gets more room.
const COST_BUDGET: Duration = if cfg!(debug_assertions) {
    Duration::from_secs(3)
} else {
    Duration::from_secs(1)
};

/// Records `label` when `took` is over [`COST_BUDGET`].
fn over_budget(over: &mut Vec<String>, label: &str, took: Duration) {
    if took > COST_BUDGET {
        over.push(format!("{label}: {took:?}"));
    }
}

/// Search cost at a realistic scale (5,000 users, 30,000 games with 90,000 tags, 40,000
/// collections), with statistics present. Prints every timing, then fails if any search
/// request or shipped statement averages over [`COST_BUDGET`] (1 s in release; the
/// plain-`JOIN` comparison statements are exempt). Run on demand:
/// `cargo test --release --test f033 -- --ignored --nocapture search_cost`.
#[tokio::test]
#[ignore]
async fn search_cost() {
    let mut over: Vec<String> = Vec::new();
    let t = setup().await;
    let db = &t.state.db;
    // Opened (schema loaded) before the data and `ANALYZE`, like a long-lived pool connection.
    let mut stale = stats_conn(&t).await;
    let _: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
        .fetch_one(&mut stale)
        .await
        .unwrap();
    let start = Instant::now();
    populate(db, 5000, 30000, 40000).await;
    println!("populate + ANALYZE: {:?}", start.elapsed());
    let mut conn = stats_conn(&t).await;
    let stat4: i64 = sqlx::query_scalar("SELECT sqlite_compileoption_used('ENABLE_STAT4')")
        .fetch_one(&mut conn)
        .await
        .unwrap();
    println!("SQLITE_ENABLE_STAT4: {stat4}");
    // A server start after the statistics exist (every pool connection loads them), with a
    // production snapshot TTL (review 14 M1: the tags snapshot is built at startup, not per
    // read as with the tests' TTL 0).
    let mut config = (*t.state.config).clone();
    config.creators_ttl = Duration::from_secs(3600);
    let state = webgame_server::AppState::new(config).await.unwrap();
    let router = webgame_server::app(state.clone());

    let runs = 10;
    for uri in [
        "/api/search?q=a",
        "/api/search?q=user1",
        "/api/search?q=zzzz",
        "/api/search/people?q=user",
        "/api/search/people?q=user42",
        "/api/search/people?q=%40zzzz",
        "/api/search/people?q=user&page=200&perPage=24",
        "/api/search/collections?q=collection",
        "/api/search/collections?q=Collection%20123",
        "/api/search/collections?q=zzzz",
        "/api/tags",
        "/api/search/tags",
        "/api/search/tags?page=2",
        "/api/search/tags?sort=name&page=3",
        "/api/search/tags?q=tag1",
        "/api/search/tags?q=zzzz",
        "/api/games?q=game&sort=relevance",
        "/api/games?q=Game%201&sort=relevance",
        "/api/games?q=game&sort=new",
    ] {
        let (mean, v) = time_get(&router, uri, runs).await;
        let total = v.get("total").cloned().unwrap_or_else(|| {
            Value::String(format!(
                "games {} people {} collections {} tags {}",
                v["games"], v["people"], v["collections"], v["tags"]
            ))
        });
        println!("{uri}: {mean:?} per request (total {total})");
        over_budget(&mut over, uri, mean);
    }

    // The statements one by one (connection opened after ANALYZE), with their plans.
    let (games_zzzz, games_zzzz_binds) = games_capped_sql("zzzz").unwrap();
    let games_binds: Vec<B> = games_zzzz_binds.iter().map(|s| B::S(s)).collect();
    // F042: `?4` is the viewer (anonymous here).
    let people = [B::S("user1"), B::S("user1%"), B::S("%user1%"), B::Null];
    let cols = [
        B::S("collection"),
        B::S("collection%"),
        B::S("%collection%"),
    ];
    let cols_none = [B::S("zzzz"), B::S("zzzz%"), B::S("%zzzz%")];
    let tag = [B::S("tag1"), B::S("%tag1%")];
    let statements: Vec<(&str, String, Vec<B>)> = vec![
        ("counts: games q=zzzz", games_zzzz, games_binds),
        (
            "counts: people q=user1",
            people_capped_sql(),
            people.to_vec(),
        ),
        (
            "counts: collections q=collection",
            collections_capped_sql(false),
            cols.to_vec(),
        ),
        (
            "counts: collections q=zzzz",
            collections_capped_sql(false),
            cols_none.to_vec(),
        ),
        ("counts: tags q=tag1", tags_capped_sql(true), tag.to_vec()),
        ("counts: tags index", tags_capped_sql(false), vec![]),
        ("people total q=user1", people_total_sql(), people.to_vec()),
        (
            "collections total q=collection",
            collections_total_sql(false),
            cols.to_vec(),
        ),
        (
            "collections page q=collection",
            collections_page_sql(false),
            [&cols[..], &[B::I(24), B::I(0)]].concat(),
        ),
        ("tags total q=tag1", tags_total_sql(true), tag.to_vec()),
        (
            "tags page q=tag1",
            tags_page_sql(true, TagSort::Count),
            [&tag[..], &[B::I(100), B::I(0)]].concat(),
        ),
        ("tags index total", tags_total_sql(false), vec![]),
        ("tags snapshot load", tags_all_sql(), vec![]),
        (
            "tags index page",
            tags_page_sql(false, TagSort::Count),
            vec![B::I(100), B::I(0)],
        ),
    ];
    for (label, sql, binds) in &statements {
        for d in plan_of(&mut conn, sql, binds).await {
            println!("{label} plan: {d}");
        }
        let (mean, rows) = time_sql(&mut conn, sql, binds, runs).await;
        println!("{label}: {mean:?} ({rows} rows)");
        over_budget(&mut over, label, mean);
    }

    // The same collections statements on the restarted server's pool connections.
    let mut pooled = Vec::new();
    for _ in 0..2 {
        pooled.push(state.db.acquire().await.unwrap().detach());
    }
    for (i, c) in pooled.iter_mut().enumerate() {
        for (label, sql, binds) in &statements {
            if !label.starts_with("collections") {
                continue;
            }
            for d in plan_of(c, sql, binds).await {
                println!("pool conn {i}: {label} plan: {d}");
            }
            let (mean, rows) = time_sql(c, sql, binds, runs).await;
            println!("pool conn {i}: {label}: {mean:?} ({rows} rows)");
            over_budget(&mut over, &format!("pool conn {i}: {label}"), mean);
        }
    }
    drop(pooled);

    // The ARCHITECTURE text's plain `JOIN`s, for comparison. The collections statement is only
    // planned: from `games` it does not finish in minutes at this size.
    let arch_cols = collections_total_sql(false).replace("CROSS JOIN", "JOIN");
    for d in plan_of(&mut conn, &arch_cols, &cols).await {
        println!("collections total, plain JOIN plan (opened after ANALYZE): {d}");
    }
    for d in plan_of(&mut stale, &arch_cols, &cols).await {
        println!("collections total, plain JOIN plan (opened before ANALYZE): {d}");
    }
    for d in plan_of(&mut stale, &collections_total_sql(false), &cols).await {
        println!("collections total, CROSS JOIN plan (opened before ANALYZE): {d}");
    }
    for (label, sql) in [
        (
            "tags index, plain JOIN (GET /api/tags without LIMIT 50)",
            "SELECT t.tag, COUNT(*) AS cnt FROM game_tags t JOIN games g ON g.id = t.game_id \
             WHERE g.published = 1 GROUP BY t.tag ORDER BY cnt DESC, t.tag ASC LIMIT 100",
        ),
        (
            "tags index, CROSS JOIN from game_tags",
            "SELECT t.tag, COUNT(*) AS cnt FROM game_tags t CROSS JOIN games g \
             ON g.id = t.game_id WHERE g.published = 1 GROUP BY t.tag \
             ORDER BY cnt DESC, t.tag ASC LIMIT 100",
        ),
    ] {
        for d in plan_of(&mut conn, sql, &[]).await {
            println!("{label} plan: {d}");
        }
        let (mean, rows) = time_sql(&mut conn, sql, &[], runs).await;
        println!("{label}: {mean:?} ({rows} rows)");
    }

    // Review 13 follow-up: `USER_COLLECTIONS_FILTER` as shipped (`JOIN`) against the
    // `CROSS JOIN` form, for one profile owner (8 collections here) and one with 400.
    exec(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 399) \
         INSERT INTO collections (id, owner_id, title, description, visibility, created_at, \
           updated_at) \
         SELECT 'big' || i, 'u000001', 'Big', '', 'public', '2026-01-01T00:00:00.000Z', \
                '2026-01-01T00:00:00.000Z' FROM n",
    )
    .await;
    exec(
        db,
        // Half hold only an unpublished game (`g{5k}` is unpublished), half a published one.
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 399) \
         INSERT INTO collection_games (collection_id, game_id, position, added_at) \
         SELECT 'big' || i, 'g' || (i * 5 + i % 2), 0, '2026-01-01T00:00:00.000Z' FROM n",
    )
    .await;
    exec(db, "ANALYZE").await;
    let mut conn = stats_conn(&t).await;
    let crossed = USER_COLLECTIONS_FILTER.replace(
        "collection_games cg JOIN games g",
        "collection_games cg CROSS JOIN games g",
    );
    for (label, filter) in [
        (
            "USER_COLLECTIONS_FILTER",
            USER_COLLECTIONS_FILTER.to_string(),
        ),
        ("CROSS JOIN form", crossed),
    ] {
        let [count, page] = user_collections_sqls(&filter);
        for (who, owner, viewer, is_self) in [
            ("anonymous, 8 collections", "u000002", B::Null, 0),
            ("anonymous, 408 collections", "u000001", B::Null, 0),
            ("other user, 408 collections", "u000001", B::S("u000003"), 0),
            ("owner, 408 collections", "u000001", B::S("u000001"), 1),
        ] {
            let binds = [B::S(owner), viewer, B::I(is_self), B::I(24), B::I(0)];
            for (when, c) in [("after", &mut conn), ("before", &mut stale)] {
                for d in plan_of(c, &count, &binds).await {
                    println!("{label}, {who}, opened {when} ANALYZE, count plan: {d}");
                }
                let (ct, _) = time_sql(c, &count, &binds, runs).await;
                let (pt, n) = time_sql(c, &page, &binds, runs).await;
                println!(
                    "{label}, {who}, opened {when} ANALYZE: count {ct:?}, page {pt:?} ({n} rows)"
                );
                if label == "USER_COLLECTIONS_FILTER" {
                    let l = format!("{label}, {who}, opened {when} ANALYZE");
                    over_budget(&mut over, &format!("{l}: count"), ct);
                    over_budget(&mut over, &format!("{l}: page"), pt);
                }
            }
        }
    }

    println!("budget: {COST_BUDGET:?} per request or statement");
    assert!(
        over.is_empty(),
        "over the {COST_BUDGET:?} budget:\n{}",
        over.join("\n")
    );
}
