//! `f057_cost` (spec § 6): the `f053_cost` scale plus 50,000 edited comments, a 200-reply
//! locked thread on `g6` and 10,000 comment reports. Uses only `tests/common`, the router and
//! the `f040_cost` / `f053_cost` helpers (no F057 item), so the same file runs as the baseline on
//! the pre-F057 code (there the edited comments and the `PATCH` rows are skipped;
//! `F057_BASELINE=1` prints without asserting).

use std::time::{Duration, Instant};

use axum::http::{Method, StatusCode};
use serde_json::{Value, json};

use crate::common::{analyze_full, setup};
use crate::f040_cost::{
    RUNS, Stats, count_db, exec_db, measure, ms, populate_f040, populate_f049_scale, send_once,
    stats,
};
use crate::f053_cost::{populate_f053, unblocked_with, username_of};

/// The busiest comment game of the F049 scale (3,000 comments each on `g0`–`g99`; `g6` also has
/// the pinned comment), published, owned by [`OWNER`].
const GAME: &str = "g6";
const OWNER: &str = "u000006";

/// The F057 additions (spec § 6) that don't need the API: 50,000 of the 300,000 comments edited
/// (only with the F057 column) and 10,000 comment reports (newer than the F053 ones; half open).
async fn populate_f057(db: &sqlx::SqlitePool, f057: bool) {
    if f057 {
        exec_db(
            db,
            "UPDATE comments SET edited_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+1 hour') \
             WHERE rowid % 6 = 0",
        )
        .await;
    }
    let text = count_db(
        db,
        "SELECT COUNT(*) FROM pragma_table_info('reports') WHERE name = 'target_text'",
    )
    .await
        == 1;
    let (text_col, text_val) = if text {
        (", target_text", ", body")
    } else {
        ("", "")
    };
    exec_db(
        db,
        &format!(
            "INSERT INTO reports (id, target_type, target_id, target_game_id, target_preview, \
               reason, details, reporter_id, status, created_at{text_col}) \
             SELECT 'crep' || rowid, 'comment', id, game_id, substr(body, 1, 140), 'spam', '', \
                    printf('u%06d', (rowid * 3 + 2) % 20000), \
                    CASE WHEN rowid % 60 = 0 THEN 'open' ELSE 'resolved' END, \
                    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-07-01', '+' || rowid || ' seconds'){text_val} \
             FROM comments WHERE rowid % 30 = 0"
        ),
    )
    .await;
}

/// The spec § 6 budget of a cost row, on the median.
fn budget_of(label: &str) -> Option<Duration> {
    let ms = |v: f64| Some(Duration::from_secs_f64(v / 1000.0));
    match label {
        "PATCH comment (body; mentions change)" => ms(10.0),
        "PATCH comment (no-op)" => ms(3.0),
        "PATCH owner reply (200-reply locked thread)" => ms(10.0),
        "game comments perPage 20 (signed in)" => ms(15.0),
        "game comments perPage 20 sort=top (signed in)" => ms(15.0),
        "replies perPage 50 (200-reply thread)" => ms(15.0),
        "GET comment (a reply)" => ms(5.0),
        "admin reports open perPage 24" => ms(15.0),
        _ => None,
    }
}

/// A cold run and [`RUNS`] timed `PATCH`es of one comment, alternating between `bodies` (so
/// every run changes the text), each with `baseEditedAt` from the previous response.
async fn alternate(
    router: &axum::Router,
    state: &webgame_server::AppState,
    uri: &str,
    tok: &str,
    bodies: [&str; 2],
) -> (Stats, Vec<Value>) {
    let mut base = Value::Null;
    let mut cold = Duration::ZERO;
    let mut runs = Vec::new();
    let mut out = Vec::new();
    for k in 0..=RUNS {
        let body = json!({ "body": bodies[(k + 1) % 2], "baseEditedAt": base });
        let (status, v, took) =
            send_once(router, state, &Method::PATCH, uri, Some(tok), Some(&body)).await;
        assert_eq!(status, StatusCode::OK, "{uri}: {v}");
        assert_eq!(v["body"], bodies[(k + 1) % 2]);
        base = v["editedAt"].clone();
        assert!(base.is_string(), "{v}");
        if k == 0 {
            cold = took;
        } else {
            runs.push(took);
        }
        out.push(v);
    }
    (stats(cold, &runs), out)
}

/// Spec § 6 at the `f053_cost` scale (release build). With `F057_BASELINE` set it prints only
/// (run it first on the pre-F057 code; the `PATCH` rows are skipped there). Run:
/// `cargo test --release --test f057 -- --ignored --nocapture f057_cost`.
#[tokio::test]
#[ignore]
async fn f057_cost() {
    let baseline = std::env::var_os("F057_BASELINE").is_some();
    let t = setup().await;
    let db = &t.state.db;
    let f053 = count_db(
        db,
        "SELECT COUNT(*) FROM pragma_table_info('posts') WHERE name = 'edited_at'",
    )
    .await
        == 1;
    let f057 = count_db(
        db,
        "SELECT COUNT(*) FROM pragma_table_info('comments') WHERE name = 'edited_at'",
    )
    .await
        == 1;
    let start = Instant::now();
    populate_f049_scale(db).await;
    populate_f040(db, true).await;
    populate_f053(db, f053).await;
    populate_f057(db, f057).await;
    println!(
        "populate (SQL): {:?} (F053 columns: {f053}, F057 column: {f057})",
        start.elapsed()
    );
    assert_eq!(
        count_db(
            db,
            "SELECT COUNT(*) FROM reports WHERE target_type = 'comment'"
        )
        .await,
        10000
    );
    if f057 {
        assert_eq!(
            count_db(
                db,
                "SELECT COUNT(*) FROM comments WHERE edited_at IS NOT NULL"
            )
            .await,
            50000
        );
    }

    // A server for the API set-up (the statistics come after it).
    let mut config = (*t.state.config).clone();
    config.creators_ttl = Duration::from_secs(300);
    config.admin_usernames = vec!["user9".into()];
    let setup_state = webgame_server::AppState::new(config.clone()).await.unwrap();
    let setup_router = webgame_server::app(setup_state.clone());
    let secret = setup_state.config.jwt_secret.clone();
    let token = |id: &str| webgame_server::auth::create_token(&secret, id).unwrap();
    let send = |method: Method, uri: String, tok: String, body: Option<Value>, want: StatusCode| {
        let (router, state) = (setup_router.clone(), setup_state.clone());
        async move {
            let (status, v, _) =
                send_once(&router, &state, &method, &uri, Some(&tok), body.as_ref()).await;
            assert_eq!(status, want, "{uri}: {v}");
            v
        }
    };

    // The author (no block either way with the game's owner) and three mention targets (none
    // blocked either way with the author).
    let author_id = unblocked_with(db, OWNER, "u010000", 1).await.remove(0);
    let others = unblocked_with(db, &author_id, "u010000", 3).await;
    let mut names = Vec::new();
    for id in &others {
        names.push(username_of(db, id).await);
    }
    let (r1, a1, a2) = (&names[0], &names[1], &names[2]);
    let author = token(&author_id);
    let owner = token(OWNER);
    let comments_uri = format!("/api/games/{GAME}/comments");

    // The 200-reply thread: a root by the author (backdated 2 hours), 199 replies by SQL after
    // it, the owner's reply through the API, then locked.
    let root = send(
        Method::POST,
        comments_uri.clone(),
        author.clone(),
        Some(json!({ "body": "the long thread" })),
        StatusCode::CREATED,
    )
    .await["id"]
        .as_str()
        .unwrap()
        .to_string();
    let root_at = (chrono::Utc::now() - chrono::Duration::hours(2))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    sqlx::query("UPDATE comments SET created_at = ? WHERE id = ?")
        .bind(&root_at)
        .bind(&root)
        .execute(db)
        .await
        .unwrap();
    sqlx::query(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 199) \
         INSERT INTO comments (id, game_id, user_id, body, created_at, parent_id) \
         SELECT 'f057r' || i, ?1, printf('u%06d', 12000 + i), 'reply ' || i, \
                strftime('%Y-%m-%dT%H:%M:%fZ', ?2, '+' || i || ' seconds'), ?3 FROM n",
    )
    .bind(GAME)
    .bind(&root_at)
    .bind(&root)
    .execute(db)
    .await
    .unwrap();
    let owner_reply = send(
        Method::POST,
        comments_uri.clone(),
        owner.clone(),
        Some(json!({ "body": "owner reply", "parentId": root })),
        StatusCode::CREATED,
    )
    .await["id"]
        .as_str()
        .unwrap()
        .to_string();
    send(
        Method::PUT,
        format!("/api/comments/{root}/lock"),
        owner.clone(),
        None,
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        count_db(
            db,
            &format!("SELECT COUNT(*) FROM comments WHERE parent_id = '{root}'")
        )
        .await,
        200
    );

    // The comments edited in the timed rows: one mentioning r1 (an unread notification), one
    // for the no-op row.
    let text_a = format!("@{r1} what a game");
    let text_b = format!("@{a1} @{a2} what a game");
    let edited = send(
        Method::POST,
        comments_uri.clone(),
        author.clone(),
        Some(json!({ "body": text_a })),
        StatusCode::CREATED,
    )
    .await["id"]
        .as_str()
        .unwrap()
        .to_string();
    let noop = send(
        Method::POST,
        comments_uri.clone(),
        author.clone(),
        Some(json!({ "body": "no change" })),
        StatusCode::CREATED,
    )
    .await["id"]
        .as_str()
        .unwrap()
        .to_string();

    analyze_full(db).await;
    println!("populate + API set-up + ANALYZE: {:?}", start.elapsed());

    // A server start after the statistics exist.
    let state = webgame_server::AppState::new(config).await.unwrap();
    let router = webgame_server::app(state.clone());
    let viewer = token("u000000");
    let admin = token("u000009");

    let mut rows: Vec<(&str, Stats)> = Vec::new();

    if f057 {
        let unread = |id: String| {
            let db = db.clone();
            async move {
                sqlx::query_scalar::<_, i64>(
                    "SELECT COUNT(*) FROM notifications n WHERE n.recipient_id = ? \
                     AND n.kind = 'mention' AND n.read_at IS NULL AND EXISTS \
                     (SELECT 1 FROM notification_events e WHERE e.notification_id = n.id \
                      AND e.retracted_at IS NULL)",
                )
                .bind(id)
                .fetch_one(&db)
                .await
                .unwrap()
            }
        };
        assert_eq!(unread(others[0].clone()).await, 1);
        // Run 0 (cold): A → B (a1 and a2 added; r1, unread, removed). Then alternating; the
        // B → A runs add one and remove two.
        let (s, out) = alternate(
            &router,
            &state,
            &format!("/api/comments/{edited}"),
            &author,
            [&text_a, &text_b],
        )
        .await;
        assert_eq!(out[0]["mentions"].as_array().unwrap().len(), 2);
        rows.push(("PATCH comment (body; mentions change)", s));
        // RUNS + 1 edits end on B: r1's notification withdrawn, a1's live.
        assert_eq!(unread(others[0].clone()).await, 0);
        assert_eq!(unread(others[1].clone()).await, 1);

        let (s, v) = measure(
            &router,
            &state,
            Method::PATCH,
            &format!("/api/comments/{noop}"),
            Some(&author),
            &[json!({ "body": " no change\n", "baseEditedAt": null })],
            StatusCode::OK,
        )
        .await;
        assert_eq!(v["editedAt"], Value::Null);
        rows.push(("PATCH comment (no-op)", s));

        let (s, out) = alternate(
            &router,
            &state,
            &format!("/api/comments/{owner_reply}"),
            &owner,
            ["owner reply", "owner reply, edited"],
        )
        .await;
        assert!(out.iter().all(|v| v["canEdit"] == true));
        rows.push(("PATCH owner reply (200-reply locked thread)", s));
    }

    let gets: [(&str, String, &str); 5] = [
        (
            "game comments perPage 20 (signed in)",
            format!("/api/games/{GAME}/comments?perPage=20"),
            &viewer,
        ),
        (
            "game comments perPage 20 sort=top (signed in)",
            format!("/api/games/{GAME}/comments?perPage=20&sort=top"),
            &viewer,
        ),
        (
            "replies perPage 50 (200-reply thread)",
            format!("/api/comments/{root}/replies?perPage=50"),
            &viewer,
        ),
        (
            "GET comment (a reply)",
            "/api/comments/f057r100".to_string(),
            &viewer,
        ),
        (
            "admin reports open perPage 24",
            "/api/admin/reports?status=open&perPage=24".to_string(),
            &admin,
        ),
    ];
    for (label, uri, tok) in gets {
        let (s, v) = measure(
            &router,
            &state,
            Method::GET,
            &uri,
            Some(tok),
            &[],
            StatusCode::OK,
        )
        .await;
        let items = v["items"].as_array().map_or(0, Vec::len);
        println!("{label}: items {items}");
        if label == "GET comment (a reply)" {
            assert_eq!(v["comment"]["id"], "f057r100", "{v}");
        } else {
            assert!(items > 0, "{label}: {v}");
        }
        if f057 {
            match label {
                "replies perPage 50 (200-reply thread)" => {
                    assert_eq!(items, 50);
                    let all = v["items"].as_array().unwrap();
                    assert!(all.iter().all(|c| c["canEdit"] == false));
                }
                "admin reports open perPage 24" => {
                    let all = v["items"].as_array().unwrap();
                    assert!(all.iter().all(|r| r["targetType"] == "comment"), "{v}");
                    assert!(all.iter().any(|r| r["targetEditedAt"].is_string()), "{v}");
                }
                _ => {}
            }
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
