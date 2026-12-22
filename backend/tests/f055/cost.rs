//! `f055_cost` (spec § 6): the `f053_cost` scale plus about 200,000 saves. Uses
//! `tests/common`, the router and the `f040_cost` / `f053_cost` helpers; since review 18 it also
//! uses `saved_posts::encode_cursor` (the opaque list cursor), so it no longer compiles on the
//! pre-F055 code (that baseline was recorded with the F055 round; `F055_BASELINE=1` still
//! prints without asserting).

use std::time::{Duration, Instant};

use axum::http::{Method, StatusCode};
use serde_json::Value;

use crate::common::{analyze_full, setup};
use crate::f040_cost::{
    RUNS, Stats, count_db, exec_db, measure, ms, populate_f040, populate_f049_scale, send_once,
    stats,
};
use crate::f053_cost::populate_f053;

/// "mia": the `f040_cost` viewer (5,000 follows, 1,000 blocks), with 1,000 saves.
const MIA: &str = "u000000";
/// The saver of the `PUT`/`DELETE` rows, with 998 saves.
const SAVER: &str = "u019999";
/// A post `SAVER` hasn't saved (the "new save" rows).
const NEW_POST: &str = "p299999";
/// A post `SAVER` has saved (`k = 0` of its formula).
const SAVED_POST: &str = "p5";

/// The F055 saves (spec § 6): 2,000 users (`u010000`–`u011999`) with 99 each, [`SAVER`] with
/// 998 and [`MIA`] with 1,000 (the newest ids): 199,998 rows. Every user's posts are distinct.
async fn populate_f055(db: &sqlx::SqlitePool) {
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 197999) \
         INSERT INTO post_saves (user_id, post_id, created_at) \
         SELECT printf('u%06d', 10000 + i % 2000), \
                'p' || (((i / 2000) * 3001 + (i % 2000) * 7) % 300000), \
                strftime('%Y-%m-%dT%H:%M:%fZ', '2026-08-01', '+' || i || ' seconds') FROM n",
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 997) \
             INSERT INTO post_saves (user_id, post_id, created_at) \
             SELECT '{SAVER}', 'p' || ((i * 311 + 5) % 300000), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-09-01', '+' || i || ' seconds') FROM n"
        ),
    )
    .await;
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 999) \
             INSERT INTO post_saves (user_id, post_id, created_at) \
             SELECT '{MIA}', 'p' || ((i * 277 + 3) % 300000), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-10-01', '+' || i || ' seconds') FROM n"
        ),
    )
    .await;
}

/// The spec § 6 budgets (median, absolute; no ratio of the baseline).
fn budget_of(label: &str) -> Option<Duration> {
    let ms = |v: f64| Some(Duration::from_secs_f64(v / 1000.0));
    match label {
        "PUT save (new; user has 998)" => ms(5.0),
        "PUT save (already saved)" => ms(3.0),
        "DELETE save" => ms(3.0),
        "saved posts first page (1,000 saves)" => ms(15.0),
        "saved posts cursor 980 deep" => ms(15.0),
        "saved posts limit 50" => ms(25.0),
        "user posts perPage 20 (signed in)" => ms(10.0),
        "post p3 (signed in)" => ms(5.0),
        "feed limit 50" => ms(60.0),
        _ => None,
    }
}

/// `RUNS` + 1 timed requests, each after an untimed `before` statement; each must answer 200
/// with `{ saved: want }`.
#[allow(clippy::too_many_arguments)]
async fn timed_with_reset(
    router: &axum::Router,
    state: &webgame_server::AppState,
    db: &sqlx::SqlitePool,
    method: Method,
    uri: &str,
    tok: &str,
    before: &str,
    want: bool,
) -> Stats {
    let mut runs = Vec::new();
    let mut cold = Duration::ZERO;
    for k in 0..=RUNS {
        exec_db(db, before).await;
        let (status, v, took) = send_once(router, state, &method, uri, Some(tok), None).await;
        assert_eq!(status, StatusCode::OK, "{uri}: {v}");
        assert_eq!(v["saved"], want, "{uri}: {v}");
        if k == 0 {
            cold = took;
        } else {
            runs.push(took);
        }
    }
    stats(cold, &runs)
}

/// Spec § 6 at the f053_cost scale (release build). With `F055_BASELINE` set it prints only (run
/// it first on the pre-F055 code; the F055 rows are skipped there). Run:
/// `cargo test --release --test f055 -- --ignored --nocapture f055_cost`.
#[tokio::test]
#[ignore]
async fn f055_cost() {
    let baseline = std::env::var_os("F055_BASELINE").is_some();
    let t = setup().await;
    let db = &t.state.db;
    let f055 = count_db(
        db,
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'post_saves'",
    )
    .await
        == 1;
    let start = Instant::now();
    populate_f049_scale(db).await;
    populate_f040(db, true).await;
    populate_f053(db, true).await;
    if f055 {
        populate_f055(db).await;
    }
    analyze_full(db).await;
    println!(
        "populate + ANALYZE: {:?} (F055 table: {f055})",
        start.elapsed()
    );
    if f055 {
        let mia = count_db(
            db,
            &format!("SELECT COUNT(*) FROM post_saves WHERE user_id = '{MIA}'"),
        )
        .await;
        let saver = count_db(
            db,
            &format!("SELECT COUNT(*) FROM post_saves WHERE user_id = '{SAVER}'"),
        )
        .await;
        let all = count_db(db, "SELECT COUNT(*) FROM post_saves").await;
        println!("saves {all} (mia {mia}, saver {saver})");
        assert_eq!((all, mia, saver), (199_998, 1000, 998));
        assert_eq!(
            count_db(
                db,
                &format!(
                    "SELECT COUNT(*) FROM post_saves WHERE user_id = '{SAVER}' \
                     AND post_id IN ('{NEW_POST}', '{SAVED_POST}')"
                ),
            )
            .await,
            1
        );
    }

    // A server start after the statistics exist.
    let mut config = (*t.state.config).clone();
    config.creators_ttl = Duration::from_secs(300);
    let state = webgame_server::AppState::new(config).await.unwrap();
    let router = webgame_server::app(state.clone());
    let secret = state.config.jwt_secret.clone();
    let token = |id: &str| webgame_server::auth::create_token(&secret, id).unwrap();
    let viewer = token(MIA);
    let saver = token(SAVER);

    let mut rows: Vec<(&str, Stats)> = Vec::new();

    if f055 {
        // A new save each run (the user has 998), removed again before the next one, untimed.
        let delete_new =
            format!("DELETE FROM post_saves WHERE user_id = '{SAVER}' AND post_id = '{NEW_POST}'");
        let s = timed_with_reset(
            &router,
            &state,
            db,
            Method::PUT,
            &format!("/api/posts/{NEW_POST}/save"),
            &saver,
            &delete_new,
            true,
        )
        .await;
        assert_eq!(
            count_db(
                db,
                &format!("SELECT COUNT(*) FROM post_saves WHERE user_id = '{SAVER}'")
            )
            .await,
            999
        );
        rows.push(("PUT save (new; user has 998)", s));
        exec_db(db, &delete_new).await;

        let (s, v) = measure(
            &router,
            &state,
            Method::PUT,
            &format!("/api/posts/{SAVED_POST}/save"),
            Some(&saver),
            &[],
            StatusCode::OK,
        )
        .await;
        assert_eq!(v["saved"], true);
        rows.push(("PUT save (already saved)", s));

        // Removing an existing save each run (put back before the next one, untimed).
        let s = timed_with_reset(
            &router,
            &state,
            db,
            Method::DELETE,
            &format!("/api/posts/{NEW_POST}/save"),
            &saver,
            &format!(
                "INSERT OR IGNORE INTO post_saves (user_id, post_id, created_at) \
                 VALUES ('{SAVER}', '{NEW_POST}', '2026-11-01T00:00:00.000Z')"
            ),
            false,
        )
        .await;
        rows.push(("DELETE save", s));
        assert_eq!(
            count_db(
                db,
                &format!("SELECT COUNT(*) FROM post_saves WHERE user_id = '{SAVER}'")
            )
            .await,
            998
        );

        // Review 18 L1: the cursor is the opaque (savedAt, postId) of the 980th row in the
        // per-user keyset order.
        let (deep_at, deep_post): (String, String) = sqlx::query_as(
            "SELECT created_at, post_id FROM post_saves WHERE user_id = ? \
             ORDER BY created_at DESC, post_id DESC LIMIT 1 OFFSET 979",
        )
        .bind(MIA)
        .fetch_one(db)
        .await
        .unwrap();
        let deep = webgame_server::routes::saved_posts::encode_cursor(&deep_at, &deep_post);
        let lists: [(&str, String, usize, bool); 3] = [
            (
                "saved posts first page (1,000 saves)",
                "/api/users/me/saved-posts".into(),
                20,
                true,
            ),
            (
                "saved posts cursor 980 deep",
                format!("/api/users/me/saved-posts?cursor={deep}"),
                20,
                false,
            ),
            (
                "saved posts limit 50",
                "/api/users/me/saved-posts?limit=50".into(),
                50,
                true,
            ),
        ];
        for (label, uri, want, more) in lists {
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
            let items = v["items"].as_array().unwrap();
            assert_eq!(items.len(), want, "{label}");
            assert!(items.iter().all(|i| i["post"]["saved"] == true), "{label}");
            assert_eq!(
                v["nextCursor"].is_string(),
                more,
                "{label}: {}",
                v["nextCursor"]
            );
            rows.push((label, s));
        }
    }

    let gets: [(&str, &str); 3] = [
        (
            "user posts perPage 20 (signed in)",
            "/api/users/user1/posts?perPage=20",
        ),
        ("post p3 (signed in)", "/api/posts/p3"),
        ("feed limit 50", "/api/feed?limit=50"),
    ];
    for (label, uri) in gets {
        let (s, v) = measure(
            &router,
            &state,
            Method::GET,
            uri,
            Some(&viewer),
            &[],
            StatusCode::OK,
        )
        .await;
        let items = v["items"].as_array().map_or(0, Vec::len);
        println!("{label}: items {items}");
        if f055 {
            let posts: Vec<&Value> = match label {
                "post p3 (signed in)" => vec![&v],
                "feed limit 50" => v["items"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|i| i["kind"] == "postCreated")
                    .map(|i| &i["post"])
                    .collect(),
                _ => v["items"].as_array().unwrap().iter().collect(),
            };
            assert!(!posts.is_empty(), "{label}: {v}");
            assert!(posts.iter().all(|p| p["saved"].is_boolean()), "{label}");
        }
        rows.push((label, s));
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
