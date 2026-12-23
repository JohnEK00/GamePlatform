//! F049 search indexes, F050 tag collections snapshot, F052 feed and comments costs
//! (docs/API.md § F049 additions, spec `docs/features/F049-search-fts-and-query-costs.md`).

mod common;

use std::time::{Duration, Instant};

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{Value, json};
use sqlx::Row;
use webgame_server::activity::KINDS;
use webgame_server::fts::{self, FTS_MIN_CHARS, FtsRepair};
use webgame_server::models::GAME_SELECT;
use webgame_server::routes::comments::COMMENT_COUNTS_SQL;
use webgame_server::routes::feed::{FEED_SQL, feed_game_kinds};
use webgame_server::routes::games::{
    ListQuery, PageBind, RELEVANCE_ORDER, list_filter, list_order, list_order_with_binds,
};
use webgame_server::routes::search::{
    collections_capped_sql, collections_page_sql, collections_total_sql, games_capped_sql,
    like_contains, like_escape, like_prefix, people_capped_sql, people_term, tags_capped_sql,
    tags_term,
};
use webgame_server::routes::tags::{
    TAG_SNAPSHOT_ROWS_SQL, tag_collections_page_sql, tag_collections_snapshot_sql,
    tag_collections_total_sql,
};
use webgame_server::tag_collections_snapshot::{HOT_TAGS_SQL, hot_tags, load_hot_tag};

// ---------------------------------------------------------------------------
// Scale data (spec § 6): word-list titles and descriptions
// ---------------------------------------------------------------------------

/// The fixed 71-word list. Word `k` of game `i` is `WORDS[(i * 31 + k * 7) % 71]` (collections:
/// `i * 37`). `castle` follows `dragon` in the list, never 7 places later, so the phrase
/// `dragon castle` only occurs where it is planted (every 150th game, `i % 150 = 1`).
const WORDS: [&str; 71] = [
    "pixel", "peaks", "dragon", "castle", "ninja", "quest", "star", "rocket", "jungle", "shadow",
    "crystal", "forest", "ocean", "thunder", "tower", "legend", "runner", "blaster", "puzzle",
    "garden", "robot", "galaxy", "hero", "island", "knight", "lava", "maze", "neon", "orbit",
    "planet", "racer", "storm", "temple", "valley", "wizard", "zombie", "arcade", "bounce",
    "cavern", "desert", "echo", "frost", "glider", "harbor", "iron", "jelly", "kingdom", "lantern",
    "meadow", "nebula", "oasis", "phantom", "quartz", "river", "summit", "tundra", "unicorn",
    "vortex", "whale", "yeti", "zephyr", "anchor", "beacon", "comet", "dune", "ember", "falcon",
    "goblin", "hollow", "ivy", "jade",
];

async fn exec_db(db: &sqlx::SqlitePool, sql: &str) {
    let start = Instant::now();
    sqlx::query(sql).execute(db).await.unwrap();
    let took = start.elapsed();
    if took > Duration::from_secs(2) {
        let head: String = sql.chars().take(90).collect();
        eprintln!("slow statement ({took:?}): {head}");
    }
}

async fn count_db(db: &sqlx::SqlitePool, sql: &str) -> i64 {
    sqlx::query_scalar::<_, i64>(sql)
        .fetch_one(db)
        .await
        .unwrap()
}

#[derive(Clone, Copy)]
struct Scale {
    users: u32,
    games: u32,
    collections: u32,
    posts: u32,
    replies: u32,
    comments: u32,
    /// Comments go to games `g0`..`g{comment_games - 1}`.
    comment_games: u32,
    /// Follows of `u000000` (`u000001`..).
    viewer_follows: u32,
}

/// Users `u%06d`; games with word-list texts (1 in 10 unpublished, `i % 150 = 1` starts with
/// `dragon castle`), `tag0` on every game plus 7 tags from `tag1`..`tag199` skewed towards low
/// numbers (`1 + min(a, b)` of two spread values; `rare` replaces the 7th on every 600th game);
/// collections of 10 games (1 in 4 private) with word-list texts; posts with `postCreated`
/// events plus one `gamePublished` event per published game (in time order); the viewer's
/// follows; post replies (200 per post from `p0`); comments (every 4th a reply) with one pinned
/// root on `g6`. Then a full `ANALYZE`.
async fn populate(db: &sqlx::SqlitePool, sc: Scale) {
    let Scale {
        users,
        games,
        collections,
        posts,
        replies,
        comments,
        comment_games,
        viewer_follows,
    } = sc;
    exec_db(
        db,
        "CREATE TABLE f049_words (k INTEGER PRIMARY KEY, w TEXT NOT NULL); \
         CREATE TABLE f049_k (k INTEGER PRIMARY KEY);",
    )
    .await;
    sqlx::query("INSERT INTO f049_words (k, w) SELECT key, value FROM json_each(?)")
        .bind(serde_json::to_string(&WORDS[..]).unwrap())
        .execute(db)
        .await
        .unwrap();
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 59) \
         INSERT INTO f049_k (k) SELECT i FROM n",
    )
    .await;
    // `words(i, mul, count)`: the word-list text of item `i`.
    let words = |mul: u32, count: &str| {
        format!(
            "COALESCE((SELECT group_concat(w.w, ' ' ORDER BY k.k) FROM f049_k k \
               CROSS JOIN f049_words w ON w.k = (n.i * {mul} + k.k * 7) % 71 \
               WHERE k.k < {count}), '')"
        )
    };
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
    let games_sql = format!(
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO games (id, owner_id, title, description, entry, width, height, \
               created_at, updated_at, first_published_at, published, plays, actions_json, \
               controls_hint) \
             SELECT 'g' || i, printf('u%06d', i % {users}), {title}, \
                    CASE WHEN i % 150 = 1 THEN 'dragon castle ' ELSE '' END || {desc}, \
                    'main.js', 800, 600, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    CASE WHEN i % 10 = 0 THEN 0 ELSE 1 END, i % 97, '[]', '' FROM n",
        games - 1,
        title = words(31, "1 + n.i % 4"),
        desc = words(31, "10 + (n.i * 7) % 51"),
    );
    let tags_sql = format!(
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}), \
               k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 7) \
             INSERT OR IGNORE INTO game_tags (game_id, tag, position) \
             SELECT 'g' || i, \
                    CASE WHEN j = 0 THEN 'tag0' \
                         WHEN j = 7 AND i % 600 = 7 THEN 'rare' \
                         ELSE 'tag' || (1 + min((i * 7 + j * 29) % 199, \
                                                (i * 13 + j * 53 + 17) % 199)) END, j \
             FROM n CROSS JOIN k ORDER BY i, j",
        games - 1
    );
    // Tags first, then the games, in one transaction with the foreign keys checked at commit:
    // the `game_tags` FTS triggers find no game yet (no-ops) and `games_fts_ai` writes each
    // game's row once with its tags, instead of re-indexing it once per tag. The resulting rows
    // are the same as inserting the games first.
    {
        let mut conn = db.acquire().await.unwrap();
        sqlx::query("BEGIN IMMEDIATE")
            .execute(&mut *conn)
            .await
            .unwrap();
        sqlx::query("PRAGMA defer_foreign_keys = ON")
            .execute(&mut *conn)
            .await
            .unwrap();
        for sql in [&tags_sql, &games_sql] {
            let start = Instant::now();
            sqlx::query(sql).execute(&mut *conn).await.unwrap();
            if start.elapsed() > Duration::from_secs(2) {
                eprintln!("slow statement ({:?}): {}", start.elapsed(), &sql[..90]);
            }
        }
        sqlx::query("COMMIT").execute(&mut *conn).await.unwrap();
    }
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO collections (id, owner_id, title, description, visibility, created_at, \
               updated_at) \
             SELECT 'c' || i, printf('u%06d', i % {users}), {title}, {desc}, \
                    CASE WHEN i % 4 = 0 THEN 'private' ELSE 'public' END, \
                    '2026-01-01T00:00:00.000Z', \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', \
                      '+' || ((i * 13) % 100000) || ' minutes') FROM n",
            collections - 1,
            title = words(37, "1 + n.i % 4"),
            desc = words(37, "(n.i * 11) % 31"),
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}), \
               k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 9) \
             INSERT OR IGNORE INTO collection_games (collection_id, game_id, position, added_at) \
             SELECT 'c' || i, 'g' || ((i * 37 + j * 1009) % {games}), j, \
                    '2026-01-01T00:00:00.000Z' \
             FROM n CROSS JOIN k",
            collections - 1
        ),
    )
    .await;
    exec_db(db, "DROP TABLE f049_words; DROP TABLE f049_k;").await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO posts (id, author_id, body, created_at) \
             SELECT 'p' || i, printf('u%06d', i % {users}), 'hello', \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-04-01', '+' || i || ' seconds') \
             FROM n",
            posts - 1
        ),
    )
    .await;
    // Events in time order: every post, and one `gamePublished` per published game (game `i`
    // at 2026-04-01 + 10·i seconds, among the posts).
    exec_db(
        db,
        "INSERT INTO activity_events (actor_id, kind, game_id, version, post_id, day, created_at) \
         SELECT actor_id, kind, game_id, version, post_id, substr(at, 1, 10), at FROM ( \
           SELECT author_id AS actor_id, 'postCreated' AS kind, NULL AS game_id, \
                  NULL AS version, id AS post_id, created_at AS at FROM posts \
           UNION ALL \
           SELECT owner_id, 'gamePublished', id, version, NULL, \
                  strftime('%Y-%m-%dT%H:%M:%fZ', '2026-04-01', \
                    '+' || (CAST(substr(id, 2) AS INTEGER) * 10) || ' seconds') \
           FROM games WHERE published = 1) \
         ORDER BY at",
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < {viewer_follows}) \
             INSERT INTO follows (follower_id, followee_id, created_at) \
             SELECT 'u000000', printf('u%06d', i), '2026-01-01T00:00:00.000Z' FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO post_replies (id, post_id, author_id, body, created_at) \
             SELECT 'r' || i, 'p' || (i / 200), printf('u%06d', (i * 3) % {users}), 'reply', \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-05-01', '+' || i || ' seconds') \
             FROM n",
            replies - 1
        ),
    )
    .await;
    // Comments: roots `c{i}` for i % 4 <> 3 on game i % comment_games; every 4th a reply to
    // `c{i-1}`.
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO comments (id, game_id, user_id, body, created_at, parent_id) \
             SELECT 'c' || i, \
                    'g' || ((CASE WHEN i % 4 = 3 THEN i - 1 ELSE i END) % {comment_games}), \
                    printf('u%06d', (i * 7) % {users}), 'nice', \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-05-01', '+' || i || ' seconds'), \
                    CASE WHEN i % 4 = 3 THEN 'c' || (i - 1) END \
             FROM n",
            comments - 1
        ),
    )
    .await;
    exec_db(
        db,
        "UPDATE comments SET pinned_at = '2026-06-01T00:00:00.000Z' \
         WHERE id = (SELECT id FROM comments WHERE game_id = 'g6' AND parent_id IS NULL \
                     ORDER BY created_at LIMIT 1)",
    )
    .await;
    analyze_full(db).await;
}

// ---------------------------------------------------------------------------
// Cost (spec § 0.12, § 0.13)
// ---------------------------------------------------------------------------

/// Cold first run, then the median and the mean of the next [`RUNS`].
#[derive(Clone, Copy, Debug)]
struct Stats {
    cold: Duration,
    median: Duration,
    mean: Duration,
}

const RUNS: usize = 20;

fn median(runs: &[Duration]) -> Duration {
    let mut v = runs.to_vec();
    v.sort();
    let n = v.len();
    if n % 2 == 1 {
        v[n / 2]
    } else {
        (v[n / 2 - 1] + v[n / 2]) / 2
    }
}

fn stats(cold: Duration, runs: &[Duration]) -> Stats {
    Stats {
        cold,
        median: median(runs),
        mean: runs.iter().sum::<Duration>() / runs.len() as u32,
    }
}

fn ms(d: Duration) -> String {
    format!("{:.2}", d.as_secs_f64() * 1000.0)
}

/// One request through the router; the time includes reading the body.
async fn send_once(
    router: &axum::Router,
    state: &webgame_server::AppState,
    method: &Method,
    uri: &str,
    tok: Option<&str>,
    body: Option<&Value>,
) -> (StatusCode, Value, Duration) {
    use http_body_util::BodyExt;
    use tower::ServiceExt;
    let mut req = axum::http::Request::builder()
        .method(method.clone())
        .uri(uri);
    if let Some(tok) = tok {
        req = req.header("authorization", format!("Bearer {tok}"));
    }
    let payload = match body {
        Some(b) => {
            req = req.header("content-type", "application/json");
            axum::body::Body::from(serde_json::to_vec(b).unwrap())
        }
        None => axum::body::Body::empty(),
    };
    let start = Instant::now();
    let res = router
        .clone()
        .oneshot(req.body(payload).unwrap())
        .await
        .unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let took = start.elapsed();
    state.fan_out.idle().await;
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        took,
    )
}

/// A cold run and [`RUNS`] timed runs of one request (bodies cycle); each must answer 200.
async fn measure(
    router: &axum::Router,
    state: &webgame_server::AppState,
    method: Method,
    uri: &str,
    tok: Option<&str>,
    bodies: &[Value],
) -> (Stats, Value) {
    let body = |k: usize| (!bodies.is_empty()).then(|| &bodies[k % bodies.len()]);
    let (status, v, cold) = send_once(router, state, &method, uri, tok, body(0)).await;
    assert_eq!(status, StatusCode::OK, "{uri}: {v}");
    let mut runs = Vec::with_capacity(RUNS);
    let mut last = v;
    for k in 1..=RUNS {
        let (status, v, took) = send_once(router, state, &method, uri, tok, body(k)).await;
        assert_eq!(status, StatusCode::OK, "{uri}: {v}");
        runs.push(took);
        last = v;
    }
    (stats(cold, &runs), last)
}

/// A cold run and [`RUNS`] timed runs of one statement on `conn`.
async fn measure_sql(conn: &mut sqlx::SqliteConnection, sql: &str, binds: &[B<'_>]) -> Stats {
    let cold = time_once(conn, sql, binds).await;
    let mut runs = Vec::with_capacity(RUNS);
    for _ in 0..RUNS {
        runs.push(time_once(conn, sql, binds).await);
    }
    stats(cold, &runs)
}

async fn time_once(conn: &mut sqlx::SqliteConnection, sql: &str, binds: &[B<'_>]) -> Duration {
    let start = Instant::now();
    bind_all(sqlx::query(sql), binds)
        .fetch_all(&mut *conn)
        .await
        .unwrap();
    start.elapsed()
}

/// The F049 cost scale: the F036 scale (20,000 users, 30,000 games with 8 tags, 40,000
/// collections of 10 games, 300,000 posts) plus the F046 additions (300,000 comments on
/// `g0`–`g99`, 300,000 replies, a viewer following 5,000 users).
const COST_SCALE: Scale = Scale {
    users: 20000,
    games: 30000,
    collections: 40000,
    posts: 300000,
    replies: 300000,
    comments: 300000,
    comment_games: 100,
    viewer_follows: 5000,
};

/// § 0.13 at the cost scale (release build). With `F049_BASELINE` set it prints only. Run:
/// `cargo test --release --test f049 -- --ignored --nocapture f049_cost`.
#[tokio::test]
#[ignore]
async fn f049_cost() {
    let baseline = std::env::var_os("F049_BASELINE").is_some();
    let t = setup().await;
    let db = &t.state.db;
    let start = Instant::now();
    populate(db, COST_SCALE).await;
    println!("populate + ANALYZE: {:?}", start.elapsed());
    println!(
        "games {}, published {}, game_tags {}, tag0 {}, tag1 {}, rare {}, collections {}, \
         public with published games {}, collection_games {}, events {}, comments on g6 {}",
        count_db(db, "SELECT COUNT(*) FROM games").await,
        count_db(db, "SELECT COUNT(*) FROM games WHERE published = 1").await,
        count_db(db, "SELECT COUNT(*) FROM game_tags").await,
        count_db(db, "SELECT COUNT(*) FROM game_tags WHERE tag = 'tag0'").await,
        count_db(db, "SELECT COUNT(*) FROM game_tags WHERE tag = 'tag1'").await,
        count_db(db, "SELECT COUNT(*) FROM game_tags WHERE tag = 'rare'").await,
        count_db(db, "SELECT COUNT(*) FROM collections").await,
        count_db(
            db,
            "SELECT COUNT(*) FROM collections WHERE visibility = 'public' AND published_games > 0"
        )
        .await,
        count_db(db, "SELECT COUNT(*) FROM collection_games").await,
        count_db(db, "SELECT COUNT(*) FROM activity_events").await,
        count_db(db, "SELECT COUNT(*) FROM comments WHERE game_id = 'g6'").await,
    );

    // The F036 total statement on a fresh connection (§ 0.9).
    let mut fresh = stats_conn(&t).await;
    let f036_fresh = measure_sql(&mut fresh, &tag_collections_total_sql(), &[B::S("tag0")]).await;
    drop(fresh);

    // A server start after the statistics exist, with the production snapshot cadence.
    let mut config = (*t.state.config).clone();
    config.creators_ttl = Duration::from_secs(300);
    let boot = Instant::now();
    let state = webgame_server::AppState::new(config).await.unwrap();
    println!(
        "AppState::new (startup checks and snapshots): {:?}",
        boot.elapsed()
    );
    let router = webgame_server::app(state.clone());
    let secret = state.config.jwt_secret.clone();
    let viewer = webgame_server::auth::create_token(&secret, "u000000").unwrap();
    // g1 belongs to u000001.
    let owner = webgame_server::auth::create_token(&secret, "u000001").unwrap();

    let f036_pool = {
        let mut pooled = state.db.acquire().await.unwrap();
        measure_sql(&mut pooled, &tag_collections_total_sql(), &[B::S("tag0")]).await
    };

    let mut rows: Vec<(&str, Stats)> = Vec::new();
    let gets: [(&str, &str, bool); 16] = [
        ("search zqxj", "/api/search?q=zqxj", false),
        (
            "search dragon castle",
            "/api/search?q=dragon%20castle",
            false,
        ),
        ("search ra", "/api/search?q=ra", false),
        (
            "games zqxj relevance p2",
            "/api/games?q=zqxj&sort=relevance&page=2",
            false,
        ),
        (
            "games dragon castle relevance p2",
            "/api/games?q=dragon%20castle&sort=relevance&page=2",
            false,
        ),
        (
            "games pixel relevance p2",
            "/api/games?q=pixel&sort=relevance&page=2",
            false,
        ),
        (
            "games pixel tag3 new",
            "/api/games?q=pixel&tag=tag3&sort=new",
            false,
        ),
        (
            "search/collections zqxj",
            "/api/search/collections?q=zqxj",
            false,
        ),
        (
            "search/collections pixel p2",
            "/api/search/collections?q=pixel&page=2",
            false,
        ),
        ("search/people user12", "/api/search/people?q=user12", false),
        (
            "tags tag0 collections (snapshot)",
            "/api/tags/tag0/collections?perPage=6",
            false,
        ),
        (
            "tags tag0 collections p100 (live)",
            "/api/tags/tag0/collections?page=100&perPage=6",
            false,
        ),
        (
            "tags rare collections (live)",
            "/api/tags/rare/collections",
            false,
        ),
        ("feed limit 50", "/api/feed?limit=50", true),
        ("comments g6", "/api/games/g6/comments", false),
        (
            "replies p3 perPage 200",
            "/api/posts/p3/replies?perPage=200",
            false,
        ),
    ];
    for (label, uri, signed_in) in gets {
        let tok = signed_in.then_some(viewer.as_str());
        let (s, v) = measure(&router, &state, Method::GET, uri, tok, &[]).await;
        println!(
            "{label}: total {}, items {}, counts {}",
            v["total"],
            v["items"].as_array().map_or(0, Vec::len),
            if v.get("games").is_some() {
                format!(
                    "games {} people {} collections {} tags {}",
                    v["games"], v["people"], v["collections"], v["tags"]
                )
            } else {
                String::new()
            }
        );
        rows.push((label, s));
    }
    // Review 17 M1: the longest accepted `q` (100 code points of a broad word) stays under the
    // 1 s guard; one more code point is a 400.
    {
        let long: String = "pixel ".repeat(17).chars().take(100).collect();
        let uri = format!("/api/games?q={}&sort=relevance", long.replace(' ', "%20"));
        let (s, v) = measure(&router, &state, Method::GET, &uri, None, &[]).await;
        println!("games 100-char q relevance: total {}", v["total"]);
        rows.push(("games 100-char q relevance", s));
        let over = format!("/api/games?q={}x", long.replace(' ', "%20"));
        let (status, v, _) = send_once(&router, &state, &Method::GET, &over, None, None).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{v}");
        assert_eq!(v["error"]["message"], "q must be at most 100 characters");
    }

    // PATCH with 8 new tags and a 5,000-character description, alternating two versions.
    let desc_a: String = "dragon pixel ".repeat(400).chars().take(5000).collect();
    let desc_b: String = "castle ninja ".repeat(400).chars().take(5000).collect();
    let bodies: Vec<Value> = [("a", &desc_a), ("b", &desc_b)]
        .iter()
        .map(|(p, d)| {
            json!({
                "description": d,
                "tags": (0..8).map(|k| format!("{p}tag{k}")).collect::<Vec<_>>(),
            })
        })
        .collect();
    let (s, v) = measure(
        &router,
        &state,
        Method::PATCH,
        "/api/games/g1",
        Some(&owner),
        &bodies,
    )
    .await;
    assert_eq!(v["tags"].as_array().unwrap().len(), 8, "{v}");
    rows.push(("PATCH game (8 tags, 5,000 chars)", s));

    // The startup check on the in-sync database (no rebuild).
    let mut runs = Vec::with_capacity(RUNS);
    let start = Instant::now();
    assert_eq!(fts::check_and_repair(&state.db).await, FtsRepair::default());
    let cold = start.elapsed();
    for _ in 0..RUNS {
        let start = Instant::now();
        assert_eq!(fts::check_and_repair(&state.db).await, FtsRepair::default());
        runs.push(start.elapsed());
    }
    rows.push((
        "startup fts::check_and_repair (in sync)",
        stats(cold, &runs),
    ));

    // The tag collections snapshot refresh, whole and per hot tag.
    let mut runs = Vec::new();
    let start = Instant::now();
    assert!(state.tag_collections.refresh_now(&state.db).await);
    let cold = start.elapsed();
    for _ in 0..5 {
        let start = Instant::now();
        assert!(state.tag_collections.refresh_now(&state.db).await);
        runs.push(start.elapsed());
    }
    let refresh = stats(cold, &runs);
    rows.push(("tag collections snapshot refresh (16 tags)", refresh));
    let hot = hot_tags(&state.db).await.unwrap();
    assert_eq!(hot.len(), 16);
    assert_eq!(hot[0], "tag0");
    let mut per_tag: Vec<(String, Duration, i64)> = Vec::new();
    for tag in &hot {
        let start = Instant::now();
        let h = load_hot_tag(&state.db, tag).await.unwrap();
        per_tag.push((tag.clone(), start.elapsed(), h.total));
    }

    // Before/after statements on one database, ABAB (§ 0.12).
    let mut pooled = state.db.acquire().await.unwrap();
    let mut abab_rows: Vec<(String, Duration, Duration)> = Vec::new();
    {
        // Games `pixel`, relevance page 2: the F033 statement against the FTS form.
        let (like_where, like_binds) = like_games_where("pixel", None, None, false);
        let like_page =
            format!("{GAME_SELECT} {like_where} ORDER BY {RELEVANCE_ORDER} LIMIT ? OFFSET ?");
        let order_binds = relevance_binds("pixel");
        let query = ListQuery {
            q: Some("pixel".into()),
            sort: Some("relevance".into()),
            ..ListQuery::default()
        };
        let f = list_filter(&query, None).unwrap();
        assert!(f.fts);
        let fts_page = f.page_sql(RELEVANCE_ORDER);
        let a: Vec<B> = like_binds
            .iter()
            .chain(&order_binds)
            .map(|s| B::S(s))
            .chain([B::I(24), B::I(24)])
            .collect();
        let pb = f.page_binds(&order_binds, 24, 24);
        let b = page_b(&pb);
        let (ta, tb) = abab(&mut pooled, (&like_page, &a), (&fts_page, &b)).await;
        abab_rows.push(("games pixel relevance p2 statement".into(), ta, tb));
        // The full count of the same.
        let like_count = format!("SELECT COUNT(*) FROM games g {like_where}");
        let fts_count = format!("SELECT COUNT(*) FROM {} {}", f.from_sql(), f.where_sql);
        let a: Vec<B> = like_binds.iter().map(|s| B::S(s)).collect();
        let b: Vec<B> = f.binds.iter().map(|s| B::S(s)).collect();
        let (ta, tb) = abab(&mut pooled, (&like_count, &a), (&fts_count, &b)).await;
        abab_rows.push(("games pixel count statement".into(), ta, tb));
        // No match.
        let (like_where, like_binds) = like_games_where("zqxj", None, None, false);
        let (fts_capped, fts_binds) = games_capped_sql("zqxj").unwrap();
        let like_capped =
            format!("SELECT COUNT(*) FROM (SELECT 1 FROM games g {like_where} LIMIT 1001)");
        let a: Vec<B> = like_binds.iter().map(|s| B::S(s)).collect();
        let b: Vec<B> = fts_binds.iter().map(|s| B::S(s)).collect();
        let (ta, tb) = abab(&mut pooled, (&like_capped, &a), (&fts_capped, &b)).await;
        abab_rows.push(("games zqxj capped count statement".into(), ta, tb));
        // Collections `pixel` total.
        let m = fts::collections_match("pixel");
        let a = coll_binds("pixel");
        let b: Vec<B> = a.iter().copied().chain([B::S(&m)]).collect();
        let (ta, tb) = abab(
            &mut pooled,
            (LIKE_COLLECTIONS_TOTAL, &a),
            (&collections_total_sql(true), &b),
        )
        .await;
        abab_rows.push(("collections pixel total statement".into(), ta, tb));
        // Comment counts of g6.
        let (ta, tb) = abab(
            &mut pooled,
            (OLD_COMMENT_COUNTS_SQL, &[B::S("g6")]),
            (COMMENT_COUNTS_SQL, &[B::S("g6")]),
        )
        .await;
        abab_rows.push(("comment counts g6 statement".into(), ta, tb));
    }
    // The F046 feed statement needs its index back for the comparison.
    sqlx::query("CREATE INDEX idx_activity_actor_id ON activity_events(actor_id, id DESC)")
        .execute(&mut *pooled)
        .await
        .unwrap();
    {
        let kinds = serde_json::to_string(&KINDS[..]).unwrap();
        let game_kinds = serde_json::to_string(&feed_game_kinds(&KINDS)).unwrap();
        let old = [B::S("u000000"), B::Null, B::I(51), B::S(&kinds)];
        let new = [
            B::S("u000000"),
            B::Null,
            B::I(51),
            B::S(&kinds),
            B::S(&game_kinds),
        ];
        let (ta, tb) = abab(&mut pooled, (OLD_FEED_SQL, &old), (FEED_SQL, &new)).await;
        abab_rows.push(("feed (50, 5,000 follows) statement".into(), ta, tb));
    }
    sqlx::query("DROP INDEX idx_activity_actor_id")
        .execute(&mut *pooled)
        .await
        .unwrap();
    drop(pooled);

    println!();
    println!("F036 total (tag0), fresh connection: {f036_fresh:?}");
    println!("F036 total (tag0), pool connection: {f036_pool:?}");
    println!();
    println!("Hot tags: per-tag snapshot statement (ms, total):");
    for (tag, d, total) in &per_tag {
        println!("  {tag}: {} ms, total {total}", ms(*d));
    }
    println!();
    println!("| Statement (ABAB, pooled median) | before ms | after ms |");
    println!("|---|---|---|");
    for (label, a, b) in &abab_rows {
        println!("| {label} | {} | {} |", ms(*a), ms(*b));
    }
    println!();
    println!(
        "| Request ({}) | cold ms | median ms | mean ms | budget ms |",
        if baseline { "baseline" } else { "after" }
    );
    println!("|---|---|---|---|---|");
    for (label, s) in &rows {
        println!(
            "| {label} | {} | {} | {} | {} |",
            ms(s.cold),
            ms(s.median),
            ms(s.mean),
            budget_of(label).map_or("report".to_string(), ms)
        );
    }
    for (label, s) in &rows {
        assert!(
            s.median < Duration::from_secs(1) || label.contains("refresh"),
            "{label}: {s:?}"
        );
    }
    if baseline {
        return;
    }
    let mut over = Vec::new();
    for (label, s) in &rows {
        if let Some(b) = budget_of(label)
            && s.median > b
        {
            over.push(format!(
                "{label}: median {} ms > {} ms",
                ms(s.median),
                ms(b)
            ));
        }
    }
    for (tag, d, _) in &per_tag {
        if *d > Duration::from_millis(600) {
            over.push(format!("snapshot statement {tag}: {} ms > 600 ms", ms(*d)));
        }
    }
    assert!(over.is_empty(), "over budget:\n{}", over.join("\n"));
}

/// Medians of the baseline run (`F049_BASELINE=1` on the pre-F049 code, release), for the
/// "≤ baseline × 1.1" budgets of § 0.13.
const F049_BEFORE_SEARCH_RA_MS: f64 = 50.65;
const F049_BEFORE_GAMES_PIXEL_P2_MS: f64 = 196.76;
const F049_BEFORE_GAMES_PIXEL_TAG3_MS: f64 = 41.02;
const F049_BEFORE_PEOPLE_USER12_MS: f64 = 4.76;
const F049_BEFORE_TAG0_P100_MS: f64 = 797.48;

/// The § 0.13 budget of a cost row (`None`: report only).
fn budget_of(label: &str) -> Option<Duration> {
    let ms = |v: f64| Some(Duration::from_secs_f64(v / 1000.0));
    let before = |v: f64| ms(v * 1.1);
    match label {
        "search zqxj" | "search dragon castle" => ms(60.0),
        "search ra" => before(F049_BEFORE_SEARCH_RA_MS),
        "games zqxj relevance p2" => ms(5.0),
        "games dragon castle relevance p2" => ms(30.0),
        "games pixel relevance p2" => before(F049_BEFORE_GAMES_PIXEL_P2_MS),
        "games pixel tag3 new" => before(F049_BEFORE_GAMES_PIXEL_TAG3_MS),
        "search/collections zqxj" => ms(3.0),
        "search/collections pixel p2" => ms(45.0),
        "search/people user12" => before(F049_BEFORE_PEOPLE_USER12_MS),
        "tags tag0 collections (snapshot)" => ms(5.0),
        "tags tag0 collections p100 (live)" => before(F049_BEFORE_TAG0_P100_MS),
        "tags rare collections (live)" => ms(5.0),
        // Feed cost round: 45 ms → about 1.5× its median (7.0 ms).
        "feed limit 50" => ms(15.0),
        "comments g6" => ms(6.0),
        "PATCH game (8 tags, 5,000 chars)" => ms(150.0),
        "startup fts::check_and_repair (in sync)" => ms(300.0),
        "tag collections snapshot refresh (16 tags)" => ms(3000.0),
        _ => None,
    }
}

/// ABAB (§ 0.12): 10 runs of A, 10 of B, 10 of A, 10 of B; the medians of the pooled runs. The
/// two statements must return the same number of rows.
async fn abab(
    conn: &mut sqlx::SqliteConnection,
    a: (&str, &[B<'_>]),
    b: (&str, &[B<'_>]),
) -> (Duration, Duration) {
    let na = bind_all(sqlx::query(a.0), a.1)
        .fetch_all(&mut *conn)
        .await
        .unwrap()
        .len();
    let nb = bind_all(sqlx::query(b.0), b.1)
        .fetch_all(&mut *conn)
        .await
        .unwrap()
        .len();
    assert_eq!(na, nb, "ABAB rows differ");
    let (mut ra, mut rb) = (Vec::new(), Vec::new());
    for _ in 0..2 {
        for _ in 0..10 {
            ra.push(time_once(conn, a.0, a.1).await);
        }
        for _ in 0..10 {
            rb.push(time_once(conn, b.0, b.1).await);
        }
    }
    (median(&ra), median(&rb))
}

// ---------------------------------------------------------------------------
// The pre-F049 statements (the oracle), verbatim
// ---------------------------------------------------------------------------

/// The F033 `q` term of `games::list_filter`.
const LIKE_GAMES_Q: &str = "(g.title LIKE ? ESCAPE '\\' OR g.description LIKE ? ESCAPE '\\' OR EXISTS \
             (SELECT 1 FROM game_tags t WHERE t.game_id = g.id AND t.tag LIKE ? ESCAPE '\\'))";
const LIKE_GAMES_TAG: &str = "g.id IN (SELECT t.game_id FROM game_tags t WHERE t.tag = ?)";

/// The pre-F049 `list_filter` output for `q` with an optional tag, an optional `owner=me` id,
/// and `sort=updated`.
fn like_games_where(
    q: &str,
    tag: Option<&str>,
    owner_me: Option<&str>,
    updated: bool,
) -> (String, Vec<String>) {
    let mut conds: Vec<&str> = Vec::new();
    let mut binds: Vec<String> = Vec::new();
    match owner_me {
        Some(uid) => {
            conds.push("g.owner_id = ?");
            binds.push(uid.to_string());
        }
        None => conds.push(if tag.is_some() {
            "+g.published = 1"
        } else {
            "g.published = 1"
        }),
    }
    if let Some(tag) = tag {
        conds.push(LIKE_GAMES_TAG);
        binds.push(tag.to_string());
    }
    conds.push(LIKE_GAMES_Q);
    let pat = like_contains(q);
    binds.push(pat.clone());
    binds.push(pat.clone());
    binds.push(pat.to_lowercase());
    if updated {
        conds.push("g.last_updated_at IS NOT NULL");
    }
    (format!("WHERE {}", conds.join(" AND ")), binds)
}

fn relevance_binds(q: &str) -> Vec<String> {
    vec![
        like_escape(q),
        like_prefix(q),
        like_contains(q),
        like_contains(q).to_lowercase(),
    ]
}

/// The F033 collections page (`?1` exact, `?2` prefix, `?3` contains, `?4` limit, `?5` offset).
const LIKE_COLLECTIONS_PAGE: &str = "SELECT c.id, c.owner_id, c.title, c.description, \
     c.visibility, c.created_at, c.updated_at, \
     u.id AS o_id, u.username AS o_username, u.display_name AS o_display_name, \
     u.avatar_ext AS o_avatar_ext, u.avatar_version AS o_avatar_version \
     FROM collections c CROSS JOIN users u ON u.id = c.owner_id \
     WHERE +c.visibility = 'public' AND c.published_games > 0 \
     AND (c.title LIKE ?3 ESCAPE '\\' OR c.description LIKE ?3 ESCAPE '\\') \
         ORDER BY CASE WHEN c.title LIKE ?1 ESCAPE '\\' THEN 0 \
                       WHEN c.title LIKE ?2 ESCAPE '\\' THEN 1 \
                       WHEN c.title LIKE ?3 ESCAPE '\\' THEN 2 \
                       ELSE 3 END, \
                  c.updated_at DESC, c.id DESC \
         LIMIT ?4 OFFSET ?5";

const LIKE_COLLECTIONS_TOTAL: &str = "SELECT COUNT(*) FROM collections c \
     WHERE +c.visibility = 'public' AND c.published_games > 0 \
     AND (c.title LIKE ?3 ESCAPE '\\' OR c.description LIKE ?3 ESCAPE '\\')";

const LIKE_COLLECTIONS_CAPPED: &str = "SELECT COUNT(*) FROM (SELECT 1 FROM collections c \
     WHERE +c.visibility = 'public' AND c.published_games > 0 \
     AND (c.title LIKE ?3 ESCAPE '\\' OR c.description LIKE ?3 ESCAPE '\\') LIMIT 1001)";

/// The pre-F052 comment counts.
const OLD_COMMENT_COUNTS_SQL: &str = "SELECT COALESCE(SUM(parent_id IS NULL AND pinned_at IS NULL), 0), COUNT(*) \
         FROM comments WHERE game_id = ?";

/// The F046 `FEED_SQL` (four binds; needs `idx_activity_actor_id`, which 0035 drops).
const OLD_FEED_SQL: &str = "\
    WITH picked(id) AS ( \
      SELECT id FROM ( \
        SELECT e.id FROM follows f \
        CROSS JOIN activity_events e INDEXED BY idx_activity_actor_id \
        CROSS JOIN games g \
        WHERE f.follower_id = ?1 AND e.actor_id = f.followee_id \
          AND e.id < COALESCE(?2, 9223372036854775807) \
          AND e.actor_id <> ?1 \
          AND e.kind IN (SELECT value FROM json_each(?4)) \
          AND g.id = e.game_id AND g.published = 1 \
          AND (e.kind <> 'achievementUnlocked' OR EXISTS ( \
                SELECT 1 FROM achievements a \
                WHERE a.game_id = e.game_id AND a.ach_id = e.ach_id)) \
          AND (e.kind <> 'screenshotPosted' OR EXISTS ( \
                SELECT 1 FROM screenshots s INDEXED BY idx_screenshots_author_game \
                WHERE s.author_id = e.actor_id AND s.game_id = e.game_id \
                  AND substr(s.created_at, 1, 10) = e.day)) \
        ORDER BY e.id DESC LIMIT ?3) \
      UNION \
      SELECT id FROM ( \
        SELECT e.id FROM favorites fv INDEXED BY idx_favorites_user_game \
        CROSS JOIN activity_events e INDEXED BY idx_activity_game_kind \
        CROSS JOIN games g \
        WHERE fv.user_id = ?1 AND e.game_id = fv.game_id \
          AND e.kind IN ('gamePublished', 'gameUpdated') \
          AND e.id < COALESCE(?2, 9223372036854775807) \
          AND e.actor_id <> ?1 \
          AND NOT EXISTS (SELECT 1 FROM user_blocks bl INDEXED BY sqlite_autoindex_user_blocks_1 \
                          WHERE bl.blocker_id = ?1 AND bl.blocked_id = e.actor_id) \
          AND e.kind IN (SELECT value FROM json_each(?4)) \
          AND g.id = e.game_id AND g.published = 1 \
        ORDER BY e.id DESC LIMIT ?3) \
      UNION \
      SELECT id FROM ( \
        SELECT e.id FROM follows f \
        CROSS JOIN activity_events e INDEXED BY idx_activity_actor_id \
        CROSS JOIN collections c \
        WHERE f.follower_id = ?1 AND e.actor_id = f.followee_id \
          AND e.id < COALESCE(?2, 9223372036854775807) \
          AND e.actor_id <> ?1 \
          AND e.kind = 'collectionUpdated' \
          AND e.kind IN (SELECT value FROM json_each(?4)) \
          AND c.id = e.collection_id AND +c.visibility = 'public' AND +c.owner_id = e.actor_id \
          AND EXISTS (SELECT 1 FROM json_each(e.game_ids) j \
                      JOIN collection_games cg ON cg.collection_id = e.collection_id \
                        AND cg.game_id = j.value \
                      JOIN games g2 ON g2.id = cg.game_id \
                      WHERE substr(cg.added_at, 1, 10) = e.day AND g2.published = 1) \
        ORDER BY e.id DESC LIMIT ?3) \
      UNION \
      SELECT id FROM ( \
        SELECT e.id FROM follows f \
        CROSS JOIN activity_events e INDEXED BY idx_activity_actor_id \
        WHERE f.follower_id = ?1 AND e.actor_id = f.followee_id \
          AND e.id < COALESCE(?2, 9223372036854775807) \
          AND e.actor_id <> ?1 \
          AND e.kind = 'postCreated' \
          AND e.kind IN (SELECT value FROM json_each(?4)) \
          AND e.post_id IS NOT NULL \
        ORDER BY e.id DESC LIMIT ?3) \
    ) \
    SELECT e.id, e.kind, e.game_id, e.version, e.score, e.first_score, e.ach_id, \
      e.ach_count, e.created_at, COALESCE(e.from_version, e.version) AS from_version, \
      e.collection_id, e.game_ids, e.day, e.post_id, \
      EXISTS (SELECT 1 FROM follows f \
              WHERE f.follower_id = ?1 AND f.followee_id = e.actor_id) AS followed, \
      a.name AS a_name, a.description AS a_description, a.icon AS a_icon, \
      u.id AS u_id, u.username AS u_username, u.display_name AS u_display_name, \
      u.avatar_ext AS u_avatar_ext, u.avatar_version AS u_avatar_version \
    FROM picked p \
    CROSS JOIN activity_events e ON e.id = p.id \
    CROSS JOIN users u ON u.id = e.actor_id \
    LEFT JOIN achievements a ON a.game_id = e.game_id AND a.ach_id = e.ach_id \
    ORDER BY e.id DESC LIMIT ?3";

/// F040: an F033 collections statement with the viewer's block probe (`viewer` = its bind)
/// appended to the `LIKE` terms, the text `collections_where` produces.
fn with_block_probe(old: &str, viewer: &str) -> String {
    let terms = "c.description LIKE ?3 ESCAPE '\\')";
    assert_eq!(old.matches(terms).count(), 1, "{old}");
    old.replacen(
        terms,
        &format!(
            "{terms} AND NOT EXISTS (SELECT 1 FROM user_blocks bl INDEXED BY \
             sqlite_autoindex_user_blocks_1 WHERE bl.blocker_id = {viewer} \
             AND bl.blocked_id = c.owner_id)"
        ),
        1,
    )
}

/// F040: the plan lines of the block probe (`bl` by its primary key, under its subquery).
fn without_block_probe(plan: &[String]) -> Vec<String> {
    // The probe's correlated subquery takes the first subquery number, so the remaining
    // `(subquery-N)` labels are renumbered 1, 2, ... in order of appearance.
    let mut seen: Vec<String> = Vec::new();
    plan.iter()
        .filter(|d| !d.starts_with("SEARCH bl ") && !d.contains("SCALAR SUBQUERY"))
        .map(|d| {
            let Some(at) = d.find("(subquery-") else {
                return d.clone();
            };
            let start = at + "(subquery-".len();
            let end = start + d[start..].find(')').unwrap_or(0);
            let n = d[start..end].to_string();
            let k = match seen.iter().position(|s| *s == n) {
                Some(k) => k,
                None => {
                    seen.push(n);
                    seen.len() - 1
                }
            };
            format!("{}{}{}", &d[..start], k + 1, &d[end..])
        })
        .collect()
}

const BLOCK_PROBE: &str =
    "SEARCH bl USING COVERING INDEX sqlite_autoindex_user_blocks_1 (blocker_id=? AND blocked_id=?)";

fn coll_binds(q: &str) -> Vec<B<'static>> {
    let leak = |s: String| -> &'static str { Box::leak(s.into_boxed_str()) };
    vec![
        B::S(leak(like_escape(q))),
        B::S(leak(like_prefix(q))),
        B::S(leak(like_contains(q))),
    ]
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn s(v: &Value) -> String {
    v.as_str()
        .unwrap_or_else(|| panic!("not a string: {v}"))
        .to_string()
}

async fn get_ok(t: &TestApp, uri: &str, tok: Option<&str>) -> Value {
    let r = t.get(uri, tok).await;
    assert_eq!(r.status, StatusCode::OK, "{uri}: {}", r.text());
    r.json()
}

fn ids(v: &Value) -> Vec<String> {
    v["items"]
        .as_array()
        .unwrap_or_else(|| panic!("no items: {v}"))
        .iter()
        .map(|i| s(&i["id"]))
        .collect()
}

/// Percent-encodes everything but the unreserved characters.
fn enc(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

async fn exec_bind(db: &sqlx::SqlitePool, sql: &str, binds: &[&str]) {
    let mut q = sqlx::query(sql);
    for b in binds {
        q = q.bind(*b);
    }
    q.execute(db).await.unwrap();
}

/// The ids of a statement's first column.
async fn id_list(db: &sqlx::SqlitePool, sql: &str, binds: &[B<'_>]) -> Vec<String> {
    bind_all(sqlx::query(sql), binds)
        .fetch_all(db)
        .await
        .unwrap()
        .iter()
        .map(|r| r.get::<String, _>(0))
        .collect()
}

async fn scalar(db: &sqlx::SqlitePool, sql: &str, binds: &[B<'_>]) -> i64 {
    let mut q = sqlx::query_scalar::<_, i64>(sql);
    for b in binds {
        q = match *b {
            B::S(v) => q.bind(v),
            B::I(v) => q.bind(v),
            B::Null => q.bind(None::<String>),
        };
    }
    q.fetch_one(db).await.unwrap()
}

fn words(i: usize, mul: usize, n: usize) -> String {
    (0..n)
        .map(|k| WORDS[(i * mul + k * 7) % 71])
        .collect::<Vec<_>>()
        .join(" ")
}

fn at(i: usize) -> String {
    format!(
        "2026-01-{:02}T{:02}:{:02}:00.000Z",
        1 + i / 1440,
        (i / 60) % 24,
        i % 60
    )
}

#[allow(clippy::too_many_arguments)]
async fn insert_game(
    db: &sqlx::SqlitePool,
    id: &str,
    owner: &str,
    title: &str,
    desc: &str,
    published: bool,
    i: usize,
    updated: bool,
    tags: &[&str],
) {
    sqlx::query(
        "INSERT INTO games (id, owner_id, title, description, entry, width, height, created_at, \
           updated_at, first_published_at, published, plays, actions_json, controls_hint, \
           last_updated_at) \
         VALUES (?1, ?2, ?3, ?4, 'main.js', 800, 600, ?5, ?5, ?5, ?6, ?7, '[]', '', ?8)",
    )
    .bind(id)
    .bind(owner)
    .bind(title)
    .bind(desc)
    .bind(at(i))
    .bind(published)
    .bind((i % 13) as i64)
    .bind(updated.then(|| at(i + 5)))
    .execute(db)
    .await
    .unwrap();
    for (pos, tag) in tags.iter().enumerate() {
        sqlx::query("INSERT INTO game_tags (game_id, tag, position) VALUES (?, ?, ?)")
            .bind(id)
            .bind(*tag)
            .bind(pos as i64)
            .execute(db)
            .await
            .unwrap();
    }
}

#[allow(clippy::too_many_arguments)]
async fn insert_collection(
    db: &sqlx::SqlitePool,
    id: &str,
    owner: &str,
    title: &str,
    desc: &str,
    public: bool,
    i: usize,
    games: &[&str],
) {
    sqlx::query(
        "INSERT INTO collections (id, owner_id, title, description, visibility, created_at, \
           updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    )
    .bind(id)
    .bind(owner)
    .bind(title)
    .bind(desc)
    .bind(if public { "public" } else { "private" })
    .bind(at(0))
    .bind(at((i * 13) % 900))
    .execute(db)
    .await
    .unwrap();
    for (pos, g) in games.iter().enumerate() {
        sqlx::query(
            "INSERT INTO collection_games (collection_id, game_id, position, added_at) \
             VALUES (?, ?, ?, '2026-01-01T00:00:00.000Z')",
        )
        .bind(id)
        .bind(*g)
        .bind(pos as i64)
        .execute(db)
        .await
        .unwrap();
    }
}

// ---------------------------------------------------------------------------
// Unit-level checks
// ---------------------------------------------------------------------------

#[test]
fn match_expressions_and_eligibility() {
    assert_eq!(
        fts::games_match("İSTANBUL"),
        "{title description} : \"İSTANBUL\" OR tags : \"i\u{307}stanbul\""
    );
    assert_eq!(fts::collections_match("say \"hi\""), "\"say \"\"hi\"\"\"");
    assert!(fts::eligible("abc") && !fts::eligible("ab") && !fts::eligible("a\0bc"));
    assert_eq!(FTS_MIN_CHARS, 3);
    // The FTS forms keep today's tiers and terms; the LIKE forms are today's text plus (F040)
    // the viewer's block probe right after the `LIKE` terms.
    assert_eq!(
        collections_page_sql(false),
        with_block_probe(LIKE_COLLECTIONS_PAGE, "?6")
    );
    assert_eq!(
        collections_total_sql(false),
        with_block_probe(LIKE_COLLECTIONS_TOTAL, "?4")
    );
    assert_eq!(
        collections_capped_sql(false),
        with_block_probe(LIKE_COLLECTIONS_CAPPED, "?4")
    );
    for (q, fts) in [("ab", false), ("a", false), ("a\0bc", false), ("abc", true)] {
        let f = list_filter(
            &ListQuery {
                q: Some(q.into()),
                ..ListQuery::default()
            },
            None,
        )
        .unwrap();
        assert_eq!(f.fts, fts, "{q:?}");
        let (like_where, like_binds) = like_games_where(q, None, None, false);
        if fts {
            assert_eq!(
                f.where_sql,
                like_where.replacen("WHERE ", "WHERE games_fts MATCH ? AND ", 1)
            );
            assert_eq!(f.binds[0], fts::games_match(q));
            assert_eq!(f.binds[1..], like_binds[..]);
            assert_eq!(f.from_sql(), fts::GAMES_FTS_FROM);
        } else {
            assert_eq!(
                (f.where_sql.as_str(), &f.binds),
                (like_where.as_str(), &like_binds)
            );
            assert_eq!(f.from_sql(), "games g");
            assert_eq!(
                f.page_sql("g.created_at DESC, g.id"),
                format!(
                    "{GAME_SELECT} {like_where} ORDER BY g.created_at DESC, g.id LIMIT ? OFFSET ?"
                )
            );
        }
    }
    // F052 changed only the three INDEXED BY names and branch (a)'s kinds bind. The feed cost
    // round merged the followed branches (a), (c) and (d) into one; the favorites branch (b)
    // and the outer query are still the F046 text (the rows are compared with the F046
    // statement in `feed_statement_equals_the_f046_statement`).
    let favorites = |sql: &str| {
        let start = sql
            .find("SELECT e.id FROM favorites fv")
            .expect("branch (b)");
        let end = start + sql[start..].find("ORDER BY e.id DESC LIMIT ?3)").unwrap();
        sql[start..end].to_string()
    };
    let outer = |sql: &str| sql[sql.rfind("SELECT e.id, e.kind").unwrap()..].to_string();
    assert_eq!(favorites(FEED_SQL), favorites(OLD_FEED_SQL));
    assert_eq!(outer(FEED_SQL), outer(OLD_FEED_SQL));
    assert_eq!(FEED_SQL.matches("UNION").count(), 1, "{FEED_SQL}");
}

// ---------------------------------------------------------------------------
// Equivalence with the LIKE statements (spec § 0.4)
// ---------------------------------------------------------------------------

struct EqFixture {
    t: TestApp,
    mia: String,
    mia_id: String,
}

/// About 300 games and 200 collections: the special texts of spec § 6 plus word-list texts,
/// 30% of the generated games unpublished and 30% of the collections private.
async fn eq_fixture() -> EqFixture {
    let t = setup().await;
    let (mia, mia_id) = t.register("mia").await;
    let db = &t.state.db;
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 9) \
         INSERT INTO users (id, username, username_lower, email, email_lower, password_hash, \
           display_name, bio, created_at) \
         SELECT printf('u%06d', i), printf('user%d', i), printf('user%d', i), \
                printf('e%d', i), printf('e%d', i), 'h', printf('Player %d', i), '', \
                '2026-01-01T00:00:00.000Z' FROM n",
    )
    .await;
    let specials: [(&str, &str, &str, &[&str], bool); 12] = [
        ("s1", "Écho Ñandú Straße", "Bonjour écho", &["french"], true),
        ("s2", "KELVIN K", "kelvin \u{212A} degrees", &[], true),
        ("s3", "100% a_b \"quoted\" a\\b", "", &["100%"], true),
        ("s4", "Bosphorus", "a bridge", &["i\u{307}stanbul"], true),
        ("s5", "Greek", "ΣΑΣ", &["σας"], true),
        ("s6", "Café", "café au lait", &["drinks"], true),
        ("s7", "\u{FB01}le manager", "file", &[], true),
        (
            "s8",
            "Pixel Peaks",
            "pixel peaks adventure",
            &["tag1"],
            true,
        ),
        ("s9", "STRASSE", "strasse", &[], true),
        ("s10", "İstanbul ǅ", "", &[], true),
        ("s11", "Écho hidden", "écho pixel", &["tag1"], false),
        ("s12", "OR NEAR(a b) a* title:x -x", "", &[], true),
    ];
    for (k, (id, title, desc, tags, published)) in specials.iter().enumerate() {
        let owner = if k % 2 == 0 {
            mia_id.as_str()
        } else {
            "u000001"
        };
        insert_game(db, id, owner, title, desc, *published, k, k % 3 == 0, tags).await;
    }
    for i in 0..290 {
        let owner = if i % 5 == 0 {
            mia_id.clone()
        } else {
            format!("u{:06}", 1 + i % 9)
        };
        let t1 = format!("tag{}", 1 + i % 7);
        let t2 = format!("tag{}", 10 + i % 5);
        insert_game(
            db,
            &format!("w{i}"),
            &owner,
            &words(i, 31, 1 + i % 4),
            &words(i, 31, 10 + (i * 7) % 51),
            i % 10 >= 3,
            20 + i,
            i % 3 == 0,
            &[&t1, &t2],
        )
        .await;
    }
    let special_cols: [(&str, &str, &str, &[&str]); 4] = [
        ("k1", "Café Ünïcode", "ÉCHO straße", &["s1"]),
        ("k2", "İstanbul ǅ", "kelvin \u{212A}", &["s6"]),
        ("k3", "100% a_b \"quoted\" a\\b", "Pixel Peaks", &["s3"]),
        ("k4", "Greek ΣΑΣ", "σας", &["s5", "s11"]),
    ];
    for (k, (id, title, desc, games)) in special_cols.iter().enumerate() {
        insert_collection(db, id, "u000002", title, desc, true, k, games).await;
    }
    for i in 0..196 {
        let g1 = format!("w{}", (i * 7) % 290);
        let g2 = format!("w{}", (i * 11 + 3) % 290);
        insert_collection(
            db,
            &format!("c{i}"),
            &format!("u{:06}", 1 + i % 9),
            &words(i, 37, 1 + i % 4),
            &words(i, 37, (i * 11) % 31),
            i % 10 >= 3,
            10 + i,
            &[&g1, &g2],
        )
        .await;
    }
    EqFixture { t, mia, mia_id }
}

/// The spec § 6 query list.
fn tricky_queries(long: &str) -> Vec<String> {
    let mut v: Vec<String> = [
        "zqxj",
        "pixel",
        "Pixel Peaks",
        "e t",
        "100%",
        "a_b",
        "a\\b",
        "\"quoted\"",
        "écho",
        "ÉCHO",
        "straße",
        "STRASSE",
        "kelvin \u{212A}",
        "kelvin k",
        "İSTANBUL",
        "istanbul",
        "ΣΑΣ",
        "σας",
        "café",
        "CAFÉ",
        "tag1",
        "ag1",
        "\u{FB01}le",
        "ab",
        "a",
        "ra",
        "a\u{0}bc",
        "OR",
        "NEAR(a b)",
        "a*",
        "title:x",
        "-x",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    v.push(long.to_string());
    v
}

/// One `GET /api/games` case: (label, query string, sort, tag, owner=me, sort=updated, page).
type GamesCase<'a> = (&'a str, String, &'a str, Option<&'a str>, bool, bool, i64);

/// Oracle page ids and full count for one games listing.
#[allow(clippy::too_many_arguments)]
async fn oracle_games(
    db: &sqlx::SqlitePool,
    where_sql: &str,
    binds: &[String],
    order: &str,
    order_binds: &[String],
    per_page: i64,
    page: i64,
) -> (Vec<String>, i64) {
    let page_sql = format!("{GAME_SELECT} {where_sql} ORDER BY {order} LIMIT ? OFFSET ?");
    let pb: Vec<B> = binds
        .iter()
        .chain(order_binds)
        .map(|s| B::S(s))
        .chain([B::I(per_page), B::I((page - 1) * per_page)])
        .collect();
    let ids = id_list(db, &page_sql, &pb).await;
    let cb: Vec<B> = binds.iter().map(|s| B::S(s)).collect();
    let total = scalar(
        db,
        &format!("SELECT COUNT(*) FROM games g {where_sql}"),
        &cb,
    )
    .await;
    (ids, total)
}

/// Results, orders, totals and capped counts of every search statement equal the pre-F049
/// `LIKE` statements for the spec's queries (accents, ß, the Kelvin sign, `100%`, `a_b`,
/// quotes, Greek sigma, `İSTANBUL` against the lowercased tag, FTS syntax as text, short and
/// NUL-carrying terms, a 100-character term).
#[tokio::test]
async fn fts_results_equal_the_like_statements() {
    let fx = eq_fixture().await;
    let t = &fx.t;
    let db = &t.state.db;
    let long_src: String = sqlx::query_scalar(
        "SELECT description FROM games WHERE id LIKE 'w%' AND published = 1 \
         AND length(description) >= 200 ORDER BY id LIMIT 1",
    )
    .fetch_one(db)
    .await
    .unwrap();
    let long: String = long_src
        .split(' ')
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .skip(1)
        .take(100)
        .collect();
    assert_eq!(long.chars().count(), 100);
    let long = long.trim().to_string();
    let mut matched_any = 0;
    for q in tricky_queries(&long) {
        let e = enc(&q);
        let eligible = fts::eligible(&q);
        let f = list_filter(
            &ListQuery {
                q: Some(q.clone()),
                ..ListQuery::default()
            },
            None,
        )
        .unwrap();
        assert_eq!(f.fts, eligible, "{q:?}");
        // GET /api/games: (label, query string, sort, tag, owner=me, updated, page)
        let cases: [GamesCase; 7] = [
            (
                "relevance p1",
                format!("q={e}&sort=relevance&perPage=5"),
                "relevance",
                None,
                false,
                false,
                1,
            ),
            (
                "relevance p2",
                format!("q={e}&sort=relevance&perPage=5&page=2"),
                "relevance",
                None,
                false,
                false,
                2,
            ),
            (
                "new",
                format!("q={e}&sort=new&perPage=5"),
                "new",
                None,
                false,
                false,
                1,
            ),
            (
                "trending",
                format!("q={e}&sort=trending&perPage=5"),
                "trending",
                None,
                false,
                false,
                1,
            ),
            (
                "updated",
                format!("q={e}&sort=updated&perPage=5"),
                "updated",
                None,
                false,
                true,
                1,
            ),
            (
                "tag",
                format!("q={e}&tag=tag1&perPage=5"),
                "",
                Some("tag1"),
                false,
                false,
                1,
            ),
            (
                "owner",
                format!("q={e}&owner=me&perPage=5"),
                "",
                None,
                true,
                false,
                1,
            ),
        ];
        for (label, qs, sort, tag, owner, updated, page) in cases {
            let tok = owner.then_some(fx.mia.as_str());
            let v = get_ok(t, &format!("/api/games?{qs}"), tok).await;
            let (where_sql, binds) =
                like_games_where(&q, tag, owner.then_some(fx.mia_id.as_str()), updated);
            let (order, order_binds) = if sort == "relevance" {
                (RELEVANCE_ORDER, relevance_binds(&q))
            } else {
                (list_order(Some(sort)).unwrap(), Vec::new())
            };
            let (want, total) =
                oracle_games(db, &where_sql, &binds, order, &order_binds, 5, page).await;
            assert_eq!(ids(&v), want, "games {label} {q:?}");
            assert_eq!(v["total"], total, "games {label} total {q:?}");
            if total > 0 {
                matched_any += 1;
            }
        }

        // GET /api/search: the four capped counts.
        let v = get_ok(t, &format!("/api/search?q={e}"), None).await;
        let (gw, gb) = like_games_where(&q, None, None, false);
        let gb: Vec<B> = gb.iter().map(|s| B::S(s)).collect();
        let games = scalar(
            db,
            &format!("SELECT COUNT(*) FROM (SELECT 1 FROM games g {gw} LIMIT 1001)"),
            &gb,
        )
        .await;
        let cb = coll_binds(&q);
        let cols = scalar(db, LIKE_COLLECTIONS_CAPPED, &cb).await;
        let person = people_term(&q);
        let people = if person.is_empty() {
            0
        } else {
            let (a, b, c) = (
                like_escape(person),
                like_prefix(person),
                like_contains(person),
            );
            scalar(
                db,
                &people_capped_sql(),
                &[B::S(&a), B::S(&b), B::S(&c), B::Null],
            )
            .await
        };
        let tag = tags_term(&q);
        let tc = like_contains(&tag);
        let tags = scalar(db, &tags_capped_sql(true), &[B::S(&tag), B::S(&tc)]).await;
        assert_eq!(v["games"], games.min(1000), "search games {q:?}");
        assert_eq!(v["collections"], cols.min(1000), "search collections {q:?}");
        assert_eq!(v["people"], people.min(1000), "search people {q:?}");
        assert_eq!(v["tags"], tags.min(1000), "search tags {q:?}");

        // /api/search/collections, pages 1 and 2.
        for page in [1, 2] {
            let v = get_ok(
                t,
                &format!("/api/search/collections?q={e}&perPage=5&page={page}"),
                None,
            )
            .await;
            let pb: Vec<B> = cb
                .iter()
                .copied()
                .chain([B::I(5), B::I((page - 1) * 5)])
                .collect();
            let want = id_list(db, LIKE_COLLECTIONS_PAGE, &pb).await;
            let total = scalar(db, LIKE_COLLECTIONS_TOTAL, &cb).await;
            assert_eq!(ids(&v), want, "collections p{page} {q:?}");
            assert_eq!(v["total"], total, "collections total {q:?}");
        }
    }
    assert!(
        matched_any > 50,
        "the queries match something: {matched_any}"
    );

    // Spot checks that the hard cases really match.
    let has = |v: &Value, id: &str| ids(v).iter().any(|i| i == id);
    let v = get_ok(
        t,
        &format!("/api/games?q={}&perPage=50", enc("İSTANBUL")),
        None,
    )
    .await;
    assert!(
        has(&v, "s4") && has(&v, "s10"),
        "tag i̇stanbul and the title: {v}"
    );
    let v = get_ok(
        t,
        &format!("/api/games?q={}&perPage=50", enc("kelvin \u{212A}")),
        None,
    )
    .await;
    assert_eq!(ids(&v), ["s2"]);
    let v = get_ok(t, &format!("/api/games?q={}&perPage=50", enc("100%")), None).await;
    assert_eq!(ids(&v), ["s3"]);
    let v = get_ok(
        t,
        &format!("/api/games?q={}&perPage=50", enc("\u{FB01}le")),
        None,
    )
    .await;
    assert_eq!(ids(&v), ["s7"]);
    let v = get_ok(
        t,
        &format!("/api/games?q={}&perPage=50", enc("straße")),
        None,
    )
    .await;
    assert_eq!(ids(&v), ["s1"]);
    let v = get_ok(
        t,
        &format!("/api/search/collections?q={}", enc("Café")),
        None,
    )
    .await;
    assert_eq!(ids(&v), ["k1"]);

    // Short queries: today's statements, whose plans never touch an FTS table.
    let mut conn = stats_conn(t).await;
    for q in ["ab", "a"] {
        let (w, b) = like_games_where(q, None, None, false);
        let mut binds: Vec<B> = b.iter().map(|s| B::S(s)).collect();
        binds.extend([B::I(24), B::I(0)]);
        let plan = plan_of(
            &mut conn,
            &format!("{GAME_SELECT} {w} ORDER BY g.created_at DESC, g.id LIMIT ? OFFSET ?"),
            &binds,
        )
        .await;
        assert!(!has_fts(&plan), "{q}: {plan:?}");
        let cb = coll_binds(q);
        let pb: Vec<B> = cb.iter().copied().chain([B::I(24), B::I(0)]).collect();
        let plan = plan_of(&mut conn, &collections_page_sql(false), &pb).await;
        assert!(!has_fts(&plan), "{q}: {plan:?}");
    }
}

fn page_b(binds: &[PageBind]) -> Vec<B<'_>> {
    binds
        .iter()
        .map(|b| match b {
            PageBind::Text(s) => B::S(s),
            PageBind::Int(i) => B::I(*i),
        })
        .collect()
}

fn has_fts(plan: &[String]) -> bool {
    plan.iter()
        .any(|d| d.contains("_fts") || d.contains("VIRTUAL"))
}

// ---------------------------------------------------------------------------
// Trigger sync and the startup repair (spec § 0.3)
// ---------------------------------------------------------------------------

async fn game_fts_row(db: &sqlx::SqlitePool, gid: &str) -> Option<(String, String, String)> {
    sqlx::query_as(
        "SELECT f.title, f.description, f.tags FROM games g \
         CROSS JOIN games_fts f ON f.rowid = g.rowid WHERE g.id = ?",
    )
    .bind(gid)
    .fetch_optional(db)
    .await
    .unwrap()
}

async fn collection_fts_row(db: &sqlx::SqlitePool, cid: &str) -> Option<(String, String)> {
    sqlx::query_as(
        "SELECT f.title, f.description FROM collections c \
         CROSS JOIN collections_fts f ON f.rowid = c.rowid WHERE c.id = ?",
    )
    .bind(cid)
    .fetch_optional(db)
    .await
    .unwrap()
}

async fn patch_game(t: &TestApp, tok: &str, gid: &str, body: Value) {
    let r = t
        .json(Method::PATCH, &format!("/api/games/{gid}"), Some(tok), body)
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
}

async fn assert_counts_equal(db: &sqlx::SqlitePool) {
    for (base, fts_table) in [("games", "games_fts"), ("collections", "collections_fts")] {
        let a = count_db(db, &format!("SELECT COUNT(*) FROM {base}")).await;
        let b = count_db(db, &format!("SELECT COUNT(*) FROM {fts_table}")).await;
        assert_eq!(a, b, "{base}");
    }
}

#[tokio::test]
async fn triggers_keep_the_fts_tables_in_sync() {
    let t = setup().await;
    let db = &t.state.db;
    let (mia, _) = t.register("mia").await;
    let gid = s(&t.create_game(&mia, "Trigger Test", "", true).await["id"]);
    assert_eq!(
        game_fts_row(db, &gid).await,
        Some((
            "Trigger Test".into(),
            "Trigger Test description".into(),
            String::new()
        ))
    );
    patch_game(&t, &mia, &gid, json!({ "tags": ["b", "a"] })).await;
    assert_eq!(game_fts_row(db, &gid).await.unwrap().2, "a b");
    patch_game(
        &t,
        &mia,
        &gid,
        json!({ "title": "Renamed", "description": "New words" }),
    )
    .await;
    let row = game_fts_row(db, &gid).await.unwrap();
    assert_eq!((row.0.as_str(), row.1.as_str()), ("Renamed", "New words"));
    patch_game(&t, &mia, &gid, json!({ "tags": ["b"] })).await;
    assert_eq!(game_fts_row(db, &gid).await.unwrap().2, "b");
    patch_game(&t, &mia, &gid, json!({ "tags": [] })).await;
    assert_eq!(game_fts_row(db, &gid).await.unwrap().2, "");
    // Visibility changes leave the row as it is.
    patch_game(&t, &mia, &gid, json!({ "published": false })).await;
    assert_eq!(
        game_fts_row(db, &gid).await.unwrap(),
        ("Renamed".into(), "New words".into(), String::new())
    );
    patch_game(&t, &mia, &gid, json!({ "tags": ["z", "y"] })).await;
    let rowid: i64 = sqlx::query_scalar("SELECT rowid FROM games WHERE id = ?")
        .bind(&gid)
        .fetch_one(db)
        .await
        .unwrap();
    let r = t
        .send(
            Method::DELETE,
            &format!("/api/games/{gid}"),
            Some(&mia),
            None,
            vec![],
            &[],
        )
        .await;
    assert!(r.status.is_success(), "{}", r.text());
    let left = scalar(
        db,
        "SELECT COUNT(*) FROM games_fts WHERE rowid = ?",
        &[B::I(rowid)],
    )
    .await;
    assert_eq!(left, 0);
    assert_counts_equal(db).await;

    // Collections: create, edit, a visibility change (no change to the row), delete.
    let r = t
        .json(
            Method::POST,
            "/api/collections",
            Some(&mia),
            json!({ "title": "Shelf", "description": "Cosy games" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    let cid = s(&r.json()["id"]);
    assert_eq!(
        collection_fts_row(db, &cid).await,
        Some(("Shelf".into(), "Cosy games".into()))
    );
    let r = t
        .json(
            Method::PATCH,
            &format!("/api/collections/{cid}"),
            Some(&mia),
            json!({ "title": "Shelf 2", "description": "Other words" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let want = Some(("Shelf 2".to_string(), "Other words".to_string()));
    assert_eq!(collection_fts_row(db, &cid).await, want);
    let r = t
        .json(
            Method::PATCH,
            &format!("/api/collections/{cid}"),
            Some(&mia),
            json!({ "visibility": "private" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(collection_fts_row(db, &cid).await, want);
    let crowid: i64 = sqlx::query_scalar("SELECT rowid FROM collections WHERE id = ?")
        .bind(&cid)
        .fetch_one(db)
        .await
        .unwrap();
    let r = t
        .send(
            Method::DELETE,
            &format!("/api/collections/{cid}"),
            Some(&mia),
            None,
            vec![],
            &[],
        )
        .await;
    assert!(r.status.is_success(), "{}", r.text());
    let left = scalar(
        db,
        "SELECT COUNT(*) FROM collections_fts WHERE rowid = ?",
        &[B::I(crowid)],
    )
    .await;
    assert_eq!(left, 0);
    assert_counts_equal(db).await;

    // A user delete cascades their games and collections out of both tables.
    let (leo, leo_id) = t.register("leo").await;
    t.create_game(&leo, "Leo One", "x, y", true).await;
    t.create_game(&leo, "Leo Two", "", false).await;
    let r = t
        .json(
            Method::POST,
            "/api/collections",
            Some(&leo),
            json!({ "title": "Leo's" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED);
    assert_eq!(count_db(db, "SELECT COUNT(*) FROM games_fts").await, 2);
    assert_eq!(
        count_db(db, "SELECT COUNT(*) FROM collections_fts").await,
        1
    );
    exec_bind(db, "DELETE FROM users WHERE id = ?", &[&leo_id]).await;
    assert_eq!(count_db(db, "SELECT COUNT(*) FROM games_fts").await, 0);
    assert_eq!(
        count_db(db, "SELECT COUNT(*) FROM collections_fts").await,
        0
    );
    assert_counts_equal(db).await;
}

const TINY: Scale = Scale {
    users: 60,
    games: 400,
    collections: 700,
    posts: 50,
    replies: 10,
    comments: 40,
    comment_games: 5,
    viewer_follows: 20,
};

/// `(rowid, title, description, tags)`.
type GamesFtsRow = (i64, String, String, String);
/// `(rowid, title, description)`.
type CollectionsFtsRow = (i64, String, String);

/// The rows of `games_fts`, and of a fresh backfill.
async fn games_fts_vs_backfill(db: &sqlx::SqlitePool) -> (Vec<GamesFtsRow>, Vec<GamesFtsRow>) {
    let got =
        sqlx::query_as("SELECT rowid, title, description, tags FROM games_fts ORDER BY rowid")
            .fetch_all(db)
            .await
            .unwrap();
    let want = sqlx::query_as(
        "SELECT g.rowid, g.title, g.description, \
           COALESCE((SELECT group_concat(t.tag, ' ' ORDER BY t.tag) FROM game_tags t \
                     WHERE t.game_id = g.id), '') \
         FROM games g ORDER BY g.rowid",
    )
    .fetch_all(db)
    .await
    .unwrap();
    (got, want)
}

async fn collections_fts_vs_backfill(
    db: &sqlx::SqlitePool,
) -> (Vec<CollectionsFtsRow>, Vec<CollectionsFtsRow>) {
    let got =
        sqlx::query_as("SELECT rowid, title, description FROM collections_fts ORDER BY rowid")
            .fetch_all(db)
            .await
            .unwrap();
    let want = sqlx::query_as("SELECT rowid, title, description FROM collections ORDER BY rowid")
        .fetch_all(db)
        .await
        .unwrap();
    (got, want)
}

/// The FTS segment structure: a rebuild writes new segments, so it changes.
async fn fts_fingerprint(db: &sqlx::SqlitePool) -> (i64, i64, i64, i64) {
    sqlx::query_as(
        "SELECT (SELECT COUNT(*) FROM games_fts_data), (SELECT MAX(id) FROM games_fts_data), \
                (SELECT COUNT(*) FROM collections_fts_data), \
                (SELECT MAX(id) FROM collections_fts_data)",
    )
    .fetch_one(db)
    .await
    .unwrap()
}

#[tokio::test]
async fn startup_check_repairs_out_of_sync_tables() {
    let t = setup().await;
    let db = &t.state.db;
    assert_eq!(t.state.fts_repair, FtsRepair::default());
    populate(db, TINY).await;
    let restart = || webgame_server::AppState::new((*t.state.config).clone());

    // In sync: nothing rebuilt, the segments untouched.
    let before = fts_fingerprint(db).await;
    let state = restart().await.unwrap();
    assert_eq!(state.fts_repair, FtsRepair::default());
    assert_eq!(fts_fingerprint(db).await, before);
    assert_eq!(
        scalar(db, fts::FTS_CHECK_GAMES_SQL, &[]).await,
        1,
        "the check runs"
    );
    assert_eq!(scalar(db, fts::FTS_CHECK_COLLECTIONS_SQL, &[]).await, 1);

    // games_fts: a missing row, two rows' texts swapped, an orphan.
    exec_bind(
        db,
        "DELETE FROM games_fts WHERE rowid = (SELECT rowid FROM games WHERE id = 'g5')",
        &[],
    )
    .await;
    let (r1, t1, d1): (i64, String, String) =
        sqlx::query_as("SELECT rowid, title, description FROM games WHERE id = 'g1'")
            .fetch_one(db)
            .await
            .unwrap();
    let (r2, t2, d2): (i64, String, String) =
        sqlx::query_as("SELECT rowid, title, description FROM games WHERE id = 'g2'")
            .fetch_one(db)
            .await
            .unwrap();
    for (rowid, title, desc) in [(r1, &t2, &d2), (r2, &t1, &d1)] {
        sqlx::query("UPDATE games_fts SET title = ?, description = ? WHERE rowid = ?")
            .bind(title)
            .bind(desc)
            .bind(rowid)
            .execute(db)
            .await
            .unwrap();
    }
    exec_bind(
        db,
        "INSERT INTO games_fts (rowid, title, description, tags) \
         VALUES (999999, 'orphan', 'orphan', '')",
        &[],
    )
    .await;
    let (got, want) = games_fts_vs_backfill(db).await;
    assert_ne!(got, want);
    let state = restart().await.unwrap();
    assert_eq!(
        state.fts_repair,
        FtsRepair {
            games: true,
            collections: false
        }
    );
    let (got, want) = games_fts_vs_backfill(db).await;
    assert_eq!(got, want);

    // collections_fts: a missing row.
    exec_bind(
        db,
        "DELETE FROM collections_fts WHERE rowid = (SELECT rowid FROM collections WHERE id = 'c3')",
        &[],
    )
    .await;
    let state = restart().await.unwrap();
    assert_eq!(
        state.fts_repair,
        FtsRepair {
            games: false,
            collections: true
        }
    );
    let (got, want) = collections_fts_vs_backfill(db).await;
    assert_eq!(got, want);

    // A VACUUM after deletes (it may renumber rowids): consistent after the next start, and
    // search finds games.
    exec_bind(db, "DELETE FROM games WHERE id IN ('g3', 'g4', 'g7')", &[]).await;
    exec_bind(db, "DELETE FROM collections WHERE id IN ('c1', 'c2')", &[]).await;
    exec_bind(db, "VACUUM", &[]).await;
    let state = restart().await.unwrap();
    let (got, want) = games_fts_vs_backfill(db).await;
    assert_eq!(got, want);
    let (got, want) = collections_fts_vs_backfill(db).await;
    assert_eq!(got, want);
    let title: String = sqlx::query_scalar("SELECT description FROM games WHERE id = 'g11'")
        .fetch_one(db)
        .await
        .unwrap();
    // Review 17 M1: `q` is at most 100 code points, and the word cycle repeats in other
    // descriptions, so page through every match.
    let title: String = title.trim().chars().take(100).collect();
    let title = title.trim().to_string();
    let router = webgame_server::app(state);
    let mut found = false;
    let mut seen = 0usize;
    for page in 1..=100 {
        let r = {
            use tower::ServiceExt;
            let res = router
                .clone()
                .oneshot(
                    axum::http::Request::builder()
                        .uri(format!(
                            "/api/games?q={}&perPage=100&page={page}",
                            enc(&title)
                        ))
                        .body(axum::body::Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            let body = axum::body::to_bytes(res.into_body(), usize::MAX)
                .await
                .unwrap();
            serde_json::from_slice::<Value>(&body).unwrap()
        };
        let page_ids = ids(&r);
        seen += page_ids.len();
        if page_ids.iter().any(|i| i == "g11") {
            found = true;
            break;
        }
        if page_ids.is_empty() || seen as i64 >= r["total"].as_i64().unwrap() {
            break;
        }
    }
    assert!(found, "g11 not found among {seen} matches of {title:?}");
    // Consistent now: the check rebuilds nothing.
    assert_eq!(fts::check_and_repair(db).await, FtsRepair::default());
}

// ---------------------------------------------------------------------------
// F050: the tag collections snapshot
// ---------------------------------------------------------------------------

#[tokio::test]
async fn snapshot_lists_equal_the_live_statements() {
    // Review 17 L1: the snapshot is only used with a TTL; refreshed by hand after populating.
    let t = setup_with(|c| c.creators_ttl = Duration::from_secs(3600)).await;
    let db = &t.state.db;
    populate(db, TINY).await;
    assert!(t.state.tag_collections.refresh_now(db).await);
    // Hot-tag order: count desc, then tag asc, 16 at most.
    let want: Vec<String> = sqlx::query_scalar(
        "SELECT tag FROM (SELECT tag, COUNT(*) AS n FROM game_tags GROUP BY tag) \
         ORDER BY n DESC, tag ASC LIMIT 16",
    )
    .fetch_all(db)
    .await
    .unwrap();
    let snap = webgame_server::tag_collections_snapshot::load(db)
        .await
        .unwrap();
    assert_eq!(snap.order, want);
    assert_eq!(snap.order.len(), 16);
    assert_eq!(snap.order[0], "tag0");
    assert!(snap.tags["tag0"].total > 480, "{}", snap.tags["tag0"].total);
    assert_eq!(snap.tags["tag0"].ids.len(), 480);

    for tag in &snap.order {
        for per in [6i64, 12] {
            for page in [1i64, 2, 3] {
                let v = get_ok(
                    &t,
                    &format!("/api/tags/{tag}/collections?page={page}&perPage={per}"),
                    None,
                )
                .await;
                let want = id_list(
                    db,
                    &tag_collections_page_sql(),
                    &[B::S(tag), B::I(per), B::I((page - 1) * per)],
                )
                .await;
                let total = scalar(db, &tag_collections_total_sql(), &[B::S(tag)]).await;
                assert_eq!(ids(&v), want, "{tag} p{page}/{per}");
                assert_eq!(v["total"], total, "{tag} p{page}/{per}");
                assert!(
                    snap.window(tag, (page - 1) * per, per).is_some(),
                    "{tag} p{page}/{per} is served from the snapshot"
                );
            }
        }
    }
    // The last covered page and the first live one agree with the statements too.
    for page in [40, 41] {
        let v = get_ok(&t, &format!("/api/tags/tag0/collections?page={page}"), None).await;
        let want = id_list(
            db,
            &tag_collections_page_sql(),
            &[B::S("tag0"), B::I(12), B::I((page - 1) * 12)],
        )
        .await;
        assert_eq!(ids(&v), want, "page {page}");
    }

    // With every permit held: covered hot pages answer, the live path is busy.
    let held = t
        .state
        .search_slots
        .clone()
        .try_acquire_many_owned(3)
        .unwrap();
    let v = get_ok(&t, "/api/tags/tag0/collections", None).await;
    assert_eq!(ids(&v).len(), 12);
    for uri in [
        "/api/tags/rare/collections",
        "/api/tags/tag0/collections?page=41",
        "/api/tags/tag0/collections?page=81&perPage=6",
    ] {
        let r = t.get(uri, None).await;
        assert_eq!(
            r.status,
            StatusCode::SERVICE_UNAVAILABLE,
            "{uri}: {}",
            r.text()
        );
        assert_eq!(r.header("retry-after"), "1");
    }
    drop(held);
}

#[tokio::test]
async fn snapshot_rechecks_rows_and_refreshes_on_schedule() {
    let t = setup_with(|c| c.creators_ttl = Duration::from_secs(3600)).await;
    let db = &t.state.db;
    populate(db, TINY).await;
    // Built at startup on the empty database: no hot tags, so the live path answers.
    let snap = t.state.tag_collections.current().unwrap();
    assert!(snap.order.is_empty());
    assert!(t.state.tag_collections.refresh_now(db).await);
    let uri = "/api/tags/tag0/collections?perPage=6";
    let v = get_ok(&t, uri, None).await;
    let first = ids(&v);
    let total = v["total"].as_i64().unwrap();
    assert_eq!(first.len(), 6);

    // A collection made private and one deleted disappear at once; the total is unchanged
    // and the page is short.
    exec_bind(
        db,
        "UPDATE collections SET visibility = 'private' WHERE id = ?",
        &[&first[0]],
    )
    .await;
    exec_bind(db, "DELETE FROM collections WHERE id = ?", &[&first[1]]).await;
    let v = get_ok(&t, uri, None).await;
    assert_eq!(ids(&v), first[2..]);
    assert_eq!(v["total"], total);

    // A newly qualifying collection (10 published tag0 games, updated last) shows up only
    // after the refresh, at the top.
    let games: Vec<String> = (1..=11)
        .filter(|i| i % 10 != 0)
        .map(|i| format!("g{i}"))
        .collect();
    let refs: Vec<&str> = games.iter().map(String::as_str).collect();
    insert_collection(db, "newc", "u000001", "New", "", true, 0, &refs).await;
    exec_bind(
        db,
        "UPDATE collections SET updated_at = '2030-01-01T00:00:00.000Z' WHERE id = 'newc'",
        &[],
    )
    .await;
    let live_first = id_list(
        db,
        &tag_collections_page_sql(),
        &[B::S("tag0"), B::I(1), B::I(0)],
    )
    .await;
    assert_eq!(live_first, ["newc"]);
    let v = get_ok(&t, uri, None).await;
    assert!(!ids(&v).contains(&"newc".to_string()));
    assert!(t.state.tag_collections.refresh_now(db).await);
    let v = get_ok(&t, uri, None).await;
    assert_eq!(ids(&v)[0], "newc");
    assert_eq!(v["total"], total - 1);
    assert_eq!(ids(&v).len(), 6);
}

#[tokio::test]
async fn snapshot_pages_still_spend_the_search_token() {
    let t = setup_with(|c| {
        c.rate_limit = true;
        c.creators_ttl = Duration::from_secs(3600);
    })
    .await;
    populate(&t.state.db, TINY).await;
    assert!(t.state.tag_collections.refresh_now(&t.state.db).await);
    assert!(
        t.state
            .tag_collections
            .current()
            .unwrap()
            .window("tag0", 0, 12)
            .is_some()
    );
    for i in 0..120 {
        let r = t.get("/api/tags/tag0/collections", None).await;
        assert_eq!(r.status, StatusCode::OK, "#{i}: {}", r.text());
    }
    let r = t.get("/api/tags/tag0/collections", None).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{}", r.text());
    assert_eq!(r.error_code(), "rate_limited");
    t.clock.advance(Duration::from_secs(60));
    get_ok(&t, "/api/tags/tag0/collections", None).await;
}

// ---------------------------------------------------------------------------
// F052: the feed and the comment counts, old against new
// ---------------------------------------------------------------------------

type FeedRow = (i64, String, bool);

async fn feed_rows(db: &sqlx::SqlitePool, sql: &str, binds: &[B<'_>]) -> Vec<FeedRow> {
    bind_all(sqlx::query(sql), binds)
        .fetch_all(db)
        .await
        .unwrap()
        .iter()
        .map(|r| {
            (
                r.get::<i64, _>("id"),
                r.get::<String, _>("kind"),
                r.get::<bool, _>("followed"),
            )
        })
        .collect()
}

#[tokio::test]
async fn feed_statement_equals_the_f046_statement() {
    let t = setup().await;
    let db = &t.state.db;
    populate(
        db,
        Scale {
            users: 1000,
            games: 900,
            collections: 100,
            posts: 3000,
            replies: 10,
            comments: 10,
            comment_games: 5,
            viewer_follows: 500,
        },
    )
    .await;
    // Every other kind: updates, bests, achievements (a0/a1 exist, a2 doesn't), screenshots
    // (on half of the games), and collection updates.
    exec_db(
        db,
        "INSERT INTO activity_events (actor_id, kind, game_id, version, score, ach_id, \
           ach_count, day, created_at) \
         SELECT owner_id, \
                CASE CAST(substr(id, 2) AS INTEGER) % 4 WHEN 0 THEN 'gameUpdated' \
                  WHEN 1 THEN 'personalBest' WHEN 2 THEN 'achievementUnlocked' \
                  ELSE 'screenshotPosted' END, \
                id, 2, 100, 'a' || (CAST(substr(id, 2) AS INTEGER) % 3), 1, '2026-05-02', \
                strftime('%Y-%m-%dT%H:%M:%fZ', '2026-05-02', \
                  '+' || CAST(substr(id, 2) AS INTEGER) || ' seconds') \
         FROM games ORDER BY CAST(substr(id, 2) AS INTEGER)",
    )
    .await;
    exec_db(
        db,
        "INSERT INTO achievements (game_id, ach_id, position, name) \
         SELECT id, 'a0', 0, 'A' FROM games UNION ALL SELECT id, 'a1', 1, 'B' FROM games",
    )
    .await;
    exec_db(
        db,
        "INSERT INTO screenshots (id, game_id, author_id, ext, width, height, bytes, \
           game_version, created_at) \
         SELECT 's' || id, id, owner_id, 'png', 100, 100, 1, 1, '2026-05-02T00:00:00.000Z' \
         FROM games WHERE CAST(substr(id, 2) AS INTEGER) % 8 = 3",
    )
    .await;
    exec_db(
        db,
        "INSERT INTO activity_events (actor_id, kind, collection_id, game_ids, day, created_at) \
         SELECT c.owner_id, 'collectionUpdated', c.id, \
                (SELECT json_group_array(game_id) FROM collection_games \
                 WHERE collection_id = c.id), '2026-01-01', '2026-05-03T00:00:00.000Z' \
         FROM collections c",
    )
    .await;
    // u000000: 500 follows, favorites of unfollowed creators' games, one of them blocked.
    // u000990: follows 3 and favorited a few. u000995: follows nobody.
    exec_db(
        db,
        "INSERT INTO favorites (user_id, game_id, created_at) \
         SELECT 'u000000', id, '2026-01-01T00:00:00.000Z' FROM games \
         WHERE CAST(substr(id, 2) AS INTEGER) BETWEEN 600 AND 650 \
         UNION ALL SELECT 'u000990', id, '2026-01-01T00:00:00.000Z' FROM games \
         WHERE CAST(substr(id, 2) AS INTEGER) BETWEEN 700 AND 705",
    )
    .await;
    exec_db(
        db,
        "INSERT INTO user_blocks (blocker_id, blocked_id, created_at) \
         VALUES ('u000000', 'u000610', '2026-01-01T00:00:00.000Z')",
    )
    .await;
    exec_db(
        db,
        "INSERT INTO follows (follower_id, followee_id, created_at) \
         VALUES ('u000990', 'u000001', '2026-01-01T00:00:00.000Z'), \
                ('u000990', 'u000002', '2026-01-01T00:00:00.000Z'), \
                ('u000990', 'u000003', '2026-01-01T00:00:00.000Z')",
    )
    .await;
    // The F046 statement needs its index.
    exec_db(
        db,
        "CREATE INDEX idx_activity_actor_id ON activity_events(actor_id, id DESC)",
    )
    .await;

    let kind_sets: [&[&str]; 6] = [
        &KINDS,
        &["postCreated"],
        &["gamePublished", "gameUpdated"],
        &["collectionUpdated"],
        &["screenshotPosted"],
        &["achievementUnlocked", "personalBest"],
    ];
    let mut seen_kinds = std::collections::HashSet::new();
    for viewer in ["u000000", "u000990", "u000995"] {
        for kinds in kind_sets {
            let kj = serde_json::to_string(kinds).unwrap();
            let gk = serde_json::to_string(&feed_game_kinds(kinds)).unwrap();
            let first = feed_rows(
                db,
                OLD_FEED_SQL,
                &[B::S(viewer), B::Null, B::I(51), B::S(&kj)],
            )
            .await;
            let mid = first.get(first.len() / 2).map_or(1_000_000, |r| r.0);
            for cursor in [B::Null, B::I(mid), B::I(1)] {
                let label = format!("{viewer} {kinds:?} {cursor:?}");
                let old = feed_rows(
                    db,
                    OLD_FEED_SQL,
                    &[B::S(viewer), cursor, B::I(51), B::S(&kj)],
                )
                .await;
                let new = feed_rows(
                    db,
                    FEED_SQL,
                    &[B::S(viewer), cursor, B::I(51), B::S(&kj), B::S(&gk)],
                )
                .await;
                assert_eq!(new, old, "{label}");
                if viewer == "u000000" && matches!(cursor, B::Null) {
                    assert!(!old.is_empty(), "{label}");
                }
                seen_kinds.extend(old.into_iter().map(|r| r.1));
            }
        }
    }
    for k in KINDS {
        assert!(seen_kinds.contains(k), "{k} never in a feed");
    }
    // The blocked creator's favorited game events are not in branch (b).
    let all = serde_json::to_string(&KINDS[..]).unwrap();
    let gk = serde_json::to_string(&feed_game_kinds(&KINDS)).unwrap();
    let blocked = scalar(
        db,
        &format!(
            "SELECT COUNT(*) FROM ({FEED_SQL}) WHERE id IN \
             (SELECT id FROM activity_events WHERE actor_id = 'u000610')"
        ),
        &[B::S("u000000"), B::Null, B::I(5000), B::S(&all), B::S(&gk)],
    )
    .await;
    assert_eq!(blocked, 0);
}

#[tokio::test]
async fn comment_counts_equal_the_old_statement() {
    let t = setup().await;
    let db = &t.state.db;
    let (mia, mia_id) = t.register("mia").await;
    let mut games = Vec::new();
    for title in ["None", "Replies", "Pinned", "Plain"] {
        games.push(s(&t.create_game(&mia, title, "", true).await["id"]));
    }
    let insert = |id: String, gid: String, parent: Option<String>, k: usize| {
        let uid = mia_id.clone();
        async move {
            sqlx::query(
                "INSERT INTO comments (id, game_id, user_id, body, created_at, parent_id) \
                 VALUES (?, ?, ?, 'hi', ?, ?)",
            )
            .bind(id)
            .bind(gid)
            .bind(uid)
            .bind(at(k))
            .bind(parent)
            .execute(db)
            .await
            .unwrap();
        }
    };
    // Game 1: only replies (to a root on game 2).
    insert("root2".into(), games[2].clone(), None, 0).await;
    for k in 0..3 {
        insert(
            format!("orph{k}"),
            games[1].clone(),
            Some("root2".into()),
            k + 1,
        )
        .await;
    }
    // Game 2: 30 roots, replies under the first 10, one pinned root. Game 3: 25 roots with
    // replies.
    for k in 0..30 {
        let id = format!("p{k}");
        insert(id.clone(), games[2].clone(), None, 10 + k).await;
        if k < 10 {
            insert(format!("{id}r"), games[2].clone(), Some(id), 100 + k).await;
        }
    }
    exec_bind(
        db,
        "UPDATE comments SET pinned_at = '2026-06-01T00:00:00.000Z' WHERE id = 'p5'",
        &[],
    )
    .await;
    for k in 0..25 {
        let id = format!("q{k}");
        insert(id.clone(), games[3].clone(), None, 200 + k).await;
        insert(
            format!("{id}a"),
            games[3].clone(),
            Some(id.clone()),
            300 + k,
        )
        .await;
        insert(format!("{id}b"), games[3].clone(), Some(id), 400 + k).await;
    }
    for gid in &games {
        let (old_total, old_all): (i64, i64) = sqlx::query_as(OLD_COMMENT_COUNTS_SQL)
            .bind(gid)
            .fetch_one(db)
            .await
            .unwrap();
        let new: (i64, i64) = sqlx::query_as(COMMENT_COUNTS_SQL)
            .bind(gid)
            .fetch_one(db)
            .await
            .unwrap();
        assert_eq!(new, (old_total, old_all), "{gid}");
        for sort in ["new", "top"] {
            for page in [1, 2] {
                let v = get_ok(
                    &t,
                    &format!("/api/games/{gid}/comments?sort={sort}&page={page}"),
                    None,
                )
                .await;
                assert_eq!(v["total"], old_total, "{gid} {sort} {page}");
                assert_eq!(v["totalAll"], old_all, "{gid} {sort} {page}");
            }
        }
    }
    let counts: Vec<(i64, i64)> = {
        let mut out = Vec::new();
        for gid in &games {
            out.push(
                sqlx::query_as(COMMENT_COUNTS_SQL)
                    .bind(gid)
                    .fetch_one(db)
                    .await
                    .unwrap(),
            );
        }
        out
    };
    // root2 is on game 2: 31 roots there, one pinned.
    assert_eq!(counts, [(0, 0), (0, 3), (30, 41), (25, 75)]);
}

// ---------------------------------------------------------------------------
// Plans with statistics (spec § 0.15)
// ---------------------------------------------------------------------------

#[track_caller]
fn position(plan: &[String], pred: impl Fn(&str) -> bool, label: &str) -> usize {
    plan.iter()
        .position(|d| pred(d))
        .unwrap_or_else(|| panic!("{label}: {plan:?}"))
}

fn scans(plan: &[String], alias: &str) -> bool {
    let bare = format!("SCAN {alias}");
    let spaced = format!("SCAN {alias} ");
    has(plan, |d| d == bare || d.starts_with(&spaced))
}

fn by_key(plan: &[String], alias: &str) -> bool {
    let prefix = format!("SEARCH {alias} USING");
    has(plan, |d| d.starts_with(&prefix) && d.ends_with("(id=?)"))
}

#[track_caller]
fn assert_fts_plan(plan: &[String], base: &str, owner: bool, label: &str) {
    let f = position(
        plan,
        |d| d.starts_with("SCAN f VIRTUAL TABLE INDEX 0:M"),
        label,
    );
    let g = position(
        plan,
        |d| d == format!("SEARCH {base} USING INTEGER PRIMARY KEY (rowid=?)"),
        label,
    );
    assert!(f < g, "{label}: {plan:?}");
    if owner {
        let u = position(
            plan,
            |d| d == "SEARCH u USING INDEX sqlite_autoindex_users_1 (id=?)",
            label,
        );
        assert!(g < u, "{label}: {plan:?}");
    }
    assert!(!scans(plan, base), "{label}: {plan:?}");
    let prefix = format!("SEARCH {base} ");
    assert!(
        !has(plan, |d| d.starts_with(&prefix)
            && (d.contains("idx_games_")
                || d.contains("idx_collections_"))),
        "{label}: {plan:?}"
    );
}

#[tokio::test]
async fn f049_query_plans_with_statistics() {
    let t = setup().await;
    let db = &t.state.db;
    let mut stale = stats_conn(&t).await;
    let _: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM games_fts")
        .fetch_one(&mut stale)
        .await
        .unwrap();
    populate(
        db,
        Scale {
            users: 2000,
            games: 5000,
            collections: 5000,
            posts: 25500,
            replies: 10,
            comments: 20000,
            comment_games: 50,
            viewer_follows: 500,
        },
    )
    .await;
    assert!(count_db(db, "SELECT COUNT(*) FROM activity_events").await >= 29_000);
    let mut fresh = stats_conn(&t).await;
    let version: String = sqlx::query_scalar("SELECT sqlite_version()")
        .fetch_one(&mut fresh)
        .await
        .unwrap();
    let parts: Vec<u32> = version.split('.').map(|p| p.parse().unwrap()).collect();
    assert!((parts[0], parts[1]) >= (3, 44), "{version}");
    let fts5: i64 = sqlx::query_scalar("SELECT sqlite_compileoption_used('ENABLE_FTS5')")
        .fetch_one(&mut fresh)
        .await
        .unwrap();
    assert_eq!(fts5, 1);
    let stat1: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_stat1")
        .fetch_one(&mut fresh)
        .await
        .unwrap();
    assert!(stat1 > 0);

    let all = serde_json::to_string(&KINDS[..]).unwrap();
    let gk = serde_json::to_string(&feed_game_kinds(&KINDS)).unwrap();
    for (when, conn) in [("after", &mut fresh), ("before", &mut stale)] {
        // Games: the page (relevance, new, with tag, with owner), the count and the capped count.
        for (label, query) in [
            (
                "relevance",
                ListQuery {
                    q: Some("pixel".into()),
                    sort: Some("relevance".into()),
                    ..ListQuery::default()
                },
            ),
            (
                "new",
                ListQuery {
                    q: Some("pixel".into()),
                    sort: Some("new".into()),
                    ..ListQuery::default()
                },
            ),
            (
                "tag",
                ListQuery {
                    q: Some("dragon".into()),
                    tag: Some("tag3".into()),
                    ..ListQuery::default()
                },
            ),
            (
                "owner",
                ListQuery {
                    q: Some("ninja".into()),
                    owner: Some("user7".into()),
                    ..ListQuery::default()
                },
            ),
            (
                "no match",
                ListQuery {
                    q: Some("zqxj".into()),
                    sort: Some("relevance".into()),
                    ..ListQuery::default()
                },
            ),
        ] {
            let label = format!("games {label}, opened {when}");
            let f = list_filter(&query, None).unwrap();
            assert!(f.fts, "{label}");
            let (order, ob) = list_order_with_binds(&query).unwrap();
            let pb = f.page_binds(&ob, 24, 24);
            let binds = page_b(&pb);
            assert_fts_plan(
                &plan_of(conn, &f.page_sql(order), &binds).await,
                "g",
                true,
                &format!("{label} page"),
            );
            // The narrow inner sort: no `games` index and no scan of `g`, and the outer rows by
            // rowid.
            let plan = plan_of(conn, &f.page_sql(order), &binds).await;
            assert_eq!(
                plan.iter()
                    .filter(|d| *d == "SEARCH g USING INTEGER PRIMARY KEY (rowid=?)")
                    .count(),
                2,
                "{label}: {plan:?}"
            );
            let count = format!("SELECT COUNT(*) FROM {} {}", f.from_sql(), f.where_sql);
            let binds: Vec<B> = f.binds.iter().map(|s| B::S(s)).collect();
            assert_fts_plan(
                &plan_of(conn, &count, &binds).await,
                "g",
                false,
                &format!("{label} count"),
            );
        }
        let (capped, cb) = games_capped_sql("pixel").unwrap();
        let binds: Vec<B> = cb.iter().map(|s| B::S(s)).collect();
        assert_fts_plan(
            &plan_of(conn, &capped, &binds).await,
            "g",
            false,
            &format!("games capped, opened {when}"),
        );

        // Collections. F040: with the viewer bound (signed in and anonymous), each candidate's
        // owner is probed in `user_blocks` by its primary key.
        for (q, viewer) in [
            ("pixel", B::S("u000000")),
            ("zqxj", B::S("u000000")),
            ("pixel", B::Null),
        ] {
            let m = fts::collections_match(q);
            let cb = coll_binds(q);
            let page: Vec<B> = cb
                .iter()
                .copied()
                .chain([B::I(24), B::I(0), B::S(&m), viewer])
                .collect();
            let label = format!("collections {q} {viewer:?}, opened {when}");
            let plan = plan_of(conn, &collections_page_sql(true), &page).await;
            assert_fts_plan(&plan, "c", true, &label);
            assert!(has(&plan, |d| d == BLOCK_PROBE), "{label}: {plan:?}");
            let total: Vec<B> = cb.iter().copied().chain([B::S(&m), viewer]).collect();
            for sql in [collections_total_sql(true), collections_capped_sql(true)] {
                let plan = plan_of(conn, &sql, &total).await;
                assert_fts_plan(&plan, "c", false, &label);
                assert!(has(&plan, |d| d == BLOCK_PROBE), "{label}: {plan:?}");
                assert!(!scans(&plan, "bl"), "{label}: {plan:?}");
            }
        }

        // The LIKE fallback: today's text, so today's plan.
        let short = ListQuery {
            q: Some("ab".into()),
            sort: Some("relevance".into()),
            ..ListQuery::default()
        };
        let f = list_filter(&short, None).unwrap();
        assert!(!f.fts);
        let (lw, lb) = like_games_where("ab", None, None, false);
        let ob = relevance_binds("ab");
        // The statement `list_page` runs.
        let new_sql = f.page_sql(RELEVANCE_ORDER);
        let old_sql = format!("{GAME_SELECT} {lw} ORDER BY {RELEVANCE_ORDER} LIMIT ? OFFSET ?");
        let nb: Vec<B> = f
            .binds
            .iter()
            .chain(&ob)
            .map(|s| B::S(s))
            .chain([B::I(24), B::I(0)])
            .collect();
        let obinds: Vec<B> = lb
            .iter()
            .chain(&ob)
            .map(|s| B::S(s))
            .chain([B::I(24), B::I(0)])
            .collect();
        assert_eq!(
            plan_of(conn, &new_sql, &nb).await,
            plan_of(conn, &old_sql, &obinds).await
        );
        // F040: the LIKE collection statements are today's plans plus the block probe.
        let cb = coll_binds("ab");
        let old_pb: Vec<B> = cb.iter().copied().chain([B::I(24), B::I(0)]).collect();
        let pb: Vec<B> = cb
            .iter()
            .copied()
            .chain([B::I(24), B::I(0), B::S("u000000")])
            .collect();
        let plan = plan_of(conn, &collections_page_sql(false), &pb).await;
        assert!(has(&plan, |d| d == BLOCK_PROBE), "{plan:?}");
        assert_eq!(
            without_block_probe(&plan),
            plan_of(conn, LIKE_COLLECTIONS_PAGE, &old_pb).await
        );
        let tb: Vec<B> = cb.iter().copied().chain([B::S("u000000")]).collect();
        for (new, old) in [
            (collections_total_sql(false), LIKE_COLLECTIONS_TOTAL),
            (collections_capped_sql(false), LIKE_COLLECTIONS_CAPPED),
        ] {
            let plan = plan_of(conn, &new, &tb).await;
            assert!(has(&plan, |d| d == BLOCK_PROBE), "{plan:?}");
            assert_eq!(
                without_block_probe(&plan),
                plan_of(conn, old, &cb).await,
                "{new}"
            );
        }

        // The feed.
        for cursor in [B::Null, B::I(10000)] {
            let label = format!("feed {cursor:?}, opened {when}");
            let plan = plan_of(
                conn,
                FEED_SQL,
                &[B::S("u000000"), cursor, B::I(51), B::S(&all), B::S(&gk)],
            )
            .await;
            // Feed cost round: one followed-users branch on `idx_activity_actor_feed`, no Bloom
            // filter.
            let n = plan
                .iter()
                .filter(|d| {
                    *d == "SEARCH e USING INDEX idx_activity_actor_feed (actor_id=? AND id<?)"
                })
                .count();
            assert_eq!(n, 1, "{label}: {plan:?}");
            assert!(
                !has(&plan, |d| d.contains("BLOOM FILTER")),
                "{label}: {plan:?}"
            );
            assert!(
                has(&plan, |d| d.contains("idx_activity_game_kind")),
                "{label}: {plan:?}"
            );
            assert!(
                !has(&plan, |d| d.contains("idx_activity_actor_id")),
                "{label}: {plan:?}"
            );
            assert!(
                !has(&plan, |d| d.starts_with("SCAN e")),
                "{label}: {plan:?}"
            );
        }

        // Comment counts.
        let label = format!("comment counts, opened {when}");
        let plan = plan_of(conn, COMMENT_COUNTS_SQL, &[B::S("g6")]).await;
        for want in [
            "idx_comments_game_top (game_id=?)",
            "idx_comments_game_pinned (game_id=?)",
            "COVERING INDEX idx_comments_game_created (game_id=?)",
        ] {
            assert!(
                has(&plan, |d| d.contains(want)),
                "{label}: {want}: {plan:?}"
            );
        }
        assert!(
            !has(&plan, |d| d.starts_with("SCAN comments")),
            "{label}: {plan:?}"
        );

        // The snapshot statements.
        for tag in ["tag0", "tag5", "rare"] {
            let label = format!("snapshot {tag}, opened {when}");
            let plan = plan_of(
                conn,
                &tag_collections_snapshot_sql(),
                &[B::S(tag), B::I(480)],
            )
            .await;
            assert!(
                has(&plan, |d| d
                    == "SEARCH t USING COVERING INDEX idx_game_tags_tag_game (tag=?)"),
                "{label}: {plan:?}"
            );
            assert!(
                by_key(&plan, "g") && by_key(&plan, "c"),
                "{label}: {plan:?}"
            );
            assert!(
                has(&plan, |d| d
                    == "SEARCH cg USING COVERING INDEX idx_collection_games_game_coll (game_id=?)"),
                "{label}: {plan:?}"
            );
            for alias in ["t", "g", "cg", "c"] {
                assert!(!scans(&plan, alias), "{label}: {plan:?}");
            }
        }
        let label = format!("hot tags, opened {when}");
        let plan = plan_of(conn, HOT_TAGS_SQL, &[B::I(16)]).await;
        assert!(
            has(&plan, |d| d
                == "SCAN game_tags USING COVERING INDEX idx_game_tags_tag_game"),
            "{label}: {plan:?}"
        );
        assert!(
            !has(&plan, |d| d.contains("TEMP B-TREE FOR GROUP BY")),
            "{label}: {plan:?}"
        );
        let label = format!("snapshot rows, opened {when}");
        let plan = plan_of(
            conn,
            &TAG_SNAPSHOT_ROWS_SQL,
            &[B::S(r#"["c1","c2","c7"]"#), B::S("tag0")],
        )
        .await;
        assert!(
            by_key(&plan, "c") && by_key(&plan, "u") && by_key(&plan, "g"),
            "{label}: {plan:?}"
        );
        for alias in ["c", "u", "cg", "t", "g"] {
            assert!(!scans(&plan, alias), "{label}: {plan:?}");
        }
        // Review 17 L2: the tag re-check walks the collection's items, not the tag's games.
        assert!(
            has(&plan, |d| d.starts_with("SEARCH cg USING")
                && d.ends_with("(collection_id=?)")),
            "{label}: {plan:?}"
        );
        assert!(
            has(&plan, |d| d.starts_with("SEARCH t USING")
                && d.ends_with("(game_id=? AND tag=?)")),
            "{label}: {plan:?}"
        );

        // The startup check runs (it may scan).
        for sql in [fts::FTS_CHECK_GAMES_SQL, fts::FTS_CHECK_COLLECTIONS_SQL] {
            let ok: i64 = sqlx::query_scalar(sql).fetch_one(&mut *conn).await.unwrap();
            assert_eq!(ok, 1);
        }
    }
}
