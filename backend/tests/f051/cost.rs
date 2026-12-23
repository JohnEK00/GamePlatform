//! `f051_cost` (spec § 6) and the plan-test data it shares with `f051_query_plans_with_statistics`.
//!
//! Uses only `tests/common` and the router, except [`share_sql`] at the end (the one F051 item):
//! the baseline copy of this file replaces it with the statement's text, so it runs on the
//! pre-F051 code (`F051_BASELINE=1` prints without asserting and skips the F051-only rows).

use std::io::Cursor;
use std::time::{Duration, Instant};

use axum::http::{Method, StatusCode};
use image::{DynamicImage, ImageFormat, Rgb, RgbImage};
use serde_json::{Value, json};

use crate::common::{Part, analyze_full, multipart_body, setup, stats_conn};

pub async fn exec_db(db: &sqlx::SqlitePool, sql: &str) {
    sqlx::query(sql).execute(db).await.unwrap();
}

pub async fn count_db(db: &sqlx::SqlitePool, sql: &str) -> i64 {
    sqlx::query_scalar::<_, i64>(sql)
        .fetch_one(db)
        .await
        .unwrap()
}

pub const USERS: i64 = 3000;
pub const GAMES: i64 = 30000;
pub const SCREENSHOTS: i64 = 200000;

/// The plan-test data (spec § 6), also the cost scale: 3,000 users, 30,000 games (every 10th
/// unpublished; ratings spread over 0–59 ratings of 1–5 stars, 2 tags each), 200,000
/// screenshots (`s0`–`s199999`, authors and games spread) and, when the F047 table exists, 4
/// picks (`g1`–`g4`, picked by `u000000`). No `ANALYZE`.
pub async fn populate_f051(db: &sqlx::SqlitePool, picks: bool) {
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO users (id, username, username_lower, email, email_lower, password_hash, \
               display_name, bio, created_at) \
             SELECT printf('u%06d', i), printf('user%d', i), printf('user%d', i), \
                    printf('e%d', i), printf('e%d', i), 'h', printf('Player %d', i), '', \
                    '2026-01-01T00:00:00.000Z' FROM n",
            USERS - 1
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO games (id, owner_id, title, description, entry, width, height, \
               created_at, updated_at, first_published_at, published, actions_json, controls_hint, \
               rating_count, rating_sum) \
             SELECT 'g' || i, printf('u%06d', i % {USERS}), 'Game ' || i, '', 'main.js', 800, 600, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), \
                    CASE WHEN i % 10 = 0 THEN 0 ELSE 1 END, '[]', '', \
                    (i * 7) % 60, ((i * 7) % 60) * (1 + (i * 13) % 5) \
             FROM n",
            GAMES - 1
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}), \
               k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 1) \
             INSERT OR IGNORE INTO game_tags (game_id, tag, position) \
             SELECT 'g' || i, 't' || ((i * 7 + j * 131) % 199), j FROM n CROSS JOIN k",
            GAMES - 1
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO screenshots (id, game_id, author_id, caption, ext, width, height, bytes, \
               game_version, created_at) \
             SELECT 's' || i, 'g' || ((i * 7) % {GAMES}), printf('u%06d', (i * 11) % {USERS}), \
                    'shot ' || i, CASE WHEN i % 2 = 0 THEN 'png' ELSE 'jpg' END, 1280, 720, \
                    100000, 1, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-03-01', '+' || i || ' seconds') \
             FROM n",
            SCREENSHOTS - 1
        ),
    )
    .await;
    if picks {
        set_picks(db, &["g1", "g2", "g3", "g4"]).await;
    }
}

/// Replace the saved picks with `ids` in order (the games' own `published` decides visibility).
pub async fn set_picks(db: &sqlx::SqlitePool, ids: &[&str]) {
    exec_db(db, "DELETE FROM home_picks").await;
    for (position, id) in ids.iter().enumerate() {
        sqlx::query(
            "INSERT INTO home_picks (game_id, position, picked_by, picked_at) \
             VALUES (?1, ?2, 'u000000', '2026-12-01T00:00:00.000Z')",
        )
        .bind(*id)
        .bind(position as i64)
        .execute(db)
        .await
        .unwrap();
    }
}

fn encode(img: RgbImage, format: ImageFormat) -> Vec<u8> {
    let mut out = Vec::new();
    DynamicImage::ImageRgb8(img)
        .write_to(&mut Cursor::new(&mut out), format)
        .unwrap();
    out
}

/// A `w`×`h` test picture (gradients with some texture, so it doesn't compress to nothing).
pub fn picture(w: u32, h: u32, format: ImageFormat) -> Vec<u8> {
    encode(
        RgbImage::from_fn(w, h, |x, y| {
            Rgb([
                (x % 256) as u8,
                (y % 256) as u8,
                ((x / 7) ^ (y / 5)).wrapping_mul(31) as u8,
            ])
        }),
        format,
    )
}

/// Cold first run, then the median and the mean of the next [`RUNS`].
#[derive(Clone, Copy, Debug)]
pub struct Stats {
    pub cold: Duration,
    pub median: Duration,
    pub mean: Duration,
}

pub const RUNS: usize = 20;

pub fn stats(cold: Duration, runs: &[Duration]) -> Stats {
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

pub fn ms(d: Duration) -> String {
    format!("{:.2}", d.as_secs_f64() * 1000.0)
}

/// A request body: content type and bytes.
type Body = Option<(String, Vec<u8>)>;

fn json_body(v: &Value) -> Body {
    Some(("application/json".into(), serde_json::to_vec(v).unwrap()))
}

/// One request through the router; the time includes reading the body.
async fn send_once(
    router: &axum::Router,
    state: &webgame_server::AppState,
    method: &Method,
    uri: &str,
    tok: Option<&str>,
    body: &Body,
) -> (StatusCode, Value, Duration) {
    use http_body_util::BodyExt;
    use tower::ServiceExt;
    let mut req = axum::http::Request::builder()
        .method(method.clone())
        .uri(uri)
        .header("host", "localhost:8080");
    if let Some(tok) = tok {
        req = req.header("authorization", format!("Bearer {tok}"));
    }
    let payload = match body {
        Some((ct, bytes)) => {
            req = req.header("content-type", ct.as_str());
            axum::body::Body::from(bytes.clone())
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
    bodies: &[Body],
    want: StatusCode,
) -> (Stats, Value) {
    let none: Body = None;
    let body = |k: usize| {
        if bodies.is_empty() {
            &none
        } else {
            &bodies[k % bodies.len()]
        }
    };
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

/// The spec § 6 budgets (median, absolute; no ratio of the baseline).
fn budget_of(label: &str) -> Option<Duration> {
    let ms = |v: f64| Some(Duration::from_secs_f64(v / 1000.0));
    match label {
        "SCREENSHOT_SHARE_SQL alone (200,000 screenshots)" => ms(1.0),
        "share unknown id (404)" => ms(3.0),
        "share 1280x720 PNG" => ms(150.0),
        "share 1920x1080 JPEG" => ms(150.0),
        "share 4096x2304 JPEG (scaled to 2,048)" => ms(500.0),
        "home featured (4 visible picks)" => ms(5.0),
        "home featured (no picks; all fill)" => ms(5.0),
        "home featured (2 picks, 1 hidden; fill)" => ms(5.0),
        "admin home picks GET" => ms(5.0),
        "admin home picks PUT (4 ids, alternating)" => ms(10.0),
        _ => None,
    }
}

/// The stored screenshots the share rows read: `(id, ext, width, height, format)`.
const SHARE_SHOTS: [(&str, &str, u32, u32, ImageFormat); 3] = [
    ("cost_png", "png", 1280, 720, ImageFormat::Png),
    ("cost_jpg", "jpg", 1920, 1080, ImageFormat::Jpeg),
    ("cost_big", "jpg", 4096, 2304, ImageFormat::Jpeg),
];

/// The sharing author and the published game of [`SHARE_SHOTS`].
const SHARER: &str = "u000001";
const SHARE_GAME: &str = "g1";
/// The admin of the admin rows.
const ADMIN: &str = "u000000";

/// Spec § 6 at the plan-test scale (release build). With `F051_BASELINE` set it prints only (run
/// it first on the pre-F051 code; the F051 rows are skipped there). Run:
/// `cargo test --release --test f051 -- --ignored --nocapture f051_cost`.
#[tokio::test]
#[ignore]
async fn f051_cost() {
    let baseline = std::env::var_os("F051_BASELINE").is_some();
    let t = setup().await;
    let db = &t.state.db;
    let f051 = count_db(
        db,
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'home_picks'",
    )
    .await
        == 1;
    let start = Instant::now();
    populate_f051(db, f051).await;
    // The share rows' screenshots and their files (generated once).
    let dir = t.state.storage.screenshots_dir();
    std::fs::create_dir_all(&dir).unwrap();
    let mut upload_png = Vec::new();
    for (id, ext, w, h, format) in SHARE_SHOTS {
        let bytes = picture(w, h, format);
        std::fs::write(dir.join(format!("{id}.{ext}")), &bytes).unwrap();
        sqlx::query(
            "INSERT INTO screenshots (id, game_id, author_id, caption, ext, width, height, bytes, \
               game_version, created_at) \
             VALUES (?1, ?2, ?3, 'Cost shot', ?4, ?5, ?6, ?7, 1, '2026-12-01T00:00:00.000Z')",
        )
        .bind(id)
        .bind(SHARE_GAME)
        .bind(SHARER)
        .bind(ext)
        .bind(w)
        .bind(h)
        .bind(bytes.len() as i64)
        .execute(db)
        .await
        .unwrap();
        if id == "cost_png" {
            upload_png = bytes;
        }
    }
    analyze_full(db).await;
    println!(
        "populate + ANALYZE: {:?} (F047 table: {f051})",
        start.elapsed()
    );
    println!(
        "users {}, games {} (published {}), screenshots {}",
        count_db(db, "SELECT COUNT(*) FROM users").await,
        count_db(db, "SELECT COUNT(*) FROM games").await,
        count_db(db, "SELECT COUNT(*) FROM games WHERE published = 1").await,
        count_db(db, "SELECT COUNT(*) FROM screenshots").await,
    );
    assert_eq!(
        count_db(db, "SELECT COUNT(*) FROM screenshots").await,
        SCREENSHOTS + 3
    );

    // A server start after the statistics exist.
    // Roles follow `ADMIN_USERNAMES` at startup, so the admin is named here (`u000000` is
    // `user0`).
    let mut config = (*t.state.config).clone();
    config.admin_usernames = vec!["user0".into()];
    let state = webgame_server::AppState::new(config).await.unwrap();
    let router = webgame_server::app(state.clone());
    let secret = state.config.jwt_secret.clone();
    let token = |id: &str| webgame_server::auth::create_token(&secret, id).unwrap();
    let sharer = token(SHARER);
    let admin = token(ADMIN);

    let mut rows: Vec<(&str, Stats)> = Vec::new();

    // The statement alone, on a connection opened after ANALYZE, real binds.
    {
        let mut conn = stats_conn(&t).await;
        let mut runs = Vec::new();
        let mut cold = Duration::ZERO;
        for k in 0..=RUNS {
            let id = format!("s{}", (k * 9973) % SCREENSHOTS as usize);
            let author = format!("u{:06}", ((k * 9973) % SCREENSHOTS as usize * 11) % 3000);
            let start = Instant::now();
            let row = sqlx::query(share_sql())
                .bind(&id)
                .bind(&author)
                .fetch_optional(&mut conn)
                .await
                .unwrap();
            let took = start.elapsed();
            // Found when the game is published (every 10th isn't, and its owner isn't the author).
            let _ = row;
            if k == 0 {
                cold = took;
            } else {
                runs.push(took);
            }
        }
        rows.push((
            "SCREENSHOT_SHARE_SQL alone (200,000 screenshots)",
            stats(cold, &runs),
        ));
    }

    if f051 {
        let uri = "/api/post-images/from-screenshot";
        let (s, v) = measure(
            &router,
            &state,
            Method::POST,
            uri,
            Some(&sharer),
            &[json_body(&json!({ "screenshotId": "nosuchshot" }))],
            StatusCode::NOT_FOUND,
        )
        .await;
        assert_eq!(v["error"]["message"], "Screenshot not found");
        rows.push(("share unknown id (404)", s));
        for (label, id, want_w) in [
            ("share 1280x720 PNG", "cost_png", 1280),
            ("share 1920x1080 JPEG", "cost_jpg", 1920),
            ("share 4096x2304 JPEG (scaled to 2,048)", "cost_big", 2048),
        ] {
            let (s, v) = measure(
                &router,
                &state,
                Method::POST,
                uri,
                Some(&sharer),
                &[json_body(&json!({ "screenshotId": id }))],
                StatusCode::CREATED,
            )
            .await;
            assert_eq!(v["width"], want_w, "{label}: {v}");
            assert_eq!(v["gameId"], SHARE_GAME, "{label}: {v}");
            assert_eq!(v["alt"], "Cost shot", "{label}: {v}");
            rows.push((label, s));
        }
    }

    // The F038 upload of the same 1280x720 PNG (reference).
    let (ct, body) = multipart_body(&[Part::File("image", "shot.png", "image/png", &upload_png)]);
    let (s, v) = measure(
        &router,
        &state,
        Method::POST,
        "/api/post-images",
        Some(&sharer),
        &[Some((ct, body))],
        StatusCode::CREATED,
    )
    .await;
    assert_eq!(v["width"], 1280, "{v}");
    rows.push(("POST /api/post-images 1280x720 PNG (reference)", s));
    // At most 8 pending per user (review 16 M1), whatever the runs above did.
    let pending: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM post_images WHERE uploader_id = ? AND post_id IS NULL",
    )
    .bind(SHARER)
    .fetch_one(db)
    .await
    .unwrap();
    assert!(pending <= 8, "{pending}");

    // Today's Featured source (reference).
    let (s, top) = measure(
        &router,
        &state,
        Method::GET,
        "/api/games?sort=top&perPage=4",
        None,
        &[],
        StatusCode::OK,
    )
    .await;
    let top_ids: Vec<Value> = top["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|g| g["id"].clone())
        .collect();
    assert_eq!(top_ids.len(), 4);
    rows.push(("GET /api/games?sort=top&perPage=4 (reference)", s));

    if f051 {
        let featured = "/api/home/featured";
        // g1-g4 are published (only every 10th game isn't).
        let (s, v) = measure(
            &router,
            &state,
            Method::GET,
            featured,
            None,
            &[],
            StatusCode::OK,
        )
        .await;
        let items = v["items"].as_array().unwrap();
        assert_eq!(items.len(), 4);
        assert!(items.iter().all(|i| i["source"] == "pick"), "{v}");
        assert_eq!(items[0]["game"]["id"], "g1");
        rows.push(("home featured (4 visible picks)", s));

        set_picks(db, &[]).await;
        let (s, v) = measure(
            &router,
            &state,
            Method::GET,
            featured,
            None,
            &[],
            StatusCode::OK,
        )
        .await;
        let ids: Vec<Value> = v["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["game"]["id"].clone())
            .collect();
        assert_eq!(ids, top_ids, "{v}");
        rows.push(("home featured (no picks; all fill)", s));

        // g10 is unpublished (hidden), g5 visible.
        set_picks(db, &["g10", "g5"]).await;
        let (s, v) = measure(
            &router,
            &state,
            Method::GET,
            featured,
            None,
            &[],
            StatusCode::OK,
        )
        .await;
        let items = v["items"].as_array().unwrap();
        assert_eq!(items.len(), 4);
        assert_eq!(items[0]["game"]["id"], "g5");
        assert_eq!(items[0]["source"], "pick");
        assert!(items[1..].iter().all(|i| i["source"] == "topRated"), "{v}");
        rows.push(("home featured (2 picks, 1 hidden; fill)", s));

        set_picks(db, &["g1", "g2", "g3", "g4"]).await;
        let (s, v) = measure(
            &router,
            &state,
            Method::GET,
            "/api/admin/home-picks",
            Some(&admin),
            &[],
            StatusCode::OK,
        )
        .await;
        assert_eq!(v["items"].as_array().unwrap().len(), 4);
        rows.push(("admin home picks GET", s));

        let orders = [
            json_body(&json!({ "gameIds": ["g1", "g2", "g3", "g4"] })),
            json_body(&json!({ "gameIds": ["g4", "g3", "g2", "g1"] })),
        ];
        let (s, v) = measure(
            &router,
            &state,
            Method::PUT,
            "/api/admin/home-picks",
            Some(&admin),
            &orders,
            StatusCode::OK,
        )
        .await;
        assert_eq!(v["items"].as_array().unwrap().len(), 4);
        rows.push(("admin home picks PUT (4 ids, alternating)", s));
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
        if let Some(b) = budget_of(label) {
            if s.median > b {
                over.push(format!(
                    "{label}: median {} ms > {} ms",
                    ms(s.median),
                    ms(b)
                ));
            } else if s.median * 2 > b {
                println!(
                    "note: {label} median {} ms is above half its budget",
                    ms(s.median)
                );
            }
        }
    }
    assert!(over.is_empty(), "over budget:\n{}", over.join("\n"));
}

// --- F051 items (the baseline copy stubs this one) -----------------------------------------

/// `post_images::SCREENSHOT_SHARE_SQL`.
pub fn share_sql() -> &'static str {
    webgame_server::routes::post_images::SCREENSHOT_SHARE_SQL
}
