//! Review 18 follow-up (ARCHITECTURE § "Review 18 fix notes", "Follow-up noted"): the
//! notifications list pages by a per-user keyset. `nextCursor` is the shared opaque encoding
//! (`webgame_server::cursor`) of the page's last row's own `(updatedAt, Notification.id)`, and the
//! page statement seeks into the recipient's index range instead of filtering from the top.
//! Order and results are unchanged.

mod common;

use axum::http::StatusCode;
use common::*;
use serde_json::Value;
use webgame_server::notifications::{FIRST_PAGE, notifications_page_sql};

fn s(v: &Value) -> String {
    v.as_str()
        .unwrap_or_else(|| panic!("not a string: {v}"))
        .to_string()
}

async fn exec(t: &TestApp, sql: &str) {
    sqlx::query(sql).execute(&t.state.db).await.unwrap();
}

async fn page(t: &TestApp, tok: &str, query: &str) -> Value {
    let r = t
        .get(&format!("/api/notifications{query}"), Some(tok))
        .await;
    assert_eq!(r.status, StatusCode::OK, "{query}: {}", r.text());
    r.json()
}

fn ids(p: &Value) -> Vec<String> {
    p["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| s(&n["id"]))
        .collect()
}

/// `n` live `follow` notifications for `recipient` from `actor`, inserted directly (F062: the
/// 0044 trigger assigns their public ids); `updated_at` repeats every 3 rows so ties are broken
/// by id.
async fn notifications(t: &TestApp, recipient: &str, actor: &str, from: usize, n: usize) {
    for k in from..from + n {
        let at = format!("2026-12-01T00:00:{:02}.000Z", k / 3);
        exec(
            t,
            &format!(
                "INSERT INTO notifications (recipient_id, kind, group_key, created_at, updated_at, read_at) \
                 VALUES ('{recipient}', 'follow', 'follow:k{k}', '{at}', '{at}', {})",
                if k % 2 == 0 { "NULL".to_string() } else { format!("'{at}'") }
            ),
        )
        .await;
        exec(
            t,
            &format!(
                "INSERT INTO notification_events (notification_id, actor_id, created_at) \
                 SELECT id, '{actor}', '{at}' FROM notifications \
                 WHERE recipient_id = '{recipient}' AND group_key = 'follow:k{k}'"
            ),
        )
        .await;
    }
}

#[tokio::test]
async fn keyset_pages_match_the_full_list_and_cursors_hold_only_own_rows() {
    let t = setup().await;
    let (mia, mia_id) = t.register("mia").await;
    let (kai, kai_id) = t.register("kai").await;
    // Interleave Mia's and Kai's rows, so Mia's ids aren't consecutive.
    for j in 0..4 {
        notifications(&t, &mia_id, &kai_id, j * 2, 2).await;
        notifications(&t, &kai_id, &mia_id, j * 3, 3).await;
    }
    let all = page(&t, &mia, "?limit=50").await;
    let want = ids(&all);
    assert_eq!(want.len(), 8);
    // Order: updatedAt desc, then id desc (F062: the opaque id, compared as a string).
    let items = all["items"].as_array().unwrap();
    for w in items.windows(2) {
        let (a, b) = (&w[0], &w[1]);
        let (ua, ub) = (s(&a["updatedAt"]), s(&b["updatedAt"]));
        let (ia, ib) = (s(&a["id"]), s(&b["id"]));
        assert!(ua > ub || (ua == ub && ia > ib), "{a} / {b}");
    }
    for (limit, unread) in [(1, false), (2, false), (3, false), (1, true), (2, true)] {
        let base = format!("?limit={limit}{}", if unread { "&unread=true" } else { "" });
        let full = ids(&page(
            &t,
            &mia,
            &format!("?limit=50{}", if unread { "&unread=true" } else { "" }),
        )
        .await);
        let mut seen = Vec::new();
        let mut query = base.clone();
        loop {
            let p = page(&t, &mia, &query).await;
            let got = p["items"].as_array().unwrap().clone();
            seen.extend(ids(&p));
            match p["nextCursor"].as_str() {
                Some(c) => {
                    // The cursor is the last item's own (updatedAt, id), opaquely.
                    let last = got.last().unwrap();
                    assert_eq!(
                        c,
                        webgame_server::cursor::encode(&s(&last["updatedAt"]), &s(&last["id"]))
                    );
                    assert!(!c.contains('|') && !c.contains("2026"), "{c}");
                    query = format!("{base}&cursor={c}");
                }
                None => break,
            }
        }
        assert_eq!(seen, full, "limit {limit} unread {unread}");
    }
    // Kai's pages never include Mia's rows, and a cursor built from Mia's row positions Kai's
    // list only by value (nothing leaks; it is the same as any position in time).
    let kai_all = ids(&page(&t, &kai, "?limit=50").await);
    assert_eq!(kai_all.len(), 12);
    assert!(kai_all.iter().all(|id| !want.contains(id)));

    // Bad cursors keep the existing answer (400 `Invalid cursor`), blank included.
    let enc = |raw: &str| webgame_server::notifications::b64url_encode(raw.as_bytes());
    let last = &items[1];
    for bad in [
        "".to_string(),
        "x".to_string(),
        "42".to_string(),
        enc(&format!("{}|0{}", s(&last["updatedAt"]), s(&last["id"]))),
        enc(&format!("2026-12-01T00:00:01Z|{}", s(&last["id"]))),
        enc(&format!("2026-12-01T00:00:01.000+00:00|{}", s(&last["id"]))),
        enc(&format!("{}|p1", s(&last["updatedAt"]))),
    ] {
        let r = t
            .get(&format!("/api/notifications?cursor={bad}"), Some(&mia))
            .await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST, "{bad}: {}", r.text());
        assert_eq!(r.error_code(), "bad_request");
        assert_eq!(r.json()["error"]["message"], "Invalid cursor");
    }
}

// ---------------------------------------------------------------------------
// Plans with statistics
// ---------------------------------------------------------------------------

/// 3,000 users; 60,000 notifications over 2,000 recipients plus 6,000 for `u000000`, each with
/// one live event; a full `ANALYZE`.
async fn populate(t: &TestApp) {
    let db = &t.state.db;
    for sql in [
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 2999) \
         INSERT INTO users (id, username, username_lower, email, email_lower, password_hash, \
           display_name, bio, created_at) \
         SELECT printf('u%06d', i), printf('user%d', i), printf('user%d', i), \
                printf('e%d', i), printf('e%d', i), 'h', printf('Player %d', i), '', \
                '2026-01-01T00:00:00.000Z' FROM n",
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 65999) \
         INSERT INTO notifications (recipient_id, kind, group_key, created_at, updated_at, read_at) \
         SELECT CASE WHEN i % 11 = 0 THEN 'u000000' ELSE printf('u%06d', 1 + i % 2000) END, \
                'follow', 'follow:' || i, \
                strftime('%Y-%m-%dT%H:%M:%fZ', '2026-05-01', '+' || (i / 2) || ' seconds'), \
                strftime('%Y-%m-%dT%H:%M:%fZ', '2026-05-01', '+' || (i / 2) || ' seconds'), \
                CASE WHEN i % 3 = 0 THEN '2026-06-01T00:00:00.000Z' END FROM n",
        "INSERT INTO notification_events (notification_id, actor_id, created_at) \
         SELECT id, printf('u%06d', 2000 + id % 999), created_at FROM notifications",
    ] {
        sqlx::query(sql).execute(db).await.unwrap();
    }
    analyze_full(db).await;
}

#[tokio::test]
async fn notifications_page_plan_with_statistics() {
    let t = setup().await;
    let mut stale = stats_conn(&t).await;
    let _: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM notifications")
        .fetch_one(&mut stale)
        .await
        .unwrap();
    populate(&t).await;
    let mia: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM notifications WHERE recipient_id = 'u000000'")
            .fetch_one(&t.state.db)
            .await
            .unwrap();
    assert_eq!(mia, 6000);
    let mut fresh = stats_conn(&t).await;
    let sql = notifications_page_sql();
    for (when, conn) in [("after", &mut fresh), ("before", &mut stale)] {
        for user in ["u000000", "u000017", "nobody"] {
            // F062: the keyset is `(updated_at, public_id)`; the deep cursors carry public ids.
            for (unread, (at, id)) in [
                (0, FIRST_PAGE),
                (1, FIRST_PAGE),
                (0, ("2026-05-01T05:00:00.000Z", "8c0ffee0123456789abcdef0")),
                (1, ("2026-05-01T00:10:00.000Z", "3f9a0c1e5b7d24680ace1357")),
            ] {
                let label = format!("{user} unread={unread} after ({at}, {id}), opened {when}");
                let plan = plan_of(
                    conn,
                    &sql,
                    &[B::S(user), B::I(unread), B::S(at), B::S(id), B::I(21)],
                )
                .await;
                // A seek into the recipient's range at the cursor's `updated_at` (SQLite may also
                // seek on the public id half of the row value, which is in the index since
                // F062). Before review 18, the plan was `(recipient_id=?)` and a deep page
                // filtered every newer row.
                assert!(
                    has(&plan, |d| {
                        d == "SEARCH n USING INDEX idx_notifications_recipient_updated (recipient_id=? AND updated_at<?)"
                            || d == "SEARCH n USING INDEX idx_notifications_recipient_updated (recipient_id=? AND (updated_at,public_id)<(?,?))"
                    }),
                    "{label}: {plan:?}"
                );
                assert!(
                    !has(&plan, |d| d.contains("TEMP B-TREE")),
                    "{label}: {plan:?}"
                );
                for d in &plan {
                    if let Some(rest) = d.strip_prefix("SCAN ") {
                        let name = rest.split_whitespace().next().unwrap_or("");
                        assert!(
                            !["n", "notifications", "e", "notification_events"].contains(&name),
                            "{label}: {d}: {plan:?}"
                        );
                    }
                }
            }
        }
    }
}
