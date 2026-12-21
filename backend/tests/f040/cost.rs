//! `f040_cost` (spec § 6): the f049_cost scale plus the F040 additions. A module of its own
//! (only `tests/common` and the router, no F040 item) so the same file runs as the baseline on
//! the pre-F040 code: there, a two-line `tests/f040.rs` (`mod common; mod cost;`) next to it.

use std::time::{Duration, Instant};

use axum::http::{Method, StatusCode};
use serde_json::{Value, json};

use crate::common::{analyze_full, setup};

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

fn heart_uri(rid: &str) -> String {
    format!("/api/post-replies/{rid}/heart")
}

fn mute_uri(pid: &str) -> String {
    format!("/api/notifications/mutes/posts/{pid}")
}

/// The fixed 71-word list of `tests/f049.rs` (the same scale data).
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

/// `tests/f049.rs` `populate` at its `COST_SCALE` (20,000 users, 30,000 games with 8 tags,
/// 40,000 collections of 10 games, 300,000 posts with events, 300,000 replies on `p0`–`p1499`,
/// 300,000 comments on `g0`–`g99`, `u000000` following 5,000 users), without the `ANALYZE`.
async fn populate_f049_scale(db: &sqlx::SqlitePool) {
    let (users, games, collections, posts, replies, comments, comment_games, viewer_follows) =
        (20000, 30000, 40000, 300000, 300000, 300000, 100, 5000);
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
            sqlx::query(sql).execute(&mut *conn).await.unwrap();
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
}

/// The viewer (`u000000`)'s blocks: 300 users who own public collections (`u000001`–`u000400`
/// without the multiples of 4) and 700 who own only private ones (multiples of 4 up to 2,800).
const VIEWER_BLOCKS_SQL: &str = "\
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2800) \
    INSERT INTO user_blocks (blocker_id, blocked_id, created_at) \
    SELECT 'u000000', printf('u%06d', i), \
           strftime('%Y-%m-%dT%H:%M:%fZ', '2026-02-01', '+' || i || ' seconds') \
    FROM n WHERE (i <= 400 AND i % 4 <> 0) OR (i % 4 = 0 AND i <= 2800)";

/// The F040 additions (spec § 6), on top of [`populate_f049_scale`]. Skipped where the tables
/// don't exist (the baseline run on the pre-F040 code), except the blocks and follows.
async fn populate_f040(db: &sqlx::SqlitePool, f040: bool) {
    let users = 20000;
    // Blocks: the viewer's 1,000, then 99,000 others (never by the viewer).
    exec_db(db, VIEWER_BLOCKS_SQL).await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 98999) \
             INSERT OR IGNORE INTO user_blocks (blocker_id, blocked_id, created_at) \
             SELECT printf('u%06d', 1 + i % ({users} - 1)), \
                    printf('u%06d', (i * 7919 + 17) % {users}), '2026-02-02T00:00:00.000Z' \
             FROM n WHERE 1 + i % ({users} - 1) <> (i * 7919 + 17) % {users}"
        ),
    )
    .await;
    // 100 followers of `u000777`, `u004990`–`u005089`, the lowest ids newest: the first page
    // of 24 holds 11 the viewer follows (up to `u005000`) and 13 it doesn't.
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 4990 UNION ALL SELECT i + 1 FROM n WHERE i < 5089) \
         INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) \
         SELECT printf('u%06d', i), 'u000777', \
                strftime('%Y-%m-%dT%H:%M:%fZ', '2026-03-01', '+' || (10000 - i) || ' seconds') \
         FROM n",
    )
    .await;
    if !f040 {
        return;
    }
    // Reply hearts: 5,000 on p3's 200 replies (the viewer hearts the first 50), then 295,000
    // spread over every reply.
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 4999) \
         INSERT OR IGNORE INTO post_reply_hearts (reply_id, user_id, created_at) \
         SELECT 'r' || (600 + i % 200), \
                CASE WHEN i < 50 THEN 'u000000' \
                     ELSE printf('u%06d', 10000 + (i * 7 + i / 200) % 9000) END, \
                '2026-05-02T00:00:00.000Z' FROM n",
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 294999) \
             INSERT OR IGNORE INTO post_reply_hearts (reply_id, user_id, created_at) \
             SELECT 'r' || ((i * 7919) % 300000), printf('u%06d', (i * 13 + 7) % {users}), \
                    '2026-05-03T00:00:00.000Z' FROM n"
        ),
    )
    .await;
    // Post mutes: the viewer's 250 (its own `p20000` and `p1500`–`p1748`), then 99,750 others.
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 1500 UNION ALL SELECT i + 1 FROM n WHERE i < 1748) \
         INSERT INTO post_mutes (user_id, post_id, created_at) \
         SELECT 'u000000', 'p' || i, \
                strftime('%Y-%m-%dT%H:%M:%fZ', '2026-06-01', '+' || i || ' seconds') FROM n \
         UNION ALL SELECT 'u000000', 'p20000', '2026-06-02T00:00:00.000Z'",
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 99749) \
             INSERT OR IGNORE INTO post_mutes (user_id, post_id, created_at) \
             SELECT printf('u%06d', 1 + i % ({users} - 1)), 'p' || ((i * 37 + 11) % 300000), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-06-01', '+' || i || ' seconds') FROM n"
        ),
    )
    .await;
    // The viewer's 250 game and thread mutes: 200 published games from g100 on, 50 threads.
    exec_db(
        db,
        "INSERT INTO notification_mutes (user_id, game_id, thread_id, created_at) \
         SELECT 'u000000', id, NULL, '2026-06-03T00:00:00.000Z' FROM games \
         WHERE published = 1 AND rowid > 100 ORDER BY rowid LIMIT 200",
    )
    .await;
    exec_db(
        db,
        "INSERT INTO notification_mutes (user_id, game_id, thread_id, created_at) \
         SELECT 'u000000', c.game_id, c.id, '2026-06-04T00:00:00.000Z' FROM comments c \
         JOIN games g ON g.id = c.game_id \
         WHERE c.parent_id IS NULL AND g.published = 1 ORDER BY c.rowid LIMIT 50",
    )
    .await;
    // 50 `postReplyHeart` notifications for the viewer (replies r600–r649 of p3).
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 49) \
         INSERT INTO notifications (recipient_id, kind, group_key, post_id, created_at, updated_at) \
         SELECT 'u000000', 'postReplyHeart', 'reply:r' || (600 + i), 'p3', \
                '2026-07-01T00:00:00.000Z', \
                strftime('%Y-%m-%dT%H:%M:%fZ', '2026-07-01', '+' || i || ' seconds') FROM n",
    )
    .await;
    exec_db(
        db,
        "INSERT INTO notification_events (notification_id, actor_id, post_reply_id, created_at) \
         SELECT n.id, printf('u%06d', 10000 + k.j), substr(n.group_key, 7), n.updated_at \
         FROM notifications n \
         CROSS JOIN (SELECT 0 AS j UNION ALL SELECT 1 UNION ALL SELECT 2) k \
         WHERE n.recipient_id = 'u000000' AND n.kind = 'postReplyHeart'",
    )
    .await;
    // 50 unread notifications of `u000002` about `p1` (the mute's mark-read).
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 49) \
         INSERT INTO notifications (recipient_id, kind, group_key, post_id, created_at, updated_at) \
         SELECT 'u000002', 'postReply', 'test:' || i, 'p1', '2026-07-01T00:00:00.000Z', \
                strftime('%Y-%m-%dT%H:%M:%fZ', '2026-07-01', '+' || i || ' seconds') FROM n",
    )
    .await;
    exec_db(
        db,
        "INSERT INTO notification_events (notification_id, actor_id, created_at) \
         SELECT id, 'u003001', updated_at FROM notifications WHERE recipient_id = 'u000002'",
    )
    .await;
}

/// Cold first run, then the median and the mean of the next [`RUNS`].
#[derive(Clone, Copy, Debug)]
struct Stats {
    cold: Duration,
    median: Duration,
    mean: Duration,
}

const RUNS: usize = 20;

fn stats(cold: Duration, runs: &[Duration]) -> Stats {
    let mut v = runs.to_vec();
    v.sort();
    let n = v.len();
    let median = if n % 2 == 1 {
        v[n / 2]
    } else {
        (v[n / 2 - 1] + v[n / 2]) / 2
    };
    Stats {
        cold,
        median,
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

/// A cold run and [`RUNS`] timed runs of one request (bodies cycle); each must answer `want`.
#[allow(clippy::too_many_arguments)]
async fn measure(
    router: &axum::Router,
    state: &webgame_server::AppState,
    method: Method,
    uri: &str,
    tok: Option<&str>,
    bodies: &[Value],
    want: StatusCode,
) -> (Stats, Value) {
    let body = |k: usize| (!bodies.is_empty()).then(|| &bodies[k % bodies.len()]);
    let (status, v, cold) = send_once(router, state, &method, uri, tok, body(0)).await;
    assert_eq!(status, want, "{uri}: {v}");
    let mut runs = Vec::with_capacity(RUNS);
    let mut last = v;
    for k in 1..=RUNS {
        let (status, v, took) = send_once(router, state, &method, uri, tok, body(k)).await;
        assert_eq!(status, want, "{uri}: {v}");
        runs.push(took);
        last = v;
    }
    (stats(cold, &runs), last)
}

/// Medians of the baseline runs (`F040_BASELINE=1` on the pre-F040 code at a408de2, release,
/// two runs of 20, ABAB with the F040 code), for the "≤ baseline × n" budgets of spec § 6.
/// Machine-specific: re-run the baseline on another machine.
const F040_BEFORE_REPLIES_MS: f64 = 1.69;
const F040_BEFORE_POST_MS: f64 = 0.24;
const F040_BEFORE_REPLY_MUTED_MS: f64 = 1.16;
const F040_BEFORE_COLLECTIONS_ANON_MS: f64 = 1.22;

/// The spec § 6 budget of a cost row (`None`: report only). A "≤ baseline × n" budget is
/// skipped while its baseline constant is unset (0).
fn budget_of(label: &str) -> Option<Duration> {
    let ms = |v: f64| Some(Duration::from_secs_f64(v / 1000.0));
    let before = |v: f64, f: f64| (v > 0.0).then(|| Duration::from_secs_f64(v * f / 1000.0));
    let min = |a: Option<Duration>, b: Option<Duration>| match (a, b) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (a, b) => a.or(b),
    };
    match label {
        "replies p3 perPage 200 (signed in)" => min(ms(15.0), before(F040_BEFORE_REPLIES_MS, 1.2)),
        "post p3 (signed in)" => before(F040_BEFORE_POST_MS, 1.1),
        "heart reply (new heart)" => ms(10.0),
        "reply on a post muted by its author" => before(F040_BEFORE_REPLY_MUTED_MS, 1.1),
        "mute post (50 unread)" => ms(10.0),
        "mutes list (500 rows)" => ms(30.0),
        "notifications limit 50 (postReplyHeart)" => ms(10.0),
        "collections p1 (1,000 blocks)" | "collections last page (1,000 blocks)" => ms(5.0),
        "collections p1 (anonymous)" => before(F040_BEFORE_COLLECTIONS_ANON_MS, 1.1),
        "search/collections pixel p2 (1,000 blocks)" => ms(45.0),
        "search/collections zqxj (signed in)" => ms(3.0),
        "search dragon castle (signed in)" => ms(60.0),
        "followers perPage 24 (signed in)" => ms(5.0),
        _ => None,
    }
}

/// Spec § 6 at the f049_cost scale (release build). With `F040_BASELINE` set it prints only
/// (run it first on the pre-F040 code; the F040 rows are skipped there). Run:
/// `cargo test --release --test f040 -- --ignored --nocapture f040_cost`.
#[tokio::test]
#[ignore]
async fn f040_cost() {
    let baseline = std::env::var_os("F040_BASELINE").is_some();
    let t = setup().await;
    let db = &t.state.db;
    let f040 = count_db(
        db,
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'post_mutes'",
    )
    .await
        == 1;
    let start = Instant::now();
    populate_f049_scale(db).await;
    populate_f040(db, f040).await;
    analyze_full(db).await;
    println!(
        "populate + ANALYZE: {:?} (F040 tables: {f040})",
        start.elapsed()
    );
    println!(
        "users {}, posts {}, replies {}, collections {}, blocks {} (viewer {}), follows {}",
        count_db(db, "SELECT COUNT(*) FROM users").await,
        count_db(db, "SELECT COUNT(*) FROM posts").await,
        count_db(db, "SELECT COUNT(*) FROM post_replies").await,
        count_db(db, "SELECT COUNT(*) FROM collections").await,
        count_db(db, "SELECT COUNT(*) FROM user_blocks").await,
        count_db(
            db,
            "SELECT COUNT(*) FROM user_blocks WHERE blocker_id = 'u000000'"
        )
        .await,
        count_db(db, "SELECT COUNT(*) FROM follows").await,
    );
    assert_eq!(
        count_db(
            db,
            "SELECT COUNT(*) FROM user_blocks WHERE blocker_id = 'u000000'"
        )
        .await,
        1000
    );
    // 300 of the viewer's blocked users own public collections.
    assert_eq!(
        count_db(
            db,
            "SELECT COUNT(DISTINCT c.owner_id) FROM collections c JOIN user_blocks b \
             ON b.blocked_id = c.owner_id AND b.blocker_id = 'u000000' \
             WHERE c.visibility = 'public'"
        )
        .await,
        300
    );
    if f040 {
        println!(
            "reply hearts {} (p3: {}), post mutes {} (viewer {}), viewer game/thread mutes {}",
            count_db(db, "SELECT COUNT(*) FROM post_reply_hearts").await,
            count_db(
                db,
                "SELECT COALESCE(SUM(hearts), 0) FROM post_replies WHERE post_id = 'p3'"
            )
            .await,
            count_db(db, "SELECT COUNT(*) FROM post_mutes").await,
            count_db(
                db,
                "SELECT COUNT(*) FROM post_mutes WHERE user_id = 'u000000'"
            )
            .await,
            count_db(
                db,
                "SELECT COUNT(*) FROM notification_mutes WHERE user_id = 'u000000'"
            )
            .await,
        );
    }

    // A server start after the statistics exist, with the production snapshot cadence.
    let mut config = (*t.state.config).clone();
    config.creators_ttl = Duration::from_secs(300);
    let state = webgame_server::AppState::new(config).await.unwrap();
    let router = webgame_server::app(state.clone());
    let secret = state.config.jwt_secret.clone();
    let token = |id: &str| webgame_server::auth::create_token(&secret, id).unwrap();
    let viewer = token("u000000");
    let muter = token("u000002");
    // A replier with no block either way with the viewer.
    let replier_id: String = sqlx::query_scalar(
        "SELECT u.id FROM users u WHERE u.id > 'u003000' AND NOT EXISTS (SELECT 1 FROM user_blocks b \
           WHERE (b.blocker_id = u.id AND b.blocked_id = 'u000000') \
              OR (b.blocker_id = 'u000000' AND b.blocked_id = u.id)) ORDER BY u.id LIMIT 1",
    )
    .fetch_one(db)
    .await
    .unwrap();
    let replier = token(&replier_id);

    let mut rows: Vec<(&str, Stats)> = Vec::new();
    let gets: [(&str, String, Option<&str>, bool); 9] = [
        (
            "replies p3 perPage 200 (signed in)",
            "/api/posts/p3/replies?perPage=200".into(),
            Some(&viewer),
            false,
        ),
        (
            "post p3 (signed in)",
            "/api/posts/p3".into(),
            Some(&viewer),
            false,
        ),
        (
            "mutes list (500 rows)",
            "/api/notifications/mutes".into(),
            Some(&viewer),
            true,
        ),
        (
            "notifications limit 50 (postReplyHeart)",
            "/api/notifications?limit=50".into(),
            Some(&viewer),
            true,
        ),
        (
            "collections p1 (anonymous)",
            "/api/collections?perPage=24".into(),
            None,
            false,
        ),
        (
            "search/collections pixel p2 (1,000 blocks)",
            "/api/search/collections?q=pixel&page=2".into(),
            Some(&viewer),
            false,
        ),
        (
            "search/collections zqxj (signed in)",
            "/api/search/collections?q=zqxj".into(),
            Some(&viewer),
            false,
        ),
        (
            "search dragon castle (signed in)",
            "/api/search?q=dragon%20castle".into(),
            Some(&viewer),
            false,
        ),
        (
            "followers perPage 24 (signed in)",
            "/api/users/user777/followers?perPage=24".into(),
            Some(&viewer),
            false,
        ),
    ];
    for (label, uri, tok, needs_f040) in &gets {
        if *needs_f040 && !f040 {
            continue;
        }
        let (s, v) = measure(&router, &state, Method::GET, uri, *tok, &[], StatusCode::OK).await;
        println!(
            "{label}: total {}, items {}{}",
            v["total"],
            v["items"].as_array().map_or(0, Vec::len),
            if v.get("collections").is_some() {
                format!(", collections count {}", v["collections"])
            } else {
                String::new()
            }
        );
        if f040 {
            match *label {
                "replies p3 perPage 200 (signed in)" => {
                    let items = v["items"].as_array().unwrap();
                    assert_eq!(items.len(), 200);
                    assert_eq!(items.iter().filter(|r| r["myHeart"] == true).count(), 50);
                    let hearts: i64 = items.iter().map(|r| r["hearts"].as_i64().unwrap()).sum();
                    assert!(hearts >= 5000, "{hearts}");
                }
                "post p3 (signed in)" => assert_eq!(v["notificationsMuted"], false),
                "mutes list (500 rows)" => assert_eq!(v["total"], 500),
                "notifications limit 50 (postReplyHeart)" => {
                    let items = v["items"].as_array().unwrap();
                    assert_eq!(items.len(), 50);
                    assert!(items.iter().all(|n| n["kind"] == "postReplyHeart"));
                    assert!(items.iter().all(|n| n["excerpt"] == "reply"));
                }
                "followers perPage 24 (signed in)" => {
                    let items = v["items"].as_array().unwrap();
                    assert_eq!(items.len(), 24);
                    assert!(items.iter().any(|u| u["isFollowing"] == true));
                    assert!(items.iter().any(|u| u["isFollowing"] == false));
                }
                _ => {}
            }
        }
        rows.push((label, s));
    }

    // Explore collections for the viewer with 1,000 blocks: page 1 and the last page.
    let first = get_json(
        &router,
        &state,
        "/api/collections?perPage=24",
        Some(&viewer),
    )
    .await;
    let total = first["total"].as_i64().unwrap();
    let anon_total = get_json(&router, &state, "/api/collections?perPage=24", None).await["total"]
        .as_i64()
        .unwrap();
    println!("explore total: viewer {total}, anonymous {anon_total}");
    if f040 {
        assert!(total < anon_total, "{total} vs {anon_total}");
    }
    let last_page = (total + 23) / 24;
    for (label, uri) in [
        (
            "collections p1 (1,000 blocks)",
            "/api/collections?perPage=24".to_string(),
        ),
        (
            "collections last page (1,000 blocks)",
            format!("/api/collections?perPage=24&page={last_page}"),
        ),
    ] {
        let (s, v) = measure(
            &router,
            &state,
            Method::GET,
            &uri,
            Some(&viewer),
            &[],
            StatusCode::OK,
        )
        .await;
        assert!(!v["items"].as_array().unwrap().is_empty(), "{label}: {v}");
        rows.push((label, s));
    }

    // A reply on a post muted by its author (the viewer's `p20000`).
    let bodies: Vec<Value> = (0..=RUNS)
        .map(|i| json!({ "body": format!("reply {i}") }))
        .collect();
    let (s, _) = measure(
        &router,
        &state,
        Method::POST,
        "/api/posts/p20000/replies",
        Some(&replier),
        &bodies,
        StatusCode::CREATED,
    )
    .await;
    rows.push(("reply on a post muted by its author", s));

    if f040 {
        // A new heart each run (with its notification): RUNS + 1 replies of p1001 whose author
        // has no block with the viewer.
        let targets: Vec<String> = sqlx::query_scalar(
            "SELECT r.id FROM post_replies r WHERE r.post_id = 'p1001' AND r.author_id <> 'u000000' \
             AND NOT EXISTS (SELECT 1 FROM user_blocks b \
               WHERE (b.blocker_id = r.author_id AND b.blocked_id = 'u000000') \
                  OR (b.blocker_id = 'u000000' AND b.blocked_id = r.author_id)) \
             AND NOT EXISTS (SELECT 1 FROM post_reply_hearts h \
               WHERE h.reply_id = r.id AND h.user_id = 'u000000') \
             ORDER BY r.rowid LIMIT ?",
        )
        .bind((RUNS + 1) as i64)
        .fetch_all(db)
        .await
        .unwrap();
        assert_eq!(targets.len(), RUNS + 1);
        let mut runs = Vec::new();
        let mut cold = Duration::ZERO;
        for (k, rid) in targets.iter().enumerate() {
            let (status, v, took) = send_once(
                &router,
                &state,
                &Method::PUT,
                &heart_uri(rid),
                Some(&viewer),
                None,
            )
            .await;
            assert_eq!(status, StatusCode::OK, "{v}");
            assert_eq!(v["hearted"], true);
            if k == 0 {
                cold = took;
            } else {
                runs.push(took);
            }
        }
        let notified = count_db(
            db,
            &format!(
                "SELECT COUNT(*) FROM notifications WHERE kind = 'postReplyHeart' \
                 AND group_key IN (SELECT 'reply:' || value FROM json_each('{}'))",
                serde_json::to_string(&targets).unwrap()
            ),
        )
        .await;
        println!("new reply hearts notified: {notified} of {}", targets.len());
        rows.push(("heart reply (new heart)", stats(cold, &runs)));

        // Muting a post with 50 unread notifications (reset between runs, untimed).
        let mut runs = Vec::new();
        let mut cold = Duration::ZERO;
        for k in 0..=RUNS {
            exec_db(
                db,
                "DELETE FROM post_mutes WHERE user_id = 'u000002' AND post_id = 'p1'",
            )
            .await;
            exec_db(
                db,
                "UPDATE notifications SET read_at = NULL \
                 WHERE recipient_id = 'u000002' AND post_id = 'p1'",
            )
            .await;
            let (status, v, took) = send_once(
                &router,
                &state,
                &Method::PUT,
                &mute_uri("p1"),
                Some(&muter),
                None,
            )
            .await;
            assert_eq!(status, StatusCode::OK, "{v}");
            assert_eq!(v["muted"], true);
            assert_eq!(
                count_db(
                    db,
                    "SELECT COUNT(*) FROM notifications WHERE recipient_id = 'u000002' \
                     AND post_id = 'p1' AND read_at IS NULL"
                )
                .await,
                0
            );
            if k == 0 {
                cold = took;
            } else {
                runs.push(took);
            }
        }
        rows.push(("mute post (50 unread)", stats(cold, &runs)));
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
        assert!(s.median < Duration::from_secs(1), "{label}: {s:?}");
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
    assert!(over.is_empty(), "over budget:\n{}", over.join("\n"));
}

async fn get_json(
    router: &axum::Router,
    state: &webgame_server::AppState,
    uri: &str,
    tok: Option<&str>,
) -> Value {
    let (status, v, _) = send_once(router, state, &Method::GET, uri, tok, None).await;
    assert_eq!(status, StatusCode::OK, "{uri}: {v}");
    v
}
