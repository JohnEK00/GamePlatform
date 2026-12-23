//! `f062_cost` (spec § 6, `docs/features/F058-post-with-a-tag-and-opaque-notification-ids.md`):
//! 1,000,000 notifications (5,000 recipients × 200 visible rows, 1,300,000 events, mixed
//! kinds) and a heavy recipient whose 200 rows include 20 at one shared stamp.
//!
//! Uses only `tests/common`, the router and functions that exist before F062 (`notify`,
//! `queue_game_published`, `drain_fan_outs`, `prune`), so the same file runs as the baseline on
//! the pre-F062 code: there, a two-line `tests/f062.rs` (`mod common;` and this module) next to
//! it, and `F062_BASELINE=1` prints without asserting. Rows that need F062 (mark-read by public
//! ids, the migration replay) are skipped where `notifications.public_id` doesn't exist.
//!
//! Method (F049): 5 warm-ups, then the median of 50 runs; state that a run changes is reset
//! untimed before the next one, and so is the rate limiter (its clock is advanced past every
//! window; the test config also has rate limiting off).

use std::time::{Duration, Instant};

use axum::http::{Method, StatusCode};
use chrono::Utc;
use serde_json::{Value, json};
use webgame_server::notifications::{self as notif, Dedupe, Kind, NewNotification};

use crate::common::{TestApp, analyze_full, setup};

const WARMUPS: usize = 5;
const RUNS: usize = 50;
const RECIPIENTS: i64 = 5000;
const PER_RECIPIENT: i64 = 200;
/// `u000000`: the heavy recipient (its rows at list positions 170–189 share one stamp).
const HEAVY: &str = "u000000";
/// Actors `u005000`–`u005999`, fan-out followers `u006000`–`u006499`, the publisher, and the
/// recipient of the timed `notify` calls (outside the 5,000, so prune never touches them).
const PUBLISHER: &str = "u006500";
const NOTIFY_RECIPIENT: &str = "u006501";
const NOTIFY_ACTOR: &str = "u006502";
const USERS: i64 = 6503;

async fn exec(db: &sqlx::SqlitePool, sql: &str) {
    let start = Instant::now();
    sqlx::query(sql).execute(db).await.unwrap();
    let took = start.elapsed();
    if took > Duration::from_secs(2) {
        let head: String = sql.chars().take(90).collect();
        eprintln!("slow statement ({took:?}): {head}");
    }
}

async fn count(db: &sqlx::SqlitePool, sql: &str) -> i64 {
    sqlx::query_scalar::<_, i64>(sql)
        .fetch_one(db)
        .await
        .unwrap()
}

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

fn ms(d: Duration) -> String {
    format!("{:.2}", d.as_secs_f64() * 1000.0)
}

/// One request through the router; the time includes reading the body.
async fn send(
    t: &TestApp,
    method: Method,
    uri: &str,
    tok: &str,
    body: Option<&Value>,
) -> (StatusCode, Value, Duration) {
    use http_body_util::BodyExt;
    use tower::ServiceExt;
    let mut req = axum::http::Request::builder()
        .method(method)
        .uri(uri)
        .header("authorization", format!("Bearer {tok}"));
    let payload = match body {
        Some(b) => {
            req = req.header("content-type", "application/json");
            axum::body::Body::from(serde_json::to_vec(b).unwrap())
        }
        None => axum::body::Body::empty(),
    };
    let start = Instant::now();
    let res = t
        .router
        .clone()
        .oneshot(req.body(payload).unwrap())
        .await
        .unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let took = start.elapsed();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        took,
    )
}

/// Reset the rate limiter between runs (every bucket refills).
fn reset_limiter(t: &TestApp) {
    t.clock.advance(Duration::from_secs(3600));
}

/// [`WARMUPS`] + [`RUNS`] of one request; `reset` runs untimed before each. Returns the median
/// and the last response.
async fn measure_get(t: &TestApp, uri: &str, tok: &str) -> (Duration, Value) {
    let mut runs = Vec::with_capacity(RUNS);
    let mut last = Value::Null;
    for k in 0..WARMUPS + RUNS {
        reset_limiter(t);
        let (status, v, took) = send(t, Method::GET, uri, tok, None).await;
        assert_eq!(status, StatusCode::OK, "{uri}: {v}");
        if k >= WARMUPS {
            runs.push(took);
        }
        last = v;
    }
    (median(&runs), last)
}

/// The spec § 6 budget of a row (absolute medians).
fn budget_of(label: &str) -> Duration {
    let ms = |v: u64| Duration::from_millis(v);
    match label {
        "GET limit=20 (heavy)" => ms(10),
        "GET limit=50 (heavy)" => ms(15),
        "GET limit=20 cursor at row 180 (heavy)" => ms(10),
        "GET unread=true limit=20 (heavy)" => ms(10),
        "GET unread-count (heavy)" => ms(5),
        "POST read 100 public ids" => ms(8),
        "POST read 100 legacy ids" => ms(8),
        "POST read all (100 unread)" => ms(15),
        "try_notify insert (new group)" => ms(3),
        "fan_out_chunk 500 followers" => ms(250),
        "prune (50 recipients 5 over the cap)" => ms(1000),
        "migration replay (1,000,000 rows, one run)" => ms(20_000),
        other => panic!("no budget for {other}"),
    }
}

/// Rows that are requests (the 1 s guard applies).
fn is_request(label: &str) -> bool {
    !label.starts_with("prune") && !label.starts_with("migration")
}

/// The § 6 scale. With `f062`, inserts set `public_id` themselves (as the production writers
/// do), so the backstop trigger doesn't fire for 1,000,000 rows.
async fn populate(db: &sqlx::SqlitePool, f062: bool) {
    // Every stamp is recent, so the read (30 days) and age (90 days) prune rules find nothing.
    let base = notif::stamp(Utc::now() - chrono::Duration::days(20));
    exec(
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
    // 100 published games and 1,000 posts by the actors.
    exec(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 99) \
         INSERT INTO games (id, owner_id, title, description, entry, width, height, created_at, \
           updated_at, first_published_at, published, actions_json, controls_hint) \
         SELECT 'g' || i, printf('u%06d', 5000 + i), 'Game ' || i, '', 'main.js', 800, 600, \
                '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', \
                '2026-01-01T00:00:00.000Z', 1, '[]', '' FROM n",
    )
    .await;
    exec(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 999) \
         INSERT INTO posts (id, author_id, body, created_at) \
         SELECT 'p' || i, printf('u%06d', 5000 + i % 1000), 'hello ' || i, \
                '2026-01-01T00:00:00.000Z' FROM n",
    )
    .await;
    // 1,000,000 notifications: recipient r = i % 5000, row k = i / 5000 (0 = oldest). Kinds
    // cycle over follow, comment, heart, postReply, postHeart, gamePublished and post mentions;
    // group keys are unique per row; odd rows are read. The heavy recipient's rows k = 10..29
    // (list positions 170–189) share the stamp of k = 29.
    let (pid_col, pid_val) = if f062 {
        (", public_id", ", lower(hex(randomblob(12)))")
    } else {
        ("", "")
    };
    exec(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {total}), \
               s(i, r, k, kind, at) AS ( \
                 SELECT i, i % {RECIPIENTS}, i / {RECIPIENTS}, (i / 3) % 7, \
                   strftime('%Y-%m-%dT%H:%M:%fZ', '{base}', \
                     '+' || ((CASE WHEN i % {RECIPIENTS} = 0 AND i / {RECIPIENTS} BETWEEN 10 AND 29 \
                                   THEN 29 ELSE i / {RECIPIENTS} END) * 60 \
                             + (i % {RECIPIENTS}) % 60) || ' seconds') FROM n) \
             INSERT INTO notifications (recipient_id, kind, group_key, game_id, post_id, \
               created_at, updated_at, read_at{pid_col}) \
             SELECT printf('u%06d', r), \
                    CASE kind WHEN 0 THEN 'follow' WHEN 1 THEN 'comment' WHEN 2 THEN 'heart' \
                      WHEN 3 THEN 'postReply' WHEN 4 THEN 'postHeart' WHEN 5 THEN 'gamePublished' \
                      ELSE 'mention' END, \
                    CASE kind WHEN 6 THEN 'mention:post:p' || (i % 1000) || ':' || i \
                      ELSE 'k' || kind || ':' || i END, \
                    CASE WHEN kind IN (1, 2, 5) THEN 'g' || (i % 100) END, \
                    CASE WHEN kind IN (3, 4, 6) THEN 'p' || (i % 1000) END, \
                    at, at, \
                    CASE WHEN k % 2 = 1 THEN strftime('%Y-%m-%dT%H:%M:%fZ', at, '+1 minute') END \
                    {pid_val} \
             FROM s",
            total = RECIPIENTS * PER_RECIPIENT - 1,
        ),
    )
    .await;
    // 1,300,000 events: one per notification, a second actor on 30%.
    exec(
        db,
        "INSERT INTO notification_events (notification_id, actor_id, created_at) \
         SELECT id, printf('u%06d', 5000 + id % 1000), updated_at FROM notifications",
    )
    .await;
    exec(
        db,
        "INSERT INTO notification_events (notification_id, actor_id, created_at) \
         SELECT id, printf('u%06d', 5000 + (id + 500) % 1000), updated_at FROM notifications \
         WHERE id % 10 < 3",
    )
    .await;
    // 500 followers of the publisher (fan-out), long before any publish.
    exec(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 6000 UNION ALL SELECT i + 1 FROM n WHERE i < 6499) \
             INSERT INTO follows (follower_id, followee_id, created_at) \
             SELECT printf('u%06d', i), '{PUBLISHER}', '2026-01-01T00:00:00.000Z' FROM n"
        ),
    )
    .await;
}

/// The heavy recipient's 100 unread rows unread again (after a mark-read run).
const RESET_HEAVY_UNREAD: &str = "UPDATE notifications SET read_at = NULL \
     WHERE recipient_id = 'u000000' AND read_at IS NOT NULL \
     AND id IN (SELECT value FROM json_each(?1))";

/// Spec § 6 at 1,000,000 notifications (release build). With `F062_BASELINE` set it prints
/// only (run it first on the pre-F062 code). Run:
/// `cargo test --release --test f062 -- --ignored --nocapture f062_cost`.
#[tokio::test]
#[ignore]
async fn f062_cost() {
    let baseline = std::env::var_os("F062_BASELINE").is_some();
    let t = setup().await;
    let db = &t.state.db;
    let f062 = count(
        db,
        "SELECT COUNT(*) FROM pragma_table_info('notifications') WHERE name = 'public_id'",
    )
    .await
        == 1;
    let start = Instant::now();
    populate(db, f062).await;
    analyze_full(db).await;
    println!(
        "populate + ANALYZE: {:?} (F062 column: {f062})",
        start.elapsed()
    );
    let total = count(db, "SELECT COUNT(*) FROM notifications").await;
    let events = count(db, "SELECT COUNT(*) FROM notification_events").await;
    println!("notifications {total}, events {events}");
    assert_eq!(total, RECIPIENTS * PER_RECIPIENT);
    assert_eq!(events, 1_300_000);
    if f062 {
        assert_eq!(
            count(
                db,
                "SELECT COUNT(*) FROM notifications WHERE public_id IS NULL"
            )
            .await,
            0
        );
    }
    let ties = count(
        db,
        "SELECT MAX(c) FROM (SELECT COUNT(*) AS c FROM notifications \
         WHERE recipient_id = 'u000000' GROUP BY updated_at)",
    )
    .await;
    assert_eq!(ties, 20);

    let secret = t.state.config.jwt_secret.clone();
    let heavy = webgame_server::auth::create_token(&secret, HEAVY).unwrap();
    let mut rows: Vec<(&str, Duration)> = Vec::new();

    // Reads.
    for (label, uri) in [
        ("GET limit=20 (heavy)", "/api/notifications?limit=20"),
        ("GET limit=50 (heavy)", "/api/notifications?limit=50"),
        (
            "GET unread=true limit=20 (heavy)",
            "/api/notifications?unread=true&limit=20",
        ),
        (
            "GET unread-count (heavy)",
            "/api/notifications/unread-count",
        ),
    ] {
        let (m, v) = measure_get(&t, uri, &heavy).await;
        if let Some(items) = v["items"].as_array() {
            assert!(!items.is_empty(), "{label}");
        } else {
            assert_eq!(v["unread"], 100, "{label}: {v}");
        }
        rows.push((label, m));
    }
    // The cursor after row 180 (nine pages of 20), inside the 20-row tie.
    let mut cursor = String::new();
    let mut listed: Vec<Value> = Vec::new();
    for _ in 0..9 {
        reset_limiter(&t);
        let uri = if cursor.is_empty() {
            "/api/notifications?limit=20".to_string()
        } else {
            format!("/api/notifications?limit=20&cursor={cursor}")
        };
        let (status, v, _) = send(&t, Method::GET, &uri, &heavy, None).await;
        assert_eq!(status, StatusCode::OK, "{v}");
        listed.extend(v["items"].as_array().unwrap().iter().cloned());
        cursor = v["nextCursor"].as_str().unwrap().to_string();
    }
    assert_eq!(listed.len(), 180);
    let (m, v) = measure_get(
        &t,
        &format!("/api/notifications?limit=20&cursor={cursor}"),
        &heavy,
    )
    .await;
    assert_eq!(v["items"].as_array().unwrap().len(), 20);
    assert!(v["nextCursor"].is_null(), "{}", v["nextCursor"]);
    rows.push(("GET limit=20 cursor at row 180 (heavy)", m));

    // Mark read: the heavy recipient's 100 unread rows, made unread again (untimed) each run.
    let unread_rows: Vec<(i64, String)> = sqlx::query_as(
        "SELECT id, updated_at FROM notifications WHERE recipient_id = 'u000000' \
         AND read_at IS NULL ORDER BY id",
    )
    .fetch_all(db)
    .await
    .unwrap();
    assert_eq!(unread_rows.len(), 100);
    let rowids: Vec<i64> = unread_rows.iter().map(|(id, _)| *id).collect();
    let rowids_json = serde_json::to_string(&rowids).unwrap();
    let up_to = notif::stamp(Utc::now());
    let mut public_ids: Vec<String> = Vec::new();
    if f062 {
        public_ids = sqlx::query_scalar(
            "SELECT public_id FROM notifications WHERE id IN (SELECT value FROM json_each(?1))",
        )
        .bind(&rowids_json)
        .fetch_all(db)
        .await
        .unwrap();
        assert_eq!(public_ids.len(), 100);
    }
    let legacy_ids: Vec<String> = rowids.iter().map(i64::to_string).collect();
    let mut bodies: Vec<(&str, Value)> = Vec::new();
    if f062 {
        bodies.push((
            "POST read 100 public ids",
            json!({ "ids": public_ids, "upTo": up_to }),
        ));
    }
    bodies.push((
        "POST read 100 legacy ids",
        json!({ "ids": legacy_ids, "upTo": up_to }),
    ));
    bodies.push(("POST read all (100 unread)", json!({ "upTo": up_to })));
    for (label, body) in &bodies {
        let mut runs = Vec::with_capacity(RUNS);
        for k in 0..WARMUPS + RUNS {
            sqlx::query(RESET_HEAVY_UNREAD)
                .bind(&rowids_json)
                .execute(db)
                .await
                .unwrap();
            reset_limiter(&t);
            let (status, v, took) = send(
                &t,
                Method::POST,
                "/api/notifications/read",
                &heavy,
                Some(body),
            )
            .await;
            assert_eq!(status, StatusCode::OK, "{label}: {v}");
            assert_eq!(v["unread"], 0, "{label}: {v}");
            if k >= WARMUPS {
                runs.push(took);
            }
        }
        rows.push((label, median(&runs)));
    }
    sqlx::query(RESET_HEAVY_UNREAD)
        .bind(&rowids_json)
        .execute(db)
        .await
        .unwrap();

    // One `try_notify` insert, a new group each run (through the public `notify`).
    {
        let mut conn = db.acquire().await.unwrap();
        let mut runs = Vec::with_capacity(RUNS);
        for k in 0..WARMUPS + RUNS {
            let post = format!("p{}", 100 + k);
            let n = NewNotification {
                recipient_id: NOTIFY_RECIPIENT.into(),
                kind: Kind::PostReply,
                group_key: notif::post_group(&post),
                game_id: None,
                comment_id: None,
                actor_id: NOTIFY_ACTOR.into(),
                event_comment_id: None,
                event_screenshot_id: None,
                dedupe: Dedupe::None,
                thread_id: None,
                collection_id: None,
                post_id: Some(post),
                event_post_reply_id: None,
                now: Utc::now(),
            };
            let start = Instant::now();
            notif::notify(&mut conn, &n).await;
            let took = start.elapsed();
            if k >= WARMUPS {
                runs.push(took);
            }
        }
        let made = count(
            db,
            &format!(
                "SELECT COUNT(*) FROM notifications WHERE recipient_id = '{NOTIFY_RECIPIENT}'"
            ),
        )
        .await;
        assert_eq!(made, (WARMUPS + RUNS) as i64);
        rows.push(("try_notify insert (new group)", median(&runs)));
    }

    // One `gamePublished` fan-out of 500 followers per run (a new game each time; the drain is
    // the 500-row chunk plus the empty chunk that removes the queue entry).
    {
        let mut runs = Vec::with_capacity(RUNS);
        for k in 0..WARMUPS + RUNS {
            let game = format!("fo{k}");
            let now = notif::stamp(Utc::now());
            sqlx::query(
                "INSERT INTO games (id, owner_id, title, description, entry, width, height, \
                   created_at, updated_at, first_published_at, published, actions_json, \
                   controls_hint) \
                 VALUES (?1, ?2, 'Fan-out', '', 'main.js', 800, 600, ?3, ?3, ?3, 1, '[]', '')",
            )
            .bind(&game)
            .bind(PUBLISHER)
            .bind(&now)
            .execute(db)
            .await
            .unwrap();
            {
                let mut conn = db.acquire().await.unwrap();
                notif::queue_game_published(&mut conn, &game, PUBLISHER, &now)
                    .await
                    .unwrap();
            }
            let start = Instant::now();
            let chunks = notif::drain_fan_outs(db).await;
            let took = start.elapsed();
            assert_eq!(chunks, 2, "{game}");
            assert_eq!(
                count(
                    db,
                    &format!("SELECT COUNT(*) FROM notifications WHERE game_id = '{game}'")
                )
                .await,
                500
            );
            if k >= WARMUPS {
                runs.push(took);
            }
        }
        rows.push(("fan_out_chunk 500 followers", median(&runs)));
    }
    if f062 {
        assert_eq!(
            count(
                db,
                "SELECT COUNT(*) FROM notifications WHERE public_id IS NULL"
            )
            .await,
            0
        );
    }

    // Prune: 50 recipients each 5 over the cap (5 newer rows added untimed before every run).
    {
        let over: Vec<String> = (1..=50).map(|j| format!("u{:06}", j * 7)).collect();
        let over_json = serde_json::to_string(&over).unwrap();
        let (pid_col, pid_val) = if f062 {
            (", public_id", ", lower(hex(randomblob(12)))")
        } else {
            ("", "")
        };
        let add = format!(
            "WITH k(x) AS (VALUES (0), (1), (2), (3), (4)) \
             INSERT INTO notifications (recipient_id, kind, group_key, created_at, \
               updated_at{pid_col}) \
             SELECT r.value, 'follow', 'extra:' || ?2 || ':' || k.x, ?3, ?3{pid_val} \
             FROM json_each(?1) r CROSS JOIN k"
        );
        let mut runs = Vec::with_capacity(RUNS);
        for k in 0..WARMUPS + RUNS {
            let now = notif::stamp(Utc::now());
            sqlx::query(&add)
                .bind(&over_json)
                .bind(k as i64)
                .bind(&now)
                .execute(db)
                .await
                .unwrap();
            sqlx::query(
                "INSERT INTO notification_events (notification_id, actor_id, created_at) \
                 SELECT n.id, 'u005000', n.created_at FROM json_each(?1) r \
                 CROSS JOIN notifications n ON n.recipient_id = r.value AND n.kind = 'follow' \
                   AND n.group_key >= 'extra:' || ?2 || ':' AND n.group_key < 'extra:' || ?2 || ';'",
            )
            .bind(&over_json)
            .bind(k as i64)
            .execute(db)
            .await
            .unwrap();
            assert_eq!(
                count(
                    db,
                    &format!(
                        "SELECT COUNT(*) FROM notification_events WHERE created_at = '{now}' \
                         AND actor_id = 'u005000'"
                    )
                )
                .await,
                250
            );
            let start = Instant::now();
            let deleted = notif::prune(db, Utc::now()).await.unwrap();
            let took = start.elapsed();
            assert_eq!(deleted, 250, "run {k}");
            if k >= WARMUPS {
                runs.push(took);
            }
        }
        assert_eq!(
            total,
            count(
                db,
                "SELECT COUNT(*) FROM notifications WHERE recipient_id < 'u005000'"
            )
            .await
        );
        rows.push(("prune (50 recipients 5 over the cap)", median(&runs)));
    }

    // The migration replay (F062 only; one run): the 0044 statements on 1,000,000 rows.
    if f062 {
        let migration = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations/0044_f062.sql"),
        )
        .unwrap();
        let replay = [
            "UPDATE notifications SET public_id = lower(hex(randomblob(12)));",
            "CREATE UNIQUE INDEX idx_notifications_public_id ON notifications(public_id);",
            "CREATE INDEX idx_notifications_recipient_updated ON notifications(recipient_id, updated_at DESC, public_id DESC);",
        ];
        for sql in replay {
            assert!(migration.contains(sql), "not in 0044_f062.sql: {sql}");
        }
        exec(db, "DROP INDEX idx_notifications_public_id").await;
        exec(db, "DROP INDEX idx_notifications_recipient_updated").await;
        exec(db, "UPDATE notifications SET public_id = NULL").await;
        let mut conn = db.acquire().await.unwrap();
        let start = Instant::now();
        for sql in replay {
            sqlx::query(sql).execute(&mut *conn).await.unwrap();
        }
        let took = start.elapsed();
        drop(conn);
        assert_eq!(
            count(
                db,
                "SELECT COUNT(*) FROM notifications WHERE public_id IS NULL"
            )
            .await,
            0
        );
        rows.push(("migration replay (1,000,000 rows, one run)", took));
    }

    println!();
    println!(
        "| Request ({}) | median ms | budget ms | half budget |",
        if baseline { "baseline" } else { "after" }
    );
    println!("|---|---|---|---|");
    for (label, m) in &rows {
        let b = budget_of(label);
        println!(
            "| {label} | {} | {} | {} |",
            ms(*m),
            ms(b),
            if *m > b / 2 { "ABOVE" } else { "below" }
        );
    }
    for (label, m) in &rows {
        if is_request(label) {
            assert!(*m < Duration::from_secs(1), "{label}: {m:?}");
        }
    }
    if baseline {
        return;
    }
    let over: Vec<String> = rows
        .iter()
        .filter(|(label, m)| *m > budget_of(label))
        .map(|(label, m)| {
            format!(
                "{label}: median {} ms > {} ms",
                ms(*m),
                ms(budget_of(label))
            )
        })
        .collect();
    assert!(over.is_empty(), "over budget:\n{}", over.join("\n"));
}
