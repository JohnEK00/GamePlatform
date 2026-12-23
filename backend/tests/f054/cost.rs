//! `f054_cost` (spec § 6): the `f053_cost` scale plus about 240,000 `post_tags` rows over
//! 120,000 posts (`puzzle` on 30,000) and a tags snapshot of about 20,000 game tags. Uses
//! `tests/common`, the router and the `f040_cost` / `f053_cost` helpers. Only the two
//! functions at the end ([`backfill_timed`], [`opaque_cursor`]) use F054 items; the baseline copy
//! of this file replaces them with stubs, so it runs on the pre-F054 code (`F054_BASELINE=1`
//! prints without asserting and skips the F054-only rows).

use std::time::{Duration, Instant};

use axum::http::{Method, StatusCode};
use serde_json::{Value, json};

use crate::common::{analyze_full, setup};
use crate::f040_cost::{
    RUNS, Stats, count_db, exec_db, measure, ms, populate_f040, populate_f049_scale, send_once,
    stats,
};
use crate::f053_cost::{populate_f053, unblocked_with, username_of};

/// The viewer: the `f040_cost` "mia" (5,000 follows, 1,000 blocks).
const MIA: &str = "u000000";

/// The F054 scale additions (spec § 6), on top of the `f053_cost` scale:
/// - about 19,800 more distinct tags of published games (`p00000`–`p09999`, `x00000`–`x09799`
///   and a few `puz…` names), so the tags snapshot holds about 20,000 tags;
/// - 120,000 posts (`i % 5 < 2`) get two `#tags` in their body: `puzzle` on every 10th post
///   (30,000), the others over `pt0`–`pt1998` (2,000 distinct tags);
/// - with the F054 table, their `post_tags` rows (what the create hook or the backfill writes).
///
/// F059: `tests/f059.rs` includes this file too (as `f054_cost`) for the scale, so this is `pub`.
pub async fn populate_f054(db: &sqlx::SqlitePool, f054: bool) {
    // A published game for tag `i` (games with `i % 10 = 0` are unpublished).
    let game = "'g' || (CASE WHEN ((n.i * 11) % 30000) % 10 = 0 THEN (n.i * 11) % 30000 + 1 \
                ELSE (n.i * 11) % 30000 END)";
    exec_db(
        db,
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 19799) \
             INSERT OR IGNORE INTO game_tags (game_id, tag, position) \
             SELECT {game}, CASE WHEN n.i < 10000 THEN printf('p%05d', n.i) \
                                 ELSE printf('x%05d', n.i - 10000) END, 20 FROM n"
        ),
    )
    .await;
    // Every third tag on a second game (counts of 1 and 2 where that game is published).
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 19799) \
         INSERT OR IGNORE INTO game_tags (game_id, tag, position) \
         SELECT 'g' || ((n.i * 11 + 2) % 30000), \
                CASE WHEN n.i < 10000 THEN printf('p%05d', n.i) \
                     ELSE printf('x%05d', n.i - 10000) END, 21 FROM n WHERE n.i % 3 = 0",
    )
    .await;
    exec_db(
        db,
        "INSERT OR IGNORE INTO game_tags (game_id, tag, position) VALUES \
           ('g1', 'puzzle', 22), ('g2', 'puzzle', 22), ('g3', 'puzzle', 22), \
           ('g4', 'puzzles', 22), ('g5', 'puzzle-rpg', 22), ('g6', 'puz', 22), \
           ('g7', 'puzzle quest', 22), ('g8', 'puz-', 22)",
    )
    .await;
    let i = "CAST(substr(id, 2) AS INTEGER)";
    let tag1 = format!("CASE WHEN {i} % 10 = 0 THEN 'puzzle' ELSE 'pt' || (({i} * 7) % 1999) END");
    let tag2 = format!("'pt' || (({i} * 13 + 977) % 1999)");
    exec_db(
        db,
        &format!(
            "UPDATE posts SET body = '#' || {tag1} || ' #' || {tag2} || ' ' || body \
             WHERE {i} % 5 < 2"
        ),
    )
    .await;
    if f054 {
        exec_db(
            db,
            &format!(
                "INSERT OR IGNORE INTO post_tags (post_id, tag, created_at) \
                 SELECT id, {tag1}, created_at FROM posts WHERE {i} % 5 < 2 \
                 UNION ALL \
                 SELECT id, {tag2}, created_at FROM posts WHERE {i} % 5 < 2"
            ),
        )
        .await;
    }
}

/// The spec § 6 budgets (median, absolute; no ratio of the baseline).
fn budget_of(label: &str) -> Option<Duration> {
    let ms = |v: f64| Some(Duration::from_secs_f64(v / 1000.0));
    match label {
        "tag posts puzzle limit 5 (signed in)" => ms(10.0),
        "tag posts puzzle cursor 29,000 deep limit 5" => ms(10.0),
        "tag posts puzzle limit 50" => ms(25.0),
        "tag posts nosuchtag limit 5" => ms(3.0),
        "tag posts tower defense (no query)" => ms(2.0),
        "POST post (5 tags, 2 mentions)" => ms(15.0),
        "PATCH post (body; 3 tags replaced)" => ms(10.0),
        "tag suggestions q=p (20,000 tags)" => ms(5.0),
        "tag suggestions q=puz" => ms(3.0),
        "post p3 (signed in)" => ms(5.0),
        "feed limit 50" => ms(60.0),
        _ => None,
    }
}

/// Spec § 6 at the f053_cost scale (release build). With `F054_BASELINE` set it prints only (run
/// it first on the pre-F054 code; the F054 rows are skipped there). Run:
/// `cargo test --release --test f054 -- --ignored --nocapture f054_cost`.
#[tokio::test]
#[ignore]
async fn f054_cost() {
    let baseline = std::env::var_os("F054_BASELINE").is_some();
    let t = setup().await;
    let db = &t.state.db;
    let f054 = count_db(
        db,
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'post_tags'",
    )
    .await
        == 1;
    let start = Instant::now();
    populate_f049_scale(db).await;
    populate_f040(db, true).await;
    populate_f053(db, true).await;
    populate_f054(db, f054).await;
    analyze_full(db).await;
    println!(
        "populate + ANALYZE: {:?} (F054 table: {f054})",
        start.elapsed()
    );
    let distinct_tags = count_db(
        db,
        "SELECT COUNT(DISTINCT t.tag) FROM game_tags t JOIN games g ON g.id = t.game_id \
         WHERE g.published = 1",
    )
    .await;
    println!("published game tags: {distinct_tags}");
    assert!(
        (19_900..=20_200).contains(&distinct_tags),
        "{distinct_tags}"
    );
    let puzzle_rows = if f054 {
        let all = count_db(db, "SELECT COUNT(*) FROM post_tags").await;
        let posts = count_db(db, "SELECT COUNT(DISTINCT post_id) FROM post_tags").await;
        let tags = count_db(db, "SELECT COUNT(DISTINCT tag) FROM post_tags").await;
        let puzzle = count_db(db, "SELECT COUNT(*) FROM post_tags WHERE tag = 'puzzle'").await;
        println!("post_tags {all} (posts {posts}, tags {tags}, puzzle {puzzle})");
        assert_eq!((posts, tags, puzzle), (120_000, 2000, 30_000));
        assert!((230_000..=240_000).contains(&all), "{all}");
        puzzle
    } else {
        0
    };

    // A server start after the statistics exist (the tags snapshot is built here).
    let mut config = (*t.state.config).clone();
    config.creators_ttl = Duration::from_secs(300);
    let state = webgame_server::AppState::new(config).await.unwrap();
    let router = webgame_server::app(state.clone());
    let secret = state.config.jwt_secret.clone();
    let token = |id: &str| webgame_server::auth::create_token(&secret, id).unwrap();
    let viewer = token(MIA);

    let mut rows: Vec<(&str, Stats)> = Vec::new();

    if f054 {
        // The 29,000th row of the puzzle list in its order (createdAt desc, post id desc).
        let (deep_post, deep_at): (String, String) = sqlx::query_as(
            "SELECT post_id, created_at FROM post_tags WHERE tag = 'puzzle' \
             ORDER BY created_at DESC, post_id DESC LIMIT 1 OFFSET 28999",
        )
        .fetch_one(db)
        .await
        .unwrap();
        let deep = opaque_cursor(&deep_at, &deep_post);
        let lists: [(&str, String, usize, bool); 5] = [
            (
                "tag posts puzzle limit 5 (signed in)",
                "/api/tags/puzzle/posts?limit=5".into(),
                5,
                true,
            ),
            (
                "tag posts puzzle cursor 29,000 deep limit 5",
                format!("/api/tags/puzzle/posts?cursor={deep}&limit=5"),
                5,
                true,
            ),
            (
                "tag posts puzzle limit 50",
                "/api/tags/puzzle/posts?limit=50".into(),
                50,
                true,
            ),
            (
                "tag posts nosuchtag limit 5",
                "/api/tags/nosuchtag/posts?limit=5".into(),
                0,
                false,
            ),
            (
                "tag posts tower defense (no query)",
                "/api/tags/tower%20defense/posts".into(),
                0,
                false,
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
            assert_eq!(items.len(), want, "{label}: {v}");
            assert!(
                items
                    .iter()
                    .all(|p| p["body"].as_str().unwrap().contains("#puzzle")),
                "{label}"
            );
            assert_eq!(v["nextCursor"].is_string(), more, "{label}");
            rows.push((label, s));
        }
        let _ = puzzle_rows;
    }

    // POST: RUNS + 1 posts with 5 tags and 2 mentions (each a fresh post, so the 25-per-day cap
    // of one author is respected), by an author nobody involved blocks.
    let author_id = unblocked_with(db, MIA, "u010000", 1).await.remove(0);
    let others = unblocked_with(db, &author_id, "u010000", 3).await;
    let (m1, m2) = (
        username_of(db, &others[0]).await,
        username_of(db, &others[1]).await,
    );
    let author = token(&author_id);
    let mut runs = Vec::new();
    let mut cold = Duration::ZERO;
    let mut created = Vec::new();
    for k in 0..=RUNS {
        let body = json!({ "body": format!("#puzzle #arcade #pt1 #pt2 #pt3 @{m1} @{m2} new {k}") });
        let (status, v, took) = send_once(
            &router,
            &state,
            &Method::POST,
            "/api/posts",
            Some(&author),
            Some(&body),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "{v}");
        assert_eq!(v["mentions"].as_array().unwrap().len(), 2, "{v}");
        created.push(v["id"].as_str().unwrap().to_string());
        if k == 0 {
            cold = took;
        } else {
            runs.push(took);
        }
    }
    if f054 {
        let tagged: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM post_tags WHERE post_id IN (SELECT value FROM json_each(?))",
        )
        .bind(serde_json::to_string(&created).unwrap())
        .fetch_one(db)
        .await
        .unwrap();
        assert_eq!(tagged, 5 * (RUNS as i64 + 1));
    }
    rows.push(("POST post (5 tags, 2 mentions)", stats(cold, &runs)));

    // PATCH: one post edited RUNS + 1 times, alternating between two bodies (3 of 5 tags
    // replaced each time), by a second author.
    let editor_id = others[2].clone();
    let editor = token(&editor_id);
    let texts = [
        "#aa1 #aa2 #aa3 #puzzle #rpg level notes",
        "#bb1 #bb2 #bb3 #puzzle #rpg level notes",
    ];
    let (status, v, _) = send_once(
        &router,
        &state,
        &Method::POST,
        "/api/posts",
        Some(&editor),
        Some(&json!({ "body": texts[1] })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{v}");
    let pid = v["id"].as_str().unwrap().to_string();
    let mut base = Value::Null;
    let mut runs = Vec::new();
    let mut cold = Duration::ZERO;
    for k in 0..=RUNS {
        let body = json!({ "body": texts[k % 2], "baseEditedAt": base });
        let (status, v, took) = send_once(
            &router,
            &state,
            &Method::PATCH,
            &format!("/api/posts/{pid}"),
            Some(&editor),
            Some(&body),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{v}");
        base = v["editedAt"].clone();
        if k == 0 {
            cold = took;
        } else {
            runs.push(took);
        }
    }
    if f054 {
        let tags: Vec<String> =
            sqlx::query_scalar("SELECT tag FROM post_tags WHERE post_id = ? ORDER BY tag")
                .bind(&pid)
                .fetch_all(db)
                .await
                .unwrap();
        assert_eq!(tags, ["aa1", "aa2", "aa3", "puzzle", "rpg"]);
    }
    rows.push(("PATCH post (body; 3 tags replaced)", stats(cold, &runs)));

    if f054 {
        for (label, uri, want) in [
            (
                "tag suggestions q=p (20,000 tags)",
                "/api/tag-suggestions?q=p",
                8,
            ),
            ("tag suggestions q=puz", "/api/tag-suggestions?q=puz", 4),
        ] {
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
            let items = v["items"].as_array().unwrap();
            assert_eq!(items.len(), want, "{label}: {v}");
            rows.push((label, s));
        }
    }

    let gets: [(&str, &str); 2] = [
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
        rows.push((label, s));
    }

    // The backfill over the whole scale: every row deleted first, one run (not a median).
    let mut backfill: Option<(Duration, usize, Vec<Duration>)> = None;
    if f054 {
        let before = count_db(db, "SELECT COUNT(*) FROM post_tags").await;
        exec_db(db, "DELETE FROM post_tags; DELETE FROM backfills;").await;
        let start = Instant::now();
        let (tagged, times) = backfill_timed(&state).await;
        let took = start.elapsed();
        assert_eq!(count_db(db, "SELECT COUNT(*) FROM post_tags").await, before);
        println!(
            "backfill: {tagged} posts tagged in {:?} ({} write batches)",
            took,
            times.len()
        );
        backfill = Some((took, tagged, times));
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
    let mut over = Vec::new();
    if let Some((took, tagged, times)) = &backfill {
        let mut sorted = times.clone();
        sorted.sort();
        let median = sorted[sorted.len() / 2];
        let max = *sorted.last().unwrap();
        println!(
            "| backfill ({tagged} posts, {} batches) | total {} | batch median {} | batch max {} | 60000 / 50 / 200 |",
            times.len(),
            ms(*took),
            ms(median),
            ms(max)
        );
        if !baseline {
            if *took > Duration::from_secs(60) {
                over.push(format!("backfill total {} ms > 60 s", ms(*took)));
            }
            if median > Duration::from_millis(50) {
                over.push(format!("backfill batch median {} ms > 50 ms", ms(median)));
            }
            if max > Duration::from_millis(200) {
                over.push(format!("backfill batch max {} ms > 200 ms", ms(max)));
            }
        }
    }
    for (label, s) in &rows {
        assert!(s.median < Duration::from_secs(1), "{label}: {s:?}");
    }
    if baseline {
        return;
    }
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

// --- F054 items (the baseline copy stubs these two) ---------------------------------------

/// `hashtags::backfill_timed`: `(posts tagged, per-batch write times)`.
async fn backfill_timed(state: &webgame_server::AppState) -> (usize, Vec<Duration>) {
    webgame_server::hashtags::backfill_timed(state)
        .await
        .unwrap()
}

/// The list's opaque cursor of `(createdAt, postId)`.
fn opaque_cursor(at: &str, post_id: &str) -> String {
    webgame_server::cursor::encode(at, post_id)
}
