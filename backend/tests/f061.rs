//! F061 staff pick notifications (docs/API.md § F061 additions, docs/ARCHITECTURE.md § F061 +
//! F063 additions, spec `docs/features/F061-staff-pick-notifications-and-opaque-feed-ids.md`
//! Part A, § 0.1–0.5 and § 6).

mod common;

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{Value, json};

const PICKS: &str = "/api/admin/home-picks";
const SETTINGS: &str = "/api/notifications/settings";

fn s(v: &Value) -> String {
    v.as_str()
        .unwrap_or_else(|| panic!("not a string: {v}"))
        .to_string()
}

async fn admin_app() -> TestApp {
    setup_with(|c| c.admin_usernames = vec!["boss".into()]).await
}

async fn game(t: &TestApp, tok: &str, title: &str, published: bool) -> String {
    s(&t.create_game(tok, title, "arcade", published).await["id"])
}

async fn put_picks(t: &TestApp, tok: &str, ids: &[&str]) -> Resp {
    t.json(Method::PUT, PICKS, Some(tok), json!({ "gameIds": ids }))
        .await
}

async fn put_picks_ok(t: &TestApp, tok: &str, ids: &[&str]) {
    let r = put_picks(t, tok, ids).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
}

/// Every `homePicked` item of the user's notification list.
async fn picked(t: &TestApp, tok: &str) -> Vec<Value> {
    let r = t.get("/api/notifications?limit=50", Some(tok)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    r.json()["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|n| n["kind"] == "homePicked")
        .cloned()
        .collect()
}

async fn unread(t: &TestApp, tok: &str) -> i64 {
    let r = t.get("/api/notifications/unread-count", Some(tok)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    r.json()["unread"].as_i64().unwrap()
}

async fn mark_all_read(t: &TestApp, tok: &str) {
    let r = t
        .json(
            Method::POST,
            "/api/notifications/read",
            Some(tok),
            json!({ "upTo": "2999-01-01T00:00:00.000Z" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
}

async fn empty(t: &TestApp, method: Method, uri: &str, tok: &str) -> Resp {
    t.send(method, uri, Some(tok), None, vec![], &[]).await
}

async fn block_ok(t: &TestApp, tok: &str, username: &str) {
    let r = empty(t, Method::PUT, &format!("/api/users/{username}/block"), tok).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
}

async fn count(t: &TestApp, sql: &str, bind: &str) -> i64 {
    sqlx::query_scalar(sql)
        .bind(bind)
        .fetch_one(&t.state.db)
        .await
        .unwrap()
}

/// The stored `homePicked` notifications (rows) of a game, in any state.
async fn stored(t: &TestApp, gid: &str) -> i64 {
    count(
        t,
        "SELECT COUNT(*) FROM notifications WHERE kind = 'homePicked' AND game_id = ?",
        gid,
    )
    .await
}

fn is_hex(v: &str, len: usize) -> bool {
    v.len() == len && v.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

#[tokio::test]
async fn a_new_pick_notifies_its_owner_once() {
    let t = admin_app().await;
    let (boss, _) = t.register("boss").await;
    let (mia, mia_id) = t.register("mia").await;
    let (kai, _) = t.register("kai").await;
    let g = game(&t, &mia, "Space Dodge", true).await;
    let other = game(&t, &kai, "Other", true).await;
    let third = game(&t, &kai, "Third", true).await;
    let before = unread(&t, &mia).await;

    put_picks_ok(&t, &boss, &[&g]).await;
    let items = picked(&t, &mia).await;
    assert_eq!(items.len(), 1, "{items:?}");
    let n = &items[0];
    assert!(is_hex(n["id"].as_str().unwrap(), 24), "{n}");
    assert_eq!(n["game"]["id"], g.as_str());
    assert_eq!(n["game"]["title"], "Space Dodge");
    assert_eq!(n["path"], "/");
    assert_eq!(n["actors"], json!([]));
    assert_eq!(n["actorCount"], 0);
    assert_eq!(n["eventCount"], 1);
    for field in [
        "commentId",
        "threadId",
        "excerpt",
        "collection",
        "screenshot",
        "postId",
        "mentionIn",
    ] {
        assert!(n[field].is_null(), "{field}: {n}");
    }
    assert_eq!(n["ownsThread"], false);
    assert_eq!(n["creatorHeart"], false);
    assert_eq!(n["read"], false);
    assert_eq!(unread(&t, &mia).await, before + 1);
    // The stored event's actor is the owner (spec § 0.3).
    let actor: String = sqlx::query_scalar(
        "SELECT e.actor_id FROM notification_events e JOIN notifications n \
         ON n.id = e.notification_id WHERE n.kind = 'homePicked'",
    )
    .fetch_one(&t.state.db)
    .await
    .unwrap();
    assert_eq!(actor, mia_id);
    // The other owner got nothing.
    assert!(picked(&t, &kai).await.is_empty());

    // Re-saving, moving and adding others beside it: still one, unchanged.
    let id = n["id"].clone();
    let updated = n["updatedAt"].clone();
    for list in [
        vec![g.as_str()],
        vec![other.as_str(), g.as_str()],
        vec![g.as_str(), third.as_str(), other.as_str()],
        vec![third.as_str(), other.as_str(), g.as_str()],
    ] {
        put_picks_ok(&t, &boss, &list).await;
        let items = picked(&t, &mia).await;
        assert_eq!(items.len(), 1, "{list:?}");
        assert_eq!(items[0]["id"], id, "{list:?}");
        assert_eq!(items[0]["updatedAt"], updated, "{list:?}");
    }
    assert_eq!(unread(&t, &mia).await, before + 1);
    assert_eq!(stored(&t, &g).await, 1);

    // Read, then removed and re-added: nothing new.
    mark_all_read(&t, &mia).await;
    put_picks_ok(&t, &boss, &[&other]).await;
    put_picks_ok(&t, &boss, &[&other, &g]).await;
    assert_eq!(unread(&t, &mia).await, 0);
    let items = picked(&t, &mia).await;
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["id"], id);
    assert_eq!(items[0]["read"], true);
    assert_eq!(items[0]["updatedAt"], updated);
    assert_eq!(stored(&t, &g).await, 1);
}

#[tokio::test]
async fn removal_withdraws_and_a_re_pick_restores() {
    let t = admin_app().await;
    let (boss, _) = t.register("boss").await;
    let (mia, _) = t.register("mia").await;
    let g = game(&t, &mia, "Space Dodge", true).await;

    put_picks_ok(&t, &boss, &[&g]).await;
    let first = picked(&t, &mia).await;
    assert_eq!(first.len(), 1);
    assert_eq!(unread(&t, &mia).await, 1);

    // Removed while unread: neither listed nor counted.
    put_picks_ok(&t, &boss, &[]).await;
    assert!(picked(&t, &mia).await.is_empty());
    assert_eq!(unread(&t, &mia).await, 0);
    assert_eq!(stored(&t, &g).await, 1, "tombstoned, not deleted");

    // Re-added: the same notification is back, unread, without moving.
    put_picks_ok(&t, &boss, &[&g]).await;
    let again = picked(&t, &mia).await;
    assert_eq!(again.len(), 1);
    assert_eq!(again[0]["id"], first[0]["id"]);
    assert_eq!(again[0]["updatedAt"], first[0]["updatedAt"]);
    assert_eq!(again[0]["createdAt"], first[0]["createdAt"]);
    assert_eq!(again[0]["read"], false);
    assert_eq!(again[0]["eventCount"], 1);
    assert_eq!(unread(&t, &mia).await, 1);

    // Once more: add, remove, add.
    put_picks_ok(&t, &boss, &[]).await;
    assert_eq!(unread(&t, &mia).await, 0);
    put_picks_ok(&t, &boss, &[&g]).await;
    assert_eq!(unread(&t, &mia).await, 1);
    assert_eq!(picked(&t, &mia).await[0]["id"], first[0]["id"]);
    assert_eq!(stored(&t, &g).await, 1);
}

#[tokio::test]
async fn clearing_withdraws_every_removed_pick() {
    let t = admin_app().await;
    let (boss, _) = t.register("boss").await;
    let (mia, _) = t.register("mia").await;
    let (kai, _) = t.register("kai").await;
    let g1 = game(&t, &mia, "One", true).await;
    let g2 = game(&t, &mia, "Two", true).await;
    let g3 = game(&t, &kai, "Three", true).await;
    put_picks_ok(&t, &boss, &[&g1, &g2, &g3]).await;
    assert_eq!(picked(&t, &mia).await.len(), 2);
    assert_eq!(picked(&t, &kai).await.len(), 1);
    // Kai reads theirs first: a read one stays.
    mark_all_read(&t, &kai).await;

    put_picks_ok(&t, &boss, &[]).await;
    assert!(picked(&t, &mia).await.is_empty());
    assert_eq!(unread(&t, &mia).await, 0);
    let kept = picked(&t, &kai).await;
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0]["read"], true);
}

#[tokio::test]
async fn setting_mute_and_own_game_suppress() {
    let t = admin_app().await;
    let (boss, _) = t.register("boss").await;
    let (mia, _) = t.register("mia").await;
    let (kai, _) = t.register("kai").await;
    let g = game(&t, &mia, "Mia's", true).await;
    let k = game(&t, &kai, "Kai's", true).await;
    let own = game(&t, &boss, "Boss's", true).await;

    // `homePicks: false` → none, and turning it back on doesn't backfill.
    let r = t
        .json(
            Method::PUT,
            SETTINGS,
            Some(&mia),
            json!({ "homePicks": false }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    put_picks_ok(&t, &boss, &[&g]).await;
    assert!(picked(&t, &mia).await.is_empty());
    assert_eq!(stored(&t, &g).await, 0);
    let r = t
        .json(
            Method::PUT,
            SETTINGS,
            Some(&mia),
            json!({ "homePicks": true }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);
    put_picks_ok(&t, &boss, &[&g]).await;
    assert!(picked(&t, &mia).await.is_empty());

    // A game mute → none.
    let r = empty(
        &t,
        Method::PUT,
        &format!("/api/notifications/mutes/games/{k}"),
        &kai,
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    put_picks_ok(&t, &boss, &[&g, &k]).await;
    assert!(picked(&t, &kai).await.is_empty());
    assert_eq!(stored(&t, &k).await, 0);

    // The admin's own game → none.
    put_picks_ok(&t, &boss, &[&g, &k, &own]).await;
    assert!(picked(&t, &boss).await.is_empty());
    assert_eq!(stored(&t, &own).await, 0);
    assert_eq!(unread(&t, &boss).await, 0);
}

#[tokio::test]
async fn nothing_depends_on_the_picking_admin() {
    let t = admin_app().await;
    let (boss, boss_id) = t.register("boss").await;
    let (mia, _) = t.register("mia").await;
    let (kai, _) = t.register("kai").await;
    let (lea, _) = t.register("lea").await;
    let gm = game(&t, &mia, "Mia's", true).await;
    let gk = game(&t, &kai, "Kai's", true).await;
    let gl = game(&t, &lea, "Lea's", true).await;

    // Mia blocked the admin, and the admin blocked Kai, before the pick.
    block_ok(&t, &mia, "boss").await;
    block_ok(&t, &boss, "kai").await;
    put_picks_ok(&t, &boss, &[&gm, &gk, &gl]).await;
    assert_eq!(picked(&t, &mia).await.len(), 1);
    assert_eq!(picked(&t, &kai).await.len(), 1);
    assert_eq!(picked(&t, &lea).await.len(), 1);

    // Blocking afterwards doesn't remove it (either direction).
    block_ok(&t, &lea, "boss").await;
    assert_eq!(picked(&t, &lea).await.len(), 1);
    // (Re-blocking runs the purge again for the existing pairs.)
    let r = empty(&t, Method::DELETE, "/api/users/boss/block", &mia).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    block_ok(&t, &mia, "boss").await;
    assert_eq!(picked(&t, &mia).await.len(), 1);

    // No response field names the admin.
    for tok in [&mia, &kai, &lea] {
        let r = t.get("/api/notifications?limit=50", Some(tok)).await;
        let body = r.text();
        assert!(!body.contains(&boss_id), "{body}");
        assert!(!body.to_lowercase().contains("boss"), "{body}");
    }
    // Nor does any stored notification row or event.
    let refs = count(
        &t,
        "SELECT COUNT(*) FROM notification_events WHERE actor_id = ?",
        &boss_id,
    )
    .await;
    assert_eq!(refs, 0);

    // Deleting the admin's account doesn't remove it.
    sqlx::query("DELETE FROM users WHERE id = ?")
        .bind(&boss_id)
        .execute(&t.state.db)
        .await
        .unwrap();
    for tok in [&mia, &kai, &lea] {
        let items = picked(&t, tok).await;
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["read"], false);
    }
    assert_eq!(unread(&t, &mia).await, 1);
}

#[tokio::test]
async fn many_picks_and_failed_puts() {
    let t = admin_app().await;
    let (boss, _) = t.register("boss").await;
    let mut owners = Vec::new();
    let mut games = Vec::new();
    for name in ["ann", "ben", "cat", "dan", "eve"] {
        let (tok, _) = t.register(name).await;
        games.push(game(&t, &tok, &format!("{name}'s"), true).await);
        owners.push(tok);
    }
    let (_, _) = t.register("fay").await;
    let hidden = game(&t, &owners[0], "hidden", false).await;
    let g = |i: usize| games[i].as_str();

    // 422s write nothing: a duplicate, five ids, an unpublished new id.
    for (body, msg) in [
        (vec![g(0), g(1), g(0)], "gameIds[2] is a duplicate"),
        (
            vec![g(0), g(1), g(2), g(3), g(4)],
            "gameIds must have at most 4 items",
        ),
        (
            vec![g(0), hidden.as_str()],
            "gameIds[1] is not a published game",
        ),
    ] {
        let r = put_picks(&t, &boss, &body).await;
        assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.text());
        assert_eq!(r.json()["error"]["message"], msg);
    }
    let total: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM notifications WHERE kind = 'homePicked'")
            .fetch_one(&t.state.db)
            .await
            .unwrap();
    assert_eq!(total, 0);

    // Four new picks of four owners → one each.
    put_picks_ok(&t, &boss, &[g(0), g(1), g(2), g(3)]).await;
    for (i, tok) in owners.iter().enumerate().take(4) {
        let items = picked(&t, tok).await;
        assert_eq!(items.len(), 1, "{i}");
        assert_eq!(items[0]["game"]["id"], g(i));
    }
    assert!(picked(&t, &owners[4]).await.is_empty());
    // A failed PUT after that changes nothing either.
    let r = put_picks(&t, &boss, &[g(4), g(4)]).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(picked(&t, &owners[4]).await.is_empty());
    assert_eq!(unread(&t, &owners[0]).await, 1);
}

#[tokio::test]
async fn unpublished_still_listed_for_the_owner_and_deleted_with_the_game() {
    let t = admin_app().await;
    let (boss, _) = t.register("boss").await;
    let (mia, _) = t.register("mia").await;
    let g = game(&t, &mia, "Space Dodge", true).await;
    put_picks_ok(&t, &boss, &[&g]).await;
    assert_eq!(picked(&t, &mia).await.len(), 1);

    let r = t
        .json(
            Method::PATCH,
            &format!("/api/games/{g}"),
            Some(&mia),
            json!({ "published": false }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let items = picked(&t, &mia).await;
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["game"]["id"], g.as_str());

    let r = empty(&t, Method::DELETE, &format!("/api/games/{g}"), &mia).await;
    assert!(r.status.is_success(), "{}", r.text());
    assert!(picked(&t, &mia).await.is_empty());
    assert_eq!(stored(&t, &g).await, 0);
}

#[tokio::test]
async fn home_picks_setting() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let r = t.get(SETTINGS, Some(&mia)).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json()["homePicks"], true);

    let r = t
        .json(
            Method::PUT,
            SETTINGS,
            Some(&mia),
            json!({ "homePicks": false }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(r.json()["homePicks"], false);
    // The other settings are unchanged.
    assert_eq!(r.json()["collections"], true);
    assert_eq!(t.get(SETTINGS, Some(&mia)).await.json()["homePicks"], false);

    // Another field alone keeps it.
    let r = t
        .json(
            Method::PUT,
            SETTINGS,
            Some(&mia),
            json!({ "mentions": false }),
        )
        .await;
    assert_eq!(r.json()["homePicks"], false);
    assert_eq!(r.json()["mentions"], false);

    for bad in [json!("no"), json!(1), json!(null), json!([])] {
        let r = t
            .json(
                Method::PUT,
                SETTINGS,
                Some(&mia),
                json!({ "homePicks": bad }),
            )
            .await;
        assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
        assert_eq!(r.error_code(), "validation");
        assert_eq!(r.json()["error"]["message"], "homePicks must be a boolean");
    }
    assert_eq!(t.get(SETTINGS, Some(&mia)).await.json()["homePicks"], false);
}

#[tokio::test]
async fn f061_query_plans_with_statistics() {
    use webgame_server::routes::home::HOME_PICK_OWNERS_SQL;

    let t = setup().await;
    let db = &t.state.db;
    sqlx::query(
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 199) \
         INSERT INTO users (id, username, username_lower, email, email_lower, password_hash, \
           display_name, bio, created_at) \
         SELECT printf('u%06d', i), printf('user%d', i), printf('user%d', i), \
                printf('e%d', i), printf('e%d', i), 'h', printf('Player %d', i), '', \
                '2026-01-01T00:00:00.000Z' FROM n",
    )
    .execute(db)
    .await
    .unwrap();
    sqlx::query(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000) \
         INSERT INTO games (id, owner_id, title, description, entry, width, height, \
           created_at, updated_at, first_published_at, published, actions_json, controls_hint, \
           rating_count, rating_sum) \
         SELECT 'g' || i, printf('u%06d', i % 200), 'Game ' || i, '', 'main.js', 800, 600, \
                '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', \
                '2026-01-01T00:00:00.000Z', CASE WHEN i % 10 = 0 THEN 0 ELSE 1 END, '[]', '', \
                i % 60, (i % 60) * 3 FROM n",
    )
    .execute(db)
    .await
    .unwrap();
    analyze_full(db).await;
    let mut conn = stats_conn(&t).await;
    for json in [
        r#"["g7"]"#,
        r#"["g1","g2","g3","g4","g10","g20","g30","nope"]"#,
        "[]",
    ] {
        let plan = plan_of(&mut conn, HOME_PICK_OWNERS_SQL, &[B::S(json)]).await;
        assert!(
            has(&plan, |d| {
                d.starts_with("SEARCH g USING INDEX sqlite_autoindex_games_1 (id=?)")
                    || d.starts_with(
                        "SEARCH g USING COVERING INDEX sqlite_autoindex_games_1 (id=?)",
                    )
            }),
            "{json}: {plan:?}"
        );
        assert!(
            !has(&plan, |d| d.starts_with("SCAN g")
                || d.contains("SCAN games")),
            "{json}: {plan:?}"
        );
    }
    // Real binds give real rows.
    let rows: Vec<(String, String)> = sqlx::query_as(HOME_PICK_OWNERS_SQL)
        .bind(r#"["g7","nope","g201"]"#)
        .fetch_all(db)
        .await
        .unwrap();
    let mut rows = rows;
    rows.sort();
    assert_eq!(
        rows,
        [
            ("g201".to_string(), "u000001".to_string()),
            ("g7".to_string(), "u000007".to_string())
        ]
    );
}
