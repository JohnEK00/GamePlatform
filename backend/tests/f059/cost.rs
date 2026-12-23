//! `f059_cost` (spec § 6): the `f054_cost` scale (300,000 posts with `postCreated` events,
//! 120,000 tagged, `puzzle` on 30,000; 30,000 games with `gamePublished` events, about 20,000
//! game tags), then the migration's two backfill `INSERT`s (timed), then three viewers: mia
//! (`u000000`: 5,000 follows, 1,000 blocks) and tia (follows nobody) with the same 50 followed
//! tags, and bea, who follows only `puzzle` and blocked the authors of its newest 2,000 posts.
//! Review 20 M1 adds the feed's Games tab (`kinds=gamePublished,gameUpdated`): for tia and bea
//! while the followed tags carry almost no games, then for tia once about 600 games carry them.
//!
//! The F049 method: medians of [`RUNS`] runs after [`WARMUPS`] warm-ups (the first warm-up is
//! the cold column); the rate limiter is off in tests (`Config::for_data_dir`), so it never
//! interferes. Only the functions at the end ([`followed_tags_of_sql`], [`tags_sql`],
//! [`backfill_sql`]) use F059 items; the baseline copy of this file replaces them with stubs, so
//! it runs on the pre-F059 code (`F059_BASELINE=1` prints without asserting and skips the
//! F059-only rows).

use std::time::{Duration, Instant};

use axum::http::{Method, StatusCode};
use serde_json::{Value, json};

use crate::common::{B, analyze_full, bind_all, setup};
use crate::f040_cost::{
    Stats, count_db, exec_db, ms, populate_f040, populate_f049_scale, send_once, stats,
};
use crate::f053_cost::{populate_f053, unblocked_with, username_of};
use crate::f054_cost::populate_f054;

/// The viewer with follows and blocks: the `f040_cost` "mia".
const MIA: &str = "u000000";
/// A new user who follows nobody (the same 50 tags as mia).
const TIA: &str = "u900001";
/// A new user who follows only `puzzle` and blocked the authors of its newest 2,000 posts.
const BEA: &str = "u900002";

pub const WARMUPS: usize = 5;
pub const RUNS: usize = 50;

/// The kinds a followed tag brings in (`feed_tag_kinds` of every kind).
const TAG_KINDS: &str = r#"["gamePublished","postCreated"]"#;

/// Review 20 M1: the feed's Games tab (`FeedPage`'s `games` kinds).
const GAMES_TAB: &str = "/api/feed?limit=20&kinds=gamePublished,gameUpdated";

/// The spec § 6 budgets (median, absolute; no ratio of the baseline). The feed cost round
/// (ARCHITECTURE § Feed cost round) tightened the first, third and fourth from 60, 15 and 80 ms
/// to about 1.5× its medians (7.0, 3.9 and 15.4 ms).
fn budget_of(label: &str) -> Option<Duration> {
    let ms = |v: f64| Some(Duration::from_secs_f64(v / 1000.0));
    match label {
        "feed limit 50 (mia, no followed tags)" => ms(15.0),
        "FOLLOWED_TAGS_OF_SQL (mia, 50 tags)" => ms(0.5),
        "feed_tags_sql(50) (mia, limit + 1 = 51)" => ms(8.0),
        "feed limit 50 (mia, 50 followed tags)" => ms(32.0),
        "feed limit 20 (tia, 50 tags)" => ms(15.0),
        "feed limit 20 cursor 10,000 deep (tia)" => ms(15.0),
        "feed limit 20 kinds=postCreated (tia)" => ms(15.0),
        // Review 20 M1 (the Games tab): about 2× the medians after the fix (2.47, 3.14, 0.74
        // and 3.47 ms; before it 8.45, 6.46, 3.16 and 4.21 ms).
        "feed_tag_games_sql(50) (mia, limit + 1 = 51)" => ms(5.0),
        "feed limit 20 kinds=gamePublished,gameUpdated (tia)" => ms(6.0),
        "feed limit 20 kinds=gamePublished,gameUpdated (bea)" => ms(1.5),
        "feed limit 20 kinds=gamePublished,gameUpdated (tia, 600 tagged games)" => ms(7.0),
        "feed limit 20 (bea: one tag, newest 2,000 blocked)" => ms(25.0),
        "PUT tag follow (new, at 49)" => ms(5.0),
        "DELETE tag follow" => ms(5.0),
        "GET followed-tags (50)" => ms(3.0),
        "POST post (5 tags, 2 mentions)" => ms(15.0),
        "PATCH post (body; 3 tags replaced)" => ms(10.0),
        "record_game_published (8 tags)" => ms(3.0),
        _ => None,
    }
}

/// [`WARMUPS`] warm-ups (the first is the cold run) and [`RUNS`] timed runs of one request;
/// each must answer `want`. Returns the last body.
async fn measure(
    router: &axum::Router,
    state: &webgame_server::AppState,
    method: Method,
    uri: &str,
    tok: &str,
    want: StatusCode,
) -> (Stats, Value) {
    let mut cold = Duration::ZERO;
    let mut runs = Vec::with_capacity(RUNS);
    let mut last = Value::Null;
    for k in 0..WARMUPS + RUNS {
        let (status, v, took) = send_once(router, state, &method, uri, Some(tok), None).await;
        assert_eq!(status, want, "{uri}: {v}");
        if k == 0 {
            cold = took;
        } else if k >= WARMUPS {
            runs.push(took);
        }
        last = v;
    }
    (stats(cold, &runs), last)
}

/// The same for one statement on `conn`; returns the row count.
async fn measure_sql(
    conn: &mut sqlx::SqliteConnection,
    sql: &str,
    binds: &[B<'_>],
) -> (Stats, usize) {
    let mut cold = Duration::ZERO;
    let mut runs = Vec::with_capacity(RUNS);
    let mut n = 0;
    for k in 0..WARMUPS + RUNS {
        let start = Instant::now();
        n = bind_all(sqlx::query(sql), binds)
            .fetch_all(&mut *conn)
            .await
            .unwrap()
            .len();
        let took = start.elapsed();
        if k == 0 {
            cold = took;
        } else if k >= WARMUPS {
            runs.push(took);
        }
    }
    (stats(cold, &runs), n)
}

async fn insert_user(db: &sqlx::SqlitePool, id: &str, name: &str) {
    sqlx::query(
        "INSERT INTO users (id, username, username_lower, email, email_lower, password_hash, \
           display_name, bio, created_at) \
         VALUES (?1, ?2, ?2, ?2, ?2, 'h', ?2, '', '2026-01-01T00:00:00.000Z')",
    )
    .bind(id)
    .bind(name)
    .execute(db)
    .await
    .unwrap();
}

/// `user` follows `puzzle` and `pt1`–`pt49` (50 tags).
async fn follow_50(db: &sqlx::SqlitePool, user: &str) {
    sqlx::query(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 49) \
         INSERT INTO followed_tags (user_id, tag, created_at) \
         SELECT ?1, 'pt' || i, strftime('%Y-%m-%dT%H:%M:%fZ', '2026-11-01', '+' || i || ' seconds') \
         FROM n UNION ALL SELECT ?1, 'puzzle', '2026-11-01T00:00:00.000Z'",
    )
    .bind(user)
    .execute(db)
    .await
    .unwrap();
}

fn items_of(v: &Value) -> &Vec<Value> {
    v["items"].as_array().unwrap_or_else(|| panic!("{v}"))
}

/// Spec § 6 at the f054_cost scale (release build). With `F059_BASELINE` set it prints only (run
/// it first on the pre-F059 code; the F059 rows are skipped there). Run:
/// `cargo test --release --test f059 -- --ignored --nocapture f059_cost`.
#[tokio::test]
#[ignore]
async fn f059_cost() {
    let baseline = std::env::var_os("F059_BASELINE").is_some();
    let t = setup().await;
    let db = &t.state.db;
    let f059 = count_db(
        db,
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'tag_activity'",
    )
    .await
        == 1;
    let start = Instant::now();
    populate_f049_scale(db).await;
    populate_f040(db, true).await;
    populate_f053(db, true).await;
    populate_f054(db, true).await;
    println!("populate: {:?} (F059 tables: {f059})", start.elapsed());
    let mut first_backfill = None;
    if f059 {
        let start = Instant::now();
        for sql in backfill_sql() {
            exec_db(db, &sql).await;
        }
        let took = start.elapsed();
        let rows = count_db(db, "SELECT COUNT(*) FROM tag_activity").await;
        println!("migration backfill: {rows} tag_activity rows in {took:?}");
        first_backfill = Some((took, rows));
    }
    analyze_full(db).await;
    if f059 {
        let puzzle_posts = count_db(
            db,
            "SELECT COUNT(*) FROM tag_activity WHERE tag = 'puzzle' AND kind = 'postCreated'",
        )
        .await;
        let game_rows = count_db(
            db,
            "SELECT COUNT(*) FROM tag_activity WHERE kind = 'gamePublished'",
        )
        .await;
        println!("tag_activity: puzzle posts {puzzle_posts}, game rows {game_rows}");
        assert_eq!(puzzle_posts, 30_000);
    }

    // A server start after the statistics exist.
    let mut config = (*t.state.config).clone();
    config.creators_ttl = Duration::from_secs(300);
    let state = webgame_server::AppState::new(config).await.unwrap();
    let router = webgame_server::app(state.clone());
    let secret = state.config.jwt_secret.clone();
    let token = |id: &str| webgame_server::auth::create_token(&secret, id).unwrap();
    let mia = token(MIA);
    insert_user(db, TIA, "tia").await;
    insert_user(db, BEA, "bea").await;
    let tia = token(TIA);
    let bea = token(BEA);

    let mut rows: Vec<(&str, Stats)> = Vec::new();

    // The existing row: mia follows no tag (FEED_SQL plus one FOLLOWED_TAGS_OF_SQL read).
    let (s, v) = measure(
        &router,
        &state,
        Method::GET,
        "/api/feed?limit=50",
        &mia,
        StatusCode::OK,
    )
    .await;
    println!("feed limit 50 (mia, no tags): items {}", items_of(&v).len());
    assert!(items_of(&v).iter().all(|i| i["reason"] != "tag"));
    rows.push(("feed limit 50 (mia, no followed tags)", s));

    // POST: WARMUPS + RUNS posts with 5 tags and 2 mentions, over three authors (the
    // 25-per-day cap of one author), each mentioning two users with no block either way.
    let authors = unblocked_with(db, MIA, "u010000", 3).await;
    let mut posters = Vec::new();
    for a in &authors {
        let others = unblocked_with(db, a, "u012000", 2).await;
        posters.push((
            token(a),
            username_of(db, &others[0]).await,
            username_of(db, &others[1]).await,
        ));
    }
    let mut runs = Vec::new();
    let mut cold = Duration::ZERO;
    for k in 0..WARMUPS + RUNS {
        let (tok, m1, m2) = &posters[k % 3];
        let body = json!({ "body": format!("#puzzle #arcade #pt1 #pt2 #pt3 @{m1} @{m2} new {k}") });
        let (status, v, took) = send_once(
            &router,
            &state,
            &Method::POST,
            "/api/posts",
            Some(tok),
            Some(&body),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "{v}");
        assert_eq!(v["mentions"].as_array().unwrap().len(), 2, "{v}");
        if f059 {
            let pid = v["id"].as_str().unwrap();
            let n: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM tag_activity t JOIN activity_events e \
                 ON e.id = t.activity_id WHERE e.post_id = ?",
            )
            .bind(pid)
            .fetch_one(db)
            .await
            .unwrap();
            assert_eq!(n, 5);
        }
        if k == 0 {
            cold = took;
        } else if k >= WARMUPS {
            runs.push(took);
        }
    }
    rows.push(("POST post (5 tags, 2 mentions)", stats(cold, &runs)));

    // PATCH: one post edited repeatedly, alternating between two bodies (3 of 5 tags replaced).
    let editor_id = unblocked_with(db, MIA, "u013000", 1).await.remove(0);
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
    for k in 0..WARMUPS + RUNS {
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
        } else if k >= WARMUPS {
            runs.push(took);
        }
    }
    if f059 {
        let tags: Vec<String> = sqlx::query_scalar(
            "SELECT t.tag FROM tag_activity t JOIN activity_events e ON e.id = t.activity_id \
             WHERE e.post_id = ? ORDER BY t.tag",
        )
        .bind(&pid)
        .fetch_all(db)
        .await
        .unwrap();
        let want = if (WARMUPS + RUNS - 1).is_multiple_of(2) {
            "aa"
        } else {
            "bb"
        };
        assert_eq!(
            tags,
            [
                format!("{want}1"),
                format!("{want}2"),
                format!("{want}3"),
                "puzzle".into(),
                "rpg".into()
            ]
        );
    }
    rows.push(("PATCH post (body; 3 tags replaced)", stats(cold, &runs)));

    if f059 {
        follow_50(db, MIA).await;
        follow_50(db, TIA).await;
        let mut conn = state.db.acquire().await.unwrap();
        let (s, n) = measure_sql(&mut conn, followed_tags_of_sql(), &[B::S(MIA)]).await;
        assert_eq!(n, 50);
        rows.push(("FOLLOWED_TAGS_OF_SQL (mia, 50 tags)", s));
        let tags: Vec<String> = sqlx::query_scalar(followed_tags_of_sql())
            .bind(MIA)
            .fetch_all(db)
            .await
            .unwrap();
        let sql = tags_sql(50);
        let mut binds = vec![B::S(MIA), B::Null, B::I(51), B::S(TAG_KINDS)];
        binds.extend(tags.iter().map(|t| B::S(t)));
        let (s, n) = measure_sql(&mut conn, &sql, &binds).await;
        assert_eq!(n, 51);
        rows.push(("feed_tags_sql(50) (mia, limit + 1 = 51)", s));
        // The followed tags carry almost no games here (the f054 game tags are `p…`/`x…`), so
        // each arm finds at most a few game rows: the worst case for a seek that can't skip the
        // tag's posts.
        let (sql, binds) = tag_games_sql(50, MIA, &tags);
        let (s, n) = measure_sql(&mut conn, &sql, &binds).await;
        println!("feed_tag_games_sql(50) (mia): {n} rows");
        assert!(n <= 51);
        rows.push(("feed_tag_games_sql(50) (mia, limit + 1 = 51)", s));
        drop(conn);

        let (s, v) = measure(
            &router,
            &state,
            Method::GET,
            "/api/feed?limit=50",
            &mia,
            StatusCode::OK,
        )
        .await;
        let tagged = items_of(&v).iter().filter(|i| i["reason"] == "tag").count();
        println!(
            "feed limit 50 (mia, 50 tags): items {}, from tags {tagged}",
            items_of(&v).len()
        );
        rows.push(("feed limit 50 (mia, 50 followed tags)", s));

        let (s, v) = measure(
            &router,
            &state,
            Method::GET,
            "/api/feed?limit=20",
            &tia,
            StatusCode::OK,
        )
        .await;
        assert_eq!(items_of(&v).len(), 20);
        assert!(items_of(&v).iter().all(|i| i["reason"] == "tag"));
        rows.push(("feed limit 20 (tia, 50 tags)", s));
        let deep: i64 = sqlx::query_scalar(
            "SELECT DISTINCT activity_id FROM tag_activity \
             WHERE tag IN (SELECT tag FROM followed_tags WHERE user_id = ?) \
             ORDER BY activity_id DESC LIMIT 1 OFFSET 9999",
        )
        .bind(TIA)
        .fetch_one(db)
        .await
        .unwrap();
        let (s, v) = measure(
            &router,
            &state,
            Method::GET,
            &format!("/api/feed?limit=20&cursor={}", feed_cursor_of(&state, deep)),
            &tia,
            StatusCode::OK,
        )
        .await;
        assert_eq!(items_of(&v).len(), 20);
        rows.push(("feed limit 20 cursor 10,000 deep (tia)", s));
        let (s, v) = measure(
            &router,
            &state,
            Method::GET,
            "/api/feed?limit=20&kinds=postCreated",
            &tia,
            StatusCode::OK,
        )
        .await;
        assert_eq!(items_of(&v).len(), 20);
        assert!(items_of(&v).iter().all(|i| i["kind"] == "postCreated"));
        rows.push(("feed limit 20 kinds=postCreated (tia)", s));
        // Review 20 M1: the feed's Games tab (few tagged games: every post row of the 50 tags
        // lies above them).
        let (s, v) = measure(
            &router,
            &state,
            Method::GET,
            GAMES_TAB,
            &tia,
            StatusCode::OK,
        )
        .await;
        println!("Games tab (tia): items {}", items_of(&v).len());
        assert!(!items_of(&v).is_empty());
        assert!(
            items_of(&v)
                .iter()
                .all(|i| i["kind"] == "gamePublished" && i["reason"] == "tag")
        );
        rows.push(("feed limit 20 kinds=gamePublished,gameUpdated (tia)", s));

        // bea: `puzzle` only, and blocks of the authors of its newest 2,000 posts.
        exec_db(
            db,
            &format!(
                "INSERT INTO followed_tags (user_id, tag, created_at) \
                 VALUES ('{BEA}', 'puzzle', '2026-11-01T00:00:00.000Z'); \
                 INSERT OR IGNORE INTO user_blocks (blocker_id, blocked_id, created_at) \
                 SELECT '{BEA}', actor_id, '2026-11-01T00:00:00.000Z' FROM ( \
                   SELECT actor_id FROM tag_activity INDEXED BY idx_tag_activity_tag_id \
                   WHERE tag = 'puzzle' AND kind = 'postCreated' \
                   ORDER BY activity_id DESC LIMIT 2000)"
            ),
        )
        .await;
        let blocked = count_db(
            db,
            &format!("SELECT COUNT(*) FROM user_blocks WHERE blocker_id = '{BEA}'"),
        )
        .await;
        let skipped = count_db(
            db,
            &format!(
                "SELECT COUNT(*) FROM tag_activity t WHERE t.tag = 'puzzle' AND t.activity_id > \
                 (SELECT MIN(activity_id) FROM (SELECT activity_id FROM tag_activity \
                  WHERE tag = 'puzzle' AND kind = 'postCreated' \
                  ORDER BY activity_id DESC LIMIT 2000)) \
                 AND t.actor_id IN (SELECT blocked_id FROM user_blocks WHERE blocker_id = '{BEA}')"
            ),
        )
        .await;
        println!("bea: {blocked} authors blocked, {skipped} of the newest puzzle rows blocked");
        let (s, v) = measure(
            &router,
            &state,
            Method::GET,
            "/api/feed?limit=20",
            &bea,
            StatusCode::OK,
        )
        .await;
        assert_eq!(items_of(&v).len(), 20);
        assert!(
            items_of(&v)
                .iter()
                .all(|i| i["reason"] == "tag" && i["tag"] == "puzzle")
        );
        rows.push(("feed limit 20 (bea: one tag, newest 2,000 blocked)", s));
        let (s, v) = measure(
            &router,
            &state,
            Method::GET,
            GAMES_TAB,
            &bea,
            StatusCode::OK,
        )
        .await;
        println!("Games tab (bea): items {}", items_of(&v).len());
        assert!(!items_of(&v).is_empty());
        assert!(
            items_of(&v).iter().all(|i| i["kind"] == "gamePublished"
                && i["reason"] == "tag"
                && i["tag"] == "puzzle")
        );
        rows.push(("feed limit 20 kinds=gamePublished,gameUpdated (bea)", s));

        // PUT a new tag at 49 and DELETE it again, alternating (each timed).
        exec_db(
            db,
            &format!("DELETE FROM followed_tags WHERE user_id = '{TIA}' AND tag = 'pt49'"),
        )
        .await;
        let mut puts = Vec::new();
        let mut deletes = Vec::new();
        let (mut put_cold, mut delete_cold) = (Duration::ZERO, Duration::ZERO);
        for k in 0..WARMUPS + RUNS {
            let (status, v, put) = send_once(
                &router,
                &state,
                &Method::PUT,
                "/api/tags/pt49/follow",
                Some(&tia),
                None,
            )
            .await;
            assert_eq!(status, StatusCode::OK, "{v}");
            assert_eq!(v, json!({ "tag": "pt49", "following": true }));
            let (status, v, delete) = send_once(
                &router,
                &state,
                &Method::DELETE,
                "/api/tags/pt49/follow",
                Some(&tia),
                None,
            )
            .await;
            assert_eq!(status, StatusCode::OK, "{v}");
            if k == 0 {
                (put_cold, delete_cold) = (put, delete);
            } else if k >= WARMUPS {
                puts.push(put);
                deletes.push(delete);
            }
        }
        rows.push(("PUT tag follow (new, at 49)", stats(put_cold, &puts)));
        rows.push(("DELETE tag follow", stats(delete_cold, &deletes)));

        let (s, v) = measure(
            &router,
            &state,
            Method::GET,
            "/api/users/me/followed-tags",
            &mia,
            StatusCode::OK,
        )
        .await;
        assert_eq!(items_of(&v).len(), 50);
        rows.push(("GET followed-tags (50)", s));
    }

    // record_game_published for a published game with 8 tags (event insert + tag copy).
    let (gid, owner): (String, String) = sqlx::query_as(
        "SELECT g.id, g.owner_id FROM games g WHERE g.published = 1 \
         AND (SELECT COUNT(*) FROM game_tags t WHERE t.game_id = g.id) = 8 \
         ORDER BY g.rowid LIMIT 1",
    )
    .fetch_one(db)
    .await
    .unwrap();
    let mut conn = state.db.acquire().await.unwrap();
    let mut runs = Vec::new();
    let mut cold = Duration::ZERO;
    for k in 0..WARMUPS + RUNS {
        let start = Instant::now();
        webgame_server::activity::record_game_published(&mut conn, &gid, &owner, 1).await;
        let took = start.elapsed();
        if k == 0 {
            cold = took;
        } else if k >= WARMUPS {
            runs.push(took);
        }
    }
    drop(conn);
    if f059 {
        let n: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM tag_activity t JOIN activity_events e ON e.id = t.activity_id \
             WHERE e.game_id = ? AND e.kind = 'gamePublished'",
        )
        .bind(&gid)
        .fetch_one(db)
        .await
        .unwrap();
        // The populated event and every timed one carry the 8 tags.
        assert_eq!(n, 8 * (WARMUPS + RUNS + 1) as i64, "{gid}");
    }
    rows.push(("record_game_published (8 tags)", stats(cold, &runs)));

    // Review 20 M1: the Games tab again once about 600 published games, spread over the
    // history, carry one followed tag each (`pt1`–`pt49`, `puzzle`) with their first-publish
    // `tag_activity` rows. Measured after every other feed row, so those are unaffected.
    if f059 {
        exec_db(
            db,
            "INSERT OR IGNORE INTO game_tags (game_id, tag, position) \
             SELECT game_id, CASE WHEN k % 50 = 0 THEN 'puzzle' ELSE 'pt' || (k % 50) END, 23 \
             FROM (SELECT e.game_id, ROW_NUMBER() OVER (ORDER BY e.id) AS k \
                   FROM activity_events e JOIN games g ON g.id = e.game_id \
                   WHERE e.kind = 'gamePublished' AND g.published = 1) \
             WHERE k % 45 = 0; \
             INSERT OR IGNORE INTO tag_activity (activity_id, tag, kind, actor_id, game_id) \
             SELECT e.id, gt.tag, 'gamePublished', e.actor_id, e.game_id \
             FROM game_tags gt JOIN activity_events e ON e.game_id = gt.game_id \
             WHERE gt.position = 23 AND e.kind = 'gamePublished'",
        )
        .await;
        let games = count_db(db, "SELECT COUNT(*) FROM game_tags WHERE position = 23").await;
        let (s, v) = measure(
            &router,
            &state,
            Method::GET,
            GAMES_TAB,
            &tia,
            StatusCode::OK,
        )
        .await;
        println!(
            "Games tab (tia, {games} tagged games): items {}",
            items_of(&v).len()
        );
        assert_eq!(items_of(&v).len(), 20);
        assert!(
            items_of(&v)
                .iter()
                .all(|i| i["kind"] == "gamePublished" && i["reason"] == "tag")
        );
        rows.push((
            "feed limit 20 kinds=gamePublished,gameUpdated (tia, 600 tagged games)",
            s,
        ));
    }

    // The migration backfill replay: every row deleted, both INSERTs timed once.
    let mut replay = None;
    if f059 {
        let before = count_db(db, "SELECT COUNT(*) FROM tag_activity").await;
        exec_db(db, "DELETE FROM tag_activity").await;
        let start = Instant::now();
        for sql in backfill_sql() {
            exec_db(db, &sql).await;
        }
        let took = start.elapsed();
        assert_eq!(
            count_db(db, "SELECT COUNT(*) FROM tag_activity").await,
            before
        );
        replay = Some((took, before));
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
    if let Some((took, n)) = first_backfill {
        println!(
            "| migration backfill at populate ({n} rows) | once {} | | | report |",
            ms(took)
        );
    }
    let mut over = Vec::new();
    if let Some((took, n)) = replay {
        println!(
            "| migration backfill replay ({n} rows) | once {} | | | 15000 |",
            ms(took)
        );
        if took > Duration::from_secs(15) {
            over.push(format!("backfill replay {} ms > 15 s", ms(took)));
        }
    }
    for (label, s) in &rows {
        if let Some(b) = budget_of(label)
            && s.median > b / 2
        {
            println!(
                "note: {label} median {} ms is above half its {} ms budget",
                ms(s.median),
                ms(b)
            );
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

// --- F063 item -------------------------------------------------------------------------------

/// F063: the deep-cursor row sends the opaque cursor of event `id` through the HTTP path, as a
/// client holding that `nextCursor` would (a pre-F063 baseline sends `id` as a decimal).
fn feed_cursor_of(state: &webgame_server::AppState, id: i64) -> String {
    webgame_server::feed_ids::FeedIdKey::from_secret(&state.config.jwt_secret).encode(id)
}

// --- F059 items (the baseline copy stubs these three) ---------------------------------------

fn followed_tags_of_sql() -> &'static str {
    webgame_server::routes::feed::FOLLOWED_TAGS_OF_SQL
}

fn tags_sql(arms: usize) -> String {
    webgame_server::routes::feed::feed_tags_sql(arms)
}

/// Review 20 M1: the game-only tag statement for `viewer` and `tags`, first page, with its
/// binds (no kinds list).
fn tag_games_sql<'a>(arms: usize, viewer: &'a str, tags: &'a [String]) -> (String, Vec<B<'a>>) {
    let mut binds = vec![B::S(viewer), B::Null, B::I(51)];
    binds.extend(tags.iter().map(|t| B::S(t)));
    (
        webgame_server::routes::feed::feed_tag_games_sql(arms),
        binds,
    )
}

/// The migration's two backfill `INSERT`s, verbatim from the file.
fn backfill_sql() -> Vec<String> {
    let file = include_str!("../../migrations/0045_f059.sql");
    let tail = file
        .split("-- 3. Backfill from the existing events.")
        .nth(1)
        .unwrap();
    tail.split(';')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
}
