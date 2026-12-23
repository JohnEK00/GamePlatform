//! F062: opaque notification ids (docs/API.md § F062 additions, docs/ARCHITECTURE.md
//! § F058 + F062 additions, spec `docs/features/F058-post-with-a-tag-and-opaque-notification-ids.md`
//! Part B and § 6).

mod common;
/// `f062_cost` (`#[ignore]`).
#[path = "f062/cost.rs"]
mod cost;

use std::collections::HashSet;
use std::time::Duration;

use axum::http::{Method, StatusCode};
use chrono::Utc;
use common::*;
use serde_json::{Value, json};
use webgame_server::notifications::{
    FIRST_PAGE, MARK_READ_ALL_SQL, MARK_READ_LEGACY_SQL, MARK_READ_PUBLIC_SQL, PER_RECIPIENT_CAP,
    b64url_decode, notifications_page_sql, prune, prune_excess_sql, stamp,
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// `^[0-9a-f]{24}$`, checked independently of the server's own parser.
fn is_hex24(s: &str) -> bool {
    s.len() == 24
        && s.chars()
            .all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c))
}

fn s(v: &Value) -> String {
    v.as_str()
        .unwrap_or_else(|| panic!("not a string: {v}"))
        .to_string()
}

async fn tick() {
    tokio::time::sleep(Duration::from_millis(5)).await;
}

async fn exec(t: &TestApp, sql: &str) {
    sqlx::query(sql).execute(&t.state.db).await.unwrap();
}

async fn scalar(t: &TestApp, sql: &str) -> i64 {
    sqlx::query_scalar(sql)
        .fetch_one(&t.state.db)
        .await
        .unwrap()
}

async fn no_null_public_ids(t: &TestApp) {
    assert_eq!(
        scalar(
            t,
            "SELECT COUNT(*) FROM notifications WHERE public_id IS NULL"
        )
        .await,
        0
    );
}

/// The rowid of the notification with this public id.
async fn rowid_of(t: &TestApp, public_id: &str) -> i64 {
    sqlx::query_scalar("SELECT id FROM notifications WHERE public_id = ?")
        .bind(public_id)
        .fetch_one(&t.state.db)
        .await
        .unwrap()
}

async fn page(t: &TestApp, tok: &str, query: &str) -> Value {
    let r = t
        .get(&format!("/api/notifications{query}"), Some(tok))
        .await;
    assert_eq!(r.status, StatusCode::OK, "{query}: {}", r.text());
    r.json()
}

async fn items(t: &TestApp, tok: &str) -> Vec<Value> {
    page(t, tok, "?limit=50").await["items"]
        .as_array()
        .unwrap()
        .clone()
}

fn ids(list: &[Value]) -> Vec<String> {
    list.iter().map(|n| s(&n["id"])).collect()
}

async fn unread(t: &TestApp, tok: &str) -> i64 {
    let r = t.get("/api/notifications/unread-count", Some(tok)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    r.json()["unread"].as_i64().unwrap()
}

async fn mark(t: &TestApp, tok: &str, body: Value) -> Resp {
    t.json(Method::POST, "/api/notifications/read", Some(tok), body)
        .await
}

async fn comment(t: &TestApp, tok: &str, gid: &str, text: &str, parent: Option<&str>) -> String {
    let body = match parent {
        Some(p) => json!({ "body": text, "parentId": p }),
        None => json!({ "body": text }),
    };
    let r = t
        .json(
            Method::POST,
            &format!("/api/games/{gid}/comments"),
            Some(tok),
            body,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    s(&r.json()["id"])
}

async fn follow(t: &TestApp, tok: &str, username: &str) {
    let r = t
        .send(
            Method::PUT,
            &format!("/api/users/{username}/follow"),
            Some(tok),
            None,
            vec![],
            &[],
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
}

async fn game(t: &TestApp, owner: &str, title: &str) -> String {
    s(&t.create_game(owner, title, "", true).await["id"])
}

/// One live `follow` notification for `recipient` from `actor`, inserted directly without a
/// `public_id` (as the fixtures do; the 0044 trigger assigns one). Returns the rowid.
async fn raw(t: &TestApp, recipient: &str, actor: &str, key: &str, at: &str, read: bool) -> i64 {
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO notifications (recipient_id, kind, group_key, created_at, updated_at, read_at) \
         VALUES (?1, 'follow', ?2, ?3, ?3, ?4) RETURNING id",
    )
    .bind(recipient)
    .bind(key)
    .bind(at)
    .bind(read.then_some(at))
    .fetch_one(&t.state.db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO notification_events (notification_id, actor_id, created_at) VALUES (?, ?, ?)",
    )
    .bind(id)
    .bind(actor)
    .bind(at)
    .execute(&t.state.db)
    .await
    .unwrap();
    id
}

/// Every page of `base` (`?limit=…[&unread=true]`), concatenated; asserts no item repeats.
async fn all_pages(t: &TestApp, tok: &str, base: &str) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    let mut query = base.to_string();
    loop {
        let p = page(t, tok, &query).await;
        out.extend(p["items"].as_array().unwrap().iter().cloned());
        match p["nextCursor"].as_str() {
            Some(c) => query = format!("{base}&cursor={c}"),
            None => break,
        }
    }
    let unique: HashSet<String> = ids(&out).into_iter().collect();
    assert_eq!(unique.len(), out.len(), "duplicates in {base}");
    out
}

/// `(updatedAt desc, id desc)`, comparing `id` as a string.
fn assert_list_order(list: &[Value]) {
    for w in list.windows(2) {
        let (ua, ub) = (s(&w[0]["updatedAt"]), s(&w[1]["updatedAt"]));
        let (ia, ib) = (s(&w[0]["id"]), s(&w[1]["id"]));
        assert!(ua > ub || (ua == ub && ia > ib), "{} / {}", w[0], w[1]);
    }
}

// ---------------------------------------------------------------------------
// Format and stability
// ---------------------------------------------------------------------------

#[tokio::test]
async fn ids_are_24_hex_stable_while_coalescing_and_new_after_read() {
    let t = setup().await;
    let (owner, _) = t.register("owen").await;
    let (ava, _) = t.register("ava").await;
    let gid = game(&t, &owner, "Pixel Peaks").await;
    let root = comment(&t, &owner, &gid, "root", None).await;

    // Two replies in one thread while unread: one notification, the same id, updatedAt moves.
    comment(&t, &ava, &gid, "one", Some(&root)).await;
    let first = items(&t, &owner).await;
    let reply = first.iter().find(|n| n["kind"] == "reply").unwrap().clone();
    assert!(is_hex24(&s(&reply["id"])), "{reply}");
    tick().await;
    comment(&t, &ava, &gid, "two", Some(&root)).await;
    let second = items(&t, &owner).await;
    let coalesced: Vec<&Value> = second.iter().filter(|n| n["kind"] == "reply").collect();
    assert_eq!(coalesced.len(), 1);
    assert_eq!(coalesced[0]["id"], reply["id"]);
    assert_eq!(coalesced[0]["eventCount"], 2);
    assert!(s(&coalesced[0]["updatedAt"]) > s(&reply["updatedAt"]));
    no_null_public_ids(&t).await;

    // Read, then a new event: a new row with a different id; the read one keeps its id.
    let r = mark(
        &t,
        &owner,
        json!({ "ids": [reply["id"]], "upTo": coalesced[0]["updatedAt"] }),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    tick().await;
    comment(&t, &ava, &gid, "three", Some(&root)).await;
    let third = items(&t, &owner).await;
    let replies: Vec<&Value> = third.iter().filter(|n| n["kind"] == "reply").collect();
    assert_eq!(replies.len(), 2);
    assert_ne!(replies[0]["id"], reply["id"]);
    assert_eq!(replies[0]["read"], false);
    assert_eq!(replies[1]["id"], reply["id"]);
    assert_eq!(replies[1]["read"], true);
    for n in &third {
        assert!(is_hex24(&s(&n["id"])), "{n}");
    }
    no_null_public_ids(&t).await;
}

#[tokio::test]
async fn fan_out_rows_get_distinct_ids_and_the_trigger_fills_raw_inserts() {
    let t = setup().await;
    let (owner, owner_id) = t.register("rex").await;
    let mut followers = Vec::new();
    let mut follower_ids = Vec::new();
    for name in ["fay", "gus", "hal"] {
        let (tok, id) = t.register(name).await;
        follow(&t, &tok, "rex").await;
        followers.push(tok);
        follower_ids.push(id);
    }
    let gid = game(&t, &owner, "Lava Leap").await;
    let mut seen = HashSet::new();
    for tok in &followers {
        let l = items(&t, tok).await;
        assert_eq!(l.len(), 1);
        assert_eq!(l[0]["kind"], "gamePublished");
        assert_eq!(l[0]["game"]["id"], gid.as_str());
        let id = s(&l[0]["id"]);
        assert!(is_hex24(&id), "{id}");
        assert!(seen.insert(id), "fan-out ids must be distinct");
    }
    assert_eq!(seen.len(), 3);
    no_null_public_ids(&t).await;

    // A raw INSERT without public_id (fixtures, seed, future code): the backstop trigger.
    let rowid = raw(
        &t,
        &owner_id,
        &follower_ids[0],
        "raw:1",
        &stamp(Utc::now()),
        false,
    )
    .await;
    let public: Option<String> =
        sqlx::query_scalar("SELECT public_id FROM notifications WHERE id = ?")
            .bind(rowid)
            .fetch_one(&t.state.db)
            .await
            .unwrap();
    let public = public.expect("the trigger sets public_id");
    assert!(is_hex24(&public), "{public}");
    // Listed with that id (next to the follow notification the three follows made).
    let listed = items(&t, &owner).await;
    assert_eq!(listed.len(), 2);
    assert!(ids(&listed).contains(&public), "{listed:?}");
    no_null_public_ids(&t).await;
}

// ---------------------------------------------------------------------------
// No volume signal
// ---------------------------------------------------------------------------

#[tokio::test]
async fn ids_and_cursors_carry_no_rowid_or_volume() {
    let t = setup().await;
    let (owner, _) = t.register("owen").await;
    let (ava, ava_id) = t.register("ava").await;
    let (ben, _) = t.register("ben").await;
    let (_, kai_id) = t.register("kai").await;
    let g1 = game(&t, &owner, "One").await;
    let g2 = game(&t, &owner, "Two").await;
    // Large rowids, so a substring match can't happen by chance.
    exec(
        &t,
        "INSERT INTO sqlite_sequence (name, seq) SELECT 'notifications', 0 \
         WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'notifications')",
    )
    .await;
    exec(
        &t,
        "UPDATE sqlite_sequence SET seq = 9876543210 WHERE name = 'notifications'",
    )
    .await;

    comment(&t, &ava, &g1, "first", None).await;
    for k in 0..50 {
        raw(
            &t,
            &kai_id,
            &ava_id,
            &format!("other:{k}"),
            &stamp(Utc::now()),
            false,
        )
        .await;
    }
    tick().await;
    comment(&t, &ben, &g2, "second", None).await;

    let list = items(&t, &owner).await;
    assert_eq!(list.len(), 2);
    let (newer, older) = (s(&list[0]["id"]), s(&list[1]["id"]));
    let (r_new, r_old) = (rowid_of(&t, &newer).await, rowid_of(&t, &older).await);
    // The rowids are 51 apart: exactly the signal the old ids leaked.
    assert_eq!(r_new - r_old, 51);
    for id in [&newer, &older] {
        assert!(is_hex24(id), "{id}");
        assert!(id.parse::<i64>().is_err(), "{id} is a number");
        for rowid in [r_new, r_old] {
            assert!(!id.contains(&rowid.to_string()), "{id} contains {rowid}");
        }
    }
    let p = page(&t, &owner, "?limit=1").await;
    let cursor = s(&p["nextCursor"]);
    let raw_cursor = String::from_utf8(b64url_decode(&cursor).unwrap()).unwrap();
    assert_eq!(raw_cursor, format!("{}|{newer}", s(&list[0]["updatedAt"])));
    for rowid in [r_new, r_old] {
        assert!(!raw_cursor.contains(&rowid.to_string()), "{raw_cursor}");
        assert!(!cursor.contains(&rowid.to_string()), "{cursor}");
    }
    no_null_public_ids(&t).await;
}

// ---------------------------------------------------------------------------
// Order and paging
// ---------------------------------------------------------------------------

/// Mia's 45 notifications: 5 share one `updated_at` (k = 20..24); odd k are read.
async fn forty_five(t: &TestApp, mia_id: &str, actor: &str) {
    for k in 0..45 {
        let sec = if (20..25).contains(&k) { 20 } else { k };
        let at = format!("2026-12-01T00:00:{sec:02}.000Z");
        raw(t, mia_id, actor, &format!("k{k}"), &at, k % 2 == 1).await;
    }
    assert_eq!(
        scalar(
            t,
            "SELECT COUNT(*) FROM notifications WHERE updated_at = '2026-12-01T00:00:20.000Z'"
        )
        .await,
        5
    );
}

#[tokio::test]
async fn pages_concatenate_to_the_full_list_in_string_order() {
    let t = setup().await;
    let (mia, mia_id) = t.register("mia").await;
    let (_, kai_id) = t.register("kai").await;
    forty_five(&t, &mia_id, &kai_id).await;

    for unread_only in [false, true] {
        let suffix = if unread_only { "&unread=true" } else { "" };
        let full = page(&t, &mia, &format!("?limit=50{suffix}")).await["items"]
            .as_array()
            .unwrap()
            .clone();
        assert_eq!(full.len(), if unread_only { 23 } else { 45 });
        assert_list_order(&full);
        for n in &full {
            assert!(is_hex24(&s(&n["id"])), "{n}");
        }
        let paged = all_pages(&t, &mia, &format!("?limit=7{suffix}")).await;
        assert_eq!(ids(&paged), ids(&full), "unread={unread_only}");
    }

    // A group bumped between pages moves to the top: the rest of the pages skip it, a fresh
    // first page has it first with the same id, and merging by id loses nothing.
    let full = items(&t, &mia).await;
    let first = page(&t, &mia, "?limit=7").await;
    let bumped = s(&full[15]["id"]);
    sqlx::query(
        "UPDATE notifications SET updated_at = '2026-12-02T00:00:00.000Z' WHERE public_id = ?",
    )
    .bind(&bumped)
    .execute(&t.state.db)
    .await
    .unwrap();
    let mut rest: Vec<Value> = Vec::new();
    let mut cursor = first["nextCursor"].as_str().map(str::to_string);
    while let Some(c) = cursor {
        let p = page(&t, &mia, &format!("?limit=7&cursor={c}")).await;
        rest.extend(p["items"].as_array().unwrap().iter().cloned());
        cursor = p["nextCursor"].as_str().map(str::to_string);
    }
    assert!(!ids(&rest).contains(&bumped));
    assert_eq!(rest.len(), 45 - 7 - 1);
    let fresh = page(&t, &mia, "?limit=7").await;
    assert_eq!(s(&fresh["items"][0]["id"]), bumped);
    let mut merged: Vec<String> = ids(first["items"].as_array().unwrap());
    for id in ids(&rest)
        .into_iter()
        .chain(ids(fresh["items"].as_array().unwrap()))
    {
        if !merged.contains(&id) {
            merged.push(id);
        }
    }
    let want: HashSet<String> = ids(&full).into_iter().collect();
    assert_eq!(merged.len(), 45);
    assert_eq!(merged.into_iter().collect::<HashSet<_>>(), want);
}

// ---------------------------------------------------------------------------
// Legacy forms
// ---------------------------------------------------------------------------

#[tokio::test]
async fn legacy_decimal_ids_and_cursors_still_work_for_own_rows_only() {
    let t = setup().await;
    let (mia, mia_id) = t.register("mia").await;
    let (kai, kai_id) = t.register("kai").await;
    let now = stamp(Utc::now());
    let r1 = raw(&t, &mia_id, &kai_id, "a", "2026-12-01T00:00:01.000Z", false).await;
    let r2 = raw(&t, &mia_id, &kai_id, "b", "2026-12-01T00:00:02.000Z", false).await;
    let r3 = raw(&t, &mia_id, &kai_id, "c", "2026-12-01T00:00:03.000Z", false).await;
    let rk = raw(&t, &kai_id, &mia_id, "d", "2026-12-01T00:00:04.000Z", false).await;
    let read_of = |list: &[Value], public_id: &str| {
        list.iter()
            .find(|n| n["id"] == public_id)
            .map(|n| n["read"].clone())
            .unwrap()
    };
    let public = |rowid: i64| {
        let db = t.state.db.clone();
        async move {
            sqlx::query_scalar::<_, String>("SELECT public_id FROM notifications WHERE id = ?")
                .bind(rowid)
                .fetch_one(&db)
                .await
                .unwrap()
        }
    };
    let (p1, p2, p3) = (public(r1).await, public(r2).await, public(r3).await);

    // The caller's own rowid marks it read.
    let r = mark(&t, &mia, json!({ "ids": [r1.to_string()], "upTo": now })).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(r.json(), json!({ "unread": 2 }));
    let list = items(&t, &mia).await;
    assert_eq!(read_of(&list, &p1), true);
    assert_eq!(read_of(&list, &p2), false);

    // Someone else's rowid changes nothing.
    let r = mark(&t, &mia, json!({ "ids": [rk.to_string()], "upTo": now })).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(r.json(), json!({ "unread": 2 }));
    assert_eq!(unread(&t, &kai).await, 1);

    // A mixed list: one public id and one legacy rowid.
    let r = mark(
        &t,
        &mia,
        json!({ "ids": [p2.clone(), r3.to_string()], "upTo": now }),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(r.json(), json!({ "unread": 0 }));
    let list = items(&t, &mia).await;
    assert!(list.iter().all(|n| n["read"] == true), "{list:?}");
    assert_eq!(read_of(&list, &p3), true);
    assert_eq!(unread(&t, &kai).await, 1);
}

#[tokio::test]
async fn a_legacy_cursor_continues_strictly_before_its_stamp() {
    let t = setup().await;
    let (mia, mia_id) = t.register("mia").await;
    let (_, kai_id) = t.register("kai").await;
    forty_five(&t, &mia_id, &kai_id).await;
    let full = items(&t, &mia).await;
    // A pre-F062 cursor at one of the 5 tied rows: rows sharing that stamp are skipped once.
    let tied = full
        .iter()
        .find(|n| n["updatedAt"] == "2026-12-01T00:00:20.000Z")
        .unwrap();
    let rowid = rowid_of(&t, &s(&tied["id"])).await;
    let at = s(&tied["updatedAt"]);
    let cursor = webgame_server::cursor::encode(&at, &rowid.to_string());
    let got = page(&t, &mia, &format!("?limit=50&cursor={cursor}")).await;
    let want: Vec<String> = full
        .iter()
        .filter(|n| s(&n["updatedAt"]) < at)
        .map(|n| s(&n["id"]))
        .collect();
    assert_eq!(want.len(), 20);
    assert_eq!(ids(got["items"].as_array().unwrap()), want);
    assert_eq!(got["nextCursor"], Value::Null);
    // And it pages on with F062 cursors.
    let p = page(&t, &mia, &format!("?limit=7&cursor={cursor}")).await;
    let next = s(&p["nextCursor"]);
    let last = &p["items"][6];
    assert_eq!(
        next,
        webgame_server::cursor::encode(&s(&last["updatedAt"]), &s(&last["id"]))
    );
}

// ---------------------------------------------------------------------------
// Validation and mark-read by public id
// ---------------------------------------------------------------------------

#[tokio::test]
async fn bad_ids_and_cursors_are_rejected() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let now = stamp(Utc::now());
    for bad in [
        "xyz",
        "3F9A0C1E5B7D24680ACE1357",
        "012",
        "3f9a0c1e5b7d24680ace135",
        "0",
        "-1",
        "9223372036854775808",
    ] {
        let r = mark(&t, &mia, json!({ "ids": [bad], "upTo": now })).await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST, "{bad}: {}", r.text());
        assert_eq!(r.error_code(), "bad_request");
        assert_eq!(
            r.json()["error"]["message"],
            "Each id must be a notification id",
            "{bad}"
        );
    }
    // One bad entry rejects the whole list.
    let r = mark(
        &t,
        &mia,
        json!({ "ids": ["3f9a0c1e5b7d24680ace1357", "xyz"], "upTo": now }),
    )
    .await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    let ids101: Vec<String> = (0..101).map(|i| format!("{i:024x}")).collect();
    for body in [
        json!({ "ids": [], "upTo": now }),
        json!({ "ids": ids101, "upTo": now }),
        json!({ "ids": [5], "upTo": now }),
    ] {
        let r = mark(&t, &mia, body.clone()).await;
        assert_eq!(
            r.status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{body}: {}",
            r.text()
        );
        assert_eq!(r.error_code(), "validation");
    }
    // Well-formed ids that match nothing are fine.
    let r = mark(
        &t,
        &mia,
        json!({ "ids": ["3f9a0c1e5b7d24680ace1357", "12"], "upTo": now }),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());

    let at = "2026-12-01T00:00:00.000Z";
    for key in [
        "3f9a0c1e5b7d24680ace13570".to_string(),
        "3f9a0c1e5b7d24680ace135".to_string(),
        "3F9A0C1E5B7D24680ACE1357".to_string(),
        "012".to_string(),
        "x".repeat(24),
    ] {
        let c = webgame_server::cursor::encode(at, &key);
        let r = t
            .get(&format!("/api/notifications?cursor={c}"), Some(&mia))
            .await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST, "{key}: {}", r.text());
        assert_eq!(r.error_code(), "bad_request");
        assert_eq!(r.json()["error"]["message"], "Invalid cursor");
    }
    for key in ["3f9a0c1e5b7d24680ace1357", "42"] {
        let c = webgame_server::cursor::encode(at, key);
        let r = t
            .get(&format!("/api/notifications?cursor={c}"), Some(&mia))
            .await;
        assert_eq!(r.status, StatusCode::OK, "{key}: {}", r.text());
    }
}

#[tokio::test]
async fn mark_read_by_public_id_is_scoped_and_race_guarded() {
    let t = setup().await;
    let (mia, mia_id) = t.register("mia").await;
    let (kai, kai_id) = t.register("kai").await;
    raw(&t, &mia_id, &kai_id, "a", "2026-12-01T00:00:01.000Z", false).await;
    raw(&t, &mia_id, &kai_id, "b", "2026-12-01T00:00:02.000Z", false).await;
    raw(&t, &kai_id, &mia_id, "c", "2026-12-01T00:00:03.000Z", false).await;
    let mine = items(&t, &mia).await;
    let kais = items(&t, &kai).await;
    let (newer, older) = (&mine[0], &mine[1]);

    // Exactly that row.
    let r = mark(
        &t,
        &mia,
        json!({ "ids": [older["id"]], "upTo": stamp(Utc::now()) }),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(r.json(), json!({ "unread": 1 }));
    let after = items(&t, &mia).await;
    assert_eq!(after[0]["id"], newer["id"]);
    assert_eq!(after[0]["read"], false);
    assert_eq!(after[1]["read"], true);

    // Another user's public id is ignored.
    let r = mark(
        &t,
        &mia,
        json!({ "ids": [kais[0]["id"]], "upTo": stamp(Utc::now()) }),
    )
    .await;
    assert_eq!(r.json(), json!({ "unread": 1 }));
    assert_eq!(unread(&t, &kai).await, 1);

    // upTo older than updatedAt leaves it unread.
    let r = mark(
        &t,
        &mia,
        json!({ "ids": [newer["id"]], "upTo": "2026-12-01T00:00:01.999Z" }),
    )
    .await;
    assert_eq!(r.json(), json!({ "unread": 1 }));
    let r = mark(
        &t,
        &mia,
        json!({ "ids": [newer["id"]], "upTo": newer["updatedAt"] }),
    )
    .await;
    assert_eq!(r.json(), json!({ "unread": 0 }));
}

// ---------------------------------------------------------------------------
// Prune
// ---------------------------------------------------------------------------

#[tokio::test]
async fn prune_keeps_the_first_200_of_the_list_order_with_ties() {
    let t = setup().await;
    let (mia, mia_id) = t.register("mia").await;
    let (_, kai_id) = t.register("kai").await;
    let cap = PER_RECIPIENT_CAP as usize;
    let base = Utc::now() - chrono::Duration::days(1);
    // 205 visible rows; the oldest 10 (list positions 195–204, across the boundary between
    // 199 and 200) share one stamp, so the tie-break decides who stays.
    for k in 0..cap + 5 {
        let offset = if k < 10 { 0 } else { k as i64 };
        let at = stamp(base + chrono::Duration::seconds(offset));
        raw(&t, &mia_id, &kai_id, &format!("k{k}"), &at, false).await;
    }
    let before = all_pages(&t, &mia, "?limit=50").await;
    assert_eq!(before.len(), cap + 5);
    assert_list_order(&before);
    assert_eq!(before[cap - 1]["updatedAt"], before[cap]["updatedAt"]);

    let deleted = prune(&t.state.db, Utc::now()).await.unwrap();
    assert_eq!(deleted, 5);
    let after = all_pages(&t, &mia, "?limit=50").await;
    assert_eq!(ids(&after), ids(&before[..cap]));
    no_null_public_ids(&t).await;
}

// ---------------------------------------------------------------------------
// Plans with statistics
// ---------------------------------------------------------------------------

/// `tests/notifications_keyset.rs` `populate`: 3,000 users; 60,000 notifications over 2,000
/// recipients plus 6,000 for `u000000`, each with one live event (raw inserts: the trigger
/// assigns the public ids); a full `ANALYZE`.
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

/// The pre-F062 mark-read statement (one statement, `?4` NULL = all). Its ids-absent plan is
/// what `MARK_READ_ALL_SQL` must keep.
const PRE_F062_MARK_READ_SQL: &str = "UPDATE notifications SET read_at = ?2 \
     WHERE recipient_id = ?1 AND read_at IS NULL AND updated_at <= ?3 \
     AND (?4 IS NULL OR id IN (SELECT value FROM json_each(?4)))";

/// `MARK_READ_ALL_SQL`'s plan on main (797e78a, the pre-F062 statement above with `?4` NULL,
/// the same population and `ANALYZE`, connections opened before and after it; followed there by
/// the unused `LIST SUBQUERY 1` / `SCAN json_each` lines), recorded with the F062 round. The
/// index keeps its name and leading columns, so the plan is the same.
const MARK_READ_ALL_PLAN: &str = "SEARCH notifications USING INDEX \
     idx_notifications_recipient_updated (recipient_id=? AND updated_at<?)";

fn assert_no_scan(label: &str, plan: &[String]) {
    for d in plan {
        if let Some(rest) = d.strip_prefix("SCAN ") {
            let name = rest.split_whitespace().next().unwrap_or("");
            assert!(
                !["n", "notifications", "e", "notification_events"].contains(&name),
                "{label}: {d}: {plan:?}"
            );
        }
    }
}

#[tokio::test]
async fn f062_query_plans_with_statistics() {
    let t = setup().await;
    let mut stale = stats_conn(&t).await;
    let _: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM notifications")
        .fetch_one(&mut stale)
        .await
        .unwrap();
    populate(&t).await;
    no_null_public_ids(&t).await;
    let deep: (String, String) = sqlx::query_as(
        "SELECT updated_at, public_id FROM notifications WHERE recipient_id = 'u000000' \
         ORDER BY updated_at DESC, public_id DESC LIMIT 1 OFFSET 3000",
    )
    .fetch_one(&t.state.db)
    .await
    .unwrap();
    let some: Vec<(i64, String)> = sqlx::query_as(
        "SELECT id, public_id FROM notifications WHERE recipient_id = 'u000000' \
         ORDER BY id LIMIT 3",
    )
    .fetch_all(&t.state.db)
    .await
    .unwrap();
    let public_json =
        serde_json::to_string(&some.iter().map(|(_, p)| p).collect::<Vec<_>>()).unwrap();
    let legacy_json =
        serde_json::to_string(&some.iter().map(|(id, _)| id).collect::<Vec<_>>()).unwrap();
    let now = stamp(Utc::now());
    let mut fresh = stats_conn(&t).await;
    let page_sql = notifications_page_sql();
    let excess_sql = prune_excess_sql();
    for (when, conn) in [("after", &mut fresh), ("before", &mut stale)] {
        for user in ["u000000", "u000017", "nobody"] {
            // The page: first page and a deep cursor, all and unread.
            for (unread, (at, key)) in [
                (0, FIRST_PAGE),
                (1, FIRST_PAGE),
                (0, (deep.0.as_str(), deep.1.as_str())),
                (1, (deep.0.as_str(), deep.1.as_str())),
                (0, (deep.0.as_str(), "")),
            ] {
                let label =
                    format!("page {user} unread={unread} after ({at}, {key}), opened {when}");
                let plan = plan_of(
                    conn,
                    &page_sql,
                    &[B::S(user), B::I(unread), B::S(at), B::S(key), B::I(21)],
                )
                .await;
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
                assert_no_scan(&label, &plan);
            }

            // Mark read by public ids, legacy ids, and all.
            let label = format!("public {user}, opened {when}");
            let plan = plan_of(
                conn,
                MARK_READ_PUBLIC_SQL,
                &[B::S(user), B::S(&now), B::S(&now), B::S(&public_json)],
            )
            .await;
            assert!(
                has(&plan, |d| d
                    == "SEARCH notifications USING INDEX idx_notifications_public_id (public_id=?)"),
                "{label}: {plan:?}"
            );
            assert_no_scan(&label, &plan);

            let label = format!("legacy {user}, opened {when}");
            let plan = plan_of(
                conn,
                MARK_READ_LEGACY_SQL,
                &[B::S(user), B::S(&now), B::S(&now), B::S(&legacy_json)],
            )
            .await;
            assert!(
                has(&plan, |d| d
                    == "SEARCH notifications USING INTEGER PRIMARY KEY (rowid=?)"),
                "{label}: {plan:?}"
            );
            assert_no_scan(&label, &plan);

            let label = format!("all {user}, opened {when}");
            let plan = plan_of(
                conn,
                MARK_READ_ALL_SQL,
                &[B::S(user), B::S(&now), B::S(&now)],
            )
            .await;
            assert_eq!(plan, vec![MARK_READ_ALL_PLAN.to_string()], "{label}");
            // The same as the pre-F062 statement without ids.
            let old = plan_of(
                conn,
                PRE_F062_MARK_READ_SQL,
                &[B::S(user), B::S(&now), B::S(&now), B::Null],
            )
            .await;
            assert!(has(&old, |d| d == MARK_READ_ALL_PLAN), "{label}: {old:?}");

            // The prune cap's excess read.
            let label = format!("prune excess {user}, opened {when}");
            // Observed: the covering form (the index holds every column the read needs).
            let plan = plan_of(conn, &excess_sql, &[B::S(user), B::I(PER_RECIPIENT_CAP)]).await;
            assert!(
                has(&plan, |d| d
                    == "SEARCH n USING COVERING INDEX idx_notifications_recipient_updated (recipient_id=?)"
                    || d == "SEARCH n USING INDEX idx_notifications_recipient_updated (recipient_id=?)"),
                "{label}: {plan:?}"
            );
            assert!(
                !has(&plan, |d| d.contains("TEMP B-TREE")),
                "{label}: {plan:?}"
            );
            assert_no_scan(&label, &plan);

            // F042's block purge still uses the (renamed-in-place) page index, covering.
            let label = format!("purge {user}, opened {when}");
            let plan = plan_of(
                conn,
                webgame_server::blocks::PURGE_EVENTS_SQL,
                &[B::S(user), B::S("u002001")],
            )
            .await;
            assert!(
                has(&plan, |d| d
                    == "SEARCH n USING COVERING INDEX idx_notifications_recipient_updated (recipient_id=?)"),
                "{label}: {plan:?}"
            );
            assert_no_scan(&label, &plan);
        }
    }
}
